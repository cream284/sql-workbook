import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";

const source = new URL("../pages/", import.meta.url);
const output = new URL("../dist/pages/", import.meta.url);
const configuredUrl = process.env.WORKBOOK_APP_URL?.trim();
let action = '<p class="pending">학습 사이트를 준비하고 있습니다.</p>';

if (configuredUrl) {
  const url = new URL(configuredUrl);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash ||
      /(^|\.)github\.io$/i.test(url.hostname)) {
    throw new Error("WORKBOOK_APP_URL must be an HTTPS URL for the protected application");
  }
  const href = url.href.replaceAll("&", "&amp;").replaceAll('"', "&quot;");
  action = `<a class="action" href="${href}">학습 시작 <span aria-hidden="true">→</span></a>`;
}

const html = await readFile(new URL("index.html", source), "utf8");
await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
await writeFile(new URL("index.html", output), html.replace("<!-- APP_LINK -->", () => action));
await copyFile(new URL("styles.css", source), new URL("styles.css", output));
await writeFile(new URL(".nojekyll", output), "");
