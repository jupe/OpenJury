import { expect, test, type Page } from "./fixtures";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QRCodeSVG } from "qrcode.react";

const supabaseURL = "https://foundation.supabase.co";
const groupId = "11111111-1111-4111-8111-111111111111";
const secondId = "22222222-2222-4222-8222-222222222222";
const userId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

function session(user = userId, email = "member@example.com") {
  return {
    access_token: `test-token-${user}`,
    refresh_token: "test-refresh",
    token_type: "bearer",
    expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    user: { id: user, email, aud: "authenticated", role: "authenticated", app_metadata: {}, user_metadata: {}, created_at: "2026-01-01T00:00:00Z" },
  };
}

async function configure(page: Page, signedIn = false, passwordSignIn = false, providers: string[] = []) {
  await page.route("**/runtime-config.js", (route) => route.fulfill({
    contentType: "application/javascript",
    headers: { "Cache-Control": "no-store" },
    body: `window.__OPENJURY_CONFIG__ = ${JSON.stringify({
      SUPABASE_URL: supabaseURL, SUPABASE_ANON_KEY: "public-test-anon", PASSWORD_SIGN_IN: passwordSignIn,
      AUTH_GOOGLE_ENABLED: providers.includes("google"),
      AUTH_FACEBOOK_ENABLED: providers.includes("facebook"),
      AUTH_GITHUB_ENABLED: providers.includes("github"),
    })};`,
  }));
  await page.route(`${supabaseURL}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/auth/v1/logout") return route.fulfill({ status: 204 });
    if (path === "/auth/v1/health") return route.fulfill({ json: { name: "GoTrue" } });
    if (path === "/auth/v1/otp") return route.fulfill({ json: {} });
    if (path === "/auth/v1/token") return route.fulfill({ json: session(userId, "admin@openjury.test") });
    if (path === "/auth/v1/user") return route.fulfill({ json: session().user });
    if (path === "/rest/v1/groups") {
      const id = new URL(route.request().url()).searchParams.get("id");
      return route.fulfill({ json: id === `eq.${secondId}` ? [] : [{ id: groupId, name: "Baking club" }] });
    }
    if (path === "/rest/v1/group_members") return route.fulfill({ json: [{ role: "admin" }] });
    if (path === "/rest/v1/competitions") return route.fulfill({ json: [] });
    if (path === "/rest/v1/categories") return route.fulfill({ json: [] });
    if (path === "/rest/v1/rpc/get_admin_competition_attendees") return route.fulfill({
      json: [{
        user_id: userId,
        display_name: "Alex Baker",
        role: "admin",
        has_submission: true,
        has_voted: false,
      }],
    });
    if (path === "/rest/v1/rpc/get_admin_competition_participation_progress") return route.fulfill({
      json: [{
        joined_count: 1,
        participant_count: 0,
        submitted_count: 0,
        complete_ballot_count: 0,
        eligible_voter_count: 0,
      }],
    });
    if (path === "/rest/v1/rpc/get_my_pending_competition_start_emails") return route.fulfill({ json: false });
    if (path === "/rest/v1/rpc/get_group_competition_progress") return route.fulfill({ json: [] });
    return route.fulfill({ status: 400, json: { message: `Unexpected endpoint: ${path}` } });
  });
  if (signedIn) {
    await page.addInitScript((value) => {
      localStorage.setItem("sb-foundation-auth-token", JSON.stringify(value));
    }, session());
  }
}

async function configureAppMode(page: Page, mode: "standalone" | "ios" = "standalone") {
  await page.addInitScript((mode) => {
    if (mode === "ios") {
      Object.defineProperty(navigator, "standalone", { value: true });
      return;
    }
    const matchMedia = window.matchMedia.bind(window);
    window.matchMedia = (query) => {
      const media = matchMedia(query);
      if (query === "(display-mode: standalone)") Object.defineProperty(media, "matches", { value: true });
      return media;
    };
  }, mode);
}

test("social login is absent by default @mobile", async ({ page }) => {
  await configure(page);
  await page.goto("/dashboard");
  await expect(page.getByRole("button", { name: "Send sign-in link", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: /^Sign in with (Google|Facebook|GitHub)$/ })).toHaveCount(0);
});

test("deployments can enable a subset of social login providers @mobile", async ({ page }) => {
  await configure(page, false, false, ["google", "github"]);
  await page.goto("/dashboard");
  await expect(page.getByRole("button", { name: "Sign in with Google", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign in with GitHub", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign in with Facebook", exact: true })).toHaveCount(0);
  await expect(page.getByText(/If your service uses a different email/)).toBeVisible();
  const google = page.getByRole("button", { name: "Sign in with Google", exact: true });
  const github = page.getByRole("button", { name: "Sign in with GitHub", exact: true });
  for (const button of [google, github]) {
    await expect(button.locator('svg[aria-hidden="true"]')).toBeVisible();
    await expect(button).toHaveAttribute("type", "button");
  }
  const googleBox = (await google.boundingBox())!;
  const githubBox = (await github.boundingBox())!;
  const emailBox = (await page.getByLabel("Email address", { exact: true }).boundingBox())!;
  expect(githubBox.y).toBeGreaterThanOrEqual(googleBox.y + googleBox.height);
  expect(githubBox.x).toBe(googleBox.x);
  expect(githubBox.width).toBe(googleBox.width);
  expect(googleBox.width).toBe(emailBox.width);
  expect(googleBox.height).toBeGreaterThanOrEqual(48);
  await expectPhoneLayout(page);
});

for (const [provider, name] of [["google", "Google"], ["facebook", "Facebook"], ["github", "GitHub"]]) {
  test(`${name} social login redirects through Supabase and accepts the existing account session @mobile`, async ({ page }) => {
    await configure(page, false, false, [provider]);
    let authorizeURL: URL | undefined;
    await page.route(`${supabaseURL}/auth/v1/authorize**`, (route) => {
      authorizeURL = new URL(route.request().url());
      const callback = new URL(authorizeURL.searchParams.get("redirect_to")!);
      callback.hash = new URLSearchParams({
        access_token: session().access_token, refresh_token: session().refresh_token,
        token_type: "bearer", expires_in: "3600",
      }).toString();
      return route.fulfill({ contentType: "text/html", body: `<script>window.location.replace(${JSON.stringify(callback.href)})</script>` });
    });
    await page.goto("/dashboard");
    const origin = new URL(page.url()).origin;
    await page.getByRole("button", { name: `Sign in with ${name}`, exact: true }).click();
    await expect(page.getByRole("button", { name: "Account (member@example.com)" })).toBeVisible();
    expect(authorizeURL?.searchParams.get("provider")).toBe(provider);
    expect(authorizeURL?.searchParams.get("redirect_to")).toBe(`${origin}/dashboard`);
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem("sb-foundation-auth-token")!).user.id)).toBe(userId);
    await expect(page).toHaveURL(/\/dashboard#?$/);
  });

  test(`${name} identity linking is authenticated and retains the user ID with a different email @mobile`, async ({ page }) => {
    await configure(page, true, false, [provider]);
    const identity = { id: secondId, identity_id: secondId, user_id: userId, provider, identity_data: { email: "other@example.com" }, created_at: "2026-01-01T00:00:00Z" };
    await page.route(`${supabaseURL}/auth/v1/user`, (route) => route.fulfill({
      json: { ...session().user, identities: [identity] },
    }));
    let linkRequests = 0;
    await page.route(`${supabaseURL}/mock-provider**`, (route) => {
      const callback = new URL(route.request().url()).searchParams.get("callback")!;
      return route.fulfill({ contentType: "text/html", body: `<script>window.location.replace(${JSON.stringify(callback)})</script>` });
    });
    await page.route(`${supabaseURL}/auth/v1/user/identities/authorize**`, (route) => {
      linkRequests++;
      expect(route.request().headers().authorization).toBe(["Bearer", session().access_token].join(" "));
      const url = new URL(route.request().url());
      expect(url.searchParams.get("provider")).toBe(provider);
      const callback = new URL(url.searchParams.get("redirect_to")!);
      expect(callback.pathname).toBe("/profile");
      callback.hash = new URLSearchParams({
        access_token: session().access_token, refresh_token: session().refresh_token,
        token_type: "bearer", expires_in: "3600",
      }).toString();
      return route.fulfill({ json: { url: `${supabaseURL}/mock-provider?callback=${encodeURIComponent(callback.href)}` } });
    });
    await page.goto("/profile");
    await page.getByRole("button", { name: `Link ${name}`, exact: true }).click();
    await expect(page.getByText("Linked", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: `Link ${name}`, exact: true })).toHaveCount(0);
    expect(linkRequests).toBe(1);
    const user = await page.evaluate(() => JSON.parse(localStorage.getItem("sb-foundation-auth-token")!).user);
    expect(user.id).toBe(userId);
    expect(user.email).toBe("member@example.com");
    expect(user.identities[0].identity_data.email).toBe("other@example.com");
  });
}

test("social identity conflicts show an error and never switch or merge accounts", async ({ page }) => {
  await configure(page, true, false, ["google", "github"]);
  await page.route(`${supabaseURL}/auth/v1/user/identities/authorize**`, (route) => route.fulfill({
    status: 422, json: { code: "identity_already_exists", msg: "Identity is already linked to another user" },
  }));
  await page.goto("/profile");
  await page.getByRole("button", { name: "Link GitHub", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Unable to link GitHub" })).toContainText("Identity is already linked to another user");
  await expect(page.getByRole("button", { name: "Link Google", exact: true })).toBeEnabled();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("sb-foundation-auth-token")!).user.id)).toBe(userId);
});

test("social login cancellation displays the callback error and allows retry", async ({ page }) => {
  await configure(page, false, false, ["facebook"]);
  await page.goto("/dashboard#error=access_denied&error_description=Login%20cancelled");
  await expect(page.getByRole("alert").filter({ hasText: "Sign-in failed" })).toContainText("Login cancelled. Please try again.");
  await expect(page.getByRole("button", { name: "Sign in with Facebook", exact: true })).toBeEnabled();
  await expect(page).toHaveURL(/\/dashboard$/);
});

test("social identity linking cancellation retains the original session", async ({ page }) => {
  await configure(page, true, false, ["github"]);
  await page.goto("/profile#error=access_denied&error_code=identity_already_exists&error_description=Linking%20cancelled");
  await expect(page.getByRole("alert").filter({ hasText: "Sign-in failed" })).toContainText("Linking cancelled");
  await expect(page.getByRole("button", { name: "Link GitHub", exact: true })).toBeEnabled();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("sb-foundation-auth-token")!).user.id)).toBe(userId);
  await expect(page).toHaveURL(/\/profile$/);
});

test("social login and linking labels are translated into Finnish @mobile", async ({ page }) => {
  await configure(page, false, false, ["google", "facebook", "github"]);
  await page.addInitScript(() => localStorage.setItem("openjury:locale", "fi"));
  await page.goto("/dashboard");
  await expect(page.getByRole("button", { name: "Kirjaudu palvelulla Google", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Kirjaudu palvelulla Facebook", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Kirjaudu palvelulla GitHub", exact: true })).toBeVisible();
  await configure(page, true, false, ["github"]);
  await page.goto("/profile");
  await expect(page.getByRole("heading", { name: "Yhdistetyt kirjautumispalvelut", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Yhdistä GitHub", exact: true })).toBeVisible();
  await expectPhoneLayout(page);
});

/** Opens a section of a competition's admin page, e.g. "Results"; counts in tab names are ignored. */
async function openAdminTab(page: Page, name: string) {
  const tab = page.getByRole("tablist", { name: /^(Competition admin sections|Kilpailun hallinnan osiot|Group admin sections)$/ })
    .getByRole("tab", { name: new RegExp(`^${name}( \\(\\d+\\)| – .*)?$`) });
  await tab.click();
  await expect(tab).toHaveAttribute("aria-selected", "true");
}

/** Opens the competition page's "Instructions and details" disclosure, closed by default. */
async function openCompetitionInfo(page: Page) {
  const toggle = page.getByRole("button", { name: /^(Instructions and details|Ohjeet ja tiedot)$/ });
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
}

async function expectPhoneLayout(page: Page) {
  const layout = await page.evaluate(() => ({
    fits: document.documentElement.scrollWidth <= window.innerWidth,
    width: window.innerWidth,
    controls: Array.from(document.querySelectorAll("input, select, button, main a, nav a, summary"))
      .map((element) => {
        const box = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return {
          height: box.height,
          width: box.width,
          x: box.x,
          visible: style.visibility !== "hidden" && box.width > 0 && box.height > 0,
          input: element.matches("input, select"),
          textField: element.matches("input:not([type=checkbox]):not([type=radio]):not([type=file]):not([type=hidden]):not([readonly]), textarea:not([readonly])"),
          fontSize: parseFloat(style.fontSize),
        };
      }),
  }));
  expect(layout.fits).toBe(true);
  for (const control of layout.controls.filter((control) => control.visible)) {
    expect(control.height).toBeGreaterThanOrEqual(44);
    expect(control.x).toBeGreaterThanOrEqual(0);
    expect(control.x + control.width).toBeLessThanOrEqual(layout.width);
    if (control.input) expect(control.fontSize).toBeGreaterThanOrEqual(16);
    // Fields people type in must stay usable: full-width phone submit buttons once squeezed one into a sliver.
    if (control.textField) expect(control.width).toBeGreaterThanOrEqual(120);
  }
}

for (const platform of ["ios", "android-app", "android-browser"] as const) {
test(`${platform} notifications request permission only on opt-in and can be disabled @mobile${platform === "ios" ? "" : " @android"}`, async ({ page }) => {
  await configure(page, true);
  const endpoint = platform === "ios" ? "https://web.push.apple.com/test-device" : "https://fcm.googleapis.com/fcm/send/test-device";
  let saved = false;
  let deleted = false;
  await page.route("**/api/push/subscriptions", (route) => {
    if (route.request().method() === "DELETE") {
      expect(route.request().postDataJSON().endpoint).toBe(endpoint);
      deleted = true;
      return route.fulfill({ json: { subscribed: false } });
    }
    if (route.request().method() === "POST") {
      const payload = route.request().postDataJSON();
      expect(payload.locale).toBe("en");
      expect(payload.subscription.endpoint).toBe(endpoint);
      saved = true;
      return route.fulfill({ json: { saved: true } });
    }
    return route.fulfill({ json: { publicKey: Buffer.alloc(65, 1).toString("base64url") } });
  });
  if (platform === "android-app") await configureAppMode(page);
  await page.addInitScript(({ platform, endpoint }) => {
    Object.defineProperty(navigator, "userAgent", { value: platform === "ios" ? "iPhone" : "Android" });
    Object.defineProperty(navigator, "platform", { value: platform === "ios" ? "iPhone" : "Linux armv8l" });
    Object.defineProperty(navigator, "standalone", { value: platform === "ios" });
    let subscribed = false;
    const subscription = {
      endpoint,
      toJSON: () => ({ endpoint, keys: { p256dh: "test", auth: "test" } }),
      unsubscribe: async () => {
        subscribed = false;
        document.documentElement.dataset.unsubscribed = "true";
        return true;
      },
    };
    const worker = {
      pushManager: {
        getSubscription: async () => subscribed ? subscription : null,
        subscribe: async () => { subscribed = true; return subscription; },
      },
    };
    Object.defineProperty(navigator, "serviceWorker", {
      value: { register: async () => worker, ready: Promise.resolve(worker), getRegistration: async () => worker },
    });
    Object.defineProperty(window, "PushManager", { value: class {} });
    Object.defineProperty(window, "Notification", { value: {
      requestPermission: async () => {
        document.documentElement.dataset.permissionRequested = "true";
        return "granted";
      },
    } });
  }, { platform, endpoint });
  await page.goto("/profile");
  await expect(page.getByRole("button", { name: "Enable notifications", exact: true })).toBeVisible();
  expect(await page.locator("html").getAttribute("data-permission-requested")).toBeNull();
  await page.getByRole("button", { name: "Enable notifications", exact: true }).click();
  await expect(page.getByText("Notifications are enabled on this device.")).toBeVisible();
  expect(saved).toBe(true);
  expect(await page.locator("html").getAttribute("data-permission-requested")).toBe("true");
  await page.getByRole("button", { name: "Disable notifications", exact: true }).click();
  await expect(page.getByRole("button", { name: "Enable notifications", exact: true })).toBeVisible();
  expect(deleted).toBe(true);
  expect(await page.locator("html").getAttribute("data-unsubscribed")).toBe("true");
});
}

/** A visitor who was here earlier, long enough ago to count as coming back. */
async function returningVisitor(page: Page) {
  await page.addInitScript(() => localStorage.setItem("openjury:install-offer",
    JSON.stringify({ visits: 1, lastVisit: Date.now() - 24 * 60 * 60 * 1000, engaged: [], dismissedAt: null })));
}

async function withUserAgent(page: Page, userAgent: string) {
  await page.addInitScript((userAgent) => {
    Object.defineProperty(navigator, "userAgent", { value: userAgent });
    Object.defineProperty(navigator, "platform", { value: /iPhone/.test(userAgent) ? "iPhone" : "Linux armv8l" });
    Object.defineProperty(navigator, "maxTouchPoints", { value: 5 });
  }, userAgent);
}

/** Fires the browser's own install offer, as Chrome and Samsung Internet do, and records its use. */
async function offerBrowserInstall(page: Page) {
  await page.evaluate(() => {
    const event = new Event("beforeinstallprompt", { cancelable: true }) as Event & Record<string, unknown>;
    event.prompt = async () => { document.documentElement.dataset.installPrompted = "true"; };
    event.userChoice = Promise.resolve({ outcome: "accepted" });
    window.dispatchEvent(event);
  });
}

test("a first visit to the welcome page links to the install steps instead of showing them @mobile", async ({ page }) => {
  await configure(page);
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Competitions for every community" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Add OpenJury to your Home Screen" })).toHaveCount(0);
  await page.getByRole("link", { name: "Install the app" }).click();
  await expect(page).toHaveURL(/\/install$/);
  await expect(page.getByRole("heading", { level: 1, name: "Add OpenJury to your Home Screen" })).toBeVisible();
});

for (const locale of ["en", "fi"] as const) {
  test(`a returning visitor's welcome page shows the install steps for this device (${locale}) @mobile`, async ({ page, isMobile }) => {
    await configure(page);
    await returningVisitor(page);
    await page.addInitScript((locale) => localStorage.setItem("openjury:locale", locale), locale);
    await page.goto("/");
    const guide = page.getByRole("region", { name: locale === "en" ? "Add OpenJury to your Home Screen" : "Lisää OpenJury aloitusnäyttöön" });
    await expect(guide).toBeVisible();
    // The iPhone project runs Safari; the desktop project runs Chrome.
    const own = isMobile
      ? (locale === "en" ? "Safari on iPhone / iPad" : "Safari iPhonessa / iPadissa")
      : (locale === "en" ? "This computer" : "Tämä tietokone");
    await expect(guide.getByRole("heading", { name: own })).toBeVisible();
    await expect(guide.getByText(locale === "en" ? "Other devices" : "Muut laitteet")).toBeVisible();
    await expect(guide).toContainText(locale === "en" ? "Allow notifications" : "Salli ilmoitukset");
    if (isMobile) await expectPhoneLayout(page);
  });
}

const devices = [
  { name: "Samsung Internet", ua: "Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36", heading: "Samsung Internet", step: "Add page to → Home screen", button: true },
  { name: "Chrome on a Pixel", ua: "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36", heading: "Chrome on Android", step: "Install app", button: true },
  { name: "Firefox on Android", ua: "Mozilla/5.0 (Android 14; Mobile; rv:133.0) Gecko/133.0 Firefox/133.0", heading: "This browser on Android", step: "Open this site in Chrome or Samsung Internet", button: false },
  { name: "Chrome on iPhone", ua: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0 Mobile/15E148 Safari/604.1", heading: "This browser on iPhone / iPad", step: "Tap Share in the address bar", button: false },
  { name: "an in-app browser", ua: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;FBAV/470.0]", heading: "In-app browser", step: "choose Open in browser", button: false },
];
for (const device of devices) {
  test(`the install page gives ${device.name} its own steps @android`, async ({ page }) => {
    await configure(page);
    await withUserAgent(page, device.ua);
    await page.goto("/install");
    const guide = page.getByRole("region", { name: "Add OpenJury to your Home Screen" });
    await expect(guide.getByRole("heading", { name: device.heading, exact: true })).toBeVisible();
    await expect(guide.getByRole("listitem").first()).toContainText(device.step);
    await offerBrowserInstall(page);
    const install = guide.getByRole("button", { name: "Install OpenJury" });
    if (!device.button) {
      await expect(install).toHaveCount(0);
      return;
    }
    await install.click();
    await expect(page.locator("html")).toHaveAttribute("data-install-prompted", "true");
    // Installed: the steps step aside.
    await expect(guide).toHaveCount(0);
  });
}

test("the install page shows nothing to install inside the installed app @mobile", async ({ page }) => {
  await configureAppMode(page);
  await configure(page);
  await page.goto("/install");
  await expect(page.locator("main")).toBeVisible();
  await expect(page.getByRole("region", { name: "Add OpenJury to your Home Screen" })).toHaveCount(0);
});

test("the home install offer waits for engagement, installs in one tap and respects dismissal @mobile", async ({ page, isMobile }) => {
  await configure(page, true);
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Welcome back");
  const offer = page.getByRole("heading", { name: "Install OpenJury" });
  await expect(offer).toHaveCount(0);
  // Joining a group, voting or creating an account earns the offer.
  await page.evaluate(() => {
    const state = JSON.parse(localStorage.getItem("openjury:install-offer")!);
    localStorage.setItem("openjury:install-offer", JSON.stringify({ ...state, engaged: ["voted"] }));
  });
  await page.reload();
  await expect(offer).toBeVisible();
  await expect(page.getByRole("link", { name: "Show me how" })).toHaveAttribute("href", "/install");
  // Safari has no install prompt of its own; Chrome's makes it one tap.
  if (!isMobile) {
    await offerBrowserInstall(page);
    await expect(page.getByRole("button", { name: "Install", exact: true })).toBeVisible();
  }
  await page.getByRole("button", { name: "Not now" }).click();
  await expect(offer).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Welcome back");
  await expect(offer).toHaveCount(0);
  const dismissedAt = await page.evaluate(() => JSON.parse(localStorage.getItem("openjury:install-offer")!).dismissedAt);
  expect(typeof dismissedAt).toBe("number");
});

test("profile always links to the install steps @mobile", async ({ page }) => {
  await configure(page, true);
  await page.goto("/profile");
  await expect(page.getByRole("link", { name: "Install the app" })).toHaveAttribute("href", "/install");
});

test("iOS browser explains Home Screen installation without requesting permission @mobile", async ({ page }) => {
  await configure(page, true);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "userAgent", { value: "iPhone" });
    Object.defineProperty(navigator, "standalone", { value: false });
  });
  await page.goto("/profile");
  await expect(page.getByText(/On iOS 16.4 or later, use Share/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Enable notifications", exact: true })).toHaveCount(0);
});

for (const platform of ["ios", "android"] as const) {
test(`${platform} notification denial does not register a subscription, with directions for that platform @mobile${platform === "android" ? " @android" : ""}`, async ({ page }) => {
  await configure(page, true);
  let posts = 0;
  await page.route("**/api/push/subscriptions", (route) => {
    if (route.request().method() === "POST") posts++;
    return route.fulfill({ json: { publicKey: Buffer.alloc(65, 1).toString("base64url") } });
  });
  await page.addInitScript((platform) => {
    Object.defineProperty(navigator, "userAgent", { value: platform === "ios" ? "iPhone" : "Android" });
    Object.defineProperty(navigator, "platform", { value: platform === "ios" ? "iPhone" : "Linux armv8l" });
    Object.defineProperty(navigator, "standalone", { value: platform === "ios" });
    const worker = { pushManager: {
      getSubscription: async () => null,
      subscribe: async () => { throw new Error("Must not subscribe after denial"); },
    } };
    Object.defineProperty(navigator, "serviceWorker", {
      value: { register: async () => worker, ready: Promise.resolve(worker) },
    });
    Object.defineProperty(window, "PushManager", { value: class {} });
    Object.defineProperty(window, "Notification", { value: { requestPermission: async () => "denied" } });
  }, platform);
  await page.goto("/profile");
  await page.getByRole("button", { name: "Enable notifications", exact: true }).click();
  // The Home Screen app on iOS has no address bar to find site settings in.
  await expect(page.getByRole("alert").filter({ hasText: "Notifications are blocked for OpenJury" }))
    .toContainText(platform === "ios" ? "Settings → Notifications → OpenJury" : "lock icon in the address bar");
  expect(posts).toBe(0);
});
}

test("enabling notifications answers instead of hanging when Android never replies @mobile @android", async ({ page }) => {
  await configure(page, true);
  await page.clock.install();
  let posts = 0;
  await page.route("**/api/push/subscriptions", (route) => {
    if (route.request().method() === "POST") posts++;
    return route.fulfill({ json: { publicKey: Buffer.alloc(65, 1).toString("base64url") } });
  });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "userAgent", { value: "Mozilla/5.0 (Linux; Android 14; SM-S918B) Chrome/131.0 Mobile" });
    Object.defineProperty(navigator, "platform", { value: "Linux armv8l" });
    // Each step hangs as Samsung phones were seen to: first the permission
    // request (a quiet bell instead of a dialog), then push registration.
    const hang = () => new Promise(() => {});
    const state = {
      permission: "default", answer: hang as () => Promise<string>,
      lookupDelay: 0, subscribeDelay: -1, subscribeCalls: 0, unsubscribed: 0,
    };
    const later = <T,>(ms: number, value: T) => new Promise<T>((resolve) => setTimeout(() => resolve(value), ms));
    const subscription = {
      endpoint: "https://fcm.googleapis.com/fcm/send/late-device",
      toJSON() { return { endpoint: this.endpoint, keys: {} }; },
      unsubscribe: async () => { state.unsubscribed++; return true; },
    };
    const worker = { pushManager: {
      getSubscription: () => later(state.lookupDelay, null),
      subscribe: () => {
        state.subscribeCalls++;
        return state.subscribeDelay < 0 ? hang() : later(state.subscribeDelay, subscription);
      },
    } };
    Object.defineProperty(navigator, "serviceWorker", {
      value: { register: async () => worker, ready: Promise.resolve(worker) },
    });
    Object.defineProperty(window, "PushManager", { value: class {} });
    Object.defineProperty(window, "Notification", { value: {
      get permission() { return state.permission; },
      requestPermission: () => state.answer(),
    } });
    Object.assign(window, { notificationState: state });
  });
  await page.goto("/profile");
  // Next.js has its own route announcer alert; read the notifications card's.
  const alert = page.getByRole("alert").filter({ hasNotText: /^$/ }).filter({ hasText: /notification|OpenJury/i });
  const enable = page.getByRole("button", { name: "Enable notifications", exact: true });
  await enable.click();
  await expect(page.getByRole("button", { name: "Updating…" })).toBeDisabled();
  await page.clock.fastForward(30_000);
  await expect(alert).toContainText("No answer to the notification request. If the address bar shows a bell");
  await expect(enable).toBeEnabled();

  // Allowed now, but registering with the push service never finishes.
  await page.evaluate(() => {
    const state = (window as unknown as { notificationState: { permission: string; answer: () => Promise<string> } }).notificationState;
    state.permission = "granted";
    state.answer = async () => "granted";
  });
  await enable.click();
  await page.clock.fastForward(20_000);
  await expect(alert).toContainText("This device could not register for notifications.");
  await expect(enable).toBeEnabled();

  // A registration that arrives after the attempt gave up is removed again,
  // not left behind unsaved.
  type State = { permission: string; answer: () => Promise<string>; lookupDelay: number; subscribeDelay: number; subscribeCalls: number; unsubscribed: number };
  const state = () => page.evaluate(() => (window as unknown as { notificationState: State }).notificationState);
  await page.evaluate(() => { (window as unknown as { notificationState: State }).notificationState.subscribeDelay = 25_000; });
  await enable.click();
  // The lookup answers first: timers that one jump runs share it, without the
  // promises in between, so the registration it starts needs a step of its own.
  await page.clock.fastForward(1_000);
  await page.clock.fastForward(19_000);
  await expect(alert).toContainText("This device could not register for notifications.");
  // fastForward jumps first and then runs due timers, so the late registration
  // (scheduled when the lookup finished) needs a jump past its full delay.
  await page.clock.fastForward(30_000);
  await expect.poll(async () => (await state()).unsubscribed).toBe(1);

  // An attempt that gave up while still looking up its subscription starts none.
  await page.evaluate(() => {
    const value = (window as unknown as { notificationState: State }).notificationState;
    value.lookupDelay = 25_000;
    value.subscribeDelay = 0;
  });
  const calls = (await state()).subscribeCalls;
  await enable.click();
  await page.clock.fastForward(20_000);
  await expect(alert).toContainText("This device could not register for notifications.");
  await page.clock.fastForward(30_000);
  await expect.poll(async () => (await state()).subscribeCalls, { timeout: 1_000 }).toBe(calls);
  await page.waitForTimeout(100);
  expect((await state()).subscribeCalls).toBe(calls);

  // Blocked in site settings: say where to allow it, without asking again.
  await page.evaluate(() => {
    const state = (window as unknown as { notificationState: { permission: string; answer: () => Promise<string> } }).notificationState;
    state.permission = "denied";
    state.answer = async () => { throw new Error("Must not ask once blocked"); };
  });
  await enable.click();
  await expect(alert).toContainText("Notifications are blocked for OpenJury.");
  expect(posts).toBe(0);
  await expectPhoneLayout(page);
});

type PushState = {
  permissionDelay: number; lookupDelay: number; lookupFails: boolean; subscribeDelay: number; unsubscribeDelay: number;
  unsubscribeFails: boolean; subscribed: boolean; subscribeCalls: number; unsubscribed: number; lookups: number;
  // Runs once, after the code awaiting the next lookup has continued.
  afterLookup: (() => void) | null;
};

/** Android push whose registration and removal take as long as the test sets. */
async function configureSlowPush(page: Page) {
  await configure(page, true);
  await page.clock.install();
  // Saves, counted from 1: those in `failing` fail, those in `held` wait for their promise.
  const counts = { posts: 0, failing: new Set<number>(), held: new Map<number, Promise<void>>() };
  await page.route("**/api/push/subscriptions", async (route) => {
    if (route.request().method() !== "POST") {
      return route.fulfill({ json: { publicKey: Buffer.alloc(65, 1).toString("base64url") } });
    }
    const post = ++counts.posts;
    await counts.held.get(post);
    return counts.failing.has(post)
      ? route.fulfill({ status: 500, json: { error: "Unable to save" } })
      : route.fulfill({ json: { saved: true } });
  });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "userAgent", { value: "Mozilla/5.0 (Linux; Android 14; SM-S918B) Chrome/131.0 Mobile" });
    Object.defineProperty(navigator, "platform", { value: "Linux armv8l" });
    const state = {
      permissionDelay: 0, lookupDelay: 0, lookupFails: false, subscribeDelay: 25_000, unsubscribeDelay: 0,
      unsubscribeFails: false, subscribed: false, subscribeCalls: 0, unsubscribed: 0, lookups: 0,
      afterLookup: null as (() => void) | null,
    };
    // No timer for no delay, so when each step runs does not depend on the fake clock.
    const later = async (ms: number) => { if (ms) await new Promise<void>((resolve) => setTimeout(resolve, ms)); };
    const subscription = {
      endpoint: "https://fcm.googleapis.com/fcm/send/slow-device",
      toJSON() { return { endpoint: this.endpoint, keys: {} }; },
      unsubscribe: async () => {
        await later(state.unsubscribeDelay);
        if (state.unsubscribeFails) return false;
        state.unsubscribed++;
        state.subscribed = false;
        return true;
      },
    };
    const worker = { pushManager: {
      getSubscription: async () => {
        state.lookups++;
        await later(state.lookupDelay);
        if (state.lookupFails) throw new Error("Lookup failed");
        const hook = state.afterLookup;
        state.afterLookup = null;
        // The caller continues one turn after this returns; the hook two turns later.
        if (hook) void Promise.resolve().then(() => {}).then(() => {}).then(hook);
        return state.subscribed ? subscription : null;
      },
      subscribe: async () => {
        state.subscribeCalls++;
        await later(state.subscribeDelay);
        state.subscribed = true;
        return subscription;
      },
    } };
    Object.defineProperty(navigator, "serviceWorker", {
      value: { register: async () => worker, ready: Promise.resolve(worker), getRegistration: async () => worker },
    });
    Object.defineProperty(window, "PushManager", { value: class {} });
    Object.defineProperty(window, "Notification", { value: { permission: "granted", requestPermission: async () => {
      await later(state.permissionDelay);
      return "granted";
    } } });
    Object.assign(window, { notificationState: state });
  });
  const state = () => page.evaluate(() => (window as unknown as { notificationState: PushState }).notificationState);
  const set = (values: Partial<PushState>) => page.evaluate((values) => {
    Object.assign((window as unknown as { notificationState: PushState }).notificationState, values);
  }, values);
  // Not Next.js's route announcer, which reads "OpenJury" after navigating.
  const alert = page.getByRole("alert").filter({ hasText: /notification/i });
  const enable = page.getByRole("button", { name: "Enable notifications", exact: true });
  // The first attempt gives up while its registration is still on its way.
  const giveUp = async () => {
    await enable.click();
    await page.clock.fastForward(20_000);
    await expect(alert).toContainText("This device could not register for notifications.");
    await expect(enable).toBeEnabled();
  };
  // Opened from the dashboard, so going back and forward mounts the card again.
  const openProfile = async () => {
    await page.goto("/dashboard");
    await page.getByRole("button", { name: /^Account \(/ }).click();
    await page.locator("#account-menu-slot").getByRole("link", { name: "Profile" }).click();
    await expect(page).toHaveURL(/\/profile$/);
  };
  const remount = async () => {
    await page.goBack();
    await expect(page).toHaveURL(/\/dashboard$/);
    await page.goForward();
    await expect(page).toHaveURL(/\/profile$/);
    await expect(enable).toBeEnabled();
  };
  return { counts, state, set, alert, enable, giveUp, openProfile, remount };
}

test("a failed notification retry still removes the late registration it adopted @mobile", async ({ page }) => {
  const push = await configureSlowPush(page);
  await page.goto("/profile");
  await push.set({ subscribeDelay: 60_000 });
  await push.giveUp();
  // The retry's own lookup would fail, and the late registration has not come yet.
  await push.set({ lookupFails: true });
  await push.giveUp();
  // It arrives with no attempt left to save it, so it is removed, not left unsaved.
  await page.clock.fastForward(60_000);
  await expect.poll(async () => (await push.state()).unsubscribed).toBe(1);
  expect((await push.state()).subscribed).toBe(false);
  expect(push.counts.posts).toBe(0);
  expect((await push.state()).subscribeCalls).toBe(1);
});

test("a notification retry waits for a late registration's removal before saving @mobile", async ({ page }) => {
  const push = await configureSlowPush(page);
  await page.goto("/profile");
  await push.set({ unsubscribeDelay: 10_000 });
  await push.giveUp();
  // The late registration arrives and its slow removal starts.
  await page.clock.fastForward(6_000);
  await expect.poll(async () => (await push.state()).subscribed).toBe(true);
  // A retry now waits for that removal, then registers again and saves that.
  await push.set({ subscribeDelay: 0 });
  await push.enable.click();
  await page.clock.fastForward(15_000);
  await expect(page.getByText("Notifications are enabled on this device.")).toBeVisible();
  const state = await push.state();
  expect(state.unsubscribed).toBe(1);
  expect(state.subscribed).toBe(true);
  expect(state.subscribeCalls).toBe(2);
  expect(push.counts.posts).toBe(1);
});

test("a notification retry after navigating back adopts the earlier late registration @mobile", async ({ page }) => {
  const push = await configureSlowPush(page);
  await page.goto("/dashboard");
  await page.getByRole("button", { name: /^Account \(/ }).click();
  await page.locator("#account-menu-slot").getByRole("link", { name: "Profile" }).click();
  await push.giveUp();
  // Leaving the page and coming back mounts the card again.
  await page.goBack();
  await expect(page).toHaveURL(/\/dashboard$/);
  await page.goForward();
  await expect(page).toHaveURL(/\/profile$/);
  await expect(push.enable).toBeEnabled();
  // The retry adopts the registration still on its way and saves it; the
  // earlier attempt does not remove it once it arrives.
  await push.enable.click();
  await page.clock.fastForward(20_000);
  await expect(page.getByText("Notifications are enabled on this device.")).toBeVisible();
  await page.clock.fastForward(60_000);
  const state = await push.state();
  expect(state.subscribed).toBe(true);
  expect(state.unsubscribed).toBe(0);
  // The retry also looked up and registered itself: the browser answers both with its one subscription.
  expect(state.subscribeCalls).toBe(2);
  expect(push.counts.posts).toBe(1);
});

test("overlapping notification attempts that both give up remove every late registration @mobile", async ({ page }) => {
  const push = await configureSlowPush(page);
  await push.openProfile();
  await push.set({ subscribeDelay: 60_000 });
  await push.enable.click();
  await expect(page.getByRole("button", { name: "Updating…" })).toBeDisabled();
  // A second card's attempt starts before the first gives up; it registers
  // later, but its registration answers sooner.
  await push.remount();
  await push.set({ lookupDelay: 15_000, subscribeDelay: 10_000 });
  await push.enable.click();
  // Its lookup answers before it gives up, in a jump of its own (see above).
  await page.clock.fastForward(16_000);
  await page.clock.fastForward(4_000);
  await expect(push.alert).toContainText("This device could not register for notifications.");
  await page.clock.fastForward(15_000);
  await expect.poll(async () => (await push.state()).unsubscribed).toBe(1);
  // The first attempt's registration arrives last and is removed too.
  await page.clock.fastForward(30_000);
  await expect.poll(async () => (await push.state()).unsubscribed).toBe(2);
  const state = await push.state();
  expect(state.subscribed).toBe(false);
  expect(state.subscribeCalls).toBe(2);
  expect(push.counts.posts).toBe(0);
});

test("a notification retry that adopted an earlier registration starts none after its save fails @mobile", async ({ page }) => {
  const push = await configureSlowPush(page);
  await push.openProfile();
  await push.giveUp();
  await push.remount();
  // The retry's own lookup is slow; the earlier registration answers first,
  // is adopted, and its save fails.
  await push.set({ lookupDelay: 30_000, subscribeDelay: 0 });
  push.counts.failing.add(1);
  await push.enable.click();
  await page.clock.fastForward(10_000);
  await expect(push.alert).toContainText("Unable to enable notifications. Please try again.");
  await expect.poll(async () => (await push.state()).unsubscribed).toBe(1);
  // The retry's lookup answers later, finds nothing, and registers nothing.
  await page.clock.fastForward(60_000);
  await page.waitForTimeout(100);
  const state = await push.state();
  expect(state.subscribed).toBe(false);
  expect(state.subscribeCalls).toBe(1);
  expect(push.counts.posts).toBe(1);
});

test("an older notification attempt's failed save keeps what a newer attempt saved @mobile", async ({ page }) => {
  const push = await configureSlowPush(page);
  await push.openProfile();
  // The first attempt waits for an answer to its permission request.
  await push.set({ permissionDelay: 15_000, subscribeDelay: 0 });
  push.counts.failing.add(2);
  await push.enable.click();
  await expect(page.getByRole("button", { name: "Updating…" })).toBeDisabled();
  // A newer attempt on a card shown again saves the subscription first.
  await push.remount();
  await push.set({ permissionDelay: 0 });
  await push.enable.click();
  await expect(page.getByText("Notifications are enabled on this device.")).toBeVisible();
  // Then the older attempt adopts the same subscription, and its save fails.
  const failed = page.waitForResponse((response) => response.url().endsWith("/api/push/subscriptions")
    && response.request().method() === "POST" && response.status() === 500);
  const lookups = (await push.state()).lookups;
  await page.clock.fastForward(20_000);
  await failed;
  // The attempt looks up once before saving. Its failure handler has run once
  // the shown card looks too, as told when an attempt ends; a turn later, any
  // removal it started has begun.
  await expect.poll(async () => (await push.state()).lookups).toBeGreaterThanOrEqual(lookups + 2);
  await page.evaluate(() => new Promise<void>((resolve) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => resolve();
    channel.port2.postMessage(null);
  }));
  expect(push.counts.posts).toBe(2);
  const state = await push.state();
  expect(state.unsubscribed).toBe(0);
  expect(state.subscribed).toBe(true);
  await expect(page.getByRole("button", { name: "Disable notifications", exact: true })).toBeVisible();
});

test("a notification retry waits for the removal a failed save started @mobile", async ({ page }) => {
  const push = await configureSlowPush(page);
  await push.openProfile();
  await push.set({ subscribeDelay: 0, unsubscribeDelay: 10_000 });
  push.counts.failing.add(1);
  await push.enable.click();
  await expect(push.alert).toContainText("Unable to enable notifications. Please try again.");
  // The failed save's subscription is still being removed when a card shown
  // again retries: the retry waits, then registers anew and saves that.
  await push.remount();
  expect((await push.state()).subscribed).toBe(true);
  await push.enable.click();
  await page.clock.fastForward(15_000);
  await expect(page.getByText("Notifications are enabled on this device.")).toBeVisible();
  const state = await push.state();
  expect(state.unsubscribed).toBe(1);
  expect(state.subscribed).toBe(true);
  expect(state.subscribeCalls).toBe(2);
  expect(push.counts.posts).toBe(2);
});

test("a card shown again while an earlier attempt saves shows its success @mobile", async ({ page }) => {
  const push = await configureSlowPush(page);
  await push.openProfile();
  let release!: () => void;
  push.counts.held.set(1, new Promise<void>((resolve) => { release = resolve; }));
  await push.set({ subscribeDelay: 0 });
  await push.enable.click();
  await expect.poll(() => push.counts.posts).toBe(1);
  // The card is shown again before the save answers: not enabled yet.
  await push.remount();
  release();
  await expect(page.getByText("Notifications are enabled on this device.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Disable notifications", exact: true })).toBeVisible();
  expect((await push.state()).unsubscribed).toBe(0);
});

test("a notification retry never adopts a late registration removed while it waited @mobile", async ({ page }) => {
  const push = await configureSlowPush(page);
  await push.openProfile();
  // Attempts on two cards register; both give up before either answers.
  await push.set({ subscribeDelay: 30_000, unsubscribeDelay: 10_000 });
  await push.enable.click();
  await expect(page.getByRole("button", { name: "Updating…" })).toBeDisabled();
  await push.remount();
  await push.set({ subscribeDelay: 35_000 });
  await push.giveUp();
  // The first registration arrives, unclaimed, and its slow removal starts.
  await page.clock.fastForward(11_000);
  await expect.poll(async () => (await push.state()).subscribed).toBe(true);
  // A retry waits for that removal. Meanwhile the second registration answers
  // with the same endpoint, which the removal then takes away: the retry
  // registers anew instead of saving that one.
  await push.set({ subscribeDelay: 0 });
  await push.enable.click();
  await page.clock.fastForward(5_000);
  await page.clock.fastForward(10_000);
  await expect(page.getByText("Notifications are enabled on this device.")).toBeVisible();
  const state = await push.state();
  expect(state.subscribed).toBe(true);
  expect(state.unsubscribed).toBe(1);
  expect(state.subscribeCalls).toBe(3);
  expect(push.counts.posts).toBe(1);
});

test("a card shows notifications off once a failed save's slow removal finishes @mobile", async ({ page }) => {
  const push = await configureSlowPush(page);
  await page.goto("/profile");
  await push.set({ subscribeDelay: 0 });
  await push.enable.click();
  await expect(page.getByText("Notifications are enabled on this device.")).toBeVisible();
  // The subscription expires, leaving its owner marker behind; on a fresh
  // page, a replacement's save fails and its removal takes a while.
  await page.reload();
  await expect(push.enable).toBeEnabled();
  await push.set({ subscribeDelay: 0, unsubscribeDelay: 10_000 });
  push.counts.failing.add(2);
  await push.enable.click();
  await expect(push.alert).toContainText("Unable to enable notifications. Please try again.");
  await page.clock.fastForward(15_000);
  await expect.poll(async () => (await push.state()).unsubscribed).toBe(1);
  await expect(page.getByText("Receive notifications when submissions open")).toBeVisible();
  await expect(push.enable).toBeEnabled();
});

test("disabling notifications forgets the saved subscription, so a failed re-enable removes it @mobile", async ({ page }) => {
  const push = await configureSlowPush(page);
  await page.goto("/profile");
  await push.set({ subscribeDelay: 0 });
  await push.enable.click();
  await expect(page.getByText("Notifications are enabled on this device.")).toBeVisible();
  // The server deletes it, but the browser keeps the subscription.
  await push.set({ unsubscribeFails: true });
  await page.getByRole("button", { name: "Disable notifications", exact: true }).click();
  await expect(push.enable).toBeEnabled();
  expect((await push.state()).subscribed).toBe(true);
  // Enabling again adopts it; its save fails, so it is removed, not kept as saved.
  await push.set({ unsubscribeFails: false });
  push.counts.failing.add(2);
  await push.enable.click();
  await expect(push.alert).toContainText("Unable to enable notifications. Please try again.");
  await expect.poll(async () => (await push.state()).unsubscribed).toBe(1);
  expect((await push.state()).subscribed).toBe(false);
  expect(push.counts.posts).toBe(2);
});

test("a card shown again sees a save that finished before it began listening @mobile", async ({ page }) => {
  const push = await configureSlowPush(page);
  // The save answers only when the test lets it, from inside the page.
  await page.addInitScript(() => {
    const hooks = { saving: false, release: () => {} };
    const fetch = window.fetch;
    window.fetch = (input, init) => {
      if (init?.method !== "POST" || !String(input).endsWith("/api/push/subscriptions")) return fetch(input, init);
      hooks.saving = true;
      return new Promise((resolve) => { hooks.release = () => resolve(Response.json({ saved: true })); });
    };
    Object.assign(window, { saveHooks: hooks });
  });
  await push.openProfile();
  await push.set({ subscribeDelay: 0 });
  await push.enable.click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { saveHooks: { saving: boolean } }).saveHooks.saving)).toBe(true);
  // The card shown again reads the device first; the save finishes right
  // after, before the card has begun listening for it.
  await page.evaluate(() => {
    const { notificationState, saveHooks } = window as unknown as { notificationState: PushState; saveHooks: { release: () => void } };
    notificationState.afterLookup = () => saveHooks.release();
  });
  await page.goBack();
  await expect(page).toHaveURL(/\/dashboard$/);
  await page.goForward();
  await expect(page).toHaveURL(/\/profile$/);
  await expect.poll(() => page.evaluate(() => (window as unknown as { notificationState: PushState }).notificationState.afterLookup === null)).toBe(true);
  await expect(page.getByText("Notifications are enabled on this device.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Disable notifications", exact: true })).toBeVisible();
  expect((await push.state()).unsubscribed).toBe(0);
});

test("Android without push APIs shows a supported-browser hint without requesting permission @mobile @android", async ({ page }) => {
  await configure(page, true);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "userAgent", { value: "Android" });
    Object.defineProperty(navigator, "platform", { value: "Linux armv8l" });
    Reflect.deleteProperty(window, "PushManager");
    Reflect.deleteProperty(window, "Notification");
  });
  await page.goto("/profile");
  await expect(page.getByText(/Notifications require HTTPS and a supported browser/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Enable notifications", exact: true })).toHaveCount(0);
});

test("users save and clear only their own name from the profile page @mobile", async ({ page }) => {
  await configure(page, true);
  let metadata: { display_name?: string | null } = {};
  const updates: unknown[] = [];
  await page.route(`${supabaseURL}/auth/v1/user`, (route) => {
    if (route.request().method() === "PUT") {
      const body = route.request().postDataJSON();
      updates.push({ data: body.data });
      expect(route.request().headers().authorization).toBe(["Bearer", session().access_token].join(" "));
      expect(Object.keys(body).sort()).toEqual(["code_challenge", "code_challenge_method", "data"]);
      metadata = body.data;
    }
    return route.fulfill({ json: { ...session().user, user_metadata: metadata } });
  });
  await page.route(`${supabaseURL}/rest/v1/rpc/get_group_members`, (route) => route.fulfill({ json: [
    { user_id: userId, email: "member@example.com", role: "admin", display_name: metadata.display_name },
    { user_id: secondId, email: "friend@example.com", role: "member", display_name: "Friend" },
  ] }));
  for (const rpc of ["get_group_email_invites", "get_group_invite_links"]) {
    await page.route(`${supabaseURL}/rest/v1/rpc/${rpc}`, (route) => route.fulfill({ json: [] }));
  }
  await page.goto(`/group/${groupId}?tab=members`);
  const members = page.getByRole("table").filter({ has: page.getByRole("columnheader", { name: "Name / email" }) });
  await expect(members.getByRole("cell", { name: "Friend friend@example.com", exact: true })).toBeVisible();
  await expect(members.getByRole("textbox")).toHaveCount(0);
  await page.getByRole("button", { name: "Account (member@example.com)" }).click();
  await expect(page.getByRole("textbox", { name: "Your name" })).toHaveCount(0);
  await page.locator("#account-menu-slot").getByRole("link", { name: "Profile" }).click();
  await expect(page).toHaveURL(/\/profile$/);
  const name = page.getByRole("textbox", { name: "Your name" });
  await expect(name).toHaveCount(0);
  await expect(page.getByText("—", { exact: true })).toBeVisible();
  await expect(page.getByText(/Only you can change it/)).toBeVisible();
  await page.getByRole("button", { name: "Edit name" }).click();
  await expect(name).toHaveValue("");
  await expect(name).toHaveAttribute("maxlength", "100");
  await name.fill("Discard this name");
  await page.getByRole("button", { name: "Cancel edit" }).click();
  await expect(name).toHaveCount(0);
  await expect(page.getByText("—", { exact: true })).toBeVisible();
  expect(updates).toEqual([]);
  await page.getByRole("button", { name: "Edit name" }).click();
  await name.fill("  Alex Baker  ");
  await expectPhoneLayout(page);
  await page.getByRole("button", { name: "Save name", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Your name has been saved." })).toBeVisible();
  await expect(name).toHaveCount(0);
  await expect(page.getByText("Alex Baker", { exact: true })).toBeVisible();
  expect(updates).toEqual([{ data: { display_name: "Alex Baker" } }]);
  // Navigate in-app: a full reload would restore the test's original session.
  const openGroup = async () => {
    // The tab bar on phones and the header on wider screens: only one is visible.
    await page.getByRole("link", { name: "Groups", exact: true }).click();
    await page.getByRole("link", { name: "Baking club" }).click();
    await openAdminTab(page, "Members");
  };
  const openProfile = async () => {
    await page.getByRole("button", { name: "Account (member@example.com)" }).click();
    await page.locator("#account-menu-slot").getByRole("link", { name: "Profile" }).click();
  };
  await openGroup();
  await expect(members.getByRole("cell", { name: "Alex Baker (you) member@example.com", exact: true })).toBeVisible();
  await openProfile();
  await page.getByRole("button", { name: "Edit name" }).click();
  await expect(name).toHaveValue("Alex Baker");
  await name.fill("Discard this update");
  await page.getByRole("button", { name: "Cancel edit" }).click();
  await expect(name).toHaveCount(0);
  await expect(page.getByText("Alex Baker", { exact: true })).toBeVisible();
  expect(updates).toEqual([{ data: { display_name: "Alex Baker" } }]);
  await page.getByRole("button", { name: "Edit name" }).click();
  await expect(name).toHaveValue("Alex Baker");
  await name.fill("   ");
  await page.getByRole("button", { name: "Save name", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Your name has been saved." })).toBeVisible();
  await openGroup();
  await expect(members.getByText("member@example.com (you)", { exact: true })).toBeVisible();
  await expect(members.getByRole("cell", { name: "Friend friend@example.com", exact: true })).toBeVisible();
  expect(updates).toEqual([{ data: { display_name: "Alex Baker" } }, { data: { display_name: null } }]);
});

test("name save errors keep the input and allow retry", async ({ page }) => {
  await configure(page, true);
  await page.route(`${supabaseURL}/auth/v1/user`, (route) => route.request().method() === "PUT"
    ? route.fulfill({ status: 422, json: { msg: "Name update rejected" } })
    : route.fulfill({ json: session().user }));
  await page.goto("/profile");
  await page.getByRole("button", { name: "Edit name" }).click();
  await page.getByRole("textbox", { name: "Your name" }).fill("Keep this name");
  await page.getByRole("button", { name: "Save name", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Unable to save your name" })).toContainText("Name update rejected");
  await expect(page.getByRole("textbox", { name: "Your name" })).toHaveValue("Keep this name");
  await expect(page.getByRole("button", { name: "Save name", exact: true })).toBeEnabled();
  await expect(page.getByText("Your name has been saved.")).toHaveCount(0);
});

test("name settings are localized in Finnish", async ({ page }) => {
  await configure(page, true);
  await page.addInitScript(() => localStorage.setItem("openjury:locale", "fi"));
  await page.goto("/dashboard");
  await page.getByRole("button", { name: "Tili (member@example.com)" }).click();
  await page.getByRole("link", { name: "Profiili" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Profiili");
  await expect(page.getByRole("button", { name: "Muokkaa nimeä" })).toBeVisible();
  await page.getByRole("button", { name: "Muokkaa nimeä" }).click();
  await expect(page.getByRole("textbox", { name: "Oma nimi" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Tallenna nimi" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Peruuta muokkaus" })).toBeVisible();
  await expect(page.getByText(/Vain sinä voit muuttaa sitä/)).toBeVisible();
});

test("small phone forms, long names and landscape stay usable @mobile", async ({ page }) => {
  await configure(page, true);
  await page.route(`${supabaseURL}/rest/v1/groups**`, (route) => route.fulfill({
    json: [{ id: groupId, name: "Community".repeat(12) }],
  }));
  await page.route(`${supabaseURL}/rest/v1/competitions**`, (route) => route.fulfill({
    json: [{
      id: secondId,
      name: "Competition".repeat(9),
      event_type: "remote",
      status: "draft",
      submission_deadline: null,
      voting_deadline: null,
    }],
  }));
  for (const viewport of [{ width: 320, height: 568 }, { width: 360, height: 640 }, { width: 640, height: 360 }]) {
    await page.setViewportSize(viewport);
    await page.goto("/dashboard");
    await page.getByRole("button", { name: "Create a group" }).click();
    await expect(page.getByRole("textbox", { name: "Group name" })).toBeVisible();
    await expectPhoneLayout(page);
    await page.goto(`/group/${groupId}`);
    await page.getByRole("button", { name: "New competition" }).click();
    await expect(page.getByRole("textbox", { name: "Competition name" })).toBeVisible();
    await page.getByRole("textbox", { name: "Competition name" }).fill("Phone bake-off");
    await page.getByLabel("Submission deadline", { exact: true }).fill("2026-11-01T12:00");
    await page.getByLabel("Voting deadline", { exact: true }).fill("2026-11-02T12:00");
    // A competition needs a category, so the only one offers no remove button.
    await expect(page.getByRole("button", { name: "Remove category" })).toHaveCount(0);
    await page.getByRole("button", { name: "Add category" }).click();
    await expect(page.getByRole("textbox", { name: "Category name" })).toHaveCount(2);
    await expectPhoneLayout(page);
    await page.getByRole("button", { name: "Remove category" }).last().click();
    await expect(page.getByRole("textbox", { name: "Category name" })).toHaveCount(1);
    await expect(page.getByRole("button", { name: "Remove category" })).toHaveCount(0);
  }
});

test("competition card details wrap inside the card on phones (fi) @mobile", async ({ page }) => {
  await configure(page, true);
  await page.clock.setFixedTime(new Date("2026-12-21T10:00:00Z"));
  await page.addInitScript(() => localStorage.setItem("openjury:locale", "fi"));
  await page.route(`${supabaseURL}/rest/v1/competitions**`, (route) => route.fulfill({
    json: [{
      id: secondId, name: "Joulukuvakilpailu, jossa on tavallista pidempi nimi", event_type: "remote", submission_type: "photo", status: "submission",
      submission_deadline: "2026-12-22T09:00:00Z", voting_deadline: "2026-12-24T10:00:00Z",
      competition_participants: [{ role: "participant" }],
    }],
  }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_group_competition_progress`, (route) => route.fulfill({
    json: [{ competition_id: secondId, joined_count: 12, participant_count: 10, submitted_count: 4, complete_ballot_count: 0, eligible_voter_count: 0 }],
  }));
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(`/group/${groupId}`);
    const card = page.getByRole("listitem").filter({ has: page.getByRole("link", { name: /Joulukuvakilpailu/ }) });
    await expect(card).toContainText("12 mukana");
    // Your role is a text label, not a focusable round icon that looks like an edit button.
    await expect(card.getByText("Osallistuja", { exact: true })).toBeVisible();
    await expect(card.getByRole("img")).toHaveCount(0);
    await expect(card.locator("[tabindex]")).toHaveCount(0);
    await expect(card).toContainText("4/10 jättänyt ehdotuksen");
    await expect(card).toContainText("Osallistuminen päättyy 23 tunnin päästä");
    const overflow = await card.evaluate((item) => {
      const box = item.getBoundingClientRect();
      // The topic banner's drawings run past the edge on purpose; the card clips them.
      return Array.from(item.querySelectorAll("*")).filter((child) => {
        const inner = child.getBoundingClientRect();
        return !child.closest(".topic-banner") && inner.width > 0 && (inner.right > box.right + 0.5 || inner.left < box.left - 0.5);
      }).map((child) => child.textContent);
    });
    expect(overflow).toEqual([]);
  }
});

test("competition cards summarize each phase and show deadlines only when they are near @mobile", async ({ page }) => {
  await configure(page, true);
  await page.clock.setFixedTime(new Date("2026-12-21T10:00:00Z"));
  const ids = ["c1111111-1111-4111-8111-111111111111", "c2222222-2222-4222-8222-222222222222",
    "c3333333-3333-4333-8333-333333333333", "c4444444-4444-4444-8444-444444444444", "c5555555-5555-4555-8555-555555555555"];
  const competition = (id: string, name: string, status: string, extra: Record<string, unknown> = {}) => ({
    id, name, status, event_type: "remote", submission_type: "photo", submission_deadline: null, voting_deadline: null, ...extra,
  });
  await page.route(`${supabaseURL}/rest/v1/competitions**`, (route) => route.fulfill({ json: [
    competition(ids[0], "Open far", "submission", { submission_deadline: "2026-12-30T10:00:00Z" }),
    competition(ids[1], "Voting soon", "voting", { voting_deadline: "2026-12-21T10:20:00Z" }),
    competition(ids[2], "Overdue", "submission", { submission_deadline: "2026-12-20T10:00:00Z" }),
    competition(ids[3], "Published", "results_published", { voting_deadline: "2026-12-01T10:00:00Z" }),
    competition(ids[4], "Planned", "draft", { submission_deadline: "2026-12-21T12:00:00Z" }),
  ] }));
  const counts = (id: string, joined: number, participants: number, submitted: number, ballots: number, voters: number) => ({
    competition_id: id, joined_count: joined, participant_count: participants, submitted_count: submitted,
    complete_ballot_count: ballots, eligible_voter_count: voters,
  });
  let progressStatus = 200;
  await page.route(`${supabaseURL}/rest/v1/rpc/get_group_competition_progress`, (route) => route.fulfill({
    status: progressStatus,
    json: progressStatus === 200 ? [
      counts(ids[0], 6, 5, 2, 0, 0), counts(ids[1], 8, 6, 1, 3, 7), counts(ids[2], 3, 3, 3, 0, 0),
      counts(ids[3], 9, 6, 6, 8, 9), counts(ids[4], 0, 0, 0, 0, 0),
    ] : { message: "missing" },
  }));
  await page.goto(`/group/${groupId}`);
  const card = (name: string) => page.getByRole("listitem").filter({ has: page.getByRole("link", { name, exact: true }) });

  await expect(card("Open far")).toContainText("6 joined");
  await expect(card("Open far").getByRole("progressbar", { name: "2 of 5 submitted" })).toHaveAttribute("value", "2");
  // A deadline more than two days away is left to the competition page.
  await expect(card("Open far")).not.toContainText("close");
  await expect(card("Voting soon")).toContainText("1 entry");
  await expect(card("Voting soon").getByRole("progressbar", { name: "3 of 7 voted" })).toBeVisible();
  await expect(card("Voting soon").locator("time")).toHaveText("Voting closes in 20 minutes");
  await expect(card("Voting soon").locator("time")).toHaveAttribute("datetime", "2026-12-21T10:20:00Z");
  await expect(card("Overdue").locator("time")).toHaveText("Submission deadline passed");
  await expect(card("Published")).toContainText("6 entries · 8 voted");
  await expect(card("Published").locator("time")).toHaveCount(0);
  await expect(card("Planned")).not.toContainText("joined");
  await expect(card("Planned").locator("time")).toHaveCount(0);
  // Event and submission types stay on the competition page.
  await expect(page.getByRole("list").first()).not.toContainText("Photo submissions");
  await expectPhoneLayout(page);

  // Without progress the cards still list every competition, without an error.
  progressStatus = 404;
  await page.reload();
  await expect(card("Open far")).toBeVisible();
  await expect(card("Open far")).not.toContainText("joined");
  await expect(card("Voting soon").locator("time")).toHaveText("Voting closes in 20 minutes");
  await expect(page.locator("#competitions").getByRole("alert")).toHaveCount(0);
});

test("the header shows whether the server answers, says when it does not, and reloads once it is back @mobile", async ({ page }) => {
  await page.clock.install();
  await configure(page, true);
  let blocked = false;
  let competitionLoads = 0;
  await page.route(`${supabaseURL}/**`, (route) => {
    if (blocked) return route.abort("failed");
    if (new URL(route.request().url()).pathname === "/rest/v1/competitions") competitionLoads++;
    return route.fallback();
  });
  await page.goto(`/group/${groupId}`);
  const dot = page.getByRole("banner").getByRole("img", { name: "Connected to the server" });
  await expect(dot).toBeVisible();
  await expect(page.getByRole("heading", { name: "Competitions" })).toBeVisible();

  blocked = true;
  await page.reload();
  // Two failed requests in a row mean offline; the banner waits a moment so blips stay quiet.
  await expect(page.getByRole("banner").getByRole("img", { name: "No connection to the server" })).toBeVisible();
  const banner = page.getByText("No connection to the server. Changes won't be saved");
  await page.clock.runFor(3_000);
  await expect(banner).toBeVisible();
  await expectPhoneLayout(page);

  blocked = false;
  const loadsBefore = competitionLoads;
  await page.getByRole("button", { name: "Try now" }).click();
  await expect(page.getByText("Connected again", { exact: true })).toBeVisible();
  await expect(dot).toBeVisible();
  await expect(banner).toHaveCount(0);
  // Cards reload what they show once the server is back.
  await expect.poll(() => competitionLoads).toBeGreaterThan(loadsBefore);
});

test("going offline in the browser shows the banner at once and recovers when back online", async ({ page, context }) => {
  await configure(page, true);
  await page.goto(`/group/${groupId}`);
  await expect(page.getByRole("banner").getByRole("img", { name: "Connected to the server" })).toBeVisible();
  // Browsers fire "offline" when the network goes; Playwright only changes navigator.onLine.
  await context.setOffline(true);
  await page.evaluate(() => window.dispatchEvent(new Event("offline")));
  await expect(page.getByText(/^You are offline\./)).toBeVisible({ timeout: 1_000 });
  await expect(page.getByRole("banner").getByRole("img", { name: "No connection to the server" })).toBeVisible();
  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(page.getByText("Connected again", { exact: true })).toBeVisible();
  await expect(page.getByRole("banner").getByRole("img", { name: "Connected to the server" })).toBeVisible();
});

test("the connection dot is labelled in Finnish and marks the in-browser demo @mobile", async ({ page }) => {
  await page.route("**/runtime-config.js", (route) => route.fulfill({
    contentType: "application/javascript", body: "window.__OPENJURY_CONFIG__ = {};",
  }));
  await page.addInitScript(() => localStorage.setItem("openjury:locale", "fi"));
  await page.goto("/");
  const dot = page.getByRole("banner").getByRole("img", { name: "Demo: tiedot pysyvät tässä selaimessa" });
  await expect(dot).toBeVisible();
  await expect(dot).toHaveText("Demo");
  // The dot fits the header beside the brand on the smallest phones.
  const header = await page.getByRole("banner").evaluate((element) => ({
    fits: element.scrollWidth <= element.clientWidth,
    dotRight: element.querySelector("[data-state]")!.getBoundingClientRect().right,
    width: window.innerWidth,
  }));
  expect(header.fits).toBe(true);
  expect(header.dotRight).toBeLessThanOrEqual(header.width);
});

test("group admins can rename and remove groups", async ({ page }) => {
  await configure(page, true);
  const renames: unknown[] = [];
  const removals: unknown[] = [];
  await page.route(`${supabaseURL}/rest/v1/rpc/rename_group`, async (route) => {
    renames.push(route.request().postDataJSON());
    await route.fulfill({ status: 204 });
  });
  await page.route(`${supabaseURL}/rest/v1/rpc/delete_group`, async (route) => {
    removals.push(route.request().postDataJSON());
    await route.fulfill({ status: 204 });
  });

  await page.goto(`/group/${groupId}?tab=settings`);
  await page.getByRole("button", { name: "Rename group" }).click();
  const groupName = page.getByRole("textbox", { name: "Group name" });
  await expect(groupName).toHaveValue("Baking club");
  await groupName.fill("Discarded name");
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(groupName).toHaveCount(0);
  expect(renames).toEqual([]);

  await page.getByRole("button", { name: "Rename group" }).click();
  await groupName.fill("New baking club");
  await page.getByRole("button", { name: "Save group name" }).click();
  await expect(page.getByRole("status")).toContainText("Group name updated.");
  await expect(groupName).toHaveCount(0);
  expect(renames).toEqual([{ p_group_id: groupId, p_name: "New baking club" }]);

  await page.getByRole("button", { name: "Remove group" }).click();
  const confirmation = page.getByRole("dialog", { name: "Remove “New baking club”?" });
  await expect(confirmation).toContainText("This cannot be undone.");
  await confirmation.getByRole("button", { name: "Cancel" }).click();
  await expect(confirmation).toBeHidden();
  expect(removals).toEqual([]);

  await page.getByRole("button", { name: "Remove group" }).click();
  await confirmation.getByRole("button", { name: "Remove group" }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
  expect(removals).toEqual([{ p_group_id: groupId }]);
});

test("group admins choose the group language @mobile", async ({ page }) => {
  await configure(page, true);
  const changes: unknown[] = [];
  let failChange = true;
  await page.route(`${supabaseURL}/rest/v1/rpc/set_group_default_locale`, async (route) => {
    if (failChange) {
      failChange = false;
      return route.fulfill({ status: 400, json: { message: "backend detail" } });
    }
    changes.push(route.request().postDataJSON());
    await route.fulfill({ status: 204 });
  });
  await page.route(`${supabaseURL}/rest/v1/groups**`, (route) => route.fulfill({
    json: { id: groupId, name: "Baking club", default_locale: "fi" },
  }));
  await page.goto(`/group/${groupId}?tab=settings`);
  const settings = page.locator("section").filter({ has: page.getByRole("heading", { name: "Group settings" }) });
  const language = settings.getByRole("combobox", { name: "Group language" });
  await expect(language).toHaveValue("fi");
  await expect(language).toHaveAccessibleDescription("Members who haven't chosen their own language see the group's pages in this language. Group emails use it too.");
  await language.selectOption("en");
  await expect(settings.getByRole("alert")).toHaveText("Unable to change the group language: backend detail");
  await language.selectOption("fi");
  await language.selectOption("en");
  await expect(settings.getByRole("status")).toHaveText("Group language updated.");
  expect(changes).toEqual([{ p_group_id: groupId, p_locale: "en" }]);
  await expect(language).toHaveValue("en");
  // The admin's own saved choice, English here, still decides their language.
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await expectPhoneLayout(page);
});

test("group admins turn notifications about their group off and on @mobile", async ({ page }) => {
  await configure(page, true);
  const changes: unknown[] = [];
  let failChange = true;
  await page.route(`${supabaseURL}/rest/v1/rpc/get_my_group_admin_push`, (route) => route.fulfill({ json: true }));
  await page.route(`${supabaseURL}/rest/v1/rpc/set_my_group_admin_push`, async (route) => {
    if (failChange) {
      failChange = false;
      return route.fulfill({ status: 400, json: { message: "backend detail" } });
    }
    changes.push(route.request().postDataJSON());
    await route.fulfill({ status: 204 });
  });
  await page.goto(`/group/${groupId}?tab=settings`);
  const settings = page.locator("section").filter({ has: page.getByRole("heading", { name: "Group settings" }) });
  const toggle = settings.getByRole("checkbox", { name: "Notify me about this group's activity" });
  await expect(toggle).toBeChecked();
  await expect(toggle).toHaveAccessibleDescription(/Only totals, no names\./);
  await toggle.click();
  await expect(settings.getByRole("alert")).toHaveText("Unable to change notifications. Please try again.");
  await expect(toggle).toBeChecked();
  await toggle.click();
  await expect(settings.getByRole("status")).toHaveText("Notifications about this group are off.");
  await expect(toggle).not.toBeChecked();
  await toggle.click();
  await expect(settings.getByRole("status")).toHaveText("Notifications about this group are on.");
  expect(changes).toEqual([{ p_group_id: groupId, p_enabled: false }, { p_group_id: groupId, p_enabled: true }]);
  await expectPhoneLayout(page);
});

test.describe("without a saved language choice", () => {
  test.use({ savedLocale: null });

  test("fresh visitors get Finnish, and choosing English is kept @mobile", async ({ page }) => {
    await configure(page);
    await page.goto("/");
    await expect(page.locator("html")).toHaveAttribute("lang", "fi");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Kilpailuja jokaiselle yhteisölle");
    await configure(page, true);
    await page.goto("/dashboard");
    await expect(page.locator("html")).toHaveAttribute("lang", "fi");
    await page.getByRole("button", { name: /^Tili \(/ }).click();
    await page.getByRole("combobox", { name: "Kieli", exact: true }).selectOption("en");
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    expect(await page.evaluate(() => localStorage.getItem("openjury:locale"))).toBe("en");
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await expect(page.getByRole("button", { name: /^Account \(/ })).toBeVisible();
  });

  test("signed-out visitors choose their language, and either language can be saved @mobile", async ({ page }) => {
    await configure(page);
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Kilpailuja jokaiselle yhteisölle");
    // Where the account menu goes once signed in: automatic until chosen.
    const language = page.getByRole("banner").getByRole("combobox", { name: "Kieli", exact: true });
    await expect(language).toHaveValue("auto");
    await expect(language.getByRole("option")).toHaveText(["Automaattinen (ryhmän kieli)", "Suomi", "English"]);
    const box = (await language.boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(box.width).toBeGreaterThanOrEqual(44);
    await expectPhoneLayout(page);

    await language.selectOption("en");
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await expect(page.getByRole("banner").getByRole("combobox", { name: "Language", exact: true })).toHaveValue("en");
    expect(await page.evaluate(() => localStorage.getItem("openjury:locale"))).toBe("en");
    await expect(page.getByRole("button", { name: "Send sign-in link" })).toBeVisible();

    // Back to automatic: the saved choice is cleared and Finnish applies again.
    await page.getByRole("banner").getByRole("combobox", { name: "Language", exact: true }).selectOption("auto");
    await expect(page.locator("html")).toHaveAttribute("lang", "fi");
    expect(await page.evaluate(() => localStorage.getItem("openjury:locale"))).toBeNull();

    // Finnish, already shown, can still be saved explicitly.
    await language.selectOption("fi");
    await expect(language).toHaveValue("fi");
    expect(await page.evaluate(() => localStorage.getItem("openjury:locale"))).toBe("fi");

    // Signed in, the account menu shows the same saved choice.
    await configure(page, true);
    await page.goto("/dashboard");
    await page.getByRole("button", { name: /^Tili \(/ }).click();
    const menuLanguage = page.locator("#account-menu-slot").getByRole("combobox", { name: "Kieli", exact: true });
    await expect(menuLanguage).toHaveValue("fi");
    await menuLanguage.selectOption("auto");
    expect(await page.evaluate(() => localStorage.getItem("openjury:locale"))).toBeNull();
    await expect(menuLanguage).toHaveValue("auto");
  });

  test("sign-in link and session error screens offer the language choice @mobile", async ({ page }) => {
    await configure(page);
    await page.goto("/dashboard#email=member%40example.com&token_hash=language-test-token");
    await page.getByRole("banner").getByRole("combobox", { name: "Kieli", exact: true }).selectOption("en");
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await expect(page.getByRole("button", { name: "Continue to OpenJury" })).toBeVisible();
    await expectPhoneLayout(page);

    await page.addInitScript(() => {
      const getItem = Storage.prototype.getItem;
      Storage.prototype.getItem = function (key) {
        if (key === "sb-foundation-auth-token") throw new Error("Session storage unavailable");
        return getItem.call(this, key);
      };
    });
    await page.goto("/dashboard");
    await expect(page.getByRole("button", { name: "Retry session" })).toBeVisible();
    await expect(page.getByRole("alert").filter({ hasText: "Session storage unavailable" }))
      .toHaveText("Unable to load your session: Session storage unavailable");
    await page.getByRole("banner").getByRole("combobox", { name: "Language", exact: true }).selectOption("fi");
    await expect(page.locator("html")).toHaveAttribute("lang", "fi");
    await expect(page.getByRole("banner").getByRole("combobox", { name: "Kieli", exact: true })).toHaveValue("fi");
    // The alert follows the language chosen after the failure, too.
    await expect(page.getByRole("alert").filter({ hasText: "Session storage unavailable" }))
      .toHaveText("Istunnon lataaminen epäonnistui: Session storage unavailable");
  });

  test("a sign-in link opened while signed in still offers the language choice @mobile", async ({ page }) => {
    await configure(page, true);
    await page.goto("/dashboard#token_hash=language-test-token");
    await expect(page.getByRole("button", { name: "Jatka OpenJuryyn" })).toBeVisible();
    await page.getByRole("banner").getByRole("combobox", { name: "Kieli", exact: true }).selectOption("en");
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await expect(page.getByRole("button", { name: "Continue to OpenJury" })).toBeVisible();
    await expectPhoneLayout(page);
  });

  test("saving the language already shown does not load the page again @mobile", async ({ page }) => {
    await configure(page, true);
    const requests: string[] = [];
    page.on("request", (request) => {
      if (new URL(request.url()).pathname.startsWith("/rest/v1/")) requests.push(request.url());
    });
    await page.goto("/dashboard");
    await expect(page.getByRole("link", { name: "Baking club" })).toBeVisible();
    await page.waitForLoadState("networkidle");
    const loaded = requests.length;
    expect(loaded).toBeGreaterThan(0);
    // Finnish is shown automatically; saving it explicitly changes nothing shown.
    await page.getByRole("button", { name: /^Tili \(/ }).click();
    await page.locator("#account-menu-slot").getByRole("combobox", { name: "Kieli", exact: true }).selectOption("fi");
    await expect.poll(() => page.evaluate(() => localStorage.getItem("openjury:locale"))).toBe("fi");
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(200);
    expect(requests.slice(loaded)).toEqual([]);
  });

  test("an English group's pages and invite links are in English @mobile", async ({ page }) => {
    const competitionId = "33333333-3333-4333-8333-333333333333";
    await configure(page, true);
    await page.route(`${supabaseURL}/rest/v1/group_members**`, (route) => route.fulfill({ json: [{ role: "member" }] }));
    await page.route(`${supabaseURL}/rest/v1/groups**`, (route) => route.fulfill({
      json: { id: groupId, name: "Baking club", default_locale: "en" },
    }));
    await page.route(`${supabaseURL}/rest/v1/competitions**`, (route) => route.fulfill({ json: [{
      id: competitionId, group_id: groupId, name: "Autumn bake-off", description: null, rules: null,
      allow_participant_voting: false, status: "submission", submission_deadline: null, voting_deadline: null,
      results_publish_at: null, groups: { name: "Baking club", default_locale: "en" }, competition_participants: [],
    }] }));
    await page.route(`${supabaseURL}/rest/v1/rpc/get_my_submission`, (route) => route.fulfill({ json: [] }));
    await page.goto("/dashboard");
    await expect(page.locator("html")).toHaveAttribute("lang", "fi");
    await page.goto(`/group/${groupId}`);
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await expect(page.getByRole("button", { name: /^Account \(/ })).toBeVisible();
    await page.goto(`/competition/${competitionId}`);
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await expect(page.getByText("Open for entries", { exact: true })).toBeVisible();
    // The group's language is no choice of the visitor's: other pages stay Finnish.
    expect(await page.evaluate(() => localStorage.getItem("openjury:locale"))).toBeNull();

    // A fresh page, since this page's init script keeps restoring the session.
    const signedOut = await page.context().newPage();
    await configure(signedOut, false);
    await signedOut.route(`${supabaseURL}/rest/v1/rpc/get_invite_preview`, (route) => route.fulfill({
      json: [{ group_name: "Baking club", expires_at: "2026-12-31T12:00:00Z", default_locale: "en" }],
    }));
    await signedOut.addInitScript(() => localStorage.removeItem("sb-foundation-auth-token"));
    await signedOut.goto(`/invite/${"e".repeat(64)}`);
    await expect(signedOut.getByRole("heading", { name: "Join Baking club" })).toBeVisible();
    await expect(signedOut.locator("html")).toHaveAttribute("lang", "en");
    await expectPhoneLayout(signedOut);
  });

  test("applying a group's language does not load the page again @mobile", async ({ page }) => {
    await mockRealtime(page);
    await configure(page, true);
    await page.route(`${supabaseURL}/rest/v1/groups**`, (route) => route.fulfill({
      json: { id: groupId, name: "Baking club", default_locale: "en" },
    }));
    await page.route(`${supabaseURL}/rest/v1/rpc/get_group_invite`, (route) => route.fulfill({
      json: [{ group_id: groupId, group_name: "Baking club", is_member: true, default_locale: "en" }],
    }));
    // Each distinct request, by path and query, with how often it was sent.
    const counts = new Map<string, number>();
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (!url.pathname.startsWith("/rest/v1/")) return;
      const key = `${url.pathname}?${url.search}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    });
    const sent = (path: string) => [...counts].filter(([key]) => key.startsWith(`${path}?`)).map(([, count]) => count);

    // The group page loads the group, the membership, the overview and the members once.
    await page.goto(`/group/${groupId}?tab=settings`);
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await expect(page.getByRole("heading", { name: "Group settings" })).toBeVisible();
    await page.waitForLoadState("networkidle");
    expect(sent("/rest/v1/groups")).toEqual([1]);
    // The group and its competitions list each check the membership once.
    expect(sent("/rest/v1/group_members")).toEqual([2]);
    expect(sent("/rest/v1/rpc/get_my_groups")).toEqual([1]);
    expect(sent("/rest/v1/rpc/get_group_members")).toEqual([1]);
    expect([...counts].filter(([key, count]) => count > 1 && !key.startsWith("/rest/v1/group_members?"))).toEqual([]);

    // The invite page asks for its invite once.
    counts.clear();
    await page.goto(`/invite/${"f".repeat(64)}`);
    await expect(page.getByText("You are already a member of this group.")).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await page.waitForLoadState("networkidle");
    expect(sent("/rest/v1/rpc/get_group_invite")).toEqual([1]);
  });

  test("an open invite follows the group's language for members @mobile", async ({ page }) => {
    const realtime = await mockRealtime(page);
    await configure(page, true);
    let invite = { group_id: groupId, group_name: "Baking club", is_member: true, default_locale: "fi" };
    await page.route(`${supabaseURL}/rest/v1/rpc/get_group_invite`, (route) => route.fulfill({ json: [invite] }));
    await page.goto(`/invite/${"f".repeat(64)}`);
    await expect(page.getByText("Olet jo tämän ryhmän jäsen.")).toBeVisible();
    await expect.poll(() => realtime.hasChannel(`group:${groupId}`)).toBe(true);

    // An admin switches the group to English: the open invite follows.
    invite = { ...invite, default_locale: "en" };
    realtime.broadcast(`group:${groupId}`, "data_changed");
    await expect(page.getByText("You are already a member of this group.")).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("lang", "en");

    // Nonmembers cannot follow the private group topic, so they do not try.
    const nonmember = await page.context().newPage();
    const nonmemberRealtime = await mockRealtime(nonmember);
    await configure(nonmember, true);
    await nonmember.route(`${supabaseURL}/rest/v1/rpc/get_group_invite`, (route) => route.fulfill({
      json: [{ group_id: secondId, group_name: "Music club", is_member: false, default_locale: "en" }],
    }));
    await nonmember.goto(`/invite/${"f".repeat(64)}`);
    await expect(nonmember.getByRole("button", { name: "Join group" })).toBeVisible();
    await expect.poll(() => nonmemberRealtime.hasChannel(`user:${userId}`)).toBe(true);
    expect(nonmemberRealtime.hasChannel(`group:${secondId}`)).toBe(false);
  });
});

test.describe("with Finnish as the saved choice", () => {
  test.use({ savedLocale: "fi" });

  test("an English group's page stays in Finnish @mobile", async ({ page }) => {
    await configure(page, true);
    await page.route(`${supabaseURL}/rest/v1/groups**`, (route) => route.fulfill({
      json: { id: groupId, name: "Baking club", default_locale: "en" },
    }));
    await page.goto(`/group/${groupId}?tab=settings`);
    // Loaded: the admin's settings show the group's English language.
    await expect(page.getByRole("combobox", { name: "Ryhmän kieli" })).toHaveValue("en");
    await expect(page.getByRole("button", { name: /^Tili \(/ })).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("lang", "fi");
    await expectPhoneLayout(page);
  });
});

test("the group admin page opens on Competitions and keeps the chosen tab @mobile", async ({ page }) => {
  await configure(page, true);
  await page.goto(`/group/${groupId}`);
  const tabs = page.getByRole("tablist", { name: "Group admin sections" }).getByRole("tab");
  await expect(tabs).toHaveText(["Competitions", "Members", "Settings"]);
  await expect(page.getByRole("heading", { level: 1, name: "Baking club" })).toBeVisible();
  await expect(tabs.nth(0)).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("tabpanel")).toHaveAccessibleName("Competitions");
  await expect(page.getByRole("heading", { name: "Group settings" })).toBeHidden();
  await expectPhoneLayout(page);

  await openAdminTab(page, "Settings");
  await expect(page).toHaveURL(/\?tab=settings$/);
  await expect(page.getByRole("heading", { name: "Group settings" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Competitions" })).toBeHidden();
  await page.reload();
  await expect(page.getByRole("heading", { name: "Group settings" })).toBeVisible();
  await tabs.nth(2).press("ArrowLeft");
  await expect(tabs.nth(1)).toBeFocused();
  await expect(page.getByRole("heading", { name: "Members" })).toBeVisible();
  await expectPhoneLayout(page);
});

test("leaving Competitions cancels a draft edit that is still loading", async ({ page }) => {
  await configure(page, true);
  await page.route(`${supabaseURL}/rest/v1/competitions**`, (route) => route.fulfill({ json: [{
    id: secondId, name: "Winter draft", event_type: "live", submission_type: "photo", status: "draft",
    submission_deadline: null, voting_deadline: null, results_publish_at: null, competition_participants: [],
  }] }));
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route(`${supabaseURL}/rest/v1/categories**`, async (route) => {
    await held;
    await route.fulfill({ json: [{ name: "Taste", max_score: 5 }] });
  });
  const requested = page.waitForRequest(/\/rest\/v1\/categories/);
  await page.goto(`/group/${groupId}?editCompetition=${secondId}#competitions`);
  await requested;
  await openAdminTab(page, "Settings");
  release();
  await openAdminTab(page, "Competitions");
  // Enabled again: the held answer has arrived, and it opened nothing.
  const edit = page.getByRole("button", { name: "Edit draft" });
  await expect(edit).toBeEnabled();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await edit.click();
  await expect(page.getByRole("dialog", { name: "Edit draft competition" })).toBeVisible();
});

test("ordinary group members cannot manage group settings", async ({ page }) => {
  await configure(page, true);
  await page.route(`${supabaseURL}/rest/v1/group_members**`, (route) => route.fulfill({
    json: [{ role: "member" }],
  }));

  await page.goto(`/group/${groupId}`);
  await expect(page.getByRole("heading", { name: "Group settings" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Remove group" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Competitions" })).toBeVisible();
  await expect(page.getByRole("tablist")).toHaveCount(0);
});

test("phone sign-in controls support zoom and comfortable touch targets @mobile @android", async ({ page }) => {
  await configure(page);
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto("/");
  await expect(page.getByRole("textbox", { name: "Email address" })).toBeVisible();
  await expectPhoneLayout(page);
  const viewport = await page.locator('meta[name="viewport"]').getAttribute("content");
  expect(viewport).toContain("width=device-width");
  expect(viewport).toContain("viewport-fit=cover");
  expect(viewport).not.toMatch(/user-scalable=no|maximum-scale=1/);
});

test("phone image upload, uncropped preview and removal work @mobile @android", async ({ page }) => {
  await configure(page, true);
  await page.setViewportSize({ width: 320, height: 568 });
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64");
  const saves: Array<{ p_title: string; p_media_keys: string[] }> = [];
  const uploadTypes: string[] = [];
  const deletions: string[][] = [];
  await page.route(`${supabaseURL}/rest/v1/competitions**`, (route) => route.fulfill({
    json: [{ id: secondId, group_id: groupId, name: "Phone photos", max_submission_images: 2, status: "submission", submission_deadline: null, voting_deadline: null, competition_participants: [{ role: "participant" }] }],
  }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_my_submission`, (route) => route.fulfill({ json: [] }));
  await page.route(`${supabaseURL}/rest/v1/rpc/save_submission`, (route) => {
    saves.push(route.request().postDataJSON());
    return route.fulfill({ json: groupId });
  });
  await page.route(`${supabaseURL}/storage/v1/object/**`, (route) => {
    if (route.request().method() === "POST") {
      uploadTypes.push(/Content-Type: (\S+)/i.exec(route.request().postDataBuffer()?.toString("latin1") ?? "")?.[1] ?? "");
      return route.fulfill({ json: { Key: "uploaded.png" } });
    }
    if (route.request().method() === "DELETE") {
      deletions.push(route.request().postDataJSON().prefixes);
      return route.fulfill({ json: [] });
    }
    return route.fulfill({ contentType: "image/png", body: png });
  });
  await page.goto(`/competition/${secondId}`);
  await page.getByRole("textbox", { name: "Entry title" }).fill("My phone photo");
  await expect(page.getByRole("button", { name: "Take a photo" })).toBeVisible();
  const cameraInput = page.locator('input[type="file"][capture="environment"]');
  // image/* lets Android open its photo picker (gallery) and the camera
  // directly; a list of types brought up a generic chooser on Samsung phones.
  await expect(cameraInput).toHaveAttribute("accept", "image/*");
  // One photo per pick, so the picker returns on a tap without a separate Done.
  await expect(page.locator('input[type="file"]:not([capture])')).toHaveAttribute("accept", "image/*");
  await expect(page.locator('input[type="file"]:not([capture])')).not.toHaveAttribute("multiple", /.*/);
  // Labelled buttons, not bare icons.
  await expect(page.getByRole("button", { name: "Take a photo" })).toHaveText("Take a photo");
  await expect(page.getByRole("button", { name: "Choose from gallery" })).toHaveText("Choose from gallery");
  // A first photo entry cannot be sent without a photo.
  await expect(page.getByText("Add at least one photo to your entry.")).toBeVisible();
  await page.getByRole("button", { name: "Submit entry" }).click();
  await expect(page.locator("form").filter({ has: page.getByRole("textbox", { name: "Entry title" }) })
    .getByRole("alert")).toContainText("Add at least one photo: a photo entry cannot be saved without one.");
  expect(saves).toEqual([]);
  // Types are still checked on selection.
  await cameraInput.setInputFiles({ name: "animation.gif", mimeType: "image/gif", buffer: png });
  await expect(page.locator("form").filter({ has: page.getByRole("textbox", { name: "Entry title" }) })
    .getByRole("alert")).toContainText("Choose JPEG, PNG, WebP, HEIC, or HEIF images");
  await cameraInput.setInputFiles({ name: "phone.png", mimeType: "image/png", buffer: png });
  await expect(page.getByText("1 new image selected.")).toBeVisible();
  const pendingPreview = page.getByRole("img", { name: "Your submission image 1", exact: true });
  await expect(pendingPreview).toBeVisible();
  await expect.poll(() => pendingPreview.evaluate((image) => (image as HTMLImageElement).naturalWidth)).toBe(1);
  // Some Android pickers hand over photos without a type: the name decides.
  await page.locator('input[type="file"]:not([capture])').evaluate((element, bytes) => {
    const input = element as HTMLInputElement;
    const transfer = new DataTransfer();
    transfer.items.add(new File([new Uint8Array(bytes)], "phone.HEIC", { type: "" }));
    input.files = transfer.files;
    if (input.files[0].type !== "") throw new Error("Expected an untyped photo");
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }, Array.from(png));
  await expect(page.getByText("2 new images selected.")).toBeVisible();
  await expect(page.getByText("JPEG, PNG, WebP, HEIC, or HEIF · up to 2 images, 10 MB each")).toBeVisible();
  await page.locator('input[type="file"]:not([capture])').setInputFiles({ name: "extra.png", mimeType: "image/png", buffer: png });
  await expect(page.locator("form").filter({ has: page.getByRole("textbox", { name: "Entry title" }) })
    .getByRole("alert")).toContainText("An entry may contain up to 2 images.");
  await expect(page.getByRole("img", { name: "Your submission image 2", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Remove image 1" }).click();
  await expect(page.getByText("1 new image selected.")).toBeVisible();
  await expect(page.getByRole("img", { name: "Your submission image 1", exact: true })).toBeVisible();
  await expectPhoneLayout(page);
  const saveSubmission = page.getByRole("button", { name: "Submit entry" });
  await expect(saveSubmission).toHaveText("Submit entry");
  await expect(page.getByRole("button", { name: "Cancel" })).toHaveCount(0);
  await saveSubmission.focus();
  await page.keyboard.press("Enter");
  // Saved: the form gives way to the entry's summary.
  await expect(page.getByRole("status")).toContainText("Thanks for taking part! Your entry has been saved.");
  await expect(page.getByRole("heading", { name: "Edit your submission" })).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: "Entry title" })).toHaveCount(0);
  expect(saves[1].p_title).toBe("My phone photo");
  expect(saves[1].p_media_keys).toHaveLength(1);
  expect(saves[1].p_media_keys[0]).toMatch(/\.heic$/);
  expect(uploadTypes).toEqual(["image/heic"]);
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Edit your submission" })).toBeFocused();
  const preview = page.getByRole("img", { name: "Your submission image 1", exact: true });
  await preview.scrollIntoViewIfNeeded();
  await expect(preview).toBeVisible();
  await expect.poll(() => preview.evaluate((image) => (image as HTMLImageElement).naturalWidth)).toBe(1);
  await preview.click();
  await expect(page.getByRole("dialog", { name: "Your submission image gallery" })).toBeVisible();
  await expect(page.getByRole("img", { name: "Your submission image 1, full view" })).toBeVisible();
  await expectPhoneLayout(page);
  await page.getByRole("button", { name: "Close gallery" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  // Removing the only photo leaves nothing to send: saving is refused, clearly.
  await page.getByRole("button", { name: "Remove image 1" }).click();
  await expect(page.getByText("Add at least one photo to your entry.")).toBeVisible();
  const saveCount = saves.length;
  await page.getByRole("button", { name: "Save submission" }).click();
  await expect(page.locator("form").getByRole("alert")).toContainText("Add at least one photo: a photo entry cannot be saved without one.");
  expect(saves).toHaveLength(saveCount);
  expect(deletions).toEqual([]);
  // Cancel brings the sent entry back unchanged.
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByRole("textbox", { name: "Entry title" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Edit", exact: true })).toBeFocused();
  await expect(page.getByText("My phone photo")).toBeVisible();
});

test("text competitions accept editable text submissions without uploading media", async ({ page }) => {
  await configure(page, true);
  const saves: Array<Record<string, unknown>> = [];
  await page.route(`${supabaseURL}/rest/v1/competitions**`, (route) => route.fulfill({
    json: [{
      id: secondId,
      group_id: groupId,
      name: "Poetry competition",
      submission_type: "text",
      status: "submission",
      submission_deadline: null,
      voting_deadline: null,
      competition_participants: [{ role: "participant" }],
    }],
  }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_my_submission`, (route) =>
    route.fulfill({ json: [] }));
  await page.route(`${supabaseURL}/rest/v1/rpc/save_text_submission`, (route) => {
    saves.push(route.request().postDataJSON());
    return route.fulfill({ json: groupId });
  });
  const mediaRequests: string[] = [];
  await page.route(`${supabaseURL}/storage/v1/**`, (route) => {
    mediaRequests.push(route.request().url());
    return route.fulfill({ status: 400, json: { message: "Unexpected media request" } });
  });

  await page.goto(`/competition/${secondId}`);
  await page.getByRole("textbox", { name: "Entry title" }).fill("A short poem");
  const text = page.getByRole("textbox", { name: "Your text entry" });
  await expect(text).toHaveAttribute("maxlength", "10000");
  await text.fill("First line\nSecond line");
  await expect(page.getByRole("button", { name: "Take a photo" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Choose from gallery" })).toHaveCount(0);
  await expectPhoneLayout(page);
  await page.getByRole("button", { name: "Submit entry" }).click();
  await expect.poll(() => saves).toEqual([{
    p_competition_id: secondId,
    p_entry_id: null,
    p_title: "A short poem",
    p_submission_text: "First line\nSecond line",
  }]);
  await expect(page.getByRole("status")).toContainText("Thanks for taking part! Your entry has been saved.");
  // The sent text stays readable from the summary.
  await page.getByText("Read your entry").click();
  await expect(page.getByText(/First line\s+Second line/)).toBeVisible();
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(page.getByRole("status")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Edit your submission" })).toBeVisible();
  await text.fill("Updated poem");
  expect(mediaRequests).toEqual([]);
});

test("participants can read their submitted text during voting @mobile", async ({ page }) => {
  await configure(page, true);
  let canVote = false;
  await page.route(`${supabaseURL}/rest/v1/competitions**`, (route) => route.fulfill({
    json: [{
      id: secondId, group_id: groupId, name: "Poetry competition", submission_type: "text",
      status: "voting", allow_participant_voting: canVote,
      competition_participants: [{ role: "participant" }],
    }],
  }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_my_submission`, (route) => route.fulfill({
    json: [{ id: groupId, title: "A short poem", media_keys: [], submission_text: "First line\nSecond line" }],
  }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_blind_voting_entries`, (route) => route.fulfill({ json: [] }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_my_ballot`, (route) => route.fulfill({ json: [] }));

  for (const votingAllowed of [false, true]) {
    canVote = votingAllowed;
    await page.goto(`/competition/${secondId}`);
    const ownEntry = page.getByRole("region", { name: "Your entry" });
    const text = ownEntry.getByText("First line Second line");
    await expect(text).toBeHidden();
    await ownEntry.getByText("Read your entry").click();
    await expect(text).toBeVisible();
    await expect(text).toHaveCSS("white-space", "pre-wrap");
    await ownEntry.getByText("Read your entry").click();
    await expect(text).toBeHidden();
    await expectPhoneLayout(page);
  }
});

test("decorative entry thumbnails only download the first image @mobile", async ({ page }) => {
  await configure(page, true);
  let status = "submission";
  const keys = ["first.png", "second.png", "third.png"];
  const downloads: string[] = [];
  await page.route(`${supabaseURL}/rest/v1/competitions**`, (route) => route.fulfill({
    json: [{ id: secondId, group_id: groupId, name: "Photo competition", status, competition_participants: [{ role: "participant" }] }],
  }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_my_submission`, (route) => route.fulfill({
    json: [{ id: groupId, title: "My photos", media_keys: keys }],
  }));
  await page.route(`${supabaseURL}/storage/v1/object/**`, (route) => {
    downloads.push(new URL(route.request().url()).pathname.split("/").pop()!);
    return route.fulfill({ contentType: "image/png", body: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64") });
  });
  await page.goto(`/competition/${secondId}`);
  await expect(page.getByRole("region", { name: "Your entry" }).locator('img[alt=""]')).toBeVisible();
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("button", { name: "Save submission" }).scrollIntoViewIfNeeded();
  await expect(page.getByRole("img", { name: "Your submission image 3", exact: true })).toBeVisible();
  expect(downloads.filter((key) => key === "first.png")).toHaveLength(2);
  expect(downloads.filter((key) => key === "second.png")).toHaveLength(1);
  expect(downloads.filter((key) => key === "third.png")).toHaveLength(1);

  status = "voting";
  downloads.length = 0;
  await page.goto(`/competition/${secondId}`);
  const ownEntry = page.getByRole("region", { name: "Your entry" });
  await expect.poll(() => downloads.length).toBe(3);
  await ownEntry.getByRole("button", { name: "Your submission image 1" }).click();
  await expect(page.getByRole("dialog", { name: "Your submission image gallery" })).toContainText("1 / 3");
});

for (const failureStage of ["initial save", "upload", "final save"] as const) {
  test(`photo submission shows ${failureStage} errors and can retry @mobile`, async ({ page }) => {
    await configure(page, true);
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64");
    let fail = true;
    let saveCount = 0;
    const uploads: string[] = [];
    const deletions: string[][] = [];
    const message = failureStage === "upload" ? "Upload denied" : "Submissions are not open";
    await page.route(`${supabaseURL}/rest/v1/group_members**`, (route) => route.fulfill({ json: [{ role: "member" }] }));
    await page.route(`${supabaseURL}/rest/v1/competitions**`, (route) => route.fulfill({
      json: [{ id: secondId, group_id: groupId, name: "Photo errors", status: "submission", submission_deadline: null, voting_deadline: null, competition_participants: [{ role: "participant" }] }],
    }));
    await page.route(`${supabaseURL}/rest/v1/rpc/get_my_submission`, (route) => route.fulfill({ json: [] }));
    await page.route(`${supabaseURL}/rest/v1/rpc/save_submission`, (route) => {
      saveCount++;
      if (fail && (failureStage === "initial save" || (failureStage === "final save" && saveCount === 2))) {
        return route.fulfill({ status: 400, json: { code: "55000", message } });
      }
      return route.fulfill({ json: groupId });
    });
    await page.route(`${supabaseURL}/storage/v1/object/**`, (route) => {
      if (route.request().method() === "POST") {
        if (fail && failureStage === "upload") {
          return route.fulfill({ status: 400, json: { statusCode: "403", error: "Forbidden", message } });
        }
        uploads.push(new URL(route.request().url()).pathname.split("/competition-submissions/")[1]);
        return route.fulfill({ json: { Key: "uploaded.png" } });
      }
      if (route.request().method() === "DELETE") {
        deletions.push(route.request().postDataJSON().prefixes);
        return route.fulfill({ json: [] });
      }
      return route.fulfill({ contentType: "image/png", body: png });
    });
    await page.goto(`/competition/${secondId}`);
    await page.getByRole("textbox", { name: "Entry title" }).fill("Retry photo");
    await page.locator('input[type="file"]:not([capture])').setInputFiles({ name: "photo.png", mimeType: "image/png", buffer: png });
    await page.getByRole("button", { name: "Submit entry" }).click();
    await expect(page.getByRole("main").getByRole("alert")).toHaveText(`Unable to save submission: ${message}`);
    await expect(page.getByText("1 new image selected.")).toBeVisible();
    expect(deletions).toEqual(failureStage === "final save" ? [[uploads[0]]] : []);

    fail = false;
    // After the first failed step an entry may exist, so the button can read either way.
    await page.getByRole("button", { name: /^(Submit entry|Save submission)$/ }).click();
    await expect(page.getByRole("status")).toContainText("Thanks for taking part! Your entry has been saved.");
    await expect(page.getByRole("main").getByRole("alert")).toHaveCount(0);
    await expect(page.getByText("1 new image selected.")).toHaveCount(0);
  });
}

test("existing submission images are deleted only after a successful save @mobile", async ({ page }) => {
  await configure(page, true);
  const key = `${secondId}/${groupId}/00000000-0000-4000-8000-000000000204.png`;
  const kept = `${secondId}/${groupId}/00000000-0000-4000-8000-000000000205.png`;
  const existing = { id: groupId, title: "Existing photo", media_keys: [key, kept] };
  let fail = true;
  const deletions: string[][] = [];
  await page.route(`${supabaseURL}/rest/v1/group_members**`, (route) => route.fulfill({ json: [{ role: "member" }] }));
  await page.route(`${supabaseURL}/rest/v1/competitions**`, (route) => route.fulfill({
    json: [{ id: secondId, group_id: groupId, name: "Photo removal", status: "submission", submission_deadline: null, voting_deadline: null, competition_participants: [{ role: "participant" }] }],
  }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_my_submission`, (route) => route.fulfill({ json: [existing] }));
  await page.route(`${supabaseURL}/rest/v1/rpc/save_submission`, (route) => {
    const keys = route.request().postDataJSON().p_media_keys as string[];
    if (fail && keys.length === 1) {
      return route.fulfill({ status: 400, json: { message: "Unable to update media" } });
    }
    existing.media_keys = keys;
    return route.fulfill({ json: groupId });
  });
  await page.route(`${supabaseURL}/storage/v1/object/**`, (route) => {
    if (route.request().method() === "DELETE") {
      deletions.push(route.request().postDataJSON().prefixes);
      return route.fulfill({ json: [] });
    }
    return route.fulfill({ contentType: "image/png", body: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64") });
  });
  await page.goto(`/competition/${secondId}`);
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  // The gallery loads its images only once it nears the viewport, so scroll to the form first.
  await page.getByRole("button", { name: "Save submission" }).scrollIntoViewIfNeeded();
  await page.getByRole("img", { name: "Your submission image 1", exact: true }).scrollIntoViewIfNeeded();
  await page.getByRole("button", { name: "Remove image 1" }).click();
  await expect(page.getByRole("status")).toContainText("Save submission to delete the removed images.");
  expect(deletions).toEqual([]);
  await page.getByRole("button", { name: "Save submission" }).click();
  await expect(page.getByRole("main").getByRole("alert")).toHaveText("Unable to save submission: Unable to update media");
  expect(existing.media_keys).toEqual([key, kept]);
  expect(deletions).toEqual([]);

  fail = false;
  await page.getByRole("button", { name: "Save submission" }).click();
  await expect.poll(() => deletions).toEqual([[key]]);
  await expect(page.getByRole("main").getByRole("alert")).toHaveCount(0);
  expect(existing.media_keys).toEqual([kept]);
  await page.reload();
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Edit your submission" })).toBeVisible();
  await expect(page.getByRole("img", { name: "Your submission image 2", exact: true })).toHaveCount(0);
});

test("coming back from the camera or photo picker keeps the entry form in place @mobile", async ({ page }) => {
  await configure(page, true);
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64");
  await page.route(`${supabaseURL}/rest/v1/competitions**`, (route) => route.fulfill({
    json: [{ id: secondId, group_id: groupId, name: "Phone photos", status: "submission", submission_deadline: null, voting_deadline: null, competition_participants: [{ role: "participant" }] }],
  }));
  let lookups = 0;
  await page.route(`${supabaseURL}/rest/v1/rpc/get_my_submission`, (route) => {
    lookups++;
    return route.fulfill({ json: [] });
  });
  await page.goto(`/competition/${secondId}`);
  await page.getByRole("textbox", { name: "Entry title" }).fill("Taken just now");
  const gallery = page.locator('input[type="file"]:not([capture])');
  await gallery.evaluate((input) => { (input as HTMLInputElement & { marked?: boolean }).marked = true; });
  await gallery.scrollIntoViewIfNeeded();
  const scrolled = await page.evaluate(() => window.scrollY);
  // The page becomes visible again as the picker closes, and the app refreshes.
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect.poll(() => lookups).toBe(2);
  // Nothing was torn down: same input (a photo still on its way lands), same place, same fields.
  expect(await gallery.evaluate((input) => (input as HTMLInputElement & { marked?: boolean }).marked)).toBe(true);
  expect(await page.evaluate(() => window.scrollY)).toBe(scrolled);
  await expect(page.getByRole("status").filter({ hasText: "Loading competition" })).toHaveCount(0);
  await gallery.setInputFiles({ name: "late.png", mimeType: "image/png", buffer: png });
  await expect(page.getByText("1 new image selected.")).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Entry title" })).toHaveValue("Taken just now");
});

test("an existing entry changes only in its final save, and a large photo must finish preparing @mobile", async ({ page }) => {
  await configure(page, true);
  const existing = { id: groupId, title: "Old title", media_keys: [`${secondId}/${groupId}/00000000-0000-4000-8000-000000000301.png`] };
  const saves: Array<{ p_title: string }> = [];
  let failUpload = true;
  await page.route(`${supabaseURL}/rest/v1/competitions**`, (route) => route.fulfill({
    json: [{ id: secondId, group_id: groupId, name: "Phone photos", status: "submission", submission_deadline: null, voting_deadline: null, competition_participants: [{ role: "participant" }] }],
  }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_my_submission`, (route) => route.fulfill({ json: [existing] }));
  await page.route(`${supabaseURL}/rest/v1/rpc/save_submission`, (route) => {
    saves.push(route.request().postDataJSON());
    return route.fulfill({ json: groupId });
  });
  await page.route(`${supabaseURL}/storage/v1/object/**`, (route) => {
    if (route.request().method() === "POST") {
      return failUpload
        ? route.fulfill({ status: 400, json: { statusCode: "403", error: "Forbidden", message: "Upload denied" } })
        : route.fulfill({ json: { Key: "uploaded.png" } });
    }
    return route.fulfill({ contentType: "image/png", body: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64") });
  });
  // Resizing a large photo waits until the test lets it finish.
  await page.addInitScript(() => {
    const decode = window.createImageBitmap.bind(window);
    const held: Array<() => void> = [];
    Object.assign(window, { releasePhotos: () => held.splice(0).forEach((release) => release()) });
    window.createImageBitmap = (() => new Promise((resolve) => {
      held.push(() => void decode(new ImageData(4, 3)).then(resolve));
    })) as typeof window.createImageBitmap;
  });
  const pickLarge = () => page.locator('input[type="file"]:not([capture])').evaluate((element) => {
    const input = element as HTMLInputElement;
    const transfer = new DataTransfer();
    transfer.items.add(new File([new Uint8Array(11 * 1024 * 1024)], "big.jpg", { type: "image/jpeg" }));
    input.files = transfer.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  const release = () => page.evaluate(() => (window as unknown as { releasePhotos: () => void }).releasePhotos());
  await page.goto(`/competition/${secondId}`);
  const edit = page.getByRole("button", { name: "Edit", exact: true });

  // Cancelled while preparing: the late result does not come back.
  await edit.click();
  await pickLarge();
  await expect(page.getByRole("button", { name: "Preparing photo…" })).toBeDisabled();
  await page.getByRole("button", { name: "Cancel" }).click();
  // Reopened before the cancelled resize finishes: Save is not held up by it.
  await edit.click();
  await expect(page.getByRole("button", { name: "Save submission" })).toBeEnabled();
  await release();
  await expect(page.getByText("1 new image selected.")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Save submission" })).toBeEnabled();

  // Prepared: scaled under the limit and ready to save.
  await page.getByRole("textbox", { name: "Entry title" }).fill("New title");
  await pickLarge();
  await release();
  await expect(page.getByText("1 new image selected.")).toBeVisible();
  // A failed upload saves nothing: the entry keeps its old title.
  await page.getByRole("button", { name: "Save submission" }).click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText("Upload denied");
  expect(saves).toEqual([]);
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByRole("region", { name: "Your entry" })).toContainText("Old title");
  // Retried, it is one save with the new title and both photos.
  failUpload = false;
  await edit.click();
  await page.getByRole("textbox", { name: "Entry title" }).fill("New title");
  await pickLarge();
  await release();
  await page.getByRole("button", { name: "Save submission" }).click();
  await expect(page.getByRole("status")).toContainText("Thanks for taking part! Your entry has been saved.");
  expect(saves).toHaveLength(1);
  expect(saves[0]).toMatchObject({ p_entry_id: groupId, p_title: "New title" });
  expect((saves[0] as unknown as { p_media_keys: string[] }).p_media_keys).toHaveLength(2);
});

test("a competition that becomes unavailable is cleared on refresh", async ({ page }) => {
  await configure(page, true);
  let available = true;
  await page.route(`${supabaseURL}/rest/v1/competitions**`, (route) => route.fulfill({
    json: available
      ? [{ id: secondId, group_id: groupId, name: "Soon gone", status: "submission", submission_deadline: null, voting_deadline: null, competition_participants: [{ role: "participant" }] }]
      : [],
  }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_my_submission`, (route) => route.fulfill({ json: [{ id: groupId, title: "My entry", media_keys: [] }] }));
  await page.goto(`/competition/${secondId}`);
  await expect(page.getByRole("region", { name: "Your entry" })).toContainText("My entry");
  available = false;
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(page.getByRole("main").getByRole("alert")).toContainText("Competition not found or access denied.");
  await expect(page.getByText("My entry")).toHaveCount(0);
  await expect(page.getByRole("heading", { level: 1, name: "Soon gone" })).toHaveCount(0);
});

test("off-screen private voting media is deferred until scrolling @mobile", async ({ page }) => {
  await configure(page, true);
  await page.setViewportSize({ width: 320, height: 568 });
  const downloads: string[] = [];
  await page.route(`${supabaseURL}/rest/v1/competitions**`, (route) => route.fulfill({
    json: [{ id: secondId, group_id: groupId, name: "Photo jury", status: "voting", submission_deadline: null, voting_deadline: null, competition_participants: [{ role: "audience" }] }],
  }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_my_submission`, (route) => route.fulfill({ json: [] }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_my_ballot`, (route) => route.fulfill({ json: [] }));
  await page.route(`${supabaseURL}/rest/v1/categories**`, (route) => route.fulfill({
    json: Array.from({ length: 10 }, (_, index) => ({ id: `category-${index}`, name: `Criterion ${index}`, max_score: 5 })),
  }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_blind_voting_entries`, (route) => route.fulfill({
    json: [
      { entry_number: 1, media_keys: ["first.png", "detail.png"] },
      { entry_number: 2, media_keys: ["second.png"] },
      { entry_number: 3, media_keys: Array.from({ length: 10 }, (_, index) => `many-${index}.png`) },
    ],
  }));
  await page.route(`${supabaseURL}/storage/v1/object/**`, (route) => {
    downloads.push(route.request().url().split("/").at(-1)!);
    return route.fulfill({ contentType: "image/png", body: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64") });
  });
  // Hold the downloads to see the reserved space: the scores must not move when photos arrive.
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route(`${supabaseURL}/storage/v1/object/**/detail.png`, async (route) => {
    await held;
    await route.fallback();
  });
  await page.goto(`/competition/${secondId}`);
  await page.getByRole("heading", { name: "Entry 1", exact: true }).scrollIntoViewIfNeeded();
  const firstScore = page.locator("#entry-1").getByRole("group").first();
  await expect(page.getByRole("img", { name: "Anonymous entry 1 image 1", exact: true })).toBeVisible();
  const before = (await firstScore.boundingBox())!.y - (await page.locator("#entry-1").boundingBox())!.y;
  release();
  await expect(page.getByRole("img", { name: "Anonymous entry 1 image 1", exact: true })).toBeVisible();
  await expect(page.getByRole("img", { name: "Anonymous entry 1 image 2", exact: true })).toBeVisible();
  expect(downloads).toEqual(["first.png", "detail.png"]);
  const after = (await firstScore.boundingBox())!.y - (await page.locator("#entry-1").boundingBox())!.y;
  expect(after).toBe(before);
  // The first photo is judged at the ballot's full width; the rest are thumbnails.
  const [card, lead, detail] = await Promise.all([
    page.locator("#entry-1").boundingBox(),
    page.getByRole("img", { name: "Anonymous entry 1 image 1", exact: true }).boundingBox(),
    page.getByRole("img", { name: "Anonymous entry 1 image 2", exact: true }).boundingBox(),
  ]);
  expect(lead!.width).toBeGreaterThanOrEqual(card!.width - 1);
  expect(detail!.width).toBeLessThan(100);
  // Either opens the gallery at that photo.
  await page.getByRole("img", { name: "Anonymous entry 1 image 2", exact: true }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("heading", { name: "Entry 2", exact: true }).scrollIntoViewIfNeeded();
  await expect(page.getByRole("img", { name: "Anonymous entry 2 image 1", exact: true })).toBeVisible();
  expect(downloads).toEqual(["first.png", "detail.png", "second.png"]);
  await expectPhoneLayout(page);
  // After the layout check: a scrolled thumbnail row has photos past the edge by design.
  // Ten photos overflow the thumbnail row; it scrolls without a scrollbar that
  // would push the scores down once they arrive.
  await page.getByRole("heading", { name: "Entry 3", exact: true }).scrollIntoViewIfNeeded();
  const strip = page.locator("#entry-3 ul");
  const stripHeight = (await strip.boundingBox())!.height;
  await expect(page.getByRole("img", { name: "Anonymous entry 3 image 10", exact: true })).toBeAttached();
  expect(await strip.evaluate((list) => list.scrollWidth > list.clientWidth)).toBe(true);
  expect((await strip.boundingBox())!.height).toBe(stripHeight);
});

async function mockRealtime(page: Page) {
  const channels = new Map<string, { socket: import("@playwright/test").WebSocketRoute; joinRef: string }>();
  await page.routeWebSocket("wss://foundation.supabase.co/realtime/v1/websocket**", (socket) => {
    socket.onMessage((message) => {
      if (typeof message !== "string") return;
      const [joinRef, ref, topic, event] = JSON.parse(message) as [string, string, string, string];
      if (event === "phx_join") {
        channels.set(topic, { socket, joinRef });
        socket.send(JSON.stringify([joinRef, ref, topic, "phx_reply", { status: "ok", response: {} }]));
      } else if (event === "heartbeat") {
        socket.send(JSON.stringify([null, ref, "phoenix", "phx_reply", { status: "ok", response: {} }]));
      }
    });
  });
  return {
    hasChannel: (topic: string) => channels.has(`realtime:${topic}`),
    broadcast(topic: string, event: string) {
      const channel = channels.get(`realtime:${topic}`);
      if (!channel) throw new Error(`Realtime channel not joined: ${topic}`);
      channel.socket.send(JSON.stringify([
        channel.joinRef,
        null,
        `realtime:${topic}`,
        "broadcast",
        { event, payload: { version: 1 } },
      ]));
    },
  };
}

test("unconfigured deployments run the in-browser demo without network data", async ({ page }) => {
  test.setTimeout(120_000);
  await page.route("**/runtime-config.js", (route) => route.fulfill({
    contentType: "application/javascript",
    body: 'window.__OPENJURY_CONFIG__ = {SUPABASE_URL: "", SUPABASE_ANON_KEY: ""};',
  }));
  const apiRequests: string[] = [];
  page.on("request", (request) => { if (/\/(rest|auth|storage)\/v1\//.test(request.url())) apiRequests.push(request.url()); });
  for (const path of ["/", "/dashboard"]) {
    await page.goto(path);
    await expect(page.getByRole("complementary", { name: "Demo mode" })).toBeVisible({ timeout: 60_000 });
    await expect(page.getByRole("button", { name: "Account (alex@demo.openjury.app)" })).toBeVisible({ timeout: 60_000 });
    await expect(page.getByRole("button", { name: "Send sign-in link" })).toHaveCount(0);
  }
  await expect(page.getByRole("link", { name: "Northside Makers" })).toBeVisible();
  await page.getByRole("button", { name: "Account (alex@demo.openjury.app)" }).click();
  await page.locator("#account-menu-slot").getByRole("link", { name: "Profile" }).click();
  await expect(page.getByText("Alex Rivera", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Edit name" }).click();
  await expect(page.getByRole("textbox", { name: "Your name" })).toHaveValue("Alex Rivera");
  await page.getByRole("textbox", { name: "Your name" }).fill("Demo Alex");
  await page.getByRole("button", { name: "Save name", exact: true }).click();
  await expect(page.getByText("Your name has been saved.")).toBeVisible();
  await page.reload();
  await expect(page.getByText("Demo Alex", { exact: true })).toBeVisible({ timeout: 60_000 });
  await page.getByRole("button", { name: "Edit name" }).click();
  await expect(page.getByRole("textbox", { name: "Your name" })).toHaveValue("Demo Alex", { timeout: 60_000 });
  expect(apiRequests).toEqual([]);
});

test("theme preference supports white, dark, and automatic system mode", async ({ page }) => {
  // A mocked signed-in account: the in-browser demo would cost seconds to start.
  await configure(page, true);
  await page.goto("/");
  const account = page.getByRole("button", { name: /^Account/ });
  await account.click();
  const theme = page.getByRole("combobox", { name: "Theme" });
  await expect(theme.locator("option")).toHaveText(["White", "Dark", "Auto"]);
  await theme.selectOption("dark");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(page.locator("body")).toHaveCSS("background-color", "rgb(15, 18, 34)");

  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await account.click();
  await page.getByRole("combobox", { name: "Theme" }).selectOption("auto");
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.emulateMedia({ colorScheme: "light" });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "white");
  await page.getByRole("combobox", { name: "Theme" }).selectOption("white");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "white");
});

test("configured signed-out routes prompt login without group queries", async ({ page }) => {
  await configure(page);
  const groupRequests: string[] = [];
  page.on("request", (request) => { if (request.url().includes("/rest/v1/")) groupRequests.push(request.url()); });
  for (const path of ["/", "/dashboard", `/group/${groupId}`]) {
    await page.goto(path);
    await expect(page.getByRole("heading", { name: "Sign in to OpenJury" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Create group", exact: true })).toHaveCount(0);
  }
  expect(groupRequests).toEqual([]);
});

test("home shows one introduction when signed out and a personal overview when signed in", async ({ page }) => {
  await configure(page);
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Competitions for every community");
  await expect(page.getByRole("heading", { name: "Sign in to OpenJury" })).toBeVisible();
  await expect(page.getByText("Your community. Your jury.")).toHaveCount(0);
});

test("signed-in home shows totals and up to three competitions waiting for the user", async ({ page }) => {
  await configure(page, true);
  await page.clock.setFixedTime(new Date("2026-10-20T10:00:00Z"));
  const ids = ["c1111111-1111-4111-8111-111111111111", "c2222222-2222-4222-8222-222222222222", "c3333333-3333-4333-8333-333333333333",
    "c4444444-4444-4444-8444-444444444444", "c5555555-5555-4555-8555-555555555555"];
  await page.route(`${supabaseURL}/rest/v1/rpc/get_my_competition_actions`, (route) => route.fulfill({
    json: ids.slice(0, 4).map((id, index) => ({ competition_id: id, action: index === 0 ? "vote" : "submit" })),
  }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_my_overview`, (route) => route.fulfill({ json: [{
    group_count: 2, active_competition_count: 3, entry_count: 5, voted_entry_count: 1, win_count: 2, podium_count: 4,
  }] }));
  let competitionQuery = "";
  await page.route(`${supabaseURL}/rest/v1/competitions**`, (route) => {
    competitionQuery = decodeURIComponent(route.request().url());
    return route.fulfill({ json: ids.map((id, index) => ({
      id, name: `Competition ${index + 1}`, status: index === 0 ? "voting" : "submission",
      submission_deadline: `2026-11-0${index + 1}T12:00:00Z`, voting_deadline: index === 0 ? "2026-10-30T12:00:00Z" : null,
      groups: { id: groupId, name: "Baking club" }, competition_participants: index === 0 ? [{ role: "audience" }] : [],
    })) });
  });
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Welcome back");
  const activity = page.getByRole("region", { name: "Your activity" });
  await expect(activity).toContainText("Active competitions3");
  await expect(activity).toContainText("Wins2");
  await expect(activity).toContainText("4 podium finishes");
  await expect(activity).toContainText("Voted on 1 entry");
  expect(competitionQuery).toContain("status=in.(submission,voting)");
  // Only competitions waiting on the user, soonest deadline first, three at most.
  const items = page.locator("section.app-card").filter({ has: page.getByRole("heading", { name: "Waiting for you" }) }).getByRole("listitem");
  await expect(items).toHaveCount(3);
  await expect(items.nth(0)).toContainText("Competition 1");
  await expect(items.nth(0).getByRole("link", { name: "Vote now: Competition 1" })).toHaveAttribute("href", `/competition/${ids[0]}`);
  await expect(items.nth(0).getByRole("link", { name: "Baking club" })).toHaveAttribute("href", `/group/${groupId}`);
  await expect(items.nth(1).getByRole("link", { name: "Submit your entry: Competition 2" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Competition 5" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "1 more waiting for you" })).toHaveAttribute("href", "/competitions");
  await expect(page.getByRole("link", { name: "All competitions" })).toHaveAttribute("href", "/competitions");
  await expectPhoneLayout(page);
});

test("each main section highlights its tab, and four tabs fit small phones @mobile @android", async ({ page }) => {
  await configure(page, true);
  await page.setViewportSize({ width: 320, height: 700 });
  const tabs = page.getByRole("navigation", { name: "Mobile navigation" });
  for (const [path, tab] of [
    ["/", "Home"], ["/competitions", "Competitions"], [`/competition/${secondId}`, "Competitions"],
    ["/dashboard", "Groups"], [`/group/${groupId}`, "Groups"], ["/profile", "Profile"],
  ]) {
    await page.goto(path);
    await expect(tabs.getByRole("link")).toHaveText(["Home", "Competitions", "Groups", "Profile"]);
    await expect(tabs.getByRole("link", { name: tab, exact: true })).toHaveAttribute("aria-current", "page");
    await expect(tabs.locator("[aria-current=page]")).toHaveCount(1);
  }
  // Every label fits its tab, and the bar fits the screen.
  const tabsFit = await tabs.getByRole("link").evaluateAll((links) => links.every((link) => {
    const box = link.getBoundingClientRect();
    const label = link.querySelector("span")!;
    return box.left >= 0 && box.right <= window.innerWidth && label.scrollWidth <= label.clientWidth + 1 && box.height >= 44;
  }));
  expect(tabsFit).toBe(true);
  await expect(page.getByRole("navigation", { name: "Main navigation" }).getByRole("link", { name: "Competitions" })).toHaveCount(0);
  await expectPhoneLayout(page);
});

test("the account menu scrolls on a phone held sideways, clear of the tab bar", async ({ page }) => {
  await configure(page, true);
  await page.setViewportSize({ width: 568, height: 320 });
  await page.goto("/dashboard");
  await page.getByRole("button", { name: /^Account \(/ }).click();
  const about = page.getByRole("button", { name: "About OpenJury" });
  await about.scrollIntoViewIfNeeded();
  const [item, tabs] = [await about.boundingBox(), await page.getByRole("navigation", { name: "Mobile navigation" }).boundingBox()];
  expect(item!.y + item!.height).toBeLessThanOrEqual(tabs!.y);
  await about.click();
  await expect(page.getByRole("dialog", { name: "About OpenJury" })).toBeVisible();
});

test("wider screens show the main sections in the header instead of a tab bar", async ({ page }) => {
  await configure(page, true);
  await page.setViewportSize({ width: 1024, height: 800 });
  await page.goto(`/competition/${secondId}`);
  const header = page.getByRole("navigation", { name: "Main navigation" });
  await expect(header.getByRole("link", { name: /^(Home|Competitions|Groups|Profile)$/ })).toHaveText(["Home", "Competitions", "Groups"]);
  await expect(header.getByRole("link", { name: "Competitions" })).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("navigation", { name: "Mobile navigation" })).toBeHidden();
  await header.getByRole("link", { name: "Groups" }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(header.getByRole("link", { name: "Groups" })).toHaveAttribute("aria-current", "page");
});

test("the competitions page sorts every group's competitions by what they need @mobile", async ({ page }) => {
  await configure(page, true);
  await page.clock.setFixedTime(new Date("2026-12-21T10:00:00Z"));
  const otherGroup = "33333333-3333-4333-8333-333333333333";
  const id = (n: number) => `c${n}${n}${n}${n}${n}${n}${n}${n}-${n}${n}${n}${n}-4${n}${n}${n}-8${n}${n}${n}-${String(n).repeat(12)}`;
  const competition = (n: number, name: string, status: string, group: string, extra: Record<string, unknown> = {}) => ({
    id: id(n), name, status, group_id: group, submission_deadline: null, voting_deadline: null, results_publish_at: null,
    groups: { id: group, name: group === groupId ? "Baking club" : "Choir" }, competition_participants: [], ...extra,
  });
  await page.route(`${supabaseURL}/rest/v1/competitions**`, (route) => route.fulfill({ json: [
    competition(1, "Vote on cakes", "voting", otherGroup, { voting_deadline: "2026-12-21T12:00:00Z" }),
    competition(2, "Open bake-off", "submission", groupId),
    competition(3, "Admin review", "review_pending", groupId),
    competition(4, "Member review", "review_pending", otherGroup),
    competition(5, "Admin draft", "draft", groupId),
    competition(6, "Member draft", "draft", otherGroup),
    competition(7, "Recent results", "results_published", groupId),
    competition(8, "Old results", "results_published", otherGroup),
  ] }));
  await page.route(`${supabaseURL}/rest/v1/group_members**`, (route) => route.fulfill({ json: [
    { group_id: groupId, role: "admin" }, { group_id: otherGroup, role: "member" },
  ] }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_my_competition_actions`, (route) => route.fulfill({
    json: [{ competition_id: id(1), action: "vote" }],
  }));
  const counts = { joined_count: 4, participant_count: 3, submitted_count: 2, complete_ballot_count: 1, eligible_voter_count: 4 };
  await page.route(`${supabaseURL}/rest/v1/rpc/get_my_competition_progress`, (route) => route.fulfill({ json: [
    { competition_id: id(1), ...counts, finished_at: null }, { competition_id: id(2), ...counts, finished_at: null },
    { competition_id: id(7), ...counts, finished_at: "2026-12-16T10:00:00Z" },
    { competition_id: id(8), ...counts, finished_at: "2026-11-20T10:00:00Z" },
  ] }));
  await page.goto("/competitions");
  const section = (title: string) => page.locator("section.app-card").filter({ has: page.getByRole("heading", { name: title, exact: true }) });
  const names = (title: string) => section(title).getByRole("listitem").getByRole("link", { name: /^(?!.*:)/ }).filter({ hasNotText: /^(Baking club|Choir)$/ });

  await expect(names("Waiting for you")).toHaveText(["Vote on cakes"]);
  await expect(section("Waiting for you").getByRole("link", { name: "Vote now: Vote on cakes" })).toHaveAttribute("href", `/competition/${id(1)}`);
  await expect(section("Waiting for you").getByRole("link", { name: "Choir" })).toHaveAttribute("href", `/group/${otherGroup}`);
  await expect(section("Waiting for you").locator("time")).toHaveText("Voting closes in 2 hours");
  await expect(names("Open now")).toHaveText(["Open bake-off", "Member review"]);
  await expect(section("Open now")).toContainText("2 of 3 submitted");
  // Drafts and reviews are listed only in groups the user administers.
  await expect(names("Being prepared")).toHaveText(["Admin review", "Admin draft"]);
  await expect(page.getByText("Member draft")).toHaveCount(0);
  await expect(page.getByText("Create new competitions from the group page.")).toBeVisible();
  // Results from the last 14 days, older ones behind the history button.
  await expect(names("Finished")).toHaveText(["Recent results"]);
  await expect(page.getByText("Old results")).toHaveCount(0);
  await expectPhoneLayout(page);
  await page.getByRole("button", { name: "Show history (1)" }).click();
  await expect(section("Finished").getByRole("region", { name: "History" })).toContainText("Old results");
});

test("members see no preparation section or admin note on the competitions page", async ({ page }) => {
  await configure(page, true);
  await page.route(`${supabaseURL}/rest/v1/group_members**`, (route) => route.fulfill({ json: [{ group_id: groupId, role: "member" }] }));
  await page.route(`${supabaseURL}/rest/v1/competitions**`, (route) => route.fulfill({ json: [
    { id: secondId, name: "Draft", status: "draft", group_id: groupId, submission_deadline: null, voting_deadline: null,
      results_publish_at: null, groups: { id: groupId, name: "Baking club" }, competition_participants: [] },
  ] }));
  await page.goto("/competitions");
  await expect(page.getByRole("heading", { name: "Open now" })).toBeVisible();
  await expect(page.getByText("No competitions are open right now.")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Being prepared" })).toHaveCount(0);
  await expect(page.getByText("Create new competitions from the group page.")).toHaveCount(0);
  await expect(page.getByText("No results were published in the last 14 days.")).toBeVisible();
});

test("platform admins in member view see the competitions page as members do", async ({ page }) => {
  await configure(page, true);
  await page.addInitScript(() => localStorage.setItem("openjury:view-as-member", "1"));
  await page.route(`${supabaseURL}/rest/v1/rpc/is_platform_admin`, (route) => route.fulfill({ json: true }));
  await page.route(`${supabaseURL}/rest/v1/group_members**`, (route) => route.fulfill({ json: [{ group_id: groupId, role: "admin" }] }));
  await page.route(`${supabaseURL}/rest/v1/competitions**`, (route) => route.fulfill({ json: [
    { id: secondId, name: "Draft", status: "draft", group_id: groupId, submission_deadline: null, voting_deadline: null,
      results_publish_at: null, groups: { id: groupId, name: "Baking club" }, competition_participants: [] },
  ] }));
  await page.goto("/competitions");
  await expect(page.getByTitle("Member view", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Open now" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Being prepared" })).toHaveCount(0);
  await expect(page.getByText("Create new competitions from the group page.")).toHaveCount(0);
  // Back in admin view, the same group's draft is listed again, without a reload.
  await page.getByTitle("Member view", { exact: true }).click();
  await page.getByRole("button", { name: "Back to admin view" }).click();
  await expect(page.getByRole("heading", { name: "Being prepared" })).toBeVisible();
});

const listedCompetition = (id: string, name: string, status: string, group: string, extra: Record<string, unknown> = {}) => ({
  id, name, status, group_id: group, submission_deadline: null, voting_deadline: null,
  groups: { id: group, name: group === groupId ? "Baking club" : "Choir" }, competition_participants: [], ...extra,
});

test("the competitions page follows live changes in every group, also groups added later", async ({ page }) => {
  const realtime = await mockRealtime(page);
  await configure(page, true);
  const otherGroup = "33333333-3333-4333-8333-333333333333";
  const thirdGroup = "44444444-4444-4444-8444-444444444444";
  let memberships = [{ group_id: groupId, role: "member" }, { group_id: otherGroup, role: "member" }];
  let competitions = [listedCompetition(secondId, "Bake-off", "submission", groupId)];
  let competitionQuery = "";
  await page.route(`${supabaseURL}/rest/v1/group_members**`, (route) => route.fulfill({ json: memberships }));
  await page.route(`${supabaseURL}/rest/v1/competitions**`, (route) => {
    competitionQuery = decodeURIComponent(route.request().url());
    return route.fulfill({ json: competitions });
  });
  await page.goto("/competitions");
  await expect(page.getByRole("link", { name: "Bake-off", exact: true })).toBeVisible();
  // Open competitions come first in a stable order, so a capped response would keep them.
  expect(competitionQuery).toContain("order=status.desc,id.asc");
  // Subscribed to each group, including one without competitions yet.
  await expect.poll(() => realtime.hasChannel(`group:${otherGroup}`)).toBe(true);
  expect(realtime.hasChannel(`group:${groupId}`)).toBe(true);
  competitions = [...competitions, listedCompetition("c9999999-9999-4999-8999-999999999999", "Choir night", "submission", otherGroup)];
  realtime.broadcast(`group:${otherGroup}`, "data_changed");
  await expect(page.getByRole("link", { name: "Choir night", exact: true })).toBeVisible();
  // Joining another group subscribes to it too.
  memberships = [...memberships, { group_id: thirdGroup, role: "member" }];
  realtime.broadcast(`user:${userId}`, "membership_changed");
  await expect.poll(() => realtime.hasChannel(`group:${thirdGroup}`)).toBe(true);
});

test("the competitions page shows its retry state when group roles cannot be checked", async ({ page }) => {
  await configure(page, true);
  let rolesFail = true;
  await page.route(`${supabaseURL}/rest/v1/group_members**`, (route) => rolesFail
    ? route.fulfill({ status: 500, json: { message: "Roles unavailable" } })
    : route.fulfill({ json: [{ group_id: groupId, role: "admin" }] }));
  await page.route(`${supabaseURL}/rest/v1/competitions**`, (route) => route.fulfill({ json: [
    listedCompetition(secondId, "Admin draft", "draft", groupId),
  ] }));
  await page.goto("/competitions");
  await expect(page.getByRole("alert").filter({ hasText: "Unable to check group access: Roles unavailable" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Open now" })).toHaveCount(0);
  rolesFail = false;
  await page.getByRole("button", { name: "Retry competitions" }).click();
  await expect(page.getByRole("heading", { name: "Being prepared" })).toBeVisible();
});

test("next steps whose deadline passes leave Waiting for you, while joining stays open all submission phase @mobile", async ({ page }) => {
  await configure(page, true);
  await page.clock.install({ time: new Date("2026-12-21T10:00:00Z") });
  const ids = ["c1111111-1111-4111-8111-111111111111", "c2222222-2222-4222-8222-222222222222", "c3333333-3333-4333-8333-333333333333"];
  await page.route(`${supabaseURL}/rest/v1/group_members**`, (route) => route.fulfill({ json: [{ group_id: groupId, role: "member" }] }));
  await page.route(`${supabaseURL}/rest/v1/competitions**`, (route) => route.fulfill({ json: [
    listedCompetition(ids[0], "Vote soon", "voting", groupId, { voting_deadline: "2026-12-21T10:01:00Z" }),
    listedCompetition(ids[1], "Join late", "submission", groupId, { submission_deadline: "2026-12-21T09:00:00Z" }),
    listedCompetition(ids[2], "Submit late", "submission", groupId, { submission_deadline: "2026-12-21T09:00:00Z" }),
  ] }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_my_competition_actions`, (route) => route.fulfill({ json: [
    { competition_id: ids[0], action: "vote" }, { competition_id: ids[1], action: "join" }, { competition_id: ids[2], action: "submit" },
  ] }));
  const section = (title: string) => page.locator("section.app-card").filter({ has: page.getByRole("heading", { name: title, exact: true }) });
  await page.goto("/competitions");
  await expect(section("Waiting for you").getByRole("link", { name: "Vote now: Vote soon" })).toBeVisible();
  await expect(section("Waiting for you").getByRole("link", { name: "Choose your role: Join late" })).toBeVisible();
  await expect(section("Open now").getByRole("link", { name: "Submit late", exact: true })).toBeVisible();
  // The voting deadline passes while the page stays open.
  await page.clock.fastForward("02:00");
  await expect(section("Waiting for you").getByRole("link", { name: "Vote now: Vote soon" })).toHaveCount(0);
  await expect(section("Open now").getByRole("link", { name: "Vote soon", exact: true })).toBeVisible();
  await expect(section("Waiting for you").getByRole("link", { name: "Choose your role: Join late" })).toBeVisible();
  // Home uses the same rule.
  await page.goto("/");
  const home = section("Waiting for you");
  await expect(home.getByRole("link", { name: "Choose your role: Join late" })).toBeVisible();
  await expect(home.getByRole("listitem")).toHaveCount(1);
  await expectPhoneLayout(page);
});

test("home says when next steps could not be loaded instead of claiming nothing is waiting", async ({ page }) => {
  await configure(page, true);
  await page.route(`${supabaseURL}/rest/v1/rpc/get_my_competition_actions`, (route) => route.fulfill({ status: 500, json: { message: "down" } }));
  await page.route(`${supabaseURL}/rest/v1/competitions**`, (route) => route.fulfill({ json: [
    { id: secondId, name: "Bake-off", status: "submission", submission_deadline: null, voting_deadline: null,
      groups: { id: groupId, name: "Baking club" }, competition_participants: [] },
  ] }));
  await page.goto("/");
  await expect(page.getByText("Your next steps could not be loaded. Open a competition to see what it needs.")).toBeVisible();
  await expect(page.getByText("Nothing is waiting for you right now.")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "All competitions" })).toBeVisible();
});

test("next-step buttons keep readable white text in dark mode @mobile", async ({ page }) => {
  await configure(page, true);
  await page.addInitScript(() => localStorage.setItem("openjury:theme", "dark"));
  await page.route(`${supabaseURL}/rest/v1/group_members**`, (route) => route.fulfill({ json: [{ group_id: groupId, role: "member" }] }));
  await page.route(`${supabaseURL}/rest/v1/competitions**`, (route) => route.fulfill({ json: [
    listedCompetition(secondId, "Bake-off", "submission", groupId),
  ] }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_my_competition_actions`, (route) => route.fulfill({
    json: [{ competition_id: secondId, action: "submit" }],
  }));
  await page.goto("/competitions");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  const button = page.getByRole("link", { name: "Submit your entry: Bake-off" });
  await expect(button).toHaveCSS("color", "rgb(255, 255, 255)");
  const ratio = await button.evaluate((element) => {
    const rgb = (value: string) => value.match(/\d+(\.\d+)?/g)!.slice(0, 3).map(Number);
    const luminance = (value: string) => {
      const [r, g, b] = rgb(value).map((channel) => {
        const c = channel / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const style = getComputedStyle(element);
    const [light, dark] = [luminance(style.color), luminance(style.backgroundColor)].sort((a, b) => b - a);
    return (light + 0.05) / (dark + 0.05);
  });
  expect(ratio).toBeGreaterThanOrEqual(4.5);
});

test("a competition's breadcrumb leads back to its group", async ({ page }) => {
  await configure(page, true);
  await page.route(`${supabaseURL}/rest/v1/competitions**`, (route) => route.fulfill({ json: [{
    id: secondId, group_id: groupId, name: "Bake-off", description: null, rules: null, max_submission_images: 1, submission_type: "photo",
    allow_participant_voting: false, status: "submission", submission_deadline: null, voting_deadline: null, results_publish_at: null,
    groups: { name: "Baking club" }, competition_participants: [],
  }] }));
  await page.goto(`/competition/${secondId}`);
  const crumbs = page.getByRole("navigation", { name: "Breadcrumb" });
  await expect(crumbs.getByRole("listitem")).toHaveText(["Groups", /Baking club$/, /Bake-off$/]);
  await expect(crumbs.getByRole("link", { name: "Groups" })).toHaveAttribute("href", "/dashboard");
  await crumbs.getByRole("link", { name: "Baking club" }).click();
  await expect(page).toHaveURL(new RegExp(`/group/${groupId}$`));
});

test("signed-in home hides the wins tile until there is a placement", async ({ page }) => {
  await configure(page, true);
  await page.route(`${supabaseURL}/rest/v1/rpc/get_my_overview`, (route) => route.fulfill({ json: [{
    group_count: 1, active_competition_count: 0, entry_count: 0, voted_entry_count: 0, win_count: 0, podium_count: 0,
  }] }));
  await page.goto("/");
  const activity = page.getByRole("region", { name: "Your activity" });
  await expect(activity).toContainText("Groups1");
  await expect(activity).not.toContainText("Wins");
});

test("signed-in home still works without the overview RPC", async ({ page }) => {
  await configure(page, true);
  await page.goto("/");
  await expect(page.getByText("Nothing is waiting for you right now.")).toBeVisible();
  await expect(page.getByRole("region", { name: "Your activity" })).toHaveCount(0);
});

test("magic link permits signup and redirects to dashboard with accessible status", async ({ page }) => {
  await configure(page);
  await page.goto("/");
  await page.getByRole("textbox", { name: "Email address" }).fill("new@example.com");
  const requestPromise = page.waitForRequest((request) => request.url().includes("/auth/v1/otp"));
  await page.getByRole("button", { name: "Send sign-in link" }).click();
  const request = await requestPromise;
  expect(request.postDataJSON()).toMatchObject({ email: "new@example.com", create_user: true });
  expect(new URL(request.url()).searchParams.get("redirect_to")).toBe(new URL("/dashboard", page.url()).href);
  await expect(page.getByRole("status")).toContainText("Check your email");
  await expect(page.getByRole("textbox", { name: "One-time code" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Send sign-in code" })).toHaveCount(0);
});

for (const mode of ["standalone", "ios"] as const) {
  test(`${mode} installed app shows code sign-in without explanatory text @mobile`, async ({ page }) => {
    await configure(page);
    await configureAppMode(page, mode);
    await page.goto("/");
    await expect(page.getByRole("textbox", { name: "One-time code" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Send sign-in code" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Send sign-in link" })).toHaveCount(0);
    await expect(page.getByText("Sign in with your email to view your groups. New accounts are welcome.")).toHaveCount(0);
    await expect(page.getByText(/Using the Home Screen app/)).toHaveCount(0);
    await expectPhoneLayout(page);
  });
}

test("login adapts when standalone display mode changes @mobile", async ({ page }) => {
  await configure(page);
  await page.addInitScript(() => {
    const matchMedia = window.matchMedia.bind(window);
    const standalone = matchMedia("(display-mode: standalone)");
    window.matchMedia = (query) => query === standalone.media ? standalone : matchMedia(query);
  });
  await page.goto("/dashboard");
  await expect(page.getByRole("button", { name: "Send sign-in link" })).toBeVisible();
  await page.evaluate(() => {
    const media = window.matchMedia("(display-mode: standalone)");
    Object.defineProperty(media, "matches", { value: true, configurable: true });
    media.dispatchEvent(new Event("change"));
  });
  await expect(page.getByRole("textbox", { name: "One-time code" })).toBeVisible();
  await page.evaluate(() => {
    const media = window.matchMedia("(display-mode: standalone)");
    Object.defineProperty(media, "matches", { value: false, configurable: true });
    media.dispatchEvent(new Event("change"));
  });
  await expect(page.getByRole("textbox", { name: "One-time code" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Send sign-in link" })).toBeVisible();
});

test("Auth email template points to app confirmation rather than a consuming verification URL", async ({ request }) => {
  const response = await request.get("/auth-email.html");
  expect(response.ok()).toBe(true);
  const template = await response.text();
  expect(template).toContain('href="{{ .SiteURL }}/dashboard#token_hash={{ .TokenHash }}"');
  expect(template).not.toContain(".ConfirmationURL");
  expect(template).not.toContain("/auth/v1/verify");
  expect(template).toContain("{{ .Token }}");
  expect(template).toContain("Enter this code in the OpenJury app, or sign in using the link below.");
});

test("one-time codes sign in inside the app during the email resend cooldown @mobile @android", async ({ page }) => {
  await configure(page);
  await configureAppMode(page);
  const verifications: unknown[] = [];
  await page.route(`${supabaseURL}/auth/v1/verify`, (route) => {
    verifications.push(route.request().postDataJSON());
    return route.fulfill({ json: session() });
  });
  await page.goto("/dashboard");
  await page.getByRole("textbox", { name: "Email address" }).fill("member@example.com");
  await page.getByRole("button", { name: "Send sign-in code" }).click();
  await expect(page.getByRole("status")).toHaveText("Check your email for a sign-in code.");
  await expect(page.getByRole("button", { name: /Send a new code in/ })).toBeDisabled();
  const code = page.getByRole("textbox", { name: "One-time code" });
  await expect(code).toHaveAttribute("autocomplete", "one-time-code");
  await expect(code).toHaveAttribute("inputmode", "numeric");
  await code.fill("012345");
  await expectPhoneLayout(page);
  await page.getByRole("button", { name: "Sign in with code" }).click();
  await expect(page.getByRole("button", { name: "Account (member@example.com)" })).toBeVisible();
  expect(verifications).toMatchObject([{ email: "member@example.com", token: "012345", type: "email" }]);
  await expect(page).toHaveURL(/\/dashboard$/);
});

for (const failure of ["incorrect", "expired", "used", "rate limited", "network"]) {
  test(`one-time code ${failure} failures stay private and allow retry @mobile`, async ({ page }) => {
    await configure(page);
    await configureAppMode(page);
    let fail = true;
    const verifications: unknown[] = [];
    await page.route(`${supabaseURL}/auth/v1/verify`, (route) => {
      verifications.push(route.request().postDataJSON());
      if (!fail) return route.fulfill({ json: session() });
      if (failure === "network") return route.abort("failed");
      return route.fulfill({
        status: failure === "rate limited" ? 429 : 403,
        json: { msg: `Private ${failure} code 012345`, error_code: failure === "rate limited" ? "over_request_rate_limit" : "otp_expired" },
      });
    });
    const emails: unknown[] = [];
    await page.route(`${supabaseURL}/auth/v1/otp**`, (route) => {
      emails.push(route.request().postDataJSON());
      return route.fulfill({ json: {} });
    });
    await page.goto("/dashboard#email=member%40example.com");
    await page.getByRole("textbox", { name: "One-time code" }).fill("012345");
    await page.getByRole("button", { name: "Sign in with code" }).click();
    await expect(page.getByRole("main").getByRole("alert")).toContainText("This code is incorrect, expired, or could not be verified.");
    await expect(page.getByRole("main")).not.toContainText("012345");
    await expect(page.getByRole("textbox", { name: "One-time code" })).toHaveValue("");
    await expect(page.getByRole("textbox", { name: "Email address" })).toHaveValue("member@example.com");
    await expect(page.getByRole("button", { name: "Send sign-in code" })).toBeEnabled();
    expect(emails).toEqual([]);
    fail = false;
    await page.getByRole("textbox", { name: "One-time code" }).fill("012345");
    await page.getByRole("button", { name: "Sign in with code" }).click();
    await expect(page.getByRole("button", { name: "Account (member@example.com)" })).toBeVisible();
    expect(verifications).toHaveLength(2);
  });
}

test("code entry validates email and digits, and clears when the address changes", async ({ page }) => {
  await configure(page);
  await configureAppMode(page);
  const verifications: unknown[] = [];
  await page.route(`${supabaseURL}/auth/v1/verify`, (route) => {
    verifications.push(route.request().postDataJSON());
    return route.fulfill({ json: session() });
  });
  await page.goto("/dashboard");
  const email = page.getByRole("textbox", { name: "Email address" });
  const code = page.getByRole("textbox", { name: "One-time code" });
  const submit = page.getByRole("button", { name: "Sign in with code" });
  await code.fill("012345");
  await expect(submit).toBeDisabled();
  await email.fill("invalid");
  await expect(code).toHaveValue("");
  await code.fill("012345");
  await submit.click();
  expect(verifications).toEqual([]);
  await email.fill("member@example.com");
  for (const invalid of ["123", "abcdef"]) {
    await code.fill(invalid);
    await submit.click();
    expect(verifications).toEqual([]);
  }
});

test("one-time code sign-in is localized in Finnish", async ({ page }) => {
  await configure(page);
  await configureAppMode(page, "ios");
  await page.addInitScript(() => localStorage.setItem("openjury:locale", "fi"));
  await page.route(`${supabaseURL}/auth/v1/verify`, (route) => route.fulfill({
    status: 403, json: { msg: "Private expired code", error_code: "otp_expired" },
  }));
  await page.goto("/dashboard#email=member%40example.com");
  await page.getByRole("button", { name: "Lähetä kirjautumiskoodi" }).click();
  await expect(page.getByRole("status")).toHaveText("Tarkista kirjautumiskoodi sähköpostistasi.");
  await expect(page.getByRole("button", { name: /Uusi koodi/ })).toBeDisabled();
  await page.getByRole("textbox", { name: "Kertakäyttöinen koodi" }).fill("012345");
  await page.getByRole("button", { name: "Kirjaudu koodilla" }).click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText("Koodi on virheellinen, vanhentunut");
});

test("invitation email pre-fills the recipient without sending another email automatically @mobile", async ({ page }) => {
  await configure(page);
  const requests: unknown[] = [];
  await page.route(`${supabaseURL}/auth/v1/otp**`, (route) => {
    requests.push(route.request().postDataJSON());
    return route.fulfill({ json: {} });
  });
  await page.goto("/dashboard#email=person%2Binvite%40example.com");
  await expect(page.getByRole("textbox", { name: "Email address" })).toHaveValue("person+invite@example.com");
  await expect(page).toHaveURL(/\/dashboard$/);
  expect(requests).toEqual([]);
  await page.getByRole("button", { name: "Send sign-in link" }).click();
  await expect(page.getByRole("status")).toContainText("Check your email");
  expect(requests).toMatchObject([{ email: "person+invite@example.com", create_user: true }]);
});

test("email previews and reopens do not consume sign-in links before confirmation @mobile", async ({ page, context }) => {
  const token = "preview-safe-test-token";
  const link = `/dashboard#email=member%40example.com&token_hash=${token}`;
  const verifications: unknown[] = [];
  const preview = await context.newPage();
  await configure(preview);
  await preview.route(`${supabaseURL}/auth/v1/verify`, (route) => {
    verifications.push(route.request().postDataJSON());
    return route.fulfill({ json: session() });
  });
  await preview.goto(link);
  await expect(preview.getByRole("button", { name: "Continue to OpenJury" })).toBeVisible();
  await preview.reload();
  await expect(preview.getByRole("button", { name: "Continue to OpenJury" })).toBeVisible();
  expect(verifications).toEqual([]);
  await preview.close();

  await configure(page);
  await page.route(`${supabaseURL}/auth/v1/verify`, async (route) => {
    verifications.push(route.request().postDataJSON());
    await route.fulfill({ json: session() });
  });
  const emails: unknown[] = [];
  await page.route(`${supabaseURL}/auth/v1/otp**`, (route) => {
    emails.push(route.request().postDataJSON());
    return route.fulfill({ json: {} });
  });
  await page.goto(link);
  await expect(page.getByRole("button", { name: "Continue to OpenJury" })).toBeVisible();
  expect(verifications).toEqual([]);
  await expectPhoneLayout(page);
  await page.getByRole("button", { name: "Continue to OpenJury" }).click();
  await expect(page.getByRole("button", { name: "Account (member@example.com)" })).toBeVisible();
  expect(verifications).toMatchObject([{ token_hash: token, type: "email" }]);
  expect(emails).toEqual([]);
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.getByRole("link", { name: "Baking club" })).toBeVisible();
});

test("expired confirmation links offer a fresh sign-in link without exposing the token @mobile", async ({ page }) => {
  await configure(page);
  await page.route(`${supabaseURL}/auth/v1/verify`, (route) => route.fulfill({
    status: 403, json: { msg: "Token expired: private-test-token", error_code: "otp_expired" },
  }));
  await page.goto("/dashboard#email=member%40example.com&token_hash=private-test-token");
  await page.getByRole("button", { name: "Continue to OpenJury" }).click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText("Request a new link below.");
  await expect(page.getByRole("main")).not.toContainText("private-test-token");
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.getByRole("textbox", { name: "Email address" })).toHaveValue("member@example.com");
  await page.getByRole("button", { name: "Send sign-in link" }).click();
  await expect(page.getByRole("status")).toContainText("Check your email");
});

test("email sign-in confirmation is localized in Finnish", async ({ page }) => {
  await configure(page);
  await page.addInitScript(() => localStorage.setItem("openjury:locale", "fi"));
  await page.goto("/dashboard#token_hash=test-token");
  await expect(page.getByRole("heading", { name: "Vahvista kirjautuminen" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Jatka OpenJuryyn" })).toBeVisible();
});

test("password sign-in is hidden unless enabled", async ({ page }) => {
  await configure(page);
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Sign in to OpenJury" })).toBeVisible();
  // Only the username form, collapsed by default, asks for a password.
  await expect(page.getByRole("button", { name: "Sign in with password" })).toHaveCount(0);
  await expect(page.getByLabel("Password")).toBeHidden();
});

test("preview password sign-in uses the seeded account", async ({ page }) => {
  await configure(page, false, true);
  await page.goto("/");
  const form = page.locator("form").filter({ has: page.getByRole("button", { name: "Sign in with password" }) });
  await form.getByRole("textbox", { name: "Email address" }).fill("admin@openjury.test");
  await form.getByLabel("Password").fill("preview-secret");
  const requestPromise = page.waitForRequest((request) => request.url().includes("/auth/v1/token"));
  await page.getByRole("button", { name: "Sign in with password" }).click();
  const request = await requestPromise;
  expect(new URL(request.url()).searchParams.get("grant_type")).toBe("password");
  expect(request.postDataJSON()).toMatchObject({ email: "admin@openjury.test", password: "preview-secret" });
  await expect(page.getByRole("button", { name: "Account (admin@openjury.test)" })).toBeVisible();
});

test("OTP failures and rejected links are visible and retryable", async ({ page }) => {
  await configure(page);
  await page.route(`${supabaseURL}/auth/v1/otp**`, (route) => route.fulfill({
    status: 500, json: { msg: "Too many requests" },
  }));
  await page.goto("/dashboard#error=access_denied&error_description=Link%20expired");
  await expect(page.getByRole("alert").filter({ hasText: "Link expired" })).toBeVisible();
  await expect(page).toHaveURL(/\/dashboard$/);
  await page.getByRole("textbox", { name: "Email address" }).fill("member@example.com");
  await page.getByRole("button", { name: "Send sign-in link" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Unable to send" })).toContainText("Too many requests");
  await expect(page.getByRole("button", { name: "Send sign-in link" })).toBeEnabled();
});

test("sign-in links wait out the resend limit instead of failing repeatedly", async ({ page }) => {
  await page.clock.install();
  await configure(page);
  let limited = false;
  const requests: unknown[] = [];
  await page.route(`${supabaseURL}/auth/v1/otp**`, (route) => {
    requests.push(route.request().postDataJSON());
    return limited
      ? route.fulfill({ status: 429, json: { code: 429, error_code: "over_email_send_rate_limit", msg: "For security purposes, you can only request this after 5 seconds." } })
      : route.fulfill({ json: {} });
  });
  await page.goto("/");
  const address = page.getByRole("textbox", { name: "Email address" });
  await address.fill("member@example.com");
  await page.getByRole("button", { name: "Send sign-in link" }).click();
  await expect(page.getByRole("status")).toContainText("Check your email");
  // A repeat request would invalidate the link that was just sent.
  await expect(page.getByRole("button", { name: "Send a new link in 60 s" })).toBeDisabled();
  await page.clock.runFor(1000);
  await expect(page.getByRole("button", { name: "Send a new link in 59 s" })).toBeDisabled();
  expect(requests).toHaveLength(1);

  // A corrected address is not limited, but the server's remaining wait is honoured.
  limited = true;
  await address.fill("other@example.com");
  await page.getByRole("button", { name: "Send sign-in link" }).click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText("A sign-in link was sent recently.");
  await expect(page.getByRole("button", { name: "Send a new link in 5 s" })).toBeDisabled();
  // The countdown schedules each second after rendering the last, so step it a
  // second at a time; one long runFor would leave the rest to pass in real time.
  for (const seconds of [4, 3, 2, 1]) {
    await page.clock.runFor(1000);
    await expect(page.getByRole("button", { name: `Send a new link in ${seconds} s` })).toBeDisabled();
  }
  await page.clock.runFor(1000);
  await expect(page.getByRole("button", { name: "Send sign-in link" })).toBeEnabled();
  expect(requests).toHaveLength(2);
});

test("session initialization errors fail closed and offer retry", async ({ page }) => {
  await configure(page);
  await page.addInitScript(() => {
    const getItem = Storage.prototype.getItem;
    Storage.prototype.getItem = function (key) {
      if (key === "sb-foundation-auth-token") throw new Error("Session storage unavailable");
      return getItem.call(this, key);
    };
  });
  await page.goto("/dashboard");
  await expect(page.getByRole("alert").filter({ hasText: "Unable to load your session" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Retry session" })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Group name" })).toHaveCount(0);
});

test("implicit magic link establishes a browser session", async ({ page }) => {
  await configure(page);
  await page.goto(`/dashboard#access_token=magic-link-token&refresh_token=test-refresh&expires_in=3600&token_type=bearer`);
  await expect(page.getByRole("button", { name: "Account (member@example.com)" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Baking club" })).toBeVisible();
  await expect(page).toHaveURL(/\/dashboard#?$/);
});

test("signed-in dashboard lists RLS groups and creates a group via RPC", async ({ page }) => {
  await configure(page, true);
  await page.route(`${supabaseURL}/rest/v1/rpc/create_group`, (route) => {
    expect(route.request().postDataJSON()).toEqual({ group_name: "New community" });
    return route.fulfill({ json: secondId });
  });

  await page.route(`${supabaseURL}/rest/v1/groups**`, (route) => {
    const id = new URL(route.request().url()).searchParams.get("id");
    return route.fulfill({ json: [{ id: id ? secondId : groupId, name: id ? "New community" : "Baking club" }] });
  });
  await page.goto("/dashboard");
  await expect(page.getByRole("link", { name: "Baking club" })).toHaveAttribute("href", `/group/${groupId}`);
  await page.getByRole("button", { name: "Create a group" }).click();
  await page.getByRole("textbox", { name: "Group name" }).fill("  New community  ");
  await page.getByRole("button", { name: "Create group", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/group/${secondId}$`));
  await expect(page.getByRole("heading", { name: "Group lobby" })).toHaveCount(0);
  await expect(page.getByRole("navigation", { name: "Breadcrumb" })).toHaveCount(0);
  await expect(page.locator("nav.mobile-tabbar")).toHaveCount(1);
  await expect(page.getByRole("heading", { name: "Competitions" })).toBeVisible();
  await expect(page.getByRole("button", { name: "New competition" })).toBeVisible();
});

test("dashboard and group lobby show member and competition counts @mobile", async ({ page }) => {
  await configure(page, true);
  await page.route(`${supabaseURL}/rest/v1/rpc/get_my_groups`, (route) => route.fulfill({ json: [{
    id: groupId, name: "Baking club", my_role: "admin",
    member_count: 1, admin_count: 1, competition_count: 3, active_competition_count: 2,
  }] }));

  await page.goto("/dashboard");
  const group = page.getByRole("list", { name: "Groups", exact: true }).getByRole("listitem").filter({ hasText: "Baking club" });
  await expect(group.getByRole("link", { name: "Baking club" })).toBeVisible();
  await expect(group.getByText("1 member", { exact: true })).toBeVisible();
  await expect(group.getByText("3 competitions", { exact: true })).toBeVisible();
  await expect(group.getByText("2 active", { exact: true })).toBeVisible();
  // A plain label, not a round icon that looks like a button.
  await expect(group.getByText("Admin", { exact: true })).toHaveAttribute("title", "You are an admin");
  await expect(group.getByRole("img")).toHaveCount(0);

  await page.goto(`/group/${groupId}`);
  await expect(page.getByText("3 competitions", { exact: true })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Breadcrumb" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Group lobby" })).toHaveCount(0);
});

test("the groups page lists each group's live competitions and offers group creation below @mobile", async ({ page }) => {
  const thirdId = "33333333-3333-4333-8333-333333333333";
  const otherGroup = "44444444-4444-4444-8444-444444444444";
  await configure(page, true);
  await page.route(`${supabaseURL}/rest/v1/groups**`, (route) => route.fulfill({
    json: [{ id: groupId, name: "Baking club" }, { id: otherGroup, name: "Chess club" }],
  }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_my_groups`, (route) => route.fulfill({ json: [
    { id: groupId, name: "Baking club", my_role: "member", member_count: 4, admin_count: 1,
      competition_count: 3, active_competition_count: 2, draft_competition_count: 0 },
    { id: otherGroup, name: "Chess club", my_role: "member", member_count: 2, admin_count: 1,
      competition_count: 0, active_competition_count: 0, draft_competition_count: 0 },
  ] }));
  const realtime = await mockRealtime(page);
  let competitionQuery = "";
  let closedPhase = false;
  await page.route(`${supabaseURL}/rest/v1/competitions**`, (route) => {
    competitionQuery = new URL(route.request().url()).search;
    return route.fulfill({ json: [
      { id: secondId, group_id: groupId, name: "Spring bake-off", status: "voting",
        submission_deadline: null, voting_deadline: "2030-01-02T12:00:00Z" },
      { id: thirdId, group_id: groupId, name: "Long name ".repeat(12).trim(), status: "submission",
        submission_deadline: "2030-01-01T12:00:00Z", voting_deadline: null },
      ...closedPhase ? [{ id: "55555555-5555-4555-8555-555555555555", group_id: otherGroup, name: "Late openings",
        status: "submission", submission_deadline: "2020-01-01T12:00:00Z", voting_deadline: null }] : [],
    ] });
  });

  await page.goto("/dashboard");
  const groups = page.getByRole("list", { name: "Groups", exact: true });
  await expect(page.getByRole("columnheader", { name: "Group name" })).toHaveCount(0);
  const baking = groups.getByRole("listitem").filter({ has: page.getByRole("link", { name: "Baking club" }) });
  const live = baking.getByRole("list", { name: "Live competitions" });
  // The soonest deadline first, each a link with its phase.
  await expect(live.getByRole("listitem")).toHaveCount(2);
  // Only competitions open for entries or voting are asked for.
  expect(decodeURIComponent(competitionQuery)).toContain("status=in.(submission,voting)");
  await expect(live.getByRole("listitem").first()).toContainText("Open for entries");
  await expect(live.getByRole("link", { name: "Spring bake-off" })).toHaveAttribute("href", `/competition/${secondId}`);
  await expect(live.getByRole("listitem").last()).toContainText("Voting");
  const chess = groups.getByRole("listitem").filter({ has: page.getByRole("link", { name: "Chess club" }) });
  await expect(chess.getByRole("list", { name: "Live competitions" })).toHaveCount(0);

  // Every loaded group's topic is followed, also one without live competitions:
  // a competition opening there refreshes the list in place.
  await expect.poll(() => realtime.hasChannel(`group:${otherGroup}`)).toBe(true);
  expect(realtime.hasChannel(`group:${groupId}`)).toBe(true);
  closedPhase = true;
  realtime.broadcast(`group:${otherGroup}`, "data_changed");
  // A phase still open after its deadline says so instead of "Open for entries".
  const late = chess.getByRole("list", { name: "Live competitions" }).getByRole("listitem");
  await expect(late).toContainText("Submission deadline passed");
  await expect(late).not.toContainText("Open for entries");
  await expect(late.getByRole("link", { name: "Late openings" })).toBeVisible();

  // Creating a group is a secondary action after the list, with the same dialog.
  const create = page.getByRole("button", { name: "Create a group" });
  expect(await groups.evaluate((list, button) => !!(list.compareDocumentPosition(button!) & Node.DOCUMENT_POSITION_FOLLOWING),
    await create.elementHandle())).toBe(true);
  await page.setViewportSize({ width: 320, height: 568 });
  await expectPhoneLayout(page);
  await create.click();
  await expect(page.getByRole("dialog", { name: "New group" }).getByRole("textbox", { name: "Group name" })).toBeVisible();
});

test("group creation stays available while groups load, after a failure, and across refreshes", async ({ page }) => {
  await configure(page, true);
  const realtime = await mockRealtime(page);
  let fail = true;
  await page.route(`${supabaseURL}/rest/v1/groups**`, (route) => fail
    ? route.fulfill({ status: 500, json: { message: "Groups are down" } })
    : route.fulfill({ json: [{ id: groupId, name: "Baking club" }] }));
  await page.goto("/dashboard");
  await expect(page.getByRole("alert").filter({ hasText: "Groups are down" })).toBeVisible();
  const create = page.getByRole("button", { name: "Create a group" });
  await create.click();
  await expect(page.getByRole("dialog", { name: "New group" })).toBeVisible();
  await page.keyboard.press("Escape");

  fail = false;
  await page.getByRole("button", { name: "Retry groups" }).click();
  await expect(page.getByRole("link", { name: "Baking club" })).toBeVisible();
  // A realtime refresh keeps the list and the focused button in place.
  await create.focus();
  await expect.poll(() => realtime.hasChannel(`group:${groupId}`)).toBe(true);
  let reloaded = false;
  page.on("request", (request) => { if (request.url().includes("/rest/v1/groups")) reloaded = true; });
  realtime.broadcast(`group:${groupId}`, "data_changed");
  await expect.poll(() => reloaded).toBe(true);
  await expect(page.getByRole("link", { name: "Baking club" })).toBeVisible();
  await expect(create).toBeFocused();
});

test("competition setup guides expand without clutter or mobile overflow @mobile", async ({ page }) => {
  await configure(page, true);
  await page.goto(`/group/${groupId}`);
  await page.getByRole("button", { name: "New competition" }).click();
  const dialog = page.getByRole("dialog", { name: "Create a draft competition" });
  const guides = dialog.getByRole("button", { name: /^Help: / });
  await expect(guides).toHaveCount(8);
  for (const guide of await guides.all()) {
    await expect(guide).toHaveAttribute("aria-expanded", "false");
    const helpId = await guide.getAttribute("aria-controls");
    const help = dialog.locator(`[id="${helpId}"]`);
    await expect(help).toBeHidden();
    await guide.click();
    await expect(guide).toHaveAttribute("aria-expanded", "true");
    await expect(help).toBeVisible();
    await expect(help).not.toBeEmpty();
    await expectPhoneLayout(page);
    await guide.click();
    await expect(help).toBeHidden();
  }
  await expect(dialog).toBeVisible();
  await expect(page.getByLabel("Allow participants to vote", { exact: true })).not.toBeChecked();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(dialog).toBeHidden();
});

test("group admins create and edit draft competitions with scoring criteria", async ({ page }) => {
  await configure(page, true);
  const competitionId = "33333333-3333-4333-8333-333333333333";
  const competitions: Array<Record<string, unknown>> = [];
  const saves: Array<Record<string, unknown>> = [];
  await page.route(`${supabaseURL}/rest/v1/competitions**`, (route) => route.fulfill({ json: competitions }));
  await page.route(`${supabaseURL}/rest/v1/categories**`, (route) => route.fulfill({
    json: [{ name: "Taste", max_score: 5 }],
  }));
  await page.route(`${supabaseURL}/rest/v1/rpc/save_draft_competition`, (route) => {
    const body = route.request().postDataJSON() as Record<string, unknown>;
    saves.push(body);
    const categories = body.p_categories as Array<{ name: string; max_score: number }>;
    if (!body.p_competition_id) {
      competitions.splice(0, competitions.length, {
        id: competitionId,
        name: body.p_name,
        description: body.p_description,
        rules: body.p_rules,
        max_submission_images: body.p_max_submission_images,
        submission_type: body.p_submission_type,
        allow_participant_voting: body.p_allow_participant_voting,
        event_type: body.p_event_type,
        status: "draft",
        submission_deadline: body.p_submission_deadline,
        voting_deadline: body.p_voting_deadline,
        results_publish_at: body.p_results_publish_at,
      });
    } else {
      Object.assign(competitions[0], {
        name: body.p_name,
        description: body.p_description,
        rules: body.p_rules,
        allow_participant_voting: body.p_allow_participant_voting,
        submission_deadline: body.p_submission_deadline,
        voting_deadline: body.p_voting_deadline,
        results_publish_at: body.p_results_publish_at,
      });
    }
    expect(categories).toHaveLength(1);
    return route.fulfill({ json: competitionId });
  });

  await page.goto(`/group/${groupId}`);
  await expect(page.getByRole("textbox", { name: "Competition name" })).toBeHidden();
  await page.getByRole("button", { name: "New competition" }).click();
  await expect(page.getByRole("dialog", { name: "Create a draft competition" })).toBeVisible();
  await page.getByRole("textbox", { name: "Competition name" }).fill("Autumn bake-off");
  await page.getByLabel("Description (optional)", { exact: true }).fill("  A friendly baking competition.  ");
  await page.getByLabel("Rules (optional)", { exact: true }).fill("One entry per person.\nNo identifying marks.");
  await page.getByRole("textbox", { name: "Category name" }).fill("Taste");
  const votingHelp = page.getByRole("button", { name: "Help: Allow participants to vote", exact: true });
  await votingHelp.focus();
  await page.keyboard.press("Enter");
  await expect(votingHelp).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByText("Participants can score other entries, never their own. This setting is fixed once submissions open.", { exact: true })).toBeVisible();
  await page.keyboard.press("Space");
  await expect(votingHelp).toHaveAttribute("aria-expanded", "false");
  expect(saves).toHaveLength(0);
  await expect(page.getByLabel("Allow participants to vote", { exact: true })).not.toBeChecked();
  await page.getByLabel("Allow participants to vote", { exact: true }).check();
  await page.getByLabel("Submission deadline", { exact: true }).fill("2026-11-01T12:00");
  await page.getByLabel("Voting deadline", { exact: true }).fill("2026-11-02T12:00");
  await page.getByLabel("Results publication time (optional)").fill("2026-11-03T12:00");
  await page.getByRole("button", { name: "Create competition" }).click();
  await expect(page.getByRole("link", { name: "Autumn bake-off", exact: true })).toHaveAttribute("href", `/competition/${competitionId}`);
  await expect(page.getByRole("dialog")).toBeHidden();
  expect(saves[0]).toMatchObject({
    p_competition_id: null,
    p_group_id: groupId,
    p_name: "Autumn bake-off",
    p_description: "A friendly baking competition.",
    p_rules: "One entry per person.\nNo identifying marks.",
    p_allow_participant_voting: true,
    p_event_type: "remote",
    p_submission_deadline: new Date("2026-11-01T12:00").toISOString(),
    p_voting_deadline: new Date("2026-11-02T12:00").toISOString(),
    p_results_publish_at: new Date("2026-11-03T12:00").toISOString(),
    p_max_submission_images: 5,
    p_submission_type: "photo",
    p_categories: [{ name: "Taste", max_score: 5 }],
  });

  await page.getByRole("button", { name: "Edit draft" }).click();
  await expect(page.getByRole("dialog", { name: "Edit draft competition" })).toBeVisible();
  await expect(page.getByLabel("Description (optional)", { exact: true })).toHaveValue("A friendly baking competition.");
  await expect(page.getByLabel("Rules (optional)", { exact: true })).toHaveValue("One entry per person.\nNo identifying marks.");
  await expect(page.getByLabel("Allow participants to vote", { exact: true })).toBeChecked();
  await expect(page.getByLabel("Submission deadline", { exact: true })).toHaveValue("2026-11-01T12:00");
  await expect(page.getByLabel("Voting deadline", { exact: true })).toHaveValue("2026-11-02T12:00");
  await expect(page.getByLabel("Results publication time (optional)")).toHaveValue("2026-11-03T12:00");
  await page.getByLabel("Submission deadline", { exact: true }).fill("2026-11-04T12:00");
  await page.getByLabel("Voting deadline", { exact: true }).fill("2026-11-05T12:00");
  await page.getByRole("button", { name: "Remove results publication time" }).click();
  await page.getByLabel("Allow participants to vote", { exact: true }).uncheck();
  await page.getByLabel("Description (optional)", { exact: true }).fill("");
  await page.getByLabel("Rules (optional)", { exact: true }).fill("");
  await expect(page.getByRole("textbox", { name: "Category name" })).toHaveValue("Taste");
  await page.getByRole("textbox", { name: "Category name" }).fill("Creativity");
  await page.getByRole("button", { name: "Save draft" }).click();
  await expect.poll(() => saves.length).toBe(2);
  expect(saves[1]).toMatchObject({
    p_competition_id: competitionId,
    p_group_id: groupId,
    p_description: null,
    p_rules: null,
    p_allow_participant_voting: false,
    p_submission_deadline: new Date("2026-11-04T12:00").toISOString(),
    p_voting_deadline: new Date("2026-11-05T12:00").toISOString(),
    p_results_publish_at: null,
    p_max_submission_images: 5,
    p_submission_type: "photo",
    p_categories: [{ name: "Creativity", max_score: 5 }],
  });

  await page.goto(`/group/${groupId}?editCompetition=${competitionId}#competitions`);
  await expect(page.getByRole("dialog", { name: "Edit draft competition" })).toBeVisible();
  await expect(page.getByLabel("Competition name")).toHaveValue("Autumn bake-off");
});

test("admins can create a new competition from a past template without copying competition data", async ({ page }) => {
  await configure(page, true);
  const templateId = "88888888-8888-4888-8888-888888888888";
  const createdId = "99999999-9999-4999-8999-999999999999";
  const template = {
    id: templateId,
    name: "Past writing challenge",
    description: "Write about the sea.",
    rules: "No identifying details.",
    max_submission_images: 8,
    submission_type: "text",
    allow_participant_voting: true,
    event_type: "live",
    topic: "crafts",
    status: "results_published",
    submission_deadline: "2025-04-01T12:00:00Z",
    voting_deadline: "2025-04-05T12:00:00Z",
    results_publish_at: "2025-04-10T12:00:00Z",
  };
  const saves: Array<Record<string, unknown>> = [];
  await page.route(`${supabaseURL}/rest/v1/competitions**`, (route) =>
    route.fulfill({ json: [template] }));
  await page.route(`${supabaseURL}/rest/v1/categories**`, (route) =>
    route.fulfill({
      json: route.request().url().includes(templateId)
        ? [{ name: "Originality", max_score: 4 }, { name: "Clarity", max_score: 2 }]
        : [],
    }));
  await page.route(`${supabaseURL}/rest/v1/rpc/save_draft_competition`, (route) => {
    saves.push(route.request().postDataJSON());
    return route.fulfill({ json: createdId });
  });

  await page.goto(`/group/${groupId}`);
  await page.getByRole("button", { name: "New competition" }).click();
  await page.getByLabel("Use a past competition as a template").selectOption(templateId);
  await expect(page.getByLabel("Competition name")).toHaveValue("");
  await expect(page.getByLabel("Description (optional)", { exact: true })).toHaveValue("Write about the sea.");
  await expect(page.getByLabel("Rules (optional)", { exact: true })).toHaveValue("No identifying details.");
  await expect(page.getByLabel("Submission format")).toHaveValue("text");
  await expect(page.getByLabel("Allow participants to vote", { exact: true })).toBeChecked();
  await expect(page.getByLabel("Event type", { exact: true })).toHaveValue("live");
  await expect(page.getByLabel("Submission deadline", { exact: true })).toHaveValue("");
  await expect(page.getByLabel("Voting deadline", { exact: true })).toHaveValue("");
  await expect(page.getByLabel("Results publication time (optional)")).toHaveValue("");
  const categoryNames = page.getByRole("textbox", { name: "Category name" });
  await expect(categoryNames).toHaveCount(2);
  await expect(categoryNames.nth(0)).toHaveValue("Originality");
  await expect(categoryNames.nth(1)).toHaveValue("Clarity");
  await page.getByLabel("Competition name").fill("New writing challenge");
  await page.getByRole("button", { name: "Create competition" }).click();

  await expect(page.getByRole("dialog")).toBeHidden();
  expect(saves).toHaveLength(1);
  expect(saves[0]).toEqual({
    p_competition_id: null,
    p_group_id: groupId,
    p_name: "New writing challenge",
    p_description: "Write about the sea.",
    p_rules: "No identifying details.",
    p_allow_participant_voting: true,
    p_event_type: "live",
    p_submission_deadline: null,
    p_voting_deadline: null,
    p_results_publish_at: null,
    p_max_submission_images: 8,
    p_submission_type: "text",
    p_topic: "crafts",
    p_categories: [
      { name: "Originality", max_score: 4 },
      { name: "Clarity", max_score: 2 },
    ],
  });
});

test("group admins can remove competitions after confirmation @mobile", async ({ page }) => {
  await configure(page, true);
  const competition = {
    id: secondId,
    name: "Autumn bake-off",
    event_type: "remote",
    status: "draft",
    submission_deadline: null,
    voting_deadline: null,
  };
  let removed = false;
  const removals: unknown[] = [];
  let failRemoval = true;
  await page.route(`${supabaseURL}/rest/v1/competitions**`, (route) =>
    route.fulfill({ json: removed ? [] : [competition] }));
  await page.route(`${supabaseURL}/rest/v1/rpc/delete_competition`, (route) => {
    removals.push(route.request().postDataJSON());
    if (failRemoval) return route.fulfill({ status: 400, json: { message: "Audit records prevent deletion" } });
    removed = true;
    return route.fulfill({ status: 204 });
  });

  await page.addInitScript(() => { window.confirm = () => false; });
  await page.goto(`/group/${groupId}`);
  const removeButton = page.getByRole("button", { name: "Remove Autumn bake-off" });
  const confirmation = page.getByRole("dialog", { name: "Remove competition “Autumn bake-off”?" });
  await removeButton.click();
  await expect(confirmation).toBeVisible();
  await expect(confirmation).toContainText("This cannot be undone.");
  await confirmation.getByRole("button", { name: "Cancel" }).click();
  await expect(confirmation).toBeHidden();
  expect(removals).toEqual([]);

  await removeButton.click();
  await page.keyboard.press("Escape");
  await expect(confirmation).toBeHidden();
  expect(removals).toEqual([]);

  await removeButton.click();
  await confirmation.getByRole("button", { name: "Remove competition", exact: true }).click();
  await expect(confirmation.getByRole("alert")).toHaveText("Unable to remove competition: Audit records prevent deletion");
  await expect(page.getByRole("link", { name: "Autumn bake-off", exact: true })).toBeVisible();
  expect(removals).toEqual([{ p_competition_id: secondId }]);

  failRemoval = false;
  await confirmation.getByRole("button", { name: "Remove competition", exact: true }).click();
  await expect(confirmation).toBeHidden();
  await expect(page.getByText("No competitions have been created for this group yet.")).toBeVisible();
  // The empty state's drawing is decoration beside the message.
  const empty = page.locator(".empty-state").filter({ hasText: "No competitions have been created for this group yet." });
  await expect(empty.locator(".empty-state-art")).toHaveAttribute("aria-hidden", "true");
  expect(removals).toEqual([
    { p_competition_id: secondId },
    { p_competition_id: secondId },
  ]);
});

test("admins edit competition details after opening; members read plain text details @mobile", async ({ page }) => {
  await configure(page, true);
  const competitionId = "33333333-3333-4333-8333-333333333333";
  const competition = {
    id: competitionId, group_id: groupId, name: "Autumn bake-off", max_submission_images: 5, topic: "baking",
    description: "Original description" as string | null, rules: null as string | null,
    status: "submission", submission_deadline: null, voting_deadline: null,
    groups: { name: "Baking club" },
  };
  const saves: Array<Record<string, unknown>> = [];
  let failSave = true;
  await page.route(`${supabaseURL}/rest/v1/competitions**`, (route) => route.fulfill({ json: [competition] }));
  await page.route(`${supabaseURL}/rest/v1/categories**`, (route) => route.fulfill({
    json: [{ id: "category-1", name: "Creativity", max_score: 4 }],
  }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_admin_submissions`, (route) => route.fulfill({ json: [] }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_my_submission`, (route) => route.fulfill({ json: [] }));
  await page.route(`${supabaseURL}/rest/v1/rpc/save_competition_details`, (route) => {
    const body = route.request().postDataJSON();
    saves.push(body);
    if (failSave) return route.fulfill({ status: 400, json: { message: "Please try again" } });
    Object.assign(competition, { name: body.p_name, description: body.p_description, rules: body.p_rules, max_submission_images: body.p_max_submission_images, topic: body.p_topic ?? competition.topic });
    return route.fulfill({ json: null });
  });
  await page.goto(`/competition/${competitionId}/admin`);
  await openAdminTab(page, "Settings");
  const editDetails = page.getByRole("button", { name: "Edit competition details" });
  await expect(editDetails).toHaveAttribute("title", "Edit competition details");
  await expect(editDetails).toHaveText("");
  await editDetails.focus();
  await page.keyboard.press("Enter");
  for (const name of ["Save details", "Cancel edit"]) {
    const control = page.getByRole("button", { name, exact: true });
    await expect(control).toHaveAttribute("title", name);
    await expect(control).toHaveText("");
    await expect(control).toHaveCSS("width", "48px");
  }
  await expect(page.getByLabel("Competition name")).toHaveValue("Autumn bake-off");
  await expect(page.getByLabel("Description (optional)")).toHaveValue("Original description");
  await expect(page.getByLabel("Rules (optional)")).toHaveValue("");
  await expect(page.getByLabel("Maximum photos per entry")).toHaveValue("5");
  await expect(page.getByLabel("Description (optional)")).toHaveAttribute("maxlength", "10000");
  await expect(page.getByLabel("Rules (optional)")).toHaveAttribute("maxlength", "10000");
  await page.getByLabel("Competition name").fill("Cancelled change");
  await page.getByRole("button", { name: "Cancel edit" }).click();
  expect(saves).toHaveLength(0);
  await page.getByRole("button", { name: "Edit competition details" }).click();
  await expect(page.getByLabel("Competition name")).toHaveValue("Autumn bake-off");
  await page.getByLabel("Competition name").fill("  Winter bake-off  ");
  await page.getByLabel("Description (optional)").fill("  Share your best bakes.\nEveryone is welcome.  ");
  await page.getByLabel("Rules (optional)").fill("<b>No identifying marks.</b>\nOne entry per person.");
  await page.getByLabel("Maximum photos per entry").fill("8");
  // The theme stays changeable after opening; the preview follows the pick.
  await expect(page.getByLabel("Competition theme")).toHaveValue("baking");
  await page.getByLabel("Competition theme").selectOption("christmas");
  await expect(page.locator(".theme-preview")).toHaveAttribute("data-topic", "christmas");
  await page.getByRole("button", { name: "Save details" }).click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText("Unable to save competition details: Please try again");
  await expect(page.getByLabel("Competition name")).toHaveValue("  Winter bake-off  ");
  failSave = false;
  await page.getByRole("button", { name: "Save details" }).click();
  await expect(page.getByRole("status")).toHaveText("Competition details saved.");
  await expect(page.getByRole("heading", { name: "Winter bake-off", exact: true })).toBeVisible();
  expect(saves[1]).toEqual({
    p_competition_id: competitionId,
    p_name: "Winter bake-off",
    p_description: "Share your best bakes.\nEveryone is welcome.",
    p_rules: "<b>No identifying marks.</b>\nOne entry per person.",
    p_max_submission_images: 8,
    p_topic: "christmas",
  });
  await expect(page.getByText("Status: Open for entries")).toBeVisible();
  await expectPhoneLayout(page);

  await page.route(`${supabaseURL}/rest/v1/group_members**`, (route) => route.fulfill({ json: [{ role: "member" }] }));
  await page.goto(`/competition/${competitionId}`);
  await openCompetitionInfo(page);
  await expect(page.getByRole("heading", { name: "Description", exact: true })).toBeVisible();
  await expect(page.locator(".topic-banner")).toHaveAttribute("data-topic", "christmas");
  await expect(page.getByRole("heading", { name: "Scoring categories", exact: true })).toBeVisible();
  await expect(page.getByText("Creativity (4 points)")).toBeVisible();
  await expect(page.getByText("Share your best bakes. Everyone is welcome.")).toBeVisible();
  await expect(page.getByText("<b>No identifying marks.</b> One entry per person.")).toBeVisible();
  await expect(page.locator("main b")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Edit competition details" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Manage competition" })).toHaveCount(0);

  await page.route(`${supabaseURL}/rest/v1/group_members**`, (route) => route.fulfill({ json: [{ role: "admin" }] }));
  await page.goto(`/competition/${competitionId}/admin?tab=settings`);
  await page.getByRole("button", { name: "Edit competition details" }).click();
  await page.getByLabel("Description (optional)").fill("  ");
  await page.getByLabel("Rules (optional)").fill("");
  await page.getByRole("button", { name: "Save details" }).click();
  await expect(page.getByRole("status")).toHaveText("Competition details saved.");
  // An unchanged theme is sent as null, keeping whatever is stored.
  expect(saves[2]).toMatchObject({ p_description: null, p_rules: null, p_topic: null });
  expect(competition.topic).toBe("christmas");
  await expect(page.getByRole("heading", { name: "Description", exact: true })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Rules", exact: true })).toHaveCount(0);

  await page.route(`${supabaseURL}/rest/v1/rpc/get_admin_submissions`, (route) =>
    route.fulfill({ status: 403, json: { code: "42501", message: "Admin access required" } }));
  await page.reload();
  await expect(page.getByRole("heading", { name: "Admin access required" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Edit competition details" })).toHaveCount(0);
});

test("competition details show the deadlines, and editing can change and remove them @mobile", async ({ page }) => {
  await configure(page, true);
  const competitionId = "33333333-3333-4333-8333-333333333333";
  const competition = {
    id: competitionId, group_id: groupId, name: "Autumn bake-off", max_submission_images: 5, topic: "baking",
    description: null, rules: null, status: "voting",
    submission_deadline: "2026-12-10T12:00:30Z" as string | null, voting_deadline: "2030-12-12T12:00:30Z" as string | null,
    results_publish_at: "2030-12-14T12:00:30Z" as string | null,
  };
  const { submission_deadline, voting_deadline, results_publish_at } = competition;
  let saved: Record<string, unknown> | undefined;
  await page.route(`${supabaseURL}/rest/v1/competitions**`, (route) => route.fulfill({ json: [competition] }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_admin_submissions`, (route) => route.fulfill({ json: [] }));
  await page.route(`${supabaseURL}/rest/v1/rpc/{set_competition_schedule,save_competition_details_and_schedule}`, (route) => {
    saved = route.request().postDataJSON();
    Object.assign(competition, { submission_deadline: saved!.p_submission_deadline, voting_deadline: saved!.p_voting_deadline, results_publish_at: saved!.p_results_publish_at });
    return route.fulfill({ json: competitionId });
  });
  await page.goto(`/competition/${competitionId}/admin?tab=settings`);
  const panel = page.getByRole("tabpanel");
  const times = panel.getByRole("definition");
  await expect(times).toHaveText([/2026/, /2030/, /2030/]);

  await page.getByRole("button", { name: "Edit competition details" }).click();
  // Submissions have closed: their deadline can be removed but not moved.
  await expect(panel.getByLabel("Submission deadline", { exact: true })).toBeDisabled();
  await panel.getByRole("button", { name: "Remove submission deadline" }).click();
  await expect(panel.getByLabel("Submission deadline", { exact: true })).toHaveValue("");
  await panel.getByLabel("Voting deadline", { exact: true }).fill("2030-12-13T12:00");
  await expectPhoneLayout(page);
  await page.getByRole("button", { name: "Save details" }).click();
  await expect(page.getByRole("status")).toHaveText("Competition details saved.");
  await expect(times).toHaveText(["Not set", /2030/, /2030/]);
  // Untouched details are not sent, and an untouched time keeps its exact stored value, seconds included.
  expect(saved).toEqual({
    p_competition_id: competitionId,
    p_submission_deadline: null, p_voting_deadline: new Date("2030-12-13T12:00").toISOString(), p_results_publish_at: results_publish_at,
    p_expected_submission_deadline: submission_deadline, p_expected_voting_deadline: voting_deadline, p_expected_results_publish_at: results_publish_at,
  });

  // Changing both saves them in one call.
  await page.getByRole("button", { name: "Edit competition details" }).click();
  await page.getByLabel("Competition name").fill("Winter bake-off");
  await panel.getByRole("button", { name: "Remove results publication time" }).click();
  await page.getByRole("button", { name: "Save details" }).click();
  await expect(times).toHaveText(["Not set", /2030/, "Not set"]);
  expect(saved).toMatchObject({ p_name: "Winter bake-off", p_results_publish_at: null, p_expected_results_publish_at: results_publish_at });

  // Published results freeze the times; they stay visible.
  competition.status = "results_published";
  await page.reload();
  await expect(times).toHaveText(["Not set", /2030/, "Not set"]);
  await page.getByRole("button", { name: "Edit competition details" }).click();
  await expect(page.getByText("Deadlines can no longer be changed because the results are published.")).toBeVisible();
  await expect(panel.getByLabel("Voting deadline", { exact: true })).toHaveCount(0);
});

test("ordinary group members can view competitions but cannot create drafts", async ({ page }) => {
  await configure(page, true);
  await page.route(`${supabaseURL}/rest/v1/group_members**`, (route) => route.fulfill({
    json: [{ role: "member" }],
  }));
  await page.goto(`/group/${groupId}`);
  await expect(page.getByRole("heading", { name: "Competitions" })).toBeVisible();
  await expect(page.getByRole("button", { name: "New competition" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Edit draft" })).toHaveCount(0);
});

test("group competition list shows drafts first and published results last", async ({ page }) => {
  await configure(page, true);
  await page.route(`${supabaseURL}/rest/v1/competitions**`, (route) => route.fulfill({
    json: [
      { id: "44444444-4444-4444-8444-444444444444", name: "Published", status: "results_published", results_publish_at: "2027-01-01T00:00:00Z" },
      { id: "55555555-5555-4555-8555-555555555555", name: "Voting", status: "voting", voting_deadline: "2026-12-01T00:00:00Z" },
      { id: "66666666-6666-4666-8666-666666666666", name: "Draft", status: "draft" },
      { id: "77777777-7777-4777-8777-777777777777", name: "Submission", status: "submission", submission_deadline: "2026-11-01T00:00:00Z" },
    ],
  }));

  await page.goto(`/group/${groupId}`);
  const competitions = page.locator("#competitions").getByRole("listitem");
  await expect(competitions).toHaveText([
    /Draft/,
    /Voting/,
    /Submission/,
    /Published/,
  ]);
});

test("competition details follow the selected language without translating user content @mobile", async ({ page }) => {
  await configure(page, true);
  const competitionId = "33333333-3333-4333-8333-333333333333";
  const competition = {
    id: competitionId, group_id: groupId, name: "Autumn bake-off",
    description: "Description", rules: "Rules", max_submission_images: 5, status: "submission",
    submission_deadline: "2026-12-10T12:00:00Z", voting_deadline: null,
  };
  let saved: Record<string, unknown> | undefined;
  let failSave = true;
  await page.route(`${supabaseURL}/rest/v1/competitions**`, (route) => route.fulfill({ json: [competition] }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_admin_submissions`, (route) => route.fulfill({ json: [] }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_my_submission`, (route) => route.fulfill({ json: [] }));
  await page.route(`${supabaseURL}/rest/v1/rpc/save_competition_details`, (route) => {
    if (failSave) return route.fulfill({ status: 400, json: { message: "backend detail" } });
    saved = route.request().postDataJSON();
    Object.assign(competition, { name: saved!.p_name, description: saved!.p_description, rules: saved!.p_rules, max_submission_images: saved!.p_max_submission_images });
    return route.fulfill({ json: competitionId });
  });
  await page.goto(`/competition/${competitionId}/admin`);
  await openAdminTab(page, "Settings");
  await page.getByRole("button", { name: "Edit competition details" }).click();
  await page.getByLabel("Competition name").fill("Winter bake-off");
  await page.getByRole("button", { name: /^Account \(/ }).click();
  await page.getByRole("combobox", { name: "Language", exact: true }).selectOption("fi");
  await expect(page.locator("html")).toHaveAttribute("lang", "fi");
  await page.getByRole("button", { name: /^Tili \(/ }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Kilpailun hallinta");
  await expect(page.getByLabel("Kilpailun nimi")).toHaveValue("Winter bake-off");
  await expect(page.getByLabel("Kuvaus (valinnainen)")).toHaveValue("Description");
  await expect(page.getByLabel("Säännöt (valinnainen)")).toHaveValue("Rules");
  await expect(page.getByRole("button", { name: "Tallenna tiedot", exact: true })).toHaveAttribute("title", "Tallenna tiedot");
  await expect(page.getByRole("button", { name: "Tallenna tiedot", exact: true })).toHaveText("");
  await page.getByRole("button", { name: "Tallenna tiedot", exact: true }).click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText("Kilpailun tietojen tallentaminen epäonnistui: backend detail");
  failSave = false;
  await page.getByRole("button", { name: "Tallenna tiedot", exact: true }).click();
  await expect(page.getByRole("status")).toHaveText("Kilpailun tiedot tallennettu.");
  expect(saved).toEqual({
    p_competition_id: competitionId, p_name: "Winter bake-off", p_description: "Description", p_rules: "Rules",
    p_max_submission_images: 5, p_topic: null,
  });
  await expectPhoneLayout(page);

  await page.route(`${supabaseURL}/rest/v1/group_members**`, (route) => route.fulfill({ json: [{ role: "member" }] }));
  await page.goto(`/competition/${competitionId}`);
  await expect(page.locator("html")).toHaveAttribute("lang", "fi");
  await openCompetitionInfo(page);
  await expect(page.getByRole("heading", { name: "Kuvaus", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Säännöt", exact: true })).toBeVisible();
  await expect(page.getByText("Description", { exact: true })).toBeVisible();
  await expect(page.getByText("Rules", { exact: true })).toBeVisible();
  await expect(page.getByText("Osallistuminen avoinna", { exact: true })).toBeVisible();
  const formattedDate = await page.evaluate((date) => new Intl.DateTimeFormat("fi-FI", {
    dateStyle: "medium", timeStyle: "short",
  }).format(new Date(date)), competition.submission_deadline);
  await expect(page.getByText(formattedDate, { exact: false })).toBeVisible();
  await expect(page.getByRole("button", { name: "Muokkaa kilpailun tietoja" })).toHaveCount(0);
  await page.getByRole("button", { name: /^Tili \(/ }).click();
  await page.getByRole("combobox", { name: "Kieli", exact: true }).selectOption("en");
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await page.getByRole("button", { name: /^Account \(/ }).click();
  await expect(page.getByRole("heading", { name: "Description", exact: true })).toBeVisible();
});

test("draft competition details can be created and edited in Finnish", async ({ page }) => {
  await configure(page, true);
  await page.addInitScript(() => localStorage.setItem("openjury:locale", "fi"));
  const competitions: Array<Record<string, unknown>> = [];
  const saves: Array<Record<string, unknown>> = [];
  await page.route(`${supabaseURL}/rest/v1/competitions**`, (route) => route.fulfill({ json: competitions }));
  await page.route(`${supabaseURL}/rest/v1/categories**`, (route) => route.fulfill({ json: [{ name: "Taste", max_score: 5 }] }));
  await page.route(`${supabaseURL}/rest/v1/rpc/save_draft_competition`, (route) => {
    const body = route.request().postDataJSON();
    saves.push(body);
    competitions.splice(0, competitions.length, {
      id: secondId, name: body.p_name, description: body.p_description, rules: body.p_rules,
      max_submission_images: body.p_max_submission_images,
      submission_type: body.p_submission_type,
      event_type: body.p_event_type, status: "draft", submission_deadline: null, voting_deadline: null,
    });
    return route.fulfill({ json: secondId });
  });
  await page.goto(`/group/${groupId}`);
  await page.getByRole("button", { name: "Uusi kilpailu", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Luo kilpailuluonnos" })).toBeVisible();
  await page.getByRole("button", { name: "Ohje: Ehdotuksen kuvien enimmäismäärä", exact: true }).click();
  await expect(page.getByText("Valitse 1–20 kuvaa ehdotusta kohden. Yhden kuvan koko voi olla enintään 10 Mt. Rajaa ei voi muuttaa osallistumisen avaamisen jälkeen.", { exact: true })).toBeVisible();
  await page.getByLabel("Kilpailun nimi").fill("Finnish competition");
  await page.getByLabel("Kuvaus (valinnainen)", { exact: true }).fill("User description");
  await page.getByLabel("Säännöt (valinnainen)", { exact: true }).fill("User rules");
  await page.getByLabel("Ehdotuksen kuvien enimmäismäärä", { exact: true }).fill("12");
  await page.getByLabel("Kategorian nimi").fill("Taste");
  await page.getByRole("button", { name: "Luo kilpailu", exact: true }).click();
  await expect(page.getByRole("link", { name: "Finnish competition", exact: true })).toBeVisible();
  expect(saves[0]).toMatchObject({
    p_name: "Finnish competition", p_description: "User description", p_rules: "User rules",
    p_max_submission_images: 12, p_submission_type: "photo",
  });
  await page.getByRole("button", { name: "Muokkaa luonnosta", exact: true }).click();
  await expect(page.getByLabel("Kuvaus (valinnainen)", { exact: true })).toHaveValue("User description");
  await expect(page.getByLabel("Säännöt (valinnainen)", { exact: true })).toHaveValue("User rules");
  await expect(page.getByLabel("Ehdotuksen kuvien enimmäismäärä", { exact: true })).toHaveValue("12");
  await page.getByLabel("Ehdotuksen kuvien enimmäismäärä", { exact: true }).fill("7");
  await page.getByLabel("Kuvaus (valinnainen)", { exact: true }).fill("");
  await page.getByLabel("Säännöt (valinnainen)", { exact: true }).fill("");
  await page.getByRole("button", { name: "Tallenna luonnos", exact: true }).click();
  await expect.poll(() => saves.length).toBe(2);
  expect(saves[1]).toMatchObject({ p_competition_id: secondId, p_description: null, p_rules: null, p_max_submission_images: 7 });
});

test("competition admins can create a text-entry draft", async ({ page }) => {
  await configure(page, true);
  const competitions: Array<Record<string, unknown>> = [];
  let saved: Record<string, unknown> | undefined;
  await page.route(`${supabaseURL}/rest/v1/competitions**`, (route) => route.fulfill({ json: competitions }));
  await page.route(`${supabaseURL}/rest/v1/categories**`, (route) =>
    route.fulfill({ json: [{ name: "Creativity", max_score: 5 }] }));
  await page.route(`${supabaseURL}/rest/v1/rpc/save_draft_competition`, (route) => {
    const body = route.request().postDataJSON();
    saved = body;
    competitions.push({
      id: secondId,
      name: body.p_name,
      submission_type: body.p_submission_type,
      event_type: body.p_event_type,
      status: "draft",
      submission_deadline: null,
      voting_deadline: null,
    });
    return route.fulfill({ json: secondId });
  });

  await page.goto(`/group/${groupId}`);
  await page.getByRole("button", { name: "New competition" }).click();
  await page.getByLabel("Competition name").fill("Poetry night");
  await page.getByLabel("Submission format").selectOption("text");
  await expect(page.getByLabel("Maximum photos per entry")).toHaveCount(0);
  await page.getByLabel("Category name").fill("Creativity");
  await page.getByRole("button", { name: "Create competition" }).click();
  await expect(page.getByRole("link", { name: "Poetry night", exact: true })).toBeVisible();
  expect(saved).toMatchObject({
    p_name: "Poetry night",
    p_submission_type: "text",
  });
});

test("admins pick a competition theme, and its card shows the theme banner @mobile", async ({ page }) => {
  await configure(page, true);
  const competitions: Array<Record<string, unknown>> = [];
  let saved: Record<string, unknown> | undefined;
  await page.route(`${supabaseURL}/rest/v1/competitions**`, (route) => route.fulfill({ json: competitions }));
  await page.route(`${supabaseURL}/rest/v1/categories**`, (route) =>
    route.fulfill({ json: [{ name: "Taste", max_score: 5 }] }));
  await page.route(`${supabaseURL}/rest/v1/rpc/save_draft_competition`, (route) => {
    const body = route.request().postDataJSON();
    saved = body;
    competitions.push({
      id: secondId,
      name: body.p_name,
      topic: body.p_topic,
      event_type: body.p_event_type,
      status: "draft",
      submission_deadline: null,
      voting_deadline: null,
    });
    return route.fulfill({ json: secondId });
  });

  await page.goto(`/group/${groupId}`);
  await page.getByRole("button", { name: "New competition" }).click();
  await expect(page.getByRole("combobox", { name: "Competition theme" })).toHaveValue("other");
  await page.getByLabel("Competition name").fill("Spring bake-off");
  await page.getByRole("combobox", { name: "Competition theme" }).selectOption("winter");
  await expect(page.locator("dialog .theme-preview")).toHaveAttribute("data-topic", "winter");
  await page.getByLabel("Category name").fill("Taste");
  await page.getByRole("button", { name: "Create competition" }).click();
  await expect(page.getByRole("link", { name: "Spring bake-off", exact: true })).toBeVisible();
  expect(saved).toMatchObject({ p_name: "Spring bake-off", p_topic: "winter" });

  // The banner is decoration: drawn for the theme, hidden from screen readers.
  const card = page.locator("#competitions").getByRole("listitem").filter({ hasText: "Spring bake-off" });
  const banner = card.locator(".topic-banner");
  await expect(banner).toHaveAttribute("data-topic", "winter");
  await expect(banner).toHaveAttribute("aria-hidden", "true");
  await expect(banner).toBeVisible();

  // Editing the draft starts from its saved theme.
  await card.getByRole("button", { name: /Edit/ }).click();
  await expect(page.getByRole("combobox", { name: "Competition theme" })).toHaveValue("winter");
  await page.getByRole("button", { name: "Cancel" }).click();

  await page.setViewportSize({ width: 320, height: 568 });
  await expect(banner).toBeVisible();
  await expectPhoneLayout(page);
});

test("members see their own place first, on results and on cards, and deadlines read as time left @mobile", async ({ page }) => {
  const competitionId = "55555555-5555-4555-8555-555555555552";
  let status = "results_published";
  const inFiveDays = new Date(Date.now() + 5 * 24 * 3_600_000 + 60_000).toISOString();
  const yesterday = new Date(Date.now() - 24 * 3_600_000).toISOString();
  await mockRealtime(page);
  await configure(page, true);
  await page.route(`${supabaseURL}/rest/v1/competitions**`, (route) => route.fulfill({
    json: [{
      id: competitionId, group_id: groupId, name: "Place bake-off", status,
      submission_deadline: yesterday, voting_deadline: inFiveDays, competition_participants: [{ role: "participant" }],
    }],
  }));
  await page.route(`${supabaseURL}/rest/v1/categories**`, (route) => route.fulfill({ json: [] }));
  for (const rpc of ["get_my_submission", "get_blind_voting_entries", "get_my_ballot", "get_published_competition_category_results", "get_group_competition_progress"]) {
    await page.route(`${supabaseURL}/rest/v1/rpc/${rpc}`, (route) => route.fulfill({ json: [] }));
  }
  await page.route(`${supabaseURL}/rest/v1/rpc/get_published_competition_results`, (route) => route.fulfill({
    json: [
      { rank: 1, score: 9, vote_count: 2, title: "Apple pie", creator_id: "someone-else", creator_name: "Sam Lee", is_disqualified: false, media_keys: [] },
      { rank: 2, score: 7, vote_count: 2, title: "Rye bread", creator_id: userId, creator_name: "Me", is_disqualified: false, media_keys: [] },
      { rank: 3, score: null, vote_count: 0, title: "Copied cake", creator_id: "copier", creator_name: "Pat", is_disqualified: true, media_keys: [] },
    ],
  }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_my_competition_results`, (route) => route.fulfill({
    json: [{ competition_id: competitionId, rank: 2 }],
  }));

  await page.goto(`/competition/${competitionId}`);
  const mine = page.getByTestId("my-result");
  await expect(mine).toContainText("You placed 2nd");
  await expect(mine).toContainText("Rye bread");
  // The rosette is decoration beside the words.
  await expect(mine.getByRole("img")).toHaveCount(0);
  // A passed deadline shows its date in the schedule. Results are out though voting was
  // scheduled to run 5 more days: the early close shows no stale "closes in".
  await openCompetitionInfo(page);
  await expect(page.getByText(/^Submissions closed /)).toBeVisible();
  await expect(page.getByText("Voting closes in 5 days")).toHaveCount(0);
  await expect(page.getByText("Voting closed", { exact: true })).toBeVisible();
  await expectPhoneLayout(page);

  // The group page's card says where the member placed.
  await page.goto(`/group/${groupId}`);
  const card = page.locator("#competitions").getByRole("listitem").filter({ hasText: "Place bake-off" });
  await expect(card.getByTestId("my-result")).toContainText("You placed 2nd");
  await expect(card.getByTestId("my-result").getByRole("img")).toHaveCount(0);

  // Until results are out, cards show no place.
  status = "voting";
  await page.reload();
  await expect(card).toBeVisible();
  await expect(card.getByTestId("my-result")).toHaveCount(0);

  // While voting is open, its deadline reads as time left, with the exact time.
  await page.goto(`/competition/${competitionId}`);
  await expect(page.getByText("Voting closes in 5 days")).toBeVisible();
  await expect(page.locator("main time").filter({ hasText: "Voting closes" })).toHaveAttribute("datetime", inFiveDays);
});

test("published results lead with the winning photo and a top 3 podium that shares tied places @mobile", async ({ page }) => {
  const competitionId = "55555555-5555-4555-8555-555555555551";
  await mockRealtime(page);
  await configure(page, true);
  await page.route(`${supabaseURL}/rest/v1/competitions**`, (route) => route.fulfill({
    json: [{
      id: competitionId, group_id: groupId, name: "Podium bake-off", status: "results_published",
      submission_deadline: null, voting_deadline: null, competition_participants: [{ role: "audience" }],
    }],
  }));
  await page.route(`${supabaseURL}/rest/v1/categories**`, (route) => route.fulfill({ json: [] }));
  for (const rpc of ["get_my_submission", "get_blind_voting_entries", "get_my_ballot", "get_published_competition_category_results"]) {
    await page.route(`${supabaseURL}/rest/v1/rpc/${rpc}`, (route) => route.fulfill({ json: [] }));
  }
  const result = (rank: number, title: string, name: string, score: number | null, disqualified = false, media_keys: string[] = []) => ({
    rank, score, vote_count: 2, title, creator_id: `${title}-id`, creator_name: name, is_disqualified: disqualified, media_keys,
  });
  await page.route(`${supabaseURL}/storage/v1/object/**`, (route) => route.fulfill({
    contentType: "image/png",
    body: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64"),
  }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_published_competition_results`, (route) => route.fulfill({
    json: [
      result(1, "Lemon tart", "Alex Baker", 9, false, ["entries/lemon-tart.png"]),
      result(1, "Apple pie", "Sam Lee", 9),
      result(3, "Rye bread", "Robin Park", 7.5),
      { ...result(4, "Scones", "Kai Moreno", 6), vote_count: 1 },
      result(5, "Copied cake", "Pat Quinn", null, true),
    ],
  }));

  await page.goto(`/competition/${competitionId}`);
  const podium = page.getByRole("list", { name: "Top 3 winners" });
  await expect(podium.getByRole("listitem")).toHaveCount(3);
  // Shown left to right as 2nd, 1st, 3rd; the tied entry keeps its 1st place.
  await expect(podium.getByRole("listitem").nth(0)).toContainText("Apple pie");
  await expect(podium.getByRole("listitem").nth(0)).toContainText("1st place");
  await expect(podium.getByRole("listitem").nth(1)).toContainText("Lemon tart");
  await expect(podium.getByRole("listitem").nth(1)).toContainText("Alex Baker");
  await expect(podium.getByRole("listitem").nth(1)).toContainText("9 points");
  await expect(podium.getByRole("listitem").nth(2)).toContainText("3rd place");
  await expect(podium).not.toContainText("Scones");
  // Each place has a named rosette; tied winners both get the 1st-place one.
  await expect(podium.getByRole("img", { name: "1st place" })).toHaveCount(2);
  await expect(podium.getByRole("img", { name: "3rd place" })).toHaveCount(1);
  // The winner with a photo becomes the cover.
  await expect(page.getByRole("img", { name: "Winning photo: Lemon tart" })).toBeVisible();
  await expect(page.getByRole("figure")).toContainText("Winner: Lemon tart");
  // The results list repeats the rosettes, but not for places below 3rd or disqualified entries.
  const list = page.getByRole("listitem").filter({ has: page.getByRole("heading", { name: "Rank 4: Scones" }) });
  await expect(list.getByRole("img", { name: /place$/ })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Rank 4: Scones" })).toBeVisible();
  // Counts of one read in the singular.
  await expect(list).toContainText("6 points · 1 complete ballot");
  await expect(list).not.toContainText("1 complete ballots");
  await expectPhoneLayout(page);
});

test("participants refetch authorized competition data after reconnect", async ({ page }) => {
  const competitionId = "33333333-3333-4333-8333-333333333333";
  const tasteId = "44444444-4444-4444-8444-444444444444";
  let status = "submission";
  const realtime = await mockRealtime(page);
  await configure(page, true);
  await page.route(`${supabaseURL}/rest/v1/competitions**`, (route) => route.fulfill({
    json: [{
      id: competitionId,
      group_id: groupId,
      name: "Reconnect bake-off",
      status,
      submission_deadline: null,
      voting_deadline: null,
      competition_participants: [{ role: "audience" }],
    }],
  }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_my_submission`, (route) =>
    route.fulfill({ json: [] }));
  await page.route(`${supabaseURL}/rest/v1/categories**`, (route) =>
    route.fulfill({ json: [{ id: tasteId, name: "Taste", max_score: 5 }] }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_blind_voting_entries`, (route) =>
    route.fulfill({ json: [{ entry_number: 7, media_keys: [] }] }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_my_ballot`, (route) =>
    route.fulfill({ json: [] }));

  await page.goto(`/competition/${competitionId}`);
  await expect.poll(() => realtime.hasChannel(`group:${groupId}`)).toBe(true);
  await expect(page.getByText("Status: Open for entries")).toBeVisible();
  status = "voting";
  const refetch = page.waitForRequest((request) =>
    request.url().includes("/rest/v1/competitions"));
  realtime.broadcast(`group:${groupId}`, "data_changed");
  await refetch;
  await expect(page.getByRole("heading", { name: "Entry 7" })).toBeVisible();
  await expect(page.getByText("Status: Voting")).toBeVisible();

  status = "review_pending";
  const waitingRefetch = page.waitForRequest((request) =>
    request.url().includes("/rest/v1/competitions"));
  realtime.broadcast(`group:${groupId}`, "data_changed");
  await waitingRefetch;
  await expect(page.getByRole("heading", { name: "Voting ended" })).toBeVisible();
  await expect(page.getByText(/The administrator is reviewing the results/)).toBeVisible();

  status = "results_published";
  await page.route(`${supabaseURL}/rest/v1/rpc/get_published_competition_results`, (route) =>
    route.fulfill({ json: [] }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_published_competition_category_results`, (route) =>
    route.fulfill({ json: [] }));
  const reconnect = page.waitForRequest((request) =>
    request.url().includes("/rest/v1/competitions"));
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await reconnect;
  await expect(page.getByRole("heading", { name: "Published results" })).toBeVisible();
});

test("a realtime reload after an admin edit keeps a participant's unsaved entry", async ({ page }) => {
  const competitionId = "33333333-3333-4333-8333-333333333333";
  let topic = "baking";
  const realtime = await mockRealtime(page);
  await configure(page, true);
  await page.route(`${supabaseURL}/rest/v1/competitions**`, (route) => route.fulfill({
    json: [{
      id: competitionId, group_id: groupId, name: "Theme bake-off", status: "submission", topic,
      submission_type: "text", submission_deadline: null, voting_deadline: null,
      competition_participants: [{ role: "participant" }],
    }],
  }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_my_submission`, (route) => route.fulfill({ json: [] }));
  await page.route(`${supabaseURL}/rest/v1/categories**`, (route) => route.fulfill({ json: [] }));

  await page.goto(`/competition/${competitionId}`);
  await expect.poll(() => realtime.hasChannel(`group:${groupId}`)).toBe(true);
  await page.getByLabel("Entry title").fill("Half-written title");
  await page.getByLabel("Your text entry").fill("Unsaved words");

  topic = "christmas";
  const refetch = page.waitForRequest((request) => request.url().includes("/rest/v1/competitions"));
  realtime.broadcast(`group:${groupId}`, "data_changed");
  await refetch;
  await expect(page.locator(".topic-banner")).toHaveAttribute("data-topic", "christmas");
  await expect(page.getByLabel("Entry title")).toHaveValue("Half-written title");
  await expect(page.getByLabel("Your text entry")).toHaveValue("Unsaved words");
});

test("a realtime reload keeps a partial ballot only while the same ballot stays open", async ({ page }) => {
  const competitionId = "33333333-3333-4333-8333-333333333333";
  const tasteId = "44444444-4444-4444-8444-444444444444";
  const lookId = "55555555-5555-4555-8555-555555555555";
  let entries = [{ entry_number: 7, media_keys: [] }];
  const realtime = await mockRealtime(page);
  await configure(page, true);
  await page.route(`${supabaseURL}/rest/v1/competitions**`, (route) => route.fulfill({
    json: [{
      id: competitionId, group_id: groupId, name: "Draft ballot", status: "voting",
      submission_deadline: null, voting_deadline: null, competition_participants: [{ role: "audience" }],
    }],
  }));
  await page.route(`${supabaseURL}/rest/v1/categories**`, (route) => route.fulfill({
    json: [{ id: lookId, name: "Look", max_score: 3 }, { id: tasteId, name: "Taste", max_score: 5 }],
  }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_my_submission`, (route) => route.fulfill({ json: [] }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_blind_voting_entries`, (route) => route.fulfill({ json: entries }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_my_ballot`, (route) => route.fulfill({ json: [] }));

  await page.goto(`/competition/${competitionId}`);
  await expect.poll(() => realtime.hasChannel(`group:${groupId}`)).toBe(true);
  const taste = page.getByRole("group", { name: /^Taste / });
  await taste.getByRole("button", { name: "4 of 5 points" }).click();

  // An unrelated change reloads the page; the half-scored ballot stays.
  let refetch = page.waitForRequest((request) => request.url().includes("/rest/v1/rpc/get_my_ballot"));
  realtime.broadcast(`group:${groupId}`, "data_changed");
  await refetch;
  await expect(taste.getByRole("button", { name: "4 of 5 points" })).toHaveAttribute("aria-pressed", "true");

  // Voting restarted with new entry numbers: the draft is dropped.
  entries = [{ entry_number: 3, media_keys: [] }];
  refetch = page.waitForRequest((request) => request.url().includes("/rest/v1/rpc/get_my_ballot"));
  realtime.broadcast(`group:${groupId}`, "data_changed");
  await refetch;
  await expect(page.getByRole("heading", { name: "Entry 3" })).toBeVisible();
  await expect(page.getByRole("button", { pressed: true })).toHaveCount(0);
});

test("a phone's first screen shows the competition and the member's own part; details wait behind a tap @mobile @android", async ({ page }) => {
  const competitionId = "33333333-3333-4333-8333-333333333334";
  let status = "submission";
  let role = "participant";
  let groupRole = "member";
  let entry: Array<Record<string, unknown>> = [];
  let progressRequests = 0;
  await configure(page, true);
  await page.route(`${supabaseURL}/rest/v1/group_members**`, (route) => route.fulfill({ json: [{ role: groupRole }] }));
  await page.route(`${supabaseURL}/rest/v1/competitions**`, (route) => route.fulfill({
    json: [{
      id: competitionId, group_id: groupId, name: "Harbour lights after dark", status, topic: "photography",
      description: "Photograph the harbour after dark.\n".repeat(20), rules: "One photo each.\n".repeat(10),
      submission_deadline: new Date(Date.now() + 5 * 86_400_000).toISOString(),
      voting_deadline: new Date(Date.now() + 9 * 86_400_000).toISOString(),
      competition_participants: [{ role }],
    }],
  }));
  await page.route(`${supabaseURL}/rest/v1/categories**`, (route) => route.fulfill({
    json: [{ id: "44444444-4444-4444-8444-444444444441", name: "Mood", max_score: 5 }],
  }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_my_submission`, (route) => route.fulfill({ json: entry }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_blind_voting_entries`, (route) => route.fulfill({
    json: [7, 8].map((entry_number) => ({ entry_number, media_keys: [], submission_text: `Entry text ${entry_number}` })),
  }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_my_ballot`, (route) => route.fulfill({ json: [] }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_admin_competition_participation_progress`, (route) => {
    progressRequests += 1;
    return route.fulfill({ json: [{ joined_count: 12, participant_count: 2, submitted_count: 1, complete_ballot_count: 3, eligible_voter_count: 11 }] });
  });
  await page.route(`${supabaseURL}/rest/v1/rpc/get_published_competition_results`, (route) => route.fulfill({
    json: [{ rank: 1, score: 9, vote_count: 4, title: "Harbour crane", creator_id: userId, creator_name: "Me", is_disqualified: false, media_keys: [] }],
  }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_published_competition_category_results`, (route) => route.fulfill({ json: [] }));

  const height = page.viewportSize()!.height;
  async function inFirstScreen(locator: ReturnType<Page["locator"]>) {
    await expect(locator).toBeVisible();
    // Page coordinates: opening the instructions or a reload may leave the page scrolled.
    const bottom = await locator.evaluate((element) => element.getBoundingClientRect().bottom + window.scrollY);
    expect(bottom, `${await locator.innerText()} ends within the first screen`).toBeLessThanOrEqual(height);
  }
  const title = page.getByRole("heading", { level: 1, name: "Harbour lights after dark" });
  const info = page.getByRole("button", { name: "Instructions and details" });

  // Submission, no entry yet: name, phase, time left and the one action.
  await page.goto(`/competition/${competitionId}`);
  await inFirstScreen(title);
  await inFirstScreen(page.getByText("Status: Open for entries"));
  await inFirstScreen(page.getByText("Submissions close in 5 days"));
  await inFirstScreen(page.getByTestId("next-step").getByRole("link", { name: "Submit your entry" }));
  // Only the current phase's deadline is up top; the rest of the text waits.
  await expect(page.getByText(/^Voting closes /)).toBeHidden();
  await expect(page.getByText("Photograph the harbour after dark.").first()).toBeHidden();
  await expect(page.getByText("One photo each.").first()).toBeHidden();
  await expect(info).toHaveAttribute("aria-expanded", "false");
  // "Read the instructions" opens them beside the action.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.getByRole("button", { name: "Read the instructions" }).click();
  await expect(info).toHaveAttribute("aria-expanded", "true");
  await expect(info).toBeFocused();
  const [headerBottom, infoTop] = await page.evaluate(() => [
    document.querySelector(".site-header")!.getBoundingClientRect().bottom,
    document.querySelector(".competition-info button")!.getBoundingClientRect().top,
  ]);
  expect(infoTop).toBeGreaterThanOrEqual(headerBottom);
  await expect(page.getByRole("heading", { name: "Description" })).toBeVisible();
  await expect(page.getByText("One photo each.").first()).toBeVisible();
  await expect(page.getByRole("heading", { name: "Schedule" })).toBeVisible();
  await expect(page.getByText(/^Voting closes /)).toBeVisible();
  await expect(page.getByRole("heading", { name: "Your role" })).toBeVisible();
  await info.click();
  await expect(info).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByText("One photo each.").first()).toBeHidden();
  // A member gets no one else's participation.
  await expect(page.getByTestId("admin-progress")).toHaveCount(0);
  await expectPhoneLayout(page);

  // With an entry in, the entry itself is the member's part.
  entry = [{ id: "e1", title: "Crane at midnight", media_keys: [] }];
  await page.reload();
  const ownEntry = page.getByRole("region", { name: "Your entry" });
  await inFirstScreen(ownEntry);
  await expect(ownEntry).toContainText("Crane at midnight");
  await expect(ownEntry.getByText("Sent", { exact: true })).toBeVisible();
  await expect(ownEntry.getByText("Editable until entries close.")).toBeVisible();
  // The entry says it is in, so no separate step repeats it.
  await expect(page.getByTestId("next-step")).toHaveCount(0);
  // A labelled Edit button, and the old entry is not shown beside the form.
  await inFirstScreen(ownEntry.getByRole("button", { name: "Edit", exact: true }));
  await expect(page.getByRole("textbox", { name: "Entry title" })).toHaveCount(0);

  // Voting: the member's own progress and the one action.
  status = "voting";
  role = "audience";
  entry = [];
  await page.reload();
  await inFirstScreen(title);
  await inFirstScreen(page.getByText("Status: Voting"));
  await inFirstScreen(page.getByText("Voting closes in 9 days"));
  await inFirstScreen(page.getByTestId("next-step").getByRole("link", { name: "Start voting" }));
  await expect(page.getByTestId("next-step")).toContainText("0 of 2 entries voted.");
  await expect(info).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByTestId("admin-progress")).toHaveCount(0);
  await expectPhoneLayout(page);

  // Published: the member's place leads; no ballot counts for members.
  status = "results_published";
  await page.reload();
  await inFirstScreen(page.getByTestId("my-result"));
  await inFirstScreen(page.getByRole("link", { name: "See results" }));
  await expect(page.getByRole("heading", { name: "Published results" })).toBeVisible();
  await expect(page.locator("main")).not.toContainText(/complete ballot/);
  expect(progressRequests).toBe(0);

  // A group admin sees who has voted or submitted, linking to the overview.
  groupRole = "admin";
  await page.reload();
  await expect(page.locator("main")).toContainText("9 points · 4 complete ballots");
  status = "voting";
  await page.reload();
  const progress = page.getByTestId("admin-progress");
  await inFirstScreen(progress);
  await expect(progress).toHaveText("Voted 3/11 · waiting 8");
  await expect(progress).toHaveAttribute("href", `/competition/${competitionId}/admin?tab=overview`);
  status = "submission";
  await page.reload();
  await expect(progress).toHaveText("Submitted 1/2 · waiting 1");
  await inFirstScreen(progress);
  await expectPhoneLayout(page);
});

test("the competition page leads with the member's next step, and voting moves to the next entry @mobile @android", async ({ page }) => {
  const competitionId = "33333333-3333-4333-8333-333333333333";
  const tasteId = "44444444-4444-4444-8444-444444444444";
  const lookId = "55555555-5555-4555-8555-555555555555";
  let status = "submission";
  let role: string | null = "participant";
  let submissionDeadline: string | null = null;
  let failSaves = false;
  await configure(page, true);
  await page.route(`${supabaseURL}/rest/v1/competitions**`, (route) => route.fulfill({
    json: [{
      id: competitionId, group_id: groupId, name: "Harbour lights", status, rules: "One photo each.",
      description: "Photograph the harbour after dark.\n".repeat(30),
      submission_deadline: submissionDeadline, voting_deadline: null,
      competition_participants: role ? [{ role }] : [],
    }],
  }));
  await page.route(`${supabaseURL}/rest/v1/categories**`, (route) => route.fulfill({
    json: [{ id: lookId, name: "Look", max_score: 3 }, { id: tasteId, name: "Mood", max_score: 3 }],
  }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_my_submission`, (route) => route.fulfill({ json: [] }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_blind_voting_entries`, (route) => route.fulfill({
    json: [7, 8, 9].map((entry_number) => ({ entry_number, media_keys: [], submission_text: `Entry text ${entry_number}` })),
  }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_my_ballot`, (route) => route.fulfill({ json: [] }));
  await page.route(`${supabaseURL}/rest/v1/rpc/save_ballot`, (route) => failSaves
    ? route.fulfill({ status: 500, json: { message: "Save failed" } })
    : route.fulfill({ status: 204 }));

  // The competition's name heads the page; a missing entry is the next step.
  await page.goto(`/competition/${competitionId}`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Harbour lights");
  const step = page.getByTestId("next-step");
  await expect(step).toContainText("Your entry is still missing.");
  await expect(step.getByRole("link", { name: "Submit your entry" })).toHaveAttribute("href", "#your-entry");
  // The task comes before a long description, right under the title; the
  // description waits behind "Instructions and details".
  const description = page.getByText("Photograph the harbour after dark.").first();
  await expect(description).toBeHidden();
  await expect(step).toBeInViewport();
  await openCompetitionInfo(page);
  expect((await step.boundingBox())!.y).toBeLessThan((await description.boundingBox())!.y);
  // A chosen role is one row in the competition's card, not a card of its own.
  await expect(page.getByRole("heading", { name: "How you take part" })).toHaveCount(1);
  await expect(page.locator("#take-part")).toHaveCount(0);
  await expect(page.getByText("One photo each.")).toBeVisible();
  await expectPhoneLayout(page);

  // Without a role, the step points at choosing one.
  role = null;
  await page.reload();
  await expect(step).toContainText("Choose how you take part to join.");
  await expect(step.getByRole("link", { name: "Take part" })).toHaveAttribute("href", "#take-part");
  await expect(page.locator("#take-part")).toBeVisible();

  // Joining stays open after the submission deadline, so the step still offers it.
  submissionDeadline = new Date(Date.now() - 3_600_000).toISOString();
  await page.reload();
  await expect(step.getByRole("link", { name: "Take part" })).toBeVisible();
  submissionDeadline = null;

  // While voting, the step counts votes; rules stay a tap away.
  status = "voting";
  role = "audience";
  await page.reload();
  await expect(step).toContainText("0 of 3 entries voted.");
  await expect(page.getByText("One photo each.")).toBeHidden();
  await openCompetitionInfo(page);
  await expect(page.getByText("One photo each.")).toBeVisible();
  await step.getByRole("link", { name: "Start voting" }).click();
  await expect(page.getByRole("heading", { name: "Anonymous entries" })).toBeInViewport();

  // Scoring an entry's last category moves on to the next unscored entry.
  const entry = (number: number) => page.locator(`#entry-${number}`);
  await entry(7).getByRole("group", { name: /^Look / }).getByRole("button", { name: "2 of 3 points" }).click();
  await entry(7).getByRole("group", { name: /^Mood / }).getByRole("button", { name: "3 of 3 points" }).click();
  await expect(entry(7).getByText("Voted", { exact: true })).toBeVisible();
  await expect(entry(8).getByRole("heading", { name: "Entry 8" })).toBeInViewport();
  // Focus moves with the view, so keyboard users continue in entry 8.
  await expect(entry(8).getByRole("heading", { name: "Entry 8" })).toBeFocused();
  await expect(page.getByTestId("ballot-progress")).toContainText("1 of 3 entries voted");
  await expect(page.getByTestId("ballot-progress")).toBeInViewport();
  // The progress bar sticks just below the site header, whatever its height.
  const [headerBottom, progressTop] = await page.evaluate(() => [
    document.querySelector(".site-header")!.getBoundingClientRect().bottom,
    document.querySelector("[data-testid=ballot-progress]")!.getBoundingClientRect().top,
  ]);
  expect(progressTop).toBeGreaterThanOrEqual(headerBottom - 1);
  await expect(step).toContainText("1 of 3 entries voted.");
  await expect(step.getByRole("link", { name: "Continue voting" })).toBeAttached();
  await expect(entry(8).getByText("Not voted yet", { exact: true })).toBeVisible();

  // A vote that fails to save stays in view and keeps focus nearby.
  failSaves = true;
  await entry(8).getByRole("group", { name: /^Look / }).getByRole("button", { name: "1 of 3 points" }).click();
  await entry(8).getByRole("group", { name: /^Mood / }).getByRole("button", { name: "1 of 3 points" }).click();
  await expect(page.getByRole("status")).toContainText("Couldn't save your vote for Entry 8");
  await expect(entry(9).getByRole("heading", { name: "Entry 9" })).not.toBeFocused();
  await expect(entry(8).getByRole("heading", { name: "Entry 8" })).toBeInViewport();
});

test("a slow vote save does not pull a voter back after they move on @mobile", async ({ page }) => {
  const competitionId = "33333333-3333-4333-8333-333333333333";
  const lookId = "55555555-5555-4555-8555-555555555555";
  const held: Array<() => void> = [];
  await configure(page, true);
  await page.route(`${supabaseURL}/rest/v1/competitions**`, (route) => route.fulfill({
    json: [{
      id: competitionId, group_id: groupId, name: "Harbour lights", status: "voting",
      submission_deadline: null, voting_deadline: null, competition_participants: [{ role: "audience" }],
    }],
  }));
  await page.route(`${supabaseURL}/rest/v1/categories**`, (route) => route.fulfill({
    json: [{ id: lookId, name: "Look", max_score: 3 }],
  }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_my_submission`, (route) => route.fulfill({ json: [] }));
  // Tall entries, so one can scroll fully out of view.
  await page.route(`${supabaseURL}/rest/v1/rpc/get_blind_voting_entries`, (route) => route.fulfill({
    json: [7, 8, 9, 10].map((entry_number) => ({
      entry_number, media_keys: [], submission_text: `Entry text ${entry_number}\n`.repeat(40),
    })),
  }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_my_ballot`, (route) => route.fulfill({ json: [] }));
  await page.route(`${supabaseURL}/rest/v1/rpc/save_ballot`, (route) => {
    held.push(() => void route.fulfill({ status: 204 }));
  });
  const entry = (number: number) => page.locator(`#entry-${number}`);
  const release = async (number: number) => {
    await expect.poll(() => held.length).toBe(1);
    const saved = page.waitForResponse((response) => response.url().includes("/rpc/save_ballot"));
    held.shift()!();
    await saved;
    await expect(page.getByRole("status")).toContainText(`Vote recorded · Entry ${number}`);
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  };

  await page.goto(`/competition/${competitionId}`);
  await expect(entry(7).getByRole("heading", { name: "Entry 7" })).toBeVisible();

  // Finishing entry 7, then moving on to entry 9 while it saves, stays at entry 9.
  await entry(7).getByRole("button", { name: "2 of 3 points" }).click();
  const target = entry(9).getByRole("button", { name: "1 of 3 points" });
  await target.focus();
  await release(7);
  await expect(target).toBeFocused();
  await expect(entry(8).getByRole("heading", { name: "Entry 8" })).not.toBeFocused();
  await expect(target).toBeInViewport();

  // Scrolling away from a finished entry while it saves also keeps the view.
  await entry(8).getByRole("button", { name: "3 of 3 points" }).click();
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
  await expect(entry(8)).not.toBeInViewport();
  await release(8);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  await expect(entry(10).getByRole("heading", { name: "Entry 10" })).not.toBeFocused();
});

test("admins discard private review data after membership is revoked", async ({ page }) => {
  const competitionId = "66666666-6666-4666-8666-666666666666";
  let accessible = true;
  const realtime = await mockRealtime(page);
  await configure(page, true);
  await page.route(`${supabaseURL}/rest/v1/competitions**`, (route) => route.fulfill({
    json: accessible ? [{
      id: competitionId,
      group_id: groupId,
      name: "Revoked review",
      status: "review_pending",
      submission_deadline: null,
      voting_deadline: null,
    }] : [],
  }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_admin_submissions`, (route) => route.fulfill({
    json: accessible ? [{
      id: "77777777-7777-4777-8777-777777777777",
      creator_id: userId,
      title: "Private admin entry",
      media_keys: [],
    }] : [],
  }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_admin_review_results`, (route) =>
    route.fulfill({ json: [] }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_admin_review_category_results`, (route) =>
    route.fulfill({ json: [] }));

  await page.goto(`/competition/${competitionId}/admin`);
  await expect.poll(() => realtime.hasChannel(`user:${userId}`)).toBe(true);
  await openAdminTab(page, "Entries");
  await expect(page.getByText("Private admin entry")).toBeVisible();
  await openAdminTab(page, "Attendees");
  await expect(page.getByText("Alex Baker", { exact: true })).toBeVisible();
  accessible = false;
  const refetch = page.waitForRequest((request) =>
    request.url().includes("/rest/v1/competitions"));
  realtime.broadcast(`user:${userId}`, "membership_changed");
  await refetch;
  await expect(page.getByText(/Unable to load competition status/)).toBeVisible();
  await expect(page.getByText("Private admin entry")).toHaveCount(0);
  await expect(page.getByText("Alex Baker", { exact: true })).toHaveCount(0);
});

test("empty memberships and failed group creation provide clear feedback", async ({ page }) => {
  await configure(page, true);
  await page.route(`${supabaseURL}/rest/v1/groups**`, (route) => route.fulfill({ json: [] }));
  await page.route(`${supabaseURL}/rest/v1/rpc/create_group`, (route) => route.fulfill({
    status: 400, json: { message: "Group name rejected" },
  }));
  await page.goto("/dashboard");
  await expect(page.getByText("You do not belong to any groups yet. Open an invite link from a group admin, or create a group below.")).toBeVisible();
  await page.getByRole("button", { name: "Create a group" }).click();
  await page.getByRole("textbox", { name: "Group name" }).fill("New group");
  await page.getByRole("button", { name: "Create group", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Group name rejected" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Create group", exact: true })).toBeEnabled();
});

test("missing, inaccessible and invalid group IDs do not expose competitions", async ({ page }) => {
  await configure(page, true);
  const privateRequests: string[] = [];
  page.on("request", (request) => {
    if (/\/rest\/v1\/(competitions|entries|votes)/.test(request.url())) privateRequests.push(request.url());
  });
  for (const id of [secondId, "invalid-id"]) {
    await page.goto(`/group/${id}`);
    await expect(page.getByRole("heading", { name: "Group not found or access denied" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Preview a competition" })).toHaveCount(0);
  }
  expect(privateRequests).toEqual([]);
});

test("group list and detail query errors can be retried", async ({ page }) => {
  await configure(page, true);
  await page.route(`${supabaseURL}/rest/v1/groups**`, (route) => route.fulfill({
    status: 400, json: { message: "Database unavailable" },
  }));
  await page.goto("/dashboard");
  await expect(page.getByRole("alert").filter({ hasText: "Unable to load groups" })).toBeVisible();
  await page.goto(`/group/${groupId}`);
  await expect(page.getByRole("alert").filter({ hasText: "Unable to load group" })).toBeVisible();
  await page.route(`${supabaseURL}/rest/v1/groups**`, (route) => route.fulfill({ json: [{ id: groupId, name: "Recovered group" }] }));
  await page.getByRole("button", { name: "Retry group" }).click();
  await expect(page.getByRole("navigation", { name: "Breadcrumb" })).toHaveCount(0);
});

test("logout reports server failure even when Supabase clears the local session", async ({ page }) => {
  await configure(page, true);
  await page.route(`${supabaseURL}/auth/v1/logout**`, (route) => route.fulfill({
    status: 500, json: { msg: "Logout unavailable" },
  }));
  await page.goto("/dashboard");
  await expect(page.getByRole("link", { name: "Baking club" })).toBeVisible();
  await page.getByRole("button", { name: /^Account/ }).click();
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Unable to complete sign out" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Sign in to OpenJury" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Baking club" })).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem("sb-foundation-auth-token"))).toBeNull();
});

test("logout succeeds and clears browser session and private groups", async ({ page }) => {
  await configure(page, true);
  await page.goto("/dashboard");
  await expect(page.getByRole("link", { name: "Baking club" })).toBeVisible();
  await page.getByRole("button", { name: /^Account/ }).click();
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Sign in to OpenJury" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Baking club" })).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem("sb-foundation-auth-token"))).toBeNull();
});

test("expired sessions remove private views on sign out", async ({ page }) => {
  await configure(page, true);
  await page.goto("/dashboard");
  await expect(page.getByRole("link", { name: "Baking club" })).toBeVisible();
  await page.evaluate(() => {
    const channel = new BroadcastChannel("sb-foundation-auth-token");
    channel.postMessage({ event: "SIGNED_OUT", session: null });
    channel.close();
  });
  await expect(page.getByRole("heading", { name: "Sign in to OpenJury" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Baking club" })).toHaveCount(0);
});

test("auth changes discard in-flight data from the previous user", async ({ page }) => {
  await configure(page, true);
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  let requested!: () => void;
  const started = new Promise<void>((resolve) => { requested = resolve; });
  await page.route(`${supabaseURL}/rest/v1/groups**`, async (route) => {
    if (route.request().headers().authorization?.includes(userId)) {
      requested();
      await pending;
      await route.fulfill({ json: [{ id: groupId, name: "Old user's private group" }] });
    } else await route.fulfill({ json: [] });
  });
  await page.goto("/dashboard");
  await started;
  await expect(page.getByRole("status")).toHaveText("Loading groups…");
  await page.evaluate((nextSession) => {
    localStorage.setItem("sb-foundation-auth-token", JSON.stringify(nextSession));
    const channel = new BroadcastChannel("sb-foundation-auth-token");
    channel.postMessage({ event: "SIGNED_IN", session: nextSession });
    channel.close();
  }, session("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", "other@example.com"));
  await expect(page.getByRole("button", { name: "Account (other@example.com)" })).toBeVisible();
  release();
  await expect(page.getByText("You do not belong to any groups yet. Open an invite link from a group admin, or create a group below.")).toBeVisible();
  await expect(page.getByText("Old user's private group")).toHaveCount(0);
});

for (const votingRole of ["audience", "participant"]) {
test(`${votingRole} voting cards load a private ballot and save score revisions @mobile`, async ({ page }) => {
  const competitionId = "33333333-3333-4333-8333-333333333333";
  const tasteId = "44444444-4444-4444-8444-444444444444";
  const presentationId = "55555555-5555-4555-8555-555555555555";
  let savedBallot: unknown;
  await configure(page, true);
  await page.route(`${supabaseURL}/rest/v1/competitions**`, (route) => route.fulfill({
    json: [{
      id: competitionId,
      name: "Blind bake-off",
      submission_type: "text",
      status: "voting",
      submission_deadline: null,
      voting_deadline: new Date(Date.now() + 60_000).toISOString(),
      allow_participant_voting: votingRole === "participant",
      competition_participants: [{ role: votingRole }],
    }],
  }));
  await page.route(`${supabaseURL}/rest/v1/categories**`, (route) => route.fulfill({
    json: [
      { id: tasteId, name: "Taste", max_score: 5 },
      { id: presentationId, name: "Presentation", max_score: 3 },
    ],
  }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_my_submission`, (route) =>
    route.fulfill({ json: [] }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_blind_voting_entries`, (route) =>
    route.fulfill({ json: [{ entry_number: 7, media_keys: [], submission_text: "Anonymous poem line." }] }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_my_ballot`, (route) =>
    route.fulfill({ json: [
      { entry_number: 7, category_id: tasteId, score: 2 },
      { entry_number: 7, category_id: presentationId, score: 3 },
    ] }));
  await page.route(`${supabaseURL}/rest/v1/rpc/save_ballot`, async (route) => {
    savedBallot = route.request().postDataJSON();
    await route.fulfill({ status: 204 });
  });

  await page.goto(`/competition/${competitionId}`);
  await expect(page.getByRole("heading", { name: "Entry 7" })).toBeVisible();
  await expect(page.getByText("Anonymous poem line.")).toBeVisible();
  if (votingRole === "participant") {
    await openCompetitionInfo(page);
    await expect(page.getByText("Submit your own entry and vote on other entries. You cannot vote on your own entry.")).toBeVisible();
    await expect(page.getByText("Submit your own entry. Participants do not vote.")).toHaveCount(0);
  }
  const taste = page.getByRole("group", { name: "Taste 2 of 5 points" });
  await expect(taste.getByRole("button", { name: "2 of 5 points" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("group", { name: "Presentation 3 of 3 points" })
    .getByRole("button", { name: "3 of 3 points" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByText("Voted", { exact: true })).toBeVisible();
  await expect(page.getByTestId("ballot-progress")).toContainText("1 of 1 entry voted");
  await expect(page.getByTestId("next-step")).toHaveText("You have voted on every entry. You can change scores until voting closes.");
  await expectPhoneLayout(page);
  await taste.getByRole("button", { name: "4 of 5 points" }).click();
  // Revising a recorded vote keeps it counted while the change saves.
  await expect(page.getByTestId("ballot-progress")).toContainText("1 of 1 entry voted");
  await expect(page.getByTestId("next-step")).toHaveText("You have voted on every entry. You can change scores until voting closes.");
  await expect(page.getByRole("status")).toContainText("Vote recorded · Entry 7");
  expect(savedBallot).toEqual({
    p_competition_id: competitionId,
    p_entry_number: 7,
    p_scores: [
      { category_id: tasteId, score: 4 },
      { category_id: presentationId, score: 3 },
    ],
  });
  await page.screenshot({ path: "/tmp/openjury-voting-ballot.png", fullPage: true });
});
}

for (const max of [1, 10, 11, 100]) {
test(`adaptive vote points support a maximum of ${max} and autosave @mobile`, async ({ page }) => {
  const competitionId = "33333333-3333-4333-8333-333333333333";
  const categoryId = "44444444-4444-4444-8444-444444444444";
  const categoryName = "A category with a long name that should remain fully readable";
  const finnish = max === 1 || max === 100;
  const pointLabel = (score: number) => finnish ? `${score} / ${max} pistettä` : `${score} of ${max} points`;
  const saved: Array<{ p_scores: Array<{ category_id: string; score: number }> }> = [];
  let rejectNextSave = max === 11;
  await configure(page, true);
  if (finnish) await page.addInitScript(() => localStorage.setItem("openjury:locale", "fi"));
  await page.route(`${supabaseURL}/rest/v1/competitions**`, (route) => route.fulfill({
    json: [{
      id: competitionId, name: "Adaptive voting", status: "voting",
      voting_deadline: null, competition_participants: [{ role: "audience" }],
    }],
  }));
  await page.route(`${supabaseURL}/rest/v1/categories**`, (route) =>
    route.fulfill({ json: [{ id: categoryId, name: categoryName, max_score: max }] }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_my_submission`, (route) => route.fulfill({ json: [] }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_blind_voting_entries`, (route) =>
    route.fulfill({ json: [{ entry_number: 7, media_keys: [] }] }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_my_ballot`, (route) => route.fulfill({ json: [] }));
  await page.route(`${supabaseURL}/rest/v1/rpc/save_ballot`, async (route) => {
    saved.push(route.request().postDataJSON());
    if (rejectNextSave) {
      rejectNextSave = false;
      return route.fulfill({ status: 500, json: { message: "Save failed" } });
    }
    await route.fulfill({ status: 204 });
  });
  await page.goto(`/competition/${competitionId}`);
  await expect(page.getByText(categoryName, { exact: true })).toBeVisible();
  await expect(page.getByText(finnish ? "Ei vielä äänestetty" : "Not voted yet", { exact: true })).toBeVisible();
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now() + 1000));
  expect(saved).toHaveLength(0);
  await expectPhoneLayout(page);

  if (max <= 10) {
    const group = page.locator("#ballot").getByRole("group");
    await expect(group.getByRole("button")).toHaveCount(max);
    await expect(group.getByRole("button", { pressed: true })).toHaveCount(0);
    await expect(group).toContainText(finnish ? "Ei arvioitu" : "Not scored");
    await group.getByRole("button", { name: pointLabel(max), exact: true }).focus();
    await page.keyboard.press("Enter");
  } else {
    const slider = page.getByRole("slider", { name: categoryName });
    await expect(slider).toHaveAttribute("aria-valuetext", finnish ? "Ei arvioitu" : "Not scored");
    await expect(slider).toHaveValue("0");
    const decrease = page.getByRole("button", { name: finnish
      ? `Vähennä kategorian ${categoryName} pisteitä` : `Decrease points for ${categoryName}` });
    const increase = page.getByRole("button", { name: finnish
      ? `Lisää kategorian ${categoryName} pisteitä` : `Increase points for ${categoryName}` });
    await expect(decrease).toBeDisabled();
    await increase.click();
    await expect(slider).toHaveValue("1");
    await expect(decrease).toBeDisabled();
    await increase.click();
    await expect(slider).toHaveValue("2");
    await decrease.click();
    await expect(slider).toHaveValue("1");
    await slider.focus();
    await page.keyboard.press("End");
    await expect(slider).toHaveValue(String(max));
    await expect(increase).toBeDisabled();
    await expect(slider).toHaveAttribute("aria-valuetext", pointLabel(max));
    const track = await slider.evaluate((element) => getComputedStyle(element).backgroundImage);
    expect(track).toContain("100%");
    await page.keyboard.press("Home");
    await expect(slider).toHaveValue("0");
    await page.clock.fastForward(400);
    expect(saved).toHaveLength(0);
    await page.keyboard.press("End");
  }
  await expect(page.getByText(finnish ? "Ei vielä tallennettu" : "Not saved yet", { exact: true })).toBeVisible();
  await page.clock.fastForward(400);
  if (max === 11) {
    await expect(page.getByRole("status")).toContainText("Select a score to try again.");
    await expect(page.getByText("Voted", { exact: true })).toHaveCount(0);
    await page.getByRole("button", { name: `Decrease points for ${categoryName}` }).click();
    await page.getByRole("slider", { name: categoryName }).focus();
    await page.keyboard.press("End");
    await page.clock.fastForward(400);
  }
  await expect(page.getByText(finnish ? "Äänestänyt" : "Voted", { exact: true })).toBeVisible();
  expect(saved).toEqual(Array.from({ length: max === 11 ? 2 : 1 }, () => ({
    p_competition_id: competitionId, p_entry_number: 7,
    p_scores: [{ category_id: categoryId, score: max }],
  })));
  await expectPhoneLayout(page);
  await page.screenshot({ path: `/tmp/openjury-vote-points-${max}-${finnish ? "fi" : "en"}.png`, fullPage: true });
});
}

test("new ballots start unscored and save only after every category is rated @mobile", async ({ page }) => {
  const competitionId = "33333333-3333-4333-8333-333333333333";
  const tasteId = "44444444-4444-4444-8444-444444444444";
  const presentationId = "55555555-5555-4555-8555-555555555555";
  const savedBallots: unknown[] = [];
  await configure(page, true);
  await page.route(`${supabaseURL}/rest/v1/competitions**`, (route) => route.fulfill({
    json: [{
      id: competitionId,
      group_id: groupId,
      name: "Blind bake-off",
      status: "voting",
      submission_deadline: null,
      voting_deadline: new Date(Date.now() + 60_000).toISOString(),
      allow_participant_voting: false,
      competition_participants: [{ role: "audience" }],
    }],
  }));
  await page.route(`${supabaseURL}/rest/v1/categories**`, (route) => route.fulfill({
    json: [
      { id: tasteId, name: "Taste", max_score: 5 },
      { id: presentationId, name: "Presentation", max_score: 3 },
    ],
  }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_my_submission`, (route) => route.fulfill({ json: [] }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_blind_voting_entries`, (route) =>
    route.fulfill({ json: [{ entry_number: 7, media_keys: [] }] }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_my_ballot`, (route) => route.fulfill({ json: [] }));
  await page.route(`${supabaseURL}/rest/v1/rpc/save_ballot`, async (route) => {
    savedBallots.push(route.request().postDataJSON());
    await route.fulfill({ status: 204 });
  });

  await page.goto(`/competition/${competitionId}`);
  await expect(page.getByRole("heading", { name: "Entry 7" })).toBeVisible();
  const taste = page.getByRole("group", { name: /^Taste / });
  const presentation = page.getByRole("group", { name: /^Presentation / });
  await expect(taste).toContainText("Not scored");
  await expect(presentation).toContainText("Not scored");
  await expect(page.getByRole("button", { pressed: true })).toHaveCount(0);
  await expect(page.getByText("Voted", { exact: true })).toHaveCount(0);

  await taste.getByRole("button", { name: "4 of 5 points" }).click();
  await page.waitForTimeout(500);
  expect(savedBallots).toEqual([]);
  await presentation.getByRole("button", { name: "2 of 3 points" }).click();
  await expect(page.getByRole("status")).toContainText("Vote recorded · Entry 7");
  expect(savedBallots).toEqual([{
    p_competition_id: competitionId,
    p_entry_number: 7,
    p_scores: [
      { category_id: tasteId, score: 4 },
      { category_id: presentationId, score: 2 },
    ],
  }]);
});

test("admins disqualify and publish while group members see only final identities", async ({ page }) => {
  const competitionId = "66666666-6666-4666-8666-666666666666";
  let status = "review_pending";
  let reviewRows: Array<Record<string, unknown>> = [{
    entry_id: "77777777-7777-4777-8777-777777777777",
    creator_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    title: "Reviewed entry",
    is_disqualified: false,
    rank: 1,
    score: 82.5,
    vote_count: 2,
    disqualification_reason: null,
    disqualified_by: null,
    disqualified_at: null,
    disqualification_display: "exclude",
    content_removed: false,
  }];
  let disqualification: Record<string, unknown> | undefined;
  await configure(page, true);
  await page.route(`${supabaseURL}/rest/v1/competitions**`, (route) => route.fulfill({
    json: [{ id: competitionId, name: "Finals", submission_type: "text", status, submission_deadline: null, voting_deadline: null }],
  }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_admin_submissions`, (route) =>
    route.fulfill({ json: [{
      id: reviewRows[0].entry_id,
      creator_id: reviewRows[0].creator_id,
      title: reviewRows[0].title,
      media_keys: [],
      submission_text: "Submitted poem line.",
    }] }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_admin_review_results`, (route) =>
    route.fulfill({ json: reviewRows }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_admin_review_category_results`, (route) =>
    route.fulfill({ json: [] }));
  await page.route(`${supabaseURL}/rest/v1/rpc/disqualify_competition_entry`, async (route) => {
    const nextDisqualification = route.request().postDataJSON() as Record<string, unknown>;
    disqualification = nextDisqualification;
    reviewRows = reviewRows.map((entry) => ({
      ...entry,
      is_disqualified: true,
      rank: null,
      score: null,
      vote_count: 0,
      disqualification_reason: nextDisqualification.p_reason,
      disqualification_display: nextDisqualification.p_disposition,
      disqualified_by: userId,
      disqualified_at: "2026-10-04T11:00:00.000Z",
    }));
    await route.fulfill({ status: 204 });
  });
  await page.route(`${supabaseURL}/rest/v1/rpc/publish_competition_results`, async (route) => {
    status = "results_published";
    await route.fulfill({ status: 204 });
  });
  await page.route(`${supabaseURL}/rest/v1/rpc/get_my_submission`, (route) =>
    route.fulfill({ json: [] }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_published_competition_results`, (route) =>
    route.fulfill({ json: [{
      rank: 1,
      score: 82.5,
      vote_count: 2,
      title: "Reviewed entry",
      creator_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      creator_name: "Alex Baker",
      is_disqualified: false,
      submission_text: "Submitted poem line.",
    }] }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_published_competition_category_results`, (route) =>
    route.fulfill({ json: [] }));

  await page.goto(`/competition/${competitionId}/admin`);
  // Closed voting opens on the rankings; the entries themselves are one tab away.
  await expect(page.getByRole("tab", { name: "Results", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("heading", { name: "Preliminary rankings (admins only)" })).toBeVisible();
  await openAdminTab(page, "Entries");
  await expect(page.getByText("Submitted poem line.")).toBeVisible();
  await openAdminTab(page, "Results");
  for (const name of ["Save publication schedule", "Disqualify", "Publish final results"]) {
    const control = page.getByRole("button", { name, exact: true });
    await expect(control).toHaveAttribute("title", name);
    await expect(control).toHaveText("");
    await expect(control.locator("svg")).toHaveAttribute("aria-hidden", "true");
  }
  await expectPhoneLayout(page);
  await page.getByLabel("Disqualification reason").fill("Rule violation");
  await page.getByRole("button", { name: "Disqualify" }).click();
  await expect(page.getByText("Disqualified (exclude): Rule violation")).toBeVisible();
  await expect(page.getByText(/Admin Alex Baker/)).toBeVisible();
  await expect(page.locator("body")).not.toContainText(userId);
  expect(disqualification).toMatchObject({
    p_competition_id: competitionId,
    p_entry_id: "77777777-7777-4777-8777-777777777777",
    p_reason: "Rule violation",
  });
  await page.getByRole("button", { name: "Publish final results" }).click();
  await expect(page.getByRole("status")).toContainText("Results published");

  await page.goto(`/competition/${competitionId}`);
  await expect(page.getByRole("heading", { name: "Published results" })).toBeVisible();
  await expect(page.getByText("Submitted poem line.")).toBeVisible();
  await expect(page.getByText("Submitted by Alex Baker")).toBeVisible();
  await expect(page.getByText("82.5 points · 2 complete ballots")).toBeVisible();
  await expectPhoneLayout(page);
});

test("competition admins see all attendees, including non-submitters and former members", async ({ page }) => {
  await configure(page, true);
  await page.setViewportSize({ width: 320, height: 568 });
  await page.route(`${supabaseURL}/rest/v1/competitions**`, (route) => route.fulfill({
    json: [{ id: secondId, group_id: groupId, name: "Community bake-off", status: "submission" }],
  }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_admin_submissions`, (route) => route.fulfill({
    json: [{ id: groupId, creator_id: userId, title: "Lemon tart", media_keys: [] }],
  }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_admin_competition_attendees`, (route) => {
    expect(route.request().postDataJSON()).toEqual({ p_competition_id: secondId });
    return route.fulfill({
      json: [
        { user_id: userId, display_name: "Alex Baker", role: "admin", has_submission: true, has_voted: false },
        { user_id: secondId, display_name: "Voter only", role: "member", has_submission: false, has_voted: true },
        { user_id: groupId, display_name: "Not started", role: "member", has_submission: false, has_voted: false },
        { user_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", display_name: "Former entrant", role: "former member", has_submission: true, has_voted: false },
      ],
    });
  });
  await page.route(`${supabaseURL}/rest/v1/rpc/get_admin_competition_participation_progress`, (route) => {
    expect(route.request().postDataJSON()).toEqual({ p_competition_id: secondId });
    return route.fulfill({
      json: [{
        joined_count: 2,
        participant_count: 1,
        submitted_count: 1,
        complete_ballot_count: 2,
        eligible_voter_count: 3,
      }],
    });
  });
  await page.route(`${supabaseURL}/rest/v1/rpc/get_competition_participants`, (route) => route.fulfill({
    json: [
      { user_id: userId, email: "alex@example.com", role: "participant", has_entry: true },
      { user_id: secondId, email: "voter@example.com", role: "audience", has_entry: false },
    ],
  }));
  await page.goto(`/competition/${secondId}/admin`);
  await expect(page.getByRole("heading", { name: "Community bake-off" })).toBeVisible();
  // A running competition opens on its progress.
  const progress = page.getByRole("heading", { name: "Progress", exact: true }).locator("..");
  await expect(progress.locator("dt")).toHaveText(["Joined", "Submitted", "Has voted"]);
  await expect(progress.locator("dd")).toHaveText(["2", "2", "1"]);
  await expect(progress.getByLabel("Submission completion: 1 of 1 participant")).toBeVisible();
  await expect(progress.getByLabel("Complete ballots: 2 of 3 eligible voters")).toBeVisible();
  await expectPhoneLayout(page);
  await openAdminTab(page, "Attendees");
  await expect(page.getByRole("tab", { name: "Attendees (4)" })).toBeVisible();
  const roster = page.getByRole("heading", { name: "Competition attendees" }).locator("..");
  await expect(roster.getByRole("listitem")).toHaveCount(4);
  const person = (group: string, name: string) => roster.getByRole("region", { name: group }).getByRole("listitem").filter({ hasText: name });
  await expect(person("Participants", "Alex Baker").getByRole("img", { name: "Admin" })).toBeVisible();
  await expect(person("Participants", "Alex Baker").getByRole("img", { name: "Submitted" })).toBeVisible();
  await expect(person("Participants", "Former entrant").getByRole("img", { name: "Submitted" })).toBeVisible();
  await expect(person("Audience", "Voter only").getByRole("img", { name: "Has voted" })).toBeVisible();
  await expect(person("Not taking part", "Not started").getByRole("img")).toHaveCount(0);
  // The key names each symbol, and opening a person spells out theirs, without hovering.
  await expect(roster.getByRole("term")).toHaveText(["Submitted", "Has voted", "Admin"]);
  const details = roster.getByText("Member · Audience · Has voted");
  await expect(details).toBeHidden();
  await person("Audience", "Voter only").getByText("Voter only").click();
  await expect(details).toBeVisible();
  await person("Participants", "Former entrant").getByText("Former entrant").click();
  await expect(roster.getByText("Former member · Participant · Submitted")).toBeVisible();
  await expectPhoneLayout(page);
  await openAdminTab(page, "Entries");
  await expect(page.getByText("Submitted by Alex Baker")).toBeVisible();
  await expect(page.locator("body")).not.toContainText(secondId);
  await expect(page.locator("body")).not.toContainText(userId);
  await expect(page.locator("body")).not.toContainText(groupId);
  await expectPhoneLayout(page);
  await page.screenshot({ path: "/tmp/openjury-competition-attendees.png", fullPage: true });
});

test("attendee authorization errors do not expose private admin data", async ({ page }) => {
  await configure(page, true);
  await page.route(`${supabaseURL}/rest/v1/competitions**`, (route) => route.fulfill({
    json: [{ id: secondId, group_id: groupId, name: "Private competition", status: "submission" }],
  }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_admin_submissions`, (route) => route.fulfill({
    json: [{ id: groupId, creator_id: userId, title: "Private entry", media_keys: [] }],
  }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_admin_competition_attendees`, (route) => route.fulfill({
    status: 403, json: { message: "Competition administrator access required" },
  }));
  await page.goto(`/competition/${secondId}/admin`);
  await expect(page.getByRole("alert").filter({ hasText: "Unable to load competition attendees" })).toBeVisible();
  await expect(page.getByText("Private entry", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Competition attendees" })).toHaveCount(0);
});

test("admins remind members who have not voted, once a day @mobile", async ({ page }) => {
  await configure(page, true);
  await page.addInitScript(() => localStorage.setItem("openjury:locale", "fi"));
  let sent = false;
  let body: unknown;
  await page.route(`${supabaseURL}/rest/v1/competitions**`, (route) => route.fulfill({
    json: [{ id: secondId, group_id: groupId, name: "Autumn bake-off", status: "voting" }],
  }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_admin_submissions`, (route) => route.fulfill({ json: [] }));
  await page.route("**/api/competitions/*/remind", (route) => {
    if (route.request().method() === "POST") {
      sent = true;
      body = route.request().postDataJSON();
      return route.fulfill({ json: { queued: true, notificationsSent: false } });
    }
    return route.fulfill({ json: { phase: "voting", push_count: 5, email_count: 3, unreachable_count: 1,
      next_allowed_at: sent ? new Date(Date.now() + 86_400_000).toISOString() : null, pending: sent } });
  });
  let question = "";
  page.on("dialog", (dialog) => { question = dialog.message(); void dialog.accept(); });
  await page.goto(`/competition/${secondId}/admin`);
  const reminder = page.getByRole("region", { name: "Muistutus" });
  await expect(reminder.getByText("Push: 5 · Sähköposti: 3 · Ei tavoitettavissa: 1")).toBeVisible();
  const button = reminder.getByRole("button", { name: "Lähetä muistutus" });
  await button.click();
  await expect(reminder.getByRole("status")).toContainText("Muistutus on jonossa.");
  await expect(reminder.getByText(/Yksi muistutus vuorokaudessa/)).toBeVisible();
  await expect(button).toBeDisabled();
  await expect(reminder.getByRole("button", { name: "Lähetä odottavat muistutukset" })).toBeEnabled();
  expect(question).toContain("sähköposti: 3");
  expect(body).toEqual({ phase: "voting" });
  await expectPhoneLayout(page);
  await page.screenshot({ path: "/tmp/openjury-competition-reminder.png", fullPage: true });
});

test("group lobby shows competition status and offers admins a manage button", async ({ page }) => {
  const competitionId = "33333333-3333-4333-8333-333333333333";
  await configure(page, true);
  await page.route(`${supabaseURL}/rest/v1/competitions**`, (route) => route.fulfill({
    json: [{
      id: competitionId,
      name: "Autumn bake-off",
      event_type: "remote",
      status: "submission",
      submission_deadline: null,
      voting_deadline: null,
    }],
  }));

  await page.goto(`/group/${groupId}`);
  await expect(page.getByRole("navigation", { name: "Breadcrumb" })).toHaveCount(0);
  await expect(page.getByText("Open for entries")).toBeVisible();
  await expect(page.getByRole("link", { name: "Manage Autumn bake-off" }))
    .toHaveAttribute("href", `/competition/${competitionId}/admin`);
  await expectPhoneLayout(page);

  await page.route(`${supabaseURL}/rest/v1/group_members**`, (route) => route.fulfill({
    json: [{ role: "member" }],
  }));
  await page.reload();
  await expect(page.getByText("Open for entries")).toBeVisible();
  await expect(page.getByRole("link", { name: "Manage Autumn bake-off" })).toHaveCount(0);
});

test("competition pages lead back to their group and admins to management", async ({ page }) => {
  const competitionId = "33333333-3333-4333-8333-333333333333";
  await configure(page, true);
  await page.route(`${supabaseURL}/rest/v1/competitions**`, (route) => route.fulfill({
    json: [{
      id: competitionId,
      group_id: groupId,
      name: "Autumn bake-off",
      status: "draft",
      submission_deadline: null,
      voting_deadline: null,
      groups: { name: "Baking club" },
    }],
  }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_my_submission`, (route) =>
    route.fulfill({ json: [] }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_admin_submissions`, (route) =>
    route.fulfill({ json: [] }));

  await page.goto(`/competition/${competitionId}`);
  const breadcrumb = page.getByRole("navigation", { name: "Breadcrumb" });
  await expect(breadcrumb.getByRole("link", { name: "Baking club" })).toHaveAttribute("href", `/group/${groupId}`);
  await expect(breadcrumb.getByText("Autumn bake-off")).toHaveAttribute("aria-current", "page");
  // Management reads as a labelled dashboard button, not a lone pencil, and fits beside the title on a small phone.
  const manage = page.getByRole("link", { name: "Manage competition" });
  await expect(manage).toHaveText("Manage");
  await expect(manage.locator("svg path")).not.toHaveAttribute("d", /^M16\.9 3\.6/);
  await page.setViewportSize({ width: 320, height: 640 });
  await expect(manage).toBeInViewport();
  await expectPhoneLayout(page);
  await manage.click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Competition admin");
  await expect(page.getByRole("navigation", { name: "Breadcrumb" }).getByRole("link", { name: "Autumn bake-off" }))
    .toHaveAttribute("href", `/competition/${competitionId}`);

  await page.route(`${supabaseURL}/rest/v1/group_members**`, (route) => route.fulfill({
    json: [{ role: "member" }],
  }));
  await page.goto(`/competition/${competitionId}`);
  await expect(page.getByText("Status: Draft")).toBeVisible();
  await expect(page.getByRole("link", { name: "Manage competition" })).toHaveCount(0);
});

test("competition admin tabs follow the ARIA tabs pattern and keep the tab in the URL @mobile", async ({ page }) => {
  const competitionId = "33333333-3333-4333-8333-333333333333";
  let status = "submission";
  await configure(page, true);
  await page.setViewportSize({ width: 320, height: 640 });
  await page.route(`${supabaseURL}/rest/v1/competitions**`, (route) => route.fulfill({
    json: [{ id: competitionId, group_id: groupId, name: "Autumn bake-off", status, submission_deadline: null, voting_deadline: null }],
  }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_admin_submissions`, (route) =>
    route.fulfill({ json: [{ id: secondId, creator_id: userId, title: "Lemon tart", media_keys: [] }] }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_admin_review_results`, (route) => route.fulfill({ json: [] }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_admin_review_category_results`, (route) => route.fulfill({ json: [] }));

  await page.goto(`/competition/${competitionId}/admin`);
  const tablist = page.getByRole("tablist", { name: "Competition admin sections" });
  const tabs = tablist.getByRole("tab");
  // Results wait until voting starts; counts come with the lists.
  await expect(tabs).toHaveText(["Overview", "Attendees (1)", "Entries (1)", "Settings"]);
  const overview = tablist.getByRole("tab", { name: "Overview" });
  const attendees = tablist.getByRole("tab", { name: "Attendees (1)" });
  const settings = tablist.getByRole("tab", { name: "Settings" });
  // A running competition opens on its progress, with the next phase change above the tabs.
  await expect(overview).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("button", { name: "Close submissions and start voting" })).toBeVisible();
  expect(await tabs.evaluateAll((elements) => elements.map((element) => element.getAttribute("tabindex")))).toEqual(["0", "-1", "-1", "-1"]);
  for (const tab of await tabs.all()) {
    const panelId = await tab.getAttribute("aria-controls");
    const panel = page.locator(`[id="${panelId}"]`);
    await expect(panel).toHaveAttribute("role", "tabpanel");
    await expect(panel).toHaveAttribute("aria-labelledby", (await tab.getAttribute("id"))!);
  }
  await expect(page.getByRole("tabpanel")).toHaveCount(1);
  await expect(page.getByRole("tabpanel")).toContainText("Progress");
  await expectPhoneLayout(page);

  const historyLength = await page.evaluate(() => history.length);
  await overview.focus();
  await page.keyboard.press("ArrowRight");
  await expect(attendees).toBeFocused();
  await expect(attendees).toHaveAttribute("aria-selected", "true");
  await expect(attendees).toHaveAttribute("tabindex", "0");
  await expect(overview).toHaveAttribute("tabindex", "-1");
  await expect(page.getByRole("tabpanel")).toContainText("Alex Baker");
  await page.keyboard.press("End");
  await expect(settings).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(overview).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(settings).toBeFocused();
  await page.keyboard.press("Home");
  await expect(overview).toBeFocused();
  await expect(overview).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("tabpanel")).toBeFocused();

  // The tab is in the URL, replacing the history entry; an unsaved edit survives a tab switch.
  await settings.click();
  await expect(page).toHaveURL(new RegExp(`/competition/${competitionId}/admin\\?tab=settings$`));
  expect(await page.evaluate(() => history.length)).toBe(historyLength);
  await page.getByRole("button", { name: "Edit competition details" }).click();
  await page.getByLabel("Competition name").fill("Unsaved name");
  await overview.click();
  await expect(page.getByLabel("Competition name")).toBeHidden();
  await settings.click();
  await expect(page.getByLabel("Competition name")).toHaveValue("Unsaved name");
  await expectPhoneLayout(page);
  await page.reload();
  await expect(tablist.getByRole("tab", { name: "Settings" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("button", { name: "Edit competition details" })).toBeVisible();

  // The URL alone selects the tab, also for same-page navigation after a click:
  // a pushed ?tab=, Back to the earlier one, and no ?tab= at all (the status default).
  await openAdminTab(page, "Attendees");
  await page.evaluate(() => window.history.pushState(null, "", "?tab=entries"));
  await expect(tablist.getByRole("tab", { name: /^Entries/ })).toHaveAttribute("aria-selected", "true");
  await page.goBack();
  await expect(tablist.getByRole("tab", { name: /^Attendees/ })).toHaveAttribute("aria-selected", "true");
  await page.evaluate(() => window.history.pushState(null, "", window.location.pathname));
  await expect(overview).toHaveAttribute("aria-selected", "true");

  // During voting the Results tab appears; once voting closes it is where the page opens.
  status = "voting";
  await page.goto(`/competition/${competitionId}/admin`);
  await expect(tabs).toHaveText(["Overview", "Attendees (1)", "Entries (1)", "Results", "Settings"]);
  await expect(overview).toHaveAttribute("aria-selected", "true");
  await openAdminTab(page, "Results");
  await expect(page.getByText("Preliminary rankings appear here once voting closes.")).toBeVisible();
  await expectPhoneLayout(page);
  status = "review_pending";
  await page.goto(`/competition/${competitionId}/admin`);
  await expect(tablist.getByRole("tab", { name: "Results" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("button", { name: "Publish final results" })).toBeVisible();
  // A tab that does not exist for the status falls back to the default.
  status = "submission";
  await page.goto(`/competition/${competitionId}/admin?tab=results`);
  await expect(overview).toHaveAttribute("aria-selected", "true");
  await page.goto(`/competition/${competitionId}/admin?tab=entries`);
  await expect(tablist.getByRole("tab", { name: "Entries (1)" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByText("Lemon tart")).toBeVisible();
});

test("the competition admin header is icon-first and fits a 320 px phone @mobile", async ({ page }) => {
  const competitionId = "33333333-3333-4333-8333-333333333333";
  let status = "submission";
  await configure(page, true);
  await page.setViewportSize({ width: 320, height: 640 });
  await page.route(`${supabaseURL}/rest/v1/competitions**`, (route) => route.fulfill({
    json: [{ id: competitionId, group_id: groupId, name: "Autumn bake-off", status, submission_deadline: null, voting_deadline: null }],
  }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_admin_submissions`, (route) =>
    route.fulfill({ json: [{ id: secondId, creator_id: userId, title: "Lemon tart", media_keys: [] }] }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_admin_review_results`, (route) => route.fulfill({ json: [] }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_admin_review_category_results`, (route) => route.fulfill({ json: [] }));

  for (const [phase, names, action, label, hint] of [
    ["submission", ["Overview", "Attendees (1)", "Entries (1)", "Settings"], "Close submissions and start voting", "Start voting",
      "Entries are numbered for blind voting and can no longer be changed."],
    ["voting", ["Overview", "Attendees (1)", "Entries (1)", "Results", "Settings"], "Close voting", "Close voting",
      "Ballots can no longer be changed, and you can review results before publishing them."],
  ] as const) {
    status = phase;
    await page.goto(`/competition/${competitionId}/admin`);
    const tabs = page.getByRole("tablist", { name: "Competition admin sections" }).getByRole("tab");
    await expect(tabs).toHaveCount(names.length);
    // Icon-only tabs keep their label and count as their name and tooltip.
    for (const [index, name] of names.entries()) {
      await expect(tabs.nth(index)).toHaveAccessibleName(name);
      await expect(tabs.nth(index)).toHaveAttribute("title", name);
    }
    const boxes = await tabs.evaluateAll((elements) => elements.map((element) => {
      const box = element.getBoundingClientRect();
      const label = element.querySelector(".tab-label")!.getBoundingClientRect();
      return { top: box.top, height: box.height, labelWidth: label.width };
    }));
    // Every tab shares one row, at least 44 px tall, with its label visually hidden.
    expect(new Set(boxes.map((box) => box.top)).size).toBe(1);
    for (const box of boxes) {
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.labelWidth).toBeLessThanOrEqual(1);
    }
    await expect(page.getByText(`Status: ${phase === "voting" ? "Voting" : "Open for entries"}`)).toBeVisible();
    // The next phase is one short button on a single line; the whole action is its name.
    const next = page.getByRole("button", { name: action, exact: true });
    await expect(next).toHaveText(label);
    await expect(next).toHaveAccessibleDescription(hint);
    await expect(next).toHaveAttribute("title", `${action}. ${hint}`);
    const height = await next.evaluate((element) => element.getBoundingClientRect().height);
    expect(height).toBeLessThan(56);
    await expectPhoneLayout(page);
  }

  // From 768 px the labels show beside the icons, and the counts stay a badge.
  await page.setViewportSize({ width: 1024, height: 800 });
  const attendees = page.getByRole("tab", { name: "Attendees (1)" });
  await expect(attendees.locator(".tab-label")).toBeVisible();
  await expect(attendees.locator(".tab-label")).toHaveCSS("clip-path", "none");
  await expect(attendees.locator(".tab-icon")).toHaveAttribute("data-count", "1");
  expect(await attendees.locator(".tab-count").evaluate((element) => element.getBoundingClientRect().width)).toBeLessThanOrEqual(1);
});

test("admins move a competition through its lifecycle after confirming", async ({ page }) => {
  const competitionId = "33333333-3333-4333-8333-333333333333";
  let status = "draft";
  const transitions: Array<Record<string, unknown>> = [];
  const notificationRequests: string[] = [];
  await configure(page, true);
  await page.route(`**/api/competitions/${competitionId}/start`, (route) => {
    notificationRequests.push(route.request().url());
    return route.fulfill({ json: { started: true, notificationsSent: true } });
  });
  await page.route(`${supabaseURL}/rest/v1/competitions**`, (route) => route.fulfill({
    json: [{
      id: competitionId,
      group_id: groupId,
      name: "Autumn bake-off",
      status,
      submission_deadline: null,
      voting_deadline: null,
      groups: { name: "Baking club" },
    }],
  }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_admin_submissions`, (route) =>
    route.fulfill({ json: [] }));
  await page.route(`${supabaseURL}/rest/v1/rpc/transition_competition`, (route) => {
    const body = route.request().postDataJSON() as Record<string, unknown>;
    transitions.push(body);
    status = String(body.p_target_status);
    return route.fulfill({ json: status });
  });

  await page.goto(`/competition/${competitionId}/admin`);
  await expect(page.getByText("Status: Draft")).toBeVisible();
  await expect(page.getByRole("link", { name: "Edit full draft competition" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Edit draft" }))
    .toHaveAttribute("href", `/group/${groupId}?editCompetition=${competitionId}#competitions`);
  await expect(page.getByRole("checkbox", { name: "Email existing group members when submissions open" })).not.toBeChecked();
  await expectPhoneLayout(page);

  page.once("dialog", (dialog) => void dialog.dismiss());
  await page.getByRole("button", { name: "Open submissions" }).click();
  expect(transitions).toEqual([]);

  page.once("dialog", (dialog) => void dialog.accept());
  await page.getByRole("button", { name: "Open submissions" }).click();
  await expect(page.getByText("Status: Open for entries")).toBeVisible();
  expect(notificationRequests).toEqual([]);
  await expect(page.getByRole("checkbox", { name: "Email existing group members when submissions open" })).toHaveCount(0);

  page.once("dialog", (dialog) => void dialog.accept());
  await page.getByRole("button", { name: "Close submissions and start voting" }).click();
  await expect(page.getByText("Status: Voting")).toBeVisible();

  page.once("dialog", (dialog) => void dialog.accept());
  await page.getByRole("button", { name: "Close voting" }).click();
  await expect.poll(() => transitions.length).toBe(3);
  expect(transitions).toEqual([
    { p_competition_id: competitionId, p_target_status: "submission" },
    { p_competition_id: competitionId, p_target_status: "voting" },
    { p_competition_id: competitionId, p_target_status: "review_pending" },
  ]);
});

test("admins opt in to start emails and retry partial delivery without restarting", async ({ page }) => {
  const competitionId = "33333333-3333-4333-8333-333333333333";
  let status = "draft";
  let notificationRequests = 0;
  const transitions: unknown[] = [];
  await configure(page, true);
  await page.route(`${supabaseURL}/rest/v1/competitions**`, (route) => route.fulfill({
    json: [{ id: competitionId, group_id: groupId, name: "Autumn bake-off", status, submission_deadline: null, voting_deadline: null }],
  }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_admin_submissions`, (route) =>
    route.fulfill({ json: [] }));
  await page.route(`${supabaseURL}/rest/v1/rpc/transition_competition`, (route) => {
    transitions.push(route.request().postDataJSON());
    return route.fulfill({ json: "submission" });
  });
  await page.route(`${supabaseURL}/rest/v1/rpc/get_my_pending_competition_start_emails`, (route) =>
    route.fulfill({ json: status === "submission" && notificationRequests === 1 }));
  await page.route(`**/api/competitions/${competitionId}/start`, (route) => {
    expect(route.request().method()).toBe("POST");
    expect(route.request().headers().authorization).toBe(["Bearer", session().access_token].join(" "));
    notificationRequests++;
    status = "submission";
    return route.fulfill({ json: { started: true, notificationsSent: notificationRequests > 1 } });
  });

  await page.goto(`/competition/${competitionId}/admin`);
  await page.getByRole("checkbox", { name: "Email existing group members when submissions open" }).check();
  page.once("dialog", (dialog) => void dialog.dismiss());
  await page.getByRole("button", { name: "Open submissions" }).click();
  expect(notificationRequests).toBe(0);
  page.once("dialog", (dialog) => void dialog.accept());
  await page.getByRole("button", { name: "Open submissions" }).click();
  await expect(page.getByText("Status: Open for entries")).toBeVisible();
  await expect(page.getByRole("status")).toContainText("some emails could not be sent");
  await page.reload();
  await expect(page.getByRole("button", { name: "Retry notifications" })).toBeVisible();
  await page.getByRole("button", { name: "Retry notifications" }).click();
  await expect(page.getByRole("status")).toContainText("Notification emails sent.");
  await expect(page.getByRole("button", { name: "Retry notifications" })).toHaveCount(0);
  expect(notificationRequests).toBe(2);
  expect(transitions).toEqual([]);
});

test("lost start responses restore pending notifications from the database", async ({ page }) => {
  const competitionId = "33333333-3333-4333-8333-333333333333";
  let status = "draft";
  let pending = false;
  await configure(page, true);
  await page.route(`${supabaseURL}/rest/v1/competitions**`, (route) => route.fulfill({
    json: [{ id: competitionId, group_id: groupId, name: "Autumn bake-off", status, submission_deadline: null, voting_deadline: null }],
  }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_admin_submissions`, (route) =>
    route.fulfill({ json: [] }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_my_pending_competition_start_emails`, (route) =>
    route.fulfill({ json: pending }));
  await page.route(`**/api/competitions/${competitionId}/start`, (route) => {
    if (status === "draft") {
      status = "submission";
      pending = true;
      return route.abort("failed");
    }
    pending = false;
    return route.fulfill({ json: { started: true, notificationsSent: true } });
  });

  await page.goto(`/competition/${competitionId}/admin`);
  await page.getByRole("checkbox", { name: "Email existing group members when submissions open" }).check();
  page.once("dialog", (dialog) => void dialog.accept());
  await page.getByRole("button", { name: "Open submissions" }).click();
  await expect(page.getByText("Status: Open for entries")).toBeVisible();
  await page.getByRole("button", { name: "Retry notifications" }).click();
  await expect(page.getByRole("status")).toContainText("Notification emails sent.");
  await expect(page.getByRole("button", { name: "Retry notifications" })).toHaveCount(0);
});

test("email configuration errors leave the competition draft and notification choice intact", async ({ page }) => {
  const competitionId = "33333333-3333-4333-8333-333333333333";
  await configure(page, true);
  await page.route(`${supabaseURL}/rest/v1/competitions**`, (route) => route.fulfill({
    json: [{ id: competitionId, group_id: groupId, name: "Autumn bake-off", status: "draft", submission_deadline: null, voting_deadline: null }],
  }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_admin_submissions`, (route) =>
    route.fulfill({ json: [] }));
  await page.route(`**/api/competitions/${competitionId}/start`, (route) =>
    route.fulfill({ status: 503, json: { error: "Competition email is not configured." } }));

  await page.goto(`/competition/${competitionId}/admin`);
  const notify = page.getByRole("checkbox", { name: "Email existing group members when submissions open" });
  await notify.check();
  page.once("dialog", (dialog) => void dialog.accept());
  await page.getByRole("button", { name: "Open submissions" }).click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText("Competition email is not configured.");
  await expect(page.getByText("Status: Draft")).toBeVisible();
  await expect(notify).toBeChecked();
});

test("rejected lifecycle changes are reported and keep the current status", async ({ page }) => {
  const competitionId = "33333333-3333-4333-8333-333333333333";
  await configure(page, true);
  await page.route(`${supabaseURL}/rest/v1/competitions**`, (route) => route.fulfill({
    json: [{ id: competitionId, group_id: groupId, name: "Autumn bake-off", status: "draft", submission_deadline: null, voting_deadline: null }],
  }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_admin_submissions`, (route) =>
    route.fulfill({ json: [] }));
  await page.route(`${supabaseURL}/rest/v1/rpc/transition_competition`, (route) =>
    route.fulfill({ status: 400, json: { code: "55000", message: "Invalid competition status transition" } }));

  await page.goto(`/competition/${competitionId}/admin`);
  page.once("dialog", (dialog) => void dialog.accept());
  await page.getByRole("button", { name: "Open submissions" }).click();
  await expect(page.getByText("Unable to open submissions: Invalid competition status transition")).toBeVisible();
  await expect(page.getByText("Status: Draft")).toBeVisible();
});

test("members choose to take part as participant or audience before submitting", async ({ page }) => {
  const competitionId = "33333333-3333-4333-8333-333333333333";
  let role: string | null = null;
  const joins: Array<Record<string, unknown>> = [];
  await configure(page, true);
  await page.route(`${supabaseURL}/rest/v1/competitions**`, (route) => route.fulfill({
    json: [{
      id: competitionId, group_id: groupId, name: "Autumn bake-off", status: "submission",
      submission_deadline: null, voting_deadline: null,
      competition_participants: role ? [{ role }] : [],
    }],
  }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_my_submission`, (route) => route.fulfill({ json: [] }));
  await page.route(`${supabaseURL}/rest/v1/rpc/join_competition`, (route) => {
    const body = route.request().postDataJSON() as Record<string, unknown>;
    joins.push(body);
    role = String(body.p_role);
    return route.fulfill({ status: 204 });
  });

  await page.goto(`/competition/${competitionId}`);
  await expect(page.getByRole("heading", { name: "Take part" })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Entry title" })).toHaveCount(0);
  await expectPhoneLayout(page);
  await page.getByRole("button", { name: "Join as participant" }).click();
  await expect(page.getByRole("textbox", { name: "Entry title" })).toBeVisible();
  await expect(page.getByText(/taking part as a participant/)).toBeVisible();

  await page.getByRole("button", { name: "Switch to audience" }).click();
  await expect(page.getByText(/taking part as audience/)).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Entry title" })).toHaveCount(0);
  expect(joins).toEqual([
    { p_competition_id: competitionId, p_role: "participant" },
    { p_competition_id: competitionId, p_role: "audience" },
  ]);
});

test("participants cannot load the ballot when disabled, and newcomers may only join the audience during voting", async ({ page }) => {
  const competitionId = "33333333-3333-4333-8333-333333333333";
  let role: string | null = "participant";
  let ballotRequested = false;
  await configure(page, true);
  await page.route(`${supabaseURL}/rest/v1/competitions**`, (route) => route.fulfill({
    json: [{
      id: competitionId, group_id: groupId, name: "Autumn bake-off", status: "voting",
      submission_deadline: null, voting_deadline: null,
      allow_participant_voting: false,
      competition_participants: role ? [{ role }] : [],
    }],
  }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_my_submission`, (route) => route.fulfill({ json: [] }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_blind_voting_entries`, (route) => {
    ballotRequested = true;
    return route.fulfill({ json: [] });
  });

  await page.goto(`/competition/${competitionId}`);
  await expect(page.getByRole("heading", { name: "Voting in progress" })).toBeVisible();
  // The fixed role is explained in text; no dead switch button is shown.
  await openCompetitionInfo(page);
  await expect(page.getByText("Roles are fixed once voting starts.")).toBeVisible();
  await expect(page.getByRole("button", { name: /Switch (role|to)/ })).toHaveCount(0);
  expect(ballotRequested).toBe(false);

  role = null;
  await page.reload();
  await expect(page.getByRole("button", { name: "Join as audience" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Join as participant" })).toHaveCount(0);
});

test("group admins manage members, email invites, and invite links", async ({ page }) => {
  const calls: Array<{ name: string; body: Record<string, unknown> }> = [];
  const otherId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  let links: Array<Record<string, unknown>> = [];
  await configure(page, true);
  await page.route(`**/api/groups/${groupId}/invite`, (route) => {
    expect(route.request().headers().authorization).toBe(["Bearer", session().access_token].join(" "));
    calls.push({ name: "send_invitation", body: route.request().postDataJSON() });
    return route.fulfill({ json: { invited: true, emailSent: true } });
  });
  await page.route(`${supabaseURL}/rest/v1/rpc/**`, (route) => {
    const name = new URL(route.request().url()).pathname.split("/").at(-1)!;
    const body = (route.request().postDataJSON() || {}) as Record<string, unknown>;
    if (name === "get_group_members") return route.fulfill({ json: [
      { user_id: userId, email: "member@example.com", role: "admin" },
      { user_id: otherId, email: "friend@example.com", role: "member" },
    ] });
    if (name === "get_group_email_invites") return route.fulfill({ json: [{ email: "pending@example.com", created_at: "2026-10-04T10:00:00Z" }] });
    if (name === "get_group_invite_links") return route.fulfill({ json: links });
    if (name === "get_group_join_requests") return route.fulfill({ json: [] });
    calls.push({ name, body });
    if (name === "create_group_invite") {
      links = [{ id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", token: "a".repeat(64), created_at: "2026-10-04T10:00:00Z" }];
      return route.fulfill({ json: "a".repeat(64) });
    }
    return route.fulfill({ status: 204 });
  });

  await page.goto(`/group/${groupId}?tab=members`);
  await expect(page.getByRole("heading", { name: "Members" })).toBeVisible();
  await expect(page.getByText("member@example.com (you)")).toBeVisible();
  // The only admin can neither step down nor be removed, so neither button is offered.
  await expect(page.getByRole("button", { name: "Remove group admin role from member@example.com" })).toHaveCount(0);
  await page.getByRole("button", { name: "Make friend@example.com a group admin" }).click();
  await expect.poll(() => calls.at(-1)).toEqual({
    name: "set_group_member_role", body: { p_group_id: groupId, p_user_id: otherId, p_role: "admin" },
  });

  await expect(page.getByRole("textbox", { name: "Email address" })).toBeHidden();
  await page.getByText("Invite people").click();
  await page.getByRole("textbox", { name: "Email address" }).fill("new@example.com");
  await page.getByRole("button", { name: "Invite", exact: true }).click();
  await expect.poll(() => calls.at(-1)).toEqual({
    name: "send_invitation", body: { email: "new@example.com" },
  });
  await expect(page.getByRole("textbox", { name: "Email address" })).toHaveValue("");
  await expect(page.getByRole("status")).toContainText("Invitation email sent to new@example.com.");
  await expect(page.getByText("pending@example.com · waiting to sign in")).toBeVisible();
  await page.getByRole("button", { name: "Resend invite to pending@example.com" }).click();
  await expect.poll(() => calls.at(-1)).toEqual({
    name: "send_invitation", body: { email: "pending@example.com" },
  });
  await expect(page.getByRole("status")).toContainText("Invitation email sent to pending@example.com.");

  await page.getByRole("button", { name: "Create invite link" }).click();
  await expect(page.getByRole("textbox", { name: "Invite link" })).toHaveValue(new RegExp(`/invite/${"a".repeat(64)}$`));
  await page.getByText("Show QR code", { exact: true }).click();
  await expect(page.getByRole("img", { name: "QR code for invite link" })).toBeVisible();
  await expectPhoneLayout(page);
});

test("email delivery errors stay visible and preserve the address for retry", async ({ page }) => {
  await configure(page, true);
  await page.route(`${supabaseURL}/rest/v1/rpc/get_group_members`, (route) => route.fulfill({
    json: [{ user_id: userId, email: "member@example.com", role: "admin" }],
  }));
  for (const rpc of ["get_group_email_invites", "get_group_invite_links"]) {
    await page.route(`${supabaseURL}/rest/v1/rpc/${rpc}`, (route) => route.fulfill({ json: [] }));
  }
  let responseMode: "delivery-failure" | "success" | "already-member" = "delivery-failure";
  await page.route(`**/api/groups/${groupId}/invite`, (route) => route.fulfill({
    status: responseMode === "delivery-failure" ? 502 : responseMode === "already-member" ? 409 : 200,
    json: responseMode === "delivery-failure" ? { invited: true, error: "Invitation saved, but email delivery failed. Please retry." }
      : responseMode === "already-member" ? { error: "This person is already a member of this group." }
        : { invited: true, emailSent: true },
  }));
  await page.goto(`/group/${groupId}?tab=members`);
  await page.getByText("Invite people").click();
  const address = page.getByRole("textbox", { name: "Email address" });
  await address.fill("retry@example.com");
  await page.getByRole("button", { name: "Invite", exact: true }).click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText("Invitation saved, but email delivery failed. Please retry.");
  await expect(address).toHaveValue("retry@example.com");
  responseMode = "success";
  await page.getByRole("button", { name: "Invite", exact: true }).click();
  await expect(address).toHaveValue("");
  await expect(page.getByRole("main").getByRole("alert")).toHaveCount(0);
  await expect(page.getByRole("main").getByRole("status")).toContainText("Invitation email sent to retry@example.com.");

  responseMode = "already-member";
  await address.fill("member@example.com");
  await page.getByRole("button", { name: "Invite", exact: true }).click();
  // Shown inside the invite form, not below the invite links.
  await expect(page.locator("form").filter({ has: address }).getByRole("alert"))
    .toContainText("This person is already a member of this group.");
  await expect(address).toHaveValue("member@example.com");
});

for (const locale of ["en", "fi"] as const) {
  test(`invite QR codes encode each full joining URL and disappear on revocation (${locale}) @mobile`, async ({ page }) => {
    const labels = locale === "fi"
      ? { invite: "Kutsu jäseniä", link: "Kutsulinkki", show: "Näytä QR-koodi", qr: "Kutsulinkin QR-koodi", revoke: "Peru linkki" }
      : { invite: "Invite people", link: "Invite link", show: "Show QR code", qr: "QR code for invite link", revoke: "Revoke link" };
    let links = [
      { id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", token: "a".repeat(64) },
      { id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", token: "b".repeat(64) },
    ];
    await configure(page, true);
    await page.addInitScript((value) => localStorage.setItem("openjury:locale", value), locale);
    await page.route(`${supabaseURL}/rest/v1/rpc/**`, (route) => {
      const name = new URL(route.request().url()).pathname.split("/").at(-1);
      if (name === "get_group_members") return route.fulfill({ json: [{ user_id: userId, email: "member@example.com", role: "admin" }] });
      if (name === "get_group_email_invites") return route.fulfill({ json: [] });
      if (name === "get_group_invite_links") return route.fulfill({ json: links });
      if (name === "revoke_group_invite") {
        const { p_invite_id } = route.request().postDataJSON();
        links = links.filter((link) => link.id !== p_invite_id);
        return route.fulfill({ status: 204 });
      }
      return route.fulfill({ json: [] });
    });

    await page.goto(`/group/${groupId}?tab=members`);
    await page.getByText(labels.invite, { exact: true }).click();
    const codes = page.getByRole("img", { name: labels.qr });
    await expect(codes).toHaveCount(0);
    for (let index = 0; index < links.length; index++) {
      await page.getByText(labels.show, { exact: true }).nth(index).click();
      const url = new URL(`/invite/${links[index].token}`, page.url()).href;
      await expect(page.getByRole("textbox", { name: labels.link, exact: true }).nth(index)).toHaveValue(url);
      const expected = renderToStaticMarkup(createElement(QRCodeSVG, { value: url, size: 256, level: "M", marginSize: 4 }));
      const code = codes.nth(index);
      await expect(code).toBeVisible();
      expect(await code.locator("path").evaluateAll((paths) => paths.map((path) => path.getAttribute("d"))))
        .toEqual(Array.from(expected.matchAll(/ d="([^"]+)"/g), (match) => match[1]));
    }
    await expectPhoneLayout(page);
    await page.getByText(labels.show, { exact: true }).first().click();
    await expect(codes).toHaveCount(1);
    await page.getByText(labels.show, { exact: true }).first().click();
    page.once("dialog", (dialog) => dialog.accept());
    await page.getByRole("button", { name: labels.revoke, exact: true }).first().click();
    await expect(codes).toHaveCount(1);
    await expect(page.getByRole("textbox", { name: labels.link, exact: true })).toHaveValue(new RegExp(`/invite/${"b".repeat(64)}$`));
  });
}

test("invite links survive sign-in and let members join the group", async ({ page }) => {
  const token = "b".repeat(64);
  let accepted = false;
  await configure(page, false);
  await page.route(`${supabaseURL}/rest/v1/rpc/get_group_invite`, (route) => route.fulfill({
    json: [{ group_id: groupId, group_name: "Baking club", is_member: accepted }],
  }));
  await page.route(`${supabaseURL}/rest/v1/rpc/use_group_invite`, (route) => {
    accepted = true;
    return route.fulfill({ json: [{ group_id: groupId, status: "joined" }] });
  });

  await page.goto(`/invite/${token}`);
  await expect(page.getByRole("button", { name: "Send sign-in link" })).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("openjury:pending-invite"))).toBe(token);

  // The magic link returns to the dashboard, which resumes the invite.
  await page.evaluate((value) => localStorage.setItem("sb-foundation-auth-token", JSON.stringify(value)), {
    access_token: `test-token-${userId}`, refresh_token: "test-refresh", token_type: "bearer", expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    user: { id: userId, email: "member@example.com", aud: "authenticated", role: "authenticated", app_metadata: {}, user_metadata: {}, created_at: "2026-01-01T00:00:00Z" },
  });
  await page.goto("/dashboard");
  await expect(page).toHaveURL(new RegExp(`/invite/${token}$`));
  await expect(page.getByRole("heading", { name: "Join Baking club" })).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("openjury:pending-invite"))).toBeNull();
  await page.getByRole("button", { name: "Join group" }).click();
  await expect(page).toHaveURL(new RegExp(`/group/${groupId}$`));
});

test("an invite that loads again after a failure clears the failure @mobile", async ({ page }) => {
  await configure(page, true);
  let failing = false;
  await page.route(`${supabaseURL}/rest/v1/rpc/get_group_invite`, (route) => failing
    ? route.fulfill({ status: 500, json: { message: "Server unavailable" } })
    : route.fulfill({ json: [{ group_id: secondId, group_name: "Music club", is_member: false }] }));
  await page.goto(`/invite/${"f".repeat(64)}`);
  const join = page.getByRole("button", { name: "Join group" });
  await expect(join).toBeVisible();
  const failure = page.getByRole("alert").filter({ hasText: "Unable to open this invite" });
  // Back online, the invite loads again: first in vain, then successfully.
  failing = true;
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(failure).toBeVisible();
  await expect(join).toBeVisible();
  failing = false;
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(failure).toHaveCount(0);
  await expect(join).toBeVisible();
  await expectPhoneLayout(page);
});

test("people without an account create a username account from an invite link and land in the group @mobile", async ({ page }) => {
  const token = "e".repeat(64);
  await configure(page, false);
  await page.route(`${supabaseURL}/rest/v1/rpc/get_invite_preview`, (route) => route.fulfill({
    json: [{ group_name: "Baking club", expires_at: "2026-12-31T12:00:00Z" }],
  }));
  const registrations: unknown[] = [];
  let taken = true;
  await page.route(`**/api/invite/${token}/register`, (route) => {
    registrations.push(route.request().postDataJSON());
    if (taken) {
      taken = false;
      return route.fulfill({ status: 409, json: { error: "This username is already taken." } });
    }
    return route.fulfill({ json: { registered: true, groupId } });
  });
  const signIns: unknown[] = [];
  await routeUsernameSignIn(page, signIns);

  await page.goto(`/invite/${token}`);
  await expect(page.getByRole("heading", { name: "Join Baking club" })).toBeVisible();
  await expect(page.getByText("No email is needed.", { exact: false })).toBeVisible();
  // Existing sign-in stays available below.
  await expect(page.getByRole("button", { name: "Send sign-in link" })).toBeVisible();

  await page.getByRole("textbox", { name: "Your name" }).fill("Robin Park");
  await page.getByRole("textbox", { name: "Username" }).first().fill("Robin");
  await page.getByLabel("Password", { exact: true }).first().fill("correct horse");
  await page.getByLabel("Repeat password").fill("correct hors");
  await page.getByRole("button", { name: "Create account and join" }).click();
  await expect(page.getByText("The passwords do not match.")).toBeVisible();
  expect(registrations).toEqual([]);

  await page.getByLabel("Repeat password").fill("correct horse");
  await page.getByRole("button", { name: "Create account and join" }).click();
  await expect(page.getByText("This username is already taken.")).toBeVisible();
  await page.getByRole("button", { name: "Create account and join" }).click();
  await expect(page).toHaveURL(new RegExp(`/group/${groupId}$`));
  expect(registrations).toEqual([
    { username: "robin", password: "correct horse", displayName: "Robin Park" },
    { username: "robin", password: "correct horse", displayName: "Robin Park" },
  ]);
  // Signed in through the server, which resolves the username.
  expect(signIns).toEqual([{ username: "robin", password: "correct horse" }]);
  expect(await page.evaluate(() => localStorage.getItem("openjury:pending-invite"))).toBeNull();
  // A one-time tip explains how to keep using OpenJury as an app.
  const tip = page.getByRole("heading", { name: "Use OpenJury as an app" });
  await expect(tip).toBeVisible();
  await expect(page.getByText("then use @robin and your password")).toBeVisible();
  await page.getByRole("button", { name: "Dismiss tip" }).click();
  await expect(tip).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("heading", { name: "Members" }).or(page.getByRole("heading", { name: "Baking club" })).first()).toBeVisible();
  await expect(tip).toHaveCount(0);
});

test("the install tip is not offered inside the installed app", async ({ page }) => {
  await configureAppMode(page);
  await configure(page, true);
  await page.addInitScript(() => localStorage.setItem("openjury:install-tip", "robin"));
  await page.goto(`/group/${groupId}?tab=members`);
  await expect(page.getByRole("heading", { name: "Members" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Use OpenJury as an app" })).toHaveCount(0);
});

test("expired invite links offer no account creation", async ({ page }) => {
  await configure(page, false);
  await page.route(`${supabaseURL}/rest/v1/rpc/get_invite_preview`, (route) => route.fulfill({ json: [] }));
  await page.goto(`/invite/${"f".repeat(64)}`);
  await expect(page.getByText("This invite link is invalid or has expired. Ask a group admin for a new one.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Create account and join" })).toHaveCount(0);
});

/** A token supabase-js accepts in setSession: only its payload is read in the browser. */
function fakeJwt(user: string, appMetadata: Record<string, unknown> = {}) {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return [part({ alg: "HS256", typ: "JWT" }),
    part({ sub: user, aud: "authenticated", role: "authenticated", exp: Math.floor(Date.now() / 1000) + 3600, app_metadata: appMetadata }),
    Buffer.from("test-signature").toString("base64url")].join(".");
}

async function routeUsernameSignIn(page: Page, requests: unknown[], user: Record<string, unknown> = {}) {
  const account = { ...session(userId, "robin@users.openjury.invalid").user, user_metadata: { username: "robin" }, ...user };
  await page.route("**/api/auth/username-sign-in", (route) => {
    requests.push(route.request().postDataJSON());
    return route.fulfill({ json: { access_token: fakeJwt(userId), refresh_token: "username-refresh" } });
  });
  await page.route(`${supabaseURL}/auth/v1/user`, (route) => route.fulfill({ json: account }));
}

test("username accounts sign in through the server and are shown by username", async ({ page }) => {
  await configure(page, false);
  const requests: unknown[] = [];
  const directSignIns: unknown[] = [];
  await routeUsernameSignIn(page, requests);
  await page.route(`${supabaseURL}/auth/v1/token**`, (route) => {
    directSignIns.push(route.request().postDataJSON());
    return route.fulfill({ json: session(userId, "robin@users.openjury.invalid") });
  });
  await page.goto("/dashboard");
  await page.getByText("Sign in with username").click();
  await page.getByRole("textbox", { name: "Username" }).fill(" Robin ");
  await page.getByLabel("Password", { exact: true }).fill("correct horse");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Account (@robin)" })).toBeVisible();
  expect(requests).toEqual([{ username: "robin", password: "correct horse" }]);
  // The browser never signs in with an address it would have to know.
  expect(directSignIns).toEqual([]);

  // Next time this device opens the username form, prefilled, and keeps no password.
  expect(await page.evaluate(() => localStorage.getItem("openjury:last-sign-in"))).toBe('{"method":"username","username":"robin"}');
  await page.evaluate(() => localStorage.removeItem("sb-foundation-auth-token"));
  await page.reload();
  await expect(page.getByRole("textbox", { name: "Username" })).toHaveValue("robin");
  await expect(page.getByLabel("Password", { exact: true })).toBeVisible();
});

test("the installed app opens the username form by default", async ({ page }) => {
  await configureAppMode(page);
  await configure(page, false);
  await page.goto("/dashboard");
  await expect(page.getByRole("textbox", { name: "Username" })).toBeVisible();
});

test("the web sign-in keeps the username form closed until used, and marks the last social provider", async ({ page }) => {
  await configure(page, false, false, ["github"]);
  await page.addInitScript(() => localStorage.setItem("openjury:last-sign-in", '{"method":"provider","provider":"github"}'));
  await page.goto("/dashboard");
  await expect(page.getByRole("button", { name: /Sign in with GitHub/ })).toContainText("Last used");
  await expect(page.getByRole("textbox", { name: "Username" })).toBeHidden();
});

test("username sign-in reports failures and falls back without server configuration", async ({ page }) => {
  await configure(page, false);
  let configured = true;
  await page.route("**/api/auth/username-sign-in", (route) => configured
    ? route.fulfill({ status: 400, json: { error: "Invalid login credentials" } })
    : route.fulfill({ status: 503, json: { error: "Username sign-in is not configured" } }));
  let direct: Record<string, unknown> | undefined;
  await page.route(`${supabaseURL}/auth/v1/token**`, (route) => {
    direct = route.request().postDataJSON();
    return route.fulfill({ json: session(userId, "robin@users.openjury.invalid") });
  });
  await page.goto("/dashboard");
  await page.getByText("Sign in with username").click();
  await page.getByRole("textbox", { name: "Username" }).fill("robin");
  await page.getByLabel("Password", { exact: true }).fill("wrong password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByText("Unable to sign in: Invalid login credentials")).toBeVisible();
  configured = false;
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Account (@robin)" })).toBeVisible();
  expect(direct).toMatchObject({ email: "robin@users.openjury.invalid", password: "wrong password" });
});

test("an admin-set password must be replaced before using the app @mobile", async ({ page }) => {
  await configure(page, false);
  const flagged = { ...session(userId, "robin@users.openjury.invalid"), access_token: fakeJwt(userId, { must_change_password: true }) };
  flagged.user = { ...flagged.user, app_metadata: { must_change_password: true } } as typeof flagged.user;
  await page.addInitScript((value) => localStorage.setItem("sb-foundation-auth-token", JSON.stringify(value)), flagged);
  let changed = false;
  const changes: unknown[] = [];
  await page.route("**/api/account/password/required", (route) => {
    changes.push(route.request().postDataJSON());
    expect(route.request().headers().authorization).toBe(["Bearer", flagged.access_token].join(" "));
    changed = true;
    return route.fulfill({ json: { updated: true } });
  });
  await page.route(`${supabaseURL}/auth/v1/token**`, (route) => route.fulfill({
    json: { ...session(userId, "robin@users.openjury.invalid"), access_token: fakeJwt(userId) },
  }));
  await page.route(`${supabaseURL}/auth/v1/user`, (route) => route.fulfill({
    json: { ...flagged.user, app_metadata: { must_change_password: !changed } },
  }));
  await page.goto("/dashboard");
  await expect(page.getByRole("heading", { name: "Choose a new password" })).toBeVisible();
  // Nothing of the app is reachable until then.
  await expect(page.getByText("Baking club")).toHaveCount(0);
  await page.getByLabel("New password", { exact: true }).fill("my own secret");
  await page.getByLabel("Repeat new password").fill("my own secret");
  await page.getByRole("button", { name: "Save new password" }).click();
  await expect(page.getByRole("heading", { name: "Choose a new password" })).toHaveCount(0);
  await expect(page.getByText("Baking club").first()).toBeVisible();
  expect(changes).toEqual([{ password: "my own secret" }]);
});

test("username accounts add a verified email in Profile and keep their username", async ({ page }) => {
  await configure(page, false);
  const reserved = { ...session(userId, "robin@users.openjury.invalid") };
  reserved.user = { ...reserved.user, user_metadata: { username: "robin", display_name: "Robin Park" } } as typeof reserved.user;
  await page.addInitScript((value) => localStorage.setItem("sb-foundation-auth-token", JSON.stringify(value)), reserved);
  let email = "robin@users.openjury.invalid";
  const requests: Array<{ method: string; body: unknown }> = [];
  await page.route("**/api/account/email", (route) => {
    const method = route.request().method();
    requests.push({ method, body: route.request().postDataJSON() });
    if (method === "POST") return route.fulfill({ json: { sent: true } });
    const { code } = route.request().postDataJSON();
    if (code !== "246810") return route.fulfill({ status: 400, json: { error: "The code is not correct." } });
    email = "robin@example.com";
    return route.fulfill({ json: { updated: true, email } });
  });
  await page.route(`${supabaseURL}/auth/v1/user`, (route) => route.fulfill({ json: { ...reserved.user, email } }));
  await page.route(`${supabaseURL}/auth/v1/token**`, (route) => route.fulfill({
    json: { ...reserved, user: { ...reserved.user, email: "robin@example.com" } },
  }));
  await page.goto("/profile");
  const details = page.getByRole("definition");
  await expect(details.filter({ hasText: "robin" }).first()).toBeVisible();
  await expect(page.getByText("Not added")).toBeVisible();
  await expect(page.getByText("robin@users.openjury.invalid")).toHaveCount(0);
  await page.getByRole("textbox", { name: "Email address" }).fill("Robin@Example.com");
  await page.getByRole("button", { name: "Send code" }).click();
  await expect(page.getByText("We sent a code to robin@example.com.")).toBeVisible();
  await page.getByRole("textbox", { name: "Confirmation code" }).fill("111111");
  await page.getByRole("button", { name: "Confirm email" }).click();
  await expect(page.getByText("The code is not correct.")).toBeVisible();
  await page.getByRole("textbox", { name: "Confirmation code" }).fill("246810");
  await page.getByRole("button", { name: "Confirm email" }).click();
  await expect(page.getByText("robin@example.com", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Send code" })).toHaveCount(0);
  await expect(page.getByText("Username", { exact: true })).toBeVisible();
  expect(requests).toEqual([
    // The code email follows the language the app shows.
    { method: "POST", body: { email: "Robin@Example.com", locale: "en" } },
    { method: "PUT", body: { code: "111111" } },
    { method: "PUT", body: { code: "246810" } },
  ]);
});

test("invite links can be shared and show when they expire", async ({ page }) => {
  await configure(page, true);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "share", {
      value: (data: ShareData) => { (window as unknown as { shared: ShareData }).shared = data; return Promise.resolve(); },
    });
  });
  await page.route(`${supabaseURL}/rest/v1/rpc/**`, (route) => {
    const name = new URL(route.request().url()).pathname.split("/").at(-1);
    if (name === "get_group_members") return route.fulfill({ json: [
      { user_id: userId, email: "member@example.com", role: "admin" },
      { user_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", email: "robin@users.openjury.invalid", display_name: "Robin Park", role: "member" },
    ] });
    if (name === "get_group_email_invites") return route.fulfill({ json: [
      { email: "kim@example.com", created_at: "2026-10-04T10:00:00Z", registered: true },
      { email: "new@example.com", created_at: "2026-10-04T10:00:00Z", registered: false },
    ] });
    if (name === "get_group_invite_links") return route.fulfill({ json: [
      { id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", token: "a".repeat(64), created_at: "2026-10-04T10:00:00Z", expires_at: "2026-10-11T10:00:00Z" },
    ] });
    return route.fulfill({ json: [] });
  });
  await page.goto(`/group/${groupId}?tab=members`);
  await expect(page.getByText("@robin")).toBeVisible();
  // The only admin can neither step down nor be removed, so neither button is offered.
  await expect(page.getByRole("button", { name: "Remove group admin role from member@example.com" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Make robin@users.openjury.invalid a group admin" })).toBeVisible();
  await expect(page.getByText("robin@users.openjury.invalid")).toHaveCount(0);
  await expect(page.getByText("kim@example.com · waiting for them to accept")).toBeVisible();
  await expect(page.getByText("new@example.com · waiting to sign in")).toBeVisible();
  // Joined members come first, then invitations, each under a counted heading.
  await expect(page.getByRole("rowheader", { name: /^(Joined|Wants to join|Invited) \(\d+\)$/ }))
    .toHaveText(["Joined (2)", "Invited (2)"]);
  // Adding existing accounts directly is for platform admins only.
  await expect(page.getByRole("heading", { name: "Add an existing account" })).toHaveCount(0);
  await page.getByText("Invite people").click();
  await expect(page.getByText(/Works until/)).toBeVisible();
  await page.getByRole("button", { name: "Share link" }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { shared?: ShareData }).shared)).toEqual({
    title: "OpenJury", text: "Join Baking club on OpenJury:", url: expect.stringMatching(new RegExp(`/invite/${"a".repeat(64)}$`)),
  });
});

test("platform admins add an existing account to a group by exact username or email @mobile", async ({ page }) => {
  await configure(page, true);
  const robinId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  let members = [{ user_id: userId, email: "member@example.com", role: "admin" }];
  const lookups: unknown[] = [];
  const additions: unknown[] = [];
  await page.route(`${supabaseURL}/rest/v1/rpc/**`, (route) => {
    const name = new URL(route.request().url()).pathname.split("/").at(-1);
    const body = route.request().postDataJSON();
    if (name === "is_platform_admin") return route.fulfill({ json: true });
    if (name === "get_group_members") return route.fulfill({ json: members });
    if (name === "find_account_for_group") {
      lookups.push(body);
      return route.fulfill({ json: body.p_query === "@robin"
        ? [{ user_id: robinId, display_name: "Robin Park", email: "robin@users.openjury.invalid", is_member: members.length > 1 }] : [] });
    }
    if (name === "platform_admin_add_group_member") {
      additions.push(body);
      members = [...members, { user_id: robinId, email: "robin@users.openjury.invalid", role: "member" }];
      return route.fulfill({ status: 204 });
    }
    return route.fulfill({ json: [] });
  });
  await page.goto(`/group/${groupId}?tab=members`);
  const box = page.getByRole("textbox", { name: "Username or email" });
  await box.fill("rob");
  await page.getByRole("button", { name: "Find", exact: true }).click();
  await expect(page.getByText("No account matches exactly.")).toBeVisible();
  await box.fill("@robin");
  await page.getByRole("button", { name: "Find", exact: true }).click();
  await page.getByRole("button", { name: "Add Robin Park to the group" }).click();
  await expect(page.getByText("Robin Park was added to the group.")).toBeVisible();
  await expect(page.getByRole("table").getByText("@robin")).toBeVisible();
  expect(lookups).toEqual([{ p_group_id: groupId, p_query: "rob" }, { p_group_id: groupId, p_query: "@robin" }]);
  expect(additions).toEqual([{ p_group_id: groupId, p_user_id: robinId }]);
  // Someone already in the group is not offered again.
  await box.fill("@robin");
  await page.getByRole("button", { name: "Find", exact: true }).click();
  await expect(page.getByText("Already a member")).toBeVisible();
  await expectPhoneLayout(page);
});

test("invite link previews follow the requester's language", async ({ page }) => {
  const path = `/invite/${"d".repeat(64)}`;
  const finnish = await (await page.request.get(path, { headers: { "accept-language": "fi-FI,fi;q=0.9,en;q=0.8" } })).text();
  expect(finnish).toContain("<title>Liity ryhmään OpenJuryssa</title>");
  expect(finnish).toContain("Avaa linkki liittyäksesi ryhmään");
  const english = await (await page.request.get(path, { headers: { "accept-language": "en-US,en;q=0.9" } })).text();
  expect(english).toContain("<title>Join a group on OpenJury</title>");
  // Languages the app does not have fall back to Finnish, the default.
  const unsupported = await (await page.request.get(path, { headers: { "accept-language": "sv-SE,de;q=0.5" } })).text();
  expect(unsupported).toContain("<title>Liity ryhmään OpenJuryssa</title>");
});

test("links that need approval queue the request and show it as waiting @mobile", async ({ page }) => {
  const token = "d".repeat(64);
  let pending = false;
  await configure(page, true);
  await page.route(`${supabaseURL}/rest/v1/rpc/get_group_invite`, (route) => route.fulfill({
    json: [{ group_id: groupId, group_name: "Baking club", is_member: false, is_pending: pending, requires_approval: true }],
  }));
  await page.route(`${supabaseURL}/rest/v1/rpc/use_group_invite`, (route) => {
    pending = true;
    return route.fulfill({ json: [{ group_id: groupId, status: "pending" }] });
  });
  let withdrawn: unknown;
  await page.route(`${supabaseURL}/rest/v1/rpc/get_my_group_join_requests`, (route) => route.fulfill({
    json: withdrawn ? [] : [{ group_id: groupId, group_name: "Baking club", requested_at: "2026-10-04T10:00:00Z" }],
  }));
  await page.route(`${supabaseURL}/rest/v1/rpc/withdraw_group_join_request`, (route) => {
    withdrawn = route.request().postDataJSON();
    return route.fulfill({ status: 204 });
  });
  await page.goto(`/invite/${token}`);
  await expect(page.getByText("A group admin approves new members before they join.")).toBeVisible();
  await page.getByRole("button", { name: "Request to join" }).click();
  await expect(page.getByText(/waiting for a group admin's approval/)).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/invite/${token}$`));
  await page.goto("/dashboard");
  await expect(page.getByRole("heading", { name: "Waiting for approval" })).toBeVisible();
  await page.getByRole("button", { name: "Withdraw request to join Baking club" }).click();
  await expect(page.getByRole("heading", { name: "Waiting for approval" })).toHaveCount(0);
  expect(withdrawn).toEqual({ p_group_id: groupId });
});

test("group admins create limited or approval links, see their use, and decide on requests @mobile", async ({ page }) => {
  const requester = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const created: unknown[] = [];
  const decisions: Array<{ name: string; body: unknown }> = [];
  let requests = [{ user_id: requester, email: "robin@users.openjury.invalid", display_name: "Robin Park",
    requested_at: "2026-10-05T10:00:00Z", invite_created_at: "2026-10-04T10:00:00Z" }];
  await configure(page, true);
  await page.route(`${supabaseURL}/rest/v1/rpc/**`, (route) => {
    const name = new URL(route.request().url()).pathname.split("/").at(-1)!;
    const body = route.request().postDataJSON();
    if (name === "get_group_members") return route.fulfill({ json: [
      { user_id: userId, email: "member@example.com", role: "admin" },
      { user_id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", email: "ana@example.com", display_name: "Ana", role: "member",
        joined_via_invite_id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", joined_via_invite_created_at: "2026-10-01T10:00:00Z", joined_via_invite_revoked: true },
    ] });
    if (name === "get_group_email_invites") return route.fulfill({ json: [] });
    if (name === "get_group_join_requests") return route.fulfill({ json: requests });
    if (name === "get_group_invite_links") return route.fulfill({ json: [
      { id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", token: "a".repeat(64), created_at: "2026-10-04T10:00:00Z",
        expires_at: "2026-10-11T10:00:00Z", max_uses: 10, use_count: 3, requires_approval: true },
    ] });
    if (name === "create_group_invite") {
      created.push(body);
      return route.fulfill({ json: "f".repeat(64) });
    }
    if (name === "approve_group_join_request" || name === "decline_group_join_request") {
      decisions.push({ name, body });
      requests = [];
      return route.fulfill({ status: 204 });
    }
    return route.fulfill({ json: [] });
  });
  await page.goto(`/group/${groupId}`);
  // Competitions show first; the Members tab says that someone waits for an answer.
  await expect(page.getByRole("heading", { name: "Competitions" })).toBeVisible();
  await expect(page.getByRole("tab", { name: "Members – Wants to join (1)", exact: true })).toBeVisible();
  await openAdminTab(page, "Members");
  await expect(page.getByText(/Joined via a link created .*no longer active/)).toBeVisible();
  await expect(page.getByText("Wants to join").first()).toBeVisible();
  // Requests waiting on an admin come right after the joined members.
  await expect(page.getByRole("rowheader", { name: /^(Joined|Wants to join|Invited) \(\d+\)$/ }))
    .toHaveText(["Joined (2)", "Wants to join (1)"]);
  await page.getByRole("button", { name: "Approve Robin Park" }).click();
  await expect(page.getByRole("button", { name: "Approve Robin Park" })).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "Members", exact: true })).toBeVisible();
  expect(decisions).toEqual([{ name: "approve_group_join_request", body: { p_group_id: groupId, p_user_id: requester } }]);

  await page.getByText("Invite people").click();
  await expect(page.getByText("3 of 10 used · Admin approval required")).toBeVisible();
  await page.getByRole("spinbutton", { name: "Join limit" }).fill("0");
  await expect(page.getByRole("button", { name: "Create invite link" })).toBeDisabled();
  await page.getByRole("spinbutton", { name: "Join limit" }).fill("25");
  await page.getByRole("combobox", { name: "Who joins" }).selectOption("approval");
  await page.getByRole("button", { name: "Create invite link" }).click();
  await expect.poll(() => created).toEqual([{ p_group_id: groupId, p_max_uses: 25, p_requires_approval: true }]);
  await expect(page.getByRole("spinbutton", { name: "Join limit" })).toHaveValue("");
  // Default links send only the group, as before.
  await page.getByRole("button", { name: "Create invite link" }).click();
  await expect.poll(() => created.length).toBe(2);
  expect(created[1]).toEqual({ p_group_id: groupId });
  await expectPhoneLayout(page);
});

for (const locale of ["en", "fi"] as const) {
  test(`registered accounts accept or decline invitations on the dashboard (${locale}) @mobile`, async ({ page }) => {
    const choirId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
    const labels = locale === "fi"
      ? { title: "Kutsut", text: "Lee Lead kutsui sinut ryhmään Choir.", accept: "Hyväksy kutsu ryhmään Choir",
        decline: "Hylkää kutsu ryhmään Baking club", plain: "@robin kutsui sinut ryhmään Baking club." }
      : { title: "Invitations", text: "Lee Lead invited you to Choir.", accept: "Accept invitation to Choir",
        decline: "Decline invitation to Baking club", plain: "@robin invited you to Baking club." };
    let invitations = [
      { group_id: groupId, group_name: "Baking club", invited_by_name: "robin@users.openjury.invalid", created_at: "2026-10-04T10:00:00Z" },
      { group_id: choirId, group_name: "Choir", invited_by_name: "Lee Lead", created_at: "2026-10-05T10:00:00Z" },
    ];
    const answers: Array<{ rpc: string; body: unknown }> = [];
    await configure(page, true);
    await page.addInitScript((value) => localStorage.setItem("openjury:locale", value), locale);
    await page.route(`${supabaseURL}/rest/v1/rpc/get_my_group_invitations`, (route) => route.fulfill({ json: invitations }));
    for (const rpc of ["accept_my_group_invitation", "decline_my_group_invitation"]) {
      await page.route(`${supabaseURL}/rest/v1/rpc/${rpc}`, (route) => {
        const body = route.request().postDataJSON() as { p_group_id: string };
        answers.push({ rpc, body });
        invitations = invitations.filter((invitation) => invitation.group_id !== body.p_group_id);
        return rpc === "accept_my_group_invitation" ? route.fulfill({ json: body.p_group_id }) : route.fulfill({ status: 204 });
      });
    }
    await page.goto("/dashboard");
    const card = page.getByRole("heading", { name: labels.title, exact: true });
    await expect(card).toBeVisible();
    await expect(page.getByText(labels.plain)).toBeVisible();
    await expect(page.getByText(labels.text)).toBeVisible();
    await expectPhoneLayout(page);

    await page.getByRole("button", { name: labels.decline }).click();
    await expect(page.getByText(labels.plain)).toHaveCount(0);
    await page.getByRole("button", { name: labels.accept }).click();
    await expect(page).toHaveURL(new RegExp(`/group/${choirId}$`));
    expect(answers).toEqual([
      { rpc: "decline_my_group_invitation", body: { p_group_id: groupId } },
      { rpc: "accept_my_group_invitation", body: { p_group_id: choirId } },
    ]);
  });
}

test("dashboards without pending invitations show no invitation card", async ({ page }) => {
  await configure(page, true);
  await page.route(`${supabaseURL}/rest/v1/rpc/get_my_group_invitations`, (route) => route.fulfill({ status: 404, json: { message: "missing" } }));
  await page.goto("/dashboard");
  await expect(page.getByRole("list", { name: "Groups" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Invitations" })).toHaveCount(0);
});

test("revoked invite links explain what to do", async ({ page }) => {
  await configure(page, true);
  await page.route(`${supabaseURL}/rest/v1/rpc/get_group_invite`, (route) => route.fulfill({ json: [] }));
  await page.goto(`/invite/${"c".repeat(64)}`);
  await expect(page.getByText(/invalid or has expired/)).toBeVisible();
  await expect(page.getByRole("link", { name: "Go to your groups" })).toHaveAttribute("href", "/dashboard");
});

test("platform admins see every group in a table and can take one over @mobile", async ({ page }) => {
  const otherGroup = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  let joined: Record<string, unknown> | undefined;
  await configure(page, true);
  await page.route(`${supabaseURL}/rest/v1/rpc/is_platform_admin`, (route) => route.fulfill({ json: true }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_platform_groups`, (route) => route.fulfill({ json: [
    { id: groupId, name: "Baking club", member_count: 3, admin_count: 1, my_role: "admin" },
    { id: otherGroup, name: "Chess club", member_count: 5, admin_count: 2, my_role: null },
    { id: secondId, name: "Book club", member_count: 2, admin_count: 1, my_role: "member" },
  ] }));
  await page.route(`${supabaseURL}/rest/v1/rpc/platform_admin_join_group`, (route) => {
    joined = route.request().postDataJSON() as Record<string, unknown>;
    return route.fulfill({ status: 204 });
  });

  await page.goto("/dashboard");
  await expect(page.getByRole("heading", { name: "All groups (platform admin)" })).toHaveCount(0);
  const groups = page.getByRole("list", { name: "Groups", exact: true });
  await expect(page.getByRole("columnheader", { name: "Group name" })).toHaveCount(0);
  await expect(groups.getByRole("link", { name: "Baking club" })).toHaveAttribute("href", `/group/${groupId}`);
  await page.getByTitle("Platform administration", { exact: true }).click();
  await page.getByRole("navigation", { name: "Platform administration" }).getByRole("link", { name: "Groups", exact: true }).click();
  await expect(page).toHaveURL(/\/platform\/groups$/);
  await expect(page.getByRole("heading", { name: "All groups (platform admin)" })).toBeVisible();
  const adminGroups = page.getByRole("table", { name: "All groups (platform admin)" });
  // Only the essentials show: name, members, active competitions and, from 380 px, created.
  const narrow = page.viewportSize()!.width < 380;
  await expect(adminGroups.getByRole("columnheader")).toHaveText(narrow
    ? ["Group name", "Members", "Active"] : ["Group name", "Members", "Active", "Created"]);
  await expect(adminGroups.getByRole("row")).toHaveCount(4);
  const toggle = (name: string) => adminGroups.getByRole("button", { name, exact: true });
  const chess = adminGroups.getByRole("row").filter({ has: page.getByRole("button", { name: "Chess club", exact: true }) });
  await expect(chess.getByRole("cell").nth(1)).toHaveText("5");
  await expect(chess.getByRole("cell").nth(2)).toHaveText("0");
  // Details and actions stay hidden until a row opens.
  await expect(adminGroups.getByRole("link", { name: "Open Baking club" })).toBeHidden();
  await expect(page.getByText("5 members · 2 admins")).toBeHidden();
  await expect(toggle("Baking club")).toHaveAttribute("aria-expanded", "false");
  await toggle("Baking club").click();
  await expect(toggle("Baking club")).toHaveAttribute("aria-expanded", "true");
  const bakingDetails = page.locator(`[id="${await toggle("Baking club").getAttribute("aria-controls")}"]`);
  await expect(bakingDetails).toContainText("3 members · 1 admin");
  await expect(bakingDetails).toContainText("You are an admin");
  await expect(adminGroups.getByRole("link", { name: "Open Baking club" })).toHaveAttribute("href", `/group/${groupId}`);
  const openGroup = adminGroups.getByRole("link", { name: "Open Baking club" });
  await expect(openGroup).toBeVisible();
  // Opening another row closes the first.
  await toggle("Book club").click();
  await expect(toggle("Baking club")).toHaveAttribute("aria-expanded", "false");
  await expect(bakingDetails).toBeHidden();
  await expect(page.getByText("You are a member")).toBeVisible();
  await expect(adminGroups.getByRole("button", { name: "Manage Book club as admin" })).toBeEnabled();
  await toggle("Book club").click();
  await expect(page.getByText("You are a member")).toBeHidden();
  await toggle("Baking club").click();
  await toggle("Chess club").click();
  await expect(page.getByText("5 members · 2 admins")).toBeVisible();
  const manageGroup = adminGroups.getByRole("button", { name: "Manage Chess club as admin" });
  await toggle("Chess club").click();
  await toggle("Baking club").click();
  await expect(openGroup).toHaveText("");
  await expect(openGroup.locator("svg")).toHaveAttribute("aria-hidden", "true");
  await expect(openGroup).toHaveAttribute("title", await openGroup.getAttribute("aria-label") as string);
  let bounds = await openGroup.boundingBox();
  expect(bounds?.width).toBe(48);
  expect(bounds?.height).toBe(48);
  await toggle("Chess club").click();
  await expect(manageGroup).toHaveText("");
  await expect(manageGroup.locator("svg")).toHaveAttribute("aria-hidden", "true");
  await expect(manageGroup).toHaveAttribute("title", await manageGroup.getAttribute("aria-label") as string);
  bounds = await manageGroup.boundingBox();
  expect(bounds?.width).toBe(48);
  expect(bounds?.height).toBe(48);
  const compactRow = await chess.boundingBox();
  expect(compactRow?.height).toBeLessThanOrEqual(60);
  page.once("dialog", (dialog) => void dialog.dismiss());
  await adminGroups.getByRole("button", { name: "Manage Chess club as admin" }).click();
  expect(joined).toBeUndefined();
  await expect(page).toHaveURL(/\/platform\/groups$/);
  page.once("dialog", (dialog) => void dialog.accept());
  await page.getByRole("button", { name: "Manage Chess club as admin" }).click();
  await expect(page).toHaveURL(new RegExp(`/group/${otherGroup}$`));
  expect(joined).toEqual({ p_group_id: otherGroup });
});

for (const locale of ["en", "fi"] as const) {
  test(`platform group summaries show creator and lifecycle totals (${locale}) @mobile`, async ({ page }) => {
    await configure(page, true);
    await page.addInitScript((value) => localStorage.setItem("openjury:locale", value), locale);
    await page.route(`${supabaseURL}/rest/v1/rpc/is_platform_admin`, (route) => route.fulfill({ json: true }));
    await page.route(`${supabaseURL}/rest/v1/rpc/get_platform_groups`, (route) => route.fulfill({ json: [
      {
        id: groupId, name: "Summary club", member_count: 8, admin_count: 2, my_role: null,
        creator_name: "Alex Creator", creator_email: `${"creator".repeat(20)}@example.invalid`,
        created_at: "2026-01-02T03:04:00Z", competition_count: 6, default_locale: "en",
        competition_status_counts: { draft: 2, submission: 1, voting: 1, review_pending: 1, results_published: 1 },
      },
      {
        id: secondId, name: "Empty club", member_count: 0, admin_count: 0, my_role: null,
        creator_name: null, creator_email: "unnamed@example.invalid",
        created_at: "2026-01-02T03:04:00Z", competition_count: 0, competition_status_counts: {}, default_locale: "fi",
      },
    ] }));
    await page.goto("/platform/groups");
    const fi = locale === "fi";
    const table = page.getByRole("table", { name: fi ? "Kaikki ryhmät (palvelun ylläpitäjä)" : "All groups (platform admin)" });
    const toggle = (name: string) => table.getByRole("button", { name, exact: true });
    const row = table.getByRole("row").filter({ has: page.getByRole("button", { name: "Summary club", exact: true }) });
    // The row: member count, active competitions (open for entries or voting), and the short created date.
    await expect(row.getByRole("cell").nth(1)).toHaveText("8");
    await expect(row.getByRole("cell").nth(2)).toHaveText("2");
    if (page.viewportSize()!.width >= 380) {
      await expect(row.getByRole("cell").nth(3).locator("time")).toHaveAttribute("datetime", "2026-01-02T03:04:00Z");
      await expect(row.getByRole("cell").nth(3)).toHaveText(await page.evaluate((tag) => new Intl.DateTimeFormat(tag, {
        day: "numeric", month: "numeric", year: "2-digit",
      }).format(new Date("2026-01-02T03:04:00Z")), fi ? "fi-FI" : "en"));
    }
    await toggle("Summary club").click();
    const summary = page.locator(`[id="${await toggle("Summary club").getAttribute("aria-controls")}"]`);
    await expect(summary).toContainText(fi ? "8 jäsentä · 2 ylläpitäjää" : "8 members · 2 admins");
    await expect(summary).toContainText(fi ? "LuonutAlex Creator" : "Created byAlex Creator");
    await expect(summary).toContainText(`${"creator".repeat(20)}@example.invalid`);
    await expect(summary).toContainText(fi ? "Ryhmän kieliEnglish" : "Group languageEnglish");
    await expect(summary.locator("time")).toHaveAttribute("datetime", "2026-01-02T03:04:00Z");
    // Format in the page: WebKit's ICU writes "Jan 2, 2026 at 5:04 AM" where Node writes "Jan 2, 2026, 5:04 AM".
    await expect(summary.locator("time")).toHaveText(await page.evaluate((tag) => new Intl.DateTimeFormat(tag, {
      dateStyle: "medium", timeStyle: "short",
    }).format(new Date("2026-01-02T03:04:00Z")), fi ? "fi-FI" : "en"));
    await expect(summary).toContainText(fi ? "6 kilpailua" : "6 competitions");
    const states = summary.getByRole("list", { name: fi ? "Kilpailujen tilat" : "Competition states" });
    await expect(states.getByRole("listitem")).toHaveText(fi
      ? ["Luonnos: 2", "Osallistuminen avoinna: 1", "Äänestys: 1", "Tarkistettavana: 1", "Tulokset julkaistu: 1"]
      : ["Draft: 2", "Open for entries: 1", "Voting: 1", "In review: 1", "Results published: 1"]);
    await expect(table.getByRole("row").filter({ has: page.getByRole("button", { name: "Empty club", exact: true }) }).getByRole("cell").nth(2)).toHaveText("0");
    await toggle("Empty club").click();
    await expect(summary).toBeHidden();
    const empty = page.locator(`[id="${await toggle("Empty club").getAttribute("aria-controls")}"]`);
    await expect(empty).toContainText(fi ? "Luonutunnamed@example.invalid" : "Created byunnamed@example.invalid");
    await expect(empty).not.toContainText(fi ? "Nimeä ei annettu" : "Name not provided");
    await expect(empty).toContainText(fi ? "0 kilpailua" : "0 competitions");
    await expect(empty).toContainText(fi ? "Ryhmän kieliSuomi" : "Group languageFinnish");
    await expect(empty.getByRole("listitem")).toHaveCount(0);
    await expect(empty.getByRole("button", { name: fi ? "Hallinnoi ryhmää Empty club ylläpitäjänä" : "Manage Empty club as admin" })).toBeVisible();
    await page.setViewportSize({ width: 320, height: 568 });
    await expectPhoneLayout(page);
  });
}

test("group tables fit narrow screens with long names @mobile", async ({ page }) => {
  const name = "Community".repeat(12);
  await configure(page, true);
  await page.route(`${supabaseURL}/rest/v1/groups**`, (route) => route.fulfill({
    json: [{ id: groupId, name }],
  }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_my_groups`, (route) => route.fulfill({ json: [{
    id: groupId, name, my_role: "admin",
    member_count: 3, admin_count: 1, competition_count: 4, active_competition_count: 2,
  }] }));
  await page.route(`${supabaseURL}/rest/v1/rpc/is_platform_admin`, (route) => route.fulfill({ json: true }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_platform_groups`, (route) => route.fulfill({ json: [
    { id: groupId, name, member_count: 3, admin_count: 1, my_role: "admin" },
    { id: secondId, name, member_count: 5, admin_count: 2, my_role: null },
  ] }));
  for (const viewport of [{ width: 320, height: 568 }, { width: 640, height: 360 }]) {
    await page.setViewportSize(viewport);
    await page.goto("/dashboard");
    await expect(page.getByRole("table")).toHaveCount(0);
    await expect(page.getByRole("list", { name: "Groups", exact: true }).getByText("4 competitions", { exact: true })).toBeVisible();
    await expectPhoneLayout(page);
    await page.goto("/platform/groups");
    const table = page.getByRole("table", { name: "All groups (platform admin)" });
    await expect(table.getByRole("row")).toHaveCount(3);
    await expectPhoneLayout(page);
    // The name still gets most of the row, and an open row's details fit too.
    const toggle = table.getByRole("button", { name, exact: true }).first();
    expect((await toggle.boundingBox())!.width).toBeGreaterThanOrEqual(viewport.width < 380 ? 120 : 200);
    await toggle.click();
    await expect(table.getByRole("link", { name: `Open ${name}` })).toBeVisible();
    await expectPhoneLayout(page);
  }
});

test("an open platform group row reads as one block in dark mode at 320 px @mobile", async ({ page }) => {
  await configure(page, true);
  await page.addInitScript(() => localStorage.setItem("openjury:theme", "dark"));
  await page.setViewportSize({ width: 320, height: 640 });
  await page.route(`${supabaseURL}/rest/v1/rpc/is_platform_admin`, (route) => route.fulfill({ json: true }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_platform_groups`, (route) => route.fulfill({ json: [
    { id: groupId, name: "Baking club", member_count: 3, admin_count: 1, my_role: "admin", created_at: "2026-01-02T03:04:00Z",
      competition_count: 1, competition_status_counts: { voting: 1 }, default_locale: "fi" },
  ] }));
  await page.goto("/platform/groups");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  const table = page.getByRole("table", { name: "All groups (platform admin)" });
  const toggle = table.getByRole("button", { name: "Baking club", exact: true });
  const closedWidth = (await toggle.boundingBox())!.width;
  await toggle.click();
  // The open details row spans every column, yet the hidden Created column gets no space from the name.
  expect((await toggle.boundingBox())!.width).toBe(closedWidth);
  const details = page.locator(`[id="${await toggle.getAttribute("aria-controls")}"]`);
  const colours = await details.evaluate((row) => ({ background: getComputedStyle(row).backgroundColor, text: getComputedStyle(row).color }));
  expect(colours.background).toBe("rgb(30, 36, 64)");
  expect(colours.text).not.toBe("rgb(15, 23, 42)");
  await expect(table.getByRole("row").filter({ has: page.getByRole("button", { name: "Baking club", exact: true }) })).toHaveCSS("background-color", "rgb(30, 36, 64)");
  await expectPhoneLayout(page);
});

test("platform group empty and error states do not render an empty table", async ({ page }) => {
  await configure(page, true);
  await page.route(`${supabaseURL}/rest/v1/rpc/is_platform_admin`, (route) => route.fulfill({ json: true }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_platform_groups`, (route) => route.fulfill({ json: [] }));
  await page.goto("/platform/groups");
  await expect(page.getByText("No groups exist yet.")).toBeVisible();
  await expect(page.getByRole("table", { name: "All groups (platform admin)" })).toHaveCount(0);
  await page.route(`${supabaseURL}/rest/v1/rpc/get_platform_groups`, (route) => route.fulfill({
    status: 403, json: { message: "Access denied" },
  }));
  await page.reload();
  await expect(page.getByRole("alert").filter({ hasText: "Unable to load all groups" })).toBeVisible();
  await expect(page.getByRole("table", { name: "All groups (platform admin)" })).toHaveCount(0);
});

test("ordinary members do not see platform administration", async ({ page }) => {
  let listed = false;
  await configure(page, true);
  await page.route(`${supabaseURL}/rest/v1/rpc/is_platform_admin`, (route) => route.fulfill({ json: false }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_platform_groups`, (route) => {
    listed = true;
    return route.fulfill({ json: [] });
  });
  await page.goto("/dashboard");
  await expect(page.getByRole("link", { name: "Baking club" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "All groups (platform admin)" })).toHaveCount(0);
  await page.goto("/platform/groups");
  await expect(page.getByRole("heading", { name: "Access denied" })).toBeVisible();
  await expect(page.getByLabel("Platform administration", { exact: true })).toHaveCount(0);
  expect(listed).toBe(false);
});

const memberViewCompetitionId = "33333333-3333-4333-8333-333333333333";

/** A platform admin (or not) who is also the admin of the Baking club group, with one open competition. */
async function configurePlatformGroupAdmin(page: Page, platformAdmin = true) {
  await configure(page, true);
  await page.route(`${supabaseURL}/rest/v1/rpc/**`, (route) => {
    const name = new URL(route.request().url()).pathname.split("/").at(-1);
    if (name === "is_platform_admin") return route.fulfill({ json: platformAdmin });
    if (name === "get_group_members") return route.fulfill({ json: [{ user_id: userId, email: "member@example.com", role: "admin" }] });
    if (name === "get_platform_users") return route.fulfill({ json: [{
      id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", email: "robin@example.com", display_name: "Robin Park",
      created_at: "2026-01-01T12:00:00Z", last_active_at: null, groups: [],
    }] });
    if (name === "get_my_pending_competition_start_emails" || name === "get_my_pending_competition_push") return route.fulfill({ json: false });
    return route.fulfill({ json: [] });
  });
  await page.route(`${supabaseURL}/rest/v1/competitions**`, (route) => route.fulfill({ json: [{
    id: memberViewCompetitionId, group_id: groupId, name: "Autumn bake-off", event_type: "remote", submission_type: "photo",
    status: "submission", submission_deadline: null, voting_deadline: null, results_publish_at: null,
    allow_participant_voting: false, groups: { name: "Baking club" },
  }] }));
}

async function switchView(page: Page, from: "Platform administration" | "Member view", to: "View as member" | "Back to admin view") {
  await page.getByTitle(from, { exact: true }).click();
  await page.getByRole("navigation", { name: "Platform administration" }).getByRole("button", { name: to }).click();
}

test("platform admins switch to member view and back instantly, without reloading @mobile", async ({ page }) => {
  await configurePlatformGroupAdmin(page);
  let membershipChecks = 0;
  page.on("request", (request) => { if (request.url().includes("/rest/v1/group_members")) membershipChecks++; });
  await page.goto(`/group/${groupId}`);
  const adminTools = [
    page.getByRole("tablist", { name: "Group admin sections" }),
    page.getByRole("button", { name: "New competition" }),
    page.getByRole("link", { name: "Manage Autumn bake-off" }),
  ];
  // In the other tabs: mounted, but hidden until opened.
  const otherTabs = [
    page.getByText("Invite people"),
    page.getByLabel("Group language"),
  ];
  for (const tool of adminTools) await expect(tool).toBeVisible();
  for (const tool of otherTabs) await expect(tool).toBeHidden();
  await expectPhoneLayout(page);
  const checksBefore = membershipChecks;

  await switchView(page, "Platform administration", "View as member");
  for (const tool of [...adminTools, ...otherTabs]) await expect(tool).toHaveCount(0);
  await expect(page.getByRole("tabpanel")).toHaveCount(0);
  // What members see stays.
  await expect(page.getByRole("link", { name: "Autumn bake-off", exact: true })).toBeVisible();
  await expect(page.getByText("Open for entries")).toBeVisible();
  // The menu only offers the way back.
  await page.getByTitle("Member view", { exact: true }).click();
  const menu = page.getByRole("navigation", { name: "Platform administration" });
  await expect(menu.getByRole("link")).toHaveCount(0);
  await expect(menu.getByRole("button")).toHaveText(["Back to admin view"]);
  await page.keyboard.press("Escape");
  await expectPhoneLayout(page);
  expect(membershipChecks).toBe(checksBefore);

  // The choice survives a reload, and switching back restores the tools at once.
  await page.reload();
  await expect(page.getByRole("link", { name: "Autumn bake-off", exact: true })).toBeVisible();
  for (const tool of adminTools) await expect(tool).toHaveCount(0);
  const checksAfterReload = membershipChecks;
  await switchView(page, "Member view", "Back to admin view");
  for (const tool of adminTools) await expect(tool).toBeVisible();
  expect(membershipChecks).toBe(checksAfterReload);
  expect(await page.evaluate(() => localStorage.getItem("openjury:view-as-member"))).toBeNull();
});

test("member view leaves the group's drafts out of its list and counts, as members see them", async ({ page }) => {
  await configurePlatformGroupAdmin(page);
  await page.route(`${supabaseURL}/rest/v1/rpc/get_my_groups`, (route) => route.fulfill({ json: [{
    id: groupId, name: "Baking club", my_role: "admin", member_count: 3, admin_count: 1,
    competition_count: 2, active_competition_count: 1, draft_competition_count: 1,
  }] }));
  await page.route(`${supabaseURL}/rest/v1/competitions**`, (route) => route.fulfill({ json: [
    { id: memberViewCompetitionId, group_id: groupId, name: "Autumn bake-off", event_type: "remote", submission_type: "photo",
      status: "submission", submission_deadline: null, voting_deadline: null, results_publish_at: null, allow_participant_voting: false },
    { id: secondId, group_id: groupId, name: "Winter draft", event_type: "live", submission_type: "photo",
      status: "draft", submission_deadline: null, voting_deadline: null, results_publish_at: null, allow_participant_voting: false },
  ] }));
  await page.goto(`/group/${groupId}`);
  await expect(page.getByRole("link", { name: "Winter draft", exact: true })).toBeVisible();
  await expect(page.getByText("2 competitions", { exact: true })).toBeVisible();

  await switchView(page, "Platform administration", "View as member");
  await expect(page.getByRole("link", { name: "Autumn bake-off", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Winter draft", exact: true })).toHaveCount(0);
  await expect(page.getByText("1 competition", { exact: true })).toBeVisible();
  await page.goto("/dashboard");
  await expect(page.getByRole("list", { name: "Groups", exact: true }).getByText("1 competition", { exact: true })).toBeVisible();
});

test("member view shows members' access on admin pages, and the menu still switches back @mobile", async ({ page }) => {
  await configurePlatformGroupAdmin(page);
  // Start in member view once; later loads keep whatever the menu chose.
  await page.addInitScript(() => {
    if (sessionStorage.getItem("member-view-seeded")) return;
    sessionStorage.setItem("member-view-seeded", "1");
    localStorage.setItem("openjury:view-as-member", "1");
  });
  await page.goto("/platform/users");
  await expect(page.getByRole("heading", { name: "Access denied" })).toBeVisible();
  await expect(page.getByText("robin@example.com")).toHaveCount(0);
  await expect(page.getByTitle("Member view", { exact: true })).toBeVisible();
  await expectPhoneLayout(page);

  await page.goto(`/competition/${memberViewCompetitionId}`);
  await expect(page.getByText("Status: Open for entries")).toBeVisible();
  await expect(page.getByRole("link", { name: "Manage competition" })).toHaveCount(0);
  await page.goto(`/competition/${memberViewCompetitionId}/admin`);
  await expect(page.getByRole("heading", { name: "Admin access required" })).toBeVisible();
  await switchView(page, "Member view", "Back to admin view");
  await expect(page.getByRole("heading", { name: "Admin access required" })).toHaveCount(0);
  await openAdminTab(page, "Attendees");
  await expect(page.getByRole("heading", { name: "Competition attendees" })).toBeVisible();

  await page.goto("/platform/users");
  await expect(page.getByRole("table")).toContainText("robin@example.com");
});

test("a leftover member view setting changes nothing for accounts that are not platform admins @mobile", async ({ page }) => {
  await configurePlatformGroupAdmin(page, false);
  await page.addInitScript(() => localStorage.setItem("openjury:view-as-member", "1"));
  await page.goto(`/group/${groupId}`);
  await expect(page.getByRole("tablist", { name: "Group admin sections" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Manage Autumn bake-off" })).toBeVisible();
  await expect(page.getByTitle("Member view", { exact: true })).toHaveCount(0);
  await expect(page.getByTitle("Platform administration", { exact: true })).toHaveCount(0);
});
