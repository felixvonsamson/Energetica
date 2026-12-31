/**
 * PROTOTYPE (#1619), throwaway. The desk's wooden top. `generate_wood.py` draws
 * the SVG file, and its colours come from the theme's sand tokens here.
 */

import type { CSSProperties } from "react";

import Flowing from "@/components/desk-prototype/wood/wood-flowing.svg?react";

const mix = (a: string, share: number, b: string) =>
    `color-mix(in oklab, var(--color-${a}) ${share}%, var(--color-${b}))`;

/**
 * The sand tokens are yellowish, and look olive once dark, so turn them to
 * brown.
 */
const warm = (color: string, degrees: number) =>
    `oklch(from ${color} l c calc(h - ${degrees}))`;

/** Light oak, from the lightest streak to the thin dark lines. */
const COLORS = {
    "--wood-light": warm(mix("bone-150", 66, "bone-300"), 18),
    "--wood-base": warm(mix("bone-150", 22, "bone-300"), 18),
    "--wood-1": warm(mix("bone-300", 93, "bone-600"), 18),
    "--wood-2": warm(mix("bone-300", 76, "bone-600"), 18),
    "--wood-3": warm(mix("bone-300", 36, "bone-600"), 18),
} as CSSProperties;

export function Wood() {
    return (
        <Flowing
            aria-hidden
            // Its own layer, so that moving papers do not redraw the grain.
            className="pointer-events-none absolute inset-0 size-full will-change-transform dark:brightness-[0.42]"
            style={COLORS}
        />
    );
}
