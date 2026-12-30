from datetime import UTC, datetime
from itertools import pairwise
from zoneinfo import ZoneInfo

import pytest

from trips import alternatives
from trips.alternatives import RouteSet, route_names
from trips.cities import all_cities
from trips.geo import distance_mi, interpolate, simplify
from trips.planner import CORRIDOR_MI, MAX_CORRIDOR_CELLS, checkpoint_miles, corridor_cells
from trips.services.routing import build_route, decode_polyline
from trips.services.weather import Forecast, weather_at
from trips.views import _point

from .fakes import encode_polyline, line


def forecast(wind=(10, 20, 30), rain=(0, 0.1, 0.4), snow=(0, 0, 0)):
    return Forecast(0, list(wind), [None] * 3, list(rain), list(snow))


def test_wind_is_interpolated_between_hours():
    assert forecast().at(1800).wind_mph == 15
    assert forecast().at(3600).wind_mph == 20


def test_rain_uses_the_total_of_the_hour_in_progress():
    # Open-Meteo stamps a total at the end of its hour, so 00:30 belongs to the 01:00 value.
    assert forecast().at(1800).rain_in_hr == 0.1
    assert forecast().at(3600).rain_in_hr == 0.4


def test_snow_uses_the_total_of_the_hour_in_progress():
    assert forecast(snow=(0, 0.5, 1.2)).at(1800).snow_in_hr == 0.5


def test_the_number_that_is_shown_is_the_number_that_sets_the_level():
    # Halfway is 34.96, which a driver would read as 35.0.
    now = forecast(wind=(34.92, 35.0, 0), rain=(0, 0.0996, 0)).at(1800)
    assert (now.wind_mph, now.rain_in_hr) == (35.0, 0.1)


def test_the_closest_place_with_data_is_used_within_25_miles():
    places = {(40.3, -100.0): forecast(), (40.2, -100.0): forecast()}
    weather = weather_at(places, (40.0, -100.0), 0, 0.1)
    assert weather.estimated_from_mi == pytest.approx(13.8, abs=0.1)
    assert weather_at({(40.4, -100.0): forecast()}, (40.0, -100.0), 0, 0.1).conditions is None


def test_checkpoint_miles_skip_a_mark_next_to_the_destination():
    assert checkpoint_miles(60, 25) == [0, 25, 50, 60]
    assert checkpoint_miles(50.5, 25) == [0, 25, 50.5]
    assert checkpoint_miles(6, 25) == [0, 6]


def test_time_and_distance_come_from_the_service_not_from_straight_lines():
    points = [(40.0, -100.0), (40.0, -99.0), (40.0, -98.0)]
    route = build_route(points, [(0, 0, 0), (1, 70, 7200), (2, 130, 9000)], "Test")
    assert route.length_mi == 130
    assert route.seconds_at(35) == 3600
    assert route.position(70) == pytest.approx((40.0, -99.0))


@pytest.mark.parametrize("miles_long", [2, 1200])
def test_corridor_cells_surround_the_road_within_the_budget(miles_long):
    points = line((40.0, -100.0), (40.0, -100.0 + miles_long / 53))
    end = distance_mi(points[0], points[-1])
    route = build_route(points, [(0, 0, 0), (100, end, 3600)], "Test")
    cells, size = corridor_cells([route])
    assert 0 < len(cells) <= MAX_CORRIDOR_CELLS
    edge = CORRIDOR_MI / 69 - size / 2
    assert min(lat for lat, _ in cells) <= 40 - edge <= 40 + edge <= max(lat for lat, _ in cells)
    assert len({tuple(cell) for cell in cells}) == len(cells)


def test_three_long_winding_routes_fit_the_heatmap_budget():
    routes = []
    for lat in (31.0, 37.0, 43.0):
        corners = [(lat + 4 * (i % 2), -118.0 + 4 * i) for i in range(12)]
        points = [p for a, b in pairwise(corners) for p in line(a, b)]
        end = sum(distance_mi(a, b) for a, b in pairwise(points))
        routes.append(build_route(points, [(0, 0, 0), (len(points) - 1, end, 3600)], "Test"))
    cells, _ = corridor_cells(routes)
    assert 0 < len(cells) <= MAX_CORRIDOR_CELLS


def test_polyline_round_trip():
    points = [(38.5, -120.2), (40.7, -120.95), (43.252, -126.453)]
    assert decode_polyline(encode_polyline(points)) == [pytest.approx(p) for p in points]


def test_simplify_keeps_corners_and_drops_straight_points():
    assert simplify([(0, 0), (0, 1), (0, 2), (1, 2)], 0.01) == [(0, 0), (0, 2), (1, 2)]


def test_interpolate_holds_at_both_ends():
    assert [interpolate(x, [0, 10], [5, 6]) for x in (-1, 5, 11)] == [5, 5.5, 6]


def test_cities_that_share_a_name_get_their_state():
    towns = [c for c in all_cities() if c.name == "Springfield" and c.state in ("IL", "MO")]
    routes = []
    for lat, lon in (town.location for town in towns):
        points = line((lat, lon - 1), (lat, lon + 1))
        end = distance_mi(points[0], points[-1])
        routes.append(build_route(points, [(0, 0, 0), (100, end, 3600)], "Test"))
    first, second = route_names(routes)
    assert {name[-15:-4] for name in (first, second)} == {"Springfield"}
    assert {first[-2:], second[-2:]} == {"IL", "MO"}


def test_every_city_on_the_list_is_accepted_as_a_us_place():
    for city in all_cities():
        assert _point("{},{}".format(*city.location), "origin") == city.location


@pytest.mark.parametrize(
    ("points", "progress"),
    [
        ([], []),
        ([(40.0, -100.0)], [(0, 0, 0)]),
        ([(40.0, -100.0), (40.0, -99.0)], []),
        ([(40.0, -100.0), (40.0, -99.0)], [(0, 0, 0), (1, 0, 60)]),
        ([(40.0, -100.0), (40.0, -99.0)], [(0, 0, 0), (1, 53, 0)]),
    ],
)
def test_a_route_without_a_road_is_refused(points, progress):
    with pytest.raises(ValueError, match="a route needs"):
        build_route(points, progress, "Test")


def test_the_repeated_hour_in_autumn_is_two_different_searches(monkeypatch):
    searches = []

    def search(client, origin, destination, departure, load_lb):
        searches.append(departure.astimezone(UTC).hour)
        return RouteSet([])

    monkeypatch.setattr(alternatives, "_find_routes", search)
    zone = ZoneInfo("America/New_York")
    first = datetime(2027, 11, 7, 1, 30, tzinfo=zone)
    for departure in (first, first, first.replace(fold=1)):
        alternatives.find_routes(None, (40.0, -75.0), (41.0, -80.0), departure, 0)
    assert searches == [5, 6]
