/**
 * PROTOTYPE (#1458, #1575, #1595) — throwaway. The Workshop's home screen as a
 * desk seen from above, in two layouts. The arc (#1595) has no trays: what the
 * phase asks for lies at the bottom centre, the rest around it, and papers move
 * when the phase changes. The other has three trays: the inbox holds what the
 * phase asks of the player, the fleet tray holds their facilities, and the
 * archive holds what is over. Everything else has a fixed place between them.
 *
 * During an Investment phase the fleet tray splits, and its right half holds
 * the hand. When the phase ends, the divider goes and the hand joins the
 * fleet.
 *
 * One rule decides what a click does. While the desk is dimmed, a click
 * anywhere outside the open object puts it down. While the desk is lit, objects
 * can be picked up. Sliding an open object to a side lights the desk again, and
 * the next object picked up shares the screen with it.
 *
 * Keys: each object's letter picks it up or puts it down, Escape puts
 * everything down, Shift with ← or → slides an object to that side.
 */

import { Money } from "@energetica/ui/components/money";
import { cn } from "@energetica/ui/lib/utils";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import {
    ArchiveButton,
    type ArchiveState,
    ArchiveView,
} from "@/components/desk-prototype/archive";
import {
    Clock,
    type ClockProps,
    PostIt,
} from "@/components/desk-prototype/clock";
import {
    CARD,
    HeldMoney,
    SelectionColumn,
    TopBudget,
    BUSY_FLEET,
    BUSY_HAND,
    withExtraFacilities,
} from "@/components/desk-prototype/facility-objects";
import { Fleet, type FleetState } from "@/components/desk-prototype/fleet-fan";
import {
    ARC_CARDS_FACE,
    type ArcPlace,
    arcPlaces,
    ARCHIVE,
    ARCHIVE_KEY,
    BAND,
    becomes,
    BROCHURE,
    type BrochureLayout,
    brochureLayout,
    type DeskLayout,
    OBJECT_IDS,
    type CardsVariant,
    type MoneyVariant,
    MOMENTS,
    deskPose,
    fitOf,
    FLEET,
    fleetPeek,
    isUpright,
    INBOX,
    isPast,
    kindOf,
    type Moment,
    type ObjectId,
    OBJECTS,
    OPEN_AREA,
    openSize,
    pastOf,
    PILE_SHOWS,
    type Pose,
    POST_IT,
    roundOf,
    SELECTION_GAP,
    SELECTION_WIDTH,
    type Stage,
} from "@/components/desk-prototype/model";
import {
    answerOf,
    BALLOT_WORDS,
    Contents,
    type Counts,
    entries,
    Face,
    type FacilityId,
    type Game,
    LOAN,
    LOAN_WORDS,
    panelClass,
} from "@/components/desk-prototype/objects";
import {
    type Frame,
    type OpenItem,
    OpenObject,
    PEEK,
    type Side,
} from "@/components/desk-prototype/open-object";
import {
    type SheetState,
    type SheetVariant,
    START_SHEET,
} from "@/components/desk-prototype/price-sheet";
import {
    TABLET_START,
    type TabletState,
} from "@/components/desk-prototype/tablet";
import { Wood } from "@/components/desk-prototype/wood/wood";
import { type NavPosition, useNavAt } from "@/components/nav-prototype/use-nav";
import { NOW_PULSE_KEYFRAMES } from "@/components/nav-prototype/variant-d";
import {
    useWorkshopFacilities,
    useWorkshopFleet,
    useWorkshopSelection,
} from "@/hooks/use-workshop";

export type Backdrop = "none" | "dim" | "blur";

export const PHASE_MS = 3 * 60_000;

const KEYFRAMES = `
${NOW_PULSE_KEYFRAMES}
@keyframes desk-land { from { opacity: 0; transform: translateY(-26px) scale(1.12); } }
@keyframes desk-fade { from { opacity: 0; } }
@keyframes desk-peel {
    0% { transform: perspective(700px); }
    35% { transform: perspective(700px) translateY(-6px) rotateX(48deg) rotate(-3deg); opacity: 1; }
    100% { transform: perspective(700px) translate(90px, 170px) rotateX(20deg) rotate(38deg) scale(0.85); opacity: 0; }
}
@keyframes desk-arrive { from { transform: translateY(110vh) rotate(9deg); } }
@keyframes desk-stamp { from { opacity: 0; transform: scale(2.2); } }
@keyframes desk-boot { from { transform: scaleX(0); } }
@keyframes desk-join { from { opacity: 0; transform: scale(0.9); } }
@keyframes desk-join-fleet { 70% { opacity: 1; } to { opacity: 0; } }
@keyframes desk-chrome { 0%, 60% { opacity: 0; } }
[data-radix-popper-content-wrapper] { z-index: 600 !important; }
[data-slot="dialog-overlay"], [data-slot="dialog-content"] { z-index: 600; }
@keyframes desk-page { from { opacity: 0; transform: translateY(-60%) rotate(-5deg); } }
@keyframes desk-news { from { opacity: 0; transform: translateY(-10px); } }
@keyframes desk-ring {
    0%, 100% { transform: rotate(0); }
    15%, 45%, 75% { transform: rotate(-3deg); }
    30%, 60%, 90% { transform: rotate(3deg); }
}
@keyframes desk-wave {
    0%, 60%, 100% { transform: rotate(0); }
    12%, 36% { transform: rotate(-5deg); }
    24%, 48% { transform: rotate(5deg); }
}
@keyframes desk-nag { 0%, 100% { transform: translateX(0); } 50% { transform: translateX(5px); } }`;

const NEWS_FONTS =
    "https://fonts.googleapis.com/css2?family=UnifrakturMaguntia&family=Playfair+Display:wght@900&family=Barlow+Condensed:wght@500;600;800&display=swap";

const MARGIN = 12;
/** Objects this narrow keep their width when two share the screen. */
const NARROW = 460;
const DEFAULT_STAGE: Stage = { width: 1280, height: 720 };

const ARC_MOVE_MS = 650;
/** Papers that are done with once they have been read. */
const TO_READ: readonly ObjectId[] = ["welcome", "newspaper"];
/** A new Round's paper is another paper, not last Round's coming back. */
const keyOf = (id: ObjectId, moment: Moment) =>
    isPast(id)
        ? `${kindOf(id)}-${roundOf(id, moment)}`
        : id === "newspaper" || id === "loan" || id === "ballot"
          ? `${id}-${roundOf(id, moment)}`
          : id;

/** Where each open object goes: alone, side by side, or slid aside. */
function framesOf(
    active: OpenItem[],
    stage: Stage,
    variant: CardsVariant,
    sheet: SheetVariant,
    edge: boolean,
    /** The selection lies beside the brochure. */
    selecting: boolean,
    book: BrochureLayout,
): Partial<Record<ObjectId, Frame>> {
    // Open objects end above the tops of the fleet's cards.
    const bottom = OPEN_AREA.bottom + (edge ? fleetPeek(stage) : 0);
    const room = stage.height - OPEN_AREA.top - bottom;
    const sizes = active.map(({ id }) => {
        const [width, height] =
            id === "tablet"
                ? tabletSize(room, active.length === 2)
                : id === "brochure" && edge
                  ? [book.width, book.height]
                  : openSize(id, variant, sheet);
        return {
            width: Math.min(width, stage.width - 2 * MARGIN),
            height: id === "brochure" && edge ? height : Math.min(height, room),
        };
    });
    const frames: Partial<Record<ObjectId, Frame>> = {};
    if (selecting && active.length === 1 && active[0]!.id === "brochure") {
        const beside = SELECTION_WIDTH + SELECTION_GAP;
        return {
            brochure: {
                left: (stage.width - book.width - beside) / 2,
                top: bookTop(book, room),
                width: book.width,
                height: book.height,
            },
        };
    }
    const brochure = active.find((item) => item.id === "brochure");
    if (brochure && active.some((item) => item.id === "cards"))
        return pairFrames(stage, variant, brochure.side === "right");
    const put = (index: number, left: number, width: number) => {
        const height = sizes[index]!.height;
        frames[active[index]!.id] = {
            left,
            top:
                edge && active[index]!.id === "brochure"
                    ? bookTop(book, room)
                    : OPEN_AREA.top + (room - height) / 2,
            width,
            height,
        };
    };
    if (active.length === 1) {
        const { width } = sizes[0]!;
        const { aside, side } = active[0]!;
        put(
            0,
            !aside
                ? (stage.width - width) / 2
                : side === "left"
                  ? PEEK - width
                  : stage.width - PEEK,
            width,
        );
    } else if (active.length === 2) {
        const left = active[0]!.side === "left" ? 0 : 1;
        const right = 1 - left;
        const available = stage.width - 3 * MARGIN;
        let widthLeft = sizes[left]!.width;
        let widthRight = sizes[right]!.width;
        if (widthLeft + widthRight > available) {
            const keeps = (index: number, width: number) =>
                width <= NARROW ||
                (edge && active[index]!.id === "brochure") ||
                // A tablet that is taller than wide has the width it wants.
                (active[index]!.id === "tablet" &&
                    width < sizes[index]!.height);
            if (keeps(right, widthRight)) widthLeft = available - widthRight;
            else if (keeps(left, widthLeft)) widthRight = available - widthLeft;
            else widthLeft = widthRight = available / 2;
        }
        const start = (stage.width - widthLeft - widthRight - MARGIN) / 2;
        put(left, start, widthLeft);
        put(right, start + widthLeft + MARGIN, widthRight);
    }
    return frames;
}

/**
 * The size the tablet would like. Beside another document it is taller than
 * wide, but on a low screen it takes all the width it can get there. Which way
 * it is turned follows from the size it ends up with (`isUpright`).
 */
function tabletSize(room: number, shared: boolean): [number, number] {
    if (shared && room >= 640) {
        const height = Math.min(room, 900);
        return [Math.min(700, Math.round(height * 0.9)), height];
    }
    const height = Math.min(room, 760);
    return [Math.min(1180, Math.round(height * 1.8)), height];
}

/** In the middle under its handle, or from the top down if it is too tall. */
const bookTop = (book: BrochureLayout, room: number) =>
    OPEN_AREA.top +
    BROCHURE.handle +
    Math.max(0, (room - BROCHURE.handle - book.height) / 2);

/** The brochure and the cards, open together. */
function pairFrames(
    stage: Stage,
    variant: CardsVariant,
    swapped: boolean,
): Partial<Record<ObjectId, Frame>> {
    const { top } = OPEN_AREA;
    const height = Math.min(stage.height - top - OPEN_AREA.bottom, 760);
    if (variant === "B") {
        const width = Math.min(1256, stage.width - 2 * MARGIN);
        const left = (stage.width - width) / 2;
        return {
            brochure: {
                left,
                top,
                width,
                height: stage.height - top - BAND - MARGIN,
            },
            cards: { left, top: stage.height - BAND, width, height: BAND },
        };
    }
    // Two columns, one a page, so the brochure's fold runs between them.
    const columns = 2;
    const cards =
        variant === "C"
            ? 250
            : Math.min(760, stage.width - 3 * MARGIN - columns * 256 - 52);
    const brochure =
        variant === "C"
            ? Math.min(1000, stage.width - 3 * MARGIN - cards)
            : columns * 256 + 52;
    const start = (stage.width - brochure - cards - MARGIN) / 2;
    return {
        brochure: {
            left: swapped ? start + cards + MARGIN : start,
            top,
            width: brochure,
            height,
        },
        cards: {
            left: swapped ? start : start + brochure + MARGIN,
            top,
            width: cards,
            height,
        },
    };
}

export function Desk({
    moment,
    phaseStart,
    backdrop,
    reduced,
    variant,
    sheetVariant,
    busy,
    loanOnBudget,
    budgetOnTop,
    phaseOver,
    money,
    layout,
}: {
    moment: Moment;
    /** When the moment's (fake) timer started. */
    phaseStart: number;
    backdrop: Backdrop;
    reduced: boolean;
    variant: CardsVariant;
    sheetVariant: SheetVariant;
    /** A large fleet and hand, to test the overlapping. */
    busy: boolean;
    loanOnBudget: boolean;
    /** The money is beside the clock, not a paper on the desk. */
    budgetOnTop: boolean;
    /** The timer just ended: the hand is bought, and flips. */
    phaseOver: boolean;
    money: MoneyVariant;
    layout: DeskLayout;
}) {
    const arc = layout !== "boxes";
    /** The cards are not on the desk: the fleet is at the screen's edge. */
    const edge = layout === "edge";
    const [fleetState, setFleetState] = useState<FleetState>("down");
    /** All the past papers, over the desk (#1596). */
    const [archive, setArchive] = useState<ArchiveState>("down");
    const closeArchive = () =>
        setArchive((state) => (state === "open" ? "closing" : state));
    const stageRef = useRef<HTMLDivElement>(null);
    const [stage, setStage] = useState<Stage | null>(null);
    useLayoutEffect(() => {
        const element = stageRef.current;
        if (!element) return;
        const observer = new ResizeObserver(() =>
            setStage({
                width: element.clientWidth,
                height: element.clientHeight,
            }),
        );
        observer.observe(element);
        return () => observer.disconnect();
    }, []);

    // The answered paper puts itself down once its stamp has been seen.
    const putDownLater = useRef<(id: ObjectId) => void>(() => {});
    const base = useGame(moment, busy, loanOnBudget, (id) =>
        setTimeout(() => putDownLater.current(id), 900),
    );
    const investing = moment.phase === "Investment";
    /**
     * While the player can buy, the selection lies beside the open brochure, so
     * the brochure cannot share the screen with another document.
     */
    const selecting = edge && investing;
    const late = useLate(phaseStart, moment);

    const [items, setItems] = useState<OpenItem[]>([]);
    const [newsFor, setNewsFor] = useState<Moment["id"] | null>(
        edge && moment.news ? moment.id : null,
    );
    const [pointing, setPointing] = useState(false);

    const active = items.filter((item) => item.closing === null);
    // One page as soon as it shares the screen, also on its way down.
    const brochure = brochureLayout(
        stage ?? DEFAULT_STAGE,
        CARD,
        base.facilities.filter((facility) => facility.for_sale).length,
        items.some((item) => item.id === "brochure" && item.side !== null),
        selecting,
    );
    const frames = framesOf(
        active,
        stage ?? DEFAULT_STAGE,
        variant,
        sheetVariant,
        edge,
        selecting,
        brochure,
    );
    const paired =
        active.some((item) => item.id === "brochure") &&
        active.some((item) => item.id === "cards");
    const tabletFrame =
        items.find((item) => item.id === "tablet")?.closing ?? frames.tablet;
    const game: Game & { toggleReady: () => void } = {
        ...base,
        portrait: tabletFrame !== undefined && isUpright(tabletFrame),
        ready: base.ready || phaseOver,
        variant,
        sheetVariant,
        paired,
        reduced,
        budgetOnTop,
        money,
        arc,
        edge,
        openBeside,
        brochure,
    };
    const aside = active.find((item) => item.aside);
    const compact = active.length > 0;
    /** The desk is dimmed, and a click on it puts everything down. */
    const blocked = compact && !aside;

    // The arc (#1595). What is over, oldest first: papers join it as they are
    // put down, once they are read or answered.
    const [read, setRead] = useState<ObjectId[]>([]);
    const longOver = pastOf(moment);
    const over = items.filter(
        ({ id, closing }) =>
            closing !== null &&
            !read.includes(id) &&
            !longOver.includes(id) &&
            (TO_READ.includes(id) || answerOf(game, id) !== null),
    );
    if (over.length > 0) setRead([...read, ...over.map(({ id }) => id)]);
    // `read` keeps the order papers were put down in, also over the Rounds.
    // Papers from before the player's first moment here lie under those.
    const archived = [...longOver.filter((id) => !read.includes(id)), ...read];
    /** The pile shows the last few; past that, a button opens them all. */
    const filed = arc && archived.length > PILE_SHOWS;
    /** Papers of the last phase, on their way off the desk. */
    const [leaving, setLeaving] = useState<
        { id: ObjectId; key: string; place: ArcPlace }[]
    >([]);
    useEffect(() => {
        if (leaving.length === 0) return;
        const id = setTimeout(() => setLeaving([]), ARC_MOVE_MS);
        return () => clearTimeout(id);
    }, [leaving]);
    const places = arcPlaces(moment, stage ?? DEFAULT_STAGE, archived, edge);

    // A new moment: whatever left the desk is gone, and the clock says so.
    const [seenMoment, setSeenMoment] = useState(moment);
    if (seenMoment.id !== moment.id) {
        setSeenMoment(moment);
        const lastPlaces = arcPlaces(
            seenMoment,
            stage ?? DEFAULT_STAGE,
            archived,
            edge,
        );
        const onDesk = moment.objects.map((id) => keyOf(id, moment));
        setLeaving(
            arc
                ? seenMoment.objects.flatMap((id) => {
                      const place = lastPlaces[id];
                      return place?.region === "centre" &&
                          // An unanswered paper goes to the archive instead.
                          !onDesk.includes(keyOf(id, seenMoment)) &&
                          !items.some((item) => item.id === id)
                          ? [{ id, key: keyOf(id, seenMoment), place }]
                          : [];
                  })
                : [],
        );
        // The next moment keeps the pile's order, with whatever is over now on
        // top. A jump back in the prototype's bar starts the pile again.
        const forward =
            MOMENTS.findIndex((m) => m.id === moment.id) ===
            MOMENTS.findIndex((m) => m.id === seenMoment.id) + 1;
        const kept = read
            .map((id) => becomes(id, seenMoment, moment))
            .filter((id) => moment.objects.includes(id));
        const before = pastOf(seenMoment);
        setRead(
            forward
                ? [
                      ...before.filter((id) => !kept.includes(id)),
                      ...kept,
                      ...pastOf(moment).filter(
                          (id) => !kept.includes(id) && !before.includes(id),
                      ),
                  ]
                : [],
        );
        const open = items
            .filter((item) => moment.objects.includes(item.id))
            .map((item) => ({ ...item, filed: false }));
        const shared = open.length > 1 || open.some((item) => item.aside);
        const left =
            selecting && shared
                ? open.filter((item) => item.id !== "brochure")
                : open;
        setItems(left.length === 1 ? left.map(alone) : left);
        setNewsFor(moment.news ? moment.id : null);
        setPointing(false);
        setFleetState("down");
        setArchive("down");
    }

    const poseOf = (id: ObjectId): Pose =>
        (arc && places[id]) ||
        deskPose(
            moment,
            id,
            stage ?? DEFAULT_STAGE,
            answerOf(game, id) !== null,
        );

    /** Puts some objects down; one left over has the screen to itself. */
    function putDown(gone: (item: OpenItem) => boolean) {
        const staying = active.filter((item) => !gone(item));
        setItems(
            items.map((item) => {
                if (item.closing) return item;
                if (gone(item))
                    return { ...item, closing: frames[item.id] ?? null };
                return staying.length === 1 && !item.aside ? alone(item) : item;
            }),
        );
    }
    useEffect(() => {
        putDownLater.current = (id) => putDown((item) => item.id === id);
    });

    function slide(id: ObjectId, side: Side | null) {
        if (selecting && id === "brochure" && side) return;
        // Something to put next to it is picked up from the desk.
        if (side) closeArchive();
        setItems(
            items.map((item) => {
                if (item.closing) return item;
                if (item.id === id)
                    return { ...item, side, aside: side !== null };
                // Sliding one of two aside makes room for another partner.
                return { ...item, closing: frames[item.id] ?? null };
            }),
        );
    }

    /**
     * Opens `id` beside `from`, on the side it lies on the desk, so the two
     * keep their places relative to each other; anything else open is put down.
     * A link on one object to another uses it.
     */
    function openBeside(id: ObjectId, from: ObjectId) {
        if (edge && id === "cards") return setFleetState("open");
        if (active.some((item) => item.id === id)) return;
        closeArchive();
        const source = items.find((item) => item.id === from);
        const before = items.find((item) => item.id === id);
        const newSide: Side = poseOf(id).x < poseOf(from).x ? "left" : "right";
        setItems([
            ...items
                .filter((item) => item.id !== id && item.id !== from)
                .map((item) => ({
                    ...item,
                    closing: item.closing ?? frames[item.id] ?? null,
                })),
            ...(source
                ? [{ ...source, side: opposite(newSide), aside: false }]
                : []),
            {
                id,
                side: source ? newSide : null,
                aside: false,
                closing: null,
                from: before?.from ?? poseOf(id),
            },
        ]);
    }

    /** `shelf` is its place in the open archive, if it is taken from there. */
    function pickUp(id: ObjectId, shelf?: Pose) {
        if (moment.news?.points.includes(id)) {
            setNewsFor(null);
            setPointing(false);
        }
        if (active.some((item) => item.id === id)) return slide(id, null);
        // Alone, it goes back to the archive, which stays open behind it.
        const filed = shelf !== undefined && !aside;
        if (!filed) closeArchive();
        // While the player can buy, the brochure and the cards come together,
        // unless something else is waiting at the side.
        if (
            !edge &&
            investing &&
            !aside &&
            (id === "brochure" || id === "cards")
        ) {
            const open = (one: "brochure" | "cards", side: Side): OpenItem => ({
                id: one,
                side,
                aside: false,
                closing: null,
                from: items.find((i) => i.id === one)?.from ?? poseOf(one),
            });
            return setItems([
                ...items
                    .filter((i) => i.id !== "brochure" && i.id !== "cards")
                    .map((i) => ({
                        ...i,
                        closing: i.closing ?? frames[i.id] ?? null,
                    })),
                // The same order as on the desk: the arc has the cards right.
                open("cards", arc ? "right" : "left"),
                open("brochure", arc ? "left" : "right"),
            ]);
        }
        // Alone, whatever was slid aside.
        if (selecting && id === "brochure")
            return setItems([
                ...items
                    .filter((item) => item.id !== id)
                    .map((item) => ({
                        ...item,
                        closing: item.closing ?? frames[item.id] ?? null,
                    })),
                {
                    id,
                    side: null,
                    aside: false,
                    closing: null,
                    from:
                        items.find((item) => item.id === id)?.from ??
                        poseOf(id),
                },
            ]);
        // Next to the one slid aside, which comes back. From the keyboard, a
        // third object takes the second one's place, and without an object
        // slid aside the new one takes the old one's place.
        const partner = aside ?? (active.length === 2 ? active[0] : undefined);
        const side: Side | null = partner
            ? partner.side === "left"
                ? "right"
                : "left"
            : null;
        const before = items.find((item) => item.id === id);
        setItems([
            ...items
                .filter((item) => item.id !== id)
                .map((item) => {
                    if (item.closing) return item;
                    if (item.id === partner?.id)
                        return { ...item, aside: false };
                    return { ...item, closing: frames[item.id] ?? null };
                }),
            {
                id,
                side,
                aside: false,
                closing: null,
                from: shelf ?? before?.from ?? poseOf(id),
                filed,
            },
        ]);
    }

    /** Puts down what is open, but not what waits at a side. */
    function openArchive() {
        putDown((item) => !item.aside);
        setArchive("open");
    }

    useKeys((event) => {
        // The open fleet covers the rest, so the keys only close it.
        if (fleetState === "open") {
            if (event.key === "Escape" || event.key.toLowerCase() === "c")
                setFleetState("closing");
            return;
        }
        // One layer at a time: the paper, then the archive behind it.
        if (event.key === "Escape")
            return archive === "open" && !blocked
                ? closeArchive()
                : putDown(() => true);
        const last = active.at(-1);
        if (event.shiftKey && last && event.key.startsWith("Arrow")) {
            const side: Side | null =
                event.key === "ArrowLeft"
                    ? "left"
                    : event.key === "ArrowRight"
                      ? "right"
                      : null;
            if (!side) return;
            // Away from its side brings it back; with two, picks that side's.
            if (last.aside)
                return last.side === side ? undefined : slide(last.id, null);
            const target = active.find((item) => item.side === side) ?? last;
            return slide(target.id, side);
        }
        if (event.metaKey || event.ctrlKey || event.altKey) return;
        if (event.key.toLowerCase() === ARCHIVE_KEY && filed) {
            if (archive === "open") {
                putDown((item) => !item.aside);
                closeArchive();
            } else openArchive();
            return;
        }
        const id = moment.objects.find(
            (candidate) => OBJECTS[candidate].key === event.key.toLowerCase(),
        );
        if (!id || (arc && places[id]?.buried)) return;
        if (edge && id === "cards")
            return entries(game.fleet).length > 0
                ? setFleetState("open")
                : undefined;
        const item = active.find((candidate) => candidate.id === id);
        if (item && !item.aside) putDown((other) => other.id === id);
        else pickUp(id);
    });

    // In a fixed order, since moving an element in the page restarts its
    // animations.
    const shown: {
        id: ObjectId;
        key: string;
        place: ArcPlace | null;
        gone: boolean;
    }[] = arc
        ? [
              ...moment.objects
                  // No cards yet: an empty place shows nothing.
                  .filter((id) => id !== "cards" || (!edge && hasCards(game)))
                  .map((id) => ({
                      id,
                      key: keyOf(id, moment),
                      place: places[id] ?? null,
                      gone: false,
                  })),
              ...leaving.map(({ id, key, place }) => ({
                  id,
                  key,
                  place: {
                      ...place,
                      y: (stage ?? DEFAULT_STAGE).height * 1.4,
                      rotate: place.rotate - 8,
                  },
                  gone: true,
              })),
          ].sort((a, b) => OBJECT_IDS.indexOf(a.id) - OBJECT_IDS.indexOf(b.id))
        : moment.objects.map((id) => ({
              id,
              key: id,
              place: null,
              gone: false,
          }));

    return (
        <div
            ref={stageRef}
            // The long brochure also scrolls with the pointer beside it.
            onWheel={(event) => {
                const target = event.target as HTMLElement;
                if (target.closest("[role=dialog]") || fleetState !== "down")
                    return;
                event.currentTarget
                    .querySelector("[data-desk-scroller]")
                    ?.scrollBy(0, event.deltaY);
            }}
            className={cn(
                "relative min-h-0 flex-1 overflow-clip bg-[#86a07a] select-none dark:bg-[#22332a]",
                reduced &&
                    "**:animate-none! **:[transition-duration:1ms]! **:[transition-delay:0ms]!",
            )}
        >
            <style>{KEYFRAMES}</style>
            <link rel="stylesheet" href={NEWS_FONTS} />
            <Wood />
            <div
                className={cn(
                    "pointer-events-none absolute inset-0",
                    arc
                        ? // A lamp over the centre, without an edge.
                          "bg-[radial-gradient(ellipse_48%_52%_at_49%_72%,rgba(255,250,225,0.5),rgba(255,250,225,0.22)_45%,transparent),radial-gradient(ellipse_at_50%_60%,transparent_45%,rgba(0,0,0,0.3))] dark:bg-[radial-gradient(ellipse_48%_52%_at_49%_72%,rgba(255,236,180,0.22),rgba(255,236,180,0.09)_45%,transparent),radial-gradient(ellipse_at_50%_60%,transparent_45%,rgba(0,0,0,0.45))]"
                        : "bg-[radial-gradient(ellipse_at_40%_20%,rgba(255,250,225,0.28),transparent_60%),radial-gradient(ellipse_at_50%_50%,transparent_55%,rgba(0,0,0,0.28))] dark:bg-[radial-gradient(ellipse_at_40%_20%,rgba(255,236,180,0.13),transparent_60%),radial-gradient(ellipse_at_50%_50%,transparent_50%,rgba(0,0,0,0.45))]",
                )}
            />
            {arc ? null : <Trays moment={moment} game={game} />}

            {stage ? (
                // Out of reach of the keyboard too while the desk is dimmed.
                <div inert={blocked || archive === "open"}>
                    {filed ? (
                        <ArchiveButton
                            stage={stage}
                            count={archived.length}
                            onOpen={openArchive}
                        />
                    ) : null}
                    {shown.map(({ id, key, place, gone }, index) => {
                        const item = items.find((other) => other.id === id);
                        return (
                            <DeskObject
                                key={key}
                                id={id}
                                index={index}
                                game={game}
                                pose={place ?? poseOf(id)}
                                place={place}
                                gone={gone}
                                // With reduced motion it is back at once.
                                away={
                                    item !== undefined &&
                                    !(reduced && item.closing)
                                }
                                late={late}
                                pointedAt={
                                    pointing &&
                                    newsFor === moment.id &&
                                    !!moment.news?.points.includes(id)
                                }
                                onPick={() => pickUp(id)}
                            />
                        );
                    })}
                    {edge ? (
                        <Tip
                            news={newsFor === moment.id ? moment.news : null}
                            stage={stage}
                            reduced={reduced}
                            onPoint={setPointing}
                            onDismiss={() => setNewsFor(null)}
                        />
                    ) : null}
                </div>
            ) : null}

            {/* Over the desk, under the open objects. */}
            <button
                type="button"
                tabIndex={-1}
                aria-label="Put everything down"
                onClick={() => putDown(() => true)}
                className={cn(
                    "absolute inset-0 z-[90] cursor-default transition-opacity duration-300",
                    blocked ? "opacity-100" : "pointer-events-none opacity-0",
                    backdrop === "dim" && "bg-black/40",
                    backdrop === "blur" && "bg-black/20 backdrop-blur-[4px]",
                )}
            />

            {stage && archive !== "down" ? (
                <ArchiveView
                    game={game}
                    stage={stage}
                    papers={archived}
                    away={items.map((item) => item.id)}
                    closing={archive === "closing"}
                    covered={blocked}
                    onPick={pickUp}
                    onUncover={() => putDown(() => true)}
                    onClose={closeArchive}
                    onClosed={() => setArchive("down")}
                />
            ) : null}

            {stage
                ? items.map((item) => {
                      const frame = item.closing ?? frames[item.id];
                      if (!frame) return null;
                      return (
                          <OpenObject
                              key={item.id}
                              item={item}
                              frame={frame}
                              stage={stage}
                              home={
                                  item.filed && archive === "open"
                                      ? item.from
                                      : poseOf(item.id)
                              }
                              zIndex={
                                  item.closing
                                      ? 99
                                      : item.id === "cards"
                                        ? 101
                                        : 100
                              }
                              bare={item.id === "cards"}
                              headless={item.id === "cards" && paired}
                              reduced={reduced}
                              className={panelClass(item.id)}
                              face={<Face id={item.id} game={game} flying />}
                              solo={selecting && item.id === "brochure"}
                              scrollEnd={
                                  edge && item.id === "brochure"
                                      ? OPEN_AREA.bottom + fleetPeek(stage)
                                      : undefined
                              }
                              onSlide={(side) => slide(item.id, side)}
                              onPutDown={() =>
                                  putDown((other) => other.id === item.id)
                              }
                              onClosed={() =>
                                  setItems((all) =>
                                      all.filter(
                                          (other) =>
                                              other.id !== item.id ||
                                              !other.closing,
                                      ),
                                  )
                              }
                          >
                              <Contents id={item.id} game={game} />
                          </OpenObject>
                      );
                  })
                : null}

            {selecting
                ? items.map((item) => {
                      const frame = item.closing ?? frames[item.id];
                      if (item.id !== "brochure" || !frame) return null;
                      return (
                          <SelectionColumn
                              key="selection"
                              game={game}
                              closing={item.closing !== null}
                              style={{
                                  left:
                                      frame.left + frame.width + SELECTION_GAP,
                                  top: frame.top,
                                  width: SELECTION_WIDTH,
                                  height:
                                      (stage ?? DEFAULT_STAGE).height -
                                      frame.top -
                                      OPEN_AREA.bottom -
                                      fleetPeek(stage ?? DEFAULT_STAGE),
                              }}
                          />
                      );
                  })
                : null}

            {aside ? (
                <p className="pointer-events-none absolute top-4 left-1/2 z-[95] -translate-x-1/2 rounded-full bg-[#23352a] px-4 py-1.5 text-[15px] font-semibold text-[#f7f4ea] motion-safe:animate-[desk-news_250ms_ease-out]">
                    Pick up something to put next to the{" "}
                    {OBJECTS[aside.id].name.toLowerCase()}
                </p>
            ) : null}

            {edge && stage && moment.objects.includes("cards") ? (
                <Fleet
                    game={game}
                    stage={stage}
                    state={fleetState}
                    onState={setFleetState}
                />
            ) : null}

            <TickingClock
                moment={moment}
                phaseStart={phaseStart}
                ready={game.ready}
                onReady={game.toggleReady}
                compact={compact || fleetState !== "down" || archive === "open"}
                announcing={newsFor === moment.id}
                onPoint={setPointing}
                onDismissNews={() => setNewsFor(null)}
                arc={arc}
                edge={edge}
                budget={
                    budgetOnTop && moment.round !== null ? (
                        <TopBudget game={game} />
                    ) : null
                }
            />
        </div>
    );
}

const PEEL_MS = 600;

/** The phase's tip on its post-it, which peels off once it is done with. */
function Tip({
    news,
    stage,
    reduced,
    onPoint,
    onDismiss,
}: {
    news: Moment["news"];
    stage: Stage;
    reduced: boolean;
    onPoint: (pointing: boolean) => void;
    onDismiss: () => void;
}) {
    const [last, setLast] = useState(news);
    const [leaving, setLeaving] = useState<Moment["news"]>(null);
    if (last !== news) {
        setLast(news);
        if (!reduced) setLeaving(last);
    }
    useEffect(() => {
        if (!leaving) return;
        const id = setTimeout(() => setLeaving(null), PEEL_MS);
        return () => clearTimeout(id);
    }, [leaving]);
    // The old one lies on top of the new one while it peels off.
    return [news, leaving].map((note, index) =>
        note ? (
            <div
                key={`${index === 1 ? "leaving" : "tip"}-${note.body}`}
                className={cn(
                    "absolute",
                    index === 1 ? "pointer-events-none z-[4]" : "z-[3]",
                )}
                style={{
                    left: (POST_IT[0] / 100) * stage.width,
                    top: (POST_IT[1] / 100) * stage.height,
                    transform: `translate(-50%, -50%) rotate(-3deg) scale(${fitOf(stage) * POST_IT[2]})`,
                }}
            >
                <PostIt
                    news={note}
                    leaving={index === 1}
                    onPoint={onPoint}
                    onDismiss={onDismiss}
                />
            </div>
        ) : null,
    );
}

const hasCards = (game: Game) =>
    [game.fleet, game.hand, game.joining].some(
        (counts) => entries(counts).length > 0,
    );

/** What the cards are called on the desk without trays. */
function cardsName(game: Game) {
    const owns = entries(game.fleet).length > 0;
    const picked =
        game.moment.phase === "Investment" && entries(game.hand).length > 0;
    if (owns && picked) return "Your fleet and selection";
    return picked ? "Your selection" : "Your fleet";
}

const opposite = (side: Side): Side => (side === "left" ? "right" : "left");

const alone = (item: OpenItem): OpenItem => ({
    ...item,
    side: item.aside ? item.side : null,
});

const TRAY =
    "pointer-events-none absolute rounded-xl border-[8px] border-[#8a6538] bg-[#6f8a64] shadow-[inset_0_6px_16px_rgba(0,0,0,0.4),0_4px_8px_rgba(0,0,0,0.3)] dark:border-[#5c4527] dark:bg-[#1a2820]";
const TRAY_LABEL =
    "absolute -top-[8px] -translate-y-1/2 rounded bg-[#f7f4ea] px-2.5 py-0.5 text-[15px] font-semibold whitespace-nowrap text-[#23352a] shadow-sm";
const TRAY_NOTE =
    "flex h-full items-center justify-center px-4 text-center text-[15px] leading-tight font-semibold text-white";

/** The parts of the desk that give their contents a meaning. */
function Trays({ moment, game }: { moment: Moment; game: Game }) {
    const at = (area: typeof INBOX) => ({
        left: `${area.left}%`,
        top: `${area.top}%`,
        width: `${area.width}%`,
        height: `${area.height}%`,
    });
    const investing = moment.phase === "Investment";
    const fleetEmpty = Object.keys(game.fleet).length === 0;
    const handEmpty = !Object.values(game.hand).some((n) => n > 0);
    return (
        <>
            <div className={TRAY} style={at(INBOX)}>
                <span className={cn(TRAY_LABEL, "left-4")}>Inbox</span>
            </div>
            <div className={TRAY} style={at(FLEET)}>
                <span className={cn(TRAY_LABEL, "left-4")}>Your fleet</span>
                <div
                    className="h-full transition-[width] duration-500 ease-in-out"
                    style={{ width: investing ? "50%" : "100%" }}
                >
                    {fleetEmpty ? (
                        <p className={TRAY_NOTE}>
                            {investing
                                ? "No facilities yet"
                                : "Wait for Round 1 to buy facilities"}
                        </p>
                    ) : null}
                </div>
                {/* The hand's half slides in from the right. */}
                <div
                    className={cn(
                        "absolute inset-y-0 right-0 overflow-hidden border-[#8a6538] bg-[#a9bd8f]/55 transition-[width] duration-500 ease-in-out dark:border-[#5c4527] dark:bg-[#35503f]",
                        investing && "border-l-[6px]",
                    )}
                    style={{ width: investing ? "50%" : "0%" }}
                >
                    {investing && handEmpty ? (
                        <p
                            className={cn(
                                TRAY_NOTE,
                                "text-[#1d2f24] dark:text-white",
                                game.money === "A" && "pr-24",
                            )}
                        >
                            Open the brochure to add facilities
                        </p>
                    ) : null}
                    {/* A: the hand's money, in the hand's corner. */}
                    {investing && game.money === "A" ? (
                        <HeldMoney
                            game={game}
                            small
                            style={{ right: 10, bottom: 8 }}
                        />
                    ) : null}
                </div>
                {investing ? (
                    <span
                        className={cn(
                            TRAY_LABEL,
                            "left-1/2 ml-4 motion-safe:animate-[desk-join_300ms_ease-out_200ms_both]",
                        )}
                    >
                        {game.ready ? "Just bought" : "Selection"}
                        {game.money === "B" && game.handCost > 0 ? (
                            <>
                                {" · "}
                                <Money amount={game.handCost} />
                            </>
                        ) : null}
                    </span>
                ) : null}
            </div>
            <div className={TRAY} style={at(ARCHIVE)}>
                <span className={cn(TRAY_LABEL, "left-4")}>Archive</span>
            </div>
        </>
    );
}

/**
 * The shadow under each object. Not a `drop-shadow` filter: a filter is drawn
 * in a box of its own, which cut off the tablet's top edge and made the
 * newspaper's bottom edge flicker while it lifted.
 */
const shadowOf = (id: ObjectId) =>
    id === "cards"
        ? null
        : cn(
              "shadow-[0_5px_9px_rgba(0,0,0,0.38)]",
              id === "tablet" && "rounded-[22px]",
          );

function DeskObject({
    id,
    index,
    game,
    pose,
    place,
    gone,
    away,
    late,
    pointedAt,
    onPick,
}: {
    id: ObjectId;
    index: number;
    game: Game;
    pose: Pose;
    /** Its place in the arc; null with the trays. */
    place: ArcPlace | null;
    /** Sliding off the desk, at the end of its phase. */
    gone: boolean;
    /** Picked up: only a mark is left where it lay. */
    away: boolean;
    late: boolean;
    /** The clock's note is showing the player where this is. */
    pointedAt: boolean;
    onPick: () => void;
}) {
    const { key, face } = OBJECTS[id];
    const name = place && id === "cards" ? cardsName(game) : OBJECTS[id].name;
    const [width, height] = place && id === "cards" ? ARC_CARDS_FACE : face;
    // Read once: a paper that moves later must not start another animation.
    const [arrival] = useState(() =>
        place === null || place.region === "arc"
            ? "motion-safe:animate-[desk-land_420ms_ease-out_both]"
            : place.region === "centre"
              ? "motion-safe:animate-[desk-arrive_650ms_cubic-bezier(0.2,0.85,0.25,1)_both]"
              : null,
    );
    const answer = answerOf(game, id);
    const waiting =
        ((id === "loan" || id === "ballot") && answer === null) ||
        (id === "budget" && game.loanOnBudget && game.loan === null);
    return (
        <button
            type="button"
            onClick={onPick}
            inert={gone || place?.buried}
            aria-label={`Pick up: ${name}${waiting ? ", needs an answer" : ""}${answer ? `, ${answer}` : ""}`}
            className={cn(
                "group absolute top-0 left-0 cursor-pointer text-left outline-none hover:z-40 focus-visible:z-40",
                place && "z-(--desk-z)",
                pointedAt && "z-[95]",
                away && "pointer-events-none",
            )}
            style={{
                width,
                height,
                transform: `translate(${pose.x - width / 2}px, ${pose.y - height / 2}px) rotate(${pose.rotate}deg) scale(${pose.scale})`,
                transition: `transform ${place ? ARC_MOVE_MS : 380}ms cubic-bezier(0.2, 0.85, 0.25, 1)`,
                ...({ "--desk-z": place?.z } as React.CSSProperties),
            }}
        >
            {away && !(place && id === "cards") ? (
                <span className="absolute inset-0 rounded-md bg-black/10 shadow-[inset_0_0_10px_rgba(0,0,0,0.15)]" />
            ) : null}
            {/* Hidden, not removed, while away: landing on the desk is for
                things that are new, not for being put down. */}
            <span
                className={cn("block size-full", arrival, away && "invisible")}
                style={{ animationDelay: `${index * 45}ms` }}
            >
                <span
                    className={cn(
                        // The hit area is the button, which never moves.
                        "relative block size-full transition-[translate] duration-150 will-change-[translate] group-hover:-translate-y-1.5 group-focus-visible:-translate-y-1.5",
                        pointedAt &&
                            "motion-safe:animate-[desk-wave_1.3s_ease-in-out_infinite]",
                        shadowOf(id),
                    )}
                >
                    <Face id={id} game={game} />
                    {pointedAt ? (
                        <span className="absolute -inset-2.5 rounded-xl border-[5px] border-[#f7f4ea] shadow-[0_0_0_3px_#2f5d46,0_0_26px_8px_rgba(247,244,234,0.55)]" />
                    ) : null}
                    {answer ? (
                        <span className="absolute inset-0 flex items-center justify-center">
                            <span className="-rotate-12 rounded border-[3px] border-[#b3261e] bg-[#fbfaf5]/90 px-2 text-[19px] font-bold whitespace-nowrap text-[#b3261e]">
                                {answer}
                            </span>
                        </span>
                    ) : null}
                    {waiting ? (
                        // A "sign here" flag stuck to the paper's edge.
                        <span
                            className={cn(
                                "absolute -right-5 bottom-7 rounded-r-sm bg-[#2f5d46] py-1 pr-2 pl-3 text-[14px] leading-none font-bold whitespace-nowrap text-white shadow-md [clip-path:polygon(8px_0,100%_0,100%_100%,8px_100%,0_50%)]",
                                late &&
                                    "bg-[#b3261e] text-white motion-safe:animate-[desk-nag_500ms_ease-in-out_infinite]",
                            )}
                        >
                            Answer
                        </span>
                    ) : null}
                </span>
            </span>
            {/* Its name and key, upright, on hover or focus. */}
            <span
                className={cn(
                    "pointer-events-none absolute left-1/2 z-50 items-center gap-2 rounded-md bg-[#23352a] px-2.5 py-1 text-[15px] font-semibold whitespace-nowrap text-[#f7f4ea] group-hover:flex group-focus-visible:flex",
                    pointedAt ? "flex" : "hidden",
                    pose.y > 420 ? "bottom-full mb-5" : "top-full mt-5",
                )}
                style={{
                    transform: `translateX(-50%) rotate(${-pose.rotate}deg) scale(${Math.min(2.2, 1 / pose.scale)})`,
                }}
            >
                {pointedAt ? `Click the ${name.toLowerCase()}, or press` : name}
                {key ? (
                    <kbd className="rounded bg-white/20 px-1.5 font-sans uppercase">
                        {key}
                    </kbd>
                ) : null}
            </span>
        </button>
    );
}

/** Ticks on its own, so the objects do not render four times a second. */
function TickingClock({
    phaseStart,
    ...props
}: Omit<ClockProps, "elapsed" | "remainingMs"> & { phaseStart: number }) {
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        const id = setInterval(() => setNow(Date.now()), 250);
        return () => clearInterval(id);
    }, []);
    const timed = props.moment.round !== null;
    const remainingMs = Math.max(
        0,
        Math.min(PHASE_MS, PHASE_MS - (now - phaseStart)),
    );
    return (
        <Clock
            {...props}
            elapsed={timed ? 1 - remainingMs / PHASE_MS : null}
            remainingMs={remainingMs}
        />
    );
}

/** The last 30 seconds. */
function useLate(phaseStart: number, moment: Moment) {
    const [late, setLate] = useState(false);
    useEffect(() => {
        const check = () =>
            setLate(
                moment.round !== null &&
                    Date.now() - phaseStart > PHASE_MS - 30_000,
            );
        check();
        const id = setInterval(check, 1000);
        return () => clearInterval(id);
    }, [phaseStart, moment]);
    return late;
}

function useKeys(handler: (event: KeyboardEvent) => void) {
    const latest = useRef(handler);
    useEffect(() => {
        latest.current = handler;
    });
    useEffect(() => {
        const listen = (event: KeyboardEvent) => {
            const typing = (event.target as HTMLElement).closest(
                "input, textarea, select, [contenteditable]",
            );
            if (typing && event.key !== "Escape") return;
            latest.current(event);
        };
        window.addEventListener("keydown", listen);
        return () => window.removeEventListener("keydown", listen);
    }, []);
}

/** Fake: the answers in Rounds the player did not go through here. */
const PAST_ANSWERS: Game["pastAnswers"] = {
    loan1: LOAN_WORDS.declined,
    // As in the Accounts. There is one loan per game, so no offers after it.
    loan2: LOAN_WORDS.taken,
    ballot2: BALLOT_WORDS.yes,
    ballot4: BALLOT_WORDS.no,
};

/** Fake game state: the player's answers are kept here, never sent. */
function useGame(
    moment: Moment,
    busy: boolean,
    loanOnBudget: boolean,
    onAnswered: (id: ObjectId) => void,
): Omit<
    Game,
    | "variant"
    | "paired"
    | "reduced"
    | "budgetOnTop"
    | "money"
    | "sheetVariant"
    | "openBeside"
    | "arc"
    | "edge"
    | "brochure"
> & {
    toggleReady: () => void;
} {
    const catalog = useWorkshopFacilities().data ?? [];
    const facilities = busy ? withExtraFacilities(catalog) : catalog;
    const owned = useWorkshopFleet().data ?? [];
    const selection = useWorkshopSelection().data;

    const [position, setPosition] = useState<NavPosition>({
        round: 1,
        season: "winter",
        tab: "graphs",
    });
    const nav = useNavAt(position, setPosition);

    const [hand, setHand] = useState<Counts>(startingHand(moment, busy));
    const [loan, setLoan] = useState<Game["loan"]>(null);
    const [ballot, setBallot] = useState<Game["ballot"]>(null);
    const [pastAnswers, setPastAnswers] = useState(PAST_ANSWERS);
    const [ready, setReady] = useState(false);
    const [sheet, setSheet] = useState<SheetState>(START_SHEET);
    // The demo Run does not buy the hand, so the prototype adds it to the fleet.
    const [bought, setBought] = useState<Counts>({});
    const [joining, setJoining] = useState<Counts>({});
    useEffect(() => {
        const id = setTimeout(() => setJoining({}), 700);
        return () => clearTimeout(id);
    }, [joining]);
    const [tablet, setTablet] = useState<TabletState>(TABLET_START);
    const [seenBusy, setSeenBusy] = useState(busy);
    if (seenBusy !== busy) {
        setSeenBusy(busy);
        setHand(startingHand(moment, busy));
    }
    const [lastMoment, setLastMoment] = useState(moment);
    const seen = lastMoment.id;
    if (seen !== moment.id) {
        setLastMoment(moment);
        // The answers go to the archive with their papers.
        if (lastMoment.phase === "Investment")
            setPastAnswers({
                ...pastAnswers,
                [`loan${lastMoment.round}`]: loan
                    ? LOAN_WORDS[loan]
                    : "Not answered",
                [`ballot${lastMoment.round}`]: ballot
                    ? BALLOT_WORDS[ballot]
                    : "Not answered",
            });
        if (seen === "r2-invest" && moment.id === "r2-prices") {
            setBought(hand);
            setJoining(hand);
        } else if (moment.id !== "r3-invest") {
            setBought({});
            setJoining({});
        }
        setHand(startingHand(moment, busy));
        setLoan(null);
        setBallot(null);
        setReady(false);
    }

    const firstRound = moment.round === null || moment.round === 1;
    const fleet: Counts = {};
    const lifetimes: Game["lifetimes"] = {};
    const own = (id: FacilityId, left: number, n: number) => {
        if (n <= 0) return;
        fleet[id] = (fleet[id] ?? 0) + n;
        (lifetimes[id] ??= []).push(...Array<number>(n).fill(left));
    };
    if (!firstRound) {
        for (const { facility, rounds_left } of owned)
            own(facility, rounds_left, 1);
        if (busy) for (const [id, left, n] of BUSY_FLEET) own(id, left, n);
        for (const [id, n] of Object.entries(bought))
            own(
                id as FacilityId,
                facilities.find((f) => f.id === id)?.lifetime_rounds ?? 1,
                n,
            );
    }

    const priceOf = (id: string) =>
        facilities.find((facility) => facility.id === id)?.price ?? 0;
    const handCost = Object.entries(hand).reduce(
        (total, [id, n]) => total + priceOf(id) * n,
        0,
    );
    const cash = busy
        ? 400_000_000
        : firstRound
          ? 100_000_000
          : (selection?.money ?? 0);

    return {
        moment,
        facilities,
        fleet,
        lifetimes,
        loanOnBudget,
        hand,
        joining,
        changeHand: (id, delta) =>
            setHand((current) => ({
                ...current,
                [id]: Math.max(0, (current[id] ?? 0) + delta),
            })),
        cash,
        handCost,
        moneyLeft: cash + (loan === "taken" ? LOAN.amount : 0) - handCost,
        loan,
        ballot,
        answerLoan: (answer) => {
            setLoan(answer);
            if (!loanOnBudget) onAnswered("loan");
        },
        pastAnswers,
        answerBallot: (answer) => {
            setBallot(answer);
            onAnswered("ballot");
        },
        ready,
        toggleReady: () => setReady((current) => !current),
        sheet,
        setSheet,
        setSell: (id, price) =>
            setSheet((current) => ({
                ...current,
                sell: { ...current.sell, [id]: price },
            })),
        setBuy: (id, price) =>
            setSheet((current) => ({
                ...current,
                buy: { ...current.buy, [id]: price },
            })),
        nav,
        portrait: false,
        tablet,
        openApp: (app, target) =>
            setTablet((before) => ({
                app,
                running: before.running.includes(app)
                    ? before.running
                    : [...before.running, app],
                target: target ?? before.target,
                searches: before.searches + (target ? 1 : 0),
            })),
        goHome: () => setTablet((before) => ({ ...before, app: null })),
    };
}

/** Round 2 starts with a hand, so the desk is as busy as it gets. */
function startingHand(moment: Moment, busy: boolean): Counts {
    if (busy && moment.phase === "Investment") return BUSY_HAND;
    return moment.id === "r2-invest" || moment.id === "r3-invest"
        ? { gas_burner: 1, onshore_wind_turbine: 1 }
        : {};
}
