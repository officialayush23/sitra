"""Plain-language seating rules -> structured constraints.

Amazon Bedrock (Converse API) interprets the instruction when available, Sarvam AI as fallback; a deterministic
pattern parser is the fallback. Either way the output is validated and names are resolved
against the real guest list; ambiguous names come back as a clarification, never a guess."""
from __future__ import annotations

import json
import os
import re

import llm

USE_BEDROCK = llm.bedrock_enabled()  # kept for /health compatibility

PROMPT = """You convert a wedding organizer's seating instruction into JSON.
Return ONLY a JSON object: {"rules":[{"a":"<person name as written>","b":"<person name as written>","type":"conflict"|"prefer"}]}
"conflict" = must not share a table (apart, separate, away, never together, feud).
"prefer" = should sit together. Extract every pair mentioned. Do not invent people.
Instruction: """


def _pattern(text: str) -> list[dict]:
    out = []
    for part in re.split(r"(?<!\bMr)(?<!\bMrs)(?<!\bMs)(?<!\bDr)\.(?:\s|$)|[;\n]|\band also\b", text):
        m = re.search(r"(?:keep|seat|put|place)\s+(.+?)\s+(?:and|&|with)\s+(.+?)\s+(apart|separate|separately|away|together|at the same table)\b", part, re.I)
        if m:
            out.append({"a": m.group(1).strip(), "b": m.group(2).strip(), "type": "prefer" if re.search("together|same", m.group(3), re.I) else "conflict"})
    return out


def _llm(text: str) -> tuple[list[dict], str]:
    data, provider = llm.complete_json(PROMPT + text)
    rules = [r for r in data.get("rules", []) if r.get("type") in ("conflict", "prefer") and r.get("a") and r.get("b")]
    return rules, provider


def _resolve(name: str, guests: list[dict]) -> list[dict]:
    q = re.sub(r"^(mr\.?|mrs\.?|ms\.?|uncle|aunty|aunt)\s+", "", name.strip(), flags=re.I).lower()
    exact = [g for g in guests if g["name"].lower() == name.strip().lower()]
    return exact or [g for g in guests if q and q in g["name"].lower()]


def interpret(text: str, guests: list[dict]) -> dict:
    engine = "pattern"
    rules: list[dict] = []
    if llm.providers():
        try:
            rules, engine = _llm(text)
        except Exception as e:  # model access, verification or parse problems: fall back, never fail
            engine = f"pattern ({e})"
    if not rules:
        rules = _pattern(text)
        if not engine.startswith("pattern"):
            engine = "pattern"
    accepted = [g for g in guests if g.get("rsvp") == "accepted"]
    resolved, clarify = [], []
    for r in rules:
        A, B = _resolve(r["a"], accepted), _resolve(r["b"], accepted)
        for label, hits in ((r["a"], A), (r["b"], B)):
            if len(hits) == 0:
                clarify.append(f"No guest matches “{label}”.")
            elif len(hits) > 1:
                clarify.append(f"“{label}” matches {len(hits)} guests ({', '.join(h['name'] for h in hits[:3])}{'…' if len(hits) > 3 else ''}). Be more specific.")
        if len(A) == 1 and len(B) == 1:
            resolved.append({"a": A[0]["id"], "b": B[0]["id"], "aName": A[0]["name"], "bName": B[0]["name"],
                             "type": r["type"], "severity": "HARD" if r["type"] == "conflict" else "SOFT"})
    return {"engine": engine, "rules": resolved, "clarify": clarify}
