/** 诊断：2D 改导轨空开位置后，3D 可见几何 / 锚点 / 共享实例 / 轮廓是否同步。 */
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
import YAML from "yaml";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const BASE_URL = process.env.RACK3D_URL ?? "http://localhost:5183/";
const LAYOUT_ID = "diag-rail-sync";
const base = YAML.parse(
  readFileSync("C:/Users/Administrator/Desktop/layout.rackula.yaml", "utf8"),
);
const layout = JSON.parse(JSON.stringify(base));
layout.metadata = { ...base.metadata, id: LAYOUT_ID, name: "导轨同步诊断" };
const workspace = {
  schemaVersion: 2,
  activeId: LAYOUT_ID,
  openTabs: [LAYOUT_ID],
  library: {
    [LAYOUT_ID]: {
      name: "导轨同步诊断",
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
await page.waitForTimeout(1600);

const snapshot = (deviceId) =>
  page.evaluate((id) => {
    const inst = window.__rack3d;
    const group = inst.deviceMeshes.get(id);
    const anchor = inst.deviceAnchors.get(id);
    const runtime = inst.racks[0];
    const matrix = new (window.__THREE_Matrix4 ?? Object)();
    const instances = [];
    for (const batch of runtime.sharedDetailBatches ?? []) {
      for (const item of batch.instances) {
        if (item.deviceId !== id) continue;
        const m = batch.mesh.matrix.clone();
        batch.mesh.getMatrixAt(item.index, m);
        instances.push({ batch: batch.mesh.uuid.slice(0, 8), m: m.elements.slice(12, 15) });
      }
    }
    let outline = [];
    inst.outlineNode.selectedObjects.forEach((object, i) => {
      if (object.userData?.deviceId === id) {
        outline.push({ i, position: object.getWorldPosition(object.position.clone()).toArray() });
      }
    });
    const p = inst.debugProbe(10, 10);
    return {
      deviceId: id,
      railX: inst.lastSceneRacks?.[0]?.devices?.find((d) => d.id === id)?.rail?.xStartMM ?? null,
      groupPosition: group?.position.toArray() ?? null,
      groupWorld: group ? group.getWorldPosition(group.position.clone()).toArray() : null,
      anchorPosition: anchor?.position.toArray() ?? null,
      probeAnchor: p.racks[0]?.deviceAnchors?.[id] ?? null,
      probeDevice: p.racks[0]?.devicePositions?.[id] ?? null,
      instances: instances.slice(0, 12),
      outline,
      fastPathCount: p.railFastPathCount,
      renderCount: p.renderCount,
    };
  }, deviceId);

const target = await page.evaluate(async () => {
  const { getLayoutStore } = await import("/src/lib/stores/layout.svelte.ts");
  const { getSelectionStore } = await import("/src/lib/stores/selection.svelte.ts");
  const { railXStartOf } = await import("/src/lib/utils/hd-rail.ts");
  const store = getLayoutStore();
  const selection = getSelectionStore();
  const rack = store.racks[0];
  const breaker = rack.devices
    .filter((d) => d.device_type === "hd-breaker" && d.container_id)
    .sort((a, b) => (railXStartOf(b) ?? 0) - (railXStartOf(a) ?? 0))[0];
  if (!breaker) return null;
  selection.selectDevice(rack.id, breaker.id);
  return { id: breaker.id, railX: railXStartOf(breaker) };
});
if (!target) {
  console.log(JSON.stringify({ error: "no rail breaker found" }));
  await browser.close();
  process.exit(1);
}
await page.waitForTimeout(600);
const before = await snapshot(target.id);
await page.screenshot({ path: "_diag_rail_sync_before.png" });

const moved = await page.evaluate(async ({ id }) => {
  const { getLayoutStore } = await import("/src/lib/stores/layout.svelte.ts");
  const store = getLayoutStore();
  const ok = store.moveContainerChildHorizontally(store.racks[0].id, id, 1);
  return { ok };
}, { id: target.id });
await page.waitForTimeout(1400);
const after = await snapshot(target.id);
await page.screenshot({ path: "_diag_rail_sync_after.png" });

const dx = (after.railX - before.railX) / 1000;
const instanceDeltas = after.instances.map((item, i) =>
  before.instances[i] ? +(item.m[0] - before.instances[i].m[0]).toFixed(5) : null,
);
const assertions = {
  moveAccepted: moved.ok === true && dx > 0,
  anchorSynced:
    Math.abs(after.anchorPosition[0] - before.anchorPosition[0] - dx) < 1e-4,
  visibleGroupSynced:
    Math.abs(after.groupPosition[0] - before.groupPosition[0] - dx) < 1e-4,
  sharedInstancesSynced:
    instanceDeltas.length > 0 &&
    instanceDeltas.every((value) => value !== null && Math.abs(value - dx) < 1e-4),
  fastPathUsed: after.fastPathCount > before.fastPathCount,
  keepsRendering: after.renderCount > before.renderCount,
  noBrowserErrors: errors.length === 0,
};
const ok = Object.values(assertions).every(Boolean);
console.log(
  JSON.stringify(
    { ok, assertions, dx, instanceDeltas, target, moved, before, after, errors },
    null,
    2,
  ),
);
await browser.close();
if (!ok) process.exitCode = 1;
