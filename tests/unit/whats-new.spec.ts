import { expect, test } from "@playwright/test";
import { hasUnreadUpdates, updateNotes, validateUpdateNotes, type UpdateNote } from "../../lib/whats-new";

const note: UpdateNote = {
  id: "2026-12-20-test-update", date: "2026-12-20", notify: false,
  en: { title: "A useful improvement", body: "Try the improved experience." },
  fi: { title: "Hyödyllinen parannus", body: "Kokeile parannettua toimintoa." },
};

test("the curated file is valid and unread state tracks every ID, including backdated notes", () => {
  expect(updateNotes.length).toBeGreaterThan(0);
  expect(hasUnreadUpdates([])).toBe(true);
  expect(hasUnreadUpdates(updateNotes.map((entry) => entry.id))).toBe(false);
  expect(hasUnreadUpdates(["unrelated-id"])).toBe(true);
});

test("notes reject duplicate IDs, invalid dates, missing translations and oversized text", () => {
  expect(() => validateUpdateNotes([note, note])).toThrow("Invalid");
  for (const invalid of [
    { ...note, id: "../unsafe" },
    { ...note, date: "2026-02-30" },
    { ...note, date: "20-12-2026" },
    { ...note, fi: { title: "", body: "Text" } },
    { ...note, en: { title: "x".repeat(121), body: "Text" } },
    { ...note, en: { title: "Title", body: "x".repeat(2001) } },
  ]) expect(() => validateUpdateNotes([invalid])).toThrow("Invalid");
  const older = { ...note, id: "2026-12-19-older", date: "2026-12-19" };
  expect(validateUpdateNotes([older, note]).map((entry) => entry.id)).toEqual([note.id, older.id]);
});
