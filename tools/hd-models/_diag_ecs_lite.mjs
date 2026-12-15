/** 诊断：ECS-lite 是否真实接收横轨位置增量与状态动画，并驱动渲染池刷新。 */
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
import YAML from "yaml";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const BASE_URL = process.env.RACK3D_URL ?? "http://localhost:5183/";
const LAYOUT_ID = "diag-ecs-lite";
const base = YAML.parse(
  readFileSync("C:/Users/Administrator/Desktop/layout.rackula.yaml", "utf8"),
);
const layout = JSON.parse(JSON.stringify(base));
layout.metadata = { ...base.metadata, id: LAYOUT_ID, name: "ECS-lite 诊断" };
const workspace = {
  schemaVersion: 2,
  activeId: LAYOUT_ID,
  openTabs: [LAYOUT_ID],
  library: {
    [LAYOUT_ID]: {
      name: "ECS-lite 诊断",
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
  return { rackId: rack.id, id: breaker.id };
});
if (!target) {
  console.log(JSON.stringify({ error: "no breaker found" }));
  await browser.close();
  process.exit(1);
}
await page.waitForTimeout(700);

const sample = (rackId, deviceId) =>
  page.evaluate(
    ({ rackId, deviceId }) => {
      const inst = window.__rack3d;
      const sim = inst.racks[0]?.simObjects?.get(deviceId);
      const probe = inst.debugProbe(10, 10);
      return {
        ecs: probe.ecs,
        ecsTransform: inst.ecs?.getTransform(`${rackId}:${deviceId}`) ?? null,
        ecsEntityId: inst.ecs?.getEntityId(`${rackId}:${deviceId}`) ?? null,
        progress: sim ? +sim.progress.toFixed(3) : null,
        from: sim?.from ?? null,
        to: sim?.to ?? null,
        startedAt: sim?.startedAt ?? null,
        rotationX: sim?.object?.rotation?.x ?? null,
        renderCount: probe.renderCount,
      };
    },
    { rackId, deviceId },
  );

const beforeRail = await sample(target.rackId, target.id);
const railMoved = await page.evaluate(async ({ rackId, id }) => {
  const { getLayoutStore } = await import("/src/lib/stores/layout.svelte.ts");
  const store = getLayoutStore();
  return store.moveContainerChildHorizontally(rackId, id, 1);
}, { rackId: target.rackId, id: target.id });
await page.waitForTimeout(800);
const afterRail = await sample(target.rackId, target.id);

const button = page.locator(".popup-sim-button");
const buttonText = (await button.count()) ? await button.first().innerText() : null;
if (await button.count()) await button.first().click();
await page.waitForTimeout(120);
const during = await sample(target.rackId, target.id);
await page.waitForTimeout(1400);
const after = await sample(target.rackId, target.id);
const stateAfter = await page.evaluate(async (id) => {
  const { getLayoutStore } = await import("/src/lib/stores/layout.svelte.ts");
  const d = getLayoutStore().racks[0].devices.find((x) => x.id === id);
  return d?.custom_fields?.simState ?? null;
}, target.id);

const assertions = {
  railMoved: railMoved === true,
  ecsEntityRegistered:
    beforeRail.ecsEntityId !== null && beforeRail.ecs.entities > 0,
  transformDeltaReceived:
    afterRail.ecsTransform !== null &&
    Math.abs(afterRail.ecsTransform.x - beforeRail.ecsTransform.x) > 0.001 &&
    afterRail.ecs.transformWrites > beforeRail.ecs.transformWrites,
  popupButtonPresent: buttonText !== null,
  simStateWritten: stateAfter?.on === false,
  stateMotionRegistered:
    during.ecs.stateWrites > afterRail.ecs.stateWrites &&
    during.ecs.activeMotions >= 1,
  motionSystemTicked: during.ecs.systemTicks > afterRail.ecs.systemTicks,
  intermediatePoseVisible:
    during.progress > 0.05 && during.progress < 0.95 &&
    during.rotationX > beforeRail.rotationX &&
    during.rotationX < after.rotationX,
  motionFinished: after.ecs.activeMotions === 0 && after.progress === 0,
  keepsRendering: after.renderCount > beforeRail.renderCount,
  noBrowserErrors: errors.length === 0,
};
const ok = Object.values(assertions).every(Boolean);
console.log(JSON.stringify({
  ok,
  assertions,
  target,
  buttonText,
  beforeRail,
  afterRail,
  during,
  after,
  stateAfter,
  errors,
}, null, 2));
await browser.close();
if (!ok) process.exitCode = 1;
