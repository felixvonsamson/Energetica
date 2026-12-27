/**
 * PROTOTYPE (#1458, #1571) — throwaway. Three layouts for the price sheet, so a
 * player with many facility types can set every price, and order fuel, without
 * scrolling on a laptop with the tablet open beside the sheet. Switch them from
 * the prototype bar ("Sheet").
 *
 * - A, Ledger: one line per facility, storage's buy price in a second column,
 *   fuel as a small table at the foot with last season in pencil.
 * - B, Price tags: a tag per facility in two columns, storage tags twice as tall,
 *   and the fuel order form a slip stapled to the right.
 * - C, Ladder: every price on one shared axis from the floor to the ceiling, so
 *   the player sees their own merit order; fuel is on the back of the sheet.
 *
 * Nothing is sent: prices and fuel orders live in the desk's fake game state.
 * The fuel figures are made up.
 */

import { formatPower } from "@energetica/core/format-utils";
import {
    isStorage,
    workshopFacilityColor,
    workshopFacilityImages,
} from "@energetica/facility-cards/lib/workshop-facilities";
import { cn } from "@energetica/ui/lib/utils";
import { ArrowUpRight } from "lucide-react";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";

import type {
    Facility,
    FacilityId,
    Game,
} from "@/components/desk-prototype/objects";
import { workshopFuelImages } from "@/lib/workshop-fuel";

export type SheetVariant = "A" | "B" | "C";
export const SHEET_VARIANTS: Record<SheetVariant, string> = {
    A: "Ledger",
    B: "Price tags",
    C: "Ladder",
};

/** The sheet's open size per variant, at most; the desk fits it to the room. */
export const SHEET_SIZES: Record<SheetVariant, readonly [number, number]> = {
    A: [420, 680],
    B: [600, 680],
    C: [460, 720],
};

export const FLOOR = -25;
export const CEILING = 1000;

export interface SheetState {
    sell: Partial<Record<FacilityId, number>>;
    buy: Partial<Record<FacilityId, number>>;
    /** Fuel to buy when the window closes, in the field's unit. */
    fuel: Record<FuelId, number>;
}

export const START_SHEET: SheetState = {
    sell: {
        gas_burner: 95,
        onshore_wind_turbine: 12,
        offshore_wind_turbine: 10,
        coal_burner: 70,
        pv_solar: 5,
        nuclear_reactor: 22,
        small_water_dam: 60,
        combined_cycle: 82,
        lithium_ion_batteries: 140,
    },
    buy: { lithium_ion_batteries: 35 },
    fuel: { gas: 2.2, coal: 4.5, uranium: 0 },
};

type FuelId = "gas" | "coal" | "uranium";
interface FakeFuel {
    id: FuelId;
    name: string;
    unit: string;
    priceUnit: string;
    price: number;
    change: number;
    shocked: boolean;
    stock: number;
    max: number;
    lastUsed: number;
    lastBought: number;
    /** Ran out last season. */
    ranOut: boolean;
}

const FUELS: FakeFuel[] = [
    {
        id: "gas",
        name: "Gas",
        unit: "kt",
        priceUnit: "/t",
        price: 480,
        change: 0.18,
        shocked: true,
        stock: 1.2,
        max: 3.4,
        lastUsed: 2.9,
        lastBought: 3.0,
        ranOut: false,
    },
    {
        id: "coal",
        name: "Coal",
        unit: "kt",
        priceUnit: "/t",
        price: 92,
        change: -0.03,
        shocked: false,
        stock: 0.3,
        max: 4.8,
        lastUsed: 4.1,
        lastBought: 3.5,
        ranOut: true,
    },
    {
        id: "uranium",
        name: "Uranium",
        unit: "kg",
        priceUnit: "/kg",
        price: 1_900,
        change: 0.02,
        shocked: false,
        stock: 40,
        max: 36,
        lastUsed: 34,
        lastBought: 40,
        ranOut: false,
    },
];

// The sheet keeps its own colours, like the other papers on the desk.
const INK = "#23352a";
const RULE = "border-[#23352a]/20";
const FIELD =
    "rounded-[4px] border-2 border-[#2f5d46] bg-white text-right font-mono font-bold text-[#23352a] outline-none focus-visible:ring-2 focus-visible:ring-[#2f5d46] aria-invalid:border-[#b3261e] aria-invalid:ring-[#b3261e]/40";

interface Row {
    id: FacilityId;
    facility: Facility | undefined;
    name: string;
    count: number;
    storage: boolean;
    power: number;
}

function rowsOf(game: Game): Row[] {
    const rows = Object.entries(game.fleet)
        .filter(([, n]) => n > 0)
        .map(([id, count]) => {
            const facility = game.facilities.find((f) => f.id === id);
            return {
                id: id as FacilityId,
                facility,
                name: facility?.name ?? id,
                count,
                storage: facility ? isStorage(facility) : false,
                power: (facility?.base_power_generation ?? 0) * count,
            };
        });
    // Generators first, storage last, as in the brochure.
    return rows.sort((a, b) => Number(a.storage) - Number(b.storage));
}

const sellOf = (game: Game, id: FacilityId) => game.sheet.sell[id] ?? 50;
const buyOf = (game: Game, id: FacilityId) => game.sheet.buy[id] ?? 20;

export function PriceSheet({ game }: { game: Game }) {
    switch (game.sheetVariant) {
        case "A":
            return <Ledger game={game} />;
        case "B":
            return <Tags game={game} />;
        case "C":
            return <Ladder game={game} />;
    }
}

/* ---------------------------------------------------------- shared bits */

function Header({
    small = false,
    children,
}: {
    small?: boolean;
    children?: ReactNode;
}) {
    return (
        <div className="flex items-center justify-between gap-3">
            <h2
                className={cn(
                    "font-titles leading-tight font-semibold",
                    small ? "text-[19px]" : "text-[22px]",
                )}
            >
                Your prices
            </h2>
            {children}
        </div>
    );
}

/** A price field. Out-of-range values show red but are kept, as typed. */
function PriceInput({
    value,
    onChange,
    label,
    className,
}: {
    value: number;
    onChange: (price: number) => void;
    label: string;
    className?: string;
}) {
    const [draft, setDraft] = useState<string | null>(null);
    const text = draft ?? String(value);
    const number = Number(text);
    const bad =
        text.trim() === "" ||
        !Number.isFinite(number) ||
        number < FLOOR ||
        number > CEILING;
    return (
        <input
            aria-label={label}
            type="text"
            inputMode="decimal"
            value={text}
            aria-invalid={bad}
            onChange={(event) => {
                setDraft(event.target.value);
                const typed = Number(event.target.value);
                if (
                    event.target.value.trim() !== "" &&
                    Number.isFinite(typed) &&
                    typed >= FLOOR &&
                    typed <= CEILING
                )
                    onChange(typed);
            }}
            onBlur={() => setDraft(null)}
            onKeyDown={(event) => {
                if (event.key === "Enter") event.currentTarget.blur();
            }}
            className={cn(FIELD, className)}
        />
    );
}

function Swatch({ id }: { id: FacilityId }) {
    return (
        <span
            className="size-2.5 shrink-0 rounded-[2px]"
            style={{ backgroundColor: workshopFacilityColor(id) }}
        />
    );
}

function Change({ fuel }: { fuel: FakeFuel }) {
    const pct = `${fuel.change > 0 ? "+" : ""}${Math.round(fuel.change * 100)}%`;
    return (
        <span
            className={cn(
                "text-[11px] font-semibold",
                fuel.shocked
                    ? "text-[#b3261e]"
                    : fuel.change > 0
                      ? "text-[#8a5a00]"
                      : "text-[#2f5d46]",
            )}
            title={fuel.shocked ? "A price shock landed this season" : ""}
        >
            {pct}
            {fuel.shocked ? " shock" : ""}
        </span>
    );
}

/** Only the fuels the player's fleet burns can be ordered. */
function burns(game: Game, fuel: FuelId) {
    return Object.entries(game.fleet).some(
        ([id, n]) =>
            n > 0 &&
            game.facilities.find((f) => f.id === id)?.fuel_type === fuel,
    );
}

/** Tonnes come in steps of 0.1 kt, uranium in whole kg. */
const fuelStep = (fuel: FakeFuel) => (fuel.unit === "kg" ? 1 : 0.1);
const fuelText = (value: number, fuel: FakeFuel) =>
    fuel.unit === "kg" ? String(Math.round(value)) : value.toFixed(1);
/** The most the bar can show, so the most that can be dragged to. */
const fuelScale = (fuel: FakeFuel) =>
    Math.max(fuel.max * 1.6, fuel.stock * 1.25);
const snapFuel = (value: number, fuel: FakeFuel) => {
    const most = fuelScale(fuel) - fuel.stock;
    const clamped = Math.min(most, Math.max(0, value));
    return Number(
        (Math.round(clamped / fuelStep(fuel)) * fuelStep(fuel)).toFixed(1),
    );
};

function FuelInput({ game, fuel }: { game: Game; fuel: FakeFuel }) {
    const [draft, setDraft] = useState<string | null>(null);
    return (
        <span className="inline-flex items-center gap-1">
            <input
                aria-label={`${fuel.name} to buy, in ${fuel.unit}`}
                type="text"
                inputMode="decimal"
                value={draft ?? fuelText(game.sheet.fuel[fuel.id], fuel)}
                onChange={(event) => {
                    setDraft(event.target.value);
                    const typed = Number(event.target.value);
                    if (Number.isFinite(typed) && typed >= 0)
                        game.setSheet((sheet) => ({
                            ...sheet,
                            fuel: { ...sheet.fuel, [fuel.id]: typed },
                        }));
                }}
                onBlur={() => setDraft(null)}
                onKeyDown={(event) => {
                    if (event.key === "Enter") event.currentTarget.blur();
                }}
                className={cn(FIELD, "h-7 w-14 px-1.5 text-[13px]")}
            />
            <span className="w-4 text-[11px]">{fuel.unit}</span>
        </span>
    );
}

/* ------------------------------------------------------------- A: ledger */

function Ledger({ game }: { game: Game }) {
    const rows = rowsOf(game);
    const hasStorage = rows.some((row) => row.storage);
    return (
        <div className="flex h-full flex-col px-5 pb-4">
            <Header small />
            <div
                className={cn(
                    "mt-2 grid items-center gap-x-2 border-b-2 pb-1 text-[11px] font-semibold tracking-wide uppercase",
                    hasStorage
                        ? "grid-cols-[1fr_92px_92px]"
                        : "grid-cols-[1fr_92px]",
                )}
                style={{ borderColor: INK }}
            >
                <span>Facility</span>
                <span className="text-right">Sell at (/MWh)</span>
                {hasStorage ? (
                    <span className="text-right">Buy at (/MWh)</span>
                ) : null}
            </div>
            <ul className="min-h-0">
                {rows.map((row) => (
                    <li
                        key={row.id}
                        className={cn(
                            "grid items-center gap-x-2 border-b py-[5px]",
                            RULE,
                            hasStorage
                                ? "grid-cols-[1fr_92px_92px]"
                                : "grid-cols-[1fr_92px]",
                        )}
                    >
                        <span className="flex min-w-0 items-center gap-2">
                            <Swatch id={row.id} />
                            <span className="truncate text-[14px] leading-tight font-semibold">
                                {row.name}
                            </span>
                            <span className="text-[11px] whitespace-nowrap opacity-70">
                                {formatPower(row.power)}
                            </span>
                        </span>
                        <PriceInput
                            label={`${row.name}, sell at`}
                            value={sellOf(game, row.id)}
                            onChange={(price) => game.setSell(row.id, price)}
                            className="h-7 w-full px-1.5 text-[14px]"
                        />
                        {row.storage ? (
                            <PriceInput
                                label={`${row.name}, buy at`}
                                value={buyOf(game, row.id)}
                                onChange={(price) => game.setBuy(row.id, price)}
                                className="h-7 w-full px-1.5 text-[14px]"
                            />
                        ) : hasStorage ? (
                            <span className="text-center text-[11px] opacity-40">
                                —
                            </span>
                        ) : null}
                    </li>
                ))}
            </ul>
            {rows
                .filter(
                    (row) =>
                        row.storage &&
                        sellOf(game, row.id) <= buyOf(game, row.id),
                )
                .map((row) => (
                    <p key={row.id} className="mt-1 text-[12px] text-[#8a5a00]">
                        {row.name} sells no higher than it buys: you may lose
                        money storing.
                    </p>
                ))}

            <div className="mt-auto pt-3">
                <div
                    className="grid grid-cols-[1fr_auto_auto_auto] items-end gap-x-3 border-b-2 pb-1 text-[11px] font-semibold tracking-wide uppercase"
                    style={{ borderColor: INK }}
                >
                    <span>Fuel</span>
                    <span className="text-right">Price</span>
                    <span className="text-right">In stock</span>
                    <span className="w-[84px] text-right">Buy</span>
                </div>
                {FUELS.map((fuel) => (
                    <div
                        key={fuel.id}
                        className={cn(
                            "grid grid-cols-[1fr_auto_auto_auto] items-center gap-x-3 border-b py-1",
                            RULE,
                        )}
                    >
                        <span className="text-[14px] font-semibold">
                            {fuel.name}
                        </span>
                        <span className="text-right text-[13px] whitespace-nowrap">
                            {fuel.price.toLocaleString("en")}
                            {fuel.priceUnit} <Change fuel={fuel} />
                        </span>
                        <span className="text-right text-[13px] whitespace-nowrap">
                            {burns(game, fuel.id)
                                ? `${fuel.stock} ${fuel.unit}`
                                : ""}
                        </span>
                        <span className="w-[84px] text-right">
                            {burns(game, fuel.id) ? (
                                <FuelInput game={game} fuel={fuel} />
                            ) : (
                                <span className="text-[11px] opacity-60">
                                    not burned
                                </span>
                            )}
                        </span>
                    </div>
                ))}
            </div>
        </div>
    );
}

/* --------------------------------------------------------- B: price tags */

function Tags({ game }: { game: Game }) {
    const rows = rowsOf(game);
    return (
        <div className="flex h-full gap-3 pr-3 pb-4 pl-5">
            <div className="flex min-w-0 flex-1 flex-col">
                <Header small />
                <div className="mt-2 grid grid-flow-dense grid-cols-2 content-start gap-2">
                    {rows.map((row) => (
                        <Tag key={row.id} game={game} row={row} />
                    ))}
                </div>
            </div>
            <FuelSlip game={game} />
        </div>
    );
}

/** A shop's price tag, punched at the top, with the facility's photo. */
function Tag({ game, row }: { game: Game; row: Row }) {
    return (
        <div
            className={cn(
                "relative flex flex-col overflow-hidden rounded-[6px] border border-[#23352a]/30 bg-white shadow-[0_1px_2px_rgba(0,0,0,0.15)]",
                row.storage && "row-span-2",
            )}
        >
            <div className="relative h-9 shrink-0">
                <img
                    src={workshopFacilityImages[row.id]}
                    alt=""
                    className="size-full object-cover"
                />
                <span
                    className="absolute inset-x-0 bottom-0 h-1"
                    style={{ backgroundColor: workshopFacilityColor(row.id) }}
                />
                <span className="absolute top-1 right-1 rounded-sm bg-white/85 px-1 text-[10px] font-bold">
                    ×{row.count}
                </span>
            </div>
            <div className="flex flex-1 flex-col gap-1 px-2 py-1.5">
                <p className="truncate text-[12px] leading-tight font-semibold">
                    {row.name}
                </p>
                {row.storage ? (
                    <>
                        <TagPrice
                            game={game}
                            row={row}
                            side="sell"
                            label="Sell"
                        />
                        <TagPrice
                            game={game}
                            row={row}
                            side="buy"
                            label="Buy"
                        />
                        {sellOf(game, row.id) <= buyOf(game, row.id) ? (
                            <p className="text-[10px] leading-tight text-[#8a5a00]">
                                Sell above buy, or storing loses money.
                            </p>
                        ) : null}
                    </>
                ) : (
                    <TagPrice game={game} row={row} side="sell" />
                )}
            </div>
        </div>
    );
}

function TagPrice({
    game,
    row,
    side,
    label,
}: {
    game: Game;
    row: Row;
    side: "sell" | "buy";
    label?: string;
}) {
    return (
        <span className="flex items-center gap-1.5">
            {label ? (
                <span className="w-7 text-[11px] font-semibold">{label}</span>
            ) : null}
            <PriceInput
                label={`${row.name}${label ? `, ${label.toLowerCase()}` : ""}`}
                value={
                    side === "sell" ? sellOf(game, row.id) : buyOf(game, row.id)
                }
                onChange={(price) =>
                    side === "sell"
                        ? game.setSell(row.id, price)
                        : game.setBuy(row.id, price)
                }
                className="h-8 min-w-0 flex-1 px-1.5 text-[17px]"
            />
        </span>
    );
}

/** The fuel order form, stapled to the sheet, with a clipping pinned to it. */
function FuelSlip({ game }: { game: Game }) {
    return (
        <div className="relative mt-1 flex w-[176px] shrink-0 rotate-[0.6deg] flex-col bg-[#eef1ea] px-3 pt-3 pb-3 shadow-[0_2px_6px_rgba(0,0,0,0.25)]">
            <span className="absolute -top-1 left-6 h-2.5 w-5 rounded-sm border-2 border-[#9aa09b]" />
            <p className="font-titles text-[16px] leading-tight font-semibold">
                Fuel order
            </p>
            <p className="text-[11px] leading-tight">
                Bought when the window closes.
            </p>
            <div className="mt-2 space-y-2.5">
                {FUELS.map((fuel) => (
                    <div key={fuel.id} className={cn("border-b pb-2", RULE)}>
                        <div className="flex items-center gap-1.5">
                            <img
                                src={workshopFuelImages[fuel.id]}
                                alt=""
                                className="size-5 rounded-sm object-cover"
                            />
                            <span className="text-[13px] font-semibold">
                                {fuel.name}
                            </span>
                            <span className="ml-auto">
                                <Change fuel={fuel} />
                            </span>
                        </div>
                        <p className="text-[12px]">
                            {fuel.price.toLocaleString("en")}
                            {fuel.priceUnit}
                            {burns(game, fuel.id)
                                ? ` · ${fuel.stock} ${fuel.unit} in stock`
                                : ""}
                        </p>
                        {burns(game, fuel.id) ? (
                            <div className="mt-1 flex items-center justify-between">
                                <span className="text-[12px]">Buy</span>
                                <FuelInput game={game} fuel={fuel} />
                            </div>
                        ) : (
                            <p className="text-[11px] opacity-60">
                                You burn none.
                            </p>
                        )}
                    </div>
                ))}
            </div>
            {/* The clipping: last season, cut out of the newspaper. */}
            <div className="mt-auto -mr-5 -ml-1 rotate-[-2.5deg] bg-[#f4f3ef] px-2.5 py-2 text-neutral-900 shadow-[0_1px_4px_rgba(0,0,0,0.3)] [clip-path:polygon(0_3%,6%_0,40%_2%,72%_0,100%_4%,98%_50%,100%_97%,60%_100%,30%_98%,2%_100%,0_55%)]">
                <p className="font-['Playfair_Display',serif] text-[12px] leading-tight font-black">
                    Your fuel last winter
                </p>
                <table className="mt-1 w-full text-[11px] leading-snug">
                    <thead>
                        <tr className="text-left">
                            <th className="font-semibold" />
                            <th className="text-right font-semibold">used</th>
                            <th className="text-right font-semibold">bought</th>
                        </tr>
                    </thead>
                    <tbody>
                        {FUELS.filter((fuel) => burns(game, fuel.id)).map(
                            (fuel) => (
                                <tr key={fuel.id}>
                                    <td>{fuel.name}</td>
                                    <td
                                        className={cn(
                                            "text-right",
                                            fuel.ranOut &&
                                                "font-bold text-[#b3261e]",
                                        )}
                                    >
                                        {fuel.lastUsed}
                                    </td>
                                    <td className="text-right">
                                        {fuel.lastBought}
                                    </td>
                                </tr>
                            ),
                        )}
                    </tbody>
                </table>
                {FUELS.some((fuel) => fuel.ranOut && burns(game, fuel.id)) ? (
                    <p className="mt-1 text-[10px] leading-tight text-[#b3261e]">
                        Coal ran out: your coal plants held back.
                    </p>
                ) : null}
            </div>
        </div>
    );
}

/* -------------------------------------------------------------- C: ladder */

/**
 * The axis is squeezed above 200, where few prices sit, so the cheap end has
 * room: linear to 200 over 80% of the height, then linear to the ceiling.
 */
/**
 * Where a price sits on the scale, from 0 at the floor to 1 at the ceiling.
 * Linear up to 200, which takes most of it; above that, 200 to 500 and 500 to
 * the ceiling take equal room, so the labels there are evenly spaced.
 */
const STOPS: readonly (readonly [number, number])[] = [
    [FLOOR, 0],
    [200, 0.8],
    [500, 0.9],
    [CEILING, 1],
];
export function axis(price: number) {
    return across(price, 0, 1);
}
function fromAxis(share: number) {
    return across(share, 1, 0);
}
/** Reads `value` on the stops' `from` column, and gives the `to` column. */
function across(value: number, from: 0 | 1, to: 0 | 1) {
    for (let i = 1; i < STOPS.length; i++) {
        const a = STOPS[i - 1]!;
        const b = STOPS[i]!;
        if (value <= b[from] || i === STOPS.length - 1)
            return (
                a[to] +
                ((value - a[from]) / (b[from] - a[from])) * (b[to] - a[to])
            );
    }
    return 1;
}

/** A link on the sheet to another object, which opens beside it. */
export function SheetLink({
    onClick,
    children,
}: {
    onClick: () => void;
    children: ReactNode;
}) {
    return (
        <button
            type="button"
            onClick={onClick}
            className="inline-flex cursor-pointer items-center gap-0.5 rounded px-1 text-[12px] font-semibold text-[#2f5d46] underline decoration-[#2f5d46]/40 underline-offset-2 hover:bg-[#2f5d46]/10 hover:decoration-[#2f5d46]"
        >
            {children}
            <ArrowUpRight className="size-3" />
        </button>
    );
}

function Ladder({ game }: { game: Game }) {
    const openTablet = () => {
        game.nav?.go({ tab: "market-prices" });
        game.openBeside("tablet", "prices");
    };
    return (
        <div className="flex h-full flex-col px-5 pb-3">
            <Header small />
            <p className="text-[12px] leading-tight">
                Your prices are locked in when price setting closes.
            </p>
            <LadderPrices game={game} openTablet={openTablet} />
            <FuelTape game={game} />
        </div>
    );
}

/**
 * Animates each child that moved since the last render from where it was to
 * where it is: measure, jump back with a transform, then let it go.
 */
function useFlip(list: React.RefObject<HTMLElement | null>, off: boolean) {
    const before = useRef(new Map<string, number>());
    useLayoutEffect(() => {
        const element = list.current;
        if (!element) return;
        const now = new Map<string, number>();
        for (const child of Array.from(element.children) as HTMLElement[]) {
            const key = child.dataset.key;
            if (!key) continue;
            // offsetTop ignores transforms, so it is where the row really is.
            const top = child.offsetTop;
            now.set(key, top);
            const was = before.current.get(key);
            if (off || was === undefined || was === top) continue;
            // A row still on its way starts again from where it is on screen.
            const style = getComputedStyle(child).transform;
            const shown = style === "none" ? 0 : new DOMMatrix(style).m42;
            for (const running of child.getAnimations()) running.cancel();
            child.animate(
                [
                    { transform: `translateY(${was - top + shown}px)` },
                    { transform: "translateY(0)" },
                ],
                { duration: 220, easing: "cubic-bezier(0.2, 0.85, 0.25, 1)" },
            );
        }
        before.current = now;
    });
}

/** Pointer handlers that follow a drag until the button is let go, anywhere. */
function dragHandlers(
    onMove: (event: React.PointerEvent, element: HTMLElement) => void,
) {
    return {
        onPointerDown: (event: React.PointerEvent<HTMLElement>) => {
            event.preventDefault();
            event.currentTarget.setPointerCapture(event.pointerId);
            onMove(event, event.currentTarget);
        },
        onPointerMove: (event: React.PointerEvent<HTMLElement>) => {
            if (event.currentTarget.hasPointerCapture(event.pointerId))
                onMove(event, event.currentTarget);
        },
        onPointerUp: (event: React.PointerEvent<HTMLElement>) =>
            event.currentTarget.releasePointerCapture(event.pointerId),
    };
}

function LadderPrices({
    game,
    openTablet,
}: {
    game: Game;
    openTablet: () => void;
}) {
    const rows = rowsOf(game);
    const list = useRef<HTMLUListElement>(null);
    const [hover, setHover] = useState<FacilityId | null>(null);
    useFlip(list, game.reduced);

    const markers = rows.flatMap((row) => {
        const list: { row: Row; side: "sell" | "buy"; price: number }[] = [
            { row, side: "sell", price: sellOf(game, row.id) },
        ];
        if (row.storage)
            list.push({ row, side: "buy", price: buyOf(game, row.id) });
        return list;
    });
    const at = (price: number) =>
        `calc(0.5rem + (100% - 1rem) * ${1 - axis(price)})`;

    return (
        <div className="mt-2 flex min-h-0 flex-1 gap-3">
            {/* The rail: cheap at the bottom, as a merit order stacks. */}
            <div className="relative w-[64px] shrink-0 select-none">
                <div className="absolute top-2 bottom-2 left-9 w-1.5 rounded-full bg-[#23352a]/15" />
                {[FLOOR, 0, 50, 100, 150, 200, 500, CEILING].map((tick) => (
                    <span
                        key={tick}
                        className="absolute left-0 w-7 -translate-y-1/2 text-right text-[10px] opacity-60"
                        style={{ top: at(tick) }}
                    >
                        {tick}
                    </span>
                ))}
                {rows
                    .filter((row) => row.storage)
                    .map((row) => {
                        const high = Math.max(
                            sellOf(game, row.id),
                            buyOf(game, row.id),
                        );
                        const span =
                            axis(sellOf(game, row.id)) -
                            axis(buyOf(game, row.id));
                        return (
                            <span
                                key={row.id}
                                className="absolute left-[33px] w-[3px] rounded"
                                style={{
                                    top: at(high),
                                    height: `calc((100% - 1rem) * ${Math.abs(span)})`,
                                    backgroundColor: workshopFacilityColor(
                                        row.id,
                                    ),
                                }}
                            />
                        );
                    })}
                {markers.map(({ row, side, price }) => (
                    <button
                        key={`${row.id}-${side}`}
                        type="button"
                        aria-label={`${row.name} ${side} price, drag to change`}
                        {...dragHandlers((event, element) => {
                            // The rail runs 0.5rem in from its column's ends.
                            const column =
                                element.parentElement!.getBoundingClientRect();
                            const box = {
                                top: column.top + 8,
                                height: column.height - 16,
                            };
                            const share =
                                1 - (event.clientY - box.top) / box.height;
                            const next = Math.round(
                                fromAxis(Math.min(1, Math.max(0, share))),
                            );
                            if (side === "sell") game.setSell(row.id, next);
                            else game.setBuy(row.id, next);
                        })}
                        onPointerEnter={() => setHover(row.id)}
                        onPointerLeave={() => setHover(null)}
                        className={cn(
                            "absolute left-[30px] flex h-3.5 -translate-y-1/2 cursor-ns-resize touch-none items-center",
                            hover === row.id && "z-10",
                        )}
                        style={{ top: at(price) }}
                    >
                        <span
                            className={cn(
                                "h-3.5 w-5 border-2 border-white shadow",
                                side === "buy"
                                    ? "rounded-b-full"
                                    : "rounded-sm",
                                hover === row.id && "ring-2 ring-[#23352a]",
                            )}
                            style={{
                                backgroundColor: workshopFacilityColor(row.id),
                            }}
                        />
                    </button>
                ))}
            </div>
            {/* The fields, in the order of the rail, dearest at the top. */}
            <div className="flex min-w-0 flex-1 flex-col justify-end">
                <ul ref={list}>
                    {[...rows]
                        .sort((a, b) => sellOf(game, b.id) - sellOf(game, a.id))
                        .map((row) => (
                            <li
                                key={row.id}
                                data-key={row.id}
                                onPointerEnter={() => setHover(row.id)}
                                onPointerLeave={() => setHover(null)}
                                className={cn(
                                    "-mx-2 flex items-center gap-2 rounded-md border-b px-2.5 py-[5px] transition-colors",
                                    RULE,
                                    hover === row.id && "bg-[#2f5d46]/10",
                                )}
                            >
                                <Swatch id={row.id} />
                                <span className="min-w-0 flex-1 truncate text-[13px] font-semibold">
                                    {row.name}
                                </span>
                                {row.storage ? (
                                    <span className="flex flex-col items-end gap-0.5">
                                        <span className="flex items-center gap-1 text-[10px]">
                                            sell
                                            <PriceInput
                                                label={`${row.name}, sell at`}
                                                value={sellOf(game, row.id)}
                                                onChange={(p) =>
                                                    game.setSell(row.id, p)
                                                }
                                                className="h-6 w-14 px-1 text-[13px]"
                                            />
                                        </span>
                                        <span className="flex items-center gap-1 text-[10px]">
                                            buy
                                            <PriceInput
                                                label={`${row.name}, buy at`}
                                                value={buyOf(game, row.id)}
                                                onChange={(p) =>
                                                    game.setBuy(row.id, p)
                                                }
                                                className="h-6 w-14 px-1 text-[13px]"
                                            />
                                        </span>
                                    </span>
                                ) : (
                                    <PriceInput
                                        label={`${row.name}, sell at`}
                                        value={sellOf(game, row.id)}
                                        onChange={(p) =>
                                            game.setSell(row.id, p)
                                        }
                                        className="h-7 w-14 px-1 text-[14px]"
                                    />
                                )}
                            </li>
                        ))}
                </ul>
                <div className="mt-1 flex items-baseline justify-between">
                    <span className="flex gap-1">
                        <SheetLink
                            onClick={() => game.openBeside("cards", "prices")}
                        >
                            Your fleet
                        </SheetLink>
                        <SheetLink onClick={openTablet}>
                            Market Prices
                        </SheetLink>
                    </span>
                    <span className="text-[11px] opacity-70">per MWh</span>
                </div>
            </div>
        </div>
    );
}

/**
 * The fuel order, a strip of paper taped across the foot of the sheet. Each
 * quantity is a bar: the stock in grey, the order in green, dragged sideways,
 * and a red mark for what the fleet burns at full output.
 */
function FuelTape({ game }: { game: Game }) {
    return (
        <div className="relative -mx-2 mt-3 rotate-[-0.6deg] bg-[#eef1ea] px-3 pt-3 pb-2 shadow-[0_2px_6px_rgba(0,0,0,0.25)]">
            {/* Two pieces of tape hold it on. */}
            <span className="absolute -top-2 left-8 h-4 w-12 rotate-[-4deg] bg-[#e9e4d2]/80 shadow-sm" />
            <span className="absolute -top-2 right-8 h-4 w-12 rotate-[5deg] bg-[#e9e4d2]/80 shadow-sm" />
            <div className="flex items-baseline justify-between">
                <p className="font-titles text-[16px] leading-tight font-semibold">
                    Fuel order
                </p>
                <SheetLink
                    onClick={() => game.openBeside("newspaper", "prices")}
                >
                    Last season in the newspaper
                </SheetLink>
            </div>
            <p className="text-[12px] leading-tight">
                Your order goes through when price setting closes.
            </p>
            <ul className="mt-1">
                {FUELS.map((fuel) => (
                    <FuelLine key={fuel.id} game={game} fuel={fuel} />
                ))}
            </ul>
            <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px]">
                <span className="flex items-center gap-2.5">
                    <span className="flex items-center gap-1">
                        <span className="h-2.5 w-3 rounded-[1px] bg-[#23352a]/35" />
                        in stock
                    </span>
                    <span className="flex items-center gap-1">
                        <span className="h-2.5 w-3 rounded-[1px] bg-[#2f5d46]" />
                        buying
                    </span>
                    <span className="flex items-center gap-1">
                        <span className="h-3 w-0.5 bg-[#b3261e]" />
                        max use
                    </span>
                </span>
            </div>
        </div>
    );
}

function FuelLine({ game, fuel }: { game: Game; fuel: FakeFuel }) {
    const burned = burns(game, fuel.id);
    const order = game.sheet.fuel[fuel.id];
    const scale = fuelScale(fuel);
    const share = (value: number) => `${(value / scale) * 100}%`;
    const setOrder = (value: number) =>
        game.setSheet((sheet) => ({
            ...sheet,
            fuel: { ...sheet.fuel, [fuel.id]: value },
        }));

    return (
        <li
            className={cn(
                "grid grid-cols-[86px_1fr_auto] items-center gap-x-2 border-b py-1 last:border-b-0",
                RULE,
            )}
        >
            <span className="flex min-w-0 flex-col leading-tight">
                <span className="text-[13px] font-semibold">{fuel.name}</span>
                <span className="text-[11px] whitespace-nowrap">
                    {fuel.price.toLocaleString("en")}
                    {fuel.priceUnit} <Change fuel={fuel} />
                </span>
            </span>
            {burned ? (
                <div
                    role="slider"
                    tabIndex={-1}
                    aria-label={`${fuel.name} to buy`}
                    aria-valuenow={order}
                    {...dragHandlers((event, element) => {
                        const box = element.getBoundingClientRect();
                        const at =
                            ((event.clientX - box.left) / box.width) * scale;
                        setOrder(snapFuel(at - fuel.stock, fuel));
                    })}
                    className="relative h-4 cursor-ew-resize touch-none rounded-sm bg-[#23352a]/8"
                    title={`${fuelText(fuel.stock, fuel)} ${fuel.unit} in stock, buying ${fuelText(order, fuel)} ${fuel.unit}. Your facilities burn ${fuelText(fuel.max, fuel)} ${fuel.unit} at full output.`}
                >
                    <span
                        className="absolute inset-y-0 left-0 rounded-l-sm bg-[#23352a]/35"
                        style={{ width: share(fuel.stock) }}
                    />
                    <span
                        className="absolute inset-y-0 bg-[#2f5d46]"
                        style={{
                            left: share(fuel.stock),
                            width: share(order),
                        }}
                    />
                    {/* The handle, at the end of the order. */}
                    <span
                        className="absolute -inset-y-0.5 w-1.5 -translate-x-1/2 rounded-sm bg-[#23352a] shadow"
                        style={{ left: share(fuel.stock + order) }}
                    />
                    <span
                        className="absolute -inset-y-1 w-0.5 bg-[#b3261e]"
                        style={{ left: share(fuel.max) }}
                    />
                </div>
            ) : (
                <span className="text-[11px] opacity-60">You burn none.</span>
            )}
            <span className="w-[84px] text-right">
                {burned ? <FuelInput game={game} fuel={fuel} /> : null}
            </span>
        </li>
    );
}
