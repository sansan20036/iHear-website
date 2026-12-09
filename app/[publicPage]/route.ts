import { PUBLIC_PAGES, servePublicPage } from "../../lib/public-page";
import { serveShortLink } from "../../lib/short-links-public";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export async function GET(request: Request, context: { params: Promise<{ publicPage: string }> }) {
  const page = (await context.params).publicPage;
  // The site's own pages always come first; any other name may be a short link (/admin/links).
  if (PUBLIC_PAGES.includes(`/${page}`)) return servePublicPage(request, `/${page}`);
  return serveShortLink(request, [page]);
}
