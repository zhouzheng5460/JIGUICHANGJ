/**
 * 诊断：板卡换槽后，灯实例的世界 X 是否跟随板卡面板移动。
 */
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
import YAML from "yaml";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const BASE_URL =
  (process.env.RACK3D_URL ?? "http://localhost:5183/") +
  (process.env.RACK3D_QUERY ?? "");
const LAYOUT_ID = "diag-card-lamp-pos";
const base = YAML.parse(
  readFileSync("C:/Users/Administrator/Desktop/layout.rackula.yaml", "utf8"),
);
const rack = JSON.parse(JSON.stringify(base.racks[0]));
rack.id = "rack-0";
rack.name = "机柜";
// 默认完整布局；RACK3D_MINIMAL=1 时只留一个坞 + 两块卡。
if (process.env.RACK3D_MINIMAL === "1") {
  const bay = rack.devices.find((d) => d.device_type === "hd-frame-12u-bay");
  const cards = rack.devices.filter(
    (d) => d.container_id === bay?.id && d.device_type.startsWith("hd-card-"),
  );
  if (bay && cards.length >= 2) {
    const keep = new Set([bay.id, cards[0].id, cards[1].id]);
    cards[0].slot_id = "slot-1";
    cards[1].slot_id = "slot-2";
    rack.devices = rack.devices.filter((d) => keep.has(d.id));
  }
}
const layout = {
  ...base,
  metadata: { ...base.metadata, id: LAYOUT_ID, name: "板卡灯位诊断" },
  racks: [rack],
};
const workspace = {
  schemaVersion: 2,
  activeId: LAYOUT_ID,
  openTabs: [LAYOUT_ID],
  library: {
    [LAYOUT_ID]: {
      name: "板卡灯位诊断",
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
await page.waitForFunction(
  () => window.__rack3d?.debugProbe?.().renderPaused === false,
  null,
  { timeout: 30000 },
);
await page.waitForTimeout(1200);

const sample = async () =>
  page.evaluate(async () => {
    const { getLayoutStore } = await import("/src/lib/stores/layout.svelte.ts");
    const store = getLayoutStore();
    const inst = window.__rack3d;
    const runtime = inst.racks[0];
    const out = {
      cards: [],
      probe: inst.debugProbe(),
      lampKeys: [...runtime.boardLights.keys()].slice(0, 10),
      deviceTypes: store.racks[0].devices.map((d) => d.device_type),
    };
    const contentWorld = runtime.lodContent.matrixWorld.elements;
    // contentRoot 的世界平移（matrixWorld 第 12/13/14 项）
    const cwx = contentWorld[12];
    for (const device of store.racks[0].devices) {
      if (!device.device_type?.startsWith("hd-card-")) continue;
      const anchor = inst.deviceAnchors.get(device.id);
      const model = inst.deviceModelGroups.get(device.id);
      const lamps = [];
      const parents = [];
      for (const [key, light] of runtime.boardLights) {
        if (!key.startsWith(`${device.id}:`) || light.kind !== "instance") continue;
        const m = light.mesh.instanceMatrix.array;
        const base = light.index * 16;
        // 灯实例矩阵存的是相对 contentRoot 的平移，contentRoot 世界平移要叠加。
        lamps.push(+(m[base + 12] + cwx).toFixed(5));
        parents.push({
          parentIsModel: light.parent === model,
          parentIsGroup: light.parent === runtime.group,
          parentX: light.parent ? +light.parent.position.x.toFixed(5) : null,
          localX: +light.localMatrix.elements[12].toFixed(5),
        });
      }
      out.cards.push({
        id: device.id,
        slotId: device.slot_id,
        cardSlotCol: device.cardSlotCol,
        anchorX: anchor ? +anchor.position.x.toFixed(5) : null,
        anchorY: anchor ? +anchor.position.y.toFixed(5) : null,
        modelX: model ? +model.position.x.toFixed(5) : null,
        modelY: model ? +model.position.y.toFixed(5) : null,
        lampXs: lamps,
        lampYs: (() => {
          const out = [];
          for (const [key, light] of runtime.boardLights) {
            if (!key.startsWith(`${device.id}:`) || light.kind !== "instance") continue;
            const m = light.mesh.instanceMatrix.array;
            out.push(+(m[light.index * 16 + 13] + cwx).toFixed(5));
          }
          return out;
        })(),
        parent0: parents[0] ?? null,
      });
    }
    return out;
  });

const before = await sample();
const actionKind = process.env.RACK3D_ACTION ?? "swap";
const action = await page.evaluate(async (kind) => {
  const { getLayoutStore } = await import("/src/lib/stores/layout.svelte.ts");
  const store = getLayoutStore();
  const rack = store.racks[0];
  const cards = rack.devices.filter(
    (d) => d.device_type.startsWith("hd-card-") && d.container_id,
  );
  if (cards.length < 2) return { error: "not enough cards", count: cards.length };
  const first = cards[0];
  const second = cards[1];
  if (kind === "swap") {
    const accepted = store.swapContainerChildren(
      rack.id,
      first.container_id,
      first.id,
      second.id,
    );
    return {
      kind, accepted,
      first: first.id, second: second.id,
      firstSlot: first.slot_id, secondSlot: second.slot_id,
    };
  }
  if (kind === "move") {
    const index = rack.devices.indexOf(first);
    const accepted = store.moveDeviceToSlot(rack.id, index);
    return { kind, accepted, first: first.id, index, firstSlot: first.slot_id };
  }
  if (kind === "duplicate") {
    const index = rack.devices.indexOf(first);
    const result = store.duplicateDevice(rack.id, index);
    return { kind, result, first: first.id, index };
  }
  if (kind === "carrierU") {
    // 改父坞的 U 位（垂直移动），板卡 position 由 carrier 派生。
    const carrier = store.racks[0].devices.find((d) => d.id === first.container_id);
    const beforeU = carrier?.position;
    if (carrier) carrier.position = beforeU + 6;
    return { kind, carrierId: first.container_id, beforeU, afterU: carrier?.position };
  }
  if (kind === "farSlot") {
    // 同坞内大跨度：第一块卡从 slot-1 直接挪到 slot-12（复现截图最右面板无灯）。
    const before = first.slot_id;
    first.slot_id = "slot-12";
    return { kind, first: first.id, before, after: first.slot_id, containerId: first.container_id };
  }
  if (kind === "crossBay") {
    // 跨坞移动：把第一块卡改挂到另一个 12U 板卡坞的空槽。
    const bays = store.racks[0].devices.filter(
      (d) => d.device_type === "hd-frame-12u-bay" && d.id !== first.container_id,
    );
    if (!bays.length) return { kind, error: "no other bay" };
    const target = bays[0];
    const before = { containerId: first.container_id, slotId: first.slot_id };
    first.container_id = target.id;
    first.slot_id = "slot-12";
    return { kind, before, after: { containerId: first.container_id, slotId: first.slot_id } };
  }
  // UI 编辑条路径
  const { getSelectionStore } = await import("/src/lib/stores/selection.svelte.ts");
  const { createActionDispatch } = await import("/src/lib/actions/dispatch.ts");
  const dispatch = createActionDispatch();
  getSelectionStore().selectDevice(rack.id, first.id, "front");
  await new Promise((r) => setTimeout(r, 150));
  const slotBefore = first.slot_id;
  dispatch["move-container-child-right"]();
  const moved = store.racks[0].devices.find((d) => d.id === first.id)?.slot_id !== slotBefore;
  return { kind, accepted: moved, first: first.id, slotBefore };
}, actionKind);
await page.waitForTimeout(1000);
const after = await sample();

const summary = {
  action,
  before: before.cards.map((c) => ({
    id: c.id, slot: c.slotId, col: c.cardSlotCol,
    anchorX: c.anchorX, anchorY: c.anchorY, modelX: c.modelX, modelY: c.modelY,
    lamp0: c.lampXs[0] ?? null, lampY0: c.lampYs[0] ?? null, lampCount: c.lampXs.length, parent0: c.parent0,
  })),
  after: after.cards.map((c) => ({
    id: c.id, slot: c.slotId, col: c.cardSlotCol,
    anchorX: c.anchorX, anchorY: c.anchorY, modelX: c.modelX, modelY: c.modelY,
    lamp0: c.lampXs[0] ?? null, lampY0: c.lampYs[0] ?? null, lampCount: c.lampXs.length, parent0: c.parent0,
  })),
  deviceTypes: before.deviceTypes,
  lampKeys: before.lampKeys,
  probe: {
    fastPathBefore: before.probe.cardSlotFastPathCount,
    fastPathAfter: after.probe.cardSlotFastPathCount,
    setRacksBefore: before.probe.setRacksCount,
    setRacksAfter: after.probe.setRacksCount,
    rackRebuildBefore: before.probe.rackRebuildCount,
    rackRebuildAfter: after.probe.rackRebuildCount,
  },
  errors,
};
console.log(JSON.stringify(summary, null, 2));
await browser.close();
