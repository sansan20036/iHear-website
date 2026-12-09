import { notFound, redirect } from "next/navigation";

import { findShortLink, queryFromSearchParams, shortLinkLocation } from "../../../lib/short-links-public";
import { ShortLinksUnavailableError } from "../../../lib/short-links-store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// /<name>/<link>: a second-level short link (/admin/links). Every top-level folder of the site
// (academy, admin, api, classroom, team, …) has its own route, which Next.js always prefers. A page
// rather than a route handler, so that a miss shows the site's own "page not found" (app/not-found.tsx)
// exactly as every unknown two-level address did before short links existed.
export default async function SecondLevelShortLink({ params, searchParams }: {
  params: Promise<{ publicPage: string; sub: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<never> {
  const { publicPage, sub } = await params;
  const { result, degraded } = await findShortLink([publicPage, sub]);
  // A temporary 307, as for the first level; dynamic pages are sent with no-store.
  if (result.kind === "redirect") redirect(shortLinkLocation(result.target, queryFromSearchParams(await searchParams)));
  // Without the saved links a missing name may still exist: an error (500), never "not found".
  if (degraded) throw new ShortLinksUnavailableError();
  notFound();
}
