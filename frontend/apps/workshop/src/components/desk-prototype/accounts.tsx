/**
 * PROTOTYPE (#1458, #1593) — throwaway. The Accounts: a binder on the desk with
 * one divider per Round, each holding that Round's cash flow statement. It
 * replaces the tablet's Balance sheet app (#1589).
 *
 * The figures are made up, so a Round can be seen part way through: they follow
 * the desk's moment, not the demo Run. The rows come from the real balance
 * sheet's `balanceSheetRows`, so the build can reuse it.
 *
 * Three page layouts are compared on the prototype's bar:
 *
 * - A, "Statement": one column, operating then investing then financing, with the
 *   chart, the cash and the facilities in a row at the foot.
 * - B, "Sheet of tables": like a Numbers sheet, a few small tables placed on the
 *   page, with the summary and the chart on top.
 * - C, "Spread": the binder lies open on two pages. The left page sums the Round
 *   up as a bridge from the cash at its start to the cash at its end; the right
 *   page holds the operating detail.
 */

import { formatMoney } from "@energetica/core/format-utils";
import { CoinIcon } from "@energetica/ui/components/coin-icon";
import { cn } from "@energetica/ui/lib/utils";
import { createContext, type ReactNode, useContext, useState } from "react";

import type { MomentId } from "@/components/desk-prototype/model";
import {
    type BalanceSheet,
    type PeriodSheet,
    type Row,
    balanceSheetRows,
    financingLabel,
    UNIT_NAMES,
    waterfallScale,
    waterfallSteps,
    type WaterfallStep,
} from "@/lib/workshop-balance-sheet";
import { SEASON_LABELS, type Season } from "@/lib/workshop-timeline";

/* ------------------------------------------------------------ settings */

export type AccountsLayout = "A" | "B" | "C";
export const ACCOUNTS_LAYOUTS: Record<AccountsLayout, string> = {
    A: "Statement",
    B: "Sheet of tables",
    C: "Spread",
};
export type DividerEdge = "right" | "top";
export const DIVIDER_EDGES: Record<DividerEdge, string> = {
    right: "Right edge",
    top: "Top edge",
};
export type BottomLine = "fcf" | "net";
export const BOTTOM_LINES: Record<BottomLine, string> = {
    fcf: "Free cash flow",
    net: "Net profit",
};

export interface AccountsSettings {
    layout: AccountsLayout;
    edge: DividerEdge;
    bottomLine: BottomLine;
}
export const AccountsSettingsContext = createContext<AccountsSettings>({
    layout: "B",
    edge: "right",
    bottomLine: "fcf",
});

/**
 * The open binder's size for each layout. Read by the desk's `openSize`, which
 * has no React context: the route sets it before the desk renders.
 */
const SIZES: Record<AccountsLayout, readonly [number, number]> = {
    A: [940, 800],
    B: [1180, 800],
    C: [1260, 800],
};
export const accountsSize = { current: SIZES.B };
export function setAccountsLayout(layout: AccountsLayout) {
    accountsSize.current = SIZES[layout];
}

/* ------------------------------------------------------- made-up figures */

const SEASONS: Season[] = ["spring", "summer", "autumn", "winter"];
type FacilityId = BalanceSheet["investments"][number]["facility"];

interface Plant {
    name: string;
    /** MWh sold per unit in an average season. */
    mwh: number;
    /** Coins per MWh in an average season. */
    price: number;
    fixed: number;
    /** Variable O&M per MWh sold. */
    variable: number;
    output: Record<Season, number>;
    fuel?: {
        fuel: "coal" | "gas";
        name: string;
        kgPerMwh: number;
        perKg: number;
    };
    /** Kg of CO₂ per MWh. */
    co2?: number;
    /** A store buys this many MWh for every MWh it sells, at a low price. */
    buys?: { ratio: number; price: number };
}

const STEADY = { spring: 1, summer: 0.85, autumn: 1.05, winter: 1.2 };
const PLANTS: Partial<Record<FacilityId, Plant>> = {
    onshore_wind_turbine: {
        name: "Onshore wind turbine",
        mwh: 27_000,
        price: 52,
        fixed: 360_000,
        variable: 0,
        output: { spring: 1, summer: 0.75, autumn: 1.1, winter: 1.25 },
    },
    gas_burner: {
        name: "Gas burner",
        mwh: 30_000,
        price: 88,
        fixed: 260_000,
        variable: 4,
        output: STEADY,
        fuel: { fuel: "gas", name: "Gas", kgPerMwh: 160, perKg: 0.3 },
        co2: 450,
    },
    coal_burner: {
        name: "Coal burner",
        mwh: 80_000,
        price: 66,
        fixed: 600_000,
        variable: 3,
        output: STEADY,
        fuel: { fuel: "coal", name: "Coal", kgPerMwh: 380, perKg: 0.09 },
        co2: 1_000,
    },
    pv_solar: {
        name: "PV solar",
        mwh: 12_000,
        price: 48,
        fixed: 150_000,
        variable: 0,
        output: { spring: 1.1, summer: 1.45, autumn: 0.8, winter: 0.4 },
    },
    lithium_ion_batteries: {
        name: "Lithium-ion batteries",
        mwh: 7_500,
        price: 120,
        fixed: 180_000,
        variable: 0,
        output: { spring: 1, summer: 1.1, autumn: 1, winter: 0.9 },
        buys: { ratio: 1.2, price: 30 },
    },
};

const PRICE: Record<Season, number> = {
    spring: 1,
    summer: 0.9,
    autumn: 1.05,
    winter: 1.3,
};
const ROUND_PRICE = [1, 1, 1.08, 1.15, 1.2];

interface RoundPlan {
    investments: { facility: FacilityId; count: number; cost: number }[];
    loan?: number;
    payment?: { n: number; of: number; amount: number };
    carbonTax: boolean;
    blackout?: { season: Season; share: number };
}
const PLAN: Record<number, RoundPlan> = {
    1: {
        investments: [
            { facility: "onshore_wind_turbine", count: 3, cost: 12_000_000 },
            { facility: "gas_burner", count: 2, cost: 14_000_000 },
            { facility: "coal_burner", count: 1, cost: 22_000_000 },
        ],
        carbonTax: false,
        blackout: { season: "winter", share: 0.04 },
    },
    2: {
        investments: [
            { facility: "pv_solar", count: 4, cost: 6_000_000 },
            { facility: "lithium_ion_batteries", count: 1, cost: 15_000_000 },
        ],
        loan: 50_000_000,
        carbonTax: true,
    },
    3: {
        investments: [],
        payment: { n: 1, of: 2, amount: 35_000_000 },
        carbonTax: true,
    },
};
const OPENING_CASH = 100_000_000;

/** What the player owns during a Round: everything bought up to it. */
function fleetIn(round: number): Partial<Record<FacilityId, number>> {
    const fleet: Partial<Record<FacilityId, number>> = {};
    for (let r = 1; r <= round; r++)
        for (const line of PLAN[r]?.investments ?? [])
            fleet[line.facility] = (fleet[line.facility] ?? 0) + line.count;
    return fleet;
}

function seasonSheet(round: number, season: Season): PeriodSheet {
    const fleet = fleetIn(round);
    const priceFactor = PRICE[season] * ROUND_PRICE[round]!;
    const p: PeriodSheet = {
        energy_sold: 0,
        sale_revenue: 0,
        sold: [],
        energy_bought: 0,
        purchase_cost: 0,
        bought: [],
        market_income: 0,
        energy_dumped: 0,
        dump_cost: 0,
        dumped: [],
        om: [],
        om_total: 0,
        revenue_tax: 0,
        taxable_revenue: 0,
        revenue_tax_rate: 0,
        fuel: [],
        fuel_total: 0,
        facility_fuel: [],
        excess_fuel: [],
        operating_income: 0,
        taxed_emissions: 0,
        emitted_carbon_tax: 0,
        carbon_tax_rate: 0,
        carbon_tax_share: 0,
        carbon_tax: 0,
    };
    for (const [id, count] of Object.entries(fleet) as [FacilityId, number][]) {
        const plant = PLANTS[id]!;
        const mwh = plant.mwh * count * plant.output[season];
        const revenue = Math.round(mwh * plant.price * priceFactor);
        p.sold.push({
            facility: id,
            name: plant.name,
            energy: mwh * 1e6,
            amount: revenue,
        });
        p.energy_sold += mwh * 1e6;
        p.sale_revenue += revenue;
        if (plant.buys) {
            const bought = mwh * plant.buys.ratio;
            const cost = Math.round(bought * plant.buys.price * priceFactor);
            p.bought.push({
                facility: id,
                name: plant.name,
                energy: bought * 1e6,
                amount: cost,
            });
            p.energy_bought += bought * 1e6;
            p.purchase_cost += cost;
        }
        // Wind dumps a little in a windy winter.
        if (id === "onshore_wind_turbine" && season === "winter") {
            const dumped = mwh * 0.04;
            const cost = Math.round(dumped * 8);
            p.dumped.push({
                facility: id,
                name: plant.name,
                energy: dumped * 1e6,
                amount: cost,
            });
            p.energy_dumped += dumped * 1e6;
            p.dump_cost += cost;
        }
        const fixed = plant.fixed * count;
        const om = Math.round(fixed + plant.variable * mwh);
        p.om.push({
            facility: id,
            name: plant.name,
            count,
            om,
            fixed,
            variable_full: plant.variable > 0 ? plant.variable * mwh : 0,
            usage: plant.output[season],
        });
        p.om_total += om;
        if (plant.fuel) {
            const kg = mwh * plant.fuel.kgPerMwh;
            const cost = Math.round(
                kg * plant.fuel.perKg * ROUND_PRICE[round]!,
            );
            p.facility_fuel.push({
                facility: id,
                name: plant.name,
                fuel: plant.fuel.fuel,
                quantity: kg,
                cost,
                from_stock: 0,
            });
            p.fuel_total += cost;
        }
        if (plant.co2) p.taxed_emissions += mwh * plant.co2;
    }
    p.market_income = p.sale_revenue - p.purchase_cost;
    p.operating_income =
        p.market_income - p.dump_cost - p.om_total - p.fuel_total;
    if (PLAN[round]!.carbonTax) {
        p.carbon_tax_rate = 0.05;
        p.emitted_carbon_tax = Math.round(p.taxed_emissions * 0.05);
        p.carbon_tax_share = Math.round(p.emitted_carbon_tax * 0.35);
        p.carbon_tax = p.emitted_carbon_tax - p.carbon_tax_share;
    } else p.taxed_emissions = 0;
    return p;
}

/** Adds seasons up into the Round so far, line by line. */
function sumSheets(sheets: PeriodSheet[]): PeriodSheet {
    const first = sheets[0]!;
    const merge = <T extends { facility: string }>(
        pick: (s: PeriodSheet) => T[],
        add: (a: T, b: T) => T,
    ) => {
        const out = new Map<string, T>();
        for (const s of sheets)
            for (const line of pick(s)) {
                const before = out.get(line.facility);
                out.set(line.facility, before ? add(before, line) : line);
            }
        return [...out.values()];
    };
    const addMarket = <T extends { energy: number; amount: number }>(
        a: T,
        b: T,
    ) => ({ ...a, energy: a.energy + b.energy, amount: a.amount + b.amount });
    const num = (key: keyof PeriodSheet) =>
        sheets.reduce((sum, s) => sum + (s[key] as number), 0);
    return {
        ...first,
        energy_sold: num("energy_sold"),
        sale_revenue: num("sale_revenue"),
        sold: merge((s) => s.sold, addMarket),
        energy_bought: num("energy_bought"),
        purchase_cost: num("purchase_cost"),
        bought: merge((s) => s.bought, addMarket),
        market_income: num("market_income"),
        energy_dumped: num("energy_dumped"),
        dump_cost: num("dump_cost"),
        dumped: merge((s) => s.dumped, addMarket),
        om: merge(
            (s) => s.om,
            (a, b) => ({
                ...a,
                om: a.om + b.om,
                fixed: a.fixed + b.fixed,
                variable_full: a.variable_full + b.variable_full,
            }),
        ),
        om_total: num("om_total"),
        fuel_total: num("fuel_total"),
        facility_fuel: merge(
            (s) => s.facility_fuel,
            (a, b) => ({
                ...a,
                quantity: a.quantity + b.quantity,
                cost: a.cost + b.cost,
            }),
        ),
        operating_income: num("operating_income"),
        taxed_emissions: num("taxed_emissions"),
        emitted_carbon_tax: num("emitted_carbon_tax"),
        carbon_tax_share: num("carbon_tax_share"),
        carbon_tax: num("carbon_tax"),
    };
}

/** How far the session is at each desk moment. */
const LIVE: Record<
    MomentId,
    { round: number; settled: number; invested: boolean } | null
> = {
    before: null,
    "r1-invest": { round: 1, settled: 0, invested: false },
    "r2-invest": { round: 2, settled: 0, invested: false },
    "r2-prices": { round: 2, settled: 0, invested: true },
    "r2-autumn": { round: 2, settled: 2, invested: true },
    "r3-invest": { round: 3, settled: 0, invested: false },
};

interface RoundAccounts {
    sheet: BalanceSheet;
    live: boolean;
    /** Every season is settled. */
    closed: boolean;
    /** The season being traded now, if any. */
    trading: Season | null;
    cashAtStart: number;
    /** Operations' cash after the carbon tax and the blackout cost. */
    operations: number;
    cashAtEnd: number;
    /** What the player owns, and how many of them are new this Round. */
    facilities: { name: string; count: number; added: number }[];
}

function roundAccounts(
    round: number,
    settled: number,
    invested: boolean,
    live: boolean,
    cashAtStart: number,
): RoundAccounts {
    const plan = PLAN[round]!;
    const seasons = SEASONS.map((season, i) => {
        const done = i < settled;
        return {
            season,
            status: done ? ("settled" as const) : ("upcoming" as const),
            blackout_count: done && plan.blackout?.season === season ? 1 : 0,
            sheet: done ? seasonSheet(round, season) : null,
        };
    });
    const done = seasons.flatMap((s) => (s.sheet ? [s.sheet] : []));
    const total = done.length > 0 ? sumSheets(done) : null;
    const investments = invested
        ? plan.investments.map((line) => ({
              facility: line.facility,
              name: PLANTS[line.facility]!.name,
              count: line.count,
              cost: line.cost * line.count,
          }))
        : [];
    const investmentTotal = investments.reduce((s, l) => s + l.cost, 0);
    const blackoutShare =
        plan.blackout && settled === 4 ? plan.blackout.share : 0;
    const blackoutCost = Math.round(
        blackoutShare * (total?.operating_income ?? 0),
    );
    const operations =
        (total?.operating_income ?? 0) -
        (total?.carbon_tax ?? 0) -
        blackoutCost;
    const financing: BalanceSheet["financing"] = [];
    if (plan.loan && invested)
        financing.push({
            kind: "loan",
            amount: plan.loan,
            payment: null,
            payment_count: 0,
            at_session_end: false,
        });
    // A payment is taken at the start of the Round.
    if (plan.payment)
        financing.push({
            kind: "loan_payment",
            amount: -plan.payment.amount,
            payment: plan.payment.n,
            payment_count: plan.payment.of,
            at_session_end: false,
        });
    const financingTotal = financing.reduce((s, l) => s + l.amount, 0);
    const net = operations - investmentTotal;
    const fleet = fleetIn(invested ? round : round - 1);
    const added = new Map(
        investments.map((line) => [line.facility, line.count]),
    );
    return {
        sheet: {
            round,
            seasons,
            total,
            investments,
            investment_total: investmentTotal,
            blackout_cost_share: blackoutShare,
            blackout_cost: blackoutCost,
            net_profit: net,
            financing,
            financing_total: financingTotal,
        },
        live,
        closed: settled === 4,
        trading: live && settled < 4 && invested ? SEASONS[settled]! : null,
        cashAtStart,
        operations,
        cashAtEnd: cashAtStart + net + financingTotal,
        facilities: (Object.entries(fleet) as [FacilityId, number][]).map(
            ([id, count]) => ({
                name: PLANTS[id]!.name,
                count,
                added: added.get(id) ?? 0,
            }),
        ),
    };
}

/** Every Round reached so far, oldest first, as the moment has it. */
export function accountsAt(moment: MomentId): RoundAccounts[] {
    const live = LIVE[moment];
    if (!live) return [];
    const rounds: RoundAccounts[] = [];
    let cash = OPENING_CASH;
    for (let r = 1; r <= live.round; r++) {
        const now = r === live.round;
        const accounts = roundAccounts(
            r,
            now ? live.settled : 4,
            now ? live.invested : true,
            now,
            cash,
        );
        rounds.push(accounts);
        cash = accounts.cashAtEnd;
    }
    return rounds;
}

/* ----------------------------------------------------------- formatting */

const INK = "text-[#23352a]";
const MUTED = "text-[#23352a]/60";
const RULE = "border-[#23352a]/15";
const NEGATIVE = "text-[#a8322a]";

function amount(value: number): string {
    const text = formatMoney(Math.abs(value));
    return Math.round(value) < 0 ? `−${text}` : text;
}

function Amount({
    value,
    signed = false,
    className,
}: {
    value: number;
    /** Writes "+" before a positive amount, for a change. */
    signed?: boolean;
    className?: string;
}) {
    return (
        <span className={cn("tabular-nums", value < 0 && NEGATIVE, className)}>
            {signed && value > 0 ? "+" : ""}
            {amount(value)}
        </span>
    );
}

const TINTS = ["#dfe8d6", "#ece5cc", "#d4e3e4", "#ecdcd2", "#e2dcec"];
const tintOf = (round: number) => TINTS[(round - 1) % TINTS.length]!;

/* ------------------------------------------------------------- on the desk */

/** A ring binder seen from above, with a divider tab per Round. */
export function AccountsFace({ moment }: { moment: MomentId }) {
    const rounds = accountsAt(moment);
    const live = rounds.at(-1);
    return (
        <div className="relative size-full">
            {/* Dividers, peeking out on the right. */}
            {rounds.map((r, i) => (
                <span
                    key={r.sheet.round}
                    className="absolute right-0 h-[22%] w-4 rounded-r-[3px] shadow-[1px_1px_1px_rgba(0,0,0,0.25)]"
                    style={{
                        top: `${10 + i * 22}%`,
                        background: tintOf(r.sheet.round),
                    }}
                />
            ))}
            <div className="absolute inset-y-0 right-3 left-0 flex overflow-hidden rounded-[4px] bg-[#2c4a3a] shadow-[inset_0_0_0_1px_rgba(255,255,255,0.06)]">
                <div className="w-5 shrink-0 bg-[#223b2e]" />
                <div className="flex flex-1 flex-col justify-between p-3 text-[#f7f4ea]">
                    <div className="rounded-[2px] bg-[#fbfaf5] px-2 py-1.5 text-[#23352a] shadow-sm">
                        <p className="font-titles text-[16px] leading-tight font-semibold">
                            Accounts
                        </p>
                        {live ? (
                            <p className="mt-0.5 text-[11px] leading-tight">
                                Cash {live.closed ? "at end" : "now"}{" "}
                                <b className="tabular-nums">
                                    {amount(live.cashAtEnd)}
                                </b>
                            </p>
                        ) : null}
                    </div>
                    <p className="text-[11px] leading-tight opacity-70">
                        {rounds.length === 1
                            ? "Round 1"
                            : `Rounds 1 to ${rounds.length}`}
                    </p>
                </div>
            </div>
        </div>
    );
}

/* -------------------------------------------------------------- picked up */

export function AccountsContents({ moment }: { moment: MomentId }) {
    const settings = useContext(AccountsSettingsContext);
    const rounds = accountsAt(moment);
    const liveRound = rounds.at(-1)?.sheet.round ?? 1;
    // It opens on the Round the session is in.
    const [picked, setPicked] = useState<number | null>(null);
    const [seen, setSeen] = useState(moment);
    if (seen !== moment) {
        setSeen(moment);
        setPicked(null);
    }
    const round = Math.min(picked ?? liveRound, liveRound);
    const accounts = rounds.find((r) => r.sheet.round === round);
    if (!accounts) return null;

    const dividers = (
        <Dividers
            rounds={rounds}
            selected={round}
            onPick={setPicked}
            edge={settings.edge}
        />
    );
    const page =
        settings.layout === "A" ? (
            <StatementPage accounts={accounts} />
        ) : settings.layout === "B" ? (
            <TablesPage accounts={accounts} />
        ) : (
            <SpreadPages accounts={accounts} />
        );

    return (
        <div
            className={cn(
                "flex size-full min-h-0 px-3 pb-3",
                settings.edge === "right" ? "flex-row" : "flex-col",
            )}
        >
            {settings.edge === "top" ? dividers : null}
            <div
                className="relative min-h-0 min-w-0 flex-1 rounded-[2px] shadow-[0_1px_3px_rgba(0,0,0,0.3)]"
                style={{ background: "#fbfaf5" }}
            >
                {/* The selected divider's colour runs along the page's edge. */}
                <div
                    aria-hidden
                    className={cn(
                        "absolute",
                        settings.edge === "right"
                            ? "inset-y-0 right-0 w-1.5"
                            : "inset-x-0 top-0 h-1.5",
                    )}
                    style={{ background: tintOf(round) }}
                />
                {settings.layout === "C" ? null : <Holes />}
                {page}
            </div>
            {settings.edge === "right" ? dividers : null}
        </div>
    );
}

/** The punched holes down the page's left edge, on the binder's rings. */
function Holes() {
    return (
        <div
            aria-hidden
            className="pointer-events-none absolute inset-y-0 left-0 flex w-7 flex-col justify-evenly py-16"
        >
            {[0, 1, 2].map((i) => (
                <span
                    key={i}
                    className="relative mx-auto size-3.5 rounded-full bg-[#2c4a3a] shadow-[inset_0_1px_2px_rgba(0,0,0,0.6)]"
                >
                    <span className="absolute top-1/2 -left-3 h-1.5 w-5 -translate-y-1/2 rounded-full bg-[linear-gradient(#e8ebe6,#9aa59c)]" />
                </span>
            ))}
        </div>
    );
}

function Dividers({
    rounds,
    selected,
    onPick,
    edge,
}: {
    rounds: RoundAccounts[];
    selected: number;
    onPick: (round: number) => void;
    edge: DividerEdge;
}) {
    return (
        <div
            role="tablist"
            aria-label="Rounds"
            aria-orientation={edge === "right" ? "vertical" : "horizontal"}
            className={cn(
                "flex shrink-0",
                edge === "right"
                    ? "flex-col gap-1.5 pt-6"
                    : "flex-row gap-1.5 pl-10",
            )}
        >
            {rounds.map((r) => {
                const on = r.sheet.round === selected;
                return (
                    <button
                        key={r.sheet.round}
                        type="button"
                        role="tab"
                        aria-selected={on}
                        onClick={() => onPick(r.sheet.round)}
                        className={cn(
                            "relative flex cursor-pointer items-center gap-1.5 font-titles text-[15px] font-semibold text-[#23352a] outline-none focus-visible:ring-2 focus-visible:ring-[#f7f4ea]",
                            edge === "right"
                                ? "h-24 w-9 justify-center rounded-r-[5px] [writing-mode:vertical-rl]"
                                : "h-9 rounded-t-[5px] px-4",
                            on
                                ? edge === "right"
                                    ? "-ml-px w-10 shadow-[2px_1px_2px_rgba(0,0,0,0.3)]"
                                    : "-mb-px h-10 shadow-[0_-1px_2px_rgba(0,0,0,0.3)]"
                                : "opacity-85 hover:opacity-100",
                        )}
                        style={{ background: tintOf(r.sheet.round) }}
                    >
                        Round {r.sheet.round}
                        {r.live ? <NowDot /> : null}
                    </button>
                );
            })}
        </div>
    );
}

/** The live Round's marker, as "now" pulsed on the old timeline. */
function NowDot() {
    return (
        <span
            role="img"
            aria-label="now"
            title="The Round being played now"
            className="relative flex size-2.5"
        >
            <span className="absolute inline-flex size-full rounded-full bg-[#2f5d46] opacity-60 motion-safe:animate-ping" />
            <span className="relative inline-flex size-2.5 rounded-full bg-[#2f5d46]" />
        </span>
    );
}

/* -------------------------------------------------------------- pieces */

function PageTitle({
    accounts,
    className,
}: {
    accounts: RoundAccounts;
    className?: string;
}) {
    return (
        <header className={cn("flex items-baseline gap-3", className)}>
            <h2 className="font-titles text-[30px] leading-none font-semibold">
                Round {accounts.sheet.round}
            </h2>
            <p className={cn("text-[16px]", MUTED)}>Cash flow statement</p>
        </header>
    );
}

function TableTitle({
    children,
    aside,
}: {
    children: ReactNode;
    aside?: ReactNode;
}) {
    return (
        <div className="mb-1.5 flex items-baseline justify-between gap-3">
            <h3 className="font-titles text-[17px] leading-tight font-semibold">
                {children}
            </h3>
            {aside ? (
                <span className={cn("text-[12px]", MUTED)}>{aside}</span>
            ) : null}
        </div>
    );
}

/** Something has moved cash this Round: a settled season or a purchase. */
const started = (accounts: RoundAccounts) =>
    accounts.sheet.total !== null || accounts.sheet.investments.length > 0;

/** The Round column's heading: "so far" only while seasons are left. */
function roundHeading(accounts: RoundAccounts) {
    return accounts.closed ? `Round ${accounts.sheet.round}` : "So far";
}

function useBottomLineLabel() {
    return BOTTOM_LINES[useContext(AccountsSettingsContext).bottomLine];
}

/**
 * Operating cash, one column per season and one for the Round. Volumes and
 * rates are in each amount's tooltip, so all four seasons fit. A season not
 * settled yet is left blank.
 */
function OperatingTable({
    accounts,
    compact = false,
}: {
    accounts: RoundAccounts;
    compact?: boolean;
}) {
    const { sheet } = accounts;
    const all = balanceSheetRows(sheet, true);
    const cut = all.findIndex((row) => row.id === "investments");
    const rows = all.slice(0, cut);
    const extra = rows.some(
        (row) => row.id === "carbon-tax" || row.id === "blackout-cost",
    );
    if (extra || sheet.total)
        rows.push({
            id: "cash-from-operations",
            label: "Cash from operations",
            level: 0,
            kind: "total",
            cell: (p) => ({ amount: p.operating_income - p.carbon_tax }),
            roundAmount: sheet.total ? accounts.operations : undefined,
        });
    const nothing = !sheet.total;

    return (
        <table
            className={cn(
                "w-full border-collapse tabular-nums",
                compact ? "text-[13px]" : "text-[14px]",
            )}
        >
            <thead>
                <tr className={cn("border-b-2", "border-[#23352a]/60")}>
                    <th />
                    {sheet.seasons.map((s) => (
                        <th
                            key={s.season}
                            scope="col"
                            className={cn(
                                "px-1.5 pb-1 text-right font-semibold",
                                s.status !== "settled" && MUTED,
                            )}
                        >
                            {SEASON_LABELS[s.season]}
                            {s.blackout_count > 0 ? (
                                <span
                                    className={cn("ml-1", NEGATIVE)}
                                    title="Blackout"
                                >
                                    ⚡︎
                                </span>
                            ) : null}
                        </th>
                    ))}
                    <th
                        scope="col"
                        className="bg-[#23352a]/[0.05] px-2 pb-1 text-right font-semibold"
                    >
                        {roundHeading(accounts)}
                    </th>
                </tr>
            </thead>
            <tbody>
                {nothing ? (
                    <tr>
                        <td
                            colSpan={6}
                            className={cn("py-3 text-[14px]", MUTED)}
                        >
                            Each season is added once it is settled.
                        </td>
                    </tr>
                ) : (
                    rows.map((row) => (
                        <OperatingRow key={row.id} row={row} sheet={sheet} />
                    ))
                )}
            </tbody>
        </table>
    );
}

function OperatingRow({ row, sheet }: { row: Row; sheet: BalanceSheet }) {
    const roundCell =
        row.roundAmount !== undefined
            ? { amount: row.roundAmount }
            : sheet.total
              ? row.cell(sheet.total)
              : null;
    return (
        <tr
            className={cn(
                "border-b",
                RULE,
                row.kind === "subtotal" && "border-t border-t-[#23352a]/50",
                row.kind === "total" &&
                    "border-t-[3px] border-double border-t-[#23352a]/70",
            )}
        >
            <th
                scope="row"
                className={cn(
                    "py-[3px] pr-2 text-left whitespace-nowrap",
                    row.level === 0
                        ? row.kind === "line"
                            ? "font-semibold"
                            : "font-bold"
                        : "font-normal",
                    row.level === 1 && "pl-4",
                    row.level === 2 && cn("pl-8 text-[0.92em]", MUTED),
                )}
            >
                {row.label}
            </th>
            {sheet.seasons.map((s) => (
                <td key={s.season} className="px-1.5 text-right">
                    {s.sheet && row.roundAmount === undefined ? (
                        <CellAmount row={row} cell={row.cell(s.sheet)} />
                    ) : null}
                </td>
            ))}
            <td
                className={cn(
                    "bg-[#23352a]/[0.05] px-2 text-right",
                    row.level === 0 && "font-semibold",
                )}
            >
                {roundCell && roundCell.amount !== null ? (
                    <CellAmount row={row} cell={roundCell} />
                ) : null}
            </td>
        </tr>
    );
}

function CellAmount({
    row,
    cell,
}: {
    row: Row;
    cell: ReturnType<Row["cell"]>;
}) {
    if (cell.amount === null) return null;
    const names = row.unit ? UNIT_NAMES[row.unit] : null;
    const tip =
        names && cell.volume !== undefined
            ? `${formatMoney(cell.volume)} ${names.volume}${
                  cell.rate !== undefined
                      ? ` × ${cell.rate.toFixed(cell.rate < 10 ? 2 : 0)} ${names.rate}`
                      : ""
              }`
            : undefined;
    return (
        <span
            title={tip}
            className={cn(
                tip &&
                    "cursor-help underline decoration-[#23352a]/25 decoration-dotted underline-offset-[3px]",
            )}
        >
            <Amount value={cell.amount} />
        </span>
    );
}

/** A small two-column table: a label and an amount per line. */
function ListTable({
    lines,
    total,
}: {
    lines: { label: string; value: number | null; muted?: boolean }[];
    total?: { label: string; value: number };
}) {
    return (
        <table className="w-full border-collapse text-[14px] tabular-nums">
            <tbody>
                {lines.map((line) => (
                    <tr key={line.label} className={cn("border-b", RULE)}>
                        <th
                            scope="row"
                            className={cn(
                                "py-[3px] pr-2 text-left font-normal",
                                line.muted && MUTED,
                            )}
                        >
                            {line.label}
                        </th>
                        <td className="text-right">
                            {line.value === null ? null : (
                                <Amount value={line.value} />
                            )}
                        </td>
                    </tr>
                ))}
                {total ? (
                    <tr className="border-t border-[#23352a]/50">
                        <th
                            scope="row"
                            className="py-[3px] pr-2 text-left font-bold"
                        >
                            {total.label}
                        </th>
                        <td className="text-right font-bold">
                            <Amount value={total.value} />
                        </td>
                    </tr>
                ) : null}
            </tbody>
        </table>
    );
}

function Investing({ accounts }: { accounts: RoundAccounts }) {
    const { sheet } = accounts;
    return (
        <section>
            <TableTitle>Investing</TableTitle>
            {sheet.investments.length === 0 ? (
                <p className={cn("text-[14px]", MUTED)}>
                    {accounts.live && !accounts.trading
                        ? "Added when this Investment phase ends."
                        : "Nothing bought this Round."}
                </p>
            ) : (
                <ListTable
                    lines={sheet.investments.map((line) => ({
                        label: `${line.name} ×${line.count}`,
                        value: -line.cost,
                    }))}
                    total={
                        sheet.investments.length > 1
                            ? {
                                  label: "Investments",
                                  value: -sheet.investment_total,
                              }
                            : undefined
                    }
                />
            )}
        </section>
    );
}

function Financing({ accounts }: { accounts: RoundAccounts }) {
    const { sheet } = accounts;
    if (sheet.financing.length === 0) return null;
    return (
        <section>
            <TableTitle>Financing</TableTitle>
            <ListTable
                lines={sheet.financing.map((line) => ({
                    label: financingLabel(line),
                    value: line.amount,
                }))}
            />
        </section>
    );
}

/** The cash at the Round's start, what moved it, and where it ended. */
function Cash({ accounts }: { accounts: RoundAccounts }) {
    const { sheet } = accounts;
    const label = useBottomLineLabel();
    return (
        <section>
            <TableTitle>Cash</TableTitle>
            <ListTable
                lines={[
                    {
                        label: "At the start of the Round",
                        value: accounts.cashAtStart,
                    },
                    ...(started(accounts)
                        ? [{ label, value: sheet.net_profit }]
                        : []),
                    ...(sheet.financing.length > 0
                        ? [{ label: "Financing", value: sheet.financing_total }]
                        : []),
                ]}
                total={{
                    label: accounts.closed ? "At the end of the Round" : "Now",
                    value: accounts.cashAtEnd,
                }}
            />
        </section>
    );
}

/** The fleet, as the assets the Round's cash bought. */
function Facilities({ accounts }: { accounts: RoundAccounts }) {
    if (accounts.facilities.length === 0) return null;
    return (
        <section>
            <TableTitle>Facilities you own</TableTitle>
            <table className="w-full border-collapse text-[14px] tabular-nums">
                <tbody>
                    {accounts.facilities.map((f) => (
                        <tr key={f.name} className={cn("border-b", RULE)}>
                            <th
                                scope="row"
                                className="py-[3px] pr-2 text-left font-normal"
                            >
                                {f.name}
                            </th>
                            <td className={cn("pr-2 text-right", MUTED)}>
                                {f.added > 0 ? `${f.added} new` : null}
                            </td>
                            <td className="w-8 text-right font-semibold">
                                {f.count}
                            </td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </section>
    );
}

/** The bottom line, with its value large. */
function BottomLineFigure({
    accounts,
    large = false,
}: {
    accounts: RoundAccounts;
    large?: boolean;
}) {
    const label = useBottomLineLabel();
    if (!started(accounts)) return null;
    return (
        <div
            className={cn(
                "flex items-baseline justify-between gap-4 border-t-[3px] border-double border-[#23352a]/80 pt-2",
            )}
        >
            <span
                className={cn(
                    "font-semibold",
                    large ? "text-[17px]" : "text-[15px]",
                )}
            >
                {label}
                {accounts.closed ? null : (
                    <span className={cn("font-normal", MUTED)}> so far</span>
                )}
            </span>
            <span
                className={cn(
                    "flex items-center gap-1.5 font-titles font-semibold",
                    large ? "text-[30px]" : "text-[20px]",
                )}
            >
                <Amount value={accounts.sheet.net_profit} />
                <CoinIcon className={large ? "size-6" : "size-4"} />
            </span>
        </div>
    );
}

/* ------------------------------------------------------------- the chart */

/** The Round's waterfall, down to the bottom line. */
function Waterfall({ accounts }: { accounts: RoundAccounts }) {
    const label = useBottomLineLabel();
    const { sheet } = accounts;
    if (!sheet.total) return null;
    const steps = waterfallSteps(sheet.total, sheet).map((step) =>
        step.label === "Net profit" ? { ...step, label } : step,
    );
    return <Bars steps={steps} />;
}

/**
 * The cash bridge: from the cash at the Round's start, through each flow, to
 * the cash at its end.
 */
function CashBridge({ accounts }: { accounts: RoundAccounts }) {
    const { sheet } = accounts;
    const t = sheet.total;
    const steps: WaterfallStep[] = [];
    let running = 0;
    const total = (label: string, value: number) => {
        steps.push({ label, value, kind: "subtotal", from: 0, to: value });
        running = value;
    };
    const change = (label: string, value: number) => {
        if (value === 0) return;
        steps.push({
            label,
            value,
            kind: "change",
            from: running,
            to: running + value,
        });
        running += value;
    };
    total("Cash at the start", accounts.cashAtStart);
    if (t) {
        change("Market income", t.market_income);
        change("Dumping cost", -t.dump_cost);
        change("O&M", -t.om_total);
        change("Fuel cost", -t.fuel_total);
        change("Carbon tax", -t.carbon_tax);
        change("Blackout cost", -sheet.blackout_cost);
    }
    change("Investments", -sheet.investment_total);
    change("Financing", sheet.financing_total);
    total(accounts.closed ? "Cash at the end" : "Cash now", accounts.cashAtEnd);
    return <Bars steps={steps} />;
}

function Bars({ steps }: { steps: WaterfallStep[] }) {
    const at = waterfallScale(steps);
    return (
        <div className="relative text-[13px]">
            <div
                aria-hidden
                className="absolute inset-0 grid grid-cols-[128px_minmax(0,1fr)_64px] gap-2.5"
            >
                <div className="relative col-start-2">
                    <div
                        className="absolute inset-y-0 border-l border-dotted border-[#23352a]/40"
                        style={{ left: `${at(0)}%` }}
                    />
                </div>
            </div>
            {steps.map((step) => (
                <div
                    key={step.label}
                    className={cn(
                        "relative grid grid-cols-[128px_minmax(0,1fr)_64px] items-center gap-2.5 py-[2px]",
                        step.kind === "subtotal" && "font-bold",
                    )}
                >
                    <span className="truncate">{step.label}</span>
                    <div className="relative h-3.5">
                        <div
                            className={cn(
                                "absolute top-0.5 h-2.5 rounded-[2px]",
                                step.kind === "subtotal"
                                    ? "bg-[#23352a]"
                                    : step.value! >= 0
                                      ? "bg-[#6d9f78]"
                                      : "bg-[#d49a86]",
                            )}
                            style={{
                                left: `${at(Math.min(step.from, step.to))}%`,
                                width: `${Math.max(0.4, Math.abs(at(step.to) - at(step.from)))}%`,
                            }}
                        />
                    </div>
                    <Amount
                        value={step.value ?? 0}
                        signed={step.kind === "change"}
                        className="text-right"
                    />
                </div>
            ))}
        </div>
    );
}

/* ------------------------------------------------------------ the layouts */

/** A: one column, the three sections in order, the extras at the foot. */
function StatementPage({ accounts }: { accounts: RoundAccounts }) {
    return (
        <div className={cn("h-full overflow-auto py-7 pr-9 pl-12", INK)}>
            <PageTitle accounts={accounts} />
            <section className="mt-6">
                <TableTitle>Operating</TableTitle>
                <OperatingTable accounts={accounts} />
            </section>
            <div className="mt-6 grid grid-cols-2 gap-8">
                <Investing accounts={accounts} />
                <Financing accounts={accounts} />
            </div>
            <div className="mt-6">
                <BottomLineFigure accounts={accounts} large />
            </div>
            <div className="mt-8 grid grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)] gap-8">
                <section>
                    <TableTitle>The Round in one chart</TableTitle>
                    {accounts.sheet.total ? (
                        <Waterfall accounts={accounts} />
                    ) : (
                        <p className={cn("text-[14px]", MUTED)}>
                            Drawn once the first season is settled.
                        </p>
                    )}
                </section>
                <div className="flex flex-col gap-6">
                    <Cash accounts={accounts} />
                    <Facilities accounts={accounts} />
                </div>
            </div>
        </div>
    );
}

/** B: a few small tables placed on the sheet, the summary first. */
function TablesPage({ accounts }: { accounts: RoundAccounts }) {
    return (
        <div className={cn("h-full overflow-auto py-7 pr-9 pl-12", INK)}>
            <div className="grid grid-cols-[minmax(0,5fr)_minmax(0,7fr)] gap-x-10 gap-y-7">
                <div className="flex flex-col gap-5">
                    <PageTitle accounts={accounts} />
                    <BottomLineFigure accounts={accounts} large />
                    <Cash accounts={accounts} />
                </div>
                <section className="self-end">
                    {accounts.sheet.total ? (
                        <Waterfall accounts={accounts} />
                    ) : null}
                </section>
                <section className="col-span-2">
                    <TableTitle aside="Hover an amount for its volume and rate">
                        Operating
                    </TableTitle>
                    <OperatingTable accounts={accounts} />
                </section>
                <div className="col-span-2 grid grid-cols-3 gap-10">
                    <Investing accounts={accounts} />
                    <Financing accounts={accounts} />
                    <Facilities accounts={accounts} />
                </div>
            </div>
        </div>
    );
}

/** C: two pages. The summary on the left, the operating detail on the right. */
function SpreadPages({ accounts }: { accounts: RoundAccounts }) {
    return (
        <div
            className={cn(
                "grid h-full grid-cols-[minmax(0,0.85fr)_44px_minmax(0,1.15fr)]",
                INK,
            )}
        >
            <div className="overflow-auto py-7 pr-5 pl-8">
                <PageTitle accounts={accounts} />
                <div className="mt-5 flex flex-col gap-6">
                    <section>
                        <TableTitle>From cash to cash</TableTitle>
                        <CashBridge accounts={accounts} />
                    </section>
                    <BottomLineFigure accounts={accounts} large />
                    <div className="grid grid-cols-2 gap-6">
                        <Investing accounts={accounts} />
                        <Financing accounts={accounts} />
                    </div>
                    <Facilities accounts={accounts} />
                </div>
            </div>
            {/* The binder's rings, between the pages. */}
            <div
                aria-hidden
                className="relative flex flex-col items-center justify-evenly bg-[linear-gradient(90deg,transparent,rgba(0,0,0,0.12)_45%,rgba(0,0,0,0.18)_50%,rgba(0,0,0,0.12)_55%,transparent)] py-16"
            >
                {[0, 1, 2].map((i) => (
                    <span
                        key={i}
                        className="h-3 w-11 rounded-full border-2 border-[#8d978f] bg-[linear-gradient(#f1f3ef,#a5afa7)] shadow-sm"
                    />
                ))}
            </div>
            <div className="overflow-auto py-7 pr-7 pl-5">
                <TableTitle aside="Hover an amount for its volume and rate">
                    Operating
                </TableTitle>
                <OperatingTable accounts={accounts} compact />
            </div>
        </div>
    );
}
