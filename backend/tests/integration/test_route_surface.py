"""Guards the whole HTTP surface each backend app exposes: freeplay, Workshop and the lobby.

FastAPI answers only `/api/*`, `/socket.io`, and the `/healthz` probe (see
docs/architecture/static-serving-and-deployment.md § What FastAPI keeps); Apache serves
every static asset and SPA shell. `freeplay/test_templates_routes.py` checks that specific retired
paths return 404. This file checks the inverse: that nothing else is registered.

Each app's API routes are pinned below, so adding or removing a route means editing this file.
Each app's OpenAPI schema, which `bun run generate-types` turns into that app's types file, must
list exactly the same routes. Every action route must have the shape of an AIP-136 custom method
(see `test_action_routes_are_custom_methods`).

These tests build the real apps, not the `schema_only=True` apps the other route tests build.
`create_app` registers part of its surface after the `schema_only` early return, so a
schema-only app cannot see that part at all. That is how `/apple-app-site-association` went
on serving a file that no longer existed (#948) — it was absent from the OpenAPI schema too,
so `bun run generate-types` never showed it either.
"""

from __future__ import annotations

import importlib.util
import re
from pathlib import Path
from types import ModuleType

import pytest
from fastapi import FastAPI
from fastapi.routing import APIRoute

from energetica.freeplay.app import create_app
from energetica.identity.instance_config import InstanceConfig
from energetica.lobby import create_lobby_app
from energetica.workshop.app import create_workshop_app

_GENERATOR = Path(__file__).resolve().parents[3] / "scripts" / "generate_openapi_schema.py"

APPS = ("freeplay", "workshop", "lobby")

# FastAPI mounts these itself for the interactive API docs.
FASTAPI_BUILTIN_PATHS = frozenset({"/openapi.json", "/docs", "/docs/oauth2-redirect", "/redoc"})

# Everything each app is documented to answer outside the versioned API.
NON_API_PATHS = {
    "freeplay": frozenset({"/socket.io", "/healthz"}),
    "workshop": frozenset({"/socket.io", "/healthz"}),
    "lobby": frozenset({"/healthz"}),
}

# The join and facilitator routes. They are defined once in the identity layer and mounted by both
# Instance apps, so a Run in either mode can admit players through a join link and a roster.
IDENTITY_ROUTES = frozenset(
    {
        "GET /api/v1/join/{token}",
        "POST /api/v1/join/{token}:confirm",
        "GET /api/v1/facilitator/access",
        "PATCH /api/v1/facilitator/access",
        "GET /api/v1/facilitator/roster",
        "GET /api/v1/facilitator/roster/candidates",
        "POST /api/v1/facilitator/roster",
        "DELETE /api/v1/facilitator/roster/{username}",
    }
)

FREEPLAY_API_ROUTES = IDENTITY_ROUTES | {
    "GET /api/v1/achievements",
    "GET /api/v1/auth/me",
    "GET /api/v1/push-subscriptions/vapid-public-key",
    "GET /api/v1/push-subscriptions/preferences",
    "PATCH /api/v1/push-subscriptions/preferences",
    "POST /api/v1/push-subscriptions:subscribe",
    "POST /api/v1/push-subscriptions:unsubscribe",
    "POST /api/v1/push-subscriptions:test",
    "GET /api/v1/charts/power-sources/{resolution}",
    "GET /api/v1/charts/power-sinks/{resolution}",
    "GET /api/v1/charts/storage-level/{resolution}",
    "GET /api/v1/charts/storage-soc/{resolution}",
    "GET /api/v1/charts/revenues/{resolution}",
    "GET /api/v1/charts/op-costs/{resolution}",
    "GET /api/v1/charts/emissions/{resolution}",
    "GET /api/v1/charts/climate/{resolution}",
    "GET /api/v1/charts/temperature/{resolution}",
    "GET /api/v1/charts/money/{resolution}",
    "GET /api/v1/charts/resources/{resolution}",
    "GET /api/v1/charts/resources-soc/{resolution}",
    "GET /api/v1/charts/markets/{market_id}/clearing/{resolution}",
    "GET /api/v1/charts/markets/{market_id}/exports/{resolution}",
    "GET /api/v1/charts/markets/{market_id}/imports/{resolution}",
    "GET /api/v1/charts/markets/{market_id}/generation/{resolution}",
    "GET /api/v1/charts/markets/{market_id}/consumption/{resolution}",
    "GET /api/v1/charts/markets/{market_id}/market/{tick}",
    "GET /api/v1/chats",
    "POST /api/v1/chats",
    "GET /api/v1/chats/{chat_id}/messages",
    "POST /api/v1/chats/{chat_id}/messages",
    "POST /api/v1/chats/{chat_id}:open",
    "POST /api/v1/chats/{chat_id}:mute",
    "POST /api/v1/chats/{chat_id}:unmute",
    "GET /api/v1/daily-quiz",
    "POST /api/v1/daily-quiz",
    "GET /api/v1/electricity-markets",
    "POST /api/v1/electricity-markets",
    "POST /api/v1/electricity-markets/{network_id}:join",
    "POST /api/v1/electricity-markets/{network_id}:leave",
    "PATCH /api/v1/electricity-markets/prices",
    "GET /api/v1/facilities",
    "POST /api/v1/facilities/{facility_id}:upgrade",
    "POST /api/v1/facilities:upgrade-all",
    "POST /api/v1/facilities/{facility_id}:dismantle",
    "POST /api/v1/facilities:dismantle-all",
    "GET /api/v1/facilities/statuses",
    "GET /api/v1/game/engine",
    "GET /api/v1/lobby/my-runs",
    "GET /api/v1/map",
    "POST /api/v1/map:settle",
    "GET /api/v1/notifications",
    "GET /api/v1/notifications/feed-subscriptions",
    "PATCH /api/v1/notifications/feed-subscriptions",
    "PATCH /api/v1/notifications/{notification_id}",
    "DELETE /api/v1/notifications/{notification_id}",
    "POST /api/v1/notifications:mark-all-read",
    "GET /api/v1/players",
    "GET /api/v1/players/game-state",
    "GET /api/v1/players/me",
    "GET /api/v1/players/me/settings",
    "PATCH /api/v1/players/me/settings",
    "GET /api/v1/players/me/money",
    "GET /api/v1/players/me/workers",
    "GET /api/v1/players/me/resources",
    "GET /api/v1/players/me/profile",
    "GET /api/v1/power-priorities",
    "PUT /api/v1/power-priorities",
    "POST /api/v1/power-priorities/{side}/{item_type}:increase-priority",
    "POST /api/v1/power-priorities/{side}/{item_type}:decrease-priority",
    "GET /api/v1/projects",
    "POST /api/v1/projects",
    "POST /api/v1/projects/{project_id}:cancel",
    "POST /api/v1/projects/{project_id}:pause",
    "POST /api/v1/projects/{project_id}:resume",
    "POST /api/v1/projects/{project_id}:decrease-priority",
    "POST /api/v1/projects/{project_id}:increase-priority",
    "GET /api/v1/projects/catalog/power-facilities",
    "GET /api/v1/projects/catalog/storage-facilities",
    "GET /api/v1/projects/catalog/extraction-facilities",
    "GET /api/v1/projects/catalog/functional-facilities",
    "GET /api/v1/projects/catalog/technologies",
    "GET /api/v1/resource-market/asks",
    "POST /api/v1/resource-market/asks",
    "POST /api/v1/resource-market/asks/{ask_id}:purchase",
    "PATCH /api/v1/resource-market/asks/{ask_id}",
    "DELETE /api/v1/resource-market/asks/{ask_id}",
    "POST /api/v1/resource-market/asks/{ask_id}:calculate-delivery",
    "GET /api/v1/shipments",
    "GET /api/v1/leaderboards",
    "GET /api/v1/weather",
    "GET /api/v1/weather/climate-event-recoveries",
}

WORKSHOP_API_ROUTES = IDENTITY_ROUTES | {
    "POST /api/v1/workshop:enter",
    "GET /api/v1/workshop/session",
    "POST /api/v1/workshop/session:advance",
    "POST /api/v1/workshop/seats",
    "GET /api/v1/workshop/seats",
    "POST /api/v1/workshop/seats:enter",
    "POST /api/v1/workshop/session:extend-phase",
    "GET /api/v1/workshop/timers",
    "PUT /api/v1/workshop/timers",
    "GET /api/v1/workshop/credentials",
    "GET /api/v1/workshop/unlocks",
    "GET /api/v1/workshop/vote",
    "PUT /api/v1/workshop/vote/ballot",
    "GET /api/v1/workshop/events",
    "GET /api/v1/workshop/plans",
    "POST /api/v1/workshop/plans:add",
    "PATCH /api/v1/workshop/plans/{round_number}/levers",
    "PUT /api/v1/workshop/plans/{round_number}/events",
    "DELETE /api/v1/workshop/plans/{round_number}/events/{event_id}",
    "GET /api/v1/workshop/facilities",
    "GET /api/v1/workshop/fleet",
    "GET /api/v1/workshop/selection",
    "POST /api/v1/workshop/selection",
    "DELETE /api/v1/workshop/selection/{facility}",
    "GET /api/v1/workshop/prices",
    "PUT /api/v1/workshop/prices/{facility}/{side}",
    "GET /api/v1/workshop/fuel",
    "PUT /api/v1/workshop/fuel/{fuel}",
    "GET /api/v1/workshop/periods/{round_number}/{season}",
    "GET /api/v1/workshop/periods/{round_number}/{season}/prices",
    "GET /api/v1/workshop/periods/{round_number}/{season}/days/{first_day}/{count}",
    "GET /api/v1/workshop/periods/{round_number}/{season}/overview",
    "GET /api/v1/workshop/periods/{round_number}/{season}/points/{point}/merit-order",
    "GET /api/v1/workshop/rounds/{round_number}/balance-sheet",
    "GET /api/v1/workshop/rounds/{round_number}/recap",
    "GET /api/v1/workshop/scoreboard",
    "PUT /api/v1/workshop/scoreboard/bonus-multipliers",
    "GET /api/v1/workshop/feedback",
    "PUT /api/v1/workshop/feedback",
    "GET /api/v1/workshop/control-room",
    "GET /api/v1/workshop/loan",
    "POST /api/v1/workshop/loan",
    "DELETE /api/v1/workshop/loan",
}

LOBBY_API_ROUTES = frozenset(
    {
        "POST /api/v1/auth:login",
        "POST /api/v1/auth:signup",
        "POST /api/v1/auth:change-password",
        "POST /api/v1/auth:logout",
        "GET /api/v1/lobby/my-runs",
        "POST /api/v1/lobby/runs/{slug}:join",
    }
)

API_ROUTES = {"freeplay": FREEPLAY_API_ROUTES, "workshop": WORKSHOP_API_ROUTES, "lobby": LOBBY_API_ROUTES}

# API routes an app serves but leaves out of its schema on purpose. The change-password form posts
# from a plain HTML form, not from the frontend's API client, so it has no generated type.
NOT_IN_SCHEMA = {
    "freeplay": frozenset(),
    "workshop": frozenset(),
    "lobby": frozenset({"POST /api/v1/auth:change-password"}),
}

HTTP_METHODS = frozenset({"get", "put", "post", "delete", "options", "head", "patch", "trace"})


@pytest.fixture(scope="module")
def apps(tmp_path_factory: pytest.TempPathFactory) -> dict[str, FastAPI]:
    """The real app of each kind. Module-scoped because building the apps is the slow part."""
    workshop_config = InstanceConfig.model_validate(
        {"name": "Workshop", "advertised": False, "starts_at": "2026-03-01T00:00:00Z", "run": {"mode": "workshop"}}
    )
    session_path = tmp_path_factory.mktemp("workshop") / "workshop_session.json"
    return {
        "freeplay": create_app(rm_instance=True, skip_adding_handlers=True, env="dev"),
        "workshop": create_workshop_app(workshop_config, session_path=session_path),
        "lobby": create_lobby_app(),
    }


@pytest.fixture(scope="module")
def generator() -> ModuleType:
    """The script `bun run generate-types` runs to write each app's OpenAPI schema."""
    spec = importlib.util.spec_from_file_location("generate_openapi_schema", _GENERATOR)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _paths(app: FastAPI) -> set[str]:
    return {path for route in app.routes if (path := getattr(route, "path", None))}


def _api_routes(app: FastAPI) -> set[str]:
    """Every ``METHOD /api/...`` route ``app`` serves."""
    return {
        f"{method} {route.path}"
        for route in app.routes
        if isinstance(route, APIRoute) and route.path.startswith("/api/")
        for method in route.methods
    }


@pytest.mark.parametrize("app_name", APPS)
def test_no_routes_outside_api_socketio_and_healthz(apps: dict[str, FastAPI], app_name: str) -> None:
    """A route outside the documented surface is either dead or belongs behind /api/v1."""
    non_api = {path for path in _paths(apps[app_name]) if not path.startswith("/api/")}

    assert non_api == FASTAPI_BUILTIN_PATHS | NON_API_PATHS[app_name]


@pytest.mark.parametrize("app_name", APPS)
def test_api_routes_are_pinned(apps: dict[str, FastAPI], app_name: str) -> None:
    """Adding or removing an API route is a deliberate change: it means updating the list above."""
    assert _api_routes(apps[app_name]) == API_ROUTES[app_name]


@pytest.mark.parametrize("app_name", ["freeplay", "workshop"])
def test_both_instance_apps_serve_the_identity_routes(apps: dict[str, FastAPI], app_name: str) -> None:
    """A Run in either mode admits players through the join link and the facilitator's roster."""
    assert IDENTITY_ROUTES <= _api_routes(apps[app_name])


@pytest.mark.parametrize("app_name", APPS)
def test_app_schema_lists_exactly_the_routes_the_app_serves(
    apps: dict[str, FastAPI], generator: ModuleType, app_name: str
) -> None:
    """Each app's generated schema, and so its types file, covers its own routes and no others."""
    spec = generator.app_spec(app_name)
    schema_routes = {
        f"{method.upper()} {path}" for path, item in spec["paths"].items() for method in item if method in HTTP_METHODS
    }

    assert schema_routes == _api_routes(apps[app_name]) - NOT_IN_SCHEMA[app_name]


# A path parameter, such as `{chat_id}` or `{username:path}`. Its name can hold a colon, so it is
# blanked out before the path is checked for a custom method's colon.
_PATH_PARAMETER = re.compile(r"\{[^}]*\}")

# A custom method: a resource path, a colon, and a verb of lowercase words joined by hyphens.
_CUSTOM_METHOD = re.compile(r"[^:]+:[a-z]+(-[a-z]+)*")


def _route_shape_violations(app: FastAPI) -> list[str]:
    """Every ``POST`` route of ``app`` that is neither a custom method nor a plain create."""
    routes = _api_routes(app)
    readable = {route.removeprefix("GET ") for route in routes if route.startswith("GET ")}
    violations = []
    for route in sorted(routes):
        method, path = route.split(" ", 1)
        if method != "POST":
            continue
        shape = _PATH_PARAMETER.sub("{}", path)
        if ":" in shape:
            is_valid = _CUSTOM_METHOD.fullmatch(shape) is not None
        else:
            is_valid = not shape.endswith("{}") and path in readable
        if not is_valid:
            violations.append(route)
    return violations


@pytest.mark.parametrize("app_name", APPS)
def test_action_routes_are_custom_methods(apps: dict[str, FastAPI], app_name: str) -> None:
    """An action route, meaning a ``POST`` that is not a plain create, is a custom method as
    defined by AIP-136 (Google's API design rule for custom methods, https://google.aip.dev/136):
    ``…/{id}:verb`` on one resource, or ``…:verb`` on a collection.

    A plain create posts to a path that ends in a literal segment and that also answers ``GET``,
    so whatever it creates can be read back at the same path: ``POST /chats`` beside ``GET /chats``,
    or ``POST /workshop/loan`` beside ``GET /workshop/loan``. Any other ``POST``, such as
    ``POST /map/settle`` or ``POST /join/{token}``, is an action and must be a custom method.

    The verb is kebab-case (``:increase-priority``), though AIP-136 says camelCase. Google's verbs
    are camelCase because Google's paths are camelCase too (``/v1/projects/*/serviceAccounts``).
    Every multi-word path segment in this API is kebab-case (``/resource-market``,
    ``/power-priorities``, ``/my-runs``), so kebab-case verbs match their paths.

    The lobby service (``lobby_service``) is not checked. It is an internal API that only the
    instances and the lobby call, it publishes no OpenAPI schema, and instances on different
    releases call it at once, so renaming one of its routes would break every instance not
    redeployed in the same step. Bringing it under this test is #1524.
    """
    assert _route_shape_violations(apps[app_name]) == []


def _app_with(*routes: str) -> FastAPI:
    """An app serving each ``"METHOD /path"`` in ``routes``."""
    app = FastAPI()
    for route in routes:
        method, path = route.split(" ", 1)
        app.add_api_route(path, lambda: None, methods=[method])
    return app


@pytest.mark.parametrize(
    "routes",
    [
        ["POST /api/v1/chats/{chat_id}:open"],
        ["POST /api/v1/facilities:upgrade-all"],
        ["POST /api/v1/accounts/{username:path}:rename"],
        ["GET /api/v1/chats", "POST /api/v1/chats"],
        ["GET /api/v1/workshop/loan", "POST /api/v1/workshop/loan"],
    ],
)
def test_route_shape_accepts(routes: list[str]) -> None:
    assert _route_shape_violations(_app_with(*routes)) == []


@pytest.mark.parametrize(
    "rejected",
    [
        "POST /api/v1/notifications:markAllRead",  # camelCase verb
        "POST /api/v1/notifications:Mark",  # capitalised verb
        "POST /api/v1/chats:open/messages",  # colon before the last segment
        "POST /api/v1/chats/{chat_id}:open:now",  # two verbs
        "POST /api/v1/join/{token}",  # posts to one resource, not a collection
        "POST /api/v1/accounts/{username:path}",  # a colon inside a path parameter is not a verb
    ],
)
def test_route_shape_rejects_whatever_answers_get(rejected: str) -> None:
    """Each route is served beside a ``GET`` on its own path, so its shape alone rejects it."""
    path = rejected.split(" ", 1)[1]
    assert _route_shape_violations(_app_with(f"GET {path}", rejected)) == [rejected]


def test_route_shape_rejects_a_slash_verb() -> None:
    """``/map/settle`` is shaped like a create, but nothing answers ``GET`` there to read it back."""
    assert _route_shape_violations(_app_with("GET /api/v1/map", "POST /api/v1/map/settle")) == [
        "POST /api/v1/map/settle"
    ]
