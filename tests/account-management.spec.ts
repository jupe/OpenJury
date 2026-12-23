import { expect, test, type Page } from "./fixtures";

const supabaseURL = "https://foundation.supabase.co";
const userId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

/** No sideways scrolling, and every visible control is a 44 px touch target. */
async function expectFits(page: Page) {
  const layout = await page.evaluate(() => ({
    fits: document.documentElement.scrollWidth <= window.innerWidth,
    small: Array.from(document.querySelectorAll("main button, main a"))
      .map((element) => element.getBoundingClientRect())
      .filter((box) => box.width > 0 && box.height > 0 && box.height < 44).length,
  }));
  expect(layout).toEqual({ fits: true, small: 0 });
}
const otherId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const groupId = "11111111-1111-4111-8111-111111111111";
const createdAt = "2026-01-01T12:00:00Z";

async function configure(page: Page, admin = false) {
  const session = {
    access_token: "account-management-test-token", refresh_token: "test-refresh", token_type: "bearer",
    expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600,
    user: { id: userId, email: "alex@example.com", aud: "authenticated", role: "authenticated",
      app_metadata: {}, user_metadata: { display_name: "Alex Baker" }, created_at: createdAt },
  };
  await page.route("**/runtime-config.js", (route) => route.fulfill({
    contentType: "application/javascript",
    body: `window.__OPENJURY_CONFIG__ = ${JSON.stringify({ SUPABASE_URL: supabaseURL, SUPABASE_ANON_KEY: "public-test-anon" })};`,
  }));
  await page.addInitScript((value) => {
    if (!localStorage.getItem("account-test-initialized")) {
      localStorage.setItem("sb-foundation-auth-token", JSON.stringify(value));
      localStorage.setItem("account-test-initialized", "true");
    }
  }, session);
  await page.route(`${supabaseURL}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/auth/v1/logout") return route.fulfill({ status: 204 });
    if (path === "/auth/v1/user") return route.fulfill({ json: session.user });
    if (path === "/rest/v1/rpc/is_platform_admin") return route.fulfill({ json: admin });
    if (path === "/rest/v1/rpc/record_my_activity") return route.fulfill({ status: 204 });
    if (path === "/rest/v1/rpc/get_platform_users") return route.fulfill({ json: [{
      id: otherId, email: "robin@example.com", display_name: "Robin Park", created_at: createdAt,
      last_active_at: "2026-10-01T12:00:00Z",
      groups: [{ id: groupId, name: "Baking club", role: "admin" }, { id: otherId, name: "Music club", role: "member" }],
    }] });
    return route.fulfill({ json: [] });
  });
}

test("profile deletion requires confirmation and cancel makes no request @mobile", async ({ page }) => {
  await configure(page);
  let deletions = 0;
  await page.route("**/api/account", (route) => { deletions++; return route.fulfill({ json: { success: true } }); });
  await page.goto("/profile");
  await page.getByRole("button", { name: "Delete your account", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Delete account permanently?" });
  await expect(dialog).toContainText("Alex Baker");
  await expect(dialog).toContainText("alex@example.com");
  await expect(dialog).toContainText("entries, media, votes, memberships, and invites");
  await expect(dialog).toContainText("platform admin can take over");
  await expect(dialog).toContainText("further submission uploads are blocked, even if cleanup fails");
  await expect(dialog).toContainText("retry to complete it");
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(deletions).toBe(0);
  await page.getByRole("button", { name: "Delete your account", exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  expect(deletions).toBe(0);
});

test("profile deletion sends authenticated DELETE and clears the local session @mobile", async ({ page }) => {
  await configure(page);
  await page.route("**/api/account", (route) => {
    expect(route.request().method()).toBe("DELETE");
    expect(route.request().headers().authorization).toBe(["Bearer", "account-management-test-token"].join(" "));
    expect(route.request().postDataJSON()).toEqual({ userId });
    return route.fulfill({ json: { success: true } });
  });
  let scope = "";
  await page.route(`${supabaseURL}/auth/v1/logout**`, (route) => {
    scope = new URL(route.request().url()).searchParams.get("scope") || "";
    return route.fulfill({ status: 204 });
  });
  await page.goto("/profile");
  await page.getByRole("button", { name: "Delete your account", exact: true }).click();
  await page.getByRole("button", { name: "Confirm permanent deletion" }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("heading", { name: "Sign in to OpenJury" })).toBeVisible();
  expect(scope).toBe("local");
  expect(await page.evaluate(() => localStorage.getItem("sb-foundation-auth-token"))).toBeNull();
});

test("failed deletion remains retryable and pending prevents cancellation @mobile", async ({ page }) => {
  await configure(page);
  let release: (() => void) | undefined;
  await page.route("**/api/account", async (route) => {
    await new Promise<void>((resolve) => { release = resolve; });
    await route.fulfill({ status: 500, json: { error: "Deletion failed" } });
  });
  await page.goto("/profile");
  await page.getByRole("button", { name: "Delete your account", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Confirm permanent deletion" }).click();
  await expect(dialog.getByRole("button", { name: "Cancel", exact: true })).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeVisible();
  await expect.poll(() => !!release).toBe(true);
  release!();
  await expect(dialog.getByRole("alert")).toHaveText("Unable to delete the account. Please try again.");
  await expect(dialog.getByRole("button", { name: "Confirm permanent deletion" })).toBeEnabled();
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
});

test("platform users list is a compact table whose rows open to details, and refreshes after deletion @mobile", async ({ page }) => {
  await configure(page, true);
  await page.clock.setFixedTime(new Date("2026-10-03T12:00:00Z"));
  let listRequests = 0;
  let removed = false;
  await page.route(`${supabaseURL}/rest/v1/rpc/get_platform_users`, (route) => {
    listRequests++;
    expect(route.request().postDataJSON()).toEqual({ p_offset: 0 });
    return route.fulfill({ json: removed ? [] : [{
      id: otherId, email: "robin@example.com", display_name: "Robin Park", created_at: createdAt,
      last_active_at: "2026-10-03T11:59:00Z", last_seen_at: "2026-10-03T11:59:00Z", last_sign_in_at: "2026-10-01T12:00:00Z",
      last_app_at: "2026-10-03T11:00:00Z", last_browser_at: "2026-10-03T11:59:00Z",
      groups: [{ id: groupId, name: "Baking club", role: "admin" }, { id: otherId, name: "Music club", role: "member" }],
    }, {
      id: userId, email: "kai@example.com", display_name: null, created_at: createdAt,
      last_active_at: null, last_seen_at: null, last_sign_in_at: null, groups: [],
    }] });
  });
  await page.route("**/api/account", (route) => {
    expect(route.request().postDataJSON()).toEqual({ userId: otherId });
    removed = true;
    return route.fulfill({ json: { success: true } });
  });
  await page.goto("/platform/users");
  const table = page.getByRole("table", { name: "All users (platform admin)" });
  // Only the essentials show: name, online, app or browser, created, last sign-in.
  // Phones (under 480 px, as in the android and iphone projects) leave Created to the details.
  const narrow = page.viewportSize()!.width < 480;
  await expect(table.getByRole("columnheader")).toHaveText(narrow
    ? ["Name", /Online|●/, "Used as", "Last sign-in"] : ["Name", /Online|●/, "Used as", "Created", "Last sign-in"]);
  const robin = table.getByRole("row").filter({ has: page.getByRole("button", { name: "Robin Park", exact: true }) });
  await expect(robin.getByRole("cell").nth(1)).toHaveText("Online");
  await expect(robin.getByRole("cell").nth(2)).toHaveText("App");
  await expect(robin.getByRole("cell").last()).toHaveText("2 days ago");
  await expect(robin.getByRole("cell").last().locator("time")).toHaveAttribute("datetime", "2026-10-01T12:00:00Z");
  const kai = table.getByRole("row").filter({ has: page.getByRole("button", { name: "kai@example.com", exact: true }) });
  await expect(kai.getByRole("cell").nth(1)).toHaveText("Offline");
  await expect(kai.getByRole("cell").nth(2)).toContainText("Not known yet");
  await expect(kai.getByRole("cell").last()).toHaveText("Never");
  await expect(page.getByText("Baking club · Admin")).toBeHidden();
  await expect(table.getByRole("button", { name: "Delete account for Robin Park" })).toBeHidden();
  await expectFits(page);
  // A row opens to its details and actions.
  const open = table.getByRole("button", { name: "Robin Park", exact: true });
  await expect(open).toHaveAttribute("aria-expanded", "false");
  await open.click();
  await expect(open).toHaveAttribute("aria-expanded", "true");
  const details = page.locator(`[id="${await open.getAttribute("aria-controls")}"]`);
  await expect(details).toContainText("robin@example.com");
  await expect(details.getByRole("list", { name: "Group memberships" })).toContainText("Baking club · Admin");
  await expect(details).toContainText("Music club · Member");
  await expect(details.locator("time")).toHaveCount(4);
  await expectFits(page);
  // Opening another row closes the first.
  await table.getByRole("button", { name: "kai@example.com", exact: true }).click();
  await expect(open).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByText("No group memberships")).toBeVisible();
  await open.click();
  await expect(page.getByRole("button", { name: "Previous users" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Next users" })).toBeDisabled();
  await table.getByRole("button", { name: "Delete account for Robin Park" }).click();
  await page.getByRole("button", { name: "Confirm permanent deletion" }).click();
  await expect(page.getByText("No users on this page.")).toBeVisible();
  expect(listRequests).toBe(2);
});

test("platform users stay readable at 320 px and their presence refreshes while the page is open @mobile", async ({ page }) => {
  await configure(page, true);
  await page.setViewportSize({ width: 320, height: 640 });
  await page.clock.install({ time: new Date("2026-10-03T12:00:00Z") });
  let seen = "2026-10-03T11:59:30Z";
  let requests = 0;
  let hold: Promise<void> | null = null;
  await page.route(`${supabaseURL}/rest/v1/rpc/get_platform_users`, async (route) => {
    requests++;
    // A held response answers with the data as it was when it was asked.
    const answer = seen;
    if (hold) { const wait = hold; hold = null; await wait; }
    return route.fulfill({ json: [{
      id: otherId, email: "robin@example.com", display_name: "Robin Park", created_at: createdAt,
      last_active_at: answer, last_seen_at: answer, last_sign_in_at: "2026-10-01T12:00:00Z", groups: [],
    }] });
  });
  await page.goto("/platform/users");
  const table = page.getByRole("table", { name: "All users (platform admin)" });
  const name = table.getByRole("button", { name: "Robin Park", exact: true });
  // The narrowest phones drop Created from the row (it is in the details) to keep names readable.
  await expect(table.getByRole("columnheader")).toHaveText(["Name", /Online|●/, "Used as", "Last sign-in"]);
  const box = (await name.boundingBox())!;
  expect(box.width).toBeGreaterThanOrEqual(100);
  expect(box.height).toBeGreaterThanOrEqual(44);
  await expect(name).toContainText("Robin Park");
  expect(await name.locator("span.truncate").evaluate((label) => label.scrollWidth <= label.clientWidth)).toBe(true);
  const status = table.getByRole("row").filter({ has: page.getByRole("button", { name: "Robin Park", exact: true }) }).getByRole("cell").nth(1);
  await expect(status).toHaveText("Online");
  await expectFits(page);
  // Without activity the account goes offline; new activity brings it back, without a reload.
  await page.clock.fastForward(4 * 60_000);
  await expect(status).toHaveText("Offline");
  seen = "2026-10-03T12:04:00Z";
  await page.clock.fastForward(60_000);
  await expect(status).toHaveText("Online");
  expect(requests).toBeGreaterThan(1);

  // A slow poll that answers after a newer one cannot bring back older data.
  let release!: () => void;
  hold = new Promise((resolve) => { release = resolve; });
  seen = "2026-10-03T11:50:00Z";
  const before = requests;
  await page.clock.fastForward(60_000);
  await expect.poll(() => requests).toBe(before + 1);
  seen = "2026-10-03T12:06:00Z";
  await page.clock.fastForward(60_000);
  await expect.poll(() => requests).toBe(before + 2);
  await expect(status).toHaveText("Online");
  // Wait for the stale answer to arrive and the page to render after it.
  const stale = page.waitForResponse((response) => response.url().includes("/rpc/get_platform_users"));
  release();
  await (await stale).finished();
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(status).toHaveText("Online");
  await name.click();
  await expect(page.locator(`[id="${await name.getAttribute("aria-controls")}"]`)).toContainText("Created");
  // The open details row spans every column, yet the hidden Created column takes no width from the name.
  expect((await name.boundingBox())!.width).toBe(box.width);
  await expectFits(page);
});

test("platform admins add an existing account directly to a group it is not in @mobile", async ({ page }) => {
  await configure(page, true);
  const choirId = "22222222-2222-4222-8222-222222222222";
  const additions: unknown[] = [];
  let listRequests = 0;
  await page.route(`${supabaseURL}/rest/v1/rpc/get_platform_users`, (route) => {
    listRequests++;
    return route.fulfill({ json: [{
      id: otherId, email: "robin@example.com", display_name: "Robin Park", created_at: createdAt, last_active_at: null,
      groups: additions.length ? [{ id: groupId, name: "Baking club", role: "admin" }, { id: choirId, name: "Choir", role: "admin" }]
        : [{ id: groupId, name: "Baking club", role: "admin" }],
    }] });
  });
  await page.route(`${supabaseURL}/rest/v1/rpc/get_platform_groups`, (route) => route.fulfill({ json: [
    { id: groupId, name: "Baking club", member_count: 2, admin_count: 1, my_role: null },
    { id: choirId, name: "Choir", member_count: 5, admin_count: 1, my_role: null },
    { id: "33333333-3333-4333-8333-333333333333", name: "Chess club", member_count: 3, admin_count: 1, my_role: null },
  ] }));
  let fail = true;
  await page.route(`${supabaseURL}/rest/v1/rpc/platform_admin_add_group_member`, (route) => {
    if (fail) {
      fail = false;
      return route.fulfill({ status: 400, json: { code: "P0001", message: "This person is already a member of this group." } });
    }
    additions.push(route.request().postDataJSON());
    return route.fulfill({ status: 204 });
  });
  await page.goto("/platform/users");
  await page.getByRole("button", { name: "Robin Park", exact: true }).click();
  await page.getByRole("button", { name: "Add Robin Park to a group" }).click();
  const dialog = page.getByRole("dialog", { name: "Add to group" });
  const group = dialog.getByRole("combobox", { name: "Group" });
  // Groups the account already belongs to are not offered.
  await expect(group.locator("option")).toHaveText(["Chess club", "Choir"]);
  // The list narrows as the admin types, keeping a visible group selected.
  const search = dialog.getByRole("searchbox", { name: "Search groups" });
  await search.fill("zzz");
  await expect(dialog.getByText("No groups match your search.")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Add to group" })).toBeDisabled();
  await search.fill("CHO");
  await expect(group.locator("option")).toHaveText(["Choir"]);
  await expect(group).toHaveValue(choirId);
  await dialog.getByRole("radio", { name: "Group admin" }).check();
  await dialog.getByRole("button", { name: "Add to group" }).click();
  await expect(dialog.getByRole("alert")).toContainText("This person is already a member of this group.");
  await dialog.getByRole("button", { name: "Add to group" }).click();
  await expect(dialog).toHaveCount(0);
  expect(additions).toEqual([{ p_group_id: choirId, p_user_id: otherId, p_role: "admin" }]);
  await expect(page.getByRole("table", { name: "All users (platform admin)" })).toContainText("Choir · Admin");
  expect(listRequests).toBe(2);
});

test("ordinary accounts cannot see or request the platform users list", async ({ page }) => {
  await configure(page);
  let listRequests = 0;
  page.on("request", (request) => {
    if (/\/rpc\/get_platform_(users|groups)/.test(request.url())) listRequests++;
  });
  await page.goto("/dashboard");
  await expect(page.getByRole("button", { name: "Account (alex@example.com)" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "All users (platform admin)" })).toHaveCount(0);
  await expect(page.getByLabel("Platform administration", { exact: true })).toHaveCount(0);
  for (const path of ["/platform/users", "/platform/groups"]) {
    await page.goto(path);
    await expect(page.getByRole("heading", { name: "Access denied" })).toBeVisible();
    await expect(page.getByRole("table")).toHaveCount(0);
    await expect(page.getByLabel("Platform administration", { exact: true })).toHaveCount(0);
  }
  expect(listRequests).toBe(0);
});

for (const locale of ["en", "fi"] as const) {
  test(`platform administration has its own menu and separate views (${locale}) @mobile`, async ({ page }) => {
    await configure(page, true);
    await page.addInitScript((value) => localStorage.setItem("openjury:locale", value), locale);
    const menuLabel = locale === "fi" ? "Alustan ylläpito" : "Platform administration";
    const groupsLabel = locale === "fi" ? "Ryhmät" : "Groups";
    const usersLabel = locale === "fi" ? "Käyttäjät" : "Users";
    let groupsRequested = 0;
    let usersRequested = 0;
    page.on("request", (request) => {
      if (request.url().includes("/rpc/get_platform_groups")) groupsRequested++;
      if (request.url().includes("/rpc/get_platform_users")) usersRequested++;
    });
    await page.goto("/dashboard");
    const trigger = page.getByTitle(menuLabel, { exact: true });
    await expect(trigger).toBeVisible();
    await expect(page.getByRole("table", { name: /platform admin|alustan ylläpitäjä|palvelun ylläpitäjä/ })).toHaveCount(0);
    expect(groupsRequested).toBe(0);
    expect(usersRequested).toBe(0);
    await trigger.click();
    const menu = page.getByRole("navigation", { name: menuLabel });
    await expect(menu.getByRole("link", { name: groupsLabel, exact: true })).toHaveAttribute("href", "/platform/groups");
    await expect(menu.getByRole("link", { name: usersLabel, exact: true })).toHaveAttribute("href", "/platform/users");
    await page.keyboard.press("Escape");
    await expect(menu).not.toBeVisible();
    await expect(trigger).toBeFocused();
    await trigger.click();
    await menu.getByRole("link", { name: usersLabel, exact: true }).click();
    await expect(page).toHaveURL(/\/platform\/users$/);
    await expect(page.getByRole("heading", { name: usersLabel, exact: true })).toBeVisible();
    await expect(page.getByRole("table")).toContainText("robin@example.com");
    await expect(page.getByRole("table")).toHaveCount(1);
    expect(groupsRequested).toBe(0);
    expect(usersRequested).toBe(1);
    await trigger.click();
    await expect(menu.getByRole("link", { name: usersLabel, exact: true })).toHaveAttribute("aria-current", "page");
    await menu.getByRole("link", { name: groupsLabel, exact: true }).click();
    await expect(page).toHaveURL(/\/platform\/groups$/);
    await expect(page.getByRole("heading", { name: groupsLabel, exact: true })).toBeVisible();
    await expect(page.getByText(locale === "fi" ? "Ryhmiä ei ole vielä olemassa." : "No groups exist yet.")).toBeVisible();
    await expect(page.getByText("robin@example.com")).toHaveCount(0);
    expect(groupsRequested).toBe(1);
    expect(usersRequested).toBe(1);
    await trigger.click();
    await page.getByRole("button", { name: locale === "fi" ? "Tili (alex@example.com)" : "Account (alex@example.com)" }).click();
    await expect(menu).not.toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
}

test("platform access checks fail closed without requesting either list", async ({ page }) => {
  await configure(page, true);
  let listRequests = 0;
  page.on("request", (request) => {
    if (/\/rpc\/get_platform_(users|groups)/.test(request.url())) listRequests++;
  });
  for (const failure of ["error", "invalid", "network"]) {
    await page.route(`${supabaseURL}/rest/v1/rpc/is_platform_admin`, (route) =>
      failure === "network" ? route.abort() : route.fulfill({
        status: failure === "error" ? 500 : 200,
        json: failure === "error" ? { message: "Unavailable" } : "true",
      }));
    for (const path of ["/platform/groups", "/platform/users"]) {
      await page.goto(path);
      await expect(page.getByRole("heading", { name: "Access denied" })).toBeVisible();
      await expect(page.getByLabel("Platform administration", { exact: true })).toHaveCount(0);
      await expect(page.getByRole("table")).toHaveCount(0);
    }
  }
  expect(listRequests).toBe(0);
});

test("platform views do not load private data while authorization is pending", async ({ page }) => {
  await configure(page, true);
  let release: (() => void) | undefined;
  let listRequests = 0;
  await page.route(`${supabaseURL}/rest/v1/rpc/is_platform_admin`, async (route) => {
    await new Promise<void>((resolve) => { release = resolve; });
    await route.fulfill({ json: false });
  });
  page.on("request", (request) => {
    if (/\/rpc\/get_platform_(users|groups)/.test(request.url())) listRequests++;
  });
  await page.goto("/platform/users");
  await expect(page.getByRole("status")).toHaveText("Checking access…");
  await expect(page.getByLabel("Platform administration", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("table")).toHaveCount(0);
  expect(listRequests).toBe(0);
  await expect.poll(() => !!release).toBe(true);
  release!();
  await expect(page.getByRole("heading", { name: "Access denied" })).toBeVisible();
  expect(listRequests).toBe(0);
});

test("signed-out visitors cannot see platform views or request their data", async ({ page }) => {
  await configure(page, true);
  await page.addInitScript(() => localStorage.removeItem("sb-foundation-auth-token"));
  let platformRequests = 0;
  page.on("request", (request) => {
    if (/\/rpc\/(is_platform_admin|get_platform_users|get_platform_groups)/.test(request.url())) platformRequests++;
  });
  for (const path of ["/platform/groups", "/platform/users"]) {
    await page.goto(path);
    await expect(page.getByRole("heading", { name: "Sign in to OpenJury" })).toBeVisible();
    await expect(page.getByRole("table")).toHaveCount(0);
    await expect(page.getByLabel("Platform administration", { exact: true })).toHaveCount(0);
  }
  expect(platformRequests).toBe(0);
});

test("revoking platform access removes the menu and current view on focus", async ({ page }) => {
  await configure(page, true);
  let admin = true;
  await page.route(`${supabaseURL}/rest/v1/rpc/is_platform_admin`, (route) => route.fulfill({ json: admin }));
  await page.goto("/platform/users");
  await expect(page.getByRole("table")).toContainText("robin@example.com");
  admin = false;
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.getByRole("heading", { name: "Access denied" })).toBeVisible();
  await expect(page.getByLabel("Platform administration", { exact: true })).toHaveCount(0);
  await expect(page.getByText("robin@example.com")).toHaveCount(0);
});

test("platform users pagination requests batches of 100 and allows returning to previous users", async ({ page }) => {
  await configure(page, true);
  const offsets: number[] = [];
  await page.route(`${supabaseURL}/rest/v1/rpc/get_platform_users`, (route) => {
    const offset = route.request().postDataJSON().p_offset;
    offsets.push(offset);
    return route.fulfill({ json: offset === 100 ? [] : Array.from({ length: 100 }, (_, index) => ({
      id: `account-${index}`, email: `person${index}@example.com`, display_name: null,
      created_at: createdAt, last_active_at: null, groups: [],
    })) });
  });
  await page.goto("/platform/users");
  await expect(page.getByRole("table", { name: "All users (platform admin)" }).getByRole("row")).toHaveCount(101);
  await page.getByRole("button", { name: "Next users" }).click();
  await expect(page.getByText("Page 2", { exact: true })).toBeVisible();
  await expect(page.getByText("No users on this page.")).toBeVisible();
  await page.getByRole("button", { name: "Previous users" }).click();
  await expect(page.getByText("Page 1", { exact: true })).toBeVisible();
  await expect(page.getByRole("table", { name: "All users (platform admin)" }).getByRole("row")).toHaveCount(101);
  expect(offsets).toEqual([0, 100, 0]);
});

test("activity recording is throttled across navigation and failures do not affect authentication", async ({ page }) => {
  await configure(page);
  let activity = 0;
  await page.route(`${supabaseURL}/rest/v1/rpc/record_my_activity`, (route) => {
    activity++;
    return route.fulfill({ status: 500, json: { message: "Activity unavailable" } });
  });
  await page.goto("/dashboard");
  await expect.poll(() => activity).toBe(1);
  await page.getByRole("button", { name: /^Account/ }).click();
  await page.getByRole("link", { name: "Profile", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Account details" })).toBeVisible();
  await page.evaluate(() => {
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("pageshow"));
  });
  await expect(page.getByRole("button", { name: "Delete your account", exact: true })).toBeVisible();
  expect(activity).toBe(1);
});

test("activity says whether OpenJury runs as an installed app, and is still recorded before migration 56", async ({ page }) => {
  await configure(page);
  await page.addInitScript(() => Object.defineProperty(navigator, "standalone", { value: true }));
  const calls: unknown[] = [];
  await page.route(`${supabaseURL}/rest/v1/rpc/record_my_activity`, (route) => {
    const body = route.request().postDataJSON();
    calls.push(body);
    return "p_app" in body ? route.fulfill({ status: 404, json: { code: "PGRST202", message: "Function not found" } })
      : route.fulfill({ status: 204 });
  });
  await page.goto("/dashboard");
  await expect.poll(() => calls).toEqual([{ p_app: true }, {}]);
});

test("revoked platform administration clears users and hides the list", async ({ page }) => {
  await configure(page, true);
  let admin = true;
  let listRequests = 0;
  await page.route(`${supabaseURL}/rest/v1/rpc/is_platform_admin`, (route) => route.fulfill({ json: admin }));
  await page.route(`${supabaseURL}/rest/v1/rpc/get_platform_users`, (route) => {
    listRequests++;
    return route.fulfill({ json: Array.from({ length: 100 }, (_, index) => ({
      id: `account-${index}`, email: `person${index}@example.com`, display_name: null,
      created_at: createdAt, last_active_at: null, groups: [],
    })) });
  });
  await page.goto("/platform/users");
  await expect(page.getByRole("table", { name: "All users (platform admin)" })).toContainText("person0@example.com");
  admin = false;
  await page.getByRole("button", { name: "Next users" }).click();
  await expect(page.getByRole("heading", { name: "All users (platform admin)" })).toHaveCount(0);
  await expect(page.getByText("person0@example.com", { exact: true })).toHaveCount(0);
  expect(listRequests).toBe(1);
});

test("demo profile deletion is unavailable and never calls the backend @mobile", async ({ page }) => {
  test.setTimeout(120_000);
  await page.route("**/runtime-config.js", (route) => route.fulfill({
    contentType: "application/javascript", body: "window.__OPENJURY_CONFIG__ = {};",
  }));
  let deletions = 0;
  await page.route("**/api/account", (route) => { deletions++; return route.abort(); });
  await page.goto("/profile");
  await page.getByRole("button", { name: "Delete your account", exact: true }).click({ timeout: 60_000 });
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("no backend storage to delete");
  await expect(dialog.getByRole("button", { name: "Confirm permanent deletion" })).toBeDisabled();
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  expect(deletions).toBe(0);
});
