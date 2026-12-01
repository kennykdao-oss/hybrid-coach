import { defineConfig } from "vitest/config";
// Markdown files are bundled as text by wrangler ([[rules]] Text); mirror that in tests.
const md = { name: "md-as-text", transform(code: string, id: string) { return id.endsWith(".md") ? { code: `export default ${JSON.stringify(code)};`, map: null } : null; } };
export default defineConfig({ plugins: [md], test: { include: ["test/**/*.test.ts"], environment: "node" } });
