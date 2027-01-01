/**
 * PROTOTYPE (#1458, #1601) — throwaway. The tablet. It has a home screen and a
 * taskbar with the logo, a search box and three apps: Charts, Market Prices and
 * the Finance sheet. An app opens out of its icon on the taskbar, and a click
 * on the icon of the app in view puts it away again.
 *
 * Each app has a look of its own: Charts is a light analytics page, Market
 * Prices a trading screen in Energetica's own colours, and the Finance sheet a
 * desktop spreadsheet. The colours of the first two are set in `APP_STYLES`.
 *
 * The tablet lies on its side or stands upright, whichever suits the room it
 * has (`tabletSize` in desk.tsx). Two opposite sides of its border are wide:
 * one has the power button, the other the camera and the window buttons.
 */

import { workshopFacilityColor } from "@energetica/facility-cards/lib/workshop-facilities";
import Logo from "@energetica/ui/assets/simplified_logo.svg?react";
import { cn } from "@energetica/ui/lib/utils";
import { Search, Wifi } from "lucide-react";
import {
    type KeyboardEvent,
    type ReactNode,
    useEffect,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
} from "react";

import { FinanceSheet } from "@/components/desk-prototype/finance-sheet";
import { MarketPrices } from "@/components/desk-prototype/market-prices";
import type { FacilityId, Game } from "@/components/desk-prototype/objects";
import {
    APP_NAMES,
    type Result,
    search,
    searchIndex,
} from "@/components/desk-prototype/tablet-search";
import { TabContent } from "@/components/nav-prototype/tab-content";
import type { Nav } from "@/components/nav-prototype/use-nav";
import { SliderRow } from "@/components/nav-prototype/variant-d";
import { PeriodReview } from "@/components/period-review";

/* ---------------------------------------------------------------- the state */

/** Something in an app that the search can open. */
export type TabletTarget =
    | {
          app: "charts";
          card: string;
          view?: "generation" | "consumption";
          grouping?: "type" | "player";
      }
    | { app: "prices"; facility: FacilityId | null }
    | { app: "sheet"; round: number; row?: string };
export type AppId = TabletTarget["app"];

export interface TabletState {
    /** The app in view, or null for the home screen. */
    app: AppId | null;
    /** Every app opened so far. They keep their place while out of view. */
    running: readonly AppId[];
    /** The last search result opened. */
    target: TabletTarget | null;
    /** How many were opened, to tell the same one twice from once. */
    searches: number;
}
export const TABLET_START: TabletState = {
    app: null,
    running: [],
    target: null,
    searches: 0,
};

const APPS: readonly AppId[] = ["charts", "prices", "sheet"];

export const TABLET_OPEN = "rounded-[26px] bg-[#20242a]";

const SYSTEM_FONT = "font-[system-ui,'Segoe_UI',sans-serif]";
const OPEN_MS = 300;

/** The colours and fonts of Charts and Market Prices. */
const APP_STYLES = `
[data-app=charts] {
    --background: #f4f6fb; --foreground: #1d2740;
    --card: #ffffff; --card-foreground: #1d2740;
    --surface-page: #f4f6fb; --surface-card: #ffffff; --surface-raised: #ffffff;
    --surface-overlay: #ffffff; --surface-sunken: #eef1f8;
    --muted: #eef1f8; --muted-foreground: #5c6882;
    --secondary: #e4eafb; --secondary-foreground: #1d2740;
    --primary: #3457d5; --primary-foreground: #ffffff;
    --brand: #3457d5; --brand-secondary: #6f8bea; --brand-fg: #ffffff;
    --border: #dde2ee; --border-subtle: #c3cbdd; --border-brand: #dde2ee;
    --border-highlight: #3457d5;
    --fg-base: #1d2740; --fg-muted: #5c6882; --fg-subtle: #7a859c;
}
[data-app=charts] .bg-pine-200 { background-color: #d5dffb; }
[data-app=prices] {
    --foreground: var(--color-pine-900); --popover-foreground: var(--color-pine-900);
    --muted-foreground: var(--color-pine-700);
    --up: #08752f; --down: #c01616; --success: #08752f;
    background-color: var(--background); color: var(--foreground);
    font-family: var(--font-main, "Baloo 2"), system-ui, sans-serif;
}
[data-app=charts], [data-app=charts] .font-titles, [data-app=charts] :is(h1, h2, h3) {
    font-family: system-ui, "Segoe UI", sans-serif;
}`;

/* ------------------------------------------------------------- on the desk */

export function TabletFace({ game }: { game: Game }) {
    const { app } = game.tablet;
    return (
        <div className="relative size-full rounded-[14px] bg-[#20242a] px-[19px] py-[6px]">
            <Logo className="absolute top-1/2 left-[4px] size-[11px] -translate-y-1/2 rotate-90 fill-[#9aa1a9]" />
            <span className="absolute top-1/2 right-[7px] size-[5px] -translate-y-1/2 rounded-full bg-[#0a0c0f]" />
            <div className="relative flex size-full flex-col overflow-hidden rounded-[6px]">
                <Wallpaper />
                {game.moment.id === "before" ? null : (
                    <>
                        <div className="relative min-h-0 flex-1">
                            {app ? <Sketch app={app} /> : null}
                        </div>
                        <div className="relative flex h-6 shrink-0 items-center justify-center gap-1.5 bg-[#f2f6f1]/90">
                            <Logo className="size-4" />
                            <span className="h-3 w-14 rounded-full bg-[#d5ddd4]" />
                            {APPS.map((id) => (
                                <AppIcon key={id} app={id} size={15} />
                            ))}
                        </div>
                    </>
                )}
            </div>
        </div>
    );
}

/** The tiles on the small Market Prices: a facility's colour and name. */
const SKETCH_TILES = [
    { colour: "#49a078", up: true, title: 44 },
    { colour: "#abc4ff", up: true, title: 32 },
    { colour: "#000000", up: false, title: 36 },
    { colour: "#5c4d7d", up: false, title: 42 },
    { colour: "#0077b6", up: true, title: 46 },
    { colour: "#bfd200", up: false, title: 38 },
];

/** An app at a glance, too small to read. */
function Sketch({ app }: { app: AppId }) {
    if (app === "charts")
        return (
            <div className="flex size-full flex-col gap-1.5 bg-[#f4f6fb] p-2">
                {/* The timeline, on the last of four seasons played. */}
                <div className="relative flex h-6 shrink-0 items-center justify-between rounded bg-white px-3">
                    <span className="absolute inset-x-3 h-0.5 bg-[#c3cbdd]" />
                    <span className="absolute left-3 h-0.5 w-[39%] bg-[#3457d5]" />
                    {Array.from({ length: 8 }, (_, i) => (
                        <span
                            key={i}
                            className={cn(
                                "relative size-3 rounded-full border-2 bg-white",
                                i < 4 ? "border-[#3457d5]" : "border-[#c3cbdd]",
                                i === 3 && "bg-[#3457d5]",
                            )}
                        />
                    ))}
                </div>
                <div className="flex min-h-0 flex-1 flex-col gap-1.5 rounded bg-white p-2">
                    <span className="h-1 w-16 shrink-0 rounded-full bg-[#1d2740]" />
                    <svg
                        viewBox="0 0 300 120"
                        preserveAspectRatio="none"
                        className="min-h-0 w-full flex-1"
                    >
                        <path
                            d="M0 20H300M0 50H300M0 80H300"
                            stroke="#dde2ee"
                            strokeWidth="1.5"
                        />
                        <path
                            d="M0 70 C40 20 70 30 100 50 S160 90 200 45 S270 20 300 40 V120 H0Z"
                            fill="#a9bcf5"
                        />
                        <path
                            d="M0 95 C50 75 90 80 140 90 S230 65 300 80 V120 H0Z"
                            fill="#3457d5"
                        />
                    </svg>
                </div>
            </div>
        );
    if (app === "prices")
        return (
            <div className="flex size-full flex-col gap-2 bg-pine-200 p-2">
                <span className="h-1.5 w-20 shrink-0 rounded-full bg-pine-900" />
                <div className="grid min-h-0 flex-1 grid-cols-3 grid-rows-2 gap-1.5">
                    {SKETCH_TILES.map(({ colour, up, title }) => (
                        <span
                            key={colour}
                            className="flex gap-2 rounded-[4px] bg-bone-100 p-1.5"
                        >
                            <span className="w-1 shrink-0 rounded-full bg-bone-300" />
                            <span className="flex min-w-0 flex-1 flex-col">
                                <span className="flex items-center gap-1">
                                    <span
                                        className="size-2 shrink-0 rounded-[2px]"
                                        style={{ background: colour }}
                                    />
                                    <span
                                        className="h-1 rounded-full bg-pine-900"
                                        style={{ width: title }}
                                    />
                                </span>
                                <span className="my-auto flex flex-col gap-1.5">
                                    {[20, 26, 32].map((label, i) => (
                                        <span
                                            key={label}
                                            className="flex justify-between"
                                        >
                                            <span
                                                className="h-[3px] rounded-full bg-pine-700/45"
                                                style={{ width: label }}
                                            />
                                            <span
                                                className={cn(
                                                    "h-[3px] w-3 rounded-full",
                                                    i === 0
                                                        ? "bg-pine-900"
                                                        : up
                                                          ? "bg-[#08752f]"
                                                          : "bg-[#c01616]",
                                                )}
                                            />
                                        </span>
                                    ))}
                                </span>
                            </span>
                        </span>
                    ))}
                </div>
            </div>
        );
    return (
        <div className="flex size-full flex-col bg-white">
            <span className="h-4 bg-[#1e7145]" />
            <span className="h-3 bg-[#f3f3f3]" />
            <span className="flex-1 bg-[linear-gradient(#d4d4d4_1px,transparent_1px),linear-gradient(90deg,#d4d4d4_1px,transparent_1px)] [background-size:44px_12px]" />
        </div>
    );
}

/** Rolling hills under a morning sky. */
function Wallpaper() {
    return (
        <svg
            aria-hidden
            viewBox="0 0 1000 640"
            preserveAspectRatio="xMidYMax slice"
            className="absolute inset-0 size-full"
        >
            <defs>
                <linearGradient id="tablet-sky" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0" stopColor="#8fc3cf" />
                    <stop offset="0.65" stopColor="#f3ead0" />
                </linearGradient>
            </defs>
            <rect width="1000" height="640" fill="url(#tablet-sky)" />
            <circle cx="720" cy="300" r="62" fill="#fff6d8" />
            <path
                d="M0 400 C150 330 280 350 420 390 S720 330 1000 380 V640 H0Z"
                fill="#a9c79a"
            />
            <path
                d="M0 470 C200 400 340 440 520 470 S820 410 1000 450 V640 H0Z"
                fill="#6f9f74"
            />
            <path
                d="M0 560 C180 490 420 540 600 540 S880 500 1000 530 V640 H0Z"
                fill="#2f6a47"
            />
        </svg>
    );
}

/* --------------------------------------------------------------- the icons */

function AppIcon({ app, size }: { app: AppId; size: number }) {
    return (
        <svg
            aria-hidden
            viewBox="0 0 32 32"
            width={size}
            height={size}
            className="shrink-0"
        >
            {app === "charts" ? (
                <>
                    <rect width="32" height="32" rx="7" fill="#3457d5" />
                    <path
                        d="M5 25V18c4-6 7-6 11-2s7 3 11-4v13Z"
                        fill="#a9bcf5"
                    />
                    <path
                        d="M5 18c4-6 7-6 11-2s7 3 11-4"
                        fill="none"
                        stroke="#fff"
                        strokeWidth="2.6"
                        strokeLinecap="round"
                    />
                </>
            ) : app === "prices" ? (
                <>
                    <rect width="32" height="32" rx="7" fill="#285430" />
                    <path
                        d="M9 6v20M16 5v18M23 9v18"
                        stroke="#e8dcc0"
                        strokeWidth="1.6"
                    />
                    <rect x="6.5" y="12" width="5" height="9" fill="#a9d77f" />
                    <rect x="13.5" y="9" width="5" height="8" fill="#a9d77f" />
                    <rect x="20.5" y="14" width="5" height="8" fill="#f08a7a" />
                </>
            ) : (
                <>
                    <rect width="32" height="32" rx="7" fill="#1e7145" />
                    <rect
                        x="6"
                        y="7"
                        width="20"
                        height="18"
                        rx="1.5"
                        fill="#fff"
                    />
                    <rect x="6" y="7" width="20" height="5" fill="#a5d3b6" />
                    <path
                        d="M6 12h20M6 16.3h20M6 20.6h20M13 7v18M19.5 7v18"
                        stroke="#1e7145"
                        strokeWidth="1.4"
                    />
                </>
            )}
        </svg>
    );
}

/* -------------------------------------------------------------- picked up */

/** The open tablet: the screen, and what is in the border around it. */
export function TabletContents({ game }: { game: Game }) {
    const { portrait } = game;
    const [on, setOn] = useState(true);
    return (
        <div
            className={cn(
                "relative size-full",
                portrait ? "px-3 py-[52px]" : "px-[52px] py-3",
            )}
        >
            <button
                type="button"
                aria-label={on ? "Turn the screen off" : "Turn the screen on"}
                title={on ? "Turn the screen off" : "Turn the screen on"}
                onClick={() => setOn(!on)}
                className={cn(
                    "pointer-events-auto absolute flex size-9 cursor-pointer items-center justify-center rounded-full border border-white/15 bg-[#2b3037] outline-none hover:bg-[#3a414a] focus-visible:ring-2 focus-visible:ring-[#f7f4ea]",
                    portrait
                        ? "bottom-2 left-1/2 -translate-x-1/2"
                        : "top-1/2 left-2 -translate-y-1/2",
                )}
            >
                {/* Straight when the tablet is upright, so it lies on its side
                    with the tablet. */}
                <Logo
                    className={cn(
                        "size-6 fill-[#9aa1a9]",
                        !portrait && "rotate-90",
                    )}
                />
            </button>
            <span
                aria-hidden
                className={cn(
                    "absolute size-3.5 rounded-full border border-white/10 bg-[radial-gradient(circle_at_35%_35%,#4a6a8c_0_12%,#0a0c0f_45%)]",
                    portrait
                        ? "top-[19px] left-1/2 -translate-x-1/2"
                        : "top-1/2 right-[19px] -translate-y-1/2",
                )}
            />
            <div className="pointer-events-auto relative size-full overflow-clip rounded-[12px]">
                <div inert={!on} className="size-full">
                    <Screen game={game} />
                </div>
                {on ? null : (
                    <button
                        type="button"
                        aria-label="Turn the screen on"
                        onClick={() => setOn(true)}
                        className="absolute inset-0 z-40 cursor-pointer bg-[#0a0c0f] outline-none focus-visible:ring-2 focus-visible:ring-[#f7f4ea] focus-visible:ring-inset"
                    />
                )}
            </div>
        </div>
    );
}

function Screen({ game }: { game: Game }) {
    const { tablet } = game;
    // Apps that were open when the tablet was picked up are just there. Only
    // one opened after that grows out of its icon.
    const [atPickUp] = useState(tablet.running);
    const icons = useRef<Partial<Record<AppId, HTMLButtonElement | null>>>({});
    const screen = useRef<HTMLDivElement>(null);

    if (game.moment.id === "before")
        return (
            <div className="h-full overflow-hidden rounded-[12px] bg-background text-foreground">
                <Lobby />
            </div>
        );
    return (
        <div
            className={cn(
                "@container relative flex h-full flex-col overflow-clip rounded-[12px] text-[#1c2a22]",
                SYSTEM_FONT,
            )}
        >
            <style>{APP_STYLES}</style>
            <Wallpaper />
            <div ref={screen} className="relative min-h-0 flex-1 overflow-clip">
                <Home game={game} />
                {tablet.running.map((app) => (
                    <AppWindow
                        key={app}
                        name={APP_NAMES[app]}
                        shown={tablet.app === app}
                        toHome={tablet.app === null}
                        grows={!atPickUp.includes(app)}
                        reduced={game.reduced}
                        // Where its icon is, across the screen from 0 to 1.
                        iconAt={() => {
                            const icon =
                                icons.current[app]?.getBoundingClientRect();
                            const box = screen.current?.getBoundingClientRect();
                            return icon && box
                                ? (icon.left + icon.width / 2 - box.left) /
                                      box.width
                                : 0.5;
                        }}
                    >
                        <App app={app} game={game} />
                    </AppWindow>
                ))}
            </div>
            <Taskbar
                game={game}
                iconRef={(app, element) => {
                    icons.current[app] = element;
                }}
            />
        </div>
    );
}

/** The home screen: the three apps, large and with their names. */
function Home({ game }: { game: Game }) {
    return (
        <div
            inert={game.tablet.app !== null}
            className="absolute inset-0 flex items-center justify-center gap-4 pb-10"
        >
            {APPS.map((app) => (
                <button
                    key={app}
                    type="button"
                    onClick={() => game.openApp(app)}
                    className="flex w-32 cursor-pointer flex-col items-center gap-2.5 rounded-xl p-3 outline-none hover:bg-white/35 focus-visible:ring-2 focus-visible:ring-[#1c2a22]"
                >
                    <span className="drop-shadow-md">
                        <AppIcon app={app} size={68} />
                    </span>
                    <span className="rounded-full bg-white/75 px-2.5 py-0.5 text-[14px] font-semibold whitespace-nowrap">
                        {APP_NAMES[app]}
                    </span>
                </button>
            ))}
        </div>
    );
}

/**
 * An app's window. It grows out of its icon on the taskbar and shrinks back
 * into it. When another app opens on top, it waits underneath until covered.
 */
function AppWindow({
    name,
    shown,
    toHome,
    grows,
    reduced,
    iconAt,
    children,
}: {
    name: string;
    shown: boolean;
    /** The home screen is what replaces it, so it has to be seen leaving. */
    toHome: boolean;
    grows: boolean;
    reduced: boolean;
    iconAt: () => number;
    children: ReactNode;
}) {
    const frame = useRef<HTMLElement>(null);
    const started = useRef(false);
    useLayoutEffect(() => {
        const element = frame.current;
        if (!element) return;
        const first = !started.current;
        started.current = true;
        if (first && (!shown || !grows)) {
            element.style.visibility = shown ? "visible" : "hidden";
            return;
        }
        // Take over from an animation still under way, from where it is.
        const style = getComputedStyle(element);
        const now = { transform: style.transform, opacity: style.opacity };
        const under = element.getAnimations().length > 0;
        element.getAnimations().forEach((animation) => animation.cancel());
        const hidden = element.style.visibility === "hidden" || first;
        element.style.transformOrigin = `${iconAt() * 100}% calc(100% + 22px)`;
        const small = reduced
            ? { transform: "none", opacity: 0 }
            : { transform: "scale(0.06)", opacity: 0 };
        const full = { transform: "none", opacity: 1 };
        element.style.visibility = "visible";
        const options = {
            duration: reduced ? 120 : OPEN_MS,
            easing: shown
                ? "cubic-bezier(0.15, 0.9, 0.25, 1)"
                : "cubic-bezier(0.5, 0, 0.8, 0.4)",
        };
        if (shown) {
            element.animate([under && !hidden ? now : small, full], options);
            return;
        }
        const leaving = element.animate(
            [under ? now : full, toHome ? small : under ? now : full],
            { ...options, fill: "forwards" },
        );
        leaving.onfinish = () => {
            element.style.visibility = "hidden";
            leaving.cancel();
        };
        // Only a change of app starts an animation.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [shown]);
    return (
        <section
            ref={frame}
            aria-label={name}
            inert={!shown}
            className={cn(
                "absolute inset-0 overflow-clip shadow-[0_0_24px_rgba(0,0,0,0.35)]",
                shown ? "z-20" : "z-10",
            )}
        >
            {children}
        </section>
    );
}

function App({ app, game }: { app: AppId; game: Game }) {
    const { target, searches } = game.tablet;
    // Nothing is sold before the first spring.
    const early = game.moment.id === "r1-invest";
    switch (app) {
        case "charts":
            return (
                <div
                    data-app="charts"
                    className="flex h-full flex-col bg-background text-foreground"
                >
                    {early ? (
                        <Nothing>
                            Your first charts appear here once spring is over.
                        </Nothing>
                    ) : game.nav ? (
                        <Charts
                            nav={game.nav}
                            target={target?.app === "charts" ? target : null}
                            searches={searches}
                        />
                    ) : null}
                </div>
            );
        case "prices":
            return (
                <div data-app="prices" className="h-full">
                    {early ? (
                        <Nothing>
                            Every player&apos;s prices appear here once price
                            setting starts.
                        </Nothing>
                    ) : (
                        <MarketPrices
                            game={game}
                            target={
                                target?.app === "prices"
                                    ? target.facility
                                    : undefined
                            }
                            targetKey={searches}
                        />
                    )}
                </div>
            );
        case "sheet":
            return (
                <FinanceSheet
                    moment={game.moment.id}
                    target={target?.app === "sheet" ? target : null}
                    targetKey={searches}
                />
            );
    }
}

const Nothing = ({ children }: { children: ReactNode }) => (
    <p className="flex h-full items-center justify-center px-10 text-center text-[16px]">
        {children}
    </p>
);

const REVIEW_KEYS = "energetica:workshop:review";

function Charts({
    nav,
    target,
    searches,
}: {
    nav: Nav;
    target: Extract<TabletTarget, { app: "charts" }> | null;
    searches: number;
}) {
    // Only a search for a chart starts the page again.
    const [opened, setOpened] = useState({ target, key: searches });
    if (target && target !== opened.target)
        setOpened({ target, key: searches });
    const { cursor } = nav;
    return (
        <>
            <div className="border-b border-border bg-surface-card">
                <SliderRow nav={nav} seasonsOnly />
            </div>
            <div className="@container min-h-0 flex-1 overflow-auto">
                {/* The pages were drawn for a full window. */}
                <div className="p-4 [zoom:0.8]">
                    {cursor?.landable && nav.tabEnabled("graphs") ? (
                        <PeriodReview
                            key={opened.key}
                            round={cursor.round}
                            season={cursor.season}
                            only="review"
                            startAt={opened.target?.card}
                        />
                    ) : (
                        <TabContent nav={nav} />
                    )}
                </div>
            </div>
        </>
    );
}

/** The charts read their pickers from the browser's storage as they open. */
function keepChartChoices(target: TabletTarget) {
    if (target.app !== "charts") return;
    const { card, view, grouping } = target;
    if (view)
        localStorage.setItem(
            `${REVIEW_KEYS}:${card}:view`,
            JSON.stringify(view),
        );
    if (grouping)
        localStorage.setItem(
            `${REVIEW_KEYS}:${card}:grouping`,
            JSON.stringify(grouping),
        );
}

/* -------------------------------------------------------------- the taskbar */

function Taskbar({
    game,
    iconRef,
}: {
    game: Game;
    iconRef: (app: AppId, element: HTMLButtonElement | null) => void;
}) {
    const { tablet } = game;
    const button =
        "relative flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-md outline-none transition-colors hover:bg-white focus-visible:ring-2 focus-visible:ring-[#285430]";
    return (
        <div className="relative z-30 flex h-11 shrink-0 items-center gap-1 border-t border-white/60 bg-[#e9f0e8] px-2">
            {/* Shares what is left with the status, so the rest is centred. */}
            <span className="flex-1" />
            <div className="flex min-w-0 items-center gap-1">
                <button
                    type="button"
                    aria-label="Home screen"
                    title="Home screen"
                    onClick={game.goHome}
                    className={button}
                >
                    <Logo className="size-7" />
                </button>
                <SearchBox game={game} />
                {APPS.map((app) => {
                    const shown = tablet.app === app;
                    const running = tablet.running.includes(app);
                    return (
                        <button
                            key={app}
                            type="button"
                            ref={(element) => iconRef(app, element)}
                            aria-label={APP_NAMES[app]}
                            aria-pressed={shown}
                            title={APP_NAMES[app]}
                            onClick={() =>
                                shown ? game.goHome() : game.openApp(app)
                            }
                            className={cn(
                                button,
                                shown && "bg-white shadow-sm",
                            )}
                        >
                            <AppIcon app={app} size={25} />
                            {running ? (
                                <span
                                    className={cn(
                                        "absolute bottom-0 h-[3px] rounded-full transition-[width]",
                                        shown
                                            ? "w-4 bg-[#285430]"
                                            : "w-1.5 bg-[#7d8c80]",
                                    )}
                                />
                            ) : null}
                        </button>
                    );
                })}
            </div>
            <Status round={game.moment.round ?? 1} />
        </div>
    );
}

/** The connection, the battery and the time of day. */
function Status({ round }: { round: number }) {
    const [now, setNow] = useState(() => new Date());
    useEffect(() => {
        const id = setInterval(() => setNow(new Date()), 5_000);
        return () => clearInterval(id);
    }, []);
    // Made up: it runs down over the session.
    const battery = Math.max(12, 94 - 16 * (round - 1));
    return (
        <div className="flex flex-1 items-center justify-end gap-2 pr-1 text-[13px] tabular-nums">
            <Wifi aria-label="Connected" className="size-4 shrink-0" />
            <span
                role="img"
                aria-label={`Battery: ${battery}%`}
                title={`Battery: ${battery}%`}
                className="flex shrink-0 items-center"
            >
                <span className="h-3 w-[23px] rounded-[3.5px] border-[1.5px] border-current p-[1.5px]">
                    <span
                        className="block h-full rounded-[1px] bg-current"
                        style={{ width: `${battery}%` }}
                    />
                </span>
                <span className="h-1.5 w-0.5 rounded-r-full bg-current" />
            </span>
            <span className="font-medium">
                {now.toLocaleTimeString("en-GB", {
                    hour: "2-digit",
                    minute: "2-digit",
                })}
            </span>
        </div>
    );
}

function SearchBox({ game }: { game: Game }) {
    const [query, setQuery] = useState("");
    const [open, setOpen] = useState(false);
    const [marked, setMarked] = useState(0);
    const { moment, facilities, fleet } = game;
    const index = useMemo(
        () => searchIndex(game),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [moment, facilities, JSON.stringify(fleet)],
    );
    const results = open ? search(index, query) : [];
    const input = useRef<HTMLInputElement>(null);

    function pick(result: Result) {
        keepChartChoices(result.target);
        game.openApp(result.target.app, result.target);
        setOpen(false);
        setQuery("");
        input.current?.blur();
    }
    function onKeyDown(event: KeyboardEvent) {
        if (event.key === "Escape") {
            // Closes the search only, not the whole tablet.
            event.stopPropagation();
            setOpen(false);
            setQuery("");
            input.current?.blur();
        } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            if (results.length === 0) return;
            const by = event.key === "ArrowDown" ? 1 : -1;
            setMarked((marked + by + results.length) % results.length);
        } else if (event.key === "Enter" && results[marked])
            pick(results[marked]);
    }
    return (
        <div className="relative mx-1 w-56 min-w-24 shrink">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-[#54655a]" />
            <input
                ref={input}
                type="text"
                role="combobox"
                aria-label="Search the tablet"
                aria-expanded={open}
                aria-controls="tablet-results"
                aria-activedescendant={
                    results[marked] ? `tablet-result-${marked}` : undefined
                }
                autoComplete="off"
                placeholder="Search"
                value={query}
                onFocus={() => {
                    setOpen(true);
                    setMarked(0);
                }}
                onBlur={() => setOpen(false)}
                onChange={(event) => {
                    setQuery(event.target.value);
                    setOpen(true);
                    setMarked(0);
                }}
                onKeyDown={onKeyDown}
                className="h-8 w-full rounded-full border border-[#c3cfc4] bg-white pr-3 pl-8.5 text-[14px] outline-none placeholder:text-[#54655a] focus:border-[#285430]"
            />
            {open ? (
                <div className="absolute bottom-full left-1/2 mb-3 w-84 -translate-x-1/2 overflow-hidden rounded-lg border border-[#c3cfc4] bg-[#f8fbf7] p-1.5 shadow-[0_10px_30px_rgba(0,0,0,0.35)]">
                    {results.length === 0 ? (
                        <p className="px-2.5 py-3 text-[14px]">
                            Nothing found. Try the name of a chart, a facility
                            or a cost.
                        </p>
                    ) : null}
                    <ul
                        id="tablet-results"
                        role="listbox"
                        aria-label="Search results"
                    >
                        {results.map((result, i) => (
                            // The keyboard picks results from the text field.
                            // eslint-disable-next-line jsx-a11y/click-events-have-key-events
                            <li
                                key={result.id}
                                id={`tablet-result-${i}`}
                                role="option"
                                aria-selected={i === marked}
                                // Keeps the focus, so the list stays open.
                                onPointerDown={(event) =>
                                    event.preventDefault()
                                }
                                onMouseDown={(event) => event.preventDefault()}
                                onPointerMove={() => setMarked(i)}
                                onClick={() => pick(result)}
                                className={cn(
                                    "flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1",
                                    i === marked && "bg-[#dbe8da]",
                                )}
                            >
                                <ResultIcon result={result} />
                                <span className="min-w-0 leading-tight">
                                    <span className="block truncate text-[14px] font-medium">
                                        {result.label}
                                    </span>
                                    <span className="block truncate text-[12px] text-[#54655a]">
                                        {result.place}
                                    </span>
                                </span>
                            </li>
                        ))}
                    </ul>
                </div>
            ) : null}
        </div>
    );
}

/** The app's icon, with the facility type's colour on its corner. */
function ResultIcon({ result }: { result: Result }) {
    const { target } = result;
    return (
        <span className="relative">
            <AppIcon app={target.app} size={26} />
            {target.app === "prices" && target.facility ? (
                <span
                    className="absolute -right-1 -bottom-1 size-3 rounded-[3px] border-2 border-[#f8fbf7]"
                    style={{
                        backgroundColor: workshopFacilityColor(target.facility),
                    }}
                />
            ) : null}
        </span>
    );
}

/* --------------------------------------------------------- before the start */

const TEAMS: { name: string; players: string[] }[] = [
    { name: "North", players: ["Amira", "Jonas", "Lea", "Tomás"] },
    { name: "River", players: ["Bao", "Chiara", "Emil", "Noor"] },
    { name: "Coast", players: ["Dario", "Freya", "Ines", "Sam"] },
];
// The order they come in: one team after the other, in turn.
const ARRIVALS = [0, 1, 2, 3].flatMap((i) => TEAMS.map((t) => t.players[i]!));

/** Boots, then fills with players. Fake: one joins every second or so. */
function Lobby() {
    const [tick, setTick] = useState(0);
    useEffect(() => {
        const id = setInterval(() => setTick((t) => t + 1), 900);
        return () => clearInterval(id);
    }, []);
    if (tick < 2)
        return (
            <div className="flex h-full flex-col items-center justify-center gap-4 bg-[#0d1014] text-[#cfe3d3]">
                <p className="font-titles text-[26px] font-semibold">
                    Energetica
                </p>
                <div className="h-1 w-40 overflow-hidden rounded-full bg-white/15">
                    <div className="h-full origin-left bg-[#7fb58c] motion-safe:animate-[desk-boot_1.7s_ease-in-out]" />
                </div>
            </div>
        );
    const here = new Set(ARRIVALS.slice(0, tick + 1));
    return (
        <div className="h-full overflow-auto p-6">
            <div className="flex items-baseline justify-between">
                <h2 className="font-titles text-[22px] font-semibold">
                    Players joining
                </h2>
                <p className="text-[17px] tabular-nums">
                    {here.size} of {ARRIVALS.length} here
                </p>
            </div>
            <div className="mt-5 grid grid-cols-3 gap-4">
                {TEAMS.map((team) => (
                    <section key={team.name} className="rounded-lg bg-card p-4">
                        <h3 className="text-[17px] font-semibold">
                            {team.name}
                        </h3>
                        <ul className="mt-2 space-y-1.5">
                            {team.players.map((player) => (
                                <li
                                    key={player}
                                    className={cn(
                                        "h-8 rounded-md px-3 leading-8",
                                        here.has(player)
                                            ? "bg-brand text-brand-fg motion-safe:animate-[desk-join_300ms_ease-out]"
                                            : "border border-dashed border-border-subtle",
                                    )}
                                >
                                    {here.has(player) ? player : null}
                                </li>
                            ))}
                        </ul>
                    </section>
                ))}
            </div>
        </div>
    );
}
