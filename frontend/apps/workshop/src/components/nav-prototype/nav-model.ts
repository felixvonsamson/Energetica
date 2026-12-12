/**
 * PROTOTYPE (#1458, #1425, #1456) — throwaway. The navigation model the
 * prototype variants share: a cursor on seasons only (the "when") and a tab
 * (the "what").
 *
 * - The slider's stops are seasons, every Round's four, in order.
 * - A stop is landable if the session has reached it.
 * - Iteration 3: during an Investment phase "now" is not a season stop. It is an
 *   Investment marker in the gap before the Round's spring, and the cursor
 *   stays on the last settled season (the previous Round's winter), so the tabs
 *   keep showing real data while the player invests. In Round 1 there is no
 *   settled season yet, so the cursor falls back to Round 1's spring.
 * - Round-level tabs (Investments, Balance sheet, Report) show the cursor's
 *   Round.
 */

import {
    type Checkpoint,
    SEASONS,
    type Season,
    type TimelineRound,
} from "@/lib/workshop-timeline";

export const NAV_TABS = [
    { id: "investments", label: "Investments", level: "round" },
    { id: "market-prices", label: "Market Prices", level: "season" },
    { id: "graphs", label: "Graphs", level: "season" },
    { id: "balance-sheet", label: "Balance sheet", level: "round" },
    { id: "report", label: "Report", level: "round" },
] as const;

export type NavTab = (typeof NAV_TABS)[number]["id"];

export function isNavTab(value: string): value is NavTab {
    return NAV_TABS.some((tab) => tab.id === value);
}

export interface Stop {
    round: number;
    season: Season;
    /** The session has reached it, or it is where "now" sits. */
    landable: boolean;
    /** The session has reached it as a Trading period. */
    reached: boolean;
    /** The season's results exist. */
    settled: boolean;
    /** Where the session is now. */
    now: boolean;
    blackout: boolean;
}

/** The Round being invested in, during an Investment phase. */
export function investingRound(checkpoint: Checkpoint): number | null {
    if (checkpoint.kind === "investment") return checkpoint.round;
    if (checkpoint.kind === "not_started") return 1;
    return null;
}

/**
 * Where the cursor goes for "now". During an Investment phase this is the last
 * settled season, not a "now" stop.
 */
export function nowStop(
    checkpoint: Checkpoint,
    roundCount: number,
): { round: number; season: Season } {
    switch (checkpoint.kind) {
        case "not_started":
            return { round: 1, season: "spring" };
        case "investment":
            return checkpoint.round > 1
                ? { round: checkpoint.round - 1, season: "winter" }
                : { round: 1, season: "spring" };
        case "trading_period":
            return { round: checkpoint.round, season: checkpoint.season };
        case "recap":
            return { round: checkpoint.round, season: "winter" };
        case "finished":
            return { round: roundCount, season: "winter" };
    }
}

export function stops(
    rounds: TimelineRound[],
    checkpoint: Checkpoint,
    roundCount: number,
    nowSettled: boolean,
): Stop[] {
    const now = nowStop(checkpoint, roundCount);
    const investing = investingRound(checkpoint) !== null;
    return rounds.flatMap((round) =>
        round.seasons.map(({ season, status, blackout }) => {
            const isNow = round.round === now.round && season === now.season;
            return {
                round: round.round,
                season,
                landable: status !== "future" || isNow,
                reached: status !== "future",
                settled: status === "past" || (isNow && nowSettled),
                // While investing, "now" is the Investment marker, not a stop.
                now: isNow && !investing,
                blackout,
            };
        }),
    );
}

export function findStop(all: Stop[], round: number, season: Season) {
    return all.find((stop) => stop.round === round && stop.season === season);
}

/** The landable stop `delta` steps from (round, season), if any. */
export function step(
    all: Stop[],
    round: number,
    season: Season,
    delta: number,
): Stop | null {
    const index = all.findIndex(
        (stop) => stop.round === round && stop.season === season,
    );
    const target = all[index + delta];
    return target?.landable ? target : null;
}

/**
 * Clicking a Round's label: same season in that Round, or the latest season
 * reached in it if that one has not happened yet.
 */
export function jumpToRound(
    all: Stop[],
    round: number,
    season: Season,
): Stop | null {
    const same = findStop(all, round, season);
    if (same?.landable) return same;
    const reached = all.filter((stop) => stop.round === round && stop.landable);
    return reached.at(-1) ?? null;
}

export function tabEnabled(
    tab: NavTab,
    stop: Stop | undefined,
    recapReached: (round: number) => boolean,
): boolean {
    if (!stop) return false;
    switch (tab) {
        case "investments":
        case "balance-sheet":
            return true;
        case "market-prices":
            // During an Investment phase the Round's spring has no prices yet.
            return stop.reached;
        case "graphs":
            return stop.settled;
        case "report":
            return recapReached(stop.round);
    }
}

/** The tab "now" opens on, as the phase redirects would pick it. */
export function nowTab(checkpoint: Checkpoint, nowSettled: boolean): NavTab {
    switch (checkpoint.kind) {
        case "investment":
            // The previous Round just ended: its report is the fresh thing.
            return checkpoint.round > 1 ? "report" : "investments";
        case "not_started":
            return "investments";
        case "trading_period":
            return nowSettled ? "graphs" : "market-prices";
        case "recap":
        case "finished":
            return "report";
    }
}

export const ROUND_SEASONS = SEASONS;
