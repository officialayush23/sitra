"""Plan versions and audit trail in DynamoDB (table name from SITRA_TABLE).
Falls back to in-memory storage when no table is configured, so local dev needs no AWS."""
from __future__ import annotations

import json
import os
import time
import uuid
from decimal import Decimal

_TABLE = os.environ.get("SITRA_TABLE")
_memory: list[dict] = []

if _TABLE:
    import boto3

    _ddb = boto3.resource("dynamodb").Table(_TABLE)
else:
    _ddb = None


def _clean(o):
    return json.loads(json.dumps(o), parse_float=Decimal)


def put(event_id: str, kind: str, payload: dict) -> dict:
    item = {
        "pk": f"EVENT#{event_id}",
        "sk": f"{kind}#{int(time.time() * 1000):013d}#{uuid.uuid4().hex[:6]}",
        "kind": kind,
        "at": int(time.time()),
        "payload": payload,
    }
    if _ddb:
        _ddb.put_item(Item=_clean(item))
    else:
        _memory.append(item)
    return {"sk": item["sk"], "stored_in": "dynamodb" if _ddb else "memory"}


def list_items(event_id: str, kind: str | None = None, limit: int = 50) -> list[dict]:
    pk = f"EVENT#{event_id}"
    if _ddb:
        from boto3.dynamodb.conditions import Key

        cond = Key("pk").eq(pk) & Key("sk").begins_with(f"{kind}#") if kind else Key("pk").eq(pk)
        res = _ddb.query(KeyConditionExpression=cond, ScanIndexForward=False, Limit=limit)
        return json.loads(json.dumps(res.get("Items", []), default=float))
    rows = [i for i in _memory if i["pk"] == pk and (not kind or i["kind"] == kind)]
    return list(reversed(rows))[:limit]


def backend_name() -> str:
    return "dynamodb" if _ddb else "memory"
