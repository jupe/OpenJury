/**
 * Which Home Screen installation steps fit this device and browser. Pure, so
 * it can be unit-tested with recorded user agents.
 */
export type InstallPlatform =
  /** Safari on iPhone or iPad: Share → Add to Home Screen. */
  | "ios-safari"
  /** Chrome, Edge or Firefox on iOS 16.4 or later: their own Share menu adds to the Home Screen. */
  | "ios-other"
  /** Another browser on iOS before 16.4: only Safari can add to the Home Screen. */
  | "ios-old"
  /** Samsung Internet: ☰ → Add page to → Home screen, or its own install prompt. */
  | "samsung"
  /** Chrome on Android (Pixel and most other phones): ⋮ → Install app. */
  | "android-chrome"
  /** Firefox, Opera, Edge and other Android browsers: open in Chrome or Samsung Internet. */
  | "android-other"
  /** A social or messaging app's built-in browser, which cannot install sites. */
  | "in-app"
  /** Chrome or Edge on a computer: the install icon in the address bar. */
  | "desktop-chromium"
  /** Safari on a Mac: File → Add to Dock. */
  | "desktop-safari"
  /** Anything else, such as Firefox on a computer. */
  | "other";

export type DeviceInfo = {
  userAgent: string;
  platform?: string;
  maxTouchPoints?: number;
};

const IN_APP = /FBAN|FBAV|FB_IAB|Instagram|LinkedInApp|Line\/|Twitter|Snapchat|TikTok|musical_ly|BytedanceWebview|Pinterest|MicroMessenger|GSA\/|; wv\)/;

/** The iOS version in a user agent such as "CPU iPhone OS 16_4 like Mac OS X". */
export function iosVersion(userAgent: string): number | null {
  const match = /OS (\d+)[_.](\d+)/.exec(userAgent);
  return match ? Number(match[1]) + Number(match[2]) / 100 : null;
}

export function detectInstallPlatform({ userAgent: ua, platform = "", maxTouchPoints = 0 }: DeviceInfo): InstallPlatform {
  // iPadOS asks for desktop sites, so an iPad reads as a Mac with a touch screen.
  const ios = /iPad|iPhone|iPod/.test(ua) || (platform === "MacIntel" && maxTouchPoints > 1);
  if (IN_APP.test(ua)) return "in-app";
  if (ios) {
    if (!/CriOS|FxiOS|EdgiOS|OPiOS|OPT\/|YaBrowser|DuckDuckGo/.test(ua)) return "ios-safari";
    const version = iosVersion(ua);
    // An iPad in desktop mode hides its version; such iPads run iPadOS 13 or later.
    return version === null || version >= 16.04 ? "ios-other" : "ios-old";
  }
  if (/Android/i.test(ua)) {
    if (/SamsungBrowser/.test(ua)) return "samsung";
    if (/Firefox|OPR\/|Opera|EdgA\/|YaBrowser|UCBrowser|MiuiBrowser|HuaweiBrowser|HeyTapBrowser|VivoBrowser/.test(ua)) return "android-other";
    if (/Chrome\//.test(ua)) return "android-chrome";
    return "android-other";
  }
  if (/Firefox\//.test(ua)) return "other";
  if (/Chrome\/|Edg\//.test(ua) && !/OPR\//.test(ua)) return "desktop-chromium";
  if (/Macintosh/.test(ua) && /Version\/\d+.*Safari\//.test(ua)) return "desktop-safari";
  return "other";
}

/** Whether this platform's browser can offer its own install prompt (beforeinstallprompt). */
export function offersInstallPrompt(platform: InstallPlatform) {
  return platform === "android-chrome" || platform === "samsung" || platform === "desktop-chromium";
}
