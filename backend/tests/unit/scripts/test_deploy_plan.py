"""
Tests for the deploy planner: `scripts/lib/deploy-plan.sh`, which decides one part, and
`scripts/plan-deploys.sh`, which reads every part's stamp and prints the plan (issue #1542).

Each test builds a small git history in a scratch directory, with the same top-level layout as this
repo, and runs the scripts inside it. The end-to-end tests also put fake `ssh`, `curl` and
`systemctl` first on the PATH: `ssh` runs the remote shell locally, `systemctl` answers from a
scratch directory as in test_run_units.py, and `curl` serves files named after the URL.
"""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

import pytest

_SCRIPTS = Path(__file__).resolve().parents[4] / "scripts"
_LIB = _SCRIPTS / "lib" / "deploy-plan.sh"
_PLANNER = _SCRIPTS / "plan-deploys.sh"


def _git(repo: Path, *args: str) -> str:
    result = subprocess.run(["git", *args], cwd=repo, capture_output=True, text=True, check=True)
    return result.stdout.strip()


class History:
    """A scratch repository with a commit helper that returns the new commit's id."""

    def __init__(self, root: Path) -> None:
        self.root = root
        root.mkdir()
        _git(root, "init", "-q", "-b", "main")
        _git(root, "config", "user.email", "test@example.com")
        _git(root, "config", "user.name", "Test")
        _git(root, "config", "commit.gpgsign", "false")

    def commit(self, *paths: str) -> str:
        """Touch each path (adding a line, so it changes) and commit."""
        for rel in paths:
            path = self.root / rel
            path.parent.mkdir(parents=True, exist_ok=True)
            with path.open("a") as f:
                f.write("x\n")
        _git(self.root, "add", "-A")
        _git(self.root, "commit", "-q", "-m", f"change {' '.join(paths)}")
        return _git(self.root, "rev-parse", "HEAD")


@pytest.fixture
def history(tmp_path: Path) -> History:
    repo = History(tmp_path / "repo")
    repo.commit(
        "backend/pyproject.toml",
        "backend/tests/test_x.py",
        "frontend/bun.lock",
        "frontend/packages/ui/a.ts",
        *(f"frontend/apps/{app}/a.ts" for app in ("freeplay", "workshop", "lobby", "landing")),
    )
    return repo


def _decide(repo: History, running: str, target: str, part: str, app: str = "", dirty: str = "false") -> str:
    script = f'source "{_LIB}"\ndecide_part "$@"'
    result = subprocess.run(
        ["bash", "-c", script, "decide", running, dirty, target, part, app],
        cwd=repo.root,
        capture_output=True,
        text=True,
        check=True,
    )
    return result.stdout.strip()


# --- the forward rule ------------------------------------------------------------------------------


def test_a_part_behind_the_target_with_changed_inputs_deploys(history: History) -> None:
    running = _git(history.root, "rev-parse", "HEAD")
    target = history.commit("backend/src/energetica/a.py")
    assert _decide(history, running, target, "backend") == "deploy changed"


def test_a_part_running_a_branch_commit_is_not_moved(history: History) -> None:
    base = _git(history.root, "rev-parse", "HEAD")
    _git(history.root, "switch", "-q", "-c", "unsafe-change")
    branch = history.commit("backend/src/energetica/migrated.py")
    _git(history.root, "switch", "-q", "main")
    target = history.commit("backend/src/energetica/other.py")
    assert _git(history.root, "merge-base", branch, target) == base
    assert _decide(history, branch, target, "backend") == "skip not-forward"


def test_a_part_ahead_of_the_target_is_not_moved_back(history: History) -> None:
    target = _git(history.root, "rev-parse", "HEAD")
    ahead = history.commit("backend/src/energetica/a.py")
    assert _decide(history, ahead, target, "backend") == "skip not-forward"


def test_a_commit_missing_from_the_history_is_not_forward(history: History) -> None:
    target = _git(history.root, "rev-parse", "HEAD")
    assert _decide(history, "0123456789abcdef0123456789abcdef01234567", target, "backend") == "skip not-forward"


def test_a_part_already_on_the_target_is_unchanged(history: History) -> None:
    target = _git(history.root, "rev-parse", "HEAD")
    assert _decide(history, target, target, "backend") == "skip unchanged"


def test_a_dirty_stamp_is_left_alone(history: History) -> None:
    running = _git(history.root, "rev-parse", "HEAD")
    target = history.commit("backend/src/energetica/a.py")
    assert _decide(history, running, target, "backend", dirty="true") == "skip dirty"


def test_no_commit_means_no_stamp(history: History) -> None:
    target = _git(history.root, "rev-parse", "HEAD")
    assert _decide(history, "", target, "backend") == "skip no-stamp"


# --- the unchanged rule and the path lists ---------------------------------------------------------


def test_backend_tests_alone_do_not_redeploy_the_backend(history: History) -> None:
    running = _git(history.root, "rev-parse", "HEAD")
    target = history.commit("backend/tests/test_x.py", "frontend/apps/freeplay/a.ts")
    assert _decide(history, running, target, "backend") == "skip unchanged"


def test_backend_project_file_redeploys_the_backend(history: History) -> None:
    running = _git(history.root, "rev-parse", "HEAD")
    target = history.commit("backend/pyproject.toml")
    assert _decide(history, running, target, "backend") == "deploy changed"


@pytest.mark.parametrize(
    ("changed", "kind", "expected"),
    [
        # A backend deploy copies its own scripts directory, and only that one.
        ("scripts/lobby/run.py", "lobby", "deploy changed"),
        ("scripts/lobby/run.py", "run", "skip unchanged"),
        ("scripts/instance/shift_start_date.py", "run", "deploy changed"),
        ("scripts/instance/shift_start_date.py", "lobby", "skip unchanged"),
        # The deploy scripts themselves run on the deploy machine and ship nothing.
        ("scripts/deploy-instance.sh", "run", "skip unchanged"),
        # With no kind, both directories count.
        ("scripts/instance/shift_start_date.py", "", "deploy changed"),
    ],
)
def test_backend_scripts_directories(history: History, changed: str, kind: str, expected: str) -> None:
    running = _git(history.root, "rev-parse", "HEAD")
    target = history.commit(changed)
    assert _decide(history, running, target, "backend", kind) == expected


@pytest.mark.parametrize(
    ("changed", "app", "expected"),
    [
        # An app's own directory changes only that app.
        ("frontend/apps/freeplay/a.ts", "freeplay", "deploy changed"),
        ("frontend/apps/lobby/a.ts", "freeplay", "skip unchanged"),
        ("frontend/apps/workshop/a.ts", "lobby", "skip unchanged"),
        ("frontend/apps/landing/a.ts", "landing", "deploy changed"),
        # Shared packages and the workspace-wide files change every app.
        ("frontend/packages/ui/a.ts", "lobby", "deploy changed"),
        ("frontend/bun.lock", "landing", "deploy changed"),
        ("frontend/vite.shared.ts", "workshop", "deploy changed"),
        # A backend change leaves every bundle alone.
        ("backend/src/energetica/a.py", "freeplay", "skip unchanged"),
        # A bundle whose stamp names no app could be either run app.
        ("frontend/apps/workshop/a.ts", "", "deploy changed"),
        ("frontend/apps/freeplay/a.ts", "", "deploy changed"),
        ("frontend/apps/lobby/a.ts", "", "skip unchanged"),
    ],
)
def test_frontend_inputs(history: History, changed: str, app: str, expected: str) -> None:
    running = _git(history.root, "rev-parse", "HEAD")
    target = history.commit(changed)
    assert _decide(history, running, target, "frontend", app) == expected


# --- the whole planner -----------------------------------------------------------------------------

_FAKE_SSH = """#!/bin/bash
# Run the remote shell (the last argument) here instead of on a server.
exec bash -c "${@: -1}"
"""

# Serve $FAKE_WEB/<url with every / and : replaced by _>, or fail as curl -f does.
_FAKE_CURL = """#!/bin/bash
url="${@: -1}"
file="$FAKE_WEB/$(printf '%s' "$url" | tr '/:' '__')"
[ -f "$file" ] || exit 22
cat "$file"
"""

_FAKE_SYSTEMCTL = r"""#!/bin/bash
root="$FAKE_SYSTEMD"
case "$1" in
    list-unit-files)
        pattern="${@: -1}"
        for path in "$root"/units/*; do
            [ -e "$path" ] || continue
            unit="$(basename "$path")"
            [[ "$unit" == $pattern ]] && echo "$unit enabled enabled"
        done ;;
    is-active)
        unit="${@: -1}"; [ -e "$root/active/${unit%.service}.service" ] ;;
    is-enabled)
        unit="${@: -1}"; [ -e "$root/enabled/${unit%.service}.service" ] ;;
    *) exit 1 ;;
esac
"""


class Server:
    """Fake server state: run units, and what each URL answers."""

    def __init__(self, root: Path) -> None:
        self.root = root
        for sub in ("bin", "web", "units", "active", "enabled"):
            (root / sub).mkdir(parents=True)
        for name, body in (("ssh", _FAKE_SSH), ("curl", _FAKE_CURL), ("systemctl", _FAKE_SYSTEMCTL)):
            (root / "bin" / name).write_text(body)
            (root / "bin" / name).chmod(0o755)

    def run(self, slug: str, *, live: bool = True) -> None:
        unit = f"energetica-{slug}.service"
        (self.root / "units" / unit).touch()
        if live:
            (self.root / "active" / unit).touch()
            (self.root / "enabled" / unit).touch()

    def serve(self, url: str, body: object) -> None:
        (self.root / "web" / url.replace("/", "_").replace(":", "_")).write_text(json.dumps(body))

    def healthz(self, host: str, backend: str | None, frontend: str | None, app: str | None = None) -> None:
        def stamp(commit: str | None, **extra: object) -> dict | None:
            return None if commit is None else {"commit": commit, "commit_short": commit[:9], "dirty": False, **extra}

        self.serve(
            f"https://{host}/healthz",
            {"status": "ok", "version": {"backend": stamp(backend), "frontend": stamp(frontend, app=app)}},
        )


@pytest.fixture
def server(tmp_path: Path) -> Server:
    return Server(tmp_path / "server")


def _plan(history: History, server: Server, *extra: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["bash", str(_PLANNER), "--server", "example", "--domain", "example.org", "--target", "main", *extra],
        cwd=history.root,
        capture_output=True,
        text=True,
        env={
            "PATH": f"{server.root / 'bin'}:/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin",
            "FAKE_WEB": str(server.root / "web"),
            "FAKE_SYSTEMD": str(server.root),
        },
    )


def _plan_json(history: History, server: Server) -> dict:
    result = _plan(history, server, "--json")
    assert result.returncode == 0, result.stderr
    return json.loads(result.stdout)


def _decisions(plan: dict) -> dict[tuple[str, str], str]:
    return {(p["component"], p["part"]): f"{p['action']} {p['reason']}" for p in plan["parts"]}


def test_plans_every_part_and_orders_the_deploys(history: History, server: Server) -> None:
    old = _git(history.root, "rev-parse", "HEAD")
    _git(history.root, "switch", "-q", "-c", "pinned")
    pinned = history.commit("backend/src/energetica/pin.py")
    _git(history.root, "switch", "-q", "main")
    target = history.commit("backend/src/energetica/a.py", "frontend/apps/freeplay/a.ts")

    server.healthz("lobby.example.org", old, old, app="lobby")
    server.run("zeta")
    server.healthz("zeta.example.org", old, old, app="freeplay")
    server.run("alpha")
    server.healthz("alpha.example.org", old, old, app="workshop")
    server.run("pinned-run")
    server.healthz("pinned-run.example.org", pinned, pinned, app="freeplay")
    server.run("volta", live=False)
    server.run("down")  # live, but its /healthz does not answer
    server.serve("https://example.org/build-info.json", {"app": "landing", "commit": old, "dirty": False})

    plan = _plan_json(history, server)

    assert plan["target"] == {"ref": "main", "commit": target}
    assert _decisions(plan) == {
        ("lobby", "backend"): "deploy changed",
        ("lobby", "frontend"): "skip unchanged",
        ("alpha", "backend"): "deploy changed",
        ("alpha", "frontend"): "skip unchanged",
        ("down", "backend"): "skip unreachable",
        ("down", "frontend"): "skip unreachable",
        ("pinned-run", "backend"): "skip not-forward",
        ("pinned-run", "frontend"): "skip not-forward",
        ("volta", "backend"): "skip ended",
        ("volta", "frontend"): "skip ended",
        ("zeta", "backend"): "deploy changed",
        ("zeta", "frontend"): "deploy changed",
        ("landing", "frontend"): "skip unchanged",
    }
    assert [d["command"] for d in plan["deploys"]] == [
        ["scripts/deploy-lobby.sh", "--backend-only"],
        ["scripts/deploy-instance.sh", "--instance", "alpha", "--backend-only"],
        ["scripts/deploy-instance.sh", "--instance", "zeta"],
    ]


def test_a_frontend_only_change_ships_only_bundles(history: History, server: Server) -> None:
    old = _git(history.root, "rev-parse", "HEAD")
    history.commit("frontend/packages/ui/a.ts")
    server.healthz("lobby.example.org", old, old, app="lobby")
    server.run("zeta")
    server.healthz("zeta.example.org", old, old, app="freeplay")
    server.serve("https://example.org/build-info.json", {"app": "landing", "commit": old, "dirty": False})

    plan = _plan_json(history, server)

    assert [d["command"] for d in plan["deploys"]] == [
        ["scripts/deploy-lobby.sh", "--frontend-only"],
        ["scripts/deploy-instance.sh", "--instance", "zeta", "--frontend-only"],
        ["scripts/deploy-landing.sh"],
    ]


def test_a_missing_frontend_stamp_is_not_deployed_over(history: History, server: Server) -> None:
    old = _git(history.root, "rev-parse", "HEAD")
    history.commit("frontend/packages/ui/a.ts")
    server.healthz("lobby.example.org", old, None)
    # The apex answers a missing build-info.json with the landing's index.html.
    (server.root / "web" / "https___example.org_build-info.json").write_text("<!doctype html>")

    decisions = _decisions(_plan_json(history, server))

    assert decisions[("lobby", "frontend")] == "skip no-stamp"
    assert decisions[("landing", "frontend")] == "skip no-stamp"


def test_the_readable_plan_lists_parts_and_commands(history: History, server: Server) -> None:
    old = _git(history.root, "rev-parse", "HEAD")
    history.commit("backend/src/energetica/a.py")
    server.healthz("lobby.example.org", old, old, app="lobby")

    result = _plan(history, server)

    assert result.returncode == 0, result.stderr
    assert "lobby" in result.stdout and "deploy" in result.stdout
    assert "scripts/deploy-lobby.sh --backend-only" in result.stdout


def test_refuses_a_shallow_clone(tmp_path: Path, history: History, server: Server) -> None:
    history.commit("backend/a.py")
    shallow = tmp_path / "shallow"
    subprocess.run(
        ["git", "clone", "-q", "--depth", "1", f"file://{history.root}", str(shallow)], check=True, capture_output=True
    )
    result = subprocess.run(
        ["bash", str(_PLANNER), "--server", "example", "--domain", "example.org", "--target", "HEAD"],
        cwd=shallow,
        capture_output=True,
        text=True,
        env={"PATH": f"{server.root / 'bin'}:/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin"},
    )
    assert result.returncode != 0
    assert "shallow" in result.stderr


def test_stops_when_the_runs_cannot_be_listed(history: History, server: Server) -> None:
    (server.root / "bin" / "ssh").write_text("#!/bin/bash\nexit 255\n")

    result = _plan(history, server)

    assert result.returncode != 0
    assert "Could not list the runs" in result.stderr


def test_stops_when_systemd_cannot_list_the_units(history: History, server: Server) -> None:
    # ssh connects, but systemctl fails: that must not read as a server with no runs.
    (server.root / "bin" / "systemctl").write_text("#!/bin/bash\nexit 1\n")

    result = _plan(history, server)

    assert result.returncode != 0
    assert "Could not list the runs" in result.stderr


def test_a_server_with_no_runs_still_plans(history: History, server: Server) -> None:
    old = _git(history.root, "rev-parse", "HEAD")
    history.commit("scripts/lobby/run.py")
    server.healthz("lobby.example.org", old, old, app="lobby")

    plan = _plan_json(history, server)

    assert [d["command"] for d in plan["deploys"]] == [["scripts/deploy-lobby.sh", "--backend-only"]]
