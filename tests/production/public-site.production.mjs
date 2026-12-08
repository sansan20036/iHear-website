import { readFile } from "node:fs/promises";
import { expect, test as base } from "@playwright/test";
import { installReadOnlyGuard, productionOrigin, cmsPages, academyPages } from "./read-only.mjs";
import { assertResourceRendering } from "./resource-rendering.mjs";

const test = base.extend({
  inspection: [async ({ context, page }, use, testInfo) => {
    const blocked = [], failures = [], scriptErrors = [];
    await installReadOnlyGuard(context, blocked);
    page.on("pageerror", error => scriptErrors.push(error.message));
    page.on("response", response => {
      const url = new URL(response.url());
      if (url.origin === productionOrigin && response.status() >= 400) {
        failures.push({ path: url.pathname, status: response.status() });
      }
    });
    page.on("requestfailed", request => {
      const url = new URL(request.url());
      const error = request.failure()?.errorText;
      if (url.origin === productionOrigin && error !== "net::ERR_ABORTED") failures.push({ path: url.pathname, error });
    });
    try {
      await use({ blocked, failures, scriptErrors });
      expect(blocked, "Read-only guard blocked unexpected traffic").toEqual([]);
      expect(failures, "Production returned HTTP errors").toEqual([]);
      expect(scriptErrors, "Uncaught page JavaScript errors").toEqual([]);
    } finally {
      await testInfo.attach("inspection-diagnostics", {
        body: Buffer.from(JSON.stringify({ blocked, failures, scriptErrors }, null, 2)),
        contentType: "application/json",
      });
    }
  }, { auto: true }],
});

const adminControls = [
  ".ihear-inline-edit-button", ".site-media-edit", ".site-theme-trigger",
  ".ihear-layout-trigger", ".gallery-manage", "[data-resource-manage]",
  "[data-team-toggle]", "[data-team-add]", "[data-team-sort-az]",
  "[data-team-drag]", 'a[href^="/admin"]',
  ".academy-edit-trigger", ".academy-admin-toolbar", "#academy-content-editor", "body[data-academy-admin]",
].map(selector => `${selector}:visible`).join(", ");

function responseFor(page, pathname) {
  return page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.origin === productionOrigin && url.pathname === pathname && response.request().method() === "GET";
  }, { timeout: 45_000 });
}

async function inspectImages(page) {
  // Scrolling triggers normal lazy loading and reveal animations without submitting anything.
  await page.evaluate(async () => {
    const nextFrame = () => new Promise(resolve => { requestAnimationFrame(() => requestAnimationFrame(resolve)); });
    for (let y = 0; y < document.documentElement.scrollHeight; y += Math.max(200, innerHeight * 0.8)) {
      window.scrollTo(0, y);
      await nextFrame();
    }
  });
  const images = page.locator('img[src]:not([src=""]), img[srcset]');
  // Include images whose onerror handler hid them, but exclude deliberately hidden defaults.
  await expect.poll(() => images.evaluateAll(nodes => nodes.filter(img => {
    const box = img.getBoundingClientRect();
    return box.width > 0 && box.height > 0;
  }).filter(img => !img.complete || img.naturalWidth === 0)
    .map(img => ({ alt: img.alt, src: img.currentSrc || img.src }))), {
    timeout: 30_000, message: "Displayed photos and video covers must finish loading",
  }).toEqual([]);
  expect(await images.count(), "Page should contain images").toBeGreaterThan(0);
}

for (const route of cmsPages) {
  test(`${route} visitor content, images, links and layout`, async ({ page }, testInfo) => {
    const required = ["/api/auth/session"];
    await page.addInitScript(() => {
      window.staleFirstPaintText = [];
      window.publishedPaintSamples = 0;
      let seed;
      const sample = () => {
        const node = document.getElementById("ihear-published-content");
        if (!seed && node) seed = JSON.parse(node.textContent);
        if (seed) {
          window.publishedPaintSamples += 1;
          document.querySelectorAll("[data-editable-content], [data-published-metric]").forEach(element => {
            // Streaming HTML can paint between an opening tag and its text.
            // An unparsed empty node is not a stale value; once parsing ends,
            // the normal content assertion below still rejects missing text.
            if (document.readyState === "loading" && !element.childNodes.length) return;
            const scope = element.dataset.editablePage || seed.page;
            const key = element.dataset.editableContent;
            const expected = element.hasAttribute("data-published-metric") ? seed.metricText[element.dataset.publishedMetric]?.en : seed.store.locales.en.pages[scope]?.[key];
            if (expected == null) return;
            const actual = Array.from(element.childNodes).filter(child => child.nodeType === Node.TEXT_NODE).map(child => child.nodeValue).join("").trim();
            if (actual !== expected.trim() && window.staleFirstPaintText.length < 20) window.staleFirstPaintText.push({ key: key || element.dataset.publishedMetric, actual, expected });
          });
        }
        requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
    });
    if (route === "/team") {
      await page.addInitScript(() => {
        window.teamFirstPaintCounts = [];
        const sample = () => {
          const node = document.querySelector('[data-editable-content="team.ts1.b"]');
          if (node) window.teamFirstPaintCounts.push(node.textContent);
          requestAnimationFrame(sample);
        };
        requestAnimationFrame(sample);
      });
    }
    if (["/", "/impact", "/team"].includes(route)) required.push("/api/site-media");
    if (route === "/team") required.push("/api/team-profiles");
    if (route === "/resources") required.push("/api/resources");
    if (["/", "/programs", "/impact"].includes(route)) required.push("/api/media-galleries");
    const responses = await Promise.all([
      page.goto(route, { waitUntil: "load" }),
      ...required.map(pathname => responseFor(page, pathname)),
    ]);
    for (const response of responses) expect(response?.status(), response?.url()).toBe(200);
    expect(new URL(page.url()).pathname).toBe(route);
    await expect(page.locator("main")).toBeVisible();
    await expect(page.locator("h1")).toHaveCount(1);
    await expect(page.locator("h1")).toBeVisible();
    await expect(page.locator("h1")).not.toHaveText("");
    const session = await responses[1].json();
    expect(session?.user, "Fresh inspection context must remain signed out").toBeFalsy();

    const contentResponse = await page.request.get(`/api/content/get?page=${encodeURIComponent(route)}`);
    expect(contentResponse.status()).toBe(200);
    const content = await contentResponse.json();
    const snapshot = JSON.parse(await page.locator("#ihear-published-content").textContent());
    expect(snapshot.store.locales).toEqual(content.locales);
    await expect.poll(() => page.evaluate(() => window.publishedPaintSamples)).toBeGreaterThan(0);
    expect(await page.evaluate(() => window.staleFirstPaintText), "No old text or counters may appear at a paint").toEqual([]);
    if (route === "/") {
      const metrics = await page.request.get("/api/site-metrics");
      expect(metrics.status()).toBe(200);
      expect(snapshot.metrics).toEqual((await metrics.json()).metrics);
      // The online classroom entries follow the release switch of the deployed code: none
      // before the staff acceptance passes; after it the header's entry (one for wide screens,
      // one inside the phone menu, both added by the header script) and the footer link.
      const { released } = JSON.parse(await readFile(new URL("../../data/classroom-entry.json", import.meta.url), "utf8"));
      await expect(page.locator('a[href="/classroom"]'), "Classroom entries must follow data/classroom-entry.json").toHaveCount(released === true ? 3 : 0);
    }
    await expect.poll(() => page.locator("[data-editable-content]").evaluateAll((nodes, { content, route }) => nodes.flatMap(node => {
      const scope = node.dataset.editablePage || route;
      const expected = content.locales.en.pages[scope]?.[node.dataset.editableContent];
      if (expected == null) return [];
      const actual = Array.from(node.childNodes).filter(child => child.nodeType === Node.TEXT_NODE).map(child => child.nodeValue).join("").trim();
      return actual === expected.trim() ? [] : [{ key: node.dataset.editableContent, actual, expected }];
    }), { content, route }), { message: "Displayed text must match currently published content" }).toEqual([]);

    if (route === "/team") {
      const expected = content.locales.en.pages["/team"]["team.ts1.b"];
      const seed = JSON.parse(await page.locator("#ihear-published-content").textContent());
      expect(seed.store.locales.en.pages["/team"]["team.ts1.b"]).toBe(expected);
      await expect.poll(() => page.evaluate(() => window.teamFirstPaintCounts.length)).toBeGreaterThan(0);
      expect(await page.evaluate(() => [...new Set(window.teamFirstPaintCounts)])).toEqual([expected]);
      const data = await responses[required.indexOf("/api/team-profiles") + 1].json();
      const count = data.leaders.length + data.tutors.length;
      expect(count, "Published team profiles should be present").toBeGreaterThan(0);
      await expect(page.locator("[data-profile-id]")).toHaveCount(count);
      const roster = page.locator("#roster");
      await roster.scrollIntoViewIfNeeded();
      await expect(roster).toBeVisible();
      // A populated DOM (and toBeVisible) can still be completely transparent.
      await expect(roster).toHaveCSS("opacity", "1");
    }
    if (route === "/resources") {
      const data = await responses[required.indexOf("/api/resources") + 1].json();
      expect(Array.isArray(data.items)).toBe(true);
      await expect(page.locator("[data-resource-item]")).toHaveCount(data.items.length);
      const rendered = await page.evaluate(() => ({
        topicIds: [...document.querySelectorAll("[data-resource-topic]")].map(node => node.dataset.resourceTopic),
        legacyGuides: document.querySelectorAll("[data-resource-legacy-guides]").length,
        rows: [...document.querySelectorAll("[data-resource-item]")].map(node => ({
          id: node.dataset.resourceItem,
          type: node.dataset.resourceType,
          topicId: node.closest("[data-resource-topic]")?.dataset.resourceTopic,
          title: node.querySelector("h3")?.textContent || "",
          description: node.querySelector("p")?.textContent || "",
          links: [...node.querySelectorAll("a")].map(link => ({ href: link.href, target: link.target, rel: link.rel })),
        })),
      }));
      assertResourceRendering(data, rendered);
      await expect(page.locator("[data-resource-retry]")).toBeHidden();
    }
    if (required.includes("/api/media-galleries")) {
      const data = await responses[required.indexOf("/api/media-galleries") + 1].json();
      for (const root of await page.locator("[data-media-gallery]").all()) {
        const id = await root.getAttribute("data-media-gallery");
        const gallery = data.items.find(item => item.id === id);
        expect(gallery, `Gallery ${id} should exist in the public API`).toBeDefined();
        if (gallery.items.length) {
          await expect(root).toBeVisible();
          await expect(root.locator(".gallery-frame img")).toBeVisible();
          await expect(root.locator(".gallery-frame")).not.toHaveAttribute("aria-busy", "true");
        } else {
          await expect(root).toBeHidden();
        }
      }
    }
    await expect(page.locator(".gallery-error:visible, [data-team-retry]:visible")).toHaveCount(0);
    await expect.poll(() => page.locator("[data-site-media-slot]").evaluateAll(nodes => nodes
      .filter(node => node.getBoundingClientRect().width > 0 && node.querySelector("picture"))
      .filter(node => node.dataset.siteMediaReady !== "true").map(node => node.dataset.siteMediaSlot)),
    { timeout: 30_000, message: "Image slots must resolve instead of staying blank" }).toEqual([]);
    await inspectImages(page);
    await expect(page.locator(adminControls)).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
      { message: "Page must not overflow horizontally" }).toBeLessThanOrEqual(1);
    await page.evaluate(() => window.scrollTo(0, 0));
    if (testInfo.project.use.viewport.width < 600) {
      const menu = page.locator("#navToggle");
      await menu.click();
      await expect(menu).toHaveAttribute("aria-expanded", "true");
      await expect(page.locator('#navLinks a[href="/resources"], #navLinks a[href^="/resources#"], #navLinks a[href="#resources"]')).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
        "Open mobile menu must not overflow horizontally").toBeLessThanOrEqual(1);
      await menu.click();
      await expect(menu).toHaveAttribute("aria-expanded", "false");
    }
  });
}

// Ten sessions are 10% off; NT$ and US$ prices are set separately.
// These are the prices published in the Academy CMS, not the repository's template
// defaults: the two NT$1,000 options' US$ prices were changed there to US$35 (ten
// sessions US$315) between 2026-12-06 and 2026-12-07.
const academyPrices = [
  ["TWD", "45", "highschool", "NT$800", "NT$7,200"],
  ["TWD", "45", "college", "NT$1,000", "NT$9,000"],
  ["TWD", "60", "highschool", "NT$1,000", "NT$9,000"],
  ["TWD", "60", "college", "NT$1,400", "NT$12,600"],
  ["USD", "45", "highschool", "US$25", "US$225"],
  ["USD", "45", "college", "US$35", "US$315"],
  ["USD", "60", "highschool", "US$35", "US$315"],
  ["USD", "60", "college", "US$45", "US$405"],
];

for (const route of academyPages) {
  test(`${route} complete Academy content and interactions`, async ({ page }) => {
    const lang = route.endsWith("/zh") ? "zh-Hant" : "en";
    const response = await page.goto(`${route}?entry=official`, { waitUntil: "load" });
    expect(response.status()).toBe(200);
    expect(new URL(page.url()).pathname).toBe(route);
    await expect(page.locator("html")).toHaveAttribute("lang", lang);
    await expect(page.locator("main")).toBeVisible();
    await expect(page.locator("h1")).toHaveCount(1);
    await expect(page.locator("main h1")).toBeVisible();
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", productionOrigin + route);
    for (const [language, destination] of [["en", "/academy/courses?entry=official"], ["zh-Hant", "/academy/courses/zh?entry=official"]]) {
      const links = page.locator(`a[lang="${language}"]`);
      await expect(links).toHaveCount(2);
      for (const link of await links.all()) await expect(link).toHaveAttribute("href", destination);
    }
    await expect(page.locator('input[name="currency"]:checked')).toHaveValue(lang === "zh-Hant" ? "TWD" : "USD");
    for (const [currency, minutes, tutor, single, tenSessions] of academyPrices) {
      await page.locator(`input[name="currency"][value="${currency}"]`).check();
      await page.locator(`input[name="duration"][value="${minutes}"]`).check();
      await page.locator(`input[name="tutor"][value="${tutor}"]`).check();
      for (const [plan, price] of [["single", single], ["package", tenSessions]]) {
        await page.locator(`input[name="plan"][value="${plan}"]`).check();
        await expect(page.locator("#price")).toHaveText(price);
        await expect(page.locator("#price-detail")).toContainText(lang === "zh-Hant" ? "導師" : "tutor");
      }
    }
    const faq = page.locator("#faq details").first();
    await faq.locator("summary").click();
    await expect(faq).toHaveAttribute("open", "");
    await expect(faq.locator("p")).toBeVisible();
    // Inspect the inquiry form only; never fill it in or submit it. The
    // read-only guard also blocks every request to its email endpoint.
    const inquiry = page.locator("form[data-inquiry-form]");
    await expect(inquiry).toHaveAttribute("action", "/api/academy-inquiry");
    await expect(inquiry).toHaveAttribute("data-locale", lang);
    // inquiry.js enables the fieldset; toBeEnabled would ignore <fieldset disabled>.
    await expect(inquiry.locator("fieldset")).toHaveJSProperty("disabled", false);
    await expect(inquiry.locator('button[type="submit"]')).toBeEnabled();
    for (const name of ["firstName", "email", "subject"]) await expect(inquiry.locator(`[name="${name}"]`)).toHaveAttribute("required", "");
    await expect(inquiry.locator("#inquiry-privacy")).toContainText("ihearprogram@gmail.com");
    await expect(page.locator('a[href^="mailto:"][href*="body="]')).toHaveCount(0);
    await inspectImages(page);
    await expect(page.locator(adminControls)).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), "Academy must not overflow horizontally").toBeLessThanOrEqual(1);
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect(page.locator('header a[lang="en"]')).toBeVisible();
    await expect(page.locator('header a[lang="zh-Hant"]')).toBeVisible();
  });
}

test("Academy introduction leads to course details and the inquiry form", async ({ page }) => {
  const response = await page.goto("/academy#academy", { waitUntil: "load" });
  expect(response.status()).toBe(200);
  await expect(page.locator("#academy-h")).toBeVisible();
  // The course label is editable content: expect the published text, or the repository default.
  const published = await (await page.request.get("/api/content/get?page=%2Facademy")).json();
  const slot = JSON.parse(await readFile("data/content-slots.json", "utf8")).slots.find(item => item.page === "/academy" && item.key === "academy.acad.courses");
  const courseLabel = locale => published.locales[locale]?.pages?.["/academy"]?.["academy.acad.courses"] ?? slot.values[locale];
  const courseLink = page.locator('[data-layout-link="academy.acad.courses.href"]');
  const menuToggle = page.locator("#navToggle");
  const mobileMenu = await menuToggle.isVisible();
  if (mobileMenu) await menuToggle.click();
  for (const [language, locale] of [["en", "en"], ["zhCN", "zhHans"], ["zhTW", "zhHant"]]) {
    await page.locator(`#langSwitch button[data-lang="${language}"]`).click();
    expect(courseLabel(locale), `${locale} course label`).toBeTruthy();
    await expect(courseLink).toHaveText(courseLabel(locale));
    await expect(courseLink).toHaveAttribute("href", "/academy/courses/zh?entry=official");
  }
  if (mobileMenu) await menuToggle.click();
  await courseLink.click();
  await expect(page).toHaveURL(`${productionOrigin}/academy/courses/zh?entry=official`);
  await expect(page.locator("html")).toHaveAttribute("lang", "zh-Hant");
  await expect(page.locator(".subject-grid article")).toHaveCount(3);
  await expect(page.locator("#pricing")).toBeAttached();
  await expect(page.locator("#faq details")).toHaveCount(9);
  await page.locator('.hero a.button[href="#start"]').click();
  await expect(page.locator("#start")).toBeInViewport();
  const inquiry = page.locator("form[data-inquiry-form]");
  await expect(inquiry).toBeVisible();
  await expect(inquiry).toHaveAttribute("data-locale", "zh-Hant");
  const registration = page.locator('a[href="https://forms.gle/NoTSzGmf4nW2aWPT7"]');
  await expect(registration).toHaveCount(1);
  await expect(registration).toHaveAttribute("target", "_blank");
  await expect(registration).toHaveAttribute("rel", "noopener noreferrer");
  // Inspect the form and the Google Form link only; never fill in, submit or open either.
});
