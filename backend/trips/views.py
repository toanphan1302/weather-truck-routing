"""The API calls: plan a trip, load its heatmap, and find places when Photon is down.

They only read data, so they are GET requests. That lets the browser and the hosting CDN keep a
good answer for a few minutes, which saves calls to the weather and routing services.
"""

import logging
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from functools import wraps
from math import isfinite
from zoneinfo import ZoneInfo

import httpx
import tzfpy
from django.http import HttpRequest, JsonResponse, QueryDict
from django.views.decorators.http import require_GET

from .geo import LatLon, distance_mi
from .planner import MAX_CORRIDOR_CELLS, TripRequest, heatmap, plan_trip
from .services.errors import NoRouteError, ServiceError
from .services.places import nearest_town, search_places

logger = logging.getLogger(__name__)

# The 48 contiguous states, with a small margin.
LAT_RANGE = (24.0, 50.0)
LON_RANGE = (-125.5, -66.0)
# The heatmap covers 25 miles and half a cell on each side of a road, so it can pass the border.
CELL_LAT_RANGE = (20.0, 54.0)
CELL_LON_RANGE = (-130.0, -61.0)
# The ranges above also hold parts of Canada and Mexico. Those have time zones of their own.
US_ZONES = {
    f"America/{city}"
    for city in (
        "New_York Detroit Chicago Menominee Denver Boise Phoenix Los_Angeles "  # one zone each
        "Indiana Kentucky North_Dakota"  # groups, such as America/Indiana/Knox
    ).split()
}
# The driver picks one of these. The app reads and shows every time in it.
TIME_ZONES = ("America/New_York", "America/Chicago", "America/Denver", "America/Los_Angeles")
MAX_LOAD_LB = 80_000
MAX_PLACE_LENGTH = 200
INTERVALS_MI = (10, 25, 50)
MAX_DAYS_AHEAD = 7
CACHE_SECONDS = 600


class InputError(Exception):
    def __init__(self, field: str, message: str):
        super().__init__(message)
        self.field = field


def _error(status: int, code: str, message: str, field: str | None = None) -> JsonResponse:
    return JsonResponse(
        {"error": {"code": code, "message": message, "field": field}}, status=status
    )


def api_view(view: Callable[[httpx.Client, QueryDict], tuple[dict, bool]]):
    """Share one HTTP client and turn known failures into clear answers.

    A view returns its data, and whether that data is complete enough to be cached.
    """

    @require_GET
    @wraps(view)
    def wrapper(request: HttpRequest) -> JsonResponse:
        try:
            with httpx.Client() as client:
                data, complete = view(client, request.GET)
        except InputError as error:
            return _error(400, "bad_input", str(error), error.field)
        except NoRouteError:
            return _error(
                422,
                "no_route",
                "No truck route connects these two places. Try an address closer to a main road.",
            )
        except ServiceError as error:
            logger.log(error.log_level, "Service failure: %s", error)
            return _error(
                503,
                "service_down",
                "The routing services are not answering. Your trip is still in the form, "
                "so you can try again in a minute.",
            )
        response = JsonResponse(data)
        response["Cache-Control"] = (
            f"public, max-age=60, s-maxage={CACHE_SECONDS}" if complete else "no-store"
        )
        return response

    return wrapper


@api_view
def plan(client: httpx.Client, query: QueryDict) -> tuple[dict, bool]:
    origin = _point(query.get("origin", ""), "origin")
    destination = _point(query.get("destination", ""), "destination")
    if distance_mi(origin, destination) < 1:
        raise InputError("destination", "Choose a destination at least 1 mile from the origin.")
    load_lb = _load(query)
    if query.get("interval_mi") not in map(str, INTERVALS_MI):
        raise InputError("interval_mi", "Choose checkpoints every 10, 25 or 50 miles.")

    if query.get("time_zone") not in TIME_ZONES:
        raise InputError("time_zone", "Choose Eastern, Central, Mountain or Pacific time.")
    zone = ZoneInfo(query["time_zone"])
    departure = _departure(query.get("departure", ""), zone)
    trip = TripRequest(origin, destination, departure, load_lb, int(query["interval_mi"]))
    data, complete = plan_trip(client, trip)
    # "The next full hour" changes, so an answer to an empty departure is not kept.
    return {**data, "time_zone": zone.key}, complete and bool(query.get("departure"))


@api_view
def heatmap_view(client: httpx.Client, query: QueryDict) -> tuple[dict, bool]:
    cells = query.get("cells", "").split(";")
    if len(cells) > MAX_CORRIDOR_CELLS:
        raise InputError("cells", f"Send up to {MAX_CORRIDOR_CELLS} heatmap places.")
    departure = _number(query.get("departure"), "departure", "Send a departure time.")
    now = datetime.now(UTC).timestamp()
    if not now - 86_400 <= departure <= now + (MAX_DAYS_AHEAD + 1) * 86_400:
        raise InputError("departure", "The departure time is outside the forecast.")
    data = heatmap(client, [_cell(cell) for cell in cells], departure, _load(query))
    return data, data["missing_cells"] == 0


@api_view
def places(client: httpx.Client, query: QueryDict) -> tuple[dict, bool]:
    text = query.get("text", "").strip()
    if not 0 < len(text) <= MAX_PLACE_LENGTH:
        raise InputError("text", "Enter a town or an address.")
    return {"places": search_places(client, text)}, True


@api_view
def town(client: httpx.Client, query: QueryDict) -> tuple[dict, bool]:
    message = "Choose a point in or near the 48 contiguous US states."
    point = _coordinates(query.get("at", ""), LAT_RANGE, LON_RANGE, "at", message)
    return {"town": nearest_town(client, point)}, True


def _number(value: object, field: str, message: str) -> float:
    try:
        number = float(value)
    except (TypeError, ValueError):
        number = float("nan")
    if not isfinite(number):
        raise InputError(field, message)
    return number


def _load(query: QueryDict) -> float:
    message = f"Enter a load from 0 to {MAX_LOAD_LB:,} lb."
    load_lb = _number(query.get("load_lb"), "load_lb", message)
    if not 0 <= load_lb <= MAX_LOAD_LB:
        raise InputError("load_lb", message)
    return load_lb


def _coordinates(
    text: str,
    lat_range: tuple[float, float],
    lon_range: tuple[float, float],
    field: str,
    message: str,
) -> LatLon:
    parts = text.split(",")
    if len(parts) != 2:
        raise InputError(field, message)
    lat, lon = (_number(part, field, message) for part in parts)
    if not (lat_range[0] <= lat <= lat_range[1] and lon_range[0] <= lon <= lon_range[1]):
        raise InputError(field, message)
    return lat, lon


def _point(text: str, field: str) -> LatLon:
    message = "Choose a place in the 48 contiguous US states."
    point = _coordinates(text, LAT_RANGE, LON_RANGE, field, message)
    zone = tzfpy.get_tz(point[1], point[0])
    # A pier or an island can fall in a sea zone, which starts with "Etc/".
    if not zone.startswith("Etc/") and "/".join(zone.split("/")[:2]) not in US_ZONES:
        raise InputError(field, message)
    return point


def _cell(text: str) -> LatLon:
    message = "Send heatmap places in or near the 48 contiguous US states."
    return _coordinates(text, CELL_LAT_RANGE, CELL_LON_RANGE, "cells", message)


def _departure(text: str, zone: ZoneInfo) -> datetime:
    """Read a time in this zone, for example 2027-01-02T08:00. Empty: the next full hour."""
    if not text:
        soon = datetime.now(UTC) + timedelta(hours=1)
        return soon.replace(minute=0, second=0, microsecond=0).astimezone(zone)
    try:
        local = datetime.strptime(text, "%Y-%m-%dT%H:%M").replace(tzinfo=zone)
        # In autumn one hour happens twice. Both readings are in UTC, because Python ignores the
        # repeated hour when it compares times in the same zone.
        first, second = (local.replace(fold=fold).astimezone(UTC) for fold in (0, 1))
    except (ValueError, OverflowError):  # the last hours of the year 9999 do not fit in UTC
        raise InputError("departure", "Enter a departure date and time.") from None
    now = datetime.now(UTC)
    # The first reading counts, unless it has passed.
    departure = first if first >= now else max(first, second)
    # The form can stay open for a while, so a time that has only just passed means "now".
    if departure < now - timedelta(hours=1):
        clock = f"{now.astimezone(zone):%b %d, %H:%M %Z}"
        raise InputError("departure", f"This time has passed. It is {clock} now.")
    if departure > now + timedelta(days=MAX_DAYS_AHEAD):
        raise InputError("departure", f"Choose a time in the next {MAX_DAYS_AHEAD} days.")
    return max(departure, now).astimezone(zone)
