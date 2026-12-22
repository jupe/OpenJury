"use client";

import { useEffect, useSyncExternalStore } from "react";
import Card from "@/components/Card";
import IconButton from "@/components/IconButton";
import InstallOffer from "@/components/InstallOffer";
import { useLocale } from "@/lib/i18n";
import { dismissInstallOffer, noteInstallTrigger } from "@/lib/install-timing";

// Set once an account is created from an invite link; the tip shows once and
// disappears for good when dismissed.
const KEY = "openjury:install-tip";

export function offerInstallTip(username: string) {
  try {
    window.localStorage.setItem(KEY, username);
  } catch {
    // Without storage the tip is simply skipped.
  }
  noteInstallTrigger("account-created");
}

function isRunningAsApp() {
  return window.matchMedia("(display-mode: standalone)").matches ||
    (window.navigator as Navigator & { standalone?: boolean }).standalone === true;
}

const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

function storedUsername() {
  try {
    return window.localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

function forget() {
  try {
    window.localStorage.removeItem(KEY);
  } catch {}
  listeners.forEach((listener) => listener());
}

/** After signing up in the browser: how to keep using OpenJury as a Home Screen app. */
export default function InstallTip() {
  const { t } = useLocale();
  const stored = useSyncExternalStore(subscribe, storedUsername, () => null);
  const installed = useSyncExternalStore(subscribe, isRunningAsApp, () => false);

  useEffect(() => {
    // The installed app keeps its own sign-in; nothing to suggest there.
    if (installed && stored) forget();
  }, [installed, stored]);

  const username = installed ? null : stored;
  const dismiss = () => {
    // The tip already offered installing: the general offer waits its turn.
    dismissInstallOffer();
    forget();
  };

  // Without the tip, the general offer appears once it is due.
  if (!username) return installed ? null : <InstallOffer />;
  return (
    <Card title={t("Use OpenJury as an app")}
      action={<IconButton icon="cancel" aria-label={t("Dismiss tip")} onClick={dismiss} />}>
      <p>{t("Your account is ready. Add OpenJury to your Home Screen to open it like an app.")}</p>
      <ul className="list-disc space-y-1 pl-5">
        <li>iPhone / iPad: {t("Tap Share (the square with an upward arrow), then Add to Home Screen. You may need to scroll down.")}</li>
        <li>Android: {t("Tap the three-dot menu (⋮), then Add to Home screen or Install app.")}</li>
      </ul>
      <p>{t("The app keeps its own sign-in: open it and choose Sign in with username, then use @{username} and your password.", { username })}</p>
    </Card>
  );
}
