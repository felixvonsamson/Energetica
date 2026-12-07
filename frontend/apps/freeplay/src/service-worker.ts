/// <reference lib="webworker" />

// Run `bun run build:sw` after modifying this file

import type { AnyPushPayload } from "@/lib/notification-config";
import { getPushText, getPushPath } from "@/lib/notification-config";

// Cast the global scope to ServiceWorkerGlobalScope since this file is a service worker.
const sw = self as unknown as ServiceWorkerGlobalScope;

interface PushData {
    type: string;
    payload: Record<string, unknown>;
}

sw.addEventListener("push", (event: PushEvent) => {
    if (!event.data) return;
    const data: PushData = event.data.json() as PushData;
    const payload = { type: data.type, ...data.payload } as AnyPushPayload;

    // Show every push. The server already skipped categories the player turned
    // off; a push that shows nothing breaks the `userVisibleOnly` promise the
    // subscription was made with, and browsers may penalise the site for it.
    const { title, body } = getPushText(payload);
    const path = getPushPath(payload);
    event.waitUntil(
        sw.registration.showNotification(title, {
            body,
            // Hand-written URL, not an import: this file is bundled by
            // `bun build`, which does not own the app's assets and would
            // emit a second copy of the icon. It ships in
            // frontend/public/, which Vite copies to the app bundle root,
            // and Apache aliases that directory to /static/app/.
            icon: "/static/app/icon_green.png",
            data: { path },
        }),
    );
});

sw.addEventListener("notificationclick", (event: NotificationEvent) => {
    event.notification.close();
    const path: string =
        (event.notification.data as { path?: string } | null)?.path ??
        "/app/overview";
    event.waitUntil(sw.clients.openWindow(sw.location.origin + path));
});
