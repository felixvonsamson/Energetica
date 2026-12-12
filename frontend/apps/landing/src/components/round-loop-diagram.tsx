import {
    Hand,
    Leaf,
    Snowflake,
    Sprout,
    Sun,
    type LucideIcon,
} from "lucide-react";
import { useId } from "react";

/*
 * The workshop's round loop: one Round is one year, an Investment phase, then
 * price setting and a market simulation for each season, then a Round Recap.
 *
 * It is drawn as SVG so it stays sharp at any size, and every colour comes
 * from a Tailwind class so it follows light and dark mode. The six steps sit
 * on one ring, 60 degrees apart, starting with Investment at the top.
 */

const center = { x: 500, y: 490 };
const radius = 350;
const ringWidth = 90;

/** A point on the ring. Angles are in degrees, clockwise from the right. */
function ringPoint(angle: number, r = radius) {
    const rad = (angle * Math.PI) / 180;
    return { x: center.x + r * Math.cos(rad), y: center.y + r * Math.sin(rad) };
}

/** A clockwise arc along the ring, from one angle to another. */
function arcPath(from: number, to: number) {
    const start = ringPoint(from);
    const end = ringPoint(to);
    const largeArc = to - from > 180 ? 1 : 0;
    return `M ${start.x} ${start.y} A ${radius} ${radius} 0 ${largeArc} 1 ${end.x} ${end.y}`;
}

type Box = { x: number; y: number; width: number; height: number };

/** A box of the given size, centred on the ring at the given angle. */
function boxOnRing(angle: number, width: number, height: number): Box {
    const { x, y } = ringPoint(angle);
    return { x: x - width / 2, y: y - height / 2, width, height };
}

function isInside(box: Box, point: { x: number; y: number }) {
    return (
        point.x >= box.x &&
        point.x <= box.x + box.width &&
        point.y >= box.y &&
        point.y <= box.y + box.height
    );
}

/**
 * The first angle, stepping from `angle` in `direction`, where the ring leaves
 * the box.
 */
function ringExit(box: Box, angle: number, direction: 1 | -1) {
    let current = angle;
    while (isInside(box, ringPoint(current))) current += direction * 0.5;
    return current;
}

const seasonWidth = 280;
const seasonHeight = 210;

const seasons: {
    name: string;
    angle: number;
    icon: LucideIcon;
    /** Text colour. */
    text: string;
    /**
     * Icon colour. Kept apart from the text's fill so outlined icons stay
     * hollow.
     */
    iconColor: string;
    /** Outline colour. */
    stroke: string;
    /** A light tint, for the ring behind the season and its simulation box. */
    tint: string;
    tintFill: string;
}[] = [
    {
        name: "Spring",
        angle: -30,
        icon: Sprout,
        text: "fill-green-700 dark:fill-green-400",
        iconColor: "text-green-700 dark:text-green-400",
        stroke: "stroke-green-700 dark:stroke-green-400",
        tint: "stroke-green-600/15 dark:stroke-green-400/15",
        tintFill: "fill-green-600/15 dark:fill-green-400/15",
    },
    {
        name: "Summer",
        angle: 30,
        icon: Sun,
        text: "fill-yellow-700 dark:fill-yellow-400",
        iconColor: "text-yellow-700 dark:text-yellow-400",
        stroke: "stroke-yellow-600 dark:stroke-yellow-400",
        tint: "stroke-yellow-500/20 dark:stroke-yellow-400/15",
        tintFill: "fill-yellow-500/20 dark:fill-yellow-400/15",
    },
    {
        name: "Autumn",
        angle: 90,
        icon: Leaf,
        text: "fill-orange-700 dark:fill-orange-400",
        iconColor: "text-orange-700 dark:text-orange-400",
        stroke: "stroke-orange-700 dark:stroke-orange-400",
        tint: "stroke-orange-600/15 dark:stroke-orange-400/15",
        tintFill: "fill-orange-600/15 dark:fill-orange-400/15",
    },
    {
        name: "Winter",
        angle: 150,
        icon: Snowflake,
        // A cold, part-desaturated blue: Tailwind's blue reads as too vivid
        // for winter, and slate reads as grey.
        text: "fill-[oklch(46%_0.1_252)] dark:fill-[oklch(74%_0.09_248)]",
        iconColor: "text-[oklch(46%_0.1_252)] dark:text-[oklch(74%_0.09_248)]",
        stroke: "stroke-[oklch(46%_0.1_252)] dark:stroke-[oklch(74%_0.09_248)]",
        tint: "stroke-[oklch(62%_0.08_245)]/25 dark:stroke-[oklch(74%_0.09_248)]/15",
        tintFill:
            "fill-[oklch(62%_0.08_245)]/25 dark:fill-[oklch(74%_0.09_248)]/15",
    },
];

const investment = boxOnRing(-90, 320, 84);
const recap = boxOnRing(210, 270, 84);

/** Every step in order around the loop, for drawing the arrows between them. */
const loop: { angle: number; box: Box }[] = [
    { angle: -90, box: investment },
    ...seasons.map((season) => ({
        angle: season.angle,
        box: boxOnRing(season.angle, seasonWidth, seasonHeight),
    })),
    { angle: 210, box: recap },
];

/** The gap, in degrees, between an arrow and the boxes it joins. */
const arrowGap = { start: 2, end: 3.5 };

const arrows = loop.map((step, index) => {
    const next = loop[(index + 1) % loop.length]!;
    // The last arrow, from the Recap back to Investment, crosses 270 degrees.
    const nextAngle = next.angle > step.angle ? next.angle : next.angle + 360;
    const from = ringExit(step.box, step.angle, 1) + arrowGap.start;
    const to = ringExit(next.box, nextAngle, -1) - arrowGap.end;
    return arcPath(from, to);
});

/** A dark pill with a hand, for the steps where the players decide. */
function DecisionPill({
    x,
    y,
    width,
    height,
    label,
    fontSize,
}: Box & { label?: string; fontSize?: number }) {
    const iconSize = height * 0.55;
    return (
        <g>
            <rect
                x={x}
                y={y}
                width={width}
                height={height}
                rx={height / 2}
                className="fill-primary"
            />
            <Hand
                x={label ? x + height * 0.4 : x + (width - iconSize) / 2}
                y={y + (height - iconSize) / 2}
                size={iconSize}
                strokeWidth={2.25}
                className="text-primary-foreground"
            />
            {label && (
                <text
                    x={x + height * 0.4 + iconSize + 10}
                    y={y + height / 2}
                    dominantBaseline="central"
                    fontSize={fontSize}
                    className="fill-primary-foreground font-semibold"
                >
                    {label}
                </text>
            )}
        </g>
    );
}

/** A dashed box, for the steps the game runs on its own. */
function AutomaticBox({ className, ...box }: Box & { className?: string }) {
    return (
        <rect
            {...box}
            rx={14}
            strokeWidth={2.5}
            strokeDasharray="8 6"
            className={`stroke-muted-foreground ${className ?? ""}`}
        />
    );
}

function Season({ season }: { season: (typeof seasons)[number] }) {
    const box = boxOnRing(season.angle, seasonWidth, seasonHeight);
    const inner = { x: box.x + 14, width: box.width - 28 };
    return (
        <g>
            <rect
                {...box}
                rx={22}
                strokeWidth={4}
                className={`fill-surface-raised ${season.stroke}`}
            />
            <season.icon
                x={box.x + 20}
                y={box.y + 22}
                size={32}
                strokeWidth={2.25}
                className={season.iconColor}
            />
            <text
                x={box.x + 62}
                y={box.y + 40}
                dominantBaseline="central"
                fontSize={32}
                className={`font-semibold ${season.text}`}
            >
                {season.name}
            </text>
            <DecisionPill
                {...inner}
                y={box.y + 68}
                height={54}
                label="Price setting"
                fontSize={26}
            />
            <path
                d={`M ${box.x + box.width / 2 - 10} ${box.y + 130} h 20 l -10 12 z`}
                className="fill-primary"
            />
            <AutomaticBox
                {...inner}
                y={box.y + 150}
                height={46}
                className={season.tintFill}
            />
            <text
                x={box.x + box.width / 2}
                y={box.y + 174}
                textAnchor="middle"
                dominantBaseline="central"
                fontSize={26}
                className="fill-muted-foreground font-main font-medium"
            >
                Market simulation
            </text>
        </g>
    );
}

export function RoundLoopDiagram({ className }: { className?: string }) {
    const arrowId = useId();
    const nextRoundLabel = ringPoint(235, 450);
    return (
        <svg
            viewBox="40 70 920 890"
            role="img"
            aria-label="One Round is one year: an Investment phase, then price setting and a market simulation for spring, summer, autumn and winter, then a Round Recap"
            className={`font-titles ${className ?? ""}`}
        >
            <defs>
                <marker
                    id={arrowId}
                    viewBox="0 0 10 10"
                    refX={6}
                    refY={5}
                    markerWidth={4}
                    markerHeight={4}
                    orient="auto"
                >
                    <path d="M 0 0 L 10 5 L 0 10 z" className="fill-primary" />
                </marker>
            </defs>

            {/* The ring, tinted behind each season */}
            <circle
                cx={center.x}
                cy={center.y}
                r={radius}
                fill="none"
                strokeWidth={ringWidth}
                className="stroke-surface-sunken"
            />
            {seasons.map((season) => (
                <path
                    key={season.name}
                    d={arcPath(season.angle - 30, season.angle + 30)}
                    fill="none"
                    strokeWidth={ringWidth}
                    className={season.tint}
                />
            ))}

            {arrows.map((d) => (
                <path
                    key={d}
                    d={d}
                    fill="none"
                    strokeWidth={5}
                    strokeLinecap="round"
                    markerEnd={`url(#${arrowId})`}
                    className="stroke-primary"
                />
            ))}

            <text
                x={nextRoundLabel.x}
                y={nextRoundLabel.y}
                textAnchor="middle"
                dominantBaseline="central"
                fontSize={28}
                className="fill-foreground font-medium"
            >
                Next Round
            </text>

            <DecisionPill {...investment} label="Investment" fontSize={34} />

            <rect
                {...recap}
                rx={22}
                strokeWidth={3}
                className="fill-surface-raised stroke-border-subtle"
            />
            <text
                x={recap.x + recap.width / 2}
                y={recap.y + recap.height / 2}
                textAnchor="middle"
                dominantBaseline="central"
                fontSize={34}
                className="fill-foreground font-semibold"
            >
                Round Recap
            </text>

            {seasons.map((season) => (
                <Season key={season.name} season={season} />
            ))}

            {/* The middle: what a Round is, and the legend */}
            <text
                x={center.x}
                y={center.y - 70}
                textAnchor="middle"
                dominantBaseline="central"
                fontSize={64}
                className="fill-foreground font-semibold"
            >
                1 Round
            </text>
            <text
                x={center.x}
                y={center.y - 10}
                textAnchor="middle"
                dominantBaseline="central"
                fontSize={40}
                className="fill-foreground font-medium"
            >
                = 1 year
            </text>
            <line
                x1={center.x - 100}
                x2={center.x + 100}
                y1={center.y + 32}
                y2={center.y + 32}
                strokeWidth={2}
                className="stroke-border-subtle"
            />
            <DecisionPill
                x={center.x - 110}
                y={center.y + 60}
                width={70}
                height={40}
            />
            <text
                x={center.x - 22}
                y={center.y + 80}
                dominantBaseline="central"
                fontSize={28}
                className="fill-foreground font-medium"
            >
                You decide
            </text>
            <AutomaticBox
                x={center.x - 110}
                y={center.y + 120}
                width={70}
                height={40}
                className="fill-none"
            />
            <text
                x={center.x - 22}
                y={center.y + 140}
                dominantBaseline="central"
                fontSize={28}
                className="fill-muted-foreground font-medium"
            >
                Automatic
            </text>
        </svg>
    );
}
