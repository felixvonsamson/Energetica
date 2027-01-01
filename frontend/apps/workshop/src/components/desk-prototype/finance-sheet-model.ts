/**
 * PROTOTYPE (#1458, #1601) — throwaway. The Finance sheet's workbook: one
 * worksheet per Round, with every line of the Accounts by season. The cells
 * hold formulas, so a player can see how each figure is worked out. The figures
 * are the Accounts' own, so the two always agree.
 *
 * Nothing evaluates the formulas: each cell carries its value next to them.
 */

import {
    accountsAt,
    type RoundAccounts,
    TERMS,
    termOf,
} from "@/components/desk-prototype/accounts";
import type { MomentId } from "@/components/desk-prototype/model";
import {
    balanceSheetRows,
    type Row,
    type RowUnit,
} from "@/lib/workshop-balance-sheet";
import { SEASON_LABELS } from "@/lib/workshop-timeline";

export type CellFormat = "text" | "amount" | "volume" | "rate" | "percent";
export interface Cell {
    value: number | string;
    /** Set where the value is worked out from other cells. */
    formula?: string;
    format: CellFormat;
    /** Written after the number: "MWh", or "/MWh" for a price. */
    unit?: string;
}
export interface SheetRow {
    id: string;
    label: string;
    level: 0 | 1 | 2;
    tone: "header" | "line" | "subtotal" | "total";
    /** The explanation in the note on the row's label. */
    note?: string;
    /** By column; a missing one is an empty cell. */
    cells: (Cell | undefined)[];
}
export interface Worksheet {
    round: number;
    name: string;
    rows: SheetRow[];
    /** The last season with figures, 0 to 3, or null. */
    lastSettled: number | null;
    closed: boolean;
}

/** Rows and columns that stay in view while the sheet scrolls. */
export const FROZEN_ROWS = 2;
/**
 * The columns after the labels come in threes: a volume, a price and an amount
 * for each season, then for the Round.
 */
export const GROUPS = 5;
export const ROUND_GROUP = GROUPS - 1;
export const amountCol = (group: number) => 3 * group + 3;
export const groupOf = (col: number) => Math.floor((col - 1) / 3);
export const COLS = 1 + 3 * GROUPS;

export const letter = (col: number) => String.fromCharCode(65 + col);
/** The A1 name of a cell, both counted from 0. */
export const refOf = (row: number, col: number) => `${letter(col)}${row + 1}`;

/** What each kind of line counts, as short as it can be next to a number. */
const UNITS: Record<RowUnit, { volume: string; price?: string }> = {
    energy: { volume: "MWh", price: "/MWh" },
    fuel: { volume: "t", price: "/t" },
    co2: { volume: "t CO₂", price: "/t" },
    tax: { volume: "coins" },
};

const amount = (value: number, formula?: string): Cell => ({
    value,
    formula,
    format: "amount",
});
const text = (value: string): Cell => ({ value, format: "text" });

/** The rows directly under `parent`, by index. */
export function childrenOf(
    rows: readonly { level: number }[],
    parent: number,
): number[] {
    const level = rows[parent]!.level;
    const children: number[] = [];
    for (let i = parent + 1; i < rows.length && rows[i]!.level > level; i++)
        if (rows[i]!.level === level + 1) children.push(i);
    return children;
}

/** "=SUM(D4:D7)" for neighbours, "=D4+D9" otherwise. */
function sumOf(rows: number[], col: number): string {
    const first = rows[0]!;
    const last = rows.at(-1)!;
    return rows.length > 2 && last - first === rows.length - 1
        ? `=SUM(${refOf(first, col)}:${refOf(last, col)})`
        : `=${rows.map((row) => refOf(row, col)).join("+")}`;
}

const isCashRow = (id: string) => id === "cash-start" || id === "cash-end";

/** The accounts' own rows, between the cash at the start and at the end. */
function linesOf(accounts: RoundAccounts): Row[] {
    const cash = (id: string, label: string, value: number): Row => ({
        id,
        label,
        level: 0,
        kind: "total",
        cell: () => ({ amount: null }),
        roundAmount: value,
    });
    const rows = balanceSheetRows(accounts.sheet, true).filter(
        (row) => !row.id.startsWith("financing"),
    );
    const financing = accounts.financingLines;
    return [
        cash(
            "cash-start",
            "Cash at the start of the Round",
            accounts.cashAtStart,
        ),
        ...rows,
        {
            id: "financing",
            label: "Financing",
            level: 0,
            kind: "line",
            cell: () => ({ amount: null }),
            roundAmount: accounts.sheet.financing_total,
        },
        // A repayment is split into the loan and its interest, as in the
        // Accounts.
        ...financing.map(
            (line): Row => ({
                id: `financing-${line.term}`,
                label: line.label,
                level: 1,
                kind: "line",
                cell: () => ({ amount: null }),
                roundAmount: line.value,
            }),
        ),
        cash(
            "cash-end",
            accounts.closed ? "Cash at the end of the Round" : "Cash now",
            accounts.cashAtEnd,
        ),
    ];
}

function noteOf(row: Row, accounts: RoundAccounts): string | undefined {
    if (row.id === "cash-start") return TERMS.start;
    if (row.id === "cash-end") return accounts.closed ? TERMS.end : TERMS.now;
    if (row.id === "investments") return TERMS.investing;
    if (row.id === "net") return TERMS.fcf;
    if (row.id === "financing") return TERMS.financing;
    const line = accounts.financingLines.find(
        (l) => row.id === `financing-${l.term}`,
    );
    const term = line?.term ?? termOf(row);
    return term && TERMS[term];
}

function worksheet(
    accounts: RoundAccounts,
    before: Worksheet | undefined,
): Worksheet {
    const { sheet } = accounts;
    const lines = linesOf(accounts);
    const at = (id: string) =>
        FROZEN_ROWS + lines.findIndex((line) => line.id === id);
    const operating = at("operating");
    const round = amountCol(ROUND_GROUP);

    const rows: SheetRow[] = [
        {
            id: "title",
            label: `Round ${sheet.round} accounts`,
            level: 0,
            tone: "header",
            cells: [text(`Round ${sheet.round} accounts`)],
        },
        {
            id: "heads",
            label: "",
            level: 0,
            tone: "header",
            cells: [],
        },
    ];
    for (let group = 0; group < GROUPS; group++) {
        const col = amountCol(group);
        rows[0]!.cells[col] = text(
            group === ROUND_GROUP
                ? accounts.closed
                    ? `Round ${sheet.round}`
                    : "So far"
                : SEASON_LABELS[sheet.seasons[group]!.season],
        );
        rows[1]!.cells[col - 2] = text("Volume");
        rows[1]!.cells[col - 1] = text("Price");
        rows[1]!.cells[col] = text("Amount");
    }

    lines.forEach((line, index) => {
        const row = FROZEN_ROWS + index;
        const children = childrenOf(lines, index).map((i) => FROZEN_ROWS + i);
        const cells: SheetRow["cells"] = [text(line.label)];
        const unit = line.unit && UNITS[line.unit];

        /** An amount worked out from other rows of the same column. */
        const fromRows = (col: number): string | undefined => {
            if (children.length > 0) return sumOf(children, col);
            if (line.id !== "operating") return undefined;
            const above = lines.flatMap((other, i) =>
                i < index && other.level === 0 && !isCashRow(other.id)
                    ? [FROZEN_ROWS + i]
                    : [],
            );
            return sumOf(above, col);
        };

        if (line.roundAmount === undefined) {
            sheet.seasons.forEach((season, group) => {
                if (!season.sheet) return;
                const col = amountCol(group);
                const cell = line.cell(season.sheet);
                if (cell.amount === null) return;
                let formula = fromRows(col);
                if (cell.volume !== undefined) {
                    cells[col - 2] = {
                        value: cell.volume,
                        format: "volume",
                        unit: unit?.volume,
                    };
                    if (cell.rate !== undefined) {
                        const percent = line.unit === "tax";
                        cells[col - 1] = {
                            value: percent ? cell.rate / 100 : cell.rate,
                            format: percent ? "percent" : "rate",
                            unit: unit?.price,
                        };
                        formula ??= `=${cell.amount < 0 ? "-" : ""}${refOf(row, col - 2)}*${refOf(row, col - 1)}`;
                    }
                }
                cells[col] = amount(cell.amount, formula);
            });
            if (sheet.total) {
                const total = line.cell(sheet.total);
                const across = (offset: number) =>
                    `=${[0, 1, 2, 3].map((g) => refOf(row, amountCol(g) + offset)).join("+")}`;
                if (total.volume !== undefined) {
                    cells[round - 2] = {
                        value: total.volume,
                        formula: across(-2),
                        format: "volume",
                        unit: unit?.volume,
                    };
                    if (total.rate !== undefined && total.volume > 0) {
                        const percent = line.unit === "tax";
                        cells[round - 1] = {
                            value: percent ? total.rate / 100 : total.rate,
                            formula: `=ABS(${refOf(row, round)})/${refOf(row, round - 2)}`,
                            format: percent ? "percent" : "rate",
                            unit: unit?.price,
                        };
                    }
                }
                if (total.amount !== null)
                    cells[round] = amount(total.amount, across(0));
            }
        } else {
            let formula = fromRows(round);
            const bought = sheet.investments.find(
                (i) => line.id === `investment-${i.facility}`,
            );
            if (bought)
                formula = `=-${bought.count}*${bought.cost / bought.count}`;
            else if (line.id === "blackout-cost")
                formula = `=-${sheet.blackout_cost_share}*${refOf(operating, round)}`;
            else if (line.id === "net")
                formula = sumOf(
                    [
                        "operating",
                        "carbon-tax",
                        "blackout-cost",
                        "investments",
                    ].flatMap((id) =>
                        lines.some((l) => l.id === id) ? [at(id)] : [],
                    ),
                    round,
                );
            else if (line.id === "cash-start" && before)
                formula = `='${before.name}'!${refOf(before.rows.length - 1, round)}`;
            else if (line.id === "cash-end")
                formula = sumOf(
                    [at("cash-start"), at("net"), at("financing")],
                    round,
                );
            cells[round] = amount(line.roundAmount, formula);
        }

        rows.push({
            id: line.id,
            label: line.label,
            level: line.level,
            tone:
                line.kind === "total"
                    ? "total"
                    : line.kind === "subtotal"
                      ? "subtotal"
                      : "line",
            note: noteOf(line, accounts),
            cells,
        });
    });

    const settled = sheet.seasons.filter((s) => s.sheet).length;
    return {
        round: sheet.round,
        name: `Round ${sheet.round}`,
        rows,
        lastSettled: settled > 0 ? settled - 1 : null,
        closed: accounts.closed,
    };
}

/** Every Round reached so far, oldest first. */
export function workbookAt(moment: MomentId): Worksheet[] {
    const sheets: Worksheet[] = [];
    for (const accounts of accountsAt(moment))
        sheets.push(worksheet(accounts, sheets.at(-1)));
    return sheets;
}

/** The rows `row` is folded under, by index. */
export function parentsOf(rows: readonly SheetRow[], row: number): number[] {
    const parents: number[] = [];
    let { level } = rows[row]!;
    for (let i = row - 1; i >= 0 && level > 0; i--)
        if (rows[i]!.level < level) {
            parents.push(i);
            level = rows[i]!.level;
        }
    return parents;
}

export interface Range {
    top: number;
    left: number;
    bottom: number;
    right: number;
}

/** A formula cut into plain text and the cells it points at on this sheet. */
export function formulaParts(
    formula: string,
): { text: string; start: number; range: Range | null }[] {
    let end = 0;
    return formula
        .split(/('[^']+'![A-Z]+\d+|[A-Z]+\d+(?::[A-Z]+\d+)?)/)
        .filter((part) => part !== "")
        .map((part) => {
            const start = end;
            end += part.length;
            const found = /^([A-Z])(\d+)(?::([A-Z])(\d+))?$/.exec(part);
            if (!found) return { text: part, start, range: null };
            const col = (name: string) => name.charCodeAt(0) - 65;
            const top = Number(found[2]) - 1;
            const left = col(found[1]!);
            return {
                text: part,
                start,
                range: {
                    top,
                    left,
                    bottom: found[4] ? Number(found[4]) - 1 : top,
                    right: found[3] ? col(found[3]) : left,
                },
            };
        });
}

/** How many decimals a number is shown with. */
export function decimalsOf(cell: Cell): number {
    const size = Math.abs(Number(cell.value));
    switch (cell.format) {
        case "percent":
            return 1;
        case "rate":
            return size >= 1000 ? 0 : 2;
        case "volume":
            // Fuel can be a few kilograms.
            return size > 0 && size < 10 ? 2 : 0;
        default:
            return 0;
    }
}

/* ------------------------------------------------------------- the colours */

export const GREEN = "#1e7145";
/** The headings of the volumes and prices, apart from those of the amounts. */
const LIGHT_GREEN = "#3b8a5f";
/** By level: the deeper a line is in the outline, the darker its grey. */
const DEPTH = ["#ffffff", "#f4f4f4", "#e8e8e8"] as const;

/** A cell's background, on the tablet and in the downloaded file. */
export function fillOf(sheet: Worksheet, row: number, col: number): string {
    const { tone, level } = sheet.rows[row]!;
    if (tone === "total") return "#b7d7a2";
    if (tone === "subtotal") return "#d8ebcd";
    if (tone === "line") return DEPTH[level];
    // The season's name stands over all three of its columns.
    return col === 0 || row === 0 || col === amountCol(groupOf(col))
        ? GREEN
        : LIGHT_GREEN;
}

/** Whether a row adds up the rows under it. */
export const isGroup = (sheet: Worksheet, row: number) =>
    childrenOf(sheet.rows, row).length > 0;
