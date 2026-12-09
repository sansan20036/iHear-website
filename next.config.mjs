const htmlRoutes = [
  ["about", "about.html"],
  ["programs", "programs.html"],
  ["impact", "impact.html"],
  ["submit-bio", "submit-bio.html"],
  ["stories", "stories.html"],
  ["get-involved", "get-involved.html"],
  ["academy", "academy.html"],
  ["donate", "donate.html"],
  ["resources", "resources.html"],
  ["faq", "faq.html"],
  ["contact", "contact.html"],
  ["events", "events.html"],
  ["privacy", "privacy.html"],
];

// /reflection (the tutors' lesson-reflection form, 2026-12-09) is a short link now: managed in
// /admin/links, built in at lib/short-links-types.ts (REFLECTION_FORM_URL) for when the database
// row is missing or unreachable, and answered by app/[publicPage]/route.ts. No redirect here may
// take a short link's name: a rule in this file would answer before the short link is read.

/** @type {import('next').NextConfig} */
const nextConfig = {
  turbopack: {
    root: process.cwd(),
  },
  // The privacy policy's sources and template are read only while building (scripts/privacy-policy.mjs).
  // Some routes trace the whole project folder, so keep them out of every server bundle.
  outputFileTracingExcludes: {
    "/**": ["./content/privacy-policy/**", "./privacy.html"],
  },
  // Sharp loads its platform-specific libvips package dynamically. Include the
  // installed @img runtime files in media API functions so Vercel's output
  // tracing cannot omit the Linux shared library.
  outputFileTracingIncludes: {
    "/": ["./.private/index.html"],
    "/[publicPage]": ["./.private/*.html"],
    "/team": ["./.private/team.html"],
    "/academy/courses": ["./.private/academy/index.html"],
    "/academy/courses/zh": ["./.private/academy/zh/index.html"],
    "/api/academy-content/preview": ["./.private/academy/index.html", "./.private/academy/zh/index.html"],
    "/api/site-media/[slot]": ["./node_modules/@img/**/*"],
    "/api/media-galleries/[id]": ["./node_modules/@img/**/*"],
  },
  async redirects() {
    return [
      { source: "/index.html", destination: "/", permanent: true },
      { source: "/academy/index.html", destination: "/academy", permanent: true },
      { source: "/academy/en", destination: "/academy/courses?entry=official", permanent: false },
      { source: "/academy/en/index.html", destination: "/academy/courses?entry=official", permanent: false },
      { source: "/academy/courses/index.html", destination: "/academy/courses?entry=official", permanent: true },
      { source: "/academy/courses/zh/index.html", destination: "/academy/courses/zh?entry=official", permanent: true },
      ...htmlRoutes.map(([source, destination]) => ({
        source: `/${destination}`,
        destination: `/${source}`,
        permanent: true,
      })),
    ];
  },
  // Course HTML is served by request-time routes that read the published Academy
  // content; /academy remains the separate CMS introduction. No static HTML
  // rewrite may bypass the published prices.
};

export default nextConfig;
