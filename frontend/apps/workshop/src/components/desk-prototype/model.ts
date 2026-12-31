/**
 * PROTOTYPE (#1458, #1575) — throwaway. The desk's objects, the moments of a
 * session it can be seen in, and where each variant puts each object.
 *
 * The moment is faked by the prototype's bar; only the tablet, the newspaper,
 * the catalog and the fleet read the demo Run. Nothing is sent to the server.
 */

import { accountsSize } from "@/components/desk-prototype/accounts";
import {
    SHEET_SIZES,
    type SheetVariant,
} from "@/components/desk-prototype/price-sheet";
import type { Season } from "@/lib/workshop-timeline";

interface ObjectSpec {
    name: string;
    /** The keyboard shortcut that picks it up or puts it down. */
    key: string;
    /** Its size on the desk, at 1280x720. */
    face: readonly [number, number];
    /** The largest it gets when open. */
    open: readonly [number, number];
}

/**
 * PROTOTYPE (#1596): the papers of past Rounds, oldest first, as they came to
 * the desk. A newspaper belongs to the Round it reports on, which is printed on
 * it, although it comes out at the start of the next one.
 */
const PAST = [
    "loan1",
    "news1",
    "loan2",
    "ballot2",
    "news2",
    "news3",
    "ballot4",
] as const;
export type PastId = (typeof PAST)[number];

export type ObjectId =
    | PastId
    | "tablet"
    | "newspaper"
    | "welcome"
    | "brochure"
    | "cards"
    | "budget"
    | "loan"
    | "ballot"
    | "prices"
    | "accounts";

const PRESENT: Record<Exclude<ObjectId, PastId>, ObjectSpec> = {
    tablet: { name: "Tablet", key: "t", face: [330, 232], open: [860, 700] },
    newspaper: {
        name: "Newspaper",
        key: "n",
        face: [270, 190],
        open: [900, 900],
    },
    welcome: {
        name: "Welcome card",
        key: "w",
        face: [170, 120],
        open: [560, 420],
    },
    brochure: {
        name: "Brochure",
        key: "b",
        face: [176, 236],
        open: [720, 700],
    },
    cards: { name: "Cards", key: "c", face: [420, 150], open: [720, 440] },
    budget: { name: "Budget", key: "u", face: [150, 186], open: [380, 620] },
    loan: { name: "Loan offer", key: "l", face: [160, 200], open: [420, 410] },
    ballot: { name: "Ballot", key: "v", face: [160, 200], open: [440, 460] },
    prices: {
        name: "Price sheet",
        key: "p",
        face: [200, 256],
        open: [376, 640],
    },
    accounts: {
        name: "Accounts",
        key: "a",
        face: [196, 150],
        open: [1180, 800],
    },
};

export const isPast = (id: ObjectId): id is PastId =>
    (PAST as readonly ObjectId[]).includes(id);
/** What a past paper was while its Round was running. */
export const kindOf = (id: PastId) =>
    id.startsWith("news")
        ? ("newspaper" as const)
        : id.startsWith("loan")
          ? ("loan" as const)
          : ("ballot" as const);
export const isNews = (id: ObjectId) =>
    id === "newspaper" || (isPast(id) && kindOf(id) === "newspaper");
const pastRound = (id: PastId) => Number(id.at(-1));

export const OBJECTS = {
    ...PRESENT,
    ...Object.fromEntries(
        PAST.map((id) => {
            const spec = PRESENT[kindOf(id)];
            return [
                id,
                {
                    ...spec,
                    name: `Round ${pastRound(id)} ${spec.name.toLowerCase()}`,
                    // Only what is current has a key of its own.
                    key: "",
                },
            ];
        }),
    ),
} as Record<ObjectId, ObjectSpec>;

/** The key that opens and closes the archive. */
export const ARCHIVE_KEY = "o";

/**
 * The three ways (#1573) to show the brochure, the hand and the fleet: A puts
 * full cards side by side, B overlaps the catalog in columns and holds the hand
 * at the bottom edge, C lists the catalog as a table.
 */
export type CardsVariant = "A" | "B" | "C";
export const CARDS_VARIANTS: Record<CardsVariant, string> = {
    A: "Side by side",
    B: "Held hand",
    C: "Table and card",
};

/**
 * PROTOTYPE (#1597): three ways to show the money while the hand fills. A moves
 * the hand's money into a pile beside the hand, B puts it on each card, C keeps
 * it in the top strip, split in two. D takes the strip from C, the moving money
 * from A and the costs on the cards from B.
 */
export type MoneyVariant = "A" | "B" | "C" | "D";
export const MONEY_VARIANTS: Record<MoneyVariant, string> = {
    A: "Pile by the selection",
    B: "On each card",
    C: "Split strip",
    D: "Available and committed",
};

/** The real cards set the size of the objects that hold them. */
const CARD_OBJECTS: Record<
    CardsVariant,
    Record<"brochure" | "cards", readonly [number, number]>
> = {
    A: { brochure: [564, 760], cards: [760, 700] },
    B: { brochure: [1256, 760], cards: [960, 400] },
    C: { brochure: [1000, 700], cards: [250, 700] },
};

export function openSize(
    id: ObjectId,
    variant: CardsVariant,
    sheet: SheetVariant,
) {
    if (id === "prices") return SHEET_SIZES[sheet];
    if (id === "accounts") return accountsSize.current;
    return id === "brochure" || id === "cards"
        ? CARD_OBJECTS[variant][id]
        : OBJECTS[id].open;
}

/** How much of the hand shows along the bottom edge in variant B. */
export const BAND = 132;

export const OBJECT_IDS = Object.keys(OBJECTS) as ObjectId[];

export type MomentId =
    | "before"
    | "r1-invest"
    | "r2-invest"
    | "r2-prices"
    | "r2-autumn"
    | "r3-invest"
    | "r5-invest";

export interface Moment {
    id: MomentId;
    label: string;
    round: number | null;
    season: Season | null;
    phase: string;
    objects: readonly ObjectId[];
    /**
     * What the clock announces when the moment starts, and the objects it talks
     * about. The note never opens them: it shows the player where they are.
     */
    news: { title: string; body: string; points: ObjectId[] } | null;
}

export const MOMENTS: readonly Moment[] = [
    {
        id: "before",
        label: "Before the start",
        round: null,
        season: null,
        phase: "Starting soon",
        objects: ["tablet", "welcome", "brochure"],
        news: {
            title: "Welcome",
            body: "Read the welcome card while the others join.",
            points: ["welcome"],
        },
    },
    {
        id: "r1-invest",
        label: "Round 1, investing",
        round: 1,
        season: null,
        phase: "Investment",
        objects: [
            "tablet",
            "accounts",
            "welcome",
            "brochure",
            "cards",
            "budget",
            "loan",
        ],
        news: {
            title: "Round 1 has started",
            body: "Choose your first facilities in the brochure.",
            points: ["brochure"],
        },
    },
    {
        id: "r2-invest",
        label: "Round 2, investing",
        round: 2,
        season: null,
        phase: "Investment",
        objects: [
            "tablet",
            "accounts",
            "welcome",
            "loan1",
            "newspaper",
            "brochure",
            "cards",
            "budget",
            "loan",
            "ballot",
        ],
        news: {
            title: "Round 2 has started",
            body: "There is a newspaper to read and a vote to cast.",
            points: ["newspaper", "ballot"],
        },
    },
    {
        id: "r2-prices",
        label: "Round 2, pricing",
        round: 2,
        season: "spring",
        phase: "Price setting",
        objects: [
            "tablet",
            "accounts",
            "welcome",
            "loan1",
            "loan2",
            "ballot2",
            "newspaper",
            "brochure",
            "cards",
            "prices",
        ],
        news: {
            title: "Price setting has started",
            body: "Set your prices for spring on the price sheet.",
            points: ["prices"],
        },
    },
    {
        // PROTOTYPE (#1593): spring and summer are settled, for the Accounts.
        id: "r2-autumn",
        label: "Round 2, autumn",
        round: 2,
        season: "autumn",
        phase: "Price setting",
        objects: [
            "tablet",
            "accounts",
            "welcome",
            "loan1",
            "loan2",
            "ballot2",
            "newspaper",
            "brochure",
            "cards",
            "prices",
        ],
        news: {
            title: "Autumn price setting has started",
            body: "Set your prices for autumn on the price sheet.",
            points: ["prices"],
        },
    },
    {
        id: "r3-invest",
        label: "Round 3, investing",
        round: 3,
        season: null,
        phase: "Investment",
        objects: [
            "tablet",
            "accounts",
            "welcome",
            "loan1",
            "news1",
            "loan2",
            "ballot2",
            "newspaper",
            "brochure",
            "cards",
            "budget",
        ],
        news: {
            title: "Round 3 has started",
            body: "A new newspaper is out.",
            points: ["newspaper"],
        },
    },
    {
        // PROTOTYPE (#1596): late in a session, for a full archive.
        id: "r5-invest",
        label: "Round 5, investing",
        round: 5,
        season: null,
        phase: "Investment",
        objects: [
            "tablet",
            "accounts",
            "welcome",
            ...PAST,
            "newspaper",
            "brochure",
            "cards",
            "budget",
        ],
        news: {
            title: "Round 5 has started",
            body: "A new newspaper is out.",
            points: ["newspaper"],
        },
    },
];

/** The Round a paper is filed under; 0 is before the start. */
export function roundOf(id: ObjectId, moment: Moment): number {
    if (isPast(id)) return pastRound(id);
    if (id === "welcome") return 0;
    const round = moment.round ?? 0;
    return id === "newspaper" ? round - 1 : round;
}

/** The papers of `moment` that were over before it began, oldest first. */
export const pastOf = (moment: Moment): ObjectId[] => [
    ...((moment.round ?? 0) >= 2 ? (["welcome"] as const) : []),
    ...moment.objects.filter(isPast),
];

/** What a paper on the desk in `before` is called in the next moment. */
export function becomes(id: ObjectId, before: Moment, next: Moment): ObjectId {
    if (next.objects.includes(id) && roundOf(id, before) === roundOf(id, next))
        return id;
    return (
        PAST.find(
            (past) =>
                kindOf(past) === id && pastRound(past) === roundOf(id, before),
        ) ?? id
    );
}

export interface Stage {
    width: number;
    height: number;
}

export interface Pose {
    /** The centre, in px on the desk. */
    x: number;
    y: number;
    rotate: number;
    scale: number;
}

/** [x %, y %, degrees, size] */
type Place = readonly [number, number, number, number?];

/**
 * Every object has a fixed place, and three trays say what they are for: the
 * inbox holds what the phase asks of the player, the fleet tray holds their
 * facilities, and the archive holds what is over.
 */
const PLACES: Record<Exclude<ObjectId, PastId>, Place> = {
    // The top row leaves the top left to the clock.
    tablet: [83, 29, 1],
    newspaper: [56.5, 29, -1],
    budget: [34, 25, 1],
    brochure: [64.4, 70.5, -1],
    loan: [78.2, 70, 1],
    ballot: [91, 71, -1],
    prices: [77.5, 70, 0],
    cards: [38.6, 80.5, 0],
    welcome: [7.5, 77, -5, 0.8],
    // Under the clock, by the archive: a record, like the archive.
    accounts: [10.5, 41, -2],
};

/** The trays, in % of the desk. */
export const INBOX = { left: 56, top: 44, width: 43, height: 53 };
export const FLEET = { left: 22.8, top: 61, width: 31.7, height: 36 };
export const ARCHIVE = { left: 1, top: 61, width: 20.3, height: 36 };

export function deskPose(
    moment: Moment,
    id: ObjectId,
    stage: Stage,
    answered: boolean,
): Pose {
    let place: Place = isPast(id) ? [12, 84, 3, 0.7] : PLACES[id];
    // Choosing facilities is a decision, so the brochure is in the inbox while
    // the player can buy. Otherwise it is there to read.
    if (id === "brochure" && moment.phase !== "Investment")
        place = [34, 26, -1, 0.9];
    if (id === "welcome" && moment.id === "before")
        place = [77.5, 70.5, -2, 1.3];
    if (answered)
        place = id === "loan" ? [13.5, 77, -3, 0.75] : [16.5, 80, 4, 0.75];
    const fit = Math.min(stage.width / 1280, stage.height / 720);
    return {
        x: (place[0] / 100) * stage.width,
        y: (place[1] / 100) * stage.height,
        rotate: place[2],
        scale: fit * (place[3] ?? 1),
    };
}

/** The room kept free above and below open objects: the clock's line. */
export const OPEN_AREA = { top: 68, bottom: 14 };

/* ------------------------------------------------------ the arc (#1595) */

/**
 * PROTOTYPE (#1595, #1619): three ways to lay out the desk. "Boxes" is the desk
 * with its three labelled trays. "Arc" has no trays: what the phase asks for
 * lies at the bottom centre, and everything else has a fixed place around it.
 * "Edge" is the arc without the cards: the fleet is held at the bottom edge of
 * the screen, the selection lies on the brochure, and the phase's tip is a
 * post-it under the clock.
 */
export type DeskLayout = "edge" | "arc" | "boxes";
export const DESK_LAYOUTS: Record<DeskLayout, string> = {
    edge: "Fleet at the edge",
    arc: "Arc",
    boxes: "Boxes",
};

/** The arc's cards: a fan of what the player owns, the selection's behind. */
export const ARC_CARDS_FACE = [300, 262] as const;

/** Objects outside the centre, from the left, over the top, to the right. */
const ARC_PLACES: Partial<Record<ObjectId, Place>> = {
    accounts: [10, 43, -7, 0.85],
    brochure: [36, 22.5, -4, 0.78],
    tablet: [65, 21, 4, 0.85],
    cards: [86.6, 71.5, 0, 1.08],
};

/**
 * The same with the fleet at the edge (#1619). What never moves is at the top.
 * Below it is what comes and goes: the post-it on the left, and on the right
 * the brochure, outside an Investment phase.
 */
const EDGE_PLACES: typeof ARC_PLACES = {
    accounts: [37, 20, -4, 0.95],
    tablet: [65, 21, 4, 0.85],
    brochure: [89.5, 62, 4, 0.85],
};

/** The order of the papers in the centre, from the left. */
const CENTRE_ORDER: readonly ObjectId[] = [
    "welcome",
    "newspaper",
    "brochure",
    "prices",
    "loan",
    "ballot",
];
/** Almost straight, but not lined up by a machine. */
const CENTRE_TILT: Partial<Record<ObjectId, number>> = {
    welcome: -1.5,
    newspaper: -1,
    brochure: 0.5,
    loan: 1.2,
    ballot: -0.8,
};
/** The newspaper is much wider than the other papers. */
const CENTRE_SIZE: Partial<Record<ObjectId, number>> = { newspaper: 0.85 };
/** The centre's room, in % of the desk, and the gap between its papers. */
const CENTRE = { left: 17.5, right: 73, y: 70, height: 48, gap: 16 };
/** Higher up when the fleet's cards show along the bottom edge. */
const CENTRE_OVER_FLEET = { left: 17.5, right: 82.5, y: 65, height: 45 };
const CENTRE_MAX_SCALE = 1.3;
/** So the selection, which hangs over the brochure's foot, clears the fleet. */
const CENTRE_MAX_SCALE_OVER_FLEET = 1.15;

export const fitOf = (stage: Stage) =>
    Math.min(stage.width / 1280, stage.height / 720);
/** How much of the fleet's cards shows along the bottom edge, in px. */
export const fleetPeek = (stage: Stage) => Math.round(50 * fitOf(stage));
/** Where the post-it with the tip is stuck, under the clock: [x %, y %, size]. */
export const POST_IT = [9.5, 44, 0.84] as const;

/**
 * PROTOTYPE (#1602): two ways to show more facilities than fit on the screen.
 * With pages, the brochure fits on the screen and its pages turn. As a long
 * page, it runs off the screen's bottom edge, and scrolling moves the whole
 * brochure up until its lower border is in view.
 */
export type BrochureMode = "pages" | "scroll";
export const BROCHURE_MODES: Record<BrochureMode, string> = {
    scroll: "Long page",
    pages: "Pages",
};

/** The measures of the open brochure, in px. */
export const BROCHURE = {
    /** The room above it for its handle, which is not part of the paper. */
    handle: 42,
    header: 66,
    /** Under the last row. */
    foot: 30,
    /** The tabs at its sides that turn the pages, when there are more. */
    turner: 64,
    side: 30,
    gapX: 18,
    gapY: 16,
    /** The price tag under a card, with the gap between them. */
    tag: 40,
};

export interface BrochureLayout {
    mode: BrochureMode;
    /** Beside another document, it shows one page instead of two. */
    onePage: boolean;
    /** The columns and rows of cards on one page. */
    cols: number;
    rows: number;
    /** The size of the cards, 1 being the real card. */
    zoom: number;
    /** The room each tab beside it takes, or 0 without tabs. */
    turner: number;
    width: number;
    height: number;
}

/**
 * At most two cards side by side on a page: three made the brochure too wide.
 * The most cards that fit while they stay readable, then the largest they can
 * be. `card` is the real card's size.
 */
export function brochureLayout(
    stage: Stage,
    card: { width: number; height: number },
    count: number,
    mode: BrochureMode,
    onePage: boolean,
    /** The selection lies beside it. */
    selecting: boolean,
    turner = 0,
): BrochureLayout {
    const { handle, header, foot, side, gapX, gapY, tag } = BROCHURE;
    const pages = onePage ? 1 : 2;
    const roomX =
        (stage.width -
            24 -
            2 * turner -
            (selecting ? SELECTION_WIDTH + SELECTION_GAP : 0)) /
        pages;
    const roomY =
        stage.height -
        OPEN_AREA.top -
        handle -
        OPEN_AREA.bottom -
        fleetPeek(stage);
    const smallest = 0.8;
    const largest = mode === "scroll" || onePage ? 0.9 : 1;
    const options = [2, 1].flatMap((cols) =>
        (mode === "scroll" ? [0] : [2, 1]).map((rows) => {
            const byWidth =
                (roomX - 2 * side - (cols - 1) * gapX) / cols / card.width;
            const byHeight =
                rows === 0
                    ? largest
                    : ((roomY - header - foot - (rows - 1) * gapY) / rows -
                          tag) /
                      card.height;
            return { cols, rows, zoom: Math.min(largest, byWidth, byHeight) };
        }),
    );
    const readable = options.filter(({ zoom }) => zoom >= smallest);
    const { cols, rows, zoom } =
        readable.length > 0
            ? readable.reduce((best, option) =>
                  option.cols * Math.max(1, option.rows) >
                  best.cols * Math.max(1, best.rows)
                      ? option
                      : best,
              )
            : options.reduce((best, option) =>
                  option.zoom > best.zoom ? option : best,
              );
    // Not everything fits: again, with room for the tabs.
    if (rows > 0 && turner === 0 && cols * rows * pages < count)
        return brochureLayout(
            stage,
            card,
            count,
            mode,
            onePage,
            selecting,
            BROCHURE.turner,
        );
    const shownRows = rows || Math.max(1, Math.ceil(count / (cols * pages)));
    return {
        mode,
        onePage,
        cols,
        rows: shownRows,
        zoom,
        turner,
        width:
            pages *
            Math.round(cols * card.width * zoom + (cols - 1) * gapX + 2 * side),
        height: Math.round(
            header +
                shownRows * (card.height * zoom + tag) +
                (shownRows - 1) * gapY +
                foot,
        ),
    };
}
/** The room for the selection beside the brochure. */
export const SELECTION_WIDTH = 250;
/** Between the brochure and the selection, clear of the paper's edges. */
export const SELECTION_GAP = 30;

/** The archive's pile, oldest first, in px at 1280x720. */
const PILE = [
    { x: -16, y: -30, rotate: -9 },
    { x: 14, y: -4, rotate: 6 },
    { x: -6, y: 26, rotate: -3 },
] as const;
const PILE_SIZE: Partial<Record<ObjectId, number>> = {
    newspaper: 0.62,
    welcome: 0.8,
};
/** The archive's middle, in % of the desk. */
const PILE_AT = { x: 8.5, y: 80 };

/** How many papers the pile shows. The open archive (#1596) shows them all. */
export const PILE_SHOWS = PILE.length;
/** The bottom middle of the archive's button, just above the pile. */
export const archiveButtonAt = (stage: Stage) => ({
    x: (PILE_AT.x / 100) * stage.width,
    y: (PILE_AT.y / 100) * stage.height - 112 * fitOf(stage),
});

export interface ArcPlace extends Pose {
    region: "centre" | "arc" | "archive";
    /** What lies on top of what. */
    z: number;
    /** Under the pile's three papers, only reached from the open archive. */
    buried: boolean;
}

/** `archived` is oldest first. */
export function arcPlaces(
    moment: Moment,
    stage: Stage,
    archived: readonly ObjectId[],
    edge: boolean,
): Partial<Record<ObjectId, ArcPlace>> {
    const row = edge ? CENTRE_OVER_FLEET : CENTRE;
    const fit = Math.min(stage.width / 1280, stage.height / 720);
    const places: Partial<Record<ObjectId, ArcPlace>> = {};
    const inCentre = CENTRE_ORDER.filter(
        (id) =>
            moment.objects.includes(id) &&
            !archived.includes(id) &&
            // Outside an Investment phase the brochure is only there to read.
            (id !== "brochure" || moment.phase === "Investment"),
    );

    for (const id of moment.objects) {
        const place = (edge ? EDGE_PLACES : ARC_PLACES)[id];
        if (!place || inCentre.includes(id)) continue;
        places[id] = {
            x: (place[0] / 100) * stage.width,
            y: (place[1] / 100) * stage.height,
            rotate: place[2],
            scale: fit * (place[3] ?? 1),
            region: "arc",
            z: 1,
            buried: false,
        };
    }

    // One row. All its papers shrink together once they no longer fit.
    const size = (id: ObjectId, side: 0 | 1) =>
        OBJECTS[id].face[side] * (CENTRE_SIZE[id] ?? 1);
    const gaps = CENTRE.gap * fit * Math.max(0, inCentre.length - 1);
    const natural = inCentre.reduce((sum, id) => sum + size(id, 0), 0);
    const tallest = Math.max(1, ...inCentre.map((id) => size(id, 1)));
    const room = ((row.right - row.left) / 100) * stage.width;
    const scale = Math.min(
        (edge ? CENTRE_MAX_SCALE_OVER_FLEET : CENTRE_MAX_SCALE) * fit,
        (room - gaps) / Math.max(1, natural),
        ((row.height / 100) * stage.height) / tallest,
    );
    const width = natural * scale + gaps;
    // In the middle of the screen, unless a long row would reach the cards.
    const middle = Math.min(
        stage.width / 2,
        (row.right / 100) * stage.width - width / 2,
    );
    let left = middle - width / 2;
    for (const id of inCentre) {
        const own = size(id, 0) * scale;
        places[id] = {
            x: left + own / 2,
            y: (row.y / 100) * stage.height,
            rotate: CENTRE_TILT[id] ?? 0,
            scale: scale * (CENTRE_SIZE[id] ?? 1),
            region: "centre",
            z: 2,
            buried: false,
        };
        left += own + CENTRE.gap * fit;
    }

    const pile = archived.filter((id) => moment.objects.includes(id));
    pile.forEach((id, index) => {
        const fromTop = pile.length - 1 - index;
        // A paper keeps its place in the pile while others land on it.
        const spot = PILE[index % PILE.length]!;
        places[id] = {
            x: (PILE_AT.x / 100) * stage.width + spot.x * fit,
            y: (PILE_AT.y / 100) * stage.height + spot.y * fit,
            rotate: spot.rotate,
            scale: fit * (PILE_SIZE[isPast(id) ? kindOf(id) : id] ?? 0.7),
            region: "archive",
            z: fromTop >= PILE.length ? 0 : 1 + PILE.length - fromTop,
            buried: fromTop >= PILE.length,
        };
    });
    return places;
}
