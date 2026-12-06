"""
Tests for `scripts/lib/run-units.sh`, which lists the runs on a server and tells a live run from one
the reaper has ended (issue #1549).

The deploy scripts and the version report all send the same shell to the server. These tests run
that shell locally with a fake `systemctl` first on the PATH. The fake answers from a scratch
directory: one file per unit, plus a marker for each unit that is active and each that is enabled.
"""

from __future__ import annotations

import re
import subprocess
from pathlib import Path

import pytest

_SCRIPTS = Path(__file__).resolve().parents[4] / "scripts"
_LIB = _SCRIPTS / "lib" / "run-units.sh"

# Answers the four queries run-units.sh makes, from $FAKE_SYSTEMD:
#   units/<unit>    the unit file exists
#   active/<unit>   the unit is active
#   enabled/<unit>  the unit is enabled
_FAKE_SYSTEMCTL = r"""#!/bin/bash
root="$FAKE_SYSTEMD"
case "$1" in
    list-unit-files)
        pattern="${@: -1}"
        for path in "$root"/units/*; do
            [ -e "$path" ] || continue
            unit="$(basename "$path")"
            # shellcheck disable=SC2053  # the pattern is a glob on purpose
            [[ "$unit" == $pattern ]] && echo "$unit enabled enabled"
        done ;;
    is-active)
        unit="${@: -1}"; [ -e "$root/active/${unit%.service}.service" ] ;;
    is-enabled)
        unit="${@: -1}"; [ -e "$root/enabled/${unit%.service}.service" ] ;;
    *) exit 1 ;;
esac
"""


@pytest.fixture
def systemd(tmp_path: Path) -> Path:
    for sub in ("bin", "units", "active", "enabled"):
        (tmp_path / sub).mkdir()
    fake = tmp_path / "bin" / "systemctl"
    fake.write_text(_FAKE_SYSTEMCTL)
    fake.chmod(0o755)
    return tmp_path


def _unit(systemd: Path, name: str, *, active: bool, enabled: bool) -> None:
    unit = f"energetica-{name}.service"
    (systemd / "units" / unit).touch()
    if active:
        (systemd / "active" / unit).touch()
    if enabled:
        (systemd / "enabled" / unit).touch()


def _remote(systemd: Path, commands: str) -> str:
    """Run the shell run-units.sh sends to the server, followed by `commands`."""
    script = f'source "{_LIB}"\neval "$RUN_UNITS_REMOTE"\n{commands}'
    result = subprocess.run(
        ["bash", "-c", script],
        capture_output=True,
        text=True,
        check=True,
        env={"PATH": f"{systemd / 'bin'}:/usr/bin:/bin", "FAKE_SYSTEMD": str(systemd)},
    )
    return result.stdout


def test_lists_runs_and_skips_the_server_wide_units(systemd: Path) -> None:
    _unit(systemd, "autumn-2025", active=True, enabled=True)
    _unit(systemd, "volta", active=False, enabled=False)
    for name in ("lobby", "lobby-service", "reaper"):
        _unit(systemd, name, active=True, enabled=True)

    assert sorted(_remote(systemd, "run_slugs").split()) == ["autumn-2025", "volta"]


@pytest.mark.parametrize(
    ("active", "enabled", "state"),
    [
        (True, True, "live"),
        # Stopped but enabled: it should be up, so it is down, not ended.
        (False, True, "live"),
        # Running though disabled: still serving players.
        (True, False, "live"),
        # What the reaper leaves behind.
        (False, False, "ended"),
    ],
)
def test_a_run_has_ended_only_when_stopped_and_disabled(
    systemd: Path, *, active: bool, enabled: bool, state: str
) -> None:
    _unit(systemd, "volta", active=active, enabled=enabled)
    assert _remote(systemd, "run_state volta").strip() == state


def test_a_run_with_no_unit_is_missing_not_ended(systemd: Path) -> None:
    assert _remote(systemd, "run_state nowhere").strip() == "missing"


def test_the_reaper_uses_the_same_test() -> None:
    """The reaper runs as root from /usr/local/sbin and does not source the lib, so check its text."""
    reaper = (_SCRIPTS / "infra" / "reap-instances.sh").read_text()
    lib = _LIB.read_text()
    shape = r'! systemctl is-active --quiet "[^"]+" && ! systemctl is-enabled --quiet "[^"]+" 2>/dev/null'
    assert re.search(shape, reaper), "reap-instances.sh no longer skips a run with this test"
    assert re.search(shape, lib), "run-units.sh no longer decides 'ended' with this test"


@pytest.mark.parametrize("script", ["list-instances.sh", "deployed-versions.sh", "deploy-instance.sh"])
def test_the_scripts_use_the_shared_lib(script: str) -> None:
    text = (_SCRIPTS / script).read_text()
    assert "lib/run-units.sh" in text
    assert "systemctl list-unit-files" not in text, f"{script} lists units itself instead of using the lib"
