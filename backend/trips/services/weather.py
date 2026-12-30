"""Hourly forecasts from Open-Meteo."""

import logging
import time
from collections.abc import Sequence
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import UTC, datetime
from math import isfinite

import httpx
from django.core.cache import cache

from ..geo import LatLon, distance_mi
from ..risk import Conditions
from .errors import ServiceError

logger = logging.getLogger(__name__)

FORECAST_URL = "https://api.open-meteo.com/v1/forecast"
PLACES_PER_REQUEST = 100
PARALLEL_REQUESTS = 5
TARGET_PLACES = 200
TIMEOUT_S = 8  # a normal answer takes about one second
GRID_SIZES_DEG = (0.1, 0.2, 0.3, 0.4)  # 0.1 degrees is about 7 miles
NEARBY_LIMIT_MI = 25
HOUR = 3600
WINDOW_START_STEP = 6 * HOUR
WINDOW_LENGTH = 60 * HOUR


@dataclass(frozen=True)
class Forecast:
    """Hourly values for one place. first_hour is a UTC time in epoch seconds."""

    first_hour: int
    wind: list[float | None]
    gust: list[float | None]
    rain: list[float | None]
    snow: list[float | None]

    def at(self, moment: float) -> Conditions:
        """Weather at an exact time.

        Wind is a reading on the hour, so it is interpolated. Rain and snow are totals for the
        hour that ends at the time stamp, so the total for the hour in progress is used.

        Values are rounded here, once, so the number a driver reads is the number that set
        the risk level.
        """
        hour, rest = divmod(moment - self.first_hour, HOUR)
        index, fraction = int(hour), rest / HOUR
        return Conditions(
            wind_mph=_round(_between(self.wind, index, fraction), 1),
            gust_mph=_round(_between(self.gust, index, fraction), 1),
            rain_in_hr=_round(_value(self.rain, index + 1), 3),
            snow_in_hr=_round(_value(self.snow, index + 1), 3),
        )

    @property
    def complete(self) -> bool:
        return not any(None in values for values in (self.wind, self.rain, self.snow))


def _round(value: float | None, digits: int) -> float | None:
    return None if value is None else round(value, digits)


def _value(values: list[float | None], index: int) -> float | None:
    return values[index] if 0 <= index < len(values) else None


def _between(values: list[float | None], index: int, fraction: float) -> float | None:
    before = _value(values, index)
    if fraction == 0 or before is None:
        return before
    after = _value(values, index + 1)
    return None if after is None else before + (after - before) * fraction


Forecasts = dict[LatLon, Forecast]


def grid_cell(point: LatLon, grid_deg: float) -> LatLon:
    """The shared forecast place for a point, so close checkpoints use one lookup."""
    lat, lon = (round(round(value / grid_deg) * grid_deg, 4) for value in point)
    return lat, lon


def shared_grid(points: Sequence[LatLon]) -> float:
    """The finest grid that asks for about 200 places or fewer.

    Open-Meteo counts every place, and allows 600 a minute. Most trips use the 7 mile grid, and
    long ones a wider one. The widest grid is used even when it needs more than 200 places,
    because a forecast from further away would say little about the road.
    """
    for size in GRID_SIZES_DEG:
        if len({grid_cell(point, size) for point in points}) <= TARGET_PLACES:
            break
    return size


def fetch_forecasts(
    client: httpx.Client, places: Sequence[LatLon], start: float, end: float
) -> Forecasts:
    """Forecasts for as many places as possible. Places without an answer are left out.

    Each complete forecast is kept for an hour with a wide time window, so a new load, checkpoint
    distance or departure hour can often be answered without asking again.
    """
    first = int(start // WINDOW_START_STEP) * WINDOW_START_STEP
    # One hour after the end holds the last rain and snow totals.
    last = max(first + WINDOW_LENGTH, (int(end // HOUR) + 1) * HOUR)
    keys = {place: f"{place[0]},{place[1]},{first},{last}" for place in places}
    saved = cache.get_many(keys.values())
    found = {place: saved[key] for place, key in keys.items() if key in saved}

    missing = sorted(place for place in keys if place not in found)
    batches = [
        missing[i : i + PLACES_PER_REQUEST] for i in range(0, len(missing), PLACES_PER_REQUEST)
    ]
    with ThreadPoolExecutor(PARALLEL_REQUESTS) as pool:
        for forecasts in pool.map(lambda b: _fetch_batch(client, b, first, last), batches):
            found.update(forecasts)
            # A forecast with gaps is not kept, so checking again can fill them.
            whole = {keys[p]: value for p, value in forecasts.items() if value.complete}
            cache.set_many(whole)
            gaps = len(forecasts) - len(whole)
            if gaps:
                logger.warning("%d of %d forecasts have gaps", gaps, len(forecasts))
    return found


def _fetch_batch(client: httpx.Client, batch: list[LatLon], first: int, last: int) -> Forecasts:
    params = {
        "latitude": ",".join(f"{lat:.4f}" for lat, _ in batch),
        "longitude": ",".join(f"{lon:.4f}" for _, lon in batch),
        "hourly": "wind_speed_10m,wind_gusts_10m,rain,showers,snowfall",
        "wind_speed_unit": "mph",
        "precipitation_unit": "inch",
        "timeformat": "unixtime",
        "timezone": "GMT",
        "start_hour": _hour_text(first),
        "end_hour": _hour_text(last),
    }
    try:
        body = _get_json(client, params)
        items = body if isinstance(body, list) else [body]
        return {place: _parse(item["hourly"]) for place, item in zip(batch, items, strict=True)}
    except (ServiceError, KeyError, IndexError, TypeError, ValueError, AttributeError) as error:
        logger.warning("No forecast for %d places: %s", len(batch), error)
        return {}


def _hour_text(epoch: int) -> str:
    return datetime.fromtimestamp(epoch, UTC).strftime("%Y-%m-%dT%H:%M")


def _parse(hourly: dict) -> Forecast:
    """Read one place. A list that is missing or has the wrong length counts as no values."""
    hours = len(hourly["time"])

    def values(name: str) -> list[float | None]:
        found = hourly.get(name)
        if not isinstance(found, list) or len(found) != hours:
            return [None] * hours
        return [_measurement(value) for value in found]

    return Forecast(
        first_hour=int(hourly["time"][0]),
        wind=values("wind_speed_10m"),
        gust=values("wind_gusts_10m"),
        # Open-Meteo reports steady rain and showers separately; a truck meets both.
        rain=[
            None if rain is None or showers is None else rain + showers
            for rain, showers in zip(values("rain"), values("showers"))
        ],
        snow=values("snowfall"),
    )


def _measurement(value: object) -> float | None:
    is_number = isinstance(value, int | float) and not isinstance(value, bool)
    return value if is_number and isfinite(value) else None


def _get_json(client: httpx.Client, params: dict) -> dict | list:
    for attempt in (1, 2):
        try:
            response = client.get(FORECAST_URL, params=params, timeout=TIMEOUT_S)
        except httpx.HTTPError as error:
            problem = type(error).__name__
        else:
            if response.status_code == 200:
                return response.json()
            problem = f"HTTP {response.status_code}"
            if response.status_code < 500:
                break  # a used-up limit or a bad request does not improve in one second
        if attempt == 1:
            time.sleep(1)
    raise ServiceError(f"Open-Meteo: {problem}")


@dataclass(frozen=True)
class PlaceWeather:
    conditions: Conditions | None  # None: no complete forecast close enough
    estimated_from_mi: float | None = None  # set when a neighbour's forecast is used


def weather_at(forecasts: Forecasts, point: LatLon, moment: float, grid_deg: float) -> PlaceWeather:
    """Weather for a checkpoint, from its own grid place or the closest one with data."""
    own = forecasts.get(grid_cell(point, grid_deg))
    if own and (conditions := own.at(moment)).complete:
        return PlaceWeather(conditions)
    for miles, place in sorted((distance_mi(point, place), place) for place in forecasts):
        if miles > NEARBY_LIMIT_MI:
            break
        if (conditions := forecasts[place].at(moment)).complete:
            return PlaceWeather(conditions, miles)
    return PlaceWeather(None)
