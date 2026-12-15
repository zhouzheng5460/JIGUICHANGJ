/** 近景聚焦单块板卡，核对灯标签/汇总文字颜色。 */
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
import YAML from "yaml";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const BASE_URL = process.env.RACK3D_URL ?? "http://localhost:5173/";
const base = YAML.parse(
  readFileSync("C:/Users/Administrator/Desktop/layout.rackula.yaml", "utf8"),
);
const rack = JSON.parse(JSON.stringify(base.racks[0]));
rack.id = "rack-0";
rack.name = "机柜";
const layout = {
  ...base,
  metadata: { ...base.metadata, id: "text-color", name: "文字色探针" },
  racks: [rack],
};
const workspace = {
  schemaVersion: 2,
  activeId: "text-color",
  openTabs: ["text-color"],
  library: {
    "text-color": {
      name: "文字色探针",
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
const page = await browser.newPage({
  viewport: { width: 1200, height: 900 },
  deviceScaleFactor: 1,
});
await page.addInitScript(
  ({ ws, body }) => {
    localStorage.setItem("Rackula:workspace", JSON.stringify(ws));
    localStorage.setItem(
      "Rackula:layout:text-color",
      JSON.stringify({ layout: body }),
    );
  },
  { ws: workspace, body: layout },
);
await page.goto(BASE_URL, { waitUntil: "domcontentloaded", timeout: 30000 });
await page.waitForTimeout(2200);
const toggle = page.locator('button:has-text("3D"), [aria-label*="3D"]');
if (await toggle.count()) await toggle.first().click();
await page.waitForFunction(
  () => window.__rack3d?.debugProbe?.().rendererReady === true,
  null,
  { timeout: 30000 },
);
const id = await page.evaluate(() => {
  const p = window.__rack3d.debugProbe();
  const keys = Object.keys(p.racks[0].devicePositions);
  return keys.find((k) => k.includes("card")) ?? keys[0];
});
await page.evaluate((deviceId) => {
  window.__rack3d.openRackDoors("rack-0", "front");
  window.__rack3d.focusDevice(deviceId);
  window.__rack3d.setSelectedDevice(deviceId);
}, id);
await page.waitForTimeout(2200);
await page.mouse.move(2, 2);
await page.waitForTimeout(400);
await page.screenshot({ path: "_round28_text_near.png" });
console.log(JSON.stringify({ id, distance: await page.evaluate(() => window.__rack3d.cameraStatus().distance) }));
await browser.close();
