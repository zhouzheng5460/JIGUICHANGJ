/** 回归：非板卡设备（空开）的 3D 选中 / 聚焦 / 轮廓，以及指示灯逐设备变色。 */
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
import YAML from "yaml";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const BASE_URL = process.env.RACK3D_URL ?? "http://localhost:5183/";
const LAYOUT_ID = "diag-breaker-regress";
const base = YAML.parse(
  readFileSync("C:/Users/Administrator/Desktop/layout.rackula.yaml", "utf8"),
);
const layout = JSON.parse(JSON.stringify(base));
layout.metadata = { ...base.metadata, id: LAYOUT_ID, name: "空开回归诊断" };
const workspace = {
  schemaVersion: 2,
  activeId: LAYOUT_ID,
  openTabs: [LAYOUT_ID],
  library: {
    [LAYOUT_ID]: {
      name: "空开回归诊断",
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
  const { railXStartOf } = await import("/src/lib/utils/hd-rail.ts");
  const store = getLayoutStore();
  const breakers = store.racks[0].devices.filter(
    (d) => d.device_type === "hd-breaker" && d.container_id,
  );
  const sorted = breakers.sort(
    (a, b) => (railXStartOf(b) ?? 0) - (railXStartOf(a) ?? 0),
  );
  return {
    id: sorted[0]?.id ?? null,
    otherIds: sorted.slice(1, 4).map((d) => d.id),
    total: sorted.length,
  };
});

const inspect = () =>
  page.evaluate((id) => {
    const inst = window.__rack3d;
    const runtime = inst.racks[0];
    const object = inst.deviceMeshes.get(id);
    let vertices = 0;
    object?.traverse?.((o) => {
      if (o.isMesh || o.isInstancedMesh) vertices += 1;
    });
    const indicators = [];
    runtime.group.traverse((o) => {
      const mat = o.material;
      if (mat?.userData?.breakerIndicator === true) {
        indicators.push({
          device: o.userData?.deviceId ?? null,
          meshInScene: o.parent !== null,
          color: mat.color.getHexString(),
          isInstanced: o.isInstancedMesh === true,
          layer: o.layers.mask,
        });
      }
    });
    const instanceColours = {};
    for (const batch of runtime.sharedDetailBatches ?? []) {
      if (batch.mesh.userData.breakerIndicatorBatch !== true) continue;
      for (const item of batch.indicatorInstances) {
        const colour = new batch.mesh.material.color.constructor();
        batch.mesh.getColorAt(item.index, colour);
        instanceColours[item.deviceId] = colour.getHexString();
      }
    }
    const sim = runtime.simObjects.get(id);
    return {
      deviceObject: object?.constructor?.name ?? null,
      deviceMeshCount: vertices,
      outlineTargets: inst.outlineNode.selectedObjects.length,
      outlineContainsDevice: inst.outlineNode.selectedObjects.some(
        (o) => o.userData?.deviceId === id,
      ),
      indicators,
      instanceColours,
      sim: sim
        ? {
            progress: +sim.progress.toFixed(3),
            rotationX: +sim.object.rotation.x.toFixed(3),
            indicatorColor: sim.indicator?.color?.getHexString?.() ?? null,
          }
        : null,
      distance: inst.cameraStatus().distance,
      wireOpacity: runtime.wireMaterials?.[0]?.opacity ?? null,
      renderCount: inst.renderCount,
    };
  }, target.id);

// 通过 store 选中，检查聚焦与轮廓目标。
const distanceBefore = await page.evaluate(() => window.__rack3d.cameraStatus().distance);
await page.evaluate(async ({ id }) => {
  const { getSelectionStore } = await import("/src/lib/stores/selection.svelte.ts");
  getSelectionStore().selectDevice("rack-0", id);
}, { id: target.id });
await page.waitForTimeout(900);
const selected = await inspect();
const distanceAfterSelection = await page.evaluate(
  () => window.__rack3d.cameraStatus().distance,
);

// 点击弹窗按钮切换状态，检查该空开与其它空开的指示灯是否独立。
const button = page.locator(".popup-sim-button");
const buttonText = (await button.count()) ? await button.first().innerText() : null;
if (await button.count()) await button.first().click();
await page.waitForTimeout(1500);
const toggled = await inspect();

const assertions = {
  hasRailBreakers: target.total >= 2,
  deviceHasGeometry: selected.deviceMeshCount > 0,
  outlineTargetBuilt: selected.outlineContainsDevice === true,
  focusMovedCloser: distanceAfterSelection < distanceBefore - 0.1,
  popupButtonPresent: buttonText !== null,
  leverChanged: Math.abs(toggled.sim.rotationX - selected.sim.rotationX) > 0.5,
  ownIndicatorChanged:
    toggled.sim.indicatorColor !== selected.sim.indicatorColor &&
    toggled.instanceColours[target.id] !== selected.instanceColours[target.id],
  otherIndicatorsUntouched: target.otherIds.every((id) => {
    const before = selected.instanceColours[id];
    const after = toggled.instanceColours[id];
    return before === undefined || before === after;
  }),
  wireOpacity80: selected.wireOpacity === 0.8,
  keepsRendering: toggled.renderCount > selected.renderCount,
  noBrowserErrors: errors.length === 0,
};
const ok = Object.values(assertions).every(Boolean);
console.log(
  JSON.stringify(
    {
      ok,
      assertions,
      target,
      distanceBefore,
      distanceAfterSelection,
      buttonText,
      selected,
      toggled,
      errors,
    },
    null,
    2,
  ),
);
await browser.close();
if (!ok) process.exitCode = 1;
