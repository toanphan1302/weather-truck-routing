from random import Random

from trips.ranking import decision_steps, rank, recommend, score_route
from trips.risk import Risk

L, M, H, S, X = Risk.LOW, Risk.MODERATE, Risk.HIGH, Risk.SEVERE, Risk.NO_TRAVEL


def route(name, hours, *segments):
    return score_route(name, segments, hours * 3600)


def best(*routes):
    winner = recommend(routes)
    return winner and winner.route_id


def test_fewest_severe_miles_beats_everything_below_it():
    assert best(route("A", 10, (S, 10), (L, 490)), route("B", 14, (H, 300), (L, 200))) == "B"


def test_fewest_high_miles_decides_when_severe_ties():
    assert best(route("A", 12, (H, 50), (L, 450)), route("B", 15, (M, 500))) == "B"


def test_lowest_average_risk_decides_when_severe_and_high_tie():
    assert best(route("A", 10, (M, 200), (L, 300)), route("B", 12, (M, 100), (L, 400))) == "B"


def test_shortest_time_is_the_last_tie_break():
    assert best(route("A", 11, (L, 500)), route("B", 10, (L, 700))) == "B"


def test_no_travel_route_is_never_recommended():
    assert best(route("A", 8, (X, 5), (L, 495)), route("B", 20, (S, 500))) == "B"


def test_no_recommendation_when_every_route_is_blocked():
    routes = [route("A", 8, (X, 50)), route("B", 9, (X, 10))]
    assert recommend(routes) is None
    assert [r.route_id for r in rank(routes)] == ["B", "A"]


def test_a_route_with_too_much_unknown_weather_loses_to_a_known_one():
    assert best(route("A", 8, (None, 51), (L, 449)), route("B", 9, (S, 100), (L, 400))) == "B"


def test_a_small_gap_in_the_forecast_does_not_change_the_order():
    assert best(route("A", 9, (None, 50), (L, 450)), route("B", 8, (H, 100), (L, 400))) == "A"
    assert best(route("A", 8, (None, 50), (L, 450)), route("B", 9, (L, 500))) == "A"


def test_no_recommendation_when_every_open_route_has_too_much_unknown_weather():
    routes = [route("A", 8, (X, 5), (L, 495)), route("B", 9, (None, 200), (L, 300))]
    assert recommend(routes) is None
    assert [r.route_id for r in rank(routes)] == ["B", "A"]


def test_average_risk_is_weighted_by_miles():
    assert route("A", 1, (H, 50), (L, 150)).average_risk == 0.5


def steps(*routes):
    return [(s.rule, s.values, s.left) for s in decision_steps(rank(routes))]


def test_the_steps_stop_at_the_question_that_decides():
    slow = route("A", 12, (M, 50), (L, 450))
    fast = route("B", 10, (H, 20), (L, 480))
    assert steps(fast, slow) == [
        ("no_travel", [0, 0], ["A", "B"]),
        ("unknown", [0, 0], ["A", "B"]),
        ("severe", [0, 0], ["A", "B"]),
        ("high", [0, 20], ["A"]),
    ]


def test_the_steps_show_why_a_route_is_out():
    open_, blocked = route("A", 9, (S, 40), (L, 60)), route("B", 8, (X, 5), (L, 95))
    unclear = route("C", 7, (None, 25), (L, 75))
    assert steps(blocked, unclear, open_) == [
        ("no_travel", [0, 0, 5], ["A", "C"]),
        ("unknown", [0, 0.25, None], ["A"]),
    ]
    assert steps(blocked) == [("no_travel", [5], [])]
    assert steps(unclear)[-1] == ("unknown", [0.25], [])


def test_the_steps_always_end_on_the_recommended_route():
    random = Random(1)
    rules = set()
    for _ in range(3000):
        # Few different values, so that ties happen at every question.
        routes = [
            route(
                name,
                random.choice([8, 9]),
                *((level, random.choice([0, 0, 0, 0.04, 20])) for level in (X, S, H, M, None)),
                (L, random.choice([100, 300])),
            )
            for name in "ABC"[: random.randint(1, 3)]
        ]
        winner, told = recommend(routes), decision_steps(rank(routes))
        rules.add(told[-1].rule)
        assert told[-1].left[:1] == ([winner.route_id] if winner else [])
    assert rules == {"no_travel", "unknown", "severe", "high", "average", "time"}
