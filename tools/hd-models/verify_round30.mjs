/**
 * 第 30 轮验证：灯 / 网线头 / detail 的跨设备共享实例池。
 * 覆盖开关状态、批次规模、板卡插拔跟随、网口逐口 alpha 与 z 位移、draw call 上限。
 */
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
import YAML from "yaml";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const BASE_URL = process.env.RACK3D_URL ?? "http://localhost:5173/";
const base = YAML.parse(readFileSync("C:/Users/Administrator/Desktop/layout.rackula.yaml", "utf8"));
const rack = JSON.parse(JSON.stringify(base.racks[0]));
rack.id = "rack-0";
rack.name = "机柜";
const layout = { ...base, metadata: { ...base.metadata, id: "round30-verify", name: "第30轮验证" }, racks: [rack] };
const workspace = {
  schemaVersion: 2,
  activeId: "round30-verify",
  openTabs: ["round30-verify"],
  library: {
    "round30-verify": {
      name: "第30轮验证",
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
const page = await browser.newPage({ viewport: { width: 1200, height: 900 }, deviceScaleFactor: 1 });
page.setDefaultTimeout(15000);
const errors = [];
page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
page.on("console", (m) => { if (m.type() === "error") errors.push(`console: ${m.text()}`); });
await page.addInitScript(({ ws, body }) => {
  localStorage.setItem("Rackula:workspace", JSON.stringify(ws));
  localStorage.setItem("Rackula:layout:round30-verify", JSON.stringify({ layout: body }));
}, { ws: workspace, body: layout });
await page.goto(BASE_URL, { waitUntil: "domcontentloaded", timeout: 30000 });
await page.waitForTimeout(2200);
const toggle = page.locator('button:has-text("3D"), [aria-label*="3D"]');
if (await toggle.count()) await toggle.first().click();
await page.waitForFunction(() => window.__rack3d?.debugProbe?.().rendererReady === true, null, { timeout: 30000 });
await page.waitForFunction(
  () => (window.__rack3d?.debugProbe?.().racks?.[0]?.sharedDetailInstances ?? 0) >= 100,
  null,
  { timeout: 30000 },
);
await page.evaluate(() => window.__rack3d.openRackDoors("rack-0", "front"));
await page.waitForTimeout(1600);

const snapshot = await page.evaluate(() => {
  const p = window.__rack3d.debugProbe(10, 10);
  const rt = p.racks[0];
  return {
    instanceColorEnabled: p.instanceColorEnabled,
    lanPoolEnabled: p.lanPoolEnabled,
    socketPoolEnabled: p.socketPoolEnabled,
    batches: rt.sharedDetailBatches,
    sharedInstances: rt.sharedDetailInstances,
    lampPoolMeshes: rt.lampPoolMeshes,
    lanPoolMeshes: rt.lanPoolMeshes,
    lanPoolInstances: rt.lanPoolInstances,
    socketPoolMeshes: rt.socketPoolMeshes,
    mergedInCard: p.stats.plainBreakdown.mergedDetailInCard,
    plain: p.stats.breakdown.plainMeshes,
    instanced: p.stats.breakdown.instancedMeshes,
    calls: p.stats.mainCalls,
  };
});

// 板卡 detail 实例：拔出中跟随 cardGroup，拔出完成零缩放，插回复原。
const detailDeviceId = await page.evaluate(() => {
  const rt = window.__rack3d.racks[0];
  for (const batch of rt.sharedDetailBatches) {
    for (const inst of batch.instances) {
      if (rt.simObjects.get(inst.deviceId)?.kind === "card") return inst.deviceId;
    }
  }
  return null;
});
const readDetail = (id) => page.evaluate((deviceId) => {
  const rt = window.__rack3d.racks[0];
  for (const batch of rt.sharedDetailBatches) {
    for (const inst of batch.instances) {
      if (inst.deviceId !== deviceId) continue;
      const arr = batch.mesh.instanceMatrix.array;
      const o = inst.index * 16;
      return {
        z: arr[o + 14],
        scale: Math.hypot(arr[o], arr[o + 1], arr[o + 2]),
        cardZ: rt.simObjects.get(deviceId).object.position.z,
        visible: rt.simObjects.get(deviceId).object.visible,
      };
    }
  }
  return null;
}, id);

const waitForSample = async (read, done, timeoutMs = 6000) => {
  const deadline = Date.now() + timeoutMs;
  let sample = await read();
  while (!done(sample) && Date.now() < deadline) {
    await page.waitForTimeout(150);
    sample = await read();
  }
  return sample;
};

const detailBase = await readDetail(detailDeviceId);
await page.evaluate((id) => window.__rack3d.setDeviceSimStates({ [id]: { removed: true } }), detailDeviceId);
let detailMid = null;
for (const wait of [200, 300, 400, 500, 600]) {
  await page.waitForTimeout(wait);
  const s = await readDetail(detailDeviceId);
  if (s && s.cardZ > 0.01 && s.cardZ < 0.13) { detailMid = s; break; }
}
const detailGone = await waitForSample(
  () => readDetail(detailDeviceId),
  (s) => Boolean(s && s.scale < 0.01 && s.visible === false),
);
await page.evaluate((id) => window.__rack3d.setDeviceSimStates({ [id]: { removed: false } }), detailDeviceId);
const detailBack = await waitForSample(
  () => readDetail(detailDeviceId),
  (s) => Boolean(s && s.scale > 0.9 && Math.abs(s.z - detailBase.z) < 0.01),
);

// 网口：拔出后逐口 alpha 归零、z 位移到位；插回后复原。
const lanKey = await page.evaluate(() => {
  const rt = window.__rack3d.racks[0];
  for (const key of rt.lanPoolInstances.keys()) {
    if (rt.lanSimObjects.get(key)?.kind === "lan") return key;
  }
  return null;
});
const readLan = (key) => page.evaluate((k) => {
  const rt = window.__rack3d.racks[0];
  const instances = rt.lanPoolInstances.get(k) ?? [];
  const sim = rt.lanSimObjects.get(k);
  const first = instances[0];
  return {
    alpha: first ? first.alphaAttribute.getX(first.index) : null,
    offsetZ: sim ? +(sim.object.position.z - (sim.object.userData.lanBaseZ ?? 0)).toFixed(4) : null,
    progress: sim?.progress ?? null,
  };
}, key);
const lanBase = await readLan(lanKey);
const [lanDeviceId, lanPort] = lanKey.split(":");
await page.evaluate(({ id, port }) => {
  window.__rack3d.setDeviceSimStates({ [id]: { lan: { [port]: false } } });
}, { id: lanDeviceId, port: lanPort });
const lanGone = await waitForSample(
  () => readLan(lanKey),
  (s) => Boolean(s && s.alpha <= 0.02 && s.offsetZ > 0.01),
);
await page.evaluate(({ id, port }) => {
  window.__rack3d.setDeviceSimStates({ [id]: { lan: { [port]: true } } });
}, { id: lanDeviceId, port: lanPort });
const lanBack = await waitForSample(
  () => readLan(lanKey),
  (s) => Boolean(s && s.alpha > 0.98 && Math.abs(s.offsetZ) < 0.001),
);

await page.screenshot({ path: "_round30_shared_pools.png" });

const assertions = {
  switches: snapshot.instanceColorEnabled === true && snapshot.lanPoolEnabled === true && snapshot.socketPoolEnabled === false,
  detailBatched: snapshot.batches >= 10 && snapshot.sharedInstances >= 140 && snapshot.mergedInCard === 0,
  lampPooled: snapshot.lampPoolMeshes <= 2,
  lanPooled: snapshot.lanPoolMeshes >= 3 && snapshot.lanPoolInstances >= 2,
  callsBelowBase: snapshot.calls < 400,
  detailFollowsCard: Boolean(detailMid) && Math.abs(detailMid.z - detailBase.z) > 0.01 && Math.abs((detailMid.z - detailBase.z) - detailMid.cardZ) < 0.02,
  detailCollapses: detailGone.scale < 0.01 && detailGone.visible === false,
  detailRestores: detailBack.scale > 0.9 && Math.abs(detailBack.z - detailBase.z) < 0.01,
  lanBaseAtRest: Math.abs(lanBase.offsetZ) < 0.001 && lanBase.alpha > 0.98,
  lanUnplugged: lanGone.alpha <= 0.02 && lanGone.offsetZ > 0.01,
  lanReplugged: lanBack.alpha > 0.98 && Math.abs(lanBack.offsetZ) < 0.001,
  noBrowserErrors: errors.length === 0,
};
const ok = Object.values(assertions).every(Boolean);
console.log(JSON.stringify({ ok, snapshot, detailBase, detailMid, detailGone, detailBack, lanKey, lanBase, lanGone, lanBack, assertions, errors }, null, 2));
await browser.close();
if (!ok) process.exitCode = 1;
