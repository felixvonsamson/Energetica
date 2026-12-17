/**
 * PROTOTYPE (#1458, #1575) — throwaway. The Workshop's home screen as a desk
 * seen from above, round 2. The two variants differ in what the desk's regions
 * mean:
 *
 * - D, "Inbox and archive": every object has one fixed place. An inbox tray holds
 *   what waits for the player, an archive tray holds what is over.
 * - E, "Work mat": a mat in the middle holds what this phase asks of the player,
 *   and things move on and off it as phases change.
 *
 * One rule decides what a click does. While the desk is dimmed, a click
 * anywhere outside the open object puts it down. While the desk is lit, objects
 * can be picked up. Sliding an open object to a side lights the desk again, and
 * the next object picked up shares the screen with it.
 *
 * Keys: each object's letter picks it up or puts it down, Escape puts
 * everything down, Shift with ← or → slides an object to that side.
 */

import { cn } from "@energetica/ui/lib/utils";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { Clock, type ClockProps } from "@/components/desk-prototype/clock";
import {
    ARCHIVE,
    CORNER,
    deskPose,
    INBOX,
    MAT_AREA,
    type Moment,
    type ObjectId,
    OBJECTS,
    onMat,
    OPEN_AREA,
    type Pose,
    type Stage,
    type VariantKey,
} from "@/components/desk-prototype/model";
import {
    answerOf,
    Contents,
    type Counts,
    Face,
    type Game,
    LOAN,
    panelClass,
} from "@/components/desk-prototype/objects";
import {
    type Frame,
    type OpenItem,
    OpenObject,
    PEEK,
    type Side,
} from "@/components/desk-prototype/open-object";
import { type NavPosition, useNavAt } from "@/components/nav-prototype/use-nav";
import { NOW_PULSE_KEYFRAMES } from "@/components/nav-prototype/variant-d";
import {
    useWorkshopFacilities,
    useWorkshopFleet,
    useWorkshopSelection,
} from "@/hooks/use-workshop";

export type Backdrop = "none" | "dim" | "blur";

export const PHASE_MS = 3 * 60_000;

const KEYFRAMES = `
${NOW_PULSE_KEYFRAMES}
@keyframes desk-land { from { opacity: 0; transform: translateY(-26px) scale(1.12); } }
@keyframes desk-stamp { from { opacity: 0; transform: scale(2.2); } }
@keyframes desk-boot { from { transform: scaleX(0); } }
@keyframes desk-join { from { opacity: 0; transform: scale(0.9); } }
@keyframes desk-page { from { opacity: 0; transform: translateY(-60%) rotate(-5deg); } }
@keyframes desk-news { from { opacity: 0; transform: translateY(-10px); } }
@keyframes desk-ring {
    0%, 100% { transform: rotate(0); }
    15%, 45%, 75% { transform: rotate(-3deg); }
    30%, 60%, 90% { transform: rotate(3deg); }
}
@keyframes desk-wave {
    0%, 60%, 100% { transform: rotate(0); }
    12%, 36% { transform: rotate(-5deg); }
    24%, 48% { transform: rotate(5deg); }
}
@keyframes desk-nag { 0%, 100% { transform: translateX(0); } 50% { transform: translateX(5px); } }`;

const NEWS_FONTS =
    "https://fonts.googleapis.com/css2?family=UnifrakturMaguntia&family=Playfair+Display:wght@900&display=swap";

const MARGIN = 12;
/** Objects this narrow keep their width when two share the screen. */
const NARROW = 460;
const DEFAULT_STAGE: Stage = { width: 1280, height: 720 };

/** Where each open object goes: alone, side by side, or slid aside. */
function framesOf(
    active: OpenItem[],
    stage: Stage,
    portrait: boolean,
): Partial<Record<ObjectId, Frame>> {
    const room = stage.height - OPEN_AREA.top - OPEN_AREA.bottom;
    const sizes = active.map(({ id }) => {
        const [width, height] =
            id === "tablet" && portrait ? [540, 900] : OBJECTS[id].open;
        return {
            width: Math.min(width, stage.width - 2 * MARGIN),
            height: Math.min(height, room),
        };
    });
    const frames: Partial<Record<ObjectId, Frame>> = {};
    const put = (index: number, left: number, width: number) => {
        const height = sizes[index]!.height;
        frames[active[index]!.id] = {
            left,
            top: OPEN_AREA.top + (room - height) / 2,
            width,
            height,
        };
    };
    if (active.length === 1) {
        const { width } = sizes[0]!;
        const { aside, side } = active[0]!;
        put(
            0,
            !aside
                ? (stage.width - width) / 2
                : side === "left"
                  ? PEEK - width
                  : stage.width - PEEK,
            width,
        );
    } else if (active.length === 2) {
        const left = active[0]!.side === "left" ? 0 : 1;
        const right = 1 - left;
        const available = stage.width - 3 * MARGIN;
        let widthLeft = sizes[left]!.width;
        let widthRight = sizes[right]!.width;
        if (widthLeft + widthRight > available) {
            if (widthRight <= NARROW) widthLeft = available - widthRight;
            else if (widthLeft <= NARROW) widthRight = available - widthLeft;
            else widthLeft = widthRight = available / 2;
        }
        const start = (stage.width - widthLeft - widthRight - MARGIN) / 2;
        put(left, start, widthLeft);
        put(right, start + widthLeft + MARGIN, widthRight);
    }
    return frames;
}

export function Desk({
    variant,
    moment,
    phaseStart,
    backdrop,
    reduced,
}: {
    variant: VariantKey;
    moment: Moment;
    /** When the moment's (fake) timer started. */
    phaseStart: number;
    backdrop: Backdrop;
    reduced: boolean;
}) {
    const stageRef = useRef<HTMLDivElement>(null);
    const [stage, setStage] = useState<Stage | null>(null);
    useLayoutEffect(() => {
        const element = stageRef.current;
        if (!element) return;
        const observer = new ResizeObserver(() =>
            setStage({
                width: element.clientWidth,
                height: element.clientHeight,
            }),
        );
        observer.observe(element);
        return () => observer.disconnect();
    }, []);

    // The answered paper puts itself down once its stamp has been seen.
    const putDownLater = useRef<(id: ObjectId) => void>(() => {});
    const game = useGame(moment, (id) =>
        setTimeout(() => putDownLater.current(id), 900),
    );
    const late = useLate(phaseStart, moment);

    const [items, setItems] = useState<OpenItem[]>([]);
    const [newsFor, setNewsFor] = useState<Moment["id"] | null>(null);
    const [pointing, setPointing] = useState(false);

    const active = items.filter((item) => item.closing === null);
    const frames = framesOf(active, stage ?? DEFAULT_STAGE, game.portrait);
    const aside = active.find((item) => item.aside);
    const compact = active.length > 0;
    /** The desk is dimmed, and a click on it puts everything down. */
    const blocked = compact && !aside;

    // A new moment: whatever left the desk is gone, and the clock says so.
    const [seenMoment, setSeenMoment] = useState(moment.id);
    if (seenMoment !== moment.id) {
        setSeenMoment(moment.id);
        const left = items.filter((item) => moment.objects.includes(item.id));
        setItems(left.length === 1 ? left.map(alone) : left);
        setNewsFor(moment.news ? moment.id : null);
        setPointing(false);
    }

    const poseOf = (id: ObjectId): Pose =>
        deskPose(
            variant,
            moment,
            id,
            stage ?? DEFAULT_STAGE,
            answerOf(game, id) !== null,
        );

    /** Puts some objects down; one left over has the screen to itself. */
    function putDown(gone: (item: OpenItem) => boolean) {
        const staying = active.filter((item) => !gone(item));
        setItems(
            items.map((item) => {
                if (item.closing) return item;
                if (gone(item))
                    return { ...item, closing: frames[item.id] ?? null };
                return staying.length === 1 && !item.aside ? alone(item) : item;
            }),
        );
    }
    useEffect(() => {
        putDownLater.current = (id) => putDown((item) => item.id === id);
    });

    function slide(id: ObjectId, side: Side | null) {
        setItems(
            items.map((item) => {
                if (item.closing) return item;
                if (item.id === id)
                    return { ...item, side, aside: side !== null };
                // Sliding one of two aside makes room for another partner.
                return { ...item, closing: frames[item.id] ?? null };
            }),
        );
    }

    function pickUp(id: ObjectId) {
        if (moment.news?.points.includes(id)) {
            setNewsFor(null);
            setPointing(false);
        }
        if (active.some((item) => item.id === id)) return slide(id, null);
        // Next to the one slid aside, which comes back. From the keyboard, a
        // third object takes the second one's place, and without an object
        // slid aside the new one takes the old one's place.
        const partner = aside ?? (active.length === 2 ? active[0] : undefined);
        const side: Side | null = partner
            ? partner.side === "left"
                ? "right"
                : "left"
            : null;
        const before = items.find((item) => item.id === id);
        setItems([
            ...items
                .filter((item) => item.id !== id)
                .map((item) => {
                    if (item.closing) return item;
                    if (item.id === partner?.id)
                        return { ...item, aside: false };
                    return { ...item, closing: frames[item.id] ?? null };
                }),
            {
                id,
                side,
                aside: false,
                closing: null,
                from: before?.from ?? poseOf(id),
            },
        ]);
    }

    useKeys((event) => {
        if (event.key === "Escape") return putDown(() => true);
        const last = active.at(-1);
        if (event.shiftKey && last && event.key.startsWith("Arrow")) {
            const side: Side | null =
                event.key === "ArrowLeft"
                    ? "left"
                    : event.key === "ArrowRight"
                      ? "right"
                      : null;
            if (!side) return;
            // Away from its side brings it back; with two, picks that side's.
            if (last.aside)
                return last.side === side ? undefined : slide(last.id, null);
            const target = active.find((item) => item.side === side) ?? last;
            return slide(target.id, side);
        }
        if (event.metaKey || event.ctrlKey || event.altKey) return;
        const id = moment.objects.find(
            (candidate) => OBJECTS[candidate].key === event.key.toLowerCase(),
        );
        if (!id) return;
        const item = active.find((candidate) => candidate.id === id);
        if (item && !item.aside) putDown((other) => other.id === id);
        else pickUp(id);
    });

    return (
        <div
            ref={stageRef}
            className={cn(
                "relative min-h-0 flex-1 overflow-hidden bg-[#86a07a] select-none dark:bg-[#22332a]",
                reduced &&
                    "**:animate-none! **:[transition-duration:1ms]! **:[transition-delay:0ms]!",
            )}
        >
            <style>{KEYFRAMES}</style>
            <link rel="stylesheet" href={NEWS_FONTS} />
            <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_40%_20%,rgba(255,250,225,0.28),transparent_60%),radial-gradient(ellipse_at_50%_50%,transparent_55%,rgba(0,0,0,0.28))] dark:bg-[radial-gradient(ellipse_at_40%_20%,rgba(255,236,180,0.13),transparent_60%),radial-gradient(ellipse_at_50%_50%,transparent_50%,rgba(0,0,0,0.45))]" />
            <Regions variant={variant} moment={moment} game={game} />

            {stage ? (
                // Out of reach of the keyboard too while the desk is dimmed.
                <div inert={blocked}>
                    {moment.objects.map((id, index) => {
                        const item = items.find((other) => other.id === id);
                        return (
                            <DeskObject
                                key={id}
                                id={id}
                                index={index}
                                game={game}
                                pose={poseOf(id)}
                                // With reduced motion it is back at once.
                                away={
                                    item !== undefined &&
                                    !(reduced && item.closing)
                                }
                                late={late}
                                pointedAt={
                                    pointing &&
                                    newsFor === moment.id &&
                                    !!moment.news?.points.includes(id)
                                }
                                onPick={() => pickUp(id)}
                            />
                        );
                    })}
                </div>
            ) : null}

            {/* Over the desk, under the open objects. */}
            <button
                type="button"
                tabIndex={-1}
                aria-label="Put everything down"
                onClick={() => putDown(() => true)}
                className={cn(
                    "absolute inset-0 z-[90] cursor-default transition-opacity duration-300",
                    blocked ? "opacity-100" : "pointer-events-none opacity-0",
                    backdrop === "dim" && "bg-black/40",
                    backdrop === "blur" && "bg-black/20 backdrop-blur-[4px]",
                )}
            />

            {stage
                ? items.map((item) => {
                      const frame = item.closing ?? frames[item.id];
                      if (!frame) return null;
                      return (
                          <OpenObject
                              key={item.id}
                              item={item}
                              frame={frame}
                              stage={stage}
                              home={poseOf(item.id)}
                              zIndex={item.closing ? 99 : 100}
                              reduced={reduced}
                              className={panelClass(item.id)}
                              face={<Face id={item.id} game={game} />}
                              onSlide={(side) => slide(item.id, side)}
                              onPutDown={() =>
                                  putDown((other) => other.id === item.id)
                              }
                              onClosed={() =>
                                  setItems((all) =>
                                      all.filter(
                                          (other) =>
                                              other.id !== item.id ||
                                              !other.closing,
                                      ),
                                  )
                              }
                          >
                              <Contents id={item.id} game={game} />
                          </OpenObject>
                      );
                  })
                : null}

            {aside ? (
                <p className="pointer-events-none absolute top-4 left-24 z-[95] rounded-full bg-[#23352a] px-4 py-1.5 text-[15px] font-semibold text-[#f7f4ea] motion-safe:animate-[desk-news_250ms_ease-out]">
                    Pick up something to put next to the{" "}
                    {OBJECTS[aside.id].name.toLowerCase()}
                </p>
            ) : null}

            <TickingClock
                moment={moment}
                phaseStart={phaseStart}
                ready={game.ready}
                onReady={game.toggleReady}
                compact={compact}
                announcing={newsFor === moment.id}
                onPoint={setPointing}
                onDismissNews={() => setNewsFor(null)}
            />
        </div>
    );
}

const alone = (item: OpenItem): OpenItem => ({
    ...item,
    side: item.aside ? item.side : null,
});

/** The parts of the desk that give their contents a meaning. */
function Regions({
    variant,
    moment,
    game,
}: {
    variant: VariantKey;
    moment: Moment;
    game: Game;
}) {
    const at = (area: typeof INBOX) => ({
        left: `${area.left}%`,
        top: `${area.top}%`,
        width: `${area.width}%`,
        height: `${area.height}%`,
    });
    if (variant === "D") {
        const tray =
            "pointer-events-none absolute rounded-xl border-[8px] border-[#8a6538] bg-[#6f8a64] shadow-[inset_0_6px_16px_rgba(0,0,0,0.4),0_4px_8px_rgba(0,0,0,0.3)] dark:border-[#5c4527] dark:bg-[#1a2820]";
        const label =
            "absolute -top-[8px] left-4 -translate-y-1/2 rounded bg-[#f7f4ea] px-2.5 py-0.5 text-[15px] font-semibold text-[#23352a] shadow-sm";
        const waiting = moment.objects.some(
            (id) =>
                id === "prices" ||
                (id === "welcome" && moment.id === "before") ||
                ((id === "loan" || id === "ballot") &&
                    answerOf(game, id) === null),
        );
        return (
            <>
                <div className={tray} style={at(INBOX)}>
                    <span className={label}>Inbox</span>
                    {waiting ? null : (
                        <p className="flex size-full items-center justify-center px-4 text-center text-[15px] font-semibold text-white">
                            Nothing needs an answer
                        </p>
                    )}
                </div>
                <div className={tray} style={at(ARCHIVE)}>
                    <span className={label}>Archive</span>
                </div>
            </>
        );
    }
    const empty = !moment.objects.some((id) => onMat(id, moment));
    return (
        <>
            <div
                className="pointer-events-none absolute rounded-xl bg-[#3f5f4c] shadow-[0_2px_5px_rgba(0,0,0,0.35)] outline-2 -outline-offset-8 outline-[#f7f4ea]/25 outline-dashed dark:bg-[#2c4436]"
                style={at(MAT_AREA)}
            >
                {empty ? (
                    <p className="flex size-full items-center justify-center text-[17px] font-semibold text-white">
                        Nothing to do right now
                    </p>
                ) : null}
            </div>
            <div
                className="pointer-events-none absolute rounded-tr-xl bg-black/20"
                style={at(CORNER)}
            />
        </>
    );
}

function DeskObject({
    id,
    index,
    game,
    pose,
    away,
    late,
    pointedAt,
    onPick,
}: {
    id: ObjectId;
    index: number;
    game: Game;
    pose: Pose;
    /** Picked up: only a mark is left where it lay. */
    away: boolean;
    late: boolean;
    /** The clock's note is showing the player where this is. */
    pointedAt: boolean;
    onPick: () => void;
}) {
    const { name, key, face } = OBJECTS[id];
    const [width, height] = face;
    const answer = answerOf(game, id);
    const waiting = (id === "loan" || id === "ballot") && answer === null;
    return (
        <button
            type="button"
            onClick={onPick}
            aria-label={`Pick up: ${name}${waiting ? ", needs an answer" : ""}${answer ? `, ${answer}` : ""}`}
            className={cn(
                "group absolute top-0 left-0 cursor-pointer text-left outline-none hover:z-40 focus-visible:z-40",
                pointedAt && "z-[95]",
                away && "pointer-events-none",
            )}
            style={{
                width,
                height,
                transform: `translate(${pose.x - width / 2}px, ${pose.y - height / 2}px) rotate(${pose.rotate}deg) scale(${pose.scale})`,
                transition: `transform 380ms cubic-bezier(0.2, 0.85, 0.25, 1)`,
            }}
        >
            {away ? (
                <span className="absolute inset-0 rounded-md bg-black/10 shadow-[inset_0_0_10px_rgba(0,0,0,0.15)]" />
            ) : null}
            {/* Hidden, not removed, while away: landing on the desk is for
                things that are new, not for being put down. */}
            <span
                className={cn(
                    "block size-full motion-safe:animate-[desk-land_420ms_ease-out_both]",
                    away && "invisible",
                )}
                style={{ animationDelay: `${index * 45}ms` }}
            >
                <span
                    className={cn(
                        // The hit area is the button, which never moves.
                        "relative block size-full transition-[translate] duration-150 group-hover:-translate-y-1.5 group-focus-visible:-translate-y-1.5",
                        pointedAt &&
                            "motion-safe:animate-[desk-wave_1.3s_ease-in-out_infinite]",
                        id === "cards"
                            ? null
                            : "drop-shadow-[0_5px_6px_rgba(0,0,0,0.32)]",
                    )}
                >
                    <Face id={id} game={game} />
                    {pointedAt ? (
                        <span className="absolute -inset-2.5 rounded-xl border-[5px] border-[#ffd34d] shadow-[0_0_26px_8px_rgba(255,211,77,0.65)]" />
                    ) : null}
                    {answer ? (
                        <span className="absolute inset-0 flex items-center justify-center">
                            <span className="-rotate-12 rounded border-[3px] border-[#b3261e] bg-[#fbfaf5]/90 px-2 text-[19px] font-bold whitespace-nowrap text-[#b3261e]">
                                {answer}
                            </span>
                        </span>
                    ) : null}
                    {waiting ? (
                        // A "sign here" flag stuck to the paper's edge.
                        <span
                            className={cn(
                                "absolute -right-5 bottom-7 rounded-r-sm bg-[#f0b429] py-1 pr-2 pl-3 text-[14px] leading-none font-bold whitespace-nowrap text-[#2b2205] shadow-md [clip-path:polygon(8px_0,100%_0,100%_100%,8px_100%,0_50%)]",
                                late &&
                                    "bg-[#b3261e] text-white motion-safe:animate-[desk-nag_500ms_ease-in-out_infinite]",
                            )}
                        >
                            Answer
                        </span>
                    ) : null}
                </span>
            </span>
            {/* Its name and key, upright, on hover or focus. */}
            <span
                className={cn(
                    "pointer-events-none absolute left-1/2 z-50 items-center gap-2 rounded-md bg-[#23352a] px-2.5 py-1 text-[15px] font-semibold whitespace-nowrap text-[#f7f4ea] group-hover:flex group-focus-visible:flex",
                    pointedAt ? "flex" : "hidden",
                    pose.y > 420 ? "bottom-full mb-5" : "top-full mt-5",
                )}
                style={{
                    transform: `translateX(-50%) rotate(${-pose.rotate}deg) scale(${Math.min(2.2, 1 / pose.scale)})`,
                }}
            >
                {pointedAt ? `Click the ${name.toLowerCase()}, or press` : name}
                <kbd className="rounded bg-white/20 px-1.5 font-sans uppercase">
                    {key}
                </kbd>
            </span>
        </button>
    );
}

/** Ticks on its own, so the objects do not render four times a second. */
function TickingClock({
    phaseStart,
    ...props
}: Omit<ClockProps, "elapsed" | "remainingMs"> & { phaseStart: number }) {
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        const id = setInterval(() => setNow(Date.now()), 250);
        return () => clearInterval(id);
    }, []);
    const timed = props.moment.round !== null;
    const remainingMs = Math.max(
        0,
        Math.min(PHASE_MS, PHASE_MS - (now - phaseStart)),
    );
    return (
        <Clock
            {...props}
            elapsed={timed ? 1 - remainingMs / PHASE_MS : null}
            remainingMs={remainingMs}
        />
    );
}

/** The last 30 seconds. */
function useLate(phaseStart: number, moment: Moment) {
    const [late, setLate] = useState(false);
    useEffect(() => {
        const check = () =>
            setLate(
                moment.round !== null &&
                    Date.now() - phaseStart > PHASE_MS - 30_000,
            );
        check();
        const id = setInterval(check, 1000);
        return () => clearInterval(id);
    }, [phaseStart, moment]);
    return late;
}

function useKeys(handler: (event: KeyboardEvent) => void) {
    const latest = useRef(handler);
    useEffect(() => {
        latest.current = handler;
    });
    useEffect(() => {
        const listen = (event: KeyboardEvent) => {
            const typing = (event.target as HTMLElement).closest(
                "input, textarea, select, [contenteditable]",
            );
            if (typing && event.key !== "Escape") return;
            latest.current(event);
        };
        window.addEventListener("keydown", listen);
        return () => window.removeEventListener("keydown", listen);
    }, []);
}

/** Fake game state: the player's answers are kept here, never sent. */
function useGame(
    moment: Moment,
    onAnswered: (id: ObjectId) => void,
): Game & { toggleReady: () => void } {
    const facilities = useWorkshopFacilities().data ?? [];
    const owned = useWorkshopFleet().data ?? [];
    const selection = useWorkshopSelection().data;

    const [position, setPosition] = useState<NavPosition>({
        round: 1,
        season: "winter",
        tab: "graphs",
    });
    const nav = useNavAt(position, setPosition);

    const [hand, setHand] = useState<Counts>(startingHand(moment));
    const [loan, setLoan] = useState<Game["loan"]>(null);
    const [ballot, setBallot] = useState<Game["ballot"]>(null);
    const [ready, setReady] = useState(false);
    const [prices, setPrices] = useState<Counts>({
        gas_burner: 95,
        onshore_wind_turbine: 12,
    });
    const [portrait, setPortrait] = useState(false);
    const [seen, setSeen] = useState(moment.id);
    if (seen !== moment.id) {
        setSeen(moment.id);
        setHand(startingHand(moment));
        setLoan(null);
        setBallot(null);
        setReady(false);
    }

    const firstRound = moment.round === null || moment.round === 1;
    const fleet: Counts = {};
    if (!firstRound)
        for (const { facility } of owned)
            fleet[facility] = (fleet[facility] ?? 0) + 1;

    const priceOf = (id: string) =>
        facilities.find((facility) => facility.id === id)?.price ?? 0;
    const handCost = Object.entries(hand).reduce(
        (total, [id, n]) => total + priceOf(id) * n,
        0,
    );
    const cash = firstRound ? 100_000_000 : (selection?.money ?? 0);

    return {
        moment,
        facilities,
        fleet,
        hand,
        changeHand: (id, delta) =>
            setHand((current) => ({
                ...current,
                [id]: Math.max(0, (current[id] ?? 0) + delta),
            })),
        cash,
        handCost,
        moneyLeft: cash + (loan === "taken" ? LOAN.amount : 0) - handCost,
        loan,
        ballot,
        answerLoan: (answer) => {
            setLoan(answer);
            onAnswered("loan");
        },
        answerBallot: (answer) => {
            setBallot(answer);
            onAnswered("ballot");
        },
        ready,
        toggleReady: () => setReady((current) => !current),
        prices,
        setPrice: (id, price) =>
            setPrices((current) => ({ ...current, [id]: price })),
        nav,
        portrait,
        turnTablet: () => setPortrait((current) => !current),
    };
}

/** Round 2 starts with a hand, so the desk is as busy as it gets. */
function startingHand(moment: Moment): Counts {
    return moment.id === "r2-invest" || moment.id === "r3-invest"
        ? { gas_burner: 1, onshore_wind_turbine: 1 }
        : {};
}
