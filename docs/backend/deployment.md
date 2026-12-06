# Deployment Guide

Energetica deploys as one **landing** site on the apex domain plus one or more
**instances**, each on its own subdomain. Apache serves all static content
(landing, app bundle, service worker, PWA manifest) directly from disk;
uvicorn handles only `/api`, `/socket.io`, and `/logout`. See
`docs/architecture/static-serving-and-deployment.md` for the full design.

Server-side code delivery uses **rsync, not git** — there is no git checkout on
the server.

## Initial Setup (One-Time)

`scripts/infra/*` (the `setup-*.sh` scripts below) are never copied over to the
server by the normal deploy scripts. Instead, push them from your machine first:

```bash
./scripts/push-bootstrap.sh --server energetica-game
```

This flattens `scripts/infra/*` into `/tmp` on the server (deliberately not a persistent
path — these are meant to be re-synced immediately before use, not trusted to still be current
later). Then, on the VPS, as root:

```bash
sudo bash /tmp/setup-base.sh                                    # Apache, Python, certbot, firewall,
                                                                 # `energetica` group/user, shared dirs,
                                                                 # server.json, lobby service user,
                                                                 # signing secret, socket + unit
                                                                 # (the OS "deploy" user must already exist)
sudo bash /tmp/setup-landing.sh --domain energetica-game.org    # apex vhost + TLS
sudo bash /tmp/setup-lobby.sh --domain energetica-game.org      # lobby vhost+TLS+unit
sudo bash /tmp/setup-instance.sh autumn-2025 8004 --domain energetica-game.org --mode freeplay  # vhost+TLS+unit
```

`--mode` is required and has no default: it is the kind of Run (`freeplay` or `workshop`), and
the backend rejects an `instance.json` that does not state one. A `workshop` Run is provisioned
private. The backend reads the mode when it starts (`energetica/entry.py`): a `workshop` Run
serves Workshop's app, with no game engine or tick loop, and saves its session to
`instance/workshop_session.json`. Changing the mode takes effect on the next restart.

`setup-instance.sh` provisions the box (directory, venv, `/etc/energetica/{slug}/instance.json`
and `instance.env`, vhost+TLS, enabled-but-unstarted unit) but ships **no** code and does **not**
start the service. The first deploy is what ships the backend and starts it. `setup-lobby.sh`
works the same way for the lobby backend. `setup-base.sh` installs the lobby service's units
(`energetica-lobby-service.socket` and `.service`) and enables the socket; the service's code
ships with the lobby, so it first runs after the first `deploy-lobby.sh`.

Every service needs its own uvicorn port: the lobby defaults to **8002** (`--port`
overrides), so give each instance a different one. `setup-lobby.sh` refuses a port
already claimed by another `energetica-*` unit or by another instance's `instance.env`.

### Where an instance's configuration lives

Two files, both in `/etc/energetica/{slug}/`, both `0640` and readable by the `energetica` group:

- **`instance.json`** — the run's identity and access policy: name, whether it is advertised,
  the lifecycle dates, the join token, and which kind of Run it is (`"run": {"mode": ...}`).
  Read fresh on every login, and written back to by the service for private-access changes. An admin can edit it at any time; no restart needed.
  Owned by `energetica`, because the service is what rewrites it.
- **`instance.env`** — how the service runs: the environment contract
  (`ENERGETICA_INSTANCE_SLUG`, the path variables and the lobby service's socket,
  `ENERGETICA_LOBBY_SERVICE_SOCKET`) and the port and two clock values.
  The unit reads it with `EnvironmentFile=` and expands the last three into `main.py` flags, so
  the unit differs between instances only by name. Edits take effect on the next restart. There
  is no fallback if the file goes missing: the unit refuses to start rather than run an instance
  that believes it is public. Owned by `root`, and only root can replace it.

The port lives in `instance.env` for a second reason — it is the one place anything else can
read it from. The `deploy` user is in the `energetica` group, so discovering an instance's port
is a plain read with no `sudo`. That is how `list-instances.sh` reports it.

The directory is `1770 root:energetica`. Group-writable so the service can rename its temp file
over `instance.json`, and sticky so that permission does not also let the group replace
`instance.json`'s neighbours — under the sticky bit only a file's owner may replace it, which is
why the two files above are owned differently. Editing `instance.json` by hand with an editor
that saves by rename will reassign its ownership and stop the service writing it; if that
happens the error says which `chown` restores it.

Root cannot write into `instance.json` either: `printf … > instance.json` or `tee` run as root
fails with `Permission denied`. The cause is the kernel setting `fs.protected_regular = 2`
(Ubuntu's default). In a sticky directory that the group can write, it refuses to open an
existing file for writing when the file belongs to someone other than the directory's owner
and the writer, and that includes root. It exists so that another user cannot plant a file
that root then writes into. Write the file as its owner instead, which also keeps its owner and
mode:

```bash
printf '%s\n' "$NEW" | runuser -u energetica -- tee /etc/energetica/{slug}/instance.json >/dev/null
```

Instances provisioned before this split carry their configuration inside the rendered unit. The
one-off migration is in the commit that introduced the split — `git log --grep '#1072'` — rather
than a script in the tree, since it is worth running exactly once per instance and nothing would
keep it honest afterwards.

The `energetica` service user's home is `/var/cache/energetica`, which holds pip's download
cache. Servers provisioned before #1067 have the home on the root-owned `/var/www`, where pip cannot
write, so every dependency install re-downloads from PyPI. Re-running `setup-base.sh` creates the new
directory and tries to move the home, but `usermod` refuses while any `energetica-*` service is
running, so on a live server it reports that and carries on. Finish with a short outage rather
than re-running the whole script with the games down: stop every service that
`systemctl list-units --type=service 'energetica-*'` lists, run `sudo usermod --home
/var/cache/energetica energetica`, and start them again. Leave `energetica-reaper` and its timer
alone: the reaper runs as root, so it does not block the change. The services also get the new `HOME` once restarted, since
systemd takes it from the account; nothing in the game reads it.

DNS for the apex and each `{instance}.{domain}` subdomain must resolve to the server before
running the setup scripts (certbot uses the webroot challenge). For a private/unadvertised
instance, `sudo`-edit `/etc/energetica/{instance}/instance.json` before the first login.

Certificates auto-renew via certbot's own timer + the deploy hook `setup-base.sh` installs
(reloads Apache on renewal). Every certificate on the server must use the webroot challenge, as
the setup scripts do. Never obtain one with `certbot --apache`: that plugin reloads Apache
itself rather than through systemd, and if this happens while systemd is restarting Apache
(for example, after an automatic security update) Apache can end up stopped (#1530).
`setup-base.sh` warns about any certificate that uses it, and also makes systemd restart Apache
whenever it exits. To check an individual certificate's expiry directly:

```bash
ssh energetica-game 'sudo openssl x509 -enddate -noout -in /etc/letsencrypt/live/autumn-2025.energetica-game.org/cert.pem'
```

## Regular Deployments

From your local machine:

```bash
./scripts/deploy-instance.sh --server energetica-game --instance autumn-2025 --domain energetica-game.org
./scripts/deploy-landing.sh  --server energetica-game --domain energetica-game.org
./scripts/deploy-lobby.sh    --server energetica-game --domain energetica-game.org
./scripts/list-instances.sh  --server energetica-game
```

- `deploy-instance.sh` builds the app for the instance's Run mode locally (baking
  `VITE_APEX_DOMAIN` so cross-origin links resolve) and the backend wheel, rsyncs `backend/main.py`, the
  wheel and the bundle, installs the wheel into the server venv, restarts the service, and polls
  `/healthz`. It reads the Run mode from `run.mode` in the instance's `instance.json`: `freeplay`
  ships `frontend/apps/freeplay`, `workshop` ships `frontend/apps/workshop`. Either app lands in
  the same `dist-app/` directory, so the vhost does not depend on the mode. Nothing at runtime
  checks that an instance serves the right app, so the health check does: it fails if the
  `build-info.json` Apache serves at `/static/app/` names the other app. On
  restart the instance re-reads `instance.json` and re-publishes its landing fragment, so
  admin policy edits take effect. Before any of that, it checks the instance's `instance.json`
  against the backend it is about to ship, and refuses to deploy if the new code would reject it.
  Downtime is ~10-30 seconds while the restart happens — Apache and every other instance keep
  serving throughout. Game state isn't touched: it lives in the instance's own `instance/`
  directory, which the rsync step leaves alone.
  It refuses a run that has ended (see [Ended runs](#ended-runs)).
- `deploy-landing.sh` builds the landing bundle (also baking `VITE_APEX_DOMAIN` so the
  "Play now" / "Log In" CTAs target `lobby.{apex}`) and rsyncs `frontend/apps/landing/dist/`. It preserves
  the instance-owned `instances.json` and `instances/` dir. No service restart — the landing
  is pure static.

- `deploy-lobby.sh` builds the lobby bundle (no apex baking — the lobby derives it from
  its own hostname at runtime), rsyncs `backend/main_lobby.py`, `backend/main_lobby_service.py`, the wheel and
  the lobby bundle (built to `frontend/apps/lobby/dist/`) to `dist-lobby/` in `/var/www/energetica-lobby`, and installs the backend wheel into the server venv. It then
  restarts the lobby service (`energetica-lobby-service`), which runs any pending schema
  migrations on `lobby.db` before serving, and checks its `healthz` over the socket.
  Last, it restarts the lobby backend (`energetica-lobby`) and health-checks the vhost.
  It refuses to deploy to a box whose `setup-base.sh` predates the lobby service's units or its
  own Unix user, or whose `setup-lobby.sh` rendered the lobby backend's unit before it knew the
  service's socket. Re-run whichever it names; both are idempotent. For a box set up before
  #1284, see [Moving the lobby database to its own user](#moving-the-lobby-database-to-its-own-user-1284)
  first.
  Callers do not fail while the lobby service restarts: systemd holds its socket open, so
  their requests wait.

Each deploy script also syncs a target-specific `scripts/` subset, flattened with no
subfolder on the server: `deploy-instance.sh` ships `scripts/instance/` (currently
`drop_player_pwhash.py`, `export_instance_to_csv.py`, `shift_start_date.py`), `deploy-lobby.sh` ships `scripts/lobby/` (currently
`grant-facilitator.py`, `run.py`, `setup-workshop-teams.py`, `whitelist-run.py` — all clients of the
lobby service, so they live with the lobby, not with any single instance). `scripts/dev/`,
`scripts/lib/`, and `scripts/*.ts` never touch the server.

### Ended runs

Once a run's `ended_at` has passed, the reaper stops its unit and disables it (see
[Reap and teardown](../architecture/static-serving-and-deployment.md#reap-and-teardown)). The unit
file, vhost, certificate and save stay on the server, so the run is still listed, but it is
**ended**. A run is ended when its unit is inactive and not enabled, the same test the reaper uses.
`scripts/lib/run-units.sh` holds that test, and every script below gets its answer from there:

- `deploy-instance.sh` refuses an ended run before it builds or syncs anything. A deploy ends with
  a restart, which would start the stopped unit and bring the run back online until the next sweep.
  There is no `--force`, since the unit would still be disabled and would be reaped again within
  minutes.
- `deployed-versions.sh` shows an ended run as `ENDED` and does not probe it. `UNREACHABLE` means
  a run that should be up is not.
- `list-instances.sh` has a `STATUS` column: `up`, `ended`, or `DOWN` for a run that should be up
  and is not. A unit that is stopped but still enabled is `DOWN`, not ended.
- `plan-deploys.sh` skips an ended run with the reason `ended` and does not probe it (see
  [Planning a deploy](#planning-a-deploy)).

A run stopped and disabled by hand, for example during a break, also reads as ended. To reopen a
run on purpose, on the server as root:

1. Move `ended_at` in `/etc/energetica/{slug}/instance.json` into the future, or set it to `null`.
   Write it as `energetica` (see
   [Where an instance's configuration lives](#where-an-instances-configuration-lives)). Otherwise
   the next sweep stops it again.
2. Run `sudo systemctl enable energetica-{slug}`.

Then deploy as usual. The deploy's restart starts the run.

### Setting up a Workshop Run's teams

`setup-workshop-teams.py` (#1385) does the whole setup of a Workshop Run that plays in teams. Run it
from the lobby directory as `energetica`, the user the Run runs as, so that it can rewrite the Run's
`instance.json` and the credentials file it writes is readable by the Run alone:

```bash
cd /var/www/energetica-lobby
sudo -u energetica ./scripts/setup-workshop-teams.py zurich-2026 --csv /tmp/players.csv
sudo -u energetica ./scripts/setup-workshop-teams.py zurich-2026 --teams 8 --size 3 --expires-in 3d
sudo systemctl restart energetica-zurich-2026   # the Run reads its teams when it starts
```

The CSV has the columns `account_name,team_name`. Teams are ordered by where each first appears,
which is also the scoreboard's tie-break. `--teams` and `--size` generate accounts `team1-a` …
`team8-c` in teams `Team 1` … `Team 8`. The script checks everything first and changes nothing if
any check fails, listing every problem. Otherwise it creates each account as a temporary account
with a generated password, expiring after `--expires-in` (7 days by default), adds it to the Run's
roster, and writes the `teams` block into `instance.json`.

It also writes `instance/workshop_credentials.json` in the Run's directory, mode `0600`. Since the
lobby service keeps only password hashes, this is the one copy of the plain passwords. The
facilitator prints a slip per team, or downloads a CSV, from the Run's facilitator settings page.
Once the accounts expire, the Run stops serving the file and deletes it, and it deletes an expired
file when it starts. `download-instance.sh` leaves it out of backups.

### What a deploy ships

`deploy-instance.sh` and `deploy-lobby.sh` ship an allowlist, not the working tree. The backend
sync (`scripts/lib/backend-sync.sh`) copies two things into a temporary staging directory: the
entry points the systemd units run, taken from `backend/` and placed at the top of the deploy
directory, and the wheel just built in `dist/`. The server's layout therefore does not follow the
repository's: the units run `main.py` from the deploy directory, as they always have. It then rsyncs that
directory to the server with `--delete`. Everything else the services run comes from the
installed wheel, so the server carries no `src/`, `docs/` or `tests/`, and nothing from the
deployer's checkout that git does not track.

`--delete` removes any file on the server that the payload does not contain, except for paths
protected with rsync `P` filter rules. These are the paths the server owns or another step of
the same deploy syncs: `instance/`, `checkpoints/`, `.venv/`, `scripts/`, the app bundle
(`dist-app/` or `dist-lobby/`), `DEPLOYED_VERSION.json` and certbot's `.well-known/`. The deploy
scripts used to sync the repo root minus an exclude list instead, which shipped every stray
local file (#1363). The first deploy after that change removes what earlier deploys left behind.

`instance.json` and `instance.env` live outside the deploy dir (`/etc/energetica/{instance}/`)
and are admin-owned, so deploys never touch them. The server-wide `/etc/energetica/server.json`
(the lobby's signup toggle) is likewise admin-owned; `sudo`-edit it and the lobby picks
the change up on the next request — no restart.

### Options

`deploy-instance.sh`: `--yes` (skip confirm), `--skip-build`, `--frontend-only`, `--backend-only`.
`deploy-landing.sh`: `--yes`, `--skip-build`.
`deploy-lobby.sh`: `--yes`, `--skip-build`, `--frontend-only`, `--backend-only`.

`--skip-build` skips building the frontend bundle and ships the one already in the app's `dist/`.
A deploy that ships the backend always builds and installs it: the backend lives under
`backend/src/` and is imported as an installed package, so a deploy that did not install it would
leave the service unable to start.

`--frontend-only` ships only the bundle. It builds no wheel, installs nothing, restarts nothing and
leaves `DEPLOYED_VERSION.json` alone, so `/healthz` keeps reporting the backend that is actually
running. Players stay connected through it. It also skips the checks that guard the new backend,
and for an instance it reads `run.mode` from `instance.json` without checking the file against this
checkout's backend, since that backend is not the one about to run. `--backend-only` ships
everything except the bundle, which stays as it is on the server. The two cannot be combined. CD
uses them to deploy only the part of a component whose build inputs changed.

Every deploy that ships a bundle checks that the `build-info.json` Apache serves is the one it
built, with the same commit and build time. A frontend-only deploy then checks only that the app
loads, not `/healthz`, so a backend problem it did not cause cannot fail it.

A frontend-only deploy still deletes the old hashed assets, so a tab that loaded the previous bundle
fails to load its lazily loaded chunks until it reloads.

The SSH user is always `deploy`. `--server`/`--domain` also accept env vars (`DEPLOY_HOST`,
`DEPLOY_DOMAIN`), so the scripts run unattended from CI.

## Adding the Run mode to existing instances (#1060)

Do this once per instance, before the first deploy that includes #1060.

From #1060 on, every `instance.json` must say which kind of Run it is, in a `run` block. There is
no default, on purpose: the file is written to say what the Run is, not to guess. The cost is that
neither backend accepts both shapes. The new one rejects a file with no `run` block, and the old
one rejects a file that has one, because the file forbids unknown keys. A rejected file does two
things to a running instance:

- **Every login is refused.** The login path fails closed on a file it cannot read, so the Run's
  players are locked out, public Run or not.
- **A frozen Run unfreezes.** The phase check fails open to `active` so that a typo never freezes
  a live game, which means a Run past its `freeze_at` starts simulating again.

So each instance goes through this order: stop it, edit the file, deploy, and let the deploy
start it.

**1. List the instances.** Work from the service units, not from the public `instances.json`,
which by design lists only advertised Runs:

```bash
./scripts/list-instances.sh --server energetica-game
```

At the time of #1060 there are four.

**2. Stop the instance and edit its file.** On the VPS, as root. The write goes through `tee`
run as `energetica`, because the kernel setting `fs.protected_regular` stops root from writing
into a file that another user owns in this directory. Writing into the existing file keeps its
owner (`energetica`) and mode (`0640`). Do not edit it with an editor that saves by rename (see
[Where an instance's configuration lives](#where-an-instances-configuration-lives)), which
covers both points.

```bash
SLUG=autumn-2025
CONFIG=/etc/energetica/$SLUG/instance.json

systemctl stop "energetica-$SLUG"
NEW="$(jq '. + {run: {mode: "freeplay"}}' "$CONFIG")" \
  && printf '%s\n' "$NEW" | runuser -u energetica -- tee "$CONFIG" >/dev/null
jq -e '.run.mode == "freeplay"' "$CONFIG"   # prints true
stat -c '%U:%G %a' "$CONFIG"                # energetica:energetica 640
```

Every instance live at the time of #1060 is a persistent-world Run, so the mode is `freeplay`.

**3. Deploy.** From your machine. The deploy's restart is what starts the stopped instance, so do
not `systemctl start` it by hand in between: that would run the old code against the new file.

```bash
./scripts/deploy-instance.sh --server energetica-game --instance "$SLUG" --domain energetica-game.org
```

Before it ships anything, the deploy reads the instance's `instance.json` and checks it with the
code it is about to install. If step 2 was missed or went wrong, it refuses, prints which field is
at fault, and leaves the server as it was. The instance is still stopped at that point: fix the
file and deploy again.

The reaper needs nothing. It reads `ended_at` with `jq` and no schema, so it works on either shape.

## Dropping `Player.pwhash` from saved runs (#1341)

Do this once per instance, after the first deploy that includes #1341.

Each `Player` used to keep a copy of its account's password hash, which nothing read. #1341 removes
the field from the code, but a run saved before that still carries the hash in its pickle. The new
code loads such a pickle without trouble and never reads the hash, so this step only removes it.
The old code cannot load a migrated pickle safely, so to roll back past #1341, restore the backup
the script writes.

**1. Deploy as usual.** The instance restarts on the new code with the hashes still in its state.

```bash
SLUG=autumn-2025
./scripts/deploy-instance.sh --server energetica-game --instance "$SLUG" --domain energetica-game.org
```

**2. Stop the instance and run the script.** On the VPS, as root. The script refuses to run while
it can see the instance running, because the next save would write the hashes back. Check with
`--dry-run` first: it prints how many players carry a hash.

```bash
SLUG=autumn-2025   # set again: this runs on the VPS
cd "/var/www/energetica-$SLUG"
systemctl stop "energetica-$SLUG"
sudo -u energetica .venv/bin/python scripts/drop_player_pwhash.py --pickle instance/engine_data.pck --dry-run
sudo -u energetica .venv/bin/python scripts/drop_player_pwhash.py --pickle instance/engine_data.pck
systemctl start "energetica-$SLUG"
```

Stopping loses nothing. As on any restart, the instance replays the action log from its last save.

**3. Remove the copies that still hold hashes**, once the instance is healthy again:

- the backup the script wrote, `instance/engine_data.pck.bak-<timestamp>`;
- any older pickle kept by hand in `instance/`, such as `engine_data.pck.pre-main`.

`checkpoints/last_checkpoint.tar.gz` still holds the hashes until the next checkpoint replaces it,
at most 6 hours later. The action logs hold none: at the time of #1341, no live instance's log has
a `create_user` line, the only kind that recorded a hash.

## Moving the lobby database to its own user (#1284)

Do this once per server, as a short maintenance step. It needs no change to any instance's
game state.

Until #1284 the lobby service ran as `energetica`, and the database
(`/var/lib/energetica/accounts.db`) and the signing secret sat where every process in the
`energetica` group could read them, because runs on old code opened the database and checked
cookies themselves. #1284 removes the last of that code. The lobby service now runs as its own
user, `energetica-lobby-service`, and keeps both in `/var/lib/energetica-lobby-service/` (0700),
the database renamed to `lobby.db`. Its first start on the new code also runs migration 2, which
drops the vestigial `instance_membership.settled_at` column.

**0. Check that no running instance is on code from before #1283.** Such code opens
`accounts.db` itself, and writes `settled_at` when a player settles. Every instance's backend
commit must include #1283 (merged as `2ae46483`):

```bash
git fetch origin main
./scripts/deployed-versions.sh --server energetica-game --domain energetica-game.org
```

Redeploy any instance that is older, after running `update-instance-unit.sh` for it (see
[below](#updating-an-existing-instances-unit-and-instanceenv)). `setup-base.sh` also refuses to
move the files while a running instance's `instance.env` lacks `ENERGETICA_LOBBY_SERVICE_SOCKET`,
which is a sure sign of old code, but it cannot see an instance whose `instance.env` was updated
and that was then never redeployed.

**1. Try the migration on a copy of the production database.** Take the copy with SQLite's
online backup, which is safe while the service is running. On the VPS, as root:

```bash
sudo sh -c 'umask 077 && python3 -c "import sqlite3; sqlite3.connect(\"file:/var/lib/energetica/accounts.db?mode=ro\", uri=True).backup(sqlite3.connect(\"/tmp/accounts-copy.db\"))"'
sudo chown deploy /tmp/accounts-copy.db
```

Then on your machine, from the checkout, with the copy in a new, empty directory:

```bash
mkdir /tmp/lobby-db-check
scp energetica-game:/tmp/accounts-copy.db /tmp/lobby-db-check/lobby.db && ssh energetica-game 'rm /tmp/accounts-copy.db'
.venv/bin/python -c 'from pathlib import Path; from lobby_service.schema import upgrade_database; upgrade_database(Path("/tmp/lobby-db-check/lobby.db"))'
sqlite3 /tmp/lobby-db-check/lobby.db 'PRAGMA user_version; PRAGMA table_info(instance_membership); SELECT count(*) FROM instance_membership;'
sqlite3 /tmp/lobby-db-check/lobby.db.pre-migration 'SELECT count(*) FROM instance_membership;'
```

The version should read 2, the table should have no `settled_at`, and the two row counts should
match. Delete `/tmp/lobby-db-check` afterwards: it holds every password hash.

**2. Re-run `setup-base.sh`, then `setup-lobby.sh`.** On the VPS, as root, after
`./scripts/push-bootstrap.sh`:

```bash
sudo bash /tmp/setup-base.sh
sudo bash /tmp/setup-lobby.sh --domain energetica-game.org
```

`setup-lobby.sh` hands the lobby's venv from `energetica` to the deploy user. The lobby service
imports from it, so `energetica`, which runs every game instance, must not be able to write there.
Deploys now install into it as the deploy user.

It creates the user and its directory, stops the lobby service and its socket, moves
`accounts.db` (with any `-wal`, `-shm` and `.pre-migration` files) to
`/var/lib/energetica-lobby-service/lobby.db` and the secret next to it, installs the new unit and
starts the socket again. A clean stop folds SQLite's `-wal` file back into the database. While
the socket is stopped, runs and the lobby answer requests that need an account with a 503, for a
few seconds. The service then starts on the code already deployed, which reads both paths from
the unit, so nothing else changes yet.

**3. Deploy the lobby.** The service restarts on the new code and runs migration 2, keeping a copy
of the database from just before at `lobby.db.pre-migration`:

```bash
./scripts/deploy-lobby.sh --server energetica-game --domain energetica-game.org
```

**4. Remove the retired variable from each instance.** `ENERGETICA_ACCOUNTS_DB_PATH` is no longer
read by anything, so this is tidying, and the instance picks it up at its next deploy:

```bash
sudo bash /tmp/update-instance-unit.sh autumn-2025
```

**Rolling back** past step 3 means restoring `lobby.db.pre-migration`: code from before #1284
refuses to start on a database at version 2. Anything written since step 3 (new accounts,
password changes, joins) is lost. Stop the service and its socket first, so nothing writes while
the file is replaced, and keep the file owned by the service's user. On the VPS, as root:

```bash
cd /var/lib/energetica-lobby-service
systemctl stop energetica-lobby-service.socket energetica-lobby-service.service
rm -f lobby.db-wal lobby.db-shm
cp -p lobby.db.pre-migration lobby.db
```

Leave the socket stopped: a request would start the service on the new code, which would migrate
the restored file again. Then deploy the older lobby with `deploy-lobby.sh`. Its restart of the
service starts the socket too. The older code reads both paths from the unit, so it runs from the
new location as it is.

## Changing an instance's Apache vhost

Deploys never write `/etc/apache2/sites-available/`. Writing an Apache config and reloading
Apache is equivalent to root — a config can `Include` arbitrary files, set `User`, and enable
CGI — and the `deploy` user is deliberately not granted it. So a change to
`scripts/infra/apache-instance.conf` reaches a running instance through one command per
instance, run as root on the server:

```bash
./scripts/push-bootstrap.sh --server energetica-game
```

Then, on the VPS as root — the same way the setup scripts above are run, and for the same
reason. It cannot be an `ssh energetica-game '…'` one-liner: that connects as `deploy`, whose
passwordless sudo covers only the per-instance `pip` and `systemctl`/`journalctl` on
`energetica-*`, so `sudo bash` would sit waiting for a password on a connection that has no
terminal to type it into.

```bash
sudo bash /tmp/update-instance-vhost.sh autumn-2025 --domain energetica-game.org
```

`update-instance-vhost.sh` is the only thing that renders the vhost template, and
`setup-instance.sh` calls it rather than repeating the substitution, so provisioning a new
instance and migrating an old one cannot drift apart. It takes no port: it reads
`ENERGETICA_PORT` from the instance's own `instance.env`, the same file the running service
gets its port from, so there is nothing to type that could disagree with what is listening.

It is safe to rerun. With the template unchanged it says so and does nothing. If the rendered
vhost fails `apache2ctl configtest` it puts the previous file back and does not reload — which
matters because Apache's configuration is server-wide: a vhost that fails the test would fail
every later reload on that box, including the certbot renewal hook's, and cost every instance
its TLS renewal.

### Updating an existing instance's unit and `instance.env`

`setup-instance.sh` renders the systemd unit and `instance.env` once, and deploys never touch
either, since both belong to root. A change to `scripts/infra/energetica.service` or
`scripts/infra/instance.env.tmpl` reaches a running instance through `update-instance-unit.sh`,
pushed and run the same way as the vhost script above:

```bash
sudo bash /tmp/update-instance-unit.sh autumn-2025
```

It re-renders the unit, adds to `instance.env` any variable the template gained whose value is
the same on every instance, removes any variable the code no longer reads (today
`ENERGETICA_ACCOUNTS_DB_PATH`), leaves every other line alone, and reloads systemd. It does not
restart the instance; the next deploy does. It is safe to rerun.

Runs reach accounts and sessions through the lobby service since #1283, so every instance set up
before then needs this once: its `instance.env` lacks `ENERGETICA_LOBBY_SERVICE_SOCKET` and its
unit does not want `energetica-lobby-service.socket`. `deploy-instance.sh` checks both and
refuses to deploy until the script has run, since the new code would otherwise answer every
request that needs an account with a 503. Deploy the lobby first (`deploy-lobby.sh`), so the
service is running before any run depends on it.

## SSH Configuration

Add to `~/.ssh/config`:

```
Host energetica-game
    HostName <your-vps-ip-or-domain>
    User deploy
```

Or override the host with the `DEPLOY_HOST` environment variable.

## Deploying from GitHub Actions

GitHub Actions reaches the server the same way a person does: it logs in over SSH as `deploy`
and runs the same scripts. It has its own SSH key, so that key can be revoked without touching
anyone else's access. Each piece lives in one place:

| Piece           | Where it lives                                                                                                           |
| --------------- | ------------------------------------------------------------------------------------------------------------------------ |
| CI private key  | Secret `DEPLOY_SSH_KEY` in the repo's `production` Environment. No copy is kept anywhere else.                           |
| CI public key   | A line in `~deploy/.ssh/authorized_keys` on the server, with the comment `energetica-ci (GitHub Actions)`.               |
| Server host key | Secret `DEPLOY_KNOWN_HOSTS` in `production`, in `known_hosts` format, so Actions refuses a server whose key has changed. |
| Server address  | Variable `DEPLOY_HOST` in `production` (an IP or host name, not an alias from someone's `~/.ssh/config`).                |
| Apex domain     | Variable `DEPLOY_DOMAIN` in `production` (`energetica-game.org`).                                                        |

The `production` Environment allows only the `main` branch, so a workflow run from any other
branch cannot read the key. The repo belongs to a personal account, so only its owner can
create the Environment or change its secrets and variables.

`.github/workflows/deployed-versions.yml` checks the setup. Run it by hand from the Actions tab
(**Deployed versions**, then **Run workflow** on `main`). It prints the same table as
`deployed-versions.sh` does locally.

**Rotating the key.** Generate a new key pair, add the new public key to `authorized_keys`, then
replace `DEPLOY_SSH_KEY` and run the check. Once it passes, delete the old line from
`authorized_keys`. To cut CI off at once, delete its line from `authorized_keys`.

**If the server's host key changes** (for example after a rebuild), Actions refuses to connect.
Replace `DEPLOY_KNOWN_HOSTS` with the output of `ssh-keyscan -t ed25519 <host>`, after checking
the new key against the server's console.

## Backup

Download an instance's game state (the `instance/` dir):

```bash
./scripts/download-instance.sh --server energetica-game --instance autumn-2025
```

`lobby.db` (`/var/lib/energetica-lobby-service/lobby.db`) holds the accounts and memberships of
every instance on the VPS — back it up alongside the per-instance state. Only root and the lobby
service's user can read it. Before each schema migration, the lobby service also keeps one copy
of it from just before, at `/var/lib/energetica-lobby-service/lobby.db.pre-migration`, replaced
at the next migration.

## Monitoring

View logs / restart / health-check a single instance:

```bash
ssh energetica-game 'sudo journalctl -u energetica-autumn-2025 -f'
ssh energetica-game 'sudo systemctl restart energetica-autumn-2025'
curl https://autumn-2025.energetica-game.org/healthz
```

The lobby service has no network port. Its log names the caller of each request
(`X-Energetica-Caller`), and its `healthz` reports the schema version and the API versions it
serves:

```bash
ssh energetica-game 'sudo journalctl -u energetica-lobby-service -f'
ssh energetica-game 'curl -s --unix-socket /run/energetica/lobby-service.sock http://lobby-service/internal/v1/healthz'
```

## Checking what is deployed

The server has no git checkout (see [What a deploy ships](#what-a-deploy-ships)), so a component cannot
read its own commit from git. Instead each half is stamped, and both are reported by `/healthz`:

- **Backend** — `deploy-instance.sh` / `deploy-lobby.sh` write `DEPLOYED_VERSION.json` to the
  deploy root just before the restart, capturing the commit, branch, dirty flag, deployer, and
  timestamp. It goes in before the restart because a backend also names its commit in the
  `X-Energetica-Caller` header it sends the lobby service, and the backend reads the stamp only once.
- **Frontend** — the vite build writes `build-info.json` into the bundle it emits. Its `app`
  field names the app that was built (`freeplay`, `workshop`, `lobby` or `landing`).
  `deploy-instance.sh` checks that an instance serves the app for its Run mode by comparing this
  field with `run.mode`.

`/healthz` reads both and returns a `version` block:

```json
{
  "status": "ok",
  "version": {
    "backend": {
      "commit_short": "abc123def",
      "dirty": false,
      "deployed_by": "you",
      "source": "deploy"
    },
    "frontend": {
      "app": "freeplay",
      "commit_short": "abc123def",
      "dirty": false,
      "source": "build"
    }
  }
}
```

The lobby now serves `/healthz` too (it previously had none). The landing is pure static and has
no `/healthz`, so its stamp is read straight from `https://<apex>/build-info.json`; its row in
the table below shows `-` for the backend. The lobby service has no public URL either: its
`healthz` is read over its socket on the server, its commit is the stamp of the lobby checkout it
runs from, and the `lobby.db` schema version it reports is printed below the table. To see
every component on a server
and how each compares to `origin/main` in one table:

```bash
git fetch origin main
./scripts/deployed-versions.sh --server energetica-game --domain energetica-game.org
```

A `*` next to a commit means it was built or deployed from a tree with uncommitted changes, so
the commit alone does not fully describe what is running. Backend and frontend are stamped
independently because they can be shipped from different states (a frontend-only redeploy is
routine).

## Planning a deploy

`scripts/plan-deploys.sh` works out what deploying a commit would do, part by part. CD runs it on
every merge to `main`, and it is safe to run by hand: it deploys nothing.

```bash
git fetch origin main
./scripts/plan-deploys.sh --server energetica-game --domain energetica-game.org [--target <ref>] [--json]
```

A **part** is the backend or the frontend of a component. The lobby and each run have both. The
landing has only a frontend. The planner reads the commit each part runs from the same stamps as
`deployed-versions.sh`, then gives each part one outcome:

| Outcome            | When                                                                                    |
| ------------------ | --------------------------------------------------------------------------------------- |
| `skip ended`       | The reaper stopped and disabled the run (see [Ended runs](#ended-runs)).                |
| `skip unreachable` | The part's stamp could not be fetched.                                                  |
| `skip no-stamp`    | The part answered, but its stamp names no commit.                                       |
| `skip dirty`       | The part was deployed from a tree with uncommitted changes, which CD leaves alone.      |
| `skip not-forward` | The running commit is not an ancestor of the target: deployed from a branch, or pinned. |
| `skip unchanged`   | None of the part's build inputs changed between the running commit and the target.      |
| `deploy changed`   | Otherwise.                                                                              |

`not-forward` is what lets a change to saved data be deployed by hand from its branch before it
merges. If another PR merges first, the new `main` does not contain the branch commit, so CD skips
the run instead of putting code that lacks the migration onto migrated state.

The build inputs are listed once, in `scripts/lib/deploy-plan.sh`. The backend's are everything
under `backend/` except `backend/tests/`, plus the server-side scripts the deploy copies with it:
`scripts/lobby/` for the lobby and `scripts/instance/` for a run. An app's are everything under `frontend/` except the other
apps' directories, which covers the shared packages, the lockfile and the build config. The lists err
toward deploying: an extra path only costs a redundant deploy, while a missing one leaves a change
undeployed.

The planner then prints the deploy commands in order: the lobby first, then the runs, then the
landing. When only one part of a component changed, its command has `--backend-only` or
`--frontend-only`. The commands leave out `--server`, `--domain` and `--yes`. The deploy scripts
build whatever is checked out, not the target, so run them from a clean checkout of the target.
`--json` prints the same plan as JSON for the CD workflow.

It needs the full git history, because a shallow clone cannot tell which commits are ancestors of
the target. It stops if it cannot list the runs, over ssh or from systemd, so a plan never leaves
out a run without saying so.

## Deploying on merge

`.github/workflows/deploy.yml` deploys `main` on every merge. It runs the planner against the
merged commit, then `scripts/run-deploys.sh`, which runs the planned deploys in order with `--yes`:

- If the lobby's deploy fails, nothing after it runs. The runs and the landing stay as they were.
- If a run's deploy fails, the other runs and the landing still deploy.
- If a deploy fails after it changed the server, the parts it shipped are put back on the commits
  they ran before (see [When a deploy fails its health check](#when-a-deploy-fails-its-health-check)).
- Any failure fails the job, so GitHub notifies whoever merged.

The job summary shows the plan, the result of each deploy and each restore. Only one deploy runs at a time. A
merge during a deploy waits for it to finish instead of cancelling it. If several merges pile up,
GitHub keeps only the newest, which contains the others.

`DEPLOY_ON_MERGE` at the top of the workflow turns deploys on merge on and off. Set it to `"false"`
to pause them, and a merge then only prints the plan. To run the workflow by hand, open **Deploy**
in the Actions tab and choose **Run workflow** on `main`. It is a dry run unless **Dry run** is
unticked, which deploys for real even while `DEPLOY_ON_MERGE` is off. A run by hand deploys the
whole plan: there is no way to deploy only one component from the Actions tab.

`run-deploys.sh` refuses to deploy unless the checkout is the plan's target and has no
uncommitted changes. A deploy from a dirty tree stamps itself `dirty`, and the planner would then
skip that part on every later merge.

## Rollback

A rollback puts back the code from before a bad change. It never rewinds state: game time played
under the bad code stays played, like any other game event, and nothing is snapshotted before a
deploy. This is safe because a deploy that CD ships never changes saved data (see
[Reverting a change to saved data](#reverting-a-change-to-saved-data)), so the old code reads the
same data. If a run's state is really damaged, its save and its action log can rebuild it by
replaying the log under the right code (see `docs/backend/incident-recovery.md`).

### Rolling back a change

Revert the change on `main` with `git revert`, and let CD deploy the revert like any other merge.
The server keeps no old builds: the previous build is the code from before the bad commit, rebuilt
from the lockfiles.

Putting a component back on the old commit by hand does not last. CD deploys to a component only
when the commit it runs is an ancestor of the new `main`. An old commit from `main` always is, so
the next merge would deploy the bad code again. Only a revert on `main` stops that.

In an emergency, use the same steps as for a change to saved data. Open the revert PR, deploy its
branch by hand to the affected components right away, then merge. Until the revert reaches `main`,
CD skips those components, because the branch commit is not an ancestor of `main`. After the merge,
`main` matches what is running, so CD's deploy changes nothing.

If deploys on merge are paused (see [Deploying on merge](#deploying-on-merge)), deploy `main` by
hand once the revert has merged.

### Reverting a change to saved data

A change that alters saved data (a `lobby.db` schema migration, or a change to what a run saves) is
deployed by hand from its branch before it merges. Its revert alters saved data too, so it goes the
same way, but the old code must not start on migrated data. Stop the component, undo the migration
by hand, then deploy the revert branch by hand, which starts the component again. Check the result,
then merge. Decide how to undo the migration at the time:

- **Lobby:** write reverse SQL by hand, or restore `lobby.db.pre-migration` (see [Backup](#backup)).
  If the old code starts before the migration is undone, the lobby service refuses to start with
  `SchemaTooNewError`, because the schema is newer than the code knows. It writes nothing, so this
  fails safe.
- **Runs:** with the run stopped, write a reverse migration by hand, or restore the backup taken
  before the migration. When the run starts on the old code, it replays its action log since that
  save. [Dropping `Player.pwhash` from saved runs](#dropping-playerpwhash-from-saved-runs-1341) is an
  example of the backup approach.

**Nothing stops CD from putting old code on a migrated run.** A run's save records no version yet,
so old code may load a migrated pickle and misread it without raising any error. Never merge the
revert of a change to a run's saved data before deploying it and undoing the migration by hand.

### When a deploy fails its health check

Each deploy script checks the component's health after it ships. A deploy run by hand that fails
its check leaves the component on the code that failed. Roll it back as described above.

CD restores the component itself. When a deploy fails after it started changing the server (a part
does not come up, the app is not served, or a run's replay fails at boot), `run-deploys.sh` puts
each part that deploy shipped back on the commit it ran before, which the planner read from the
part's version stamp. It checks that commit out in a temporary worktree and runs that commit's own
deploy script for that part, with `--backend-only` or `--frontend-only` when only one part goes
back. When the two parts go back to different commits, the frontend goes first, because a backend
deploy checks that the app loads. Only the failed component is restored. The others keep the new code, except that a failed
lobby still stops the runs after it. The job then fails, and its summary lists each restore and the
commit it went back to. If a restore fails too, the summary says the component is down, and it needs
fixing by hand.

A deploy that fails before it changes the server (a build failure, a run the reaper has ended, or a
vhost or unit that needs root) is not restored, since there is nothing to undo. Each deploy script
calls `mark_server_changing` just before its first write to the server, and `run-deploys.sh` passes
it a file to create there (see `scripts/lib/deploy-outcome.sh`).

A restore of one part needs a deploy script with the part flags, which arrived in
[#1546](https://github.com/felixvonsamson/Energetica/pull/1546). A part running an older commit
cannot be restored on its own, and the summary says so.

A run whose replay fails at boot may already have saved some of the replayed ticks. CD only
ships changes that keep the save format, so the previous code can load that save and replay the rest
of the log. One case breaks this: every 216 ticks, a tick saves partway through, before it has done
its work. If replay fails later in that same tick, the save records the tick as done, and the
previous code skips the rest of it ([#1318](https://github.com/felixvonsamson/Energetica/issues/1318)).
Then restore the last good checkpoint and replay the log, as described in
`docs/backend/incident-recovery.md`.

The automatic restore is a stopgap: the next merge deploys the bad code again, fails and restores
again, until a revert or a fix lands on `main`.

A change that boots but plays wrong passes the health check. Someone has to notice it and revert it.
