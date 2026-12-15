/** 板卡拔出动画：逐实例 alpha / 材质 opacity / 截图联查，定位模型主体是否真的渐隐。 */
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
import YAML from "yaml";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const BASE_URL =
  (process.env.RACK3D_URL ?? "http://localhost:5183/") +
  (process.env.RACK3D_QUERY ?? "");
const LAYOUT_ID = "diag-card-alpha";
const SHOT_DIR = process.env.RACK3D_SHOT_DIR ?? "C:/Users/Administrator/AppData/Local/Temp";

const base = YAML.parse(
  readFileSync("C:/Users/Administrator/Desktop/layout.rackula.yaml", "utf8"),
);
const rack = JSON.parse(JSON.stringify(base.racks[0]));
rack.id = "rack-0";
rack.name = "机柜";
const bay = rack.devices.find((d) => d.device_type === "hd-frame-12u-bay");
const card = rack.devices.find(
  (d) => d.container_id === bay?.id && d.device_type.startsWith("hd-card-"),
);
if (!bay || !card) throw new Error("模板里缺少板卡坞或板卡");
card.slot_id = "slot-1";
card.custom_fields = {
  ...(card.custom_fields ?? {}),
  simState: { ...(card.custom_fields?.simState ?? {}), removed: false },
};
rack.devices = [bay, card];
const layout = {
  ...base,
  metadata: { ...base.metadata, id: LAYOUT_ID, name: "板卡渐隐诊断" },
  racks: [rack],
};
const workspace = {
  schemaVersion: 2,
  activeId: LAYOUT_ID,
  openTabs: [LAYOUT_ID],
  library: {
    [LAYOUT_ID]: {
      name: "板卡渐隐诊断",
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
await page.waitForTimeout(1600);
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
await page.evaluate(
  ({ id }) => {
    window.__rack3d.openRackDoors("rack-0", "front");
    window.__rack3d.setViewPreset("front");
    window.__rack3d.focusDevice(id);
  },
  { id: card.id },
);
await page.waitForTimeout(900);

const sample = async () =>
  page.evaluate(
    ({ id }) => {
      const runtime = window.__rack3d.racks[0];
      const sim = runtime.simObjects.get(id);
      const batches = runtime.sharedDetailBatches.map((batch) => {
        const indices = batch.instances
          .filter((instance) => instance.deviceId === id)
          .map((instance) => instance.index);
        const alphas = indices.map((index) => batch.alphaAttribute?.getX(index) ?? null);
        return {
          count: indices.length,
          alphaMin: alphas.length ? Math.min(...alphas) : null,
          alphaMax: alphas.length ? Math.max(...alphas) : null,
          meshName: batch.mesh.name || batch.mesh.uuid.slice(0, 8),
        };
      });
      const fadeUuids = new Set((sim?.fadeMaterials ?? []).map((m) => m.uuid));
      const plain = [];
      runtime.lodContent.traverse((object) => {
        if (object.userData?.deviceId !== id || !object.isMesh || object.isInstancedMesh) return;
        const material = Array.isArray(object.material) ? object.material[0] : object.material;
        plain.push({
          shell: object.userData.deviceShell === true,
          uuid: material?.uuid?.slice(0, 8) ?? null,
          inFade: fadeUuids.has(material?.uuid) ?? false,
          opacity: material?.opacity ?? null,
          transparent: material?.transparent ?? null,
          depthWrite: material?.depthWrite ?? null,
        });
      });
      return {
        simOpacity: sim?.fadeOpacity ?? null,
        materialOpacity: sim?.fadeMaterials?.[0]?.opacity ?? null,
        materialTransparent: sim?.fadeMaterials?.[0]?.transparent ?? null,
        fadeMaterials: (sim?.fadeMaterials ?? []).map((m) => ({
          uuid: m.uuid.slice(0, 8),
          opacity: m.opacity,
          transparent: m.transparent,
        })),
        batches,
        plain,
        probe: window.__rack3d.debugProbe().racks[0],
      };
    },
    { id: card.id },
  );

const camera = await page.evaluate(() => window.__rack3d.cameraStatus());
const before = await sample();
const beforeShot = `${SHOT_DIR}/card-alpha-before.png`;
await page.screenshot({ path: beforeShot });

await page.evaluate(
  ({ rackId, id }) => {
    const mod = window.__rack3d.__layoutStoreForDiag;
    void mod;
    const event = new CustomEvent("rack3d:diag-set-sim", {
      detail: { rackId, deviceId: id, removed: true },
    });
    window.dispatchEvent(event);
  },
  { rackId: rack.id, id: card.id },
);
// 诊断入口不可用时退回 2D store：动态 import 的 layout store 与页面同源。
await page.evaluate(
  async ({ rackId, id }) => {
    const { getLayoutStore } = await import("/src/lib/stores/layout.svelte.ts");
    const store = getLayoutStore();
    const device = store.racks.find((r) => r.id === rackId)?.devices.find((d) => d.id === id);
    if (!device) throw new Error("2D store 中找不到板卡");
    store.setDeviceSimState(rackId, id, {
      ...(device.custom_fields?.simState ?? {}),
      removed: true,
    });
  },
  { rackId: rack.id, id: card.id },
);
await page.waitForTimeout(850);
const mid = await sample();
const midShot = `${SHOT_DIR}/card-alpha-mid.png`;
await page.screenshot({ path: midShot });

await page.waitForTimeout(1500);
const end = await sample();
const endShot = `${SHOT_DIR}/card-alpha-end.png`;
await page.screenshot({ path: endShot });

const result = {
  cardId: card.id,
  camera,
  before,
  mid,
  end,
  screenshots: { before: beforeShot, mid: midShot, end: endShot },
  errors,
};
console.log(JSON.stringify(result, null, 2));
await browser.close();
