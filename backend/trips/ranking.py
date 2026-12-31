"""Route recommendation: the brief's four preferences, applied in strict order."""

from collections.abc import Callable, Iterable, Sequence
from dataclasses import dataclass

from .risk import Risk

# Unknown miles count as no Severe miles, so a route with many of them would win unfairly.
MAX_UNKNOWN_SHARE = 0.10


@dataclass(frozen=True)
class RouteScore:
    route_id: str
    miles: dict[Risk, float]
    unknown_miles: float
    duration_s: float

    @property
    def average_risk(self) -> float:
        """Mean risk score over the miles that have a forecast."""
        known = sum(self.miles.values())
        return sum(level * m for level, m in self.miles.items()) / known if known else 0.0

    @property
    def has_forecast(self) -> bool:
        return sum(self.miles.values()) > 0

    @property
    def blocked(self) -> bool:
        return self.miles[Risk.NO_TRAVEL] > 0

    @property
    def unknown_share(self) -> float:
        total = sum(self.miles.values()) + self.unknown_miles
        return self.unknown_miles / total if total else 0.0

    @property
    def too_unknown(self) -> bool:
        """Too much of the route has no forecast to compare it fairly."""
        return self.unknown_share > MAX_UNKNOWN_SHARE

    # Rounding stops differences nobody can see (0.01 miles) from deciding a route. The
    # explanation reads the same rounded values, so it always names the rule that decided.
    def compared_miles(self, level: Risk) -> float:
        return round(self.miles[level], 1)

    @property
    def compared_average(self) -> float:
        return round(self.average_risk, 3)

    @property
    def sort_key(self) -> tuple:
        return (
            self.blocked,
            self.compared_miles(Risk.NO_TRAVEL),
            self.too_unknown,
            round(self.unknown_miles, 1) if self.too_unknown else 0.0,
            # From here on: the four preferences of the brief, in its order.
            self.compared_miles(Risk.SEVERE),
            self.compared_miles(Risk.HIGH),
            self.compared_average,
            self.duration_s,
        )


def score_route(
    route_id: str, segments: Iterable[tuple[Risk | None, float]], duration_s: float
) -> RouteScore:
    """Add up the miles at each level. A level of None means the weather is unknown."""
    miles = {level: 0.0 for level in Risk}
    unknown = 0.0
    for level, length in segments:
        if level is None:
            unknown += length
        else:
            miles[level] += length
    return RouteScore(route_id, miles, unknown, duration_s)


def rank(scores: Iterable[RouteScore]) -> list[RouteScore]:
    return sorted(scores, key=lambda score: score.sort_key)


def recommend(scores: Iterable[RouteScore]) -> RouteScore | None:
    """The best route, or None when each one is blocked or has too little forecast."""
    ranked = rank(scores)
    if not ranked or ranked[0].blocked or ranked[0].too_unknown:
        return None
    return ranked[0]


@dataclass(frozen=True)
class Step:
    """One question on the way to the recommendation."""

    rule: str
    values: list[float | None]  # one for each route; None when it was already out
    left: list[str]  # the routes that are still in after this step


def decision_steps(ranked: Sequence[RouteScore]) -> list[Step]:
    """The ranking told as questions that remove routes, up to the one that decides.

    It gives the same answer as `recommend`, from the same rounded values.
    """
    steps: list[Step] = []
    left = list(ranked)

    def ask(rule: str, value: Callable[[RouteScore], float], stays: Callable[[RouteScore], bool]):
        nonlocal left
        values = [value(score) if score in left else None for score in ranked]
        left = [score for score in left if stays(score)]
        steps.append(Step(rule, values, [score.route_id for score in left]))

    ask("no_travel", lambda s: s.compared_miles(Risk.NO_TRAVEL), lambda s: not s.blocked)
    if left:
        ask("unknown", lambda s: s.unknown_share, lambda s: not s.too_unknown)

    preferences: list[tuple[str, Callable[[RouteScore], float]]] = [
        ("severe", lambda s: s.compared_miles(Risk.SEVERE)),
        ("high", lambda s: s.compared_miles(Risk.HIGH)),
        ("average", lambda s: s.compared_average),
        ("time", lambda s: s.duration_s),
    ]
    for rule, value in preferences:
        if len(left) < 2:
            break
        lowest = min(value(score) for score in left)
        ask(rule, value, lambda s, value=value, lowest=lowest: value(s) == lowest)
    return steps
