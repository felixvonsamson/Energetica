/** Browser notifications API calls. */

import { apiClient } from "@energetica/core/api-client";

import type { ApiResponse, ApiRequestBody } from "@/types/api-helpers";

export const browserNotificationsApi = {
    /** Get the VAPID public key for push notifications. */
    getVapidKey: () =>
        apiClient.get<
            ApiResponse<"/api/v1/push-subscriptions/vapid-public-key", "get">
        >("/push-subscriptions/vapid-public-key"),

    /** Subscribe to push notifications. */
    subscribe: (
        data: ApiRequestBody<"/api/v1/push-subscriptions:subscribe", "post">,
    ) =>
        apiClient.post<
            ApiResponse<"/api/v1/push-subscriptions:subscribe", "post">
        >("/push-subscriptions:subscribe", data),

    /** Unsubscribe from push notifications. */
    unsubscribe: (
        data: ApiRequestBody<"/api/v1/push-subscriptions:unsubscribe", "post">,
    ) =>
        apiClient.post<
            ApiResponse<"/api/v1/push-subscriptions:unsubscribe", "post">
        >("/push-subscriptions:unsubscribe", data),

    /** Get which push categories are enabled, for all the player's devices. */
    getPreferences: () =>
        apiClient.get<
            ApiResponse<"/api/v1/push-subscriptions/preferences", "get">
        >("/push-subscriptions/preferences"),

    /** Turn push categories on or off. Returns the full preferences. */
    patchPreferences: (
        data: ApiRequestBody<"/api/v1/push-subscriptions/preferences", "patch">,
    ) =>
        apiClient.patch<
            ApiResponse<"/api/v1/push-subscriptions/preferences", "patch">
        >("/push-subscriptions/preferences", data),

    /**
     * Send a test push notification. If endpoint provided, targets only that
     * subscription.
     */
    test: (endpoint?: string) =>
        apiClient.post<ApiResponse<"/api/v1/push-subscriptions:test", "post">>(
            "/push-subscriptions:test",
            endpoint ? { endpoint } : {},
        ),
};
