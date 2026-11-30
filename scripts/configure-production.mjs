import { readFile, writeFile } from "node:fs/promises";

const placeholder = "00000000-0000-0000-0000-000000000000";
const databaseId = process.env.WORKBOOK_DB_ID;
const audience = process.env.ACCESS_AUDIENCE;
const team = process.env.ACCESS_TEAM_DOMAIN;
const appAddress = process.env.WORKBOOK_APP_URL;

if (!databaseId || databaseId === placeholder ||
    !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(databaseId)) {
  throw new Error("Set WORKBOOK_DB_ID to the production D1 database ID");
}
if (!team || !/^https:\/\/[\da-z-]+\.cloudflareaccess\.com$/i.test(team) ||
    !audience || !/^[\da-f]{64}$/i.test(audience)) {
  throw new Error("Set the Cloudflare Access team origin and application audience");
}

const app = new URL(appAddress ?? "http://localhost");
if (app.protocol !== "https:" || app.username || app.password || app.pathname !== "/" ||
    app.search || app.hash || /(^|\.)github\.io$/i.test(app.hostname)) {
  throw new Error("Set WORKBOOK_APP_URL to the protected Worker HTTPS origin");
}

const configuration = new URL("../wrangler.jsonc", import.meta.url);
const source = await readFile(configuration, "utf8");
if (source.split(placeholder).length !== 2) {
  throw new Error("Expected one D1 placeholder in wrangler.jsonc");
}
await writeFile(configuration, source.replace(placeholder, databaseId));
