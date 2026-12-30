"""Finds up to three useful and different truck routes for a trip."""

import logging
from collections import Counter
from collections.abc import Sequence
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from datetime import datetime

import httpx
from django.core.cache import caches

from .cities import City, all_cities, cities_along
from .geo import LatLon, PointIndex, distance_mi
from .services.errors import NoRouteError, ServiceError
from .services.routing import Route, tomtom_routes, valhalla_routes

logger = logging.getLogger(__name__)

WANTED_ROUTES = 3
MAX_SLOWDOWN = 1.4  # a route this much slower than the fastest is not a real choice
MAX_OVERLAP = 0.8  # routes that share more than this are the same choice
SAME_ROUTE = 0.95  # above this there is nothing new to show, even to fill an empty place
SAME_ROAD_MI = 2
MAX_VIA_REQUESTS = 3
MAX_VIA_DETOUR = 1.35  # straight-line distance through the city, against going direct


@dataclass(frozen=True)
class RouteSet:
    routes: list[Route]  # fastest first
    notices: list[str] = field(default_factory=list)
    # False when a service failed, so asking again could give more or better routes.
    complete: bool = True
    keep_s: int = 15 * 60  # how long to remember the answer; 0 means ask again every time


def find_routes(
    client: httpx.Client, origin: LatLon, destination: LatLon, departure: datetime, load_lb: float
) -> RouteSet:
    """Routes for a trip, from memory when the same trip was planned a short time ago."""
    # The clock time is not enough: one hour happens twice when the clocks go back.
    minute = int(departure.timestamp() // 60)
    key = f"{origin}{destination}@{minute}@{load_lb}".replace(" ", "")
    saved = caches["routes"].get(key)
    if saved is None:
        saved = _find_routes(client, origin, destination, departure, load_lb)
        if saved.keep_s:
            caches["routes"].set(key, saved, saved.keep_s)
    return saved


def _find_routes(
    client: httpx.Client, origin: LatLon, destination: LatLon, departure: datetime, load_lb: float
) -> RouteSet:
    try:
        found = tomtom_routes(client, [origin, destination], departure, load_lb)
    except ServiceError as error:
        logger.log(error.log_level, "Using the backup routing service: %s", error)
        return _backup_routes(client, origin, destination, load_lb)

    limit = min(route.duration_s for route in found) * MAX_SLOWDOWN
    routes = _different([route for route in found if route.duration_s <= limit], [])
    failures = 0
    if len(routes) < WANTED_ROUTES:
        more, failures = _via_routes(client, origin, destination, departure, load_lb, routes)
        routes += _different([route for route in more if route.duration_s <= limit], routes)
    # TomTom's slow routes, then its similar ones, still help when there is nothing better.
    for max_overlap in (MAX_OVERLAP, SAME_ROUTE):
        if len(routes) < WANTED_ROUTES:
            routes += _different(found, routes, max_overlap)
    routes = sorted(routes[:WANTED_ROUTES], key=lambda r: r.duration_s)

    notices = []
    if len(routes) < WANTED_ROUTES:
        why = "" if failures else " Other roads were much longer or nearly the same."
        notices.append(_count_text(len(routes)) + why)
    if failures:
        notices.append(
            "TomTom did not answer every search for other roads, so a better route may be "
            "missing. Compare again to look for it."
        )
        return RouteSet(routes, notices, complete=False, keep_s=0)
    return RouteSet(routes, notices)


def _different(
    routes: Sequence[Route], existing: Sequence[Route], max_overlap: float = MAX_OVERLAP
) -> list[Route]:
    """The routes that are a new choice next to the existing ones and each other."""
    kept: list[Route] = []
    for route in sorted(routes, key=lambda r: r.duration_s):
        if all(overlap(route, other) <= max_overlap for other in [*existing, *kept]):
            kept.append(route)
    return kept


def _backup_routes(
    client: httpx.Client, origin: LatLon, destination: LatLon, load_lb: float
) -> RouteSet:
    routes = valhalla_routes(client, origin, destination, load_lb)[:WANTED_ROUTES]
    notices = [
        "TomTom did not answer, so these routes come from the backup service (Valhalla). "
        "Its driving times do not include traffic."
    ]
    if len(routes) < WANTED_ROUTES:
        notices.append(f"{_count_text(len(routes))} The backup service finds fewer alternatives.")
    # Kept for a short time: the public backup server must not get the same question repeatedly,
    # and TomTom must get another chance soon.
    routes.sort(key=lambda r: r.duration_s)
    return RouteSet(routes, notices, complete=False, keep_s=3 * 60)


def _count_text(count: int) -> str:
    amount = "Only one truck route was" if count == 1 else f"Only {count} truck routes were"
    return f"{amount} found."


def _via_routes(
    client: httpx.Client,
    origin: LatLon,
    destination: LatLon,
    departure: datetime,
    load_lb: float,
    existing: Sequence[Route],
) -> tuple[list[Route], int]:
    """Routes through other cities, and how many of the searches failed."""

    def request(city: City) -> list[Route] | None:
        stops = [origin, city.location, destination]
        try:
            return tomtom_routes(client, stops, departure, load_lb, via=city.label)
        except NoRouteError:
            return []
        except ServiceError as error:
            # One search that fails must not spoil the trip.
            logger.log(error.log_level, "No route through %s: %s", city.label, error)
            return None

    cities = via_cities(origin, destination, existing)
    with ThreadPoolExecutor(MAX_VIA_REQUESTS) as pool:
        answers = list(pool.map(request, cities))
    return [route for routes in answers if routes for route in routes], answers.count(None)


def via_cities(origin: LatLon, destination: LatLon, existing: Sequence[Route]) -> list[City]:
    """Cities that lie roughly on the way, but away from the routes already found."""
    direct = distance_mi(origin, destination)
    roads = PointIndex([p for route in existing for p in sample(route, 5)])
    candidates = []
    for city in all_cities():
        before = distance_mi(origin, city.location)
        after = distance_mi(city.location, destination)
        detour = (before + after) / direct
        on_the_way = min(before, after) > direct * 0.2 and detour <= MAX_VIA_DETOUR
        if on_the_way and roads.distance_to(city.location) > 15:
            candidates.append((detour, city))

    chosen: list[City] = []
    for _, city in sorted(candidates, key=lambda item: item[0]):
        # Spread the choices out, or all three cities could sit on one road.
        if all(distance_mi(city.location, c.location) > direct * 0.15 for c in chosen):
            chosen.append(city)
        if len(chosen) == MAX_VIA_REQUESTS:
            break
    return chosen


def sample(route: Route, every_mi: float) -> list[LatLon]:
    """Points at even distances along a route, with both ends."""
    steps = max(1, round(route.length_mi / every_mi))
    return [route.position(route.length_mi * i / steps) for i in range(steps + 1)]


def overlap(route: Route, other: Route) -> float:
    """The share of a route that runs on (or right beside) another route."""
    roads = PointIndex(sample(other, 1))
    points = sample(route, 5)
    return sum(roads.distance_to(p) <= SAME_ROAD_MI for p in points) / len(points)


def route_names(routes: Sequence[Route]) -> list[str]:
    """Name each route after the largest cities that only it passes."""
    passed = []
    for route in routes:
        start, end = route.points[0], route.points[-1]
        passed.append(
            [
                city
                for city in cities_along(sample(route, 5), 12)
                if min(distance_mi(city.location, start), distance_mi(city.location, end)) > 30
            ]
        )
    every_city = {city for cities in passed for city in cities}
    uses = Counter(city.name for city in every_city)
    names = []
    for i, cities in enumerate(passed):
        others = {city for j, list_ in enumerate(passed) if j != i for city in list_}
        own = [city for city in cities if city not in others]
        largest = sorted(own, key=lambda c: c.population, reverse=True)[:2]
        # Two routes can pass different cities with one name, such as Springfield.
        in_order = [
            city.label if uses[city.name] > 1 else city.name for city in own if city in largest
        ]
        if in_order:
            names.append("Through " + " and ".join(in_order))
        else:
            # Routes arrive fastest first.
            names.append("Fastest road" if i == 0 else f"Alternative {i}")
    return names
