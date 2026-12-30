"""Plain-language reasons for the recommendation."""

from .ranking import MAX_UNKNOWN_SHARE, RouteScore
from .risk import Risk


def explain(ranked: list[RouteScore], best: RouteScore | None, names: dict[str, str]) -> dict:
    """The verdict, a headline, the rule that decided it, and what the driver gives up."""
    if best is None:
        return _no_recommendation(ranked)
    return {
        "status": "recommended",
        "headline": f"Recommended: {names[best.route_id]}",
        "reason": _reason(best, ranked) if len(ranked) > 1 else "It is the only route found.",
        "caution": _caution(best),
        "tradeoff": _tradeoff(best, ranked),
    }


def _no_recommendation(ranked: list[RouteScore]) -> dict:
    blocked = sum(score.blocked for score in ranked)
    status = "unsure"
    if blocked == len(ranked):
        status = "do_not_travel"
        headline = "Do not travel at this time"
        reason = (
            "Every route has a No Travel stretch at the time you would reach it. "
            "Try a later departure."
        )
    elif not any(score.has_forecast for score in ranked):
        headline = "No recommendation"
        reason = "There is no forecast for these routes, so their risk is unknown."
    else:
        headline = "No recommendation"
        several = len(ranked) - blocked > 1
        if blocked:
            which = "each of the other routes" if several else "the other route"
        else:
            which = "each route" if several else "the only route"
        reason = (
            f"More than {MAX_UNKNOWN_SHARE:.0%} of {which} has no forecast, "
            "which is too much to compare the risk."
        )
        if blocked:
            routes = "One route has" if blocked == 1 else f"{blocked} routes have"
            reason = f"{routes} a No Travel stretch. {reason}"
    return {
        "status": status,
        "headline": headline,
        "reason": reason,
        "caution": None,
        "tradeoff": None,
    }


def _caution(best: RouteScore) -> str | None:
    if best.unknown_miles == 0:
        return None
    amount = _miles(best.unknown_miles)
    return f"There is no forecast for {amount} of this route. Check the road before you go."


def _reason(best: RouteScore, ranked: list[RouteScore]) -> str:
    """Name the first rule on which the best route beats the next one.

    It compares with the next route only: a route ranked lower for a No Travel stretch or missing
    weather can still have the fewest Severe miles of all.
    """
    second = ranked[1]
    known = "known " if best.unknown_miles or second.unknown_miles else ""
    if second.blocked:
        return f"It is the only route without a {known}No Travel stretch."
    if second.too_unknown:
        only = (
            "Of the routes without a No Travel stretch, it is the only one"
            if any(score.blocked for score in ranked)
            else "It is the only route"
        )
        return (
            f"{only} with enough forecast to judge. The next one has no forecast "
            f"for {_miles(second.unknown_miles)}."
        )
    for level in (Risk.SEVERE, Risk.HIGH):
        ours, theirs = best.compared_miles(level), second.compared_miles(level)
        if ours != theirs:
            less, more = _miles(ours), _miles(theirs)
            if less == more:
                less, more = f"{ours:,.1f} miles", f"{theirs:,.1f} miles"
            return (
                f"It has fewer {known}{level.name.capitalize()} miles than the next best route: "
                f"{less}, against {more}."
            )
    ours, theirs = best.compared_average, second.compared_average
    if ours != theirs:
        digits = 3 if f"{ours:.2f}" == f"{theirs:.2f}" else 2
        return (
            f"The next best route has the same {known}Severe and High miles, but this one has the "
            f"lower average risk: {ours:.{digits}f}, against {theirs:.{digits}f}."
        )
    if best.duration_s == second.duration_s:
        return (
            f"The {known}weather risk and the driving time are the same as on the next best route."
        )
    return f"The {known}weather risk is the same as on the next best route, and this one is faster."


def _decided_by_weather(best: RouteScore, ranked: list[RouteScore]) -> bool:
    # The last part of the key is the driving time.
    return len(ranked) > 1 and best.sort_key[:-1] != ranked[1].sort_key[:-1]


def _tradeoff(best: RouteScore, ranked: list[RouteScore]) -> str | None:
    fastest = min(ranked, key=lambda score: score.duration_s)
    if fastest is best:
        # When travel time decided it, the reason has already said so.
        return "It is also the fastest route." if _decided_by_weather(best, ranked) else None
    extra = format_duration(best.duration_s - fastest.duration_s)
    longer = f"It takes {extra} longer than the fastest route"
    for level in (Risk.NO_TRAVEL, Risk.SEVERE, Risk.HIGH, Risk.MODERATE):
        difference = fastest.miles[level] - best.miles[level]
        # The unknown miles of this route could be at any level, so they are not "avoided".
        avoided = difference - best.unknown_miles
        if avoided >= 1:
            label = level.name.replace("_", " ").title()
            return f"{longer}, but avoids {_miles(avoided)} of {label} risk."
        if difference <= -1:
            break  # it is worse at this level, so a gain at a lower level is no advantage
    if fastest.too_unknown:
        return f"{longer}, which has no forecast for {_miles(fastest.unknown_miles)}."
    return f"{longer}."


def _miles(value: float) -> str:
    if value == 0:
        return "none"
    if value < 1:
        return "under 1 mile"
    amount = f"{value:,.0f}"
    return "1 mile" if amount == "1" else f"{amount} miles"


def format_duration(seconds: float) -> str:
    hours, minutes = divmod(max(1, round(seconds / 60)), 60)
    parts = [f"{hours} h" if hours else "", f"{minutes} min" if minutes else ""]
    return " ".join(part for part in parts if part)
