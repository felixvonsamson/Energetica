/**
 * PROTOTYPE (#1458, #1425, #1456, #1569) — throwaway. Variants of the
 * Workshop's navigation, switchable via `?variant=A|B|C|D`. D is iteration 3,
 * and the default: a seasons-only slider picks _when_, tabs pick _what_. The
 * path is the coordinate: `/nav-prototype/<round>/<season>/<tab>`.
 */

import { Spinner } from "@energetica/ui/components/spinner";
import { createFileRoute, Navigate } from "@tanstack/react-router";

import { isNavTab } from "@/components/nav-prototype/nav-model";
import { PrototypeSwitcher } from "@/components/nav-prototype/prototype-switcher";
import { useNav } from "@/components/nav-prototype/use-nav";
import * as A from "@/components/nav-prototype/variant-a";
import * as B from "@/components/nav-prototype/variant-b";
import * as C from "@/components/nav-prototype/variant-c";
import * as D from "@/components/nav-prototype/variant-d";
import { isSeason } from "@/lib/workshop-timeline";

const VARIANTS = [
    { key: "D", name: D.name, Component: D.VariantD },
    { key: "A", name: A.name, Component: A.VariantA },
    { key: "B", name: B.name, Component: B.VariantB },
    { key: "C", name: C.name, Component: C.VariantC },
];

export const Route = createFileRoute(
    "/_entered/_shell/nav-prototype/$round/$season/$tab",
)({
    component: NavPrototype,
    staticData: { title: "Navigation prototype", wide: true },
    validateSearch: (search: Record<string, unknown>): { variant?: string } =>
        typeof search.variant === "string" ? { variant: search.variant } : {},
});

function NavPrototype() {
    const { season, tab } = Route.useParams();
    const { variant = "D" } = Route.useSearch();
    const navigate = Route.useNavigate();
    const nav = useNav();

    if (!isSeason(season) || !isNavTab(tab))
        return <Navigate to="/nav-prototype" search={{ variant }} replace />;
    if (!nav)
        return (
            <div className="flex justify-center py-12">
                <Spinner />
            </div>
        );

    const current = VARIANTS.find((v) => v.key === variant) ?? VARIANTS[0]!;
    return (
        <>
            <current.Component nav={nav} />
            <PrototypeSwitcher
                variants={VARIANTS}
                current={current.key}
                raised={current.key === "C"}
                onChange={(key) =>
                    void navigate({
                        search: { variant: key },
                        replace: true,
                    })
                }
            />
        </>
    );
}
