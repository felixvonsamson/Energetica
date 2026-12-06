/**
 * PROTOTYPE (#1458) — throwaway. Sends the visitor to "now" in the navigation
 * prototype, on the tab the phase would open.
 */

import { Spinner } from "@energetica/ui/components/spinner";
import { createFileRoute, Navigate } from "@tanstack/react-router";

import { nowStop, nowTab } from "@/components/nav-prototype/nav-model";
import { useWorkshopSession } from "@/hooks/use-workshop";

export const Route = createFileRoute("/_entered/_shell/nav-prototype/")({
    component: NavPrototypeHome,
    staticData: { title: "Navigation prototype" },
    validateSearch: (search: Record<string, unknown>): { variant?: string } =>
        typeof search.variant === "string" ? { variant: search.variant } : {},
});

function NavPrototypeHome() {
    const { data: session } = useWorkshopSession();
    const search = Route.useSearch();
    if (!session) return <Spinner />;
    const now = nowStop(session.checkpoint, session.round_count);
    return (
        <Navigate
            to="/nav-prototype/$round/$season/$tab"
            params={{
                round: String(now.round),
                season: now.season,
                tab: nowTab(session.checkpoint, false),
            }}
            search={search}
            replace
        />
    );
}
