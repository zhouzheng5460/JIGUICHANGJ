/** 第 35 轮诊断：板卡槽位局部同步、选中高光强度、正交聚焦/开门同步。 */
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
import YAML from "yaml";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const BASE_URL = process.env.RACK3D_URL ?? "http://localhost:5183/";
const LAYOUT_ID = "diag-round35";
const base = YAML.parse(
  readFileSync("C:/Users/Administrator/Desktop/layout.rackula.yaml", "utf8"),
);
const rack = JSON.parse(JSON.stringify(base.racks[0]));
rack.id = "rack-0";
rack.name = "机柜";
const layout = {
  ...base,
  metadata: { ...base.metadata, id: LAYOUT_ID, name: "第35轮诊断" },
  racks: [rack],
};
const workspace = {
  schemaVersion: 2,
  activeId: LAYOUT_ID,
  openTabs: [LAYOUT_ID],
  library: {
    [LAYOUT_ID]: {
      name: "第35轮诊断",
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
await page.waitForTimeout(1800);

// 1) 板卡换槽：必须走快速路径，不重建、且共享实例/锚点跟着走。
const target = await page.evaluate(async () => {
  const { getLayoutStore } = await import("/src/lib/stores/layout.svelte.ts");
  const store = getLayoutStore();
  for (const r of store.racks) {
    const cards = r.devices.filter(
      (d) => d.device_type.startsWith("hd-card-") && d.container_id,
    );
    const byContainer = new Map();
    for (const card of cards) {
      const list = byContainer.get(card.container_id) ?? [];
      list.push(card);
      byContainer.set(card.container_id, list);
    }
    for (const [containerId, list] of byContainer) {
      if (list.length >= 2 && list[0].slot_id !== list[1].slot_id) {
        return {
          rackId: r.id,
          containerId,
          firstId: list[0].id,
          secondId: list[1].id,
        };
      }
    }
  }
  return null;
});
if (!target) {
  console.log(JSON.stringify({ error: "no swappable board cards found" }));
  await browser.close();
  process.exit(1);
}

const snapshot = () =>
  page.evaluate(({ firstId, secondId }) => {
    const inst = window.__rack3d;
    const probe = inst.debugProbe();
    const x = (id) => {
      const object = inst.deviceAnchors.get(id) ?? inst.deviceMeshes.get(id);
      return object
        ? +object.getWorldPosition(object.position.clone()).x.toFixed(5)
        : null;
    };
    return {
      firstX: x(firstId),
      secondX: x(secondId),
      setRacksCount: probe.setRacksCount,
      cardFastPathCount: probe.cardSlotFastPathCount,
      cardFastPathReject: probe.cardSlotFastPathReject,
      renderCount: probe.renderCount,
    };
  }, target);

const before = await snapshot();
const swapped = await page.evaluate(async (t) => {
  const { getLayoutStore } = await import("/src/lib/stores/layout.svelte.ts");
  return getLayoutStore().swapContainerChildren(
    t.rackId,
    t.containerId,
    t.firstId,
    t.secondId,
  );
}, target);
await page.waitForTimeout(900);
const after = await snapshot();

// 2) Outline 强度：这次确实改的是 outline 本身，不只是 wireframe。
const outline = await page.evaluate(() => {
  const probe = window.__rack3d.debugProbe();
  return {
    alpha: probe.post.outlineAlpha,
    occludedAlpha: probe.post.outlineOccludedAlpha,
    thickness: probe.post.outlineThickness,
    glow: probe.post.outlineGlow,
  };
});

// 3) 正交聚焦与开门共用 500ms easeOutCubic，中途进度应同步。
const sync = await page.evaluate(async () => {
  const inst = window.__rack3d;
  inst.setCameraMode("ortho");
  inst.closeAllDoors();
  inst.resetView(null, true);
  await new Promise((resolve) => setTimeout(resolve, 650));
  const startDistance = inst.cameraStatus().distance;
  const startDoor = inst.debugProbe().doorAnimation["rack-0"].front.progress;
  inst.setSelectedRack("rack-0");
  inst.focusRack("rack-0");
  await new Promise((resolve) => setTimeout(resolve, 230));
  const midDoor = inst.debugProbe().doorAnimation["rack-0"].front;
  const mid = {
    distance: inst.cameraStatus().distance,
    door: midDoor.progress,
    current: midDoor.current,
    from: midDoor.from,
    target: midDoor.target,
    cameraAnimating: inst.debugProbe().post.outlineSelected > 0,
    doorAnimating: midDoor.animating,
  };
  await new Promise((resolve) => setTimeout(resolve, 500));
  const endDoor = inst.debugProbe().doorAnimation["rack-0"].front;
  const end = {
    distance: inst.cameraStatus().distance,
    door: endDoor.progress,
    current: endDoor.current,
    from: endDoor.from,
    target: endDoor.target,
    doorAnimating: endDoor.animating,
  };
  const targetDistance = end.distance;
  const cameraProgress =
    Math.abs(startDistance - targetDistance) > 1e-6
      ? (startDistance - mid.distance) / (startDistance - targetDistance)
      : 1;
  return {
    startDistance,
    startDoor,
    mid,
    end,
    cameraProgress: +cameraProgress.toFixed(3),
    syncDelta: +Math.abs(cameraProgress - mid.door).toFixed(3),
  };
});

await browser.close();
const assertions = {
  cardSwapped: swapped === true && before.firstX !== after.firstX,
  cardSlotFastPath:
    after.setRacksCount === before.setRacksCount &&
    after.cardFastPathCount === before.cardFastPathCount + 1 &&
    after.renderCount > before.renderCount,
  outlineStronger:
    outline.alpha === 2.2 &&
    outline.occludedAlpha === 1.3 &&
    outline.thickness === 4 &&
    outline.glow === 0,
  doorFocusSynced:
    sync.startDoor <= 0.01 &&
    sync.mid.door > 0.2 &&
    sync.mid.door < 0.98 &&
    sync.mid.doorAnimating === true &&
    sync.end.door >= 0.99 &&
    sync.end.doorAnimating === false &&
    sync.syncDelta < 0.18,
  noErrors: errors.length === 0,
};
const result = {
  assertions,
  ok: Object.values(assertions).every(Boolean),
  target,
  before,
  after,
  outline,
  sync,
  errors,
};
console.log(JSON.stringify(result, null, 2));
process.exitCode = result.ok ? 0 : 1;
