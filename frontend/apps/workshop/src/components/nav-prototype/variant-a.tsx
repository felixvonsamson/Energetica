/**
 * PROTOTYPE (#1458) — Variant A, "Two rows": a full-width slider track with a
 * thumb on the cursor's season, then browser-style tabs beneath it. Sticky at
 * the top of the page.
 *
 * Iteration 2, after Max's review:
 *
 * - The bar never changes height: every stop sits in a fixed slot, and the thumb
 *   grows by a transform, which does not affect layout.
 * - One continuous rail runs through every season, across Rounds: time does not
 *   stop between Rounds. It is filled up to "now".
 * - The Round is said once, by the track (the selected Round's band and label),
 *   not again on the tabs or at the far right.
 * - Not-yet-reached stops are drawn in solid muted colours, not with opacity, so
 *   the rail does not show through them.
 * - No "now" pill beside the Round label: "now" is marked on its stop.
 */

import { cn } from "@energetica/ui/lib/utils";
import { Link } from "@tanstack/react-router";
import { BookOpen, Trophy, Undo2, ZapOff } from "lucide-react";
import { Fragment } from "react";

import { NAV_TABS, type Stop } from "@/components/nav-prototype/nav-model";
import { TabContent } from "@/components/nav-prototype/tab-content";
import { stopKey, useTrackDrag } from "@/components/nav-prototype/track-drag";
import type { Nav } from "@/components/nav-prototype/use-nav";
import { SEASON_ICONS } from "@/components/season-icons";
import { SEASON_LABELS } from "@/lib/workshop-timeline";

export const name = "Two rows";

export function VariantA({ nav }: { nav: Nav }) {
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

/** A rail segment is "done" once the session has passed both its ends. */
function railDone(from: Stop | undefined, to: Stop | undefined) {
    return !!from?.reached && !!to?.reached;
}

const RAIL = "flex-1";
const RAIL_DONE = "h-1 bg-brand";
const RAIL_TODO = "h-0.5 bg-muted";

function SliderRow({ nav }: { nav: Nav }) {
    const drag = useTrackDrag(nav);
    return (
        <div className="flex h-24 items-center gap-4 px-6">
            <EndLink to="/intro" icon={<BookOpen className="size-4" />}>
                Intro
            </EndLink>
            <div
                {...drag}
                className="flex flex-1 cursor-pointer touch-none items-stretch rounded-lg outline-none select-none focus-visible:ring-2 focus-visible:ring-brand"
            >
                {nav.rounds.map((round, roundIndex) => {
                    const selected = nav.cursor?.round === round.round;
                    const current = nav.now.round === round.round;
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
                            {/* The rail between Rounds: time goes on. */}
                            {roundIndex > 0 && (
                                <div className="flex w-6 flex-col">
                                    <div className="h-7" />
                                    <div className="flex h-11 items-center">
                                        <div
                                            className={cn(
                                                RAIL,
                                                railDone(
                                                    lastOfPrevious,
                                                    roundStops[0],
                                                )
                                                    ? RAIL_DONE
                                                    : RAIL_TODO,
                                            )}
                                        />
                                    </div>
                                </div>
                            )}
                            <div
                                className={cn(
                                    "flex min-w-0 flex-1 flex-col rounded-lg px-3",
                                    selected && "bg-brand/10",
                                )}
                            >
                                <div className="flex h-7 items-end justify-center">
                                    <button
                                        type="button"
                                        data-no-drag
                                        disabled={!anyLandable}
                                        onClick={() =>
                                            nav.clickRound(round.round)
                                        }
                                        className={cn(
                                            "rounded px-1.5 text-xs font-semibold tracking-wide uppercase",
                                            anyLandable
                                                ? "hover:underline"
                                                : "text-muted-foreground",
                                            current && "text-fg-base",
                                            selected && "text-brand",
                                        )}
                                    >
                                        Round {round.round}
                                    </button>
                                </div>
                                <div className="flex h-11 items-center">
                                    {roundStops.map((stop, i) => (
                                        <Fragment key={stop.season}>
                                            {i > 0 && (
                                                <div
                                                    className={cn(
                                                        RAIL,
                                                        railDone(
                                                            roundStops[i - 1],
                                                            stop,
                                                        )
                                                            ? RAIL_DONE
                                                            : RAIL_TODO,
                                                    )}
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
    return (
        // A fixed slot: the thumb grows by a transform, so nothing moves.
        <div
            data-stop={stopKey(stop)}
            data-landable={stop.landable || undefined}
            title={`Round ${stop.round}, ${SEASON_LABELS[stop.season]}${stop.now ? " (now)" : ""}`}
            className="relative flex size-9 shrink-0 items-center justify-center"
        >
            <div
                className={cn(
                    "flex size-7 items-center justify-center rounded-full border-2 transition-transform",
                    stop.landable
                        ? "border-brand bg-surface-card text-brand"
                        : "border-muted bg-surface-card text-muted",
                    stop.blackout && "border-destructive text-destructive",
                    isCursor &&
                        "scale-[1.3] border-brand bg-brand text-brand-fg shadow-md",
                )}
            >
                <Icon className="size-3.5" />
            </div>
            {/* "Now": a small marker under its stop. */}
            {stop.now && (
                <span className="absolute -bottom-1.5 size-1.5 rounded-full bg-fg-base" />
            )}
        </div>
    );
}

function TabRow({ nav }: { nav: Nav }) {
    const atNow =
        nav.cursor?.round === nav.now.round &&
        nav.cursor.season === nav.now.season;
    return (
        <div className="flex h-10 items-end justify-between gap-4 px-6">
            <div className="flex items-end gap-1">
                {NAV_TABS.map((tab) => {
                    const active = nav.tab === tab.id;
                    const enabled = nav.tabEnabled(tab.id);
                    return (
                        <button
                            key={tab.id}
                            type="button"
                            onClick={() => nav.go({ tab: tab.id })}
                            className={cn(
                                "-mb-px rounded-t-lg border border-b-0 px-4 py-2 text-sm font-medium",
                                active
                                    ? "border-border-brand bg-background text-foreground"
                                    : "border-transparent hover:bg-muted/60",
                                !active &&
                                    (enabled
                                        ? "text-muted-foreground hover:text-foreground"
                                        : "text-border"),
                            )}
                        >
                            {tab.label}
                        </button>
                    );
                })}
            </div>
            {/* Always takes its space, so the row never shifts. */}
            <button
                type="button"
                onClick={nav.goNow}
                className={cn(
                    "mb-2 flex items-center gap-1 rounded-full border border-border-highlight bg-surface-highlight px-2.5 py-0.5 text-xs",
                    atNow && "invisible",
                )}
            >
                <Undo2 className="size-3" /> Back to now
            </button>
        </div>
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
            className="flex shrink-0 flex-col items-center gap-1 px-2 text-xs font-medium text-foreground hover:underline"
        >
            {icon}
            {children}
        </Link>
    );
}
