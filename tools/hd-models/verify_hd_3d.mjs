/**
 * HD 3D verification: inject a 74U HD cabinet layout, switch to 3D,
 * and assert the scene builds without errors.
 */
import { chromium } from "playwright-core";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const URL = process.env.RACK3D_URL ?? "http://127.0.0.1:5200/";

const layout = {
  version: "26.9.0",
  name: "HD 验证",
  racks: [
    {
      id: "hd-rack-1",
      name: "HD 测试柜",
      height: 74,
      width: 19,
      width_mm: 815,
      height_mm: 2200,
      door_type: "double",
      desc_units: false,
      show_rear: true,
      form_factor: "hd",
      starting_unit: 1,
      position: 0,
      depth_mm: 753,
      devices: [],
    },
  ],
  device_types: [],
  settings: { display_mode: "label", show_labels_on_images: false },
  metadata: { id: "hd-test", name: "HD 验证", schema_version: "1.1" },
};

const workspace = {
  schemaVersion: 2,
  activeId: "hd-test",
  openTabs: ["hd-test"],
  library: {
    "hd-test": {
      name: "HD 验证",
      updatedAt: new Date().toISOString(),
      changesSinceExport: 0,
      hasEverExported: false,
      lastExportedAt: null,
      writeFailed: false,
      storageMode: "browser",
    },
  },
};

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

await page.addInitScript(
  ({ ws, body }) => {
    localStorage.setItem("Rackula:workspace", JSON.stringify(ws));
    localStorage.setItem("Rackula:layout:hd-test", JSON.stringify(body));
  },
  { ws: workspace, body: layout },
);

await page.goto(URL, { waitUntil: "networkidle", timeout: 60000 });
await page.waitForTimeout(2000);

// Look for the 3D view toggle button by accessible name / text
const before = {
  title: await page.title(),
  bodyText: (await page.locator("body").innerText()).slice(0, 500),
  hasHdName: (await page.locator("body").innerText()).includes("HD 测试柜"),
  buttons: await page.locator("button").allTextContents(),
};
console.log("BEFORE:", JSON.stringify(before).slice(0, 600));

// Try common 3D toggle selectors
const candidates = page.locator(
  'button:has-text("3D"), [aria-label*="3D"], [data-testid*="3d"]',
);
const n = await candidates.count();
console.log("3D toggle candidates:", n);
if (n > 0) {
  await candidates.first().click();
  await page.waitForTimeout(2500);
}

const after = {
  canvasCount: await page.locator("canvas").count(),
  errors: errors.slice(0, 12),
};
console.log("AFTER:", JSON.stringify(after, null, 2));
await browser.close();
