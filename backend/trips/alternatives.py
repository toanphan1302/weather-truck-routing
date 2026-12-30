"""Finds up to three useful and different truck routes for a trip."""

import logging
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
SAME_ROAD_MI = 2
MAX_VIA_REQUESTS = 3
MAX_VIA_DETOUR = 1.35  # straight-line distance through the city, against going direct


@dataclass(frozen=True)
class RouteSet:
    routes: list[Route]  # fastest first
    notices: list[str] = field(default_factory=list)
    # False when a service failed, so asking again could give more or better routes.
    complete: bool = True


def find_routes(
    client: httpx.Client, origin: LatLon, destination: LatLon, departure: datetime, load_lb: float
) -> RouteSet:
    """Routes for a trip. A complete answer is kept in memory for 15 minutes."""
    key = f"{origin}{destination}{departure:%Y%m%d%H%M}{load_lb}".replace(" ", "")
    saved = caches["routes"].get(key)
    if saved is None:
        saved = _find_routes(client, origin, destination, departure, load_lb)
        if saved.complete:
            caches["routes"].set(key, saved)
    return saved


def _find_routes(
    client: httpx.Client, origin: LatLon, destination: LatLon, departure: datetime, load_lb: float
) -> RouteSet:
    try:
        found = tomtom_routes(client, [origin, destination], departure, load_lb)
    except ServiceError as error:
        logger.warning("Using the backup routing service: %s", error)
        return _backup_routes(client, origin, destination, load_lb)

    fastest = min(route.duration_s for route in found)
    good = [route for route in found if route.duration_s <= fastest * MAX_SLOWDOWN]
    failures = 0
    if len(good) < WANTED_ROUTES:
        more, failures = _via_routes(client, origin, destination, departure, load_lb, good)
        good += more
    # A slow route still helps the driver when there is nothing better to show.
    slow = [route for route in found if route.duration_s > fastest * MAX_SLOWDOWN]
    routes = (good + slow)[:WANTED_ROUTES]
    routes.sort(key=lambda r: r.duration_s)
    if len(routes) == WANTED_ROUTES:
        return RouteSet(routes)
    why = (
        "TomTom did not answer every search, so there may be more. Compare again to look for them."
        if failures
        else "Other roads were much longer or nearly the same."
    )
    return RouteSet(routes, [f"{_count_text(len(routes))} {why}"], complete=not failures)


def _backup_routes(
    client: httpx.Client, origin: LatLon, destination: LatLon, load_lb: float
) -> RouteSet:
    routes = valhalla_routes(client, [origin, destination], load_lb)[:WANTED_ROUTES]
    notices = [
        "TomTom did not answer, so these routes come from the backup service (Valhalla). "
        "Its driving times do not include traffic."
    ]
    if len(routes) < WANTED_ROUTES:
        notices.append(_count_text(len(routes)))
    return RouteSet(sorted(routes, key=lambda r: r.duration_s), notices, complete=False)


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
    """Routes through other cities that are worth showing, and how many searches failed."""

    def request(city: City) -> list[Route] | None:
        stops = [origin, city.location, destination]
        try:
            return tomtom_routes(client, stops, departure, load_lb, via=city.label)
        except NoRouteError:
            return []
        except ServiceError as error:
            # One search that fails must not spoil the trip.
            logger.warning("No route through %s: %s", city.label, error)
            return None

    cities = via_cities(origin, destination, existing)
    with ThreadPoolExecutor(MAX_VIA_REQUESTS) as pool:
        answers = list(pool.map(request, cities))
    candidates = [route for routes in answers if routes for route in routes]

    limit = min(route.duration_s for route in existing) * MAX_SLOWDOWN
    kept: list[Route] = []
    for route in sorted(candidates, key=lambda r: r.duration_s):
        is_new = all(overlap(route, other) <= MAX_OVERLAP for other in [*existing, *kept])
        if route.duration_s <= limit and is_new:
            kept.append(route)
    return kept, answers.count(None)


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
    names = []
    for i, cities in enumerate(passed):
        others = {city for j, list_ in enumerate(passed) if j != i for city in list_}
        own = [city for city in cities if city not in others]
        largest = sorted(own, key=lambda c: c.population, reverse=True)[:2]
        in_order = [city.name for city in own if city in largest]
        if in_order:
            names.append("Through " + " and ".join(in_order))
        else:
            # Routes arrive fastest first.
            names.append("Fastest road" if i == 0 else f"Alternative {i}")
    return names
