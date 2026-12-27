"""Release gate. A packet with any finding here must not ship."""


def check(packet, ledger, tolerance=.005):
    out = list(packet.issues)
    for qid, seen in packet.shown.items():
        want = ledger[qid].value
        if want is None or abs(seen-want) > max(1.0, tolerance*abs(want)):
            out.append(dict(sheet="-", kind="picture-disagrees", detail=f"{qid}: drawing adds to {seen:,.1f}, ledger says {want}"))
    for q in ledger.values():
        if not q.sheets:
            out.append(dict(sheet="-", kind="no-source", detail=q.id))
    return out
