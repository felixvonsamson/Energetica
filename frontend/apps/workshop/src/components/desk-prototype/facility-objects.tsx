/**
 * PROTOTYPE (#1573) — throwaway. The brochure, the hand and the fleet when
 * picked up, in three variants:
 *
 * - A, "Side by side": the brochure is a grid of full cards. The hand and the
 *   fleet are two rows beside it, overlapping sideways.
 * - B, "Held hand": the whole catalog fits in columns of overlapping cards, and
 *   the hand and the fleet stick out of the screen's bottom edge.
 * - C, "Table and card": the brochure compares every facility in a table, with
 *   one card on its right page. The hand and the fleet are a column of strips.
 *
 * Where cards overlap, the pointer is tested against fixed strips, not against
 * the drawn cards, so a card coming forward never changes what is hovered. The
 * count under a card stays where it is when its card comes forward.
 */

import { formatMass, formatPower } from "@energetica/core/format-utils";
import {
    CardFooterRow,
    LifetimePips,
} from "@energetica/facility-cards/components/facility-card";
import {
    constructionLagLabel,
    formatCatalogPrice,
    isStorage,
    roundsLabel,
    workshopFacilityColor,
    workshopFacilityImages,
} from "@energetica/facility-cards/lib/workshop-facilities";
import { Button } from "@energetica/ui/components/button";
import {
    Dialog,
    DialogClose,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "@energetica/ui/components/dialog";
import { Money } from "@energetica/ui/components/money";
import { cn } from "@energetica/ui/lib/utils";
import { Minus, Plus, Trash2 } from "lucide-react";
import {
    type CSSProperties,
    type ReactNode,
    useContext,
    useEffect,
    useLayoutEffect,
    useRef,
    useState,
} from "react";

import {
    type Counts,
    entries,
    type Facility,
    type FacilityId,
    type Game,
    LOAN,
    MiniCard,
    Title,
} from "@/components/desk-prototype/objects";
import { ClosingContext } from "@/components/desk-prototype/open-object";
import { WorkshopFacilityCard } from "@/components/workshop-facility-card";
import { constructionLagWarning } from "@/lib/workshop-fleet";

/** The real card's size. Every card is the same height. */
export const CARD = { width: 240, height: 301 };
const LABEL_HEIGHT = 30;
/** The room under a card for its count. */
const TAG_ROOM = 38;
/** A: the room the pile of the hand's money takes beside the hand. */
const PILE_ROOM = 140;

const byId = (game: Game, id: FacilityId) =>
    game.facilities.find((facility) => facility.id === id);
const isInvesting = (game: Game) =>
    game.moment.phase === "Investment" && !game.ready;

/* ---------------------------------------------------------------- a card */

export function Card({
    game,
    id,
    zoom = 1,
    faceDown = false,
    delay = 0,
    fleet = false,
    roundsLeft,
}: {
    game: Game;
    id: FacilityId;
    zoom?: number;
    faceDown?: boolean;
    /** Before it flips, in ms, so a hand turns over card by card. */
    delay?: number;
    /** Shows the lifetime left instead of the whole lifetime. */
    fleet?: boolean;
    /** Shows one copy, with the Rounds it has left. */
    roundsLeft?: number;
}) {
    const facility = byId(game, id);
    if (!facility) return null;
    return (
        <div
            data-card
            className="perspective-[1200px]"
            style={{ width: CARD.width * zoom }}
        >
            <div
                className="relative transition-transform duration-500 transform-3d"
                style={{
                    transform: `rotateY(${faceDown ? 180 : 0}deg)`,
                    transitionDelay: `${delay}ms`,
                }}
            >
                <div className="backface-hidden" style={{ zoom }}>
                    <WorkshopFacilityCard
                        facility={facility}
                        footer={
                            roundsLeft !== undefined ? (
                                <OneLifetime
                                    left={roundsLeft}
                                    facility={facility}
                                />
                            ) : fleet ? (
                                <LifetimeLeft game={game} facility={facility} />
                            ) : undefined
                        }
                    />
                </div>
                <div className="absolute inset-0 rotate-y-180 rounded-2xl border-[7px] border-[#f7f4ea] bg-[repeating-linear-gradient(45deg,#2f5d46_0_10px,#3b7055_10px_20px)] shadow-lg backface-hidden" />
            </div>
        </div>
    );
}

/** [Rounds left, copies], the longest first. */
function lifetimeGroups(game: Game, id: FacilityId): [number, number][] {
    const groups = new Map<number, number>();
    for (const left of game.lifetimes[id] ?? [])
        groups.set(left, (groups.get(left) ?? 0) + 1);
    return [...groups].sort(([a], [b]) => b - a);
}

function LifetimeLeft({ game, facility }: { game: Game; facility: Facility }) {
    const groups = lifetimeGroups(game, facility.id);
    const [first] = groups;
    if (!first) return null;
    if (groups.length > 1)
        return (
            <CardFooterRow
                left="Left"
                right={groups
                    .map(([left, n]) => `×${n} ${roundsLabel(left)}`)
                    .join(", ")}
            />
        );
    return <OneLifetime left={first[0]} facility={facility} />;
}

function OneLifetime({ left, facility }: { left: number; facility: Facility }) {
    return (
        <CardFooterRow
            left="Left"
            right={
                <>
                    <LifetimePips
                        left={left}
                        total={facility.lifetime_rounds}
                        color={workshopFacilityColor(facility.id)}
                    />
                    {roundsLabel(left)}
                </>
            }
        />
    );
}

/**
 * Sends a copy of a card to its place in the hand, or to the budget slip when
 * the hand is not in view.
 */
function fly(id: FacilityId, from: Element | null, reduced: boolean) {
    // Once the hand has made room for it.
    flyBetween(
        from,
        () =>
            document.querySelector(`[data-hand-target="${id}"]`) ??
            document.querySelector("[data-slip]"),
        reduced,
        30,
    );
}

/**
 * A card taken out of the hand flies back to its place in the brochure, or
 * lifts away if the brochure is not open. Call it before the hand changes, so
 * the card is still there to copy.
 */
function flyBack(id: FacilityId, reduced: boolean) {
    const inHand = document.querySelectorAll(`[data-hand-target="${id}"]`);
    flyBetween(
        inHand[inHand.length - 1] ?? null,
        () => document.querySelector(`[data-catalog="${id}"] [data-card]`),
        reduced,
        0,
    );
}

/** A copy of `from` flies to where `target` is after `delay` ms. */
export function flyBetween(
    from: Element | null,
    target: () => Element | null,
    reduced: boolean,
    delay: number,
) {
    if (!from || reduced) return;
    const start = from.getBoundingClientRect();
    const copy = from.cloneNode(true) as HTMLElement;
    // On the desk, `from` is drawn smaller or larger than its own size.
    const own =
        start.width / ((from as HTMLElement).offsetWidth || start.width);
    Object.assign(copy.style, {
        position: "fixed",
        left: `${start.left}px`,
        top: `${start.top}px`,
        zIndex: "200",
        pointerEvents: "none",
        transformOrigin: "top left",
    });
    const go = () => {
        const to = target();
        document.body.append(copy);
        if (!to) {
            copy.animate(
                [
                    { transform: `scale(${own})`, opacity: 1 },
                    {
                        transform: `translateY(-60px) scale(${own}) rotate(-4deg)`,
                        opacity: 0,
                    },
                ],
                { duration: 320, easing: "ease-in" },
            ).onfinish = () => copy.remove();
            return;
        }
        const end = to.getBoundingClientRect();
        const scale = end.width / start.width;
        const dx = end.left - start.left;
        const dy = end.top - start.top;
        copy.animate(
            [
                { transform: `scale(${own})`, opacity: 1 },
                {
                    transform: `translate(${dx * 0.55}px, ${dy * 0.5 - 50}px) scale(${(own * (1 + scale)) / 2}) rotate(4deg)`,
                    opacity: 1,
                    offset: 0.5,
                },
                {
                    transform: `translate(${dx}px, ${dy}px) scale(${own * scale})`,
                    opacity: 0.9,
                },
            ],
            { duration: 460, easing: "ease-in-out" },
        ).onfinish = () => copy.remove();
    };
    if (delay > 0) setTimeout(go, delay);
    else go();
}

/**
 * Moves an open card from its small copy on the desk to its place, or back. A
 * card with no copy on the desk fades instead.
 */
function flyWithDesk(
    element: HTMLElement,
    key: string,
    back: boolean,
    reduced: boolean,
) {
    const options = {
        duration: reduced ? 140 : 380,
        easing: "cubic-bezier(0.2, 0.85, 0.25, 1)",
        fill: "both" as const,
    };
    const mini = document.querySelector(`[data-mini="${key}"]`);
    if (reduced || !mini) {
        element.animate({ opacity: back ? [1, 0] : [0, 1] }, options);
        return;
    }
    const to = element.getBoundingClientRect();
    const from = mini.getBoundingClientRect();
    const onDesk = `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(${from.width / to.width})`;
    element.style.transformOrigin = "top left";
    element.animate(
        { transform: back ? ["none", onDesk] : [onDesk, "none"] },
        options,
    );
}

/* ------------------------------------------------------------ small parts */

function useSize() {
    const ref = useRef<HTMLDivElement>(null);
    const [size, setSize] = useState({ width: 0, height: 0 });
    useLayoutEffect(() => {
        const element = ref.current;
        if (!element) return;
        const measure = () =>
            setSize({
                width: element.clientWidth,
                height: element.clientHeight,
            });
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(element);
        return () => observer.disconnect();
    }, []);
    return [ref, size] as const;
}

/** The hand's cost and the money left, clipped to the brochure. */
function BudgetSlip({ game }: { game: Game }) {
    const { moneyLeft } = game;
    return (
        <dl
            data-slip
            className="flex shrink-0 rotate-1 gap-5 bg-[#fbfaf5] px-4 py-1.5 text-[13px] leading-tight shadow-[0_2px_5px_rgba(0,0,0,0.35)]"
        >
            <div>
                <dt>This selection</dt>
                <dd className="text-[17px] font-bold">
                    <Money amount={game.handCost} />
                </dd>
            </div>
            <div>
                <dt>Money left</dt>
                <dd
                    className={cn(
                        "text-[17px] font-bold",
                        moneyLeft < 0 && "text-[#b3261e]",
                    )}
                >
                    <Money amount={moneyLeft} />
                </dd>
            </div>
        </dl>
    );
}

/** Why one more cannot be added, or null when it can. */
function refusal(game: Game, facility: Facility): string | null {
    const had = (game.fleet[facility.id] ?? 0) + (game.hand[facility.id] ?? 0);
    if (facility.max_owned !== null && had >= facility.max_owned)
        return `Limit of ${facility.max_owned}`;
    if (facility.price > game.moneyLeft) return "Too expensive";
    return null;
}

/** The price tag, which adds the facility to the hand. */
function AddTag({
    game,
    facility,
    source,
    small = false,
}: {
    game: Game;
    facility: Facility;
    /** The card that flies to the hand. */
    source: (button: HTMLElement) => Element | null;
    small?: boolean;
}) {
    const reason = refusal(game, facility);
    const inHand = game.hand[facility.id] ?? 0;
    // A facility that takes Rounds to build asks first (#1414).
    const [confirming, setConfirming] = useState<HTMLElement | null>(null);
    const lagLabel = constructionLagLabel(facility.construction_lag_rounds);
    const add = (button: HTMLElement) => {
        fly(facility.id, source(button), game.reduced);
        game.changeHand(facility.id, 1);
    };
    const price = (
        <Money
            amount={facility.price}
            format={formatCatalogPrice}
            className="font-extrabold"
        />
    );
    const look = cn(
        "flex items-center gap-2 rounded-md border border-[#2f5d46]/45 bg-[#fbfaf5] whitespace-nowrap text-[#23352a] shadow-sm",
        small ? "h-[25px] px-1.5 text-[13px]" : "h-8 px-2.5 text-[14px]",
    );
    if (!isInvesting(game)) return <span className={look}>{price}</span>;
    return (
        <>
            <button
                type="button"
                data-add
                disabled={reason !== null}
                aria-label={`Add ${facility.name} to your selection${reason ? `: ${reason}` : ""}`}
                onClick={(event) => {
                    event.stopPropagation();
                    if (facility.construction_lag_rounds > 0)
                        setConfirming(event.currentTarget);
                    else add(event.currentTarget);
                }}
                className={cn(
                    look,
                    "cursor-pointer outline-none enabled:hover:bg-[#e3ecdf] focus-visible:ring-2 focus-visible:ring-[#2f5d46] disabled:cursor-default disabled:bg-[#e4e2db] disabled:text-[#23352a]/60",
                )}
            >
                {price}
                <span className="flex items-center gap-0.5 font-semibold">
                    {reason && !small ? (
                        reason
                    ) : (
                        <>
                            <Plus className="size-4" />
                            {small ? null : "Add"}
                        </>
                    )}
                </span>
                {inHand > 0 ? (
                    <span className="rounded bg-[#2f5d46] px-1 text-[12px] font-bold text-white">
                        ×{inHand}
                    </span>
                ) : null}
            </button>
            <Dialog
                open={confirming !== null}
                onOpenChange={(open) => !open && setConfirming(null)}
            >
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>{lagLabel}</DialogTitle>
                        <DialogDescription>
                            {constructionLagWarning(
                                facility.name,
                                facility.construction_lag_rounds,
                            )}
                        </DialogDescription>
                    </DialogHeader>
                    <DialogFooter>
                        <DialogClose asChild>
                            <Button variant="outline">Cancel</Button>
                        </DialogClose>
                        <Button
                            onClick={() => {
                                const button = confirming;
                                setConfirming(null);
                                if (button && refusal(game, facility) === null)
                                    add(button);
                            }}
                        >
                            Add to your selection
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </>
    );
}

/** The count under a card. The card in front can be changed from here. */
function CountTag({
    game,
    id,
    count,
    controls,
    children,
}: {
    game: Game;
    id: FacilityId;
    count: number;
    controls: boolean;
    children?: ReactNode;
}) {
    const facility = byId(game, id);
    // The buttons sit either side of the count, so the count never moves.
    const chip =
        "absolute top-0 flex size-8 cursor-pointer items-center justify-center rounded-md bg-[#fbfaf5] text-[#23352a] shadow-[0_2px_4px_rgba(0,0,0,0.4)] outline-none enabled:hover:bg-[#e9e4d2] focus-visible:ring-2 focus-visible:ring-[#2f5d46] disabled:cursor-default disabled:text-[#23352a]/35";
    return (
        <span className="pointer-events-auto relative flex h-8 min-w-11 items-center justify-center gap-1 rounded-md bg-[#fbfaf5] px-2 text-[16px] font-bold whitespace-nowrap text-[#23352a] shadow-[0_2px_4px_rgba(0,0,0,0.4)]">
            {controls ? (
                <button
                    type="button"
                    aria-label={`Remove one ${facility?.name}`}
                    onClick={() => {
                        flyBack(id, game.reduced);
                        game.changeHand(id, -1);
                    }}
                    className={cn(chip, "right-full mr-1")}
                >
                    <Minus className="size-4" />
                </button>
            ) : null}
            <span
                key={count}
                className="motion-safe:animate-[desk-join_250ms_ease-out]"
            >
                ×{count}
            </span>
            {children}
            {controls ? (
                <button
                    type="button"
                    aria-label={`Add one ${facility?.name}`}
                    disabled={!facility || refusal(game, facility) !== null}
                    onClick={() => game.changeHand(id, 1)}
                    className={cn(chip, "left-full ml-1")}
                >
                    <Plus className="size-4" />
                </button>
            ) : null}
        </span>
    );
}

function RowLabel({
    children,
    style,
}: {
    children: ReactNode;
    style?: CSSProperties;
}) {
    return (
        <span
            className="absolute rounded bg-[#f7f4ea] px-2.5 py-0.5 text-[15px] leading-tight font-semibold whitespace-nowrap text-[#23352a] shadow"
            style={style}
        >
            {children}
        </span>
    );
}

/* --------------------------------------------------------------- brochure */

export function BrochureContents({ game }: { game: Game }) {
    const forSale = game.facilities.filter((facility) => facility.for_sale);
    const investing = game.moment.phase === "Investment";
    const round = game.moment.round ?? 1;
    if (game.variant !== "A")
        return (
            <div className="flex h-full flex-col">
                <div className="flex shrink-0 items-center justify-between gap-4 px-6 pb-3">
                    <Title>Power plants and storage</Title>
                    {investing ? <BudgetSlip game={game} /> : null}
                </div>
                <div className="min-h-0 flex-1">
                    {game.variant === "B" ? (
                        <CardColumns game={game} forSale={forSale} />
                    ) : (
                        <CardTable game={game} forSale={forSale} />
                    )}
                </div>
            </div>
        );
    return (
        <div className="relative h-full">
            {/* The fold between the two pages. */}
            <div
                aria-hidden
                className="pointer-events-none absolute inset-0 z-10 bg-[linear-gradient(90deg,transparent_calc(50%-22px),rgba(0,0,0,0.07)_calc(50%-6px),rgba(0,0,0,0.2)_50%,rgba(0,0,0,0.06)_calc(50%+6px),transparent_calc(50%+22px))]"
            />
            <div className="@container h-full overflow-auto">
                <header className="grid grid-cols-2 gap-x-[52px] px-4 font-['Barlow_Condensed']">
                    <div className="border-b-[3px] border-[#1f2328] pb-1.5">
                        <p className="w-max bg-[#2f5d46] px-1.5 text-[15px] leading-snug font-extrabold text-white">
                            Gridworks
                        </p>
                        <h2 className="mt-1 text-[28px] leading-[0.95] font-extrabold">
                            Power plants and storage
                        </h2>
                    </div>
                    <div className="flex flex-col justify-end border-b-[3px] border-[#1f2328] pb-1.5">
                        {!game.budgetOnTop && investing ? (
                            <BudgetSlip game={game} />
                        ) : (
                            <p className="text-right text-[17px] leading-tight font-semibold">
                                Prices for Round {round}
                            </p>
                        )}
                    </div>
                </header>
                {isInvesting(game) ? null : (
                    <p className="px-4 pt-2 text-[14px] font-semibold">
                        {investing
                            ? "This selection is bought."
                            : "You can buy in the next Investment phase."}
                    </p>
                )}
                <div className="grid grid-cols-[240px_240px] justify-center gap-x-[52px] gap-y-5 px-4 pt-4 pb-8 @[1050px]:grid-cols-[repeat(4,240px)] @[1050px]:gap-x-6 @[1050px]:px-2">
                    {forSale.map((facility) => (
                        <CatalogCard
                            key={facility.id}
                            game={game}
                            facility={facility}
                        />
                    ))}
                </div>
            </div>
        </div>
    );
}

/**
 * The selection beside the open brochure (#1619), as the small cards that lie
 * on its cover. Only the brochure adds to it; from here a copy can be thrown
 * out. It has no panel: the cards lie on the dimmed desk.
 */
export function SelectionColumn({
    game,
    closing,
    style,
}: {
    game: Game;
    /** The brochure is being put down, and the cards with it. */
    closing: boolean;
    style: CSSProperties;
}) {
    const cards = entries(game.hand);
    const minis = useRef(new Map<string, HTMLDivElement>());
    useLayoutEffect(() => {
        for (const [id, element] of minis.current)
            flyWithDesk(element, `hand-${id}`, closing, game.reduced);
        // Only when the brochure is picked up or put down.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [closing]);
    const chrome = closing
        ? "invisible"
        : "motion-safe:animate-[desk-chrome_420ms_both]";
    return (
        <section
            aria-label="Your selection"
            className="pointer-events-none absolute z-[101] flex flex-col gap-3 text-[#f7f4ea]"
            style={style}
        >
            <h3
                className={cn(
                    "w-max rounded bg-[#f7f4ea] px-2.5 py-0.5 text-[15px] font-semibold text-[#23352a] shadow",
                    chrome,
                )}
            >
                {game.ready ? "Just bought" : "Selection"}
            </h3>
            {cards.length === 0 ? (
                <p
                    className={cn(
                        "rounded-lg border-2 border-dashed border-white/60 p-3 text-[15px] leading-snug font-semibold",
                        chrome,
                    )}
                >
                    Click a facility in the brochure to select it
                </p>
            ) : null}
            <div
                className={cn(
                    "flex min-h-0 flex-col gap-3",
                    // Would cut off the cards on their way to the desk.
                    cards.length > 4 && !closing && "overflow-y-auto",
                )}
            >
                {cards.map(([id, count]) => {
                    const facility = byId(game, id);
                    return (
                        <div
                            key={id}
                            className="pointer-events-auto flex shrink-0 gap-2.5"
                        >
                            <div
                                ref={(element) => {
                                    if (element) minis.current.set(id, element);
                                    else minis.current.delete(id);
                                }}
                                data-hand-target={id}
                                className="relative z-10 h-[124px] w-[88px] shrink-0"
                            >
                                <MiniCard
                                    id={id}
                                    count={count}
                                    corner
                                    faceDown={game.ready}
                                    style={{ left: 0, top: 0 }}
                                />
                            </div>
                            <div
                                className={cn(
                                    "-ml-3.5 flex min-w-0 flex-1 flex-col items-start rounded-r-lg bg-[#23352a] py-1.5 pr-1 pl-3 text-[14px] leading-tight",
                                    chrome,
                                )}
                            >
                                <p className="font-semibold">
                                    {facility?.name}
                                </p>
                                <p className="mt-0.5 tabular-nums">
                                    <Money amount={cardCost(game, id, count)} />
                                </p>
                                {game.ready ? null : (
                                    <button
                                        type="button"
                                        aria-label={`Remove one ${facility?.name} from your selection`}
                                        title="Remove one"
                                        onClick={() => {
                                            flyBack(id, game.reduced);
                                            game.changeHand(id, -1);
                                        }}
                                        className="mt-auto flex size-9 cursor-pointer items-center justify-center rounded-md bg-[#fbfaf5] text-[#23352a] shadow-[0_2px_4px_rgba(0,0,0,0.4)] outline-none hover:bg-[#b3261e] hover:text-white focus-visible:ring-2 focus-visible:ring-white"
                                    >
                                        <Trash2 className="size-4.5" />
                                    </button>
                                )}
                            </div>
                        </div>
                    );
                })}
            </div>
        </section>
    );
}

/**
 * A: one card of the brochure, with its price tag under it. The tag has one
 * face: the price and "Add", or why the facility cannot be added. It used to
 * turn over on hover to say "Click to add" and the counts, but the hand and the
 * fleet beside the brochure already show the counts.
 */
function CatalogCard({ game, facility }: { game: Game; facility: Facility }) {
    const { id } = facility;
    const canAdd = isInvesting(game) && refusal(game, facility) === null;
    return (
        <div data-catalog={id} className="flex flex-col items-center gap-2">
            {/* A larger target for the button under it, which is what the
                keyboard uses. */}
            {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions */}
            <div
                onClick={(event) => {
                    const { target, currentTarget } = event;
                    // The card's own notes open on a click.
                    if ((target as HTMLElement).closest("button, a")) return;
                    currentTarget.parentElement
                        ?.querySelector<HTMLButtonElement>("[data-add]")
                        ?.click();
                }}
                className={cn(
                    "rounded-2xl transition-[translate,box-shadow] duration-150",
                    canAdd &&
                        "cursor-pointer hover:-translate-y-1 hover:shadow-[0_8px_16px_rgba(0,0,0,0.3)] active:translate-y-0",
                )}
            >
                <Card game={game} id={id} />
            </div>
            <AddTag
                game={game}
                facility={facility}
                source={() =>
                    document.querySelector(`[data-catalog="${id}"] [data-card]`)
                }
            />
        </div>
    );
}

/**
 * The money, in the strip beside the clock. PROTOTYPE (#1597): in A and B it
 * shows only the money that is still free, since the hand's money has gone to
 * the hand. In C it stays here, split into free money and the hand's.
 */
export function TopBudget({ game }: { game: Game }) {
    const investing = game.moment.phase === "Investment";
    const loan = game.loan === "taken" ? LOAN.amount : 0;
    const cash = game.cash + loan;
    const handCost = useHandMoneyFlight(game);
    const item = (label: string, amount: number, alert = false) => (
        <div>
            <dt className="text-[12px]">{label}</dt>
            <dd
                className={cn(
                    "text-[17px] font-bold",
                    alert && "text-[#b3261e]",
                )}
            >
                <Money amount={amount} />
            </dd>
        </div>
    );
    const pill =
        "flex h-12 items-center rounded-full bg-[#f7f4ea] leading-tight text-[#23352a] shadow-[0_3px_10px_rgba(0,0,0,0.4)]";
    if (!investing)
        return (
            <dl data-slip className={cn(pill, "px-5")}>
                {item("Cash", cash)}
            </dl>
        );
    if (game.money === "D") return <CommittedStrip game={game} />;
    if (game.money !== "C")
        return (
            <dl data-slip className={cn(pill, "px-5")}>
                {item("Cash", game.moneyLeft, game.moneyLeft < 0)}
            </dl>
        );
    // C: one strip cut in two, the hand's part in the hand's colour.
    const share = cash > 0 ? Math.min(1, handCost / cash) : 0;
    return (
        <dl data-slip className={cn(pill, "relative overflow-hidden p-0")}>
            <div className="flex h-full flex-col justify-center px-5">
                <dt className="text-[12px]">Free</dt>
                <dd className="text-[17px] font-bold">
                    <Money amount={game.moneyLeft} />
                </dd>
            </div>
            <div
                className={cn(
                    "flex h-full flex-col justify-center bg-[#a9bd8f] px-5 transition-opacity",
                    handCost === 0 && "opacity-60",
                )}
            >
                <dt className="text-[12px]">
                    {game.ready
                        ? "Spent on your selection"
                        : "In your selection"}
                </dt>
                <dd className="text-[17px] font-bold">
                    <Money amount={handCost} />
                </dd>
            </div>
            {/* How much of the cash the hand takes. */}
            <div className="absolute inset-x-5 bottom-1 h-[3px] rounded-full bg-[#23352a]/15">
                <div
                    className="h-full rounded-full bg-[#4f6b42] transition-[width] duration-500"
                    style={{ width: `${share * 100}%` }}
                />
            </div>
        </dl>
    );
}

/**
 * A: while the hand's money changes, a banknote flies between the strip and the
 * pile beside the hand. Returns the hand's cost.
 */
function useHandMoneyFlight(game: Game) {
    const before = useRef(game.handCost);
    useEffect(() => {
        const change = game.handCost - before.current;
        before.current = game.handCost;
        if (game.money !== "A" || change === 0 || game.reduced) return;
        // The last pile in the page: the open hand's, over the tray's.
        const piles = document.querySelectorAll("[data-held]");
        const pile = piles[piles.length - 1] ?? null;
        const strip = document.querySelector("[data-slip]");
        if (!pile || !strip) return;
        const note = document.createElement("div");
        note.className =
            "pointer-events-none fixed z-[210] h-7 w-14 rounded-[3px] border border-[#4f6b42] bg-[#dfe8cf] shadow-md";
        const [from, to] = change > 0 ? [strip, pile] : [pile, strip];
        const a = from.getBoundingClientRect();
        const b = to.getBoundingClientRect();
        Object.assign(note.style, {
            left: `${a.left + a.width / 2 - 28}px`,
            top: `${a.top + a.height / 2 - 14}px`,
        });
        document.body.append(note);
        const dx = b.left + b.width / 2 - (a.left + a.width / 2);
        const dy = b.top + b.height / 2 - (a.top + a.height / 2);
        note.animate(
            [
                { transform: "none" },
                {
                    transform: `translate(${dx * 0.5}px, ${dy * 0.5 - 40}px) rotate(-8deg)`,
                    offset: 0.5,
                },
                { transform: `translate(${dx}px, ${dy}px)`, opacity: 0.6 },
            ],
            // After the card, which waits 30 ms for the hand to make room.
            { duration: 520, delay: 120, easing: "ease-in-out", fill: "both" },
        ).onfinish = () => note.remove();
    }, [game.handCost, game.money, game.reduced]);
    return game.handCost;
}

/**
 * A: the hand's money, a pile of banknotes beside the hand until the hand is
 * bought.
 */
export function HeldMoney({
    game,
    small = false,
    style,
}: {
    game: Game;
    small?: boolean;
    style?: CSSProperties;
}) {
    const empty = game.handCost === 0;
    const notes = empty ? 0 : Math.min(4, 1 + Math.floor(game.handCost / 40e6));
    const w = small ? 64 : 96;
    const h = small ? 34 : 50;
    return (
        <div
            data-held
            className="pointer-events-none absolute flex flex-col items-center gap-1"
            style={style}
        >
            <div className="relative" style={{ width: w + 10, height: h + 10 }}>
                {empty ? (
                    <div
                        className="absolute rounded-[4px] border-2 border-dashed border-white/70"
                        style={{ left: 5, top: 5, width: w, height: h }}
                    />
                ) : (
                    Array.from({ length: notes }, (_, i) => (
                        <div
                            key={i}
                            className="absolute flex items-center justify-center rounded-[4px] border border-[#4f6b42] bg-[#dfe8cf] shadow-[0_2px_3px_rgba(0,0,0,0.35)] motion-safe:animate-[desk-join_250ms_ease-out_both]"
                            style={{
                                left: 5 + (i % 2) * 3,
                                top: 8 - i * 3,
                                width: w,
                                height: h,
                                transform: `rotate(${[-3, 2, -1, 3][i]}deg)`,
                            }}
                        >
                            <span className="size-[40%] rounded-full border border-[#4f6b42]/60" />
                        </div>
                    ))
                )}
                {game.ready && !empty ? (
                    <span className="absolute inset-0 flex items-center justify-center motion-safe:animate-[desk-stamp_300ms_ease-out_both]">
                        <span className="-rotate-12 rounded border-2 border-[#b3261e] px-1.5 text-[15px] font-black tracking-wider text-[#b3261e] uppercase">
                            Paid
                        </span>
                    </span>
                ) : null}
            </div>
            <span
                className={cn(
                    "rounded bg-[#f7f4ea] px-2 py-0.5 leading-tight font-bold whitespace-nowrap text-[#23352a] shadow",
                    small ? "text-[13px]" : "text-[15px]",
                )}
            >
                <Money amount={game.handCost} />
            </span>
        </div>
    );
}

/**
 * D: the cash split into what is still available and what the hand has
 * committed. The committed part opens once the hand holds something, and a
 * banknote hops between the two parts whenever the hand changes.
 */
function CommittedStrip({ game }: { game: Game }) {
    const available = useTween(game.moneyLeft);
    const committed = useTween(game.handCost);
    const open = game.handCost > 0;
    const before = useRef(game.handCost);
    useEffect(() => {
        const change = game.handCost - before.current;
        before.current = game.handCost;
        if (change === 0 || game.reduced) return;
        const [from, to] =
            change > 0
                ? ["[data-available]", "[data-committed]"]
                : ["[data-committed]", "[data-available]"];
        // Once the committed part has started to open.
        const id = setTimeout(() => hop(from, to), 120);
        return () => clearTimeout(id);
    }, [game.handCost, game.reduced]);
    const part = "flex h-full flex-col justify-center px-5 whitespace-nowrap";
    return (
        <dl
            data-slip
            className="flex h-12 items-stretch overflow-hidden rounded-full bg-[#f7f4ea] leading-tight text-[#23352a] shadow-[0_3px_10px_rgba(0,0,0,0.4)]"
        >
            <div data-available className={part}>
                <dt className="text-[12px]">Available</dt>
                <dd className="text-[17px] font-bold tabular-nums">
                    <Money amount={available} />
                </dd>
            </div>
            <div
                className="grid transition-[grid-template-columns] duration-300 ease-out"
                style={{ gridTemplateColumns: open ? "1fr" : "0fr" }}
            >
                <div className="min-w-0 overflow-hidden">
                    <div
                        data-committed
                        className={cn(part, "relative h-12 bg-[#a9bd8f]")}
                    >
                        <dt className="text-[12px]">
                            {game.ready ? "Spent" : "Committed"}
                        </dt>
                        <dd className="text-[17px] font-bold tabular-nums">
                            <Money amount={committed} />
                        </dd>
                    </div>
                </div>
            </div>
        </dl>
    );
}

/** A banknote hops from one part of the strip to the other. */
function hop(fromSelector: string, toSelector: string) {
    const from = document.querySelector(fromSelector);
    const to = document.querySelector(toSelector);
    if (!from || !to) return;
    const a = from.getBoundingClientRect();
    const b = to.getBoundingClientRect();
    const note = document.createElement("div");
    note.className =
        "pointer-events-none fixed z-[210] h-5 w-9 rounded-[2px] border border-[#4f6b42] bg-[#dfe8cf] shadow-md";
    Object.assign(note.style, {
        left: `${a.left + a.width / 2 - 18}px`,
        top: `${a.top + a.height / 2 - 10}px`,
    });
    document.body.append(note);
    const dx = b.left + b.width / 2 - (a.left + a.width / 2);
    note.animate(
        [
            { transform: "none", opacity: 0 },
            { opacity: 1, offset: 0.15 },
            {
                transform: `translate(${dx / 2}px, 34px) rotate(${dx > 0 ? 10 : -10}deg)`,
                offset: 0.5,
            },
            { transform: `translate(${dx}px, 0)`, opacity: 0 },
        ],
        { duration: 480, easing: "ease-in-out", fill: "both" },
    ).onfinish = () => note.remove();
}

/** A number that counts towards its new value instead of jumping. */
function useTween(value: number, ms = 450) {
    const [shown, setShown] = useState(value);
    const shownRef = useRef(value);
    useEffect(() => {
        const start = shownRef.current;
        if (start === value) return;
        const began = performance.now();
        let frame = 0;
        const step = (now: number) => {
            const t = Math.min(1, (now - began) / ms);
            const eased = 1 - (1 - t) ** 3;
            const next = Math.round(start + (value - start) * eased);
            shownRef.current = next;
            setShown(next);
            if (t < 1) frame = requestAnimationFrame(step);
        };
        frame = requestAnimationFrame(step);
        return () => cancelAnimationFrame(frame);
    }, [value, ms]);
    return shown;
}

/** B and D: a card's cost beside its count, counting when the count changes. */
function CardCost({ amount }: { amount: number }) {
    const shown = useTween(amount);
    return (
        <span className="ml-1 border-l border-[#23352a]/25 pl-2 font-semibold tabular-nums">
            <Money amount={shown} />
        </span>
    );
}

/** B: what a card's copies in the hand cost. */
export function cardCost(game: Game, id: FacilityId, count: number) {
    return (byId(game, id)?.price ?? 0) * count;
}

interface CatalogProps {
    game: Game;
    forSale: Facility[];
}

function LagNote({ facility }: { facility: Facility }) {
    const label = constructionLagLabel(facility.construction_lag_rounds);
    return label ? (
        <span className="text-[13px] leading-tight font-semibold">{label}</span>
    ) : null;
}

/** B: every card at once, overlapping downwards like a game of patience. */
function CardColumns({ game, forSale }: CatalogProps) {
    const [ref, size] = useSize();
    const [front, setFront] = useState<FacilityId | null>(null);
    /** Clicked, so its stats can be pointed at. */
    const [held, setHeld] = useState<FacilityId | null>(null);
    const zoom = 0.92;
    const width = CARD.width * zoom;
    const height = CARD.height * zoom;
    const columns = Math.max(1, Math.floor((size.width - 20) / (width + 12)));
    const rows = Math.ceil(forSale.length / columns);
    const used = Math.min(columns, Math.ceil(forSale.length / rows));
    const gap = Math.min(40, (size.width - used * width) / (used + 1));
    const start = (size.width - used * width - (used - 1) * gap) / 2;
    const strip =
        rows < 2
            ? height
            : Math.min(
                  height + 12,
                  Math.max(36, (size.height - height - 14) / (rows - 1)),
              );
    return (
        <div
            ref={ref}
            className="relative h-full overflow-hidden"
            onPointerLeave={() => {
                setFront(null);
                setHeld(null);
            }}
        >
            {size.width === 0
                ? null
                : forSale.map((facility, index) => {
                      const { id } = facility;
                      const row = index % rows;
                      const left =
                          start + Math.floor(index / rows) * (width + gap);
                      const top = row * strip + 2;
                      const last =
                          row === rows - 1 || index === forSale.length - 1;
                      const inFront = (held ?? front) === id;
                      const frontIndex = forSale.findIndex(
                          (other) => other.id === (held ?? front),
                      );
                      const covered =
                          frontIndex >= 0 &&
                          frontIndex < index &&
                          Math.floor(frontIndex / rows) ===
                              Math.floor(index / rows);
                      return (
                          <div key={id} data-facility>
                              <div
                                  className={cn(
                                      "absolute transition-[translate,filter] duration-150",
                                      inFront && "translate-x-1.5",
                                      held === id || last
                                          ? null
                                          : "pointer-events-none",
                                  )}
                                  style={{
                                      left,
                                      top,
                                      zIndex: inFront ? 50 : row,
                                  }}
                              >
                                  <Card game={game} id={id} zoom={zoom} />
                              </div>
                              {/* The fixed area that brings the card forward. */}
                              {last ? null : (
                                  <button
                                      type="button"
                                      aria-label={`Show ${facility.name}`}
                                      aria-pressed={held === id}
                                      onPointerEnter={() => setFront(id)}
                                      onFocus={() => setFront(id)}
                                      onClick={() =>
                                          setHeld(held === id ? null : id)
                                      }
                                      className="absolute cursor-pointer rounded-xl outline-none focus-visible:ring-3 focus-visible:ring-[#2f5d46]"
                                      style={{
                                          left,
                                          top,
                                          width,
                                          height: strip,
                                          zIndex: held === id ? 40 : 60,
                                      }}
                                  />
                              )}
                              <div
                                  className="absolute"
                                  onPointerEnter={() => setFront(id)}
                                  style={{
                                      right: size.width - left - width + 12,
                                      top: top + Math.min(strip - 27, 36),
                                      // Over the strips, but under a card in
                                      // front of it.
                                      zIndex: covered ? 20 + row : 61,
                                  }}
                              >
                                  <AddTag
                                      game={game}
                                      facility={facility}
                                      small
                                      source={(button) =>
                                          button
                                              .closest("[data-facility]")!
                                              .querySelector("[data-card]")
                                      }
                                  />
                              </div>
                          </div>
                      );
                  })}
        </div>
    );
}

/** C: a table to compare on the left page, one card on the right page. */
function CardTable({ game, forSale }: CatalogProps) {
    const [ref, size] = useSize();
    const [held, setHeld] = useState<FacilityId | null>(null);
    const [hovered, setHovered] = useState<FacilityId | null>(null);
    const shown = forSale.find((f) => f.id === (hovered ?? held)) ?? forSale[0];
    const wide = size.width > 820;
    const cell = "px-2 text-right tabular-nums whitespace-nowrap";
    const numbers: [string, (facility: Facility) => ReactNode][] = [
        ["Power", (f) => formatPower(f.base_power_generation)],
        ...(wide
            ? ([
                  [
                      "CO₂ per MWh",
                      (f) =>
                          isStorage(f)
                              ? ""
                              : f.base_pollution === 0
                                ? "None"
                                : formatMass(f.base_pollution),
                  ],
                  ["O&M per Round", (f) => <Money amount={f.om_per_round} />],
                  ["Lifetime", (f) => roundsLabel(f.lifetime_rounds)],
              ] as [string, (facility: Facility) => ReactNode][])
            : []),
    ];
    return (
        <div ref={ref} className="flex h-full">
            <div className="min-w-0 flex-1 overflow-auto pr-3 pl-5">
                <table className="w-full text-[14px]">
                    <thead>
                        <tr className="border-b-2 border-[#23352a]/60 text-[13px]">
                            <th className="pb-1 text-left font-semibold">
                                Facility
                            </th>
                            {numbers.map(([label]) => (
                                <th
                                    key={label}
                                    className={cn(cell, "pb-1 font-semibold")}
                                >
                                    {label}
                                </th>
                            ))}
                            <th className="pb-1 text-right font-semibold">
                                Price
                            </th>
                        </tr>
                    </thead>
                    <tbody onPointerLeave={() => setHovered(null)}>
                        {forSale.map((facility) => (
                            <tr
                                key={facility.id}
                                onPointerEnter={() => setHovered(facility.id)}
                                onClick={() => setHeld(facility.id)}
                                className={cn(
                                    "h-[33px] cursor-pointer border-b border-[#23352a]/20",
                                    facility === shown && "bg-[#23352a]/12",
                                )}
                            >
                                <td>
                                    <button
                                        type="button"
                                        onFocus={() => setHeld(facility.id)}
                                        className="flex cursor-pointer items-center gap-2 text-left font-semibold outline-none focus-visible:underline"
                                    >
                                        <img
                                            src={
                                                workshopFacilityImages[
                                                    facility.id
                                                ]
                                            }
                                            alt=""
                                            className="h-[26px] w-10 rounded-[3px] border-l-4 object-cover"
                                            style={{
                                                borderColor:
                                                    workshopFacilityColor(
                                                        facility.id,
                                                    ),
                                            }}
                                        />
                                        <span className="leading-none">
                                            {facility.name}
                                        </span>
                                    </button>
                                </td>
                                {numbers.map(([label, value]) => (
                                    <td key={label} className={cell}>
                                        {value(facility)}
                                    </td>
                                ))}
                                <td>
                                    <div className="flex justify-end">
                                        <AddTag
                                            game={game}
                                            facility={facility}
                                            small
                                            source={() =>
                                                document.querySelector(
                                                    "[data-detail] [data-card]",
                                                )
                                            }
                                        />
                                    </div>
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
            <div
                data-detail
                className="flex w-[272px] shrink-0 flex-col items-center gap-3 border-l border-[#23352a]/25 bg-[linear-gradient(90deg,rgba(0,0,0,0.16),transparent_22px)] pt-2"
            >
                {shown ? (
                    <>
                        <Card game={game} id={shown.id} />
                        <AddTag
                            game={game}
                            facility={shown}
                            source={() =>
                                document.querySelector(
                                    "[data-detail] [data-card]",
                                )
                            }
                        />
                        <LagNote facility={shown} />
                    </>
                ) : null}
            </div>
        </div>
    );
}

/* --------------------------------------------------------- hand and fleet */

export function CardsContents({ game }: { game: Game }) {
    return game.variant === "C" ? (
        <StripColumn game={game} />
    ) : (
        <Spread game={game} />
    );
}

type Kind = "hand" | "fleet" | "joining";

interface Row {
    kind: "hand" | "fleet";
    cards: [FacilityId, number][];
    left: number;
    top: number;
    width: number;
    /** How much of the cards' height shows, with the room for the count. */
    visible: number;
}

/**
 * A and B: rows of cards that overlap sideways once they no longer fit. A row
 * cut off by the screen's edge lifts its front card until it shows whole.
 */
function Spread({ game }: { game: Game }) {
    const [ref, size] = useSize();
    const closing = useContext(ClosingContext);
    const cards = useRef(new Map<string, HTMLDivElement>());
    const opened = useRef(false);
    useLayoutEffect(() => {
        if (size.width === 0 || opened.current) return;
        opened.current = true;
        for (const [key, element] of cards.current)
            flyWithDesk(element, key, false, game.reduced);
        // Once, when the cards are first laid out.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [size.width]);
    useLayoutEffect(() => {
        if (!closing) return;
        for (const [key, element] of cards.current)
            flyWithDesk(element, key, true, game.reduced);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [closing]);
    const chrome = closing
        ? "opacity-0"
        : "motion-safe:animate-[desk-chrome_420ms_both]";
    const [front, setFront] = useState<string | null>(null);
    const [held, setHeld] = useState<string | null>(null);
    const investing = game.moment.phase === "Investment";
    const band = game.variant === "B";
    const zoom = band ? 0.9 : 0.95;
    const width = CARD.width * zoom;
    const height = CARD.height * zoom;
    const whole = height + TAG_ROOM;

    const fleet = entries(game.fleet);
    const hand = entries(game.hand);
    const rows: Row[] = [];
    const showTotal = game.money === "B" && game.handCost > 0;
    if (band) {
        const visible = Math.min(whole, size.height - LABEL_HEIGHT);
        const split = investing ? Math.round(size.width * 0.56) : 0;
        if (investing)
            rows.push({
                kind: "hand",
                cards: hand,
                left: 0,
                top: LABEL_HEIGHT,
                width: split - 24,
                visible,
            });
        rows.push({
            kind: "fleet",
            cards: fleet,
            left: split,
            top: LABEL_HEIGHT,
            width: size.width - split,
            visible,
        });
    } else {
        const second = investing ? LABEL_HEIGHT + whole + 6 : 0;
        if (investing)
            rows.push({
                kind: "hand",
                cards: hand,
                left: 0,
                top: LABEL_HEIGHT,
                width: size.width,
                visible: whole,
            });
        rows.push({
            kind: "fleet",
            cards: fleet,
            left: 0,
            top: second + LABEL_HEIGHT,
            width: size.width,
            visible: Math.min(whole, size.height - second - LABEL_HEIGHT),
        });
    }

    // A: the pile of the hand's money sits at the end of the hand's row.
    const pileRoom = investing && game.money === "A" ? PILE_ROOM : 0;
    for (const row of rows) if (row.kind === "hand") row.width -= pileRoom;
    // Opened alone, a row that fits is centred instead of hugging the edge.
    if (!game.paired)
        for (const row of rows) {
            const used = Math.max(1, row.cards.length) * (width + 14) - 14;
            if (used < row.width) {
                row.left += (row.width - used) / 2;
                row.width = used;
            }
        }
    const slots = rows.flatMap((row) => {
        const step = Math.min(
            width + 14,
            (row.width - width) / Math.max(1, row.cards.length - 1),
        );
        return row.cards.map(([id, count], i) => ({
            key: `${row.kind}-${id}`,
            kind: row.kind as Kind,
            id,
            count,
            row,
            index: i,
            left: row.left + i * step,
            hit: i === row.cards.length - 1 ? width : Math.min(step, width),
        }));
    });
    // The same keys as in the hand, so the cards move over to the fleet.
    const joining = investing
        ? []
        : entries(game.joining).flatMap(([id, count]) => {
              const home = slots.find((slot) => slot.id === id);
              return home
                  ? [
                        {
                            ...home,
                            key: `hand-${id}`,
                            kind: "joining" as Kind,
                            count,
                        },
                    ]
                  : [];
          });

    return (
        <div
            ref={ref}
            className="relative size-full"
            onPointerLeave={() => {
                setFront(null);
                setHeld(null);
            }}
            onBlur={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget))
                    setFront(null);
            }}
        >
            {size.width === 0 ? null : (
                <>
                    {rows.map((row) => (
                        <div key={row.kind} className={chrome}>
                            <RowLabel
                                style={{
                                    left: row.left,
                                    top: row.top - LABEL_HEIGHT + 2,
                                }}
                            >
                                {row.kind === "fleet"
                                    ? "Your fleet"
                                    : game.ready
                                      ? "Just bought"
                                      : "Selection"}
                                {row.kind === "hand" && showTotal ? (
                                    <>
                                        {" · "}
                                        <Money amount={game.handCost} />
                                    </>
                                ) : null}
                            </RowLabel>
                            {row.kind === "hand" && pileRoom > 0 ? (
                                <HeldMoney
                                    game={game}
                                    style={{
                                        left:
                                            row.left +
                                            Math.min(
                                                row.width,
                                                Math.max(1, row.cards.length) *
                                                    (width + 14) -
                                                    14,
                                            ) +
                                            20,
                                        top: row.top + height / 2 - 40,
                                    }}
                                />
                            ) : null}
                            {row.cards.length === 0 ? (
                                <p
                                    className="absolute flex items-center justify-center rounded-2xl border-2 border-dashed border-white/70 p-4 text-center text-[15px] font-semibold text-white"
                                    style={{
                                        left: row.left,
                                        top: row.top,
                                        width,
                                        height: Math.min(
                                            height,
                                            row.visible - 8,
                                        ),
                                    }}
                                >
                                    {row.kind === "hand"
                                        ? game.paired
                                            ? "Add facilities from the brochure"
                                            : "Open the brochure to add facilities"
                                        : investing
                                          ? "No facilities yet"
                                          : "Wait for Round 1 to buy facilities"}
                                </p>
                            ) : null}
                        </div>
                    ))}
                    {[...slots, ...joining].map((slot) => {
                        const { key, kind, id, row, left, index } = slot;
                        const inFront = (held ?? front) === key;
                        const tagTop = row.top + row.visible - TAG_ROOM + 2;
                        const lift = Math.min(
                            -8,
                            tagTop - 4 - row.top - height,
                        );
                        const faceDown = kind === "hand" && game.ready;
                        const facility = byId(game, id);
                        return (
                            <div
                                key={key}
                                className={cn(
                                    kind === "joining"
                                        ? "motion-safe:animate-[desk-join-fleet_700ms_ease-in_forwards]"
                                        : null,
                                )}
                            >
                                <div
                                    ref={(element) => {
                                        if (element && kind !== "joining")
                                            cards.current.set(key, element);
                                        else cards.current.delete(key);
                                    }}
                                    data-hand-target={
                                        kind === "hand" ? id : undefined
                                    }
                                    className={cn(
                                        "absolute transition-[left,top] duration-500 ease-in-out motion-safe:animate-[desk-join_260ms_ease-out_both]",
                                        held === key
                                            ? "pointer-events-auto"
                                            : "pointer-events-none",
                                    )}
                                    style={{
                                        left,
                                        top: row.top,
                                        zIndex:
                                            kind === "joining"
                                                ? 45
                                                : inFront
                                                  ? 50
                                                  : index,
                                    }}
                                >
                                    <div
                                        className="transition-transform duration-200 ease-out"
                                        style={{
                                            transform: inFront
                                                ? `translateY(${lift}px)`
                                                : `rotate(${index % 2 === 0 ? -0.8 : 0.8}deg)`,
                                        }}
                                    >
                                        <Card
                                            game={game}
                                            id={id}
                                            zoom={zoom}
                                            fleet={kind === "fleet"}
                                            faceDown={faceDown}
                                            delay={faceDown ? index * 90 : 0}
                                        />
                                    </div>
                                </div>
                                {kind === "joining" ? null : (
                                    <>
                                        <button
                                            type="button"
                                            aria-label={`${facility?.name}, ${slot.count} ${kind === "fleet" ? "in your fleet" : "in your selection"}`}
                                            aria-pressed={held === key}
                                            onPointerEnter={() => setFront(key)}
                                            onFocus={() => setFront(key)}
                                            onClick={() =>
                                                setHeld(
                                                    held === key ? null : key,
                                                )
                                            }
                                            className="pointer-events-auto absolute cursor-pointer rounded-xl outline-none focus-visible:ring-3 focus-visible:ring-white"
                                            style={{
                                                left,
                                                top: row.top,
                                                width: slot.hit,
                                                height: row.visible,
                                                zIndex: held === key ? 40 : 60,
                                            }}
                                        />
                                        <div
                                            className={cn(
                                                "absolute -translate-x-1/2 transition-[left] duration-500 ease-in-out",
                                                chrome,
                                            )}
                                            onPointerEnter={() => setFront(key)}
                                            style={{
                                                // Centred on what shows of its card.
                                                left: left + slot.hit / 2,
                                                top: tagTop,
                                                zIndex: inFront
                                                    ? 62
                                                    : 20 + index,
                                            }}
                                        >
                                            <CountTag
                                                game={game}
                                                id={id}
                                                count={slot.count}
                                                controls={
                                                    inFront &&
                                                    kind === "hand" &&
                                                    !game.ready
                                                }
                                            >
                                                {kind === "hand" &&
                                                (game.money === "B" ||
                                                    game.money === "D") ? (
                                                    <CardCost
                                                        amount={cardCost(
                                                            game,
                                                            id,
                                                            slot.count,
                                                        )}
                                                    />
                                                ) : null}
                                            </CountTag>
                                        </div>
                                    </>
                                )}
                            </div>
                        );
                    })}
                </>
            )}
        </div>
    );
}

/**
 * C: only the top of each card, one under the other. The whole card shows in a
 * fixed place beside the column, over the brochure's right page.
 */
function StripColumn({ game }: { game: Game }) {
    const [ref, size] = useSize();
    const [front, setFront] = useState<string | null>(null);
    const [place, setPlace] = useState<{ left: number; top: number } | null>(
        null,
    );
    const investing = game.moment.phase === "Investment";
    const zoom = 0.82;
    const groups: { kind: "hand" | "fleet"; cards: [FacilityId, number][] }[] =
        [
            ...(investing
                ? [{ kind: "hand" as const, cards: entries(game.hand) }]
                : []),
            { kind: "fleet", cards: entries(game.fleet) },
        ];
    const count = groups.reduce(
        (total, group) => total + Math.max(1, group.cards.length),
        0,
    );
    const strip = Math.min(
        66,
        (size.height - groups.length * (LABEL_HEIGHT + 10)) / count,
    );
    const shown = groups
        .flatMap(({ kind, cards }) => cards.map(([id]) => ({ kind, id })))
        .find(({ kind, id }) => `${kind}-${id}` === front);

    const bring = (key: string) => {
        // Exactly over the brochure's own card, when the brochure is open.
        const column = ref.current?.getBoundingClientRect();
        const detail = document
            .querySelector("[data-detail] [data-card]")
            ?.getBoundingClientRect();
        if (column)
            setPlace(
                detail
                    ? {
                          left: detail.left - column.left,
                          top: detail.top - column.top,
                      }
                    : column.left < 270
                      ? { left: column.width + 20, top: 40 }
                      : { left: -CARD.width - 28, top: 40 },
            );
        setFront(key);
    };
    return (
        <div
            ref={ref}
            className="relative size-full"
            onPointerLeave={() => setFront(null)}
            onBlur={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget))
                    setFront(null);
            }}
        >
            {groups.map(({ kind, cards }) => (
                <section key={kind} className="pointer-events-auto mb-2.5">
                    <div className="relative" style={{ height: LABEL_HEIGHT }}>
                        <RowLabel style={{ left: 0, top: 2 }}>
                            {kind === "fleet"
                                ? "Your fleet"
                                : game.ready
                                  ? "Just bought"
                                  : "Selection"}
                        </RowLabel>
                    </div>
                    {cards.length === 0 ? (
                        <p
                            className="flex items-center rounded-xl border-2 border-dashed border-white/70 px-3 text-[14px] leading-tight font-semibold text-white"
                            style={{ height: strip }}
                        >
                            {kind === "fleet"
                                ? "You own no facilities yet"
                                : "What you pick appears here"}
                        </p>
                    ) : null}
                    {cards.map(([id, n], index) => {
                        const key = `${kind}-${id}`;
                        const inFront = key === front;
                        const faceDown = kind === "hand" && game.ready;
                        const [first] = lifetimeGroups(game, id);
                        return (
                            <div
                                key={key}
                                className="relative motion-safe:animate-[desk-join_260ms_ease-out_both]"
                                style={{ height: strip }}
                                onPointerEnter={() => bring(key)}
                            >
                                <button
                                    type="button"
                                    data-hand-target={
                                        kind === "hand" ? id : undefined
                                    }
                                    aria-label={`${byId(game, id)?.name}, ${n} ${kind === "fleet" ? "in your fleet" : "in your selection"}`}
                                    onFocus={() => bring(key)}
                                    className={cn(
                                        "absolute top-0 left-0 block overflow-hidden rounded-t-[13px] text-left outline-none focus-visible:ring-3 focus-visible:ring-white",
                                        inFront && "brightness-110",
                                    )}
                                    style={{
                                        width: CARD.width * zoom,
                                        height: strip - 2,
                                    }}
                                >
                                    <Card
                                        game={game}
                                        id={id}
                                        zoom={zoom}
                                        faceDown={faceDown}
                                        delay={faceDown ? index * 90 : 0}
                                    />
                                </button>
                                <div
                                    className="absolute -translate-y-1/2"
                                    style={{
                                        left: CARD.width * zoom - 12,
                                        top: strip / 2,
                                        zIndex: inFront ? 5 : 1,
                                    }}
                                >
                                    <CountTag
                                        game={game}
                                        id={id}
                                        count={n}
                                        controls={
                                            inFront &&
                                            kind === "hand" &&
                                            !game.ready
                                        }
                                    >
                                        {kind === "fleet" && first ? (
                                            <span className="text-[13px] font-semibold">
                                                {first[0]} left
                                            </span>
                                        ) : null}
                                    </CountTag>
                                </div>
                            </div>
                        );
                    })}
                </section>
            ))}
            {shown ? (
                <div
                    className="pointer-events-none absolute z-10"
                    style={place ?? undefined}
                >
                    <Card
                        game={game}
                        id={shown.id}
                        fleet={shown.kind === "fleet"}
                        faceDown={shown.kind === "hand" && game.ready}
                    />
                </div>
            ) : null}
        </div>
    );
}

/* ------------------------------------------------------------ a later game */

/**
 * The demo Run sells eight facilities. A later Round sells about fifteen, so
 * "Many cards" adds made-up ones, each a scaled copy of a real one.
 */
const EXTRA: [FacilityId, string, FacilityId, number][] = [
    [
        "offshore_wind_turbine",
        "Offshore wind turbine",
        "onshore_wind_turbine",
        2,
    ],
    ["modern_coal_plant", "Modern coal plant", "coal_burner", 1.8],
    ["large_water_dam", "Large water dam", "small_water_dam", 2.5],
    ["multi_layer_pv", "Multi-layer PV", "pv_solar", 1.5],
    ["csp_solar", "Concentrated solar", "pv_solar", 2.2],
    [
        "solid_state_batteries",
        "Solid-state batteries",
        "lithium_ion_batteries",
        2,
    ],
    ["pumped_hydro", "Pumped hydro", "lithium_ion_batteries", 5],
];

export function withExtraFacilities(facilities: Facility[]): Facility[] {
    const extra = EXTRA.flatMap(([id, name, like, factor]) => {
        const model = facilities.find((facility) => facility.id === like);
        if (!model || facilities.some((facility) => facility.id === id))
            return [];
        return [
            {
                ...model,
                id,
                name,
                price: model.price * factor,
                base_price: model.base_price * factor,
                base_power_generation: model.base_power_generation * factor,
                om_per_round: model.om_per_round * factor,
            },
        ];
    });
    return [...facilities, ...extra].sort(
        (a, b) => a.category.localeCompare(b.category) || a.price - b.price,
    );
}

export const BUSY_FLEET: [FacilityId, number, number][] = [
    ["coal_burner", 1, 2],
    ["gas_burner", 1, 1],
    ["pv_solar", 2, 3],
    ["offshore_wind_turbine", 2, 1],
    ["nuclear_reactor", 5, 1],
    ["small_water_dam", 4, 1],
];
export const BUSY_HAND: Counts = {
    gas_burner: 2,
    onshore_wind_turbine: 3,
    pv_solar: 1,
    lithium_ion_batteries: 2,
    combined_cycle: 1,
};
