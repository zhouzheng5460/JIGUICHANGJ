/** 诊断：2D / 3D 弹窗切换空开状态后，拨杆角度、状态窗颜色与动画进度是否更新。 */
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
import YAML from "yaml";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const BASE_URL = process.env.RACK3D_URL ?? "http://localhost:5183/";
const LAYOUT_ID = "diag-breaker-anim";
const base = YAML.parse(
  readFileSync("C:/Users/Administrator/Desktop/layout.rackula.yaml", "utf8"),
);
const layout = JSON.parse(JSON.stringify(base));
layout.metadata = { ...base.metadata, id: LAYOUT_ID, name: "空开动画诊断" };
const workspace = {
  schemaVersion: 2,
  activeId: LAYOUT_ID,
  openTabs: [LAYOUT_ID],
  library: {
    [LAYOUT_ID]: {
      name: "空开动画诊断",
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
  return { id: breaker.id, simState: breaker.custom_fields?.simState ?? null };
});
if (!target) {
  console.log(JSON.stringify({ error: "no breaker found" }));
  await browser.close();
  process.exit(1);
}
await page.waitForTimeout(700);

// 用户复现路径：先在横轨上移动空开，再切换开关状态。
const railMoved = await page.evaluate(async ({ id }) => {
  const { getLayoutStore } = await import("/src/lib/stores/layout.svelte.ts");
  const store = getLayoutStore();
  return store.moveContainerChildHorizontally(store.racks[0].id, id, 1);
}, { id: target.id });
await page.waitForTimeout(800);

const sample = () =>
  page.evaluate((id) => {
    const inst = window.__rack3d;
    const sim = inst.racks[0]?.simObjects?.get(id);
    const p = inst.debugProbe(10, 10);
    return {
      progress: sim ? +sim.progress.toFixed(3) : null,
      from: sim?.from ?? null,
      to: sim?.to ?? null,
      startedAt: sim?.startedAt ?? null,
      rotationX: sim?.object?.rotation?.x ?? null,
      indicator: sim?.indicator?.color?.getHexString?.() ?? null,
      renderCount: p.renderCount,
      leverMatrices: (() => {
        const out = [];
        for (const batch of inst.racks[0].sharedDetailBatches ?? []) {
          for (const item of batch.instances) {
            if (item.deviceId !== id) continue;
            let node = item.parent;
            let isLever = false;
            while (node) {
              if (node.userData?.noInstancing === true) {
                isLever = true;
                break;
              }
              node = node.parent;
            }
            if (!isLever) continue;
            const matrix = batch.mesh.matrix.clone();
            batch.mesh.getMatrixAt(item.index, matrix);
            out.push(matrix.elements.map((n) => +n.toFixed(4)));
          }
        }
        return out.slice(0, 2);
      })(),
    };
  }, target.id);

const before = await sample();
const button = page.locator(".popup-sim-button");
const buttonText = (await button.count()) ? await button.first().innerText() : null;
if (await button.count()) await button.first().click();
await page.waitForTimeout(120);
const during = await sample();
await page.waitForTimeout(350);
const mid = await sample();
await page.waitForTimeout(1400);
const after = await sample();
const stateAfter = await page.evaluate(async (id) => {
  const { getLayoutStore } = await import("/src/lib/stores/layout.svelte.ts");
  const d = getLayoutStore().racks[0].devices.find((x) => x.id === id);
  return d?.custom_fields?.simState ?? null;
}, target.id);

const assertions = {
  railMoved: railMoved === true,
  popupButtonPresent: buttonText !== null,
  simStateWritten: stateAfter?.on === false,
  animationStarted: during.startedAt > 0 && during.to === 0 && during.from === 1,
  intermediatePoseVisible:
    during.progress > 0.05 &&
    during.progress < 0.95 &&
    during.rotationX > before.rotationX &&
    during.rotationX < after.rotationX,
  batchedLeverFollowsPivot:
    before.leverMatrices.length > 0 &&
    during.leverMatrices.length === before.leverMatrices.length &&
    before.leverMatrices.some(
      (matrix, i) =>
        matrix.some((value, j) => Math.abs(value - during.leverMatrices[i][j]) > 0.001),
    ),
  indicatorFollows:
    before.indicator !== after.indicator && during.indicator === after.indicator,
  keepsRendering: after.renderCount > before.renderCount,
  noBrowserErrors: errors.length === 0,
};
const ok = Object.values(assertions).every(Boolean);
console.log(
  JSON.stringify(
    { ok, assertions, target, railMoved, buttonText, before, during, mid, after, stateAfter, errors },
    null,
    2,
  ),
);
await browser.close();
if (!ok) process.exitCode = 1;
