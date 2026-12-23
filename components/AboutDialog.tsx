"use client";

import { useId, type Ref } from "react";
import IconButton from "@/components/IconButton";
import { useLocale } from "@/lib/i18n";

/** What OpenJury is, with a link to the project. Open it with showModal() on the ref. */
export default function AboutDialog({ ref }: { ref: Ref<HTMLDialogElement> }) {
  const { t } = useLocale();
  const titleId = useId();
  return (
    <dialog ref={ref} aria-labelledby={titleId}
      className="app-dialog m-auto w-[min(28rem,calc(100vw-2rem))] rounded-2xl p-5 shadow-xl">
      <div className="flex items-center justify-between gap-3">
        <h2 id={titleId} className="text-lg font-semibold">{t("About OpenJury")}</h2>
        <IconButton icon="cancel" aria-label={t("Close")} onClick={(event) => event.currentTarget.closest("dialog")?.close()} />
      </div>
      <p className="mt-2 text-slate-600">{t("Competitions and blind voting for communities.")}</p>
      <a href="https://github.com/jupe/OpenJury"
        className="mt-4 inline-flex min-h-11 items-center font-semibold text-indigo-700 underline underline-offset-4">
        {t("View project on GitHub")} <span aria-hidden="true" className="ml-1">↗</span>
      </a>
    </dialog>
  );
}
