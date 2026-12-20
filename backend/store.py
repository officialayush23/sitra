"""Persistence. DynamoDB in AWS (table SITRA_TABLE, keys pk/sk); in-memory locally, optionally saved to a JSON file.

Item layout (single table):
  EVENT#<id> / META              name, type, date, venue, owner, created
  EVENT#<id> / STATE             compressed {state, approved, version, proposal}
  EVENT#<id> / MEMBER#<email>    role, name
  USER#<email> / EVENT#<id>      role (lets a user list their events)
  EVENT#<id> / PLAN#<v>          compressed approved assignments + label, approver
  EVENT#<id> / LOG#<ts>#<rand>   activity: domain events, workflow steps, approvals
"""
from __future__ import annotations

import base64
import json
import os
import threading
import time
import uuid
import zlib
from decimal import Decimal

TABLE = os.environ.get("SITRA_TABLE")
LOCAL_DB = os.environ.get("SITRA_LOCAL_DB")


def pack(obj) -> str:
    return base64.b64encode(zlib.compress(json.dumps(obj, separators=(",", ":")).encode(), 6)).decode()


def unpack(s: str):
    return json.loads(zlib.decompress(base64.b64decode(s)))


def _plain(o):
    return json.loads(json.dumps(o, default=lambda x: int(x) if isinstance(x, Decimal) and x == int(x) else float(x)))


class MemoryStore:
    def __init__(self, path: str | None = None):
        self.path, self.items, self.lock = path, {}, threading.Lock()
        if path and os.path.exists(path):
            self.items = {tuple(k.split("\x1f")): v for k, v in json.load(open(path)).items()}

    def _save(self):
        if self.path:
            json.dump({"\x1f".join(k): v for k, v in self.items.items()}, open(self.path, "w"))

    def put(self, item: dict):
        with self.lock:
            self.items[(item["pk"], item["sk"])] = json.loads(json.dumps(item))
            self._save()

    def get(self, pk, sk):
        v = self.items.get((pk, sk))
        return json.loads(json.dumps(v)) if v else None

    def query(self, pk, prefix="", limit=200, newest_first=False):
        rows = sorted((v for (p, s), v in self.items.items() if p == pk and s.startswith(prefix)), key=lambda x: x["sk"], reverse=newest_first)
        return json.loads(json.dumps(rows[:limit]))

    def delete(self, pk, sk):
        with self.lock:
            self.items.pop((pk, sk), None)
            self._save()


class DynamoStore:
    def __init__(self, table: str):
        import boto3

        self.t = boto3.resource("dynamodb").Table(table)

    def put(self, item):
        self.t.put_item(Item=json.loads(json.dumps(item), parse_float=Decimal))

    def get(self, pk, sk):
        r = self.t.get_item(Key={"pk": pk, "sk": sk}).get("Item")
        return _plain(r) if r else None

    def query(self, pk, prefix="", limit=200, newest_first=False):
        from boto3.dynamodb.conditions import Key

        cond = Key("pk").eq(pk) & Key("sk").begins_with(prefix) if prefix else Key("pk").eq(pk)
        out, kw = [], {"KeyConditionExpression": cond, "ScanIndexForward": not newest_first}
        while len(out) < limit:
            r = self.t.query(**kw)
            out += r.get("Items", [])
            if "LastEvaluatedKey" not in r:
                break
            kw["ExclusiveStartKey"] = r["LastEvaluatedKey"]
        return _plain(out[:limit])

    def delete(self, pk, sk):
        self.t.delete_item(Key={"pk": pk, "sk": sk})


DB = DynamoStore(TABLE) if TABLE else MemoryStore(LOCAL_DB)


def backend_name() -> str:
    return "dynamodb" if TABLE else ("file" if LOCAL_DB else "memory")


# ----------------------------------------------------------------------------- events
def new_id() -> str:
    return uuid.uuid4().hex[:10]


def create_event(meta: dict, owner: dict) -> str:
    eid = new_id()
    now = int(time.time())
    DB.put({"pk": f"EVENT#{eid}", "sk": "META", **meta, "id": eid, "owner": owner["email"], "created": now})
    set_member(eid, owner["email"], "owner", owner.get("name", ""), meta.get("name", ""))
    return eid


def get_meta(eid: str) -> dict | None:
    m = DB.get(f"EVENT#{eid}", "META")
    if m:
        m.pop("pk", None); m.pop("sk", None)
    return m


def update_meta(eid: str, patch: dict):
    m = DB.get(f"EVENT#{eid}", "META")
    m.update({k: v for k, v in patch.items() if k in ("name", "date", "venue", "type", "city")})
    DB.put(m)
    for mem in list_members(eid):  # keep the per-user index readable
        idx = DB.get(f"USER#{mem['email']}", f"EVENT#{eid}")
        if idx:
            idx["eventName"] = m.get("name", "")
            DB.put(idx)


def get_state(eid: str) -> dict | None:
    s = DB.get(f"EVENT#{eid}", "STATE")
    return unpack(s["data"]) if s else None


def put_state(eid: str, data: dict):
    DB.put({"pk": f"EVENT#{eid}", "sk": "STATE", "data": pack(data), "updated": int(time.time())})


def delete_event(eid: str):
    for it in DB.query(f"EVENT#{eid}", limit=5000):
        if it["sk"].startswith("MEMBER#"):
            DB.delete(f"USER#{it['sk'][7:]}", f"EVENT#{eid}")
        DB.delete(it["pk"], it["sk"])


# ----------------------------------------------------------------------------- members
def set_member(eid: str, email: str, role: str, name: str = "", event_name: str | None = None):
    email = email.lower()
    DB.put({"pk": f"EVENT#{eid}", "sk": f"MEMBER#{email}", "email": email, "role": role, "name": name, "added": int(time.time())})
    if event_name is None:
        event_name = (get_meta(eid) or {}).get("name", "")
    DB.put({"pk": f"USER#{email}", "sk": f"EVENT#{eid}", "eventId": eid, "role": role, "eventName": event_name})


def remove_member(eid: str, email: str):
    DB.delete(f"EVENT#{eid}", f"MEMBER#{email.lower()}")
    DB.delete(f"USER#{email.lower()}", f"EVENT#{eid}")


def list_members(eid: str) -> list[dict]:
    return [{k: v for k, v in m.items() if k not in ("pk", "sk")} for m in DB.query(f"EVENT#{eid}", "MEMBER#")]


def role_of(eid: str, email: str) -> str | None:
    m = DB.get(f"EVENT#{eid}", f"MEMBER#{email.lower()}")
    return m["role"] if m else None


def user_events(email: str) -> list[dict]:
    return DB.query(f"USER#{email.lower()}", "EVENT#")


# ----------------------------------------------------------------------------- plans + activity
def save_plan(eid: str, version: int, assignments: dict, label: str, by: str):
    DB.put({"pk": f"EVENT#{eid}", "sk": f"PLAN#{version:05d}", "version": version, "label": label, "by": by,
            "at": int(time.time()), "data": pack(assignments)})


def list_plans(eid: str) -> list[dict]:
    return [{k: v for k, v in p.items() if k in ("version", "label", "by", "at")} for p in DB.query(f"EVENT#{eid}", "PLAN#", newest_first=True)]


def log(eid: str, kind: str, title: str, actor: str = "", detail: dict | None = None):
    ts = time.time()
    item = {"pk": f"EVENT#{eid}", "sk": f"LOG#{int(ts * 1000):013d}#{uuid.uuid4().hex[:4]}", "kind": kind, "title": title,
            "actor": actor, "at": ts, "detail": json.dumps(detail or {}, default=str)[:4000]}
    DB.put(item)
    return item


def activity(eid: str, limit: int = 150) -> list[dict]:
    out = []
    for it in DB.query(f"EVENT#{eid}", "LOG#", limit=limit, newest_first=True):
        out.append({"kind": it["kind"], "title": it["title"], "actor": it.get("actor", ""), "at": it["at"], "detail": json.loads(it.get("detail") or "{}")})
    return out
