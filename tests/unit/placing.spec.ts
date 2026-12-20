import { expect, test } from "@playwright/test";
import { ordinal, placeMessage } from "../../lib/placing";

test("places read as words for the podium and as ordinals after it, with no entry count", () => {
  expect(placeMessage(1, "en")).toEqual({ message: "You won!" });
  expect(placeMessage(3, "en")).toEqual({ message: "You placed 3rd" });
  expect(placeMessage(22, "en")).toEqual({ message: "You placed {place}", values: { place: "22nd" } });
  expect([4, 11, 12, 13, 21, 101, 111].map((n) => ordinal(n, "en"))).toEqual(["4th", "11th", "12th", "13th", "21st", "101st", "111th"]);
  expect(ordinal(5, "fi")).toBe("5.");
});
