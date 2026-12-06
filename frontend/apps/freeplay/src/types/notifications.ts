import type { ApiSchema } from "./api-helpers";

export type NotificationListResponse = ApiSchema<"NotificationListOut">;
export type Notification = ApiSchema<"NotificationOut">;
export type NotificationPayload = Notification["payload"];
export type NotificationType = NotificationPayload["type"];

// Extract a specific payload variant by discriminant
export type NotificationPayloadOf<T extends NotificationType> = Extract<
    NotificationPayload,
    { type: T }
>;

// ---------------------------------------------------------------------------
// Categories are defined on the backend (schemas/notifications.py), which also
// decides each notification type's category. Only their labels live here.
// ---------------------------------------------------------------------------

/** Category the in-game inbox filters by. */
export type InboxCategory = Notification["category"];

export const INBOX_CATEGORY_LABELS: Record<InboxCategory, string> = {
    projects: "Projects",
    market: "Market",
    events: "Events",
    achievements: "Achievements",
    tutorials: "Tutorials",
};

/**
 * Category a player can turn push notifications on or off for: the inbox
 * categories plus push-only ones like chat.
 */
export type PushCategory = keyof ApiSchema<"PushPreferencesOut">;

export const PUSH_CATEGORY_LABELS: Record<PushCategory, string> = {
    chat: "Chat messages",
    quiz: "Daily quiz",
    projects: "Projects",
    market: "Market",
    events: "Events",
    achievements: "Achievements",
    tutorials: "Tutorials",
};

/** Push categories in the order the settings page lists them. */
export const PUSH_CATEGORIES = Object.keys(
    PUSH_CATEGORY_LABELS,
) as PushCategory[];
