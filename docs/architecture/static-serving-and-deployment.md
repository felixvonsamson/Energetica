# RFC: Apache Static Serving, Split Build & Multi-Instance Deployment

**Status:** In progress (Phases 1–5 landed; only Phase 6 — live multi-instance validation — remains)
**Branch:** `rfc/static-serving-split-build`

---

## Implementation Status

Shipping in phased PRs. Each phase leaves the app deployable on its own.

- ✅ **Phase 1 — Frontend split build**
  - Renamed `energetica/static/react/` → `energetica/static/app/` (Vite output, `base`, FastAPI `FileResponse` paths, `deploy.sh`, `.gitignore`)
  - Added `frontend/src/routes-landing/`, `vite.config.landing.ts`, `main-landing.tsx`, `index.landing.html`, `tsconfig.landing.json`; `dist-landing/` gitignored
  - Extracted `about-page.tsx`, `for-educators-page.tsx`, `wiki-layout-public.tsx` so landing and app share content without sharing auth-bound layouts
  - Moved `/sign-up` → `/app/sign-up`; updated in-app `Link to="/sign-up"`
  - Dropped dead `/admin-dashboard` FastAPI route and legacy `apple-app-site-association`
  - **Side-by-side decision:** landing routes still live in `routes/` (duplicated as thin shells) during the interim. The app bundle still serves them via FastAPI; Phase 5 deletes them when Apache takes over.
- ✅ **Phase 2 — Server-wide accounts.**
  - Added `energetica/accounts/` package (SQLite store, WAL, lazy schema bootstrap, `ENERGETICA_ACCOUNTS_DB_PATH` env var, default `/var/lib/energetica/accounts.db`)
  - Added `account_id: int` (required) to pickle `User`; `__setstate__` raises a clear error if missing on unpickle (forces the migration script to run before the new code starts)
  - Refactored signup/login/change-password (`energetica/freeplay/routers/auth.py`, `energetica/freeplay/utils/misc.py`): credentials are written to and read from SQLite as the source of truth; the pickle `pwhash` is kept in sync as a non-load-bearing mirror
  - Signup uses SQLite-row-first + pickle-row-second with rollback (`accounts.delete_account`) if the pickle write fails
  - Login auto-provisions a pickle `User(account_id, role="player", player=None)` on first visit to an instance — full access-policy gating lands in Phase 3 (current behaviour: treat every instance as `public`)
  - `scripts/migrate-to-server-accounts.py` (idempotent via `INSERT OR IGNORE` + `SELECT`)
- ✅ **Phase 3 — Instance visibility & access policy.**
  - Added `energetica/instance_config.py`: reads `{ENERGETICA_INSTANCE_CONFIG_DIR}/{slug}/instance.json` (default dir `/etc/energetica`) fresh on every login/signup (no cache); slug + dirs are env-configurable (`ENERGETICA_INSTANCE_SLUG`, `ENERGETICA_INSTANCE_CONFIG_DIR`, `ENERGETICA_LANDING_DIR`) for hermetic tests
  - `auth.py` login **and** signup now enforce the access policy after the credential check: `public` (or unconfigured) allows any account; `private` allows only `allowed_usernames`. Denied → `403 INSTANCE_ACCESS_DENIED`. Gating signup too closes the hole where a private/unadvertised instance reachable by URL would otherwise let anyone create a server-wide account
  - On startup and on each allowed login, publishes the sanitised fragment (the `access` block stripped) to `{landing}/instances/{slug}.json` via atomic temp-write + `os.replace`, then re-aggregates `{landing}/instances.json` sorted by `starts_at` desc. Best-effort: a publish failure (e.g. unwritable landing dir) is logged and never breaks login
  - The aggregate `instances.json` lists **only advertised** instances. A slug _is_ a subdomain, and `instances.json` is world-readable, so emitting an unadvertised slug there would let anyone enumerate an otherwise-hidden instance. Unadvertised instances keep their on-disk fragment (reachable only by already knowing the slug) but never appear in the public manifest — a refinement of the RFC's original "frontend filters advertised entries" approach, moved server-side for defence in depth
  - Frontend (landing bundle): `useAdvertisedInstances()` + `AdvertisedRuns` fetch `/instances.json` and render advertised entries; the signup CTA links to each instance's `/app/sign-up` (`${slug}.${VITE_APEX_DOMAIN}` when the apex is set, same-origin relative in the interim). Degrades to nothing when no manifest is served yet
  - **Implementation choice** (identical observable output to the spec): aggregation is pure Python rather than a `jq` subprocess — testable, no runtime `jq` dependency on the login path, same `{instances: [...]}` shape sorted `starts_at` desc. Each `instances.json`/fragment write uses a unique `mkstemp` tmp file so two instance processes aggregating concurrently can't clobber a shared tmp mid-write
  - **Security choices:** (a) an absent `instance.json` reads as `public` (preserves the Phase-2 default and dev/test behaviour), but a present-but-unparseable file **fails closed** (`403`) rather than silently granting public access — this includes a half-edited config (a stray key inside the `access` block, via `extra="forbid"`); (b) `starts_at` must be timezone-aware (naive → fail closed), which also guarantees the aggregation sort never mixes naive/aware datetimes
  - Published files are written group-readable (`os.chmod(tmp_name, 0o640)` before the atomic rename): `mkstemp` forces `0o600`, but Apache (`www-data`, in the shared `energetica` group) must read them to serve the landing manifest. `0o640` rather than `0o644` keeps the on-disk file non-world-readable
  - **Known limitation (private instances):** access is gated purely on the `allowed_usernames` allowlist with no role bypass, so the auto-provisioned `admin` account is locked out of a `private` instance unless explicitly listed. Acceptable while the focus is public instances; private-instance administration (admin bypass vs. listing admins explicitly) is one of the design decisions deferred with the rest of the private/unadvertised work
  - **Follow-up (since resolved, [#842](https://github.com/felixvonsamson/Energetica/issues/842)):** the global `disable_signups` + `players.txt` mechanism overlapped with the private-allowlist policy. Rather than unify them, `disable_signups` and `players.txt` were removed outright — signups are governed server-wide from `server.json`, leaving the allowlist as the only per-instance gate
- ✅ **Phase 4 — Apache configs + infra scripts.**
  - `scripts/infra/`: `apache-instance.conf` + `apache-main.conf` (placeholder templates rendered with `sed`; `@INSTANCE@`/`@PORT@`/`@DOMAIN@`), `energetica.service` (systemd template), `instance.json.tmpl`, and the setup scripts `setup-base.sh`, `setup-landing.sh`, `setup-instance.sh`
  - `scripts/` root: `deploy-instance.sh`, `deploy-landing.sh`, `list-instances.sh`. `scripts/vps-setup.sh` removed (superseded). `deploy.sh` and the FastAPI static handlers are left for the Phase 5 cutover
  - **Server-side code delivery: rsync, no git (decided this phase).** `setup-instance.sh` provisions the box (dir, venv, `/etc/energetica/{slug}/instance.json`, vhost+TLS, enabled-but-unstarted unit) but ships **no** code; the first `deploy-instance.sh` rsyncs the backend, `pip install`s into the server venv, and starts the service. This matches the RFC's "rsync Python backend code" deploy step and removes deploy credentials/git from the server entirely — resolves the `setup-instance.sh` step-2 TBD (clone vs symlink) in favour of neither
  - **systemd unit sets the full Phase-3 env contract** (`ENERGETICA_INSTANCE_SLUG` mandatory, plus `_CONFIG_DIR`/`_LANDING_DIR`/`_ACCOUNTS_DB_PATH`) — these four `Environment=` lines, and the port and clock values that were baked into `ExecStart`, later moved into `/etc/energetica/{slug}/instance.env` and are read back with `EnvironmentFile=` (#1072 — see § Instance discovery). Services run as the shared `energetica` user/group; the landing root and its `instances/` dir are `setgid energetica` + group-writable so any instance can publish its fragment and rewrite `instances.json`, and `www-data` joins the group to read the `0o640` fragments. `apache-instance.conf` serves `/static/{app,images,data}` (the `data` alias was dropped later by the disclosure fix #1070; `images` stopped resolving when #1078 moved the tree into the bundles and was deleted by #1064, which also retargeted `app` at `dist-app/` — see § Request routing), `/service-worker.js`, `/manifest.json` (aliased to the app bundle) directly, redirects `^/$ → /app/`, scopes the SPA `FallbackResource` to `/app/*` (so a missing hashed asset 404s cleanly instead of returning `index.html` with a `200`), and proxies only `/api`, `/socket.io` (+ WS upgrade), `/logout`
  - `instance.json.tmpl` renders the exact `InstanceConfig` schema (`name` titlecased slug, `advertised=true`, `starts_at`=now UTC `…Z`, `access.policy="public"`); the `--name`/`--starts-at` values are sed-metachar-escaped and JSON-breaking chars rejected so the rendered file always validates. Admins edit it under `sudo` for private/unadvertised instances. `list-instances.sh` discovers instances via `systemctl list-unit-files 'energetica-*.service'` (never filesystem globbing), reading the port from each unit's `ExecStart` (it reads `instance.env` instead since #1072)
  - `setup-base.sh` also installs a scoped `sudoers` drop-in so the deploy user can run `sudo -u energetica pip …` and `sudo systemctl restart energetica-*` non-interactively (required by `deploy-instance.sh`)
  - **Validation:** `bash -n` clean on all six scripts. `shellcheck`/`apache2ctl`/`certbot` are unavailable in the dev sandbox, and end-to-end validation (real subdomain, cookie isolation, fragment round-trip) is **Phase 6**; live-checking the confs on a server is part of that
- ✅ **Phase 5 — FastAPI cleanup + production cutover.**
  - `templates.py` reduced to `/logout` only; `render_root` (`/`), `render_react_app` (`/app/*`), `render_landing_page` (`/landing-page`) and the `/sign-up` 301 removed. `__init__.py` drops the `StaticFiles` mount and the `serve_service_worker` (`/service-worker.js`) + `serve_manifest` (`/manifest.json`) `FileResponse` handlers — Apache now serves all three. FastAPI keeps only `/api`, `/socket.io`, `/logout` (plus `/healthz`)
  - **Frontend landing/app split completed.** Deleted the app-bundle landing duplicates `routes/{route.tsx (`/`), landing-page.tsx, about.tsx, for-educators.tsx}`. The app's non-game pages (login, sign-up, unauthenticated changelog, `internal/*`) moved off the shared marketing `HomeLayout` onto a new `components/layout/app-shell.tsx` (logo + theme toggle, no marketing nav). The marketing `header.tsx`/`footer.tsx`/`home-layout.tsx`/`landing-page.tsx`/`about-page.tsx`/`for-educators-page.tsx` are now **landing-only** and excluded from the app `tsconfig.json` (mirroring the existing `wiki-*-public` exclusions), so their `Link to="/landing-page"` keeps type-checking under the landing's loose router types while the app tree no longer carries those routes
  - **Cross-origin links.** Added `landingHref()` (`lib/instances.ts`), the mirror of `instanceSignupHref()`: app→landing links (the two "Learn more about Energetica" links) become `<a href>` to `https://${apex}/landing-page` in production, same-origin relative in dev. `deploy-instance.sh` and `deploy-landing.sh` now bake `VITE_APEX_DOMAIN="$DOMAIN"` into their builds (the latter gained a required `--domain`); without it both `landingHref` and `instanceSignupHref` would emit same-origin paths that 404 across the apex/subdomain boundary
  - **Scripts.** Deleted the legacy single-instance `deploy.sh` and `verify-deploy.sh` (superseded by `deploy-instance.sh` + its `/healthz` poll). `download-instance.sh` is now instance-aware (`--server`/`--instance`, backs up `/var/www/energetica-{slug}/instance/`). `apache-instance.conf` gains `RedirectMatch ^/sign-up/?$ /app/sign-up` as an instance-local convenience (the FastAPI 301 is gone); preserving legacy _apex_ `/sign-up` bookmarks needs instance selection and is deferred to #810. `docs/backend/deployment.md` drops the legacy single-instance flow
  - **The cutover is a coordinated deploy, not just a merge.** Removing the FastAPI static handlers means the app is only reachable once the Apache vhosts are serving. The production deploy must run `setup-landing.sh`/`setup-instance.sh` on the box and deploy both bundles in lockstep with merging this PR — see `docs/backend/deployment.md`. `bash -n` clean on all touched scripts; live `apache2ctl -t`/`certbot` checks are deferred to Phase 6
- ⬜ **Phase 6 — Multi-instance validation.** Stand up a second subdomain on the same VPS; verify server-wide login, manifest per-instance, fragment + aggregation round-trip. **Note:** per-subdomain _cookie isolation_ is **intentionally superseded** by the lobby's A1 session model (`lobby.md`, ADR-0002) and is no longer a pass criterion — validate the shared parent-domain session instead (one login reaches every instance subdomain).

### Phase 1 deployment notes

- `scripts/deploy.sh` already targets the new `static/app/` path. No special migration needed.
- After the first deploy, the old `/var/www/.../energetica/static/react/` directory on the VPS becomes orphaned (rsync's `--delete` only operates inside the new target). Clean up once with `ssh <host> 'sudo rm -rf /var/www/energetica/energetica/static/react'`.
- Service worker does not precache anything under the renamed path; client caches recover on next page load.
- External bookmarks to top-level `/sign-up` 404 after Phase 1. (Resolved differently in Phase 5: the FastAPI 301 was dropped; `apache-instance.conf` now redirects `/sign-up` on instance subdomains. Stale bookmarks to the _apex_ `/sign-up` remain deferred to the instance-picker work, #810 — do not re-add a `templates.py` handler.)
- `dist-landing/` is built but not deployed by `deploy.sh` yet — landing files only ship in Phase 5.

### Phase 2 deployment notes

Unlike Phase 1, Phase 2 changes the **auth path** and the **pickle shape**. The migration script must run on the VPS _before_ the new code starts. Order:

1. **Stop the instance service** — `sudo systemctl stop energetica-{instance}` — so the pickle is not mutated concurrently with the migration.
2. **Create the accounts dir + DB** if it does not exist yet: `sudo mkdir -p /var/lib/energetica && sudo chown energetica:energetica /var/lib/energetica`. The script creates `accounts.db` on first connect; permissions on the file must allow the service user to read and write. (`scripts/vps-setup.sh` is slated for replacement in Phase 4; for now adjust manually.)
3. **Run the migration** as the service user (or root, then `chown` the resulting file): `sudo -u energetica .venv/bin/python scripts/migrate-to-server-accounts.py --pickle /var/www/energetica-{instance}/instance/engine_data.pck`. The script is idempotent — re-running after a partial failure is safe. Use `--dry-run` first to verify the expected user count.
4. **Deploy the new code** (`scripts/deploy.sh`) — this is what installs the auth refactor.
5. **Start the service** — `sudo systemctl start energetica-{instance}`.

If steps 3 and 4 are reversed (new code lands first), every login attempt will raise `RuntimeError: Pickle User is missing account_id — run scripts/migrate-to-server-accounts.py before starting the new code.` from `User.__setstate__`. Recovery: stop service, run migration, restart service.

`accounts.db` is a single point of failure for every instance on the VPS — back it up alongside the pickle. SQLite WAL mode means concurrent readers don't block; writers serialise. With one instance per VPS today and writes only on signup/password-change, contention is irrelevant in practice.

---

## Problem

FastAPI currently serves all static files (React bundles, images, game data) by proxying through Apache to uvicorn. Apache should handle static content natively and only forward dynamic traffic (API, WebSocket) to Python. Beyond the performance overhead, the current setup has no path to multi-instance deployment and bundles the landing/marketing site into the same JS bundle as the game.

---

## Goals

- Apache serves static files directly from the filesystem
- Split the frontend into two independent bundles: **landing** (public marketing) and **app** (game)
- Support multiple game instances per server via subdomains
- Formalise server/instance terminology and tooling
- Server-wide accounts: one set of credentials works on every instance on a given server
- Per-instance visibility and access policy: some instances are publicly advertised, others are private (unlisted and/or allowlist-gated)
- No singleton backend on the apex domain — the landing remains pure-static

---

## Rationale: Subdomains vs Subpaths

Game instances could have been deployed at subpaths (`energetica-game.org/autumn-2025/`) rather than subdomains (`autumn-2025.energetica-game.org`). Subdomains are the right choice for three reasons:

**Password managers** save credentials per origin (scheme + hostname). With subdomains, `autumn-2025.energetica-game.org` and `spring-2026.energetica-game.org` are separate origins — separate credential entries, correct autofill. With subpaths, both instances share `energetica-game.org` → password manager can't distinguish them → wrong autofill or credential collision.

**localStorage** is also isolated per origin. Subdomains give free, automatic per-instance isolation. With subpaths, all instances share the same `energetica-game.org` localStorage namespace — every key would need an instance-slug prefix throughout the codebase to avoid collisions.

**Session cookies** are the most critical. The session cookie is set with `path="/"` and no explicit domain, so it scopes to the current hostname. With subdomains, instance A's session cookie physically cannot be sent to instance B. With subpaths, all instances share `energetica-game.org` cookies — logging into one instance leaks the session cookie to all others, a real security problem. Fixing it would require FastAPI to set `path=/autumn-2025/` per instance, which the auth system has no concept of.

Subdomains also require less build configuration: subpaths need a per-instance Vite `base`, TanStack Router `basepath`, and FastAPI `root_path` — all three layers needing to agree per instance. Subdomains need only a new Apache vhost; one build works for all instances.

> **On shared credentials.** Server-wide accounts (introduced in [Server-Wide Accounts](#server-wide-accounts)) do **not** undo the cookie-isolation argument above. Credentials are shared via a server-side SQLite file; sessions are still per-subdomain. A user re-enters their password on each instance they visit and gets an independent session cookie for that origin. The cookie-leak class of bug remains structurally impossible.

> **Exception — the ETHZ single-origin mirror.** One deployment deliberately serves the lobby + a _single_ instance on one origin (`energetica.ethz.ch`), for VPN-blocked players who cannot reach `*.energetica-game.org` and where we cannot create subdomains. This is the subpath/single-origin arrangement argued against above, but the "most critical" cookie-leak reason is void there **because only one instance is ever exposed per origin** — there is no instance B to leak to. See the _ETHZ single-origin mirror_ amendment in ADR-0002, `scripts/infra/apache-ethz-proxy.conf`, and `frontend/src/lib/single-origin.ts`. The constraint (at most one instance per proxy host) is what keeps it safe.

---

## Terminology

| Term              | Definition                                                                                                                                                                                                                               |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Server**        | A VPS, identified by its SSH alias (e.g. `energetica-game`, `energetica-edu`, `energetica-ethz`)                                                                                                                                         |
| **Instance**      | A single running game deployment on a server, identified by a kebab-case slug (e.g. `autumn-2025`, `spring-2026`). Also used for private university or business deployments. The game played on it is a **run** (see below).             |
| **Account**       | A server-wide identity. One row in the server's `accounts.db` SQLite file, keyed by `account_id`. Holds credentials (`username`, `pwhash`, optional `email`). Independent of any instance.                                               |
| **User** (pickle) | A per-instance record in the engine pickle (`energetica/database/user.py`), keyed by a local AutoIDDict id. Carries `account_id` as a foreign key to the server-wide account. Auto-provisioned on first successful login to an instance. |
| **Player**        | The game-side state of a user who has completed the settle flow. Distinct from `User`: a `User` may exist without a `Player`.                                                                                                            |

Subdomain pattern: `{instance}.{server-domain}` — e.g. `autumn-2025.energetica-game.org`.

The **apex domain always serves the landing page**, never an instance directly.

**Run vs instance.** These were long used as synonyms, with "instance" the internal term and "run" the player-facing one. Since #1313 they are two related things: the **run** is the game (its name, mode, access, members and schedule), which the lobby service keeps in `lobby.db`, and the **instance** is the deployment it is played on (its process, subdomain, certificate and files), which the server keeps. Code and data about the game say "run"; configs, scripts, paths and systemd units about the deployment say "instance". See the [Accounts & users glossary](../../backend/src/energetica/identity/GLOSSARY.md).

**Note on path collisions.** Today the engine working directory is named `instance/` per Flask convention (`/var/www/energetica-{slug}/instance/engine_data.pck`). This is unrelated to the deployment-unit term `instance` and is left in place — the duplicate word in `energetica-{instance}/instance/engine_data.pck` is awkward but not ambiguous in context.

### Instance name constraints

- Lowercase kebab-case only (`[a-z0-9][a-z0-9-]*[a-z0-9]`)
- Reserved names: **`landing`** (used for the landing site directory)

### Username constraints

- Globally unique per server (enforced by `accounts.username UNIQUE` in SQLite)
- Per-server scope only; the same username on `energetica-game` and `energetica-edu` are unrelated accounts

### Instance discovery

Canonical source of truth is systemd: `systemctl list-unit-files 'energetica-*.service'`. Filesystem enumeration of `/var/www/energetica-*/` is avoided since it would accidentally include `energetica-landing`.

`energetica-lobby`, `energetica-lobby-service` and `energetica-reaper` (the lifecycle reaper's oneshot unit) match that pattern but are not game instances. `scripts/lib/run-units.sh`, which lists runs for `list-instances.sh`, `deployed-versions.sh` and `deploy-instance.sh`, drops them by name (#1126, #1356, #1549), and `setup-instance.sh` and `teardown-instance.sh` refuse them as slugs. `backend/tests/unit/scripts/test_reserved_unit_names.py` checks all three files against the units in `scripts/infra`. The same file decides whether a listed run has been reaped (its unit is inactive and not enabled), so the scripts skip an ended run instead of probing or restarting it; see [Ended runs](../backend/deployment.md#ended-runs). Keying on whether a unit has an `instance.env` (described below) would also drop instances provisioned before the port moved into that file.

An instance's runtime configuration lives in `/etc/energetica/{slug}/instance.env`, the unit's `EnvironmentFile` (#1072): the env contract (`ENERGETICA_INSTANCE_SLUG` and the three path variables) plus the port and the two clock values, which the unit expands into `main.py` flags. The unit carries nothing but the slug, so every instance's unit is the same file with one name changed.

The port is the reason this file exists. It used to have two rendered copies, the unit and the vhost, with no source of truth behind either, so anything that wanted to regenerate one had nowhere to read it from. Reading it is now unprivileged: the file is `0640 root:energetica` and the `deploy` user is in that group, so `list-instances.sh` discovers a port with no `sudo` at all.

Regenerating the vhost is what that unblocked. `scripts/infra/update-instance-vhost.sh <slug> --domain <apex>` renders `apache-instance.conf` for an instance that is already running, reading the port from `instance.env` rather than taking it as an argument (#1071). It is the only renderer of that template — `setup-instance.sh` calls it too — so a vhost change is now one rerunnable command per instance instead of a hand edit on every server. It stays a _manual_, root-run command on purpose: writing `/etc/apache2/sites-available/` and reloading Apache is equivalent to root, so handing it to `deploy-instance.sh` would dissolve the least-privilege split `setup-base.sh` sets up. See `docs/backend/deployment.md` § Changing an instance's Apache vhost.

The `EnvironmentFile=` line has no `-` prefix, so a missing file stops the unit. See `scripts/infra/energetica.service` for why that is the behaviour worth having.

Two files now share one directory with opposite write rules, which is what the sticky bit on `/etc/energetica/{slug}/` (`1770 root:energetica`) is for. The directory has to be group-writable at all, because the service replaces `instance.json` by renaming a temp sibling over it (#1019) and renaming into a directory needs write permission on it. Without the sticky bit that permission is all-or-nothing: every member of the group — the service, `deploy`, `www-data` — could unlink any file there, `instance.env` included, and its variables are what tell the service where to read accounts and write state.

Sticky narrows the rule to "only the file's owner may replace it", so each file's owner answers the question for that file alone:

| file            | owner        | who can replace it                     |
| --------------- | ------------ | -------------------------------------- |
| `instance.json` | `energetica` | the service, which is what rewrites it |
| `instance.env`  | `root`       | root only                              |

That also makes the permissions state something that was already true and previously unsaid: the service replaces `instance.json` routinely, and used to do it through directory write permission on a file it did not own.

The cost is one sharp edge. An admin who edits `instance.json` with an editor that saves by rename (vim's default `backupcopy`, emacs) leaves the new file owned by whoever ran the editor, and the service cannot replace it from then on. `instance_config._refused_replace` turns that into an error naming the `chown` that fixes it.

---

## Architecture

### Request routing (per-instance subdomain)

```
autumn-2025.energetica-game.org
├── /api/*             → ProxyPass → uvicorn :8001
├── /socket.io         → ProxyPass → uvicorn :8001  (+ WS upgrade)
├── /logout            → ProxyPass → uvicorn :8001
├── /static/app/       → Apache serves dist-app/  (images and the service worker live here too)
├── /service-worker.js → Apache serves dist-app/service-worker.js
├── /manifest.json     → Apache serves dist-app/manifest.json  (PWA, per-instance)
├── /                  → RedirectMatch ^/$ → /app/   (bare root → React router takes over)
└── /app/*             → FallbackResource → dist-app/index.html
```

Those right-hand paths are relative to the instance directory, `/var/www/energetica-{instance}/`.
`dist-app/` is the app bundle for the instance's Run mode, built to `frontend/apps/freeplay/dist/` or
`frontend/apps/workshop/dist/` and flattened to the instance root on deploy, the same way the lobby
ships `dist-lobby/`. Both apps land at the same path, so the vhost is the same for either mode.

The public URL `/static/app/` and the directory `dist-app/` do not match, on purpose, and the
vhost aliases map one to the other. The URL is frozen: `scripts/infra/apache-ethz-proxy.conf` proxies
`/static` to the instance, and ETHZ owns that file rather than this project, so renaming the
prefix would mean asking a third party to edit their config. #1064 moved the bundle out of
`src/energetica/` — where it was a vestige of the Flask/Jinja era, build output from another
language sitting inside a Python package — without touching a single public URL.

`backend/src/energetica/freeplay/data/` is deliberately **not** in that list. It holds the daily quiz
questions and answers and the map; the Python engine reads them off the filesystem
(`backend/src/energetica/freeplay/game_engine.py`) and no HTTP client asks for them. It also holds the
persistent world's national-demand curves. Workshop's own demand curve is in
`backend/src/energetica/workshop/data/` (#1201). It holds nothing secret, and no URL maps there either.
The tables lived at `src/energetica/static/data/` until #1055 moved them next to the engine.
Apache served that directory until the disclosure fix #1070, which closed a path that let
anyone who guessed it read the quiz answers. No URL maps into the Python package any more, but
the vhost still denies the data directory outright, because Ubuntu's stock `apache2.conf`
grants all of `/var/www/`, and the absence of an `Alias` is too weak a guarantee to rest a
disclosure fix on. The deny moved to the new path along with the tables. Since #1363, deploys no
longer ship `src/` at all: the tables reach the server only inside the wheel, under `.venv/`. So
the directory the deny names no longer exists, and the deny is a second line of defence.

Images are not in that list either, and for a different reason: since #1078 there is no
served image tree. Every image is imported from an app's or a shared package's `src/assets/`, so Vite resolves it
at build time, gives it a content-hashed filename and emits it into the bundle that uses it
— which means `/static/app/assets/` already covers them, including the year-long `immutable`
caching a stable filename could never safely take. #1078 left `Alias /static/images` dangling
in the vhost; #1064 removed it, in the same migration that retargeted the other aliases.

`manifest.json` is part of the app bundle output and must be served at the root path (PWA requirement). Apache aliases it explicitly. It is per-instance because the PWA manifest may eventually carry instance-specific metadata (name, scope, icons).

```
energetica-game.org  (landing — DocumentRoot /var/www/energetica-landing/, no game backend)
├── /instances.json         → Apache serves /var/www/energetica-landing/instances.json  (manifest, Cache-Control: max-age=60)
├── /instances/{slug}.json  → Apache serves /var/www/energetica-landing/instances/{slug}.json  (per-instance public fragment)
└── /*                    → FallbackResource → index.html  (SPA routing for /, /workshop, /about, /for-educators, /wiki/*, /changelog)
```

The landing vhost uses `DocumentRoot /var/www/energetica-landing/`. With `base: "/"`, Vite emits assets at `/assets/index-abc123.js`; Apache serves them directly from DocumentRoot. No Alias needed.

The `instances.json` manifest and `instances/` fragment directory are populated by the instance backends themselves (see [Instance Visibility & Access](#instance-visibility--access)); the apex domain hosts no application logic.

### What FastAPI keeps

- `/api/v1/*` — REST API
- `/socket.io` — WebSocket
- `/healthz` — health probe for Apache and the deploy scripts

`/logout` was on this list until the lobby cutover (#817) moved global logout to the lobby;
the instance mints and clears no sessions of its own. `backend/tests/integration/test_route_surface.py`
holds the app to this list.

Everything else (`StaticFiles` mount, all `FileResponse` page handlers) is removed from FastAPI. (Phase 5; in Phase 1 the `FileResponse` handlers for `/`, `/app/*`, `/landing-page` still exist and serve the app bundle's `index.html` for interim compatibility.)

`energetica/static/apple-app-site-association` is also removed — it is legacy and no longer used. ✅ (Phase 1)

`/admin-dashboard` FastAPI handler is also removed; the dashboard was stub-only and will be rebuilt from scratch as a frontend-gated route when needed. ✅ (Phase 1)

### What FastAPI gains

- Reads `/var/lib/energetica/accounts.db` (shared SQLite) on signup, login, and password change.
- Reads its own `/etc/energetica/{instance}/instance.json` on every login attempt for access-policy enforcement (no in-memory cache — admin edits take effect on the next login). The file lives **outside the vhost DocumentRoot** so Apache cannot serve it as static — see [Instance Visibility & Access](#instance-visibility--access) for rationale.
- Writes its own sanitised fragment to `/var/www/energetica-landing/instances/{slug}.json` on process start and whenever `instance.json` is reloaded (see [Instance Visibility & Access](#instance-visibility--access)). Writes are atomic (write-to-tmp + rename).

---

## Server-Wide Accounts

### Model

Credentials are server-wide; sessions remain per-subdomain. One physical SQLite file on the VPS holds the canonical identity:

```
/var/lib/energetica/accounts.db

  accounts(
    account_id   INTEGER PRIMARY KEY AUTOINCREMENT,  -- never reused (#1382)
    username     TEXT    NOT NULL UNIQUE,
    email        TEXT             UNIQUE,   -- nullable for now; not yet collected in the signup form
    pwhash       TEXT    NOT NULL,
    created_at   TEXT    NOT NULL           -- ISO-8601 UTC
  )
```

The pickle `User` (`energetica/database/user.py`) gains an `account_id: int` field, used as the foreign key back to SQLite. The pickle keeps its own local AutoIDDict id; the two ids differ and must not be conflated.

SQLite is opened by every instance backend with WAL mode (concurrent readers, serialised writers). Writes are infrequent (signup, password change) and short.

### Flows

**Signup.** Only available on instance subdomains, never on the apex. The landing's signup CTA links to the latest advertised instance's `/app/sign-up`. Selection rule: `instances.json` is already sorted by `starts_at` descending (see [Publication to the landing](#publication-to-the-landing)), so the CTA target is the first entry with `advertised: true`. Revisited when a richer picker UI lands — see [Deferred / Out of Scope](#deferred--out-of-scope). Signup writes one row to SQLite `accounts` and one row to that instance's pickle `User`, in a single logical transaction (SQLite first; on failure of the pickle write, the SQLite row is rolled back).

**Login on the original signup instance.** Backend looks up `accounts` by `username`, verifies `pwhash`. On success, finds the matching pickle `User` by `account_id` and sets the session cookie.

**Login on a different instance (first time).** Same SQLite check. Then the instance's access policy is consulted (see below). If allowed, the backend auto-provisions a pickle `User(account_id, role="player", player=None)` in its own engine and proceeds. No `Player` is created — that still happens at the settle page, which serves as the real "join this instance" confirmation.

**Logout.** Unchanged; clears the session cookie for the current subdomain only.

**Password change.** Writes the new `pwhash` to SQLite. Other instances see the change on their next login attempt automatically (they read SQLite, not their pickle, for credentials). **Known limitation:** existing session cookies on other instance subdomains remain valid until they expire or the user explicitly logs out — `itsdangerous`-signed session tokens carry no reference to the current `pwhash`. If a password is changed as a security response (suspected compromise), the user must log out of each instance manually. Cross-instance session invalidation is listed under [Deferred / Out of Scope](#deferred--out-of-scope).

### Why credentials shared but sessions not

Per-subdomain cookie isolation is preserved as a security property (see [Rationale: Subdomains vs Subpaths](#rationale-subdomains-vs-subpaths)). Sharing the _credentials store_ is what users actually want ("one account on the site"); sharing _sessions_ across subdomains would require a parent-domain cookie and reintroduce the cross-instance cookie-leak class of bug. The cost of the chosen design is a second password prompt when a user first visits a new instance — accepted as worth the security simplification.

---

## Instance Visibility & Access

Two independent axes per instance:

- **Advertised vs unadvertised.** Whether the landing's instance picker lists it.
- **Public vs private.** Whether any server-wide account may log in, or only those on an allowlist.

Both axes are declared per-instance in a single file the instance backend owns:

```
/etc/energetica/{slug}/instance.json

  Public + advertised:
    { "name": "Autumn 2025",
      "advertised": true,
      "starts_at": "2025-09-15T00:00:00Z",
      "access": { "policy": "public" },
      "run": { "mode": "freeplay" } }

  Private (allowlist-gated) + unadvertised:
    { "name": "ETHZ Spring 2026",
      "advertised": false,
      "starts_at": "2026-03-01T00:00:00Z",
      "access": { "policy": "private" },
      "run": { "mode": "freeplay" } }
```

_(`access.allowed_usernames` shown in earlier drafts of this file is deprecated — who may access
a private instance now lives in `accounts.db`, not this file. See ADR-0007 and § Why outside the
vhost DocumentRoot below.)_

`slug` is **not** stored in the file — it is the directory name under `/etc/energetica/`, mirroring the canonical slug from [Instance discovery](#instance-discovery). Subdomain is **not** stored either — the landing composes `${slug}.${apex}` at render time, where `apex` is a Vite build-time constant.

`starts_at` is the instance's real start time (ISO-8601 UTC), exposed to players as "running since X" and used by the landing to sort the instance list.

The file is re-read on every login attempt. There is no in-memory cache. Admin edits take effect on the next login with no restart and no SIGHUP.

### Why outside the vhost DocumentRoot

`instance.json` used to carry `allowed_usernames` for private instances; that allowlist now lives in `accounts.db` instead (ADR-0007), but the file still carries the run's join-link token (`join_token`) — an unguessable secret with the same exposure profile. The vhost DocumentRoot is `/var/www/energetica-{slug}/`, and Apache has no catch-all deny rule for unlisted files — placing `instance.json` there would let a plain `GET https://{slug}.{apex}/instance.json` return that token (or, historically, the allowlist) to anyone who guesses the URL. Moving the file to `/etc/energetica/{slug}/instance.json` makes that class of exposure structurally impossible: the file is not under any DocumentRoot, so no vhost configuration error can leak it.

### Publication to the landing

Each instance process, on start and whenever it reloads `instance.json`, writes a **sanitised fragment** to the landing dir:

```
/var/www/energetica-landing/instances/{slug}.json

  { "slug": "autumn-2025",
    "name": "Autumn 2025",
    "advertised": true,
    "starts_at": "2025-09-15T00:00:00Z" }
```

The `access` block (including the join token) is **stripped before write** — the landing dir is served statically by Apache, and a leaked join token or (historically) allowlist would defeat the point of gating the instance at all. `starts_at` is preserved (it is public information). `private: bool` — whether _some_ policy applies, not who it admits — is the one thing from this block published, so the lobby can keep a private run out of its freely-joinable picker list (#1030, ADR-0005/0006).

Writes are atomic: write to `{slug}.json.tmp` then `rename(2)` over the target. No locking required across instance processes since each writes to a unique filename.

After writing its fragment, the instance process runs the aggregation step, sorting by `starts_at` descending so the most recent instance appears first. **Only advertised fragments are emitted into `instances.json`** — the slug is a subdomain and the manifest is world-readable, so listing an unadvertised slug would make an otherwise-hidden instance enumerable (see the Phase 3 implementation note). The conceptual `jq` form below shows the sort/shape; the implementation filters `advertised` first and runs in pure Python:

```bash
jq -s 'sort_by(.starts_at) | reverse | {instances: .}' \
  /var/www/energetica-landing/instances/*.json \
  > /var/www/energetica-landing/instances.json.tmp \
  && mv /var/www/energetica-landing/instances.json.tmp \
        /var/www/energetica-landing/instances.json
```

Two concurrent aggregations may interleave; last-writer-wins is harmless because every aggregator reads the same fragment dir and produces a complete snapshot. The atomic rename guarantees readers never see a partial file.

### Frontend consumption

The landing fetches `/instances.json` and renders advertised entries. Apache serves it with `Cache-Control: max-age=60` so admin changes propagate within a minute without explicit cache-busting.

Unadvertised instances that are public are reachable by direct URL — a user who knows the subdomain may sign up and play. Unadvertised + private instances are reachable only by URL _and_ require allowlisted credentials.

### Recap publication (lifecycle tombstone)

At the `active → freeze` transition (the sim's own clock passing `freeze_at`), the instance mints a **recap** — a frozen JSON tombstone of its final leaderboard — and publishes it _beside_ the fragment:

```
/var/www/energetica-landing/recaps/{slug}.json

  { "slug": "autumn-2025", "name": "Autumn 2025",
    "starts_at": "...", "freeze_at": "...", "ended_at": null,
    "player_count": 42, "total_captured_co2": 1234.5, "total_net_emissions": -678.9,
    "rows": [ { "rank": 1, "account_id": 20, "username_at_freeze": "bob",
                "network_name": "Grid Co", "operating_income": 1500,
                "xp": 99, "captured_co2": 250 }, ... ] }
```

- **Curated projection, not a live dump** — one income-ranked table plus a small totals header (see `energetica/identity/schemas/recap.py`), sized for a single payload (~15 KB), so the lobby renders it with no live backend. Reads by attribute via a `RecapPlayer` protocol, so the schema stays free of the game ORM.
- **Same atomic-write mechanism** as the fragment (`_atomic_write_json`: tmp-sibling → `chmod 0o640` → `os.replace`), but a **separate file** — the recap is **not** aggregated into `instances.json` (heavyweight-per-instance, read rarely; folding it in would bloat the manifest the picker downloads on every visit).
- **Mint-once, re-runnable** — a _readable_ recap on disk is the "already minted" flag (`instance_config.load_recap` returning non-`None`, not `recap_exists`), so the repeated freeze-phase ticks and a process restart in freeze don't re-photograph it — while a corrupt artifact reads back as `None` and self-heals by re-minting. **Admin regenerate is the manual delete/regenerate path**: an admin deletes `recaps/{slug}.json` and the next freeze tick re-mints it (scripts suffice for the baseline, as with force-freeze). `energetica.freeplay.utils.recap.mint_recap` is the underlying unconditional force-overwrite primitive that a future admin control (the deferred admin dashboard, #279) can call directly. Re-minting is reproducible: ties break on the immutable `account_id`, so a regenerate yields the identical ranking.
- **Visibility is phase-derived, not a flag** — reveal-at-freeze-start == publish-at-mint; the lobby offers "View recap" ⟺ the fragment's `freeze_at` has passed (no new discovery field).
- **Survives teardown** — the artifact lives on the landing dir, not in the instance process, so it outlives the reap at `ended_at`. Both the reap and `teardown-instance.sh` leave the recap alone, and the lobby vhost serves it from the shared landing dir (`Alias /recaps`), so it stays reachable after the instance vhost is gone. Teardown keeps the _fragment_ too when a recap exists — see [Reap and teardown](#reap-and-teardown).

### Operational notes

- The landing's `instances/` subdirectory must be writable by every instance's systemd unit. Cleanest: create a shared group `energetica`, `chmod g+ws /var/www/energetica-landing/instances/`, and run each `energetica-{slug}.service` as a user in that group. Setgid ensures new fragment files inherit group ownership.
- `/etc/energetica/{slug}/` is admin-owned (root:energetica, mode `0750`) so the instance unit can read but not modify its own policy. Admins edit `instance.json` via `sudo`.
- An instance going down does not remove its fragment, deliberately — a stopped run still has a phase, and after `ended_at` that phase is what turns its lobby card into "View recap". Permanent removal is `teardown-instance.sh`, which retires the fragment under the rule in [Reap and teardown](#reap-and-teardown).
- No cross-instance reads. Each instance reads only its own `instance.json` under `/etc/energetica/{own-slug}/`. The aggregation step reads only files inside the landing-owned `instances/` dir.

### Reap and teardown

Two different acts, deliberately kept apart. **Reaping** ends a run; **teardown** removes an instance from the server. A run is normally reaped and then left alone for as long as you like — teardown may never happen at all.

**The reap (`freeze → ended`, automatic).** The other two transitions are self-driven: each instance reads its own clock every tick and starts or freezes itself. A process cannot cleanly stop itself, so this one is driven from outside — `scripts/infra/reap-instances.sh`, run every 5 minutes by `energetica-reaper.timer` (installed server-wide by `setup-base.sh`). The sweep globs `/etc/energetica/*/instance.json`, and for any run whose `ended_at` has passed it does exactly two things:

- `systemctl stop energetica-{slug}` — the run goes dark. Its sim already halted at `freeze_at`, so nothing is lost.
- `systemctl disable energetica-{slug}` — without this the unit is still `Restart=always` and `WantedBy=multi-user.target`, so the next reboot would resurrect a run the clock has already ended.

Everything else is left standing: the vhost, the certificate, the pickle, `/etc/energetica/{slug}/`, and the fragment and recap on the landing dir. The sweep is idempotent (an already-reaped run is skipped, a half-reaped one is completed) and re-reads every config each tick, so an admin who edits `ended_at` — pulling it in to end a run early, pushing it out to extend one — is obeyed on the next tick with nothing to re-arm. A run with `ended_at: null` is open-ended and is never reaped. A sweep is server-wide, so provisioning a new instance requires no timer of its own.

Why a periodic sweep rather than a timer armed at each `ended_at`: it keeps the same "re-read the config, no restart" contract as the freeze clock and the whitelist, and leaves no per-instance systemd state to leak at teardown. Five minutes is coarse on purpose — `ended_at` is a wind-down boundary, not a starting gun, and the delay costs only a few extra minutes of an already read-only backend.

**Teardown (manual).** `scripts/infra/teardown-instance.sh <slug> --domain <apex>` is the deliberate second act: stop and remove the unit, remove the vhost, archive the pickle (`--archive-to`), delete `/var/www/energetica-{slug}` and `/etc/energetica/{slug}`, retire the fragment, and release the certificate (`--keep-cert` to keep it). It is confirm-gated on typing the slug back, and refuses the reserved `landing`, `lobby`, `lobby-service` and `reaper` names.

**A run with a recap leaves a redirect behind.** The run's subdomain still reaches this server through the `*` DNS record, and old links, bookmarks and browser autocomplete still point at it. Without a vhost and certificate for it, Apache would answer with its first vhost and another site's certificate. So for a run with a loadable recap, teardown replaces the vhost with `scripts/infra/apache-instance-redirect.conf` instead of deleting it. That vhost sends every request to `lobby.{domain}/runs/{slug}/recap` with a 302 redirect. Teardown also keeps the run's certificate, and it empties `/var/www/energetica-{slug}` instead of deleting it: the certificate's renewal config names that folder as its webroot, and the redirect vhost keeps serving `/.well-known/acme-challenge/` from it, so certbot can still renew. The redirect lasts as long as the recap. To remove it, delete `recaps/{slug}.json` and re-run teardown, which then removes the redirect vhost, the folder, the certificate and the fragment, as for a run that never froze. A run with a recap but no certificate (one torn down before this existed) is removed completely, and the script says how to add the redirect afterwards. Mistyped subdomains, which were never a run, still get the server's default certificate; covering them would need a wildcard certificate, which #1380 ruled out.

**What teardown must not strand.** `recaps/{slug}.json` is never touched — it is the artifact the whole lifecycle exists to produce. The fragment is subtler. It is not only the "run on offer" billboard: it is the _only_ pointer by which either lobby surface finds a run at all — `my-runs` joins membership rows against it (`load_fragment`), and the picker reads it through `instances.json`. Deleting the fragment of a run that has a recap would therefore leave that recap on disk, served, and linked from nowhere. So:

> **A recap promotes the fragment from billboard to headstone.** Teardown keeps the fragment whenever a _loadable_ recap exists; only a run that never froze — and so left nothing worth pointing at — loses it.

"Loadable", not "present": the guard is `load_recap`, the same validating read the mint-once guard uses. A truncated or schema-invalid artifact is one the lobby cannot render, so holding the fragment open for it would leave the card advertising "View recap" over a file that never loads.

That case gets its own treatment, because teardown is exactly when it stops being fixable. While the instance lives, a broken recap self-heals — the next freeze tick re-mints it — but teardown is about to delete the service, the venv and the pickle that re-mint depends on. So `teardown-instance.sh` **refuses to run** when the recap file is present but does not load, and points at the recovery: delete the file and let the instance re-mint it. There is no `--force`, because the escape hatch is the same `rm` either way — delete the corrupt file and re-run, and the run either keeps a freshly minted recap or retires as one that never froze. Both beat stranding it.

The rule lives in `instance_config.retire_fragment` (tested in `backend/tests/unit/identity/test_instance_config.py`), which teardown calls through the instance's own venv before deleting it; the shell script is a thin wrapper, the same split as `whitelist-instance.sh` over `jq`. Nothing new is needed to make the kept fragment read as finished: `ended_at` has passed, so the phase derives to `ended`, and the lobby card turns from "Join" into "View recap" by itself.

Accounts and `instance_membership` rows are server-wide and survive teardown. A membership pointing at a torn-down run with no recap now has no fragment to join against, so `my-runs` filters it out; purging those rows is a separate chore.

---

## Frontend Split Build

**Phase 1 status:** landed. Both bundles build, typecheck, lint independently. Landing routes are currently duplicated in `routes/` (still served by FastAPI) and `routes-landing/` (built into `dist-landing/`, not yet deployed). Phase 5 removes the duplicates and switches the landing to Apache.

### Route split

| Bundle      | Routes                                                                                                        |
| ----------- | ------------------------------------------------------------------------------------------------------------- |
| **Landing** | `/`, `/landing-page` (redirects to `/`), `/workshop`, `/about`, `/for-educators`, `/wiki/$slug`, `/changelog` |
| **App**     | `/app/*` (including `/app/sign-up`, moved from top-level `/sign-up`)                                          |

### Directory structure

```
frontend/src/
  routes-landing/         ← new; scanned by landing Vite config
    __root.tsx            ← simple root, no auth, just <Outlet />
    index.tsx             ← redirects / → /landing-page
    landing-page.tsx      ← moved from routes/
    about.tsx             ← moved from routes/
    for-educators.tsx     ← moved from routes/
    wiki/
      index.tsx           ← redirects /wiki → /wiki/introduction
      $slug.tsx           ← same MDX glob as app wiki; auth-unaware layout
    changelog.tsx         ← same MDX content as app changelog; auth-unaware layout
  routes/                 ← app routes (existing structure, landing files removed)
    __root.tsx            ← auth-aware root (existing, unchanged)
    app/
      sign-up.tsx         ← moved from routes/sign-up.tsx
      login.tsx
      dashboard.tsx
      ...
  main.tsx                ← app entry: full providers (Auth, Socket, GameTick, Query, Theme, Resolution)
  main-landing.tsx        ← new; landing entry: light providers (Theme only)
```

`vite.config.landing.ts` needs the same `@mdx-js/rollup` plugin configuration as `vite.config.ts` (remark-gfm, remark-math, rehype-katex, rehype-slug). The landing wiki and changelog use auth-unaware layout components; `wiki-layout.tsx` imports `GameLayout` and `useAuth` and cannot be used directly in the landing bundle.

### Vite configs

Two separate config files:

| File                           | Bundle  | `base`         | Output dir                     |
| ------------------------------ | ------- | -------------- | ------------------------------ |
| `apps/freeplay/vite.config.ts` | app     | `/static/app/` | `frontend/apps/freeplay/dist/` |
| `apps/landing/vite.config.ts`  | landing | `/`            | `frontend/apps/landing/dist/`  |

✅ Both configs land in Phase 1. Since #1176 the landing is its own workspace app, `frontend/apps/landing`, with its own `vite.config.ts` and `tsconfig.json`; the rest of this paragraph describes Phase 1. The landing bundle uses a separate `tsconfig.landing.json` (eslint sees both via `parserOptions.project: [...]`). Because shared components (`landing-page.tsx`, `wiki-sidebar.tsx`, etc.) link into `/app/*` routes that don't exist in the landing route tree, `main-landing.tsx` deliberately does **not** declare a `Register` module augmentation — typed `to` props fall back to `string`. This is acceptable during the interim; when Apache moves the landing to the apex domain, those links become explicit cross-origin `<a href>` and the loose typing is no longer load-bearing.

Both build outputs are **gitignored** and deployed via rsync:

| Bundle  | Output dir                                             | Gitignored | Deployed to                                       |
| ------- | ------------------------------------------------------ | ---------- | ------------------------------------------------- |
| app     | `frontend/apps/{freeplay,workshop}/dist/`, by Run mode | yes        | `server:/var/www/energetica-{instance}/dist-app/` |
| landing | `frontend/apps/landing/dist/`                          | yes        | `server:/var/www/energetica-landing/`             |

`.gitignore` must be updated: replace `energetica/static/react/*` with `energetica/static/app/*` and add `frontend/dist-landing/`. ✅ (Phase 1)

### `package.json` scripts

```json
"dev:app":        "vite",
"dev:landing":    "vite --config vite.config.landing.ts",
"build:app":      "vite build && bun run build:sw",
"build:landing":  "vite build --config vite.config.landing.ts && mv ../frontend/dist-landing/index.landing.html ../frontend/dist-landing/index.html",
"build:all":      "bun run build:app && bun run build:landing && bun run build:lobby"
```

✅ Scripts added in Phase 1. The `mv` step renames the landing entry from `index.landing.html` (Vite preserves the source basename) to `index.html` so Apache's `FallbackResource → index.html` works without further configuration.

---

## Infrastructure Scripts

### New structure

```
scripts/
  infra/
    setup-base.sh             ← run once per server; installs Apache, Python, certbot, firewall, modules, jq;
                                creates /var/lib/energetica/ and accounts.db; creates /etc/energetica/;
                                creates `energetica` group
    setup-landing.sh          ← run once per server; creates /var/www/energetica-landing/, main domain vhost;
                                creates /var/www/energetica-landing/instances/ with setgid `energetica`
    setup-instance.sh           ← run per instance; usage: setup-instance.sh <instance> <port> --mode <mode>;
                                creates /etc/energetica/{instance}/ and writes initial instance.json there
    render-instance-json.sh     ← the one renderer of instance.json.tmpl; setup-instance.sh calls it (#1060)
    update-instance-vhost.sh    ← the one renderer of apache-instance.conf, rerunnable on a live
                                instance; setup-instance.sh calls it at step 7 (#1071)
    apache-main.conf          ← main domain vhost template (static landing, no proxy)
    apache-instance.conf        ← instance vhost template (app static + API proxy)
    energetica.service        ← systemd service template (runs as user in `energetica` group);
                                carries only @INSTANCE@ — everything else comes from its EnvironmentFile
    instance.json.tmpl          ← initial per-instance config; advertised true, public unless the Run mode is workshop
    instance.env.tmpl           ← the unit's EnvironmentFile: env contract + port + clock values (#1072)
  deploy-landing.sh           ← build:landing → rsync dist-landing/ → server:/var/www/energetica-landing/
  deploy-instance.sh            ← usage: --server <server> --instance <instance>;
                                does not touch /etc/energetica/{instance}/instance.json (admin-owned);
                                restart triggers fragment + aggregation rewrite
  list-instances.sh             ← usage: --server <server>; queries systemd, prints name/port/status table
  migrate-to-server-accounts.py  ← RETIRED (one-time per VPS; already run on every existing VPS — see
                                   "migrate-to-server-accounts.py flow" below for what it did)
```

`scripts/vps-setup.sh` is superseded by the three `infra/setup-*.sh` scripts and will be removed.

### `setup-instance.sh` flow

1. Create `/var/www/energetica-{instance}/` directory structure
2. Clone repo (or symlink shared code — TBD)
3. Create `/etc/energetica/{instance}/` (mode `0750`, owned by `root:energetica`) and render `instance.json.tmpl` into `/etc/energetica/{instance}/instance.json` (defaults: `name = {slug titlecased}`, `advertised = true`, `starts_at = now (UTC)`, `run.mode` from the required `--mode`, `access.policy = "private"` for a workshop Run and `"public"` otherwise; to make any other Run private, an admin edits the file before it goes live), then render `instance.env.tmpl` into `/etc/energetica/{instance}/instance.env` with this run's port and clock values
   `render-instance-json.sh` renders `instance.json` and checks `--mode` against the modes the backend accepts.
4. Create and enable a temporary HTTP-only vhost — written inline, not from `apache-instance.conf`, because that template names certificate files that do not exist yet
5. Reload Apache (HTTP only at this point)
6. Obtain TLS certificate: `certbot certonly --webroot -w /var/www/energetica-{instance}/ -d {instance}.{domain}` — the instance directory (created in step 1) is already the Apache DocumentRoot, so ACME challenge files are reachable there
7. Update vhost with SSL directives, reload Apache — by calling `update-instance-vhost.sh`, which
   is also how a template change reaches an instance that is already provisioned (this script
   refuses to run twice); it reads the port from the `instance.env` written in step 3
8. Install certbot deploy hook to reload Apache on certificate renewal
9. Create and enable `energetica-{instance}.service` systemd unit (runs as a user in group `energetica` so it can write fragments to the landing's `instances/` dir), rendered from the template with nothing but the slug substituted — it reads the rest from the `instance.env` written in step 3
10. `pip install <the backend wheel>`, start service — on startup the instance writes its sanitised fragment to `/var/www/energetica-landing/instances/{instance}.json` and runs the aggregation step

TLS provisioning (steps 6–8) requires the DNS record for `{instance}.{domain}` to already resolve to the server before running.

### `deploy-instance.sh` flow

1. Build the app for the instance's Run mode, read from `run.mode` in its `instance.json` (`bun run build:freeplay` or `bun run build:workshop`). Before anything is synced, the bundle's `build-info.json` must name that app.
2. Confirm deployment summary (skipped with `--yes`)
3. `rsync` the backend to the server. This ships an allowlist, not the working tree: `backend/main.py`, placed at the top of the instance dir where the systemd unit runs it, and the backend wheel in `dist/`, which step 5 installs. The sync runs with `--delete`, so anything else in the instance dir is removed, except the paths the server owns or other steps sync. See `docs/backend/deployment.md` § What a deploy ships. `instance.json` lives outside the deploy dir (`/etc/energetica/{instance}/`) and is admin-owned, so it is never touched by deploys.
4. `rsync` app bundle to server (`frontend/apps/{freeplay,workshop}/dist/` → `{instance dir}/dist-app/`). The persistent world's service worker is inside its bundle: the app's `build:sw` writes `dist/service-worker.js`, so there is no second rsync. That step must always run _after_ the production build, which deletes the output directory before writing it — the app's `build` script chains them in that order.
5. `pip install` the backend wheel into the server venv (every deploy — the package no longer resolves from the working directory)
6. `systemctl restart energetica-{instance}` — on restart the instance re-publishes its fragment and re-runs aggregation, picking up any admin edits to `instance.json` made since the last start
7. Health check: `/healthz` must be ok, the app shell and its bundle must load, and `https://{instance}.{domain}/static/app/build-info.json` must name the app for the instance's Run mode. The stamp is fetched through Apache rather than read from `/healthz`, which reads `dist-app/` off disk, so the check covers what players are actually served. There is no runtime check of the mode, so this is the only guard against serving the wrong app.

Scripts accept all inputs via arguments or env vars and support `--yes` to suppress confirmation prompts, making them callable from a CI job without modification. No commitment to a CI platform is made here.

### `deploy-landing.sh` flow

1. Build landing bundle (`bun run build:landing`)
2. `rsync dist-landing/` to `server:/var/www/energetica-landing/`

No service restart — landing is pure static. `instances.json` and `instances/` are not touched — they are owned by the instance backends and must not be overwritten.

---

## Deferred / Out of Scope

- **CI/CD** — deployment is via local scripts for now. Scripts are CI-compatible by design (all inputs via args/env vars, `--yes` flag, deterministic exit codes). Wiring to GitHub Actions or equivalent is a future decision.
- **Admin dashboard** — currently stubbed. The server-side role gate in `templates.py` will be dropped along with all other `FileResponse` handlers. A proper frontend route guard and admin UI are a separate workstream.
- **Service worker on multiple instances** — currently scoped to `/`. Per-instance scoping implications (e.g. `autumn-2025.energetica-game.org/service-worker.js`) are not an architectural concern but should be tested when the first subdomain instance goes live.
- **`instances.json` schema expansion** — current schema is `{slug, name, advertised, starts_at, freeze_at, ended_at}`. `freeze_at`/`ended_at` (nullable) are the lifecycle boundaries; `phase ∈ {announced, active, freeze, ended}` is _derived_ from `now` vs the three timestamps (never stored — the fragment is served statically for the life of the run), by `derive_phase` in `energetica/identity/instance_config.py` and its mirror `derivePhase` in `frontend/src/lib/instances.ts`. Further fields like `description` or `thumbnail` will be added when an instance-picker UI needs them (YAGNI until then).
- **Instance-picker UI** — landing currently sends the signup CTA to the most recent advertised instance (`instances.json` is sorted by `starts_at` desc; first `advertised: true` entry wins). Lateral navigation between active instances (a picker page or persistent header element — UI form factor TBD) is a frontend workstream that consumes the existing `instances.json` data and may motivate schema additions above.
- **Password reset via email** — `accounts.email` is in the SQLite schema (nullable, unique) but not yet collected at signup. Adding the signup field and the reset-by-email flow (which requires an SMTP/transactional-mail dependency the project does not yet have) is a follow-up.
- **Cross-instance session invalidation on password change** — changing the password updates `pwhash` in SQLite but does not invalidate session cookies already issued by other instance subdomains (see [Password change](#flows) flow). Fixing this would require either a `session_version` column on `accounts` (bumped on password change, checked on every request) or a short server-issued session-validity window combined with a periodic re-check against SQLite. Deferred until there is a concrete security-response use case driving the cost.
- **Purging `instance_membership` rows for a torn-down run** — teardown leaves them; `my-runs` filters out any whose fragment is gone, so they are inert. A cleanup pass is a chore, not a blocker.
- **Cross-server accounts** — accounts are scoped to a single VPS. The same username on `energetica-game` and `energetica-edu` are unrelated. Unifying identity across servers would require either a remote auth service or replication and is explicitly out of scope.
