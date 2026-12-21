"use client";

import { useSyncExternalStore } from "react";
import { isHomeScreen } from "@/lib/push-client";
import { promptInstall, useInstallPrompt } from "@/lib/install-prompt";
import Button from "@/components/Button";
import { useLocale } from "@/lib/i18n";
import { detectInstallPlatform, offersInstallPrompt, type InstallPlatform } from "@/lib/install-platform";

const SIGN_IN = "Open OpenJury from your Home Screen and sign in. Use the sign-in code from your email inside the app.";

/** The steps for each platform, as messages for t(). */
const STEPS: Record<InstallPlatform, string[]> = {
  "ios-safari": [
    "Tap Share (the square with an upward arrow), then Add to Home Screen. You may need to scroll down.",
    "Keep Open as Web App enabled if shown, then tap Add.",
    SIGN_IN,
  ],
  "ios-other": [
    "Tap Share in the address bar or the browser menu, then Add to Home Screen. You may need to scroll down.",
    "Tap Add to confirm.",
    SIGN_IN,
  ],
  "ios-old": [
    "Open this site in Safari: on this iOS version only Safari can add sites to the Home Screen.",
    "Tap Share (the square with an upward arrow), then Add to Home Screen. You may need to scroll down.",
    SIGN_IN,
  ],
  samsung: [
    "Tap the menu (☰) at the bottom, then Add page to → Home screen.",
    "Tap Add to confirm.",
    SIGN_IN,
  ],
  "android-chrome": [
    "Tap the three-dot menu (⋮), then Add to Home screen or Install app.",
    "Choose Install if offered, then confirm Install or Add.",
    SIGN_IN,
  ],
  "android-other": [
    "This browser cannot install OpenJury. Open this site in Chrome or Samsung Internet.",
    "Tap the browser menu, then Add to Home screen or Install app.",
    SIGN_IN,
  ],
  "in-app": [
    "This app's built-in browser cannot install OpenJury. Open the menu (⋯ or ⋮) and choose Open in browser.",
    "In the browser, follow the steps shown there to add OpenJury to your Home Screen.",
  ],
  "desktop-chromium": [
    "Click the install icon at the right end of the address bar, or open the browser menu and choose Install OpenJury.",
  ],
  "desktop-safari": [
    "Choose File → Add to Dock.",
  ],
  other: [],
};

const HEADINGS: Record<InstallPlatform, string> = {
  "ios-safari": "Safari on iPhone / iPad",
  "ios-other": "This browser on iPhone / iPad",
  "ios-old": "iPhone / iPad",
  samsung: "Samsung Internet",
  "android-chrome": "Chrome on Android",
  "android-other": "This browser on Android",
  "in-app": "In-app browser",
  "desktop-chromium": "This computer",
  "desktop-safari": "This Mac",
  other: "",
};

const noop = () => () => {};
const detect = () => detectInstallPlatform(navigator);

export function useInstallPlatform() {
  return useSyncExternalStore<InstallPlatform | null>(noop, detect, () => null);
}
const subscribeDisplayMode = (listener: () => void) => {
  const query = window.matchMedia("(display-mode: standalone)");
  query.addEventListener("change", listener);
  return () => query.removeEventListener("change", listener);
};

/** Steps for adding OpenJury to the Home Screen, for this device first. */
export default function InstallGuide({ headingLevel = 2 }: { headingLevel?: 1 | 2 }) {
  const { t } = useLocale();
  // The server cannot see the device: it renders the guides for both phones.
  const platform = useInstallPlatform();
  const installed = useSyncExternalStore(subscribeDisplayMode, isHomeScreen, () => false);
  const { available, installed: justInstalled } = useInstallPrompt();

  if (installed || justInstalled) return null;

  const Heading = headingLevel === 1 ? "h1" : "h2";
  const tailored = platform && STEPS[platform].length > 0 ? platform : null;
  const phoneGuides = (
    <div className="grid gap-6 sm:grid-cols-2">
      <Steps heading="iPhone / iPad" steps={["Open this site in Safari.", ...STEPS["ios-safari"]]} t={t} />
      <Steps heading="Android" steps={["Open this site in Chrome.", ...STEPS["android-chrome"]]} t={t} />
    </div>
  );
  // Desktop visitors usually want the phone steps, so those stay open there.
  const otherDevicesOpen = !tailored || platform === "desktop-chromium" || platform === "desktop-safari";

  return (
    <section aria-labelledby="home-screen-guide" data-platform={platform ?? undefined}
      className="app-card space-y-4 rounded-2xl border border-slate-200 bg-white p-4 sm:p-6">
      <Heading id="home-screen-guide" className={headingLevel === 1 ? "text-3xl font-bold" : "text-xl font-semibold"}>{t("Add OpenJury to your Home Screen")}</Heading>
      <p>{t("Install OpenJury for an app-like experience. No app store download is needed.")}</p>
      {tailored ? (
        <>
          {available && offersInstallPrompt(tailored) && (
            <Button onClick={() => void promptInstall()}>{t("Install OpenJury")}</Button>
          )}
          <Steps heading={HEADINGS[tailored]} steps={STEPS[tailored]} t={t}
            intro={available && offersInstallPrompt(tailored) ? t("Or install it from the browser menu:") : undefined} />
          <details open={otherDevicesOpen} className="space-y-3">
            <summary className="min-h-11 cursor-pointer py-2.5 font-semibold">{t("Other devices")}</summary>
            {phoneGuides}
          </details>
        </>
      ) : phoneGuides}
      <p>{t("For notifications, open Profile → Enable notifications, then choose Allow notifications. iPhone and iPad require iOS/iPadOS 16.4 or later; Android requires a supported browser such as Chrome. Notifications require HTTPS and are unavailable in the demo.")}</p>
    </section>
  );
}

function Steps({ heading, steps, intro, t }: {
  heading: string;
  steps: string[];
  intro?: string;
  t: (message: string) => string;
}) {
  return (
    <div className="space-y-3">
      <h3 className="font-semibold">{t(heading)}</h3>
      {intro && <p>{intro}</p>}
      <ol className="list-decimal space-y-2 pl-5">
        {steps.map((step) => <li key={step}>{t(step)}</li>)}
      </ol>
    </div>
  );
}
