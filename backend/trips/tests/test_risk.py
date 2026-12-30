import pytest

from trips.risk import Conditions, Risk, assess, loaded_wind_risk, rain_risk, snow_risk, wind_risk

L, M, H, S, X = Risk.LOW, Risk.MODERATE, Risk.HIGH, Risk.SEVERE, Risk.NO_TRAVEL


@pytest.mark.parametrize(
    "mph, level",
    [
        (0, L),
        (24.9, L),
        (25, M),
        (34, M),
        (34.5, M),
        (35, H),
        (44.9, H),
        (45, S),
        (54.9, S),
        (55, X),
        (90, X),
    ],
)
def test_wind(mph, level):
    assert wind_risk(mph) is level


@pytest.mark.parametrize(
    "rate, level",
    [
        (0, L),
        (0.099, L),
        (0.10, M),
        (0.249, M),
        (0.25, H),
        (0.49, H),
        (0.50, S),
        (1.00, S),
        (1.01, X),
    ],
)
def test_rain(rate, level):
    assert rain_risk(rate) is level


@pytest.mark.parametrize(
    "rate, level",
    [(0, L), (0.49, L), (0.5, M), (0.99, M), (1.0, H), (1.99, H), (2.0, S), (3.0, S), (3.01, X)],
)
def test_snow(rate, level):
    assert snow_risk(rate) is level


@pytest.mark.parametrize(
    "mph, load, level",
    [
        (55, 0, X),
        (50, 30_000, S),
        (50, 30_001, X),
        (45, 30_001, X),
        (44.9, 40_000, H),
        (35, 40_000, H),
        (35, 40_001, S),
        (44.9, 40_001, S),
        (34.9, 48_000, M),
        (10, 48_000, L),
    ],
)
def test_load_rules(mph, load, level):
    assert loaded_wind_risk(mph, load) is level


def conditions(wind=0.0, gust=0.0, rain=0.0, snow=0.0):
    return Conditions(wind, gust, rain, snow)


def test_worst_condition_sets_the_level():
    result = assess(conditions(wind=30, rain=0.3), 20_000)
    assert result.level is H
    assert result.causes == ["rain"]


def test_load_rule_is_reported_only_when_it_changes_the_level():
    assert assess(conditions(wind=40), 45_000).load_rule_applied
    assert not assess(conditions(wind=40), 10_000).load_rule_applied
    # Rain alone already gives this level, or a higher one.
    assert not assess(conditions(wind=40, rain=0.6), 45_000).load_rule_applied
    assert not assess(conditions(wind=40, rain=1.5), 45_000).load_rule_applied


def test_gusts_do_not_set_the_risk():
    assert assess(conditions(wind=20, gust=70), 45_000).level is L


@pytest.mark.parametrize("missing", ["wind", "rain", "snow"])
def test_missing_weather_is_never_low(missing):
    assert assess(conditions(**{missing: None}), 10_000) is None
