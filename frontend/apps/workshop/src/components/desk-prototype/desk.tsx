/**
 * PROTOTYPE (#1458, #1575) — throwaway. The Workshop's home screen as a desk,
 * in three variants that differ in how the desk and its clock stay within reach
 * while objects are open:
 *
 * - A, "Overhead": the desk seen from above, with loose papers. Open objects
 *   cover it and are slid aside. The clock shrinks to one line above them. An
 *   answered paper turns over where it lies.
 * - B, "Back shelf": a shelf along the back holds the clock and whatever is put
 *   away, and nothing ever covers it. Answered papers go into a tray.
 * - C, "Desk steps back": when something is picked up, the desk shrinks to a
 *   strip along the bottom with every object still in it. Answered papers are
 *   stamped and dimmed in place.
 *
 * Keys: each object's letter picks it up or puts it down, Escape puts
 * everything down, Shift with ← or → slides the front object aside and back.
 */

import { cn } from "@energetica/ui/lib/utils";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { Clock, type ClockProps } from "@/components/desk-prototype/clock";
import {
    BAND_HEIGHT,
    bandPoses,
    deskPose,
    isTucked,
    type Moment,
    type ObjectId,
    OBJECTS,
    OPEN_AREA,
    type Pose,
    type Stage,
    TRAY,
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
    type OpenItem,
    OpenObject,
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
/** Where a second object opens: in the widest gap, or always on its own side. */
export type Placement = "gap" | "side";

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
@keyframes desk-nag { 0%, 100% { transform: translateX(0); } 50% { transform: translateX(5px); } }`;

const NEWS_FONTS =
    "https://fonts.googleapis.com/css2?family=UnifrakturMaguntia&family=Playfair+Display:wght@900&display=swap";

const READS_LEFT: ObjectId[] = ["tablet", "newspaper", "welcome"];

export function Desk({
    variant,
    moment,
    phaseStart,
    backdrop,
    placement,
    reduced,
}: {
    variant: VariantKey;
    moment: Moment;
    /** When the moment's (fake) timer started. */
    phaseStart: number;
    backdrop: Backdrop;
    placement: Placement;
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

    /** Back to front. */
    const [items, setItems] = useState<OpenItem[]>([]);
    const update = (id: ObjectId, change: Partial<OpenItem>) =>
        setItems((all) =>
            all.map((item) => (item.id === id ? { ...item, ...change } : item)),
        );
    const putDown = (id: ObjectId) => update(id, { closing: true });

    const game = useGame(moment, (id) =>
        // The answered paper puts itself down once its stamp has been seen.
        setTimeout(() => putDown(id), 900),
    );
    const late = useLate(phaseStart, moment);

    const [newsFor, setNewsFor] = useState<Moment["id"] | null>(null);

    // A new moment: whatever left the desk is gone, and the clock says so.
    const [seenMoment, setSeenMoment] = useState(moment.id);
    if (seenMoment !== moment.id) {
        setSeenMoment(moment.id);
        setItems(items.filter((item) => moment.objects.includes(item.id)));
        setNewsFor(moment.news ? moment.id : null);
    }

    const open = items.filter((item) => !item.closing);
    const compact = open.length > 0;
    const inBand = variant === "C" && compact;

    const band = stage && inBand ? bandPoses(moment.objects, stage) : null;
    const poseOf = (id: ObjectId): Pose =>
        band?.[id] ??
        deskPose(
            variant,
            moment,
            id,
            stage ?? { width: 1280, height: 720 },
            answerOf(game, id) !== null,
        );

    const area = OPEN_AREA[variant];
    function sizeOf(id: ObjectId): Stage {
        const room = stage ?? { width: 1280, height: 720 };
        let [width, height] = OBJECTS[id].open;
        if (id === "tablet" && game.portrait) [width, height] = [540, 900];
        return {
            width: Math.min(width, room.width - 32),
            height: Math.min(height, room.height - area.top - area.bottom),
        };
    }

    const toFront = (id: ObjectId) =>
        setItems((all) =>
            all.at(-1)?.id === id
                ? all
                : [
                      ...all.filter((item) => item.id !== id),
                      ...all.filter((item) => item.id === id),
                  ],
        );
    const putAllDown = () =>
        setItems((all) => all.map((item) => ({ ...item, closing: true })));

    function pickUp(id: ObjectId) {
        if (!stage) return;
        if (moment.news?.opens === id) setNewsFor(null);
        const already = items.find((item) => item.id === id);
        if (already) {
            update(id, { closing: false, parked: null });
            toFront(id);
            return;
        }
        const { width } = sizeOf(id);
        const inView = open
            .filter((item) => !item.parked)
            .map((item) => ({
                left: item.left,
                right: item.left + sizeOf(item.id).width,
            }));
        let left = (stage.width - width) / 2;
        if (placement === "side") {
            left = READS_LEFT.includes(id) ? 12 : stage.width - width - 12;
        } else if (inView.length > 0) {
            const gapLeft = Math.min(...inView.map((box) => box.left));
            const gapRight =
                stage.width - Math.max(...inView.map((box) => box.right));
            left = gapLeft > gapRight ? 12 : stage.width - width - 12;
        }
        setItems([
            ...items,
            { id, left, parked: null, closing: false, from: poseOf(id) },
        ]);
    }

    useKeys((event) => {
        const front = open.at(-1);
        if (event.key === "Escape") return putAllDown();
        if (event.shiftKey && front && event.key.startsWith("Arrow")) {
            const side: Side | null =
                event.key === "ArrowLeft"
                    ? "left"
                    : event.key === "ArrowRight"
                      ? "right"
                      : null;
            if (!side) return;
            const back = front.parked !== null && front.parked !== side;
            update(front.id, { parked: back ? null : side });
            return;
        }
        if (event.metaKey || event.ctrlKey || event.altKey) return;
        const id = moment.objects.find(
            (candidate) => OBJECTS[candidate].key === event.key.toLowerCase(),
        );
        if (!id) return;
        const item = open.find((candidate) => candidate.id === id);
        if (item && !item.parked) putDown(id);
        else pickUp(id);
    });

    const dimmed =
        compact && !inBand && backdrop !== "none"
            ? backdrop === "blur"
                ? "brightness-75 blur-[3px]"
                : "brightness-[0.62]"
            : null;
    // Turning the tablet keeps its centre where it is.
    const turn = () => {
        const tablet = items.find((item) => item.id === "tablet");
        const before = sizeOf("tablet").width;
        const after = Math.min(
            game.portrait ? OBJECTS.tablet.open[0] : 540,
            (stage?.width ?? 1280) - 32,
        );
        if (tablet)
            update("tablet", { left: tablet.left + (before - after) / 2 });
        game.turnTablet();
    };

    return (
        // Escape is the keyboard's way to do what clicking the bare desk does.
        // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions
        <div
            ref={stageRef}
            className={cn(
                "relative min-h-0 flex-1 overflow-hidden bg-[#86a07a] select-none dark:bg-[#22332a]",
                reduced && "**:animate-none! **:[transition-duration:1ms]!",
            )}
            onClick={(event) => {
                if (event.target === event.currentTarget) putAllDown();
            }}
        >
            <style>{KEYFRAMES}</style>
            <link rel="stylesheet" href={NEWS_FONTS} />

            {/* The light over the desk, and the desk's own furniture. */}
            <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_40%_20%,rgba(255,250,225,0.28),transparent_60%),radial-gradient(ellipse_at_50%_50%,transparent_55%,rgba(0,0,0,0.28))] dark:bg-[radial-gradient(ellipse_at_40%_20%,rgba(255,236,180,0.13),transparent_60%),radial-gradient(ellipse_at_50%_50%,transparent_50%,rgba(0,0,0,0.45))]" />
            {variant === "B" ? (
                <>
                    <div className="pointer-events-none absolute inset-x-0 top-0 h-[112px] border-b-[9px] border-[#8a6538] bg-[linear-gradient(#b98d56,#a87c47)] shadow-[0_7px_16px_rgba(0,0,0,0.35)] dark:border-[#3c2b17] dark:bg-[linear-gradient(#5c4527,#4b371e)]" />
                    {moment.phase === "Investment" ? (
                        <div
                            className={cn(
                                "pointer-events-none absolute flex h-[38%] w-[15%] -translate-x-1/2 -translate-y-1/2 items-end justify-center rounded-lg border-[7px] border-[#8a6538] bg-[#6f8a64] pb-1 text-[15px] font-semibold text-white shadow-[inset_0_5px_14px_rgba(0,0,0,0.4)] dark:border-[#5c4527] dark:bg-[#1a2820]",
                                dimmed,
                            )}
                            style={{ left: `${TRAY.x}%`, top: `${TRAY.y}%` }}
                        >
                            Answered
                        </div>
                    ) : null}
                </>
            ) : null}
            {variant === "C" ? (
                <div
                    className="pointer-events-none absolute inset-x-0 bottom-0 bg-black/20 transition-transform duration-300"
                    style={{
                        height: BAND_HEIGHT,
                        transform: inBand ? "none" : "translateY(100%)",
                    }}
                />
            ) : null}

            {stage
                ? moment.objects.map((id, index) => (
                      <DeskObject
                          key={id}
                          id={id}
                          index={index}
                          game={game}
                          pose={poseOf(id)}
                          variant={variant}
                          tucked={isTucked(id, moment) && !inBand}
                          inBand={inBand}
                          away={items.some((item) => item.id === id)}
                          late={late}
                          // The shelf is never dimmed.
                          dimmed={
                              variant === "B" &&
                              (id === "welcome" ||
                                  (id === "brochure" && isTucked(id, moment)))
                                  ? null
                                  : dimmed
                          }
                          onPick={() => pickUp(id)}
                      />
                  ))
                : null}

            {stage
                ? items.map((item, index) => {
                      const size = sizeOf(item.id);
                      const room = stage.height - area.top - area.bottom;
                      return (
                          <OpenObject
                              key={item.id}
                              item={item}
                              size={size}
                              top={area.top + (room - size.height) / 2}
                              stage={stage}
                              home={poseOf(item.id)}
                              zIndex={100 + index}
                              reduced={reduced}
                              className={panelClass(item.id)}
                              face={<Face id={item.id} game={game} />}
                              onFront={() => toFront(item.id)}
                              onPark={(parked) => update(item.id, { parked })}
                              onMove={(left) =>
                                  update(item.id, { left, parked: null })
                              }
                              onPutDown={() => putDown(item.id)}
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
                              <Contents
                                  id={item.id}
                                  game={{ ...game, turnTablet: turn }}
                              />
                          </OpenObject>
                      );
                  })
                : null}

            <TickingClock
                variant={variant}
                moment={moment}
                phaseStart={phaseStart}
                ready={game.ready}
                onReady={game.toggleReady}
                compact={compact}
                announcing={newsFor === moment.id}
                onNews={() => moment.news && pickUp(moment.news.opens)}
                onDismissNews={() => setNewsFor(null)}
            />
        </div>
    );
}

function DeskObject({
    id,
    index,
    game,
    pose,
    variant,
    tucked,
    inBand,
    away,
    late,
    dimmed,
    onPick,
}: {
    id: ObjectId;
    index: number;
    game: Game;
    pose: Pose;
    variant: VariantKey;
    tucked: boolean;
    inBand: boolean;
    /** Picked up: only a mark is left where it lay. */
    away: boolean;
    late: boolean;
    dimmed: string | null;
    onPick: () => void;
}) {
    const { name, key, face } = OBJECTS[id];
    const [width, height] = face;
    const answer = answerOf(game, id);
    const waiting = (id === "loan" || id === "ballot") && answer === null;
    const flipped = variant === "A" && answer !== null;
    // The hit area is the button, which never moves; only its inside lifts.
    const lift = tucked
        ? variant === "A" && id === "brochure"
            ? "group-hover:-translate-x-10 group-focus-visible:-translate-x-10"
            : "group-hover:-translate-y-6 group-focus-visible:-translate-y-6"
        : "group-hover:-translate-y-1.5 group-focus-visible:-translate-y-1.5";
    return (
        <button
            type="button"
            onClick={onPick}
            aria-label={`Pick up: ${name}${waiting ? ", needs an answer" : ""}${answer ? `, ${answer}` : ""}`}
            className={cn(
                "group absolute top-0 left-0 cursor-pointer text-left outline-none hover:z-40 focus-visible:z-40",
                away && !inBand && "pointer-events-none",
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
            ) : (
                <span
                    className="block size-full motion-safe:animate-[desk-land_420ms_ease-out_both]"
                    style={{ animationDelay: `${index * 45}ms` }}
                >
                    <span
                        className={cn(
                            "relative block size-full transition-[translate,filter] duration-150",
                            lift,
                            dimmed,
                            dimmed && "group-hover:filter-none",
                            id === "cards"
                                ? null
                                : "drop-shadow-[0_5px_6px_rgba(0,0,0,0.32)]",
                        )}
                    >
                        <span
                            className="block size-full transition-transform duration-500 transform-3d"
                            style={{
                                transform: flipped
                                    ? "rotateY(180deg)"
                                    : "rotateY(0deg)",
                            }}
                        >
                            <span className="block size-full backface-hidden">
                                <Face id={id} game={game} />
                            </span>
                            {variant === "A" && answer ? (
                                <span className="absolute inset-0 flex rotate-y-180 items-center justify-center bg-[#efece0] text-center text-[20px] leading-tight font-bold text-[#2f5d46] backface-hidden">
                                    {answer}
                                </span>
                            ) : null}
                        </span>
                        {variant !== "A" && answer ? (
                            <span
                                className={cn(
                                    "absolute inset-0 flex items-center justify-center",
                                    variant === "C" && "bg-[#86a07a]/55",
                                )}
                            >
                                <span className="-rotate-12 rounded border-[3px] border-[#b3261e] bg-[#fbfaf5]/90 px-2 text-[19px] font-bold whitespace-nowrap text-[#b3261e]">
                                    {answer}
                                </span>
                            </span>
                        ) : null}
                        {waiting ? (
                            // A "sign here" flag stuck to the paper's edge.
                            <span
                                className={cn(
                                    "absolute -right-6 bottom-7 rounded-r-sm bg-[#f0b429] py-1 pr-2 pl-3 text-[14px] leading-none font-bold whitespace-nowrap text-[#2b2205] shadow-md [clip-path:polygon(8px_0,100%_0,100%_100%,8px_100%,0_50%)]",
                                    late &&
                                        "bg-[#b3261e] text-white motion-safe:animate-[desk-nag_500ms_ease-in-out_infinite]",
                                )}
                            >
                                Answer
                            </span>
                        ) : null}
                    </span>
                </span>
            )}
            {/* Its name and key, upright, on hover or focus. */}
            <span
                className={cn(
                    "pointer-events-none absolute left-1/2 z-50 hidden origin-center items-center gap-2 rounded-md bg-[#23352a] px-2.5 py-1 text-[15px] font-semibold whitespace-nowrap text-[#f7f4ea] group-hover:flex group-focus-visible:flex",
                    inBand || tucked || pose.y > 420
                        ? "bottom-full mb-8"
                        : "top-full mt-2",
                )}
                style={{
                    transform: `translateX(-50%) rotate(${-pose.rotate}deg) scale(${Math.min(2.2, 1 / pose.scale)})`,
                }}
            >
                {name}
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
    return moment.id === "r2-invest"
        ? { gas_burner: 1, onshore_wind_turbine: 1 }
        : {};
}
