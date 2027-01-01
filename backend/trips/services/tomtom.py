"""One way to call TomTom, so that the key never reaches a log or a user."""

import httpx
from django.conf import settings

from .errors import ServiceError, ServiceSetupError

# What reading an answer raises when the answer does not have the expected shape.
BAD_ANSWER = (ValueError, KeyError, IndexError, TypeError, AttributeError)


def tomtom_get(client: httpx.Client, url: str, params: dict, timeout: float) -> httpx.Response:
    if not settings.TOMTOM_API_KEY:
        raise ServiceSetupError("TomTom: no key is set")
    # The request URL holds the key, so httpx error text must never reach a log or a user.
    try:
        response = client.get(
            url, params={"key": settings.TOMTOM_API_KEY, **params}, timeout=timeout
        )
    except httpx.HTTPError as error:
        raise ServiceError(f"TomTom: {type(error).__name__}") from None
    if response.status_code in (401, 403):
        raise ServiceSetupError(f"TomTom: HTTP {response.status_code}, so it refused the key")
    return response
