import { cn } from "@energetica/ui/lib/utils";

/**
 * What a call-to-action link is for, which decides its colours:
 *
 * - `primary`: the main action, such as Play. The button green.
 * - `secondary`: another route, such as "Run a workshop". Card-coloured with a
 *   border.
 * - `on-brand`: an action inside a `bg-surface-brand` panel. White with green
 *   text, so it stands out from the green.
 */
export type CallToActionIntent = "primary" | "secondary" | "on-brand";

/** `sm` fits the header. `lg` is for the page body. */
export type CallToActionSize = "sm" | "lg";

/*
 * Every intent has a 1px border, transparent where the fill is enough. That
 * keeps buttons of different intents the same height when they sit side by
 * side.
 */
const base =
    "inline-flex items-center justify-center gap-1 rounded-4xl border font-semibold shadow-md transition-all hover:shadow-lg active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fg-brand";

const intents: Record<CallToActionIntent, string> = {
    primary:
        "border-transparent bg-primary text-primary-foreground hover:bg-primary/90",
    secondary: "border-border bg-card text-card-foreground hover:bg-muted",
    "on-brand":
        "border-transparent bg-fg-on-brand text-surface-brand hover:bg-fg-on-brand/90",
};

const sizes: Record<CallToActionSize, string> = {
    sm: "px-6 py-2 text-sm",
    lg: "px-10 py-4 text-lg",
};

/**
 * The classes for a landing-page call to action. The landing pages style their
 * links as large pill-shaped buttons, so they share this one definition rather
 * than each writing its own. `className` adds layout, such as `md:col-span-2`.
 */
export function callToActionClass({
    intent = "primary",
    size = "lg",
    className,
}: {
    intent?: CallToActionIntent;
    size?: CallToActionSize;
    className?: string;
} = {}): string {
    return cn(base, intents[intent], sizes[size], className);
}
