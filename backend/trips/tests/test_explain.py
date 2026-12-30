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
    same = told(("A", 8, (L, 500)), ("B", 8, (L, 500)))
    assert same["reason"] == (
        "The weather risk and the driving time are the same as on the next best route."
    )
    assert same["tradeoff"] is None


def test_a_blocked_route_with_fewer_severe_miles_is_not_hidden():
    text = told(("A", 9, (S, 50), (L, 450)), ("B", 10, (S, 60), (L, 440)), ("C", 11, (X, 5)))
    assert "fewer Severe miles than the next best route" in text["reason"]
    assert "fewest" not in text["reason"]


def test_unknown_miles_are_never_called_safe():
    text = told(("A", 8, (X, 30), (L, 470)), ("B", 10, (None, 40), (L, 460)))
    assert text["reason"] == "It is the only route without a known No Travel stretch."
    assert text["caution"] == (
        "There is no forecast for 40 miles of this route. Check the road before you go."
    )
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
    assert mixed["reason"].startswith(
        "One route has a No Travel stretch. More than 10% of the other route has no forecast"
    )
    more = told(("A", 8, (None, 100)), ("B", 9, (X, 9)), ("C", 9, (None, 90), (L, 10)))
    assert "More than 10% of each of the other routes has no forecast" in more["reason"]
    single = told(("A", 8, (None, 100), (L, 400)))
    assert single["reason"].startswith("More than 10% of the only route has no forecast")
    assert (part["status"], mixed["status"]) == ("unsure", "unsure")


def test_the_status_matches_the_verdict():
    assert told(("A", 8, (L, 500)))["status"] == "recommended"
    assert told(("A", 8, (X, 5)), ("B", 9, (X, 9)))["status"] == "do_not_travel"
    assert told(("A", 8, (None, 500)))["status"] == "unsure"


def test_values_that_decided_never_look_equal():
    miles = told(("A", 8, (S, 10.4), (L, 489)), ("B", 10, (S, 10.2), (L, 489)))
    assert miles["reason"].endswith("10.2 miles, against 10.4 miles.")
    average = told(("A", 8, (M, 202), (L, 298)), ("B", 10, (M, 201), (L, 299)))
    assert average["reason"].endswith("0.402, against 0.404.")
    one = told(("A", 8, (S, 5), (L, 495)), ("B", 10, (S, 1.2), (L, 498.8)))
    assert one["reason"].endswith("1 mile, against 5 miles.")


def test_a_blocked_route_with_a_full_forecast_is_not_forgotten():
    text = told(("A", 8, (L, 500)), ("B", 9, (None, 90), (L, 400)), ("C", 10, (X, 5), (L, 495)))
    assert text["reason"].startswith(
        "Of the routes without a No Travel stretch, it is the only one with enough forecast"
    )
