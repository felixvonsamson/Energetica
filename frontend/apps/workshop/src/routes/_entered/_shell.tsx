/**
 * The Workshop page shell (#995): the layout every Workshop page renders in.
 *
 * The gate in `_entered.tsx` has already entered the Run by the time this
 * renders, so the socket it opens is admitted. The control room renders outside
 * it, and so do the join page and the facilitator pages.
 *
 * A player can open the price-setting panel (#1002) from the top bar on every
 * page. It takes its width from the page beside it instead of covering it, and
 * the page stays mounted, so the player keeps their place.
 *
 * While a Trading period is being simulated, a bar under the timeline shows how
 * far it has got (#1155). The result of a carbon tax vote is announced in a
 * dialog over whatever page is open (#1014).
 *
 * When a phase starts or ends, players are sent to the page they need, and the
 * price panel opens when a price-setting window starts (#1251).
 *
 * Pages share a content column 1400px wide at most, or 1600px for a page marked
 * `wide`.
 */

import { Toaster } from "@energetica/ui/components/sonner";
import { useLocalStorage } from "@energetica/ui/hooks/use-local-storage";
import { cn } from "@energetica/ui/lib/utils";
import { createFileRoute, Outlet, useMatches } from "@tanstack/react-router";
import { useCallback } from "react";

import { VoteResultDialog } from "@/components/carbon-tax-vote";
import { NAV_BAR_SLOT } from "@/components/nav-prototype/use-nav";
import { PricePanel } from "@/components/price-panel";
import { SettlementProgress } from "@/components/settlement-progress";
import { WorkshopTimeline } from "@/components/workshop-timeline";
import { WorkshopTopBar } from "@/components/workshop-top-bar";
import { PricePanelProvider } from "@/contexts/price-panel-context";
import {
    usePhaseRedirects,
    useWorkshopEntry,
    useWorkshopSession,
    useWorkshopSocket,
} from "@/hooks/use-workshop";

export const Route = createFileRoute("/_entered/_shell")({
    component: WorkshopLayout,
    staticData: { title: "Workshop" },
});

function WorkshopLayout() {
    useWorkshopSocket();
    const { data: session } = useWorkshopSession();
    const { data: entry } = useWorkshopEntry();
    const matches = useMatches();
    const wide = matches[matches.length - 1]?.staticData.wide ?? false;
    const onNavPrototype = matches.some((match) =>
        match.routeId.includes("nav-prototype"),
    );
    const [pricePanelOpen, setPricePanelOpen] = useLocalStorage(
        "workshop-price-panel-open",
        false,
    );
    const openPricePanel = useCallback(
        () => setPricePanelOpen(true),
        [setPricePanelOpen],
    );
    usePhaseRedirects(openPricePanel);
    // A facilitator runs the session rather than plays, so has no prices.
    const showPricePanel = pricePanelOpen && entry?.role === "player";

    return (
        <div className="flex h-svh w-full flex-col overflow-hidden bg-background">
            <WorkshopTopBar
                session={session}
                pricePanelOpen={showPricePanel}
                onTogglePricePanel={() => setPricePanelOpen(!pricePanelOpen)}
            />
            {/* PROTOTYPE (#1458): the navigation prototype draws its own. */}
            {session && !onNavPrototype && (
                <WorkshopTimeline
                    checkpoint={session.checkpoint}
                    roundCount={session.round_count}
                    blackouts={session.blackouts}
                />
            )}
            {/* PROTOTYPE (#1569): variant D's bar renders here, above the page. */}
            {onNavPrototype && <div id={NAV_BAR_SLOT} />}
            <SettlementProgress />
            <div className="flex min-h-0 flex-1">
                <main className="@container min-w-0 flex-1 overflow-auto">
                    <div
                        className={cn(
                            "mx-auto p-4 md:p-8",
                            wide ? "max-w-[1600px]" : "max-w-[1400px]",
                        )}
                    >
                        <PricePanelProvider value={openPricePanel}>
                            <Outlet />
                        </PricePanelProvider>
                    </div>
                </main>
                {showPricePanel && (
                    <PricePanel onClose={() => setPricePanelOpen(false)} />
                )}
            </div>
            <VoteResultDialog />
            <Toaster
                position="top-center"
                richColors
                offset="calc(var(--topbar-height) + 0.5rem)"
            />
        </div>
    );
}
