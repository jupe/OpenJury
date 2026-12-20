// Link previews are rendered on the server, outside the client-side locale
// provider, so their few strings live here rather than in lib/i18n.tsx.
export const invitePreviewText = {
  en: {
    named: (group: string) => `Join ${group} on OpenJury`,
    unnamed: "Join a group on OpenJury",
    description: "Open the link to join the group and take part in its competitions.",
  },
  fi: {
    named: (group: string) => `Liity ryhmään ${group} OpenJuryssa`,
    unnamed: "Liity ryhmään OpenJuryssa",
    description: "Avaa linkki liittyäksesi ryhmään ja osallistuaksesi sen kilpailuihin.",
  },
};

/** The preferred supported language from Accept-Language, Finnish by default. */
export function previewLocale(acceptLanguage: string | null): keyof typeof invitePreviewText {
  const ranked = (acceptLanguage || "").split(",").map((part, index) => {
    const [tag, ...parameters] = part.trim().toLowerCase().split(";");
    const quality = Number(parameters.find((parameter) => parameter.trim().startsWith("q="))?.trim().slice(2) ?? 1);
    return { language: tag.split("-")[0], quality: Number.isFinite(quality) ? quality : 0, index };
  }).filter((entry) => entry.language && entry.quality > 0)
    .sort((a, b) => b.quality - a.quality || a.index - b.index);
  const match = ranked.find((entry) => entry.language in invitePreviewText);
  return match ? match.language as keyof typeof invitePreviewText : "fi";
}

/**
 * The preview's language: the group's own language when the group has one,
 * since the link is shared with its members; otherwise the request's.
 */
export function invitePreviewLocale(groupLocale: unknown, acceptLanguage: string | null): keyof typeof invitePreviewText {
  return groupLocale === "en" || groupLocale === "fi" ? groupLocale : previewLocale(acceptLanguage);
}
