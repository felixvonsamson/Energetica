/**
 * PROTOTYPE (#1458, #1575) — throwaway. The clock: where the session is, the
 * time left, "I'm ready", and the announcement when a phase starts. It is never
 * covered: each variant keeps room for it when objects are open.
 *
 * - A: a dial and a calendar page, which shrink to one line once something is
 *   open.
 * - B: a flip clock on the back shelf, with "I'm ready" as its top bar, like an
 *   alarm clock's snooze button. Always the same size.
 * - C: the one-line form at the end of the strip, or the dial on the full desk.
 */

import { cn } from "@energetica/ui/lib/utils";
import { Check } from "lucide-react";

import type { Moment, VariantKey } from "@/components/desk-prototype/model";
import { SEASON_ICONS } from "@/components/season-icons";
import { formatCountdown } from "@/lib/workshop-countdown";
import { SEASON_LABELS } from "@/lib/workshop-timeline";

export interface ClockProps {
    variant: VariantKey;
    moment: Moment;
    /** 0 to 1, or null when nothing is being timed. */
    elapsed: number | null;
    remainingMs: number;
    ready: boolean;
    onReady: () => void;
    /** Something is open. */
    compact: boolean;
    announcing: boolean;
    onNews: () => void;
    onDismissNews: () => void;
}

export function Clock(props: ClockProps) {
    const { variant, compact, announcing, moment } = props;
    const late = props.elapsed !== null && props.remainingMs <= 30_000;
    const position =
        variant === "A"
            ? "top-2.5 right-4"
            : variant === "B"
              ? "top-3 right-1/2 translate-x-1/2"
              : compact
                ? "right-4 bottom-[26px]"
                : "right-6 bottom-6";
    return (
        <div className={cn("absolute z-[500]", position)}>
            <div
                key={moment.id}
                className={
                    announcing
                        ? "motion-safe:animate-[desk-ring_700ms_ease-in-out]"
                        : undefined
                }
            >
                {variant === "B" ? (
                    <FlipClock {...props} late={late} />
                ) : compact ? (
                    <ClockLine {...props} late={late} />
                ) : (
                    <DialClock {...props} late={late} />
                )}
            </div>
            {announcing && moment.news ? (
                <News {...props} news={moment.news} />
            ) : null}
        </div>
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
            <div className="flex flex-col items-center gap-2">
                <Dial {...props} size={118} />
                <ReadyButton {...props} />
            </div>
            <Calendar moment={props.moment} />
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
                border: `${small ? 3 : 7}px solid #23352a`,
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
                          <span className="absolute top-1 left-1/2 h-2 w-0.5 -translate-x-1/2 bg-[#23352a]" />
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
                    className="absolute inset-x-0 bottom-[17%] text-center text-[19px] leading-none font-bold tabular-nums"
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
        <div className="w-[124px] overflow-hidden rounded-md bg-[#fbfaf5] text-center text-[#23352a] shadow-[0_4px_10px_rgba(0,0,0,0.35)]">
            <p className="bg-[#2f5d46] py-1 text-[15px] font-semibold text-white">
                {roundName(moment)}
            </p>
            <div
                key={moment.id}
                className="flex h-[78px] flex-col items-center justify-center gap-1 px-2 motion-safe:animate-[desk-page_350ms_ease-out]"
            >
                {Icon ? <Icon className="size-6" /> : null}
                {moment.season ? (
                    <p className="text-[15px] leading-tight font-bold">
                        {SEASON_LABELS[moment.season]}
                    </p>
                ) : null}
                <p
                    className={cn(
                        "leading-tight",
                        moment.season ? "text-[13px]" : "text-[17px] font-bold",
                    )}
                >
                    {moment.phase}
                </p>
            </div>
        </div>
    );
}

function FlipClock(props: FaceProps) {
    const { moment, elapsed, remainingMs, late } = props;
    const digits = elapsed === null ? "--:--" : formatCountdown(remainingMs);
    return (
        <div className="flex items-center gap-4 rounded-xl bg-[#23352a] px-4 py-2 text-[#f7f4ea] shadow-[0_6px_10px_rgba(0,0,0,0.45)]">
            <div className="min-w-32 leading-tight">
                <p className="text-[19px] font-bold">{roundName(moment)}</p>
                <p className="text-[15px]">{phaseName(moment)}</p>
            </div>
            <div
                role="timer"
                aria-label={`${digits} left`}
                className="flex items-center gap-1"
            >
                {/* eslint-disable react/no-array-index-key -- fixed places */}
                {[...digits].map((char, i) =>
                    char === ":" ? (
                        <span key={i} className="text-[30px] font-bold">
                            :
                        </span>
                    ) : (
                        <span
                            key={i}
                            className={cn(
                                "relative flex h-[58px] w-[38px] items-center justify-center rounded-md bg-[#111a15] text-[40px] font-bold tabular-nums",
                                late && "bg-[#b3261e]",
                            )}
                        >
                            {char}
                            <span className="absolute inset-x-0 top-1/2 h-px bg-[#23352a]" />
                        </span>
                    ),
                )}
            </div>
            <ReadyButton {...props} />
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
                    : "bg-[#e9b949] text-[#2b2205] shadow-[0_3px_0_#a67c1b] hover:brightness-105 active:translate-y-0.5 active:shadow-none",
            )}
        >
            {ready ? <Check className="size-4" /> : null}
            {ready ? "Ready, 7 of 12" : "I'm ready"}
        </button>
    );
}

function News({
    variant,
    news,
    onNews,
    onDismissNews,
}: ClockProps & { news: NonNullable<Moment["news"]> }) {
    const below = variant !== "C";
    return (
        <div
            role="status"
            className={cn(
                "absolute w-72 bg-[#ffe28a] p-3.5 text-[#2b2205] shadow-[0_8px_18px_rgba(0,0,0,0.4)] motion-safe:animate-[desk-news_350ms_ease-out]",
                below ? "top-full mt-2" : "bottom-full mb-3",
                variant === "B" ? "left-1/2 -ml-36" : "right-0",
            )}
        >
            <p className="text-[17px] leading-tight font-bold">{news.title}</p>
            <p className="text-[15px] leading-tight">{news.body}</p>
            <div className="mt-2.5 flex gap-2 text-[14px] font-semibold">
                <button
                    type="button"
                    onClick={onNews}
                    className="cursor-pointer rounded-md bg-[#2b2205] px-3 py-1 text-[#ffe28a]"
                >
                    Pick it up
                </button>
                <button
                    type="button"
                    onClick={onDismissNews}
                    className="cursor-pointer rounded-md px-3 py-1 hover:bg-black/10"
                >
                    Dismiss
                </button>
            </div>
        </div>
    );
}
