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

export type VariantKey = "A" | "B" | "C";
export const VARIANTS: { key: VariantKey; name: string }[] = [
    { key: "A", name: "Overhead" },
    { key: "B", name: "Back shelf" },
    { key: "C", name: "Desk steps back" },
];

export type MomentId = "before" | "r1-invest" | "r2-invest" | "r2-prices";

export interface Moment {
    id: MomentId;
    label: string;
    round: number | null;
    season: Season | null;
    phase: string;
    objects: readonly ObjectId[];
    /** What the clock announces when the moment starts. */
    news: { title: string; body: string; opens: ObjectId } | null;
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
            opens: "brochure",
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
            body: "The newspaper is out, and there is a vote.",
            opens: "newspaper",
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
            body: "Set your prices for spring.",
            opens: "prices",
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

const PLACES: Record<VariantKey, Record<ObjectId, Place>> = {
    A: {
        tablet: [27, 34, -2],
        newspaper: [15, 80, -5],
        welcome: [6, 56, 8],
        brochure: [50, 35, 2],
        cards: [45, 84, 0],
        budget: [66, 81, 3],
        loan: [65, 38, -3],
        ballot: [81, 66, 4],
        prices: [57, 44, 2],
    },
    B: {
        tablet: [19, 48, -1],
        newspaper: [18, 86, -2],
        welcome: [9, 11, -2, 0.75],
        brochure: [41, 47, 1],
        cards: [43, 86, 0],
        budget: [63, 84, 1],
        loan: [56, 47, -1],
        ballot: [70, 47, 1],
        prices: [57, 52, 1],
    },
    C: {
        tablet: [21, 32, 0],
        newspaper: [21, 78, 0],
        welcome: [6, 62, 0],
        brochure: [43, 33, 0],
        cards: [46, 80, 0],
        budget: [65, 79, 0],
        loan: [59, 33, 0],
        ballot: [75, 33, 0],
        prices: [63, 48, 0],
    },
};

/** Objects out of the way, half off the desk or put away on the shelf. */
const TUCKED: Record<VariantKey, Partial<Record<ObjectId, Place>>> = {
    A: { brochure: [99, 74, -8], cards: [45, 100, 0] },
    B: { brochure: [22, 11, 0, 0.55], cards: [43, 100, 0] },
    C: { brochure: [92, 8, 0], cards: [46, 99, 0] },
};

/** B's tray for answered papers, in %. */
export const TRAY = { x: 88, y: 62 };

export const isTucked = (id: ObjectId, moment: Moment) =>
    (moment.id === "before" || moment.id === "r2-prices") &&
    (id === "brochure" || id === "cards");

export function deskPose(
    variant: VariantKey,
    moment: Moment,
    id: ObjectId,
    stage: Stage,
    answered: boolean,
): Pose {
    let place = PLACES[variant][id];
    if (isTucked(id, moment)) place = TUCKED[variant][id] ?? place;
    // Before the first newspaper, the welcome card has the middle of the desk.
    if (id === "welcome" && moment.id === "before")
        place = [56, 52, variant === "C" ? 0 : 3, 1.3];
    if (variant === "B" && answered)
        place =
            id === "loan"
                ? [TRAY.x, TRAY.y - 1, -2, 0.8]
                : [TRAY.x, TRAY.y + 2, 3, 0.8];
    const fit = Math.min(stage.width / 1280, stage.height / 720);
    return {
        x: (place[0] / 100) * stage.width,
        y: (place[1] / 100) * stage.height,
        rotate: place[2],
        scale: fit * (place[3] ?? 1),
    };
}

export const BAND_HEIGHT = 116;

/** C, once something is open: the objects in a row along the bottom. */
export function bandPoses(
    ids: readonly ObjectId[],
    stage: Stage,
): Partial<Record<ObjectId, Pose>> {
    const poses: Partial<Record<ObjectId, Pose>> = {};
    let x = 20;
    for (const id of ids) {
        const [w, h] = OBJECTS[id].face;
        const scale = Math.min(84 / h, 124 / w);
        poses[id] = {
            x: x + (w * scale) / 2,
            y: stage.height - BAND_HEIGHT / 2,
            rotate: 0,
            scale,
        };
        x += w * scale + 16;
    }
    return poses;
}

/** The room kept free above and below open objects. */
export const OPEN_AREA: Record<VariantKey, { top: number; bottom: number }> = {
    A: { top: 68, bottom: 14 },
    B: { top: 128, bottom: 14 },
    C: { top: 14, bottom: BAND_HEIGHT + 10 },
};
