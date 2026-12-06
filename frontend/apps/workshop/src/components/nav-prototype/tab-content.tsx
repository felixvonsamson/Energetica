/**
 * PROTOTYPE (#1458) — throwaway. What each tab shows for the cursor's point in
 * time, built from today's pages. Shared by every variant: the variants differ
 * only in how they navigate.
 *
 * Moving the cursor keeps each tab's component mounted where it can (the graphs
 * keep their window, zoom and minimized cards), so the page keeps its scroll
 * for comparing a season across Rounds.
 */

import { EmptyState } from "@energetica/ui/components/empty-state";
import { Money } from "@energetica/ui/components/money";
import { Spinner } from "@energetica/ui/components/spinner";
import {
    TypographyH2,
    TypographyMuted,
} from "@energetica/ui/components/typography";
import { CalendarClock } from "lucide-react";

import { BalanceSheetView } from "@/components/balance-sheet";
import type { Nav } from "@/components/nav-prototype/use-nav";
import { PeriodReview } from "@/components/period-review";
import { RecapForRound } from "@/components/recap-view";
import {
    useWorkshopBalanceSheet,
    useWorkshopEntry,
    useWorkshopFacilities,
    useWorkshopFleet,
    useWorkshopSelection,
    useWorkshopSession,
} from "@/hooks/use-workshop";
import { SEASON_LABELS } from "@/lib/workshop-timeline";
import { Catalog, Fleet } from "@/routes/_entered/_shell/facilities";

export function TabContent({ nav }: { nav: Nav }) {
    const { data: entry } = useWorkshopEntry();
    const cursor = nav.cursor;
    if (!cursor || !cursor.landable) {
        return (
            <EmptyState
                icon={CalendarClock}
                title="Nothing here yet"
                description="The session has not reached this season."
            />
        );
    }
    const { round, season } = cursor;
    const when = `Round ${round} · ${SEASON_LABELS[season]}`;

    if (!nav.tabEnabled(nav.tab)) {
        return (
            <NotYet>
                {nav.tab === "graphs"
                    ? `${when} has not been simulated yet.`
                    : nav.tab === "market-prices"
                      ? `No prices have been set for ${when} yet.`
                      : nav.tab === "report"
                        ? `Round ${round}'s report opens when the Round ends.`
                        : "Nothing to show yet."}
            </NotYet>
        );
    }

    switch (nav.tab) {
        case "graphs":
            // Not keyed: the window, zoom and minimized cards carry over.
            return <PeriodReview round={round} season={season} only="review" />;
        case "market-prices":
            return <PeriodReview round={round} season={season} only="prices" />;
        case "balance-sheet":
            if (entry?.role !== "player")
                return <NotYet>A facilitator has no balance sheet.</NotYet>;
            return <BalanceSheet round={round} season={season} />;
        case "report":
            return <RecapForRound round={round} />;
        case "investments":
            if (entry?.role !== "player")
                return <NotYet>A facilitator has no investments.</NotYet>;
            return <Investments round={round} />;
    }
}

function NotYet({ children }: { children: React.ReactNode }) {
    return (
        <div className="py-16 text-center">
            <TypographyMuted>{children}</TypographyMuted>
        </div>
    );
}

function Loading() {
    return (
        <div className="flex justify-center py-12">
            <Spinner />
        </div>
    );
}

function BalanceSheet({
    round,
    season,
}: {
    round: number;
    season: NonNullable<Nav["cursor"]>["season"];
}) {
    const sheet = useWorkshopBalanceSheet(round);
    const { data: session } = useWorkshopSession();
    const checkpoint = session?.checkpoint;
    const activeRound =
        checkpoint && "round" in checkpoint ? checkpoint.round : null;
    if (!sheet.data) return <Loading />;
    // Opens on the cursor's season if it is settled, else on the Round.
    const settled = sheet.data.seasons.some(
        (s) => s.season === season && s.status === "settled",
    );
    return (
        <BalanceSheetView
            key={`${round}-${season}`}
            sheet={sheet.data}
            activeRound={activeRound}
            openOn={settled ? season : "round"}
        />
    );
}

/**
 * The Round's investments: the live catalog and fleet for the Round the session
 * is in, a record of what was bought for a past Round.
 */
function Investments({ round }: { round: number }) {
    const { data: session } = useWorkshopSession();
    const checkpoint = session?.checkpoint;
    const currentRound =
        checkpoint && "round" in checkpoint ? checkpoint.round : null;
    return round === currentRound ? (
        <LiveInvestments round={round} />
    ) : (
        <PastInvestments round={round} />
    );
}

function LiveInvestments({ round }: { round: number }) {
    const facilities = useWorkshopFacilities();
    const fleet = useWorkshopFleet();
    const selection = useWorkshopSelection();
    if (!facilities.data || !fleet.data || !selection.data) return <Loading />;
    return (
        <div className="space-y-12">
            <section className="space-y-6">
                <TypographyH2>Round {round} catalog</TypographyH2>
                <Catalog
                    facilities={facilities.data}
                    fleet={fleet.data}
                    selection={selection.data}
                />
            </section>
            <section className="space-y-6">
                <TypographyH2>Your fleet</TypographyH2>
                <Fleet facilities={facilities.data} fleet={fleet.data} />
            </section>
        </div>
    );
}

function PastInvestments({ round }: { round: number }) {
    const sheet = useWorkshopBalanceSheet(round);
    const facilities = useWorkshopFacilities();
    const fleet = useWorkshopFleet();
    if (!sheet.data || !facilities.data || !fleet.data) return <Loading />;
    const fleetThen = fleet.data.filter((owned) => owned.built_round <= round);
    return (
        <div className="space-y-12">
            <section className="space-y-4">
                <TypographyH2>Bought in Round {round}</TypographyH2>
                {sheet.data.investments.length === 0 ? (
                    <TypographyMuted>Nothing was bought.</TypographyMuted>
                ) : (
                    <table className="w-full max-w-xl text-sm">
                        <tbody>
                            {sheet.data.investments.map((line) => (
                                <tr
                                    key={line.facility}
                                    className="border-b border-border"
                                >
                                    <td className="py-2">{line.name}</td>
                                    <td className="py-2 text-right">
                                        × {line.count}
                                    </td>
                                    <td className="py-2 text-right">
                                        <Money amount={line.cost} long />
                                    </td>
                                </tr>
                            ))}
                            <tr className="font-semibold">
                                <td className="py-2">Total</td>
                                <td />
                                <td className="py-2 text-right">
                                    <Money
                                        amount={sheet.data.investment_total}
                                        long
                                    />
                                </td>
                            </tr>
                        </tbody>
                    </table>
                )}
            </section>
            <section className="space-y-6">
                <TypographyH2>Your fleet in Round {round}</TypographyH2>
                <Fleet facilities={facilities.data} fleet={fleetThen} />
            </section>
        </div>
    );
}
