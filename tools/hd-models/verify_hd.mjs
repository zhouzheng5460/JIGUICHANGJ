/**
 * HD feature browser smoke test.
 * Connects to an already-running dev server on 5200.
 */
import { chromium } from "playwright-core";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const URL = process.env.RACK3D_URL ?? "http://127.0.0.1:5200/";

const browser = await chromium.launch({
  executablePath: EDGE,
  headless: true,
  args: ["--no-sandbox", "--disable-gpu-sandbox"],
});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on("console", (m) => {
  if (m.type() === "error") errors.push(m.text());
});
page.on("pageerror", (e) => errors.push("PAGEERROR: " + e.message));

await page.goto(URL, { waitUntil: "networkidle", timeout: 60000 });
await page.waitForTimeout(2500);

const result = {
  title: await page.title(),
  hasCanvas: (await page.locator("canvas").count()) > 0,
  bodyText: (await page.locator("body").innerText()).slice(0, 300),
  errors: errors.slice(0, 10),
};

console.log(JSON.stringify(result, null, 2));
await browser.close();
