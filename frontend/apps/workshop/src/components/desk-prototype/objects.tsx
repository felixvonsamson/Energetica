/**
 * PROTOTYPE (#1458, #1575) — throwaway. Each object as it lies on the desk (its
 * face) and as it is when picked up (its contents). The tablet and the
 * newspaper show today's real pages. The brochure, the cards and the price
 * sheet are rough: they have prototype tickets of their own.
 */

import { cardFrame } from "@energetica/facility-cards/components/facility-card";
import {
    workshopFacilityColor,
    workshopFacilityImages,
} from "@energetica/facility-cards/lib/workshop-facilities";
import Logo from "@energetica/ui/assets/simplified_logo.svg?react";
import { Money } from "@energetica/ui/components/money";
import { cn } from "@energetica/ui/lib/utils";
import { BarChart3, RotateCw, Table2, Users } from "lucide-react";
import {
    type ReactNode,
    useEffect,
    useId,
    useLayoutEffect,
    useRef,
    useState,
} from "react";

import {
    AccountsContents,
    AccountsFace,
} from "@/components/desk-prototype/accounts";
import { Brochure } from "@/components/desk-prototype/brochure";
import coverImage from "@/components/desk-prototype/brochure-cover.webp";
import {
    BrochureContents,
    CardsContents,
} from "@/components/desk-prototype/facility-objects";
import { MarketPrices } from "@/components/desk-prototype/market-prices";
import {
    type BrochureLayout,
    type CardsVariant,
    isNews,
    isPast,
    kindOf,
    type MoneyVariant,
    type Moment,
    type ObjectId,
    type PastId,
    roundOf,
} from "@/components/desk-prototype/model";
import {
    PriceSheet,
    SheetLink,
    type SheetState,
    type SheetVariant,
} from "@/components/desk-prototype/price-sheet";
import type { NavTab } from "@/components/nav-prototype/nav-model";
import { TabContent } from "@/components/nav-prototype/tab-content";
import type { Nav } from "@/components/nav-prototype/use-nav";
import { SliderRow } from "@/components/nav-prototype/variant-d";
import { RecapNewspaper } from "@/components/recap-newspaper";
import { useWorkshopRecap } from "@/hooks/use-workshop";
import type { ApiSchema } from "@/types/api-helpers";

export type Facility = ApiSchema<"WorkshopFacilityOut">;
export type FacilityId = Facility["id"];
export type Counts = Partial<Record<FacilityId, number>>;

export const LOAN = { amount: 50_000_000, payment: 35_000_000, count: 2 };

/** Everything the objects read and change. Lives in the desk. */
export interface Game {
    moment: Moment;
    facilities: Facility[];
    fleet: Counts;
    /** The Rounds each copy in the fleet has left. */
    lifetimes: Partial<Record<FacilityId, number[]>>;
    hand: Counts;
    /** The last phase's hand, while its cards move over to the fleet. */
    joining: Counts;
    changeHand: (id: FacilityId, delta: number) => void;
    cash: number;
    handCost: number;
    moneyLeft: number;
    loan: "taken" | "declined" | null;
    ballot: "yes" | "no" | "abstain" | null;
    answerLoan: (answer: Game["loan"]) => void;
    answerBallot: (answer: Game["ballot"]) => void;
    /** What the player answered in past Rounds. */
    pastAnswers: Partial<Record<ObjectId, string>>;
    ready: boolean;
    sheetVariant: SheetVariant;
    sheet: SheetState;
    setSheet: (change: (sheet: SheetState) => SheetState) => void;
    setSell: (id: FacilityId, price: number) => void;
    setBuy: (id: FacilityId, price: number) => void;
    /** Opens one object beside another, as a link on the first does. */
    openBeside: (id: ObjectId, from: ObjectId) => void;
    /** The desk without trays (#1595): the cards are a fan and a small pile. */
    arc: boolean;
    /** The arc without the cards (#1619): the selection is on the brochure. */
    edge: boolean;
    nav: Nav | null;
    portrait: boolean;
    variant: CardsVariant;
    /** The brochure and the cards are open together. */
    paired: boolean;
    reduced: boolean;
    /** The loan is a coupon on the budget, not a letter of its own. */
    loanOnBudget: boolean;
    budgetOnTop: boolean;
    /** How the money reads while the hand fills (#1597). */
    money: MoneyVariant;
    turnTablet: () => void;
    /** How the open brochure is laid out (#1602). */
    brochure: BrochureLayout;
}

export const entries = (counts: Counts) =>
    Object.entries(counts).filter(([, n]) => n > 0) as [FacilityId, number][];
const nameOf = (game: Game, id: FacilityId) =>
    game.facilities.find((facility) => facility.id === id)?.name ?? id;

export const LOAN_WORDS = { taken: "Loan taken", declined: "Declined" };
export const BALLOT_WORDS = {
    yes: "Voted yes",
    no: "Voted no",
    abstain: "Not voting",
};

/** What an answered paper says, or null while it waits or never needs one. */
export function answerOf(
    game: Pick<Game, "loan" | "ballot" | "pastAnswers">,
    id: ObjectId,
): string | null {
    if (isPast(id)) return game.pastAnswers[id] ?? null;
    if (id === "loan") return game.loan && LOAN_WORDS[game.loan];
    if (id === "ballot") return game.ballot && BALLOT_WORDS[game.ballot];
    return null;
}

// Papers keep their own colours in dark mode, like the newspaper does.
const PAPER = "bg-[#fbfaf5] text-[#23352a]";
const RULE = "border-[#23352a]/20";
const NEWS = "bg-[#f4f3ef] text-neutral-900";

/* ------------------------------------------------------------ on the desk */

export function Face({
    id,
    game,
    flying = false,
}: {
    id: ObjectId;
    game: Game;
    /** On the way to or from the desk: the selection's cards fly alone. */
    flying?: boolean;
}) {
    if (isPast(id) && kindOf(id) !== "newspaper")
        return id === "ballot4" ? (
            <BallotFace title="Vote: higher carbon tax" />
        ) : (
            <Face id={kindOf(id)} game={game} />
        );
    switch (id) {
        case "tablet":
            return <TabletFace game={game} />;
        case "accounts":
            return <AccountsFace moment={game.moment.id} />;
        case "welcome":
            return (
                <div className="flex size-full flex-col justify-between rounded-[3px] border-[5px] border-[#f7f4ea] bg-[#2f5d46] p-2.5 text-[#f7f4ea]">
                    <p className="font-titles text-[17px] leading-tight font-semibold">
                        Welcome to the grid
                    </p>
                    <p className="text-[11px] leading-tight">
                        You run a power company. Here is how it works.
                    </p>
                </div>
            );
        case "brochure":
            return game.edge && !flying ? (
                <div className="relative size-full">
                    <BrochureCover />
                    <SelectionOnCover game={game} />
                </div>
            ) : (
                <BrochureCover />
            );
        case "cards":
            return <CardsFace game={game} />;
        case "budget":
            return (
                <Paper title="Budget">
                    <p className="mt-2 text-[11px] leading-tight">
                        This selection
                    </p>
                    <p className="text-[17px] leading-tight font-bold">
                        <Money amount={game.handCost} />
                    </p>
                    <p className="mt-2 text-[11px] leading-tight">Money left</p>
                    <p className="text-[17px] leading-tight font-bold">
                        <Money amount={game.moneyLeft} />
                    </p>
                </Paper>
            );
        case "loan":
            return (
                <Paper title="Loan offer">
                    <p className="mt-2 text-[22px] leading-tight font-bold">
                        <Money amount={LOAN.amount} />
                    </p>
                    <p className="text-[11px]">now, once per game</p>
                    <Lines count={4} className="mt-3" />
                </Paper>
            );
        case "ballot":
            return <BallotFace title="Vote: carbon tax" />;
        case "prices":
            return (
                <Paper title="Your prices" note="Spring, per MWh">
                    <ul className="mt-2 text-[12px]">
                        {entries(game.fleet).map(([facility]) => (
                            <li
                                key={facility}
                                className={cn(
                                    "flex justify-between gap-2 border-b py-1",
                                    RULE,
                                )}
                            >
                                <span className="truncate">
                                    {nameOf(game, facility)}
                                </span>
                                <span className="font-bold">
                                    {game.sheet.sell[facility] ?? 50}
                                </span>
                            </li>
                        ))}
                    </ul>
                </Paper>
            );
        default:
            return <FrontPage round={roundOf(id, game.moment)} />;
    }
}

function BallotFace({ title }: { title: string }) {
    return (
        <Paper title={title}>
            <Lines count={4} className="mt-3" />
            <div className="mt-4 space-y-2 text-[13px] font-semibold">
                {["Yes", "No"].map((word) => (
                    <p key={word} className="flex items-center gap-2">
                        <span className="size-3.5 rounded-[2px] border-2 border-current" />
                        {word}
                    </p>
                ))}
            </div>
        </Paper>
    );
}

/**
 * Fake: the demo Run only has the Recap of Round 1, so every Round's newspaper
 * has its articles, under the right Round number.
 */
function News({ round }: { round: number }) {
    const { data } = useWorkshopRecap(1);
    if (!data) return null;
    return (
        <RecapNewspaper
            recap={{
                ...data,
                round_count: Math.max(6, data.round_count),
                round,
                year_ahead: data.year_ahead && {
                    ...data.year_ahead,
                    round: round + 1,
                },
            }}
        />
    );
}

/**
 * The brochure's cover: a green band, a photo and a heavy condensed title. It
 * is the same all game: what changes is inside (#1602).
 */
function BrochureCover() {
    return (
        <div className="flex size-full flex-col overflow-hidden rounded-r-[3px] bg-[#f6f5f0] text-[#1f2328] shadow-[inset_7px_0_6px_-5px_rgba(0,0,0,0.35)]">
            <p className="flex items-center gap-2 bg-[#2f5d46] px-3 py-2 text-white font-['Barlow_Condensed'] text-[29px] leading-none font-extrabold">
                <Logo
                    aria-hidden
                    className="size-[33px] shrink-0 fill-current"
                />
                Gridworks
            </p>
            <img
                // Cut out of the landing page's banner.
                src={coverImage}
                alt=""
                className="h-[40%] w-full object-cover"
            />
            <div className="px-3 pt-2">
                <p className="font-['Barlow_Condensed'] text-[25px] leading-[0.92] font-extrabold">
                    Power plants and storage
                </p>
                <p className="mt-1.5 text-[11px] leading-tight">
                    Time to build the energy portfolio of the future
                </p>
            </div>
        </div>
    );
}

function Paper({
    title,
    note,
    children,
}: {
    title: string;
    note?: string;
    children: ReactNode;
}) {
    return (
        <div className={cn("size-full overflow-hidden p-3.5", PAPER)}>
            <p className="font-titles text-[15px] leading-tight font-semibold">
                {title}
            </p>
            {note ? <p className="text-[11px]">{note}</p> : null}
            {children}
        </div>
    );
}

/** Text too small to read, as lines. */
function Lines({ count, className }: { count: number; className?: string }) {
    return (
        <div className={cn("space-y-1", className)}>
            {Array.from({ length: count }, (_, i) => (
                <div
                    key={i}
                    className="h-[3px] rounded-full bg-current opacity-25"
                    style={{ width: i === count - 1 ? "60%" : "100%" }}
                />
            ))}
        </div>
    );
}

const TABLET_BODY = "rounded-[22px] bg-[#20242a] p-[11px]";
// Open, its top edge is the handle, so it needs no margin of its own.
const TABLET_OPEN = "rounded-[22px] bg-[#20242a] px-[11px] pb-[11px]";

/** Asleep between the lobby and the first price setting. */
const asleep = (moment: Moment) => moment.id === "r1-invest";

function TabletFace({ game }: { game: Game }) {
    return (
        <div className={cn("size-full", TABLET_BODY)}>
            <div
                className={cn(
                    "size-full overflow-hidden rounded-[12px]",
                    asleep(game.moment)
                        ? "bg-[linear-gradient(115deg,#0d1014_45%,#1b2027_46%,#0d1014_70%)]"
                        : "bg-background p-3 text-foreground",
                )}
            >
                {game.moment.id === "before" ? (
                    <div className="flex h-full flex-col items-center justify-center gap-2">
                        <Users className="size-8" />
                        <p className="text-[17px] font-semibold">
                            Players are joining
                        </p>
                    </div>
                ) : asleep(game.moment) ? null : (
                    <div className="flex h-full flex-col gap-2">
                        <div className="flex items-center justify-between rounded-lg bg-card px-3 py-2">
                            {Array.from({ length: 8 }, (_, i) => (
                                <span
                                    key={i}
                                    className={cn(
                                        "size-3 rounded-full border-2",
                                        i < 4
                                            ? "border-brand"
                                            : "border-border-subtle",
                                        i === 3 && "bg-brand",
                                    )}
                                />
                            ))}
                        </div>
                        <svg
                            viewBox="0 0 300 120"
                            preserveAspectRatio="none"
                            className="min-h-0 w-full flex-1 rounded-lg bg-card"
                        >
                            <path
                                d="M0 80 C40 30 70 40 100 60 S160 100 200 55 S270 30 300 50 V120 H0Z"
                                className="fill-brand/35"
                            />
                            <path
                                d="M0 100 C50 80 90 85 140 95 S230 70 300 85 V120 H0Z"
                                className="fill-brand"
                            />
                        </svg>
                    </div>
                )}
            </div>
        </div>
    );
}

/** Where the fleet's cards and the hand's cards go in their halves. */
const step = (n: number, room: number, most: number) =>
    Math.min(most, (room - 88) / Math.max(1, n - 1));
const fleetSlot = (i: number, n: number, investing: boolean) => ({
    left: 8 + i * step(n, investing ? 186 : 400, investing ? 36 : 62),
    top: 16,
    rotate: `${i % 2 === 0 ? -3 : 2}deg`,
});
const handSlot = (i: number, n: number) => ({
    left: 222 + i * step(n, 186, 36),
    top: 10,
    rotate: `${i % 2 === 0 ? 2 : -3}deg`,
});

/** A fan: cards on a circle whose centre lies below them. */
const fanSlot = (
    i: number,
    n: number,
    fan: { x: number; y: number; widest: number; tilt: number },
) => {
    const spread = Math.min(fan.widest, (n - 1) * 13);
    const angle =
        fan.tilt + (n === 1 ? 0 : -spread / 2 + (i * spread) / (n - 1));
    const radians = (angle * Math.PI) / 180;
    return {
        left: fan.x + 190 * Math.sin(radians) - 44,
        top: fan.y + 190 * (1 - Math.cos(radians)),
        rotate: `${angle}deg`,
    };
};
/**
 * What the player owns, in front of the selection and below it, as in the
 * opened cards. It only covers the blank foot of the selected ones.
 */
const OWNED_FAN = { x: 152, y: 108, widest: 44, tilt: 0 };
const COVER_FAN = { x: 0, y: 0, widest: 34, tilt: 0 };
const SELECTION_FAN = { x: 152, y: 10, widest: 36, tilt: 0 };

/**
 * A selected card's frame (#1595): the frame of an owned card, with the same
 * gradient and thickness, but dashed until it is paid for. It is drawn as an
 * SVG because a dashed CSS border cannot have a gradient.
 */
function DashedFrame({ id }: { id: FacilityId }) {
    const gradient = useId();
    const color = workshopFacilityColor(id);
    return (
        <svg
            viewBox="0 0 88 124"
            className="pointer-events-none absolute inset-0 size-full"
            aria-hidden
        >
            <linearGradient id={gradient} x1="0" y1="0" x2="1" y2="1">
                <stop offset="0" style={{ stopColor: color }} />
                <stop
                    offset="1"
                    style={{
                        stopColor: `color-mix(in srgb, ${color} 45%, white)`,
                    }}
                />
            </linearGradient>
            {/* A whole number of dashes, so the ends meet. */}
            <rect
                x="2"
                y="2"
                width="84"
                height="120"
                rx="6"
                fill="none"
                stroke={`url(#${gradient})`}
                strokeWidth="4"
                pathLength="360"
                strokeDasharray="7 5"
            />
        </svg>
    );
}

/** Only the cards: the tray they lie in belongs to the desk and stays still. */
function CardsFace({ game }: { game: Game }) {
    const investing = game.moment.phase === "Investment";
    const fleet = entries(game.fleet);
    const joining = entries(game.joining);
    const owned = (i: number, n: number) =>
        game.arc ? fanSlot(i, n, OWNED_FAN) : fleetSlot(i, n, investing);
    const selected = (i: number, n: number) =>
        game.arc ? fanSlot(i, n, SELECTION_FAN) : handSlot(i, n);
    return (
        <div className="relative size-full">
            {investing
                ? entries(game.hand).map(([id, n], i, all) => (
                      <MiniCard
                          key={`hand-${id}`}
                          mini={`hand-${id}`}
                          id={id}
                          count={n}
                          selected={game.arc}
                          // Face down once it is bought.
                          faceDown={game.ready}
                          corner={game.arc}
                          style={selected(i, all.length)}
                      />
                  ))
                : // Same keys as in the hand, so they move rather than appear.
                  joining.map(([id, n]) => (
                      <MiniCard
                          key={`hand-${id}`}
                          id={id}
                          count={n}
                          leaving
                          corner={game.arc}
                          style={owned(
                              fleet.findIndex(([other]) => other === id),
                              fleet.length,
                          )}
                      />
                  ))}
            {fleet.map(([id, n], i) => (
                <MiniCard
                    key={id}
                    mini={`fleet-${id}`}
                    id={id}
                    count={n}
                    corner={game.arc}
                    style={owned(i, fleet.length)}
                />
            ))}
        </div>
    );
}

/** The selection, lying on the closed brochure and over its foot (#1619). */
function SelectionOnCover({ game }: { game: Game }) {
    const investing = game.moment.phase === "Investment";
    return (
        <div
            className={cn(
                "absolute top-[166px] left-1/2 origin-top scale-[0.9]",
                // Bought: only the copies on their way to the fleet show.
                !investing && "invisible",
            )}
        >
            {entries(investing ? game.hand : game.joining).map(
                ([id, n], i, all) => (
                    <MiniCard
                        key={id}
                        mini={`hand-${id}`}
                        id={id}
                        count={n}
                        corner
                        faceDown={investing && game.ready}
                        // A copy of it flies to the fleet.
                        leaving={!investing}
                        style={fanSlot(i, all.length, COVER_FAN)}
                    />
                ),
            )}
        </div>
    );
}

export function MiniCard({
    mini,
    id,
    count,
    faceDown = false,
    leaving = false,
    corner = false,
    selected = false,
    style,
}: {
    /** Which card it is when the cards are picked up. */
    mini?: string;
    id: FacilityId;
    count: number;
    faceDown?: boolean;
    /** On its way into the fleet, where it merges with the card there. */
    leaving?: boolean;
    /** The count is in the top left corner, the part a fan leaves in view. */
    corner?: boolean;
    /** Set for a card that is only selected, not owned. */
    selected?: boolean;
    style: React.CSSProperties;
}) {
    return (
        <div
            data-mini={mini}
            className={cn(
                "absolute h-[124px] w-[88px] transition-[left,top,rotate] duration-500 ease-in-out",
                leaving
                    ? "z-10 motion-safe:animate-[desk-join-fleet_700ms_ease-in_forwards]"
                    : "motion-safe:animate-[desk-join_250ms_ease-out]",
            )}
            style={style}
        >
            <div
                className="relative size-full transition-transform duration-500 transform-3d"
                style={{ transform: `rotateY(${faceDown ? 180 : 0}deg)` }}
            >
                <div
                    className="absolute inset-0 rounded-lg p-1 shadow-md backface-hidden"
                    style={{
                        background: selected ? "#fbfaf5" : cardFrame({ id }),
                    }}
                >
                    {selected ? <DashedFrame id={id} /> : null}
                    <div className="flex size-full flex-col rounded-[5px] bg-[#fbfaf5] p-1 text-[#23352a]">
                        <img
                            src={workshopFacilityImages[id]}
                            alt=""
                            className={cn(
                                "h-[68px] w-full rounded-[3px] object-cover",
                                selected && "opacity-75",
                            )}
                        />
                        {count > 1 ? (
                            <span
                                className={cn(
                                    "text-[18px] leading-none font-bold",
                                    corner
                                        ? "absolute top-0.5 left-0.5 rounded-md bg-[#fbfaf5] px-1 py-0.5 text-[16px]"
                                        : "mt-auto pl-0.5",
                                )}
                            >
                                ×{count}
                            </span>
                        ) : null}
                    </div>
                </div>
                <div className="absolute inset-0 rotate-y-180 rounded-lg border-4 border-[#f7f4ea] bg-[repeating-linear-gradient(45deg,#2f5d46_0_6px,#3b7055_6px_12px)] shadow-md backface-hidden" />
            </div>
        </div>
    );
}

/**
 * The newspaper on the desk, folded in half: the top half of the real front
 * page, laid out at its open width and scaled down to the face's width, with
 * the fold along the bottom edge.
 */
function FrontPage({ round }: { round: number }) {
    const outer = useRef<HTMLDivElement>(null);
    const [scale, setScale] = useState(0);
    useLayoutEffect(() => {
        const box = outer.current;
        if (!box) return;
        const fit = () => setScale(box.clientWidth / PAPER_WIDTH);
        fit();
        const observer = new ResizeObserver(fit);
        observer.observe(box);
        return () => observer.disconnect();
    }, []);
    return (
        <div
            ref={outer}
            className={cn("relative size-full overflow-hidden", NEWS)}
        >
            <div
                inert
                className="pointer-events-none absolute top-0 left-0 origin-top-left [&>div]:shadow-none!"
                style={{ width: PAPER_WIDTH, transform: `scale(${scale})` }}
            >
                <News round={round} />
            </div>
            {/* The fold: the paper curves away under itself. */}
            <div className="pointer-events-none absolute inset-x-0 bottom-0 h-5 bg-linear-to-b from-transparent to-black/25" />
            <div className="pointer-events-none absolute inset-x-0 bottom-0 h-px bg-black/40" />
        </div>
    );
}

/** The width the paper is laid out at, before it is shrunk onto the face. */
const PAPER_WIDTH = 900;

/* -------------------------------------------------------------- picked up */

/** An answered loan offer or ballot of a past Round: only to read. */
function PastPaper({ id, game }: { id: PastId; game: Game }) {
    const loan = kindOf(id) === "loan";
    return (
        <div className="space-y-4 px-7 pb-7 text-[15px] leading-snug">
            <Title>
                {loan
                    ? "Loan offer"
                    : id === "ballot4"
                      ? "Vote: higher carbon tax"
                      : "Vote: carbon tax"}
            </Title>
            <p>Round {roundOf(id, game.moment)}</p>
            {loan ? (
                <p>
                    Get{" "}
                    <b>
                        <Money amount={LOAN.amount} />
                    </b>{" "}
                    now, and pay back{" "}
                    <b>
                        <Money amount={LOAN.payment} />
                    </b>{" "}
                    at the start of each of the next {LOAN.count} Rounds.
                </p>
            ) : (
                <p>
                    The facilitator proposes a carbon tax of{" "}
                    <b>{id === "ballot4" ? 100 : 50}</b> per tonne of CO₂. The
                    money is shared equally among all players.
                </p>
            )}
            <div className="flex justify-end pt-2">
                <Stamp>{answerOf(game, id)}</Stamp>
            </div>
        </div>
    );
}

export function Contents({ id, game }: { id: ObjectId; game: Game }) {
    if (isPast(id) && kindOf(id) !== "newspaper")
        return <PastPaper id={id} game={game} />;
    switch (id) {
        case "tablet":
            return <TabletContents game={game} />;
        case "accounts":
            return <AccountsContents moment={game.moment.id} />;
        case "welcome":
            return (
                <div className="space-y-3 px-8 pb-8 text-[16px] leading-snug">
                    <h2 className="font-titles text-[26px] leading-tight font-semibold">
                        Welcome to the grid
                    </h2>
                    <p>
                        You run a power company, and everyone in this room runs
                        one too. Each Round is a year: first you invest, then
                        you set your prices for each of the four seasons.
                    </p>
                    <p>
                        Everything you need is on this desk. Click an object to
                        pick it up, and click the desk to put it back. To see
                        two things at once, slide the first one to a side.
                    </p>
                    <p>The clock tells you what to do now, and by when.</p>
                </div>
            );
        case "brochure":
            return game.variant === "A" ? (
                <Brochure game={game} />
            ) : (
                <BrochureContents game={game} />
            );
        case "cards":
            return <CardsContents game={game} />;
        case "budget":
            return <BudgetContents game={game} />;
        case "loan":
            return (
                <div className="space-y-4 px-7 pb-7 text-[15px] leading-snug">
                    <Title>Loan offer</Title>
                    <p>
                        Get{" "}
                        <b>
                            <Money amount={LOAN.amount} />
                        </b>{" "}
                        now, and pay back{" "}
                        <b>
                            <Money amount={LOAN.payment} />
                        </b>{" "}
                        at the start of each of the next {LOAN.count} Rounds.
                    </p>
                    <p>
                        It costs{" "}
                        <Money
                            amount={LOAN.payment * LOAN.count - LOAN.amount}
                        />{" "}
                        in total, which counts against your final score. You can
                        take it once per game.
                    </p>
                    <p>
                        <SheetLink
                            onClick={() => game.openBeside("accounts", "loan")}
                        >
                            Your accounts
                        </SheetLink>
                    </p>
                    <Answers
                        stamp={answerOf(game, "loan")}
                        options={[
                            {
                                label: "Take the loan",
                                chosen: game.loan === "taken",
                                pick: () => game.answerLoan("taken"),
                            },
                            {
                                label: "Decline",
                                chosen: game.loan === "declined",
                                pick: () => game.answerLoan("declined"),
                            },
                        ]}
                    />
                </div>
            );
        case "ballot":
            return (
                <div className="space-y-4 px-7 pb-7 text-[15px] leading-snug">
                    <Title>Vote: carbon tax</Title>
                    <p>
                        The facilitator proposes a carbon tax of <b>50</b> per
                        tonne of CO₂. If it passes, every player pays it from
                        this spring until the end of the game. The money is
                        shared equally among all players.
                    </p>
                    <p>
                        It passes if more players vote yes than no. Nobody sees
                        how anyone voted.
                    </p>
                    <Answers
                        stamp={answerOf(game, "ballot")}
                        options={[
                            {
                                label: "Vote yes",
                                chosen: game.ballot === "yes",
                                pick: () => game.answerBallot("yes"),
                            },
                            {
                                label: "Vote no",
                                chosen: game.ballot === "no",
                                pick: () => game.answerBallot("no"),
                            },
                            {
                                label: "Don't vote",
                                chosen: game.ballot === "abstain",
                                pick: () => game.answerBallot("abstain"),
                            },
                        ]}
                    />
                </div>
            );
        case "prices":
            return <PriceSheet game={game} />;
        default:
            return (
                // Cancels the report's own frame: the object is the paper.
                <div className="[&>div]:shadow-none!">
                    <News round={roundOf(id, game.moment)} />
                </div>
            );
    }
}

/** The material of the object itself, behind its contents. */
export function panelClass(id: ObjectId): string {
    if (isNews(id)) return "bg-white text-neutral-900";
    switch (id) {
        case "tablet":
            return TABLET_OPEN;
        case "welcome":
            return "rounded-[4px] border-[10px] border-[#f7f4ea] bg-[#2f5d46] text-[#f7f4ea]";
        case "brochure":
            // Its pages are drawn with the contents (#1602).
            return "text-[#1f2328]";
        case "cards":
            // No panel: the cards are the object.
            return "";
        case "accounts":
            // The binder's board, around its pages.
            return "rounded-[6px] bg-[#2c4a3a] text-[#f7f4ea]";
        default:
            return PAPER;
    }
}

export function Title({ children }: { children: ReactNode }) {
    return (
        <h2 className="font-titles text-[22px] leading-tight font-semibold">
            {children}
        </h2>
    );
}

export const PAPER_BUTTON =
    "cursor-pointer rounded-md border-2 border-[#2f5d46] px-3.5 py-1.5 font-semibold outline-none focus-visible:ring-2 focus-visible:ring-[#2f5d46] focus-visible:ring-offset-2 disabled:cursor-default disabled:opacity-40";

function Answers({
    stamp,
    options,
}: {
    stamp: string | null;
    options: { label: string; chosen: boolean; pick: () => void }[];
}) {
    return (
        <div className="relative space-y-3 pt-1">
            <div className="flex flex-wrap gap-2">
                {options.map((option) => (
                    <button
                        key={option.label}
                        type="button"
                        aria-pressed={option.chosen}
                        onClick={option.pick}
                        className={cn(
                            PAPER_BUTTON,
                            option.chosen
                                ? "bg-[#2f5d46] text-white"
                                : "hover:bg-[#2f5d46]/10",
                        )}
                    >
                        {option.label}
                    </button>
                ))}
            </div>
            <p className="text-[13px]">
                You can change your answer until the time is up.
            </p>
            {stamp ? (
                <div className="flex justify-end">
                    <Stamp key={stamp}>{stamp}</Stamp>
                </div>
            ) : null}
        </div>
    );
}

export function Stamp({ children }: { children: ReactNode }) {
    return (
        <span className="inline-block -rotate-6 rounded border-[3px] border-[#b3261e] px-2.5 py-0.5 text-[19px] font-bold text-[#b3261e] motion-safe:animate-[desk-stamp_220ms_ease-in]">
            {children}
        </span>
    );
}

/* ---- tablet */

const APPS: { id: NavTab; label: string; icon: typeof BarChart3 }[] = [
    { id: "graphs", label: "Graphs", icon: BarChart3 },
    { id: "market-prices", label: "Market Prices", icon: Table2 },
    // The Balance sheet left the tablet: it is the Accounts now (#1589).
];

function TabletContents({ game }: { game: Game }) {
    const { nav, moment } = game;
    // No app left for the Balance sheet: land on Graphs instead.
    const stray = nav !== null && !APPS.some((app) => app.id === nav.tab);
    useEffect(() => {
        if (stray) nav.go({ tab: "graphs" });
    }, [stray, nav]);
    return (
        <div className="flex h-full flex-col overflow-hidden rounded-[12px] bg-background text-foreground">
            {moment.id === "before" ? (
                <Lobby />
            ) : asleep(moment) ? (
                <div className="flex h-full items-center justify-center bg-[#0d1014] px-10 text-center text-[17px] text-[#aab4ad]">
                    Nothing to show yet. The tablet wakes up when you set your
                    first prices.
                </div>
            ) : !nav ? null : (
                <>
                    {nav.tab === "market-prices" ? (
                        // Its own time control, in the opened tile (#1572).
                        <div className="min-h-0 flex-1 overflow-hidden">
                            <MarketPrices game={game} />
                        </div>
                    ) : (
                        <>
                            <div className="border-b border-border-brand bg-surface-card">
                                <SliderRow nav={nav} seasonsOnly />
                            </div>
                            <div className="@container min-h-0 flex-1 overflow-auto">
                                {/* The pages were drawn for a full window. */}
                                <div className="p-4 [zoom:0.8]">
                                    <TabContent nav={nav} />
                                </div>
                            </div>
                        </>
                    )}
                    <div className="flex items-center gap-1 border-t border-border-brand bg-surface-card px-2 py-1">
                        {APPS.map(({ id, label, icon: Icon }) => (
                            <button
                                key={id}
                                type="button"
                                aria-pressed={nav.tab === id}
                                onClick={() => nav.go({ tab: id })}
                                className={cn(
                                    "flex cursor-pointer items-center gap-2 rounded-lg px-3 py-1.5 text-sm font-medium",
                                    nav.tab === id
                                        ? "bg-brand text-brand-fg"
                                        : "hover:bg-muted",
                                )}
                            >
                                <Icon className="size-4" />
                                {label}
                            </button>
                        ))}
                        <button
                            type="button"
                            onClick={game.turnTablet}
                            className="ml-auto flex cursor-pointer items-center gap-2 rounded-lg px-3 py-1.5 text-sm font-medium hover:bg-muted"
                        >
                            <RotateCw className="size-4" />
                            Turn
                        </button>
                    </div>
                </>
            )}
        </div>
    );
}

const TEAMS: { name: string; players: string[] }[] = [
    { name: "North", players: ["Amira", "Jonas", "Lea", "Tomás"] },
    { name: "River", players: ["Bao", "Chiara", "Emil", "Noor"] },
    { name: "Coast", players: ["Dario", "Freya", "Ines", "Sam"] },
];
// The order they come in: one team after the other, in turn.
const ARRIVALS = [0, 1, 2, 3].flatMap((i) => TEAMS.map((t) => t.players[i]!));

/** Boots, then fills with players. Fake: one joins every second or so. */
function Lobby() {
    const [tick, setTick] = useState(0);
    useEffect(() => {
        const id = setInterval(() => setTick((t) => t + 1), 900);
        return () => clearInterval(id);
    }, []);
    if (tick < 2)
        return (
            <div className="flex h-full flex-col items-center justify-center gap-4 bg-[#0d1014] text-[#cfe3d3]">
                <p className="font-titles text-[26px] font-semibold">
                    Energetica
                </p>
                <div className="h-1 w-40 overflow-hidden rounded-full bg-white/15">
                    <div className="h-full origin-left bg-[#7fb58c] motion-safe:animate-[desk-boot_1.7s_ease-in-out]" />
                </div>
            </div>
        );
    const here = new Set(ARRIVALS.slice(0, tick + 1));
    return (
        <div className="h-full overflow-auto p-6">
            <div className="flex items-baseline justify-between">
                <h2 className="font-titles text-[22px] font-semibold">
                    Players joining
                </h2>
                <p className="text-[17px] tabular-nums">
                    {here.size} of {ARRIVALS.length} here
                </p>
            </div>
            <div className="mt-5 grid grid-cols-3 gap-4">
                {TEAMS.map((team) => (
                    <section key={team.name} className="rounded-lg bg-card p-4">
                        <h3 className="text-[17px] font-semibold">
                            {team.name}
                        </h3>
                        <ul className="mt-2 space-y-1.5">
                            {team.players.map((player) => (
                                <li
                                    key={player}
                                    className={cn(
                                        "h-8 rounded-md px-3 leading-8",
                                        here.has(player)
                                            ? "bg-brand text-brand-fg motion-safe:animate-[desk-join_300ms_ease-out]"
                                            : "border border-dashed border-border-subtle",
                                    )}
                                >
                                    {here.has(player) ? player : null}
                                </li>
                            ))}
                        </ul>
                    </section>
                ))}
            </div>
        </div>
    );
}

/* ---- budget and prices; the brochure and cards are in facility-objects */

function BudgetContents({ game }: { game: Game }) {
    const line = (label: string, amount: number, strong = false) => (
        <div
            key={label}
            className={cn(
                "flex justify-between gap-3 border-b py-1.5",
                RULE,
                strong && "font-bold",
            )}
        >
            <span>{label}</span>
            <Money amount={amount} />
        </div>
    );
    return (
        <div className="px-7 pb-7 text-[15px]">
            <Title>Budget</Title>
            <div className="mt-3">
                {line("Cash", game.cash)}
                {game.loan === "taken" ? line("Loan", LOAN.amount) : null}
                {entries(game.hand).map(([id, n]) =>
                    line(
                        `${nameOf(game, id)} ×${n}`,
                        -n *
                            (game.facilities.find((f) => f.id === id)?.price ??
                                0),
                    ),
                )}
                {line("Money left", game.moneyLeft, true)}
            </div>
            {game.moneyLeft < 0 ? (
                <p className="mt-2 font-semibold text-[#b3261e]">
                    Your selection costs more than you have. Take something out
                    of it.
                </p>
            ) : null}
            {game.loanOnBudget ? (
                // A coupon at the foot of the sheet.
                <div className="-mx-7 mt-6 space-y-2 border-t-2 border-dashed border-[#23352a]/50 px-7 pt-4">
                    <p className="text-[17px] font-semibold">
                        Need more money?
                    </p>
                    <p className="leading-snug">
                        Borrow <Money amount={LOAN.amount} /> now, and pay back{" "}
                        <Money amount={LOAN.payment} /> at the start of each of
                        the next {LOAN.count} Rounds. Once per game.
                    </p>
                    <Answers
                        stamp={answerOf(game, "loan")}
                        options={[
                            {
                                label: "Take the loan",
                                chosen: game.loan === "taken",
                                pick: () => game.answerLoan("taken"),
                            },
                            {
                                label: "Decline",
                                chosen: game.loan === "declined",
                                pick: () => game.answerLoan("declined"),
                            },
                        ]}
                    />
                </div>
            ) : null}
        </div>
    );
}
