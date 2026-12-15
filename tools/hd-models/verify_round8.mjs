/**
 * 第 8 轮验证（导轨 flex 自动排布 + 空开/电源）：
 *  - 2D：导轨架画出电源支架 + DIN 轨道；器件按**实际毫米宽度**排布（不是格子数）
 *  - 2D：同轨换位（拖到别的器件左半边 → 插到它前面）
 *  - 2D：导轨放不下时拒绝放置（不会退化成按 U 位摆进机柜）
 *  - 3D：导轨架（支架 + 轨道）与器件按同一份毫米坐标渲染
 */
import { chromium } from "playwright-core";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const URL = process.env.RACK3D_URL ?? "http://localhost:5200/";
const SHOT_DIR = process.env.SHOT_DIR ?? "C:/Users/Administrator/WorkBuddy/2026-09-15-13-53-44";

const railSlots = () => [
  {
    id: "slot-1",
    name: "安装位 1",
    position: { row: 0, col: 0 },
    width_fraction: 1,
    height_units: 1,
    mountKind: "rail",
    accepts: ["power", "other"],
  },
];

const RAIL_MM = 815 - 80; // 机柜宽 - 内部留边

const layout = {
  version: "26.9.0",
  name: "第 8 轮验证",
  racks: [
    {
      id: "hd-rack-1",
      name: "HD 导轨柜",
      height: 74,
      width: 19,
      width_mm: 815,
      height_mm: 2200,
      door_type: "double",
      desc_units: false,
      show_rear: true,
      form_factor: "hd",
      starting_unit: 1,
      position: 0,
      depth_mm: 753,
      devices: [
        { id: "frame-a", device_type: "hd-frame-6u-rail", position: 6, face: "front", ports: [], auto_created: false },
        { id: "psu-a1", device_type: "hd-psu-large", position: 0, face: "front", ports: [], container_id: "frame-a", slot_id: "slot-1", auto_created: false },
        { id: "brk-a1", device_type: "hd-breaker", position: 0, face: "front", ports: [], container_id: "frame-a", slot_id: "slot-1", auto_created: false },
        { id: "frame-b", device_type: "hd-frame-12u-rail", position: 48, face: "front", ports: [], auto_created: false },
        { id: "psu-b1", device_type: "hd-psu-large", position: 0, face: "front", ports: [], container_id: "frame-b", slot_id: "slot-1", auto_created: false },
        { id: "psu-b2", device_type: "hd-psu-large", position: 0, face: "front", ports: [], container_id: "frame-b", slot_id: "slot-1", auto_created: false },
        { id: "psu-b3", device_type: "hd-psu-large", position: 0, face: "front", ports: [], container_id: "frame-b", slot_id: "slot-1", auto_created: false },
        { id: "psu-b4", device_type: "hd-psu-large", position: 0, face: "front", ports: [], container_id: "frame-b", slot_id: "slot-1", auto_created: false },
        { id: "psu-b5", device_type: "hd-psu-large", position: 0, face: "front", ports: [], container_id: "frame-b", slot_id: "slot-1", auto_created: false },
      ],
    },
  ],
  device_types: [
    { slug: "hd-frame-6u-rail", model: "HD 6U 导轨架", u_height: 6, category: "shelf", subdevice_role: "parent", is_full_depth: false, colour: "#4a7a8a", slots: railSlots() },
    { slug: "hd-frame-12u-rail", model: "HD 12U 导轨架", u_height: 12, category: "shelf", subdevice_role: "parent", is_full_depth: false, colour: "#4a7a8a", slots: railSlots() },
    {
      slug: "hd-breaker",
      model: "空开",
      u_height: 1,
      category: "other",
      subdevice_role: "child",
      is_full_depth: false,
      colour: "#e8eaee",
      custom_fields: { allowRailMount: true, rail: { wMM: 35.9, hMM: 97.9, dMM: 62, heat: "normal", minClearanceMM: 0 } },
    },
    {
      slug: "hd-psu",
      model: "电源",
      u_height: 1,
      category: "power",
      subdevice_role: "child",
      is_full_depth: false,
      colour: "#23272e",
      custom_fields: { allowRailMount: true, rail: { wMM: 40, hMM: 130, dMM: 110, heat: "hot", minClearanceMM: 9 } },
    },
    {
      slug: "hd-psu-large",
      model: "大电源",
      u_height: 1,
      category: "power",
      subdevice_role: "child",
      is_full_depth: false,
      colour: "#23272e",
      custom_fields: { allowRailMount: true, rail: { wMM: 132.2, hMM: 160.4, dMM: 130, heat: "hot", minClearanceMM: 9 } },
    },
  ],
  settings: { display_mode: "label", show_labels_on_images: false },
  metadata: { id: "3f2504e0-4f89-11d3-9a0c-0305e82c3308", name: "第 8 轮验证", schema_version: "1.1" },
};

const workspace = {
  schemaVersion: 2,
  activeId: "hd-r8",
  openTabs: ["hd-r8"],
  library: {
    "hd-r8": {
      name: "第 8 轮验证",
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
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 2 });
page.setDefaultTimeout(5000);
const errors = [];
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
page.on("pageerror", (e) => errors.push("PAGEERROR: " + e.message));

await page.addInitScript(({ ws, body }) => {
  localStorage.setItem("Rackula:workspace", JSON.stringify(ws));
  localStorage.setItem("Rackula:layout:hd-r8", JSON.stringify({ layout: body }));
}, { ws: workspace, body: layout });

await page.goto(URL, { waitUntil: "domcontentloaded", timeout: 30000 });
await page.waitForTimeout(2000);

const result = {};

// ---------- 1) 2D 导轨排布 ----------
result.rail2d = await page.evaluate(() => {
  const box = (el) => {
    const r = el.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  };
  const frames = [...document.querySelectorAll(".rack-device")]
    .filter((g) => g.querySelector(".rail-plate"));
  return {
    frameCount: frames.length,
    plates: document.querySelectorAll(".rail-plate").length,
    din: document.querySelectorAll(".rail-din").length,
    overflow: document.querySelectorAll(".rail-overflow").length,
    frames: frames.map((frame) => {
      const body = frame.querySelector(".device-rect") ?? frame.querySelector(".rail-plate");
      const bodyBox = box(body);
      const mmToPx = bodyBox.w / (815 - 80);
      const children = [...frame.querySelectorAll(".container-child")].map((child) => {
        const rect = child.querySelector(".child-device-rect");
        const b = box(rect);
        return {
          label: child.getAttribute("aria-label"),
          xMM: (b.x - bodyBox.x) / mmToPx,
          wMM: b.w / mmToPx,
          hMM: b.h / mmToPx,
        };
      });
      return { plateW: bodyBox.w, mmToPx, children };
    }),
  };
});

// 2D 特写截图
const railEls = page.locator(".rack-device:has(.rail-plate)");
if (await railEls.count()) {
  await railEls.first().screenshot({ path: `${SHOT_DIR}/_r8-rail-2d.png` });
}

const readDevices = () =>
  page.evaluate(() => {
    const raw = localStorage.getItem("Rackula:layout:hd-r8");
    if (!raw) return null;
    const devices = JSON.parse(raw)?.layout?.racks?.[0]?.devices ?? [];
    return devices.map((d) => ({
      id: d.id,
      type: d.device_type,
      container: d.container_id ?? null,
    }));
  });
const orderOf = (devices, containerId) =>
  devices.filter((d) => d.container === containerId).map((d) => d.id);

// ---------- 2) 同轨换位：把空开拖到大电源左半边 → 插到前面 ----------
{
  const frameA = railEls.first();
  const children = frameA.locator(".container-child");
  const from = await children.nth(1).boundingBox();
  const to = await children.nth(0).boundingBox();
  if (from && to) {
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(from.x + from.width / 2 + 12, from.y + from.height / 2 + 12, { steps: 4 });
    await page.mouse.move(to.x + to.width * 0.2, to.y + to.height / 2, { steps: 10 });
    await page.waitForTimeout(300);
    result.ghostOnReorder = await page.evaluate(() => ({
      ghost: document.querySelectorAll(".rail-ghost").length,
      invalid: document.querySelectorAll(".rail-ghost.invalid").length,
      label: document.querySelector(".rail-ghost-label")?.textContent ?? null,
    }));
    if (await railEls.count()) {
      await railEls.first().screenshot({ path: `${SHOT_DIR}/_r8-rail-drag.png` });
    }
    await page.mouse.up();
    await page.waitForTimeout(2600);
  }
}
result.afterReorder = orderOf((await readDevices()) ?? [], "frame-a");
result.rail2dAfterReorder = await page.evaluate(() => {
  const frame = [...document.querySelectorAll(".rack-device")].find((g) =>
    g.querySelector(".rail-plate"),
  );
  if (!frame) return null;
  const plate = frame.querySelector(".device-rect") ?? frame.querySelector(".rail-plate");
  const pb = plate.getBoundingClientRect();
  const mmToPx = pb.width / (815 - 80);
  return [...frame.querySelectorAll(".container-child")].map((child) => {
    const b = child.querySelector(".child-device-rect").getBoundingClientRect();
    return { label: child.getAttribute("aria-label"), xMM: (b.x - pb.x) / mmToPx };
  });
});

// ---------- 3) 导轨放不下 → 拒绝放置 ----------
{
  const frameA = railEls.first();
  const frameB = railEls.nth(1);
  const from = await frameA.locator(".container-child").first().boundingBox();
  const to = await frameB.locator(".rail-plate").boundingBox();
  if (from && to) {
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(from.x + from.width / 2 + 12, from.y + from.height / 2 + 12, { steps: 4 });
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 10 });
    await page.waitForTimeout(300);
    result.dropPreviewWhenFull = await page.evaluate(() => ({
      dropPreview: document.querySelectorAll(".drop-preview").length,
      ghost: document.querySelectorAll(".rail-ghost").length,
      ghostInvalid: document.querySelectorAll(".rail-ghost.invalid").length,
      label: document.querySelector(".rail-ghost-label")?.textContent ?? null,
    }));
    await page.mouse.up();
    await page.waitForTimeout(2600);
  }
}
const afterFull = (await readDevices()) ?? [];
result.afterFullDrop = {
  a: orderOf(afterFull, "frame-a"),
  b: orderOf(afterFull, "frame-b"),
  psuA1Container: afterFull.find((d) => d.id === "psu-a1")?.container ?? null,
  strayTopLevel: afterFull.filter((d) => !d.container && !d.type.startsWith("hd-frame-")).map((d) => d.id),
};

// ---------- 4) 3D ----------
const toggle = page.locator('button:has-text("3D"), [aria-label*="3D"]');
if (await toggle.count()) {
  await toggle.first().click();
  await page.waitForTimeout(3000);
}

result.three = await page.evaluate(() => {
  const c = window.__rack3d;
  if (!c) return { noController: true };
  const rack = c.racks[0];
  const out = { railDevices: {}, railFrames: {} };
  rack.group.traverse((o) => {
    if (!o.isMesh) return;
    const id = o.userData?.deviceId;
    if (!id) return;
    const p = o.geometry?.parameters;
    if (!p?.width) return;
    const entry = (out.railDevices[id] ??= { boxes: 0, widths: [], xs: [] });
    entry.boxes += 1;
    entry.widths.push(Number(p.width.toFixed(4)));
    entry.xs.push(Number(o.position.x.toFixed(4)));
  });
  return out;
});

const canvasEl = page.locator("canvas").first();
const shots = [];
const shoot = async (name) => {
  await page.waitForTimeout(2200);
  if (await canvasEl.count()) {
    const path = `${SHOT_DIR}/_r8-3d-${name}.png`;
    await canvasEl.screenshot({ path });
    shots.push(path);
  }
};

// 整柜正视图（门打开）
await page.evaluate(() => {
  const c = window.__rack3d;
  if (!c) return;
  c.clearSelection();
  c.openRackDoors("hd-rack-1", "front");
  c.setViewPreset("front");
  c.focusRack("hd-rack-1");
});
await shoot("rack");

for (const [id, name] of [["frame-a", "frame"], ["psu-b1", "psu"], ["brk-a1", "breaker"]]) {
  await page.evaluate((deviceId) => {
    const c = window.__rack3d;
    if (!c) return;
    c.openRackDoors("hd-rack-1", "front");
    c.setViewPreset("front");
    c.setSelectedDevice(deviceId);
    c.focusDevice(deviceId);
  }, id);
  await shoot(name);
}
result.shots = shots;

console.log(JSON.stringify({ ...result, errors: errors.slice(0, 10) }, null, 2));
await browser.close();
