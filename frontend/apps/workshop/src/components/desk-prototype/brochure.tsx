/**
 * PROTOTYPE (#1602) — throwaway. The open brochure: two pages of cards, or one
 * beside another document. It is one long sheet that runs off the screen. The
 * open object scrolls as a whole (open-object.tsx); nothing scrolls in here.
 * Pages that turn were tried too, and are in the branch's history.
 *
 * Its size and the size of its cards come from `brochureLayout` in model.ts.
 */

import { cn } from "@energetica/ui/lib/utils";
import type { CSSProperties } from "react";

import {
    CARD,
    CatalogCard,
    isInvesting,
} from "@/components/desk-prototype/facility-objects";
import { BROCHURE } from "@/components/desk-prototype/model";
import type { Facility, Game } from "@/components/desk-prototype/objects";

type PageSide = "left" | "right" | "single";

export function Brochure({ game }: { game: Game }) {
    const { onePage, cols } = game.brochure;
    const forSale = game.facilities.filter((facility) => facility.for_sale);
    const sides: PageSide[] = onePage ? ["single"] : ["left", "right"];
    return (
        <div className="relative flex size-full *:shrink-0">
            {sides.map((side, half) => (
                <Page
                    key={side}
                    game={game}
                    side={side}
                    // Rows run over both pages, as the eye scrolls down.
                    facilities={forSale.filter(
                        (_, i) => Math.floor(i / cols) % sides.length === half,
                    )}
                />
            ))}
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

function Page({
    game,
    side,
    facilities,
}: {
    game: Game;
    side: PageSide;
    facilities: Facility[];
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
