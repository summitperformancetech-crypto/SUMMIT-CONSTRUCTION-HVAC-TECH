"""One ledger for every number. Drawings, tables and tiles read from it, so they cannot disagree."""
from __future__ import annotations
from dataclasses import dataclass, field, asdict
import re

STATUSES = ("Measured", "Counted", "From plan", "Estimate", "Confirmed", "Open")
TOKEN = re.compile(r"\{q:([A-Za-z0-9_.\-]+)(?::(\d))?\}")


@dataclass
class Quantity:
    id: str
    value: float | None              # None only when status is Open
    unit: str
    status: str
    basis: str                       # plain-words rule, e.g. "Each plane at its own pitch"
    sheets: list = field(default_factory=list)      # plan sheets it came from
    method: str = "vector"           # vector | symbol_count | schedule | rule | field_entry
    formula: str | None = None       # for Estimate: "surface * 1.15 / 100"
    inputs: list = field(default_factory=list)      # ids of the quantities the formula used
    decided_by: str | None = None    # for Confirmed

    def __post_init__(self):
        if self.status not in STATUSES:
            raise ValueError(f"{self.id}: unknown status {self.status!r}")
        if self.value is None and self.status != "Open":
            raise ValueError(f"{self.id}: no value, so status must be Open")
        if self.status == "Estimate" and not (self.formula or self.basis):
            raise ValueError(f"{self.id}: an Estimate must say how it was figured")
        if self.status == "Confirmed" and not self.decided_by:
            raise ValueError(f"{self.id}: a Confirmed value must say who decided it")


class Ledger(dict):
    def add(self, *a, **k):
        q = Quantity(*a, **k)
        if q.id in self:
            raise ValueError(f"{q.id} is already in the ledger")
        for i in q.inputs:
            if i not in self:
                raise ValueError(f"{q.id} uses {i}, which is not in the ledger")
        self[q.id] = q; return q

    def fmt(self, qid, digits=0):
        q = self[qid]
        return "-" if q.value is None else f"{q.value:,.{digits}f}"

    def fill(self, text):
        """Replace {q:roof.surface} or {q:house.length:2} with the formatted value."""
        return TOKEN.sub(lambda m: self.fmt(m[1], int(m[2] or 0)), str(text))

    def row(self, qid, label, digits=0):
        q = self[qid]; return [label, self.fmt(qid, digits), q.unit, q.basis, q.status]

    def dump(self):
        return [asdict(q) for q in self.values()]
