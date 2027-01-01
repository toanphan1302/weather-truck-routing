"""Stand-ins for TomTom, Valhalla and Open-Meteo, so tests never use the network."""

import json
from collections.abc import Callable
from datetime import UTC, datetime

import httpx

from trips.geo import METERS_PER_MILE, LatLon, distance_mi

REAL_CLIENT = httpx.Client  # kept here because the tests replace httpx.Client
HOUR = 3600
DENVER, OMAHA = (39.74, -104.98), (41.26, -95.93)
CALM = {"wind_speed_10m": 5, "wind_gusts_10m": 9, "rain": 0, "showers": 0, "snowfall": 0}


def line(start: LatLon, end: LatLon, steps: int = 100, bend: float = 0) -> list[LatLon]:
    """Points from start to end. A bend moves the middle north, to make a different road."""
    points = []
    for i in range(steps + 1):
        t = i / steps
        lat = start[0] + (end[0] - start[0]) * t + bend * 4 * t * (1 - t)
        points.append((lat, start[1] + (end[1] - start[1]) * t))
    return points


def length(points: list[LatLon]) -> float:
    return sum(distance_mi(a, b) for a, b in zip(points, points[1:]))


def tomtom_route(points: list[LatLon], mph: float = 50) -> dict:
    miles = length(points)
    seconds = miles / mph * HOUR
    return {
        "legs": [{"points": [{"latitude": lat, "longitude": lon} for lat, lon in points]}],
        "progress": [
            {"pointIndex": 0, "distanceInMeters": 0, "travelTimeInSeconds": 0},
            {
                "pointIndex": len(points) - 1,
                "distanceInMeters": miles * METERS_PER_MILE,
                "travelTimeInSeconds": seconds,
            },
        ],
    }


def encode_polyline(points: list[LatLon]) -> str:
    text, last = "", (0, 0)
    for point in points:
        now = tuple(round(value * 1e6) for value in point)
        for step in (now[0] - last[0], now[1] - last[1]):
            value = ~(step << 1) if step < 0 else step << 1
            while value >= 0x20:
                text += chr((0x20 | (value & 0x1F)) + 63)
                value >>= 5
            text += chr(value + 63)
        last = now
    return text


class FakeWorld:
    """Answers the three services. Change its attributes to change the world."""

    def __init__(self):
        self.tomtom: Callable[[list[LatLon]], httpx.Response] = lambda stops: httpx.Response(
            200,
            json={"routes": [tomtom_route(line(stops[0], stops[-1], bend=b)) for b in (0, 1, 2)]},
        )
        # (path, query) -> an answer for a place search
        self.places: Callable[[str, httpx.QueryParams], httpx.Response] = lambda path, query: (
            httpx.Response(200, json={"results": [], "addresses": []})
        )
        self.valhalla = lambda: httpx.Response(503, json={})
        # (place, epoch seconds) -> changes to calm weather, or None when there is no data
        self.weather: Callable[[LatLon, int], dict | None] = lambda place, time: {}
        self.weather_status = 200
        self.requests: list[httpx.Request] = []

    def client(self) -> httpx.Client:
        return REAL_CLIENT(transport=httpx.MockTransport(self._answer))

    def calls(self, host: str) -> list[httpx.Request]:
        return [request for request in self.requests if host in request.url.host]

    def _answer(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if "tomtom" in request.url.host and "/search/" in request.url.path:
            return self.places(request.url.raw_path.decode(), request.url.params)
        if "tomtom" in request.url.host:
            text = request.url.path.split("/calculateRoute/")[1].removesuffix("/json")
            return self.tomtom([tuple(map(float, stop.split(","))) for stop in text.split(":")])
        if "valhalla" in request.url.host:
            return self.valhalla()
        return self._forecast(request.url.params)

    def _forecast(self, params: httpx.QueryParams) -> httpx.Response:
        if self.weather_status != 200:
            return httpx.Response(self.weather_status, json={"error": True})
        first, last = (_epoch(params[key]) for key in ("start_hour", "end_hour"))
        hours = range(first, last + 1, HOUR)
        answers = []
        for lat, lon in zip(params["latitude"].split(","), params["longitude"].split(",")):
            rows = [self.weather((float(lat), float(lon)), time) for time in hours]
            values = {
                name: [None if row is None else {**CALM, **row}[name] for row in rows]
                for name in CALM
            }
            answers.append({"hourly": {"time": list(hours), **values}})
        return httpx.Response(200, json=answers if len(answers) > 1 else answers[0])


def valhalla_answer(*lines: list[LatLon], mph: float = 50) -> httpx.Response:
    trips = []
    for points in lines:
        miles = length(points)
        maneuvers = [
            {"begin_shape_index": 0, "length": miles, "time": miles / mph * HOUR},
            {"begin_shape_index": len(points) - 1, "length": 0, "time": 0},
        ]
        trips.append(
            {"trip": {"legs": [{"shape": encode_polyline(points), "maneuvers": maneuvers}]}}
        )
    body = {**trips[0], "alternates": trips[1:]}
    return httpx.Response(200, content=json.dumps(body))


def _epoch(text: str) -> int:
    return int(datetime.strptime(text, "%Y-%m-%dT%H:%M").replace(tzinfo=UTC).timestamp())
