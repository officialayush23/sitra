"""Who is calling. Amazon Cognito ID tokens in production; a demo header when Cognito isn't configured.

With COGNITO_POOL_ID + COGNITO_CLIENT_ID set, every request needs `Authorization: Bearer <id token>`
and the token's signature, issuer, audience, use and expiry are verified against the pool's JWKS.
Without them (local development), `X-Demo-User: email|Name` identifies the caller."""
from __future__ import annotations

import os
from functools import lru_cache

from fastapi import Header, HTTPException

REGION = os.environ.get("COGNITO_REGION") or os.environ.get("AWS_REGION", "ap-south-1")


def cognito_enabled() -> bool:
    return bool(os.environ.get("COGNITO_POOL_ID") and os.environ.get("COGNITO_CLIENT_ID"))


@lru_cache(maxsize=1)
def _jwks():
    import jwt

    pool = os.environ["COGNITO_POOL_ID"]
    return jwt.PyJWKClient(f"https://cognito-idp.{REGION}.amazonaws.com/{pool}/.well-known/jwks.json", cache_keys=True)


def verify_token(token: str) -> dict:
    import jwt

    pool, client = os.environ["COGNITO_POOL_ID"], os.environ["COGNITO_CLIENT_ID"]
    key = _jwks().get_signing_key_from_jwt(token).key
    claims = jwt.decode(token, key, algorithms=["RS256"], audience=client,
                        issuer=f"https://cognito-idp.{REGION}.amazonaws.com/{pool}")
    if claims.get("token_use") != "id":
        raise jwt.InvalidTokenError("not an ID token")
    return claims


def current_user(authorization: str | None = Header(default=None), x_demo_user: str | None = Header(default=None)) -> dict:
    if cognito_enabled():
        if not authorization or not authorization.lower().startswith("bearer "):
            raise HTTPException(401, "Sign in required")
        try:
            c = verify_token(authorization.split(" ", 1)[1])
        except Exception:
            raise HTTPException(401, "Your session has expired. Sign in again.")
        email = (c.get("email") or "").lower()
        return {"email": email, "name": c.get("name") or email.split("@")[0], "sub": c.get("sub"), "auth": "cognito"}
    if not x_demo_user:
        raise HTTPException(401, "Sign in required")
    email, _, name = x_demo_user.partition("|")
    email = email.strip().lower()
    if "@" not in email:
        raise HTTPException(401, "Demo sign-in needs an email address")
    return {"email": email, "name": name.strip() or email.split("@")[0], "sub": email, "auth": "demo"}
