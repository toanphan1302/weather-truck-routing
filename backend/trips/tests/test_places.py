"""The backup place search, with a fake TomTom."""

import httpx
import pytest


def result(label: str, state: str, score: float = 1, lat: float = 41.1, lon: float = -101.7):
    return {
        "address": {"freeformAddress": label, "countrySubdivisionName": state},
        "position": {"lat": lat, "lon": lon},
        "matchConfidence": {"score": score},
    }


def answer(**body):
    return lambda path, query: httpx.Response(200, json=body)


def town_world(world, country="US"):
    """A reverse search that names the town, then a search that finds its middle."""
    address = {"freeformAddress": "Ogallala, NE", "countryCode": country}

    def places(path, query):
        if "reverseGeocode" in path:
            return httpx.Response(200, json={"addresses": [{"address": address}]})
        return httpx.Response(200, json={"results": [result("Ogallala, NE", "Nebraska")]})

    world.places = places


def test_places_have_full_state_names_and_no_zip_code(client, world):
    world.places = answer(
        results=[
            result("Ogallala, NE", "Nebraska", 0.91),
            result("2500 2nd Avenue, Kearney, NE 68847", "Nebraska"),
        ]
    )
    response = client.get("/api/places", {"text": "ogalalla"})
    places = response.json()["places"]
    assert places[0] == {"name": "Ogallala, Nebraska", "lat": 41.1, "lon": -101.7}
    assert places[1]["name"] == "2500 2nd Avenue, Kearney, Nebraska"
    assert "s-maxage" in response["Cache-Control"]


def test_poor_matches_and_repeated_names_are_left_out(client, world):
    world.places = answer(
        results=[
            result("Victoria, KS", "Kansas", lat=38.5),
            result("Oral, SD", "South Dakota", 0.81),
            result("Spring, TX", "Texas"),
            result("Victoria, KS", "Kansas", lat=38.9),
        ]
    )
    places = client.get("/api/places", {"text": "victoria"}).json()["places"]
    assert [(p["name"], p["lat"]) for p in places] == [
        ("Victoria, Kansas", 38.5),
        ("Spring, Texas", 41.1),
    ]


def test_typed_text_cannot_change_the_address_of_the_request(client, world):
    client.get("/api/places", {"text": "I-80/Exit 1?key=x#y"})
    (request,) = world.calls("tomtom")
    assert b"/geocode/I-80%2FExit%201%3Fkey%3Dx%23y.json?" in request.url.raw_path
    assert request.url.params["key"] == "test-key"


@pytest.mark.parametrize("text", ["", "   ", "x" * 201])
def test_empty_or_very_long_text_is_refused(client, world, text):
    assert client.get("/api/places", {"text": text}).status_code == 400
    assert not world.requests


def test_a_point_gives_the_middle_of_its_town(client, world):
    town_world(world)
    body = client.get("/api/town", {"at": "41.2,-101.8"}).json()
    assert body == {"town": {"name": "Ogallala, Nebraska", "lat": 41.1, "lon": -101.7}}
    assert world.requests[1].url.params["lat"] == "41.2"  # so another Ogallala cannot win


def test_there_is_no_town_at_sea_or_across_the_border(client, world):
    assert client.get("/api/town", {"at": "28,-90"}).json() == {"town": None}
    town_world(world, country="MX")
    assert client.get("/api/town", {"at": "31.7,-106.45"}).json() == {"town": None}


@pytest.mark.parametrize("at", ["", "41.2", "north,west", "10,-101.8"])
def test_a_bad_point_is_refused(client, world, at):
    assert client.get("/api/town", {"at": at}).status_code == 400
    assert not world.requests


@pytest.mark.parametrize("path", ["/api/places?text=Ogallala", "/api/town?at=41.2,-101.8"])
@pytest.mark.parametrize(
    "broken",
    [
        httpx.Response(429),
        httpx.Response(403),
        httpx.Response(200, text="not json"),
        httpx.Response(200, json=None),
        httpx.Response(200, json={"results": [{}], "addresses": [{}]}),
    ],
)
def test_a_service_that_fails_is_an_error_and_is_not_cached(client, world, path, broken):
    world.places = lambda *_: broken
    response = client.get(path)
    assert response.status_code == 503
    assert "s-maxage" not in response.get("Cache-Control", "")


def test_a_lost_connection_never_logs_the_key(client, world, caplog):
    def lost(path, query):
        raise httpx.ConnectTimeout("test-key")

    world.places = lost
    assert client.get("/api/places", {"text": "Ogallala"}).status_code == 503
    assert "ConnectTimeout" in caplog.text
    assert "test-key" not in caplog.text
