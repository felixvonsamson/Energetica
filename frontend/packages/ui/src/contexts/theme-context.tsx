import {
    createContext,
    useContext,
    useEffect,
    useLayoutEffect,
    useSyncExternalStore,
    type ReactNode,
} from "react";

export type Theme = "light" | "dark";

interface ThemeContextValue {
    resolvedTheme: Theme;
}

const ThemeContext = createContext<ThemeContextValue | undefined>(undefined);

/**
 * The `dark` class on the document is the source of truth for the theme. It
 * always changes before React hears about it, so code that reads CSS variables
 * after a theme change (such as `useAssetColorGetter`) gets the new colours.
 */
const root = document.documentElement;
const systemDark = window.matchMedia("(prefers-color-scheme: dark)");
const listeners = new Set<() => void>();

/** How many mounted components hold the document in dark mode. */
let forcedDarkCount = 0;

function applyTheme() {
    const forced = forcedDarkCount > 0;
    root.classList.toggle("dark", forced || systemDark.matches);
    // Scrollbars and native controls follow this property, not the class.
    root.style.colorScheme = forced ? "dark" : "";
    listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

function currentTheme(): Theme {
    return root.classList.contains("dark") ? "dark" : "light";
}

/**
 * Keeps the document in the system's light or dark theme. The page's first
 * theme is set by an inline script, before React starts (see `systemTheme` in
 * `frontend/vite.shared.ts`).
 */
export function ThemeProvider({ children }: { children: ReactNode }) {
    const resolvedTheme = useSyncExternalStore(subscribe, currentTheme);

    useEffect(() => {
        applyTheme();
        systemDark.addEventListener("change", applyTheme);
        return () => systemDark.removeEventListener("change", applyTheme);
    }, []);

    return (
        <ThemeContext.Provider value={{ resolvedTheme }}>
            {children}
        </ThemeContext.Provider>
    );
}

export function useTheme() {
    const context = useContext(ThemeContext);
    if (!context) {
        throw new Error("useTheme must be used within ThemeProvider");
    }
    return context;
}

/**
 * Holds the document in dark mode while the calling component is mounted,
 * whatever the system's theme.
 */
export function useForcedDark() {
    useLayoutEffect(() => {
        forcedDarkCount += 1;
        applyTheme();
        return () => {
            forcedDarkCount -= 1;
            applyTheme();
        };
    }, []);
}
