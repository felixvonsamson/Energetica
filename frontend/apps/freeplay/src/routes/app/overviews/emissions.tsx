/** Emissions overview page - CO2 emissions and climate data visualization. */

import { CardContent, PageCard } from "@energetica/ui/components/card";
import { ChartCard } from "@energetica/ui/components/chart-card";
import {
    SegmentedPicker,
    SegmentedPickerOption,
} from "@energetica/ui/components/segmented-picker";
import { useLocalStorage } from "@energetica/ui/hooks/use-local-storage";
import { useToggleSet } from "@energetica/ui/hooks/use-toggle-set";
import { createFileRoute } from "@tanstack/react-router";
import { Cloud, Thermometer, Globe, Leaf } from "lucide-react";
import { useState } from "react";

import { CO2Chart } from "@/components/charts/co2-chart";
import {
    EmissionsChart,
    EmissionsOverviewTable,
} from "@/components/charts/emissions-chart";
import { TemperatureChart } from "@/components/charts/temperature-chart";
import { GameLayout } from "@/components/layout/game-layout";
import { ResolutionPicker } from "@/components/ui/resolution-picker";
import { useResolution } from "@/contexts/resolution-context";
import { useChartData } from "@/hooks/use-charts";
import { useGameTick } from "@/hooks/use-game-tick";

export const Route = createFileRoute("/app/overviews/emissions")({
    component: EmissionsOverviewPage,
    staticData: {
        title: "Emissions Overview",
        routeConfig: {
            requiredRole: "player",
            requiresSettledTile: true,
        },
        infoDialog: {
            contents: <EmissionsOverviewHelp />,
        },
    },
});

function EmissionsOverviewHelp() {
    return (
        <div className="space-y-3">
            <p>
                This page shows climate data and your contribution to greenhouse
                gas emissions.
            </p>
            <ul className="list-none space-y-1 ml-4">
                <li className="flex items-center gap-2">
                    <Globe className="w-4 h-4 shrink-0" />
                    <span>
                        <b>CO₂ in the Atmosphere:</b> Global CO₂ levels affected
                        by all players (concentration or total quantity)
                    </span>
                </li>
                <li className="flex items-center gap-2">
                    <Thermometer className="w-4 h-4 shrink-0" />
                    <span>
                        <b>Global Average Temperature:</b> Temperature changes
                        caused by greenhouse gas emissions
                    </span>
                </li>
                <li className="flex items-center gap-2">
                    <Cloud className="w-4 h-4 shrink-0" />
                    <span>
                        <b>Your Emissions:</b> CO₂ emissions from your
                        facilities (view as rates or cumulative)
                    </span>
                </li>
                <li className="flex items-center gap-2">
                    <Leaf className="w-4 h-4 shrink-0" />
                    <span>
                        Reduce emissions by transitioning to renewable energy
                        sources
                    </span>
                </li>
            </ul>
            <p>
                Use the toggles to switch between absolute/relative views and
                different visualization modes for each chart.
            </p>
        </div>
    );
}

function EmissionsOverviewPage() {
    return (
        <GameLayout>
            <EmissionsOverviewContent />
        </GameLayout>
    );
}

const ABSOLUTE_RELATIVE_OPTIONS = [
    { value: "absolute", label: "Absolute" },
    { value: "relative", label: "Relative" },
] as const;

const CO2_UNIT_OPTIONS = [
    { value: "concentration", label: "Concentration" },
    { value: "quantity", label: "Quantity" },
] as const;

const EMISSIONS_VIEW_OPTIONS = [
    { value: "normal", label: "t" },
    { value: "percent", label: "%" },
] as const;

const EMISSIONS_CUMULATIVE_OPTIONS = [
    { value: "rates", label: "Rates" },
    { value: "cumulative", label: "Cumulative" },
] as const;

function EmissionsOverviewContent() {
    // The series whose table row the player hovers, highlighted on the chart.
    const [highlightedKey, setHighlightedKey] = useState<string | null>(null);
    const { currentTick } = useGameTick();
    const [hiddenSources, toggleSource] = useToggleSet<string>(
        undefined,
        "energetica:chart:emissions:hiddenSources",
    );
    const [co2ViewMode, setCo2ViewMode] = useLocalStorage<
        "absolute" | "relative"
    >("energetica:chart:emissions:co2ViewMode", "absolute");
    const [co2UnitMode, setCo2UnitMode] = useLocalStorage<
        "concentration" | "quantity"
    >("energetica:chart:emissions:co2UnitMode", "concentration");
    const [tempViewMode, setTempViewMode] = useLocalStorage<
        "absolute" | "relative"
    >("energetica:chart:emissions:tempViewMode", "absolute");
    const [emissionsViewMode, setEmissionsViewMode] = useLocalStorage<
        "normal" | "percent"
    >("energetica:chart:emissions:viewMode", "normal");
    const [emissionsCumulativeMode, setEmissionsCumulativeMode] =
        useLocalStorage<"rates" | "cumulative">(
            "energetica:chart:emissions:cumulativeMode",
            "rates",
        );

    const { selectedResolution } = useResolution();

    // Fetch emissions chart data (player-specific)
    const {
        chartData: emissionsData,
        isLoading: isEmissionsLoading,
        isError: isEmissionsError,
    } = useChartData({
        config: {
            chartType: "emissions",
            resolution: selectedResolution.resolution,
        },
        maxDatapoints: selectedResolution.datapoints,
    });

    // Fetch climate data (global CO2)
    const {
        chartData: climateData,
        isLoading: isClimateLoading,
        isError: isClimateError,
    } = useChartData({
        config: {
            chartType: "climate",
            resolution: selectedResolution.resolution,
        },
        maxDatapoints: selectedResolution.datapoints,
    });

    // Fetch temperature data (global)
    const {
        chartData: temperatureData,
        isLoading: isTemperatureLoading,
        isError: isTemperatureError,
    } = useChartData({
        config: {
            chartType: "temperature",
            resolution: selectedResolution.resolution,
        },
        maxDatapoints: selectedResolution.datapoints,
    });

    return (
        <div className="py-4 md:p-8 space-y-6">
            <PageCard>
                <CardContent>
                    <ResolutionPicker currentTick={currentTick} />
                </CardContent>
            </PageCard>

            {/* CO2 in Atmosphere */}
            <ChartCard
                icon={Globe}
                iconClassName="text-fg-brand"
                title="CO₂ in the Atmosphere"
                subtitle="(affected by all players)"
            >
                <CO2Chart
                    chartData={climateData}
                    isLoading={isClimateLoading}
                    isError={isClimateError}
                    viewMode={co2ViewMode}
                    unitMode={co2UnitMode}
                />

                <div className="mt-4 flex flex-wrap gap-4">
                    <SegmentedPicker
                        value={co2ViewMode}
                        onValueChange={(value) =>
                            setCo2ViewMode(value as "absolute" | "relative")
                        }
                    >
                        {ABSOLUTE_RELATIVE_OPTIONS.map((option) => (
                            <SegmentedPickerOption
                                key={option.value}
                                value={option.value}
                            >
                                {option.label}
                            </SegmentedPickerOption>
                        ))}
                    </SegmentedPicker>
                    <SegmentedPicker
                        value={co2UnitMode}
                        onValueChange={(value) =>
                            setCo2UnitMode(
                                value as "concentration" | "quantity",
                            )
                        }
                    >
                        {CO2_UNIT_OPTIONS.map((option) => (
                            <SegmentedPickerOption
                                key={option.value}
                                value={option.value}
                            >
                                {option.label}
                            </SegmentedPickerOption>
                        ))}
                    </SegmentedPicker>
                </div>
                {co2UnitMode === "concentration" && (
                    <div className="mt-2 text-sm text-muted-foreground">
                        ‰ = parts per thousand &emsp; ppm = parts per million
                        &emsp; ppb = parts per billion
                    </div>
                )}
            </ChartCard>

            {/* Global Temperature */}
            <ChartCard
                icon={Thermometer}
                iconClassName="text-fg-brand"
                title="Global Average Temperature"
            >
                <TemperatureChart
                    chartData={temperatureData}
                    isLoading={isTemperatureLoading}
                    isError={isTemperatureError}
                    viewMode={tempViewMode}
                />

                <div className="mt-4">
                    <SegmentedPicker
                        value={tempViewMode}
                        onValueChange={(value) =>
                            setTempViewMode(value as "absolute" | "relative")
                        }
                    >
                        {ABSOLUTE_RELATIVE_OPTIONS.map((option) => (
                            <SegmentedPickerOption
                                key={option.value}
                                value={option.value}
                            >
                                {option.label}
                            </SegmentedPickerOption>
                        ))}
                    </SegmentedPicker>
                </div>
            </ChartCard>

            {/* Personal Emissions */}
            <ChartCard
                icon={Cloud}
                iconClassName="text-fg-brand"
                title="Your Emissions"
            >
                <EmissionsChart
                    chartData={emissionsData}
                    isLoading={isEmissionsLoading}
                    isError={isEmissionsError}
                    hiddenSources={hiddenSources}
                    viewMode={emissionsViewMode}
                    cumulativeMode={emissionsCumulativeMode}
                    highlightedKey={highlightedKey}
                />

                <div className="mt-4 flex flex-wrap gap-4">
                    <SegmentedPicker
                        value={emissionsViewMode}
                        onValueChange={(value) =>
                            setEmissionsViewMode(value as "normal" | "percent")
                        }
                    >
                        {EMISSIONS_VIEW_OPTIONS.map((option) => (
                            <SegmentedPickerOption
                                key={option.value}
                                value={option.value}
                            >
                                {option.label}
                            </SegmentedPickerOption>
                        ))}
                    </SegmentedPicker>
                    <SegmentedPicker
                        value={emissionsCumulativeMode}
                        onValueChange={(value) =>
                            setEmissionsCumulativeMode(
                                value as "rates" | "cumulative",
                            )
                        }
                    >
                        {EMISSIONS_CUMULATIVE_OPTIONS.map((option) => (
                            <SegmentedPickerOption
                                key={option.value}
                                value={option.value}
                            >
                                {option.label}
                            </SegmentedPickerOption>
                        ))}
                    </SegmentedPicker>
                </div>

                <EmissionsOverviewTable
                    chartData={emissionsData}
                    resolution={selectedResolution.resolution}
                    hiddenSources={hiddenSources}
                    onToggleSource={toggleSource}
                    onHoverRow={setHighlightedKey}
                />
            </ChartCard>
        </div>
    );
}
