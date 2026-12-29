/**
 * PROTOTYPE (#1458, #1575) — throwaway. The clock: where the session is, the
 * time left, "I'm ready", and a note when a phase starts. It sits in the top
 * left, the money in the top right, and the note in the middle. It shrinks to
 * one line once something is open, and nothing ever covers it.
 *
 * The note teaches rather than acts: pointing at it shows where its objects lie
 * on the desk and which key picks them up. It goes once the player has picked
 * one up.
 */

import { cn } from "@energetica/ui/lib/utils";
import { Check, Lightbulb, X } from "lucide-react";
import type { ReactNode } from "react";

import type { Moment } from "@/components/desk-prototype/model";
import { SEASON_ICONS } from "@/components/season-icons";
import { formatCountdown } from "@/lib/workshop-countdown";
import { SEASON_LABELS } from "@/lib/workshop-timeline";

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
                        <ClockLine {...props} late={late} />
                    ) : (
                        <DialClock {...props} late={late} />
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

function DialClock(props: FaceProps) {
    return (
        <div className="flex items-start gap-3">
            <Calendar moment={props.moment} />
            <div className="flex flex-col items-center gap-2">
                <Dial {...props} size={92} />
                <ReadyButton {...props} />
            </div>
        </div>
    );
}

function ClockLine(props: FaceProps) {
    const { moment, elapsed, remainingMs, late } = props;
    return (
        <div className="flex h-12 items-center gap-3 rounded-full bg-[#f7f4ea] pr-2 pl-1.5 text-[#23352a] shadow-[0_3px_10px_rgba(0,0,0,0.4)]">
            <Dial {...props} size={38} />
            <div className="leading-tight">
                <p className="text-[13px] font-semibold">{roundName(moment)}</p>
                <p className="text-[13px]">{phaseName(moment)}</p>
            </div>
            {elapsed !== null ? (
                <p
                    className={cn(
                        "min-w-12 text-right text-[20px] font-bold tabular-nums",
                        late && "text-[#b3261e]",
                    )}
                >
                    {formatCountdown(remainingMs)}
                </p>
            ) : (
                <span className="w-1" />
            )}
            <ReadyButton {...props} />
        </div>
    );
}

/** The wedge is the time already gone; the number is the time left. */
function Dial({
    elapsed,
    remainingMs,
    late,
    size,
}: FaceProps & { size: number }) {
    const small = size < 60;
    const gone = (elapsed ?? 0) * 360;
    const color = late ? "#b3261e" : "#2f5d46";
    return (
        <div
            role="timer"
            aria-label={
                elapsed === null
                    ? "No time limit"
                    : `${formatCountdown(remainingMs)} left`
            }
            className="relative shrink-0 rounded-full bg-[#fbfaf5] shadow-[0_4px_10px_rgba(0,0,0,0.4)]"
            style={{
                width: size,
                height: size,
                border: `${small ? 3 : 4}px solid #23352a`,
            }}
        >
            <div
                className="absolute inset-[6%] rounded-full opacity-30"
                style={{
                    background: `conic-gradient(${color} ${gone}deg, transparent ${gone}deg)`,
                }}
            />
            {small
                ? null
                : Array.from({ length: 12 }, (_, i) => (
                      <span
                          key={i}
                          className="absolute inset-0"
                          style={{ rotate: `${i * 30}deg` }}
                      >
                          <span
                              className={cn(
                                  "absolute top-1 left-1/2 w-px -translate-x-1/2 bg-[#23352a]",
                                  i % 3 === 0 ? "h-2" : "h-1",
                              )}
                          />
                      </span>
                  ))}
            <span className="absolute inset-0" style={{ rotate: `${gone}deg` }}>
                <span
                    className="absolute top-[10%] left-1/2 h-[40%] w-[3px] -translate-x-1/2 rounded-full"
                    style={{ background: color }}
                />
            </span>
            {small || elapsed === null ? null : (
                <span
                    className="absolute inset-x-0 bottom-[18%] text-center text-[16px] leading-none font-bold tabular-nums"
                    style={{ color }}
                >
                    {formatCountdown(remainingMs)}
                </span>
            )}
        </div>
    );
}

/** A page torn off at each phase. */
function Calendar({ moment }: { moment: Moment }) {
    const Icon = moment.season ? SEASON_ICONS[moment.season] : null;
    return (
        <div className="w-[168px] overflow-hidden rounded-md bg-[#fbfaf5] text-center text-[#23352a] shadow-[0_4px_10px_rgba(0,0,0,0.35)]">
            <p className="bg-[#2f5d46] py-1.5 text-[17px] font-semibold text-white">
                {roundName(moment)}
            </p>
            <div
                key={moment.id}
                className="flex h-[104px] flex-col items-center justify-center gap-1 px-2 motion-safe:animate-[desk-page_350ms_ease-out]"
            >
                {Icon ? <Icon className="size-8" /> : null}
                {moment.season ? (
                    <p className="text-[19px] leading-tight font-bold">
                        {SEASON_LABELS[moment.season]}
                    </p>
                ) : null}
                <p
                    className={cn(
                        "leading-tight",
                        moment.season ? "text-[15px]" : "text-[20px] font-bold",
                    )}
                >
                    {moment.phase}
                </p>
            </div>
        </div>
    );
}

function ReadyButton({ moment, ready, onReady }: ClockProps) {
    if (moment.round === null) return null;
    return (
        <button
            type="button"
            aria-pressed={ready}
            onClick={onReady}
            title={
                ready
                    ? "Click to undo. The phase ends early once everyone is ready."
                    : "The phase ends early once everyone is ready."
            }
            className={cn(
                "flex h-9 cursor-pointer items-center gap-1.5 rounded-full px-3.5 text-[15px] font-semibold whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-white",
                ready
                    ? "bg-[#2f5d46] text-white shadow-[inset_0_2px_4px_rgba(0,0,0,0.5)]"
                    : "bg-[#f7f4ea] text-[#23352a] shadow-[0_3px_0_#2f5d46] ring-2 ring-[#2f5d46] ring-inset hover:bg-white active:translate-y-0.5 active:shadow-none",
            )}
        >
            {ready ? <Check className="size-4" /> : null}
            {ready ? "Ready, 7 of 12" : "I'm ready"}
        </button>
    );
}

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
