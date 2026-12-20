import { expect, test } from "@playwright/test";
import { podiumDetail } from "../../lib/podium";

const t = (message: string, values?: Record<string, number>) =>
  message.replace(/\{(\w+)\}/g, (placeholder, name: string) => String(values?.[name] ?? placeholder));

test("leaderboard details use singular forms for one and leave out wins when there are none", () => {
  expect(podiumDetail({ gold: 1, silver: 0, bronze: 0 }, t)).toBe("1 win · 1 podium finish");
  expect(podiumDetail({ gold: 2, silver: 1, bronze: 1 }, t)).toBe("2 wins · 4 podium finishes");
  expect(podiumDetail({ gold: 0, silver: 1, bronze: 0 }, t)).toBe("1 podium finish");
  expect(podiumDetail({ gold: 0, silver: 1, bronze: 2 }, t)).toBe("3 podium finishes");
});
