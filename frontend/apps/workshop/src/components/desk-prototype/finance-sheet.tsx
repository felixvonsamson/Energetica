/**
 * PROTOTYPE (#1458, #1601) — throwaway. The tablet's Finance sheet app: the
 * accounts as a workbook that looks and behaves like a desktop spreadsheet. It
 * has the detail behind the Accounts on the desk, line by line and season by
 * season, with the formula behind each figure.
 *
 * It is read-only, and every control on the ribbon works. The sheet is drawn as
 * four panes, so the labels and the headings stay in view while it scrolls.
 */

import { cn } from "@energetica/ui/lib/utils";
import {
    Copy,
    Download,
    Grid3x3,
    ListTree,
    Minus,
    Plus,
    SquareFunction,
    TableProperties,
    Workflow,
} from "lucide-react";
import {
    type KeyboardEvent,
    memo,
    type PointerEvent,
    type ReactNode,
    useEffect,
    useMemo,
    useRef,
    useState,
} from "react";

import { downloadWorkbook } from "@/components/desk-prototype/finance-sheet-export";
import {
    amountCol,
    type Cell,
    childrenOf,
    COLS,
    decimalsOf,
    fillOf,
    formulaParts,
    FROZEN_ROWS,
    GREEN,
    groupOf,
    GROUPS,
    isGroup,
    letter,
    parentsOf,
    type Range,
    refOf,
    ROUND_GROUP,
    type SheetRow,
    workbookAt,
    type Worksheet,
} from "@/components/desk-prototype/finance-sheet-model";
import type { MomentId } from "@/components/desk-prototype/model";

/** A cell the tablet's search sends the player to. */
export interface SheetTarget {
    round: number;
    row?: string;
}

const ROW_H = 20;
const HEAD_W = 26;
const GUTTER_W = 28;
/** The fold buttons, the column letters, the frozen rows and their border. */
const HEAD_H = 14 + ROW_H + FROZEN_ROWS * ROW_H + 1;
/** Empty rows and columns around the figures, as in any spreadsheet. */
const SPARE_ROWS = 14;
const SPARE_COLS = 5;
const ALL_COLS = COLS + SPARE_COLS;
/** The colours of the cells a formula points at. */
const REF_COLOURS = ["#2f6fde", "#c0392b", "#8e44ad", "#1e8449", "#d35400"];
const FONT = "font-[Calibri,Carlito,'Segoe_UI',system-ui,sans-serif]";

const colWidth = (col: number, formulas: boolean) => {
    if (col === 0) return 214;
    if (col >= COLS) return 72;
    const wide = formulas ? 40 : 0;
    return ((col - 1) % 3 === 2 ? 82 : 96) + wide;
};

/* ------------------------------------------------------------- formatting */

function group(digits: string) {
    return digits.replace(/\B(?=(\d{3})+(?!\d))/g, "'");
}
function fixed(value: number, decimals: number) {
    const [whole, rest] = Math.abs(value).toFixed(decimals).split(".");
    const zero = Number(Math.abs(value).toFixed(decimals)) === 0;
    return `${value < 0 && !zero ? "-" : ""}${group(whole!)}${rest ? `.${rest}` : ""}`;
}
function shownValue(cell: Cell, thousands: boolean): string {
    if (typeof cell.value === "string") return cell.value;
    switch (cell.format) {
        case "amount": {
            const value = thousands ? cell.value / 1000 : cell.value;
            return Math.round(value) === 0 ? "-" : fixed(value, 0);
        }
        case "percent":
            return `${fixed(cell.value * 100, decimalsOf(cell))}%`;
        default:
            return `${fixed(cell.value, decimalsOf(cell))}${cell.unit ? ` ${cell.unit}` : ""}`;
    }
}
/** What the formula bar shows: the formula, or the plain number behind it. */
const sourceOf = (cell: Cell | undefined) =>
    cell === undefined
        ? ""
        : (cell.formula ??
          (typeof cell.value === "number"
              ? String(Number(cell.value.toFixed(4)))
              : cell.value));

/* ---------------------------------------------------------------- the app */

/** The selection, from the cell it began on to the cell it reaches. */
interface Selection {
    row: number;
    col: number;
    toRow: number;
    toCol: number;
}
const at = (row: number, col: number): Selection => ({
    row,
    col,
    toRow: row,
    toCol: col,
});
const rangeOf = (s: Selection): Range => ({
    top: Math.min(s.row, s.toRow),
    left: Math.min(s.col, s.toCol),
    bottom: Math.max(s.row, s.toRow),
    right: Math.max(s.col, s.toCol),
});

interface Look {
    thousands: boolean;
    formulas: boolean;
    red: boolean;
    gridlines: boolean;
}
type RibbonTab = "Home" | "Formulas" | "Data" | "View";
const RIBBON: readonly RibbonTab[] = ["Home", "Formulas", "Data", "View"];
const ZOOMS = [0.8, 0.9, 1, 1.1, 1.25, 1.5];

/** The lines a facility's O&M splits into start folded away. */
const foldedAt = (rows: readonly SheetRow[], level: number) =>
    new Set(
        rows.flatMap((row, i) =>
            row.level >= level && childrenOf(rows, i).length > 0
                ? [row.id]
                : [],
        ),
    );

export function FinanceSheet({
    moment,
    target,
    targetKey,
}: {
    moment: MomentId;
    target: SheetTarget | null;
    /** Changes with every search, even for the same cell. */
    targetKey: number;
}) {
    const book = useMemo(() => workbookAt(moment), [moment]);
    const [picked, setPicked] = useState<number | null>(null);
    // It opens on the newest Round with figures: while the player invests, that
    // is the last one.
    const sheet =
        book.find((s) => s.round === picked) ??
        book.findLast((s) => s.lastSettled !== null) ??
        book.at(-1);

    const [selection, setSelection] = useState(at(FROZEN_ROWS, 0));
    const [folded, setFolded] = useState<ReadonlySet<string>>(() =>
        foldedAt(sheet?.rows ?? [], 1),
    );
    /** Which columns show volumes and prices, by Round, once changed. */
    const [opened, setOpened] = useState<
        Partial<Record<number, readonly number[]>>
    >({});
    const [tab, setTab] = useState<RibbonTab>("Home");
    const [look, setLook] = useState<Look>({
        thousands: false,
        formulas: false,
        red: true,
        gridlines: true,
    });
    const [precedents, setPrecedents] = useState(true);
    const [zoom, setZoom] = useState(1);

    const [seenMoment, setSeenMoment] = useState(moment);
    if (seenMoment !== moment) {
        setSeenMoment(moment);
        setPicked(null);
        setSelection(at(FROZEN_ROWS, 0));
    }
    // A search result: its sheet, unfolded down to its row.
    const [seenTarget, setSeenTarget] = useState(-1);
    if (seenTarget !== targetKey) {
        setSeenTarget(targetKey);
        const found = target && book.find((s) => s.round === target.round);
        if (found) {
            const row = found.rows.findIndex((r) => r.id === target.row);
            setPicked(found.round);
            setSelection(
                row < 0
                    ? at(FROZEN_ROWS, 0)
                    : { row, col: 0, toRow: row, toCol: COLS - 1 },
            );
            if (row >= 0) {
                const parents = parentsOf(found.rows, row).map(
                    (i) => found.rows[i]!.id,
                );
                setFolded(
                    new Set([...folded].filter((id) => !parents.includes(id))),
                );
            }
        }
    }

    if (!sheet) return null;

    // One season's volumes and prices fit next to every amount.
    const openGroups = opened[sheet.round] ?? [
        sheet.closed ? ROUND_GROUP : (sheet.lastSettled ?? ROUND_GROUP),
    ];
    const setOpenGroups = (groups: readonly number[]) =>
        setOpened({ ...opened, [sheet.round]: groups });

    const active = sheet.rows[selection.row]?.cells[selection.col];
    const range = rangeOf(selection);
    const toggle = (key: keyof Look) =>
        setLook((before) => ({ ...before, [key]: !before[key] }));

    const ribbon: Record<RibbonTab, ReactNode> = {
        Home: (
            <>
                <Tool
                    icon={<Copy className="size-4" />}
                    label="Copy"
                    title="Copy the selected cells (Ctrl+C)"
                    onClick={() => copyCells(sheet, range)}
                />
                <Tool
                    icon={<Download className="size-4" />}
                    label="Download"
                    title="Download every Round as an Excel file"
                    onClick={() => downloadWorkbook(book)}
                />
                <Separator />
                <Tool
                    label="Coins"
                    title="Show amounts in coins"
                    on={!look.thousands}
                    onClick={() => setLook({ ...look, thousands: false })}
                />
                <Tool
                    label="Thousands"
                    title="Show amounts in thousands of coins"
                    on={look.thousands}
                    onClick={() => setLook({ ...look, thousands: true })}
                />
                <Separator />
                <Tool
                    icon={
                        <span className="text-[13px] font-bold text-[#c00000]">
                            -1
                        </span>
                    }
                    label="Negatives in red"
                    on={look.red}
                    onClick={() => toggle("red")}
                />
            </>
        ),
        Formulas: (
            <>
                <Tool
                    icon={<SquareFunction className="size-4" />}
                    label="Show formulas"
                    title="Show each cell's formula instead of its value"
                    on={look.formulas}
                    onClick={() => toggle("formulas")}
                />
                <Tool
                    icon={<Workflow className="size-4" />}
                    label="Trace precedents"
                    title="Outline the cells that the selected formula uses"
                    on={precedents}
                    onClick={() => setPrecedents(!precedents)}
                />
            </>
        ),
        Data: (
            <>
                <Tool
                    icon={<ListTree className="size-4" />}
                    label="Hide detail"
                    title="Show one row for each facility type"
                    onClick={() => setFolded(foldedAt(sheet.rows, 0))}
                />
                <Tool
                    icon={<ListTree className="size-4" />}
                    label="Show detail"
                    title="Show every row"
                    onClick={() => setFolded(new Set())}
                />
                <Separator />
                <Tool
                    icon={<TableProperties className="size-4" />}
                    label="Volumes and prices"
                    title="Show the volume and price behind every amount"
                    on={openGroups.length === GROUPS}
                    onClick={() =>
                        setOpenGroups(
                            openGroups.length === GROUPS ? [] : [0, 1, 2, 3, 4],
                        )
                    }
                />
            </>
        ),
        View: (
            <>
                <Tool
                    icon={<Grid3x3 className="size-4" />}
                    label="Gridlines"
                    on={look.gridlines}
                    onClick={() => toggle("gridlines")}
                />
                <Separator />
                <Tool
                    label="100%"
                    title="Zoom to 100%"
                    on={zoom === 1}
                    onClick={() => setZoom(1)}
                />
            </>
        ),
    };

    return (
        <div
            className={cn(
                "flex h-full flex-col overflow-hidden bg-[#f3f3f3] text-[13px] leading-none text-[#242424]",
                FONT,
            )}
        >
            <div
                className="flex h-8 shrink-0 items-stretch gap-1 pr-3 text-white"
                style={{ background: GREEN }}
            >
                <span className="flex w-10 items-center justify-center">
                    <TableProperties className="size-4" />
                </span>
                <div role="tablist" aria-label="Ribbon" className="flex">
                    {RIBBON.map((name) => (
                        <button
                            key={name}
                            type="button"
                            role="tab"
                            aria-selected={tab === name}
                            onClick={() => setTab(name)}
                            className={cn(
                                "mt-1 cursor-pointer rounded-t-md px-3 outline-none focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-inset",
                                tab === name
                                    ? "bg-[#f3f3f3] font-semibold text-[#1e7145]"
                                    : "hover:bg-white/15",
                            )}
                        >
                            {name}
                        </button>
                    ))}
                </div>
                <span className="ml-auto flex min-w-0 items-center text-[12px]">
                    Accounts.xlsx - Read-only
                </span>
            </div>
            <div className="flex h-9 shrink-0 items-center gap-1 overflow-hidden border-b border-[#d4d4d4] px-2">
                {ribbon[tab]}
            </div>

            <div className="flex h-[26px] shrink-0 items-stretch border-b border-[#d4d4d4] bg-white">
                <span className="flex w-16 shrink-0 items-center border-r border-[#d4d4d4] px-2 tabular-nums">
                    {refOf(selection.row, selection.col)}
                </span>
                <span className="flex w-8 shrink-0 items-center justify-center font-serif text-[14px] text-[#666] italic">
                    fx
                </span>
                <span
                    aria-live="polite"
                    className="flex min-w-0 flex-1 items-center truncate px-1 text-[14px] whitespace-pre"
                >
                    <Source cell={active} coloured={precedents} />
                </span>
            </div>

            <Sheet
                key={sheet.round}
                sheet={sheet}
                selection={selection}
                select={setSelection}
                folded={folded}
                fold={(id) => {
                    const next = new Set(folded);
                    if (!next.delete(id)) next.add(id);
                    setFolded(next);
                }}
                openGroups={openGroups}
                toggleGroup={(g) =>
                    setOpenGroups(
                        openGroups.includes(g)
                            ? openGroups.filter((other) => other !== g)
                            : [...openGroups, g],
                    )
                }
                look={look}
                precedents={
                    precedents && active?.formula ? active.formula : null
                }
                zoom={zoom}
            />

            <div
                role="tablist"
                aria-label="Rounds"
                className="flex h-[26px] shrink-0 items-stretch border-t border-[#d4d4d4] pl-9"
            >
                {book.map((s) => {
                    const on = s.round === sheet.round;
                    return (
                        <button
                            key={s.round}
                            type="button"
                            role="tab"
                            aria-selected={on}
                            onClick={() => {
                                setPicked(s.round);
                                setSelection(at(FROZEN_ROWS, 0));
                            }}
                            className={cn(
                                "cursor-pointer border-r border-[#d4d4d4] px-4 outline-none focus-visible:ring-2 focus-visible:ring-[#1e7145] focus-visible:ring-inset",
                                on
                                    ? "bg-white font-bold text-[#1e7145] shadow-[inset_0_-3px_0_#1e7145]"
                                    : "hover:bg-[#e4e4e4]",
                            )}
                        >
                            {s.name}
                        </button>
                    );
                })}
            </div>
            <StatusBar
                cells={numbersIn(sheet, range, folded, openGroups)}
                look={look}
                zoom={zoom}
                setZoom={setZoom}
            />
        </div>
    );
}

function Tool({
    icon,
    label,
    title = label,
    on,
    onClick,
}: {
    icon?: ReactNode;
    label: string;
    title?: string;
    on?: boolean;
    onClick: () => void;
}) {
    return (
        <button
            type="button"
            title={title}
            aria-pressed={on}
            onClick={onClick}
            className={cn(
                "flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded px-2 whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-[#1e7145]",
                on
                    ? "bg-[#cfe5d8] shadow-[inset_0_0_0_1px_#8fbfa3]"
                    : "hover:bg-[#e2e2e2]",
            )}
        >
            {icon}
            {label}
        </button>
    );
}

const Separator = () => <span className="mx-1 h-5 w-px bg-[#d4d4d4]" />;

/** The formula, with each cell it uses in the colour of that cell's outline. */
function Source({
    cell,
    coloured,
}: {
    cell: Cell | undefined;
    coloured: boolean;
}) {
    if (!cell?.formula || !coloured) return <>{sourceOf(cell)}</>;
    let refs = 0;
    return (
        <>
            {formulaParts(cell.formula).map((part) => (
                <span
                    key={part.start}
                    style={
                        part.range
                            ? {
                                  color: REF_COLOURS[
                                      refs++ % REF_COLOURS.length
                                  ],
                              }
                            : undefined
                    }
                >
                    {part.text}
                </span>
            ))}
        </>
    );
}

/** The numbers in view in the range: folded rows and columns are left out. */
function numbersIn(
    sheet: Worksheet,
    range: Range,
    folded: ReadonlySet<string>,
    openGroups: readonly number[],
): Cell[] {
    return sheet.rows.flatMap((row, r) =>
        r < range.top ||
        r > range.bottom ||
        parentsOf(sheet.rows, r).some((p) => folded.has(sheet.rows[p]!.id))
            ? []
            : row.cells.flatMap((cell, c) =>
                  cell &&
                  typeof cell.value === "number" &&
                  c >= range.left &&
                  c <= range.right &&
                  (c === amountCol(groupOf(c)) ||
                      openGroups.includes(groupOf(c)))
                      ? [cell]
                      : [],
              ),
    );
}

function copyCells(sheet: Worksheet, range: Range) {
    const lines: string[] = [];
    for (let row = range.top; row <= range.bottom; row++) {
        const cells: string[] = [];
        for (let col = range.left; col <= range.right; col++)
            cells.push(String(sheet.rows[row]?.cells[col]?.value ?? ""));
        lines.push(cells.join("\t"));
    }
    void navigator.clipboard.writeText(lines.join("\n"));
}

function StatusBar({
    cells,
    look,
    zoom,
    setZoom,
}: {
    /** The numbers selected. */
    cells: readonly Cell[];
    look: Look;
    zoom: number;
    setZoom: (zoom: number) => void;
}) {
    const sum = cells.reduce((total, cell) => total + Number(cell.value), 0);
    // Volumes, prices and amounts do not add up to anything together.
    const alike = cells.every(
        (cell) =>
            cell.format === cells[0]!.format && cell.unit === cells[0]!.unit,
    );
    const show = (value: number) =>
        shownValue({ ...cells[0]!, value }, look.thousands);
    const step = (by: number) => {
        const next = ZOOMS[ZOOMS.indexOf(zoom) + by];
        return next === undefined ? undefined : () => setZoom(next);
    };
    return (
        <div className="flex h-[22px] shrink-0 items-center gap-4 border-t border-[#d4d4d4] px-3 text-[12px] tabular-nums">
            <span>Ready</span>
            <span className="ml-auto flex gap-4">
                {cells.length > 1 ? (
                    <>
                        {alike ? (
                            <span>Average: {show(sum / cells.length)}</span>
                        ) : null}
                        <span>Count: {cells.length}</span>
                        {alike ? <span>Sum: {show(sum)}</span> : null}
                    </>
                ) : null}
            </span>
            <span className="flex items-center gap-1">
                <ZoomButton label="Zoom out" onClick={step(-1)}>
                    <Minus className="size-3" />
                </ZoomButton>
                <span className="w-9 text-center">
                    {Math.round(zoom * 100)}%
                </span>
                <ZoomButton label="Zoom in" onClick={step(1)}>
                    <Plus className="size-3" />
                </ZoomButton>
            </span>
        </div>
    );
}

function ZoomButton({
    label,
    onClick,
    children,
}: {
    label: string;
    onClick: (() => void) | undefined;
    children: ReactNode;
}) {
    return (
        <button
            type="button"
            aria-label={label}
            disabled={!onClick}
            onClick={onClick}
            className="flex size-[18px] cursor-pointer items-center justify-center rounded outline-none hover:bg-[#dcdcdc] focus-visible:ring-2 focus-visible:ring-[#1e7145] disabled:cursor-default disabled:opacity-40"
        >
            {children}
        </button>
    );
}

/* --------------------------------------------------------------- the grid */

/** What a pane draws on top of its cells. */
interface Outline {
    /** Where the formula names it, or "selection". */
    id: number | "selection";
    range: Range;
    colour: string;
    selected: boolean;
}

function Sheet({
    sheet,
    selection,
    select,
    folded,
    fold,
    openGroups,
    toggleGroup,
    look,
    precedents,
    zoom,
}: {
    sheet: Worksheet;
    selection: Selection;
    select: (selection: Selection) => void;
    folded: ReadonlySet<string>;
    fold: (id: string) => void;
    openGroups: readonly number[];
    toggleGroup: (group: number) => void;
    look: Look;
    /** The selected cell's formula, to outline the cells it uses. */
    precedents: string | null;
    zoom: number;
}) {
    const scroller = useRef<HTMLDivElement>(null);
    const [note, setNote] = useState<{
        text: string;
        x: number;
        y: number;
    } | null>(null);

    const bodyRows = useMemo(() => {
        const rows: number[] = [];
        for (let i = FROZEN_ROWS; i < sheet.rows.length; i++)
            if (
                !parentsOf(sheet.rows, i).some((p) =>
                    folded.has(sheet.rows[p]!.id),
                )
            )
                rows.push(i);
        for (let i = 0; i < SPARE_ROWS; i++) rows.push(sheet.rows.length + i);
        return rows;
    }, [sheet, folded]);
    const openKey = [...openGroups].sort().join();
    const bodyCols = useMemo(
        () =>
            Array.from({ length: ALL_COLS - 1 }, (_, i) => i + 1).filter(
                (col) =>
                    col >= COLS ||
                    col === amountCol(groupOf(col)) ||
                    openKey.includes(String(groupOf(col))),
            ),
        [openKey],
    );
    const widthOf = (cols: readonly number[]) =>
        cols.reduce((sum, col) => sum + colWidth(col, look.formulas), 0);

    const range = rangeOf(selection);
    const outlines: Outline[] = [
        ...(precedents
            ? formulaParts(precedents)
                  .flatMap(({ start, range: r }) => (r ? [{ start, r }] : []))
                  .map(({ start, r }, i) => ({
                      id: start,
                      range: r,
                      colour: REF_COLOURS[i % REF_COLOURS.length]!,
                      selected: false,
                  }))
            : []),
        { id: "selection", range, colour: GREEN, selected: true },
    ];

    // The keyboard and the search can select a cell that is out of view. Worked
    // out from the sizes, not measured: the app may still be growing out of its
    // icon.
    const rowAt = bodyRows.indexOf(selection.toRow);
    // A whole row is selected from its label, which is always in view.
    const colAt = selection.col === 0 ? -1 : bodyCols.indexOf(selection.toCol);
    const colLeft = colAt < 0 ? 0 : widthOf(bodyCols.slice(0, colAt));
    const colRight = colAt < 0 ? 0 : widthOf(bodyCols.slice(0, colAt + 1));
    const frozenWidth = GUTTER_W + HEAD_W + colWidth(0, look.formulas);
    useEffect(() => {
        const box = scroller.current;
        if (!box) return;
        if (rowAt >= 0) {
            const room = box.clientHeight - HEAD_H * zoom;
            const top = rowAt * ROW_H * zoom;
            const bottom = top + ROW_H * zoom;
            if (top < box.scrollTop) box.scrollTop = top;
            else if (bottom > box.scrollTop + room)
                box.scrollTop = bottom - room;
        }
        if (colAt >= 0) {
            const room = box.clientWidth - frozenWidth * zoom;
            if (colLeft * zoom < box.scrollLeft)
                box.scrollLeft = colLeft * zoom;
            else if (colRight * zoom > box.scrollLeft + room)
                box.scrollLeft = colRight * zoom - room;
        }
        // Folding rows or columns does not bring the selection back into view.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [selection, zoom]);

    const cellUnder = (event: PointerEvent) => {
        const cell = (event.target as HTMLElement).closest<HTMLElement>(
            "[data-row],[data-col]",
        );
        if (!cell) return null;
        const { row, col } = cell.dataset;
        return {
            row: row === undefined ? null : Number(row),
            col: col === undefined ? null : Number(col),
        };
    };
    const lastRow = sheet.rows.length - 1;

    const onPointerDown = (event: PointerEvent) => {
        if ((event.target as HTMLElement).closest("button")) return;
        const cell = cellUnder(event);
        if (!cell || event.button !== 0) return;
        const { row, col } = cell;
        if (event.shiftKey && row !== null && col !== null)
            return select({ ...selection, toRow: row, toCol: col });
        select({
            row: row ?? 0,
            col: col ?? 0,
            toRow: row ?? lastRow,
            toCol: col ?? COLS - 1,
        });
    };
    const onPointerOver = (event: PointerEvent) => {
        const cell = cellUnder(event);
        if (!cell) return setNote(null);
        const { row, col } = cell;
        if (event.buttons === 1 && row !== null && col !== null) {
            select({ ...selection, toRow: row, toCol: col });
            return setNote(null);
        }
        const text =
            col === 0 && row !== null ? sheet.rows[row]?.note : undefined;
        const box = scroller.current;
        if (!text || !box) return setNote(null);
        const view = box.getBoundingClientRect();
        const spot = (event.target as HTMLElement).getBoundingClientRect();
        setNote({
            text,
            x: spot.right - view.left + 8,
            // Kept inside the sheet at its foot.
            y: Math.min(spot.top - view.top, view.height - 96),
        });
    };

    const onKeyDown = (event: KeyboardEvent) => {
        const rows = [
            ...Array.from({ length: FROZEN_ROWS }, (_, i) => i),
            ...bodyRows,
        ];
        const cols = [0, ...bodyCols];
        const command = event.ctrlKey || event.metaKey;
        // The keys below are the sheet's: Shift and an arrow would otherwise
        // slide the tablet aside.
        const take = () => {
            event.preventDefault();
            event.stopPropagation();
        };
        if (command && event.key.toLowerCase() === "c") {
            take();
            return copyCells(sheet, range);
        }
        if (command && event.key.toLowerCase() === "a") {
            take();
            return select({ row: 0, col: 0, toRow: lastRow, toCol: COLS - 1 });
        }
        const step = (list: number[], from: number, by: number) => {
            // A cell folded away counts from the one before it.
            const index = list.findLastIndex((value) => value <= from);
            return list[Math.max(0, Math.min(list.length - 1, index + by))]!;
        };
        let { toRow, toCol } = event.shiftKey
            ? selection
            : { toRow: selection.row, toCol: selection.col };
        const far = command ? 1000 : 1;
        switch (event.key) {
            case "ArrowUp":
                toRow = step(rows, toRow, -far);
                break;
            case "ArrowDown":
            case "Enter":
                toRow = command ? lastRow : step(rows, toRow, 1);
                break;
            case "ArrowLeft":
                toCol = step(cols, toCol, -far);
                break;
            case "ArrowRight":
                toCol = command ? COLS - 1 : step(cols, toCol, 1);
                break;
            case "PageUp":
                toRow = step(rows, toRow, -12);
                break;
            case "PageDown":
                toRow = step(rows, toRow, 12);
                break;
            case "Home":
                toCol = 0;
                if (command) toRow = 0;
                break;
            case "End":
                toCol = COLS - 1;
                break;
            default:
                return;
        }
        take();
        select(
            event.shiftKey ? { ...selection, toRow, toCol } : at(toRow, toCol),
        );
    };

    const labelWidth = colWidth(0, look.formulas);
    const pane = (rows: readonly number[], cols: readonly number[]) => (
        <Pane
            sheet={sheet}
            rows={rows}
            cols={cols}
            look={look}
            outlines={outlines}
        />
    );
    const headRows = HEAD_ROWS;
    const rowSelected = (row: number) =>
        row >= range.top && row <= range.bottom;
    const colSelected = (col: number) =>
        col >= range.left && col <= range.right;

    const rowHead = (row: number) => (
        <div
            key={row}
            data-row={row}
            className={cn(
                "flex h-5 items-center justify-center border-r border-b border-[#d4d4d4] text-[12px]",
                rowSelected(row)
                    ? "bg-[#d3e8db] font-semibold text-[#1e7145]"
                    : "bg-[#f3f3f3] text-[#555]",
            )}
            style={{ width: HEAD_W }}
        >
            {row + 1}
        </div>
    );
    const colHead = (col: number) => (
        <div
            key={col}
            data-col={col}
            className={cn(
                "flex h-5 shrink-0 items-center justify-center border-r border-b border-[#d4d4d4] text-[12px]",
                colSelected(col)
                    ? "bg-[#d3e8db] font-semibold text-[#1e7145]"
                    : "bg-[#f3f3f3] text-[#555]",
            )}
            style={{ width: colWidth(col, look.formulas) }}
        >
            {letter(col)}
        </div>
    );

    return (
        <div className="relative min-h-0 flex-1">
            {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions */}
            <div
                ref={scroller}
                role="application"
                aria-label={`${sheet.name}, spreadsheet`}
                // The sheet takes the arrow keys, as a spreadsheet does.
                // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
                tabIndex={0}
                onKeyDown={onKeyDown}
                onPointerDown={onPointerDown}
                onPointerOver={onPointerOver}
                onPointerLeave={() => setNote(null)}
                onScroll={() => setNote(null)}
                className="absolute inset-0 cursor-cell overflow-auto bg-white outline-none select-none"
            >
                <div
                    style={{
                        zoom,
                        width:
                            GUTTER_W + HEAD_W + labelWidth + widthOf(bodyCols),
                    }}
                >
                    <div className="sticky top-0 z-20 bg-[#f3f3f3]">
                        <div className="flex h-3.5">
                            <div
                                className="sticky left-0 z-10 shrink-0 bg-[#f3f3f3]"
                                style={{
                                    width: GUTTER_W + HEAD_W + labelWidth,
                                }}
                            />
                            {bodyCols.map((col) => {
                                const g = groupOf(col);
                                const open = openGroups.includes(g);
                                return (
                                    <div
                                        key={col}
                                        className="relative shrink-0"
                                        style={{
                                            width: colWidth(col, look.formulas),
                                        }}
                                    >
                                        {col >= COLS ? null : col ===
                                          amountCol(g) ? (
                                            <FoldButton
                                                open={open}
                                                label={`${open ? "Hide" : "Show"} volumes and prices: ${String(sheet.rows[0]!.cells[col]!.value)}`}
                                                onClick={() => toggleGroup(g)}
                                            />
                                        ) : (
                                            <span className="absolute inset-x-0 top-1.5 h-px bg-[#888]" />
                                        )}
                                    </div>
                                );
                            })}
                        </div>
                        <div className="flex">
                            <div className="sticky left-0 z-10 flex bg-[#f3f3f3]">
                                <div
                                    className="border-r border-b border-[#d4d4d4]"
                                    style={{ width: GUTTER_W + HEAD_W }}
                                />
                                {colHead(0)}
                            </div>
                            {bodyCols.map(colHead)}
                        </div>
                        <div className="flex border-b border-[#9a9a9a]">
                            <div className="sticky left-0 z-10 flex border-r border-[#9a9a9a] bg-white">
                                <div
                                    className="bg-[#f3f3f3]"
                                    style={{ width: GUTTER_W }}
                                />
                                <div>{headRows.map(rowHead)}</div>
                                {pane(headRows, LABEL_COLS)}
                            </div>
                            {pane(headRows, bodyCols)}
                        </div>
                    </div>
                    <div className="flex">
                        <div className="sticky left-0 z-10 flex border-r border-[#9a9a9a] bg-white">
                            <div
                                className="bg-[#f3f3f3]"
                                style={{ width: GUTTER_W }}
                            >
                                {bodyRows.map((row) => (
                                    <RowGutter
                                        key={row}
                                        rows={sheet.rows}
                                        row={row}
                                        folded={folded}
                                        fold={fold}
                                    />
                                ))}
                            </div>
                            <div>{bodyRows.map(rowHead)}</div>
                            {pane(bodyRows, LABEL_COLS)}
                        </div>
                        {pane(bodyRows, bodyCols)}
                    </div>
                </div>
            </div>
            {note ? (
                <p
                    className="pointer-events-none absolute z-30 w-56 border border-[#b9b27a] bg-[#ffffe1] px-2 py-1.5 text-[13px] leading-snug shadow-[2px_2px_4px_rgba(0,0,0,0.25)]"
                    style={{ left: note.x, top: note.y }}
                >
                    {note.text}
                </p>
            ) : null}
        </div>
    );
}

const HEAD_ROWS = Array.from({ length: FROZEN_ROWS }, (_, i) => i);
const LABEL_COLS = [0];

/** The small box with a plus or a minus that folds rows or columns. */
function FoldButton({
    open,
    label,
    onClick,
    className = "right-1 top-0",
}: {
    open: boolean;
    label: string;
    onClick: () => void;
    className?: string;
}) {
    return (
        <button
            type="button"
            aria-label={label}
            aria-expanded={open}
            title={label}
            onClick={onClick}
            className={cn(
                "absolute flex size-[13px] cursor-pointer items-center justify-center border border-[#888] bg-white text-[#333] outline-none before:absolute before:-inset-1 before:content-[''] hover:bg-[#d3e8db] focus-visible:ring-2 focus-visible:ring-[#1e7145]",
                className,
            )}
        >
            {open ? (
                <Minus className="size-2.5" />
            ) : (
                <Plus className="size-2.5" />
            )}
        </button>
    );
}

/** A row's place in the outline: a fold button, or the line down from one. */
function RowGutter({
    rows,
    row,
    folded,
    fold,
}: {
    rows: readonly SheetRow[];
    row: number;
    folded: ReadonlySet<string>;
    fold: (id: string) => void;
}) {
    const data = rows[row];
    if (!data) return <div className="h-5" />;
    const open = !folded.has(data.id);
    return (
        <div className="relative h-5">
            {parentsOf(rows, row).map((parent) => (
                <span
                    key={parent}
                    className="absolute inset-y-0 w-px bg-[#888]"
                    style={{ left: 8 + rows[parent]!.level * 13 }}
                />
            ))}
            {childrenOf(rows, row).length > 0 ? (
                <FoldButton
                    open={open}
                    label={`${open ? "Hide" : "Show"} detail: ${data.label}`}
                    onClick={() => fold(data.id)}
                    className={
                        data.level === 0
                            ? "top-[3px] left-0.5"
                            : "top-[3px] left-[15px]"
                    }
                />
            ) : null}
        </div>
    );
}

/** One of the sheet's four parts: its cells, and what is outlined on them. */
function Pane({
    sheet,
    rows,
    cols,
    look,
    outlines,
}: {
    sheet: Worksheet;
    rows: readonly number[];
    cols: readonly number[];
    look: Look;
    outlines: readonly Outline[];
}) {
    return (
        <div className="relative shrink-0">
            <Cells sheet={sheet} rows={rows} cols={cols} look={look} />
            {outlines.map(({ id, range, colour, selected }) => {
                const inRows = rows.filter(
                    (row) => row >= range.top && row <= range.bottom,
                );
                const inCols = cols.filter(
                    (col) => col >= range.left && col <= range.right,
                );
                if (inRows.length === 0 || inCols.length === 0) return null;
                const x = (list: readonly number[]) =>
                    list.reduce(
                        (sum, col) => sum + colWidth(col, look.formulas),
                        0,
                    );
                const single =
                    range.top === range.bottom && range.left === range.right;
                // A side is drawn only where the range ends in this pane.
                const line = (ends: boolean) =>
                    ends ? `2px solid ${colour}` : "none";
                return (
                    <span
                        key={id}
                        aria-hidden
                        className="pointer-events-none absolute"
                        style={{
                            left:
                                x(cols.slice(0, cols.indexOf(inCols[0]!))) - 1,
                            top: rows.indexOf(inRows[0]!) * ROW_H - 1,
                            width: x(inCols) + 1,
                            height: inRows.length * ROW_H + 1,
                            borderTop: line(inRows[0] === range.top),
                            borderBottom: line(inRows.at(-1) === range.bottom),
                            borderLeft: line(inCols[0] === range.left),
                            borderRight: line(inCols.at(-1) === range.right),
                            background:
                                selected && single
                                    ? undefined
                                    : `color-mix(in srgb, ${colour} 10%, transparent)`,
                        }}
                    />
                );
            })}
        </div>
    );
}

/** Not drawn again while the selection moves. */
const Cells = memo(SheetCells);
function SheetCells({
    sheet,
    rows,
    cols,
    look,
}: {
    sheet: Worksheet;
    rows: readonly number[];
    cols: readonly number[];
    look: Look;
}) {
    return rows.map((row) => {
        const data = sheet.rows[row];
        const adds = data !== undefined && isGroup(sheet, row);
        return (
            <div key={row} className="flex">
                {cols.map((col) => {
                    const cell = data?.cells[col];
                    const negative =
                        look.red &&
                        !look.formulas &&
                        cell?.format === "amount" &&
                        Math.round(Number(cell.value)) < 0;
                    const inTable = data !== undefined && col < COLS;
                    const leftAligned =
                        col === 0 || (look.formulas && cell?.format !== "text");
                    return (
                        <div
                            key={col}
                            data-row={row}
                            data-col={col}
                            className={cn(
                                "relative h-5 shrink-0 truncate px-1 leading-5 whitespace-pre tabular-nums",
                                look.gridlines &&
                                    "border-r border-b border-black/10",
                                !leftAligned && "text-right",
                                inTable &&
                                    data.tone === "header" &&
                                    "font-bold text-white",
                                inTable &&
                                    (data.tone === "subtotal" ||
                                        data.tone === "total") &&
                                    "border-t border-t-[#444] font-bold",
                                inTable &&
                                    data.tone === "line" &&
                                    data.level === 0 &&
                                    "border-t border-t-[#8a8a8a] font-bold",
                                // O&M is itself the sum of the lines under it.
                                adds && data.level === 1 && "font-semibold",
                                cell &&
                                    (cell.format === "volume" ||
                                        cell.format === "rate" ||
                                        cell.format === "percent") &&
                                    "text-[#3a3a3a]",
                                negative && "text-[#a80000]",
                            )}
                            style={{
                                width: colWidth(col, look.formulas),
                                background: inTable
                                    ? fillOf(sheet, row, col)
                                    : undefined,
                                paddingLeft:
                                    col === 0 && data
                                        ? 4 + data.level * 14
                                        : undefined,
                            }}
                        >
                            {cell
                                ? look.formulas
                                    ? sourceOf(cell)
                                    : shownValue(cell, look.thousands)
                                : null}
                            {col === 0 && data?.note ? (
                                // A corner that marks a note, shown on hover.
                                <span className="absolute top-0 right-0 border-4 border-t-[#c00000] border-r-[#c00000] border-b-transparent border-l-transparent" />
                            ) : null}
                        </div>
                    );
                })}
            </div>
        );
    });
}
