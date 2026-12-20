"""SITRA API: seating optimisation, rule interpretation, plan history.
Runs locally with uvicorn and on AWS Lambda through Mangum (handler = main.handler)."""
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

import llm  # noqa: E402

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from mangum import Mangum
from pydantic import BaseModel

import agent
import rules as rule_engine
import store
from models import EventState, SolveRequest
from solver import solve, validate

app = FastAPI(title="SITRA API", version="0.3.0")
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])


class InterpretRequest(BaseModel):
    text: str
    guests: list[dict]


class ChatRequest(BaseModel):
    message: str
    event: dict
    approved: dict = {}
    history: list[dict] = []


class PlanRecord(BaseModel):
    event_id: str = "mehta-patil"
    kind: str = "PLAN"  # PLAN or AUDIT
    payload: dict


@app.get("/api/v1/health")
def health():
    return {"status": "ok", "solver": "ortools-cp-sat", "storage": store.backend_name(),
            "rules": " → ".join(llm.providers() + ["patterns"]),
            "agent": "langgraph",
            "runtime": "aws-lambda" if os.environ.get("AWS_LAMBDA_FUNCTION_NAME") else "local"}


@app.post("/api/v1/solve")
def solve_plan(req: SolveRequest):
    """Initial plan when `previous` is empty; minimum-disruption re-plan when it holds the approved plan."""
    return solve(req.state, req.previous, req.time_limit_seconds)


@app.post("/api/v1/validate")
def validate_plan(body: dict):
    return validate(EventState(**body["state"]), body["assignments"])


@app.post("/api/v1/rules/interpret")
def interpret(req: InterpretRequest):
    return rule_engine.interpret(req.text, req.guests)


@app.post("/api/v1/agent/chat")
def agent_chat(req: ChatRequest):
    """One conversational turn through the LangGraph agent. Changes come back as a proposal, never applied."""
    return agent.run(req.message, req.event, req.approved, req.history)


@app.get("/api/v1/agent/graph")
def agent_graph():
    return agent.graph_spec()


@app.post("/api/v1/records")
def save_record(rec: PlanRecord):
    return store.put(rec.event_id, rec.kind, rec.payload)


@app.get("/api/v1/records/{event_id}")
def list_records(event_id: str, kind: str | None = None):
    return store.list_items(event_id, kind)


handler = Mangum(app, lifespan="off")
