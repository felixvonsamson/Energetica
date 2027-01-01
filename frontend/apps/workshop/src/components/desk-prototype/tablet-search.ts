/**
 * PROTOTYPE (#1458, #1601) — throwaway. What the search on the tablet's taskbar
 * finds: the charts, the prices of each facility type, and the lines of the
 * Finance sheet.
 */

import { isStorage } from "@energetica/facility-cards/lib/workshop-facilities";

import {
    FROZEN_ROWS,
    parentsOf,
    workbookAt,
} from "@/components/desk-prototype/finance-sheet-model";
import type { Game } from "@/components/desk-prototype/objects";
import type { AppId, TabletTarget } from "@/components/desk-prototype/tablet";

export interface Result {
    id: string;
    label: string;
    /** Where it is, under the label. */
    place: string;
    /** Other words that find it. */
    words: string;
    target: TabletTarget;
}

/** The charts, with the choices that each one opens on. */
const CHARTS: {
    label: string;
    words: string;
    card: string;
    view?: "generation" | "consumption";
    grouping?: "type" | "player";
}[] = [
    {
        label: "Your generation",
        words: "power output production electricity mw my",
        card: "player",
        view: "generation",
    },
    {
        label: "Your consumption",
        words: "power demand charging electricity mw my",
        card: "player",
        view: "consumption",
    },
    {
        label: "Your storage",
        words: "battery batteries state of charge stored energy my",
        card: "storage",
    },
    {
        label: "Market generation by type",
        words: "power output production mix facilities network",
        card: "network",
        view: "generation",
        grouping: "type",
    },
    {
        label: "Market generation by player",
        words: "power output production players network",
        card: "network",
        view: "generation",
        grouping: "player",
    },
    {
        label: "Market consumption by type",
        words: "power demand consumers network",
        card: "network",
        view: "consumption",
        grouping: "type",
    },
    {
        label: "Market price",
        words: "electricity prices over time",
        card: "price",
    },
    {
        label: "Merit order",
        words: "supply demand bids curve clearing price",
        card: "merit",
    },
];

/** Everything there is to find, in the order of the taskbar's apps. */
export function searchIndex(game: Game): Result[] {
    const stores = game.facilities.some(
        (f) => isStorage(f) && (game.fleet[f.id] ?? 0) > 0,
    );
    const charts = CHARTS.filter(
        ({ card }) => card !== "storage" || stores,
    ).map(
        ({ label, words, card, view, grouping }): Result => ({
            id: `charts-${label}`,
            label,
            place: "Charts",
            words: `${words} charts graphs`,
            target: { app: "charts", card, view, grouping },
        }),
    );
    const prices: Result[] = [
        {
            id: "prices-all",
            label: "Prices of every facility type",
            place: "Market Prices",
            words: "market all overview bids",
            target: { app: "prices", facility: null },
        },
        ...game.facilities.map(
            (facility): Result => ({
                id: `prices-${facility.id}`,
                label: `${facility.name} prices`,
                place: "Market Prices",
                words: "market bids owners competitors players",
                target: { app: "prices", facility: facility.id },
            }),
        ),
    ];
    const book = workbookAt(game.moment.id);
    // The newest Round first: it is the one a player most likely means.
    const sheets = [...book].reverse().flatMap((sheet): Result[] => {
        const place = `Finance sheet, ${sheet.name}`;
        const words = `accounts finance sheet table spreadsheet excel money ${sheet.name}`;
        const name = (label: string) => label.replace(/ ×\d+$/, "");
        return [
            {
                id: `sheet-${sheet.round}`,
                label: `${sheet.name} accounts`,
                place: "Finance sheet",
                words,
                target: { app: "sheet", round: sheet.round },
            },
            ...sheet.rows.slice(FROZEN_ROWS).map((row, i): Result => {
                const parent = parentsOf(sheet.rows, i + FROZEN_ROWS).at(-1);
                return {
                    id: `sheet-${sheet.round}-${row.id}`,
                    label:
                        parent === undefined
                            ? name(row.label)
                            : `${name(sheet.rows[parent]!.label)}: ${name(row.label)}`,
                    place,
                    // The explanation in the row's note finds it too.
                    words: `${words} ${row.id.endsWith("-sold") ? "revenue sales income" : ""} ${row.note ?? ""}`,
                    target: { app: "sheet", round: sheet.round, row: row.id },
                };
            }),
        ];
    });
    return [...charts, ...prices, ...sheets];
}

const wordsOf = (text: string) =>
    text
        .toLowerCase()
        .split(/[^\p{L}\p{N}₂]+/u)
        .filter((word) => word !== "");

/** Shown before anything is typed: one or two from each app. */
const SUGGESTED = [
    "charts-Your generation",
    "charts-Merit order",
    "prices-all",
];

/** The best few results; every word typed has to match one of theirs. */
export function search(index: readonly Result[], query: string): Result[] {
    const typed = wordsOf(query);
    if (typed.length === 0) {
        const accounts = index.find((r) => r.target.app === "sheet");
        return [
            ...index.filter((r) => SUGGESTED.includes(r.id)),
            ...(accounts ? [accounts] : []),
        ];
    }
    const scored = index.flatMap((result, order) => {
        const label = wordsOf(result.label);
        const words = wordsOf(result.words);
        let score = 0;
        for (const word of typed) {
            const singular = word.length > 3 ? word.replace(/s$/, "") : word;
            const starts = (other: string) => other.startsWith(singular);
            if (label.includes(word)) score += 5;
            else if (label.some(starts)) score += 4;
            else if (words.some(starts)) score += 1;
            else return [];
        }
        // A short name that matches is a closer match than a long one.
        return [{ result, order, score: score - label.length * 0.2 }];
    });
    scored.sort((a, b) => b.score - a.score || a.order - b.order);
    // The same line in an older Round only shows when that Round is typed.
    const seen = new Set<string>();
    const best = scored.filter(({ result: { target, label } }) => {
        if (target.app !== "sheet" || /\d/.test(query)) return true;
        const key = target.row ?? "sheet";
        if (seen.has(`${key}|${label}`)) return false;
        seen.add(`${key}|${label}`);
        return true;
    });
    return best.slice(0, 7).map(({ result }) => result);
}

export const APP_NAMES: Record<AppId, string> = {
    charts: "Charts",
    prices: "Market Prices",
    sheet: "Finance sheet",
};
