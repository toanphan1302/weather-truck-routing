"""The frontend tests use saved answers of this API. They must keep the shape of the real ones."""

import json
from pathlib import Path

import pytest

FIXTURES = Path(__file__).parents[3] / "frontend/src/fixtures"


def shape(value):
    """The keys and types of an answer, without its values."""
    if isinstance(value, dict):
        return {key: shape(item) for key, item in value.items()}
    if isinstance(value, list):
        return [shape(value[0])] if value else []
    return "number" if isinstance(value, int | float) else type(value).__name__


@pytest.fixture
def answers(ask, client):
    plan = ask(interval_mi=50).json()
    query = {"cells": "40,-100", "departure": plan["departure"], "load_lb": plan["load_lb"]}
    return {"plan": plan, "heat": client.get("/api/heatmap", query).json()}


@pytest.mark.parametrize("name", ["plan", "heat"])
def test_the_saved_answers_have_the_shape_of_the_real_ones(answers, name):
    saved = json.loads((FIXTURES / f"{name}.json").read_text(encoding="utf-8"))
    assert shape(saved) == shape(answers[name])
