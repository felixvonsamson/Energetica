/**
 * PROTOTYPE (#1619) — throwaway. The player's fleet, held at the bottom edge of
 * the screen instead of lying on the desk. Only the tops of its cards show. It
 * rises over everything else when the mouse reaches the bottom edge, and goes
 * back down when the mouse leaves.
 *
 * A click, a tap or the C key opens the whole fleet on top of whatever else is
 * open: one stack per type, with a card for each copy, so the Rounds each copy
 * has left can be read. Closing it leaves everything else as it was.
 */

import { cn } from "@energetica/ui/lib/utils";
import { X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import {
    Card,
    CARD,
    flyBetween,
} from "@/components/desk-prototype/facility-objects";
import {
    fitOf,
    fleetPeek,
    OPEN_AREA,
    type Stage,
} from "@/components/desk-prototype/model";
import { entries, type Game } from "@/components/desk-prototype/objects";

/** So that passing over the edge does not raise the cards. */
const RISE_AFTER_MS = 120;
/** So that a short slip off the cards does not lower them. */
const LOWER_AFTER_MS = 220;
const BOTTOM_GAP = 16;
const FLIGHT_MS = 340;

export type FleetState = "down" | "open" | "closing";

export function Fleet({
    game,
    stage,
    state,
    onState,
}: {
    game: Game;
    stage: Stage;
    state: FleetState;
    onState: (state: FleetState) => void;
}) {
    // What was just bought flies here from the brochure.
    const { joining, reduced } = game;
    useEffect(() => {
        for (const [id] of entries(joining))
            flyBetween(
                document.querySelector(`[data-mini="hand-${id}"]`),
                () => document.querySelector(`[data-fleet="${id}"]`),
                reduced,
                0,
            );
    }, [joining, reduced]);

    if (entries(game.fleet).length === 0) return null;
    return (
        <>
            <FleetFan
                game={game}
                stage={stage}
                away={state !== "down"}
                onOpen={() => onState("open")}
            />
            {state === "down" ? null : (
                <FleetView
                    game={game}
                    stage={stage}
                    closing={state === "closing"}
                    onClose={() => onState("closing")}
                    onClosed={() => onState("down")}
                />
            )}
        </>
    );
}

function FleetFan({
    game,
    stage,
    away,
    onOpen,
}: {
    game: Game;
    stage: Stage;
    /** Its cards are in the open fleet. */
    away: boolean;
    onOpen: () => void;
}) {
    const [hovered, setHovered] = useState(false);
    const [front, setFront] = useState<number | null>(null);
    const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
    useEffect(() => () => clearTimeout(timer.current), []);

    const fleet = entries(game.fleet);
    const up = hovered && !away;
    const hover = (next: boolean) => {
        clearTimeout(timer.current);
        timer.current = setTimeout(
            () => {
                setHovered(next);
                if (!next) setFront(null);
            },
            next ? RISE_AFTER_MS : LOWER_AFTER_MS,
        );
    };

    const n = fleet.length;
    const zoom = Math.min(1.2, Math.max(0.8, fitOf(stage) * 0.95));
    const width = CARD.width * zoom;
    const height = CARD.height * zoom;
    const room = Math.min(stage.width * 0.86, 1240 * zoom);
    const step = Math.min(width * 0.8, (room - width) / Math.max(1, n - 1));
    const tilt = Math.min(4, 18 / Math.max(1, n - 1));
    /** Cards on a circle; closer together and flatter while they are down. */
    const slot = (index: number) => {
        const place = index - (n - 1) / 2;
        const x = place * step * (up ? 1 : 0.8);
        const angle = place * tilt * (up ? 1 : 0.5);
        const drop = Math.abs(x * Math.tan((angle * Math.PI) / 360));
        return { x, angle, drop };
    };
    const lowest = slot(0).drop;
    const span = (n - 1) * step * (up ? 1 : 0.8) + width;
    const peek = fleetPeek(stage);

    return (
        <div
            inert={away}
            className={cn(
                "pointer-events-none absolute inset-0 z-[130]",
                away && "invisible",
            )}
            onPointerEnter={(event) =>
                event.pointerType === "mouse" && hover(true)
            }
            onPointerLeave={(event) =>
                event.pointerType === "mouse" && hover(false)
            }
        >
            <span
                className={cn(
                    "absolute left-1/2 flex -translate-x-1/2 items-center gap-2 rounded-md bg-[#23352a] px-2.5 py-1 text-[15px] font-semibold whitespace-nowrap text-[#f7f4ea] transition-opacity duration-200",
                    up ? "opacity-100" : "opacity-0",
                )}
                style={{ bottom: height + lowest + BOTTOM_GAP + 30 }}
            >
                Click to open your fleet
                <kbd className="rounded bg-white/20 px-1.5 font-sans">C</kbd>
            </span>
            {fleet.map(([id, count], index) => {
                const { x, angle, drop } = slot(index);
                const inFront = up && front === index;
                const y = !up
                    ? drop - peek
                    : inFront
                      ? -height - lowest - BOTTOM_GAP - 10
                      : drop - height - lowest - BOTTOM_GAP;
                return (
                    <div
                        key={id}
                        data-fleet={id}
                        className="absolute origin-bottom rounded-2xl shadow-[0_4px_14px_rgba(0,0,0,0.4)] transition-transform duration-300 ease-[cubic-bezier(0.2,0.85,0.25,1)]"
                        style={{
                            left: (stage.width - width) / 2,
                            top: stage.height,
                            width,
                            zIndex: inFront ? 50 : index,
                            transform: `translate(${x}px, ${y}px) rotate(${inFront ? 0 : angle}deg)`,
                        }}
                    >
                        <Card game={game} id={id} zoom={zoom} fleet />
                        {count > 1 ? (
                            <span className="absolute -top-2 -left-2 rounded-md bg-[#fbfaf5] px-1.5 py-0.5 text-[17px] leading-tight font-bold text-[#23352a] shadow-[0_2px_4px_rgba(0,0,0,0.4)]">
                                ×{count}
                            </span>
                        ) : null}
                    </div>
                );
            })}
            {/* The whole bottom edge raises the cards, not only their tops. */}
            <div className="pointer-events-auto absolute inset-x-0 bottom-0 h-2" />
            {/* One fixed area over the cards, so a card that comes forward
                never changes what the mouse points at. */}
            <button
                type="button"
                aria-label={`Open your fleet: ${fleet
                    .map(
                        ([id, count]) =>
                            `${count} ${game.facilities.find((f) => f.id === id)?.name ?? id}`,
                    )
                    .join(", ")}`}
                onClick={() => {
                    clearTimeout(timer.current);
                    setHovered(false);
                    setFront(null);
                    onOpen();
                }}
                onPointerMove={(event) => {
                    if (!up) return;
                    const box = event.currentTarget.getBoundingClientRect();
                    setFront(
                        Math.max(
                            0,
                            Math.min(
                                n - 1,
                                Math.floor((event.clientX - box.left) / step),
                            ),
                        ),
                    );
                }}
                className="pointer-events-auto absolute bottom-0 z-[60] cursor-pointer rounded-xl outline-none focus-visible:ring-3 focus-visible:ring-white/80"
                style={{
                    left: (stage.width - span) / 2,
                    width: span,
                    height: up ? height + lowest + BOTTOM_GAP + 14 : peek,
                }}
            />
        </div>
    );
}

/** How much of each copy shows under the one in front: its lifetime row. */
const COPY_STEP = 40;

function FleetView({
    game,
    stage,
    closing,
    onClose,
    onClosed,
}: {
    game: Game;
    stage: Stage;
    closing: boolean;
    onClose: () => void;
    onClosed: () => void;
}) {
    const [front, setFront] = useState<number | null>(null);
    const root = useRef<HTMLDivElement>(null);
    const stacks = useRef(new Map<string, HTMLDivElement>());
    const { reduced } = game;

    // Every stack comes from its card in the fan, and goes back to it.
    const closed = useRef(onClosed);
    useEffect(() => {
        closed.current = onClosed;
    });
    useLayoutEffect(() => {
        for (const [id, element] of stacks.current) {
            const fan = document.querySelector(`[data-fleet="${id}"]`);
            const options = {
                duration: reduced ? 140 : FLIGHT_MS,
                easing: "cubic-bezier(0.2, 0.85, 0.25, 1)",
                fill: "both" as const,
            };
            if (reduced || !fan) {
                element.animate(
                    { opacity: closing ? [1, 0] : [0, 1] },
                    options,
                );
                continue;
            }
            for (const old of element.getAnimations()) old.cancel();
            const to = element.getBoundingClientRect();
            const from = fan.getBoundingClientRect();
            const inFan = `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(${from.width / to.width})`;
            element.animate(
                { transform: closing ? ["none", inFan] : [inFan, "none"] },
                options,
            );
        }
        if (!closing) {
            root.current?.focus({ preventScroll: true });
            return;
        }
        const id = setTimeout(
            () => closed.current(),
            reduced ? 140 : FLIGHT_MS,
        );
        return () => clearTimeout(id);
    }, [closing, reduced]);

    // The copy with the fewest Rounds left is in front.
    const types = entries(game.fleet).map(([id]) => ({
        id,
        copies: [...(game.lifetimes[id] ?? [])].sort((a, b) => a - b),
    }));
    const n = types.length;
    const deepest = Math.max(1, ...types.map(({ copies }) => copies.length));
    const room = {
        width: stage.width - 64,
        height: stage.height - OPEN_AREA.top - 40,
    };
    const gap = 20;
    // As large as fits; from about seven types on, the stacks overlap.
    const zoom = Math.max(
        0.8,
        Math.min(
            1.25,
            (room.width - (n - 1) * gap) / (n * CARD.width),
            room.height / (CARD.height + (deepest - 1) * COPY_STEP),
        ),
    );
    const width = CARD.width * zoom;
    const height = CARD.height * zoom;
    const step = Math.min(
        width + gap,
        (room.width - width) / Math.max(1, n - 1),
    );
    const down = Math.min(
        COPY_STEP * zoom,
        (room.height - height) / Math.max(1, deepest - 1),
    );
    const left = (stage.width - width - (n - 1) * step) / 2;
    const top =
        OPEN_AREA.top +
        Math.max(0, (room.height - height - (deepest - 1) * down) / 2);

    return (
        <div
            ref={root}
            role="dialog"
            aria-modal
            aria-label="Your fleet"
            tabIndex={-1}
            className={cn(
                "absolute inset-0 z-[140] cursor-default outline-none",
                closing && "pointer-events-none",
            )}
        >
            <button
                type="button"
                tabIndex={-1}
                aria-label="Close your fleet"
                onClick={onClose}
                className={cn(
                    "absolute inset-0 cursor-default bg-black/65 transition-opacity duration-300 motion-safe:animate-[desk-fade_250ms_ease-out]",
                    closing && "opacity-0",
                )}
            />
            <div
                className={cn(
                    "absolute top-3.5 left-1/2 flex -translate-x-1/2 items-center gap-3 rounded-full bg-[#f7f4ea] py-1 pr-1.5 pl-5 text-[17px] font-semibold text-[#23352a]",
                    closing && "invisible",
                )}
            >
                Your fleet
                <button
                    type="button"
                    aria-label="Close your fleet (C)"
                    title="Close (C)"
                    onClick={onClose}
                    className="flex size-8 cursor-pointer items-center justify-center rounded-full outline-none hover:bg-black/10 focus-visible:ring-2 focus-visible:ring-[#2f5d46]"
                >
                    <X className="size-5" />
                </button>
            </div>
            {types.map(({ id, copies }, index) => (
                <div
                    key={id}
                    ref={(element) => {
                        if (element) stacks.current.set(id, element);
                        else stacks.current.delete(id);
                    }}
                    data-stack={id}
                    onPointerEnter={() => setFront(index)}
                    onPointerLeave={() => setFront(null)}
                    className="absolute origin-top-left"
                    style={{
                        left: left + index * step,
                        top,
                        width,
                        height: height + (copies.length - 1) * down,
                        zIndex: front === index ? n : index,
                    }}
                >
                    {copies.map((rounds, copy) => (
                        <div
                            // Copies of one type have nothing else to tell
                            // them apart.
                            // eslint-disable-next-line react/no-array-index-key
                            key={copy}
                            className="absolute left-0 rounded-2xl shadow-[0_3px_10px_rgba(0,0,0,0.45)]"
                            style={{
                                top: copy * down,
                                zIndex: copies.length - copy,
                            }}
                        >
                            <Card
                                game={game}
                                id={id}
                                zoom={zoom}
                                roundsLeft={rounds}
                            />
                        </div>
                    ))}
                </div>
            ))}
        </div>
    );
}
