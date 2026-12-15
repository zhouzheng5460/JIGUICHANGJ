/**
 * 核对板卡面板 body 与灯实例的「绝对」世界坐标是否对齐。
 * 灯应位于面板左侧 panelW*0.3 处，两者相对偏移恒定。
 */
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
import YAML from "yaml";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const BASE_URL =
  (process.env.RACK3D_URL ?? "http://localhost:5183/") +
  (process.env.RACK3D_QUERY ?? "");
const LAYOUT_ID = "diag-lamp-absolute";
const base = YAML.parse(
  readFileSync("C:/Users/Administrator/Desktop/layout.rackula.yaml", "utf8"),
);
const layout = JSON.parse(JSON.stringify(base));
layout.metadata = { ...base.metadata, id: LAYOUT_ID, name: "灯位绝对坐标诊断" };
const workspace = {
  schemaVersion: 2,
  activeId: LAYOUT_ID,
  openTabs: [LAYOUT_ID],
  library: {
    [LAYOUT_ID]: {
      name: "灯位绝对坐标诊断",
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
  viewport: { width: 1400, height: 900 },
  deviceScaleFactor: 1,
});
page.setDefaultTimeout(20000);
const errors = [];
page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
page.on("console", (m) => {
  if (m.type() === "error") errors.push(`console: ${m.text()}`);
});
await page.addInitScript(
  ({ ws, body, id }) => {
    localStorage.setItem("Rackula:workspace", JSON.stringify(ws));
    localStorage.setItem(`Rackula:layout:${id}`, JSON.stringify({ layout: body }));
  },
  { ws: workspace, body: layout, id: LAYOUT_ID },
);
await page.goto(BASE_URL, { waitUntil: "domcontentloaded", timeout: 30000 });
await page.waitForTimeout(1800);
const toggle = page.locator('button:has-text("3D"), [aria-label*="3D"]');
if (await toggle.count()) await toggle.first().click();
await page.waitForFunction(
  () => window.__rack3d?.debugProbe?.().rendererReady === true,
  null,
  { timeout: 30000 },
);
await page.waitForFunction(
  () => window.__rack3d?.debugProbe?.().renderPaused === false,
  null,
  { timeout: 30000 },
);
await page.waitForTimeout(1500);

const out = await page.evaluate(async () => {
  const { getLayoutStore } = await import("/src/lib/stores/layout.svelte.ts");
  const store = getLayoutStore();
  const inst = window.__rack3d;
  const runtime = inst.racks[0];
  const rows = [];
  for (const device of store.racks[0].devices) {
    if (!device.device_type.startsWith("hd-card-")) continue;
    const model = inst.deviceModelGroups.get(device.id);
    const anchor = inst.deviceAnchors.get(device.id);
    // 面板 body：cardGroup 下 userData.deviceShell 或第一个带 deviceId 的 Mesh
    let bodyX = null;
    if (model) {
      model.traverse((o) => {
        if (bodyX !== null) return;
        if (o.isMesh && o.userData?.deviceId === device.id) {
          const w = o.getWorldPosition(new o.position.constructor());
          bodyX = +w.x.toFixed(5);
        }
      });
    }
    const lamps = [];
    for (const [key, light] of runtime.boardLights) {
      if (!key.startsWith(`${device.id}:`) || light.kind !== "instance") continue;
      // 灯实例矩阵相对 contentRoot；contentRoot 世界平移叠加。
      const m = light.mesh.instanceMatrix.array;
      const e = light.mesh.matrixWorld.elements;
      lamps.push(+(m[light.index * 16 + 12] + e[12]).toFixed(5));
    }
    rows.push({
      id: device.id.slice(0, 8),
      name: device.name ?? device.device_type,
      face: device.face,
      slot: device.slot_id,
      bodyX,
      modelX: model ? +model.position.x.toFixed(5) : null,
      anchorX: anchor ? +anchor.position.x.toFixed(5) : null,
      lamp0: lamps[0] ?? null,
      lampCount: lamps.length,
      offset: bodyX !== null && lamps.length ? +(lamps[0] - bodyX).toFixed(5) : null,
    });
  }
  return { rows, lampInstances: runtime.boardLights.size };
});

// 截图 3D 视窗
const viewer = page.locator("aside.rack3d-panel canvas, .rack3d-panel canvas, canvas").first();
let shot = null;
try {
  await viewer.screenshot({ path: "C:/Users/Administrator/AppData/Local/Temp/lamp_absolute.png" });
  shot = "C:/Users/Administrator/AppData/Local/Temp/lamp_absolute.png";
} catch (e) {
  shot = `screenshot failed: ${e.message}`;
}

console.log(JSON.stringify({ ...out, shot, errors }, null, 2));
await browser.close();
