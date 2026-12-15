/**
 * HD 第 19 轮回归：静态设备 InstancedMesh 的拾取与轮廓。
 * - 打开前门后，同柜静态细节应合并出至少 1 个实例批；
 * - 点中实例应通过 instanceId 映射回正确 deviceId；
 * - 选中时只给该实例启用遮罩轮廓代理，整个实例批不能被描边。
 */
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
import YAML from "yaml";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const BASE_URL = process.env.RACK3D_URL ?? "http://localhost:5200/";
const LAYOUT_ID = "hd-instancing-verify";
const base = YAML.parse(
  readFileSync("C:/Users/Administrator/Desktop/layout.rackula.yaml", "utf8"),
);
const rack = JSON.parse(JSON.stringify(base.racks[0]));
rack.id = "rack-0";
rack.name = "机柜";
const layout = {
  ...base,
  metadata: { ...base.metadata, id: LAYOUT_ID, name: "实例化验证" },
  racks: [rack],
};
const workspace = {
  schemaVersion: 2,
  activeId: LAYOUT_ID,
  openTabs: [LAYOUT_ID],
  library: {
    [LAYOUT_ID]: {
      name: "实例化验证",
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
  viewport: { width: 1600, height: 1000 },
  deviceScaleFactor: 2,
});
page.setDefaultTimeout(10000);
const errors = [];
page.on("console", (message) => {
  if (message.type() === "error") errors.push(message.text());
});
page.on("pageerror", (error) => errors.push(String(error)));
await page.addInitScript(
  ({ ws, body, id }) => {
    localStorage.setItem("Rackula:workspace", JSON.stringify(ws));
    localStorage.setItem(`Rackula:layout:${id}`, JSON.stringify({ layout: body }));
  },
  { ws: workspace, body: layout, id: LAYOUT_ID },
);
await page.goto(BASE_URL, { waitUntil: "domcontentloaded", timeout: 30000 });
await page.waitForTimeout(3500);
const toggle = page.locator('button:has-text("3D"), [aria-label*="3D"]');
if (await toggle.count()) await toggle.first().click();
await page.waitForTimeout(4500);
await page.evaluate(() => {
  window.__rack3d?.clearSelection();
  window.__rack3d?.openRackDoors("rack-0", "front");
});
await page.waitForTimeout(1600);

const batches = await page.evaluate(() => {
  const out = [];
  window.__rack3d?.racks?.[0]?.group?.traverse((object) => {
    if (object.userData?.instancedStaticDetails === true) {
      out.push({
        ids: [...(object.userData.instancedDeviceIds ?? [])],
        count: object.count,
      });
    }
  });
  return out;
});

const point = await page.evaluate((ids) => {
  const canvas = document.querySelector("canvas");
  if (!canvas) return null;
  const rect = canvas.getBoundingClientRect();
  for (const id of ids) {
    for (let fy = 0.18; fy <= 0.82; fy += 0.04) {
      for (let fx = 0.12; fx <= 0.88; fx += 0.04) {
        const x = rect.left + rect.width * fx;
        const y = rect.top + rect.height * fy;
        const probe = window.__rack3d?.debugProbe(x, y);
        if (probe?.pick?.device?.deviceId === id) return { id, x, y };
      }
    }
  }
  return null;
}, batches.flatMap((batch) => batch.ids));

if (point) await page.mouse.click(point.x, point.y);
await page.waitForTimeout(500);

const mask = await page.evaluate(() => {
  let proxyMasked = 0;
  let proxyTotal = 0;
  let batchMasked = 0;
  window.__rack3d?.racks?.[0]?.group?.traverse((object) => {
    if (object.userData?.instanceOutlineProxy === true) {
      proxyTotal += 1;
      if ((object.layers.mask & 2) !== 0) proxyMasked += 1;
    }
    if (
      object.userData?.instancedStaticDetails === true &&
      (object.layers.mask & 2) !== 0
    ) {
      batchMasked += 1;
    }
  });
  const probe = window.__rack3d?.debugProbe(800, 500);
  return {
    proxyMasked,
    proxyTotal,
    batchMasked,
    selectedDevice: probe?.selectedDevice ?? null,
    instancingEnabled: probe?.instancingEnabled ?? null,
  };
});

const result = {
  batches: batches.length,
  instances: batches.reduce((sum, batch) => sum + batch.count, 0),
  picked: point?.id ?? null,
  mask,
  errors,
  checks: {
    hasBatches: batches.length > 0,
    instancePicked: !!point && mask.selectedDevice === point.id,
    onlyOneProxyMasked: mask.proxyMasked === 1,
    batchNotMasked: mask.batchMasked === 0,
    noConsoleErrors: errors.length === 0,
  },
};
console.log(JSON.stringify(result, null, 2));
await browser.close();
