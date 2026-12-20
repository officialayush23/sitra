"""SITRA API: multi-event seating and event operations.

Runs locally with uvicorn and on AWS Lambda (handler = main.handler). The same handler also serves the
AWS Step Functions task invocations (payloads with `sitra_step`)."""
import os
from pathlib import Path


def _load_dotenv() -> None:
    env = Path(__file__).with_name(".env")
    if env.exists():
        for line in env.read_text(encoding="utf-8").splitlines():
            if "=" in line and not line.lstrip().startswith("#"):
                k, v = line.split("=", 1)
                os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))


_load_dotenv()

import copy  # noqa: E402
import time  # noqa: E402
from typing import Optional  # noqa: E402

from fastapi import Depends, FastAPI, HTTPException  # noqa: E402
from fastapi.middleware.cors import CORSMiddleware  # noqa: E402
from mangum import Mangum  # noqa: E402
from pydantic import BaseModel  # noqa: E402

import agent  # noqa: E402
import auth  # noqa: E402
import bus  # noqa: E402
import llm  # noqa: E402
import rules as rule_engine  # noqa: E402
import store  # noqa: E402
import workflow  # noqa: E402
from models import EventState, SolveRequest  # noqa: E402
from roles import ROLES, allowed, can  # noqa: E402
from solver import solve, validate  # noqa: E402

app = FastAPI(title="SITRA API", version="1.0.0")
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])


# ----------------------------------------------------------------------------- models
class CreateEvent(BaseModel):
    name: str
    type: str = "wedding"
    date: str = ""
    venue: str = ""
    city: str = ""
    state: dict


class MetaPatch(BaseModel):
    name: Optional[str] = None
    date: Optional[str] = None
    venue: Optional[str] = None
    city: Optional[str] = None


class StatePut(BaseModel):
    state: dict
    reason: str = "Guest list or venue edited"


class ChatRequest(BaseModel):
    message: str
    history: list[dict] = []


class Decision(BaseModel):
    proposalId: str


class MemberIn(BaseModel):
    email: str
    role: str
    name: str = ""


class CheckIn(BaseModel):
    guestId: str
    arrived: bool = True


class InterpretRequest(BaseModel):
    text: str
    guests: list[dict]


# ----------------------------------------------------------------------------- helpers
def _require(eid: str, user: dict, perm: str) -> str:
    role = store.role_of(eid, user["email"])
    if not role:
        raise HTTPException(404, "Event not found, or you're not a member of it.")
    if not can(role, perm):
        raise HTTPException(403, f"Your role ({role}) can't do that.")
    return role


def _filter_state(state: dict, role: str) -> dict:
    s = copy.deepcopy(state)
    if not can(role, "view_private"):
        s["relationships"] = []  # feuds and organizer notes stay with owners and planners
    return s


def _event_payload(eid: str, user: dict) -> dict:
    role = store.role_of(eid, user["email"])
    data = store.get_state(eid)
    p = workflow.public(data.get("proposal"))
    if p and p.get("event"):
        p = {**p, "event": _filter_state(p["event"], role)}
    return {"meta": store.get_meta(eid), "role": role, "perms": allowed(role), "state": _filter_state(data["state"], role),
            "approved": data["approved"], "version": data["version"], "proposal": p,
            "plans": store.list_plans(eid)[:20], "members": store.list_members(eid), "workflow": workflow.mode(), "bus": bus.bus_name()}


# ----------------------------------------------------------------------------- system
@app.get("/api/v1/health")
def health():
    return {"status": "ok", "solver": "ortools-cp-sat", "storage": store.backend_name(), "agent": "langgraph",
            "rules": " > ".join(llm.providers() + ["patterns"]), "auth": ("cognito+demo" if auth.demo_allowed() else "cognito") if auth.cognito_enabled() else "demo",
            "workflow": workflow.mode(), "bus": "eventbridge" if bus.bus_name() else "log",
            "runtime": "aws-lambda" if os.environ.get("AWS_LAMBDA_FUNCTION_NAME") else "local"}


@app.get("/api/v1/agent/graph")
def agent_graph():
    return agent.graph_spec()


@app.get("/api/v1/roles")
def roles():
    return ROLES


@app.get("/api/v1/me")
def me(user: dict = Depends(auth.current_user)):
    events = []
    for idx in store.user_events(user["email"]):
        meta = store.get_meta(idx["eventId"])
        if meta:
            events.append({**meta, "role": idx["role"]})
    return {"user": user, "events": sorted(events, key=lambda e: e.get("date") or "", reverse=False)}


# stateless helpers kept for the solver playground
@app.post("/api/v1/solve")
def solve_plan(req: SolveRequest):
    return solve(req.state, req.previous, req.time_limit_seconds)


@app.post("/api/v1/rules/interpret")
def interpret(req: InterpretRequest):
    return rule_engine.interpret(req.text, req.guests)


# ----------------------------------------------------------------------------- events
@app.post("/api/v1/events")
def create_event(body: CreateEvent, user: dict = Depends(auth.current_user)):
    st = EventState(**body.state)  # validates the shape
    eid = store.create_event({"name": body.name.strip() or "Untitled event", "type": body.type, "date": body.date,
                              "venue": body.venue, "city": body.city}, user)
    r = solve(st, None, float(os.environ.get("SOLVER_TIME_LIMIT", "6")))
    store.put_state(eid, {"state": body.state, "approved": r["assignments"], "version": 1, "proposal": None})
    store.save_plan(eid, 1, r["assignments"], "Initial plan", user["email"])
    bus.publish(eid, "EVENT_CREATED", {"name": body.name, "type": body.type, "guests": len(body.state["guests"]),
                                       "violations": r["validation"]["hardViolations"]}, user["email"])
    return {"id": eid, **_event_payload(eid, user)}


@app.get("/api/v1/events/{eid}")
def get_event(eid: str, user: dict = Depends(auth.current_user)):
    _require(eid, user, "view")
    return _event_payload(eid, user)


@app.patch("/api/v1/events/{eid}")
def patch_event(eid: str, body: MetaPatch, user: dict = Depends(auth.current_user)):
    _require(eid, user, "edit")
    store.update_meta(eid, body.model_dump(exclude_none=True))
    return _event_payload(eid, user)


@app.delete("/api/v1/events/{eid}")
def delete_event(eid: str, user: dict = Depends(auth.current_user)):
    _require(eid, user, "delete")
    store.delete_event(eid)
    return {"deleted": eid}


@app.put("/api/v1/events/{eid}/state")
def put_state(eid: str, body: StatePut, user: dict = Depends(auth.current_user)):
    _require(eid, user, "edit")
    EventState(**body.state)
    data = store.get_state(eid)
    if data.get("proposal") and data["proposal"]["status"] in ("VALIDATING", "AWAITING_APPROVAL"):
        raise HTTPException(409, "Approve or reject the pending change before editing.")
    keep_rel = data["state"]["relationships"]
    data["state"] = body.state
    if not body.state.get("relationships") and keep_rel and not can(store.role_of(eid, user["email"]), "view_private"):
        data["state"]["relationships"] = keep_rel
    store.put_state(eid, data)
    v = validate(EventState(**body.state), data["approved"])
    bus.publish(eid, "GUEST_LIST_UPDATED", {"reason": body.reason, "guests": len(body.state["guests"]), "unassigned": v["unassigned"],
                                            "violations": v["hardViolations"]}, user["email"])
    return _event_payload(eid, user)


@app.post("/api/v1/events/{eid}/replan")
def replan(eid: str, user: dict = Depends(auth.current_user)):
    _require(eid, user, "edit")
    data = store.get_state(eid)
    r = solve(EventState(**data["state"]), data["approved"], float(os.environ.get("SOLVER_TIME_LIMIT", "6")))
    old, new = data["approved"], r["assignments"]
    d = {"moved": [[g, old[g], t] for g, t in new.items() if g in old and old[g] != t], "added": [[g, t] for g, t in new.items() if g not in old],
         "removed": [[g, t] for g, t in old.items() if g not in new]}
    d["unchanged"] = len(new) - len(d["moved"]) - len(d["added"])
    reasons = {g: "Re-planned after edits" for g, *_ in d["moved"]} | {g: f"Seated at {t}" for g, t in d["added"]}
    try:
        p = workflow.create(eid, user, "replan", "Re-plan after edits", "Re-planned after guest list or venue edits",
                            data["state"], r, d, reasons)
    except RuntimeError as e:
        raise HTTPException(409, str(e))
    return {"proposal": p, **_event_payload(eid, user)}


@app.post("/api/v1/events/{eid}/agent")
def agent_turn(eid: str, body: ChatRequest, user: dict = Depends(auth.current_user)):
    role = _require(eid, user, "agent")
    data = store.get_state(eid)
    out = agent.run(body.message, data["state"], data["approved"], body.history)
    pending = data.get("proposal") if data.get("proposal") and data["proposal"]["status"] in ("VALIDATING", "AWAITING_APPROVAL") else None
    if out.get("action") in ("approve", "reject"):
        if not can(role, "approve"):
            out["reply"] = "Only an owner or planner can approve or reject changes."
        elif not pending:
            out["reply"] = "There is nothing waiting for approval."
        else:
            res = workflow.decide(eid, pending["id"], user, out["action"] == "approve")
            out["reply"] = {"APPROVED": "Approved. The new plan is live.", "REJECTED": "Rejected. The approved plan stays as it was."}.get(res["status"], f"Decision recorded ({res['status'].lower()}).")
        out.pop("proposal", None); out.pop("event", None)
    elif out.get("proposal"):
        if pending:
            out["reply"] = f"First approve or reject the pending change ({pending['label']}), then tell me again."
            out.pop("proposal", None)
        else:
            prop = out.pop("proposal")
            bus.publish(eid, bus.INTENT_EVENTS.get(out["intent"], "CHANGE_REPORTED"), {"message": body.message[:300], "label": prop["label"]}, user["email"])
            try:
                out["proposal"] = workflow.create(eid, user, out["intent"], prop["label"], prop["note"], out.pop("event"), prop["r"], prop["d"], prop["reasons"])
            except RuntimeError as e:
                out["reply"] = str(e)
        out.pop("event", None)
    out["eventState"] = _event_payload(eid, user)
    return out


@app.post("/api/v1/events/{eid}/proposal/approve")
def approve(eid: str, body: Decision, user: dict = Depends(auth.current_user)):
    _require(eid, user, "approve")
    try:
        res = workflow.decide(eid, body.proposalId, user, True)
    except (LookupError, RuntimeError) as e:
        raise HTTPException(409, str(e))
    return {**res, **_event_payload(eid, user)}


@app.post("/api/v1/events/{eid}/proposal/reject")
def reject(eid: str, body: Decision, user: dict = Depends(auth.current_user)):
    _require(eid, user, "approve")
    try:
        res = workflow.decide(eid, body.proposalId, user, False)
    except (LookupError, RuntimeError) as e:
        raise HTTPException(409, str(e))
    return {**res, **_event_payload(eid, user)}


@app.post("/api/v1/events/{eid}/checkin")
def checkin(eid: str, body: CheckIn, user: dict = Depends(auth.current_user)):
    _require(eid, user, "checkin")
    data = store.get_state(eid)
    g = next((g for g in data["state"]["guests"] if g["id"] == body.guestId), None)
    if not g:
        raise HTTPException(404, "Guest not found")
    g["checkedIn"] = time.time() if body.arrived else None
    store.put_state(eid, data)
    bus.publish(eid, "GUEST_CHECKED_IN" if body.arrived else "GUEST_CHECKIN_UNDONE", {"guestId": g["id"], "name": g["name"], "table": data["approved"].get(g["id"])}, user["email"])
    return {"guestId": g["id"], "checkedIn": g["checkedIn"], "table": data["approved"].get(g["id"])}


@app.get("/api/v1/events/{eid}/activity")
def get_activity(eid: str, user: dict = Depends(auth.current_user)):
    role = _require(eid, user, "view")
    items = store.activity(eid)
    if not can(role, "view_private"):  # don't show what organizers typed to the agent
        for i in items:
            i["detail"].pop("message", None)
    return items


# ----------------------------------------------------------------------------- team
@app.post("/api/v1/events/{eid}/members")
def add_member(eid: str, body: MemberIn, user: dict = Depends(auth.current_user)):
    _require(eid, user, "team")
    if body.role not in ROLES:
        raise HTTPException(400, f"Role must be one of {', '.join(ROLES)}")
    if "@" not in body.email:
        raise HTTPException(400, "Enter an email address")
    if auth.is_demo(user["email"]) != auth.is_demo(body.email.lower()):  # demo sandboxes and real events never mix
        raise HTTPException(400, "Demo workspaces can only include demo team members." if auth.is_demo(user["email"]) else "Demo identities can't join real events.")
    store.set_member(eid, body.email, body.role, body.name)
    bus.publish(eid, "MEMBER_ADDED", {"email": body.email.lower(), "role": body.role}, user["email"])
    return store.list_members(eid)


@app.delete("/api/v1/events/{eid}/members/{email}")
def remove_member(eid: str, email: str, user: dict = Depends(auth.current_user)):
    _require(eid, user, "team")
    members = store.list_members(eid)
    if email.lower() == user["email"] and sum(m["role"] == "owner" for m in members) == 1:
        raise HTTPException(400, "You're the only owner. Make someone else an owner first.")
    store.remove_member(eid, email)
    bus.publish(eid, "MEMBER_REMOVED", {"email": email.lower()}, user["email"])
    return store.list_members(eid)


# ----------------------------------------------------------------------------- Lambda entry
_http = Mangum(app, lifespan="off")


def handler(event, context):
    if isinstance(event, dict) and "sitra_step" in event:  # AWS Step Functions task
        return workflow.step(event)
    return _http(event, context)
