/**
 * 第 29 轮验证：跨设备共享 detail 实例批（板卡 cardGroup 内也能实例化）。
 * 重点不是 draw call 数字，而是实例矩阵确实跟随插拔动画、拔出后收起、插回后复原。
 */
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
  metadata: { ...base.metadata, id: "round29-verify", name: "第29轮验证" },
  racks: [rack],
};
const workspace = {
  schemaVersion: 2,
  activeId: "round29-verify",
  openTabs: ["round29-verify"],
  library: {
    "round29-verify": {
      name: "第29轮验证",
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
      "Rackula:layout:round29-verify",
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
    (window.__rack3d?.debugProbe?.().racks?.[0]?.sharedDetailInstances ?? 0) > 0,
  null,
  { timeout: 30000 },
);

const probe = await page.evaluate(() => window.__rack3d.debugProbe(10, 10));
const p = {
  instanceColorEnabled: probe.instanceColorEnabled,
  batches: probe.racks[0].sharedDetailBatches,
  instances: probe.racks[0].sharedDetailInstances,
  calls: probe.stats.mainCalls,
};

// 选一块真的进入了共享批的板卡（sim.kind === "card"）。
const deviceId = await page.evaluate(() => {
  const rt = window.__rack3d.racks[0];
  for (const batch of rt.sharedDetailBatches) {
    for (const inst of batch.instances) {
      if (rt.simObjects.get(inst.deviceId)?.kind === "card") return inst.deviceId;
    }
  }
  return null;
});
if (!deviceId) throw new Error("没有找到进入共享批的板卡");

const readInstance = (id) =>
  page.evaluate((deviceId) => {
    const rt = window.__rack3d.racks[0];
    let found = null;
    for (const batch of rt.sharedDetailBatches) {
      for (const inst of batch.instances) {
        if (inst.deviceId === deviceId) {
          found = { batch, inst };
          break;
        }
      }
      if (found) break;
    }
    if (!found) return null;
    const arr = found.batch.mesh.instanceMatrix.array;
    const o = found.inst.index * 16;
    const sim = rt.simObjects.get(deviceId);
    return {
      position: [arr[o + 12], arr[o + 13], arr[o + 14]],
      scaleX: Math.hypot(arr[o], arr[o + 1], arr[o + 2]),
      cardZ: sim.object.position.z,
      cardVisible: sim.object.visible,
      placeholderVisible: sim.placeholder?.visible ?? null,
      progress: sim.progress,
    };
  }, id);

await page.evaluate(() => window.__rack3d.openRackDoors("rack-0", "front"));
await page.waitForTimeout(1600);
const baseline = await readInstance(deviceId);

// 拔出中（1.5s 位移尚未结束）：实例矩阵应跟着 cardGroup 一起外移。
const started = await page.evaluate((id) => {
  window.__rack3d.setDeviceSimStates({ [id]: { removed: true } });
  const sim = window.__rack3d.racks[0].simObjects.get(id);
  return { startedAt: sim.startedAt, to: sim.to, now: performance.now() };
}, deviceId);
const samples = [];
for (const wait of [250, 450, 500, 500, 800]) {
  await page.waitForTimeout(wait);
  samples.push(await readInstance(deviceId));
}
const movingSamples = samples.filter((s) => s.progress > 0.02 && s.progress < 1);
const midExtract = movingSamples.at(-1) ?? samples[1];

// 拔出完成：共享材质不能逐实例改 opacity，靠零缩放收起几何。
await page.waitForTimeout(1600);
const extracted = await readInstance(deviceId);

// 插回：矩阵复原且缩放恢复。
await page.evaluate((id) => {
  window.__rack3d.setDeviceSimStates({ [id]: { removed: false } });
}, deviceId);
await page.waitForTimeout(2300);
const reinserted = await readInstance(deviceId);

await page.screenshot({ path: "_round29_shared_detail.png" });

const moved =
  Math.abs(midExtract.cardZ - baseline.cardZ) > 0.01 &&
  Math.abs(midExtract.position[2] - baseline.position[2]) > 0.01;
const followsCard =
  Math.abs(
    Math.abs(midExtract.position[2] - baseline.position[2]) -
      Math.abs(midExtract.cardZ - baseline.cardZ),
  ) < 0.02;
const collapsed =
  extracted.scaleX < 0.01 &&
  extracted.cardVisible === false &&
  extracted.placeholderVisible === true;
const restored =
  reinserted.scaleX > 0.9 &&
  Math.abs(reinserted.position[2] - baseline.position[2]) < 0.01 &&
  reinserted.cardVisible === true &&
  reinserted.placeholderVisible === false;

const assertions = {
  switchOn: p.instanceColorEnabled === true,
  batchCreated: p.batches >= 1 && p.instances >= 2,
  movedWithCard: moved,
  followsCardOffset: followsCard,
  collapsedWhenRemoved: collapsed,
  restoredWhenInserted: restored,
  noBrowserErrors: errors.length === 0,
};
const ok = Object.values(assertions).every(Boolean);
console.log(
  JSON.stringify(
    { ok, deviceId, probe: p, baseline, started, samples, midExtract, extracted, reinserted, assertions, errors },
    null,
    2,
  ),
);
await browser.close();
if (!ok) process.exitCode = 1;
