/**
 * PROTOTYPE (#1458) — Variant C, "Player scrubber": the tabs are the page's
 * header, under a large title naming the cursor's point in time. The time
 * slider is docked at the bottom of the screen like a video player's scrubber,
 * with Rounds as chapters.
 */

import { cn } from "@energetica/ui/lib/utils";
import { Link } from "@tanstack/react-router";
import {
    BookOpen,
    ChevronLeft,
    ChevronRight,
    SkipForward,
    Trophy,
} from "lucide-react";

import { NAV_TABS } from "@/components/nav-prototype/nav-model";
import { TabContent } from "@/components/nav-prototype/tab-content";
import { stopKey, useTrackDrag } from "@/components/nav-prototype/track-drag";
import type { Nav } from "@/components/nav-prototype/use-nav";
import { SEASON_ICONS } from "@/components/season-icons";
import { SEASON_LABELS } from "@/lib/workshop-timeline";

export const name = "Player scrubber";

export function VariantC({ nav }: { nav: Nav }) {
    return (
        <div className="pb-32">
            <header className="mb-6 space-y-3">
                <h1 className="font-titles text-3xl">
                    {nav.cursor
                        ? `Round ${nav.cursor.round} · ${SEASON_LABELS[nav.cursor.season]}`
                        : "—"}
                </h1>
                <div className="inline-flex rounded-full border border-border bg-muted p-1">
                    {NAV_TABS.map((tab) => (
                        <button
                            key={tab.id}
                            type="button"
                            onClick={() => nav.go({ tab: tab.id })}
                            className={cn(
                                "rounded-full px-4 py-1.5 text-sm font-medium",
                                nav.tab === tab.id
                                    ? "bg-background text-foreground shadow-sm"
                                    : "text-muted-foreground hover:text-foreground",
                                !nav.tabEnabled(tab.id) && "opacity-40",
                            )}
                        >
                            {tab.label}
                        </button>
                    ))}
                </div>
            </header>
            <TabContent nav={nav} />
            <Scrubber nav={nav} />
        </div>
    );
}

function Scrubber({ nav }: { nav: Nav }) {
    const drag = useTrackDrag(nav);
    const atNow =
        nav.cursor?.round === nav.now.round &&
        nav.cursor.season === nav.now.season;
    return (
        <div className="fixed inset-x-0 bottom-0 z-30 flex items-center gap-4 border-t border-border-brand bg-surface-card/95 px-6 py-3 shadow-[0_-8px_24px_rgba(0,0,0,.08)] backdrop-blur">
            <Link
                to="/intro"
                title="Intro"
                className="text-muted-foreground hover:text-foreground"
            >
                <BookOpen className="size-5" />
            </Link>
            <div className="flex items-center gap-1">
                <PlayerButton
                    label="Previous season"
                    disabled={!nav.canStep(-1)}
                    onClick={() => nav.stepBy(-1)}
                >
                    <ChevronLeft className="size-5" />
                </PlayerButton>
                <PlayerButton
                    label="Next season"
                    disabled={!nav.canStep(1)}
                    onClick={() => nav.stepBy(1)}
                >
                    <ChevronRight className="size-5" />
                </PlayerButton>
                <PlayerButton
                    label="Jump to now"
                    disabled={atNow}
                    onClick={nav.goNow}
                >
                    <SkipForward className="size-5" />
                </PlayerButton>
            </div>
            <div
                {...drag}
                className="flex flex-1 cursor-pointer touch-none gap-1 rounded py-1 outline-none select-none focus-visible:ring-2 focus-visible:ring-brand"
            >
                {nav.rounds.map((round) => {
                    const roundStops = nav.stops.filter(
                        (s) => s.round === round.round,
                    );
                    return (
                        <div
                            key={round.round}
                            className="flex flex-1 flex-col gap-1"
                        >
                            {/* The chapter bar: filled up to the cursor. */}
                            <div className="flex h-1.5 gap-px overflow-hidden rounded-full">
                                {roundStops.map((stop) => (
                                    <div
                                        key={stop.season}
                                        className={cn(
                                            "flex-1",
                                            stop.landable
                                                ? "bg-muted-foreground/50"
                                                : "bg-border",
                                            nav.cursor &&
                                                nav.stops.indexOf(stop) <=
                                                    nav.stops.indexOf(
                                                        nav.cursor,
                                                    ) &&
                                                "bg-brand",
                                            stop.blackout && "bg-destructive",
                                        )}
                                    />
                                ))}
                            </div>
                            <div className="flex">
                                {roundStops.map((stop) => {
                                    const Icon = SEASON_ICONS[stop.season];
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
                                            title={`Round ${stop.round}, ${SEASON_LABELS[stop.season]}`}
                                            className="flex flex-1 justify-center"
                                        >
                                            <span
                                                className={cn(
                                                    "flex size-6 items-center justify-center rounded-full text-muted-foreground",
                                                    !stop.landable &&
                                                        "opacity-30",
                                                    stop.now &&
                                                        "bg-surface-highlight text-fg-base",
                                                    isCursor &&
                                                        "scale-125 bg-brand text-brand-fg shadow",
                                                )}
                                            >
                                                <Icon className="size-3.5" />
                                            </span>
                                        </div>
                                    );
                                })}
                            </div>
                            <button
                                type="button"
                                data-no-drag
                                onClick={() => nav.clickRound(round.round)}
                                className={cn(
                                    "text-xs text-muted-foreground hover:underline",
                                    nav.cursor?.round === round.round &&
                                        "font-semibold text-foreground",
                                )}
                            >
                                Round {round.round}
                                {nav.now.round === round.round && " · now"}
                            </button>
                        </div>
                    );
                })}
            </div>
            <Link
                to="/scoreboard"
                title="Scores"
                className="text-muted-foreground hover:text-foreground"
            >
                <Trophy className="size-5" />
            </Link>
        </div>
    );
}

function PlayerButton({
    label,
    disabled,
    onClick,
    children,
}: {
    label: string;
    disabled: boolean;
    onClick: () => void;
    children: React.ReactNode;
}) {
    return (
        <button
            type="button"
            aria-label={label}
            title={label}
            disabled={disabled}
            onClick={onClick}
            className="flex size-9 items-center justify-center rounded-full hover:bg-muted disabled:opacity-30"
        >
            {children}
        </button>
    );
}
