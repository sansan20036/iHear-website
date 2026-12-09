// Short links (2026-12-10): no short link may ever take a route of the site. Every top-level name the
// site answers (app/ folders, public pages, the files the build puts in public/, the redirects in
// next.config.mjs, proxy.ts and vercel.json) must be in SHORT_LINKS_RESERVED_SLUGS; a new route that
// is missing from it fails here.
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, test } from "vitest";

import { PUBLIC_PAGES } from "../lib/public-page";
import { SHORT_LINKS_RESERVED_SLUGS, isReservedShortLinkSlug, shortLinkPathCanMatch, validShortLinkSlug } from "../lib/short-links-types";

const read = file => readFile(file, "utf8");
// "/about.html" -> "about"; "/academy/:path*" -> "academy"; "/(.*)" -> null
const firstName = source => {
  const first = source.replace(/^\//, "").split("/")[0].replace(/\.[a-z0-9]+$/i, "").toLowerCase();
  return /^[a-z0-9-]+$/.test(first) ? first : null;
};
const unreserved = names => [...new Set(names.filter(Boolean))].filter(name => validShortLinkSlug(name) && !isReservedShortLinkSlug(name)).sort();

describe("short links never take a route of the site", () => {
  test("every top-level folder and route of app/", async () => {
    const entries = await readdir("app", { withFileTypes: true });
    const folders = entries.filter(entry => entry.isDirectory() && !/^[[(_@]/.test(entry.name)).map(entry => entry.name);
    expect(folders.length).toBeGreaterThan(4);
    expect(unreserved(folders)).toEqual([]);
    // [publicPage] is the only top-level dynamic folder, and it holds exactly the page route and the second level.
    expect(entries.filter(entry => entry.isDirectory() && /^\[/.test(entry.name)).map(entry => entry.name)).toEqual(["[publicPage]"]);
    const inside = (await readdir("app/[publicPage]", { recursive: true })).map(name => name.replace(/\\/g, "/")).sort();
    expect(inside).toEqual(["[sub]", "[sub]/page.ts", "route.ts"]);
  });

  test("every public page", () => {
    expect(unreserved(PUBLIC_PAGES.map(firstName))).toEqual([]);
    for (const page of PUBLIC_PAGES.filter(page => page !== "/")) expect(shortLinkPathCanMatch([page.slice(1)])).toBe(false);
  });

  test("every file and folder the build puts at the top of public/", async () => {
    const source = await read("scripts/prepare-public.mjs");
    const list = name => JSON.parse(`[${new RegExp(`const ${name} = \\[([^\\]]*)\\]`).exec(source)[1].replace(/'/g, "\"").replace(/,\s*$/, "")}]`);
    const htmlFiles = list("htmlFiles");
    const passthrough = list("passthroughFiles");
    expect(htmlFiles).toContain("privacy.html");
    expect(passthrough).toContain("favicon.ico");
    expect(source).toMatch(/copyDir\(path\.join\(root, "assets"\), path\.join\(publicDir, "assets"\)\)/);
    const academy = await read("scripts/prepare-academy.mjs");
    expect(academy).toMatch(/path\.join\(publicDir, "academy", "courses"\)/);
    expect(unreserved([...htmlFiles, ...passthrough, "assets", "academy"].map(name => firstName(`/${name}`)))).toEqual([]);
    // After a local build, the folder itself too.
    if (existsSync("public")) expect(unreserved((await readdir("public")).map(name => firstName(`/${name}`)))).toEqual([]);
  });

  test("every redirect in next.config.mjs, the proxy's paths and the header rules in vercel.json", async () => {
    const nextConfig = (await import("../next.config.mjs")).default;
    const redirects = await nextConfig.redirects();
    expect(unreserved(redirects.map(rule => firstName(rule.source)))).toEqual([]);
    const proxy = await read("proxy.ts");
    const matcher = /matcher:\s*\[([^\]]*)\]/.exec(proxy)?.[1] ?? "";
    expect(unreserved([...matcher.matchAll(/"([^"]+)"/g)].map(match => firstName(match[1])))).toEqual([]);
    const vercel = JSON.parse(await read("vercel.json"));
    expect(unreserved([...(vercel.headers ?? []), ...(vercel.redirects ?? []), ...(vercel.rewrites ?? [])].map(rule => firstName(rule.source)))).toEqual([]);
  });

  test("the reserved names are themselves valid names (so the check can never be skipped by their form)", () => {
    for (const name of SHORT_LINKS_RESERVED_SLUGS) expect(validShortLinkSlug(name), name).toBe(true);
  });
});
