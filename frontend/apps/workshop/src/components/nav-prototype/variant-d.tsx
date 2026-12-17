/**
 * PROTOTYPE (#1458, #1569) — Variant D, "Iteration 3": variant A restyled with
 * the decisions recorded on #1425, then reworked in review.
 *
 * - A's layout: a full-width track over browser-style tabs. The bar sits above
 *   the scrolling page rather than sticky inside it, so it does not move when
 *   the page overscrolls.
 * - One timeline: Intro is its first stop and Scores its last, on the same line
 *   as the seasons. The track's row holds only places you can click.
 * - One colour: every reached label, ring, icon and rail is the brand green, and
 *   stops not reached yet are muted. "Now" is filled; other stops are an
 *   outline. The selection is only the backdrop. No colour transitions.
 * - A "now" season pulses softly. During an Investment phase the marker has a
 *   ring that fills as the phase's time runs out and breathes faster as the
 *   deadline nears. This replaces a "Back to now" button: the playhead is easy
 *   to find where it is, so there is no fixed button pointing at a place that
 *   moves. No previous and next season buttons either.
 * - The selected stop gets a soft disc behind it, like the highlight behind
 *   selected text. The selected Round gets the same highlight behind its label.
 *   Green by default; `?selection=blue` tries it in blue.
 * - During an Investment phase, "now" is a diamond (a decision, as in a
 *   flowchart) on the rail before the Round's spring, and the cursor stays on
 *   the last settled season.
 * - Unread dots on Graphs, Balance sheet and Report, and on season stops (faked
 *   on the client, see `unread.ts`).
 * - Empty tabs use a readable muted colour.
 */

import { cn } from "@energetica/ui/lib/utils";
import { Link } from "@tanstack/react-router";
import {
    BookOpen,
    HandCoins,
    type LucideIcon,
    Trophy,
    ZapOff,
} from "lucide-react";
import { Fragment, useEffect, useState } from "react";
import { createPortal } from "react-dom";

import { NAV_TABS, type Stop } from "@/components/nav-prototype/nav-model";
import { TabContent } from "@/components/nav-prototype/tab-content";
import { stopKey, useTrackDrag } from "@/components/nav-prototype/track-drag";
import { NAV_BAR_SLOT, type Nav } from "@/components/nav-prototype/use-nav";
import { SEASON_ICONS } from "@/components/season-icons";
import { formatCountdown, isFinalMinute } from "@/lib/workshop-countdown";
import { SEASON_LABELS } from "@/lib/workshop-timeline";

export const name = "Iteration 3";

/** The pulse behind "now". Reduced motion turns it off (see `NowPulse`). */
export const NOW_PULSE_KEYFRAMES = `
@keyframes nav-now-pulse {
    0% { transform: scale(1); opacity: 0.45; }
    70%, 100% { transform: scale(2); opacity: 0; }
}
@keyframes nav-breathe {
    0%, 100% { transform: scale(1); }
    50% { transform: scale(1.14); }
}`;

export function VariantD({ nav }: { nav: Nav }) {
    // The bar renders into a slot the shell keeps above the scrolling page, so
    // it stays put when the page overscrolls, like the top bar.
    const [slot, setSlot] = useState<HTMLElement | null>(null);
    useEffect(() => {
        // After the shell has committed the slot.
        const frame = requestAnimationFrame(() =>
            setSlot(document.getElementById(NAV_BAR_SLOT)),
        );
        return () => cancelAnimationFrame(frame);
    }, []);
    return (
        <div>
            <style>{NOW_PULSE_KEYFRAMES}</style>
            {slot
                ? createPortal(
                      <div className="border-b border-border-brand bg-surface-card">
                          <SliderRow nav={nav} />
                          <TabRow nav={nav} />
                      </div>,
                      slot,
                  )
                : null}
            <TabContent nav={nav} />
        </div>
    );
}

/**
 * The selection's highlight, switchable via `?selection=blue`. Solid light
 * tints rather than a translucent brand colour, which looked grey over the sand
 * card. Green is the active tab's green, so the selected tab, Round and season
 * all share one colour.
 */
function selectionClass() {
    return new URLSearchParams(window.location.search).get("selection") ===
        "blue"
        ? "bg-blue-200 dark:bg-blue-900"
        : "bg-pine-200 dark:bg-pine-800";
}

/** The same hover on every clickable stop: Intro, Scores and seasons. */
const HOVER = "cursor-pointer hover:bg-muted";
/**
 * An invisible margin around a 24px target, so the hit area is about 44px, the
 * usual minimum for touch. Hover and the pointer cover it too.
 */
const HIT = "before:absolute before:-inset-2.5 before:content-['']";

/** Above the selection disc, below the stops, so the line meets each ring. */
function Rail({ done }: { done: boolean }) {
    return (
        <div
            className={cn(
                "relative z-[1] h-0.5 flex-1",
                done ? "bg-brand" : "bg-border-subtle",
            )}
        />
    );
}

/** A soft halo that grows and fades behind "now", over and over. */
function NowPulse({ className }: { className?: string }) {
    return (
        <span
            aria-hidden
            className={cn(
                "absolute inset-0 z-0 bg-brand motion-safe:animate-[nav-now-pulse_2.4s_ease-out_infinite] motion-reduce:hidden",
                className,
            )}
        />
    );
}

/** "Now" while the players invest: a diamond, like a decision in a flowchart. */
function InvestmentMarker({ nav, round }: { nav: Nav; round: number }) {
    return (
        <button
            type="button"
            data-no-drag
            onClick={nav.goNow}
            title={`Round ${round}, Investment phase (now)`}
            aria-label={`Round ${round}, Investment phase (now)`}
            className={cn(
                "group relative z-[2] flex size-6 shrink-0 cursor-pointer items-center justify-center",
                HIT,
            )}
        >
            <InvestmentClock />
            <span className="relative flex size-6 rotate-45 items-center justify-center rounded-[5px] bg-brand text-brand-fg shadow-sm group-hover:brightness-125">
                <HandCoins className="size-3 -rotate-45" />
            </span>
        </button>
    );
}

/**
 * PROTOTYPE: the Investment marker runs on a fake timer and ignores the
 * server's, so every state can be seen. Each page load starts the next state
 * (calm, soon, final, time up), and time runs on from there.
 */
const FAKE_PHASE_MS = 3 * 60_000;
const FAKE_STARTS: { urgency: Urgency; elapsed: number }[] = [
    { urgency: "calm", elapsed: 0.1 },
    { urgency: "soon", elapsed: 0.55 },
    { urgency: "final", elapsed: 0.8 },
    { urgency: "over", elapsed: 1 },
];
const FAKE_KEY = "nav-prototype-investment-state";
// Once per page load (module scope, so React's double renders in development
// do not skip a state).
const FAKE_START = (() => {
    const next =
        (Number(sessionStorage.getItem(FAKE_KEY) ?? -1) + 1) %
        FAKE_STARTS.length;
    sessionStorage.setItem(FAKE_KEY, String(next));
    return { ...FAKE_STARTS[next]!, at: Date.now() };
})();

type Urgency = "calm" | "soon" | "final" | "over";

/**
 * How far the Investment phase has got, and how urgent it is. The real build
 * needs the phase's length from the server, which sends only the time left.
 */
function useInvestmentProgress() {
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        const id = setInterval(() => setNow(Date.now()), 250);
        return () => clearInterval(id);
    }, []);

    const elapsed = Math.min(
        1,
        FAKE_START.elapsed + (now - FAKE_START.at) / FAKE_PHASE_MS,
    );
    const remainingMs = (1 - elapsed) * FAKE_PHASE_MS;
    const left = 1 - elapsed;
    const urgency: Urgency =
        remainingMs <= 0
            ? "over"
            : isFinalMinute(remainingMs) || left <= 0.2
              ? "final"
              : left <= 0.5
                ? "soon"
                : "calm";
    return { elapsed, remainingMs, urgency };
}

/** One breath, by urgency. Time up: still. */
const BREATH: Record<Urgency, string | null> = {
    calm: "3.2s",
    soon: "2s",
    final: "1s",
    over: null,
};

/**
 * Investing is an ongoing process with a deadline, so its marker shows the
 * time: an arc around it fills clockwise from the top as the phase runs, and
 * the whole outline is drawn when time is up. The ring breathes in and out,
 * faster as the deadline nears, and turns red in the final stretch, like the
 * countdown in the top bar.
 */
function InvestmentClock() {
    const { elapsed, remainingMs, urgency } = useInvestmentProgress();
    const breath = BREATH[urgency];
    return (
        <span
            aria-hidden
            title={`${formatCountdown(remainingMs)} left (fake timer: reload for the next state)`}
            style={breath ? { animationDuration: breath } : undefined}
            className={cn(
                "absolute -inset-2.5 z-0",
                breath
                    ? "motion-safe:animate-[nav-breathe_ease-in-out_infinite]"
                    : null,
            )}
        >
            <svg viewBox="0 0 44 44" className="size-full -rotate-90">
                <circle
                    cx="22"
                    cy="22"
                    r="20"
                    fill="none"
                    strokeWidth="2"
                    className="stroke-border-subtle"
                />
                <circle
                    cx="22"
                    cy="22"
                    r="20"
                    fill="none"
                    strokeWidth="2"
                    strokeLinecap="round"
                    pathLength={1}
                    strokeDasharray={`${elapsed} 1`}
                    className={
                        urgency === "final"
                            ? "stroke-destructive"
                            : "stroke-brand"
                    }
                />
            </svg>
        </span>
    );
}

type Point =
    | { kind: "intro" }
    | { kind: "season"; stop: Stop }
    | { kind: "scores"; reached: boolean };

/**
 * The track is one grid: a column per point (Intro, every season, Scores), and
 * an equal-share column per rail between two points. So every point is the same
 * distance from the next, across Rounds too, and the Investment marker sits
 * inside the rail it interrupts. Labels sit in the row above: "Intro", each
 * Round spanning its four seasons, "Scores".
 */
export function SliderRow({
    nav,
    seasonsOnly = false,
}: {
    nav: Nav;
    /** The desk's tablet (#1575): no Intro, Scores or Investment marker. */
    seasonsOnly?: boolean;
}) {
    const drag = useTrackDrag(nav);
    const lastSeason = nav.stops.at(-1);
    const seasons = nav.stops.map((stop) => ({
        kind: "season" as const,
        stop,
    }));
    const points: Point[] = seasonsOnly
        ? seasons
        : [
              { kind: "intro" },
              ...seasons,
              { kind: "scores", reached: !!lastSeason?.settled },
          ];
    const column = (pointIndex: number) => 2 * pointIndex + 1;
    const columns = points
        .map((_, i) => (i === 0 ? "auto" : "minmax(0, 1fr) auto"))
        .join(" ");
    const reached = (point: Point) =>
        point.kind === "intro"
            ? true
            : point.kind === "scores"
              ? point.reached
              : point.stop.reached;

    return (
        <div className="px-6 pt-1 pb-0.5">
            <div
                {...drag}
                style={{ gridTemplateColumns: columns }}
                className="grid touch-none grid-rows-[1rem_2.25rem] rounded-lg outline-none select-none focus-visible:ring-2 focus-visible:ring-brand"
            >
                {seasonsOnly ? null : (
                    <TrackLabel column={column(0)} span={1} reached>
                        Intro
                    </TrackLabel>
                )}
                {nav.rounds.map((round) => {
                    // Point 0 is Intro, so a season's point is its stop + 1.
                    const first =
                        nav.stops.findIndex((s) => s.round === round.round) +
                        (seasonsOnly ? 0 : 1);
                    const roundStops = nav.stops.filter(
                        (s) => s.round === round.round,
                    );
                    const anyLandable = roundStops.some((s) => s.landable);
                    const selected = nav.cursor?.round === round.round;
                    return (
                        <TrackLabel
                            key={round.round}
                            column={column(first)}
                            span={2 * roundStops.length - 1}
                            reached={round.status !== "future"}
                            // A click moves to the same season in that Round,
                            // so it does nothing in the selected Round.
                            onClick={
                                anyLandable && !selected
                                    ? () => nav.clickRound(round.round)
                                    : undefined
                            }
                            selected={selected}
                        >
                            Round {round.round}
                        </TrackLabel>
                    );
                })}
                {seasonsOnly ? null : (
                    <TrackLabel
                        column={column(points.length - 1)}
                        span={1}
                        reached={!!lastSeason?.settled}
                    >
                        Scores
                    </TrackLabel>
                )}

                {points.map((point, i) => {
                    const previous = points[i - 1];
                    const investingHere =
                        !seasonsOnly &&
                        point.kind === "season" &&
                        point.stop.season === "spring" &&
                        nav.investing === point.stop.round;
                    return (
                        <Fragment
                            key={
                                point.kind === "season"
                                    ? stopKey(point.stop)
                                    : point.kind
                            }
                        >
                            {previous ? (
                                <div
                                    style={{
                                        gridRow: 2,
                                        gridColumn: column(i) - 1,
                                    }}
                                    className="flex items-center"
                                >
                                    {investingHere ? (
                                        <>
                                            <Rail done />
                                            <InvestmentMarker
                                                nav={nav}
                                                round={point.stop.round}
                                            />
                                            <Rail done={false} />
                                        </>
                                    ) : (
                                        <Rail
                                            done={
                                                reached(previous) &&
                                                reached(point)
                                            }
                                        />
                                    )}
                                </div>
                            ) : null}
                            <div
                                style={{ gridRow: 2, gridColumn: column(i) }}
                                className="flex items-center"
                            >
                                {point.kind === "season" ? (
                                    <StopDot nav={nav} stop={point.stop} />
                                ) : point.kind === "intro" ? (
                                    <PlaceStop
                                        to="/intro"
                                        icon={BookOpen}
                                        label="Intro"
                                        reached
                                    />
                                ) : (
                                    <PlaceStop
                                        to="/scoreboard"
                                        icon={Trophy}
                                        label="Scores"
                                        reached={point.reached}
                                    />
                                )}
                            </div>
                        </Fragment>
                    );
                })}
            </div>
        </div>
    );
}

/** A label in the row above the track, centred over the columns it spans. */
function TrackLabel({
    column,
    span,
    reached,
    onClick,
    selected = false,
    children,
}: {
    column: number;
    span: number;
    reached: boolean;
    /** Only when a click would do something. */
    onClick?: () => void;
    selected?: boolean;
    children: React.ReactNode;
}) {
    const className = cn(
        "shrink-0 rounded px-1.5 py-0.5 text-[11px] leading-none font-semibold tracking-wide whitespace-nowrap uppercase",
        reached ? "text-brand" : "text-fg-subtle",
        selected ? selectionClass() : null,
    );
    return (
        // Zero width, so a label never widens the columns it sits over; the
        // text overflows evenly either side of the centre.
        <div
            style={{ gridRow: 1, gridColumn: `${column} / span ${span}` }}
            className="flex w-0 justify-center self-end justify-self-center"
        >
            {onClick ? (
                <button
                    type="button"
                    data-no-drag
                    onClick={onClick}
                    className={cn(
                        className,
                        HOVER,
                        "relative before:absolute before:-inset-x-1 before:-inset-y-1.5 before:content-['']",
                    )}
                >
                    {children}
                </button>
            ) : (
                <span className={className}>{children}</span>
            )}
        </div>
    );
}

/**
 * Intro and Scores: places on the timeline that open their own page. Not part
 * of the season cursor, so dragging along the track skips them.
 */
function PlaceStop({
    to,
    icon: Icon,
    label,
    reached,
}: {
    to: "/intro" | "/scoreboard";
    icon: LucideIcon;
    label: string;
    reached: boolean;
}) {
    return (
        <Link
            to={to}
            data-no-drag
            title={label}
            aria-label={label}
            className={cn(
                "relative z-[2] flex size-6 shrink-0 items-center justify-center rounded-full border-2",
                HOVER,
                HIT,
                reached
                    ? "border-brand text-brand"
                    : "border-border-subtle text-border-subtle",
            )}
        >
            <Icon className="size-3" />
        </Link>
    );
}

function StopDot({ nav, stop }: { nav: Nav; stop: Stop }) {
    const Icon = stop.blackout ? ZapOff : SEASON_ICONS[stop.season];
    const isCursor =
        nav.cursor?.round === stop.round && nav.cursor.season === stop.season;
    const unread = nav.unread.stop(stop);
    return (
        // The slot is the ring's size, so the rails on either side meet it.
        <div
            data-stop={stopKey(stop)}
            data-landable={stop.landable || undefined}
            title={`Round ${stop.round}, ${SEASON_LABELS[stop.season]}${stop.now ? " (now)" : ""}${unread ? ", unread" : ""}`}
            className="relative flex size-6 shrink-0 items-center justify-center"
        >
            {/* The selection: a soft disc behind the stop and the rails. */}
            {isCursor ? (
                <span
                    className={cn(
                        "absolute -inset-1.5 z-0 rounded-full",
                        selectionClass(),
                    )}
                />
            ) : null}
            <div
                className={cn(
                    "relative z-[2] flex shrink-0 items-center justify-center rounded-full border-2",
                    stop.landable ? HIT : null,
                    stop.now
                        ? "size-7 cursor-pointer border-brand bg-brand text-brand-fg hover:brightness-125"
                        : stop.reached
                          ? cn(
                                "size-6 border-brand text-brand",
                                // Already selected: nothing to click.
                                isCursor ? null : HOVER,
                            )
                          : "size-6 border-border-subtle text-border-subtle",
                    stop.blackout
                        ? stop.now
                            ? "border-destructive bg-destructive"
                            : "border-destructive text-destructive"
                        : null,
                )}
            >
                {stop.now ? (
                    <NowPulse className="-inset-0.5 rounded-full" />
                ) : null}
                <Icon
                    className={cn("relative", stop.now ? "size-3.5" : "size-3")}
                />
            </div>
            {unread ? (
                // Centred on the ring's stroke, at its top right.
                <UnreadDot
                    className={cn(
                        "z-[3]",
                        stop.now ? "-top-px -right-px" : "top-0 right-0",
                    )}
                />
            ) : null}
        </div>
    );
}

function UnreadDot({ className }: { className?: string }) {
    return (
        <span
            className={cn(
                "absolute size-2 rounded-full bg-destructive",
                className,
            )}
        />
    );
}

function TabRow({ nav }: { nav: Nav }) {
    return (
        <div className="flex h-8 items-end gap-0.5 px-4">
            {NAV_TABS.map((tab) => {
                const active = nav.tab === tab.id;
                const enabled = nav.tabEnabled(tab.id);
                const unread =
                    !!nav.cursor &&
                    nav.unread.tab(tab.id, nav.cursor.round, nav.cursor.season);
                return (
                    <button
                        key={tab.id}
                        type="button"
                        onClick={() => nav.go({ tab: tab.id })}
                        className={cn(
                            "relative rounded-t-lg border border-b-0 px-3.5 py-1 text-sm font-medium",
                            // Only the active tab covers the bar's bottom line;
                            // a hovered tab stops above it.
                            active
                                ? "-mb-px border-border-brand bg-background text-foreground"
                                : "border-transparent hover:bg-muted/60",
                            active
                                ? null
                                : enabled
                                  ? "text-fg-base"
                                  : "text-fg-muted",
                        )}
                    >
                        {tab.label}
                        {unread ? (
                            <UnreadDot className="top-1.5 right-1" />
                        ) : null}
                    </button>
                );
            })}
        </div>
    );
}
