import { academyAccessDenied, academyJson, academyNoStore, validAcademyOrigin } from "../../../lib/academy-api";
import { authorizeAdminRequest } from "../../../lib/admin-auth";
import { withRateLimitHeaders } from "../../../lib/rate-limit";
import {
  ShortLinksConflictError,
  ShortLinksNotInstalledError,
  readShortLinks,
  updateShortLinks,
} from "../../../lib/short-links-store";
import {
  SHORT_LINKS_MAX_BODY_BYTES,
  SHORT_LINKS_MAX_RECORD_VERSION,
  ShortLinksValidationError,
  parseShortLinksConfig,
  type ShortLinksRecord,
} from "../../../lib/short-links-types";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// The administrators' side of /admin/links. Both reading and saving need an administrator: the
// document holds links that are switched off or not listed on any page.

function apiError(error: unknown) {
  if (error instanceof ShortLinksValidationError) {
    return academyJson({ error: error.message, code: "SHORT_LINKS_INVALID_INPUT", field: error.field, reason: error.code }, error.status);
  }
  if (error instanceof ShortLinksConflictError) {
    return academyJson({ error: error.message, code: "SHORT_LINKS_VERSION_CONFLICT" }, 409);
  }
  if (error instanceof ShortLinksNotInstalledError) {
    return academyJson({ error: "Short links are not set up in this database yet.", code: "SHORT_LINKS_NOT_INSTALLED" }, 503);
  }
  // Configuration, malformed stored data and storage failures share one safe answer.
  return academyJson({ error: "The short links are temporarily unavailable.", code: "SHORT_LINKS_UNAVAILABLE" }, 503);
}

async function readBody(request: Request): Promise<unknown> {
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?\s*$/i.test(request.headers.get("content-type") || "")) {
    throw new ShortLinksValidationError("Submit the short links as JSON.", "config", "invalid_request", 415);
  }
  const declared = request.headers.get("content-length");
  if (declared && (!/^\d+$/.test(declared) || Number(declared) > SHORT_LINKS_MAX_BODY_BYTES)) {
    throw new ShortLinksValidationError("The request is too large.", "config", "too_large", 413);
  }
  if (!request.body) throw new ShortLinksValidationError("Submit the short links as JSON.");
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > SHORT_LINKS_MAX_BODY_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw new ShortLinksValidationError("The request is too large.", "config", "too_large", 413);
      }
      chunks.push(chunk.value);
    }
    const data = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { data.set(chunk, offset); offset += chunk.byteLength; }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(data));
  } catch (error) {
    if (error instanceof ShortLinksValidationError) throw error;
    throw new ShortLinksValidationError("Submit valid UTF-8 JSON.");
  } finally { reader.releaseLock(); }
}

/** What the admin page receives: the document and its version, never the editor's identity. */
function adminView(record: ShortLinksRecord) {
  return { config: record.config, recordVersion: record.recordVersion };
}

export async function GET(request: Request) {
  try {
    const access = await authorizeAdminRequest(request);
    if ("response" in access) return await academyAccessDenied(access.response);
    return academyJson(adminView(await readShortLinks()));
  } catch (error) { return apiError(error); }
}

export async function POST(request: Request) {
  if (!validAcademyOrigin(request)) return academyJson({ error: "A same-origin request is required.", code: "ORIGIN_NOT_ALLOWED" }, 403);
  try {
    // The administrator is resolved again on every save (a disabled editor loses access at
    // once); no identity or role is read from the body.
    const access = await authorizeAdminRequest(request, { mutation: true });
    if ("response" in access) return await academyAccessDenied(access.response);
    const respond = (response: Response) => academyNoStore(withRateLimitHeaders(response, access.decision!));
    try {
      const body = await readBody(request);
      if (!body || typeof body !== "object" || Array.isArray(body)) throw new ShortLinksValidationError("Submit an object.");
      const fields = body as Record<string, unknown>;
      if (!Object.hasOwn(fields, "expectedVersion")) {
        return respond(academyJson({ error: "Reload the page before saving.", code: "SHORT_LINKS_VERSION_REQUIRED" }, 428));
      }
      if (Object.keys(fields).length !== 2 || !Object.hasOwn(fields, "config")) throw new ShortLinksValidationError("The request contains unsupported fields.");
      if (typeof fields.expectedVersion !== "number" || !Number.isSafeInteger(fields.expectedVersion)
        || fields.expectedVersion < 1 || fields.expectedVersion > SHORT_LINKS_MAX_RECORD_VERSION) {
        throw new ShortLinksValidationError("Reload the page before saving.", "expectedVersion");
      }
      const siteHosts = requestSiteHosts(request);
      const record = await updateShortLinks({
        config: parseShortLinksConfig(fields.config, { forSave: true, siteHosts }), expectedVersion: fields.expectedVersion,
        updatedBy: access.principal.email, updatedByRole: access.principal.role, siteHosts,
      });
      return respond(academyJson({ ok: true, ...adminView(record) }));
    } catch (error) { return respond(apiError(error)); }
  } catch (error) { return apiError(error); }
}

/**
 * Every host name this deployment answers on counts as the site's own when looking for loops: the
 * host the save came to, and the names Vercel gives the deployment (its own address, its branch
 * address, the project's production address), besides ihearus.org and www.ihearus.org.
 */
function requestSiteHosts(request: Request) {
  const names = [new URL(request.url).host, process.env.VERCEL_URL, process.env.VERCEL_BRANCH_URL, process.env.VERCEL_PROJECT_PRODUCTION_URL];
  return [...new Set(names.filter((name): name is string => typeof name === "string" && name.trim() !== "").map(name => name.trim().toLowerCase()))];
}

function methodNotAllowed() {
  const response = academyJson({ error: "Method not allowed.", code: "METHOD_NOT_ALLOWED" }, 405);
  response.headers.set("Allow", "GET, POST");
  return response;
}
export async function PUT() { return methodNotAllowed(); }
export async function PATCH() { return methodNotAllowed(); }
export async function DELETE() { return methodNotAllowed(); }
export async function OPTIONS() { return methodNotAllowed(); }
