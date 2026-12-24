// Dashboard files bundled into the Worker (no separate asset upload). They contain no personal data.
import indexHtml from "../public/index.html";
import appCss from "../public/app.css";
import appJs from "../public/app.js.txt";
import oauthJs from "../public/oauth.js.txt";
import themeJs from "../public/theme.js.txt";
import photosJs from "../public/photos.js.txt";
import todayJs from "../public/today.js.txt";
import swJs from "../public/sw.js.txt";
import manifest from "../public/manifest.webmanifest";
import iconSvg from "../public/icon.svg";
import icon180 from "../public/icon-180.png";

const FILES: Record<string, { body: string | ArrayBuffer; type: string }> = {
  "/app.css": { body: appCss, type: "text/css; charset=utf-8" },
  "/app.js": { body: appJs, type: "text/javascript; charset=utf-8" },
  "/theme.js": { body: themeJs, type: "text/javascript; charset=utf-8" },
  "/photos.js": { body: photosJs, type: "text/javascript; charset=utf-8" },
  "/today.js": { body: todayJs, type: "text/javascript; charset=utf-8" },
  "/sw.js": { body: swJs, type: "text/javascript; charset=utf-8" },
  "/oauth.js": { body: oauthJs, type: "text/javascript; charset=utf-8" },
  "/manifest.webmanifest": { body: manifest, type: "application/manifest+json" },
  "/icon.svg": { body: iconSvg, type: "image/svg+xml" },
  "/icon-180.png": { body: icon180, type: "image/png" },
};

export function serveStatic(path: string): Response {
  const f = FILES[path];
  if (f) return new Response(f.body, { headers: { "Content-Type": f.type, "Cache-Control": "no-cache" } });
  if (/\.[a-z0-9]+$/i.test(path)) return new Response("Not found", { status: 404 });
  // App routes ("/", "/setup") all serve the single-page app.
  return new Response(indexHtml, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache" } });
}
