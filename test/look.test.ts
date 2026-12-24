import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
const read = (f: string) => readFileSync(new URL("../public/" + f, import.meta.url), "utf8");
const html = read("index.html"), css = read("app.css");

it("theme script loads before the stylesheet and is not deferred", () => {
  expect(html.indexOf('<script src="/theme.js"></script>')).toBeGreaterThan(-1);
  expect(html.indexOf("/theme.js")).toBeLessThan(html.indexOf("/app.css"));
});
it("dark colours come from the chosen theme, not only the phone setting", () => {
  expect(css).toContain(':root[data-theme="dark"]');
  expect(css).not.toContain("prefers-color-scheme");
});
