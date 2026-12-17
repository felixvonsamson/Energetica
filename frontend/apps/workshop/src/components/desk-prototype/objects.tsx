/**
 * PROTOTYPE (#1458, #1575) — throwaway. Each object as it lies on the desk (its
 * face) and as it is when picked up (its contents). The tablet and the
 * newspaper show today's real pages. The brochure, the cards and the price
 * sheet are rough: they have prototype tickets of their own.
 */

import { cardFrame } from "@energetica/facility-cards/components/facility-card";
import { workshopFacilityImages } from "@energetica/facility-cards/lib/workshop-facilities";
import { Money } from "@energetica/ui/components/money";
import { cn } from "@energetica/ui/lib/utils";
import {
    BarChart3,
    Minus,
    Plus,
    RotateCw,
    Scale,
    Table2,
    Users,
} from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";

import type { Moment, ObjectId } from "@/components/desk-prototype/model";
import type { NavTab } from "@/components/nav-prototype/nav-model";
import { TabContent } from "@/components/nav-prototype/tab-content";
import type { Nav } from "@/components/nav-prototype/use-nav";
import { SliderRow } from "@/components/nav-prototype/variant-d";
import { RecapForRound } from "@/components/recap-view";
import type { ApiSchema } from "@/types/api-helpers";

type Facility = ApiSchema<"WorkshopFacilityOut">;
type FacilityId = Facility["id"];
export type Counts = Partial<Record<FacilityId, number>>;

export const LOAN = { amount: 30_000_000, payment: 12_000_000, count: 3 };

/** Everything the objects read and change. Lives in the desk. */
export interface Game {
    moment: Moment;
    facilities: Facility[];
    fleet: Counts;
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
    ready: boolean;
    prices: Counts;
    setPrice: (id: FacilityId, price: number) => void;
    nav: Nav | null;
    portrait: boolean;
    turnTablet: () => void;
}

const entries = (counts: Counts) =>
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
export function answerOf(game: Game, id: ObjectId): string | null {
    if (id === "loan") return game.loan && LOAN_WORDS[game.loan];
    if (id === "ballot") return game.ballot && BALLOT_WORDS[game.ballot];
    return null;
}

// Papers keep their own colours in dark mode, like the newspaper does.
const PAPER = "bg-[#fbfaf5] text-[#23352a]";
const RULE = "border-[#23352a]/20";
const NEWS = "bg-[#f4f3ef] text-neutral-900";

/* ------------------------------------------------------------ on the desk */

export function Face({ id, game }: { id: ObjectId; game: Game }) {
    switch (id) {
        case "tablet":
            return <TabletFace game={game} />;
        case "newspaper":
        case "oldnews":
            return (
                <div
                    className={cn(
                        "size-full overflow-hidden border-b-[5px] border-[#cfccc1] px-3 pt-2",
                        NEWS,
                    )}
                >
                    <p className="border-b border-neutral-900 pb-1 text-center font-['UnifrakturMaguntia',serif] text-[25px] leading-none">
                        The Megawatt Times
                    </p>
                    <p className="mt-1.5 text-center font-['Playfair_Display',serif] text-[19px] leading-[1.05] font-black">
                        {id === "newspaper" && game.moment.round === 3
                            ? "Carbon tax splits the room"
                            : "Round 1 is over: who kept the lights on?"}
                    </p>
                    <div className="mt-2 columns-3 gap-2">
                        {[7, 8, 6].map((lines) => (
                            <Lines key={lines} count={lines} />
                        ))}
                    </div>
                </div>
            );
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
            return (
                <div className="flex size-full flex-col rounded-[2px] bg-[#e8e2cf] text-[#23352a] shadow-[inset_7px_0_6px_-5px_rgba(0,0,0,0.35)]">
                    <img
                        src={workshopFacilityImages.onshore_wind_turbine}
                        alt=""
                        className="h-[58%] w-full object-cover"
                    />
                    <div className="px-3 pt-2">
                        <p className="font-titles text-[17px] leading-tight font-semibold">
                            Power plants and storage
                        </p>
                        <p className="mt-1 text-[12px] leading-tight">
                            {game.facilities.filter((f) => f.for_sale).length}{" "}
                            facilities for sale
                        </p>
                    </div>
                </div>
            );
        case "cards":
            return <CardsFace game={game} />;
        case "budget":
            return (
                <Paper title="Budget">
                    <p className="mt-2 text-[11px] leading-tight">This hand</p>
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
            return (
                <Paper title="Vote: carbon tax">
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
                                    {game.prices[facility] ?? 0}
                                </span>
                            </li>
                        ))}
                    </ul>
                </Paper>
            );
    }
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
const fleetSlot = (i: number, investing: boolean) => ({
    left: 8 + i * (investing ? 36 : 62),
    top: 16,
    rotate: `${i % 2 === 0 ? -3 : 2}deg`,
});
const handSlot = (i: number) => ({
    left: 222 + i * 36,
    top: 10,
    rotate: `${i % 2 === 0 ? 2 : -3}deg`,
});

/** Only the cards: the tray they lie in belongs to the desk and stays still. */
function CardsFace({ game }: { game: Game }) {
    const investing = game.moment.phase === "Investment";
    const fleet = entries(game.fleet);
    const joining = entries(game.joining);
    return (
        <div className="relative size-full">
            {fleet.map(([id, n], i) => (
                <MiniCard
                    key={id}
                    id={id}
                    count={n}
                    style={fleetSlot(i, investing)}
                />
            ))}
            {investing
                ? entries(game.hand).map(([id, n], i) => (
                      <MiniCard
                          key={`hand-${id}`}
                          id={id}
                          count={n}
                          // Face down once it is bought.
                          faceDown={game.ready}
                          style={handSlot(i)}
                      />
                  ))
                : // Same keys as in the hand, so they move rather than appear.
                  joining.map(([id, n]) => (
                      <MiniCard
                          key={`hand-${id}`}
                          id={id}
                          count={n}
                          leaving
                          style={fleetSlot(
                              fleet.findIndex(([owned]) => owned === id),
                              false,
                          )}
                      />
                  ))}
        </div>
    );
}

function MiniCard({
    id,
    count,
    faceDown = false,
    leaving = false,
    style,
}: {
    id: FacilityId;
    count: number;
    faceDown?: boolean;
    /** On its way into the fleet, where it merges with the card there. */
    leaving?: boolean;
    style: React.CSSProperties;
}) {
    return (
        <div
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
                    style={{ background: cardFrame({ id }) }}
                >
                    <div className="flex size-full flex-col rounded-[5px] bg-[#fbfaf5] p-1 text-[#23352a]">
                        <img
                            src={workshopFacilityImages[id]}
                            alt=""
                            className="h-[68px] w-full rounded-[3px] object-cover"
                        />
                        <span className="mt-auto pl-0.5 text-[18px] leading-none font-bold">
                            ×{count}
                        </span>
                    </div>
                </div>
                <div className="absolute inset-0 rotate-y-180 rounded-lg border-4 border-[#f7f4ea] bg-[repeating-linear-gradient(45deg,#2f5d46_0_6px,#3b7055_6px_12px)] shadow-md backface-hidden" />
            </div>
        </div>
    );
}

/* -------------------------------------------------------------- picked up */

export function Contents({ id, game }: { id: ObjectId; game: Game }) {
    switch (id) {
        case "tablet":
            return <TabletContents game={game} />;
        case "newspaper":
        case "oldnews":
            return (
                // Cancels the report's own frame: the object is the paper.
                <div className="[&>div]:shadow-none!">
                    <RecapForRound round={1} />
                </div>
            );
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
            return <BrochureContents game={game} />;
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
            return <PricesContents game={game} />;
    }
}

/** The material of the object itself, behind its contents. */
export function panelClass(id: ObjectId): string {
    switch (id) {
        case "tablet":
            return TABLET_OPEN;
        case "newspaper":
        case "oldnews":
            return "bg-white text-neutral-900";
        case "welcome":
            return "rounded-[4px] border-[10px] border-[#f7f4ea] bg-[#2f5d46] text-[#f7f4ea]";
        case "brochure":
            return "rounded-[3px] bg-[#e8e2cf] text-[#23352a]";
        case "cards":
            return "rounded-2xl bg-[#28483a] text-[#f7f4ea]";
        default:
            return PAPER;
    }
}

function Title({ children }: { children: ReactNode }) {
    return (
        <h2 className="font-titles text-[22px] leading-tight font-semibold">
            {children}
        </h2>
    );
}

const PAPER_BUTTON =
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
    { id: "balance-sheet", label: "Balance sheet", icon: Scale },
];

function TabletContents({ game }: { game: Game }) {
    const { nav, moment } = game;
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
                    <div className="border-b border-border-brand bg-surface-card">
                        <SliderRow nav={nav} seasonsOnly />
                    </div>
                    <div className="@container min-h-0 flex-1 overflow-auto">
                        {/* The pages were drawn for a full window. */}
                        <div className="p-4 [zoom:0.8]">
                            <TabContent nav={nav} />
                        </div>
                    </div>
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

/* ---- brochure, cards, budget, prices: rough */

function BrochureContents({ game }: { game: Game }) {
    const investing = game.moment.phase === "Investment" && !game.ready;
    return (
        <div className="px-6 pb-6">
            <Title>Power plants and storage</Title>
            {investing ? null : (
                <p className="mt-1 text-[14px]">
                    You can buy in the next Investment phase.
                </p>
            )}
            <div className="mt-4 grid grid-cols-3 gap-x-4 gap-y-5">
                {game.facilities
                    .filter((facility) => facility.for_sale)
                    .map((facility) => {
                        const inHand = game.hand[facility.id] ?? 0;
                        return (
                            <div key={facility.id}>
                                <img
                                    src={workshopFacilityImages[facility.id]}
                                    alt=""
                                    className="aspect-[16/10] w-full object-cover"
                                />
                                <p className="mt-1.5 leading-tight font-semibold">
                                    {facility.name}
                                </p>
                                <div className="mt-1 flex items-center justify-between gap-1 text-[14px]">
                                    <Money amount={facility.price} />
                                    {investing ? (
                                        <button
                                            type="button"
                                            disabled={
                                                facility.price > game.moneyLeft
                                            }
                                            onClick={() =>
                                                game.changeHand(facility.id, 1)
                                            }
                                            className={cn(
                                                PAPER_BUTTON,
                                                "px-2 py-0.5 enabled:hover:bg-[#2f5d46]/10",
                                            )}
                                        >
                                            {inHand > 0
                                                ? `Add (${inHand} in hand)`
                                                : "Add"}
                                        </button>
                                    ) : null}
                                </div>
                            </div>
                        );
                    })}
            </div>
        </div>
    );
}

function CardsContents({ game }: { game: Game }) {
    const row = (counts: Counts, controls: boolean) => (
        <ul className="flex flex-wrap gap-3">
            {entries(counts).map(([id, n]) => (
                <li
                    key={id}
                    className="w-36 rounded-xl p-1.5 shadow-md"
                    style={{ background: cardFrame({ id }) }}
                >
                    <div className="rounded-lg bg-[#fbfaf5] p-1.5 text-[#23352a]">
                        <img
                            src={workshopFacilityImages[id]}
                            alt=""
                            className="aspect-[16/10] w-full rounded object-cover"
                        />
                        <p className="mt-1 h-9 text-[14px] leading-tight font-semibold">
                            {nameOf(game, id)}
                        </p>
                        <div className="flex items-center justify-center gap-2 text-[16px] font-bold">
                            {controls ? (
                                <HandButton
                                    label="Remove one"
                                    onClick={() => game.changeHand(id, -1)}
                                >
                                    <Minus className="size-4" />
                                </HandButton>
                            ) : null}
                            ×{n}
                            {controls ? (
                                <HandButton
                                    label="Add one"
                                    onClick={() => game.changeHand(id, 1)}
                                >
                                    <Plus className="size-4" />
                                </HandButton>
                            ) : null}
                        </div>
                    </div>
                </li>
            ))}
        </ul>
    );
    return (
        <div className="space-y-5 px-6 pb-6">
            {game.moment.phase === "Investment" ? (
                <section className="space-y-2">
                    <Title>{game.ready ? "Just bought" : "Your hand"}</Title>
                    {entries(game.hand).length > 0 ? (
                        row(game.hand, !game.ready)
                    ) : (
                        <p>Add facilities from the brochure.</p>
                    )}
                </section>
            ) : null}
            <section className="space-y-2">
                <Title>Your fleet</Title>
                {entries(game.fleet).length > 0 ? (
                    row(game.fleet, false)
                ) : (
                    <p>You own no facilities yet.</p>
                )}
            </section>
        </div>
    );
}

function HandButton({
    label,
    onClick,
    children,
}: {
    label: string;
    onClick: () => void;
    children: ReactNode;
}) {
    return (
        <button
            type="button"
            aria-label={label}
            onClick={onClick}
            className="cursor-pointer rounded p-1 hover:bg-[#2f5d46]/15"
        >
            {children}
        </button>
    );
}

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
        </div>
    );
}

function PricesContents({ game }: { game: Game }) {
    return (
        <div className="px-6 pb-6">
            <Title>Your prices</Title>
            <p className="text-[14px]">Round 2, spring. Money per MWh.</p>
            <ul className="mt-3">
                {entries(game.fleet).map(([id, n]) => (
                    <li
                        key={id}
                        className={cn(
                            "flex items-center gap-3 border-b py-2.5",
                            RULE,
                        )}
                    >
                        <img
                            src={workshopFacilityImages[id]}
                            alt=""
                            className="h-10 w-14 rounded object-cover"
                        />
                        <label
                            htmlFor={`desk-price-${id}`}
                            className="flex-1 leading-tight font-semibold"
                        >
                            {nameOf(game, id)} ×{n}
                        </label>
                        <input
                            id={`desk-price-${id}`}
                            type="number"
                            value={game.prices[id] ?? 0}
                            onChange={(event) =>
                                game.setPrice(id, Number(event.target.value))
                            }
                            className="w-20 rounded-md border-2 border-[#2f5d46] bg-white px-2 py-1 text-right text-[16px] font-bold outline-none focus-visible:ring-2 focus-visible:ring-[#2f5d46]"
                        />
                    </li>
                ))}
            </ul>
            <p className="mt-4 text-[13px]">
                Fuel prices and fuel orders go here too. Their layout is a
                ticket of its own.
            </p>
        </div>
    );
}
