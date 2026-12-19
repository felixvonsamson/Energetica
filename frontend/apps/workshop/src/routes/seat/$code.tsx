/**
 * A seat's link, such as the QR code on its slip (ADR-0012): it takes the seat
 * with the code in the link, and shows the code form only if it is refused.
 */

import { createFileRoute } from "@tanstack/react-router";

import { SeatEntry } from "@/components/seat-entry";

export const Route = createFileRoute("/seat/$code")({
    component: SeatLinkPage,
    staticData: { title: "Take your seat" },
});

function SeatLinkPage() {
    const { code } = Route.useParams();
    return <SeatEntry code={code} />;
}
