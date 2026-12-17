/**
 * PROTOTYPE (#1458, #1575) — throwaway. The desk as the Workshop's home screen,
 * in three variants: `?variant=A|B|C`. The bar under the desk is the
 * prototype's, not part of the design; the ` key hides it.
 *
 * It renders outside the Workshop shell, since the desk replaces the top bar,
 * the timeline and the side panel.
 */

import { Toaster } from "@energetica/ui/components/sonner";
import { cn } from "@energetica/ui/lib/utils";
import { createFileRoute } from "@tanstack/react-router";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useState } from "react";

import {
    type Backdrop,
    Desk,
    PHASE_MS,
    type Placement,
} from "@/components/desk-prototype/desk";
import { MOMENTS, VARIANTS } from "@/components/desk-prototype/model";
import { PricePanelProvider } from "@/contexts/price-panel-context";
import { useWorkshopSocket } from "@/hooks/use-workshop";

interface Search {
    variant?: string;
    moment?: string;
    backdrop?: string;
    place?: string;
    motion?: string;
}

const text = (value: unknown) =>
    typeof value === "string" ? value : undefined;

export const Route = createFileRoute("/_entered/desk-prototype")({
    component: DeskPrototype,
    staticData: { title: "Desk prototype" },
    validateSearch: (search: Record<string, unknown>): Search => ({
        variant: text(search.variant),
        moment: text(search.moment),
        backdrop: text(search.backdrop),
        place: text(search.place),
        motion: text(search.motion),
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

    const variant =
        VARIANTS.find((v) => v.key === search.variant) ?? VARIANTS[0]!;
    const momentIndex = Math.max(
        0,
        MOMENTS.findIndex((m) => m.id === search.moment),
    );
    const moment = MOMENTS[momentIndex]!;
    const backdrop = BACKDROPS.find((b) => b === search.backdrop) ?? "dim";
    const placement: Placement = search.place === "side" ? "side" : "gap";
    const systemReduced = useSystemReducedMotion();
    const reduced = systemReduced || search.motion === "reduced";

    const [phaseStart, setPhaseStart] = useState(() => Date.now());
    const [barShown, setBarShown] = useState(true);
    const goTo = (index: number) => {
        setPhaseStart(timestamp());
        set({ moment: MOMENTS[index]!.id });
    };
    const stepVariant = (delta: number) => {
        const at = VARIANTS.indexOf(variant);
        set({
            variant:
                VARIANTS[(at + delta + VARIANTS.length) % VARIANTS.length]!.key,
        });
    };

    useEffect(() => {
        const listen = (event: KeyboardEvent) => {
            if (event.key === "`") setBarShown((shown) => !shown);
        };
        window.addEventListener("keydown", listen);
        return () => window.removeEventListener("keydown", listen);
    }, []);

    return (
        <PricePanelProvider value={noPanel}>
            <div className="flex h-svh w-full flex-col overflow-hidden">
                <Desk
                    variant={variant.key}
                    moment={moment}
                    phaseStart={phaseStart}
                    backdrop={backdrop}
                    placement={placement}
                    reduced={reduced}
                />
                {barShown ? (
                    <div className="flex h-9 shrink-0 items-center gap-4 overflow-x-auto bg-black px-3 text-[13px] whitespace-nowrap text-white">
                        <div className="flex items-center gap-1">
                            <BarButton
                                label="Previous variant"
                                onClick={() => stepVariant(-1)}
                            >
                                <ChevronLeft className="size-4" />
                            </BarButton>
                            <b className="min-w-32 text-center">
                                {variant.key}: {variant.name}
                            </b>
                            <BarButton
                                label="Next variant"
                                onClick={() => stepVariant(1)}
                            >
                                <ChevronRight className="size-4" />
                            </BarButton>
                        </div>
                        <div className="flex items-center gap-1">
                            {MOMENTS.map((m, i) => (
                                <BarButton
                                    key={m.id}
                                    on={m === moment}
                                    onClick={() => goTo(i)}
                                >
                                    {m.label}
                                </BarButton>
                            ))}
                        </div>
                        <div className="flex items-center gap-1">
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
                                                (BACKDROPS.indexOf(backdrop) +
                                                    1) %
                                                    BACKDROPS.length
                                            ],
                                    })
                                }
                            >
                                Desk behind: {backdrop}
                            </BarButton>
                            <BarButton
                                onClick={() =>
                                    set({
                                        place:
                                            placement === "gap"
                                                ? "side"
                                                : undefined,
                                    })
                                }
                            >
                                Opens:{" "}
                                {placement === "gap"
                                    ? "centre, then the gap"
                                    : "on its own side"}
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
            <Toaster position="top-center" richColors />
        </PricePanelProvider>
    );
}

function BarButton({
    label,
    on = false,
    onClick,
    children,
}: {
    label?: string;
    on?: boolean;
    onClick: () => void;
    children: React.ReactNode;
}) {
    return (
        <button
            type="button"
            aria-label={label}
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
