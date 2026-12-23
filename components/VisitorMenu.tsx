"use client";

import { useRef } from "react";
import AboutDialog from "@/components/AboutDialog";
import IconButton from "@/components/IconButton";
import LanguageSelect from "@/components/LanguageSelect";
import { WhatsNewLink } from "@/components/WhatsNew";
import { useLocale } from "@/lib/i18n";

/** Header controls where there is no account menu to hold them: what's new, about, and language. */
export default function VisitorMenu() {
  const { t } = useLocale();
  const aboutDialog = useRef<HTMLDialogElement>(null);
  return (
    <div className="flex items-center gap-2 max-[479px]:gap-0">
      <WhatsNewLink />
      <IconButton icon="info" aria-label={t("About OpenJury")} onClick={() => aboutDialog.current?.showModal()} />
      <AboutDialog ref={aboutDialog} />
      <LanguageSelect compact />
    </div>
  );
}
