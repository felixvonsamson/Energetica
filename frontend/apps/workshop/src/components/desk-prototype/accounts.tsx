/**
 * PROTOTYPE (#1458, #1593) — throwaway. The Accounts: a binder on the desk with
 * one divider per Round, each holding that Round's cash flow statement. It is
 * to become a financial statement; the detail is in the tablet's Finance sheet
 * (#1601), which reads the same figures.
 *
 * The figures are made up, so a Round can be seen part way through: they follow
 * the desk's moment, not the demo Run. The note's rows come from the real
 * balance sheet's `balanceSheetRows`, so the build can reuse it.
 *
 * Each Round is a few leaves. The first is the statement, one table from the
 * cash at the Round's start to the cash now, with a waterfall drawn alongside
 * it. The leaves after it are Note 1, the operating detail by facility and
 * season, which runs onto as many leaves as it needs. Nothing scrolls: pages
 * are turned at their corners. Alone on the screen the binder lies open on two
 * pages; sharing the screen it shows one.
 *
 * Amounts are in thousands of coins, with the minus sign at the cell's left
 * edge, as in a spreadsheet's accounting format.
 */

import {
    Tooltip,
    TooltipContent,
    TooltipTrigger,
} from "@energetica/ui/components/tooltip";
import { cn } from "@energetica/ui/lib/utils";
import {
    createContext,
    type ReactNode,
    useContext,
    useLayoutEffect,
    useRef,
    useState,
} from "react";

import type { MomentId } from "@/components/desk-prototype/model";
import {
    type BalanceSheet,
    type PeriodSheet,
    type Row,
    balanceSheetRows,
    formatFuelVolume,
    UNIT_NAMES,
} from "@/lib/workshop-balance-sheet";
import { SEASON_LABELS, type Season } from "@/lib/workshop-timeline";

/* ------------------------------------------------------------ settings */

export type DividerEdge = "right" | "top";
export const DIVIDER_EDGES: Record<DividerEdge, string> = {
    right: "Right edge",
    top: "Top edge",
};
export const AccountsSettingsContext = createContext<{ edge: DividerEdge }>({
    edge: "right",
});

/** The open binder's largest size: two pages side by side. */
export const accountsSize = { current: [1260, 800] as const };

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
const ROUND_PRICE = [1, 1, 1.08, 1.15, 1.2, 1.2];

interface RoundPlan {
    investments: { facility: FacilityId; count: number; cost: number }[];
    loan?: number;
    /** A repayment, split into what pays back the loan and its interest. */
    payment?: { n: number; of: number; principal: number; interest: number };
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
        payment: { n: 1, of: 2, principal: 25_000_000, interest: 10_000_000 },
        carbonTax: true,
    },
    4: {
        investments: [],
        payment: { n: 2, of: 2, principal: 25_000_000, interest: 10_000_000 },
        carbonTax: true,
    },
    5: { investments: [], carbonTax: true },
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
    "r5-invest": { round: 5, settled: 0, invested: false },
};

export interface RoundAccounts {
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
    /** The loan's lines, with each repayment split in two. */
    financingLines: { label: string; term: Term; value: number }[];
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
            amount: -(plan.payment.principal + plan.payment.interest),
            payment: plan.payment.n,
            payment_count: plan.payment.of,
            at_session_end: false,
        });
    const financingTotal = financing.reduce((s, l) => s + l.amount, 0);
    const net = operations - investmentTotal;
    const financingLines: RoundAccounts["financingLines"] = [];
    if (plan.loan && invested)
        financingLines.push({
            label: "Loan received",
            term: "loan",
            value: plan.loan,
        });
    if (plan.payment)
        financingLines.push(
            {
                label: `Loan repaid (${plan.payment.n} of ${plan.payment.of})`,
                term: "principal",
                value: -plan.payment.principal,
            },
            {
                label: "Interest on the loan",
                term: "interest",
                value: -plan.payment.interest,
            },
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
        financingLines,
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

/* ------------------------------------------------------------- the terms */

/** Words a player may not know, each explained where it appears. */
export const TERMS = {
    statement: "Where your cash came from and where it went during the Round.",
    start: "The cash you had when the Round began.",
    now: "The cash you have now: the cash at the start, plus everything below it.",
    end: "The cash you had when the Round ended: the cash at the start, plus everything below it.",
    operating:
        "Cash from running your facilities: the electricity they sold and bought, minus what it cost to run them.",
    facility:
        "What this facility type earned, after its own running costs. Note 1 breaks it down by season.",
    carbonTax:
        "Tax on the CO₂ your facilities emitted, minus your share of what every player paid, which comes back to you.",
    blackout:
        "The grid went down this Round, so every player loses a share of their operating income.",
    revenueTax: "A tax on revenue, charged in a Round a disaster hit.",
    excessFuel:
        "Fuel you bought beyond what your facilities burned. It went into your stock.",
    investing:
        "Cash spent on new facilities. Accountants call it capital expenditure, or capex.",
    fcf: "Cash from operating activities minus cash spent on new facilities: what your company made this Round, before any loan.",
    financing: "Cash borrowed, and paid back with interest.",
    loan: "The money the bank lent you.",
    principal: "The part of this repayment that pays back what you borrowed.",
    interest:
        "What the loan costs: you pay back more than you borrowed, and this is the difference.",
    note: "Notes give the detail behind a line of the statement.",
    sold: "Electricity this facility sold on the market.",
    bought: "Electricity this storage facility bought to store and sell later.",
    dumped: "Electricity this facility produced that nobody bought. Getting rid of it costs money.",
    om: "Operation and maintenance: what it costs to keep this facility running.",
    omFixed: "Paid whatever the facility produces.",
    omVariable: "Grows with the electricity the facility sells.",
    fuel: "The fuel this facility burned.",
    operatingIncome:
        "What your facilities earned, after their running costs, before any tax.",
    emitted: "The carbon tax on the CO₂ your facilities emitted.",
    share: "Your share of the carbon tax every player paid, which comes back to you.",
} as const;
type Term = keyof typeof TERMS;

/** The term that explains a row of Note 1. */
export function termOf(row: Pick<Row, "id">): Term | undefined {
    const id = row.id;
    if (id.startsWith("facility-")) return "facility";
    if (id === "operating") return "operatingIncome";
    if (id === "carbon-tax") return "carbonTax";
    if (id === "carbon-tax-emitted") return "emitted";
    if (id === "carbon-tax-share") return "share";
    if (id === "blackout-cost") return "blackout";
    if (id === "revenue-tax") return "revenueTax";
    if (id.startsWith("excess-fuel")) return "excessFuel";
    if (id === "cash-from-operations") return "operating";
    if (id.endsWith("-om-fixed")) return "omFixed";
    if (id.endsWith("-om-variable")) return "omVariable";
    if (id.endsWith("-om")) return "om";
    if (id.endsWith("-sold")) return "sold";
    if (id.endsWith("-bought")) return "bought";
    if (id.endsWith("-dumped")) return "dumped";
    if (id.includes("-fuel")) return "fuel";
    return undefined;
}

/**
 * A word or figure with something to say on hover: a dotted underline, and the
 * explanation in a tooltip.
 */
function Hint({ tip, children }: { tip?: ReactNode; children: ReactNode }) {
    if (!tip) return <>{children}</>;
    return (
        <Tooltip>
            <TooltipTrigger asChild>
                <button
                    type="button"
                    className="cursor-help bg-transparent p-0 text-left font-[inherit] text-inherit underline decoration-[#23352a]/30 decoration-dotted underline-offset-[3px] outline-none focus-visible:rounded-sm focus-visible:ring-2 focus-visible:ring-[#2f5d46]"
                >
                    {children}
                </button>
            </TooltipTrigger>
            <TooltipContent className="max-w-64 text-[13px] leading-snug">
                {tip}
            </TooltipContent>
        </Tooltip>
    );
}

/* ----------------------------------------------------------- formatting */

const INK = "text-[#23352a]";
const MUTED = "text-[#23352a]/60";
const RULE = "border-[#23352a]/15";
const NEGATIVE = "text-[#a8322a]";
const PAPER = "#fbfaf5";
/** Every divider is the same plain card: Rounds have no colours of their own. */
const DIVIDER = "#e6e1cf";

/** Thousands of coins, grouped with an apostrophe: 7'620'000 → "7'620". */
function thousands(value: number): string {
    return Math.round(Math.abs(value) / 1000)
        .toString()
        .replace(/\B(?=(\d{3})+(?!\d))/g, "'");
}

/**
 * An amount filling its cell: the minus sign at the left edge, the digits at
 * the right, both red when negative.
 */
function Figure({ value }: { value: number }) {
    const negative = Math.round(value / 1000) < 0;
    return (
        <span
            className={cn(
                "flex w-full justify-between gap-1 tabular-nums",
                negative && NEGATIVE,
            )}
        >
            <span aria-hidden>{negative ? "−" : ""}</span>
            <span>
                {negative ? <span className="sr-only">minus </span> : null}
                {thousands(value)}
            </span>
        </span>
    );
}

/* ------------------------------------------------------------- on the desk */

/** A ring binder seen from above, with a divider tab per Round. */
export function AccountsFace({ moment }: { moment: MomentId }) {
    const rounds = accountsAt(moment);
    return (
        <div className="relative size-full">
            {/* Dividers, peeking out on the right. */}
            {rounds.map((r, i) => (
                <span
                    key={r.sheet.round}
                    className="absolute right-0 h-[22%] w-4 rounded-r-[3px] shadow-[1px_1px_1px_rgba(0,0,0,0.25)]"
                    style={{ top: `${10 + i * 22}%`, background: DIVIDER }}
                />
            ))}
            <div className="absolute inset-y-0 right-3 left-0 flex overflow-hidden rounded-[4px] bg-[#2c4a3a] shadow-[inset_0_0_0_1px_rgba(255,255,255,0.06)]">
                <div className="w-5 shrink-0 bg-[#223b2e]" />
                <div className="flex-1 p-3">
                    {/* Only its name: the label is written once. */}
                    <p
                        className="rounded-[2px] px-2 py-1.5 font-titles text-[16px] leading-tight font-semibold text-[#23352a] shadow-sm"
                        style={{ background: PAPER }}
                    >
                        Accounts
                    </p>
                </div>
            </div>
        </div>
    );
}

/* -------------------------------------------------------------- picked up */

/** Below this width the binder shows one page instead of two. */
const SPREAD_WIDTH = 1000;

function useSize<T extends HTMLElement>() {
    const ref = useRef<T>(null);
    const [size, setSize] = useState({ width: 0, height: 0 });
    useLayoutEffect(() => {
        const element = ref.current;
        if (!element) return;
        const observer = new ResizeObserver(() =>
            setSize({
                width: element.clientWidth,
                height: element.clientHeight,
            }),
        );
        observer.observe(element);
        return () => observer.disconnect();
    }, []);
    return [ref, size] as const;
}

export function AccountsContents({ moment }: { moment: MomentId }) {
    const { edge } = useContext(AccountsSettingsContext);
    const rounds = accountsAt(moment);
    const liveRound = rounds.at(-1)?.sheet.round ?? 1;
    // It opens on the Round the session is in, at its statement.
    const [picked, setPicked] = useState<number | null>(null);
    const [leaf, setLeaf] = useState(0);
    const [seen, setSeen] = useState(moment);
    if (seen !== moment) {
        setSeen(moment);
        setPicked(null);
        setLeaf(0);
    }
    const [bodyRef, body] = useSize<HTMLDivElement>();
    const round = Math.min(picked ?? liveRound, liveRound);
    const accounts = rounds.find((r) => r.sheet.round === round);
    if (!accounts) return null;

    const spread = body.width >= SPREAD_WIDTH;
    // The room a page has, inside its margins, for Note 1's rows.
    const noteLeaves = paginate(noteRows(accounts), body.height - 150);
    const leaves: ReactNode[] = [
        <StatementPage
            key="statement"
            accounts={accounts}
            toNote={() => setLeaf(spread ? 0 : 1)}
        />,
        ...noteLeaves.map((rows, i) => (
            <NotePage
                key={rows[0]!.id}
                accounts={accounts}
                rows={rows}
                continued={i > 0}
            />
        )),
    ];
    // A spread starts on an even leaf: the statement faces Note 1.
    const first = spread ? leaf - (leaf % 2) : leaf;
    const shown = spread ? [first, first + 1] : [first];
    const last = leaves.length - 1;
    const back = first > 0 ? () => setLeaf(first - (spread ? 2 : 1)) : null;
    const forward =
        shown.at(-1)! < last ? () => setLeaf(first + (spread ? 2 : 1)) : null;

    const dividers = (
        <Dividers
            rounds={rounds}
            selected={round}
            onPick={(r) => {
                setPicked(r);
                setLeaf(0);
            }}
            edge={edge}
        />
    );

    return (
        <div
            className={cn(
                "flex size-full min-h-0 px-3 pb-3",
                edge === "right" ? "flex-row" : "flex-col",
            )}
        >
            {edge === "top" ? dividers : null}
            <div
                ref={bodyRef}
                className={cn("relative flex min-h-0 min-w-0 flex-1", INK)}
            >
                {body.width === 0
                    ? null
                    : shown.map((index, i) => (
                          <Page
                              key={index}
                              number={index + 1}
                              // The rings are between two pages, or on the left
                              // edge of one.
                              holes={spread && i === 0 ? "right" : "left"}
                              back={i === 0 ? back : null}
                              forward={i === shown.length - 1 ? forward : null}
                          >
                              {leaves[index] ?? null}
                          </Page>
                      ))}
                {spread && body.width > 0 ? <Rings /> : null}
            </div>
            {edge === "right" ? dividers : null}
        </div>
    );
}

/** A page of the binder: paper, holes on its ring side, corners to turn. */
function Page({
    number,
    holes,
    back,
    forward,
    children,
}: {
    number: number;
    holes: "left" | "right";
    back: (() => void) | null;
    forward: (() => void) | null;
    children: ReactNode;
}) {
    return (
        <div
            className={cn(
                "relative min-w-0 flex-1 overflow-hidden rounded-[2px] shadow-[0_1px_3px_rgba(0,0,0,0.3)]",
                holes === "left" ? "pl-14 pr-9" : "pr-14 pl-9",
            )}
            style={{ background: PAPER }}
        >
            <Holes side={holes} />
            <div className="h-full pt-7 pb-12">{children}</div>
            <p
                className={cn(
                    "absolute inset-x-0 bottom-4 text-center text-[12px]",
                    MUTED,
                )}
            >
                {number}
            </p>
            {back ? <Corner side="left" onClick={back} /> : null}
            {forward ? <Corner side="right" onClick={forward} /> : null}
        </div>
    );
}

/** A dog-eared corner that turns the page. */
function Corner({
    side,
    onClick,
}: {
    side: "left" | "right";
    onClick: () => void;
}) {
    return (
        <button
            type="button"
            onClick={onClick}
            aria-label={side === "right" ? "Turn the page" : "Turn back"}
            className={cn(
                "group absolute bottom-0 flex cursor-pointer items-end gap-2 p-0 text-[13px] font-semibold text-[#2f5d46] outline-none focus-visible:ring-2 focus-visible:ring-[#2f5d46]",
                side === "right"
                    ? "right-0 flex-row"
                    : "left-0 flex-row-reverse",
            )}
        >
            <span className="mb-3 opacity-80 group-hover:opacity-100">
                {side === "right" ? "Turn the page" : "Turn back"}
            </span>
            <span
                className={cn(
                    "size-9 transition-[width,height] group-hover:size-11",
                    side === "right"
                        ? "bg-[linear-gradient(315deg,#86a07a_50%,#e9e5d6_50%)] shadow-[-2px_-2px_3px_rgba(0,0,0,0.15)]"
                        : "bg-[linear-gradient(45deg,#86a07a_50%,#e9e5d6_50%)] shadow-[2px_-2px_3px_rgba(0,0,0,0.15)]",
                )}
            />
        </button>
    );
}

/** The punched holes along a page's ring side. */
function Holes({ side }: { side: "left" | "right" }) {
    return (
        <div
            aria-hidden
            className={cn(
                "pointer-events-none absolute inset-y-0 flex w-8 flex-col justify-evenly py-16",
                side === "left" ? "left-0" : "right-0",
            )}
        >
            {[0, 1, 2].map((i) => (
                <span
                    key={i}
                    className="relative mx-auto size-3.5 rounded-full bg-[#2c4a3a] shadow-[inset_0_1px_2px_rgba(0,0,0,0.6)]"
                >
                    {/* A lone page shows the ring through it at its edge. */}
                    {side === "left" ? (
                        <span className="absolute top-1/2 -left-3 h-1.5 w-5 -translate-y-1/2 rounded-full bg-[linear-gradient(#e8ebe6,#9aa59c)]" />
                    ) : null}
                </span>
            ))}
        </div>
    );
}

/**
 * The ring mechanism between two pages: a metal bar on the spine with three
 * rings, each through both pages' holes.
 */
function Rings() {
    return (
        <div
            aria-hidden
            className="pointer-events-none absolute inset-y-6 left-1/2 w-16 -translate-x-1/2"
        >
            <div className="absolute inset-y-0 left-1/2 w-5 -translate-x-1/2 rounded-[3px] bg-[linear-gradient(90deg,#9aa59c,#eef0ec_45%,#b8c0b9)] shadow-[0_1px_3px_rgba(0,0,0,0.4)]" />
            <div className="absolute inset-0 flex flex-col justify-evenly py-10">
                {[0, 1, 2].map((i) => (
                    <span
                        key={i}
                        className="h-3 w-full rounded-full border-2 border-[#8d978f] bg-[linear-gradient(#f1f3ef,#a5afa7)] shadow-sm"
                    />
                ))}
            </div>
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
                            "relative flex cursor-pointer items-center font-titles text-[15px] font-semibold text-[#23352a] outline-none focus-visible:ring-2 focus-visible:ring-[#f7f4ea]",
                            edge === "right"
                                ? "h-24 w-9 justify-center rounded-r-[5px] [writing-mode:vertical-rl]"
                                : "h-9 rounded-t-[5px] px-4",
                            on
                                ? edge === "right"
                                    ? "-ml-px w-10 shadow-[2px_1px_2px_rgba(0,0,0,0.3)]"
                                    : "-mb-px h-10 shadow-[0_-1px_2px_rgba(0,0,0,0.3)]"
                                : "brightness-90 hover:brightness-100",
                        )}
                        style={{ background: DIVIDER }}
                    >
                        Round {r.sheet.round}
                    </button>
                );
            })}
        </div>
    );
}

/* ---------------------------------------------------------- the statement */

interface Line {
    /** Unique on the page: the section, then the label. */
    id?: string;
    kind: "heading" | "line" | "note" | "subtotal" | "fcf" | "cash";
    label: string;
    term?: Term;
    /** Null leaves the amount blank: not known yet. */
    value?: number | null;
    /** The waterfall's bar: a change on the running cash, or cash from zero. */
    bar?: { from: number; to: number };
}

/** The statement, top to bottom, from the cash at the start to the cash now. */
function statementLines(accounts: RoundAccounts): Line[] {
    const { sheet } = accounts;
    const lines: Line[] = [];
    let running = accounts.cashAtStart;
    const change = (label: string, value: number, term?: Term) => {
        lines.push({
            kind: "line",
            label,
            term,
            value,
            bar: { from: running, to: running + value },
        });
        running += value;
    };
    const waiting = accounts.live && !accounts.trading && !accounts.closed;

    lines.push({
        kind: "cash",
        label: "Cash at the start of the Round",
        term: "start",
        value: accounts.cashAtStart,
        bar: { from: 0, to: accounts.cashAtStart },
    });

    lines.push({
        kind: "heading",
        label: "Operating activities",
        term: "operating",
    });
    if (sheet.total) {
        const total = sheet.total;
        for (const row of balanceSheetRows(sheet, true)) {
            if (row.level !== 0 || row.kind !== "line") continue;
            if (["investments", "financing"].includes(row.id)) continue;
            const value = row.roundAmount ?? row.cell(total).amount ?? 0;
            const label =
                row.id === "blackout-cost" ? "Blackout cost" : row.label;
            change(label, value, termOf(row));
        }
    } else
        lines.push({
            kind: "note",
            label: "Added as each season is settled.",
        });
    lines.push({
        kind: "subtotal",
        label: "Cash from operating activities",
        value: sheet.total ? accounts.operations : null,
    });

    lines.push({
        kind: "heading",
        label: "Investing activities",
        term: "investing",
    });
    if (waiting && sheet.investments.length === 0)
        lines.push({
            kind: "note",
            label: "Added when the Investment phase ends.",
        });
    else if (sheet.investments.length === 0)
        lines.push({ kind: "note", label: "Nothing bought this Round." });
    for (const line of sheet.investments)
        change(`${line.name} ×${line.count}`, -line.cost);
    const invested = !(waiting && sheet.investments.length === 0);
    lines.push({
        kind: "subtotal",
        label: "Cash from investing activities",
        value: invested ? -sheet.investment_total : null,
    });

    lines.push({
        kind: "fcf",
        label: "Free cash flow",
        term: "fcf",
        value: sheet.total || invested ? sheet.net_profit : null,
    });

    lines.push({
        kind: "heading",
        label: "Financing activities",
        term: "financing",
    });
    const pending = waiting && accounts.financingLines.length === 0;
    if (pending)
        lines.push({
            kind: "note",
            label: "Added when the Investment phase ends.",
        });
    else if (accounts.financingLines.length === 0)
        lines.push({ kind: "note", label: "No loan." });
    for (const line of accounts.financingLines)
        change(line.label, line.value, line.term);
    lines.push({
        kind: "subtotal",
        label: "Cash from financing activities",
        value: pending ? null : sheet.financing_total,
    });

    lines.push({
        kind: "cash",
        label: accounts.closed ? "Cash at the end of the Round" : "Cash now",
        term: accounts.closed ? "end" : "now",
        value: accounts.cashAtEnd,
        bar: { from: 0, to: accounts.cashAtEnd },
    });
    let section = "";
    for (const line of lines) {
        if (line.kind === "heading") section = line.label;
        line.id = `${section}/${line.kind}/${line.label}`;
    }
    return lines;
}

function StatementPage({
    accounts,
    toNote,
}: {
    accounts: RoundAccounts;
    toNote: () => void;
}) {
    const lines = statementLines(accounts);
    const ends = lines.flatMap((l) => (l.bar ? [l.bar.from, l.bar.to] : []));
    const high = Math.max(1, ...ends);
    const low = Math.min(0, ...ends);
    const at = (value: number) => ((value - low) / (high - low)) * 100;

    return (
        <div className="flex h-full flex-col">
            <PageTitle
                title={<Hint tip={TERMS.statement}>Cash flow statement</Hint>}
                subtitle={`Round ${accounts.sheet.round}, in thousands of coins`}
            />
            <table className="mt-5 w-full border-collapse text-[14px]">
                <colgroup>
                    <col />
                    <col className="w-[38%]" />
                    <col className="w-28" />
                </colgroup>
                <thead>
                    <tr className="border-b-2 border-[#23352a]/60">
                        <th />
                        <th />
                        <th
                            scope="col"
                            className="pb-1 text-right font-semibold"
                        >
                            {accounts.closed
                                ? `Round ${accounts.sheet.round}`
                                : "So far"}
                        </th>
                    </tr>
                </thead>
                <tbody>
                    {lines.map((line) => (
                        <tr
                            key={line.id}
                            className={cn(
                                line.kind === "heading"
                                    ? "h-8 align-bottom"
                                    : "h-[25px]",
                                (line.kind === "line" ||
                                    line.kind === "note") &&
                                    cn("border-b", RULE),
                                line.kind === "subtotal" &&
                                    "border-b border-t border-t-[#23352a]/50 border-b-transparent",
                                (line.kind === "fcf" || line.kind === "cash") &&
                                    "border-t-[3px] border-double border-[#23352a]/70",
                            )}
                        >
                            <th
                                scope="row"
                                className={cn(
                                    "pr-3 text-left whitespace-nowrap",
                                    line.kind === "heading" &&
                                        "pb-0.5 font-titles text-[16px] font-semibold",
                                    line.kind === "line" && "pl-4 font-normal",
                                    line.kind === "note" &&
                                        cn("pl-4 font-normal", MUTED),
                                    line.kind === "subtotal" &&
                                        "pl-4 font-semibold",
                                    (line.kind === "fcf" ||
                                        line.kind === "cash") &&
                                        "font-bold",
                                )}
                            >
                                <Hint tip={line.term && TERMS[line.term]}>
                                    {line.label}
                                </Hint>
                                {line.kind === "heading" &&
                                line.term === "operating" &&
                                accounts.sheet.total ? (
                                    <button
                                        type="button"
                                        onClick={toNote}
                                        className="ml-2 cursor-pointer font-sans text-[12px] font-semibold text-[#2f5d46] underline decoration-[#2f5d46]/40 underline-offset-2"
                                    >
                                        Note 1
                                    </button>
                                ) : null}
                            </th>
                            <td className="px-3">
                                <div className="relative h-[25px]">
                                    {line.bar ? (
                                        <span
                                            aria-hidden
                                            className={cn(
                                                "absolute top-1/2 h-2.5 -translate-y-1/2 rounded-[2px]",
                                                line.kind === "cash"
                                                    ? "bg-[#23352a]"
                                                    : line.bar.to >=
                                                        line.bar.from
                                                      ? "bg-[#6d9f78]"
                                                      : "bg-[#d49a86]",
                                            )}
                                            style={{
                                                left: `${at(Math.min(line.bar.from, line.bar.to))}%`,
                                                width: `${Math.max(0.5, Math.abs(at(line.bar.to) - at(line.bar.from)))}%`,
                                            }}
                                        />
                                    ) : null}
                                </div>
                            </td>
                            <td
                                className={cn(
                                    "text-right",
                                    line.kind !== "line" && "font-semibold",
                                    (line.kind === "fcf" ||
                                        line.kind === "cash") &&
                                        "font-bold",
                                )}
                            >
                                {line.value === undefined ||
                                line.value === null ? null : (
                                    <Figure value={line.value} />
                                )}
                            </td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}

function PageTitle({
    title,
    subtitle,
}: {
    title: ReactNode;
    subtitle: string;
}) {
    return (
        <header>
            <h2 className="font-titles text-[26px] leading-tight font-semibold">
                {title}
            </h2>
            <p className={cn("text-[14px]", MUTED)}>{subtitle}</p>
        </header>
    );
}

/* ---------------------------------------------------------------- Note 1 */

const ROW_HEIGHT = { 0: 25, 1: 25, 2: 21 } as const;

/** Note 1's rows: the operating detail, down to the cash it brought in. */
function noteRows(accounts: RoundAccounts): Row[] {
    const { sheet } = accounts;
    if (!sheet.total) return [];
    const all = balanceSheetRows(sheet, true);
    const rows = all.slice(
        0,
        all.findIndex((row) => row.id === "investments"),
    );
    rows.push({
        id: "cash-from-operations",
        label: "Cash from operating activities",
        level: 0,
        kind: "total",
        cell: (p: PeriodSheet) => ({
            amount: p.operating_income - p.carbon_tax,
        }),
        roundAmount: accounts.operations,
    });
    return rows;
}

/** Cuts the rows into leaves, each as tall as a page has room for. */
function paginate(rows: Row[], room: number): Row[][] {
    if (rows.length === 0) return [];
    const leaves: Row[][] = [[]];
    let used = 0;
    for (const row of rows) {
        const height = ROW_HEIGHT[row.level];
        // A facility's first row does not start at the foot of a page.
        const keep = row.level === 0 && row.kind === "line" ? 3 * 25 : height;
        if (used + keep > room && leaves.at(-1)!.length > 0) {
            leaves.push([]);
            used = 0;
        }
        leaves.at(-1)!.push(row);
        used += height;
    }
    return leaves;
}

function NotePage({
    accounts,
    rows,
    continued,
}: {
    accounts: RoundAccounts;
    rows: Row[];
    continued: boolean;
}) {
    const { sheet } = accounts;
    return (
        <div className="flex h-full flex-col">
            <PageTitle
                title={
                    <>
                        <Hint tip={TERMS.note}>Note 1</Hint>
                        {continued ? ", continued" : null}
                    </>
                }
                subtitle="Operating activities by facility and season, in thousands of coins"
            />
            <table className="mt-5 w-full table-fixed border-collapse text-[13px]">
                <colgroup>
                    <col className="w-[38%]" />
                </colgroup>
                <thead>
                    <tr className="h-[25px] border-b-2 border-[#23352a]/60">
                        <th />
                        {sheet.seasons.map((s) => (
                            <th
                                key={s.season}
                                scope="col"
                                className={cn(
                                    "pl-3 text-right font-semibold",
                                    s.status !== "settled" && MUTED,
                                )}
                            >
                                {s.blackout_count > 0 ? (
                                    <Hint tip="The grid went down this season.">
                                        {SEASON_LABELS[s.season]}
                                        <span
                                            className={cn("ml-0.5", NEGATIVE)}
                                        >
                                            ⚡︎
                                        </span>
                                    </Hint>
                                ) : (
                                    SEASON_LABELS[s.season]
                                )}
                            </th>
                        ))}
                        <th
                            scope="col"
                            className="bg-[#23352a]/[0.05] px-2 text-right font-semibold"
                        >
                            {accounts.closed
                                ? `Round ${sheet.round}`
                                : "So far"}
                        </th>
                    </tr>
                </thead>
                <tbody>
                    {rows.map((row) => (
                        <NoteRow key={row.id} row={row} sheet={sheet} />
                    ))}
                </tbody>
            </table>
        </div>
    );
}

function NoteRow({ row, sheet }: { row: Row; sheet: BalanceSheet }) {
    const roundCell =
        row.roundAmount !== undefined
            ? { amount: row.roundAmount }
            : sheet.total
              ? row.cell(sheet.total)
              : null;
    const term = termOf(row);
    return (
        <tr
            style={{ height: ROW_HEIGHT[row.level] }}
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
                    "truncate pr-2 text-left",
                    row.level === 0
                        ? row.kind === "line"
                            ? "font-semibold"
                            : "font-bold"
                        : "font-normal",
                    row.level === 1 && "pl-4",
                    row.level === 2 && cn("pl-8 text-[12px]", MUTED),
                )}
            >
                <Hint tip={term && TERMS[term]}>{row.label}</Hint>
            </th>
            {sheet.seasons.map((s) => (
                <td key={s.season} className="pl-3">
                    {s.sheet && row.roundAmount === undefined ? (
                        <CellFigure row={row} cell={row.cell(s.sheet)} />
                    ) : null}
                </td>
            ))}
            <td
                className={cn(
                    "bg-[#23352a]/[0.05] px-2",
                    row.level === 0 && "font-semibold",
                )}
            >
                {roundCell && roundCell.amount !== null ? (
                    <CellFigure row={row} cell={roundCell} />
                ) : null}
            </td>
        </tr>
    );
}

/** An amount in Note 1, with its volume and rate on hover where it has them. */
function CellFigure({
    row,
    cell,
}: {
    row: Row;
    cell: ReturnType<Row["cell"]>;
}) {
    if (cell.amount === null) return null;
    const names = row.unit ? UNIT_NAMES[row.unit] : null;
    const volume =
        cell.volume === undefined
            ? null
            : row.unit === "fuel"
              ? formatFuelVolume(cell.volume)
              : Math.round(cell.volume)
                    .toString()
                    .replace(/\B(?=(\d{3})+(?!\d))/g, "'");
    const tip =
        names && volume !== null ? (
            <>
                {volume} {names.volume}
                {cell.rate !== undefined
                    ? ` × ${cell.rate.toFixed(cell.rate < 10 ? 2 : 0)} ${names.rate}`
                    : ""}
            </>
        ) : undefined;
    if (!tip) return <Figure value={cell.amount} />;
    return (
        <Tooltip>
            <TooltipTrigger asChild>
                <button
                    type="button"
                    className="block w-full cursor-help bg-transparent p-0 font-[inherit] text-inherit underline decoration-[#23352a]/30 decoration-dotted underline-offset-[3px] outline-none focus-visible:ring-2 focus-visible:ring-[#2f5d46]"
                >
                    <Figure value={cell.amount} />
                </button>
            </TooltipTrigger>
            <TooltipContent className="text-[13px]">{tip}</TooltipContent>
        </Tooltip>
    );
}
