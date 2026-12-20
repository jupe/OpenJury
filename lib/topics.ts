/** Competition topics; each picks the illustrated banner on cards and pages. */
export const topics = ["photography", "baking", "music", "code", "crafts", "other"] as const;

export type Topic = (typeof topics)[number];

export const topicLabels: Record<Topic, string> = {
  photography: "Photography",
  baking: "Baking and food",
  music: "Music and karaoke",
  code: "Code and hackathons",
  crafts: "Crafts",
  other: "Other",
};

/** A stored topic, or "other" for a missing or unknown one. */
export function topicOf(value: string | null | undefined): Topic {
  return (topics as readonly string[]).includes(value ?? "") ? value as Topic : "other";
}
