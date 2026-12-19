/**
 * Where a participant types their seat code (ADR-0012). The gate in front of
 * the Run's pages sends anyone in no seat here.
 */

import { createFileRoute } from "@tanstack/react-router";

import { SeatEntry } from "@/components/seat-entry";

export const Route = createFileRoute("/seat/")({
    component: SeatEntry,
    staticData: { title: "Take your seat" },
});
