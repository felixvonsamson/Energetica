/**
 * PROTOTYPE (#1458, #1588) — throwaway. The tablet's Market Prices app as
 * decided in #1572: a page of facility tiles on the price sheet's scale, and an
 * opened tile with a history chart, a zoomed scale, leader lines and a table of
 * owners.
 *
 * Every price and capacity is faked here; nothing comes from the server. The
 * player's own price during a live window is read from the price sheet. The
 * prototype bar picks the moment ("Market") and how ticks grow with capacity
 * ("Ticks").
 */

import {
    isStorage,
    workshopFacilityColor,
} from "@energetica/facility-cards/lib/workshop-facilities";
import { cn } from "@energetica/ui/lib/utils";
import { ArrowLeft, ChevronLeft, ChevronRight } from "lucide-react";
import {
    createContext,
    type ReactNode,
    useContext,
    useEffect,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
} from "react";

import type {
    Facility,
    FacilityId,
    Game,
} from "@/components/desk-prototype/objects";
import { axis, CEILING, FLOOR } from "@/components/desk-prototype/price-sheet";
import { SEASON_LABELS, SEASONS } from "@/lib/workshop-timeline";

/* ------------------------------------------------------- prototype knobs */

export type MarketCase = "live" | "first" | "between";
export const MARKET_CASES: Record<MarketCase, string> = {
    live: "R2 spring, live",
    first: "R1, first window",
    between: "Between windows",
};

/** How a tick in the opened tile grows with the owner's capacity. */
export type TickMode = "linear" | "root" | "same";
export const TICK_MODES: Record<TickMode, string> = {
    linear: "linear",
    root: "square root",
    same: "all the same",
};

interface MarketSettings {
    /** Null follows the desk: live while the price sheet is out. */
    case: MarketCase | null;
    ticks: TickMode;
}
export const MarketSettingsContext = createContext<MarketSettings>({
    case: null,
    ticks: "linear",
});

/* ------------------------------------------------------------- fake data */

const ROUNDS = 4;
const SLOTS = ROUNDS * SEASONS.length;
/** Every season of the session, by its place in it. */
const SLOT_LIST = Array.from({ length: SLOTS }, (_, slot) => slot);
const slotName = (slot: number) =>
    `Round ${Math.floor(slot / 4) + 1}, ${SEASON_LABELS[SEASONS[slot % 4]!]}`;

/** Where the session is: the latest season, and whether its window is open. */
interface Time {
    current: number;
    live: boolean;
}
const TIMES: Record<MarketCase, Time> = {
    live: { current: 4, live: true },
    first: { current: 0, live: true },
    between: { current: 5, live: false },
};

const YOU = "You";
const OTHERS = [
    "Amira",
    "Bao",
    "Chiara",
    "Dario",
    "Emil",
    "Freya",
    "Ines",
    "Jonas",
    "Kofi",
    "Lea",
    "Mila",
    "Noor",
    "Oskar",
    "Priya",
    "Sam",
    "Tomás",
];

/** How many other players own each type. Gas forces scrolling, Gen IV has 2. */
const OTHER_OWNERS: Partial<Record<FacilityId, number>> = {
    gas_burner: 14,
    pv_solar: 9,
    onshore_wind_turbine: 8,
    coal_burner: 5,
    combined_cycle: 4,
    lithium_ion_batteries: 5,
    offshore_wind_turbine: 3,
    nuclear_reactor: 3,
    small_water_dam: 2,
    pumped_hydro: 3,
    nuclear_reactor_gen4: 2,
};

/** A typical [sell, buy] price per MWh. */
const BASE: Partial<Record<FacilityId, readonly [number, number?]>> = {
    pv_solar: [4],
    multi_layer_pv: [6],
    onshore_wind_turbine: [10],
    offshore_wind_turbine: [13],
    nuclear_reactor: [24],
    nuclear_reactor_gen4: [30],
    csp_solar: [40],
    small_water_dam: [55],
    large_water_dam: [60],
    modern_coal_plant: [62],
    coal_burner: [70],
    combined_cycle: [80],
    gas_burner: [95],
    pumped_hydro: [110, 30],
    lithium_ion_batteries: [140, 35],
    solid_state_batteries: [150, 40],
    hydrogen_storage: [220, 25],
};

/** MW per facility. */
const UNIT_MW: Partial<Record<FacilityId, number>> = {
    pv_solar: 20,
    onshore_wind_turbine: 30,
    offshore_wind_turbine: 60,
    nuclear_reactor: 400,
    nuclear_reactor_gen4: 300,
    small_water_dam: 50,
    coal_burner: 120,
    combined_cycle: 150,
    gas_burner: 60,
    pumped_hydro: 200,
    lithium_ion_batteries: 40,
};

interface Quote {
    sell: number;
    buy: number | null;
}
interface Owner {
    player: string;
    you: boolean;
    mw: number;
    mwh: number | null;
    /** The first season they owned the type in. */
    joined: number;
    /** One per season; null before they joined. */
    quotes: (Quote | null)[];
}
interface TypeMarket {
    id: FacilityId;
    name: string;
    storage: boolean;
    owners: Owner[];
}

function seeded(text: string) {
    let h = 2166136261;
    for (const c of text) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
    return () => {
        h += 0x6d2b79f5;
        let t = h;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}
const clamp = (price: number) =>
    Math.round(Math.min(CEILING, Math.max(FLOOR, price)));

function buildMarket(
    facilities: Facility[],
    fleet: Game["fleet"],
): TypeMarket[] {
    return facilities.map((facility) => {
        const id = facility.id;
        const storage = isStorage(facility);
        const rand = seeded(id);
        const [sellBase, buyBase = 20] = BASE[id] ?? [50];
        const others = [...OTHERS]
            .sort(() => rand() - 0.5)
            .slice(0, OTHER_OWNERS[id] ?? 0);
        const owner = (player: string, index: number): Owner => {
            const you = player === YOU;
            const factor = you ? 1 : 0.6 + rand() * 0.9;
            const phase = rand() * 6;
            // A few late arrivals, so "new" shows in the change column.
            const joined =
                !you && others.length > 3 && index >= others.length - 2 ? 4 : 0;
            const units = you ? (fleet[id] ?? 1) : 1 + Math.floor(rand() * 6);
            const mw = (UNIT_MW[id] ?? 50) * units;
            const quotes = Array.from({ length: SLOTS }, (_, slot) => {
                if (slot < joined) return null;
                const wave = 1 + 0.12 * Math.sin(slot * 1.3 + phase);
                const noise = 1 + (rand() - 0.5) * 0.15;
                let sell = clamp(sellBase * factor * wave * noise);
                // Outliers, to try the squeezed top and the floor.
                if (id === "gas_burner" && index === 0) sell = 420 + slot * 6;
                if (id === "pv_solar" && index === 0) sell = -12;
                const buy = storage
                    ? Math.min(sell - 1, clamp(buyBase * factor * noise))
                    : null;
                return { sell, buy };
            });
            return {
                player,
                you,
                mw,
                mwh: storage ? mw * 4 : null,
                joined,
                quotes,
            };
        };
        const owners = others.map((player, index) => owner(player, index));
        if ((fleet[id] ?? 0) > 0) owners.unshift(owner(YOU, -1));
        return { id, name: facility.name, storage, owners };
    });
}

/* ----------------------------------------------------------------- hooks */

function useSize<T extends HTMLElement>() {
    const ref = useRef<T>(null);
    const [size, setSize] = useState({ width: 0, height: 0 });
    useLayoutEffect(() => {
        const element = ref.current;
        if (!element) return;
        const observer = new ResizeObserver(([entry]) => {
            if (entry)
                setSize({
                    width: entry.contentRect.width,
                    height: entry.contentRect.height,
                });
        });
        observer.observe(element);
        return () => observer.disconnect();
    }, []);
    return [ref, size] as const;
}

/**
 * Moves each number smoothly to its new value, frame by frame, so ticks, rows
 * and the leader lines between them always move together.
 */
function useTweened(targets: Record<string, number>, off: boolean) {
    const [shown, setShown] = useState(targets);
    const shownRef = useRef(targets);
    const key = JSON.stringify(targets);
    useEffect(() => {
        const goal = JSON.parse(key) as Record<string, number>;
        if (off) {
            // The reader shows the targets as they are while motion is off.
            shownRef.current = goal;
            return;
        }
        const from = shownRef.current;
        const start = performance.now();
        let frame = 0;
        const step = (now: number) => {
            const t = Math.min(1, (now - start) / 350);
            const eased = 1 - (1 - t) ** 3;
            const next: Record<string, number> = {};
            for (const [k, to] of Object.entries(goal)) {
                const was = from[k] ?? to;
                next[k] = was + (to - was) * eased;
            }
            shownRef.current = next;
            setShown(next);
            if (t < 1) frame = requestAnimationFrame(step);
        };
        frame = requestAnimationFrame(step);
        return () => cancelAnimationFrame(frame);
    }, [key, off]);
    return (k: string) => (off ? targets[k] : shown[k]) ?? targets[k] ?? 0;
}

/* ------------------------------------------------------------- the app */

interface Present {
    owner: Owner;
    quote: Quote;
    key: string;
}

interface MarketView {
    types: TypeMarket[];
    time: Time;
    present: (type: TypeMarket, slot: number) => Present[];
    flashes: Record<string, number>;
}

const KEYFRAMES = `
@keyframes mp-flash { from { background-color: color-mix(in oklab, var(--color-warning) 35%, transparent); } to { background-color: transparent; } }
@keyframes mp-now { 0%, 100% { opacity: 1; } 50% { opacity: 0.35; } }
`;

export function MarketPrices({ game }: { game: Game }) {
    const settings = useContext(MarketSettingsContext);
    const chosen: MarketCase =
        settings.case ?? (game.moment.id === "r2-prices" ? "live" : "between");
    // A new moment starts the fake market again.
    return <Market key={chosen} game={game} time={TIMES[chosen]} />;
}

function Market({ game, time }: { game: Game; time: Time }) {
    const { ticks } = useContext(MarketSettingsContext);
    const fleetKey = JSON.stringify(game.fleet);
    const types = useMemo(
        () => buildMarket(game.facilities, game.fleet),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [game.facilities, fleetKey],
    );

    // Other players' prices, as the server would send them: every half second.
    const [live, setLive] = useState<{
        quotes: Record<string, Quote>;
        flashes: Record<string, number>;
    }>({ quotes: {}, flashes: {} });
    useEffect(() => {
        if (!time.live) return;
        const id = setInterval(() => {
            setLive((before) => {
                const quotes = { ...before.quotes };
                const flashes = { ...before.flashes };
                const changes = 1 + Math.floor(Math.random() * 2);
                for (let i = 0; i < changes; i++) {
                    const candidates = types.filter((t) =>
                        t.owners.some(
                            (o) => !o.you && o.joined <= time.current,
                        ),
                    );
                    const type =
                        candidates[
                            Math.floor(Math.random() * candidates.length)
                        ];
                    if (!type) return before;
                    const owners = type.owners.filter(
                        (o) => !o.you && o.joined <= time.current,
                    );
                    const owner =
                        owners[Math.floor(Math.random() * owners.length)]!;
                    const key = `${type.id}|${owner.player}`;
                    const old = quotes[key] ?? owner.quotes[time.current]!;
                    const shift = () => 1 + (Math.random() - 0.5) * 0.18;
                    const sell = clamp(
                        old.sell * shift() + (Math.random() - 0.5) * 5,
                    );
                    quotes[key] = {
                        sell,
                        buy:
                            old.buy === null
                                ? null
                                : Math.min(sell - 1, clamp(old.buy * shift())),
                    };
                    flashes[key] = (flashes[key] ?? 0) + 1;
                }
                return { quotes, flashes };
            });
        }, 500);
        return () => clearInterval(id);
    }, [time, types]);

    const view: MarketView = {
        types,
        time,
        flashes: live.flashes,
        present: (type, slot) =>
            type.owners.flatMap((owner) => {
                if (owner.joined > slot) return [];
                const key = `${type.id}|${owner.player}`;
                let quote = owner.quotes[slot]!;
                if (slot === time.current && time.live)
                    quote = owner.you
                        ? {
                              sell: game.sheet.sell[type.id] ?? 50,
                              buy: type.storage
                                  ? (game.sheet.buy[type.id] ?? 20)
                                  : null,
                          }
                        : (live.quotes[key] ?? quote);
                return [{ owner, quote, key }];
            }),
    };

    const owned = (t: TypeMarket) => view.present(t, time.current).length > 0;
    const yours = types.filter((t) => t.owners.some((o) => o.you) && owned(t));
    const others = types.filter(
        (t) => !t.owners.some((o) => o.you) && owned(t),
    );
    const nobody = types.filter((t) => !owned(t));
    const order = [...yours, ...others];

    const [open, setOpen] = useState<FacilityId | null>(null);
    const [slot, setSlot] = useState<number | null>(null);
    const opened = order.find((t) => t.id === open);

    if (types.length === 0)
        return <p className="p-6 text-muted-foreground">Loading…</p>;

    return (
        <div className="@container flex h-full min-h-0 flex-col">
            <style>{KEYFRAMES}</style>
            {opened ? (
                <OpenedTile
                    view={view}
                    type={opened}
                    slot={slot ?? time.current}
                    pickSlot={setSlot}
                    order={order}
                    go={setOpen}
                    ticks={ticks}
                    reduced={game.reduced}
                />
            ) : (
                <Overview
                    view={view}
                    yours={yours}
                    others={others}
                    nobody={nobody}
                    open={setOpen}
                />
            )}
        </div>
    );
}

function LiveMark({ time, slot }: { time: Time; slot: number }) {
    if (slot !== time.current) return null;
    return time.live ? (
        <span className="inline-flex items-center gap-1.5 rounded-full bg-success/15 px-2 py-0.5 text-[12px] font-semibold text-success">
            <span className="size-2 rounded-full bg-success motion-safe:animate-[mp-now_1.6s_ease-in-out_infinite]" />
            Live
        </span>
    ) : (
        <span className="rounded-full bg-muted px-2 py-0.5 text-[12px] font-semibold">
            Final prices
        </span>
    );
}

function Swatch({ id, className }: { id: FacilityId; className?: string }) {
    return (
        <span
            className={cn("size-3 shrink-0 rounded-[3px]", className)}
            style={{ backgroundColor: workshopFacilityColor(id) }}
        />
    );
}

/* -------------------------------------------------------- the overview */

function Overview({
    view,
    yours,
    others,
    nobody,
    open,
}: {
    view: MarketView;
    yours: TypeMarket[];
    others: TypeMarket[];
    nobody: TypeMarket[];
    open: (id: FacilityId) => void;
}) {
    const { time } = view;
    const grid = (types: TypeMarket[]) => (
        <div className="grid grid-cols-2 gap-3 @[640px]:grid-cols-3 @[960px]:grid-cols-4">
            {types.map((type) => (
                <TileFace
                    key={type.id}
                    view={view}
                    type={type}
                    open={() => open(type.id)}
                />
            ))}
        </div>
    );
    return (
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
            <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1">
                <h2 className="font-titles text-[20px] font-semibold">
                    Market Prices
                </h2>
                <span className="text-[14px] text-muted-foreground">
                    {slotName(time.current)}
                </span>
                <LiveMark time={time} slot={time.current} />
            </div>
            {yours.length > 0 ? (
                <>
                    <Heading>Your facilities</Heading>
                    {grid(yours)}
                </>
            ) : null}
            {others.length > 0 ? (
                <>
                    <Heading>Others’ facilities</Heading>
                    {grid(others)}
                </>
            ) : null}
            {nobody.length > 0 ? (
                <p className="mt-4 text-[13px] text-muted-foreground">
                    Nobody owns: {nobody.map((t) => t.name).join(", ")}.
                </p>
            ) : null}
        </div>
    );
}

function Heading({ children }: { children: ReactNode }) {
    return (
        <h3 className="mt-4 mb-2 text-[12px] font-semibold tracking-wide text-muted-foreground uppercase first:mt-0">
            {children}
        </h3>
    );
}

const ordinal = (n: number) => {
    const teen = n % 100 >= 11 && n % 100 <= 13;
    const end = teen ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th");
    return `${n}${end}`;
};

function median(sorted: number[]) {
    return quantile(sorted, 0.5);
}
function quantile(sorted: number[], q: number) {
    const at = (sorted.length - 1) * q;
    const low = Math.floor(at);
    const high = Math.ceil(at);
    return sorted[low]! + (sorted[high]! - sorted[low]!) * (at - low);
}

/** Tukey's whiskers: the furthest prices within 1.5 box heights of the box. */
function whiskers(sorted: number[]): [number, number] {
    const q1 = quantile(sorted, 0.25);
    const q3 = quantile(sorted, 0.75);
    const reach = Math.max(5, 1.5 * (q3 - q1));
    const inside = sorted.filter((p) => p >= q1 - reach && p <= q3 + reach);
    return [inside[0] ?? sorted[0]!, inside.at(-1) ?? sorted.at(-1)!];
}

/** The price sheet's scale, 4 px in from each end of its box. */
const onSheetScale = (price: number) =>
    `calc(4px + (100% - 8px) * ${1 - axis(price)})`;

function TileFace({
    view,
    type,
    open,
}: {
    view: MarketView;
    type: TypeMarket;
    open: () => void;
}) {
    const present = view.present(type, view.time.current);
    const sells = present.map((p) => p.quote.sell).sort((a, b) => a - b);
    const mine = present.find((p) => p.owner.you);
    const rank = mine
        ? 1 + present.filter((p) => p.quote.sell < mine.quote.sell).length
        : null;
    const standing =
        rank === null
            ? null
            : present.length === 1
              ? "Only you"
              : rank === 1
                ? `Cheapest of ${present.length}`
                : `${ordinal(rank)} cheapest of ${present.length}`;
    const color = workshopFacilityColor(type.id);

    return (
        <button
            type="button"
            onClick={open}
            className="flex cursor-pointer flex-col rounded-xl border border-border-subtle bg-card p-3 text-left transition-colors hover:border-border-highlight"
        >
            <span className="flex w-full items-center gap-2">
                <Swatch id={type.id} />
                <span className="min-w-0 flex-1 truncate text-[14px] font-semibold">
                    {type.name}
                </span>
                <span className="shrink-0 text-[12px] text-muted-foreground">
                    {present.length}{" "}
                    {present.length === 1 ? "player" : "players"}
                </span>
            </span>
            <span className="mt-2 flex h-[132px] w-full gap-2">
                {/* The scale: the price sheet's, floor to ceiling. */}
                <span className="relative w-[62px] shrink-0">
                    {[0, 100, 200, CEILING].map((tick) => (
                        <span
                            key={tick}
                            className="absolute left-0 w-6 -translate-y-1/2 text-right text-[9px] leading-none text-muted-foreground"
                            style={{ top: onSheetScale(tick) }}
                        >
                            {tick}
                        </span>
                    ))}
                    <span className="absolute top-1 bottom-1 left-[30px] w-px bg-foreground/25" />
                    {present.map(({ owner, quote, key }) =>
                        owner.you ? null : (
                            <span key={key}>
                                <span
                                    className="absolute left-[27px] h-[2px] w-[9px] -translate-y-1/2 bg-foreground/55 transition-[top] duration-500 ease-out"
                                    style={{ top: onSheetScale(quote.sell) }}
                                />
                                {quote.buy !== null ? (
                                    <span
                                        className="absolute left-[24px] h-px w-[5px] -translate-y-1/2 bg-foreground/35 transition-[top] duration-500 ease-out"
                                        style={{ top: onSheetScale(quote.buy) }}
                                    />
                                ) : null}
                            </span>
                        ),
                    )}
                    {mine ? (
                        <span
                            className="absolute left-[24px] flex -translate-y-1/2 items-center gap-1 transition-[top] duration-200 ease-out"
                            style={{ top: onSheetScale(mine.quote.sell) }}
                        >
                            <span
                                className="h-2.5 w-3.5 rounded-[2px] border-2 border-card shadow"
                                style={{ backgroundColor: color }}
                            />
                            <span className="text-[11px] font-bold tabular-nums">
                                {mine.quote.sell}
                            </span>
                        </span>
                    ) : null}
                </span>
                <span className="flex min-w-0 flex-1 flex-col justify-center gap-0.5 text-[12px] tabular-nums">
                    <Figure label="Highest" value={sells.at(-1)!} />
                    <Figure label="Middle" value={Math.round(median(sells))} />
                    <Figure label="Lowest" value={sells[0]!} />
                    {standing ? (
                        <span className="mt-1.5 text-[12px] leading-tight font-semibold">
                            {standing}
                        </span>
                    ) : null}
                </span>
            </span>
            {type.storage ? (
                <span className="mt-1 text-[11px] text-muted-foreground">
                    Long ticks sell, short ticks buy
                </span>
            ) : null}
        </button>
    );
}

function Figure({ label, value }: { label: string; value: number }) {
    return (
        <span className="flex justify-between gap-2">
            <span className="text-muted-foreground">{label}</span>
            <span className="font-semibold">{value}</span>
        </span>
    );
}

/* ------------------------------------------------------ the opened tile */

function OpenedTile({
    view,
    type,
    slot,
    pickSlot,
    order,
    go,
    ticks,
    reduced,
}: {
    view: MarketView;
    type: TypeMarket;
    slot: number;
    pickSlot: (slot: number) => void;
    order: TypeMarket[];
    go: (id: FacilityId | null) => void;
    ticks: TickMode;
    reduced: boolean;
}) {
    const index = order.indexOf(type);
    const previous = order[index - 1];
    const next = order[index + 1];
    const count = view.present(type, slot).length;
    return (
        <div className="flex min-h-0 flex-1 flex-col px-4 pt-3 pb-2">
            <div className="flex items-center gap-2">
                <button
                    type="button"
                    onClick={() => go(null)}
                    aria-label="Back to all types"
                    className="-ml-1.5 flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-1 text-[13px] hover:bg-muted"
                >
                    <ArrowLeft className="size-4" />
                    All
                </button>
                <Swatch id={type.id} className="size-3.5" />
                <h2 className="min-w-0 truncate font-titles text-[18px] font-semibold">
                    {type.name}
                    <span className="font-normal text-muted-foreground">
                        {" "}
                        · {slotName(slot)}
                    </span>
                </h2>
                <LiveMark time={view.time} slot={slot} />
                <span className="ml-auto flex shrink-0 items-center">
                    <StepButton
                        label={previous?.name}
                        onClick={() => previous && go(previous.id)}
                    >
                        <ChevronLeft className="size-4" />
                    </StepButton>
                    <StepButton
                        label={next?.name}
                        onClick={() => next && go(next.id)}
                    >
                        <ChevronRight className="size-4" />
                    </StepButton>
                </span>
            </div>
            <History
                view={view}
                type={type}
                slot={slot}
                pickSlot={pickSlot}
                reduced={reduced}
            />
            <p className="mt-1 mb-1 text-[12px] text-muted-foreground">
                {count} {count === 1 ? "owner" : "owners"}, dearest at the top ·
                per MWh
            </p>
            <Detail
                view={view}
                type={type}
                slot={slot}
                ticks={ticks}
                reduced={reduced}
            />
        </div>
    );
}

function StepButton({
    label,
    onClick,
    children,
}: {
    label: string | undefined;
    onClick: () => void;
    children: ReactNode;
}) {
    return (
        <button
            type="button"
            disabled={!label}
            onClick={onClick}
            title={label}
            aria-label={label ? `Go to ${label}` : undefined}
            className="flex cursor-pointer items-center rounded-md p-1.5 hover:bg-muted disabled:cursor-default disabled:opacity-30 disabled:hover:bg-transparent"
        >
            {children}
        </button>
    );
}

/* ---- the history chart: the opened tile's time control */

const CHART_H = 92;

function History({
    view,
    type,
    slot,
    pickSlot,
    reduced,
}: {
    view: MarketView;
    type: TypeMarket;
    slot: number;
    pickSlot: (slot: number) => void;
    reduced: boolean;
}) {
    const [ref, { width }] = useSize<HTMLDivElement>();
    const { time } = view;
    const seasons = Array.from({ length: SLOTS }, (_, s) =>
        s <= time.current ? view.present(type, s) : null,
    );
    // The range covers the whiskers and the player's own prices; outliers
    // beyond it sit on the chart's edge.
    const values = seasons.flatMap((list) => {
        if (!list || list.length === 0) return [];
        const sells = list.map((p) => p.quote.sell).sort((a, b) => a - b);
        const own = list.filter((p) => p.owner.you).map((p) => p.quote.sell);
        const [low, high] = whiskers(sells);
        return [low, high, ...own];
    });
    let lo = Math.min(...values);
    let hi = Math.max(...values);
    const pad = Math.max(3, (hi - lo) * 0.08);
    lo -= pad;
    hi += pad;
    const tween = useTweened({ lo, hi }, reduced);
    lo = tween("lo");
    hi = tween("hi");

    const top = 16;
    const bottom = 16;
    const y = (price: number) =>
        top + (1 - (price - lo) / (hi - lo)) * (CHART_H - top - bottom);
    const w = width / SLOTS;
    const x = (s: number) => (s + 0.5) * w;
    const box = Math.min(14, w * 0.5);

    const own = seasons.map(
        (list) => list?.find((p) => p.owner.you)?.quote.sell ?? null,
    );
    const ownPath = own
        .map((price, s) =>
            price === null
                ? ""
                : `${own[s - 1] == null ? "M" : "L"}${x(s)},${y(price)}`,
        )
        .join(" ");

    return (
        <div ref={ref} className="mt-2 shrink-0" style={{ height: CHART_H }}>
            {width > 0 ? (
                <svg width={width} height={CHART_H} className="block">
                    {Array.from({ length: ROUNDS }, (_, r) => (
                        <g key={r}>
                            <rect
                                x={r * 4 * w}
                                y={top - 4}
                                width={4 * w}
                                height={CHART_H - top - bottom + 8}
                                className={cn(
                                    "fill-current",
                                    r % 2
                                        ? "text-foreground/[0.06]"
                                        : "text-foreground/[0.02]",
                                )}
                            />
                            <text
                                x={r * 4 * w + 4}
                                y={CHART_H - 3}
                                className="fill-current text-[10px] text-muted-foreground"
                            >
                                Round {r + 1}
                            </text>
                        </g>
                    ))}
                    {/* The selected season: a backdrop only. */}
                    <rect
                        x={slot * w + 1}
                        y={top - 4}
                        width={w - 2}
                        height={CHART_H - top - bottom + 8}
                        rx={4}
                        className="fill-current text-brand/25"
                    />
                    {SLOT_LIST.map((s) => {
                        const list = seasons[s];
                        if (!list)
                            return (
                                <rect
                                    key={s}
                                    x={s * w + 3}
                                    y={top}
                                    width={Math.max(0, w - 6)}
                                    height={CHART_H - top - bottom}
                                    rx={3}
                                    strokeDasharray="2 3"
                                    className="fill-none stroke-current text-foreground/15"
                                />
                            );
                        const sells = list
                            .map((p) => p.quote.sell)
                            .sort((a, b) => a - b);
                        if (sells.length === 0) return null;
                        const q1 = quantile(sells, 0.25);
                        const q3 = quantile(sells, 0.75);
                        const [low, high] = whiskers(sells);
                        const edge = (price: number) =>
                            Math.min(CHART_H - bottom, Math.max(top, y(price)));
                        return (
                            <g
                                key={s}
                                className="text-foreground/60"
                                stroke="currentColor"
                            >
                                <line
                                    x1={x(s)}
                                    x2={x(s)}
                                    y1={y(high)}
                                    y2={y(low)}
                                />
                                {sells
                                    .filter((p) => p < low || p > high)
                                    .map((p) => (
                                        <circle
                                            key={p}
                                            cx={x(s)}
                                            cy={edge(p)}
                                            r={1.8}
                                            className="fill-current"
                                        />
                                    ))}
                                <rect
                                    x={x(s) - box / 2}
                                    y={y(q3)}
                                    width={box}
                                    height={Math.max(1, y(q1) - y(q3))}
                                    className="fill-card"
                                />
                                <line
                                    x1={x(s) - box / 2}
                                    x2={x(s) + box / 2}
                                    y1={y(median(sells))}
                                    y2={y(median(sells))}
                                    strokeWidth={2}
                                />
                            </g>
                        );
                    })}
                    {ownPath ? (
                        <g style={{ color: workshopFacilityColor(type.id) }}>
                            <path
                                d={ownPath}
                                fill="none"
                                stroke="currentColor"
                                strokeWidth={2}
                            />
                            {SLOT_LIST.map(
                                (s) => [s, own[s] ?? null] as const,
                            ).map(([s, price]) =>
                                price === null ? null : (
                                    <circle
                                        key={s}
                                        cx={x(s)}
                                        cy={y(price)}
                                        r={2.5}
                                        fill="currentColor"
                                    />
                                ),
                            )}
                        </g>
                    ) : null}
                    {Array.from({ length: ROUNDS - 1 }, (_, r) => (
                        <line
                            key={r}
                            x1={(r + 1) * 4 * w}
                            x2={(r + 1) * 4 * w}
                            y1={top - 6}
                            y2={CHART_H - 2}
                            className="stroke-current text-foreground/30"
                        />
                    ))}
                    {time.live ? (
                        <text
                            x={x(time.current)}
                            y={10}
                            textAnchor="middle"
                            className="fill-current text-[10px] font-bold text-success motion-safe:animate-[mp-now_1.6s_ease-in-out_infinite]"
                        >
                            Now
                        </text>
                    ) : null}
                    {SLOT_LIST.map((s) =>
                        seasons[s] ? (
                            <rect
                                key={s}
                                x={s * w}
                                y={0}
                                width={w}
                                height={CHART_H}
                                fill="transparent"
                                className="cursor-pointer"
                                onClick={() => pickSlot(s)}
                            >
                                <title>{slotName(s)}</title>
                            </rect>
                        ) : null,
                    )}
                </svg>
            ) : null}
        </div>
    );
}

/* ---- the zoomed scale, the leader lines and the table */

const HEAD = 26;
const RAIL = 40;
const MAX_TICK = 46;
/** Where the leader lines end and the table starts. */
const TABLE_X = RAIL + MAX_TICK + 46;

function Detail({
    view,
    type,
    slot,
    ticks,
    reduced,
}: {
    view: MarketView;
    type: TypeMarket;
    slot: number;
    ticks: TickMode;
    reduced: boolean;
}) {
    const [ref, { height }] = useSize<HTMLDivElement>();
    const table = useRef<HTMLDivElement>(null);
    const [scroll, setScroll] = useState(0);
    const [hover, setHover] = useState<string | null>(null);
    const ROW = type.storage ? 36 : 30;

    const present = view.present(type, slot);
    const rows = [...present].sort((a, b) => b.quote.sell - a.quote.sell);
    const values = present.flatMap((p) =>
        p.quote.buy === null ? [p.quote.sell] : [p.quote.sell, p.quote.buy],
    );
    const plot = 10;
    const scale = brokenScale(values, plot, height - plot);

    // Ticks are tweened in pixels, so they glide when the zoom changes too.
    const targets: Record<string, number> = {};
    rows.forEach((row, i) => {
        targets[`i:${row.key}`] = i;
        targets[`s:${row.key}`] = scale.y(row.quote.sell);
        if (row.quote.buy !== null)
            targets[`b:${row.key}`] = scale.y(row.quote.buy);
    });
    const tween = useTweened(targets, reduced);

    const biggest = Math.max(...present.map((p) => p.owner.mw));
    const tickLength = (mw: number) => {
        const share = mw / biggest;
        if (ticks === "same") return 22;
        return (
            6 + (MAX_TICK - 6) * (ticks === "root" ? Math.sqrt(share) : share)
        );
    };

    // Rows out of view keep their line, which ends at the table's edge.
    const rowY = (i: number) => HEAD + i * ROW + ROW / 2 - scroll;
    const above = rows.filter((_, i) => rowY(i) < HEAD + ROW / 3).length;
    const below = rows.filter((_, i) => rowY(i) > height - ROW / 3).length;

    const previous = (owner: Owner) =>
        slot > owner.joined ? owner.quotes[slot - 1] : null;

    return (
        <div ref={ref} className="relative min-h-0 flex-1">
            {height > 0 ? (
                <svg
                    width={TABLE_X}
                    height={height}
                    className="pointer-events-none absolute top-0 left-0"
                >
                    <line
                        x1={RAIL}
                        x2={RAIL}
                        y1={plot}
                        y2={height - plot}
                        className="stroke-current text-foreground/30"
                    />
                    {scale.labels.map(({ value, at }) => (
                        <text
                            key={`${value}-${at}`}
                            x={RAIL - 6}
                            y={at + 3}
                            textAnchor="end"
                            className="fill-current text-[10px] text-muted-foreground tabular-nums"
                        >
                            {value}
                        </text>
                    ))}
                    {scale.breaks.map((at) => (
                        // The rail is cut where an empty stretch was left out.
                        <g key={at}>
                            <rect
                                x={RAIL - 5}
                                y={at - 5}
                                width={10}
                                height={10}
                                className="fill-current text-[var(--color-background)]"
                            />
                            {[-3, 3].map((dy) => (
                                <line
                                    key={dy}
                                    x1={RAIL - 6}
                                    x2={RAIL + 6}
                                    y1={at + dy + 2}
                                    y2={at + dy - 2}
                                    className="stroke-current text-foreground/50"
                                />
                            ))}
                        </g>
                    ))}
                    {rows.map((row) => {
                        const { owner, key } = row;
                        const ty = tween(`s:${key}`);
                        const length = tickLength(owner.mw);
                        const ry =
                            HEAD + tween(`i:${key}`) * ROW + ROW / 2 - scroll;
                        const end = Math.min(height, Math.max(HEAD, ry));
                        const clipped = end !== ry;
                        const lit = hover === key;
                        const color = owner.you
                            ? workshopFacilityColor(type.id)
                            : undefined;
                        const x0 = RAIL + length;
                        return (
                            <g
                                key={key}
                                className={cn(
                                    owner.you
                                        ? ""
                                        : lit
                                          ? "text-foreground"
                                          : "text-foreground/55",
                                )}
                                style={color ? { color } : undefined}
                            >
                                {row.quote.buy !== null ? (
                                    <>
                                        <line
                                            x1={RAIL - 1}
                                            x2={RAIL - 1}
                                            y1={ty}
                                            y2={tween(`b:${key}`)}
                                            stroke="currentColor"
                                            strokeOpacity={0.35}
                                        />
                                        <line
                                            x1={RAIL - 10}
                                            x2={RAIL}
                                            y1={tween(`b:${key}`)}
                                            y2={tween(`b:${key}`)}
                                            stroke="currentColor"
                                            strokeWidth={owner.you ? 2 : 1}
                                        />
                                    </>
                                ) : null}
                                <line
                                    x1={RAIL}
                                    x2={x0}
                                    y1={ty}
                                    y2={ty}
                                    stroke="currentColor"
                                    strokeWidth={owner.you ? 4 : lit ? 3 : 2}
                                    strokeLinecap="round"
                                />
                                <path
                                    d={`M${x0},${ty} C${x0 + 22},${ty} ${TABLE_X - 22},${end} ${TABLE_X},${end}`}
                                    fill="none"
                                    stroke="currentColor"
                                    strokeWidth={owner.you || lit ? 1.5 : 1}
                                    strokeOpacity={owner.you || lit ? 1 : 0.6}
                                    strokeDasharray={
                                        clipped ? "2 3" : undefined
                                    }
                                />
                            </g>
                        );
                    })}
                </svg>
            ) : null}
            <div
                ref={table}
                onScroll={(event) => setScroll(event.currentTarget.scrollTop)}
                className="absolute inset-y-0 right-0 overflow-y-auto overscroll-contain"
                style={{ left: TABLE_X }}
            >
                <div
                    className="sticky top-0 z-10 grid items-end gap-x-2 border-b border-border-subtle bg-background pb-1 text-[11px] font-semibold text-muted-foreground"
                    style={{
                        height: HEAD,
                        gridTemplateColumns: COLUMNS,
                    }}
                >
                    <span className="pl-2">Player</span>
                    <span className="text-right">
                        {type.storage ? "Sell / buy" : "Price"}
                    </span>
                    <span className="text-right">Change</span>
                    <span className="pr-2 text-right">Capacity</span>
                </div>
                <div className="relative" style={{ height: rows.length * ROW }}>
                    {rows.map((row) => {
                        const { owner, quote, key } = row;
                        const before = previous(owner);
                        const change = before ? quote.sell - before.sell : null;
                        const flash = view.flashes[key] ?? 0;
                        return (
                            <div
                                key={key}
                                onPointerEnter={() => setHover(key)}
                                onPointerLeave={() => setHover(null)}
                                className={cn(
                                    "absolute inset-x-0 top-0 grid items-center gap-x-2 rounded-md text-[13px] tabular-nums",
                                    owner.you
                                        ? "bg-brand/15 font-semibold"
                                        : hover === key && "bg-muted",
                                )}
                                style={{
                                    height: ROW,
                                    transform: `translateY(${tween(`i:${key}`) * ROW}px)`,
                                    gridTemplateColumns: COLUMNS,
                                }}
                            >
                                {flash > 0 && slot === view.time.current ? (
                                    <span
                                        key={flash}
                                        className="pointer-events-none absolute inset-0 rounded-md motion-safe:animate-[mp-flash_1s_ease-out_forwards]"
                                    />
                                ) : null}
                                <span className="truncate pl-2">
                                    {owner.player}
                                </span>
                                <span className="text-right">
                                    {quote.buy === null ? (
                                        quote.sell
                                    ) : (
                                        <span className="flex flex-col leading-tight">
                                            <span>{quote.sell}</span>
                                            <span className="text-[11px] text-muted-foreground">
                                                {quote.buy}
                                            </span>
                                        </span>
                                    )}
                                </span>
                                <span className="text-right text-[12px] text-muted-foreground">
                                    {change === null
                                        ? "new"
                                        : change === 0
                                          ? "±0"
                                          : change > 0
                                            ? `+${change}`
                                            : `−${-change}`}
                                </span>
                                <span className="pr-2 text-right text-[12px]">
                                    {owner.mwh === null ? (
                                        `${owner.mw} MW`
                                    ) : (
                                        <span className="flex flex-col leading-tight">
                                            <span>{owner.mw} MW</span>
                                            <span className="text-[11px] text-muted-foreground">
                                                {owner.mwh} MWh
                                            </span>
                                        </span>
                                    )}
                                </span>
                            </div>
                        );
                    })}
                </div>
            </div>
            {above > 0 ? (
                <MorePill
                    style={{ top: HEAD + 2 }}
                    onClick={() =>
                        table.current?.scrollBy({
                            top: -ROW * above,
                            behavior: "smooth",
                        })
                    }
                >
                    {above} more above
                </MorePill>
            ) : null}
            {below > 0 ? (
                <MorePill
                    style={{ bottom: 2 }}
                    onClick={() =>
                        table.current?.scrollBy({
                            top: ROW * below,
                            behavior: "smooth",
                        })
                    }
                >
                    {below} more below
                </MorePill>
            ) : null}
        </div>
    );
}

/**
 * A linear scale that leaves out wide empty stretches, such as the gap between
 * storage's buy and sell prices or the one below a lone outlier. Each cluster
 * of prices keeps its own zoom; a cut on the rail marks each stretch left out.
 */
function brokenScale(values: number[], top: number, bottom: number) {
    const sorted = [...new Set(values)].sort((a, b) => a - b);
    const span = sorted.at(-1)! - sorted[0]!;
    const clusters: [number, number][] = [];
    if (span < 4) {
        const middle = (sorted[0]! + sorted.at(-1)!) / 2;
        clusters.push([middle - 10, middle + 10]);
    } else {
        let from = sorted[0]!;
        for (let i = 1; i <= sorted.length; i++) {
            const gap =
                i < sorted.length ? sorted[i]! - sorted[i - 1]! : Infinity;
            if (gap > Math.max(span * 0.25, 20)) {
                const to = sorted[i - 1]!;
                const pad = Math.max(2, (to - from) * 0.06);
                clusters.push([from - pad, to + pad]);
                if (i < sorted.length) from = sorted[i]!;
            }
        }
    }
    // Dearest at the top, so walk the clusters from the highest down.
    clusters.reverse();
    const BREAK = 22;
    const room = Math.max(0, bottom - top - BREAK * (clusters.length - 1));
    const spans = clusters.map(([lo, hi]) => hi - lo);
    const total = spans.reduce((a, b) => a + b, 0);
    let sizes = spans.map((s) => Math.max(28, (room * s) / total));
    const sum = sizes.reduce((a, b) => a + b, 0);
    sizes = sizes.map((s) => (s * room) / sum);
    const bands: { lo: number; hi: number; from: number; to: number }[] = [];
    let at = top;
    clusters.forEach(([lo, hi], i) => {
        bands.push({ lo, hi, from: at, to: at + sizes[i]! });
        at += sizes[i]! + BREAK;
    });
    const y = (price: number) => {
        const band =
            bands.find((b) => price >= b.lo && price <= b.hi) ??
            bands.reduce((best, b) =>
                Math.abs(price - (b.lo + b.hi) / 2) <
                Math.abs(price - (best.lo + best.hi) / 2)
                    ? b
                    : best,
            );
        const share = (price - band.lo) / (band.hi - band.lo);
        return band.to - share * (band.to - band.from);
    };
    const labels = bands.flatMap((b) => [
        { value: Math.round(b.hi), at: b.from },
        ...(b.to - b.from > 44 ? [{ value: Math.round(b.lo), at: b.to }] : []),
    ]);
    const breaks = bands.slice(1).map((b) => b.from - BREAK / 2);
    return { y, labels, breaks };
}

const COLUMNS = "minmax(0,1fr) 3.6rem 3.2rem 5.2rem";

function MorePill({
    style,
    onClick,
    children,
}: {
    style: React.CSSProperties;
    onClick: () => void;
    children: ReactNode;
}) {
    return (
        <button
            type="button"
            onClick={onClick}
            className="absolute z-20 cursor-pointer rounded-full border border-border-subtle bg-popover px-2 py-0.5 text-[11px] font-semibold shadow-sm hover:bg-muted"
            style={{ left: TABLE_X - 30, ...style }}
        >
            {children}
        </button>
    );
}
