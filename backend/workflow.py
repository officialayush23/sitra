"""Plan-change workflow: validate -> wait for human approval -> commit -> announce.

In AWS this is an AWS Step Functions state machine (SITRA_STATE_MACHINE). The approval step uses the
`.waitForTaskToken` callback pattern: the execution pauses until a planner approves or rejects, then the
API resumes it with SendTaskSuccess. Locally (no state machine configured) the same steps run inline.
Every step is recorded in the event's activity log."""
from __future__ import annotations

import json
import os
import time
import uuid

import bus
import store
from models import EventState
from solver import validate

STATE_MACHINE = os.environ.get("SITRA_STATE_MACHINE")


def _sfn():
    import boto3

    return boto3.client("stepfunctions")


def mode() -> str:
    return "stepfunctions" if STATE_MACHINE else "inline"


# ----------------------------------------------------------------------------- proposals
def create(eid: str, user: dict, intent: str, label: str, note: str, new_event: dict, result: dict, diff: dict, reasons: dict) -> dict:
    data = store.get_state(eid)
    if data.get("proposal") and data["proposal"]["status"] in ("VALIDATING", "AWAITING_APPROVAL"):
        raise RuntimeError("Approve or reject the pending change first.")
    p = {"id": uuid.uuid4().hex[:8], "intent": intent, "label": label, "note": note, "event": new_event, "r": result, "d": diff,
         "reasons": reasons, "baseVersion": data["version"], "createdBy": user["email"], "created": time.time(),
         "status": "VALIDATING", "mode": mode(), "executionArn": None, "taskToken": None}
    data["proposal"] = p
    store.put_state(eid, data)
    bus.publish(eid, "PROPOSAL_CREATED", {"proposalId": p["id"], "label": label, "moved": len(diff["moved"]), "added": len(diff["added"])}, user["email"])
    if STATE_MACHINE:
        arn = _sfn().start_execution(stateMachineArn=STATE_MACHINE, name=f"{eid}-{p['id']}",
                                     input=json.dumps({"eventId": eid, "proposalId": p["id"]}))["executionArn"]
        _patch(eid, p["id"], executionArn=arn)
        store.log(eid, "workflow", "Step Functions execution started", user["email"], {"executionArn": arn})
    else:
        if step({"sitra_step": "validate", "eventId": eid, "proposalId": p["id"]})["valid"]:
            step({"sitra_step": "await", "eventId": eid, "proposalId": p["id"], "taskToken": None})
    return public(store.get_state(eid)["proposal"])


def public(p: dict | None) -> dict | None:
    if not p:
        return None
    return {k: v for k, v in p.items() if k != "taskToken"}


def _patch(eid: str, pid: str, **kw) -> dict | None:
    data = store.get_state(eid)
    p = data.get("proposal")
    if not p or p["id"] != pid:
        return None
    p.update(kw)
    store.put_state(eid, data)
    return p


def _wait_for(eid: str, pid: str, cond, timeout: float) -> dict | None:
    end = time.time() + timeout
    while time.time() < end:
        p = (store.get_state(eid) or {}).get("proposal")
        if p and p["id"] == pid and cond(p):
            return p
        time.sleep(0.4)
    return None


def decide(eid: str, pid: str, user: dict, approve: bool) -> dict:
    data = store.get_state(eid)
    p = data.get("proposal")
    if not p or p["id"] != pid:
        raise LookupError("That proposal is no longer pending.")
    if p["status"] not in ("VALIDATING", "AWAITING_APPROVAL"):
        raise LookupError(f"That proposal is already {p['status'].lower()}.")
    decision = {"decision": "approved" if approve else "rejected", "by": user["email"]}
    if p["mode"] == "stepfunctions":
        p = _wait_for(eid, pid, lambda x: bool(x.get("taskToken")) or x["status"] not in ("VALIDATING", "AWAITING_APPROVAL"), 12)
        if not p or not p.get("taskToken"):
            raise RuntimeError("The workflow isn't ready for a decision yet. Try again in a moment.")
        _sfn().send_task_success(taskToken=p["taskToken"], output=json.dumps(decision))
        store.log(eid, "workflow", f"Decision sent to Step Functions: {decision['decision']}", user["email"], {"executionArn": p.get("executionArn")})
        done = _wait_for(eid, pid, lambda x: x["status"] in ("APPROVED", "REJECTED", "STALE"), 20)
        return {"status": (done or {}).get("status", "PROCESSING")}
    step({"sitra_step": "commit" if approve else "discard", "eventId": eid, "proposalId": pid, "by": user["email"]})
    return {"status": store.get_state(eid)["proposal"]["status"]}


# ----------------------------------------------------------------------------- steps (Lambda tasks of the state machine)
def step(ev: dict) -> dict:
    eid, pid, name = ev["eventId"], ev["proposalId"], ev["sitra_step"]
    data = store.get_state(eid)
    p = data.get("proposal") if data else None
    if not p or p["id"] != pid:
        return {"ok": False, "valid": False, "reason": "proposal not found", "version": data.get("version") if data else 0}

    if name == "validate":
        v = validate(EventState(**p["event"]), p["r"]["assignments"])
        ok = v["hardViolations"] == 0 and data["version"] == p["baseVersion"]
        if not ok:
            p["status"] = "INVALID" if v["hardViolations"] else "STALE"
            store.put_state(eid, data)
        store.log(eid, "workflow", f"Validate: {'passed' if ok else p['status'].lower()}", "workflow", {"violations": v["issues"][:5]})
        return {"valid": ok}

    if name == "await":
        p["taskToken"] = ev.get("taskToken")
        p["status"] = "AWAITING_APPROVAL"
        store.put_state(eid, data)
        store.log(eid, "workflow", "Waiting for a planner's approval", "workflow", {})
        return {"ok": True}

    if name == "commit":
        if p["status"] == "APPROVED":
            return {"ok": True, "version": data["version"]}
        if data["version"] != p["baseVersion"]:
            p["status"] = "STALE"
            store.put_state(eid, data)
            store.log(eid, "workflow", "Commit skipped: the plan changed meanwhile", "workflow", {})
            return {"ok": False, "version": data["version"]}
        # keep check-ins that happened while the proposal was pending
        arrived = {g["id"]: g.get("checkedIn") for g in data["state"]["guests"] if g.get("checkedIn")}
        new_state = p["event"]
        for g in new_state["guests"]:
            if g["id"] in arrived:
                g["checkedIn"] = arrived[g["id"]]
        data["state"], data["approved"], data["version"] = new_state, p["r"]["assignments"], data["version"] + 1
        p.update(status="APPROVED", decidedBy=ev.get("by"), decided=time.time(), event=None, taskToken=None)
        store.put_state(eid, data)
        store.save_plan(eid, data["version"], data["approved"], p["label"], ev.get("by") or "")
        bus.publish(eid, "PLAN_APPROVED", {"version": data["version"], "label": p["label"], "moved": len(p["d"]["moved"])}, ev.get("by") or "")
        return {"ok": True, "version": data["version"]}

    if name == "discard":
        if p["status"] in ("VALIDATING", "AWAITING_APPROVAL"):
            p.update(status="REJECTED", decidedBy=ev.get("by") or "timeout", decided=time.time(), event=None, taskToken=None)
            store.put_state(eid, data)
            bus.publish(eid, "PLAN_REJECTED", {"label": p["label"]}, ev.get("by") or "workflow")
        return {"ok": True, "version": data["version"]}

    raise ValueError(f"unknown step {name}")
