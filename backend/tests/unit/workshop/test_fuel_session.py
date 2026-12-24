"""Unit tests for buying fuel in a Workshop session (#1009): the procurement lever, each season's prices, the
quantities a player orders in the price-setting window, and what settling a Trading period charges for fuel.
"""

from __future__ import annotations

import math

import pytest

from energetica.workshop.facilities import FacilityId, Fuel
from energetica.workshop.fleet import OwnedFacility
from energetica.workshop.fuel import CATALOG_FUEL_PRICES, STOCKPILE_SEASONS, FuelPurchase, season_need
from energetica.workshop.round_plan import LeverChanges, PlannedEvent, RoundLevers
from energetica.workshop.session import (
    FuelNotBurnedError,
    FuelNotManualError,
    InvalidFuelQuantityError,
    PriceSettingClosedError,
    TradingPeriod,
    WorkshopSession,
)

from ..._workshop_harness import SessionHarness

# These tests play several Rounds with a small fleet, so grown demand would black them out (#1226).
pytestmark = pytest.mark.usefixtures("no_demand_growth")

GAS = FacilityId.GAS_BURNER
COAL = FacilityId.COAL_BURNER

# Price shocks the facilitator picks (#1012): gas ×1.5, and coal ×0.85.
# Planned for Round 2's summer: Round 1 holds no events.
GAS_SHOCK = PlannedEvent(event="geo.gas_pipeline_disruption", severity="base", season="summer")
COAL_SHOCK = PlannedEvent(event="geo.conflict_resolution", severity="base", fuel=Fuel.COAL, season="summer")


# Enough to meet the demand block's must-serve tier on its own, so that no Trading period ends in a blackout.
_FLEET = (GAS,) * 6


def _trading(
    harness: SessionHarness, *, manual: bool = True, facilities: tuple[FacilityId, ...] = _FLEET
) -> WorkshopSession:
    """A session in Round 1's spring price-setting window, with Alice (account 1) owning ``facilities``."""
    session = harness.open()
    harness.enter(session, "alice", cash=10_000_000_000.0)
    session.set_levers(1, LeverChanges(fuel_procurement="manual" if manual else "automatic"))
    session.advance()
    for facility in facilities:
        session.select(1, facility)
    session.advance()  # closes the Investment phase
    session.advance()  # into spring
    assert session.checkpoint == TradingPeriod(round=1, season="spring")
    return session


def _need(session: WorkshopSession, fuel: Fuel = Fuel.GAS) -> float:
    return season_need(fuel, SessionHarness.player(session, 1).owned_facilities, current_round=1)


def _buy_a_season(session: WorkshopSession) -> None:
    """Have Alice order a full season of gas, so the default (half a season) does not run out and end the Round
    early in a blackout. Later windows repeat the order.
    """
    session.set_fuel_order(1, Fuel.GAS, _need(session))


def _first_default(kg: float) -> float:
    """``kg`` rounded up to whole tonnes, as a default order of coal or gas is."""
    return math.ceil(kg / 1_000) * 1_000.0


# --- the lever and the prices -----------------------------------------------------------------------


def test_fuel_procurement_is_automatic_unless_the_facilitator_turns_on_manual() -> None:
    assert RoundLevers().fuel_procurement == "automatic"


def test_no_fuel_has_a_price_before_the_first_trading_period(harness: SessionHarness) -> None:
    session = harness.open()
    session.advance()

    assert session.fuel_prices == {}


def test_every_fuel_gets_a_new_price_each_trading_period(harness: SessionHarness) -> None:
    session = _trading(harness)
    _buy_a_season(session)
    spring = dict(session.fuel_prices)

    harness.close_and_settle(session)
    session.advance()

    assert set(spring) == set(Fuel)
    assert session.fuel_prices[Fuel.GAS].previous_price == spring[Fuel.GAS].price
    assert session.fuel_prices[Fuel.GAS].price != spring[Fuel.GAS].price


def test_a_planned_shock_lands_at_its_trading_period_only(harness: SessionHarness) -> None:
    session = _trading(harness)
    _buy_a_season(session)
    session.plan_event(2, GAS_SHOCK)

    harness.advance_to(session, TradingPeriod(round=2, season="spring"))

    assert not session.fuel_prices[Fuel.GAS].shocked
    harness.close_and_settle(session)
    session.advance()
    assert session.fuel_prices[Fuel.GAS].shocked
    assert session.fuel_prices[Fuel.GAS].shock == 2.0
    assert not session.fuel_prices[Fuel.COAL].shocked
    harness.close_and_settle(session)
    session.advance()
    assert not session.fuel_prices[Fuel.GAS].shocked
    assert session.fuel_prices[Fuel.GAS].shock == pytest.approx(1.5)


# --- ordering -----------------------------------------------------------------------------------


def test_the_first_window_orders_a_season_at_full_output(harness: SessionHarness) -> None:
    session = _trading(harness, facilities=(GAS, GAS))

    assert harness.player(session, 1).fuel_order == {Fuel.GAS: _first_default(_need(session))}


def test_automatic_procurement_orders_nothing(harness: SessionHarness) -> None:
    session = _trading(harness, manual=False)

    assert harness.player(session, 1).fuel_order == {}


def test_a_player_orders_only_the_fuels_their_facilities_burn(harness: SessionHarness) -> None:
    session = _trading(harness, facilities=(GAS, FacilityId.SMALL_WATER_DAM))

    assert set(harness.player(session, 1).fuel_order) == {Fuel.GAS}
    with pytest.raises(FuelNotBurnedError):
        session.set_fuel_order(1, Fuel.COAL, 100.0)


def test_a_player_changes_their_order_during_the_window(harness: SessionHarness) -> None:
    session = _trading(harness)

    assert session.set_fuel_order(1, Fuel.GAS, 1_000.0) == 1_000.0

    assert harness.player(session, 1).fuel_order == {Fuel.GAS: 1_000.0}


def test_an_order_is_capped_by_the_stockpile_limit(harness: SessionHarness) -> None:
    session = _trading(harness)

    quantity = session.set_fuel_order(1, Fuel.GAS, 1e15)

    assert quantity == pytest.approx(STOCKPILE_SEASONS * _need(session))
    assert harness.player(session, 1).fuel_order[Fuel.GAS] == quantity


@pytest.mark.parametrize("quantity", [-1.0, float("nan"), float("inf")])
def test_an_order_must_be_a_quantity(harness: SessionHarness, quantity: float) -> None:
    session = _trading(harness)

    with pytest.raises(InvalidFuelQuantityError):
        session.set_fuel_order(1, Fuel.GAS, quantity)


def test_ordering_needs_manual_procurement(harness: SessionHarness) -> None:
    session = _trading(harness, manual=False)

    with pytest.raises(FuelNotManualError):
        session.set_fuel_order(1, Fuel.GAS, 100.0)


def test_ordering_after_the_window_closes_is_rejected(harness: SessionHarness) -> None:
    session = _trading(harness)
    session.advance()

    with pytest.raises(PriceSettingClosedError):
        session.set_fuel_order(1, Fuel.GAS, 100.0)


def test_a_failed_save_undoes_the_order(harness: SessionHarness) -> None:
    session = _trading(harness)
    before = dict(harness.player(session, 1).fuel_order)
    harness.fail_next_save()

    with pytest.raises(OSError):
        session.set_fuel_order(1, Fuel.GAS, 5.0)

    assert harness.player(session, 1).fuel_order == before


# --- paying for fuel ----------------------------------------------------------------------------


def test_settling_pays_for_the_order_at_the_seasons_price(harness: SessionHarness) -> None:
    session = _trading(harness)
    order = session.set_fuel_order(1, Fuel.GAS, 2 * _need(session))
    price = session.fuel_prices[Fuel.GAS].price
    alice = harness.player(session, 1)
    money = alice.money

    harness.close_and_settle(session)

    result = alice.trading_results[-1]
    assert result.fuel == [FuelPurchase(fuel=Fuel.GAS, quantity=order, price=price)]
    assert alice.money == pytest.approx(money + result.operating_profit)
    assert result.operating_profit == pytest.approx(sum(p.net for p in result.facilities.values()) - order * price)


def test_fuel_left_over_carries_into_the_stock(harness: SessionHarness) -> None:
    session = _trading(harness)
    order = 3 * _need(session)
    session.set_fuel_order(1, Fuel.GAS, order)

    harness.close_and_settle(session)

    alice = harness.player(session, 1)
    burned = alice.trading_results[-1].facilities[GAS].fuel_burned
    assert alice.fuel_stock == {Fuel.GAS: pytest.approx(order - burned)}


def test_a_short_order_holds_back_generation_to_the_fuel_held(harness: SessionHarness) -> None:
    # The stock and the order are all the gas the facilities can burn (#1010), so the player pays only the order.
    # Coal plants with all the coal they need keep the grid up once the gas runs out.
    session = _trading(harness, facilities=(*_FLEET, COAL, COAL, COAL, COAL))
    alice = harness.player(session, 1)
    harness.set_fuel_stock(session, 1, {Fuel.GAS: 500.0})
    session.set_fuel_order(1, Fuel.COAL, 2 * _need(session, Fuel.COAL))
    session.set_fuel_order(1, Fuel.GAS, 1_000.0)
    price = session.fuel_prices[Fuel.GAS].price

    harness.close_and_settle(session)

    result = alice.trading_results[-1]
    assert result.facilities[GAS].fuel_burned == pytest.approx(1_500.0)
    assert result.facilities[GAS].ran_out_of_fuel
    assert FuelPurchase(fuel=Fuel.GAS, quantity=1_000.0, price=price) in result.fuel
    assert Fuel.GAS not in alice.fuel_stock


def test_automatic_procurement_never_runs_out_of_fuel(harness: SessionHarness) -> None:
    session = _trading(harness, manual=False)

    harness.close_and_settle(session)

    gas = harness.player(session, 1).trading_results[-1].facilities[GAS]
    assert gas.capacity_factor > 0
    assert not gas.ran_out_of_fuel


def test_a_period_opened_before_fuel_had_prices_settles_at_the_catalog_price(harness: SessionHarness) -> None:
    session = _trading(harness, manual=False)
    harness.set_fuel_prices(session, {})

    harness.close_and_settle(session)

    [purchase] = harness.player(session, 1).trading_results[-1].fuel
    assert purchase.price == CATALOG_FUEL_PRICES[Fuel.GAS]


def test_the_next_window_buys_the_season_need_less_the_stock(harness: SessionHarness) -> None:
    session = _trading(harness)
    alice = harness.player(session, 1)
    session.set_fuel_order(1, Fuel.GAS, _need(session) / 2)

    harness.close_and_settle(session)
    session.advance()

    stock = alice.fuel_stock.get(Fuel.GAS, 0.0)
    assert stock < _need(session)
    assert alice.fuel_order == {Fuel.GAS: _first_default(_need(session) - stock)}


def test_the_next_window_buys_nothing_when_the_stock_covers_the_season_need(harness: SessionHarness) -> None:
    session = _trading(harness)
    alice = harness.player(session, 1)
    session.set_fuel_order(1, Fuel.GAS, 3 * _need(session))

    harness.close_and_settle(session)
    session.advance()

    assert alice.fuel_stock[Fuel.GAS] >= _need(session)
    assert alice.fuel_order == {Fuel.GAS: 0.0}


def test_automatic_procurement_pays_for_what_was_burned(harness: SessionHarness) -> None:
    session = _trading(harness, manual=False)
    price = session.fuel_prices[Fuel.GAS].price

    harness.close_and_settle(session)

    result = harness.player(session, 1).trading_results[-1]
    burned = result.facilities[GAS].fuel_burned
    assert burned > 0
    [purchase] = result.fuel
    assert (purchase.fuel, purchase.quantity, purchase.price) == (Fuel.GAS, pytest.approx(burned), price)


def test_automatic_procurement_burns_the_stock_first(harness: SessionHarness) -> None:
    session = _trading(harness, manual=False)
    alice = harness.player(session, 1)
    harness.set_fuel_stock(session, 1, {Fuel.GAS: 1_000.0})

    harness.close_and_settle(session)

    burned = alice.trading_results[-1].facilities[GAS].fuel_burned
    assert alice.fuel_stock == {}
    assert alice.trading_results[-1].fuel[0].quantity == pytest.approx(burned - 1_000.0)


def test_automatic_procurement_pays_nothing_when_the_stock_covers_it(harness: SessionHarness) -> None:
    session = _trading(harness, manual=False)
    alice = harness.player(session, 1)
    harness.set_fuel_stock(session, 1, {Fuel.GAS: 1e15})

    harness.close_and_settle(session)

    burned = alice.trading_results[-1].facilities[GAS].fuel_burned
    assert alice.trading_results[-1].fuel == []
    assert alice.fuel_stock == {Fuel.GAS: pytest.approx(1e15 - burned)}


def test_a_failed_save_undoes_the_fuel_payment(harness: SessionHarness) -> None:
    session = _trading(harness)
    session.advance()
    alice = harness.player(session, 1)
    money = alice.money
    job = session.start_settlement()
    assert job is not None
    outcome = session.run_settlement(job)
    harness.fail_next_save()

    with pytest.raises(OSError):
        session.finish_settlement(job, outcome)

    assert (alice.money, alice.fuel_stock, alice.trading_results) == (money, {}, [])


# --- saving -------------------------------------------------------------------------------------


def test_fuel_survives_a_restart(harness: SessionHarness) -> None:
    session = _trading(harness)
    session.set_fuel_order(1, Fuel.GAS, 3 * _need(session))
    harness.close_and_settle(session)
    session.advance()
    session.plan_event(2, COAL_SHOCK)
    alice = harness.player(session, 1)

    reopened = harness.open()

    again = harness.player(reopened, 1)
    assert (again.fuel_stock, again.fuel_order) == (alice.fuel_stock, alice.fuel_order)
    assert reopened.fuel_prices == session.fuel_prices
    assert reopened.fuel_procurement == "manual"
    assert reopened.plans == session.plans
    assert again.trading_results == alice.trading_results


def test_a_failed_save_leaves_the_prices_as_they_were(harness: SessionHarness) -> None:
    session = _trading(harness)
    _buy_a_season(session)
    session.plan_event(2, GAS_SHOCK)
    harness.advance_to(session, TradingPeriod(round=2, season="spring"))
    harness.close_and_settle(session)
    prices, order = dict(session.fuel_prices), dict(harness.player(session, 1).fuel_order)
    fired = list(session.fired_events)
    harness.fail_next_save()

    with pytest.raises(OSError):
        session.advance()

    assert session.fuel_prices == prices
    assert harness.player(session, 1).fuel_order == order
    assert session.fired_events == fired
    assert session.checkpoint == TradingPeriod(round=2, season="spring")


def test_each_fuel_the_fleet_burns_gets_its_own_default(harness: SessionHarness) -> None:
    session = _trading(harness, facilities=(GAS, FacilityId.COAL_BURNER))

    alice = harness.player(session, 1)
    assert OwnedFacility(facility=FacilityId.COAL_BURNER, built_round=1) in alice.owned_facilities
    assert alice.fuel_order == {
        Fuel.GAS: _first_default(_need(session)),
        Fuel.COAL: _first_default(_need(session, Fuel.COAL)),
    }
