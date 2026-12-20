"use client";

import TopicBanner from "@/components/TopicBanner";
import { useLocale } from "@/lib/i18n";
import { topicLabels, topicOf, type Topic } from "@/lib/topics";

const groups: { label: string; themes: Topic[] }[] = [
  { label: "Subjects", themes: ["photography", "baking", "music", "code", "crafts"] },
  { label: "Seasons and holidays", themes: ["spring", "summer", "autumn", "winter", "christmas"] },
];

/** The competition theme picker, with a preview of the banner it draws. */
export default function ThemeSelect({ value, onChange }: { value: Topic; onChange: (theme: Topic) => void }) {
  const { t } = useLocale();
  return (
    <div>
      <label className="block">{t("Competition theme")}
        <select value={value} onChange={(event) => onChange(topicOf(event.target.value))} className="mt-1 block w-full rounded border border-slate-300 p-2">
          {groups.map((group) => (
            <optgroup key={group.label} label={t(group.label)}>
              {group.themes.map((theme) => <option key={theme} value={theme}>{t(topicLabels[theme])}</option>)}
            </optgroup>
          ))}
          <option value="other">{t(topicLabels.other)}</option>
        </select>
      </label>
      <TopicBanner topic={value} className="theme-preview mt-2" />
    </div>
  );
}
