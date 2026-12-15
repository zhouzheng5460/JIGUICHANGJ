/** 诊断：2D 设备删除/恢复与局部移动时，3D 投影 eid 是否长期稳定。 */
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
import YAML from "yaml";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const BASE_URL = process.env.RACK3D_URL ?? "http://localhost:5183/";
const LAYOUT_ID = "diag-projection-lifecycle";
const base = YAML.parse(
  readFileSync("C:/Users/Administrator/Desktop/layout.rackula.yaml", "utf8"),
);
const layout = JSON.parse(JSON.stringify(base));
layout.metadata = { ...base.metadata, id: LAYOUT_ID, name: "投影生命周期诊断" };
const workspace = {
  schemaVersion: 2,
  activeId: LAYOUT_ID,
  openTabs: [LAYOUT_ID],
  library: {
    [LAYOUT_ID]: {
      name: "投影生命周期诊断",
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

const target = await page.evaluate(async () => {
  const { getLayoutStore } = await import("/src/lib/stores/layout.svelte.ts");
  const { getSelectionStore } = await import("/src/lib/stores/selection.svelte.ts");
  const { railXStartOf } = await import("/src/lib/utils/hd-rail.ts");
  const store = getLayoutStore();
  const rack = store.racks[0];
  const breaker = rack.devices
    .filter((d) => d.device_type === "hd-breaker" && d.container_id)
    .sort((a, b) => (railXStartOf(b) ?? 0) - (railXStartOf(a) ?? 0))[0];
  if (!breaker) return null;
  getSelectionStore().selectDevice(rack.id, breaker.id);
  return {
    rackId: rack.id,
    id: breaker.id,
    index: rack.devices.findIndex((d) => d.id === breaker.id),
  };
});
if (!target) {
  console.log(JSON.stringify({ error: "no breaker found" }));
  await browser.close();
  process.exit(1);
}
await page.waitForTimeout(700);

const sample = ({ rackId, id }) =>
  page.evaluate(
    ({ rackId, id }) => {
      const inst = window.__rack3d;
      const key = `${rackId}:${id}`;
      const probe = inst.debugProbe(10, 10);
      return {
        key,
        eid: inst.ecs?.getEntityId(key) ?? null,
        active: inst.ecs?.isActive(key) ?? false,
        transform: inst.ecs?.getTransform(key) ?? null,
        slotCount: inst.ecs?.getRenderSlots(inst.ecs.getEntityId(key) ?? 0).length ?? 0,
        setRacksCount: probe.setRacksCount,
        fastPaths: {
          rail: probe.railFastPathCount,
          cardSlot: probe.cardSlotFastPathCount,
          projection: probe.projectionFastPathCount,
        },
        reconcileCount: probe.projectionReconcileCount,
        deactivateCount: probe.projectionDeactivateCount,
        renderCount: probe.renderCount,
      };
    },
    { rackId, id },
  );

const before = await sample(target);
const moved = await page.evaluate(async ({ rackId, id }) => {
  const { getLayoutStore } = await import("/src/lib/stores/layout.svelte.ts");
  return getLayoutStore().moveContainerChildHorizontally(rackId, id, 1);
}, { rackId: target.rackId, id: target.id });
await page.waitForTimeout(700);
const afterMove = await sample(target);

const removed = await page.evaluate(async ({ rackId, index }) => {
  const { getLayoutStore } = await import("/src/lib/stores/layout.svelte.ts");
  return Boolean(getLayoutStore().removeDeviceFromRack(rackId, index));
}, { rackId: target.rackId, index: target.index });
await page.waitForTimeout(700);
const afterRemove = await sample(target);

const undone = await page.evaluate(async () => {
  const { getLayoutStore } = await import("/src/lib/stores/layout.svelte.ts");
  return getLayoutStore().undo();
}, null);
await page.waitForTimeout(900);
const afterUndo = await sample(target);

const fastPathHit =
  afterMove.fastPaths.rail > before.fastPaths.rail ||
  afterMove.fastPaths.cardSlot > before.fastPaths.cardSlot ||
  afterMove.fastPaths.projection > before.fastPaths.projection;

const assertions = {
  moved: moved === true,
  removed: removed === true,
  undone: undone === true,
  eidRegistered: before.eid !== null,
  renderSlotsRegistered: before.slotCount > 0,
  stableEidAfterMove: afterMove.eid === before.eid,
  noFullRebuildOnMove: afterMove.setRacksCount === before.setRacksCount,
  localFastPathHit: fastPathHit,
  transformMoved:
    afterMove.transform !== null &&
    Math.abs(afterMove.transform.x - before.transform.x) > 0.001,
  deactivatedOnRemove: afterRemove.active === false,
  eidRetainedAfterRemove: afterRemove.eid === before.eid,
  reactivatedOnUndo: afterUndo.active === true,
  stableEidAfterUndo: afterUndo.eid === before.eid,
  noBrowserErrors: errors.length === 0,
};
const ok = Object.values(assertions).every(Boolean);
console.log(
  JSON.stringify(
    {
      ok,
      assertions,
      target,
      before,
      afterMove,
      afterRemove,
      afterUndo,
      errors,
    },
    null,
    2,
  ),
);
await browser.close();
if (!ok) process.exitCode = 1;
