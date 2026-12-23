import { expect, test } from "@playwright/test";
import { favouriteCount, optionsProblem, parseOptions, savedPicks, togglePick } from "../../lib/favourites";

test("three favourites are chosen, or one fewer than there are options", () => {
  expect([2, 3, 4, 15].map(favouriteCount)).toEqual([1, 2, 3, 3]);
});

test("taps fill the best open place, and a removed choice leaves its place open", () => {
  let picks = [7, 2, 9].reduce(togglePick, [null, null, null]);
  expect(picks).toEqual([7, 2, 9]);
  expect(togglePick(picks, 4)).toBe(picks);
  picks = togglePick(picks, 7);
  expect(picks).toEqual([null, 2, 9]);
  expect(togglePick(picks, 4)).toEqual([4, 2, 9]);
});

test("a saved vote comes back in order", () => {
  expect(savedPicks([{ entry_number: 1, choice: 3 }, { entry_number: 2, choice: null }, { entry_number: 3, choice: 1 }, { entry_number: 4, choice: 2 }]))
    .toEqual([3, 4, 1]);
});

test("options are read one per line and checked before saving", () => {
  expect(parseOptions(" Mint \r\n\nToffee\n")).toEqual(["Mint", "Toffee"]);
  expect(optionsProblem(["Mint", "Toffee"])).toBeNull();
  expect(optionsProblem(["Mint"])).toBe("Add 2 to 50 options");
  expect(optionsProblem(["Mint", "MINT"])).toBe("Option names must be unique");
  expect(optionsProblem(["Mint", "x".repeat(101)])).toBe("Option names must contain 1 to 100 characters");
});
