"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "@/components/AuthBoundary";
import { Icon } from "@/components/IconButton";
import MediaGallery from "@/components/MediaGallery";
import Toast, { type ToastMessage } from "@/components/Toast";
import { failureMessage } from "@/lib/errors";
import { savedPicks, togglePick, type Picks } from "@/lib/favourites";
import { useLocale } from "@/lib/i18n";

/** A row of get_vote_options; `choice` is the caller's own, 1 for the favourite. */
export type VoteOption = { entry_number: number; title: string; choice: number | null };

/** The picture everyone votes about, such as a box of chocolates. */
export function VotePicture({ imageKey, name }: { imageKey: string; name: string }) {
  const { t } = useLocale();
  const { client } = useAuth();
  return <MediaGallery client={client} featured mediaKeys={[imageKey]} label={t("Picture of {name}", { name })} />;
}

const samePicks = (a: Picks, b: Picks) => a.length === b.length && a.every((pick, index) => pick === b[index]);

/** Tap options in order of preference; the vote saves itself once every place is taken. */
export function FavouriteBallot({ competitionId, options, onSaved }: {
  competitionId: string;
  options: VoteOption[];
  /** Gets the saved favourites, best first, and returns with them in `options`. */
  onSaved: (picks: Picks) => void;
}) {
  const { t } = useLocale();
  const { client } = useAuth();
  const saved = savedPicks(options);
  // Only unsaved changes: otherwise the saved vote shows, also when changed on another device.
  const [draft, setDraft] = useState<Picks | null>(null);
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const dismissToast = useCallback(() => setToast(null), []);
  const notify = (text: string, tone: ToastMessage["tone"]) => setToast((current) => ({ id: (current?.id ?? 0) + 1, text, tone }));
  const picks = draft ?? saved;
  const chosen = picks.filter((pick) => pick !== null).length;
  const full = chosen === picks.length;
  const hasVote = saved.every((pick) => pick !== null);

  async function choose(option: number) {
    if (saving) return;
    const next = togglePick(picks, option);
    if (next === picks) return;
    if (samePicks(next, saved)) {
      setDraft(null);
      return;
    }
    setDraft(next);
    if (next.includes(null)) return;
    setSaving(true);
    try {
      const { error } = await client.rpc("save_favourites", { p_competition_id: competitionId, p_entry_numbers: next });
      if (error) throw error;
      notify(t("Vote saved"), "success");
      onSaved(next);
      setDraft(null);
    } catch (failure) {
      // The last place opens again, so choosing it retries.
      setDraft(next.map((pick) => (pick === option ? null : pick)));
      notify(t("Couldn't save your vote: {error}", { error: t(failureMessage(failure)) }), "error");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-3">
      <p className="text-sm text-slate-600">{t("Tap your favourite first. Your vote saves once every place is taken.")}</p>
      <ul className="grid gap-2 sm:grid-cols-2" aria-busy={saving}>
        {options.map((option) => {
          const place = picks.indexOf(option.entry_number) + 1;
          return (
            <li key={option.entry_number}>
              <button
                type="button"
                aria-pressed={place > 0}
                aria-label={place ? t("{option}, place {place}", { option: option.title, place }) : option.title}
                disabled={full && !place}
                onClick={() => void choose(option.entry_number)}
                className={`flex min-h-12 w-full cursor-pointer items-center gap-3 rounded-xl border px-3 py-2 text-left font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 disabled:cursor-default ${place
                  ? "border-indigo-600 bg-indigo-50 text-slate-900"
                  : "border-slate-200 text-slate-900 enabled:hover:border-indigo-400 enabled:hover:bg-indigo-50 disabled:text-slate-600"}`}
              >
                <span aria-hidden className={`flex size-8 shrink-0 items-center justify-center rounded-full border font-semibold tabular-nums ${place
                  ? "border-indigo-600 bg-indigo-600 text-white" : "border-slate-300"}`}>{place || ""}</span>
                <span className="min-w-0 break-words">{option.title}</span>
              </button>
            </li>
          );
        })}
      </ul>
      <p role="status" className="flex items-center gap-2 text-sm font-semibold text-slate-900">
        {full && !saving && <Icon name="done" className="size-4 shrink-0 text-emerald-700" />}
        <span>{t(saving ? "Saving…"
          : full ? "Your vote is saved. To change it, tap a choice to remove it and then tap another."
            : hasVote ? "{chosen} of {total} chosen. Your earlier vote counts until every place is taken."
              : "{chosen} of {total} chosen", { chosen, total: picks.length })}</span>
      </p>
      <Toast toast={toast} onDismiss={dismissToast} />
    </div>
  );
}

/** The options in order, for the admin page. */
export function OptionList({ competitionId, version }: { competitionId: string; version: number }) {
  const { t } = useLocale();
  const { client } = useAuth();
  const [options, setOptions] = useState<VoteOption[]>([]);
  const [failed, setFailed] = useState(false);
  const request = useRef(0);
  useEffect(() => {
    const current = ++request.current;
    void Promise.resolve(client.rpc("get_vote_options", { p_competition_id: competitionId })).then(({ data, error }) => {
      if (current !== request.current) return;
      setFailed(!!error);
      setOptions((data || []) as VoteOption[]);
    }, () => { if (current === request.current) setFailed(true); });
    return () => { request.current += 1; };
  }, [client, competitionId, version]);
  if (failed) return <p role="alert">{t("Unable to load the options. Please try again.")}</p>;
  return (
    <ol className="list-inside list-decimal space-y-1">
      {options.map((option) => <li key={option.entry_number} className="break-words">{option.title}</li>)}
    </ol>
  );
}
