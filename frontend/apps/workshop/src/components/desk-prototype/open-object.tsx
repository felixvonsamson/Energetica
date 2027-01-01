/**
 * PROTOTYPE (#1458, #1575) — throwaway. An object that has been picked up: it
 * flies from its place on the desk to its open size, and flies back when put
 * down. Slid to a side, it waits there with a strip in view while the player
 * picks up something to put next to it; then the two share the screen.
 *
 * The flight is a transform on the open object, not a View Transition: it can
 * be interrupted half way, and nothing else on the page freezes meanwhile. The
 * desk face is stretched over the open object and fades out as it grows, so the
 * flight starts and ends looking exactly like the object on the desk.
 */

import { cn } from "@energetica/ui/lib/utils";
import { PanelLeft, PanelRight, X } from "lucide-react";
import {
    createContext,
    type PointerEvent,
    type ReactNode,
    useLayoutEffect,
    useRef,
    useState,
} from "react";

import {
    isNews,
    isUpright,
    type ObjectId,
    BROCHURE,
    OBJECTS,
    OPEN_AREA,
    type Pose,
    type Stage,
} from "@/components/desk-prototype/model";

/**
 * Whether the object is being put down. Bare objects, the cards, fly card by
 * card rather than as one piece, so their contents need to know.
 */
export const ClosingContext = createContext(false);

/** How much of an object slid aside stays in view. */
export const PEEK = 76;
const FLIGHT_MS = 380;
const EASE = "cubic-bezier(0.2, 0.85, 0.25, 1)";

export type Side = "left" | "right";

export interface Frame {
    left: number;
    top: number;
    width: number;
    height: number;
}

export interface OpenItem {
    id: ObjectId;
    /** Its side of the screen, or null while it has the screen to itself. */
    side: Side | null;
    /** Slid aside, waiting for a second object. */
    aside: boolean;
    /** Being put down, from this frame. */
    closing: Frame | null;
    /** Where it was picked up from. */
    from: Pose;
    /** Taken out of the open archive, where it goes back to (#1596). */
    filed?: boolean;
}

export function OpenObject({
    item,
    frame,
    stage,
    home,
    zIndex,
    reduced,
    className,
    face,
    children,
    bare = false,
    headless = false,
    solo = false,
    scrollEnd,
    onSlide,
    onPutDown,
    onClosed,
}: {
    item: OpenItem;
    frame: Frame;
    stage: Stage;
    /** Where it goes back to. */
    home: Pose;
    zIndex: number;
    reduced: boolean;
    /** The object's own material. */
    className: string;
    face: ReactNode;
    children: ReactNode;
    /** No panel behind it: the gaps between its cards are the desk. */
    bare?: boolean;
    /** Without its handle and buttons. */
    headless?: boolean;
    /** It cannot share the screen, so it cannot be slid aside. */
    solo?: boolean;
    /**
     * Set when it may be taller than the screen (#1602): the whole object then
     * scrolls over the desk, and this much room is left under it at the end.
     */
    scrollEnd?: number;
    /** To a side, or back to the middle. */
    onSlide: (side: Side | null) => void;
    onPutDown: () => void;
    onClosed: () => void;
}) {
    const { id } = item;
    const closing = item.closing !== null;
    const parked = item.aside ? item.side : null;
    const { left: restLeft, top, width, height } = frame;
    const name = OBJECTS[id].name;
    const [faceWidth, faceHeight] = OBJECTS[id].face;
    const folds = isNews(id);
    const tablet = id === "tablet";
    /** Turned a quarter from how it lies on the desk. */
    const upright = tablet && isUpright(frame);
    /** The brochure opens like a book: its cover is the right-hand page. */
    const book = id === "brochure";
    /** Beside another document it shows one page, so nothing unfolds. */
    const opens = book && item.side === null;

    // While dragging, only this component renders, not the contents.
    const [dragLeft, setDragLeft] = useState<number | null>(null);
    const grab = useRef<{ pointer: number; left: number } | null>(null);
    const left = dragLeft ?? restLeft;

    const scroller = useRef<HTMLDivElement>(null);
    const flier = useRef<HTMLDivElement>(null);
    const faceRef = useRef<HTMLDivElement>(null);
    const sheet = useRef<HTMLDivElement>(null);
    const flap = useRef<HTMLDivElement>(null);
    const started = useRef(false);

    /** The transform that puts the open object exactly on its desk face. */
    function transformAt(pose: Pose) {
        // A folded newspaper is only its top half.
        const openHeight = folds ? height / 2 : height;
        const openWidth = opens ? width / 2 : width;
        const [lyingWidth, lyingHeight] = upright
            ? [faceHeight, faceWidth]
            : [faceWidth, faceHeight];
        const scaleX = (lyingWidth * pose.scale) / openWidth;
        const scaleY = (lyingHeight * pose.scale) / openHeight;
        const x =
            pose.x -
            (restLeft + width / 2) -
            (opens ? (width / 4) * scaleX : 0);
        const y =
            pose.y -
            (top + height / 2) +
            (folds ? (height / 4) * scaleY : 0) +
            (scroller.current?.scrollTop ?? 0);
        return `translate(${x}px, ${y}px) rotate(${pose.rotate + (upright ? 90 : 0)}deg) scale(${scaleX}, ${scaleY})`;
    }

    useLayoutEffect(() => {
        const element = flier.current;
        const cover = faceRef.current;
        if (!element || !cover) return;
        const first = !started.current;
        started.current = true;
        const options = {
            duration: reduced ? 140 : FLIGHT_MS,
            easing: EASE,
            fill: "forwards" as const,
        };
        // Take over from a flight still under way, from where it is.
        const style = getComputedStyle(element);
        const now = {
            transform: style.transform,
            opacity: style.opacity,
            cover: getComputedStyle(cover).opacity,
        };
        for (const part of [element, cover, sheet.current, flap.current])
            part?.getAnimations().forEach((animation) => animation.cancel());

        let flight: Animation;
        if (bare) {
            // Only times the put-down: the cards fly on their own.
            flight = element.animate({ opacity: [1, 1] }, options);
        } else if (reduced) {
            cover.style.opacity = "0";
            flight = element.animate(
                {
                    opacity: closing
                        ? [Number(now.opacity), 0]
                        : [first ? 0 : 1, 1],
                },
                options,
            );
        } else {
            flight = element.animate(
                {
                    transform: [
                        first ? transformAt(item.from) : now.transform,
                        closing ? transformAt(home) : "none",
                    ],
                },
                options,
            );
            cover.animate(
                { opacity: [first ? 1 : Number(now.cover), closing ? 1 : 0] },
                {
                    ...options,
                    duration: FLIGHT_MS * 0.55,
                    delay: closing ? FLIGHT_MS * 0.2 : FLIGHT_MS * 0.1,
                    fill: "both",
                },
            );
            if (folds || opens) unfold(closing);
        }
        if (closing) flight.onfinish = onClosed;
        // Only a change of direction starts a flight.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [closing]);

    /** The newspaper's lower half swings down, or back up, as it flies. */
    function unfold(folding: boolean) {
        const half = opens
            ? "inset(-60px -60px -60px 50%)"
            : "inset(0 0 50% 0)";
        const whole = opens
            ? "inset(-60px -60px -60px -60px)"
            : "inset(0 0 0% 0)";
        const options = {
            duration: FLIGHT_MS,
            fill: "both" as const,
            easing: folding ? "ease-in" : "ease-out",
        };
        // The flap is the back of the lower half: blank paper, swapped for the
        // printed page once it lies flat.
        sheet.current?.animate(
            folding
                ? { clipPath: [half, half] }
                : [
                      { clipPath: half },
                      { clipPath: half, offset: 0.8 },
                      { clipPath: whole, offset: 0.81 },
                      { clipPath: whole },
                  ],
            options,
        );
        const axis = opens ? "rotateY" : "rotateX";
        const down = { transform: `${axis}(0deg)` };
        const up = { transform: `${axis}(180deg)` };
        flap.current?.animate(
            folding
                ? [
                      { ...down, opacity: 1 },
                      { ...up, opacity: 1, offset: 0.8 },
                      { ...up, opacity: 0 },
                  ]
                : [
                      { ...up, opacity: 1 },
                      { ...down, opacity: 1, offset: 0.8 },
                      { ...down, opacity: 0 },
                  ],
            options,
        );
    }

    // Turning the tablet: it rotates into its new proportions, with the camera
    // going from the right to the top or back.
    const lastSize = useRef({ width, height });
    useLayoutEffect(() => {
        const last = lastSize.current;
        lastSize.current = { width, height };
        if (!tablet || reduced) return;
        if (upright === isUpright(last)) return;
        flier.current?.animate(
            {
                transform: [
                    `rotate(${upright ? 90 : -90}deg) scale(${last.height / width}, ${last.width / height})`,
                    "none",
                ],
            },
            { duration: FLIGHT_MS, easing: EASE },
        );
    }, [tablet, upright, width, height, reduced]);

    useLayoutEffect(() => {
        flier.current?.focus({ preventScroll: true });
    }, []);

    const dragHandlers = {
        onPointerDown: (event: PointerEvent<HTMLElement>) => {
            if ((event.target as HTMLElement).closest("[data-no-drag]")) return;
            if (solo) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            grab.current = { pointer: event.clientX, left };
        },
        onPointerMove: (event: PointerEvent<HTMLElement>) => {
            if (!grab.current) return;
            const moved = event.clientX - grab.current.pointer;
            if (dragLeft === null && Math.abs(moved) < 4) return;
            setDragLeft(
                Math.max(
                    PEEK - width,
                    Math.min(grab.current.left + moved, stage.width - PEEK),
                ),
            );
        },
        onPointerUp: () => {
            grab.current = null;
            if (dragLeft === null) {
                // A click on a parked object brings it back.
                if (parked) onSlide(null);
                return;
            }
            // Far enough is a slide; less springs back.
            const moved = dragLeft - restLeft;
            if (Math.abs(moved) > 90)
                onSlide(parked ? null : moved < 0 ? "left" : "right");
            setDragLeft(null);
        },
        onPointerCancel: () => {
            grab.current = null;
            setDragLeft(null);
        },
    };

    const buttons = (
        <>
            {solo ? null : (
                <>
                    <EdgeButton
                        label="Keep on the left, and pick up something to put next to it (Shift ←)"
                        onClick={() => onSlide("left")}
                    >
                        <PanelLeft className="size-4.5" />
                    </EdgeButton>
                    <EdgeButton
                        label="Keep on the right, and pick up something to put next to it (Shift →)"
                        onClick={() => onSlide("right")}
                    >
                        <PanelRight className="size-4.5" />
                    </EdgeButton>
                </>
            )}
            <EdgeButton
                label={`Put down (${OBJECTS[id].key.toUpperCase() || "Esc"})`}
                onClick={onPutDown}
            >
                <X className="size-5" />
            </EdgeButton>
        </>
    );

    const handle = (
        <div
            {...dragHandlers}
            className={cn(
                "relative flex h-10 shrink-0 touch-none items-center justify-end gap-1 px-2",
                !solo && "cursor-grab active:cursor-grabbing",
                bare
                    ? "pointer-events-auto mb-2 ml-auto w-52 rounded-full bg-[#23352a] text-[#f7f4ea]"
                    : null,
                headless ? "hidden" : null,
                bare && closing ? "invisible" : null,
                // On the desk above the brochure, not on its paper.
                book &&
                    "pointer-events-auto h-9 rounded-full bg-[#23352a] text-[#f7f4ea] shadow-[0_2px_6px_rgba(0,0,0,0.4)] motion-safe:animate-[desk-chrome_420ms_both]",
                book && (solo ? "px-0.5" : "w-72"),
                book && closing ? "invisible" : null,
            )}
        >
            {solo ? null : (
                <span className="pointer-events-none absolute inset-x-0 mx-auto h-1 w-14 rounded-full bg-current opacity-30" />
            )}
            {buttons}
        </div>
    );

    const object = (
        <div
            className="pointer-events-none absolute left-0"
            style={{
                top,
                width,
                height,
                zIndex: scrollEnd === undefined ? zIndex : undefined,
                transform: `translateX(${left}px)`,
                transition:
                    dragLeft !== null || reduced
                        ? "none"
                        : `transform 280ms ${EASE}`,
            }}
        >
            <div
                ref={flier}
                role="dialog"
                aria-label={name}
                tabIndex={-1}
                className={cn(
                    "relative size-full outline-none perspective-[1800px]",
                    closing || bare ? null : "pointer-events-auto",
                )}
            >
                <div
                    ref={sheet}
                    className={cn(
                        "flex size-full flex-col",
                        bare || book
                            ? null
                            : "shadow-[0_2px_4px_rgba(0,0,0,0.3),0_22px_50px_rgba(0,0,0,0.45)]",
                        className,
                    )}
                >
                    {tablet ? (
                        // Its whole border is the handle. The screen covers
                        // the rest of it.
                        <div
                            {...dragHandlers}
                            className="absolute inset-0 cursor-grab touch-none rounded-[inherit] active:cursor-grabbing"
                        />
                    ) : book ? null : (
                        handle
                    )}
                    <div
                        className={cn(
                            "min-h-0 flex-1",
                            tablet && "pointer-events-none relative",
                            tablet || id === "accounts" || bare || book
                                ? null
                                : "overflow-auto",
                        )}
                    >
                        <ClosingContext.Provider value={closing}>
                            {children}
                        </ClosingContext.Provider>
                    </div>
                </div>

                {tablet ? (
                    // In the wide part of the border, next to the camera.
                    <div
                        className={cn(
                            "absolute flex gap-1 text-[#f7f4ea]",
                            upright
                                ? "top-0 right-3 h-[52px] items-center"
                                : "top-3 right-0 w-[52px] flex-col items-center [&>:last-child]:order-first",
                        )}
                    >
                        {buttons}
                    </div>
                ) : null}

                {book ? (
                    <div
                        className="pointer-events-none absolute right-0 bottom-0 z-10"
                        style={{ top: -BROCHURE.handle }}
                    >
                        {/* Stays in reach while the long page scrolls. */}
                        <div className="sticky" style={{ top: OPEN_AREA.top }}>
                            {handle}
                        </div>
                    </div>
                ) : null}

                {opens ? (
                    <div
                        ref={flap}
                        aria-hidden
                        className="pointer-events-none absolute inset-y-0 left-0 w-1/2 origin-right bg-[linear-gradient(90deg,#f4eedd_75%,#dcd2b8)] opacity-0"
                    />
                ) : null}
                {folds ? (
                    <div
                        ref={flap}
                        aria-hidden
                        className="pointer-events-none absolute inset-x-0 top-1/2 h-1/2 origin-top bg-[linear-gradient(#e4e2db,#f4f3ef_30%)] opacity-0"
                    />
                ) : null}

                {/* The desk face, over the open object while it flies. */}
                <div
                    hidden={bare}
                    ref={faceRef}
                    aria-hidden
                    className="pointer-events-none absolute top-0 left-0 origin-top-left"
                    style={{
                        width: faceWidth,
                        height: faceHeight,
                        transform: upright
                            ? `translateY(${height}px) rotate(-90deg) scale(${height / faceWidth}, ${width / faceHeight})`
                            : opens
                              ? `translateX(${width / 2}px) scale(${width / 2 / faceWidth}, ${height / faceHeight})`
                              : `scale(${width / faceWidth}, ${(folds ? height / 2 : height) / faceHeight})`,
                    }}
                >
                    {face}
                </div>

                {parked ? (
                    // The whole object is one handle while it is parked.
                    <button
                        type="button"
                        aria-label={`Bring back: ${name}`}
                        {...dragHandlers}
                        onClick={(event) => {
                            // Keyboard only: pointers are handled above.
                            if (event.detail === 0) onSlide(null);
                        }}
                        className="pointer-events-auto absolute inset-0 cursor-pointer touch-none bg-black/0 hover:bg-white/10"
                    >
                        <span
                            className={cn(
                                "absolute top-1/2 flex w-[76px] -translate-y-1/2 justify-center",
                                parked === "left" ? "right-0" : "left-0",
                            )}
                        >
                            <span className="rounded-md bg-[#23352a] px-1.5 py-3 text-[15px] font-semibold text-[#f7f4ea] [writing-mode:vertical-rl]">
                                {name}
                            </span>
                        </span>
                    </button>
                ) : null}
            </div>
        </div>
    );

    if (scrollEnd === undefined) return object;
    return (
        <div
            ref={scroller}
            data-desk-scroller
            className="pointer-events-none absolute inset-0 scroll-pt-28 scroll-pb-24 overflow-x-hidden overflow-y-auto [scrollbar-width:none]"
            style={{ zIndex }}
        >
            {object}
            <div
                aria-hidden
                className="absolute w-px"
                style={{ top: top + height, height: scrollEnd }}
            />
        </div>
    );
}

function EdgeButton({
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
            data-no-drag
            aria-label={label}
            title={label}
            onClick={onClick}
            className="relative flex size-8 cursor-pointer items-center justify-center rounded-md outline-none hover:bg-current/15 focus-visible:ring-2 focus-visible:ring-current"
        >
            {children}
        </button>
    );
}
