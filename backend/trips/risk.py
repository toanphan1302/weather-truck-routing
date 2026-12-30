"""Weather risk rules from the assessment brief."""

from dataclasses import dataclass
from enum import IntEnum


class Risk(IntEnum):
    """Risk levels. The number is also the score used for average risk."""

    LOW = 0
    MODERATE = 1
    HIGH = 2
    SEVERE = 3
    NO_TRAVEL = 4


@dataclass(frozen=True)
class Conditions:
    """Weather at one place and time. None means the forecast has no value."""

    wind_mph: float | None
    gust_mph: float | None
    rain_in_hr: float | None
    snow_in_hr: float | None

    @property
    def complete(self) -> bool:
        # Gusts are shown to the driver but never set the risk.
        return None not in (self.wind_mph, self.rain_in_hr, self.snow_in_hr)


@dataclass(frozen=True)
class Assessment:
    level: Risk
    wind: Risk
    rain: Risk
    snow: Risk
    load_rule_applied: bool  # the level would be lower with a light load

    @property
    def causes(self) -> list[str]:
        """The conditions responsible for the level. Empty when the risk is Low."""
        if self.level is Risk.LOW:
            return []
        return [name for name in ("wind", "rain", "snow") if getattr(self, name) is self.level]


def _band(value: float, moderate: float, high: float, severe: float) -> Risk:
    if value >= severe:
        return Risk.SEVERE
    if value >= high:
        return Risk.HIGH
    if value >= moderate:
        return Risk.MODERATE
    return Risk.LOW


def wind_risk(mph: float) -> Risk:
    return Risk.NO_TRAVEL if mph >= 55 else _band(mph, 25, 35, 45)


def rain_risk(inches_per_hour: float) -> Risk:
    # The brief puts exactly 1.00 in Severe: No Travel is strictly above it.
    return Risk.NO_TRAVEL if inches_per_hour > 1.0 else _band(inches_per_hour, 0.10, 0.25, 0.50)


def snow_risk(inches_per_hour: float) -> Risk:
    return Risk.NO_TRAVEL if inches_per_hour > 3.0 else _band(inches_per_hour, 0.5, 1.0, 2.0)


def loaded_wind_risk(mph: float, load_lb: float) -> Risk:
    """Wind risk after the load rules, which only ever raise it."""
    base = wind_risk(mph)
    if base is Risk.SEVERE and load_lb > 30_000:
        return Risk.NO_TRAVEL
    if base is Risk.HIGH and load_lb > 40_000:
        return Risk.SEVERE
    return base


def assess(conditions: Conditions, load_lb: float) -> Assessment | None:
    """Classify the weather for a load, or return None if data is missing."""
    if not conditions.complete:
        return None
    wind = loaded_wind_risk(conditions.wind_mph, load_lb)
    rain = rain_risk(conditions.rain_in_hr)
    snow = snow_risk(conditions.snow_in_hr)
    level = max(wind, rain, snow)
    return Assessment(
        level=level,
        wind=wind,
        rain=rain,
        snow=snow,
        load_rule_applied=level > max(wind_risk(conditions.wind_mph), rain, snow),
    )
