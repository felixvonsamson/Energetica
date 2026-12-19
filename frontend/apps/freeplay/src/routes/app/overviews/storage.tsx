/** Storage overview page - Energy storage visualization. */

import {
    STORAGE_VIEW_OPTIONS,
    StorageChart,
    type StorageView,
} from "@energetica/charts/components/storage-chart";
import { CardContent, PageCard } from "@energetica/ui/components/card";
import { ChartCard } from "@energetica/ui/components/chart-card";
import { Label } from "@energetica/ui/components/label";
import {
    SegmentedPicker,
    SegmentedPickerOption,
} from "@energetica/ui/components/segmented-picker";
import { useLocalStorage } from "@energetica/ui/hooks/use-local-storage";
import { useToggleSet } from "@energetica/ui/hooks/use-toggle-set";
import { createFileRoute } from "@tanstack/react-router";
import { Battery, TrendingUp, BarChart3, Funnel } from "lucide-react";
import { useState } from "react";

import {
    formatAssetLabel,
    useGameTimeAxis,
} from "@/components/charts/echarts-time-series";
import { StorageOverviewTable } from "@/components/charts/storage-overview-table";
import { GameLayout } from "@/components/layout/game-layout";
import { ResolutionPicker } from "@/components/ui/resolution-picker";
import { useResolution } from "@/contexts/resolution-context";
import { useChartData } from "@/hooks/use-charts";
import { useGameTick } from "@/hooks/use-game-tick";

export const Route = createFileRoute("/app/overviews/storage")({
    component: StorageOverviewPage,
    staticData: {
        title: "Storage Overview",
        routeConfig: {
            requiredRole: "player",
            requiresSettledTile: true,
            isUnlocked: (cap) =>
                cap.has_storage
                    ? { unlocked: true }
                    : {
                          unlocked: false,
                          reason: "Build a Storage Facility to unlock",
                      },
        },
        infoDialog: {
            contents: <StorageOverviewHelp />,
        },
    },
});

function StorageOverviewHelp() {
    return (
        <div className="space-y-3">
            <p>
                This page shows the energy stored in your storage facilities
                over time.
            </p>
            <ul className="list-none space-y-1 ml-4">
                <li className="flex items-center gap-2">
                    <Battery className="w-4 h-4 shrink-0" />
                    <span>
                        View stored energy levels for batteries, pumped hydro,
                        and other storage facilities
                    </span>
                </li>
                <li className="flex items-center gap-2">
                    <TrendingUp className="w-4 h-4 shrink-0" />
                    <span>
                        Track charging and discharging patterns to optimize
                        energy management
                    </span>
                </li>
                <li className="flex items-center gap-2">
                    <BarChart3 className="w-4 h-4 shrink-0" />
                    <span>
                        Toggle between normal view (absolute energy) and percent
                        view (% of capacity)
                    </span>
                </li>
                <li className="flex items-center gap-2">
                    <Funnel className="w-4 h-4 shrink-0" />
                    <span>
                        Use the table to toggle individual storage facilities
                        on/off in the chart to focus on specific facilities.
                    </span>
                </li>
            </ul>
        </div>
    );
}

function StorageOverviewPage() {
    return (
        <GameLayout>
            <StorageOverviewContent />
        </GameLayout>
    );
}

function StorageOverviewContent() {
    // The series whose table row the player hovers, highlighted on the chart.
    const [highlightedKey, setHighlightedKey] = useState<string | null>(null);
    const { currentTick } = useGameTick();
    const timeAxis = useGameTimeAxis();
    const [view, setView] = useLocalStorage<StorageView>(
        "energetica:chart:storage:view",
        "soc",
    );
    const [hiddenFacilities, toggleFacility] = useToggleSet<string>(
        undefined,
        "energetica:chart:storage:hiddenFacilities",
    );

    const { selectedResolution } = useResolution();

    // Fetch absolute energy levels for the table (always needed)
    const {
        chartData: storageLevelData,
        isLoading: isLevelLoading,
        isError: isLevelError,
    } = useChartData({
        config: {
            chartType: "storage-level",
            resolution: selectedResolution.resolution,
        },
        maxDatapoints: selectedResolution.datapoints,
    });

    // Fetch the server-computed SOC (0-1 fraction) for the SOC view
    const {
        chartData: storageSocData,
        isLoading: isSocLoading,
        isError: isSocError,
    } = useChartData({
        config: {
            chartType: "storage-soc",
            resolution: selectedResolution.resolution,
        },
        maxDatapoints: selectedResolution.datapoints,
    });

    const chartData = view === "soc" ? storageSocData : storageLevelData;
    const isChartLoading = view === "soc" ? isSocLoading : isLevelLoading;
    const isError = view === "soc" ? isSocError : isLevelError;

    return (
        <div className="py-4 md:p-8 space-y-6">
            <PageCard>
                <CardContent>
                    <div className="space-y-4">
                        <div>
                            <Label className="mb-2">View Mode</Label>
                            <SegmentedPicker
                                value={view}
                                onValueChange={(value) =>
                                    setView(value as StorageView)
                                }
                            >
                                {STORAGE_VIEW_OPTIONS.map((option) => (
                                    <SegmentedPickerOption
                                        key={option.value}
                                        value={option.value}
                                    >
                                        {option.label}
                                    </SegmentedPickerOption>
                                ))}
                            </SegmentedPicker>
                        </div>
                        <ResolutionPicker currentTick={currentTick} />
                    </div>
                </CardContent>
            </PageCard>

            <ChartCard
                icon={Battery}
                iconClassName="text-fg-brand"
                title="Stored Energy"
            >
                <StorageChart
                    chartData={chartData}
                    isLoading={isChartLoading}
                    isError={isError}
                    hiddenFacilities={hiddenFacilities}
                    view={view}
                    formatLabel={formatAssetLabel}
                    timeAxis={timeAxis}
                    highlightedKey={highlightedKey}
                />

                <StorageOverviewTable
                    chartData={storageLevelData}
                    hiddenFacilities={hiddenFacilities}
                    onToggleFacility={toggleFacility}
                    onHoverRow={setHighlightedKey}
                />
            </ChartCard>
        </div>
    );
}
