import { useMemo, useEffect, useState } from "react";

import { useTheme } from "#ui/contexts/theme-context";
import { clearAssetColorCache, getAssetColor } from "#ui/lib/asset-colors";

/**
 * Hook that returns a color getter function that's theme-aware.
 *
 * Clears the color cache and uses deferred theme application to ensure chart
 * colors update correctly when the theme changes. The appliedTheme state is
 * updated in useEffect, which runs AFTER the theme class has been applied, so
 * we read the new CSS variables.
 *
 * @example
 *     const getColor = useAssetColorGetter();
 *     const chartConfig = useMemo(
 *         () => ({
 *             getColor,
 *             // ... other config
 *         }),
 *         [getColor],
 *     );
 *
 * @returns A function that takes an asset name and returns its theme-aware
 *   color
 */
export function useAssetColorGetter() {
    const { resolvedTheme } = useTheme();
    // Use separate state to track when theme has been applied to DOM
    const [appliedTheme, setAppliedTheme] = useState(resolvedTheme);
    // Track cache version to force re-render when cache is invalidated (e.g., during HMR)
    const [cacheVersion, setCacheVersion] = useState(0);

    // Clear cache and update appliedTheme when theme changes
    // ThemeProvider updates the theme class before resolvedTheme changes, so the
    // colors read from here on are the new ones
    useEffect(() => {
        clearAssetColorCache();
        setAppliedTheme(resolvedTheme);
    }, [resolvedTheme]);

    // Listen for cache invalidation events (e.g., from HMR when CSS changes)
    useEffect(() => {
        const handleInvalidation = () => {
            setCacheVersion((v) => v + 1);
        };

        window.addEventListener("asset-colors-invalidated", handleInvalidation);
        return () => {
            window.removeEventListener(
                "asset-colors-invalidated",
                handleInvalidation,
            );
        };
    }, []);

    return useMemo(() => {
        // Return a new function wrapper
        // This ensures components depending on this getter will re-render when theme changes
        // or when cache is invalidated (cacheVersion dependency)
        return (assetName: string) => getAssetColor(assetName);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [appliedTheme, cacheVersion]);
}
