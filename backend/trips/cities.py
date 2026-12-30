"""US cities, used for route names, checkpoint labels and via points.

The list comes from GeoNames (CC BY 4.0): places above 15,000 people, thinned so that no two are
closer than 30 miles and the larger one is kept.
"""

import csv
from collections.abc import Iterable
from dataclasses import dataclass
from functools import cache
from pathlib import Path

from .geo import MILES_PER_DEGREE, LatLon, distance_mi


@dataclass(frozen=True)
class City:
    name: str
    state: str
    location: LatLon
    population: int

    @property
    def label(self) -> str:
        return f"{self.name}, {self.state}"


@cache
def all_cities() -> tuple[City, ...]:
    path = Path(__file__).parent / "data" / "us_cities.csv"
    with path.open(encoding="utf-8", newline="") as file:
        return tuple(
            City(
                row["name"],
                row["state"],
                (float(row["lat"]), float(row["lon"])),
                int(row["population"]),
            )
            for row in csv.DictReader(file)
        )


def nearest_city(point: LatLon, limit_mi: float) -> City | None:
    limit_deg = limit_mi / MILES_PER_DEGREE
    found = [
        (miles, city)
        for city in all_cities()
        # The cheap latitude test skips most of the list.
        if abs(city.location[0] - point[0]) <= limit_deg
        and (miles := distance_mi(point, city.location)) <= limit_mi
    ]
    return min(found, key=lambda item: item[0])[1] if found else None


def cities_along(points: Iterable[LatLon], limit_mi: float) -> list[City]:
    """Cities passed on the way, in travel order."""
    return list(dict.fromkeys(city for p in points if (city := nearest_city(p, limit_mi))))
