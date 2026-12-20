"""SITRA seating agent, built as a LangGraph state graph.

    understand ──► resolve ──┬─► clarify ─────────────────────────────┐
                             ├─► answer ──────────────────────────────┤
                             ├─► decide (approve / reject) ───────────┤
                             └─► apply ─► optimize ─► validate ─► explain ─► respond ─► END

* understand: Amazon Bedrock (Converse) turns the message, with recent conversation as context,
  into an intent + arguments. If Bedrock is unavailable it falls back to Sarvam AI, and if neither
  answers, a deterministic pattern parser does it.
* resolve:    names and table numbers are matched against the real guest list. Ambiguous or
  unknown names become a clarifying question; the agent never guesses a person.
* apply:      the change is made on a copy of the event (the approved plan is never touched).
* optimize:   OR-Tools CP-SAT re-plans with a penalty on every guest it moves.
* validate:   an independent checker re-verifies every hard rule.
* explain:    reasons per moved guest, built only from solver facts.
Nothing is committed here: the result is a proposal that the organizer approves or rejects.
"""
from __future__ import annotations

import copy
import json
import math
import os
import re
import time
from typing import Any, Optional, TypedDict

from langgraph.graph import END, START, StateGraph

from models import EventState
from solver import solve

import llm

CHANGE_INTENTS = {"add_rule", "cancel", "close_table", "open_table", "heater_off", "heater_on", "walk_ins", "wheelchair", "feels_cold"}
NUMBERS = {"one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7, "eight": 8, "nine": 9, "ten": 10, "a couple of": 2, "a few": 3}


class AgentState(TypedDict, total=False):
    message: str
    history: list[dict]
    event: dict
    approved: dict
    intent: str
    args: dict
    engine: str
    clarify: list[str]
    resolved: dict
    new_event: dict
    label: str
    change_note: str
    result: dict
    diff: dict
    reasons: dict
    reply: str
    action: Optional[str]
    trace: list[dict]


# ----------------------------------------------------------------------------- helpers
def _norm(name: str) -> str:
    n = re.sub(r"\s*\(child\)", "", name.lower())
    return re.sub(r"^(mr\.?|mrs\.?|ms\.?|dr\.?|uncle|aunty|aunt|dada|dadi|nana|nani)\s+", "", n).strip()


def _accepted(event: dict) -> list[dict]:
    return [g for g in event["guests"] if g.get("rsvp") == "accepted"]


def resolve_name(phrase: str, guests: list[dict]) -> list[dict]:
    p = phrase.strip().lower().strip(".,!?'\"")
    p = re.sub(r"'s$", "", p)
    exact = [g for g in guests if g["name"].lower() == p or _norm(g["name"]) == _norm(p)]
    if exact:
        return exact
    q = _norm(p)
    return [g for g in guests if q and q in g["name"].lower()]


def names_in_text(text: str, guests: list[dict]) -> list[dict]:
    """Guests whose full name (without title) appears in the text, longest match first."""
    t = text.lower()
    hits = [g for g in guests if _norm(g["name"]) and _norm(g["name"]) in t]
    hits.sort(key=lambda g: -len(_norm(g["name"])))
    out, seen = [], set()
    for g in hits:
        if not any(_norm(g["name"]) in _norm(s["name"]) for s in out) and g["id"] not in seen:
            out.append(g)
            seen.add(g["id"])
    return out


def compute_warmth(event: dict) -> None:
    hall = event["hall"]
    if hall.get("winter") is False:  # indoor / non-winter event: every table is comfortable
        for t in event["tables"]:
            t["warmth"] = 1.0
        return
    for t in event["tables"]:
        heat = 0.0
        for h in event["heaters"]:
            if not h["on"]:
                continue
            d = math.hypot(t["x"] - h["x"], t["y"] - h["y"])
            heat += max(0.0, 1 - d / (6 if h["kind"] == "patio" else 5))
        door = hall["entrance"]
        draught = max(0.0, 1 - math.hypot(t["x"] - door["x"], t["y"] - door["y"]) / 9)
        t["warmth"] = round(max(0.0, min(1.0, heat * 0.75 - draught * 0.9 + 0.15)), 2)


def _trace(state: AgentState, node: str, t0: float, note: str = "") -> list[dict]:
    return (state.get("trace") or []) + [{"node": node, "ms": int((time.perf_counter() - t0) * 1000), "note": note}]


# ----------------------------------------------------------------------------- understanding
PROMPT = """You are the intent parser for SITRA, a wedding seating assistant. Read the organizer's latest
message (earlier turns are context) and return ONLY JSON: {"intent": <one of the intents>, "args": {...}}.

Intents and args:
- add_rule: {"rules":[{"a":"<name as written>","b":"<name as written>","type":"conflict"|"prefer"}]}  (apart/never together = conflict; together = prefer)
- cancel: {"names":["<name>"], "whole_family": true|false}
- close_table / open_table: {"table": <number>}
- heater_off / heater_on: {"heater": "<id like H3, or empty>", "near_table": <number or null>}
- walk_ins: {"count": <number>, "names": ["<name>", ...]}
- wheelchair / feels_cold: {"names":["<name>"]}
- where_is: {"names":["<name>"]}
- who_at_table: {"table": <number>}
- meals: {"meal": "<meal type or empty>"}
- cold_tables: {}
- summary: {}
- approve / reject: {}
- help: {}
- unknown: {}
Copy names exactly as the organizer wrote them. Never invent names."""


def understand_llm(message: str, history: list[dict]) -> tuple[dict, str]:
    convo = "\n".join(f"{h['role']}: {h['text']}" for h in history[-6:])
    data, provider = llm.complete_json(f"{PROMPT}\n\nConversation so far:\n{convo}\n\nLatest message: {message}")
    if "intent" not in data:
        raise ValueError("bad intent JSON")
    return {"intent": data["intent"], "args": data.get("args") or {}}, provider


def understand_patterns(message: str) -> dict:
    m = message.strip()
    low = m.lower()
    if re.match(r"^(approve|yes|yep|confirm|go ahead|looks good|do it|ok(ay)?)\b", low):
        return {"intent": "approve", "args": {}}
    if re.match(r"^(reject|no|nope|undo|don'?t|cancel that|discard)\b", low):
        return {"intent": "reject", "args": {}}
    rules = []
    for part in re.split(r"(?<!\bMr)(?<!\bMrs)(?<!\bMs)(?<!\bDr)\.(?:\s|$)|[;\n]|\band also\b", m):
        r = re.search(r"(?:keep|seat|put|place)\s+(.+?)\s+(?:and|&|with)\s+(.+?)\s+(apart|separate|separately|away|together|at the same table)\b", part, re.I)
        if r:
            rules.append({"a": r.group(1), "b": r.group(2), "type": "prefer" if re.search("together|same", r.group(3), re.I) else "conflict"})
        r2 = re.search(r"(?:don'?t|do not|never)\s+(?:seat|put|place)\s+(.+?)\s+(?:with|next to|near)\s+(.+?)(?:[.!?]|$)", part, re.I)
        if r2:
            rules.append({"a": r2.group(1), "b": r2.group(2), "type": "conflict"})
    if rules:
        return {"intent": "add_rule", "args": {"rules": rules}}
    tnum = re.search(r"\btable\s*#?\s*(\d+)|\bT(\d+)\b", m)
    table = int(tnum.group(1) or tnum.group(2)) if tnum else None
    if "heater" in low:
        hid = re.search(r"\bH(\d+)\b", m)
        on = re.search(r"\b(back on|fixed|working again|restored|turn(ed)? on|switch(ed)? on)\b", low) and not re.search(r"\b(not|stopped|isn'?t|no longer)\b", low)
        return {"intent": "heater_on" if on else "heater_off", "args": {"heater": f"H{hid.group(1)}" if hid else "", "near_table": table}}
    if table is not None and re.search(r"\b(who|guests)\b.*\b(at|on)\b", low):
        return {"intent": "who_at_table", "args": {"table": table}}
    if table is not None and re.search(r"\b(re-?open|open again|usable again|available again)\b", low):
        return {"intent": "open_table", "args": {"table": table}}
    if table is not None and re.search(r"\b(close|closed|unavailable|leak|leaking|broken|remove|can'?t use|out of service)\b", low):
        return {"intent": "close_table", "args": {"table": table}}
    w = re.search(r"\b(\d+|one|two|three|four|five|six|seven|eight|nine|ten|a couple of|a few)\s+(?:more\s+|extra\s+|unexpected\s+|new\s+)*(?:walk-?in\s+)?(?:guests|people|relatives|walk-?ins)\b", low)
    if w and re.search(r"\b(arriv|came|come|turn(ed)? up|show(ed)? up|walk|extra|unexpected|more|add)\w*", low):
        n = w.group(1)
        return {"intent": "walk_ins", "args": {"count": int(n) if n.isdigit() else NUMBERS.get(n, 2)}}
    if re.search(r"\bwheel ?chair\b", low):
        return {"intent": "wheelchair", "args": {"names": [], "text": m}}
    if re.search(r"\b(feels? (the )?cold|is cold|freezing|shivering|needs? (a )?warm)\b", low):
        return {"intent": "feels_cold", "args": {"names": [], "text": m}}
    if re.search(r"\b(cancel+ed|cancel|can'?t come|cannot come|won'?t come|not coming|dropped out|declined|backed out|stuck in fog|missed (the|their) (train|flight))\b", low):
        return {"intent": "cancel", "args": {"names": [], "whole_family": bool(re.search(r"\b(family|household|all of them|whole)\b", low)), "text": m}}
    if re.search(r"\b(where('?s| is| are)|find|seat(ed)? where|which table)\b", low):
        return {"intent": "where_is", "args": {"names": [], "text": m}}
    if re.search(r"\b(meal|meals|jain|veg|vegan|non-?veg|catering|food)\b", low):
        meal = re.search(r"\b(jain|vegan|non-?veg|vegetarian|veg|child)\b", low)
        return {"intent": "meals", "args": {"meal": meal.group(1) if meal else ""}}
    if re.search(r"\b(cold|chilly|draught|draft|warm(est)?)\b", low):
        return {"intent": "cold_tables", "args": {}}
    if re.search(r"\b(status|summary|overview|how many|how's it|how is it)\b", low):
        return {"intent": "summary", "args": {}}
    if re.search(r"\b(help|what can you|how do i|hi|hello|namaste)\b", low):
        return {"intent": "help", "args": {}}
    return {"intent": "unknown", "args": {}}


def node_understand(state: AgentState) -> AgentState:
    t0 = time.perf_counter()
    engine = "patterns"
    parsed = None
    if llm.providers():
        try:
            parsed, engine = understand_llm(state["message"], state.get("history") or [])
        except Exception as e:  # no model access / verification pending / bad JSON: fall back, never fail
            engine = f"patterns ({e})"
    if not parsed or parsed.get("intent") == "unknown":
        p = understand_patterns(state["message"])
        if not parsed or p["intent"] != "unknown":
            parsed = p
    args = dict(parsed.get("args") or {})
    args.setdefault("text", state["message"])
    return {"intent": parsed["intent"], "args": args, "engine": engine,
            "trace": _trace(state, "understand", t0, f"{parsed['intent']} via {engine.split(' ')[0]}")}


# ----------------------------------------------------------------------------- resolution
def _people(args: dict, guests: list[dict], clarify: list[str]) -> list[dict]:
    named = []
    for n in args.get("names") or []:
        fam = re.match(r"^(?:the\s+)?(.+?)\s+(?:family|household|parivar|ke ghar wale|log)$", n.strip(), re.I)
        if fam:  # "Kulkarni family" -> every household with that surname (or a clarification if several)
            sur = fam.group(1).strip().lower()
            hh = {g["household"] for g in guests if _norm(g["name"]).split(" ")[-1] == sur}
            if len(hh) == 1:
                args["whole_family"] = True
                named.append(next(g["name"] for g in guests if g["household"] in hh))
            elif len(hh) > 1:
                clarify.append(f"There are {len(hh)} {fam.group(1).strip().title()} families. Name one person from the family you mean.")
            else:
                clarify.append(f"I couldn't find a {fam.group(1).strip().title()} family on the guest list.")
        else:
            named.append(n)
    if not named and clarify:
        return []
    found: list[dict] = []
    for n in named:
        hits = resolve_name(n, guests)
        if len(hits) == 1:
            found.append(hits[0])
        elif len(hits) > 1:
            fam = {g["household"] for g in hits}
            if args.get("whole_family") and len(fam) == 1:
                found.extend(hits)
            else:
                clarify.append(f"“{n}” could be {len(hits)} guests: {', '.join(g['name'] for g in hits[:4])}{'…' if len(hits) > 4 else ''}. Which one?")
        else:
            clarify.append(f"I couldn't find “{n}” on the guest list.")
    if not named:
        found = names_in_text(args.get("text", ""), guests)
        if not found:
            # surname + "family" (e.g. "the Bhat family cancelled")
            fam = re.search(r"\b([A-Z][a-z]+)s?\s+(?:family|household)", args.get("text", ""))
            if fam:
                sur = fam.group(1).lower()
                hh = {g["household"] for g in guests if _norm(g["name"]).split(" ")[-1] == sur}
                if len(hh) == 1:
                    found = [g for g in guests if g["household"] in hh]
                elif len(hh) > 1:
                    clarify.append(f"There are {len(hh)} {fam.group(1)} families. Name one person from the family you mean.")
    return found


def node_resolve(state: AgentState) -> AgentState:
    t0 = time.perf_counter()
    intent, args, event = state["intent"], state["args"], state["event"]
    guests = _accepted(event)
    clarify: list[str] = []
    resolved: dict[str, Any] = {}
    if intent == "add_rule":
        pairs = []
        for r in args.get("rules", []):
            A, B = resolve_name(r["a"], guests), resolve_name(r["b"], guests)
            for label, hits in ((r["a"], A), (r["b"], B)):
                if not hits:
                    clarify.append(f"I couldn't find “{label}” on the guest list.")
                elif len(hits) > 1:
                    clarify.append(f"“{label}” could be {len(hits)} guests: {', '.join(h['name'] for h in hits[:4])}{'…' if len(hits) > 4 else ''}. Which one?")
            if len(A) == 1 and len(B) == 1:
                pairs.append({"a": A[0], "b": B[0], "type": r["type"]})
        resolved["pairs"] = pairs
        if not pairs and not clarify:
            clarify.append("Tell me who should sit apart or together, e.g. “keep Uncle Rajesh Patil and Mr. Anil Mehta apart”.")
    elif intent in ("cancel", "wheelchair", "feels_cold", "where_is"):
        people = _people(args, guests if intent != "where_is" else event["guests"], clarify)
        if intent == "cancel" and args.get("whole_family") and people:
            hh = {g["household"] for g in people}
            people = [g for g in guests if g["household"] in hh]
        resolved["people"] = people
        if not people and not clarify:
            clarify.append("Which guest do you mean? Say their full name.")
    elif intent in ("close_table", "open_table", "who_at_table"):
        tid = f"T{args.get('table')}" if args.get("table") is not None else None
        table = next((t for t in event["tables"] if t["id"] == tid), None)
        if not table:
            clarify.append("Which table number?" if tid is None else f"There's no {tid} in this hall.")
        elif intent == "close_table" and not table["active"]:
            clarify.append(f"{tid} is already closed.")
        elif intent == "open_table" and table["active"]:
            clarify.append(f"{tid} is already open.")
        resolved["table"] = table
    elif intent in ("heater_off", "heater_on"):
        want_on = intent == "heater_on"
        hid = (args.get("heater") or "").upper()
        cands = [h for h in event["heaters"] if h["on"] != want_on]
        heater = next((h for h in cands if h["id"] == hid), None) if hid else None
        if not heater and args.get("near_table"):
            t = next((t for t in event["tables"] if t["id"] == f"T{args['near_table']}"), None)
            if t and cands:
                heater = min(cands, key=lambda h: math.hypot(h["x"] - t["x"], h["y"] - t["y"]))
        if not heater and cands and not hid:
            if want_on:
                heater = cands[0]
            else:  # the running heater that warms the most cold-sensitive guests
                approved = state.get("approved") or {}
                tables = {t["id"]: t for t in event["tables"]}
                cold_at: dict[str, int] = {}
                for g in guests:
                    if g.get("feelsCold") and approved.get(g["id"]):
                        cold_at[approved[g["id"]]] = cold_at.get(approved[g["id"]], 0) + 1
                heater = max(cands, key=lambda h: sum(c for tid, c in cold_at.items() if math.hypot(tables[tid]["x"] - h["x"], tables[tid]["y"] - h["y"]) < 5))
        if not heater:
            clarify.append(f"I couldn't find {'that heater' if hid else 'a heater'} to switch {'on' if want_on else 'off'}.")
        resolved["heater"] = heater
    elif intent == "walk_ins":
        n = int(args.get("count") or 0)
        if n <= 0 or n > 40:
            clarify.append("How many extra guests arrived?")
        resolved["count"] = n
    return {"clarify": clarify, "resolved": resolved, "trace": _trace(state, "resolve", t0, f"{len(clarify)} question(s)" if clarify else "ok")}


def route_after_resolve(state: AgentState) -> str:
    if state.get("clarify"):
        return "clarify"
    i = state["intent"]
    if i in CHANGE_INTENTS:
        return "apply"
    if i in ("approve", "reject"):
        return "decide"
    return "answer"


# ----------------------------------------------------------------------------- branches
def node_clarify(state: AgentState) -> AgentState:
    t0 = time.perf_counter()
    return {"reply": " ".join(state["clarify"]), "trace": _trace(state, "clarify", t0)}


def node_decide(state: AgentState) -> AgentState:
    t0 = time.perf_counter()
    a = state["intent"]
    return {"action": a, "reply": "Approved. That plan is now the live seating." if a == "approve" else "Rejected. The approved plan stays as it was.",
            "trace": _trace(state, "decide", t0, a)}


def node_answer(state: AgentState) -> AgentState:
    t0 = time.perf_counter()
    event, approved, intent, r = state["event"], state.get("approved") or {}, state["intent"], state.get("resolved") or {}
    tables = {t["id"]: t for t in event["tables"]}
    guests = _accepted(event)
    if intent == "where_is":
        lines = []
        for g in r.get("people", []):
            if g.get("rsvp") != "accepted":
                lines.append(f"{g['name']} has cancelled.")
            elif approved.get(g["id"]):
                t = tables[approved[g["id"]]]
                lines.append(f"{g['name']} is at {t['name']} ({round(t['warmth'] * 100)}% warmth{', near the stage' if t['stageDist'] == 0 else ''}).")
            else:
                lines.append(f"{g['name']} doesn't have a seat yet.")
        reply = " ".join(lines)
    elif intent == "who_at_table":
        t = r["table"]
        at = [g["name"] for g in guests if approved.get(g["id"]) == t["id"]]
        reply = f"{t['name']} is closed." if not t["active"] else f"{t['name']} has {len(at)} of {t['capacity']}: {', '.join(at)}." if at else f"{t['name']} is empty."
    elif intent == "meals":
        counts: dict[str, int] = {}
        for g in guests:
            if approved.get(g["id"]):
                counts[g["meal"]] = counts.get(g["meal"], 0) + 1
        want = (state["args"].get("meal") or "").lower()
        if want:
            key = next((k for k in counts if want.replace("-", "") in k.lower().replace("-", "")), None)
            reply = f"{counts.get(key, 0)} {key or want} meals are needed." if key else f"No {want} meals are needed."
        else:
            reply = "Meals: " + ", ".join(f"{v} {k}" for k, v in sorted(counts.items(), key=lambda kv: -kv[1])) + "."
    elif intent == "cold_tables":
        cold = sorted([t for t in event["tables"] if t["active"]], key=lambda t: t["warmth"])[:4]
        reply = "Coldest tables: " + ", ".join(f"{t['id']} ({round(t['warmth'] * 100)}%)" for t in cold) + ". I keep grandparents, children and anyone who feels the cold away from these."
    elif intent == "summary":
        on = sum(h["on"] for h in event["heaters"])
        reply = (f"{len(guests)} confirmed guests on {sum(t['active'] for t in event['tables'])} tables. "
                 f"{on} of {len(event['heaters'])} heaters running. Every hard rule is checked before anything is approved.")
    elif intent == "help":
        reply = ("Tell me what changed and I'll re-plan: “heater near table 4 tripped”, “the Bhat family cancelled”, "
                 "“close table 7”, “5 extra guests arrived”, “Om Joshi needs a wheelchair”, “keep Rajesh Patil and Anil Mehta apart”. "
                 "Ask “where is Dadi Savitri Mehta?” or “how many Jain meals?”. Say “approve” or “reject” for a proposal.")
    else:
        reply = "I didn't catch that. Try “the heater near table 3 tripped” or “where is Amit Patil sitting?”."
    return {"reply": reply, "trace": _trace(state, "answer", t0, intent)}


def node_apply(state: AgentState) -> AgentState:
    t0 = time.perf_counter()
    ev = copy.deepcopy(state["event"])
    intent, r, args = state["intent"], state["resolved"], state["args"]
    byid = {g["id"]: g for g in ev["guests"]}
    if intent == "add_rule":
        for p in r["pairs"]:
            ev["relationships"].append({"a": p["a"]["id"], "b": p["b"]["id"], "type": p["type"], "weight": 9, "note": "Organizer rule"})
        label = "Rule: " + "; ".join(f"{p['a']['name']} {'apart from' if p['type'] == 'conflict' else 'with'} {p['b']['name']}" for p in r["pairs"])
        note = "; ".join(f"{p['a']['name']} and {p['b']['name']} {'must not share a table' if p['type'] == 'conflict' else 'should sit together'}" for p in r["pairs"])
    elif intent == "cancel":
        for g in r["people"]:
            byid[g["id"]]["rsvp"] = "declined"
        names = [g["name"] for g in r["people"]]
        label = f"{len(names)} guest{'s' if len(names) > 1 else ''} cancelled"
        note = f"{', '.join(names[:4])}{'…' if len(names) > 4 else ''} cancelled"
    elif intent == "close_table":
        next(t for t in ev["tables"] if t["id"] == r["table"]["id"])["active"] = False
        label, note = f"{r['table']['id']} unavailable", f"{r['table']['name']} closed"
    elif intent == "open_table":
        next(t for t in ev["tables"] if t["id"] == r["table"]["id"])["active"] = True
        label, note = f"{r['table']['id']} reopened", f"{r['table']['name']} reopened"
    elif intent in ("heater_off", "heater_on"):
        h = next(h for h in ev["heaters"] if h["id"] == r["heater"]["id"])
        h["on"] = intent == "heater_on"
        compute_warmth(ev)
        label, note = f"Heater {h['id']} {'back on' if h['on'] else 'tripped'}", f"Heater {h['id']} {'is back on' if h['on'] else 'tripped'}"
    elif intent == "walk_ins":
        base = len(ev["guests"])
        hh = f"HW{base}"
        for k in range(r["count"]):
            ev["guests"].append({"id": f"W{base + k + 1}", "name": f"Walk-in guest {base + k + 1 - len(state['event']['guests'])}",
                                 "household": hh if k < 2 else f"{hh}-{k}", "side": "groom" if k % 2 else "bride", "rsvp": "accepted",
                                 "age": "adult", "wheelchair": False, "feelsCold": False, "meal": "Vegetarian"})
        label, note = f"{r['count']} walk-in guests", f"{r['count']} unexpected guests arrived (the first two seated together)"
    elif intent in ("wheelchair", "feels_cold"):
        for g in r["people"]:
            byid[g["id"]]["wheelchair" if intent == "wheelchair" else "feelsCold"] = True
            if intent == "wheelchair":
                byid[g["id"]]["feelsCold"] = True
        names = ", ".join(g["name"] for g in r["people"])
        label = f"{names} {'needs wheelchair access' if intent == 'wheelchair' else 'feels the cold'}"
        note = label
    else:
        label, note = "Change", "Change applied"
    return {"new_event": ev, "label": label, "change_note": note, "trace": _trace(state, "apply", t0, label)}


def node_optimize(state: AgentState) -> AgentState:
    t0 = time.perf_counter()
    # heater changes put comfort first: moving someone is cheaper than leaving them in the cold
    weight = 5 if state["intent"] in ("heater_off", "heater_on", "feels_cold") else 10
    res = solve(EventState(**state["new_event"]), state.get("approved") or None, float(os.environ.get("SOLVER_TIME_LIMIT", "6")), disrupt_weight=weight)
    return {"result": res, "trace": _trace(state, "optimize", t0, f"{res['status']}{' optimal' if res.get('optimal') else ''}")}


def node_validate(state: AgentState) -> AgentState:
    t0 = time.perf_counter()
    old, new = state.get("approved") or {}, state["result"]["assignments"]
    moved = [[g, old[g], t] for g, t in new.items() if g in old and old[g] != t]
    added = [[g, t] for g, t in new.items() if g not in old]
    removed = [[g, t] for g, t in old.items() if g not in new]
    diff = {"moved": moved, "added": added, "removed": removed, "unchanged": len(new) - len(moved) - len(added)}
    v = state["result"]["validation"]
    return {"diff": diff, "trace": _trace(state, "validate", t0, f"{v['hardViolations']} violations")}


def node_explain(state: AgentState) -> AgentState:
    t0 = time.perf_counter()
    ev, d = state["new_event"], state["diff"]
    tables = {t["id"]: t for t in ev["tables"]}
    old_tables = {t["id"]: t for t in state["event"]["tables"]}
    byid = {g["id"]: g for g in ev["guests"]}
    conflicted = {r["a"] for r in ev["relationships"] if r["type"] == "conflict"} | {r["b"] for r in ev["relationships"] if r["type"] == "conflict"}
    reasons = {}
    for g, a, b in d["moved"]:
        guest, ta, tb = byid[g], tables.get(a), tables[b]
        if ta and not ta["active"]:
            reasons[g] = f"{a} was closed"
        elif guest.get("wheelchair") and tb["accessible"] and ta and not ta["accessible"]:
            reasons[g] = "Moved to an accessible table"
        elif guest.get("feelsCold") and ta and tb["warmth"] > ta["warmth"]:
            reasons[g] = f"Warmer table ({round(ta['warmth'] * 100)}% → {round(tb['warmth'] * 100)}%)"
        elif g in conflicted:
            reasons[g] = "Kept apart from a conflicting guest"
        else:
            reasons[g] = "Made room while keeping the household together"
    for g, t in d["added"]:
        reasons[g] = f"Seated at {t} ({round(tables[t]['warmth'] * 100)}% warmth)"
    res = state["result"]
    ok = res["validation"]["hardViolations"] == 0 and res["status"] == "FEASIBLE"
    if res["status"] != "FEASIBLE":
        return {"reasons": {}, "reply": f"{state['change_note']}, but I can't find a valid seating: {res['validation']['issues'][0]} Nothing has changed.",
                "trace": _trace(state, "explain", t0, "infeasible")}
    cold = [g for g in ev["guests"] if g.get("feelsCold") and g.get("rsvp") == "accepted" and g["id"] in res["assignments"]]
    warm = sum(1 for g in cold if tables[res["assignments"][g["id"]]]["warmth"] >= 0.5)
    moved = len(d["moved"])
    reply = (f"{state['change_note']}. "
             + (f"I re-planned: {moved} guest{'s' if moved != 1 else ''} move, {d['unchanged']} stay put"
                + (f", {len(d['added'])} newly seated" if d["added"] else "") + ". "
                if moved or d["added"] else "No one needs to move. ")
             + (f"{warm} of {len(cold)} cold-sensitive guests are at warm tables. " if state["intent"] in ("heater_off", "heater_on") and cold else "")
             + ("Every hard rule still holds. " if ok else f"Warning: {res['validation']['issues'][0]}. ")
             + "Say approve or reject.")
    return {"reasons": reasons, "reply": reply, "trace": _trace(state, "explain", t0, f"{moved} moved")}


def node_respond(state: AgentState) -> AgentState:
    t0 = time.perf_counter()
    return {"trace": _trace(state, "respond", t0)}


def build_graph():
    g = StateGraph(AgentState)
    for name, fn in [("understand", node_understand), ("resolve", node_resolve), ("clarify", node_clarify),
                     ("answer", node_answer), ("decide", node_decide), ("apply", node_apply),
                     ("optimize", node_optimize), ("validate", node_validate), ("explain", node_explain),
                     ("respond", node_respond)]:
        g.add_node(name, fn)
    g.add_edge(START, "understand")
    g.add_edge("understand", "resolve")
    g.add_conditional_edges("resolve", route_after_resolve, {"clarify": "clarify", "answer": "answer", "decide": "decide", "apply": "apply"})
    g.add_edge("apply", "optimize")
    g.add_edge("optimize", "validate")
    g.add_edge("validate", "explain")
    for n in ("clarify", "answer", "decide", "explain"):
        g.add_edge(n, "respond")
    g.add_edge("respond", END)
    return g.compile()


GRAPH = build_graph()


def run(message: str, event: dict, approved: dict, history: list[dict]) -> dict:
    out = GRAPH.invoke({"message": message, "event": event, "approved": approved, "history": history, "trace": []})
    resp = {"reply": out.get("reply", ""), "intent": out.get("intent"), "engine": f"langgraph + {out.get('engine', 'patterns')}",
            "action": out.get("action"), "trace": out.get("trace", []), "clarify": bool(out.get("clarify"))}
    if out.get("result"):
        res = dict(out["result"])
        res["engine"] = "fastapi"
        resp["proposal"] = {"label": out["label"], "note": out["change_note"], "r": res, "d": out["diff"], "reasons": out["reasons"]}
        resp["event"] = out["new_event"]
    return resp


def graph_spec() -> dict:
    """Nodes and edges for the UI's live graph view."""
    gg = GRAPH.get_graph()
    return {"nodes": [n for n in gg.nodes if not n.startswith("__")],
            "edges": [[e.source, e.target] for e in gg.edges if not e.source.startswith("__") and not e.target.startswith("__")]}
