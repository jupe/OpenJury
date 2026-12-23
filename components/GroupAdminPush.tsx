"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useAuth } from "@/components/AuthBoundary";
import { useLocale } from "@/lib/i18n";

/** Whether this admin is notified of the group's activity. Hidden on a database before migration 57. */
export default function GroupAdminPush({ groupId }: { groupId: string }) {
  const { client } = useAuth();
  const { t } = useLocale();
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    client.rpc("get_my_group_admin_push", { p_group_id: groupId }).abortSignal(controller.signal).then(({ data, error }) => {
      if (!controller.signal.aborted && !error && typeof data === "boolean") setEnabled(data);
    }, () => {});
    return () => controller.abort();
  }, [client, groupId]);

  async function change(next: boolean) {
    if (saving) return;
    setSaving(true);
    setMessage("");
    setFailed(false);
    try {
      const { error } = await client.rpc("set_my_group_admin_push", { p_group_id: groupId, p_enabled: next });
      if (error) throw error;
      setEnabled(next);
      setMessage(next ? "Notifications about this group are on." : "Notifications about this group are off.");
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  }

  if (enabled === null) return null;
  return (
    <div className="space-y-1 border-t border-slate-100 pt-4" aria-busy={saving}>
      <label className="flex min-h-12 cursor-pointer items-center gap-3 font-semibold text-slate-900">
        <input type="checkbox" checked={enabled} disabled={saving} aria-describedby="group-admin-push-help"
          onChange={(event) => void change(event.target.checked)} className="size-5 shrink-0" />
        {t("Notify me about this group's activity")}
      </label>
      <p id="group-admin-push-help" className="text-sm text-slate-600">{t("New members, entries and votes, and competition status changes, on devices where you have allowed notifications in your profile. Only totals, no names. Applies only to you.")}</p>
      <Link href="/profile" className="inline-flex min-h-12 items-center text-sm font-medium text-indigo-700 underline">{t("Notification settings on this device")}</Link>
      {failed && <p role="alert">{t("Unable to change notifications. Please try again.")}</p>}
      {message && <p role="status">{t(message)}</p>}
    </div>
  );
}
