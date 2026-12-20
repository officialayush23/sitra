"""Request/response models shared with the React front end (see frontend/src/lib/types.ts)."""
from typing import Literal, Optional
from pydantic import BaseModel


class Guest(BaseModel):
    id: str
    name: str
    household: str
    side: Literal["bride", "groom"]
    rsvp: Literal["accepted", "declined"]
    age: Literal["adult", "senior", "child"]
    wheelchair: bool = False
    feelsCold: bool = False
    meal: str = "Vegetarian"


class Relationship(BaseModel):
    a: str
    b: str
    type: Literal["conflict", "prefer"]
    weight: Optional[int] = 5
    note: Optional[str] = None


class Table(BaseModel):
    id: str
    name: str
    capacity: int
    active: bool
    x: float
    y: float
    accessible: bool
    stageDist: int
    speakerNear: bool
    warmth: float


class Heater(BaseModel):
    id: str
    x: float
    y: float
    on: bool
    kind: Literal["patio", "wall"]


class EventState(BaseModel):
    guests: list[Guest]
    relationships: list[Relationship]
    tables: list[Table]
    heaters: list[Heater] = []
    hall: dict = {}


class SolveRequest(BaseModel):
    state: EventState
    previous: Optional[dict[str, str]] = None
    time_limit_seconds: float = 10.0
