/**
 * The gate in front of the Run's pages (#995): the visitor enters the Run
 * through `POST /workshop:enter`. A player enters through their seat, and the
 * facilitator through their lobby account (ADR-0012). Anyone the Run does not
 * let in is sent to the seat page, where they type their seat code, or follow
 * its link to the lobby if they are the facilitator. The seat pages and the
 * facilitator pages sit outside this gate: a visitor on a seat page has no seat
 * yet, and the backend refuses the facilitator pages' calls to anyone but the
 * facilitator.
 */

import { Button } from "@energetica/ui/components/button";
import { Spinner } from "@energetica/ui/components/spinner";
import { createFileRoute, Navigate, Outlet } from "@tanstack/react-router";

import { useWorkshopEntry } from "@/hooks/use-workshop";

export const Route = createFileRoute("/_entered")({
    component: EnteredLayout,
    staticData: { title: "" },
});

function EnteredLayout() {
    const { data: entry, isLoading, isError, refetch } = useWorkshopEntry();

    if (isLoading) {
        return (
            <div className="flex min-h-screen items-center justify-center">
                <Spinner />
            </div>
        );
    }
    if (isError) {
        return (
            <div className="flex min-h-screen flex-col items-center justify-center gap-4">
                <p>Could not enter the Workshop.</p>
                <Button variant="outline" onClick={() => void refetch()}>
                    Try again
                </Button>
            </div>
        );
    }
    if (!entry) return <Navigate to="/seat" replace />;
    return <Outlet />;
}
