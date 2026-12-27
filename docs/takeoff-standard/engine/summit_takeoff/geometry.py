"""Exact areas from the drafter's own linework. Never fill pixels or guess rectangles."""
from __future__ import annotations
from collections import Counter
import math
from shapely.geometry import LineString, Point, Polygon
from shapely.ops import polygonize, unary_union, polylabel
from shapely.strtree import STRtree


def close_gaps(lines, reach=4.0):
    """Extend each loose end along its own direction to the first line it meets, up to `reach` points.

    An end that meets nothing stays where it is, so no false walls are invented.
    """
    L = [LineString(l) for l in lines]; tree = STRtree(L); out = []

    def grow(p, u, i):
        ray = LineString([p, (p[0]+u[0]*reach, p[1]+u[1]*reach)]); pt = Point(p); best = None; touching = False
        for j in tree.query(ray.buffer(.05)):
            if j == i:
                continue
            if L[j].distance(pt) < .06:
                touching = True; continue             # already joined here, but a corner may still be short of the next line
            x = ray.intersection(L[j])
            if not x.is_empty:
                d = pt.distance(x); best = d if best is None else min(best, d)
        if best is None:
            return (p[0]+u[0]*.3, p[1]+u[1]*.3) if touching else p
        return (p[0]+u[0]*(best+.3), p[1]+u[1]*(best+.3))
    for i, (a, b) in enumerate(lines):
        d = math.dist(a, b)
        if d < 1:
            out.append(L[i]); continue
        u = ((b[0]-a[0])/d, (b[1]-a[1])/d)
        out.append(LineString([grow(a, (-u[0], -u[1]), i), grow(b, u, i)]))
    return out


def faces(lines, reach=4.0, min_area=60.0) -> list[Polygon]:
    """Closed faces formed by the linework, largest first."""
    out = []
    for p in polygonize(unary_union(close_gaps(lines, reach))):
        if p.area > min_area:       # drop specks left by symbols sitting inside a face
            out.append(Polygon(p.exterior, [r for r in p.interiors if Polygon(r).area > min_area]))
    return sorted(out, key=lambda p: -p.area)


def register(lines_a, lines_b, min_len=36.0, tol=.6):
    """Offset that lays sheet A over sheet B, by voting on lines with the same length and direction.

    Returns (dx, dy, votes, share). Treat share below about 0.3 as UNRESOLVED.
    """
    def norm(l):
        a, b = sorted(l); return a, b, round(b[0]-a[0], 1), round(b[1]-a[1], 1)
    A = [norm(l) for l in lines_a if math.dist(*l) >= min_len]
    B = {}
    for l in lines_b:
        if math.dist(*l) >= min_len:
            a, b, dx, dy = norm(l); B.setdefault((round(dx), round(dy)), []).append((a, dx, dy))
    votes = Counter(); raw = {}
    for a, b, dx, dy in A:
        for kx in (-1, 0, 1):
            for ky in (-1, 0, 1):
                for a2, dx2, dy2 in B.get((round(dx)+kx, round(dy)+ky), []):
                    if abs(dx-dx2) < tol and abs(dy-dy2) < tol:
                        o = (a2[0]-a[0], a2[1]-a[1]); k = (round(o[0]), round(o[1])); votes[k] += 1; raw.setdefault(k, []).append(o)
    if not votes:
        return None
    k, n = votes.most_common(1)[0]; v = sorted(raw[k])
    return (sum(o[0] for o in v)/len(v), sum(o[1] for o in v)/len(v), n, n/max(1, len(A)))


def label_point(poly):
    q = max(getattr(poly, "geoms", [poly]), key=lambda g: g.area)
    try:
        return polylabel(q, 1.0)
    except Exception:
        return q.representative_point()


def slope_factor(rise_per_12: float) -> float:
    return math.sqrt(1+(rise_per_12/12)**2)
