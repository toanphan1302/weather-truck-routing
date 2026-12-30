"""What the driver reads must be true, also when part of the weather is unknown."""

from trips.explain import explain
from trips.ranking import rank, recommend, score_route
from trips.risk import Risk

L, M, H, S, X = Risk.LOW, Risk.MODERATE, Risk.HIGH, Risk.SEVERE, Risk.NO_TRAVEL


def told(*routes):
    scores = [score_route(name, segments, hours * 3600) for name, hours, *segments in routes]
    return explain(rank(scores), recommend(scores), {name: name for name, *_ in routes})


def test_the_first_rule_that_differs_is_the_reason():
    severe = told(("A", 8, (S, 50), (L, 450)), ("B", 10, (S, 10), (L, 490)))
    assert severe["headline"] == "Recommended: B"
    assert severe["reason"] == (
        "It has fewer Severe miles than the next best route: 10 miles, against 50 miles."
    )
    assert severe["tradeoff"] == (
        "It takes 2 h longer than the fastest route, but avoids 40 miles of Severe risk."
    )
    average = told(("A", 8, (M, 200), (L, 300)), ("B", 10, (M, 100), (L, 400)))
    assert "lower average risk: 0.20, against 0.40" in average["reason"]
    time = told(("A", 8, (L, 500)), ("B", 10, (L, 500)))
    assert time["reason"].endswith("this one is faster.")
    assert time["tradeoff"] is None


def test_a_blocked_route_with_fewer_severe_miles_is_not_hidden():
    text = told(("A", 9, (S, 50), (L, 450)), ("B", 10, (S, 60), (L, 440)), ("C", 11, (X, 5)))
    assert "fewer Severe miles than the next best route" in text["reason"]
    assert "fewest" not in text["reason"]


def test_unknown_miles_are_never_called_safe():
    text = told(("A", 8, (X, 30), (L, 470)), ("B", 10, (None, 40), (L, 460)))
    assert text["reason"] == "It is the only route without a known No Travel stretch."
    assert text["caution"].startswith("40 miles of this route have no forecast")
    assert text["tradeoff"] == "It takes 2 h longer than the fastest route."


def test_a_gain_at_a_low_level_is_not_praised_when_a_higher_level_is_worse():
    text = told(("A", 8, (None, 200), (H, 100), (L, 200)), ("B", 10, (S, 50), (L, 450)))
    assert "enough forecast to judge" in text["reason"]
    assert text["tradeoff"] == (
        "It takes 2 h longer than the fastest route, which has no forecast for 200 miles."
    )


def test_no_recommendation_names_its_cause():
    assert told(("A", 8, (X, 5)), ("B", 9, (X, 9)))["headline"] == "Do not travel at this time"
    nothing = told(("A", 8, (None, 500)), ("B", 9, (None, 500)))
    assert nothing["reason"].startswith("There is no forecast for these routes")
    part = told(("A", 8, (None, 100), (L, 400)), ("B", 9, (None, 90), (L, 400)))
    assert part["headline"] == "No recommendation"
    assert part["reason"].startswith("More than 10% of each route has no forecast")
    mixed = told(("A", 8, (None, 100), (L, 400)), ("B", 9, (X, 9), (L, 400)))
    assert mixed["reason"].startswith("One route has a No Travel stretch. More than 10% of each")
