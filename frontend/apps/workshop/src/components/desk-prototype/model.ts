/**
 * PROTOTYPE (#1458, #1575) — throwaway. The desk's objects, the moments of a
 * session it can be seen in, and where each variant puts each object.
 *
 * The moment is faked by the prototype's bar; only the tablet, the newspaper,
 * the catalog and the fleet read the demo Run. Nothing is sent to the server.
 */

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

export type ObjectId =
    | "tablet"
    | "newspaper"
    | "oldnews"
    | "welcome"
    | "brochure"
    | "cards"
    | "budget"
    | "loan"
    | "ballot"
    | "prices";

export const OBJECTS: Record<ObjectId, ObjectSpec> = {
    tablet: { name: "Tablet", key: "t", face: [330, 232], open: [860, 700] },
    newspaper: {
        name: "Newspaper",
        key: "n",
        face: [270, 190],
        open: [900, 900],
    },
    oldnews: {
        name: "Last Round's newspaper",
        key: "o",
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
    cards: { name: "Cards", key: "c", face: [320, 150], open: [720, 440] },
    budget: { name: "Budget", key: "u", face: [150, 186], open: [340, 460] },
    loan: { name: "Loan offer", key: "l", face: [160, 200], open: [420, 410] },
    ballot: { name: "Ballot", key: "v", face: [160, 200], open: [440, 460] },
    prices: {
        name: "Price sheet",
        key: "p",
        face: [200, 256],
        open: [376, 640],
    },
};

export const OBJECT_IDS = Object.keys(OBJECTS) as ObjectId[];

export type VariantKey = "D" | "E";
export const VARIANTS: { key: VariantKey; name: string }[] = [
    { key: "D", name: "Inbox and archive" },
    { key: "E", name: "Work mat" },
];

export type MomentId =
    | "before"
    | "r1-invest"
    | "r2-invest"
    | "r2-prices"
    | "r3-invest";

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
        news: null,
    },
    {
        id: "r1-invest",
        label: "Round 1, investing",
        round: 1,
        season: null,
        phase: "Investment",
        objects: ["tablet", "welcome", "brochure", "cards", "budget", "loan"],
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
            "welcome",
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
            "welcome",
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
        id: "r3-invest",
        label: "Round 3, investing",
        round: 3,
        season: null,
        phase: "Investment",
        objects: [
            "tablet",
            "welcome",
            "oldnews",
            "newspaper",
            "brochure",
            "cards",
            "budget",
            "loan",
        ],
        news: {
            title: "Round 3 has started",
            body: "A new newspaper is out.",
            points: ["newspaper"],
        },
    },
];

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
 * D: every object has one fixed place, and the desk's two trays say what they
 * are for. The inbox holds what waits for the player; the archive holds what is
 * over: answered papers, the welcome card, old newspapers.
 */
const TRAYS: Record<ObjectId, Place> = {
    tablet: [26, 31, -1],
    brochure: [50, 33, 1],
    budget: [66, 34, -1],
    newspaper: [35, 79, -2],
    cards: [60, 81, 0],
    loan: [83.8, 51, -2],
    ballot: [92, 78, 2],
    prices: [88, 62, 0, 1.05],
    welcome: [8, 77, -5, 0.8],
    oldnews: [13, 84, 3, 0.72],
};

/**
 * E: the mat in the middle holds what this phase asks of the player. Things to
 * look at lie around it, and what is over is pushed to the bottom left corner.
 */
const MAT: Record<ObjectId, Place> = {
    tablet: [13, 23, -1],
    newspaper: [12, 59, 2],
    brochure: [36, 32, 0],
    loan: [52, 30, 0],
    ballot: [66, 30, 0],
    cards: [42, 76, 0],
    budget: [64, 75, 0],
    prices: [51.5, 49, 0, 1.35],
    welcome: [5, 96, -5, 0.85],
    oldnews: [13, 99, 3, 0.8],
};
const OFF_THE_MAT: Partial<Record<ObjectId, Place>> = {
    brochure: [90, 50, 3],
    cards: [89, 85, 0, 0.9],
};

/** The regions drawn on the desk, in % of it. */
export const INBOX = { left: 77, top: 33, width: 22, height: 60 };
export const ARCHIVE = { left: 1.2, top: 61, width: 21, height: 36 };
export const MAT_AREA = { left: 26, top: 5, width: 51, height: 90 };
export const CORNER = { left: 0, top: 86, width: 24, height: 14 };

/** What the phase asks of the player: E's mat. */
export const onMat = (id: ObjectId, moment: Moment) =>
    moment.phase === "Investment"
        ? ["brochure", "cards", "budget", "loan", "ballot"].includes(id)
        : moment.phase === "Price setting"
          ? id === "prices"
          : id === "welcome";

export function deskPose(
    variant: VariantKey,
    moment: Moment,
    id: ObjectId,
    stage: Stage,
    answered: boolean,
): Pose {
    let place = variant === "D" ? TRAYS[id] : MAT[id];
    if (variant === "E" && !onMat(id, moment)) place = OFF_THE_MAT[id] ?? place;
    // Before the start, the welcome card is the thing to read.
    if (id === "welcome" && moment.id === "before")
        place = variant === "D" ? [88, 62, -2, 1.3] : [51.5, 50, 0, 1.9];
    if (answered)
        place =
            variant === "D"
                ? id === "loan"
                    ? [15, 76, -3, 0.75]
                    : [18.5, 80, 4, 0.75]
                : id === "loan"
                  ? [17, 97, -3, 0.75]
                  : [21, 98, 4, 0.75];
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
