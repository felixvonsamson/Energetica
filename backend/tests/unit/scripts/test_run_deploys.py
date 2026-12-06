"""
Tests for `scripts/run-deploys.sh`, which runs the deploys in a plan from the planner (issue #1543).

Each test builds a scratch git repository with fake `scripts/deploy-*.sh` scripts. A fake logs the
arguments it was called with, then fails if its component is listed in the `FAIL` environment
variable. The runner is the real script, run from inside the scratch repository.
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
# list if the runner read its deploys from stdin.
_FAKE_DEPLOY = """#!/bin/bash
component="$DEFAULT_COMPONENT"
args=("$@")
for i in "${!args[@]}"; do
    [ "${args[$i]}" = --instance ] && component="${args[$((i + 1))]}"
done
cat > /dev/null
echo "$(basename "$0") $*" >> "$DEPLOY_LOG"
case " $FAIL " in *" $component "*) exit 3 ;; esac
exit 0
"""


def _git(repo: Path, *args: str) -> str:
    result = subprocess.run(["git", *args], cwd=repo, capture_output=True, text=True, check=True)
    return result.stdout.strip()


@pytest.fixture
def repo(tmp_path: Path) -> Path:
    root = tmp_path / "repo"
    (root / "scripts").mkdir(parents=True)
    for name, component in (("deploy-lobby.sh", "lobby"), ("deploy-instance.sh", ""), ("deploy-landing.sh", "landing")):
        script = root / "scripts" / name
        script.write_text(_FAKE_DEPLOY.replace("$DEFAULT_COMPONENT", component))
        script.chmod(0o755)
    _git(root, "init", "-q", "-b", "main")
    _git(root, "config", "user.email", "test@example.com")
    _git(root, "config", "user.name", "Test")
    _git(root, "config", "commit.gpgsign", "false")
    _git(root, "add", "-A")
    _git(root, "commit", "-q", "-m", "fake deploy scripts")
    return root


def _plan(repo: Path, *deploys: tuple[str, str, list[str]], target: str | None = None) -> Path:
    """Write a plan with the given (component, kind, command) deploys, outside the repository."""
    plan = {
        "target": {"ref": "HEAD", "commit": target or _git(repo, "rev-parse", "HEAD")},
        "parts": [
            {
                "component": component,
                "kind": kind,
                "part": "backend",
                "app": None,
                "running": "0" * 40,
                "action": "deploy",
                "reason": "changed",
            }
            for component, kind, _ in deploys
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


def _run(repo: Path, plan: Path, *args: str, fail: str = "") -> tuple[subprocess.CompletedProcess[str], list[str]]:
    log = repo.parent / "deploys.log"
    summary = repo.parent / "summary.md"
    env = {**os.environ, "DEPLOY_LOG": str(log), "FAIL": fail}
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
    assert "| lobby | `scripts/deploy-lobby.sh` | failed (exit 3) |" in summary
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
    assert "| alpha | `scripts/deploy-instance.sh --instance alpha` | failed (exit 3) |" in summary
    assert "| beta | `scripts/deploy-instance.sh --instance beta` | deployed |" in summary


def test_a_dry_run_deploys_nothing_and_lists_the_commands(repo: Path) -> None:
    plan = _plan(repo, _LOBBY, _run_instance("alpha", "--frontend-only"))
    result, calls = _run(repo, plan, "--dry-run")
    assert result.returncode == 0, result.stderr
    assert calls == []
    summary = (repo.parent / "summary.md").read_text()
    assert "| lobby | backend | - | 000000000 | deploy | changed |" in summary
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
