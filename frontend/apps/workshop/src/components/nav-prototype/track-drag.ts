/**
 * PROTOTYPE (#1458) — throwaway. Dragging along a track of season stops: the
 * cursor snaps to the nearest landable stop under the pointer. Each stop's
 * element carries `data-stop="round:season"` and, if landable, `data-landable`.
 * The track is focusable and moves the cursor with the arrow keys, Home (first
 * season) and End (now).
 */

import { type KeyboardEvent, type PointerEvent, useRef } from "react";

import type { Nav } from "@/components/nav-prototype/use-nav";
import type { Season } from "@/lib/workshop-timeline";

export function useTrackDrag(nav: Nav) {
    const ref = useRef<HTMLDivElement>(null);
    const dragging = useRef(false);
    const last = useRef<string | null>(null);

    function snap(clientX: number) {
        const track = ref.current;
        if (!track) return;
        let best: { key: string; distance: number } | null = null;
        for (const element of track.querySelectorAll<HTMLElement>(
            "[data-stop][data-landable]",
        )) {
            const box = element.getBoundingClientRect();
            const distance = Math.abs(box.left + box.width / 2 - clientX);
            if (!best || distance < best.distance)
                best = { key: element.dataset.stop!, distance };
        }
        if (!best || best.key === last.current) return;
        last.current = best.key;
        const [round, season] = best.key.split(":");
        nav.go({ round: Number(round), season: season as Season });
    }

    return {
        ref,
        tabIndex: 0,
        role: "slider",
        "aria-label": "Season",
        "aria-valuetext": nav.cursor
            ? `Round ${nav.cursor.round}, ${nav.cursor.season}`
            : undefined,
        "data-nav-track": true,
        onPointerDown: (event: PointerEvent<HTMLDivElement>) => {
            // Round labels and links handle their own clicks.
            if ((event.target as HTMLElement).closest("[data-no-drag]")) return;
            // Nor does a season not reached yet, or the rail around one.
            if (!nearestIsLandable(event.currentTarget, event.clientX)) return;
            dragging.current = true;
            last.current = null;
            event.currentTarget.setPointerCapture(event.pointerId);
            snap(event.clientX);
        },
        onPointerMove: (event: PointerEvent<HTMLDivElement>) => {
            if (dragging.current) snap(event.clientX);
        },
        onPointerUp: () => {
            dragging.current = false;
        },
        onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => {
            if (event.key === "ArrowLeft") nav.stepBy(-1);
            else if (event.key === "ArrowRight") nav.stepBy(1);
            else if (event.key === "Home")
                nav.go({ round: 1, season: "spring" });
            else if (event.key === "End") nav.go(nav.now);
            else return;
            event.preventDefault();
            event.stopPropagation();
        },
    };
}

/** Whether the stop nearest `clientX`, landable or not, is landable. */
function nearestIsLandable(track: HTMLElement, clientX: number) {
    let best: { landable: boolean; distance: number } | null = null;
    for (const element of track.querySelectorAll<HTMLElement>("[data-stop]")) {
        const box = element.getBoundingClientRect();
        const distance = Math.abs(box.left + box.width / 2 - clientX);
        if (!best || distance < best.distance)
            best = { landable: "landable" in element.dataset, distance };
    }
    return best?.landable ?? false;
}

export function stopKey(stop: { round: number; season: Season }) {
    return `${stop.round}:${stop.season}`;
}
