/**
 * PROTOTYPE (#1458, #1575) — throwaway. The clock: where the session is, the
 * time left, "I'm ready", and a note when a phase starts. The first three are
 * one object (#1619), a green device. It sits in the top left, the money in the
 * top right, and the note in the middle. It shrinks to one line once something
 * is open, and nothing ever covers it.
 *
 * The note teaches rather than acts: pointing at it shows where its objects lie
 * on the desk and which key picks them up. It goes once the player has picked
 * one up.
 */

import { cn } from "@energetica/ui/lib/utils";
import { Check, Coins, Hourglass, Lightbulb, X } from "lucide-react";
import type { ReactNode } from "react";

import type { Moment } from "@/components/desk-prototype/model";
import { SEASON_ICONS } from "@/components/season-icons";
import { formatCountdown } from "@/lib/workshop-countdown";
import { SEASON_LABELS, SEASONS } from "@/lib/workshop-timeline";

export interface ClockProps {
    moment: Moment;
    /** 0 to 1, or null when nothing is being timed. */
    elapsed: number | null;
    remainingMs: number;
    ready: boolean;
    onReady: () => void;
    /** Something is open. */
    compact: boolean;
    announcing: boolean;
    /** The player points at the note, or stops. */
    onPoint: (pointing: boolean) => void;
    onDismissNews: () => void;
    /** The desk without trays (#1595), with the note at the bottom right. */
    arc: boolean;
    /** The tip is a post-it on the desk (#1619), so it is not shown here. */
    edge: boolean;
    /** The money, beside the clock. */
    budget?: ReactNode;
}

export function Clock(props: ClockProps) {
    const { compact, announcing, moment } = props;
    const late = props.elapsed !== null && props.remainingMs <= 30_000;
    return (
        <>
            {props.budget ? (
                <div className="absolute top-2.5 right-4 z-[500]">
                    {props.budget}
                </div>
            ) : null}
            <div className="absolute top-2.5 left-4 z-[500]">
                <div
                    key={moment.id}
                    className={
                        announcing
                            ? "motion-safe:animate-[desk-ring_700ms_ease-in-out]"
                            : undefined
                    }
                >
                    {compact ? (
                        <DeviceLine {...props} late={late} />
                    ) : (
                        <Device {...props} late={late} />
                    )}
                </div>
            </div>
            {/* In the arc, Felix chose the bottom right, under the cards. */}
            {announcing &&
            moment.news &&
            !props.edge &&
            !(props.arc && compact) ? (
                <div
                    className={cn(
                        "absolute z-[500]",
                        props.arc
                            ? "right-4 bottom-2.5"
                            : "top-2.5 left-1/2 -translate-x-1/2",
                    )}
                >
                    <News {...props} news={moment.news} />
                </div>
            ) : null}
        </>
    );
}

type FaceProps = ClockProps & { late: boolean };

const roundName = (moment: Moment) =>
    moment.round === null ? "Workshop" : `Round ${moment.round}`;
const phaseName = (moment: Moment) =>
    moment.season
        ? `${SEASON_LABELS[moment.season]}, ${moment.phase.toLowerCase()}`
        : moment.phase;

/** The season; before Round 1 an hourglass, while investing coins. */
function PhaseIcon({
    moment: { season, round },
    className,
}: {
    moment: Moment;
    className: string;
}) {
    const Icon = season
        ? SEASON_ICONS[season]
        : round === null
          ? Hourglass
          : Coins;
    return <Icon className={className} aria-hidden />;
}

/** Each season has its colour, which marks the Round's current step. */
const STEP_COLORS: Record<string, string> = {
    invest: "#2f5d46",
    spring: "#5f8a35",
    summer: "#cf9c0a",
    autumn: "#c4701c",
    winter: "#3f7ba8",
};
const LATE = "#b3261e";

const stepOf = ({ round, season }: Moment) =>
    round === null ? null : (season ?? "invest");

/** The time's size in px. It must not grow when the clock shrinks to a line. */
const TIME_ON_DESK = 27;
const TIME_IN_LINE = 22;

/** The time left, in the typeface of the money. */
function TimeLeft({
    elapsed,
    remainingMs,
    late,
    size = TIME_ON_DESK,
}: FaceProps & { size?: number }) {
    if (elapsed === null) return null;
    const text = formatCountdown(remainingMs);
    return (
        <p
            role="timer"
            aria-label={`${text} left`}
            className={cn(
                "font-mono leading-none font-bold tracking-tight",
                late && "text-[#b3261e]",
            )}
            style={{ fontSize: size }}
        >
            {text}
        </p>
    );
}

/** The Round's steps. `current` replaces the current one's circle. */
function Steps({
    moment,
    current: shown,
}: {
    moment: Moment;
    current?: ReactNode;
}) {
    const steps = ["invest", ...SEASONS] as const;
    const step = stepOf(moment);
    const current = steps.findIndex((id) => id === step);
    return (
        <ol className="relative flex items-center justify-between">
            <span className="absolute inset-x-3 top-1/2 h-0.5 -translate-y-1/2 bg-[#23352a]/20" />
            {steps.map((id, index) => {
                const Icon = id === "invest" ? Coins : SEASON_ICONS[id];
                const label =
                    id === "invest" ? "Investment" : SEASON_LABELS[id];
                const now = index === current;
                return (
                    <li
                        key={id}
                        title={label}
                        aria-label={label}
                        aria-current={now ? "step" : undefined}
                        className="relative"
                    >
                        {now && shown ? (
                            shown
                        ) : (
                            <span
                                className={cn(
                                    "flex items-center justify-center rounded-full",
                                    now ? "size-11" : "size-8",
                                    now
                                        ? "text-white ring-2 ring-[#fbfaf5]"
                                        : index < current
                                          ? "bg-[#b9c9ae] text-[#23352a]"
                                          : "bg-[#dfd9c2] text-[#23352a]/65",
                                )}
                                style={
                                    now
                                        ? { background: STEP_COLORS[id] }
                                        : undefined
                                }
                            >
                                <Icon
                                    className={now ? "size-6" : "size-4"}
                                    aria-hidden
                                />
                            </span>
                        )}
                    </li>
                );
            })}
        </ol>
    );
}

const colorOf = ({ moment, late }: FaceProps) =>
    late ? LATE : STEP_COLORS[stepOf(moment) ?? "invest"]!;

/** The current step, with the time already gone as a ring around it. */
function StepRing(props: FaceProps) {
    const gone = (props.elapsed ?? 0) * 360;
    return (
        <span
            className="flex size-12 items-center justify-center rounded-full"
            style={{
                background: `conic-gradient(${colorOf(props)} ${gone}deg, #d5dccb ${gone}deg)`,
            }}
        >
            <span
                className="flex size-9 items-center justify-center rounded-full text-white ring-2 ring-[#fbfaf5]"
                style={{ background: STEP_COLORS[stepOf(props.moment)!] }}
            >
                <PhaseIcon moment={props.moment} className="size-5.5" />
            </span>
        </span>
    );
}

function RoundSteps(props: FaceProps) {
    return (
        <Steps
            moment={props.moment}
            current={
                props.elapsed === null ? undefined : <StepRing {...props} />
            }
        />
    );
}

const BODY =
    "rounded-2xl bg-[linear-gradient(#3a6e54,#28503c)] p-2.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.25),0_3px_0_#1b382a,0_12px_16px_rgba(0,0,0,0.45)]";
const DISPLAY =
    "rounded-lg bg-[#f3eedb] px-3 text-[#23352a] shadow-[inset_0_2px_5px_rgba(0,0,0,0.4)]";

/**
 * The device's key. Once pressed it stays down, and says how many players are
 * ready.
 */
function ReadyKey({
    moment,
    ready,
    onReady,
    className,
}: FaceProps & { className: string }) {
    if (moment.round === null) return null;
    return (
        <button
            type="button"
            aria-pressed={ready}
            onClick={onReady}
            title={readyTitle(ready)}
            className={cn(
                "flex cursor-pointer items-center justify-center gap-1 rounded-lg text-center text-[14px] leading-tight font-bold outline-none focus-visible:ring-2 focus-visible:ring-white",
                ready
                    ? "translate-y-[3px] bg-[#a9c78f] text-[#1d3a2a] shadow-[inset_0_2px_5px_rgba(0,0,0,0.4)]"
                    : "bg-[#f3eedb] text-[#23352a] shadow-[0_4px_0_#b9ae8c] hover:bg-white active:translate-y-[3px] active:shadow-none",
                className,
            )}
        >
            {ready ? <Check className="size-4 shrink-0" aria-hidden /> : null}
            {ready ? (
                <span className="leading-none">
                    Ready
                    <span className="block text-[12px] leading-none font-semibold whitespace-nowrap">
                        {readyCount(ready)}
                    </span>
                </span>
            ) : (
                "I'm ready"
            )}
        </button>
    );
}

const readyCount = (ready: boolean) => `${ready ? 7 : 6} of 12`;

/**
 * The Round's steps on a display, with the time and the key under it. The body
 * shows equally wide all around them, so the key and its edge are together as
 * high as the time's window.
 */
function Device(props: FaceProps) {
    return (
        <div className={cn(BODY, "w-max")}>
            <div className={cn(DISPLAY, "w-[256px] pt-2 pb-1.5")}>
                <div className="mb-1 flex items-baseline justify-between">
                    <p className="text-[19px] leading-none font-bold">
                        {roundName(props.moment)}
                    </p>
                    <p className="text-[14px] leading-none">
                        {phaseName(props.moment)}
                    </p>
                </div>
                <RoundSteps {...props} />
            </div>
            {props.moment.round !== null ? (
                <div className="mt-2.5 flex gap-2.5">
                    <div
                        className={cn(
                            DISPLAY,
                            "flex h-10 flex-1 items-center justify-center",
                        )}
                    >
                        <TimeLeft {...props} />
                    </div>
                    <ReadyKey {...props} className="h-9 flex-1 text-[15px]" />
                </div>
            ) : null}
        </div>
    );
}

/**
 * The device once something is open, in one line. The Round lies on a light
 * panel, and the green body with the time and the key lies on top of its end.
 */
function DeviceLine(props: FaceProps) {
    const { moment } = props;
    const timed = props.elapsed !== null;
    return (
        <div className="flex h-12 w-max rounded-xl shadow-[0_6px_12px_rgba(0,0,0,0.45)]">
            <div
                className={cn(
                    "flex items-center gap-2.5 bg-[#f3eedb] pl-3 text-[#23352a] shadow-[0_3px_0_#b9ae8c]",
                    // It goes on under the green body, whose corners show it.
                    timed ? "-mr-4 rounded-l-xl pr-7.5" : "rounded-xl pr-4",
                )}
            >
                {timed ? (
                    // Scaled down from 48 px, without the room it leaves.
                    <span className="-mx-1.5 scale-[0.75]">
                        <StepRing {...props} />
                    </span>
                ) : (
                    <PhaseIcon moment={moment} className="size-6" />
                )}
                <div>
                    <p className="text-[16px] leading-none font-bold">
                        {roundName(moment)}
                    </p>
                    <p className="mt-0.5 text-[13px] leading-none whitespace-nowrap">
                        {phaseName(moment)}
                    </p>
                </div>
            </div>
            {timed ? (
                <div className="relative flex gap-1.5 rounded-xl bg-[linear-gradient(#3a6e54,#28503c)] p-1.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.25),0_3px_0_#1b382a,-2px_1px_5px_rgba(0,0,0,0.35)]">
                    <div className={cn(DISPLAY, "flex items-center px-2")}>
                        <TimeLeft {...props} size={TIME_IN_LINE} />
                    </div>
                    <ReadyKey {...props} className="h-8 w-[88px]" />
                </div>
            ) : null}
        </div>
    );
}

const readyTitle = (ready: boolean) =>
    ready
        ? "Click to undo. The phase ends early once everyone is ready."
        : "The phase ends early once everyone is ready.";

function News({
    news,
    onPoint,
    onDismissNews,
    arc,
}: ClockProps & { news: NonNullable<Moment["news"]> }) {
    return (
        <div
            role="status"
            onPointerEnter={() => onPoint(true)}
            onPointerLeave={() => onPoint(false)}
            className={cn(
                "relative cursor-help bg-[#fbfaf5] py-2 pr-10 text-[#23352a] shadow-[0_8px_18px_rgba(0,0,0,0.4)] motion-safe:animate-[desk-news_350ms_ease-out]",
                arc
                    ? "flex h-11 w-max items-center pl-14"
                    : "w-[28rem] border-l-[6px] border-[#2f5d46] pl-3.5",
            )}
        >
            {/* In the arc, the papers' arrival already says a phase started. */}
            {arc ? (
                <span className="absolute inset-y-0 left-0 flex w-11 items-center justify-center bg-[#2f5d46] text-white">
                    <Lightbulb className="size-5.5" aria-hidden />
                </span>
            ) : (
                <p className="text-[17px] leading-tight font-bold">
                    {news.title}
                </p>
            )}
            <button
                type="button"
                // For touch and the keyboard, which cannot hover.
                onFocus={() => onPoint(true)}
                onBlur={() => onPoint(false)}
                className={cn(
                    !arc && "mt-0.5",
                    "cursor-help text-left text-[15px] leading-tight underline decoration-dotted underline-offset-3",
                )}
            >
                {news.body}
            </button>
            <button
                type="button"
                aria-label="Dismiss"
                onClick={() => {
                    onPoint(false);
                    onDismissNews();
                }}
                className="absolute top-2 right-2 cursor-pointer rounded-md p-1 hover:bg-black/10"
            >
                <X className="size-4.5" />
            </button>
        </div>
    );
}

/** The tip as a post-it on the desk (#1619). It says and does what `News` does. */
export function PostIt({
    news,
    leaving = false,
    onPoint,
    onDismiss,
}: {
    news: NonNullable<Moment["news"]>;
    /** Peeling off the desk. */
    leaving?: boolean;
    onPoint: (pointing: boolean) => void;
    onDismiss: () => void;
}) {
    return (
        <div
            role="status"
            onPointerEnter={() => onPoint(true)}
            onPointerLeave={() => onPoint(false)}
            className={cn(
                "relative flex size-[190px] cursor-help flex-col bg-[linear-gradient(170deg,#eed865,#f8e88c_22%,#f6e27d)] p-4 text-[#23352a] shadow-[0_1px_2px_rgba(0,0,0,0.3),0_12px_14px_-6px_rgba(0,0,0,0.45)] [border-bottom-right-radius:60px_10px]",
                leaving
                    ? "origin-top motion-safe:animate-[desk-peel_600ms_ease-in_both]"
                    : "motion-safe:animate-[desk-land_420ms_ease-out_both]",
            )}
        >
            <Lightbulb className="size-7 shrink-0" aria-hidden />
            <button
                type="button"
                // For touch and the keyboard, which cannot hover.
                onFocus={() => onPoint(true)}
                onBlur={() => onPoint(false)}
                className="mt-2.5 cursor-help text-left text-[19px] leading-snug font-semibold outline-none focus-visible:underline"
            >
                {news.body}
            </button>
            <button
                type="button"
                aria-label="Dismiss"
                onClick={() => {
                    onPoint(false);
                    onDismiss();
                }}
                className="absolute top-2.5 right-2.5 cursor-pointer rounded-md p-1 hover:bg-black/10"
            >
                <X className="size-4.5" />
            </button>
        </div>
    );
}
