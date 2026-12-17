/**
 * PROTOTYPE (#1458) — throwaway. Everything a navigation variant needs: the
 * stops, the cursor, the tab, and moves that keep whichever of the two they do
 * not change.
 */

import { useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { useEffect, useMemo } from "react";

import {
    findStop,
    investingRound,
    jumpToRound,
    type NavTab,
    nowStop,
    nowTab,
    step,
    type Stop,
    stops as buildStops,
    tabEnabled,
} from "@/components/nav-prototype/nav-model";
import {
    markRead,
    type Unread,
    useUnread,
} from "@/components/nav-prototype/unread";
import { useWorkshopPeriod, useWorkshopSession } from "@/hooks/use-workshop";
import {
    type Season,
    type TimelineRound,
    workshopTimeline,
} from "@/lib/workshop-timeline";

/** The id of the element the shell keeps above the page for variant D's bar. */
export const NAV_BAR_SLOT = "nav-prototype-bar";

export const NAV_ROUTE = "/nav-prototype/$round/$season/$tab" as const;

export interface Nav {
    rounds: TimelineRound[];
    stops: Stop[];
    cursor: Stop | undefined;
    tab: NavTab;
    now: { round: number; season: Season };
    /** During an Investment phase, the Round being invested in. */
    investing: number | null;
    unread: Unread;
    nowTab: NavTab;
    tabEnabled: (tab: NavTab) => boolean;
    go: (target: { round?: number; season?: Season; tab?: NavTab }) => void;
    stepBy: (delta: number) => void;
    canStep: (delta: number) => boolean;
    clickRound: (round: number) => void;
    goNow: () => void;
}

export interface NavPosition {
    round: number;
    season: Season;
    tab: NavTab;
}

/** The navigation prototype's own: the path is the position. */
export function useNav(): Nav | null {
    const params = useParams({ strict: false });
    const search = useSearch({ strict: false });
    const navigate = useNavigate();
    return useNavAt(
        {
            round: Number(params.round),
            season: params.season as Season,
            tab: params.tab as NavTab,
        },
        (next) => {
            // A new tab starts at its top; a new cursor keeps the scroll.
            if (next.tab !== params.tab)
                document.querySelector("main")?.scrollTo({ top: 0 });
            void navigate({
                to: NAV_ROUTE,
                params: { ...next, round: String(next.round) },
                search: search as never,
                replace: true,
            });
        },
    );
}

/** The same, with the position kept by the caller (the desk's tablet, #1575). */
export function useNavAt(
    { round, season, tab }: NavPosition,
    onMove: (next: NavPosition) => void,
): Nav | null {
    const { data: session } = useWorkshopSession();
    const checkpoint = session?.checkpoint;
    const roundCount = session?.round_count ?? 1;
    const now = checkpoint
        ? nowStop(checkpoint, roundCount)
        : { round: 1, season: "spring" as Season };
    const nowPeriod = useWorkshopPeriod(now.round, now.season);
    const nowSettled =
        checkpoint?.kind === "trading_period" &&
        nowPeriod.isSuccess &&
        !nowPeriod.isPlaceholderData;

    const rounds = useMemo(
        () =>
            session
                ? workshopTimeline(
                      session.checkpoint,
                      session.round_count,
                      session.blackouts,
                  )
                : [],
        [session],
    );
    const allStops = useMemo(
        () =>
            checkpoint
                ? buildStops(rounds, checkpoint, roundCount, nowSettled)
                : [],
        [rounds, checkpoint, roundCount, nowSettled],
    );

    const go = (target: Partial<NavPosition>) =>
        onMove({
            round: target.round ?? round,
            season: target.season ?? season,
            tab: target.tab ?? tab,
        });

    const recapReached = (r: number) =>
        rounds.find((candidate) => candidate.round === r)?.recap !== "future";
    const unread = useUnread(allStops, recapReached);
    const cursor = findStop(allStops, round, season);

    // Opening a tab clears its marker at once.
    const openKey = cursor?.landable
        ? unread.keyOf(tab, cursor.round, cursor.season)
        : null;
    useEffect(() => markRead(openKey), [openKey]);

    if (!checkpoint) return null;

    return {
        rounds,
        stops: allStops,
        cursor,
        tab,
        now,
        investing: investingRound(checkpoint),
        unread,
        nowTab: nowTab(checkpoint, nowSettled),
        tabEnabled: (t) => tabEnabled(t, cursor, recapReached),
        go,
        stepBy: (delta) => {
            const target = step(allStops, round, season, delta);
            if (target) go({ round: target.round, season: target.season });
        },
        canStep: (delta) => step(allStops, round, season, delta) !== null,
        clickRound: (r) => {
            const target = jumpToRound(allStops, r, season);
            if (target) go({ round: target.round, season: target.season });
        },
        goNow: () => go({ ...now, tab: nowTab(checkpoint, nowSettled) }),
    };
}
