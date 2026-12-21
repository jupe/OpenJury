"use client";

import { useSyncExternalStore } from "react";

/** The browser's own install offer (Chrome, Edge, Samsung Internet), kept by public/install-prompt.js. */
export type InstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

type InstallWindow = Window & { __openjuryInstallPrompt?: InstallPromptEvent | null; __openjuryInstalled?: boolean };

const EVENT = "openjury:install-prompt";

function subscribe(listener: () => void) {
  window.addEventListener(EVENT, listener);
  return () => window.removeEventListener(EVENT, listener);
}

const current = () => (window as InstallWindow).__openjuryInstallPrompt ?? null;
const installedNow = () => (window as InstallWindow).__openjuryInstalled === true;

/** Shows the browser's install dialog; resolves true once the visitor accepts. */
export async function promptInstall() {
  const prompt = current();
  if (!prompt) return false;
  // An offer can be shown only once.
  (window as InstallWindow).__openjuryInstallPrompt = null;
  await prompt.prompt();
  const { outcome } = await prompt.userChoice;
  if (outcome === "accepted") (window as InstallWindow).__openjuryInstalled = true;
  window.dispatchEvent(new Event(EVENT));
  return outcome === "accepted";
}

/** Whether the browser has offered installing, and whether it was just installed. */
export function useInstallPrompt() {
  const available = useSyncExternalStore(subscribe, () => current() !== null, () => false);
  const installed = useSyncExternalStore(subscribe, installedNow, () => false);
  return { available, installed };
}
