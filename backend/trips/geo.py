"""Distances and line geometry. Points are (latitude, longitude) in degrees."""

from bisect import bisect_left
from collections.abc import Sequence
from math import asin, cos, hypot, radians, sin, sqrt

LatLon = tuple[float, float]

EARTH_RADIUS_MI = 3958.8
MILES_PER_DEGREE = 69.0
METERS_PER_MILE = 1609.344


def distance_mi(a: LatLon, b: LatLon) -> float:
    lat1, lon1, lat2, lon2 = map(radians, (*a, *b))
    h = sin((lat2 - lat1) / 2) ** 2 + cos(lat1) * cos(lat2) * sin((lon2 - lon1) / 2) ** 2
    return 2 * EARTH_RADIUS_MI * asin(sqrt(h))


def interpolate(x: float, xs: Sequence[float], ys: Sequence[float]) -> float:
    """Linear interpolation over ascending xs, held at the ends."""
    i = bisect_left(xs, x)
    if i == 0:
        return ys[0]
    if i == len(xs):
        return ys[-1]
    span = xs[i] - xs[i - 1]
    return ys[i - 1] + (ys[i] - ys[i - 1]) * (x - xs[i - 1]) / span


def simplify(points: Sequence[LatLon], tolerance_deg: float) -> list[LatLon]:
    """Douglas-Peucker, written as a loop so long roads cannot hit the recursion limit."""
    keep = {0, len(points) - 1}
    stack = [(0, len(points) - 1)]
    while stack:
        first, last = stack.pop()
        (ay, ax), (by, bx) = points[first], points[last]
        dx, dy = bx - ax, by - ay
        length = hypot(dx, dy)
        worst, index = 0.0, first
        for i in range(first + 1, last):
            y, x = points[i]
            cross = abs(dy * (x - ax) - dx * (y - ay))
            offset = cross / length if length else hypot(x - ax, y - ay)
            if offset > worst:
                worst, index = offset, i
        if worst > tolerance_deg:
            keep.add(index)
            stack += [(first, index), (index, last)]
    return [points[i] for i in sorted(keep)]


class PointIndex:
    """Finds close points quickly by sorting them into one-degree boxes."""

    def __init__(self, points: Sequence[LatLon]):
        self._boxes: dict[tuple[int, int], list[LatLon]] = {}
        for point in points:
            self._boxes.setdefault(self._box(point), []).append(point)

    @staticmethod
    def _box(point: LatLon) -> tuple[int, int]:
        return int(point[0] // 1), int(point[1] // 1)

    def distance_to(self, point: LatLon) -> float:
        """Miles to the closest point, or infinity when no neighbouring box has one."""
        row, column = self._box(point)
        candidates = (
            p
            for r in (row - 1, row, row + 1)
            for c in (column - 1, column, column + 1)
            for p in self._boxes.get((r, c), ())
        )
        return min((distance_mi(point, p) for p in candidates), default=float("inf"))
