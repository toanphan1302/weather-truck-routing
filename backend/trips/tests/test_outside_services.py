"""What happens when an outside service gives a strange answer, or a poor one."""

import importlib
import logging
import time
from itertools import pairwise

import httpx
import pytest

import config.settings

from .fakes import DENVER, OMAHA, line, tomtom_route, valhalla_answer

DIRECT = tomtom_route(line(DENVER, OMAHA))


def tomtom(*routes):
    return httpx.Response(200, json={"routes": routes})


def almost_the_same_road():
    """The direct road, but with another way into the city for the last 12%."""
    road = line(DENVER, OMAHA)
    return tomtom_route([*road[:88], *line(road[88], OMAHA, steps=12, bend=0.3)])


BAD_ROUTES = [
    {"routes": []},
    {"routes": None},
    {"routes": [None]},
    {"routes": [{"legs": [], "progress": []}]},
    {"routes": [{**DIRECT, "progress": []}]},
    {"routes": [{**DIRECT, "legs": [{"points": None}]}]},
    {"routes": [{**DIRECT, "progress": [{"pointIndex": 0}]}]},
    ["not", "an", "object"],
    None,
]


@pytest.mark.parametrize("answer", BAD_ROUTES)
def test_a_strange_tomtom_answer_leads_to_the_backup(ask, world, answer):
    world.tomtom = lambda stops: httpx.Response(200, json=answer)
    world.valhalla = lambda: valhalla_answer(line(DENVER, OMAHA))
    assert {route["provider"] for route in ask().json()["routes"]} == {"Valhalla"}


@pytest.mark.parametrize("answer", BAD_ROUTES)
def test_a_strange_answer_for_another_road_does_not_spoil_the_trip(ask, world, answer):
    world.tomtom = lambda stops: (
        tomtom(DIRECT) if len(stops) == 2 else httpx.Response(200, json=answer)
    )
    body = ask().json()
    assert len(body["routes"]) == 1
    assert "a better route may be missing" in body["notices"][1]


@pytest.mark.parametrize("answer", [None, [], {}, {"trip": None}, {"trip": {"legs": []}}])
def test_a_strange_backup_answer_is_a_clear_error(ask, world, answer):
    world.tomtom = lambda stops: httpx.Response(500)
    world.valhalla = lambda: httpx.Response(200, json=answer)
    assert ask().json()["error"]["code"] == "service_down"


@pytest.mark.parametrize("code", [170, 171, 442])
def test_the_backup_can_also_say_that_there_is_no_route(ask, world, code):
    world.tomtom = lambda stops: httpx.Response(500)
    world.valhalla = lambda: httpx.Response(400, json={"error_code": code})
    assert ask().json()["error"]["code"] == "no_route"


def test_the_backup_answer_is_kept_for_three_minutes(ask, world, monkeypatch):
    world.tomtom = lambda stops: httpx.Response(500)
    world.valhalla = lambda: valhalla_answer(line(DENVER, OMAHA))
    assert ask()["Cache-Control"] == "no-store"
    ask()
    assert len(world.calls("valhalla")) == 1
    later = time.time() + 181
    monkeypatch.setattr(time, "time", lambda: later)
    ask()
    assert len(world.calls("valhalla")) == 2


def test_copies_of_one_road_are_shown_once(ask, world):
    world.tomtom = lambda stops: tomtom(DIRECT, DIRECT, DIRECT)
    body = ask().json()
    assert len(world.calls("tomtom")) == 4  # copies do not stop the search for other roads
    assert len(body["routes"]) == 1


def test_a_nearly_equal_road_is_shown_only_when_there_is_nothing_better(ask, world):
    similar = almost_the_same_road()
    world.tomtom = lambda stops: tomtom(DIRECT, similar) if len(stops) == 2 else tomtom(DIRECT)
    assert len(ask().json()["routes"]) == 2

    others = [tomtom_route(line(DENVER, OMAHA, bend=bend)) for bend in (1, 2)]
    world.tomtom = lambda stops: tomtom(DIRECT, similar, *others)
    miles = [route["distance_mi"] for route in ask(load_lb=1).json()["routes"]]
    longest = [others[1]["progress"][-1]["distanceInMeters"] / 1609.344]
    assert miles[-1:] == pytest.approx(longest, abs=1)


def test_a_road_through_a_city_must_not_be_much_slower(ask, world):
    def answer(mph):
        def respond(stops):
            points = [p for a, b in pairwise(stops) for p in line(a, b)]
            return tomtom(tomtom_route(points, mph if len(stops) > 2 else 50))

        return respond

    world.tomtom = answer(30)
    assert len(ask().json()["routes"]) == 1
    world.tomtom = answer(45)
    assert len(ask(load_lb=1).json()["routes"]) > 1


def test_a_slow_tomtom_road_gives_its_place_to_a_better_road(ask, world):
    slow = tomtom_route(line(DENVER, OMAHA, bend=1), mph=20)
    other = tomtom_route(line(DENVER, OMAHA, bend=-1))

    def respond(stops):
        if len(stops) == 2:
            return tomtom(DIRECT, other, slow)
        return tomtom(tomtom_route([p for a, b in pairwise(stops) for p in line(a, b)]))

    world.tomtom = respond
    routes = ask().json()["routes"]
    assert len(world.calls("tomtom")) == 4
    assert len(routes) == 3
    assert max(r["duration_s"] for r in routes) < 1.4 * min(r["duration_s"] for r in routes)


def test_a_slow_tomtom_road_fills_an_empty_place(ask, world):
    slow = tomtom_route(line(DENVER, OMAHA, bend=1), mph=20)
    world.tomtom = lambda stops: tomtom(slow, DIRECT) if len(stops) == 2 else tomtom(DIRECT)
    routes = ask().json()["routes"]
    assert len(world.calls("tomtom")) == 4
    assert [route["duration_s"] for route in routes] == sorted(r["duration_s"] for r in routes)
    assert len(routes) == 2


@pytest.mark.parametrize("status", [401, 403])
def test_a_refused_key_is_logged_as_an_error(ask, world, caplog, status):
    world.tomtom = lambda stops: httpx.Response(status)
    ask()
    assert "refused the key" in next(r.message for r in caplog.records if r.levelname == "ERROR")


def test_the_key_never_reaches_a_log(ask, world, caplog):
    caplog.set_level(logging.DEBUG)
    ask()
    world.tomtom = lambda stops: httpx.Response(500)
    ask(load_lb=1)
    assert "backup routing service" in caplog.text
    assert "test-key" not in caplog.text


def test_server_errors_reach_the_console_without_debug():
    handlers = logging.getLogger("django").handlers
    [console] = [handler for handler in handlers if type(handler) is logging.StreamHandler]
    assert not console.filters  # Django's own handler works only when DEBUG is on


def test_extra_hosts_are_added_to_the_usual_ones(monkeypatch):
    monkeypatch.setenv("DJANGO_SECRET_KEY", "test")
    monkeypatch.setenv("DJANGO_ALLOWED_HOSTS", " example.com , ")
    hosts = importlib.reload(config.settings).ALLOWED_HOSTS
    assert hosts == [".vercel.app", "localhost", "127.0.0.1", "example.com"]


def change_forecast(monkeypatch, world, change):
    original = world._forecast

    def changed(params):
        body = original(params).json()
        for item in body if isinstance(body, list) else [body]:
            change(item["hourly"])
        return httpx.Response(200, json=body)

    monkeypatch.setattr(world, "_forecast", changed)


@pytest.mark.parametrize(
    "change",
    [
        lambda hourly: hourly.pop("wind_speed_10m"),
        lambda hourly: hourly.update(snowfall=None),
        lambda hourly: hourly["rain"].pop(),
        lambda hourly: hourly.update(showers=["much"] * len(hourly["showers"])),
        lambda hourly: hourly.update(wind_speed_10m=[True] * len(hourly["time"])),
    ],
)
def test_a_damaged_forecast_is_unknown_and_never_low(ask, world, monkeypatch, caplog, change):
    change_forecast(monkeypatch, world, change)
    response = ask()
    levels = {c["level"] for r in response.json()["routes"] for c in r["checkpoints"]}
    assert levels == {"unknown"}
    assert response["Cache-Control"] == "no-store"
    assert "have gaps" in caplog.text


def test_missing_gusts_do_not_matter(ask, world, monkeypatch):
    change_forecast(monkeypatch, world, lambda hourly: hourly.pop("wind_gusts_10m"))
    checkpoint = ask().json()["routes"][0]["checkpoints"][0]
    assert (checkpoint["level"], checkpoint["weather"]["gust_mph"]) == ("low", None)
