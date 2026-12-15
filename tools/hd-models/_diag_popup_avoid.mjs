/** 弹窗避让诊断：近景聚焦后四方位择优、过度遮挡隐藏、隐藏后不闪烁。 */
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import YAML from "yaml";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const BASE_URL = process.env.RACK3D_URL ?? "http://localhost:5183/";
const LAYOUT_ID = "diag-popup-avoid";
const base = YAML.parse(
  readFileSync("C:/Users/Administrator/Desktop/layout.rackula.yaml", "utf8"),
);

const rack = JSON.parse(JSON.stringify(base.racks[0]));
rack.id = "rack-popup";
rack.name = "弹窗避让诊断";
const bay = rack.devices.find((d) => d.device_type === "hd-frame-12u-bay");
const cards = rack.devices.filter(
  (d) => d.container_id === bay.id && d.device_type.startsWith("hd-card-"),
);
bay.id = randomUUID();
const card = cards[0];
card.id = randomUUID();
card.container_id = bay.id;
card.slot_id = "slot-1";
card.custom_fields = {
  ...(card.custom_fields ?? {}),
  simState: { ...(card.custom_fields?.simState ?? {}), removed: false },
};
rack.devices = [bay, card];

const layout = {
  ...base,
  metadata: { ...base.metadata, id: LAYOUT_ID, name: "弹窗避让诊断" },
  racks: [rack],
};
const workspace = {
  schemaVersion: 2,
  activeId: LAYOUT_ID,
  openTabs: [LAYOUT_ID],
  library: {
    [LAYOUT_ID]: {
      name: "弹窗避让诊断",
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
  viewport:
    process.env.RACK3D_VIEWPORT === "narrow"
      ? { width: 1400, height: 900 }
      : { width: 2400, height: 1200 },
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
const toggle = page.locator('button:has-text("3D"), [aria-label*="3D"]');
if (await toggle.count()) await toggle.first().click();
await page.waitForFunction(
  () => window.__rack3d?.debugProbe?.().rendererReady === true,
  null,
  { timeout: 30000 },
);
await page.waitForTimeout(1000);

await page.evaluate(
  async ({ rackId, deviceId }) => {
    const { getSelectionStore } = await import(
      "/src/lib/stores/selection.svelte.ts"
    );
    getSelectionStore().selectDevice(rackId, deviceId);
  },
  { rackId: rack.id, deviceId: card.id },
);
// 聚焦 tween 500ms + 开门 tween，留足余量后采样稳定构图。
await page.waitForTimeout(1400);

const read = () =>
  page.evaluate(
    (deviceId) => {
      const inst = window.__rack3d;
      const small = inst.getDeviceAnchor(deviceId, 248, 250);
      const big = inst.getDeviceAnchor(deviceId, 1000, 720);
      const avoid = inst.getDeviceScreenBox(deviceId);
      const overlapRatio = (anchor, w, h) => {
        if (!anchor || !avoid) return null;
        const gap = 14;
        let box;
        if (anchor.placement === "above") {
          box = { left: anchor.x - w / 2, right: anchor.x + w / 2, top: anchor.y - gap - h, bottom: anchor.y - gap };
        } else if (anchor.placement === "below") {
          box = { left: anchor.x - w / 2, right: anchor.x + w / 2, top: anchor.y + gap, bottom: anchor.y + gap + h };
        } else if (anchor.placement === "left") {
          box = { left: anchor.x - gap - w, right: anchor.x - gap, top: anchor.y - h / 2, bottom: anchor.y + h / 2 };
        } else {
          box = { left: anchor.x + gap, right: anchor.x + gap + w, top: anchor.y - h / 2, bottom: anchor.y + h / 2 };
        }
        const area = Math.max(0, Math.min(box.right, avoid.right) - Math.max(box.left, avoid.left)) *
          Math.max(0, Math.min(box.bottom, avoid.bottom) - Math.max(box.top, avoid.top));
        return +(area / Math.max(1, (avoid.right - avoid.left) * (avoid.bottom - avoid.top))).toFixed(3);
      };
      const dom = document.querySelector(".device-popup");
      const rect = dom?.getBoundingClientRect();
      const canvas = inst.canvas.getBoundingClientRect();
      return {
        small,
        big,
        avoid,
        smallOverlap: overlapRatio(small, 248, 250),
        bigOverlap: overlapRatio(big, 1000, 720),
        status: inst.debugProbe().camera,
        distance: +(window.__rack3d.cameraStatus?.().distance ?? 0).toFixed(2),
        popupVisible: !!dom,
        popupClass: dom?.className ?? null,
        popupRect: rect
          ? {
              left: +(rect.left - canvas.left).toFixed(1),
              top: +(rect.top - canvas.top).toFixed(1),
              right: +(rect.right - canvas.left).toFixed(1),
              bottom: +(rect.bottom - canvas.top).toFixed(1),
            }
          : null,
        canvas: { width: canvas.width, height: canvas.height },
      };
    },
    card.id,
  );

const normal = await read();

// 把卡片撑大到与聚焦后的设备投影大面积重叠，验证「先移位、避不开再隐藏」。
await page.addStyleTag({
  content: ".device-popup { width: 900px !important; height: 620px !important; }",
});
await page.waitForTimeout(900);
const enlarged = await read();
const stability = [];
for (let i = 0; i < 10; i += 1) {
  stability.push((await read()).popupVisible);
  await page.waitForTimeout(120);
}

const placements = ["above", "below", "left", "right"];
const inViewport = (anchor, canvas) =>
  !!anchor &&
  anchor.x >= 0 &&
  anchor.x <= canvas.width &&
  anchor.y >= 0 &&
  anchor.y <= canvas.height;
const classMatches = (sample) =>
  !sample.popupVisible ||
  (sample.small?.placement === "above"
    ? !sample.popupClass.includes("below") &&
      !sample.popupClass.includes("left") &&
      !sample.popupClass.includes("right")
    : sample.popupClass.includes(sample.small.placement));

const assertions = {
  smallPlacementValid: placements.includes(normal.small?.placement),
  smallInsideViewport: inViewport(normal.small, normal.canvas),
  smallNotOccluded: normal.small?.occluded === false,
  popupVisibleNormally: normal.popupVisible === true,
  popupClassMatchesPlacement: classMatches(normal),
  bigOccluded: enlarged.big?.occluded === true,
  enlargedHidden: enlarged.popupVisible === false,
  hideStable: stability.every((v) => v === false),
  noPageErrors: errors.length === 0,
};
const ok = Object.values(assertions).every(Boolean);

const result = { ok, assertions, normal, enlarged, stability, errors };
console.log(JSON.stringify(result, null, 2));
await browser.close();
if (!ok) process.exitCode = 1;
