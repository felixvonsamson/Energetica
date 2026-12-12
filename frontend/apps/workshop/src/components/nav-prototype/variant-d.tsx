/**
 * PROTOTYPE (#1458, #1569) — Variant D, "Iteration 3": variant A restyled with
 * the decisions recorded on #1425.
 *
 * - A's layout: a full-width track over browser-style tabs, with less padding.
 * - C's three-tone stops, without the dark brown: "now" is filled in the brand
 *   green, other reached stops are an outline in the lighter green, and stops
 *   not reached yet are drawn in the subtle border colour.
 * - The selected stop gets a soft disc behind it, like the highlight behind
 *   selected text. No extra ring. Stops have a transparent fill, so the disc
 *   shows through. The selected Round gets the same highlight behind its label
 *   only, not across its whole column, so highlights never stack.
 * - The selection is green by default; `?selection=blue` tries it in blue.
 * - B's previous and next season buttons, either side of the track.
 * - During an Investment phase, "now" is a small Investment marker in the gap
 *   before the Round's spring, and the cursor stays on the last settled
 *   season.
 * - Unread dots on Graphs, Balance sheet and Report, and on season stops (faked
 *   on the client, see `unread.ts`).
 * - Empty tabs use a readable muted colour instead of the border colour.
 */

import { cn } from "@energetica/ui/lib/utils";
import { Link } from "@tanstack/react-router";
import {
    BookOpen,
    ChevronLeft,
    ChevronRight,
    HandCoins,
    Trophy,
    Undo2,
    ZapOff,
} from "lucide-react";
import { Fragment } from "react";

import { NAV_TABS, type Stop } from "@/components/nav-prototype/nav-model";
import { TabContent } from "@/components/nav-prototype/tab-content";
import { stopKey, useTrackDrag } from "@/components/nav-prototype/track-drag";
import type { Nav } from "@/components/nav-prototype/use-nav";
import { SEASON_ICONS } from "@/components/season-icons";
import { SEASON_LABELS } from "@/lib/workshop-timeline";

export const name = "Iteration 3";

export function VariantD({ nav }: { nav: Nav }) {
    return (
        <div>
            <div className="sticky top-0 z-20 -mx-4 -mt-4 border-b border-border-brand bg-surface-card md:-mx-8 md:-mt-8">
                <SliderRow nav={nav} />
                <TabRow nav={nav} />
            </div>
            <div className="pt-6">
                <TabContent nav={nav} />
            </div>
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

const RAIL = "h-0.5 flex-1";
const RAIL_DONE = "bg-muted-foreground";
const RAIL_TODO = "bg-border-subtle";

function Rail({ done }: { done: boolean }) {
    return <div className={cn(RAIL, done ? RAIL_DONE : RAIL_TODO)} />;
}

/** The small marker for "now" while the players invest. */
function InvestmentMarker({ nav, round }: { nav: Nav; round: number }) {
    return (
        <button
            type="button"
            data-no-drag
            onClick={nav.goNow}
            title={`Round ${round}, Investment phase (now)`}
            aria-label={`Round ${round}, Investment phase (now)`}
            className="flex size-6 shrink-0 rotate-45 items-center justify-center rounded-[5px] bg-brand text-brand-fg shadow-sm"
        >
            <HandCoins className="size-3 -rotate-45" />
        </button>
    );
}

function SliderRow({ nav }: { nav: Nav }) {
    const drag = useTrackDrag(nav);
    return (
        <div className="flex h-16 items-center gap-2 px-4">
            <EndLink to="/intro" icon={<BookOpen className="size-4" />}>
                Intro
            </EndLink>
            <StepButton
                disabled={!nav.canStep(-1)}
                onClick={() => nav.stepBy(-1)}
                label="Previous season"
            >
                <ChevronLeft className="size-4" />
            </StepButton>
            <div
                {...drag}
                className="flex flex-1 cursor-pointer touch-none items-stretch rounded-lg outline-none select-none focus-visible:ring-2 focus-visible:ring-brand"
            >
                {nav.rounds.map((round, roundIndex) => {
                    const selected = nav.cursor?.round === round.round;
                    const current =
                        nav.now.round === round.round ||
                        nav.investing === round.round;
                    const investingHere = nav.investing === round.round;
                    const roundStops = nav.stops.filter(
                        (stop) => stop.round === round.round,
                    );
                    const anyLandable = roundStops.some((s) => s.landable);
                    const lastOfPrevious = nav.stops.find(
                        (s) =>
                            s.round === round.round - 1 &&
                            s.season === "winter",
                    );
                    return (
                        <Fragment key={round.round}>
                            {/* The gap between Rounds, where investing happens. */}
                            {roundIndex > 0 && (
                                <div
                                    className={cn(
                                        "flex flex-col",
                                        investingHere ? "w-14" : "w-5",
                                    )}
                                >
                                    <div className="h-5" />
                                    <div className="flex h-9 items-center">
                                        {investingHere ? (
                                            <>
                                                <Rail done />
                                                <InvestmentMarker
                                                    nav={nav}
                                                    round={round.round}
                                                />
                                                <Rail done={false} />
                                            </>
                                        ) : (
                                            <Rail
                                                done={
                                                    !!lastOfPrevious?.reached &&
                                                    !!roundStops[0]?.reached
                                                }
                                            />
                                        )}
                                    </div>
                                </div>
                            )}
                            <div
                                className={cn(
                                    "flex min-w-0 flex-1 flex-col px-2",
                                )}
                            >
                                <div className="flex h-5 items-end justify-center">
                                    <button
                                        type="button"
                                        data-no-drag
                                        disabled={!anyLandable}
                                        onClick={() =>
                                            nav.clickRound(round.round)
                                        }
                                        className={cn(
                                            "rounded px-1.5 py-0.5 text-[11px] leading-none font-semibold tracking-wide uppercase",
                                            anyLandable
                                                ? "text-muted-foreground hover:underline"
                                                : "text-fg-subtle",
                                            current && "text-fg-base",
                                            selected && selectionClass(),
                                        )}
                                    >
                                        Round {round.round}
                                    </button>
                                </div>
                                <div className="flex h-9 items-center">
                                    {/* Round 1 has no gap before it. */}
                                    {roundIndex === 0 && investingHere && (
                                        <>
                                            <InvestmentMarker
                                                nav={nav}
                                                round={round.round}
                                            />
                                            <Rail done={false} />
                                        </>
                                    )}
                                    {roundStops.map((stop, i) => (
                                        <Fragment key={stop.season}>
                                            {i > 0 && (
                                                <Rail
                                                    done={
                                                        !!roundStops[i - 1]
                                                            ?.reached &&
                                                        stop.reached
                                                    }
                                                />
                                            )}
                                            <StopDot nav={nav} stop={stop} />
                                        </Fragment>
                                    ))}
                                </div>
                            </div>
                        </Fragment>
                    );
                })}
            </div>
            <StepButton
                disabled={!nav.canStep(1)}
                onClick={() => nav.stepBy(1)}
                label="Next season"
            >
                <ChevronRight className="size-4" />
            </StepButton>
            <EndLink to="/scoreboard" icon={<Trophy className="size-4" />}>
                Scores
            </EndLink>
        </div>
    );
}

function StopDot({ nav, stop }: { nav: Nav; stop: Stop }) {
    const Icon = stop.blackout ? ZapOff : SEASON_ICONS[stop.season];
    const isCursor =
        nav.cursor?.round === stop.round && nav.cursor.season === stop.season;
    const unread = nav.unread.stop(stop);
    return (
        // A fixed slot, so the bar never changes size.
        <div
            data-stop={stopKey(stop)}
            data-landable={stop.landable || undefined}
            title={`Round ${stop.round}, ${SEASON_LABELS[stop.season]}${stop.now ? " (now)" : ""}${unread ? ", unread" : ""}`}
            className="relative flex size-9 shrink-0 items-center justify-center"
        >
            {/* The selection: a soft disc behind the stop. */}
            {isCursor && (
                <span
                    className={cn(
                        "absolute inset-0 rounded-full",
                        selectionClass(),
                    )}
                />
            )}
            <div
                className={cn(
                    "relative flex items-center justify-center rounded-full border-2",
                    stop.now
                        ? "size-7 border-brand bg-brand text-brand-fg"
                        : stop.reached
                          ? isCursor
                              ? // Darker on the selection disc, for contrast.
                                "size-6 border-brand text-brand"
                              : "size-6 border-muted-foreground text-muted-foreground"
                          : "size-6 border-border-subtle text-border-subtle",
                    stop.blackout &&
                        (stop.now
                            ? "border-destructive bg-destructive"
                            : "border-destructive text-destructive"),
                )}
            >
                <Icon className={stop.now ? "size-3.5" : "size-3"} />
            </div>
            {unread && <UnreadDot className="top-0.5 right-0.5" />}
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
    const atNow =
        nav.cursor?.round === nav.now.round &&
        nav.cursor.season === nav.now.season;
    return (
        <div className="flex h-9 items-end justify-between gap-4 px-4">
            <div className="flex items-end gap-0.5">
                {NAV_TABS.map((tab) => {
                    const active = nav.tab === tab.id;
                    const enabled = nav.tabEnabled(tab.id);
                    const unread =
                        !!nav.cursor &&
                        nav.unread.tab(
                            tab.id,
                            nav.cursor.round,
                            nav.cursor.season,
                        );
                    return (
                        <button
                            key={tab.id}
                            type="button"
                            onClick={() => nav.go({ tab: tab.id })}
                            className={cn(
                                "relative rounded-t-lg border border-b-0 px-3.5 py-1.5 text-sm font-medium",
                                // Only the active tab covers the bar's bottom
                                // line; a hovered tab stops above it.
                                active
                                    ? "-mb-px border-border-brand bg-background text-foreground"
                                    : "border-transparent hover:bg-muted/60",
                                !active &&
                                    (enabled
                                        ? "text-fg-base"
                                        : "text-fg-muted"),
                            )}
                        >
                            {tab.label}
                            {unread && (
                                <UnreadDot className="top-1.5 right-1" />
                            )}
                        </button>
                    );
                })}
            </div>
            {/* Always takes its space, so the row never shifts. */}
            <button
                type="button"
                onClick={nav.goNow}
                className={cn(
                    "mb-1.5 flex items-center gap-1 rounded-full border border-border-highlight bg-surface-highlight px-2.5 py-0.5 text-xs",
                    atNow && "invisible",
                )}
            >
                <Undo2 className="size-3" /> Back to now
            </button>
        </div>
    );
}

function StepButton({
    disabled,
    onClick,
    label,
    children,
}: {
    disabled: boolean;
    onClick: () => void;
    label: string;
    children: React.ReactNode;
}) {
    return (
        <button
            type="button"
            disabled={disabled}
            onClick={onClick}
            aria-label={label}
            title={label}
            className="mt-5 flex size-7 shrink-0 items-center justify-center rounded-md border border-border-subtle text-fg-base hover:bg-muted disabled:opacity-30"
        >
            {children}
        </button>
    );
}

function EndLink({
    to,
    icon,
    children,
}: {
    to: "/intro" | "/scoreboard";
    icon: React.ReactNode;
    children: React.ReactNode;
}) {
    return (
        <Link
            to={to}
            className="flex shrink-0 flex-col items-center gap-0.5 px-1.5 text-[11px] font-medium text-foreground hover:underline"
        >
            {icon}
            {children}
        </Link>
    );
}
