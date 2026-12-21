"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useAuth } from "@/components/AuthBoundary";
import Button from "@/components/Button";
import IconButton from "@/components/IconButton";
import { failureMessage } from "@/lib/errors";
import { useLocale } from "@/lib/i18n";
import { accountLabel } from "@/lib/usernames";

type GroupOption = { id: string; name: string };

function filterGroups(groups: GroupOption[], search: string) {
  const query = search.trim().toLocaleLowerCase();
  return query ? groups.filter((group) => group.name.toLocaleLowerCase().includes(query)) : groups;
}

/** Lets a platform admin add an existing account to any group it is not in yet. */
export default function AddToGroupDialog({ account, onCancel, onAdded }: {
  account: { id: string; email: string | null; display_name: string | null; groups: { id: string }[] };
  onCancel: () => void;
  onAdded: () => void;
}) {
  const { client } = useAuth();
  const { t } = useLocale();
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [groups, setGroups] = useState<GroupOption[] | null>(null);
  const [groupId, setGroupId] = useState("");
  const [role, setRole] = useState<"member" | "admin">("member");
  const [search, setSearch] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal();
  }, []);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const { data, error: listError } = await client.rpc("get_platform_groups");
        if (!active) return;
        if (listError) throw listError;
        const joined = new Set(account.groups.map((group) => group.id));
        const available = ((data || []) as GroupOption[]).filter((group) => !joined.has(group.id))
          .sort((a, b) => a.name.localeCompare(b.name));
        setGroups(available);
        setGroupId(available[0]?.id ?? "");
      } catch (failure) {
        if (active) setError(t("Unable to load all groups: {error}", { error: t(failureMessage(failure)) }));
      }
    })();
    return () => { active = false; };
  }, [client, account.groups, t]);

  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || !groupId) return;
    setPending(true);
    setError("");
    try {
      const { error: addError } = await client.rpc("platform_admin_add_group_member", {
        p_group_id: groupId, p_user_id: account.id, p_role: role,
      });
      if (addError) throw addError;
      onAdded();
    } catch (failure) {
      setError(t("Unable to add to group: {error}", { error: t(failureMessage(failure)) }));
      setPending(false);
    }
  }

  return (
    <dialog ref={dialog} aria-labelledby={titleId}
      onCancel={(event) => { event.preventDefault(); if (!pending) onCancel(); }}
      className="app-dialog m-auto w-[min(32rem,calc(100vw-2rem))] rounded-2xl p-5 shadow-xl">
      <form className="space-y-4" aria-busy={pending} onSubmit={(event) => void add(event)}>
        <h2 id={titleId} className="text-lg font-semibold">{t("Add to group")}</h2>
        <div className="break-words">
          {account.display_name && <p className="font-semibold">{account.display_name}</p>}
          <p>{accountLabel(account.email) || t("No email address")}</p>
        </div>
        {!groups && !error && <p role="status">{t("Loading groups…")}</p>}
        {groups && (groups.length ? <>
          <label className="block">
            <span className="font-medium">{t("Search groups")}</span>
            <input type="search" value={search} disabled={pending} autoComplete="off"
              onChange={(event) => {
                const value = event.target.value;
                setSearch(value);
                // Keep a visible group selected while the list narrows.
                const visible = filterGroups(groups, value);
                if (!visible.some((group) => group.id === groupId)) setGroupId(visible[0]?.id ?? "");
              }}
              className="mt-1 block min-h-12 w-full rounded border border-slate-300 p-2" />
          </label>
          <label className="block">
            <span className="font-medium">{t("Group")}</span>
            <select value={groupId} onChange={(event) => setGroupId(event.target.value)} disabled={pending || !filterGroups(groups, search).length}
              className="mt-1 block min-h-12 w-full rounded border border-slate-300 p-2">
              {filterGroups(groups, search).map((group) => <option key={group.id} value={group.id}>{group.name}</option>)}
            </select>
          </label>
          {!filterGroups(groups, search).length && <p role="status">{t("No groups match your search.")}</p>}
          <fieldset>
            <legend className="font-medium">{t("Role")}</legend>
            <div className="mt-1 flex flex-wrap gap-4">
              {(["member", "admin"] as const).map((value) => (
                <label key={value} className="flex min-h-12 items-center gap-2">
                  <input type="radio" name="role" value={value} checked={role === value} disabled={pending}
                    onChange={() => setRole(value)} />
                  {t(value === "admin" ? "Group admin" : "Member")}
                </label>
              ))}
            </div>
          </fieldset>
          <p className="text-sm text-slate-600">{t("They join right away, without an invitation.")}</p>
        </> : <p>{t("This account already belongs to every group.")}</p>)}
        {error && <p role="alert">{error}</p>}
        <div className="flex flex-wrap items-center justify-end gap-3">
          <Button type="button" variant="secondary" disabled={pending} onClick={onCancel}>{t("Cancel")}</Button>
          <IconButton type="submit" icon={pending ? "pending" : "invite"} tone="primary"
            disabled={pending || !groupId} aria-label={t(pending ? "Adding…" : "Add to group")} />
        </div>
      </form>
    </dialog>
  );
}
