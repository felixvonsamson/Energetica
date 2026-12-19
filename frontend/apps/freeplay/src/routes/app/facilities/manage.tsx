/** Facility management page - Overview of player assets. */

import {
    formatPower,
    formatEnergy,
    formatMassRate,
} from "@energetica/core/format-utils";
import {
    CardContent,
    CardHeader,
    CardTitle,
    PageCard,
} from "@energetica/ui/components/card";
import { FacilityGauge } from "@energetica/ui/components/facility-gauge";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";

import { FacilityGroupTable } from "@/components/facilities/facility-group-table";
import { GameLayout } from "@/components/layout/game-layout";
import { StatusBadge } from "@/components/power-priorities/status-badge";
import { useHasCapability } from "@/hooks/use-capabilities";
import { useFacilities, useFacilityStatuses } from "@/hooks/use-facilities";

type FacilityCategory = "power" | "storage" | "extraction";

function FacilityManagementHelp() {
    return (
        <div className="space-y-3">
            <p>
                This is your facility management page with an overview of all
                your assets.
            </p>
            <p>
                You will find tables with all the instances of power, storage
                and extraction facilities you own with their respective
                information. You also have the possibility to upgrade (after you
                researched a technology that affects this facility) or dismantle
                each instance.
            </p>
        </div>
    );
}

export const Route = createFileRoute("/app/facilities/manage")({
    component: FacilityManagementPage,
    staticData: {
        title: "Facility Management",
        routeConfig: {
            requiredRole: "player",
            requiresSettledTile: true,
            isUnlocked: () => ({ unlocked: true }),
        },
        infoDialog: {
            contents: <FacilityManagementHelp />,
        },
    },
});

function FacilityManagementPage() {
    return (
        <GameLayout>
            <FacilityManagementContent />
        </GameLayout>
    );
}

function FacilityManagementContent() {
    const [selectedCategory, setSelectedCategory] =
        useState<FacilityCategory>("power");
    const {
        data: facilities,
        isLoading: facilitiesLoading,
        error: facilitiesError,
    } = useFacilities();
    const { data: statusesData } = useFacilityStatuses();
    const hasStorage = useHasCapability("has_storage");
    const hasWarehouse = useHasCapability("has_warehouse");

    // Only show category UI if more than just power facilities are available
    const showCategoryUI = hasStorage || hasWarehouse;

    const isLoading = facilitiesLoading;
    const error = facilitiesError;

    if (isLoading) {
        return (
            <div className="p-4 md:p-8 text-center">
                <p className="text-lg">Loading...</p>
            </div>
        );
    }

    if (error) {
        return (
            <div className="p-4 md:p-8 text-center text-destructive">
                <p className="text-lg">Error loading data</p>
            </div>
        );
    }

    if (!facilities) {
        return null;
    }

    const getCategoryLabel = (category: FacilityCategory): string => {
        const labels: Record<FacilityCategory, string> = {
            power: "Power",
            storage: "Storage",
            extraction: "Extraction",
        };
        return labels[category];
    };

    const renderFacilitySection = () => {
        switch (selectedCategory) {
            case "power":
                return (
                    <section className="mb-8">
                        <PageCard>
                            <CardHeader>
                                <CardTitle className="mb-4">
                                    Power Facilities
                                </CardTitle>
                            </CardHeader>
                            <CardContent className="overflow-x-auto">
                                <FacilityGroupTable
                                    facilities={facilities.power_facilities}
                                    columns={[
                                        {
                                            header: "Status",
                                            className: "text-center",
                                            render: (f) => {
                                                const renewableStatus =
                                                    statusesData?.renewables[
                                                        f.facility
                                                    ];
                                                if (!renewableStatus)
                                                    return null;
                                                return (
                                                    <div className="inline-flex justify-center">
                                                        <StatusBadge
                                                            status={
                                                                renewableStatus
                                                            }
                                                            variant="iconOnly"
                                                        />
                                                    </div>
                                                );
                                            },
                                            renderSummary: (facilities) => {
                                                const facilityType =
                                                    facilities[0]?.facility;
                                                const renewableStatus =
                                                    facilityType
                                                        ? statusesData
                                                              ?.renewables[
                                                              facilityType
                                                          ]
                                                        : undefined;
                                                if (!renewableStatus)
                                                    return null;
                                                return (
                                                    <div className="inline-flex justify-center">
                                                        <StatusBadge
                                                            status={
                                                                renewableStatus
                                                            }
                                                            variant="iconOnly"
                                                        />
                                                    </div>
                                                );
                                            },
                                        },
                                        {
                                            header: "Max Power",
                                            className: "text-right",
                                            sortable: true,
                                            sortKey: "max_power_generation",
                                            render: (f) => (
                                                <span className="font-mono">
                                                    {formatPower(
                                                        f.max_power_generation,
                                                    )}
                                                </span>
                                            ),
                                            renderSummary: (facilities) => (
                                                <span className="font-mono">
                                                    {formatPower(
                                                        facilities.reduce(
                                                            (sum, f) =>
                                                                sum +
                                                                f.max_power_generation,
                                                            0,
                                                        ),
                                                    )}
                                                </span>
                                            ),
                                        },
                                        {
                                            header: "Output",
                                            className:
                                                "text-center min-w-[150px]",
                                            render: (f) => (
                                                <FacilityGauge
                                                    facilityType={f.facility}
                                                    value={f.usage * 100}
                                                />
                                            ),
                                            renderSummary: (facilities) => {
                                                const avgUsage =
                                                    facilities.reduce(
                                                        (sum, f) =>
                                                            sum + f.usage,
                                                        0,
                                                    ) / facilities.length;
                                                const firstFacility =
                                                    facilities[0];
                                                return firstFacility ? (
                                                    <FacilityGauge
                                                        facilityType={
                                                            firstFacility.facility
                                                        }
                                                        value={avgUsage * 100}
                                                    />
                                                ) : null;
                                            },
                                        },
                                    ]}
                                    emptyMessage="No power facilities built yet"
                                />
                            </CardContent>
                        </PageCard>
                    </section>
                );
            case "storage":
                return (
                    <section className="mb-8">
                        <PageCard>
                            <CardHeader>
                                <CardTitle className="mb-4">
                                    Storage Facilities
                                </CardTitle>
                            </CardHeader>
                            <CardContent className="overflow-x-auto">
                                <FacilityGroupTable
                                    facilities={facilities.storage_facilities}
                                    columns={[
                                        {
                                            header: "Capacity",
                                            className: "text-right",
                                            sortable: true,
                                            sortKey: "storage_capacity",
                                            render: (f) => (
                                                <span className="font-mono">
                                                    {formatEnergy(
                                                        f.storage_capacity,
                                                    )}
                                                </span>
                                            ),
                                            renderSummary: (facilities) => (
                                                <span className="font-mono">
                                                    {formatEnergy(
                                                        facilities.reduce(
                                                            (sum, f) =>
                                                                sum +
                                                                f.storage_capacity,
                                                            0,
                                                        ),
                                                    )}
                                                </span>
                                            ),
                                        },
                                        {
                                            header: "State of Charge",
                                            className:
                                                "text-center min-w-[150px]",
                                            render: (f) => (
                                                <FacilityGauge
                                                    facilityType={f.facility}
                                                    value={
                                                        f.state_of_charge * 100
                                                    }
                                                />
                                            ),
                                            renderSummary: (facilities) => {
                                                const avgSOC =
                                                    facilities.reduce(
                                                        (sum, f) =>
                                                            sum +
                                                            f.state_of_charge,
                                                        0,
                                                    ) / facilities.length;
                                                const firstFacility =
                                                    facilities[0];
                                                return firstFacility ? (
                                                    <FacilityGauge
                                                        facilityType={
                                                            firstFacility.facility
                                                        }
                                                        value={avgSOC * 100}
                                                    />
                                                ) : null;
                                            },
                                        },
                                    ]}
                                    emptyMessage="No storage facilities built yet"
                                />
                            </CardContent>
                        </PageCard>
                    </section>
                );
            case "extraction":
                return (
                    <section className="mb-8">
                        <PageCard>
                            <CardHeader>
                                <CardTitle className="mb-4">
                                    Extraction Facilities
                                </CardTitle>
                            </CardHeader>
                            <CardContent className="overflow-x-auto">
                                <FacilityGroupTable
                                    facilities={
                                        facilities.extraction_facilities
                                    }
                                    columns={[
                                        {
                                            header: "Extraction Rate",
                                            className: "text-right",
                                            sortable: true,
                                            sortKey: "extraction_rate",
                                            render: (f) => (
                                                <span className="font-mono">
                                                    {formatMassRate(
                                                        f.extraction_rate,
                                                    )}
                                                </span>
                                            ),
                                            renderSummary: (facilities) => (
                                                <span className="font-mono">
                                                    {formatMassRate(
                                                        facilities.reduce(
                                                            (sum, f) =>
                                                                sum +
                                                                f.extraction_rate,
                                                            0,
                                                        ),
                                                    )}
                                                </span>
                                            ),
                                        },
                                        {
                                            header: "Usage",
                                            className:
                                                "text-center min-w-[150px]",
                                            render: (f) => (
                                                <FacilityGauge
                                                    facilityType={f.facility}
                                                    value={f.usage * 100}
                                                />
                                            ),
                                            renderSummary: (facilities) => {
                                                const avgUsage =
                                                    facilities.reduce(
                                                        (sum, f) =>
                                                            sum + f.usage,
                                                        0,
                                                    ) / facilities.length;
                                                const firstFacility =
                                                    facilities[0];
                                                return firstFacility ? (
                                                    <FacilityGauge
                                                        facilityType={
                                                            firstFacility.facility
                                                        }
                                                        value={avgUsage * 100}
                                                    />
                                                ) : null;
                                            },
                                        },
                                    ]}
                                    emptyMessage="No extraction facilities built yet"
                                />
                            </CardContent>
                        </PageCard>
                    </section>
                );
        }
    };

    return (
        <div className="py-4 md:p-8">
            {/* Category Filter */}
            {showCategoryUI && (
                <div className="mb-6 flex flex-wrap gap-2 justify-center">
                    {(["power", "storage", "extraction"] as const).map(
                        (category) => {
                            // Only show storage if capability is enabled
                            if (category === "storage" && !hasStorage) {
                                return null;
                            }
                            return (
                                <button
                                    key={category}
                                    onClick={() =>
                                        setSelectedCategory(category)
                                    }
                                    className={`px-4 py-2 rounded font-medium transition-colors ${
                                        selectedCategory === category
                                            ? "bg-primary text-primary-foreground"
                                            : "bg-muted hover:bg-tan-green/40 dark:hover:bg-card"
                                    }`}
                                >
                                    {getCategoryLabel(category)}
                                </button>
                            );
                        },
                    )}
                </div>
            )}

            {/* Facility Section */}
            {renderFacilitySection()}
        </div>
    );
}
