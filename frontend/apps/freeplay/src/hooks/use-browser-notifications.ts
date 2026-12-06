/** React Query hooks for browser notifications. */

import { useMutation, useQuery } from "@tanstack/react-query";
import { toast } from "sonner";

import { browserNotificationsApi } from "@/lib/api/push-subscriptions";
import { resolveErrorMessage } from "@/lib/game-messages";
import { queryClient, queryKeys } from "@/lib/query-client";
import type { ApiRequestBody, ApiSchema } from "@/types/api-helpers";

type PushPreferences = ApiSchema<"PushPreferencesOut">;

/** Query hook to get the VAPID public key. */
export function useVapidKey() {
    return useQuery({
        queryKey: queryKeys.browserNotifications.vapidKey,
        queryFn: () => browserNotificationsApi.getVapidKey(),
    });
}

/** Mutation hook to subscribe to push notifications. */
export function useSubscribeToPushNotifications() {
    return useMutation({
        mutationFn: (
            data: ApiRequestBody<
                "/api/v1/push-subscriptions:subscribe",
                "post"
            >,
        ) => browserNotificationsApi.subscribe(data),
    });
}

/** Mutation hook to unsubscribe from push notifications. */
export function useUnsubscribeFromPushNotifications() {
    return useMutation({
        mutationFn: (
            data: ApiRequestBody<
                "/api/v1/push-subscriptions:unsubscribe",
                "post"
            >,
        ) => browserNotificationsApi.unsubscribe(data),
        onSuccess: () => {
            toast.success("Push notifications disabled");
        },
        onError: (error) => {
            toast.error(resolveErrorMessage(error));
        },
    });
}

/**
 * Which push categories are enabled. Per player, so the same on every device;
 * the server sends a push only for enabled categories.
 */
export function usePushPreferences() {
    return useQuery({
        queryKey: queryKeys.browserNotifications.preferences,
        queryFn: () => browserNotificationsApi.getPreferences(),
    });
}

/**
 * Turn push categories on or off, with an optimistic update. The server then
 * tells every connected client to refetch, so other devices follow.
 */
export function useUpdatePushPreferences() {
    return useMutation({
        mutationFn: (changes: Partial<PushPreferences>) =>
            browserNotificationsApi.patchPreferences(changes),
        onMutate: async (changes) => {
            const key = queryKeys.browserNotifications.preferences;
            await queryClient.cancelQueries({ queryKey: key });
            const previous = queryClient.getQueryData<PushPreferences>(key);
            if (previous) {
                queryClient.setQueryData<PushPreferences>(key, {
                    ...previous,
                    ...changes,
                });
            }
            return { previous };
        },
        onError: (error, _changes, context) => {
            if (context?.previous) {
                queryClient.setQueryData(
                    queryKeys.browserNotifications.preferences,
                    context.previous,
                );
            }
            toast.error(resolveErrorMessage(error));
        },
        // No onSuccess: writing each response into the cache would briefly
        // undo a later toggle still in flight. The server's invalidation
        // refetches once the changes land.
    });
}
