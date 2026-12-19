/**
 * PROTOTYPE (#1458, #1575, #1571, #1588) — throwaway. The desk as the
 * Workshop's home screen, screen. Variants A, B, C and E are in the branch's
 * earlier commits. The bar under the desk is the prototype's, not part of the
 * design; the ` key hides it.
 *
 * It renders outside the Workshop shell, since the desk replaces the top bar,
 * the timeline and the side panel.
 */

import { Toaster } from "@energetica/ui/components/sonner";
import { cn } from "@energetica/ui/lib/utils";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";

import {
    type Backdrop,
    Desk,
    PHASE_MS,
} from "@/components/desk-prototype/desk";
import {
    MARKET_CASES,
    type MarketCase,
    MarketSettingsContext,
    TICK_MODES,
    type TickMode,
} from "@/components/desk-prototype/market-prices";
import {
    CARDS_VARIANTS,
    type CardsVariant,
    MOMENTS,
} from "@/components/desk-prototype/model";
import {
    SHEET_VARIANTS,
    type SheetVariant,
} from "@/components/desk-prototype/price-sheet";
import { PricePanelProvider } from "@/contexts/price-panel-context";
import { useWorkshopSocket } from "@/hooks/use-workshop";

interface Search {
    moment?: string;
    backdrop?: string;
    motion?: string;
    variant?: string;
    load?: string;
    loan?: string;
    budget?: string;
    sheet?: string;
    market?: string;
    ticks?: string;
}

const text = (value: unknown) =>
    typeof value === "string" ? value : undefined;

export const Route = createFileRoute("/_entered/desk-prototype")({
    component: DeskPrototype,
    staticData: { title: "Desk prototype" },
    validateSearch: (search: Record<string, unknown>): Search => ({
        moment: text(search.moment),
        backdrop: text(search.backdrop),
        motion: text(search.motion),
        variant: text(search.variant),
        load: text(search.load),
        loan: text(search.loan),
        budget: text(search.budget),
        sheet: text(search.sheet),
        market: text(search.market),
        ticks: text(search.ticks),
    }),
});

const BACKDROPS: Backdrop[] = ["dim", "blur", "none"];
const noPanel = () => {};
const timestamp = () => Date.now();

function DeskPrototype() {
    useWorkshopSocket();
    const search = Route.useSearch();
    const navigate = Route.useNavigate();
    const set = (change: Search) =>
        void navigate({
            search: (before) => ({ ...before, ...change }),
            replace: true,
        });

    const momentIndex = Math.max(
        0,
        MOMENTS.findIndex((m) => m.id === search.moment),
    );
    const variant = (
        search.variant && search.variant in CARDS_VARIANTS
            ? search.variant
            : "A"
    ) as CardsVariant;
    const sheet = (
        search.sheet && search.sheet in SHEET_VARIANTS ? search.sheet : "C"
    ) as SheetVariant;
    const market =
        search.market && search.market in MARKET_CASES
            ? (search.market as MarketCase)
            : null;
    const ticks = (
        search.ticks && search.ticks in TICK_MODES ? search.ticks : "linear"
    ) as TickMode;
    const marketSettings = useMemo(
        () => ({ case: market, ticks }),
        [market, ticks],
    );
    const busy = search.load === "busy";
    const budgetOnTop = search.budget !== "desk";
    // The loan can only be part of a budget that is a paper.
    const loanOnBudget = !budgetOnTop && search.loan === "budget";
    const moment = useMemo(() => {
        const found = MOMENTS[momentIndex]!;
        const gone = budgetOnTop ? "budget" : loanOnBudget ? "loan" : null;
        return gone
            ? { ...found, objects: found.objects.filter((o) => o !== gone) }
            : found;
    }, [momentIndex, loanOnBudget, budgetOnTop]);
    const backdrop = BACKDROPS.find((b) => b === search.backdrop) ?? "dim";
    const systemReduced = useSystemReducedMotion();
    const reduced = systemReduced || search.motion === "reduced";

    const [phaseStart, setPhaseStart] = useState(() => Date.now());
    const [barShown, setBarShown] = useState(true);
    const goTo = (index: number) => {
        setPhaseStart(timestamp());
        set({ moment: MOMENTS[index]!.id });
    };
    // The end of the Investment phase: the hand flips, then joins the fleet.
    const [phaseOver, setPhaseOver] = useState(false);
    const canEnd = moment.id === "r2-invest";
    useEffect(() => {
        if (!canEnd) return;
        const id = setTimeout(
            () => setPhaseOver(true),
            Math.max(0, phaseStart + PHASE_MS - Date.now()),
        );
        return () => clearTimeout(id);
    }, [canEnd, phaseStart]);
    useEffect(() => {
        if (!phaseOver) return;
        const id = setTimeout(() => {
            setPhaseOver(false);
            goTo(MOMENTS.findIndex((m) => m.id === "r2-prices"));
        }, 1600);
        return () => clearTimeout(id);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [phaseOver]);
    useEffect(() => {
        const listen = (event: KeyboardEvent) => {
            if (event.key === "`") setBarShown((shown) => !shown);
        };
        window.addEventListener("keydown", listen);
        return () => window.removeEventListener("keydown", listen);
    }, []);

    return (
        <PricePanelProvider value={noPanel}>
            <MarketSettingsContext.Provider value={marketSettings}>
                <div className="flex h-svh w-full flex-col overflow-hidden">
                    <Desk
                        moment={moment}
                        phaseStart={phaseStart}
                        backdrop={backdrop}
                        reduced={reduced}
                        variant={variant}
                        sheetVariant={sheet}
                        busy={busy}
                        loanOnBudget={loanOnBudget}
                        budgetOnTop={budgetOnTop}
                        phaseOver={phaseOver}
                    />
                    {barShown ? (
                        <div className="flex h-9 shrink-0 items-center gap-4 overflow-x-auto bg-black px-3 text-[13px] whitespace-nowrap text-white">
                            <div className="flex items-center gap-1">
                                {(
                                    Object.keys(
                                        CARDS_VARIANTS,
                                    ) as CardsVariant[]
                                ).map((key) => (
                                    <BarButton
                                        key={key}
                                        on={key === variant}
                                        onClick={() => set({ variant: key })}
                                    >
                                        {key}: {CARDS_VARIANTS[key]}
                                    </BarButton>
                                ))}
                            </div>
                            <div className="flex items-center gap-1">
                                Sheet
                                {(
                                    Object.keys(
                                        SHEET_VARIANTS,
                                    ) as SheetVariant[]
                                ).map((key) => (
                                    <BarButton
                                        key={key}
                                        on={key === sheet}
                                        onClick={() => set({ sheet: key })}
                                    >
                                        {key}: {SHEET_VARIANTS[key]}
                                    </BarButton>
                                ))}
                            </div>
                            <div className="flex items-center gap-1">
                                Market
                                <BarButton
                                    on={market === null}
                                    onClick={() => set({ market: undefined })}
                                >
                                    Follow desk
                                </BarButton>
                                {(
                                    Object.keys(MARKET_CASES) as MarketCase[]
                                ).map((key) => (
                                    <BarButton
                                        key={key}
                                        on={key === market}
                                        onClick={() => set({ market: key })}
                                    >
                                        {MARKET_CASES[key]}
                                    </BarButton>
                                ))}
                                <BarButton
                                    onClick={() => {
                                        const modes = Object.keys(
                                            TICK_MODES,
                                        ) as TickMode[];
                                        set({
                                            ticks: modes[
                                                (modes.indexOf(ticks) + 1) %
                                                    modes.length
                                            ],
                                        });
                                    }}
                                >
                                    Ticks: {TICK_MODES[ticks]}
                                </BarButton>
                            </div>
                            <div className="flex items-center gap-1">
                                {MOMENTS.map((m, i) => (
                                    <BarButton
                                        key={m.id}
                                        on={m.id === moment.id}
                                        onClick={() => goTo(i)}
                                    >
                                        {m.label}
                                    </BarButton>
                                ))}
                            </div>
                            <div className="flex items-center gap-1">
                                {canEnd ? (
                                    <BarButton
                                        onClick={() => setPhaseOver(true)}
                                    >
                                        End the phase
                                    </BarButton>
                                ) : null}
                                <BarButton
                                    on={busy}
                                    onClick={() =>
                                        set({ load: busy ? undefined : "busy" })
                                    }
                                >
                                    Many cards
                                </BarButton>
                                <BarButton
                                    onClick={() =>
                                        set({
                                            budget: budgetOnTop
                                                ? "desk"
                                                : undefined,
                                        })
                                    }
                                >
                                    Budget:{" "}
                                    {budgetOnTop ? "at the top" : "on the desk"}
                                </BarButton>
                                <BarButton
                                    onClick={() =>
                                        set({
                                            loan: loanOnBudget
                                                ? undefined
                                                : "budget",
                                        })
                                    }
                                >
                                    Loan:{" "}
                                    {loanOnBudget ? "on budget" : "letter"}
                                </BarButton>
                                <BarButton
                                    onClick={() =>
                                        setPhaseStart(
                                            timestamp() - PHASE_MS + 32_000,
                                        )
                                    }
                                >
                                    Skip to last 30 s
                                </BarButton>
                                <BarButton
                                    onClick={() =>
                                        set({
                                            backdrop:
                                                BACKDROPS[
                                                    (BACKDROPS.indexOf(
                                                        backdrop,
                                                    ) +
                                                        1) %
                                                        BACKDROPS.length
                                                ],
                                        })
                                    }
                                >
                                    Desk behind: {backdrop}
                                </BarButton>
                                <BarButton
                                    on={reduced}
                                    onClick={() =>
                                        set({
                                            motion:
                                                search.motion === "reduced"
                                                    ? undefined
                                                    : "reduced",
                                        })
                                    }
                                >
                                    Reduced motion
                                </BarButton>
                            </div>
                        </div>
                    ) : null}
                </div>
            </MarketSettingsContext.Provider>
            <Toaster position="top-center" richColors />
        </PricePanelProvider>
    );
}

function BarButton({
    on = false,
    onClick,
    children,
}: {
    on?: boolean;
    onClick: () => void;
    children: React.ReactNode;
}) {
    return (
        <button
            type="button"
            aria-pressed={on}
            // Keeps the keyboard with the desk after a click here.
            onMouseDown={(event) => event.preventDefault()}
            onClick={onClick}
            className={cn(
                "cursor-pointer rounded px-2 py-0.5",
                on ? "bg-white text-black" : "hover:bg-white/20",
            )}
        >
            {children}
        </button>
    );
}

function useSystemReducedMotion() {
    const query = "(prefers-reduced-motion: reduce)";
    const [reduced, setReduced] = useState(() => matchMedia(query).matches);
    useEffect(() => {
        const media = matchMedia(query);
        const listen = () => setReduced(media.matches);
        media.addEventListener("change", listen);
        return () => media.removeEventListener("change", listen);
    }, []);
    return reduced;
}
