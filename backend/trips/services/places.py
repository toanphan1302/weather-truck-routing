"""Places from TomTom. The browser asks for them when Photon, its first choice, does not answer."""

from urllib.parse import quote

import httpx

from ..geo import LatLon
from .errors import ServiceError
from .tomtom import BAD_ANSWER, tomtom_get

GEOCODE_URL = "https://api.tomtom.com/search/2/geocode/{text}.json"
REVERSE_URL = "https://api.tomtom.com/search/2/reverseGeocode/{lat:.5f},{lon:.5f}.json"
TIMEOUT_S = 5
TOWN_RADIUS_M = 50_000
MAX_PLACES = 5
# TomTom always finds something: "ogal" gives Oral, South Dakota (0.81). A real name with a
# spelling mistake still passes: "Ogalalla" gives Ogallala (0.91).
MIN_CONFIDENCE = 0.9


def search_places(client: httpx.Client, text: str) -> list[dict]:
    """US towns and addresses for a typed text, the best match first."""
    return _geocode(client, text, {"limit": MAX_PLACES})


def nearest_town(client: httpx.Client, point: LatLon) -> dict | None:
    """The US town around a point, or None at sea and in another country."""
    lat, lon = point
    params = {"entityType": "Municipality", "radius": TOWN_RADIUS_M, "language": "en-US"}
    body = _ask(client, REVERSE_URL.format(lat=lat, lon=lon), params)
    try:
        addresses = [entry["address"] for entry in body["addresses"]]
        if not addresses or addresses[0]["countryCode"] != "US":
            return None
        name = addresses[0]["freeformAddress"]
    except BAD_ANSWER:
        raise ServiceError("TomTom: unexpected town answer") from None
    # That answer repeats the point itself, so a second call finds the middle of the town.
    near = {"limit": 1, "lat": lat, "lon": lon, "entityTypeSet": "Municipality"}
    towns = _geocode(client, name, near)
    return towns[0] if towns else None


def _geocode(client: httpx.Client, text: str, params: dict) -> list[dict]:
    url = GEOCODE_URL.format(text=quote(text, safe=""))
    body = _ask(client, url, {"countrySet": "US", "language": "en-US", **params})
    places = {}
    try:
        for result in body["results"]:
            if result["matchConfidence"]["score"] < MIN_CONFIDENCE:
                continue
            name, position = _label(result["address"]), result["position"]
            place = {"name": name, "lat": float(position["lat"]), "lon": float(position["lon"])}
            # Two results can have one name. The first is the better match.
            places.setdefault(name, place)
    except BAD_ANSWER:
        raise ServiceError("TomTom: unexpected place answer") from None
    return list(places.values())


def _ask(client: httpx.Client, url: str, params: dict) -> dict:
    response = tomtom_get(client, url, params, TIMEOUT_S)
    if response.status_code != 200:
        raise ServiceError(f"TomTom places: HTTP {response.status_code}")
    try:
        return response.json()
    except ValueError:
        raise ServiceError("TomTom: unexpected place answer") from None


def _label(address: dict) -> str:
    """ "Ogallala, NE 69153" becomes "Ogallala, Nebraska", as in the rest of the app."""
    place, _, _ = address["freeformAddress"].rpartition(",")
    return ", ".join(filter(None, (place, address["countrySubdivisionName"])))
