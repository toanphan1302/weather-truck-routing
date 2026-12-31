"""Puts a trip together: routes, checkpoints, weather, risk and the recommendation."""

from dataclasses import asdict, dataclass
from datetime import datetime
from itertools import chain, count
from math import ceil, cos, radians

import httpx

from .alternatives import find_routes, route_names, sample
from .cities import nearest_city
from .explain import explain
from .geo import MILES_PER_DEGREE, LatLon, distance_mi, simplify
from .ranking import RouteScore, decision_steps, rank, recommend, score_route
from .risk import Assessment, Conditions, Risk, assess
from .services.routing import Route
from .services.weather import (
    Forecasts,
    PlaceWeather,
    fetch_forecasts,
    grid_cell,
    shared_grid,
    weather_at,
)

CORRIDOR_MI = 25
MAX_CORRIDOR_CELLS = 150
CELL_SIZES_DEG = (0.15, 0.2, 0.25, 0.3, 0.4, 0.5, 0.6, 0.8, 1.0, 1.25)
LINE_TOLERANCE_DEG = 0.001  # about 100 metres, too small to see at trip scale
HEATMAP_HOURS = 48
HOUR = 3600


@dataclass(frozen=True)
class TripRequest:
    origin: LatLon
    destination: LatLon
    departure: datetime  # time-zone aware
    load_lb: float
    interval_mi: int


@dataclass(frozen=True)
class Checkpoint:
    mile: float
    location: LatLon
    eta: float  # epoch seconds
    start_mi: float  # the stretch of road this checkpoint stands for
    end_mi: float
    weather: PlaceWeather
    assessment: Assessment | None

    @property
    def level(self) -> Risk | None:
        return self.assessment.level if self.assessment else None

    @property
    def length_mi(self) -> float:
        return self.end_mi - self.start_mi


@dataclass(frozen=True)
class PlannedRoute:
    id: str
    name: str
    route: Route
    checkpoints: list[Checkpoint]
    score: RouteScore


def plan_trip(client: httpx.Client, trip: TripRequest) -> tuple[dict, bool]:
    """The planned trip, and whether every route search and forecast was answered."""
    found = find_routes(client, trip.origin, trip.destination, trip.departure, trip.load_lb)
    departure = trip.departure.timestamp()

    # Every route shares one set of forecasts, so its places are needed first.
    marks = [checkpoint_miles(route.length_mi, trip.interval_mi) for route in found.routes]
    spots = [route.position(mile) for route, miles in zip(found.routes, marks) for mile in miles]
    grid_deg = shared_grid(spots)
    forecasts = fetch_forecasts(
        client,
        [grid_cell(spot, grid_deg) for spot in spots],
        departure,
        departure + max(route.duration_s for route in found.routes),
    )

    planned = {}
    names = route_names(found.routes)
    for number, (route, miles, name) in enumerate(zip(found.routes, marks, names), start=1):
        checkpoints = _checkpoints(route, miles, forecasts, grid_deg, trip.load_lb, departure)
        segments = [(c.level, c.length_mi) for c in checkpoints]
        score = score_route(str(number), segments, route.duration_s)
        planned[score.route_id] = PlannedRoute(score.route_id, name, route, checkpoints, score)

    scores = [plan.score for plan in planned.values()]
    ranked = rank(scores)
    best = recommend(scores)
    cells, cell_size = corridor_cells(found.routes)
    # A neighbour's forecast is a stand-in, so asking again could give a better answer.
    exact = all(
        c.weather.conditions and c.weather.estimated_from_mi is None
        for plan in planned.values()
        for c in plan.checkpoints
    )

    data = {
        "departure": departure,
        "load_lb": trip.load_lb,
        "interval_mi": trip.interval_mi,
        "forecast_grid_mi": round(grid_deg * MILES_PER_DEGREE),
        "heatmap_hours": HEATMAP_HOURS,
        "notices": found.notices,
        "recommended_id": best.route_id if best else None,
        "explanation": explain(ranked, best, {id_: plan.name for id_, plan in planned.items()}),
        "decision": [asdict(step) for step in decision_steps(ranked)],
        # The driver reads this list from top to bottom, so the best route comes first.
        "routes": [_route_json(planned[score.route_id]) for score in ranked],
        "corridor": {"cells": cells, "cell_size_deg": cell_size, "width_mi": CORRIDOR_MI},
    }
    return data, found.complete and exact


def _route_json(plan: PlannedRoute) -> dict:
    route, score = plan.route, plan.score
    return {
        "id": plan.id,
        "name": plan.name,
        "provider": route.provider,
        "via": route.via,
        "distance_mi": round(route.length_mi, 1),
        "duration_s": round(route.duration_s),
        "average_risk": round(score.average_risk, 2) if score.has_forecast else None,
        "miles_by_level": {
            **{level_name(level): round(miles, 1) for level, miles in score.miles.items()},
            "unknown": round(score.unknown_miles, 1),
        },
        "checkpoints": [_checkpoint_json(route, c) for c in plan.checkpoints],
    }


def checkpoint_miles(length_mi: float, interval_mi: float) -> list[float]:
    """Start, every interval, and the destination."""
    marks = [0.0]
    # Leave out a mark that would sit almost on top of the destination.
    while marks[-1] + interval_mi < length_mi - 1:
        marks.append(marks[-1] + interval_mi)
    return [*marks, length_mi]


def _checkpoints(
    route: Route,
    miles: list[float],
    forecasts: Forecasts,
    grid_deg: float,
    load_lb: float,
    departure: float,
) -> list[Checkpoint]:
    # A checkpoint stands for the road halfway to each neighbour.
    edges = [0.0, *((a + b) / 2 for a, b in zip(miles, miles[1:])), miles[-1]]
    result = []
    for i, mile in enumerate(miles):
        spot = route.position(mile)
        eta = departure + route.seconds_at(mile)
        weather = weather_at(forecasts, spot, eta, grid_deg)
        assessment = assess(weather.conditions, load_lb) if weather.conditions else None
        result.append(Checkpoint(mile, spot, eta, edges[i], edges[i + 1], weather, assessment))
    return result


def _checkpoint_json(route: Route, checkpoint: Checkpoint) -> dict:
    conditions = checkpoint.weather.conditions
    assessment = checkpoint.assessment
    estimated = checkpoint.weather.estimated_from_mi
    city = nearest_city(checkpoint.location, 40)
    return {
        "mile": round(checkpoint.mile, 1),
        "location": _lon_lat(checkpoint.location),
        "near": city.label if city else None,
        "eta": round(checkpoint.eta),
        "level": level_name(checkpoint.level),
        "causes": assessment.causes if assessment else [],
        "load_rule_applied": bool(assessment and assessment.load_rule_applied),
        "weather": _conditions_json(conditions) if conditions else None,
        "estimated_from_mi": None if estimated is None else round(estimated),
        "start_mi": round(checkpoint.start_mi, 1),
        "end_mi": round(checkpoint.end_mi, 1),
        "line": _line(route, checkpoint.start_mi, checkpoint.end_mi),
    }


def level_name(level: Risk | None) -> str:
    return "unknown" if level is None else level.name.lower()


def _conditions_json(conditions: Conditions) -> dict:
    return {
        "wind_mph": conditions.wind_mph,
        "gust_mph": conditions.gust_mph,
        "rain_in_hr": conditions.rain_in_hr,
        "snow_in_hr": conditions.snow_in_hr,
    }


def _line(route: Route, start_mi: float, end_mi: float) -> list[list[float]]:
    return [_lon_lat(p) for p in simplify(route.between(start_mi, end_mi), LINE_TOLERANCE_DEG)]


def _lon_lat(point: LatLon) -> list[float]:
    """Map libraries expect longitude first."""
    return [round(point[1], 5), round(point[0], 5)]


def corridor_cells(routes: list[Route]) -> tuple[list[list[float]], float]:
    """Places for the heatmap: an even grid that covers 25 miles on each side of every route.

    Longer trips get a wider grid. That keeps one trip, with its checkpoints, inside the weather
    service's limit of 600 places a minute.
    """
    points = [p for route in routes for p in sample(route, 8)]
    # Past the usual sizes the grid keeps widening, so even the longest trip fits.
    for size in chain(CELL_SIZES_DEG, count(1.5, 0.25)):
        cells = _cells_near(points, size)
        if len(cells) <= MAX_CORRIDOR_CELLS:
            break
    return sorted(cells), size


def _cells_near(points: list[LatLon], size: float) -> set[tuple[float, float]]:
    # Half a cell more than the corridor, so every place in it is close to a forecast.
    reach = CORRIDOR_MI + size * MILES_PER_DEGREE / 2
    cells = set()
    for lat, lon in points:
        lat_reach = int(reach / MILES_PER_DEGREE / size) + 1
        lon_reach = int(reach / (MILES_PER_DEGREE * cos(radians(lat))) / size) + 1
        row, column = round(lat / size), round(lon / size)
        for r in range(row - lat_reach, row + lat_reach + 1):
            for c in range(column - lon_reach, column + lon_reach + 1):
                cell = (round(r * size, 3), round(c * size, 3))
                if cell not in cells and distance_mi((lat, lon), cell) <= reach:
                    cells.add(cell)
    return cells


def heatmap(client: httpx.Client, cells: list[LatLon], departure: float, load_lb: float) -> dict:
    """Hourly weather and risk for each cell, for 48 hours after departure.

    Every list is ordered by hour, then by cell. None means there is no forecast.
    The frames are on clock hours, like the forecast. A frame holds the wind on the hour, and the
    rain, snow and risk of the hour that follows, with the wind in the middle of it.
    """
    first = int(departure // HOUR) * HOUR
    last = ceil(departure / HOUR) * HOUR + HEATMAP_HOURS * HOUR
    forecasts = fetch_forecasts(client, cells, first, last)
    layers = {"risk": [], "wind": [], "rain": [], "snow": []}
    for time in range(first, last + 1, HOUR):
        frame = {name: [] for name in layers}
        for cell in cells:
            forecast = forecasts.get(cell)
            wind = forecast.at(time).wind_mph if forecast else None
            middle = forecast.at(time + HOUR / 2) if forecast else None
            assessment = assess(middle, load_lb) if middle else None
            if assessment is None:
                for values in frame.values():
                    values.append(None)
                continue
            frame["risk"].append(int(assessment.level))
            frame["wind"].append(wind)
            frame["rain"].append(middle.rain_in_hr)
            frame["snow"].append(middle.snow_in_hr)
        for name, values in frame.items():
            layers[name].append(values)
    # A place counts as missing when even one of its hours has no forecast.
    missing = sum(None in hours for hours in zip(*layers["risk"], strict=True))
    return {"first_hour": first, "missing_cells": missing, "layers": layers}
