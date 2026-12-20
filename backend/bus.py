"""Domain events. Published to an Amazon EventBridge bus (SITRA_BUS) and always recorded in the activity log.

Detail types: GUEST_CANCELLED, GUESTS_ARRIVED, TABLE_CLOSED, TABLE_REOPENED, HEATER_FAILED, HEATER_RESTORED,
ACCESSIBILITY_UPDATED, RULE_ADDED, PROPOSAL_CREATED, PLAN_APPROVED, PLAN_REJECTED, GUEST_CHECKED_IN,
GUEST_LIST_UPDATED, MEMBER_ADDED, MEMBER_REMOVED, EVENT_CREATED."""
from __future__ import annotations

import json
import os

import store

BUS = os.environ.get("SITRA_BUS")
SOURCE = "sitra.events"

INTENT_EVENTS = {
    "cancel": "GUEST_CANCELLED", "walk_ins": "GUESTS_ARRIVED", "close_table": "TABLE_CLOSED", "open_table": "TABLE_REOPENED",
    "heater_off": "HEATER_FAILED", "heater_on": "HEATER_RESTORED", "wheelchair": "ACCESSIBILITY_UPDATED",
    "feels_cold": "ACCESSIBILITY_UPDATED", "add_rule": "RULE_ADDED",
}


def publish(event_id: str, detail_type: str, detail: dict, actor: str = "") -> dict:
    sent = False
    if BUS:
        try:
            import boto3

            r = boto3.client("events").put_events(Entries=[{
                "Source": SOURCE, "DetailType": detail_type, "EventBusName": BUS,
                "Detail": json.dumps({"eventId": event_id, "actor": actor, **detail}, default=str)[:250000]}])
            sent = r.get("FailedEntryCount", 1) == 0
        except Exception as e:  # never let telemetry break the request
            detail = {**detail, "busError": type(e).__name__}
    store.log(event_id, "event", detail_type, actor, {**detail, "eventbridge": sent})
    return {"type": detail_type, "eventbridge": sent}


def bus_name() -> str | None:
    return BUS
