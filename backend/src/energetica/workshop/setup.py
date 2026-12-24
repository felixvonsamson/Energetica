"""The gate for Workshop behaviour: whether an instance is a Workshop Run at all (#992 §11, #993).

Nothing else sets a Run up for its players. There is no player-initiated "join a network" action the way free play has
(``join_network``), and no tile-pick settle flow either (``initialize_player``), because Workshop has one market and no
map. A seat gets its player from :meth:`energetica.workshop.session.WorkshopSession.join`.
"""

from __future__ import annotations

from typing import TYPE_CHECKING

from energetica.identity.instance_config import WorkshopRun

if TYPE_CHECKING:
    from energetica.identity.instance_config import InstanceConfig


class NotAWorkshopRunError(RuntimeError):
    """Raised when Workshop state is opened for an instance whose Run mode is not ``workshop``."""


def workshop_run(config: InstanceConfig) -> WorkshopRun:
    """The Workshop Run that ``config`` describes. Raises :class:`NotAWorkshopRunError` for any other Run mode."""
    if not isinstance(config.run, WorkshopRun):
        raise NotAWorkshopRunError(f"instance {config.name!r} is a {config.run.mode} Run, not a Workshop Run")
    return config.run
