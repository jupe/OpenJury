import { expect, test, type Page } from "./fixtures";

// The demo runs Postgres in the browser, which is slow in WebKit and under parallel load.
const demoExpect = expect.configure({ timeout: 30_000 });

test("health endpoint @smoke", async ({ request }) => {
  const response = await request.get("/api/health");
  expect(response.status()).toBe(200);
  expect(response.headers()["content-type"]).toContain("application/json");
  expect(await response.json()).toEqual({ status: "ok" });
});

test("What's new marks updates read on this device and preserves the public page @mobile", async ({ page }) => {
  await page.route("**/runtime-config.js", (route) => route.fulfill({
    contentType: "application/javascript",
    body: 'window.__OPENJURY_CONFIG__ = {SUPABASE_URL: "https://foundation.supabase.co", SUPABASE_ANON_KEY: "public-test-anon"};',
  }));
  await page.route("https://foundation.supabase.co/**", (route) => route.abort());
  await page.addInitScript(() => {
    if (!localStorage.getItem("openjury:whats-new-seen")) {
      localStorage.setItem("openjury:whats-new-seen", JSON.stringify(["future-update-from-another-tab"]));
    }
  });
  await page.goto("/");
  const link = page.getByRole("link", { name: "What's new — unread updates", exact: true });
  await expect(link).toBeVisible();
  await link.click();
  await expect(page).toHaveURL(/\/whats-new$/);
  await expect(page.getByRole("heading", { name: "What's new", exact: true })).toBeVisible();
  await expect(page.locator("article").first()).toBeVisible();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("openjury:whats-new-seen") || "[]")))
    .toContain("future-update-from-another-tab");
  await expect(page.getByRole("navigation", { name: "Breadcrumb" }).getByRole("link", { name: "Home" })).toHaveAttribute("href", "/");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.getByRole("link", { name: "Back to home" }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("link", { name: "What's new", exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test.describe("What's new for a first-time visitor", () => {
  test.use({ savedLocale: null });
  test("allows changing language without signing in @mobile", async ({ page }) => {
    await page.goto("/whats-new");
    await expect(page.getByRole("heading", { name: "Uutta", exact: true })).toBeVisible();
    await page.getByRole("combobox", { name: "Kieli" }).selectOption("en");
    await expect(page.getByRole("heading", { name: "What's new", exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: "See what's new in OpenJury" })).toBeVisible();
    await page.reload();
    await expect(page.getByRole("heading", { name: "What's new", exact: true })).toBeVisible();
  });
});

async function checkLandingNavigation(page: Page) {
  test.setTimeout(120_000);
  const privateRequests: string[] = [];
  page.on("request", (request) => {
    if (/\/rest\/v1\//.test(request.url())) privateRequests.push(request.url());
  });
  await page.goto("/");
  await demoExpect(page).toHaveTitle("OpenJury");
  // Signed-out visitors see the introduction; the demo signs in and shows the overview.
  // The demo's heading waits for its in-browser database, as other demo checks do.
  await demoExpect(page.getByRole("heading", { level: 1 })).toHaveText(
    /^(Competitions for every community|Welcome back.*)$/, { timeout: 60_000 },
  );
  const signIn = page.getByRole("heading", { name: "Sign in to OpenJury" });
  // Without Supabase configuration the app runs on an in-browser demo database.
  const demo = page.getByRole("complementary", { name: "Demo mode" });
  await demoExpect(signIn.or(demo)).toBeVisible();
  const configured = await signIn.isVisible();
  if (configured) {
    await demoExpect(page.getByRole("textbox", { name: "Email address" })).toBeVisible();
    for (const path of ["/dashboard", "/group/demo", "/competition/demo", "/competition/demo/admin"]) {
      await page.goto(path);
      await demoExpect(signIn).toBeVisible();
    }
    demoExpect(privateRequests).toEqual([]);
    return;
  }
  await page.getByRole("button", { name: /^Account/ }).click({ timeout: 60_000 });
  await page.locator("#account-menu-slot").getByRole("link", { name: "Profile" }).click();
  await demoExpect(page).toHaveURL(/\/profile$/);
  await page.getByRole("link", { name: "Groups", exact: true }).click();
  await demoExpect(page).toHaveURL(/\/dashboard$/);
  await demoExpect(page.getByRole("heading", { level: 1 })).toHaveText("Your groups");
  await page.getByRole("link", { name: "Northside Makers", exact: true }).click();
  await demoExpect(page).toHaveURL(/\/group\/[^/]+$/);
  await page.getByRole("link", { name: "Spring Bake-off", exact: true }).click();
  await demoExpect(page).toHaveURL(/\/competition\/[^/]+$/);
  await demoExpect(page.getByRole("heading", { level: 1 })).toHaveText("Spring Bake-off");
  await demoExpect(page.getByRole("heading", { name: "Anonymous entries" })).toBeVisible();
  await page.getByRole("link", { name: "Manage competition" }).click();
  await demoExpect(page).toHaveURL(/\/competition\/[^/]+\/admin$/);
  await demoExpect(page.getByRole("heading", { level: 1 })).toHaveText("Competition admin");
  await page.getByRole("tab", { name: /^Attendees/ }).click();
  await demoExpect(page.getByRole("heading", { name: "Competition attendees" })).toBeVisible();
  demoExpect(privateRequests).toEqual([]);
}

test("landing and preview navigation @smoke", async ({ page }) => {
  await checkLandingNavigation(page);
});

test("configured signed-out smoke navigation @mobile", async ({ page }) => {
  await page.route("**/runtime-config.js", (route) => route.fulfill({
    contentType: "application/javascript",
    body: 'window.__OPENJURY_CONFIG__ = {SUPABASE_URL: "https://foundation.supabase.co", SUPABASE_ANON_KEY: "public-test-anon"};',
  }));
  await page.route("https://foundation.supabase.co/**", (route) => route.abort());
  await checkLandingNavigation(page);
  await expect(page.getByRole("heading", { name: "Sign in to OpenJury" })).toBeVisible();
});

test("About dialog is accessible and localized @mobile", async ({ page }) => {
  await page.route("**/runtime-config.js", (route) => route.fulfill({
    contentType: "application/javascript",
    body: 'window.__OPENJURY_CONFIG__ = {SUPABASE_URL: "https://foundation.supabase.co", SUPABASE_ANON_KEY: "public-test-anon"};',
  }));
  await page.route("https://foundation.supabase.co/**", (route) => route.abort());
  await page.goto("/");
  const trigger = page.getByRole("button", { name: "About OpenJury" });
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: "About OpenJury" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText("Competitions and blind voting for communities.")).toBeVisible();
  await expect(dialog.getByRole("link", { name: "View project on GitHub" }))
    .toHaveAttribute("href", "https://github.com/jupe/OpenJury");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
  await trigger.click();
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(dialog).toBeHidden();
  await trigger.click();
  // Tapping inside keeps the dialog open; tapping beside it closes it.
  await dialog.getByRole("heading").click();
  await expect(dialog).toBeVisible();
  await page.mouse.click(5, 5);
  await expect(dialog).toBeHidden();
  await page.evaluate(() => localStorage.setItem("openjury:locale", "fi"));
  await page.goto("/dashboard");
  await page.getByRole("button", { name: "Tietoa OpenJurysta" }).click();
  const finnishDialog = page.getByRole("dialog", { name: "Tietoa OpenJurysta" });
  await expect(finnishDialog.getByText("Kilpailuja ja sokkoäänestyksiä yhteisöille.")).toBeVisible();
  await expect(finnishDialog.getByRole("link", { name: "Tutustu projektiin GitHubissa" })).toBeVisible();
  await finnishDialog.getByRole("button", { name: "Sulje" }).click();
  await expect(finnishDialog).toBeHidden();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test("the account menu holds What's new and the About dialog @mobile", async ({ page }) => {
  await page.route("**/runtime-config.js", (route) => route.fulfill({
    contentType: "application/javascript",
    body: "window.__OPENJURY_CONFIG__ = {};",
  }));
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto("/");
  const account = page.getByRole("button", { name: /^Account .* — unread updates$/ });
  await expect(account).toBeVisible({ timeout: 60_000 });
  const updates = page.getByRole("link", { name: "What's new — unread updates" });
  const about = page.getByRole("button", { name: "About OpenJury" });
  // The header itself stays free of both.
  await expect(updates).toHaveCount(0);
  await expect(about).toHaveCount(0);
  await account.click();
  for (const width of [320, 360, 375, 414, 480, 640, 768, 1024]) {
    await page.setViewportSize({ width, height: 700 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `width ${width}`).toBe(true);
    for (const control of [account, updates, about]) {
      const box = await control.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.width).toBeGreaterThanOrEqual(44);
      expect(box!.height).toBeGreaterThanOrEqual(44);
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(width);
    }
  }
  await about.click();
  const dialog = page.getByRole("dialog", { name: "About OpenJury" });
  await expect(dialog).toBeVisible();
  await expect(about).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(account).toBeFocused();
  await account.click();
  await updates.click();
  await expect(page).toHaveURL(/\/whats-new$/);
  await page.goto("/");
  await expect(page.getByRole("button", { name: /^Account \([^)]*\)$/ })).toBeVisible({ timeout: 60_000 });
});

test("shared theme is present on public and sign-in screens @mobile", async ({ page, isMobile }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await page.route("**/runtime-config.js", (route) => route.fulfill({
    contentType: "application/javascript",
    body: 'window.__OPENJURY_CONFIG__ = {SUPABASE_URL: "https://foundation.supabase.co", SUPABASE_ANON_KEY: "public-test-anon"};',
  }));
  await page.route("https://foundation.supabase.co/**", (route) => route.abort());
  for (const path of ["/", "/dashboard", "/competitions", "/profile"]) {
    await page.goto(path);
    await expect(page.locator("body")).toHaveCSS("background-color", "rgb(244, 246, 251)");
    await expect(page.getByRole("heading", { level: 1 })).toHaveCSS("color", "rgb(23, 26, 43)");
    await expect(page.getByRole("navigation", { name: "Main navigation" })).toHaveCSS("display", "flex");
    const primary = page.getByRole("button", { name: "Send sign-in link" });
    await expect(primary).toHaveCSS("background-color", "rgb(46, 79, 224)");
    await expect(primary).toHaveCSS("color", "rgb(255, 255, 255)");
    if (!isMobile) {
      await primary.hover();
      await expect(primary).toHaveCSS("background-color", "rgb(68, 98, 234)");
      await page.mouse.down();
      await expect(primary).toHaveCSS("background-color", "rgb(35, 64, 196)");
      await page.mouse.up();
    }
    await expect(page.getByRole("textbox", { name: "Email address" })).toHaveCSS("min-height", "48px");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  }
  const mobileNavigation = page.getByRole("navigation", { name: "Mobile navigation" });
  if (await mobileNavigation.isVisible()) {
    await mobileNavigation.getByRole("link", { name: "Groups" }).click();
    await expect(mobileNavigation.getByRole("link", { name: "Groups" })).toHaveCSS("background-color", "rgb(224, 230, 255)");
  }
});

test("demo personas vote on fictional data saved in the browser", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto("/dashboard");
  const demo = page.getByRole("complementary", { name: "Demo mode" });
  const isDemo = await demo.waitFor({ timeout: 60_000 }).then(() => true, () => false);
  test.skip(!isDemo, "Supabase is configured");
  await demo.getByLabel("Viewing as").selectOption({ label: "Robin Park · Member" }, { timeout: 60_000 });
  await demoExpect(page.getByRole("button", { name: "Account (robin@demo.openjury.app)" })).toBeVisible();
  await page.getByRole("link", { name: "Northside Makers", exact: true }).click();
  await page.getByRole("link", { name: "Spring Bake-off", exact: true }).click();
  // Robin's seeded ballots are already saved; choosing a score updates them.
  const ownEntry = page.getByRole("region", { name: "Your entry" });
  await demoExpect(ownEntry).toBeVisible();
  await demoExpect(ownEntry.getByText("You cannot vote on your own entry.")).toBeVisible();
  await demoExpect(ownEntry.getByRole("slider")).toHaveCount(0);
  await demoExpect(ownEntry.getByRole("img", { name: "Your submission image 1" })).toBeVisible();
  await demoExpect(page.getByText("Voted", { exact: true })).toHaveCount(2, { timeout: 30_000 });
  // The anonymous number assigned to Robin's own entry is hidden from the ballot.
  const ballots = page.getByRole("list").filter({ has: page.getByRole("group", { name: /^Taste / }) });
  const firstEntry = ballots.getByRole("listitem").first();
  const entryNumber = (await firstEntry.getByRole("heading").innerText()).match(/^Entry (\d+)/)?.[1];
  expect(entryNumber).toBeDefined();
  await firstEntry.getByRole("group", { name: /^Taste / }).getByRole("button", { name: "1 of 5 points" }).click();
  await demoExpect(page.getByRole("status").filter({ hasText: `Vote recorded · Entry ${entryNumber}` })).toBeVisible();
  await page.reload();
  const savedEntry = ballots.getByRole("listitem").filter({
    has: page.getByRole("heading", { name: new RegExp(`^Entry ${entryNumber}\\b`) }),
  });
  await demoExpect(savedEntry.getByRole("group", { name: /^Taste / }).getByRole("button", { name: "1 of 5 points" }))
    .toHaveAttribute("aria-pressed", "true", { timeout: 60_000 });
});

test("a vote-only competition goes from a picture and options to results", async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto("/dashboard");
  const demo = page.getByRole("complementary", { name: "Demo mode" });
  const isDemo = await demo.waitFor({ timeout: 60_000 }).then(() => true, () => false);
  test.skip(!isDemo, "Supabase is configured");
  await page.getByRole("link", { name: "Northside Makers", exact: true }).click({ timeout: 60_000 });

  page.on("dialog", (dialog) => dialog.accept());

  // Setup asks for a picture and options, and nothing about entries or scoring.
  await page.getByRole("button", { name: "New competition" }).click();
  const form = page.getByRole("dialog");
  await form.getByLabel("Competition name").fill("Best chocolate");
  await form.getByLabel("Submission format").selectOption({ label: "Vote only" });
  await expect(form.getByRole("group", { name: "Scoring categories" })).toHaveCount(0);
  await form.getByLabel("Picture", { exact: true }).setInputFiles("public/demo/lake-sunrise.jpg");
  await form.getByLabel("Options, one per line").fill("Mint\nToffee\nNougat\nOrange");
  await expect(form.getByText("4 options.")).toBeVisible();
  await form.getByRole("button", { name: "Create competition" }).click();
  await demoExpect(form).toBeHidden();

  await page.getByRole("link", { name: "Best chocolate", exact: true }).click();
  await page.getByRole("link", { name: "Manage competition" }).click();
  await page.getByRole("button", { name: "Open voting" }).click();
  await demoExpect(page.getByRole("button", { name: "Close voting" })).toBeVisible();

  // The vote saves once every place is taken, in the order tapped.
  await page.getByRole("link", { name: "Best chocolate", exact: true }).click();
  await demoExpect(page.getByRole("img", { name: /Picture of Best chocolate/ })).toBeVisible();
  for (const option of ["Toffee", "Mint", "Orange"]) await page.getByRole("button", { name: option }).click();
  await demoExpect(page.getByRole("status").filter({ hasText: "Vote saved" })).toBeVisible();
  // Reload only once the refresh after the vote is done: the demo may not have stored it before.
  await demoExpect(page.getByText("Voted 1/4")).toBeVisible();
  await page.reload();
  await demoExpect(page.getByRole("button", { name: "Toffee, place 1" })).toHaveAttribute("aria-pressed", "true", { timeout: 60_000 });

  await page.getByRole("link", { name: "Manage competition" }).click();
  await page.getByRole("button", { name: "Close voting" }).click();
  await page.getByRole("button", { name: "Publish final results" }).click({ timeout: 30_000 });
  await page.getByRole("link", { name: "Best chocolate", exact: true }).click();
  await demoExpect(page.getByRole("list", { name: "Top 3 winners" }).getByText("50% of points")).toBeVisible();

  // Options have no creator, so they win nothing on the group's own podium.
  await page.getByRole("link", { name: "Northside Makers", exact: true }).click();
  const groupPodium = page.getByRole("list", { name: "Top 3 winners" });
  await demoExpect(groupPodium).toContainText("Robin Park");
  await expect(groupPodium).not.toContainText("Participant");
});

test("database identifiers stay hidden but are preserved by navigation links", async ({ page }) => {
  test.setTimeout(120_000);
  const id = "db68a1af-c7e9-437b-99bf-2641263c498e";
  await page.goto(`/group/${encodeURIComponent(id)}`);
  const signIn = page.getByRole("heading", { name: "Sign in to OpenJury" });
  await demoExpect(page.getByRole("button", { name: /^Account/ }).or(signIn)).toBeVisible({ timeout: 60_000 });
  await demoExpect(page.getByRole("heading", { name: "Group not found or access denied" }).or(signIn))
    .toBeVisible({ timeout: 60_000 });
  await demoExpect(page.locator("body")).not.toContainText(id);
  await page.goto(`/competition/${encodeURIComponent(id)}`);
  await demoExpect(page.locator("body")).not.toContainText(id);
  const demo = page.getByRole("complementary", { name: "Demo mode" });
  if (!(await demo.waitFor({ timeout: 60_000 }).then(() => true, () => false))) return;
  // In the demo, real identifiers appear only in link targets.
  await page.goto("/dashboard");
  await page.getByRole("link", { name: "Northside Makers", exact: true }).click({ timeout: 60_000 });
  const competition = page.getByRole("link", { name: "Spring Bake-off", exact: true });
  const href = await competition.getAttribute("href");
  const competitionId = decodeURIComponent(href!.split("/").at(-1)!);
  const groupId = decodeURIComponent(new URL(page.url()).pathname.split("/").at(-1)!);
  await demoExpect(page.locator("body")).not.toContainText(groupId);
  await demoExpect(page.locator("body")).not.toContainText(competitionId);
  await competition.click();
  await demoExpect(page.getByRole("link", { name: "Manage competition" })).toHaveAttribute(
    "href",
    `/competition/${encodeURIComponent(competitionId)}/admin`,
  );
  await page.getByRole("link", { name: "Manage competition" }).click();
  await demoExpect(page.getByRole("heading", { level: 1 })).toHaveText("Competition admin");
  await demoExpect(page.locator("body")).not.toContainText(competitionId);
  await demoExpect(page.getByRole("navigation", { name: "Breadcrumb" }).getByRole("link", { name: "Spring Bake-off" })).toHaveAttribute(
    "href",
    `/competition/${encodeURIComponent(competitionId)}`,
  );
});

test("mobile layout and main navigation @mobile", async ({ page }) => {
  await page.route("**/runtime-config.js", (route) => route.fulfill({
    contentType: "application/javascript",
    body: 'window.__OPENJURY_CONFIG__ = {SUPABASE_URL: "https://foundation.supabase.co", SUPABASE_ANON_KEY: "public-test-anon"};',
  }));
  await page.route("https://foundation.supabase.co/**", (route) => route.fulfill({ status: 204, body: "" }));
  await page.setViewportSize({ width: 375, height: 812 });
  for (const path of ["/", "/dashboard", `/group/${"a".repeat(100)}`, `/competition/${"b".repeat(100)}`, `/competition/${"b".repeat(100)}/admin`]) {
    await page.goto(path);
    await expect(page.getByRole("navigation", { name: "Main navigation" })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Mobile navigation" })).toBeVisible();
    const mobileNavigation = page.getByRole("navigation", { name: "Mobile navigation" });
    await expect(mobileNavigation.getByRole("link", { name: "Groups" })).toHaveAttribute("href", "/dashboard");
    await expect(mobileNavigation).toHaveCSS("position", "fixed");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  }
  const mobileNavigation = page.getByRole("navigation", { name: "Mobile navigation" });
  await mobileNavigation.getByRole("link", { name: "Groups" }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(mobileNavigation.getByRole("link", { name: "Groups" })).toHaveAttribute("aria-current", "page");
  await page.getByRole("navigation").getByRole("link", { name: "OpenJury" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Competitions for every community");
});

test("runtime public configuration is uncached and injected @smoke", async ({ page, request }) => {
  const response = await request.get("/runtime-config.js");
  expect(response.status()).toBe(200);
  expect(response.headers()["content-type"]).toContain("application/javascript");
  expect(response.headers()["cache-control"]).toBe("no-store");
  const script = await response.text();
  const prefix = "window.__OPENJURY_CONFIG__ = ";
  expect(script.startsWith(prefix)).toBe(true);
  const config = JSON.parse(script.slice(prefix.length).trim().replace(/;$/, ""));
  expect(Object.keys(config).sort()).toEqual([
    "AUTH_FACEBOOK_ENABLED", "AUTH_GITHUB_ENABLED", "AUTH_GOOGLE_ENABLED",
    "PASSWORD_SIGN_IN", "SUPABASE_ANON_KEY", "SUPABASE_URL",
  ]);
  await page.goto("/");
  await expect.poll(() => page.evaluate(() => window.__OPENJURY_CONFIG__)).toEqual(config);
});

test("web-app manifest and icons support Home Screen installation @mobile", async ({ request }) => {
  const response = await request.get("/manifest.webmanifest");
  expect(response.ok()).toBe(true);
  expect(await response.json()).toMatchObject({ id: "/", display: "standalone", start_url: "/", scope: "/", lang: "fi",
    icons: [{ src: "/icon-192", sizes: "192x192" }, { src: "/icon", sizes: "512x512" },
      { src: "/icon-maskable", sizes: "512x512", purpose: "maskable" }],
    // Chrome and Samsung Internet show these in their richer install dialog.
    screenshots: [{ src: "/screenshots/narrow.png", form_factor: "narrow" }, { src: "/screenshots/wide.png", form_factor: "wide" }] });
  for (const path of ["/icon-192", "/icon", "/icon-maskable", "/apple-icon", "/screenshots/narrow.png", "/screenshots/wide.png"]) {
    const icon = await request.get(path);
    expect(icon.ok()).toBe(true);
    expect(icon.headers()["content-type"]).toContain("image/png");
  }
  const worker = await request.get("/sw.js");
  expect(worker.headers()["cache-control"]).toContain("no-store");
});
