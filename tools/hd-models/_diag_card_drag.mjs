/**
 * 真实 2D 拖拽板卡到空槽：捕获 3D 异常 / 灯位滞留 / 灯闪烁停止。
 */
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
import YAML from "yaml";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const BASE_URL =
  (process.env.RACK3D_URL ?? "http://localhost:5183/") +
  (process.env.RACK3D_QUERY ?? "");
const LAYOUT_ID = "diag-card-drag";
const base = YAML.parse(
  readFileSync("C:/Users/Administrator/Desktop/layout.rackula.yaml", "utf8"),
);
// 构造：一个 12U 坞 + 4 块卡（复现用户截图 slot 01/07/09/12），留大量空槽。
const rack = JSON.parse(JSON.stringify(base.racks[0]));
rack.id = "rack-0";
rack.name = "机柜";
const bay = rack.devices.find((d) => d.device_type === "hd-frame-12u-bay");
const cards = rack.devices.filter(
  (d) => d.container_id === bay?.id && d.device_type.startsWith("hd-card-"),
);
if (bay && cards.length >= 4) {
  const chosen = [cards[0], cards[5] ?? cards[1], cards[4] ?? cards[2], cards[9] ?? cards[3]];
  const slots = ["slot-1", "slot-7", "slot-9", "slot-12"];
  chosen.forEach((c, i) => {
    c.slot_id = slots[i];
    // 强制插入态，复现用户「正常板卡拖到空槽」场景
    if (c.custom_fields) {
      c.custom_fields.simState = { ...(c.custom_fields.simState ?? {}), removed: false };
    }
  });
  const keep = new Set([bay.id, ...chosen.map((c) => c.id)]);
  rack.devices = rack.devices.filter((d) => keep.has(d.id));
}
const layout = {
  ...base,
  metadata: { ...base.metadata, id: LAYOUT_ID, name: "板卡拖拽诊断" },
  racks: [rack],
};
const workspace = {
  schemaVersion: 2,
  activeId: LAYOUT_ID,
  openTabs: [LAYOUT_ID],
  library: {
    [LAYOUT_ID]: {
      name: "板卡拖拽诊断",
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
page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}\n${e.stack ?? ""}`));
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
await page.waitForTimeout(1500);
if (process.env.RACK3D_OPEN) {
  await page.evaluate(async () => {
    const { getLayoutStore } = await import("/src/lib/stores/layout.svelte.ts");
    const store = getLayoutStore();
    const rack = store.racks[0];
    const bay = rack.devices.find((d) => d.device_type === "hd-frame-12u-bay");
    window.__rack3d.openRackDoors(rack.id, "front");
    if (bay) window.__rack3d.focusDevice(bay.id);
    window.__rack3d.setViewPreset("front");
    window.__rack3d.setCameraDistance(3.2);
  });
  await page.waitForTimeout(1200);
}

const sample = async () =>
  page.evaluate(async () => {
    const { getLayoutStore } = await import("/src/lib/stores/layout.svelte.ts");
    const store = getLayoutStore();
    const inst = window.__rack3d;
    const runtime = inst.racks[0];
    const p = inst.debugProbe();
    const cwx = runtime.lodContent.matrixWorld.elements[12];
    const byDevice = {};
    for (const [key, light] of runtime.boardLights) {
      if (light.kind !== "instance") continue;
      const id = key.split(":")[0];
      const m = light.mesh.instanceMatrix.array;
      const x = +(m[light.index * 16 + 12] + cwx).toFixed(5);
      (byDevice[id] ??= []).push(x);
    }
    const devices = {};
    for (const d of store.racks[0].devices) {
      if (!d.device_type.startsWith("hd-card-")) continue;
      const model = inst.deviceModelGroups.get(d.id);
      const anchor = inst.deviceAnchors.get(d.id);
      devices[d.id] = {
        slot: d.slot_id,
        modelX: model ? +model.position.x.toFixed(5) : null,
        anchorX: anchor ? +anchor.position.x.toFixed(5) : null,
      };
    }
    return {
      devices,
      lamp0: Object.fromEntries(
        Object.entries(byDevice).map(([id, xs]) => [id, xs[0] ?? null]),
      ),
      lampCounts: Object.fromEntries(
        Object.entries(byDevice).map(([id, xs]) => [id, xs.length]),
      ),
      probe: {
        renderCount: p.renderCount,
        setRacksCount: p.setRacksCount,
        rackRebuildCount: p.rackRebuildCount,
        cardSlotFastPathCount: p.cardSlotFastPathCount,
        cardSlotFastPathReject: p.cardSlotFastPathReject,
        projectionFastPathCount: p.projectionFastPathCount,
        renderPaused: p.renderPaused,
      },
      lampKeys: [...runtime.boardLights.keys()],
      lampStates: Object.fromEntries(
        [...runtime.boardLights.entries()]
          .filter(([, l]) => l.blinkHz > 0)
          .map(([key, l]) => [key, { hz: l.blinkHz, on: l.blinkOn ?? null }]),
      ),
      detailDeviceIds: [
        ...new Set(
          runtime.sharedDetailBatches.flatMap((b) =>
            b.instances.map((s) => s.deviceId),
          ),
        ),
      ],
    };
  });

/** 逐灯采样相位：单点两次采样在 2Hz 下可能两端同号，容易假阴性。 */
const blinkSequence = async () => {
  const frames = [];
  for (let i = 0; i < 9; i += 1) {
    frames.push(
      await page.evaluate(() => {
        const inst = window.__rack3d;
        const out = {};
        for (const [key, light] of inst.racks[0].boardLights) {
          if (!light.blinkHz || light.blinkHz <= 0) continue;
          out[key] = light.blinkOn === true ? 1 : 0;
        }
        return out;
      }),
    );
    await page.waitForTimeout(80);
  }
  const keys = [...new Set(frames.flatMap((frame) => Object.keys(frame)))];
  return Object.fromEntries(
    keys.map((key) => [key, frames.map((frame) => frame[key] ?? "-").join("")]),
  );
};

const before = await sample();
const blinkBefore = await blinkSequence();
if (process.env.RACK3D_SHOTS) {
  await page.screenshot({ path: process.env.RACK3D_SHOTS.replace(".png", "-before.png") });
}

// 找到 slot-1 的板卡 DOM 和 slot-2（空槽）的 DOM 位置。
const info = await page.evaluate(async () => {
  const cards = [...document.querySelectorAll(".container-child[data-device-uuid]")];
  const slots = [...document.querySelectorAll(".bay-slot-number")].map((el) => {
    const r = el.getBoundingClientRect();
    return { label: el.textContent?.trim(), x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  return {
    cards: cards.map((el) => ({
      uuid: el.getAttribute("data-device-uuid"),
      rect: (() => { const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width, h: r.height }; })(),
      label: el.getAttribute("aria-label"),
    })),
    slots,
  };
});
if (info.cards.length < 1 || info.slots.length < 2) {
  console.log(JSON.stringify({ error: "no cards or slots in DOM", info, errors }, null, 2));
  await browser.close();
  process.exit(1);
}
const src = info.cards[0]; // slot-1 的卡
// 找 slot-2（空槽）的编号文本位置；没有就取第二个槽。
const slot2 = info.slots.find((s) => s.label === "02") ?? info.slots[1];
const targetX = slot2.x;
const targetY = src.rect.y;

await page.mouse.move(src.rect.x, src.rect.y);
await page.mouse.down();
await page.mouse.move(targetX, targetY, { steps: 12 });
await page.mouse.up();
await page.waitForTimeout(1500);

const after = await sample();
const blinkAfter = await blinkSequence();
if (process.env.RACK3D_SHOTS) {
  await page.screenshot({ path: process.env.RACK3D_SHOTS });
}
const blinking = (seq) => Object.values(seq).filter((s) => s.includes("0") && s.includes("1")).length;

const newId = Object.keys(after.devices).find((id) => !before.devices[id]);
const summary = {
  drag: { src: src.uuid, newId, srcLabel: src.label, fromX: src.rect.x, toX: targetX, slot2Label: slot2.label },
  before: { devices: before.devices, lamp0: before.lamp0, probe: before.probe, lampKeys: before.lampKeys, lampStates: before.lampStates, detailDeviceIds: before.detailDeviceIds },
  after: { devices: after.devices, lamp0: after.lamp0, probe: after.probe, lampKeys: after.lampKeys, lampStates: after.lampStates, detailDeviceIds: after.detailDeviceIds },
  lampMismatch: Object.keys(before.lamp0).filter((id) => {
    const a = after.devices[id], b = before.devices[id];
    return a && b && Math.abs((after.lamp0[id] - before.lamp0[id]) - (a.anchorX - b.anchorX)) > 1e-3;
  }),
  stale: {
    lamps: before.lampKeys.filter((key) => !after.lampKeys.includes(key)),
    details: before.detailDeviceIds.filter((id) => !after.detailDeviceIds.includes(id)),
  },
  renderDelta: after.probe.renderCount - before.probe.renderCount,
  blink: {
    beforeBlinking: blinking(blinkBefore),
    afterBlinking: blinking(blinkAfter),
    before: blinkBefore,
    after: blinkAfter,
    newCard: newId ? Object.fromEntries(Object.entries(blinkAfter).filter(([k]) => k.startsWith(newId))) : {},
  },
  errors,
};
summary.ok =
  !newId &&
  !errors.length &&
  after.probe.rackRebuildCount === before.probe.rackRebuildCount &&
  after.probe.cardSlotFastPathCount > before.probe.cardSlotFastPathCount &&
  !summary.lampMismatch.length &&
  !summary.stale.lamps.length &&
  !summary.stale.details.length &&
  summary.blink.afterBlinking > 0 &&
  summary.blink.afterBlinking === summary.blink.beforeBlinking;
console.log(JSON.stringify(summary, null, 2));
await browser.close();
if (!summary.ok) process.exitCode = 1;
