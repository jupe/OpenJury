"use client";

import { useId, type Ref } from "react";
import Button from "@/components/Button";
import { useLocale } from "@/lib/i18n";

/** What OpenJury is, with a link to the project. Open it with showModal() on the ref. */
export default function AboutDialog({ ref }: { ref: Ref<HTMLDialogElement> }) {
  const { t } = useLocale();
  const titleId = useId();
  return (
    // The content fills the dialog, so a click on the dialog itself is on its backdrop.
    <dialog ref={ref} aria-labelledby={titleId}
      onClick={(event) => { if (event.target === event.currentTarget) event.currentTarget.close(); }}
      className="app-dialog m-auto w-[min(28rem,calc(100vw-2rem))] rounded-2xl p-0 shadow-xl">
      <div className="p-5">
        <h2 id={titleId} className="text-lg font-semibold">{t("About OpenJury")}</h2>
        <p className="mt-2 text-slate-600">{t("Competitions and blind voting for communities.")}</p>
        <a href="https://github.com/jupe/OpenJury"
          className="mt-4 inline-flex min-h-11 items-center font-semibold text-indigo-700 underline underline-offset-4">
          {t("View project on GitHub")} <span aria-hidden="true" className="ml-1">↗</span>
        </a>
        <Button className="mt-4 w-full" onClick={(event) => event.currentTarget.closest("dialog")?.close()}>{t("Close")}</Button>
      </div>
    </dialog>
  );
}
