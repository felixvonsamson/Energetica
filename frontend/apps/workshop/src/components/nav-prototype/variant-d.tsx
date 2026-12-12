/**
 * PROTOTYPE (#1458, #1569) — Variant D, "Iteration 3": variant A restyled with
 * the decisions recorded on #1425.
 *
 * - A's layout: a full-width track over browser-style tabs, with less padding.
 *   The bar sits above the scrolling page rather than sticky inside it, so it
 *   does not move when the page overscrolls.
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
import { Fragment, useEffect, useState } from "react";
import { createPortal } from "react-dom";

import { NAV_TABS, type Stop } from "@/components/nav-prototype/nav-model";
import { TabContent } from "@/components/nav-prototype/tab-content";
import { stopKey, useTrackDrag } from "@/components/nav-prototype/track-drag";
import { NAV_BAR_SLOT, type Nav } from "@/components/nav-prototype/use-nav";
import { SEASON_ICONS } from "@/components/season-icons";
import { SEASON_LABELS } from "@/lib/workshop-timeline";

export const name = "Iteration 3";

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

/** Above the selection disc, below the stops, so the line meets each ring. */
function Rail({ done, className }: { done: boolean; className?: string }) {
    return (
        <div
            className={cn(
                "relative z-[1] h-0.5 flex-1",
                done ? "bg-muted-foreground" : "bg-border-subtle",
                className,
            )}
        />
    );
}

/**
 * The small marker for "now" while the players invest. A diamond, like a
 * decision in a flowchart.
 */
function InvestmentMarker({ nav, round }: { nav: Nav; round: number }) {
    return (
        <button
            type="button"
            data-no-drag
            onClick={nav.goNow}
            title={`Round ${round}, Investment phase (now)`}
            aria-label={`Round ${round}, Investment phase (now)`}
            className="relative z-[2] flex size-6 shrink-0 rotate-45 items-center justify-center rounded-[5px] bg-brand text-brand-fg shadow-sm"
        >
            <HandCoins className="size-3 -rotate-45" />
        </button>
    );
}

/**
 * The track is one grid: a column per stop, and an equal-share column per rail
 * between two stops, across Rounds too. So every season is the same distance
 * from the next, and the Investment marker sits inside the rail it interrupts.
 * Round labels sit in the row above, each spanning its four stops.
 */
function SliderRow({ nav }: { nav: Nav }) {
    const drag = useTrackDrag(nav);
    // Investing in Round 1: there is no rail before it, so the marker gets a
    // leading column of its own.
    const lead = nav.investing === 1 ? 1 : 0;
    const column = (stopIndex: number) => lead + 2 * stopIndex + 1;
    const columns = [
        ...(lead ? ["auto"] : []),
        ...nav.stops.flatMap((_, i) =>
            i === 0 ? ["auto"] : ["minmax(0, 1fr)", "auto"],
        ),
    ].join(" ");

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
                style={{ gridTemplateColumns: columns }}
                className="grid flex-1 cursor-pointer touch-none grid-rows-[1.25rem_2.25rem] rounded-lg px-2 outline-none select-none focus-visible:ring-2 focus-visible:ring-brand"
            >
                {nav.rounds.map((round) => {
                    const first = nav.stops.findIndex(
                        (s) => s.round === round.round,
                    );
                    const roundStops = nav.stops.filter(
                        (s) => s.round === round.round,
                    );
                    const last = first + roundStops.length - 1;
                    const anyLandable = roundStops.some((s) => s.landable);
                    const current =
                        nav.now.round === round.round ||
                        nav.investing === round.round;
                    const selected = nav.cursor?.round === round.round;
                    return (
                        <button
                            key={round.round}
                            type="button"
                            data-no-drag
                            disabled={!anyLandable}
                            onClick={() => nav.clickRound(round.round)}
                            style={{
                                gridRow: 1,
                                gridColumn: `${column(first)} / ${column(last) + 1}`,
                            }}
                            className={cn(
                                "self-end justify-self-center rounded px-1.5 py-0.5 text-[11px] leading-none font-semibold tracking-wide uppercase",
                                anyLandable
                                    ? "text-muted-foreground hover:underline"
                                    : "text-fg-subtle",
                                current ? "text-fg-base" : null,
                                selected ? selectionClass() : null,
                            )}
                        >
                            Round {round.round}
                        </button>
                    );
                })}
                {lead === 1 ? (
                    <div
                        style={{ gridRow: 2, gridColumn: 1 }}
                        className="flex items-center"
                    >
                        <InvestmentMarker nav={nav} round={1} />
                        <Rail done={false} className="w-4 flex-none" />
                    </div>
                ) : null}
                {nav.stops.map((stop, i) => {
                    const previous = nav.stops[i - 1];
                    const investingHere =
                        stop.season === "spring" &&
                        nav.investing === stop.round;
                    return (
                        <Fragment key={stopKey(stop)}>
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
                                                round={stop.round}
                                            />
                                            <Rail done={false} />
                                        </>
                                    ) : (
                                        <Rail
                                            done={
                                                previous.reached && stop.reached
                                            }
                                        />
                                    )}
                                </div>
                            ) : null}
                            <div
                                style={{ gridRow: 2, gridColumn: column(i) }}
                                className="flex items-center"
                            >
                                <StopDot nav={nav} stop={stop} />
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
                    stop.now
                        ? "size-7 border-brand bg-brand text-brand-fg"
                        : stop.reached
                          ? isCursor
                              ? // Darker on the selection disc, for contrast.
                                "size-6 border-brand text-brand"
                              : "size-6 border-muted-foreground text-muted-foreground"
                          : "size-6 border-border-subtle text-border-subtle",
                    stop.blackout
                        ? stop.now
                            ? "border-destructive bg-destructive"
                            : "border-destructive text-destructive"
                        : null,
                )}
            >
                <Icon className={stop.now ? "size-3.5" : "size-3"} />
            </div>
            {unread ? <UnreadDot className="-top-1 -right-1 z-[3]" /> : null}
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
