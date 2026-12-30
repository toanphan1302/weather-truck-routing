from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo

import httpx
import pytest
from django.core.cache import caches

from .fakes import DENVER, OMAHA, FakeWorld


@pytest.fixture(autouse=True)
def world(monkeypatch, settings) -> FakeWorld:
    """Every test starts with an empty cache and a calm, working outside world."""
    for cache in caches.all(initialized_only=False):
        cache.clear()
    settings.TOMTOM_API_KEY = "test-key"
    monkeypatch.setattr("trips.services.weather.time.sleep", lambda seconds: None)
    fake = FakeWorld()
    monkeypatch.setattr(httpx, "Client", fake.client)
    return fake


@pytest.fixture
def departure():
    return (datetime.now(UTC) + timedelta(hours=5)).replace(minute=0, second=0, microsecond=0)


@pytest.fixture
def ask(client, departure):
    def send(**changes):
        # Denver is 7 hours behind UTC in winter and 6 in summer.
        local = departure.astimezone(ZoneInfo("America/Denver"))
        query = {
            "origin": "{},{}".format(*DENVER),
            "destination": "{},{}".format(*OMAHA),
            "departure": local.strftime("%Y-%m-%dT%H:%M"),
            "time_zone": "America/Denver",
            "load_lb": 20_000,
            "interval_mi": 25,
        }
        return client.get("/api/plan", {**query, **changes})

    return send
