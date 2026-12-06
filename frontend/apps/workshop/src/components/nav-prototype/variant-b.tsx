/**
 * PROTOTYPE (#1458) — Variant B, "One compact row": underline tabs on the left,
 * and on the right a stepper (‹ Round 2 · Spring ›) over a thin mini track.
 * Saves vertical space for the charts. Round labels sit under the mini track.
 */

import { cn } from "@energetica/ui/lib/utils";
import { Link } from "@tanstack/react-router";
import {
    BookOpen,
    ChevronLeft,
    ChevronRight,
    LocateFixed,
    Trophy,
} from "lucide-react";

import { NAV_TABS } from "@/components/nav-prototype/nav-model";
import { TabContent } from "@/components/nav-prototype/tab-content";
import { stopKey, useTrackDrag } from "@/components/nav-prototype/track-drag";
import type { Nav } from "@/components/nav-prototype/use-nav";
import { SEASON_ICONS } from "@/components/season-icons";
import { SEASON_LABELS } from "@/lib/workshop-timeline";

export const name = "One compact row";

export function VariantB({ nav }: { nav: Nav }) {
    return (
        <div>
            <div className="sticky top-0 z-20 -mx-4 -mt-4 flex items-stretch justify-between gap-6 border-b border-border-brand bg-surface-card px-4 md:-mx-8 md:-mt-8 md:px-8">
                <div className="flex items-stretch gap-1">
                    <IconLink to="/intro" title="Intro">
                        <BookOpen className="size-4" />
                    </IconLink>
                    <div className="mx-2 w-px self-center bg-border" />
                    {NAV_TABS.map((tab) => {
                        const active = nav.tab === tab.id;
                        return (
                            <button
                                key={tab.id}
                                type="button"
                                onClick={() => nav.go({ tab: tab.id })}
                                className={cn(
                                    "border-b-2 px-3 text-sm font-medium",
                                    active
                                        ? "border-brand text-foreground"
                                        : "border-transparent text-muted-foreground hover:text-foreground",
                                    !nav.tabEnabled(tab.id) && "opacity-40",
                                )}
                            >
                                {tab.label}
                            </button>
                        );
                    })}
                </div>
                <div className="flex items-center gap-3 py-2">
                    <Stepper nav={nav} />
                    <div className="mx-1 w-px self-stretch bg-border" />
                    <IconLink to="/scoreboard" title="Scores">
                        <Trophy className="size-4" />
                    </IconLink>
                </div>
            </div>
            <div className="pt-6">
                <TabContent nav={nav} />
            </div>
        </div>
    );
}

function Stepper({ nav }: { nav: Nav }) {
    const drag = useTrackDrag(nav);
    const atNow =
        nav.cursor?.round === nav.now.round &&
        nav.cursor.season === nav.now.season;
    const Icon = nav.cursor ? SEASON_ICONS[nav.cursor.season] : null;
    return (
        <div className="flex items-center gap-2">
            <StepButton
                disabled={!nav.canStep(-1)}
                onClick={() => nav.stepBy(-1)}
                label="Previous season"
            >
                <ChevronLeft className="size-4" />
            </StepButton>
            <div className="flex w-[28rem] flex-col gap-1.5">
                <div className="flex items-center justify-center gap-1.5 text-base font-semibold">
                    {Icon && <Icon className="size-4" />}
                    {nav.cursor &&
                        `Round ${nav.cursor.round} · ${SEASON_LABELS[nav.cursor.season]}`}
                </div>
                <div
                    {...drag}
                    className="flex cursor-pointer touch-none items-center gap-1.5 rounded outline-none select-none focus-visible:ring-2 focus-visible:ring-brand"
                >
                    {nav.rounds.map((round) => (
                        <div
                            key={round.round}
                            className="flex flex-1 flex-col gap-0.5"
                        >
                            <div className="flex h-4 items-center gap-0.5">
                                {nav.stops
                                    .filter((s) => s.round === round.round)
                                    .map((stop) => {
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
                                                className={cn(
                                                    "h-3 flex-1 rounded-sm transition-transform",
                                                    stop.landable
                                                        ? "bg-brand/45"
                                                        : "bg-muted",
                                                    stop.now &&
                                                        "bg-border-highlight ring-1 ring-fg-base",
                                                    stop.blackout &&
                                                        "bg-destructive",
                                                    isCursor &&
                                                        "scale-y-150 bg-brand ring-0",
                                                )}
                                            />
                                        );
                                    })}
                            </div>
                            <button
                                type="button"
                                data-no-drag
                                onClick={() => nav.clickRound(round.round)}
                                className={cn(
                                    "text-xs leading-none text-muted-foreground hover:underline",
                                    nav.cursor?.round === round.round &&
                                        "font-semibold text-brand",
                                    nav.now.round === round.round &&
                                        "underline decoration-dotted",
                                )}
                            >
                                Round {round.round}
                            </button>
                        </div>
                    ))}
                </div>
            </div>
            <StepButton
                disabled={!nav.canStep(1)}
                onClick={() => nav.stepBy(1)}
                label="Next season"
            >
                <ChevronRight className="size-4" />
            </StepButton>
            <StepButton disabled={atNow} onClick={nav.goNow} label="Now">
                <LocateFixed className="size-4" />
            </StepButton>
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
            className="flex size-8 items-center justify-center rounded-md border border-border hover:bg-muted disabled:opacity-30"
        >
            {children}
        </button>
    );
}

function IconLink({
    to,
    title,
    children,
}: {
    to: "/intro" | "/scoreboard";
    title: string;
    children: React.ReactNode;
}) {
    return (
        <Link
            to={to}
            title={title}
            aria-label={title}
            className="flex items-center px-2 text-muted-foreground hover:text-foreground"
        >
            {children}
        </Link>
    );
}
