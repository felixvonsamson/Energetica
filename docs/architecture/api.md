# Overview of API

APIs are defined in the backed using FastAPI + Pydantic. See `<URL>/docs` for Swagger docs and `<URL>/openapi.json` for an OpenAPI compliant definition of the HTTP APIs. On the frontend, requests are managed by Tanstack Query. Each backend app's OpenAPI schema is used to generate that app's TypeScript types (see [Type Generation](#type-generation)). Furthermore, since data regularly becomes stale, invalidation messages are sent using Socket.IO. See the [Real-time Synchronisation](real-time-sync.md) for more details.

Note that there is an intention for players to be able to use the API themselves directly. Hence swagger.

## Design: AIP-136

Action routes are [AIP-136](https://google.aip.dev/136) custom methods with kebab-case verbs (`/asks/{ask_id}:purchase`); `test_action_routes_are_custom_methods` in `backend/tests/integration/test_route_surface.py` enforces the rule and explains it.

## Backend patterns

See routers/ see schemas/
See middleware, it does logging mechanism + checks auth
In a route, you have `depends` to get a player and the middleware does the checks. There's a specific file where that's defined.
See auth.md

## Frontend patterns

Each app with a backend has its own generated types in `src/types/api.generated.ts`, read through the `api-helpers.ts` beside it (see [Type Generation](#type-generation)). See hooks.

See api_integration for more details.

#### Type Generation

After modifying backend API schemas or routes, regenerate TypeScript types:

```bash
cd frontend
bun generate-types
```

This script:

1. Generates an OpenAPI spec from each FastAPI app (freeplay, Workshop and the lobby). The backend doesn't need to be running.
2. Creates one TypeScript types file per app: `frontend/apps/freeplay/src/types/api.generated.ts`, the Workshop's `frontend/apps/workshop/src/types/api.generated.ts` and the lobby's `frontend/apps/lobby/src/types/api.generated.ts`. Prettier leaves these files as generated (see `.prettierignore`).

Each app then builds from its own types file. The landing page has no backend of its own, so it has no generated API types. Its only generated file is the facility cards' demo data, which `bun run generate-showcase-data` builds from the Workshop backend's facility catalog and schemas, without going through its API.

```mermaid
flowchart TB
    subgraph freeplay [freeplay]
        direction LR
        fp_app["FastAPI app"] --> fp_schema["openapi-schema.freeplay.json"] --> fp_types["api.generated.ts"] --> fp_helpers["api-helpers.ts"] --> fp_src["src/"] --> fp_dist["dist/"]
    end
    subgraph workshop [Workshop]
        direction LR
        ws_app["FastAPI app"] --> ws_schema["openapi-schema.workshop.json"] --> ws_types["api.generated.ts"] --> ws_helpers["api-helpers.ts"] --> ws_src["src/"] --> ws_dist["dist/"]
    end
    subgraph lobby [lobby]
        direction LR
        lo_app["FastAPI app"] --> lo_schema["openapi-schema.lobby.json"] --> lo_types["api.generated.ts"] --> lo_helpers["api-helpers.ts"] --> lo_src["src/"] --> lo_dist["dist/"]
    end
    subgraph landing [landing page: no backend of its own]
        direction LR
        la_backend["the Workshop's<br/>backend modules"] -. "generate-showcase-data" .-> la_data["facility-showcase.generated.ts"] --> la_src["src/"] --> la_dist["dist/"]
    end
    freeplay ~~~ workshop ~~~ lobby ~~~ landing
```

Each per-app file lists only the routes that app serves. Each app imports only its own file, through the `api-helpers.ts` beside it, so no app can type-check against a route its backend does not serve. Shared packages, such as `@energetica/instance`, import the types of whichever app compiles them through the `@api` alias (see [the overview](overview.md#frontend)).

**Note:** Don't edit the generated files manually.

## Error handling

see the dedicated file about this

## API Flow

This below is very complicated. Once the above is fleshed out, this can be simplified or removed.

There are multiple components involved in processing an API request. Largely this is a standard FastAPI flow, with middleware, routers, and schemas working together to handle requests and responses. Of note is the custom middleware for logging actions, and the error handling middleware.

```mermaid
flowchart TB
     client[API Client]
     subgraph backend [Backend]
          subgraph fastapi [Routers]
               subgraph routers_init [Init]
                    error_middleware[/"`@app.exception_handler(GameError)`"/]
                    middleware[/"`@app.middleware('log_action')`"/]
                    actions_history[(Action History)]
               end
               direction BT
               routers@{label: "APIRouter", shape: processes}
               routes@{label: "FastAPI Route
               @router.post", shape: processes}
               schemas@{label: "Pydantic Schemas", shape: processes}
               get_current_user[/"`get_current_user`"/]
               routes<--Parses and validates request / Serializes and validates response-->schemas
               routers<--HTTP Request / Response-->routes
               routes<--Shares Cookies / Authed User--->get_current_user
          end
          subgraph game [Game Logic]
               utils[Utilities]
               db[(Database)]
               utils<--Reads  / Writes-->db
          end
          middleware<--HTTP Request / Response-->routers
          middleware--Logs Actions-->actions_history
          routes<--Calls / Returns-->utils
          utils--Catches GameError--->error_middleware
     end
     error_middleware--Creates 400 Response-->middleware
     client<--HTTP Request / Response-->middleware
```
