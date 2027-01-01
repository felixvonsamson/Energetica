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
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "@energetica/ui/components/dropdown-menu";
import { cn } from "@energetica/ui/lib/utils";
import { ArrowLeft, Check, ChevronDown } from "lucide-react";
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
    live: "Round 2 spring, prices open",
    first: "Round 1 spring, prices open (no history)",
    between: "Round 2 summer, prices final",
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
    /** Which way the last live change went. */
    moves: Record<string, number>;
}

const KEYFRAMES = `
@keyframes mp-flash { from { background-color: color-mix(in oklab, var(--flash) 38%, transparent); } to { background-color: transparent; } }
@keyframes mp-now { 0%, 100% { opacity: 1; } 50% { opacity: 0.35; } }
`;

export function MarketPrices({
    game,
    target,
    targetKey,
}: {
    game: Game;
    /** The facility type the tablet's search opens; null for all of them. */
    target?: FacilityId | null;
    /** Changes with every search. */
    targetKey: number;
}) {
    const settings = useContext(MarketSettingsContext);
    const chosen: MarketCase =
        settings.case ?? (game.moment.id === "r2-prices" ? "live" : "between");
    // A new moment starts the fake market again.
    return (
        <Market
            key={chosen}
            game={game}
            time={TIMES[chosen]}
            target={target}
            targetKey={targetKey}
        />
    );
}

function Market({
    game,
    time,
    target,
    targetKey,
}: {
    game: Game;
    time: Time;
    target?: FacilityId | null;
    targetKey: number;
}) {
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
        moves: Record<string, number>;
    }>({ quotes: {}, flashes: {}, moves: {} });
    useEffect(() => {
        if (!time.live) return;
        const id = setInterval(() => {
            setLive((before) => {
                const quotes = { ...before.quotes };
                const flashes = { ...before.flashes };
                const moves = { ...before.moves };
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
                    if (sell === old.sell) continue;
                    flashes[key] = (flashes[key] ?? 0) + 1;
                    moves[key] = sell - old.sell;
                }
                return { quotes, flashes, moves };
            });
        }, 500);
        return () => clearInterval(id);
    }, [time, types]);

    const view: MarketView = {
        types,
        time,
        flashes: live.flashes,
        moves: live.moves,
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
    const [seenTarget, setSeenTarget] = useState(-1);
    if (seenTarget !== targetKey) {
        setSeenTarget(targetKey);
        if (target !== undefined) {
            setOpen(target);
            setSlot(null);
        }
    }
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
        <span className="inline-flex items-center gap-1.5 rounded-full bg-card px-2 py-0.5 text-[12px] font-semibold text-success">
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
            className={cn(
                // The ring keeps solar's yellow visible on the light cards.
                "size-3 shrink-0 rounded-[3px] ring-1 ring-foreground/20",
                className,
            )}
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
        <div className="grid grid-cols-2 gap-3 @[700px]:grid-cols-3 @[960px]:grid-cols-4">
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
                    <Heading>Facility types you own</Heading>
                    {grid(yours)}
                </>
            ) : null}
            {others.length > 0 ? (
                <>
                    <Heading>Facility types only other players own</Heading>
                    {grid(others)}
                </>
            ) : null}
            {nobody.length > 0 ? (
                <p className="mt-4 text-[13px] text-muted-foreground">
                    No player owns these facility types:{" "}
                    {nobody.map((t) => t.name).join(", ")}.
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
    const slot = view.time.current;
    const present = view.present(type, slot);
    const sells = present.map((p) => p.quote.sell).sort((a, b) => a - b);
    const mine = present.find((p) => p.owner.you);
    const color = workshopFacilityColor(type.id);
    const now = median(sells);
    // The same season a Round earlier, as Felix asked for.
    const before = slot >= SEASONS.length ? slot - SEASONS.length : null;
    const earlier =
        before === null
            ? []
            : view
                  .present(type, before)
                  .map((p) => p.quote.sell)
                  .sort((a, b) => a - b);
    const change =
        earlier.length > 0
            ? Math.round(now) - Math.round(median(earlier))
            : null;

    return (
        <button
            type="button"
            onClick={open}
            className="flex h-[184px] cursor-pointer gap-2 rounded-xl border border-border-subtle bg-card p-3 pl-1.5 text-left transition-colors hover:border-border-highlight"
        >
            {/* The scale takes the tile's whole height: the price sheet's,
                floor to ceiling. Selling prices are ticks left of the line,
                buying prices right of it. */}
            <span className="relative w-[58px] shrink-0 self-stretch">
                {FACE_LABELS.map((tick) => (
                    <span
                        key={tick}
                        className="absolute left-0 w-6 -translate-y-1/2 text-right text-[9px] leading-none text-muted-foreground tabular-nums"
                        style={{ top: onSheetScale(tick) }}
                    >
                        {tick}
                    </span>
                ))}
                <span className="absolute top-1 bottom-1 left-[40px] w-px bg-foreground/25" />
                {present.map(({ owner, quote, key }) =>
                    owner.you ? null : (
                        <span key={key}>
                            <span
                                className="absolute left-[30px] h-[2px] w-[10px] -translate-y-1/2 bg-foreground transition-[top] duration-500 ease-out"
                                style={{ top: onSheetScale(quote.sell) }}
                            />
                            {quote.buy !== null ? (
                                <span
                                    className="absolute left-[41px] h-[2px] w-[10px] -translate-y-1/2 bg-foreground transition-[top] duration-500 ease-out"
                                    style={{ top: onSheetScale(quote.buy) }}
                                />
                            ) : null}
                        </span>
                    ),
                )}
                {mine ? (
                    <>
                        <YourMark
                            left={27}
                            color={color}
                            price={mine.quote.sell}
                        />
                        {mine.quote.buy !== null ? (
                            <YourMark
                                left={40}
                                color={color}
                                price={mine.quote.buy}
                            />
                        ) : null}
                    </>
                ) : null}
            </span>
            <span className="flex min-w-0 flex-1 flex-col">
                <span className="flex items-start gap-2">
                    <Swatch id={type.id} className="mt-0.5" />
                    <span className="line-clamp-2 min-w-0 text-[14px] leading-tight font-semibold">
                        {type.name}
                    </span>
                </span>
                {type.storage ? (
                    <span className="mt-0.5 text-[11px] leading-tight text-muted-foreground">
                        Selling left of the line, buying right
                    </span>
                ) : null}
                <span className="my-auto flex flex-col gap-1 text-[13px] leading-tight">
                    <Figure label="Bids" value={present.length} />
                    <Figure
                        label="Median"
                        value={
                            <span className={moveColour(change)}>
                                {Math.round(now)}
                            </span>
                        }
                    />
                    {change !== null ? (
                        <Figure
                            label={`Since Round ${Math.floor(before! / SEASONS.length) + 1}`}
                            value={<Trend change={change} />}
                        />
                    ) : null}
                    {mine ? (
                        <Figure
                            label="Your price"
                            value={
                                mine.quote.buy === null
                                    ? mine.quote.sell
                                    : `${mine.quote.sell} / ${mine.quote.buy}`
                            }
                            strong
                        />
                    ) : null}
                </span>
            </span>
        </button>
    );
}

/** The player's own price on a tile's scale, in their facility's colour. */
function YourMark({
    left,
    color,
    price,
}: {
    left: number;
    color: string;
    price: number;
}) {
    return (
        <span
            className="absolute -translate-y-1/2 transition-[top] duration-200 ease-out"
            style={{ left, top: onSheetScale(price) }}
        >
            <span
                className="block h-2.5 w-3.5 rounded-[2px] border-[1.5px] border-foreground"
                style={{ backgroundColor: color }}
            />
        </span>
    );
}

/** A triangle up or down, and by how much a price moved. */
function Trend({ change }: { change: number }) {
    if (change === 0) return <span>same</span>;
    return (
        <span
            className={cn("inline-flex items-center gap-1", moveColour(change))}
        >
            <svg
                aria-hidden
                viewBox="0 0 10 8"
                className={cn(
                    "h-2 w-2.5 shrink-0 fill-current",
                    change < 0 && "rotate-180",
                )}
            >
                <path d="M5 0 10 8H0Z" />
            </svg>
            {change > 0 ? `+${change}` : `−${-change}`}
        </span>
    );
}

/** Green for a price that went up, red for one that went down. */
const moveColour = (change: number | null) =>
    change === null || change === 0
        ? undefined
        : change > 0
          ? "text-[var(--up)]"
          : "text-[var(--down)]";

/** The labels on a tile's scale, as on the price sheet. */
const FACE_LABELS = [0, 50, 100, 150, 200, 500, CEILING];

function Figure({
    label,
    value,
    strong = false,
}: {
    label: string;
    value: ReactNode;
    strong?: boolean;
}) {
    return (
        <span
            className={cn("flex justify-between gap-2", strong && "font-bold")}
        >
            <span className={strong ? undefined : "text-muted-foreground"}>
                {label}
            </span>
            <span className="font-mono font-medium tracking-tight">
                {value}
            </span>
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
    const count = view.present(type, slot).length;
    return (
        // On the cards' own colour: red and green are hard to read on green.
        <div className="flex min-h-0 flex-1 flex-col bg-card px-4 pt-3 pb-2">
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
                <TypePicker type={type} order={order} go={go} />
                {/* The season sits at the right edge, so the Live mark
                    coming and going beside it moves nothing. */}
                <span className="ml-auto flex min-w-0 items-center gap-2">
                    <LiveMark time={view.time} slot={slot} />
                    <span className="truncate font-titles text-[18px] text-muted-foreground">
                        {slotName(slot)}
                    </span>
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
                {count} {count === 1 ? "owner" : "owners"} · prices per MWh,
                highest at the top. Above, green seasons have a higher median
                than the one before, red a lower one.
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

/**
 * The type's name is also the way to another type. It looks like a title until
 * hovered. Pressing on it, dragging to a type and letting go picks that type in
 * one gesture, as in a macOS menu: Radix's menu items fire on pointer up.
 */
function TypePicker({
    type,
    order,
    go,
}: {
    type: TypeMarket;
    order: TypeMarket[];
    go: (id: FacilityId) => void;
}) {
    const owned = (t: TypeMarket) => t.owners.some((o) => o.you);
    const groups = [
        { title: "Facility types you own", types: order.filter(owned) },
        {
            title: "Facility types only other players own",
            types: order.filter((t) => !owned(t)),
        },
    ].filter((g) => g.types.length > 0);
    return (
        <DropdownMenu>
            <DropdownMenuTrigger className="group -mx-1 flex min-w-0 shrink-0 cursor-pointer items-center gap-2 rounded-md px-1 py-0.5 outline-none hover:bg-foreground/[0.07] focus-visible:ring-2 focus-visible:ring-border-highlight data-[state=open]:bg-foreground/10">
                <Swatch id={type.id} className="size-3.5" />
                <span className="truncate font-titles text-[18px] font-semibold">
                    {type.name}
                </span>
                <ChevronDown className="-ml-1 size-4 shrink-0 opacity-0 transition-opacity group-hover:opacity-60 group-focus-visible:opacity-60 group-data-[state=open]:opacity-100" />
            </DropdownMenuTrigger>
            <DropdownMenuContent
                align="start"
                // Outside the tablet in the page, so it needs the app's colours.
                data-app="prices"
                className="min-w-60"
            >
                {groups.map((group, i) => (
                    <div key={group.title}>
                        {i > 0 ? <DropdownMenuSeparator /> : null}
                        <DropdownMenuLabel className="text-[11px] font-semibold text-muted-foreground">
                            {group.title}
                        </DropdownMenuLabel>
                        {group.types.map((t) => (
                            <DropdownMenuItem
                                key={t.id}
                                onSelect={() => go(t.id)}
                                className="gap-2"
                            >
                                <Swatch id={t.id} />
                                <span className="flex-1">{t.name}</span>
                                {t.id === type.id ? (
                                    <Check className="size-4" />
                                ) : null}
                            </DropdownMenuItem>
                        ))}
                    </div>
                ))}
            </DropdownMenuContent>
        </DropdownMenu>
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
    // Each Round is a panel; the seasons inside are evenly spaced, and Rounds
    // sit a little further apart. A season's box sits 4 px inside its panel
    // on every side.
    const PAD = 2;
    const GAP = 10;
    const panel = (width - (ROUNDS - 1) * GAP) / ROUNDS;
    const w = (panel - 2 * PAD) / 4;
    const panelX = (r: number) => r * (panel + GAP);
    const left = (s: number) => panelX(Math.floor(s / 4)) + PAD + (s % 4) * w;
    const x = (s: number) => left(s) + w / 2;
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
                            {/* Every Round gets the same panel; the gaps
                                between panels tell Rounds apart. */}
                            <rect
                                x={panelX(r)}
                                y={top - 4}
                                width={panel}
                                height={CHART_H - top - bottom + 8}
                                rx={6}
                                className="fill-current text-foreground/[0.05]"
                            />
                            <text
                                x={panelX(r) + 4}
                                y={CHART_H - 3}
                                className="fill-current text-[10px] text-muted-foreground"
                            >
                                Round {r + 1}
                            </text>
                        </g>
                    ))}
                    {/* The selected season: a backdrop only. */}
                    <rect
                        x={left(slot)}
                        y={top - 4}
                        width={w}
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
                                    x={left(s) + 2}
                                    y={top}
                                    width={Math.max(0, w - 4)}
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
                        const earlier = (seasons[s - 1] ?? [])
                            .map((p) => p.quote.sell)
                            .sort((a, b) => a - b);
                        const moved =
                            earlier.length > 0
                                ? Math.round(median(sells)) -
                                  Math.round(median(earlier))
                                : null;
                        const edge = (price: number) =>
                            Math.min(CHART_H - bottom, Math.max(top, y(price)));
                        return (
                            <g
                                key={s}
                                className={
                                    moveColour(moved) ?? "text-foreground/60"
                                }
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
                                    className="fill-surface-raised"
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
                                x={left(s)}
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

/* ---- the zoomed scales, the leader lines and the table */

const HEAD = 28;
/** Room beside a rail for its labels. */
const LABELS = 40;

type Side = "sell" | "buy";

/** A season's range of prices, padded, and never narrower than 20. */
function zoom(values: number[]): [number, number] {
    let lo = Math.min(...values);
    let hi = Math.max(...values);
    if (hi - lo < 20) {
        const middle = (hi + lo) / 2;
        return [middle - 10, middle + 10];
    }
    const pad = (hi - lo) * 0.05;
    lo -= pad;
    hi += pad;
    return [lo, hi];
}

/** Round values between lo and hi, about `count` of them. */
function niceTicks(lo: number, hi: number, count: number) {
    const raw = (hi - lo) / Math.max(1, count);
    const power = 10 ** Math.floor(Math.log10(raw));
    const m = raw / power;
    const step = (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * power;
    const values: number[] = [];
    for (let v = Math.ceil(lo / step) * step; v <= hi; v += step)
        values.push(Math.round(v));
    return values;
}

/** How far a price moved since the season before, or null if it is new. */
function changeOf(slot: number, owner: Owner, now: number, side: Side) {
    if (slot <= owner.joined) return null;
    const before = owner.quotes[slot - 1]!;
    return now - (side === "sell" ? before.sell : before.buy!);
}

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
    const [ref, { width, height }] = useSize<HTMLDivElement>();
    const table = useRef<HTMLDivElement>(null);
    const [scroll, setScroll] = useState(0);
    const [hover, setHover] = useState<string | null>(null);
    const [sortBy, setSortBy] = useState<Side>("sell");
    const storage = type.storage;
    const side: Side = storage ? sortBy : "sell";
    const ROW = storage ? 34 : 30;

    const present = view.present(type, slot);
    const priceOf = (p: Present, s: Side) =>
        s === "sell" ? p.quote.sell : (p.quote.buy ?? 0);
    const rows = [...present].sort(
        (a, b) => priceOf(b, side) - priceOf(a, side),
    );

    // The table takes what it needs; the scales and their lines get the rest.
    // Column widths in px; the player's name takes what is left, at least
    // NAME. When the tablet runs out of width, the scales shrink first, then
    // the change column goes.
    const NAME = 72;
    const GAP = 8;
    const columnsOf = (compact: boolean) => [
        ...(storage ? [44, 44] : [50]),
        ...(compact ? [] : [52]),
        70,
    ];
    const needOf = (list: number[]) =>
        NAME + list.reduce((a, b) => a + b, 0) + GAP * list.length;
    const minSides = storage ? 2 * 76 : 90;
    const compact = width - needOf(columnsOf(false)) < minSides;
    const widths = columnsOf(compact);
    const tableWidth = Math.max(
        needOf(widths),
        Math.min(storage ? 420 : 360, width - (storage ? 220 : 130)),
    );
    const sideWidth = storage ? (width - tableWidth) / 2 : width - tableWidth;
    const tableLeft = sideWidth;
    const tableRight = tableLeft + tableWidth;
    const maxTick = Math.max(
        10,
        Math.min(110, (sideWidth - LABELS - 14) * 0.5),
    );

    const top = storage ? 26 : 12;
    const bottom = 12;
    const sell = zoom(present.map((p) => p.quote.sell));
    const buy = storage ? zoom(present.map((p) => p.quote.buy ?? 0)) : sell;
    const targets: Record<string, number> = {
        sLo: sell[0],
        sHi: sell[1],
        bLo: buy[0],
        bHi: buy[1],
    };
    rows.forEach((row, i) => {
        targets[`i:${row.key}`] = i;
        targets[`s:${row.key}`] = row.quote.sell;
        if (row.quote.buy !== null) targets[`b:${row.key}`] = row.quote.buy;
    });
    const tween = useTweened(targets, reduced);

    const biggest = Math.max(...present.map((p) => p.owner.mw));
    const tickLength = (mw: number) => {
        if (ticks === "same") return maxTick * 0.5;
        const share = mw / biggest;
        return (
            8 + (maxTick - 8) * (ticks === "root" ? Math.sqrt(share) : share)
        );
    };

    // Rows out of view keep their lines, which end at the table's edge.
    const rowY = (i: number) => HEAD + i * ROW + ROW / 2 - scroll;
    const above = rows.filter((_, i) => rowY(i) < HEAD + ROW / 3).length;
    const below = rows.filter((_, i) => rowY(i) > height - ROW / 3).length;
    const color = workshopFacilityColor(type.id);

    const drawSide = (which: Side) => {
        const left = which === "sell";
        const dir = left ? 1 : -1;
        const rail = left ? LABELS : width - LABELS;
        const edge = left ? tableLeft : tableRight;
        const lo = tween(left ? "sLo" : "bLo");
        const hi = tween(left ? "sHi" : "bHi");
        const y = (price: number) =>
            top + (1 - (price - lo) / (hi - lo)) * (height - top - bottom);
        const ticksAt = rows.map((row) => ({
            key: row.key,
            at: y(tween(`${left ? "s" : "b"}:${row.key}`)),
        }));
        // Hovering a tick lights its row, as hovering the row lights the
        // tick. One area per scale picks the tick nearest the pointer, so
        // clustered ticks don't hide each other and a lone one is easy to hit.
        const reach = Math.max(...rows.map((r) => tickLength(r.owner.mw)));
        const pick = (event: React.PointerEvent<SVGRectElement>) => {
            const box =
                event.currentTarget.ownerSVGElement!.getBoundingClientRect();
            const pointer = event.clientY - box.top;
            let best: string | null = null;
            let distance = 12;
            for (const tick of ticksAt) {
                const d = Math.abs(tick.at - pointer);
                if (d <= distance) {
                    best = tick.key;
                    distance = d;
                }
            }
            setHover(best);
        };
        return (
            <g key={which}>
                <rect
                    x={left ? rail - 14 : rail - reach - 14}
                    y={0}
                    width={reach + 28}
                    height={height}
                    fill="transparent"
                    pointerEvents="all"
                    onPointerMove={pick}
                    onPointerLeave={() => setHover(null)}
                />
                {storage ? (
                    <text
                        x={rail}
                        y={11}
                        textAnchor="middle"
                        className="fill-current text-[11px] font-semibold text-muted-foreground"
                    >
                        {left ? "Selling" : "Buying"}
                    </text>
                ) : null}
                <line
                    x1={rail}
                    x2={rail}
                    y1={top}
                    y2={height - bottom}
                    className="stroke-current text-foreground/30"
                />
                {niceTicks(lo, hi, Math.max(3, Math.floor(height / 40))).map(
                    (value) => (
                        <g key={value}>
                            <line
                                x1={rail - 4 * dir}
                                x2={rail}
                                y1={y(value)}
                                y2={y(value)}
                                className="stroke-current text-foreground/40"
                            />
                            <text
                                x={rail - 7 * dir}
                                y={y(value) + 3.5}
                                textAnchor={left ? "end" : "start"}
                                className="fill-current text-[10px] text-muted-foreground tabular-nums"
                            >
                                {value}
                            </text>
                        </g>
                    ),
                )}
                {rows.map((row) => {
                    const { owner, key } = row;
                    const ty = y(tween(`${left ? "s" : "b"}:${key}`));
                    const x0 = rail + dir * tickLength(owner.mw);
                    const ry =
                        HEAD + tween(`i:${key}`) * ROW + ROW / 2 - scroll;
                    const end = Math.min(height, Math.max(HEAD, ry));
                    const clipped = end !== ry;
                    const lit = hover === key;
                    const bend = (edge - x0) * 0.5;
                    return (
                        <g
                            key={key}
                            className={
                                owner.you
                                    ? undefined
                                    : lit
                                      ? "text-foreground"
                                      : "text-foreground/60"
                            }
                            style={owner.you ? { color } : undefined}
                        >
                            <line
                                x1={rail}
                                x2={x0}
                                y1={ty}
                                y2={ty}
                                stroke="currentColor"
                                strokeWidth={owner.you ? 6 : lit ? 6 : 4}
                            />
                            <path
                                d={`M${x0},${ty} C${x0 + bend},${ty} ${edge - bend},${end} ${edge},${end}`}
                                fill="none"
                                stroke="currentColor"
                                strokeWidth={owner.you || lit ? 1.5 : 1}
                                strokeOpacity={owner.you || lit ? 0.9 : 0.4}
                                strokeDasharray={clipped ? "2 3" : undefined}
                            />
                        </g>
                    );
                })}
            </g>
        );
    };

    const columns = `minmax(0,1fr) ${widths.map((w) => `${w}px`).join(" ")}`;
    const sortHeader = (which: Side, label: string) => (
        <button
            type="button"
            onClick={() => setSortBy(which)}
            title={`Sort by ${label.toLowerCase()} price`}
            className={cn(
                "cursor-pointer text-right hover:text-foreground",
                sortBy === which && "text-foreground",
            )}
        >
            {label}
            {sortBy === which ? " ▾" : ""}
        </button>
    );

    return (
        <div ref={ref} className="relative min-h-0 flex-1">
            {height > 0 && width > 0 ? (
                <svg
                    width={width}
                    height={height}
                    className="pointer-events-none absolute top-0 left-0"
                >
                    {drawSide("sell")}
                    {storage ? drawSide("buy") : null}
                </svg>
            ) : null}
            <div
                ref={table}
                onScroll={(event) => setScroll(event.currentTarget.scrollTop)}
                className="absolute inset-y-0 overflow-y-auto overscroll-contain"
                style={{ left: tableLeft, width: tableWidth }}
            >
                <div
                    className="sticky top-0 z-10 grid items-end gap-x-2 border-b border-border-subtle bg-card pb-1 text-[11px] font-semibold text-muted-foreground"
                    style={{ height: HEAD, gridTemplateColumns: columns }}
                >
                    <span className="pl-2">Player</span>
                    {storage ? (
                        <>
                            {sortHeader("sell", "Sell")}
                            {sortHeader("buy", "Buy")}
                        </>
                    ) : (
                        <span className="text-right">Price</span>
                    )}
                    {compact ? null : (
                        <span className="text-right">Change</span>
                    )}
                    <span className="pr-2 text-right">Capacity</span>
                </div>
                <div className="relative" style={{ height: rows.length * ROW }}>
                    {rows.map((row) => {
                        const { owner, quote, key } = row;
                        const flash = view.flashes[key] ?? 0;
                        const change = changeOf(
                            slot,
                            owner,
                            priceOf(row, side),
                            side,
                        );
                        const coloured = (which: Side) =>
                            moveColour(
                                changeOf(
                                    slot,
                                    owner,
                                    priceOf(row, which),
                                    which,
                                ),
                            );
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
                                    gridTemplateColumns: columns,
                                }}
                            >
                                {flash > 0 && slot === view.time.current ? (
                                    <span
                                        key={flash}
                                        className="pointer-events-none absolute inset-0 rounded-md motion-safe:animate-[mp-flash_1s_ease-out_forwards]"
                                        style={
                                            {
                                                "--flash":
                                                    (view.moves[key] ?? 0) > 0
                                                        ? "var(--up)"
                                                        : "var(--down)",
                                            } as React.CSSProperties
                                        }
                                    />
                                ) : null}
                                <span className="truncate pl-2">
                                    {owner.player}
                                </span>
                                <span
                                    className={cn(
                                        "text-right font-mono font-medium tracking-tight",
                                        coloured("sell"),
                                    )}
                                >
                                    {quote.sell}
                                </span>
                                {quote.buy !== null ? (
                                    <span
                                        className={cn(
                                            "text-right font-mono font-medium tracking-tight",
                                            coloured("buy"),
                                        )}
                                    >
                                        {quote.buy}
                                    </span>
                                ) : null}
                                {compact ? null : (
                                    <span className="text-right font-mono text-[12px] tracking-tight">
                                        {change ? (
                                            <Trend change={change} />
                                        ) : // In the first season all are new.
                                        change === null && slot > 0 ? (
                                            "new"
                                        ) : null}
                                    </span>
                                )}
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
                    style={{ top: HEAD + 2, right: width - tableLeft + 6 }}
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
                    style={{ bottom: 2, right: width - tableLeft + 6 }}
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
            style={style}
        >
            {children}
        </button>
    );
}
