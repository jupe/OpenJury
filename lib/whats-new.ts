import content from "./whats-new.json";

export type UpdateNote = {
  id: string;
  date: string;
  notify: boolean;
  en: { title: string; body: string };
  fi: { title: string; body: string };
};

/** Validate the agent-maintained file before either displaying or publishing it. */
export function validateUpdateNotes(notes: UpdateNote[]): UpdateNote[] {
  const ids = new Set<string>();
  for (const note of notes) {
    if (!/^\d{4}-\d{2}-\d{2}-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(note.id)
      || ids.has(note.id) || !/^\d{4}-\d{2}-\d{2}$/.test(note.date)
      || !Number.isFinite(Date.parse(note.date))
      || new Date(note.date).toISOString().slice(0, 10) !== note.date
      || typeof note.notify !== "boolean"
      || [note.en, note.fi].some((text) => !text || typeof text.title !== "string"
        || !text.title.trim() || text.title.length > 120 || typeof text.body !== "string"
        || !text.body.trim() || text.body.length > 2000)) {
      throw new Error(`Invalid What's new entry: ${note.id}`);
    }
    ids.add(note.id);
  }
  return [...notes].sort((a, b) => b.date.localeCompare(a.date));
}

export const updateNotes = validateUpdateNotes(content);

export function hasUnreadUpdates(seen: readonly string[]) {
  return updateNotes.some((note) => !seen.includes(note.id));
}
