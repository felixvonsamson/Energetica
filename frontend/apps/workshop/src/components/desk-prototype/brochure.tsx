/**
 * PROTOTYPE (#1602) — throwaway. The open brochure: two pages of cards, or one
 * beside another document. Two ways to show more facilities than fit on the
 * screen, switched in the prototype's bar:
 *
 * - "pages": the brochure fits on the screen, and its pages turn. The button to
 *   the next page, a tab at the side, says how many facilities follow.
 * - "scroll": the brochure is one long sheet that runs off the screen. The open
 *   object scrolls as a whole (open-object.tsx); nothing scrolls in here.
 *
 * Its size and the size of its cards come from `brochureLayout` in model.ts.
 */

import { cn } from "@energetica/ui/lib/utils";
import { ArrowLeft, ArrowRight } from "lucide-react";
import {
    type CSSProperties,
    type ReactNode,
    useEffect,
    useRef,
    useState,
} from "react";

import {
    CARD,
    CatalogCard,
    isInvesting,
} from "@/components/desk-prototype/facility-objects";
import { BROCHURE } from "@/components/desk-prototype/model";
import type { Facility, Game } from "@/components/desk-prototype/objects";

type PageSide = "left" | "right" | "single";

const TURN_MS = 620;
const KEYFRAMES = `
@keyframes brochure-next { to { transform: rotateY(-180deg); } }
@keyframes brochure-back { to { transform: rotateY(180deg); } }
@keyframes brochure-off { 70% { opacity: 1; } to { transform: rotateY(-105deg); opacity: 0; } }
@keyframes brochure-on { from { transform: rotateY(-105deg); opacity: 0; } 30% { opacity: 1; } }`;

export function Brochure({ game }: { game: Game }) {
    const { mode, onePage, cols, rows, turner } = game.brochure;
    const forSale = game.facilities.filter((facility) => facility.for_sale);
    const root = useRef<HTMLDivElement>(null);

    // The first facility in view, so that going from two pages to one, or to
    // another size, stays at the same place in the brochure.
    const [first, setFirst] = useState(0);
    const [turn, setTurn] = useState<{ from: number; to: number } | null>(null);
    const perPage = cols * rows;
    const step = onePage ? 1 : 2;
    const pageCount = Math.max(1, Math.ceil(forSale.length / perPage));
    const page = Math.min(Math.floor(first / perPage), pageCount - 1);
    const start = page - (page % step);
    const canTurn = (by: 1 | -1) =>
        turner > 0 && start + by * step >= 0 && start + by * step < pageCount;
    const turnPage = (by: 1 | -1) => {
        if (!canTurn(by)) return;
        const to = start + by * step;
        setFirst(to * perPage);
        setTurn(game.reduced ? null : { from: start, to });
    };

    // The arrow keys turn pages, unless another open document has the focus.
    const onArrow = useRef(turnPage);
    useEffect(() => {
        onArrow.current = turnPage;
    });
    useEffect(() => {
        const listen = (event: KeyboardEvent) => {
            if (event.shiftKey || event.ctrlKey || event.metaKey) return;
            if (event.altKey) return;
            const dialog = document.activeElement?.closest("[role=dialog]");
            if (dialog && !dialog.contains(root.current)) return;
            if (event.key === "ArrowRight") onArrow.current(1);
            if (event.key === "ArrowLeft") onArrow.current(-1);
        };
        window.addEventListener("keydown", listen);
        return () => window.removeEventListener("keydown", listen);
    }, []);

    const sideOf = (index: number): PageSide =>
        onePage ? "single" : index % 2 === 0 ? "left" : "right";

    /** One page of the paged brochure, by its number from 0. */
    const pageAt = (index: number) => {
        const side = sideOf(index);
        return (
            <Page
                game={game}
                side={side}
                facilities={forSale.slice(
                    index * perPage,
                    (index + 1) * perPage,
                )}
                number={
                    pageCount > step && index < pageCount
                        ? index + 1
                        : undefined
                }
            />
        );
    };
    const after = forSale.length - (start + step) * perPage;
    const turners = (
        <>
            {canTurn(-1) ? (
                <Turner by={-1} onClick={() => turnPage(-1)}>
                    Back
                </Turner>
            ) : null}
            {canTurn(1) ? (
                <Turner by={1} onClick={() => turnPage(1)}>
                    <span className="block text-[26px] leading-none font-extrabold">
                        {after}
                    </span>
                    more
                </Turner>
            ) : null}
        </>
    );

    if (mode === "scroll") {
        const wide = cols * step;
        return (
            <Book onePage={onePage} rootRef={root}>
                {(onePage ? [0] : [0, 1]).map((half) => (
                    <Page
                        key={half}
                        game={game}
                        side={sideOf(half)}
                        // Rows run over both pages, as the eye scrolls down.
                        facilities={forSale.filter(
                            (_, i) => Math.floor((i % wide) / cols) === half,
                        )}
                    />
                ))}
            </Book>
        );
    }

    // Under the turning sheet lie the pages it uncovers and has yet to cover.
    const forward = turn !== null && turn.to > turn.from;
    const under = !turn
        ? [start, start + 1]
        : forward
          ? [turn.from, turn.to + 1]
          : [turn.to, turn.from + 1];
    if (onePage)
        return (
            <Book onePage rootRef={root} turners={turners}>
                <div key="under" className="size-full">
                    {pageAt(turn && !forward ? turn.from : start)}
                </div>
                {turn ? (
                    <Sheet
                        key={`${turn.from}-${turn.to}`}
                        animation={forward ? "brochure-off" : "brochure-on"}
                        className="inset-0 origin-left"
                        front={pageAt(forward ? turn.from : turn.to)}
                        onDone={() => setTurn(null)}
                    />
                ) : null}
            </Book>
        );
    return (
        <Book onePage={false} rootRef={root} turners={turners}>
            <div key="left" className="w-1/2">
                {pageAt(under[0]!)}
            </div>
            <div key="right" className="w-1/2">
                {pageAt(under[1]!)}
            </div>
            {turn ? (
                <Sheet
                    key={`${turn.from}-${turn.to}`}
                    animation={forward ? "brochure-next" : "brochure-back"}
                    className={cn(
                        "inset-y-0 w-1/2",
                        forward ? "right-0 origin-left" : "left-0 origin-right",
                    )}
                    front={pageAt(forward ? turn.from + 1 : turn.from)}
                    back={pageAt(forward ? turn.to : turn.to + 1)}
                    onDone={() => setTurn(null)}
                />
            ) : null}
        </Book>
    );
}

function Book({
    onePage,
    rootRef,
    turners,
    children,
}: {
    onePage: boolean;
    rootRef: React.Ref<HTMLDivElement>;
    /** The tabs that turn the pages, under the paper's edges. */
    turners?: ReactNode;
    children: ReactNode;
}) {
    return (
        <div
            ref={rootRef}
            className="relative flex size-full perspective-[2400px] *:shrink-0"
        >
            <style>{KEYFRAMES}</style>
            {turners}
            {children}
            {/* The fold, over the whole height of the paper. */}
            {onePage ? null : (
                <div
                    aria-hidden
                    className="pointer-events-none absolute inset-0 bg-[linear-gradient(90deg,transparent_calc(50%-30px),rgba(70,45,15,0.08)_calc(50%-9px),rgba(60,38,12,0.34)_50%,rgba(70,45,15,0.07)_calc(50%+8px),transparent_calc(50%+30px))]"
                />
            )}
        </div>
    );
}

/**
 * A tab sticking out beside the brochure. The one to the next page is large and
 * says how many facilities follow, so nobody takes the open pages for all there
 * is.
 */
function Turner({
    by,
    onClick,
    children,
}: {
    by: 1 | -1;
    onClick: () => void;
    children: ReactNode;
}) {
    const Arrow = by === 1 ? ArrowRight : ArrowLeft;
    return (
        <button
            type="button"
            aria-label={by === 1 ? "Next page" : "Previous page"}
            title={by === 1 ? "Next page (→)" : "Previous page (←)"}
            onClick={onClick}
            className={cn(
                "group absolute top-1/2 flex -translate-y-1/2 cursor-pointer flex-col items-center justify-center gap-2.5 text-[17px] leading-none font-bold shadow-[0_4px_12px_rgba(0,0,0,0.45)] outline-none focus-visible:ring-3 focus-visible:ring-white motion-safe:animate-[desk-chrome_420ms_both]",
                by === 1
                    ? "left-full h-60 rounded-r-xl bg-[#2f5d46] pl-1.5 text-white hover:bg-[#3b7055]"
                    : "right-full h-36 rounded-l-xl bg-[#f7f4ea] pr-1.5 text-[#23352a] hover:bg-white",
            )}
            style={{ width: BROCHURE.turner - 4 }}
        >
            <span className="text-center">{children}</span>
            <Arrow
                strokeWidth={2.75}
                className={cn(
                    "transition-transform",
                    by === 1
                        ? "size-9 group-hover:translate-x-1"
                        : "size-7 group-hover:-translate-x-1",
                )}
            />
        </button>
    );
}

/** The sheet that is turning, with a page on each side. */
function Sheet({
    animation,
    className,
    front,
    back,
    onDone,
}: {
    animation: string;
    className: string;
    front: ReactNode;
    back?: ReactNode;
    onDone: () => void;
}) {
    return (
        <div
            inert
            className={cn(
                "pointer-events-none absolute z-10 transform-3d",
                className,
            )}
            style={{
                animation: `${animation} ${TURN_MS}ms cubic-bezier(0.45, 0.05, 0.3, 1) both`,
            }}
            onAnimationEnd={(event) => {
                if (event.target === event.currentTarget) onDone();
            }}
        >
            <div className="absolute inset-0 backface-hidden">{front}</div>
            {back ? (
                <div className="absolute inset-0 rotate-y-180 backface-hidden">
                    {back}
                </div>
            ) : null}
        </div>
    );
}

function Page({
    game,
    side,
    facilities,
    number,
}: {
    game: Game;
    side: PageSide;
    facilities: Facility[];
    /** Its page number, when there are more pages than these. */
    number?: number;
}) {
    const { cols, zoom, onePage } = game.brochure;
    const investing = game.moment.phase === "Investment";
    const prices = `Prices for Round ${game.moment.round ?? 1}`;
    const note = isInvesting(game)
        ? null
        : investing
          ? "This selection is bought."
          : "You can buy in the next Investment phase.";
    return (
        <div
            className={cn("relative h-full", onePage ? "w-full" : null)}
            style={{
                // In the long brochure the pages are the book's own halves.
                width: onePage ? undefined : game.brochure.width / 2,
                paddingInline: BROCHURE.side,
            }}
        >
            <AgedPaper side={side} />
            <div className="relative" style={{ height: BROCHURE.header }}>
                <header
                    className={cn(
                        "absolute inset-x-0 flex items-end justify-between gap-3 border-b-[3px] border-[#1f2328] pb-1",
                        onePage ? "bottom-2" : "bottom-3.5",
                    )}
                >
                    {side === "right" ? (
                        <p className="ml-auto text-[16px] leading-tight font-semibold">
                            {prices}
                            {note ? `. ${note}` : null}
                        </p>
                    ) : (
                        <div>
                            <h2
                                className={cn(
                                    "leading-none font-extrabold whitespace-nowrap",
                                    onePage ? "text-[20px]" : "text-[27px]",
                                )}
                            >
                                Power plants and storage
                            </h2>
                            {onePage ? (
                                <p className="mt-0.5 text-[14px] leading-tight font-semibold">
                                    {prices}
                                    {note ? `. ${note}` : null}
                                </p>
                            ) : null}
                        </div>
                    )}
                </header>
            </div>
            <div
                className="relative grid justify-center"
                style={{
                    gridTemplateColumns: `repeat(${cols}, ${CARD.width * zoom}px)`,
                    gridAutoRows: CARD.height * zoom + BROCHURE.tag,
                    columnGap: BROCHURE.gapX,
                    rowGap: BROCHURE.gapY,
                }}
            >
                {facilities.map((facility) => (
                    <CatalogCard
                        key={facility.id}
                        game={game}
                        facility={facility}
                        zoom={zoom}
                    />
                ))}
            </div>
            {number === undefined ? null : (
                <p className="absolute inset-x-0 bottom-1.5 text-center text-[14px] leading-none font-semibold">
                    {number}
                </p>
            )}
        </div>
    );
}

/* ------------------------------------------------------------- aged paper */

const svg = (size: number, content: string) =>
    `url("data:image/svg+xml,${encodeURIComponent(
        `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}">${content}</svg>`,
    )}")`;

/** Noise in one brown, drawn once by the browser and then tiled. */
const noise = (size: number, frequency: number, alpha: string) =>
    svg(
        size,
        `<filter id="n" x="0" y="0" width="100%" height="100%"><feTurbulence type="fractalNoise" baseFrequency="${frequency}" numOctaves="4" seed="7" stitchTiles="stitch"/><feColorMatrix values="0 0 0 0 0.45 0 0 0 0 0.29 0 0 0 0 0.1 ${alpha}"/></filter><rect width="100%" height="100%" filter="url(#n)"/>`,
    );

/** The fibres of the paper, over the whole page. */
const GRAIN = noise(220, 0.75, "0.36 0 0 0 -0.12");
/** Uneven browning, kept to the corners by a mask. */
const STAIN = noise(500, 0.016, "1.3 0 0 0 -0.4");

/** Worn most at the outer corners, where a hand holds and turns the page. */
function AgedPaper({ side }: { side: PageSide }) {
    const outer = side === "left" ? "0%" : "100%";
    const corners = [
        `radial-gradient(circle 210px at ${outer} 100%, #000, transparent)`,
        `radial-gradient(circle 170px at ${outer} 0%, #000, transparent)`,
    ].join(",");
    const radius =
        side === "left"
            ? "9px 0 0 13px / 6px 0 0 9px"
            : side === "right"
              ? "0 7px 14px 0 / 0 10px 8px 0"
              : "3px 7px 14px 4px / 3px 10px 8px 4px";
    // The edges of the sheets under this one.
    const out = side === "left" ? -1 : 1;
    const edges: CSSProperties = {
        borderRadius: radius,
        boxShadow: `${out * 2}px 1px 0 #e9dfc6, ${out * 3}px 2px 0 #a99a78, ${out * 5}px 3px 0 #e3d8bc, ${out * 6}px 4px 0 #9c8d6b, 0 3px 6px rgba(0,0,0,0.3), ${out * 8}px 22px 44px rgba(0,0,0,0.42)`,
    };
    return (
        <div
            aria-hidden
            className="pointer-events-none absolute inset-0 bg-[#f7f2e4]"
            style={edges}
        >
            <div
                className="absolute inset-0 overflow-hidden"
                style={{ borderRadius: radius }}
            >
                <div
                    className="absolute inset-0"
                    style={{ backgroundImage: GRAIN }}
                />
                <div
                    className="absolute inset-0"
                    style={{
                        backgroundImage: `linear-gradient(rgba(150,100,40,0.2), rgba(150,100,40,0.2)), ${STAIN}`,
                        maskImage: corners,
                    }}
                />
                <div className="absolute inset-0 shadow-[inset_0_0_26px_rgba(140,98,44,0.22)]" />
                <Crease side={side} at="top" size={34} />
                <Crease side={side} at="bottom" size={58} />
            </div>
        </div>
    );
}

/** A corner that was once folded over: a dark line with a light one beside it. */
function Crease({
    side,
    at,
    size,
}: {
    side: PageSide;
    at: "top" | "bottom";
    size: number;
}) {
    const left = side === "left";
    const angle = `to ${at} ${left ? "left" : "right"}`;
    return (
        <div
            className="absolute"
            style={{
                width: size,
                height: size * 0.8,
                [at]: 0,
                [left ? "left" : "right"]: 0,
                background: `linear-gradient(${angle}, transparent 48%, rgba(255,252,240,0.9) 49%, rgba(96,64,24,0.45) 51%, rgba(120,84,36,0.16) 54%, rgba(120,84,36,0.05))`,
            }}
        />
    );
}
