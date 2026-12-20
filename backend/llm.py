"""Language model chain for SITRA's agent: Amazon Bedrock first, Sarvam AI as fallback.

complete_json(prompt) returns (parsed JSON dict, provider name) or raises if every provider fails.
The agent catches that and falls back to its deterministic pattern parser, so the app never stops."""
from __future__ import annotations

import json
import os
import urllib.request

BEDROCK_MODEL = os.environ.get("BEDROCK_MODEL_ID", "apac.amazon.nova-lite-v1:0")
SARVAM_MODEL = os.environ.get("SARVAM_MODEL", "sarvam-105b")
SARVAM_URL = "https://api.sarvam.ai/v1/chat/completions"


def bedrock_enabled() -> bool:
    return os.environ.get("SITRA_USE_BEDROCK", "1") == "1" and bool(os.environ.get("AWS_LAMBDA_FUNCTION_NAME") or os.environ.get("AWS_PROFILE"))


def sarvam_enabled() -> bool:
    return bool(os.environ.get("SARVAM_API_KEY"))


def providers() -> list[str]:
    return [p for p, on in (("bedrock", bedrock_enabled()), ("sarvam", sarvam_enabled())) if on]


def _extract(raw: str) -> dict:
    data = json.loads(raw[raw.find("{"): raw.rfind("}") + 1])
    if not isinstance(data, dict):
        raise ValueError("model did not return a JSON object")
    return data


def _bedrock(prompt: str) -> dict:
    import boto3

    res = boto3.client("bedrock-runtime").converse(
        modelId=BEDROCK_MODEL,
        messages=[{"role": "user", "content": [{"text": prompt}]}],
        inferenceConfig={"maxTokens": 500, "temperature": 0},
    )
    return _extract(res["output"]["message"]["content"][0]["text"])


def _sarvam(prompt: str) -> dict:
    body = json.dumps({
        "model": SARVAM_MODEL,
        "messages": [{"role": "system", "content": "Reply with a single JSON object and nothing else."},
                     {"role": "user", "content": prompt}],
        "temperature": 0.2,
        "max_tokens": 500,
        "reasoning_effort": None,
        "response_format": {"type": "json_object"},
    }).encode()
    req = urllib.request.Request(SARVAM_URL, data=body, method="POST", headers={
        "Content-Type": "application/json", "api-subscription-key": os.environ["SARVAM_API_KEY"]})
    with urllib.request.urlopen(req, timeout=float(os.environ.get("SARVAM_TIMEOUT", "20"))) as r:
        data = json.load(r)
    return _extract(data["choices"][0]["message"]["content"])


def complete_json(prompt: str) -> tuple[dict, str]:
    errors = []
    for name in providers():
        try:
            return (_bedrock if name == "bedrock" else _sarvam)(prompt), name
        except Exception as e:  # access not granted, verification pending, throttling, bad JSON...
            errors.append(f"{name}: {type(e).__name__}")
    raise RuntimeError("; ".join(errors) or "no language model configured")
