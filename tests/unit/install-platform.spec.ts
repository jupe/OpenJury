import { expect, test } from "@playwright/test";
import { detectInstallPlatform, iosVersion, offersInstallPrompt } from "../../lib/install-platform";

const agents = {
  iphoneSafari: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1",
  iphoneChrome: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1",
  iphoneFirefoxOld: "Mozilla/5.0 (iPhone; CPU iPhone OS 16_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/110.0 Mobile/15E148 Safari/605.1.15",
  iphoneEdge164: "Mozilla/5.0 (iPhone; CPU iPhone OS 16_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.0 EdgiOS/112.0 Mobile/15E148 Safari/605.1.15",
  ipadDesktop: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15",
  samsung: "Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36",
  pixelChrome: "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
  samsungPhoneChrome: "Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
  androidFirefox: "Mozilla/5.0 (Android 14; Mobile; rv:133.0) Gecko/133.0 Firefox/133.0",
  androidEdge: "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36 EdgA/131.0.0.0",
  androidOpera: "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36 OPR/86.0.0.0",
  androidWebView: "Mozilla/5.0 (Linux; Android 14; Pixel 8; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Mobile Safari/537.36",
  facebookIos: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;FBAV/470.0]",
  instagramAndroid: "Mozilla/5.0 (Linux; Android 14; SM-S918B Build/UP1A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0 Mobile Safari/537.36 Instagram 350.0",
  desktopChrome: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  desktopEdge: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0",
  desktopFirefox: "Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0",
};

test("iPhone and iPad: Safari, other browsers by iOS version, and iPads asking for desktop sites", () => {
  expect(detectInstallPlatform({ userAgent: agents.iphoneSafari })).toBe("ios-safari");
  expect(detectInstallPlatform({ userAgent: agents.iphoneChrome })).toBe("ios-other");
  expect(detectInstallPlatform({ userAgent: agents.iphoneEdge164 })).toBe("ios-other");
  expect(detectInstallPlatform({ userAgent: agents.iphoneFirefoxOld })).toBe("ios-old");
  expect(detectInstallPlatform({ userAgent: agents.ipadDesktop, platform: "MacIntel", maxTouchPoints: 5 })).toBe("ios-safari");
  expect(iosVersion(agents.iphoneEdge164)).toBe(16.04);
  expect(iosVersion(agents.desktopChrome)).toBeNull();
});

test("Android: Samsung Internet, Chrome on any phone, and browsers that cannot install", () => {
  expect(detectInstallPlatform({ userAgent: agents.samsung })).toBe("samsung");
  expect(detectInstallPlatform({ userAgent: agents.pixelChrome })).toBe("android-chrome");
  expect(detectInstallPlatform({ userAgent: agents.samsungPhoneChrome })).toBe("android-chrome");
  for (const ua of [agents.androidFirefox, agents.androidEdge, agents.androidOpera]) {
    expect(detectInstallPlatform({ userAgent: ua })).toBe("android-other");
  }
});

test("in-app browsers on either phone are sent to a real browser", () => {
  for (const ua of [agents.facebookIos, agents.instagramAndroid, agents.androidWebView]) {
    expect(detectInstallPlatform({ userAgent: ua })).toBe("in-app");
  }
});

test("computers: Chrome and Edge, Safari on a Mac, and the rest", () => {
  expect(detectInstallPlatform({ userAgent: agents.desktopChrome })).toBe("desktop-chromium");
  expect(detectInstallPlatform({ userAgent: agents.desktopEdge })).toBe("desktop-chromium");
  expect(detectInstallPlatform({ userAgent: agents.ipadDesktop, platform: "MacIntel", maxTouchPoints: 0 })).toBe("desktop-safari");
  expect(detectInstallPlatform({ userAgent: agents.desktopFirefox })).toBe("other");
  expect(detectInstallPlatform({ userAgent: "" })).toBe("other");
});

test("only Chromium-based browsers offer their own install prompt", () => {
  expect(offersInstallPrompt("android-chrome")).toBe(true);
  expect(offersInstallPrompt("samsung")).toBe(true);
  expect(offersInstallPrompt("desktop-chromium")).toBe(true);
  expect(offersInstallPrompt("ios-safari")).toBe(false);
  expect(offersInstallPrompt("in-app")).toBe(false);
});
