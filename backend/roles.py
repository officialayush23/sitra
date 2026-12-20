"""Per-event roles and what each may do. One user can hold different roles in different events."""
ROLES = {
    "owner": "Runs the event: everything, including the team and deleting the event",
    "planner": "Edits guests, rules and venue; talks to the agent; approves or rejects plans",
    "coordinator": "On the floor: reports changes to the agent and checks guests in; cannot approve",
    "catering": "Sees meals per table and dietary needs only",
    "viewer": "Read-only view of the seating plan",
}

PERMS = {
    "view":       {"owner", "planner", "coordinator", "catering", "viewer"},
    "view_people": {"owner", "planner", "coordinator", "viewer"},   # guest names, tables
    "view_private": {"owner", "planner"},                            # conflict notes, relationships
    "edit":       {"owner", "planner"},                              # guests, rules, venue
    "agent":      {"owner", "planner", "coordinator"},               # propose changes
    "approve":    {"owner", "planner"},
    "checkin":    {"owner", "planner", "coordinator"},
    "catering":   {"owner", "planner", "catering"},
    "team":       {"owner"},
    "delete":     {"owner"},
}


def can(role: str | None, perm: str) -> bool:
    return bool(role) and role in PERMS[perm]


def allowed(role: str | None) -> list[str]:
    return sorted(p for p in PERMS if can(role, p))
