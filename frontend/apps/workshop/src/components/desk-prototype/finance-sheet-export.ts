/**
 * PROTOTYPE (#1458, #1601) — throwaway. Turns the Finance sheet's workbook into
 * an Excel file, with the same worksheets, formulas, colours and outline.
 *
 * An .xlsx file is a ZIP archive of XML files. Both are written by hand here,
 * so the prototype needs no new dependency. The archive is not compressed.
 */

import {
    amountCol,
    type Cell,
    COLS,
    decimalsOf,
    fillOf,
    FROZEN_ROWS,
    groupOf,
    isGroup,
    letter,
    refOf,
    type Worksheet,
} from "@/components/desk-prototype/finance-sheet-model";

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const OFFICE =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PACKAGE = "http://schemas.openxmlformats.org/package/2006";
const TYPES = "application/vnd.openxmlformats-officedocument.spreadsheetml";

const escape = (text: string) =>
    text
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;");

/* --------------------------------------------------------------- the styles */

/** A list without repeats. Each entry is known by its place in it. */
class Entries {
    readonly list: string[];
    constructor(...first: string[]) {
        this.list = first;
    }
    add(entry: string): number {
        const found = this.list.indexOf(entry);
        return found >= 0 ? found : this.list.push(entry) - 1;
    }
}

/** Excel's own way to write a number: "#,##0.00" and the unit in quotes. */
function numberFormat(cell: Cell): string {
    const decimals = decimalsOf(cell);
    const digits = `#,##0${decimals > 0 ? `.${"0".repeat(decimals)}` : ""}`;
    if (cell.format === "text") return "General";
    if (cell.format === "percent") return "0.0%";
    if (cell.format === "amount") return '#,##0;[Red]-#,##0;"-"';
    return cell.unit ? `${digits}" ${cell.unit}"` : digits;
}

class Styles {
    private fonts = new Entries(
        '<font><sz val="11"/><name val="Calibri"/></font>',
    );
    // Excel keeps the first two fills for itself.
    private fills = new Entries(
        '<fill><patternFill patternType="none"/></fill>',
        '<fill><patternFill patternType="gray125"/></fill>',
    );
    private borders = new Entries(
        "<border><left/><right/><top/><bottom/><diagonal/></border>",
    );
    private formats = new Entries("General");
    private cells = new Entries(
        '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>',
    );

    /** The number a cell gives to ask for this look. */
    of(sheet: Worksheet, row: number, col: number, cell: Cell | undefined) {
        const { tone, level } = sheet.rows[row]!;
        const bold =
            tone !== "line" ||
            level === 0 ||
            (level === 1 && isGroup(sheet, row));
        const colour = tone === "header" ? "FFFFFFFF" : "FF242424";
        const font = this.fonts.add(
            `<font>${bold ? "<b/>" : ""}<sz val="11"/><color rgb="${colour}"/><name val="Calibri"/></font>`,
        );
        const fill = this.fills.add(
            `<fill><patternFill patternType="solid"><fgColor rgb="FF${fillOf(sheet, row, col).slice(1).toUpperCase()}"/></patternFill></fill>`,
        );
        const side = (name: string, rgb: string) =>
            `<${name} style="thin"><color rgb="${rgb}"/></${name}>`;
        const top =
            tone === "header" || level > 0
                ? "FFD0D0D0"
                : tone === "line"
                  ? "FF8A8A8A"
                  : "FF444444";
        const border = this.borders.add(
            `<border>${side("left", "FFD0D0D0")}${side("right", "FFD0D0D0")}${side("top", top)}${side("bottom", "FFD0D0D0")}<diagonal/></border>`,
        );
        const format = cell ? this.formats.add(numberFormat(cell)) : 0;
        const align =
            col === 0
                ? `<alignment horizontal="left" indent="${level}"/>`
                : '<alignment horizontal="right"/>';
        return this.cells.add(
            `<xf numFmtId="${format === 0 ? 0 : 164 + format}" fontId="${font}" fillId="${fill}" borderId="${border}" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1">${align}</xf>`,
        );
    }

    xml(): string {
        const group = (name: string, entries: readonly string[]) =>
            `<${name} count="${entries.length}">${entries.join("")}</${name}>`;
        const formats = this.formats.list.flatMap((code, i) =>
            i === 0
                ? []
                : [
                      `<numFmt numFmtId="${164 + i}" formatCode="${escape(code)}"/>`,
                  ],
        );
        return `${XML}<styleSheet xmlns="${MAIN}">${formats.length > 0 ? group("numFmts", formats) : ""}${group("fonts", this.fonts.list)}${group("fills", this.fills.list)}${group("borders", this.borders.list)}<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>${group("cellXfs", this.cells.list)}<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
    }
}

/* ----------------------------------------------------------- the worksheets */

function sheetXml(sheet: Worksheet, styles: Styles, shown: boolean): string {
    const rows = sheet.rows.map((row, r) => {
        const cells = Array.from({ length: COLS }, (_, c) => {
            const cell = row.cells[c];
            const start = `<c r="${refOf(r, c)}" s="${styles.of(sheet, r, c, cell)}"`;
            if (!cell) return `${start}/>`;
            if (typeof cell.value === "string")
                return `${start} t="inlineStr"><is><t>${escape(cell.value)}</t></is></c>`;
            const formula = cell.formula
                ? `<f>${escape(cell.formula.slice(1))}</f>`
                : "";
            return `${start}>${formula}<v>${cell.value}</v></c>`;
        });
        const level = row.level > 0 ? ` outlineLevel="${row.level}"` : "";
        return `<row r="${r + 1}"${level}>${cells.join("")}</row>`;
    });
    const cols = Array.from({ length: COLS }, (_, c) => {
        const detail = c > 0 && c !== amountCol(groupOf(c));
        const width = c === 0 ? 36 : 15;
        return `<col min="${c + 1}" max="${c + 1}" width="${width}" customWidth="1"${detail ? ' outlineLevel="1"' : ""}/>`;
    });
    const corner = `B${FROZEN_ROWS + 1}`;
    // A row's total is above its detail, unlike Excel's default.
    return `${XML}<worksheet xmlns="${MAIN}"><sheetPr><outlinePr summaryBelow="0"/></sheetPr><dimension ref="A1:${letter(COLS - 1)}${sheet.rows.length}"/><sheetViews><sheetView${shown ? ' tabSelected="1"' : ""} workbookViewId="0"><pane xSplit="1" ySplit="${FROZEN_ROWS}" topLeftCell="${corner}" activePane="bottomRight" state="frozen"/><selection pane="bottomRight" activeCell="${corner}" sqref="${corner}"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="15" outlineLevelRow="2" outlineLevelCol="1"/><cols>${cols.join("")}</cols><sheetData>${rows.join("")}</sheetData></worksheet>`;
}

/** The files inside the workbook, by path. */
export function workbookFiles(book: readonly Worksheet[]): [string, string][] {
    const styles = new Styles();
    const last = book.length - 1;
    const sheets = book.map((sheet, i): [string, string] => [
        `xl/worksheets/sheet${i + 1}.xml`,
        sheetXml(sheet, styles, i === last),
    ]);
    const relation = (id: number, type: string, target: string) =>
        `<Relationship Id="rId${id}" Type="${OFFICE}/${type}" Target="${target}"/>`;
    return [
        [
            "[Content_Types].xml",
            `${XML}<Types xmlns="${PACKAGE}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${TYPES}.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${TYPES}.styles+xml"/>${sheets.map(([path]) => `<Override PartName="/${path}" ContentType="${TYPES}.worksheet+xml"/>`).join("")}</Types>`,
        ],
        [
            "_rels/.rels",
            `${XML}<Relationships xmlns="${PACKAGE}/relationships">${relation(1, "officeDocument", "xl/workbook.xml")}</Relationships>`,
        ],
        [
            "xl/workbook.xml",
            `${XML}<workbook xmlns="${MAIN}" xmlns:r="${OFFICE}"><bookViews><workbookView activeTab="${last}"/></bookViews><sheets>${book.map((sheet, i) => `<sheet name="${escape(sheet.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>`,
        ],
        [
            "xl/_rels/workbook.xml.rels",
            `${XML}<Relationships xmlns="${PACKAGE}/relationships">${book.map((_, i) => relation(i + 1, "worksheet", `worksheets/sheet${i + 1}.xml`)).join("")}${relation(book.length + 1, "styles", "styles.xml")}</Relationships>`,
        ],
        ...sheets,
        // Last: the worksheets fill in the styles as they are written.
        ["xl/styles.xml", styles.xml()],
    ];
}

/* ---------------------------------------------------------- the ZIP archive */

/** The checksum that every file in a ZIP archive carries. */
function crc32(bytes: Uint8Array): number {
    let crc = ~0;
    for (const byte of bytes) {
        crc ^= byte;
        for (let bit = 0; bit < 8; bit++)
            crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
    return ~crc >>> 0;
}

function zip(files: readonly [string, string][]): Blob {
    const encoder = new TextEncoder();
    /** Numbers of two or four bytes, lowest byte first. */
    const header = (...fields: [size: 2 | 4, value: number][]) => {
        const bytes = new Uint8Array(fields.reduce((n, [size]) => n + size, 0));
        const view = new DataView(bytes.buffer);
        let at = 0;
        for (const [size, value] of fields) {
            if (size === 2) view.setUint16(at, value, true);
            else view.setUint32(at, value, true);
            at += size;
        }
        return bytes;
    };
    const body: Uint8Array<ArrayBuffer>[] = [];
    const directory: Uint8Array<ArrayBuffer>[] = [];
    const sizeOf = (parts: readonly Uint8Array[]) =>
        parts.reduce((sum, part) => sum + part.length, 0);
    for (const [path, text] of files) {
        const name = encoder.encode(path);
        const data = encoder.encode(text);
        // Version, flags (names are UTF-8), no compression, 1 January 1980.
        const shared: [2 | 4, number][] = [
            [2, 20],
            [2, 0x800],
            [2, 0],
            [2, 0],
            [2, 0x21],
            [4, crc32(data)],
            [4, data.length],
            [4, data.length],
            [2, name.length],
            [2, 0],
        ];
        directory.push(
            header(
                [4, 0x02014b50],
                [2, 20],
                ...shared,
                [2, 0],
                [2, 0],
                [2, 0],
                [4, 0],
                [4, sizeOf(body)],
            ),
            name,
        );
        body.push(header([4, 0x04034b50], ...shared), name, data);
    }
    const end = header(
        [4, 0x06054b50],
        [2, 0],
        [2, 0],
        [2, files.length],
        [2, files.length],
        [4, sizeOf(directory)],
        [4, sizeOf(body)],
        [2, 0],
    );
    return new Blob([...body, ...directory, end], { type: `${TYPES}.sheet` });
}

export function downloadWorkbook(book: readonly Worksheet[]) {
    const url = URL.createObjectURL(zip(workbookFiles(book)));
    const link = document.createElement("a");
    link.href = url;
    link.download = "Energetica accounts.xlsx";
    link.click();
    // The browser has started reading it by then.
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
