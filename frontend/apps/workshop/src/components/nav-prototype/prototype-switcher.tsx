/**
 * PROTOTYPE (#1458) — throwaway. The floating bar that cycles the variants via
 * `?variant=`. ← and → cycle too, unless a field or the season track has the
 * focus (the track uses the arrows to move the cursor). Dev builds only.
 */

import { ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect } from "react";

export function PrototypeSwitcher({
    variants,
    current,
    onChange,
    raised = false,
}: {
    variants: { key: string; name: string }[];
    current: string;
    onChange: (key: string) => void;
    /** Sits higher, above a bar docked at the bottom. */
    raised?: boolean;
}) {
    const index = Math.max(
        0,
        variants.findIndex((variant) => variant.key === current),
    );
    const cycle = (delta: number) =>
        onChange(
            variants[(index + delta + variants.length) % variants.length]!.key,
        );

    useEffect(() => {
        function onKey(event: KeyboardEvent) {
            if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
            const target = event.target as HTMLElement;
            if (
                target.closest(
                    "input, textarea, [contenteditable], [data-nav-track]",
                )
            )
                return;
            cycle(event.key === "ArrowLeft" ? -1 : 1);
        }
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    });

    if (import.meta.env.PROD) return null;
    const variant = variants[index]!;
    return (
        <div
            className="fixed left-1/2 z-50 flex -translate-x-1/2 items-center gap-2 rounded-full bg-black px-2 py-1.5 text-sm text-white shadow-2xl ring-2 ring-fuchsia-500"
            style={{ bottom: raised ? 112 : 16 }}
        >
            <button
                type="button"
                onClick={() => cycle(-1)}
                className="rounded-full p-1 hover:bg-white/20"
                aria-label="Previous variant"
            >
                <ChevronLeft className="size-4" />
            </button>
            <span className="min-w-48 text-center font-mono">
                PROTOTYPE {variant.key} — {variant.name}
            </span>
            <button
                type="button"
                onClick={() => cycle(1)}
                className="rounded-full p-1 hover:bg-white/20"
                aria-label="Next variant"
            >
                <ChevronRight className="size-4" />
            </button>
        </div>
    );
}
