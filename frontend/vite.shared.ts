import { execSync } from "child_process";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

import { loadEnv, type Plugin, type ProxyOptions } from "vite";

/**
 * Fixed dev-server ports, one per surface, so the app and lobby (and landing)
 * frontends can run at the same time without colliding on Vite's default 5173.
 * The app bundle's dev login redirect (`lobbyHref` in
 * `@energetica/core/instances`) hard-codes the lobby port, so the two must
 * agree.
 *
 * `app` is the port of an Instance's frontend, whichever app it runs: the
 * persistent world's or the Workshop's. The lobby's dev links into a run go
 * there. The two never run at once, since the local app backend runs one Run
 * mode at a time.
 */
export const DEV_PORTS = { app: 5173, lobby: 5174, landing: 5175 } as const;

/**
 * Dev-only: mirror production's Apache `RedirectMatch ^/$ → /app/`. An
 * Instance's app only routes `/app/*` (there is no `/` route), so without this
 * the bare root 404s in dev; in production Apache handles it. `apply: "serve"`
 * keeps it out of builds.
 */
export const devRootRedirect: Plugin = {
    name: "dev-root-redirect",
    apply: "serve",
    configureServer(server) {
        server.middlewares.use((req, res, next) => {
            if (req.url === "/") {
                res.writeHead(302, { Location: "/app/" });
                res.end();
                return;
            }
            next();
        });
    },
};

/**
 * Declares that the app supports light and dark mode, and applies the system's
 * theme before the page is first drawn. Without the declaration, Safari offers
 * to darken the light pages itself; without the script, a dark page flashes
 * light until React starts. `ThemeProvider` in `@energetica/ui` then keeps the
 * `dark` class in step with the system.
 */
export const systemTheme: Plugin = {
    name: "energetica-system-theme",
    transformIndexHtml: () => [
        {
            tag: "meta",
            attrs: { name: "color-scheme", content: "light dark" },
            injectTo: "head-prepend",
        },
        {
            tag: "script",
            children: `document.documentElement.classList.toggle("dark", matchMedia("(prefers-color-scheme: dark)").matches);`,
            injectTo: "head-prepend",
        },
    ],
};

/**
 * The directory holding the env files (`.env.local`, `.env.game`, ...): the
 * frontend directory, which this file sits in. Every app reads the same ones,
 * whichever directory its dev server runs from.
 */
export const ENV_DIR = path.dirname(fileURLToPath(import.meta.url));

/**
 * Load the env for the deployment named by the `BACKEND` variable, else the
 * plain dev env. `BACKEND=game|edu|ethz` selects `.env.{game,edu,ethz}` (which
 * set `VITE_APEX_DOMAIN`), so `BACKEND=game bun run dev:freeplay` points the
 * dev server at the live game deployment; unset falls back to the local
 * backend. Read here (not from a Vite `--mode` flag) so every surface's dev
 * script stays a static `vite`/`vite --config …` and the selector is uniform
 * across them.
 */
export function loadDeploymentEnv(mode: string): Record<string, string> {
    const deployment = process.env.BACKEND || undefined;
    const env = loadEnv(deployment ?? mode, ENV_DIR, "");
    // A misspelled or unsupported BACKEND would otherwise load no deployment file, leave
    // VITE_APEX_DOMAIN unset, and silently proxy to the local backend — so a command meant to
    // hit a live deployment would quietly exercise local data. Fail loudly instead. An explicit
    // VITE_BACKEND_URL always wins (it's the top of the precedence in resolveBackendUrl), so a
    // stale BACKEND in the shell must not pre-empt an override the developer set on purpose.
    if (
        deployment &&
        !env.VITE_BACKEND_URL &&
        !fs.existsSync(path.join(ENV_DIR, `.env.${deployment}`))
    ) {
        const available = fs
            .readdirSync(ENV_DIR)
            .filter(
                (f) =>
                    f.startsWith(".env.") &&
                    !f.endsWith(".local") &&
                    f !== ".env.example",
            )
            .map((f) => f.slice(".env.".length));
        throw new Error(
            `[vite] BACKEND="${deployment}" has no matching frontend/.env.${deployment} ` +
                `(known: ${available.join(", ") || "none"}). Unset BACKEND for the local ` +
                `backend, or set VITE_BACKEND_URL to target a specific URL.`,
        );
    }
    return env;
}

/**
 * The explicit `VITE_BACKEND_URL` proxy override, or `undefined` when unset.
 *
 * `frontend/.env.example` ships `VITE_BACKEND_URL=` (empty), so a developer who
 * copies it must get the same "fall through to the deployment/local backend"
 * behaviour as leaving it out entirely — an empty string is _not_ a target.
 * Every proxy resolver funnels its override through this one predicate so they
 * cannot drift apart on that coercion again (the app config once used a truthy
 * check while the lobby config used `??`, which turned `""` into a broken proxy
 * target — the class of bug this centralises away).
 */
export function explicitBackendUrl(
    env: Record<string, string>,
): string | undefined {
    return env.VITE_BACKEND_URL || undefined;
}

/**
 * Which lobby backend the lobby dev server (`apps/lobby/vite.config.ts`)
 * proxies `/api` to. Precedence mirrors the app config's `resolveBackendUrl`:
 * an explicit `VITE_BACKEND_URL` wins, else the selected deployment's lobby
 * (`lobby.{apex}` from `BACKEND=…`), else the local lobby backend
 * (`main_lobby.py`) on :8001. Pure and synchronous — unlike the app target, no
 * instance-slug discovery is needed, since the lobby always lives at the apex's
 * `lobby.` subdomain.
 */
export function resolveLobbyProxyTarget(env: Record<string, string>): string {
    const explicit = explicitBackendUrl(env);
    if (explicit) return explicit;
    return env.VITE_APEX_DOMAIN
        ? `https://lobby.${env.VITE_APEX_DOMAIN}`
        : "http://localhost:8001";
}

/**
 * The instance slug of a resolved backend URL (`https://{slug}.{apex}` →
 * `{slug}`), or `null` when the backend isn't a real instance subdomain under
 * `apex` (a local backend, an IP, a pinned non-deployment host, or no apex).
 *
 * Injected into the persistent world's bundle at dev-server startup (see
 * `apps/freeplay/vite.config.ts`) so the in-run switcher knows which single
 * live instance this dev server is pinned to — everything else it would link to
 * is a _prod_ origin, not the local dev app. Build-time only: it reads the
 * config's already-resolved backend, not a request, so it is not the runtime
 * login derivation retired in PR #848.
 */
export function instanceSlugFromBackend(
    backendUrl: string,
    apex: string | undefined,
): string | null {
    if (!apex) return null;
    let hostname: string;
    try {
        ({ hostname } = new URL(backendUrl));
    } catch {
        return null;
    }
    const suffix = `.${apex}`;
    if (!hostname.endsWith(suffix)) return null;
    const label = hostname.slice(0, -suffix.length);
    // Same DNS-label shape the infra enforces (RUN_SLUG_PATTERN in lib/lobby.ts):
    // a single lowercase kebab-case label, so `{sub}.{deep}.{apex}` is rejected.
    return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label) ? label : null;
}

/**
 * Strip `Secure` and `Domain` from `Set-Cookie` on proxied responses so a
 * session cookie minted by an HTTPS backend round-trips through the
 * `http://localhost` dev origin. Without this, the browser won't persist the
 * fresh `Secure` cookie over plain-HTTP localhost (so a stale, foreign-signed
 * cookie lingers and every authed request 401s), and a parent-domain
 * (`Domain=.{apex}`) cookie — which the lobby backend sets — wouldn't match
 * `localhost` at all. No-op for a local backend, which sets neither attribute.
 *
 * Shared by every dev proxy that fronts an auth backend (each app's
 * vite.config.ts under apps/): cookie-attribute handling is auth-critical
 * plumbing, so a fix here must reach all bundles at once.
 */
export const rewriteSetCookieForLocalhost: NonNullable<
    ProxyOptions["configure"]
> = (proxy) => {
    proxy.on("proxyRes", (proxyRes) => {
        const setCookie = proxyRes.headers["set-cookie"];
        if (setCookie) {
            proxyRes.headers["set-cookie"] = setCookie.map((cookie) =>
                cookie
                    .replace(/;\s*Secure/gi, "")
                    .replace(/;\s*Domain=[^;]*/gi, ""),
            );
        }
    });
};

/**
 * Run a git command from the frontend dir, returning trimmed stdout or `null`
 * on any failure.
 */
function git(args: string[]): string | null {
    try {
        return execSync(`git ${args.join(" ")}`, {
            stdio: ["ignore", "pipe", "ignore"],
        })
            .toString()
            .trim();
    } catch {
        return null;
    }
}

/**
 * The git state at build time, written verbatim into each bundle's
 * build-info.json. `dirty` reflects the whole tree (git cannot cheaply
 * attribute uncommitted changes to the frontend alone), so it means "the tree
 * had uncommitted changes when this bundle was built" — the signal that the
 * `commit` below may not be the whole truth. `null` fields mean git could not
 * be queried (e.g. a source tarball with no .git); the frontend and backend are
 * stamped independently precisely because they can be built from different
 * states.
 */
export function gitBuildInfo(): Record<string, string | boolean | null> {
    const commit = git(["rev-parse", "HEAD"]);
    const porcelain = git(["status", "--porcelain"]);
    return {
        commit,
        commit_short: commit ? commit.slice(0, 9) : null,
        branch: git(["rev-parse", "--abbrev-ref", "HEAD"]),
        // null (not false) when git could not be queried, so "clean" and "unknown" stay distinct.
        dirty: porcelain === null ? null : porcelain.length > 0,
        built_at: new Date().toISOString(),
        source: "build",
    };
}

/**
 * The apps under `frontend/apps/`, each named after its directory. The two apps
 * an Instance can serve, freeplay and workshop, are named after their Run mode
 * (`RunModeTag` in src/energetica/identity/instance_config.py).
 */
export type AppName = "freeplay" | "workshop" | "lobby" | "landing";

/**
 * Write build-info.json into the build output dir so the backend's /healthz can
 * report the deployed frontend version (the landing, which has no backend,
 * serves the file itself). Build-only (`apply: "build"`): a dev server serves
 * the app from vite, not from a bundle, so there is nothing to stamp. Runs at
 * closeBundle — after Vite has emitted (and, with emptyOutDir, cleared then
 * repopulated) the dir — so the stamp survives.
 *
 * The stamp names the `app` that was built. An Instance serves either freeplay
 * or workshop from the same `dist-app/` directory, so deploy-instance.sh
 * compares this field with the Instance's Run mode to catch the wrong app being
 * served.
 */
export function buildInfoPlugin(app: AppName): Plugin {
    let outDir = "";
    return {
        name: "energetica-build-info",
        apply: "build",
        configResolved(config) {
            // outDir is relative to the config's root, not the process cwd.
            outDir = path.resolve(config.root, config.build.outDir);
        },
        closeBundle() {
            fs.mkdirSync(outDir, { recursive: true });
            fs.writeFileSync(
                path.join(outDir, "build-info.json"),
                JSON.stringify({ app, ...gitBuildInfo() }, null, 2) + "\n",
            );
        },
    };
}

/**
 * What a dev server knows about how its checkout compares with the live backend
 * it proxies to. `backendCommitsApart` counts the commits under `backend/` that
 * one side has and the other lacks, in either direction.
 */
export interface BackendSkew {
    backendUrl: string;
    deployedCommit: string;
    headCommit: string;
    /** `false` when the deployed commit is missing from the local history. */
    deployedCommitKnown: boolean;
    backendCommitsApart: number;
}

/**
 * The one-line warning for a live backend whose code differs from the local
 * checkout, or `null` when there is nothing to say. Only backend changes count:
 * those are what can make the API the dev server proxies to differ from the one
 * the local frontend calls (a renamed route answering 404, for example).
 * Frontend-only differences don't matter here.
 */
export function describeBackendSkew(skew: BackendSkew): string | null {
    const deployed = skew.deployedCommit.slice(0, 9);
    const pointer =
        "If API calls fail (404, 422), this is the likely cause. " +
        "./scripts/deployed-versions.sh shows every deployed version.";
    if (skew.deployedCommit === skew.headCommit) return null;
    if (!skew.deployedCommitKnown) {
        return (
            `[vite] ${skew.backendUrl} runs backend commit ${deployed}, which is not in ` +
            `your local history (run \`git fetch\`). ${pointer}`
        );
    }
    if (skew.backendCommitsApart === 0) return null;
    return (
        `[vite] ${skew.backendUrl} runs backend commit ${deployed}, which differs from ` +
        `your checkout by ${skew.backendCommitsApart} commit(s) under backend/. ${pointer}`
    );
}

/**
 * Dev-only: when the dev server proxies to a live deployment, compare the
 * backend commit it reports on `/healthz` with the local checkout, and log one
 * warning if their backend code differs (see describeBackendSkew). A local
 * frontend calling routes the live backend doesn't have yet fails with bare
 * 404s, which otherwise take a while to trace back to a version mismatch.
 *
 * The check runs in the background and never blocks or fails startup: if the
 * backend is local, unreachable, or doesn't report a commit, it says nothing.
 */
export function backendVersionCheck(backendUrl: string): Plugin {
    return {
        name: "energetica-backend-version-check",
        apply: "serve",
        configureServer(server) {
            if (!backendUrl.startsWith("https://")) return;
            void (async () => {
                let deployedCommit: unknown;
                try {
                    const res = await fetch(`${backendUrl}/healthz`, {
                        signal: AbortSignal.timeout(5000),
                    });
                    const body = (await res.json()) as {
                        version?: { backend?: { commit?: unknown } };
                    };
                    deployedCommit = body.version?.backend?.commit;
                } catch {
                    return;
                }
                // Validated before it reaches a shell command.
                if (
                    typeof deployedCommit !== "string" ||
                    !/^[0-9a-f]{40}$/.test(deployedCommit)
                )
                    return;
                const headCommit = git(["rev-parse", "HEAD"]);
                if (!headCommit) return;
                const deployedCommitKnown =
                    git(["cat-file", "-e", `${deployedCommit}^{commit}`]) !==
                    null;
                const apart = deployedCommitKnown
                    ? git([
                          "rev-list",
                          "--count",
                          `${deployedCommit}...HEAD`,
                          "--",
                          ":/backend",
                      ])
                    : "0";
                const message = describeBackendSkew({
                    backendUrl,
                    deployedCommit,
                    headCommit,
                    deployedCommitKnown,
                    backendCommitsApart: Number(apart ?? 0),
                });
                if (message) server.config.logger.warn(message);
            })();
        },
    };
}
