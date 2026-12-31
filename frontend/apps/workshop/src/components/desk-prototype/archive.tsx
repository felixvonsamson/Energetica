/**
 * PROTOTYPE (#1596) — throwaway. The archive: papers that are over. The last
 * three lie on a pile on the desk, and a click opens them like anything else.
 * Once there are more, a small button above the pile opens every past paper
 * over the whole desk, grouped by Round, with the newest Round first.
 *
 * A paper taken from the open archive goes back to it when it is put down. When
 * it is slid to a side instead, the archive closes, and the next paper, from
 * the desk or from the archive, shares the screen with it.
 */

import { cn } from "@energetica/ui/lib/utils";
import { X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef } from "react";

import {
    ARCHIVE_KEY,
    archiveButtonAt,
    fitOf,
    fleetPeek,
    isPast,
    kindOf,
    type ObjectId,
    OBJECTS,
    OPEN_AREA,
    type Pose,
    roundOf,
    type Stage,
} from "@/components/desk-prototype/model";
import { answerOf, Face, type Game } from "@/components/desk-prototype/objects";
import { PEEK } from "@/components/desk-prototype/open-object";

export type ArchiveState = "down" | "open" | "closing";

const FLIGHT_MS = 340;

/** A small button above the pile, once the pile no longer shows everything. */
export function ArchiveButton({
    stage,
    count,
    onOpen,
}: {
    stage: Stage;
    count: number;
    onOpen: () => void;
}) {
    const { x, y } = archiveButtonAt(stage);
    return (
        <button
            type="button"
            data-archive-button
            aria-label={`Open the archive, ${count} documents`}
            title={`All ${count} documents (${ARCHIVE_KEY.toUpperCase()})`}
            onClick={onOpen}
            className="absolute z-[5] -translate-x-1/2 -translate-y-full cursor-pointer rounded-md bg-[#23352a]/75 px-2.5 py-1 text-[14px] font-semibold whitespace-nowrap text-[#f7f4ea] outline-none hover:bg-[#23352a] focus-visible:ring-2 focus-visible:ring-white motion-safe:animate-[desk-fade_300ms_ease-out]"
            style={{ left: x, top: y }}
        >
            Open archive
        </button>
    );
}

/** Its name without the Round, which is the heading above it. */
const shortName = (id: ObjectId) => OBJECTS[isPast(id) ? kindOf(id) : id].name;

export function ArchiveView({
    game,
    stage,
    papers,
    away,
    closing,
    covered,
    onPick,
    onUncover,
    onClose,
    onClosed,
}: {
    game: Game;
    stage: Stage;
    /** Oldest first. */
    papers: readonly ObjectId[];
    /** Picked up: only a mark is left in its place. */
    away: readonly ObjectId[];
    closing: boolean;
    /** A paper is open on top of it. */
    covered: boolean;
    onPick: (id: ObjectId, from: Pose) => void;
    onUncover: () => void;
    onClose: () => void;
    onClosed: () => void;
}) {
    const { reduced, moment } = game;
    const root = useRef<HTMLDivElement>(null);
    const sheets = useRef(new Map<ObjectId, HTMLElement>());

    // The papers come from the button by the pile, and go back to it.
    const closed = useRef(onClosed);
    useEffect(() => {
        closed.current = onClosed;
    });
    useLayoutEffect(() => {
        const button = document
            .querySelector("[data-archive-button]")
            ?.getBoundingClientRect();
        const options = {
            duration: reduced ? 140 : FLIGHT_MS,
            easing: "cubic-bezier(0.2, 0.85, 0.25, 1)",
            fill: "backwards" as const,
        };
        for (const element of sheets.current.values()) {
            for (const old of element.getAnimations()) old.cancel();
            const own = element.getBoundingClientRect();
            const atPile =
                reduced || !button
                    ? { opacity: 0 }
                    : {
                          opacity: 0.3,
                          transform: `translate(${button.left + button.width / 2 - own.left - own.width / 2}px, ${button.top + button.height / 2 - own.top - own.height / 2}px) scale(0.55)`,
                      };
            const inPlace = { opacity: 1, transform: "none" };
            element.animate(closing ? [inPlace, atPile] : [atPile, inPlace], {
                ...options,
                fill: closing ? "forwards" : "backwards",
            });
        }
        if (!closing) {
            root.current?.focus({ preventScroll: true });
            return;
        }
        const id = setTimeout(() => closed.current(), options.duration);
        return () => clearTimeout(id);
    }, [closing, reduced]);

    // Back from a paper: the keyboard is in the archive again.
    const wasCovered = useRef(covered);
    useEffect(() => {
        if (wasCovered.current && !covered && !closing)
            root.current?.focus({ preventScroll: true });
        wasCovered.current = covered;
    }, [covered, closing]);

    const rounds = [...new Set(papers.map((id) => roundOf(id, moment)))].sort(
        (a, b) => b - a,
    );
    const zoom = Math.min(1.35, Math.max(0.75, fitOf(stage) * 0.9));

    function pick(id: ObjectId) {
        const sheet = sheets.current.get(id)?.getBoundingClientRect();
        const desk = root.current?.getBoundingClientRect();
        if (!sheet || !desk) return;
        onPick(id, {
            x: sheet.left + sheet.width / 2 - desk.left,
            y: sheet.top + sheet.height / 2 - desk.top,
            rotate: 0,
            scale: zoom,
        });
    }

    return (
        <div
            ref={root}
            role="dialog"
            aria-label="Archive"
            tabIndex={-1}
            className={cn(
                "absolute inset-0 z-[95] outline-none",
                closing && "pointer-events-none",
            )}
        >
            <div
                className={cn(
                    "absolute inset-0 bg-[#17130d]/90 transition-opacity duration-300 motion-safe:animate-[desk-fade_250ms_ease-out]",
                    closing && "opacity-0",
                )}
            />
            <div
                inert={covered || closing}
                className="absolute inset-0 overflow-y-auto"
                style={{
                    top: OPEN_AREA.top,
                    bottom: fleetPeek(stage),
                    // Clear of a paper that waits at a side.
                    paddingInline: PEEK + 20,
                }}
            >
                <div className="relative min-h-full">
                    {/* The empty space around the papers closes it, like the desk. */}
                    <button
                        type="button"
                        tabIndex={-1}
                        aria-label="Close the archive"
                        onClick={onClose}
                        className="absolute inset-0 cursor-default"
                    />
                    <div
                        className={cn(
                            "pointer-events-none relative mx-auto max-w-[1500px] pb-8 text-[#f7f4ea] transition-opacity [&_button]:pointer-events-auto",
                            closing && "opacity-0",
                        )}
                    >
                        <div className="flex items-center gap-3">
                            <h2 className="font-titles text-[26px] font-semibold">
                                Archive
                            </h2>
                            <button
                                type="button"
                                aria-label="Close the archive"
                                title={`Close (${ARCHIVE_KEY.toUpperCase()})`}
                                onClick={onClose}
                                className="ml-auto flex size-10 cursor-pointer items-center justify-center rounded-full bg-[#f7f4ea] text-[#23352a] outline-none hover:bg-white focus-visible:ring-3 focus-visible:ring-[#7fb58c]"
                            >
                                <X className="size-5" />
                            </button>
                        </div>
                        <div className="mt-3 flex flex-wrap gap-x-14 gap-y-7">
                            {rounds.map((round) => (
                                <section key={round}>
                                    <h3 className="border-b border-[#f7f4ea]/40 pb-1.5 text-[19px] font-semibold">
                                        {round === 0
                                            ? "Before the start"
                                            : `Round ${round}`}
                                    </h3>
                                    <ul className="mt-4 flex items-end gap-6">
                                        {papers
                                            .filter(
                                                (id) =>
                                                    roundOf(id, moment) ===
                                                    round,
                                            )
                                            .map((id) => (
                                                <Filed
                                                    key={id}
                                                    id={id}
                                                    game={game}
                                                    zoom={zoom}
                                                    away={away.includes(id)}
                                                    onPick={() => pick(id)}
                                                    sheetRef={(element) => {
                                                        if (element)
                                                            sheets.current.set(
                                                                id,
                                                                element,
                                                            );
                                                        else
                                                            sheets.current.delete(
                                                                id,
                                                            );
                                                    }}
                                                />
                                            ))}
                                    </ul>
                                </section>
                            ))}
                        </div>
                    </div>
                </div>
            </div>
            {/* One rule, as on the desk: a click outside the open paper puts
                it down. */}
            <button
                type="button"
                tabIndex={-1}
                aria-label="Put it back in the archive"
                onClick={onUncover}
                className={cn(
                    "absolute inset-0 cursor-default bg-black/50 transition-opacity duration-300",
                    covered ? "opacity-100" : "pointer-events-none opacity-0",
                )}
            />
        </div>
    );
}

function Filed({
    id,
    game,
    zoom,
    away,
    onPick,
    sheetRef,
}: {
    id: ObjectId;
    game: Game;
    zoom: number;
    away: boolean;
    onPick: () => void;
    sheetRef: (element: HTMLElement | null) => void;
}) {
    const [width, height] = OBJECTS[id].face;
    const answer = answerOf(game, id);
    return (
        <li>
            <button
                type="button"
                onClick={onPick}
                aria-label={`Pick up: ${OBJECTS[id].name}${answer ? `, ${answer}` : ""}`}
                className="group block cursor-pointer text-left outline-none"
            >
                <span
                    className={cn(
                        "block rounded-[3px] transition-[translate] duration-150 group-hover:-translate-y-1.5 group-focus-visible:-translate-y-1.5 group-focus-visible:ring-4 group-focus-visible:ring-[#7fb58c]",
                        away && "bg-white/10",
                    )}
                    style={{ width: width * zoom, height: height * zoom }}
                >
                    <span
                        ref={sheetRef}
                        className={cn(
                            "block size-full shadow-[0_6px_16px_rgba(0,0,0,0.5)]",
                            away && "invisible",
                        )}
                    >
                        <span
                            className="relative block origin-top-left"
                            style={{
                                width,
                                height,
                                transform: `scale(${zoom})`,
                            }}
                        >
                            <Face id={id} game={game} />
                            {answer ? (
                                <span className="absolute inset-0 flex items-center justify-center">
                                    <span className="-rotate-12 rounded border-[3px] border-[#b3261e] bg-[#fbfaf5]/90 px-2 text-[19px] font-bold whitespace-nowrap text-[#b3261e]">
                                        {answer}
                                    </span>
                                </span>
                            ) : null}
                        </span>
                    </span>
                </span>
                <span className="mt-2 block text-[15px] font-semibold">
                    {shortName(id)}
                </span>
            </button>
        </li>
    );
}
