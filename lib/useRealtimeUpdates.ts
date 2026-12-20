"use client";

import { useEffect, useRef } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { connection } from "@/lib/connection";

/**
 * Calls onUpdate when the user's memberships change, when data in the given
 * group or groups changes, and when the page may be stale (visible again,
 * back online, or the server reachable again). Pages listing several groups
 * pass all their IDs; subscriptions follow when that list changes.
 */
export function useRealtimeUpdates(
  client: SupabaseClient,
  userId: string,
  groups: string | readonly string[] | null,
  onUpdate: () => void,
) {
  const onUpdateRef = useRef(onUpdate);
  // A stable key, so a new array with the same groups keeps its subscriptions.
  const groupKey = (typeof groups === "string" ? [groups] : [...(groups ?? [])]).sort().join(",");

  useEffect(() => {
    onUpdateRef.current = onUpdate;
  }, [onUpdate]);

  useEffect(() => {
    let active = true;
    const subscribe = (topic: string, event: string) => {
      let subscribed = false;
      let disconnected = false;
      const channel = client.channel(topic, { config: { private: true } })
        .on("broadcast", { event }, () => {
          if (active) onUpdateRef.current();
        })
        .subscribe((status) => {
          if (!active) return;
          if (status === "SUBSCRIBED") {
            if (subscribed || disconnected) onUpdateRef.current();
            subscribed = true;
            disconnected = false;
          } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
            disconnected = true;
          }
        });
      return channel;
    };

    const channels = [
      subscribe(`user:${userId}`, "membership_changed"),
      ...(groupKey ? groupKey.split(",") : []).map((groupId) => subscribe(`group:${groupId}`, "data_changed")),
    ];
    const refreshWhenVisible = () => {
      if (document.visibilityState === "visible") onUpdateRef.current();
    };
    window.addEventListener("online", refreshWhenVisible);
    document.addEventListener("visibilitychange", refreshWhenVisible);
    // The server is reachable again after being offline: what is shown may be stale.
    const stopReconnect = connection.onReconnect(refreshWhenVisible);

    return () => {
      active = false;
      window.removeEventListener("online", refreshWhenVisible);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
      stopReconnect();
      for (const channel of channels) void client.removeChannel(channel);
    };
  }, [client, userId, groupKey]);
}
