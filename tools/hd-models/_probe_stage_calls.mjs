/** 临时诊断：近景开门选中设备时，draw calls 在各渲染阶段的分布。 */
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
import YAML from "yaml";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const BASE_URL =
  (process.env.RACK3D_URL ?? "http://localhost:5173/") +
  (process.env.RACK3D_QUERY ?? "");
const base = YAML.parse(
  readFileSync("C:/Users/Administrator/Desktop/layout.rackula.yaml", "utf8"),
);
const rack = JSON.parse(JSON.stringify(base.racks[0]));
rack.id = "rack-0";
rack.name = "机柜";
const layout = {
  ...base,
  metadata: { ...base.metadata, id: "stage-calls-probe", name: "阶段调用诊断" },
  racks: [rack],
};
const workspace = {
  schemaVersion: 2,
  activeId: "stage-calls-probe",
  openTabs: ["stage-calls-probe"],
  library: {
    "stage-calls-probe": {
      name: "阶段调用诊断",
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
page.setDefaultTimeout(15000);
const errors = [];
page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
page.on("console", (m) => {
  if (m.type() === "error") errors.push(`console: ${m.text()}`);
});
await page.addInitScript(
  ({ ws, body }) => {
    localStorage.setItem("Rackula:workspace", JSON.stringify(ws));
    localStorage.setItem(
      "Rackula:layout:stage-calls-probe",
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
await page.waitForFunction(
  () =>
    Object.keys(
      window.__rack3d?.debugProbe?.().racks?.[0]?.devicePositions ?? {},
    ).length > 0,
  null,
  { timeout: 30000 },
);

const deviceId = await page.evaluate(() => {
  const p = window.__rack3d.debugProbe();
  return Object.keys(p.racks[0].devicePositions)[0];
});

async function redrawAndRead(label) {
  return page.evaluate(async (name) => {
    const c = window.__rack3d;
    const start = c.frameCount;
    c.setRenderMode("solid");
    await new Promise((resolve) => {
      const tick = () => {
        if (c.frameCount > start) resolve();
        else requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    const p = c.debugProbe(10, 10);
    return {
      label: name,
      stageCalls: p.stageCalls,
      stats: p.stats,
      labelAtlasEnabled: p.labelAtlasEnabled,
      labelAtlas: p.racks?.[0]?.labelAtlas ?? null,
      instanceColorEnabled: p.instanceColorEnabled,
      batchDebug: p.batchDebug,
      sharedDetailBatches: p.racks?.[0]?.sharedDetailBatches ?? null,
      sharedDetailInstances: p.racks?.[0]?.sharedDetailInstances ?? null,
      calls: p.stats.mainCalls,
      passCalls: p.stats.passCalls,
      selectedDevice: p.selectedDevice,
      selectedRack: p.selectedRack,
      outlineSelected: p.post.outlineSelected,
      lodDetailVisible: p.racks?.[0]?.lodDetailVisible,
      doorsOpen: p.doorsOpen,
      distance: c.cameraStatus().distance,
    };
  }, label);
}

const results = [];
await page.evaluate(() => {
  window.__rack3d.setGtaoEnabled(true);
  window.__rack3d.closeAllDoors();
  window.__rack3d.setSelectedDevice(null);
  window.__rack3d.setSelectedRack(null);
});
await page.waitForTimeout(1200);
results.push(await redrawAndRead("closed-no-selection"));

await page.evaluate(() => {
  window.__rack3d.openRackDoors("rack-0", "front");
});
await page.waitForTimeout(1600);
results.push(await redrawAndRead("open-no-selection"));

await page.evaluate((id) => {
  window.__rack3d.setSelectedDevice(id);
}, deviceId);
await page.waitForTimeout(600);
await page.evaluate((id) => {
  window.__rack3d.focusDevice(id);
}, deviceId);
await page.waitForTimeout(2000);
results.push(await redrawAndRead("open-near-device-selected"));
await page.screenshot({ path: "_round25_light_instancing.png" });

await page.evaluate(() => {
  window.__rack3d.setSelectedDevice(null);
  window.__rack3d.setSelectedRack("rack-0");
});
await page.waitForTimeout(1200);
results.push(await redrawAndRead("open-rack-selected"));
await page.screenshot({ path: "_round26_outline_rack.png" });

console.log(
  JSON.stringify({ deviceId, results, errors }, null, 2),
);
await browser.close();
