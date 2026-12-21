"use client";

import Button, { ButtonLink } from "@/components/Button";
import Card from "@/components/Card";
import IconButton from "@/components/IconButton";
import InstallGuide, { useInstallPlatform } from "@/components/InstallGuide";
import Link from "next/link";
import { useLocale } from "@/lib/i18n";
import { offersInstallPrompt } from "@/lib/install-platform";
import { promptInstall, useInstallPrompt } from "@/lib/install-prompt";
import { useInstallOffer } from "@/lib/install-timing";
import { isHomeScreen } from "@/lib/push-client";
import { useSyncExternalStore } from "react";

const noop = () => () => {};

/**
 * Offers installing OpenJury once the visitor has a reason to come back (see
 * lib/install-timing.ts). One tap installs where the browser allows it.
 */
export default function InstallOffer() {
  const { t } = useLocale();
  const [offered, dismiss] = useInstallOffer();
  const platform = useInstallPlatform();
  const { available, installed } = useInstallPrompt();
  const homeScreen = useSyncExternalStore(noop, isHomeScreen, () => true);

  if (!offered || installed || homeScreen || !platform) return null;
  const oneTap = available && offersInstallPrompt(platform);
  return (
    <Card title={t("Install OpenJury")}
      action={<IconButton icon="cancel" aria-label={t("Not now")} onClick={dismiss} />}>
      <p>{t("Open OpenJury from your Home Screen like an app, with notifications for your competitions.")}</p>
      {oneTap
        ? <Button onClick={() => void promptInstall()}>{t("Install")}</Button>
        : <ButtonLink href="/install">{t("Show me how")}</ButtonLink>}
    </Card>
  );
}

/** The way to the install steps, always there outside the installed app. */
export function InstallLink() {
  const { t } = useLocale();
  const homeScreen = useSyncExternalStore(noop, isHomeScreen, () => true);
  if (homeScreen) return null;
  return (
    <p>
      <Link href="/install" className="inline-flex min-h-11 items-center font-semibold text-indigo-700 hover:underline">{t("Install the app")}</Link>
    </p>
  );
}

/** The welcome page: the full steps for a returning visitor, a link on a first visit. */
export function WelcomeInstall() {
  const [offered] = useInstallOffer();
  return offered ? <InstallGuide /> : <InstallLink />;
}
