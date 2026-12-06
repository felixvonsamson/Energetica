/**
 * PROTOTYPE (#1458) — Variant A, "Two rows": a full-width slider track of Round
 * segments with a thumb on the cursor's season, then browser-style tabs beneath
 * it. Sticky at the top of the page.
 */

import { cn } from "@energetica/ui/lib/utils";
import { Link } from "@tanstack/react-router";
import { BookOpen, Trophy, Undo2, ZapOff } from "lucide-react";

import { NAV_TABS } from "@/components/nav-prototype/nav-model";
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

function SliderRow({ nav }: { nav: Nav }) {
    const drag = useTrackDrag(nav);
    return (
        <div className="flex items-center gap-4 px-6 pt-3 pb-2">
            <EndLink to="/intro" icon={<BookOpen className="size-4" />}>
                Intro
            </EndLink>
            <div
                {...drag}
                className="flex flex-1 cursor-pointer touch-none items-end justify-center gap-3 rounded-lg px-2 py-1 outline-none select-none focus-visible:ring-2 focus-visible:ring-brand"
            >
                {nav.rounds.map((round) => {
                    const selected = nav.cursor?.round === round.round;
                    const current = nav.now.round === round.round;
                    const roundStops = nav.stops.filter(
                        (stop) => stop.round === round.round,
                    );
                    const anyLandable = roundStops.some((s) => s.landable);
                    return (
                        <div
                            key={round.round}
                            className={cn(
                                "flex min-w-0 flex-1 flex-col items-stretch gap-1.5 rounded-lg px-2 pt-1 pb-2",
                                selected && "bg-brand/10",
                            )}
                        >
                            <button
                                type="button"
                                data-no-drag
                                disabled={!anyLandable}
                                onClick={() => nav.clickRound(round.round)}
                                className={cn(
                                    "self-center rounded px-1.5 text-xs font-semibold tracking-wide uppercase",
                                    anyLandable
                                        ? "hover:underline"
                                        : "text-muted-foreground opacity-40",
                                    selected && "text-brand",
                                )}
                            >
                                Round {round.round}
                                {current && (
                                    <span className="ml-1.5 rounded-full bg-surface-highlight px-1.5 py-px text-[10px] text-fg-base normal-case">
                                        now
                                    </span>
                                )}
                            </button>
                            <div className="relative flex items-center justify-between">
                                {/* The rail. */}
                                <div className="absolute inset-x-2 top-1/2 h-0.5 -translate-y-1/2 bg-border" />
                                {roundStops.map((stop) => {
                                    const Icon = stop.blackout
                                        ? ZapOff
                                        : SEASON_ICONS[stop.season];
                                    const isCursor =
                                        nav.cursor?.round === stop.round &&
                                        nav.cursor.season === stop.season;
                                    return (
                                        <div
                                            key={stop.season}
                                            data-stop={stopKey(stop)}
                                            data-landable={
                                                stop.landable || undefined
                                            }
                                            title={`Round ${stop.round}, ${SEASON_LABELS[stop.season]}${stop.now ? " (now)" : ""}`}
                                            className={cn(
                                                "relative z-10 flex size-7 items-center justify-center rounded-full border-2 transition-all",
                                                !stop.landable &&
                                                    "border-border bg-surface-card text-muted-foreground opacity-40",
                                                stop.landable &&
                                                    "border-border bg-surface-card",
                                                stop.now &&
                                                    "border-border-highlight bg-surface-highlight",
                                                stop.blackout &&
                                                    "border-destructive text-destructive",
                                                isCursor &&
                                                    "size-9 border-brand bg-brand text-brand-fg shadow-md",
                                            )}
                                        >
                                            <Icon className="size-3.5" />
                                        </div>
                                    );
                                })}
                            </div>
                        </div>
                    );
                })}
            </div>
            <EndLink to="/scoreboard" icon={<Trophy className="size-4" />}>
                Scores
            </EndLink>
        </div>
    );
}

function TabRow({ nav }: { nav: Nav }) {
    const atNow =
        nav.cursor?.round === nav.now.round &&
        nav.cursor.season === nav.now.season;
    return (
        <div className="flex items-end justify-between gap-4 px-6">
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
                                    : "border-transparent text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                                !enabled && "opacity-40",
                            )}
                        >
                            {tab.label}
                            {tab.level === "round" && (
                                <span className="ml-1.5 text-[10px] text-muted-foreground">
                                    R{nav.cursor?.round}
                                </span>
                            )}
                        </button>
                    );
                })}
            </div>
            <div className="flex items-center gap-3 pb-2 text-sm">
                {nav.cursor && (
                    <span className="font-medium">
                        Round {nav.cursor.round} ·{" "}
                        {SEASON_LABELS[nav.cursor.season]}
                    </span>
                )}
                {!atNow && (
                    <button
                        type="button"
                        onClick={nav.goNow}
                        className="flex items-center gap-1 rounded-full border border-border-highlight bg-surface-highlight px-2.5 py-0.5 text-xs"
                    >
                        <Undo2 className="size-3" /> Back to now
                    </button>
                )}
            </div>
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
