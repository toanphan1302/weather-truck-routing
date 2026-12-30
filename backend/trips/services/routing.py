"""Truck routes from TomTom, with the public Valhalla server as a backup."""

from bisect import bisect_left, bisect_right
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from functools import cached_property

import httpx
from django.conf import settings

from ..geo import METERS_PER_MILE, LatLon, distance_mi, interpolate
from .errors import NoRouteError, ServiceError, ServiceSetupError

EMPTY_TRUCK_LB = 35_000
KG_PER_LB = 0.45359237
# A standard US tractor with a 53 ft trailer, in metres.
TRUCK_HEIGHT_M, TRUCK_WIDTH_M, TRUCK_LENGTH_M = 4.11, 2.59, 21.5

TOMTOM_URL = "https://api.tomtom.com/routing/1/calculateRoute/{places}/json"
VALHALLA_URL = "https://valhalla1.openstreetmap.de/route"
# The host stops a request after 60 seconds. These leave time for the backup and the weather.
TOMTOM_TIMEOUT_S = 10
VALHALLA_TIMEOUT_S = 15
# Valhalla codes for "no truck route": separate road networks, no road near a place, no path.
VALHALLA_NO_ROUTE = (170, 171, 442)
# What reading an answer raises when the answer does not have the expected shape.
BAD_ANSWER = (ValueError, KeyError, IndexError, TypeError, AttributeError)


@dataclass(frozen=True)
class Route:
    points: list[LatLon]
    miles: list[float]  # distance from the start, for each point
    seconds: list[float]  # driving time from the start, for each point
    provider: str
    via: str | None = None  # the city used to force this route, if any

    @property
    def length_mi(self) -> float:
        return self.miles[-1]

    @property
    def duration_s(self) -> float:
        return self.seconds[-1]

    @cached_property
    def _lats(self) -> list[float]:
        return [lat for lat, _ in self.points]

    @cached_property
    def _lons(self) -> list[float]:
        return [lon for _, lon in self.points]

    def position(self, mile: float) -> LatLon:
        return interpolate(mile, self.miles, self._lats), interpolate(mile, self.miles, self._lons)

    def seconds_at(self, mile: float) -> float:
        return interpolate(mile, self.miles, self.seconds)

    def between(self, start_mi: float, end_mi: float) -> list[LatLon]:
        """The road between two distances, with exact end points."""
        first, last = bisect_right(self.miles, start_mi), bisect_left(self.miles, end_mi)
        return [self.position(start_mi), *self.points[first:last], self.position(end_mi)]


def build_route(
    points: list[LatLon],
    progress: Sequence[tuple[int, float, float]],
    provider: str,
    via: str | None = None,
) -> Route:
    """Give every point a distance and time from sparse (point index, miles, seconds) marks.

    Raises ValueError when they do not describe a real drive.
    """
    if len(points) < 2 or not progress:
        raise ValueError("a route needs a line and its progress")
    walked = [0.0]
    for previous, current in zip(points, points[1:]):
        walked.append(walked[-1] + distance_mi(previous, current))
    marks = [walked[index] for index, _, _ in progress]
    mark_miles = [miles for _, miles, _ in progress]
    mark_seconds = [seconds for _, _, seconds in progress]
    route = Route(
        points=points,
        miles=[interpolate(w, marks, mark_miles) for w in walked],
        seconds=[interpolate(w, marks, mark_seconds) for w in walked],
        provider=provider,
        via=via,
    )
    if not (route.length_mi > 0 and route.duration_s > 0):
        raise ValueError("a route needs a length and a driving time")
    return route


def tomtom_routes(
    client: httpx.Client,
    stops: Sequence[LatLon],
    departure: datetime,
    load_lb: float,
    via: str | None = None,
) -> list[Route]:
    if not settings.TOMTOM_API_KEY:
        raise ServiceSetupError("TomTom: no key is set")
    params = {
        "key": settings.TOMTOM_API_KEY,
        "travelMode": "truck",
        "traffic": "true",
        # TomTom gives no alternatives when a via point is set.
        "maxAlternatives": 0 if via else 2,
        "extendedRouteRepresentation": ["distance", "travelTime"],
        "vehicleCommercial": "true",
        "vehicleWeight": round((EMPTY_TRUCK_LB + load_lb) * KG_PER_LB),
        "vehicleHeight": TRUCK_HEIGHT_M,
        "vehicleWidth": TRUCK_WIDTH_M,
        "vehicleLength": TRUCK_LENGTH_M,
    }
    # TomTom refuses a departure in the past; leaving the value out means "now".
    if departure > datetime.now(UTC) + timedelta(minutes=2):
        params["departAt"] = departure.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
    places = ":".join(f"{lat:.5f},{lon:.5f}" for lat, lon in stops)

    # The request URL holds the key, so httpx error text must never reach a log or a user.
    try:
        url = TOMTOM_URL.format(places=places)
        response = client.get(url, params=params, timeout=TOMTOM_TIMEOUT_S)
    except httpx.HTTPError as error:
        raise ServiceError(f"TomTom: {type(error).__name__}") from None
    if response.status_code == 400 and any(
        code in response.text for code in ("NO_ROUTE_FOUND", "MAP_MATCHING_FAILURE")
    ):
        raise NoRouteError
    if response.status_code in (401, 403):
        raise ServiceSetupError(f"TomTom: HTTP {response.status_code}, so it refused the key")
    if response.status_code != 200:
        raise ServiceError(f"TomTom: HTTP {response.status_code}")
    try:
        routes = [_parse_tomtom(route, via) for route in response.json()["routes"]]
    except BAD_ANSWER:
        raise ServiceError("TomTom: unexpected answer") from None
    if not routes:
        raise ServiceError("TomTom: an answer without routes")
    return routes


def _parse_tomtom(route: dict, via: str | None) -> Route:
    points = [(p["latitude"], p["longitude"]) for leg in route["legs"] for p in leg["points"]]
    progress = [
        (
            mark["pointIndex"],
            mark["distanceInMeters"] / METERS_PER_MILE,
            mark["travelTimeInSeconds"],
        )
        for mark in route["progress"]
    ]
    return build_route(points, progress, "TomTom", via)


def valhalla_routes(
    client: httpx.Client, origin: LatLon, destination: LatLon, load_lb: float
) -> list[Route]:
    query = {
        "locations": [{"lat": lat, "lon": lon} for lat, lon in (origin, destination)],
        "costing": "truck",
        "costing_options": {
            "truck": {
                "height": TRUCK_HEIGHT_M,
                "width": TRUCK_WIDTH_M,
                "length": TRUCK_LENGTH_M,
                "weight": round((EMPTY_TRUCK_LB + load_lb) * KG_PER_LB / 1000, 1),
            }
        },
        "alternates": 2,
        "units": "miles",
    }
    try:
        response = client.post(VALHALLA_URL, json=query, timeout=VALHALLA_TIMEOUT_S)
    except httpx.HTTPError as error:
        raise ServiceError(f"Valhalla: {type(error).__name__}") from None
    try:
        body = response.json()
        # Other errors are limits or faults of the server.
        if body.get("error_code") in VALHALLA_NO_ROUTE:
            raise NoRouteError
        if response.status_code != 200:
            raise ServiceError(f"Valhalla: HTTP {response.status_code}")
        trips = [body["trip"], *(alternate["trip"] for alternate in body.get("alternates", []))]
        return [_parse_valhalla(trip) for trip in trips]
    except BAD_ANSWER:
        raise ServiceError("Valhalla: unexpected answer") from None


def _parse_valhalla(trip: dict) -> Route:
    leg = trip["legs"][0]
    points = decode_polyline(leg["shape"])
    miles = seconds = 0.0
    progress = []
    for maneuver in leg["maneuvers"]:
        # The final "you have arrived" maneuver has no length and is replaced below.
        if maneuver["begin_shape_index"] < len(points) - 1:
            progress.append((maneuver["begin_shape_index"], miles, seconds))
        miles += maneuver["length"]
        seconds += maneuver["time"]
    progress.append((len(points) - 1, miles, seconds))
    return build_route(points, progress, "Valhalla")


def decode_polyline(text: str, precision: float = 1e-6) -> list[LatLon]:
    """Decode the compressed line format used by Valhalla."""
    numbers = []
    value = shift = 0
    for character in text:
        byte = ord(character) - 63
        value |= (byte & 0x1F) << shift
        shift += 5
        if byte < 0x20:
            numbers.append(~(value >> 1) if value & 1 else value >> 1)
            value = shift = 0
    points = []
    lat = lon = 0
    for lat_step, lon_step in zip(numbers[::2], numbers[1::2]):
        lat += lat_step
        lon += lon_step
        points.append((lat * precision, lon * precision))
    return points
