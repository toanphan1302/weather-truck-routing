import httpx
import pytest
from django.core.cache import caches

from .fakes import FakeWorld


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
