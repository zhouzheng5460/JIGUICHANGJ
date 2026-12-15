/** 回归：2D 交换板卡坞内两张板卡的槽位后，3D 列位置必须同步。 */
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
import YAML from "yaml";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const BASE_URL = process.env.RACK3D_URL ?? "http://localhost:5183/";
const LAYOUT_ID = "diag-card-reorder";
const base = YAML.parse(
  readFileSync("C:/Users/Administrator/Desktop/layout.rackula.yaml", "utf8"),
);
const layout = JSON.parse(JSON.stringify(base));
layout.metadata = { ...base.metadata, id: LAYOUT_ID, name: "板卡排序诊断" };
const workspace = {
  schemaVersion: 2,
  activeId: LAYOUT_ID,
  openTabs: [LAYOUT_ID],
  library: {
    [LAYOUT_ID]: {
      name: "板卡排序诊断",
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
await page.waitForTimeout(1500);
await page.evaluate(() => {
  const inst = window.__rack3d;
  window.__diag = { setRacks: 0 };
  const original = inst.setRacks.bind(inst);
  inst.setRacks = (...args) => {
    window.__diag.setRacks += 1;
    return original(...args);
  };
});

const target = await page.evaluate(async () => {
  const { getLayoutStore } = await import("/src/lib/stores/layout.svelte.ts");
  const store = getLayoutStore();
  for (const rack of store.racks) {
    const cards = rack.devices.filter(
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
          rackId: rack.id,
          containerId,
          firstId: list[0].id,
          secondId: list[1].id,
          firstSlot: list[0].slot_id,
          secondSlot: list[1].slot_id,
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
      return object ? +object.getWorldPosition(object.position.clone()).x.toFixed(5) : null;
    };
    return {
      firstX: x(firstId),
      secondX: x(secondId),
      setRacks: window.__diag.setRacks,
      setRacksCount: probe.setRacksCount,
      cardFastPathCount: probe.cardSlotFastPathCount,
      cardFastPathReject: probe.cardSlotFastPathReject,
      renderCount: probe.renderCount,
    };
  }, target);

const before = await snapshot();
const swapped = await page.evaluate(async ({ rackId, containerId, firstId, secondId }) => {
  const { getLayoutStore } = await import("/src/lib/stores/layout.svelte.ts");
  const store = getLayoutStore();
  return store.swapContainerChildren(rackId, containerId, firstId, secondId);
}, target);
await page.waitForTimeout(1400);
const after = await snapshot();
const slots = await page.evaluate(async ({ rackId, firstId, secondId }) => {
  const { getLayoutStore } = await import("/src/lib/stores/layout.svelte.ts");
  const store = getLayoutStore();
  const rack = store.racks.find((r) => r.id === rackId);
  return {
    first: rack.devices.find((d) => d.id === firstId)?.slot_id,
    second: rack.devices.find((d) => d.id === secondId)?.slot_id,
  };
}, target);

const assertions = {
  swapAccepted: swapped === true && slots.first === target.secondSlot,
  positionsDiffer: before.firstX !== null && Math.abs(before.firstX - before.secondX) > 0.01,
  cardsSwappedIn3D:
    Math.abs(after.firstX - before.secondX) < 0.01 &&
    Math.abs(after.secondX - before.firstX) < 0.01,
  // 换槽只做局部平移：setRacks 仍会被调用，但不再触发全量重建。
  cardSlotFastPath:
    after.setRacksCount === before.setRacksCount &&
    after.cardFastPathCount === before.cardFastPathCount + 1,
  keepsRendering: after.renderCount > before.renderCount,
  noBrowserErrors: errors.length === 0,
};
const ok = Object.values(assertions).every(Boolean);
console.log(
  JSON.stringify(
    { ok, assertions, target, before, after, slots, errors },
    null,
    2,
  ),
);
await browser.close();
if (!ok) process.exitCode = 1;
