/**
 * PROTOTYPE (#1458, iteration 3) — throwaway. Unread markers, faked on the
 * client and kept in memory (a reload resets them). The real thing stores read
 * state on the server, per player.
 *
 * The rules, from the decision on #1425:
 *
 * - A settled season's Graphs tab is unread until opened.
 * - A Round's Balance sheet is unread whenever a new season of it settles, until
 *   opened. Opening it clears it for the whole Round.
 * - A Round's Report is unread once its winter settles, until opened.
 * - Market Prices never gets a marker.
 * - A season's stop shows a marker if any of its tabs is unread: its Graphs, and
 *   for the Round's latest settled season, the Balance sheet; for winter, the
 *   Report.
 *
 * To make the demo look like a returning player rather than a new browser,
 * everything that exists on first load is read except what the latest
 * settlement produced.
 */

import { useSyncExternalStore } from "react";

import type { NavTab, Stop } from "@/components/nav-prototype/nav-model";
import { SEASONS, type Season } from "@/lib/workshop-timeline";

let read: Set<string> | null = null;
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

function emit() {
    for (const listener of listeners) listener();
}

let version = 0;
function getVersion() {
    return version;
}

export function markRead(key: string | null) {
    if (!key || !read || read.has(key)) return;
    read = new Set(read).add(key);
    version++;
    emit();
}

function latestSettled(stops: Stop[], round: number): Season | null {
    const settled = stops.filter((s) => s.round === round && s.settled);
    return settled.at(-1)?.season ?? null;
}

/** The read-state key of `tab` at (round, season), or null if it has none. */
export function unreadKey(
    stops: Stop[],
    tab: NavTab,
    round: number,
    season: Season,
    recapReached: (round: number) => boolean,
): string | null {
    switch (tab) {
        case "graphs": {
            const stop = stops.find(
                (s) => s.round === round && s.season === season,
            );
            return stop?.settled ? `graphs:${round}:${season}` : null;
        }
        case "balance-sheet": {
            const latest = latestSettled(stops, round);
            return latest ? `balance-sheet:${round}:${latest}` : null;
        }
        case "report":
            return recapReached(round) ? `report:${round}` : null;
        case "market-prices":
        case "investments":
            return null;
    }
}

function allKeys(stops: Stop[], recapReached: (round: number) => boolean) {
    const keys: string[] = [];
    for (const stop of stops) {
        for (const tab of ["graphs", "balance-sheet", "report"] as const) {
            const key = unreadKey(
                stops,
                tab,
                stop.round,
                stop.season,
                recapReached,
            );
            if (key && !keys.includes(key)) keys.push(key);
        }
    }
    return keys;
}

/**
 * On first load, mark everything read except what the latest settled season
 * produced: its Graphs, its Round's Balance sheet, and the Report if it is a
 * winter.
 */
function seed(stops: Stop[], recapReached: (round: number) => boolean) {
    const latest = stops.filter((s) => s.settled).at(-1);
    const fresh = latest
        ? [
              `graphs:${latest.round}:${latest.season}`,
              `balance-sheet:${latest.round}:${latest.season}`,
              latest.season === SEASONS.at(-1) ? `report:${latest.round}` : "",
          ]
        : [];
    read = new Set(
        allKeys(stops, recapReached).filter((key) => !fresh.includes(key)),
    );
}

export interface Unread {
    tab: (tab: NavTab, round: number, season: Season) => boolean;
    stop: (stop: Stop) => boolean;
    keyOf: (tab: NavTab, round: number, season: Season) => string | null;
}

export function useUnread(
    stops: Stop[],
    recapReached: (round: number) => boolean,
): Unread {
    useSyncExternalStore(subscribe, getVersion);
    if (!read && stops.some((s) => s.settled)) seed(stops, recapReached);

    const keyOf = (tab: NavTab, round: number, season: Season) =>
        unreadKey(stops, tab, round, season, recapReached);
    const isUnread = (key: string | null) => !!key && !!read && !read.has(key);
    const tab = (t: NavTab, round: number, season: Season) =>
        isUnread(keyOf(t, round, season));

    return {
        tab,
        keyOf,
        stop: (stop) => {
            if (tab("graphs", stop.round, stop.season)) return true;
            if (
                latestSettled(stops, stop.round) === stop.season &&
                tab("balance-sheet", stop.round, stop.season)
            )
                return true;
            return (
                stop.season === SEASONS.at(-1) &&
                tab("report", stop.round, stop.season)
            );
        },
    };
}
