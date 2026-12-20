/**
 * PROTOTYPE (#1458, #1575, #1571, #1588, #1593) — throwaway. The desk as the
 * Workshop's home screen. The bar under the desk is the prototype's, not part
 * of the design; the ` key hides it.
 *
 * The bar only holds what is still open. Choices already decided are fixed
 * here: brochure and cards variant A (#1573), the ladder price sheet (#1571),
 * the money as a strip by the clock, the loan as its own letter, and a dimmed
 * desk behind open objects (#1575). Earlier variants are in the branch's
 * history.
 *
 * It renders outside the Workshop shell, since the desk replaces the top bar,
 * the timeline and the side panel.
 */

import { Toaster } from "@energetica/ui/components/sonner";
import { cn } from "@energetica/ui/lib/utils";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";

import {
    ACCOUNTS_LAYOUTS,
    type AccountsLayout,
    AccountsSettingsContext,
    BOTTOM_LINES,
    type BottomLine,
    DIVIDER_EDGES,
    type DividerEdge,
    setAccountsLayout,
} from "@/components/desk-prototype/accounts";
import { Desk, PHASE_MS } from "@/components/desk-prototype/desk";
import {
    MARKET_CASES,
    type MarketCase,
    MarketSettingsContext,
    TICK_MODES,
    type TickMode,
} from "@/components/desk-prototype/market-prices";
import { MOMENTS } from "@/components/desk-prototype/model";
import { PricePanelProvider } from "@/contexts/price-panel-context";
import { useWorkshopSocket } from "@/hooks/use-workshop";

interface Search {
    moment?: string;
    market?: string;
    ticks?: string;
    accounts?: string;
    dividers?: string;
    bottom?: string;
}

const text = (value: unknown) =>
    typeof value === "string" ? value : undefined;

export const Route = createFileRoute("/_entered/desk-prototype")({
    component: DeskPrototype,
    staticData: { title: "Desk prototype" },
    validateSearch: (search: Record<string, unknown>): Search => ({
        moment: text(search.moment),
        market: text(search.market),
        ticks: text(search.ticks),
        accounts: text(search.accounts),
        dividers: text(search.dividers),
        bottom: text(search.bottom),
    }),
});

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
    const accounts = (
        search.accounts && search.accounts in ACCOUNTS_LAYOUTS
            ? search.accounts
            : "B"
    ) as AccountsLayout;
    const dividers = (
        search.dividers && search.dividers in DIVIDER_EDGES
            ? search.dividers
            : "right"
    ) as DividerEdge;
    const bottom = (
        search.bottom && search.bottom in BOTTOM_LINES ? search.bottom : "fcf"
    ) as BottomLine;
    const accountsSettings = useMemo(
        () => ({ layout: accounts, edge: dividers, bottomLine: bottom }),
        [accounts, dividers, bottom],
    );
    // The desk sizes the open binder outside React's context.
    setAccountsLayout(accounts);
    // The money is a strip by the clock, so the budget paper is gone.
    const moment = useMemo(() => {
        const found = MOMENTS[momentIndex]!;
        return {
            ...found,
            objects: found.objects.filter((o) => o !== "budget"),
        };
    }, [momentIndex]);
    const reduced = useSystemReducedMotion();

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
                <AccountsSettingsContext.Provider value={accountsSettings}>
                    <div className="flex h-svh w-full flex-col overflow-hidden">
                        <Desk
                            moment={moment}
                            phaseStart={phaseStart}
                            backdrop="dim"
                            reduced={reduced}
                            variant="A"
                            sheetVariant="C"
                            busy={false}
                            loanOnBudget={false}
                            budgetOnTop
                            phaseOver={phaseOver}
                        />
                        {barShown ? (
                            <div className="flex shrink-0 flex-wrap items-center gap-x-5 gap-y-1 bg-black px-3 py-1.5 text-[13px] whitespace-nowrap text-white">
                                <BarGroup label="Desk moment">
                                    {MOMENTS.map((m, i) => (
                                        <BarButton
                                            key={m.id}
                                            on={m.id === moment.id}
                                            onClick={() => goTo(i)}
                                        >
                                            {m.label}
                                        </BarButton>
                                    ))}
                                    {canEnd ? (
                                        <BarButton
                                            onClick={() => setPhaseOver(true)}
                                        >
                                            End the phase
                                        </BarButton>
                                    ) : null}
                                </BarGroup>
                                <BarGroup label="Accounts">
                                    {(
                                        Object.keys(
                                            ACCOUNTS_LAYOUTS,
                                        ) as AccountsLayout[]
                                    ).map((key) => (
                                        <BarButton
                                            key={key}
                                            on={key === accounts}
                                            onClick={() =>
                                                set({ accounts: key })
                                            }
                                        >
                                            {key}: {ACCOUNTS_LAYOUTS[key]}
                                        </BarButton>
                                    ))}
                                </BarGroup>
                                <BarGroup label="Dividers">
                                    {(
                                        Object.keys(
                                            DIVIDER_EDGES,
                                        ) as DividerEdge[]
                                    ).map((key) => (
                                        <BarButton
                                            key={key}
                                            on={key === dividers}
                                            onClick={() =>
                                                set({ dividers: key })
                                            }
                                        >
                                            {DIVIDER_EDGES[key]}
                                        </BarButton>
                                    ))}
                                </BarGroup>
                                <BarGroup label="Bottom line">
                                    {(
                                        Object.keys(
                                            BOTTOM_LINES,
                                        ) as BottomLine[]
                                    ).map((key) => (
                                        <BarButton
                                            key={key}
                                            on={key === bottom}
                                            onClick={() => set({ bottom: key })}
                                        >
                                            {BOTTOM_LINES[key]}
                                        </BarButton>
                                    ))}
                                </BarGroup>
                                <BarGroup label="Market Prices shows">
                                    <BarButton
                                        on={market === null}
                                        onClick={() =>
                                            set({ market: undefined })
                                        }
                                    >
                                        Same as desk
                                    </BarButton>
                                    {(
                                        Object.keys(
                                            MARKET_CASES,
                                        ) as MarketCase[]
                                    ).map((key) => (
                                        <BarButton
                                            key={key}
                                            on={key === market}
                                            onClick={() => set({ market: key })}
                                        >
                                            {MARKET_CASES[key]}
                                        </BarButton>
                                    ))}
                                </BarGroup>
                                <BarGroup label="Tick length by capacity">
                                    {(
                                        Object.keys(TICK_MODES) as TickMode[]
                                    ).map((key) => (
                                        <BarButton
                                            key={key}
                                            on={key === ticks}
                                            onClick={() =>
                                                set({
                                                    ticks:
                                                        key === "linear"
                                                            ? undefined
                                                            : key,
                                                })
                                            }
                                        >
                                            {TICK_MODES[key]}
                                        </BarButton>
                                    ))}
                                </BarGroup>
                            </div>
                        ) : null}
                    </div>
                </AccountsSettingsContext.Provider>
            </MarketSettingsContext.Provider>
            <Toaster position="top-center" richColors />
        </PricePanelProvider>
    );
}

function BarGroup({
    label,
    children,
}: {
    label: string;
    children: React.ReactNode;
}) {
    return (
        <div className="flex items-center gap-1">
            <span className="mr-1 text-white/60">{label}:</span>
            {children}
        </div>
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
