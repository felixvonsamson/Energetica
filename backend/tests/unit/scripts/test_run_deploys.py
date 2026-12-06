"""
Tests for `scripts/run-deploys.sh`, which runs the deploys in a plan from the planner (issues #1543
and #1544).

Each test builds a scratch git repository with fake `scripts/deploy-*.sh` scripts, in three commits:
`old` and `noflags` are commits a part can be restored to, and the last one is the target. A fake
logs the arguments it was called with, then fails if its component is listed in the `FAIL`
environment variable. If the component is also in `CHANGED`, it first creates the file named by
`DEPLOY_SERVER_CHANGED_FILE`, as a real deploy does once it starts writing to the server. The fakes
in the older commits log with a `restore at <commit>:` prefix, and fail if their component is in
`RESTORE_FAIL`. The runner is the real script, run from inside the scratch repository.
"""

from __future__ import annotations

import json
import os
import subprocess
from pathlib import Path

import pytest

_RUNNER = Path(__file__).resolve().parents[4] / "scripts" / "run-deploys.sh"

# Logs its arguments and fails when its component (the --instance value, or the script's own
# component) is in $FAIL. It also reads stdin, as ssh does, which would swallow the rest of the
# list if the runner read its deploys from stdin. __FLAGS__ is replaced with a comment naming the
# part flags, which the runner looks for before it restores one part alone.
_FAKE_DEPLOY = """#!/bin/bash
component="__COMPONENT__"
args=("$@")
for i in "${!args[@]}"; do
    [ "${args[$i]}" = --instance ] && component="${args[$((i + 1))]}"
done
cat > /dev/null
__FLAGS__
echo "__PREFIX__$(basename "$0") $*" >> "$DEPLOY_LOG"
case " __FAILS__ " in
    *" $component "*)
        case " $CHANGED " in
            *" $component "*) [ -z "${DEPLOY_SERVER_CHANGED_FILE:-}" ] || : > "$DEPLOY_SERVER_CHANGED_FILE" ;;
        esac
        exit 3 ;;
esac
exit 0
"""

_SCRIPTS = (("deploy-lobby.sh", "lobby"), ("deploy-instance.sh", ""), ("deploy-landing.sh", "landing"))


def _git(repo: Path, *args: str) -> str:
    result = subprocess.run(["git", *args], cwd=repo, capture_output=True, text=True, check=True)
    return result.stdout.strip()


def _write_fakes(root: Path, *, restore: bool, flags: bool) -> None:
    for name, component in _SCRIPTS:
        script = root / "scripts" / name
        script.write_text(
            _FAKE_DEPLOY.replace("__COMPONENT__", component)
            .replace("__FLAGS__", "# takes --backend-only and --frontend-only" if flags else "")
            .replace("__PREFIX__", "restore at $(git rev-parse --short HEAD): " if restore else "")
            .replace("__FAILS__", "$RESTORE_FAIL" if restore else "$FAIL")
        )
        script.chmod(0o755)


@pytest.fixture
def repo(tmp_path: Path) -> Path:
    root = tmp_path / "repo"
    (root / "scripts").mkdir(parents=True)
    # A restore that ships a frontend installs the old commit's dependencies unless node_modules is
    # already there. Committing an empty one skips the install.
    (root / "frontend" / "node_modules").mkdir(parents=True)
    (root / "frontend" / "node_modules" / ".keep").touch()
    _git(root, "init", "-q", "-b", "main")
    _git(root, "config", "user.email", "test@example.com")
    _git(root, "config", "user.name", "Test")
    _git(root, "config", "commit.gpgsign", "false")
    _git(root, "config", "core.abbrev", "9")
    for message, restore, flags in (("old", True, True), ("noflags", True, False), ("target", False, True)):
        _write_fakes(root, restore=restore, flags=flags)
        _git(root, "add", "-A")
        _git(root, "commit", "-q", "--allow-empty", "-m", message)
    return root


def _commit(repo: Path, message: str) -> str:
    """The commit made with <message> in the fixture."""
    return _git(repo, "log", "--format=%H", f"--grep=^{message}$")


Part = tuple[str, str]  # (part, running commit)


def _plan(
    repo: Path,
    *deploys: tuple[str, str, list[str]],
    target: str | None = None,
    parts: dict[str, list[Part]] | None = None,
) -> Path:
    """
    Write a plan with the given (component, kind, command) deploys, outside the repository.

    Each component deploys its backend, running the `old` commit, unless `parts` names its parts.
    """
    old = _commit(repo, "old")
    plan = {
        "target": {"ref": "HEAD", "commit": target or _git(repo, "rev-parse", "HEAD")},
        "parts": [
            {
                "component": component,
                "kind": kind,
                "part": part,
                "app": None,
                "running": running,
                "action": "deploy",
                "reason": "changed",
            }
            for component, kind, _ in deploys
            for part, running in (parts or {}).get(component, [("backend", old)])
        ],
        "deploys": [{"component": c, "kind": k, "command": command} for c, k, command in deploys],
    }
    path = repo.parent / "plan.json"
    path.write_text(json.dumps(plan))
    return path


_LOBBY = ("lobby", "lobby", ["scripts/deploy-lobby.sh"])
_LANDING = ("landing", "landing", ["scripts/deploy-landing.sh"])


def _run_instance(slug: str, *flags: str) -> tuple[str, str, list[str]]:
    return (slug, "run", ["scripts/deploy-instance.sh", "--instance", slug, *flags])


def _run(
    repo: Path, plan: Path, *args: str, fail: str = "", changed: str = "", restore_fail: str = ""
) -> tuple[subprocess.CompletedProcess[str], list[str]]:
    log = repo.parent / "deploys.log"
    summary = repo.parent / "summary.md"
    env = {
        **os.environ,
        "DEPLOY_LOG": str(log),
        "FAIL": fail,
        "CHANGED": changed,
        "RESTORE_FAIL": restore_fail,
        "TMPDIR": str(repo.parent),
    }
    env.pop("GITHUB_ACTIONS", None)
    command = [str(_RUNNER), "--plan", str(plan), "--server", "host", "--domain", "example.org"]
    result = subprocess.run(
        [*command, "--summary", str(summary), *args],
        cwd=repo,
        env=env,
        capture_output=True,
        text=True,
    )
    calls = log.read_text().splitlines() if log.exists() else []
    return result, calls


def test_runs_every_deploy_in_order_with_server_domain_and_yes(repo: Path) -> None:
    plan = _plan(repo, _LOBBY, _run_instance("alpha", "--backend-only"), _run_instance("beta"), _LANDING)
    result, calls = _run(repo, plan)
    assert result.returncode == 0, result.stderr
    assert calls == [
        "deploy-lobby.sh --server host --domain example.org --yes",
        "deploy-instance.sh --instance alpha --backend-only --server host --domain example.org --yes",
        "deploy-instance.sh --instance beta --server host --domain example.org --yes",
        "deploy-landing.sh --server host --domain example.org --yes",
    ]


def test_a_failed_lobby_stops_everything_after_it(repo: Path) -> None:
    plan = _plan(repo, _LOBBY, _run_instance("alpha"), _LANDING)
    result, calls = _run(repo, plan, fail="lobby")
    assert result.returncode == 1
    assert calls == ["deploy-lobby.sh --server host --domain example.org --yes"]
    summary = (repo.parent / "summary.md").read_text()
    assert "| lobby | `scripts/deploy-lobby.sh` | failed (exit 3) before changing the server |" in summary
    assert "| alpha | `scripts/deploy-instance.sh --instance alpha` | not run: the lobby's deploy failed |" in summary


def test_a_failed_run_does_not_stop_the_others(repo: Path) -> None:
    plan = _plan(repo, _LOBBY, _run_instance("alpha"), _run_instance("beta"), _LANDING)
    result, calls = _run(repo, plan, fail="alpha")
    assert result.returncode == 1
    assert [call.split(" --server")[0] for call in calls] == [
        "deploy-lobby.sh",
        "deploy-instance.sh --instance alpha",
        "deploy-instance.sh --instance beta",
        "deploy-landing.sh",
    ]
    summary = (repo.parent / "summary.md").read_text()
    alpha = "| alpha | `scripts/deploy-instance.sh --instance alpha` | failed (exit 3) before changing the server |"
    assert alpha in summary
    assert "| beta | `scripts/deploy-instance.sh --instance beta` | deployed |" in summary
    assert "## Restores" not in summary


def test_a_dry_run_deploys_nothing_and_lists_the_commands(repo: Path) -> None:
    plan = _plan(repo, _LOBBY, _run_instance("alpha", "--frontend-only"))
    result, calls = _run(repo, plan, "--dry-run")
    assert result.returncode == 0, result.stderr
    assert calls == []
    summary = (repo.parent / "summary.md").read_text()
    assert f"| lobby | backend | - | {_commit(repo, 'old')[:9]} | deploy | changed |" in summary
    assert "- `scripts/deploy-instance.sh --instance alpha --frontend-only`" in summary


def test_an_empty_plan_succeeds_and_says_so(repo: Path) -> None:
    result, calls = _run(repo, _plan(repo))
    assert result.returncode == 0, result.stderr
    assert calls == []
    assert "Nothing to deploy." in (repo.parent / "summary.md").read_text()


def test_refuses_when_head_is_not_the_target(repo: Path) -> None:
    plan = _plan(repo, _LOBBY, target="1" * 40)
    result, calls = _run(repo, plan)
    assert result.returncode == 1
    assert "not the plan's target" in result.stderr
    assert calls == []


def test_does_not_deploy_from_a_dirty_checkout(repo: Path) -> None:
    (repo / "left-behind.txt").write_text("x")
    plan = _plan(repo, _LOBBY, _run_instance("alpha"))
    result, calls = _run(repo, plan)
    assert result.returncode == 1
    assert calls == []
    summary = (repo.parent / "summary.md").read_text()
    assert "failed: the checkout has uncommitted changes" in summary


def _short(repo: Path, message: str) -> str:
    return _commit(repo, message)[:9]


def _restore_worktrees(repo: Path) -> list[str]:
    return [line for line in _git(repo, "worktree", "list").splitlines() if "energetica-restore" in line]


def test_a_failure_after_changing_the_server_restores_the_shipped_part(repo: Path) -> None:
    plan = _plan(repo, _run_instance("alpha", "--backend-only"), _run_instance("beta"))
    result, calls = _run(repo, plan, fail="alpha", changed="alpha")
    assert result.returncode == 1
    old = _short(repo, "old")
    assert [call.split(" --server")[0] for call in calls] == [
        "deploy-instance.sh --instance alpha --backend-only",
        f"restore at {old}: deploy-instance.sh --instance alpha --backend-only",
        "deploy-instance.sh --instance beta",
    ]
    summary = (repo.parent / "summary.md").read_text()
    alpha = "| alpha | `scripts/deploy-instance.sh --instance alpha --backend-only` | failed (exit 3), restored |"
    assert alpha in summary
    assert f"| alpha | backend | `{old}` | restored |" in summary
    assert _restore_worktrees(repo) == []


def test_both_parts_on_one_commit_are_restored_in_one_deploy(repo: Path) -> None:
    old = _commit(repo, "old")
    plan = _plan(repo, _run_instance("alpha"), parts={"alpha": [("backend", old), ("frontend", old)]})
    _, calls = _run(repo, plan, fail="alpha", changed="alpha")
    assert [call.split(" --server")[0] for call in calls] == [
        "deploy-instance.sh --instance alpha",
        f"restore at {old[:9]}: deploy-instance.sh --instance alpha",
    ]
    assert f"| alpha | backend and frontend | `{old[:9]}` | restored |" in (repo.parent / "summary.md").read_text()


def test_parts_on_different_commits_are_restored_frontend_first(repo: Path) -> None:
    old, noflags = _commit(repo, "old"), _commit(repo, "noflags")
    plan = _plan(repo, _run_instance("alpha"), parts={"alpha": [("backend", old), ("frontend", noflags)]})
    _, calls = _run(repo, plan, fail="alpha", changed="alpha")
    assert [call.split(" --server")[0] for call in calls] == [
        "deploy-instance.sh --instance alpha",
        f"restore at {old[:9]}: deploy-instance.sh --instance alpha --backend-only",
    ]
    summary = (repo.parent / "summary.md").read_text()
    # The frontend went first. Its commit predates the part flags, so it could not go back alone.
    frontend_row = (
        f"| alpha | frontend | `{noflags[:9]}` | **restore failed "
        f"(scripts/deploy-instance.sh at {noflags[:9]} has no --frontend-only): alpha is down** |"
    )
    backend_row = f"| alpha | backend | `{old[:9]}` | restored |"
    assert frontend_row in summary
    assert backend_row in summary
    assert summary.index(frontend_row) < summary.index(backend_row)


def test_a_failed_restore_says_the_component_is_down(repo: Path) -> None:
    plan = _plan(repo, _run_instance("alpha", "--backend-only"))
    result, _ = _run(repo, plan, fail="alpha", changed="alpha", restore_fail="alpha")
    assert result.returncode == 1
    summary = (repo.parent / "summary.md").read_text()
    assert "failed (exit 3), **restore failed: alpha is down** |" in summary
    assert f"`{_short(repo, 'old')}` | **restore failed (the deploy at" in summary


def test_a_restored_lobby_still_stops_the_runs(repo: Path) -> None:
    plan = _plan(repo, _LOBBY, _run_instance("alpha"), _LANDING)
    result, calls = _run(repo, plan, fail="lobby", changed="lobby")
    assert result.returncode == 1
    assert [call.split(" --server")[0] for call in calls] == [
        "deploy-lobby.sh",
        f"restore at {_short(repo, 'old')}: deploy-lobby.sh --backend-only",
    ]
    summary = (repo.parent / "summary.md").read_text()
    assert "| lobby | `scripts/deploy-lobby.sh` | failed (exit 3), restored |" in summary
    assert "| alpha | `scripts/deploy-instance.sh --instance alpha` | not run: the lobby's deploy failed |" in summary


def test_the_landing_is_restored_without_a_part_flag(repo: Path) -> None:
    old = _commit(repo, "old")
    plan = _plan(repo, _LANDING, parts={"landing": [("frontend", old)]})
    _, calls = _run(repo, plan, fail="landing", changed="landing")
    assert [call.split(" --server")[0] for call in calls] == [
        "deploy-landing.sh",
        f"restore at {old[:9]}: deploy-landing.sh",
    ]
