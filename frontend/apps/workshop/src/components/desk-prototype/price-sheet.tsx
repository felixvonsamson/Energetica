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
import { RotateCw } from "lucide-react";
import { useRef, useState } from "react";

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
    C: [460, 680],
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
const PENCIL = "font-['Caveat',cursive] text-[#6b6f6a]";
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

function Header({ game, small = false }: { game: Game; small?: boolean }) {
    return (
        <div className="flex items-baseline justify-between gap-3">
            <h2
                className={cn(
                    "font-titles leading-tight font-semibold",
                    small ? "text-[19px]" : "text-[22px]",
                )}
            >
                Your prices
            </h2>
            <p className="text-[12px] whitespace-nowrap">
                Round {game.moment.round ?? 2}, {game.moment.season ?? "spring"}{" "}
                · per MWh, {FLOOR} to {CEILING}
            </p>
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

function FuelInput({ game, fuel }: { game: Game; fuel: FakeFuel }) {
    return (
        <span className="inline-flex items-center gap-1">
            <input
                aria-label={`${fuel.name} to buy, in ${fuel.unit}`}
                type="text"
                inputMode="decimal"
                value={game.sheet.fuel[fuel.id]}
                onChange={(event) =>
                    game.setSheet((sheet) => ({
                        ...sheet,
                        fuel: {
                            ...sheet.fuel,
                            [fuel.id]: Number(event.target.value) || 0,
                        },
                    }))
                }
                className={cn(FIELD, "h-7 w-14 px-1.5 text-[13px]")}
            />
            <span className="text-[11px]">{fuel.unit}</span>
        </span>
    );
}

/* ------------------------------------------------------------- A: ledger */

function Ledger({ game }: { game: Game }) {
    const rows = rowsOf(game);
    const hasStorage = rows.some((row) => row.storage);
    return (
        <div className="flex h-full flex-col px-5 pb-4">
            <Header game={game} small />
            <div
                className={cn(
                    "mt-2 grid items-center gap-x-2 border-b-2 pb-1 text-[11px] font-semibold tracking-wide uppercase",
                    hasStorage
                        ? "grid-cols-[1fr_76px_76px]"
                        : "grid-cols-[1fr_76px]",
                )}
                style={{ borderColor: INK }}
            >
                <span>Facility</span>
                <span className="text-right">Sell at</span>
                {hasStorage ? <span className="text-right">Buy at</span> : null}
            </div>
            <ul className="min-h-0">
                {rows.map((row) => (
                    <li
                        key={row.id}
                        className={cn(
                            "grid items-center gap-x-2 border-b py-[5px]",
                            RULE,
                            hasStorage
                                ? "grid-cols-[1fr_76px_76px]"
                                : "grid-cols-[1fr_76px]",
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
                        {burns(game, fuel.id) ? (
                            <span
                                className={cn(
                                    "col-span-4 -mt-0.5 text-[15px] leading-none",
                                    PENCIL,
                                )}
                            >
                                last season used {fuel.lastUsed}, bought{" "}
                                {fuel.lastBought}
                                {fuel.ranOut ? " — ran out!" : ""} · full output
                                burns {fuel.max} {fuel.unit}
                            </span>
                        ) : null}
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
                <Header game={game} small />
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
        <div className="relative mt-1 flex w-[176px] shrink-0 rotate-[0.6deg] flex-col bg-[#fff8dc] px-3 pt-3 pb-3 shadow-[0_2px_6px_rgba(0,0,0,0.25)]">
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
function axis(price: number) {
    const knee = 200;
    if (price <= knee) return ((price - FLOOR) / (knee - FLOOR)) * 0.8;
    return 0.8 + ((price - knee) / (CEILING - knee)) * 0.2;
}
function fromAxis(share: number) {
    const knee = 200;
    if (share <= 0.8) return FLOOR + (share / 0.8) * (knee - FLOOR);
    return knee + ((share - 0.8) / 0.2) * (CEILING - knee);
}

function Ladder({ game }: { game: Game }) {
    const [back, setBack] = useState(false);
    return (
        <div className="flex h-full flex-col px-5 pb-4">
            <div className="flex items-center justify-between gap-2">
                {back ? (
                    <h2 className="font-titles text-[19px] leading-tight font-semibold">
                        Fuel for {game.moment.season ?? "spring"}
                    </h2>
                ) : (
                    <Header game={game} small />
                )}
                <button
                    type="button"
                    onClick={() => setBack((b) => !b)}
                    className="flex shrink-0 cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-[12px] font-semibold hover:bg-[#2f5d46]/10"
                >
                    <RotateCw className="size-3.5" />
                    {back ? "Prices" : "Fuel"}
                </button>
            </div>
            {back ? <LadderBack game={game} /> : <LadderFront game={game} />}
        </div>
    );
}

function LadderFront({ game }: { game: Game }) {
    const rows = rowsOf(game);
    const rail = useRef<HTMLDivElement>(null);
    const [dragging, setDragging] = useState<{
        id: FacilityId;
        side: "sell" | "buy";
    } | null>(null);
    const [hover, setHover] = useState<FacilityId | null>(null);

    // Every price is a marker on the rail; markers of one storage join up.
    const markers = rows.flatMap((row) => {
        const list: { row: Row; side: "sell" | "buy"; price: number }[] = [
            { row, side: "sell", price: sellOf(game, row.id) },
        ];
        if (row.storage)
            list.push({ row, side: "buy", price: buyOf(game, row.id) });
        return list;
    });

    const drag = (event: React.PointerEvent) => {
        if (!dragging || !rail.current) return;
        const box = rail.current.getBoundingClientRect();
        const share = 1 - (event.clientY - box.top) / box.height;
        const price = Math.round(fromAxis(Math.min(1, Math.max(0, share))));
        if (dragging.side === "sell") game.setSell(dragging.id, price);
        else game.setBuy(dragging.id, price);
    };

    return (
        <div
            className="mt-2 flex min-h-0 flex-1 gap-3"
            onPointerMove={drag}
            onPointerUp={() => setDragging(null)}
            onPointerLeave={() => setDragging(null)}
        >
            {/* The rail: cheap at the bottom, as a merit order stacks. */}
            <div className="relative w-[118px] shrink-0 select-none">
                <div
                    ref={rail}
                    className="absolute top-2 bottom-2 left-9 w-1.5 rounded-full bg-[#23352a]/15"
                />
                {[FLOOR, 0, 50, 100, 150, 200, 500, CEILING].map((tick) => (
                    <span
                        key={tick}
                        className="absolute left-0 w-7 -translate-y-1/2 text-right text-[10px] opacity-60"
                        style={{
                            top: `calc(0.5rem + (100% - 1rem) * ${1 - axis(tick)})`,
                        }}
                    >
                        {tick}
                    </span>
                ))}
                {rows
                    .filter((row) => row.storage)
                    .map((row) => {
                        const a = axis(sellOf(game, row.id));
                        const b = axis(buyOf(game, row.id));
                        return (
                            <span
                                key={row.id}
                                className="absolute left-[33px] w-[3px] rounded"
                                style={{
                                    top: `calc(0.5rem + (100% - 1rem) * ${1 - Math.max(a, b)})`,
                                    height: `calc((100% - 1rem) * ${Math.abs(a - b)})`,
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
                        onPointerDown={(event) => {
                            event.preventDefault();
                            setDragging({ id: row.id, side });
                        }}
                        onPointerEnter={() => setHover(row.id)}
                        onPointerLeave={() => setHover(null)}
                        className={cn(
                            "absolute left-[30px] flex h-3.5 -translate-y-1/2 cursor-ns-resize items-center",
                            hover === row.id && "z-10",
                        )}
                        style={{
                            top: `calc(0.5rem + (100% - 1rem) * ${1 - axis(price)})`,
                        }}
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
                        {hover === row.id ? (
                            <span className="ml-1 rounded bg-[#23352a] px-1 text-[10px] whitespace-nowrap text-white">
                                {row.name}
                                {row.storage ? ` (${side})` : ""}
                            </span>
                        ) : null}
                    </button>
                ))}
            </div>
            {/* The fields, in the order of the rail, cheapest at the bottom. */}
            <ul className="flex min-w-0 flex-1 flex-col justify-end">
                {[...rows]
                    .sort((a, b) => sellOf(game, b.id) - sellOf(game, a.id))
                    .map((row) => (
                        <li
                            key={row.id}
                            onPointerEnter={() => setHover(row.id)}
                            onPointerLeave={() => setHover(null)}
                            className={cn(
                                "flex items-center gap-1.5 border-b py-[5px] transition-colors",
                                RULE,
                                hover === row.id && "bg-[#2f5d46]/8",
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
                                    onChange={(p) => game.setSell(row.id, p)}
                                    className="h-7 w-14 px-1 text-[14px]"
                                />
                            )}
                        </li>
                    ))}
            </ul>
        </div>
    );
}

function LadderBack({ game }: { game: Game }) {
    return (
        <div className="mt-2 flex flex-col gap-3">
            <p className="text-[12px]">
                Bought when the price-setting window closes. Last season is in
                grey.
            </p>
            {FUELS.map((fuel) => {
                const burned = burns(game, fuel.id);
                const order = game.sheet.fuel[fuel.id];
                const scale =
                    Math.max(fuel.max, fuel.lastUsed, fuel.stock + order) * 1.1;
                const bar = (value: number) => `${(value / scale) * 100}%`;
                return (
                    <div key={fuel.id} className={cn("border-b pb-3", RULE)}>
                        <div className="flex items-center gap-2">
                            <img
                                src={workshopFuelImages[fuel.id]}
                                alt=""
                                className="size-7 rounded object-cover"
                            />
                            <span className="text-[15px] font-semibold">
                                {fuel.name}
                            </span>
                            <span className="text-[13px]">
                                {fuel.price.toLocaleString("en")}
                                {fuel.priceUnit}
                            </span>
                            <Change fuel={fuel} />
                            <span className="ml-auto">
                                {burned ? (
                                    <FuelInput game={game} fuel={fuel} />
                                ) : (
                                    <span className="text-[11px] opacity-60">
                                        You burn none
                                    </span>
                                )}
                            </span>
                        </div>
                        {burned ? (
                            <div className="mt-2 space-y-1 text-[10px]">
                                {/* This season: stock, then the order on top. */}
                                <div className="relative h-3 rounded-sm bg-[#23352a]/8">
                                    <span
                                        className="absolute inset-y-0 left-0 bg-[#23352a]/45"
                                        style={{ width: bar(fuel.stock) }}
                                    />
                                    <span
                                        className="absolute inset-y-0 bg-[#2f5d46]"
                                        style={{
                                            left: bar(fuel.stock),
                                            width: bar(order),
                                        }}
                                    />
                                    <span
                                        className="absolute -inset-y-0.5 w-0.5 bg-[#b3261e]"
                                        style={{ left: bar(fuel.max) }}
                                        title="What full output burns"
                                    />
                                </div>
                                <div className="relative h-2 rounded-sm bg-[#23352a]/5">
                                    <span
                                        className="absolute inset-y-0 left-0 bg-[#9aa09b]"
                                        style={{ width: bar(fuel.lastUsed) }}
                                    />
                                </div>
                                <p className="flex justify-between opacity-80">
                                    <span>
                                        stock {fuel.stock} + buying {order}{" "}
                                        {fuel.unit}
                                    </span>
                                    <span className="text-[#b3261e]">
                                        full output: {fuel.max}
                                    </span>
                                </p>
                                <p className="opacity-70">
                                    last season used {fuel.lastUsed}
                                    {fuel.ranOut ? ", and ran out" : ""}
                                </p>
                            </div>
                        ) : null}
                    </div>
                );
            })}
        </div>
    );
}
