"""CP-SAT seating model.

Decision variable x[u, t] = 1 when household u sits at table t.
Hard: each household gets one table, capacity, conflicts never share a table,
wheelchair users only at accessible tables, closed tables unused.
Soft (minimised): cold-sensitive guests far from heaters, seniors far from the stage,
separated friends, and (when re-planning) every guest moved from the approved plan.
"""
from __future__ import annotations

import time
from collections import defaultdict

from ortools.sat.python import cp_model

from models import EventState

SCALE = 10  # CP-SAT needs integer coefficients


def validate(state: EventState, assignments: dict[str, str]) -> dict:
    """Independent check that never trusts the optimizer's bookkeeping."""
    active = {t.id: t for t in state.tables if t.active}
    loads: dict[str, int] = defaultdict(int)
    issues: list[str] = []
    unassigned = 0
    for g in state.guests:
        if g.rsvp != "accepted":
            continue
        t = assignments.get(g.id)
        if t not in active:
            unassigned += 1
            issues.append(f"{g.name} has no valid table")
            continue
        loads[t] += 1
        if g.wheelchair and not active[t].accessible:
            issues.append(f"{g.name} needs an accessible table")
    for t, load in loads.items():
        if load > active[t].capacity:
            issues.append(f"{active[t].name} over capacity ({load}/{active[t].capacity})")
    by_id = {g.id: g for g in state.guests}
    for r in state.relationships:
        if r.type != "conflict":
            continue
        a, b = by_id.get(r.a), by_id.get(r.b)
        if a and b and a.rsvp == b.rsvp == "accepted" and assignments.get(r.a) and assignments.get(r.a) == assignments.get(r.b):
            issues.append(f"{a.name} and {b.name} must not share a table")
    return {"hardViolations": len(issues), "unassigned": unassigned, "issues": issues}


def solve(state: EventState, previous: dict[str, str] | None = None, time_limit: float = 10.0, disrupt_weight: int = 10) -> dict:
    t0 = time.perf_counter()
    units: dict[str, dict] = {}
    for g in state.guests:
        if g.rsvp != "accepted":
            continue
        u = units.setdefault(g.household, {"guests": [], "size": 0, "seniors": 0, "cold": 0, "wheelchair": False})
        u["guests"].append(g.id)
        u["size"] += 1
        u["seniors"] += g.age == "senior"
        u["cold"] += g.feelsCold
        u["wheelchair"] |= g.wheelchair
    U = list(units)
    tables = [t for t in state.tables if t.active]
    seats, people = sum(t.capacity for t in tables), sum(u["size"] for u in units.values())
    if people > seats:  # no seating can work; say why instead of searching
        return {"status": "INFEASIBLE", "optimal": False, "assignments": previous or {}, "score": 0,
                "breakdown": {"warmth": 0, "social": 0, "stage": 0, "disruption": 0},
                "validation": {"hardViolations": 1, "unassigned": people - seats,
                               "issues": [f"Not enough seats: {people} guests for {seats} seats. Reopen a table or add one."]},
                "ms": int((time.perf_counter() - t0) * 1000)}
    unit_of = {gid: uid for uid in U for gid in units[uid]["guests"]}

    m = cp_model.CpModel()
    x = {(u, t.id): m.NewBoolVar(f"x_{u}_{t.id}") for u in U for t in tables}
    for u in U:
        m.AddExactlyOne(x[u, t.id] for t in tables)
        if units[u]["wheelchair"]:
            for t in tables:
                if not t.accessible:
                    m.Add(x[u, t.id] == 0)
    for t in tables:
        m.Add(sum(units[u]["size"] * x[u, t.id] for u in U) <= t.capacity)

    terms = []
    for r in state.relationships:
        a, b = unit_of.get(r.a), unit_of.get(r.b)
        if a is None or b is None or a == b:
            continue
        if r.type == "conflict":
            for t in tables:
                m.AddBoolOr([x[a, t.id].Not(), x[b, t.id].Not()])
        else:
            together = m.NewBoolVar(f"tog_{a}_{b}")
            same = [m.NewBoolVar("") for _ in tables]
            for s_, t in zip(same, tables):
                m.AddImplication(s_, x[a, t.id])
                m.AddImplication(s_, x[b, t.id])
            m.Add(sum(same) >= 1).OnlyEnforceIf(together)
            terms.append((1 - together) * (r.weight or 5) * 4 * SCALE)

    for u in U:
        info = units[u]
        prev_table = previous.get(info["guests"][0]) if previous else None
        for t in tables:
            cost = info["cold"] * (max(0.0, 0.6 - t.warmth) * 60 + (1 - t.warmth) * 6)
            cost += info["seniors"] * t.stageDist * 2 + (20 if info["seniors"] and t.speakerNear else 0)
            if previous and prev_table and prev_table != t.id:
                cost += disrupt_weight * info["size"]
            if cost:
                terms.append(int(round(cost * SCALE)) * x[u, t.id])
        if previous and prev_table:
            if (u, prev_table) in x:
                m.AddHint(x[u, prev_table], 1)

    m.Minimize(sum(terms))
    solver = cp_model.CpSolver()
    solver.parameters.max_time_in_seconds = time_limit
    solver.parameters.num_workers = int(__import__("os").environ.get("SOLVER_WORKERS", "8"))
    status = solver.Solve(m)
    ms = int((time.perf_counter() - t0) * 1000)

    if status not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        # never report UNKNOWN as infeasible, and never return a half plan
        label = "INFEASIBLE" if status == cp_model.INFEASIBLE else "UNKNOWN"
        return {"status": label, "assignments": previous or {}, "score": 0,
                "breakdown": {"warmth": 0, "social": 0, "stage": 0, "disruption": 0},
                "validation": {"hardViolations": 1, "unassigned": 0, "issues": [f"No seating satisfies every rule ({label.lower()}); the approved plan is kept."]},
                "ms": ms}

    assignments = {}
    for u in U:
        for t in tables:
            if solver.Value(x[u, t.id]):
                for gid in units[u]["guests"]:
                    assignments[gid] = t.id
    v = validate(state, assignments)
    return {
        "status": "FEASIBLE" if v["hardViolations"] == 0 else "INFEASIBLE",
        "optimal": status == cp_model.OPTIMAL,
        "assignments": assignments,
        "score": int(solver.ObjectiveValue() / SCALE),
        "breakdown": {"warmth": 0, "social": 0, "stage": 0, "disruption": 0},
        "validation": v,
        "ms": ms,
    }
