"""The API from request to answer, with fake outside services."""

import json
from datetime import UTC, datetime, timedelta
from itertools import pairwise
from zoneinfo import ZoneInfo

import httpx
import pytest

from trips.geo import distance_mi
from trips.planner import CORRIDOR_MI, MAX_CORRIDOR_CELLS

from .fakes import HOUR, line, tomtom_route, valhalla_answer

DENVER, OMAHA = (39.74, -104.98), (41.26, -95.93)


@pytest.fixture
def departure():
    return (datetime.now(UTC) + timedelta(hours=5)).replace(minute=0, second=0, microsecond=0)


@pytest.fixture
def ask(client, departure):
    def send(**changes):
        # Denver is 7 hours behind UTC in winter and 6 in summer.
        local = departure.astimezone(ZoneInfo("America/Denver"))
        query = {
            "origin": "39.74,-104.98",
            "destination": "41.26,-95.93",
            "departure": local.strftime("%Y-%m-%dT%H:%M"),
            "load_lb": 20_000,
            "interval_mi": 25,
        }
        return client.get("/api/plan", {**query, **changes})

    return send


def test_a_calm_trip_gives_three_routes_and_recommends_the_fastest(ask, departure):
    response = ask()
    body = response.json()
    assert response.status_code == 200
    assert len(body["routes"]) == 3
    assert body["departure"] == departure.timestamp()
    assert body["time_zone"] == "America/Denver"
    assert body["recommended_id"] == body["routes"][0]["id"]
    assert body["routes"][0]["duration_s"] == min(r["duration_s"] for r in body["routes"])
    assert "s-maxage" in response["Cache-Control"]


@pytest.mark.parametrize("interval", [10, 25, 50])
def test_checkpoints_follow_the_chosen_distance_and_cover_the_whole_route(ask, interval):
    for route in ask(interval_mi=interval).json()["routes"]:
        points = route["checkpoints"]
        miles = [c["mile"] for c in points]
        assert miles[0] == 0
        assert miles[-1] == pytest.approx(route["distance_mi"], abs=0.1)
        assert all(b - a == pytest.approx(interval, abs=0.1) for a, b in pairwise(miles[:-1]))
        assert all(a["end_mi"] == b["start_mi"] for a, b in pairwise(points))
        assert all(a["line"][-1] == b["line"][0] for a, b in pairwise(points))
        assert sum(route["miles_by_level"].values()) == pytest.approx(route["distance_mi"], abs=0.5)


def test_arrival_times_follow_the_driving_time(ask, departure):
    route = ask().json()["routes"][0]
    for checkpoint in route["checkpoints"]:
        expected = departure.timestamp() + checkpoint["mile"] / 50 * HOUR
        assert checkpoint["eta"] == pytest.approx(expected, abs=60)


def test_a_slow_stretch_of_road_delays_only_what_comes_after_it(ask, world, departure):
    points = line(DENVER, OMAHA)
    route = tomtom_route(points)
    end = route["progress"][-1]
    # The first half of the road takes three quarters of the time.
    half = {
        "pointIndex": 50,
        "distanceInMeters": end["distanceInMeters"] / 2,
        "travelTimeInSeconds": end["travelTimeInSeconds"] * 0.75,
    }
    route["progress"].insert(1, half)
    world.tomtom = lambda stops: httpx.Response(200, json={"routes": [route]})
    body = ask().json()["routes"][0]
    middle = min(body["checkpoints"], key=lambda c: abs(c["mile"] - body["distance_mi"] / 2))
    share = (middle["eta"] - departure.timestamp()) / body["duration_s"]
    assert share == pytest.approx(0.75, abs=0.04)


def test_tomtom_is_asked_for_a_loaded_truck_at_the_departure_time(ask, world, departure):
    ask(load_lb=45_000)
    sent = world.calls("tomtom")[0].url.params
    assert sent["travelMode"] == "truck"
    assert sent["maxAlternatives"] == "2"
    assert sent["departAt"] == departure.strftime("%Y-%m-%dT%H:%M:%SZ")
    assert int(sent["vehicleWeight"]) == round(80_000 * 0.45359237)  # 35,000 lb truck


def test_the_weather_is_asked_for_in_the_units_of_the_risk_rules(ask, world):
    ask()
    sent = world.calls("open-meteo")[0].url.params
    assert (sent["wind_speed_unit"], sent["precipitation_unit"]) == ("mph", "inch")


def test_steady_rain_and_showers_are_added_up(ask, world):
    world.weather = lambda place, time: {"rain": 0.2, "showers": 0.1}
    checkpoint = ask().json()["routes"][0]["checkpoints"][1]
    assert checkpoint["weather"]["rain_in_hr"] == 0.3
    assert (checkpoint["level"], checkpoint["causes"]) == ("high", ["rain"])


def test_each_checkpoint_uses_the_weather_at_its_own_arrival_time(ask, world, departure):
    """A storm that starts four hours after departure only touches the later checkpoints."""
    storm = departure.timestamp() + 4 * HOUR
    world.weather = lambda place, time: {"wind_speed_10m": 40 if time >= storm else 5}
    for checkpoint in ask().json()["routes"][0]["checkpoints"]:
        if checkpoint["eta"] <= storm - HOUR:
            assert checkpoint["level"] == "low"
        if checkpoint["eta"] >= storm:
            assert checkpoint["level"] == "high"
            assert checkpoint["causes"] == ["wind"]


def test_the_load_changes_the_risk_of_the_same_weather(ask, world):
    world.weather = lambda place, time: {"wind_speed_10m": 40}
    light = ask(load_lb=40_000).json()["routes"][0]["checkpoints"][3]
    heavy = ask(load_lb=40_001).json()["routes"][0]["checkpoints"][3]
    assert (light["level"], light["load_rule_applied"]) == ("high", False)
    assert (heavy["level"], heavy["load_rule_applied"]) == ("severe", True)


def test_a_longer_route_wins_when_it_avoids_severe_weather(ask, world):
    # The storm covers the two southern roads, and the straight, fastest one is among them.
    world.weather = lambda place, time: {
        "snowfall": 2.5 if place[0] < 41.8 and -102 < place[1] < -98 else 0
    }
    body = ask().json()
    best, fastest = body["routes"][0], min(body["routes"], key=lambda r: r["duration_s"])
    assert best["id"] == body["recommended_id"] != fastest["id"]
    assert fastest["miles_by_level"]["severe"] > 0 == best["miles_by_level"]["severe"]
    assert "fewer Severe miles" in body["explanation"]["reason"]
    assert "longer than the fastest route, but avoids" in body["explanation"]["tradeoff"]


def test_no_route_is_recommended_when_all_are_blocked(ask, world):
    world.weather = lambda place, time: {"wind_speed_10m": 60}
    body = ask().json()
    assert body["recommended_id"] is None
    assert body["explanation"]["headline"] == "Do not travel at this time"
    assert len(body["routes"]) == 3


def test_a_checkpoint_without_data_borrows_the_closest_forecast_and_says_so(ask, world):
    world.weather = lambda place, time: None if -101.15 < place[1] < -100.85 else {}
    checkpoints = [c for r in ask(interval_mi=10).json()["routes"] for c in r["checkpoints"]]
    estimated = [c for c in checkpoints if c["estimated_from_mi"] is not None]
    assert estimated
    assert all(0 < c["estimated_from_mi"] <= 25 for c in estimated)
    assert all(c["level"] == "low" for c in checkpoints)


def test_weather_that_is_missing_everywhere_is_unknown_and_never_low(ask, world):
    world.weather_status = 500
    response = ask()
    body = response.json()
    assert {c["level"] for r in body["routes"] for c in r["checkpoints"]} == {"unknown"}
    assert body["recommended_id"] is None
    assert {route["average_risk"] for route in body["routes"]} == {None}
    assert body["explanation"]["headline"] == "No recommendation"
    assert response["Cache-Control"] == "no-store"


def test_a_used_up_weather_limit_is_not_asked_again(ask, world):
    world.weather_status = 429
    ask()
    asked = [r.url.params["latitude"] for r in world.calls("open-meteo")]
    assert len(asked) == len(set(asked))


def test_cities_on_the_way_fill_in_missing_alternatives(ask, world):
    def answer(stops):
        points = [p for a, b in pairwise(stops) for p in line(a, b)]
        return httpx.Response(200, json={"routes": [tomtom_route(points)]})

    world.tomtom = answer
    body = ask().json()
    assert len(world.calls("tomtom")) == 4  # the trip, then one per city
    assert len(body["routes"]) == 3
    assert sum(route["via"] is not None for route in body["routes"]) == 2
    assert body["notices"] == []


def test_a_failed_search_for_more_routes_is_reported_and_not_kept(ask, world):
    direct = httpx.Response(200, json={"routes": [tomtom_route(line(DENVER, OMAHA))]})
    world.tomtom = lambda stops: direct if len(stops) == 2 else httpx.Response(429)
    response = ask()
    assert response.json()["notices"] == [
        "Only one truck route was found. TomTom did not answer every search, so there may be "
        "more. Compare again to look for them."
    ]
    assert response["Cache-Control"] == "no-store"
    before = len(world.calls("tomtom"))
    ask()
    assert len(world.calls("tomtom")) > before


def test_nearly_equal_routes_are_not_shown_twice(ask, world):
    same = httpx.Response(200, json={"routes": [tomtom_route(line(DENVER, OMAHA))]})
    world.tomtom = lambda stops: same
    body = ask().json()
    assert len(body["routes"]) == 1
    assert body["notices"] == [
        "Only one truck route was found. Other roads were much longer or nearly the same."
    ]


def test_the_backup_service_answers_when_tomtom_is_down(ask, world):
    world.tomtom = lambda stops: httpx.Response(500)
    world.valhalla = lambda: valhalla_answer(line(DENVER, OMAHA), line(DENVER, OMAHA, bend=1))
    body = ask().json()
    assert {route["provider"] for route in body["routes"]} == {"Valhalla"}
    assert body["routes"][0]["distance_mi"] == pytest.approx(485, abs=10)
    assert "backup service" in body["notices"][0]
    assert body["notices"][1] == "Only 2 truck routes were found."
    # Valhalla cannot read a query string in which spaces are written as "+".
    [request] = world.calls("valhalla")
    assert request.method == "POST"
    assert json.loads(request.content)["costing"] == "truck"


def test_a_clear_error_when_both_routing_services_are_down(ask, world):
    world.tomtom = lambda stops: httpx.Response(500)
    response = ask()
    assert response.status_code == 503
    assert response.json()["error"]["code"] == "service_down"
    assert "test-key" not in response.content.decode()


def test_a_place_no_truck_can_reach(ask, world):
    world.tomtom = lambda stops: httpx.Response(400, text="NO_ROUTE_FOUND")
    response = ask()
    assert response.status_code == 422
    assert not world.calls("valhalla")


@pytest.mark.parametrize(
    ("changes", "field"),
    [
        ({"origin": "51.5,-0.1"}, "origin"),
        ({"destination": "nowhere"}, "destination"),
        ({"destination": "39.74,-104.98"}, "destination"),
        ({"departure": "2020-01-01T08:00"}, "departure"),
        ({"departure": "2099-01-01T08:00"}, "departure"),
        ({"departure": "soon"}, "departure"),
        ({"load_lb": "-1"}, "load_lb"),
        ({"load_lb": "nan"}, "load_lb"),
        ({"load_lb": "80001"}, "load_lb"),
        ({"interval_mi": "15"}, "interval_mi"),
    ],
)
def test_bad_input_names_the_field(ask, world, changes, field):
    response = ask(**changes)
    assert response.status_code == 400
    assert response.json()["error"]["field"] == field
    assert not world.requests


def test_a_repeated_trip_uses_no_outside_calls(ask, world):
    ask()
    before = len(world.requests)
    ask()
    assert len(world.requests) == before


def test_a_forecast_with_gaps_is_asked_for_again(ask, world, departure):
    gap = departure.timestamp() + 30 * HOUR  # after the trip, so no checkpoint is unknown
    world.weather = lambda place, time: None if time == gap else {}
    assert ask().json()["recommended_id"]
    before = len(world.calls("open-meteo"))
    ask()
    assert len(world.calls("open-meteo")) == 2 * before


def test_the_corridor_covers_every_route(ask):
    body = ask().json()
    cells, size = body["corridor"]["cells"], body["corridor"]["cell_size_deg"]
    for route in body["routes"]:
        for checkpoint in route["checkpoints"]:
            lon, lat = checkpoint["location"]
            assert min(distance_mi((lat, lon), tuple(cell)) for cell in cells) <= size * 50
    # The sides are covered as well, not only the road.
    lat = max(c["location"][1] for r in body["routes"] for c in r["checkpoints"])
    assert max(cell[0] for cell in cells) >= lat + CORRIDOR_MI / 69 - size / 2


def test_heatmap_hours_and_layers_hold_their_own_weather(client, world, departure):
    start = departure.timestamp()
    # Hour by hour the wind grows. Rain and snow are stamped at the end of their hour.
    world.weather = lambda place, time: {
        "wind_speed_10m": max(0, (time - start) / HOUR),
        "rain": 0.3 if time == start + 6 * HOUR else 0,
        "snowfall": 1.5 if time == start + 11 * HOUR else 0,
    }
    query = {"cells": "40,-100;41,-100", "departure": start, "load_lb": 0}
    layers = client.get("/api/heatmap", query).json()["layers"]
    assert [frame[0] for frame in layers["wind"]] == list(range(49))
    assert [hour for hour, frame in enumerate(layers["rain"]) if frame == [0.3, 0.3]] == [5]
    assert [hour for hour, frame in enumerate(layers["snow"]) if frame == [1.5, 1.5]] == [10]
    assert [layers["risk"][hour][0] for hour in (0, 5, 10, 24, 25, 35, 45)] == [0, 2, 2, 0, 1, 2, 3]


def test_the_heatmap_covers_the_corridor_for_48_hours(ask, client, world):
    world.weather = lambda place, time: {"wind_speed_10m": 47}
    plan = ask().json()
    cells = plan["corridor"]["cells"]
    assert len(cells) <= MAX_CORRIDOR_CELLS
    query = {
        "cells": ";".join(f"{lat},{lon}" for lat, lon in cells),
        "departure": plan["departure"],
    }
    light = client.get("/api/heatmap", {**query, "load_lb": 30_000}).json()
    heavy = client.get("/api/heatmap", {**query, "load_lb": 30_001}).json()
    for layer in ("risk", "wind", "rain", "snow"):
        assert len(light["layers"][layer]) == 49
        assert all(len(frame) == len(cells) for frame in light["layers"][layer])
    assert light["missing_cells"] == 0
    assert {level for frame in light["layers"]["risk"] for level in frame} == {3}
    assert {level for frame in heavy["layers"]["risk"] for level in frame} == {4}


def test_heatmap_cells_without_a_forecast_are_empty(client, world, departure):
    world.weather_status = 500
    query = {"cells": "40,-100;41,-100", "departure": departure.timestamp(), "load_lb": 0}
    response = client.get("/api/heatmap", query)
    assert response.json()["missing_cells"] == 2
    assert response.json()["layers"]["risk"][0] == [None, None]
    assert response["Cache-Control"] == "no-store"


def test_a_heatmap_cell_with_only_some_hours_counts_as_missing(client, world, departure):
    stops = departure.timestamp() + 10 * HOUR
    world.weather = lambda place, time: None if place[0] == 40 and time > stops else {}
    query = {"cells": "40,-100;41,-100", "departure": departure.timestamp(), "load_lb": 0}
    body = client.get("/api/heatmap", query).json()
    assert body["missing_cells"] == 1
    assert body["layers"]["risk"][0] == [0, 0]
    assert body["layers"]["risk"][48] == [None, 0]
