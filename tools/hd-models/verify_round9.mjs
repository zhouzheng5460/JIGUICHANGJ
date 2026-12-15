/**
 * 第 11 轮修正验证（沿用原脚本文件名）：
 *  - 导轨模块自由横向摆位 + 近距吸附，坐标写入 custom_fields.railXStartMM
 *  - 内部模块复制优先右侧、其次左侧；两侧无位提示「无可用位置」
 *  - 2D 板卡灯点数量完整、间距固定 4px
 *  - 首尾占位模块 3D 仍只占位不渲染实体
 */
import { chromium } from "playwright-core";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const URL = process.env.RACK3D_URL ?? "http://localhost:5200/";
const SHOT_DIR = process.env.SHOT_DIR ?? "C:/Users/Administrator/WorkBuddy/2026-09-15-13-53-44";
const LAYOUT_ID = "hd-r11";
const RAIL_LENGTH_MM = 735;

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
const baySlots = () =>
  Array.from({ length: 12 }, (_, i) => ({
    id: `slot-${i + 1}`,
    name: `板卡槽 ${i + 1}`,
    position: { row: 0, col: i },
    width_fraction: 1 / 12,
    height_units: 1,
    mountKind: "bay",
    accepts: ["other"],
  }));

const railChild = (id, device_type, xMM) => ({
  id,
  device_type,
  position: 0,
  face: "front",
  ports: [],
  container_id: "frame-rail",
  slot_id: "slot-1",
  auto_created: false,
  custom_fields: { railXStartMM: xMM },
});
const fullRailChild = (id, xMM) => ({
  id,
  device_type: "hd-breaker",
  position: 0,
  face: "front",
  ports: [],
  container_id: "frame-rail-full",
  slot_id: "slot-1",
  auto_created: false,
  custom_fields: { railXStartMM: xMM },
});

const devices = [
  { id: "frame-bay", device_type: "hd-frame-12u-bay", position: 6, face: "front", ports: [], auto_created: false },
  { id: "card-a", device_type: "hd-card-16ch", position: 0, face: "front", ports: [], container_id: "frame-bay", slot_id: "slot-1", auto_created: false },
  { id: "frame-rail", device_type: "hd-frame-6u-rail", position: 90, face: "front", ports: [], auto_created: false },
  railChild("placeholder-first", "hd-rail-first", 9),
  railChild("brk-a1", "hd-breaker", 100),
  railChild("psu-a1", "hd-psu", 250),
  railChild("placeholder-last", "hd-rail-last", 690.1),
  { id: "frame-rail-full", device_type: "hd-frame-6u-rail", position: 150, face: "front", ports: [], auto_created: false },
  // 19 个空开首尾相接，中间那块左右都没有可复制的空位
  ...Array.from({ length: 19 }, (_, i) => fullRailChild(`full-${i}`, 9 + i * 36)),
];

const layout = {
  version: "26.9.0",
  name: "第 11 轮验证",
  racks: [
    {
      id: "hd-rack-1",
      name: "HD 验证柜",
      height: 74,
      width: 19,
      width_mm: 815,
      height_mm: 2200,
      door_type: "double",
      desc_units: false,
      show_rear: false,
      form_factor: "hd",
      starting_unit: 1,
      position: 0,
      depth_mm: 753,
      devices,
    },
  ],
  device_types: [
    { slug: "hd-frame-12u-bay", model: "HD 12U 板卡坞", u_height: 12, category: "shelf", subdevice_role: "parent", is_full_depth: false, colour: "#6b4fa0", slots: baySlots() },
    { slug: "hd-frame-6u-rail", model: "HD 6U 导轨架", u_height: 6, category: "shelf", subdevice_role: "parent", is_full_depth: false, colour: "#4a7a8a", slots: railSlots() },
    { slug: "hd-card-16ch", model: "16 通道板卡", u_height: 2, category: "other", subdevice_role: "child", is_full_depth: false, colour: "#8a6fc0", custom_fields: { hdLightCount: 18 } },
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
      slug: "hd-rail-first",
      model: "首个模块",
      u_height: 1,
      category: "other",
      subdevice_role: "child",
      is_full_depth: false,
      colour: "#4b515a",
      custom_fields: { allowRailMount: true, railRole: "first", rail: { wMM: 35.9, hMM: 97.9, dMM: 62, heat: "normal", minClearanceMM: 0 } },
    },
    {
      slug: "hd-rail-last",
      model: "末尾模块",
      u_height: 1,
      category: "other",
      subdevice_role: "child",
      is_full_depth: false,
      colour: "#4b515a",
      custom_fields: { allowRailMount: true, railRole: "last", rail: { wMM: 35.9, hMM: 97.9, dMM: 62, heat: "normal", minClearanceMM: 0 } },
    },
  ],
  settings: { display_mode: "label", show_labels_on_images: false },
  metadata: { id: LAYOUT_ID, name: "第 11 轮验证", schema_version: "1.1" },
};

const workspace = {
  schemaVersion: 2,
  activeId: LAYOUT_ID,
  openTabs: [LAYOUT_ID],
  library: {
    [LAYOUT_ID]: {
      name: "第 11 轮验证",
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
page.setDefaultTimeout(6000);
const errors = [];
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
page.on("pageerror", (e) => errors.push("PAGEERROR: " + e.message));

await page.addInitScript(({ ws, body, id }) => {
  localStorage.setItem("Rackula:workspace", JSON.stringify(ws));
  localStorage.setItem(`Rackula:layout:${id}`, JSON.stringify({ layout: body }));
}, { ws: workspace, body: layout, id: LAYOUT_ID });

await page.goto(URL, { waitUntil: "domcontentloaded", timeout: 30000 });
await page.waitForTimeout(2200);

const result = {};
const readDevices = () =>
  page.evaluate((id) => {
    const raw = localStorage.getItem(`Rackula:layout:${id}`);
    return JSON.parse(raw)?.layout?.racks?.[0]?.devices ?? [];
  }, LAYOUT_ID);
const railX = (all, id) =>
  all.find((d) => d.id === id)?.custom_fields?.railXStartMM ?? null;

// ---------- 1) 自由摆位：DOM 起点不等于顺序 flex 起点 ----------
result.manualPositions = await page.evaluate(() => {
  const read = (id) => {
    const el = document.querySelector(`[data-device-uuid="${id}"]`);
    const transform = el?.getAttribute("transform") ?? "";
    const match = transform.match(/translate\(([-\d.]+)/);
    return match ? Number(match[1]) : null;
  };
  return { brkX: read("brk-a1"), psuX: read("psu-a1") };
});
const railFrame = page.locator(".rack-device:has(.rail-plate)").first();
if (await railFrame.count()) {
  await railFrame.screenshot({ path: `${SHOT_DIR}/_r11-rail-free.png` });
}

const dragToMM = async (id, targetMM) => {
  const child = page.locator(`[data-device-uuid="${id}"]`);
  const cb = await child.boundingBox();
  const rb = await railFrame.boundingBox();
  if (!cb || !rb) return false;
  const mmToPx = rb.width / 735;
  const fromX = cb.x + cb.width / 2;
  const fromY = cb.y + cb.height / 2;
  const toX = rb.x + targetMM * mmToPx;
  await page.mouse.move(fromX, fromY);
  await page.mouse.down();
  await page.mouse.move(fromX + 10, fromY, { steps: 4 });
  await page.mouse.move(toX, fromY, { steps: 14 });
  await page.waitForTimeout(220);
  await page.mouse.up();
  await page.waitForTimeout(2600);
  return true;
};

// 拖到 400mm 中心 → 左边缘约 382mm（非左对齐）
result.freeDragDone = await dragToMM("brk-a1", 400);
result.afterFreeDrag = railX(await readDevices(), "brk-a1");

// 拖到电源右边缘附近 → 应吸附到 290mm（电源宽 40，起点 250）
result.snapDone = await dragToMM("brk-a1", 300);
result.afterSnap = railX(await readDevices(), "brk-a1");

// ---------- 2) 内部模块复制：右侧优先 ----------
await page.locator('[data-device-uuid="brk-a1"]').click();
await page.waitForTimeout(350);
const copyVerb = page.locator('.verb-bar button[aria-label="复制所选"]');
if (await copyVerb.count()) {
  await copyVerb.click();
  await page.waitForTimeout(2700);
}
const afterCopy = await readDevices();
const railChildren = afterCopy.filter((d) => d.container_id === "frame-rail");
result.copyRight = {
  childCount: railChildren.length,
  sourceX: railX(afterCopy, "brk-a1"),
  copyX: railChildren
    .filter((d) => d.device_type === "hd-breaker" && d.id !== "brk-a1")
    .map((d) => railX(afterCopy, d.id)),
  stayedInContainer: railChildren.every((d) => d.container_id === "frame-rail"),
};
if (await railFrame.count()) {
  await railFrame.screenshot({ path: `${SHOT_DIR}/_r11-copy.png` });
}

// ---------- 3) 两侧都无空位：提示「无可用位置」，不新增 ----------
const beforeFull = (await readDevices()).length;
await page.locator('[data-device-uuid="full-9"]').click();
await page.waitForTimeout(350);
if (await copyVerb.count()) {
  await copyVerb.click();
  await page.waitForTimeout(700);
}
result.copyNoSpace = await page.evaluate(
  ({ before, id }) => {
    const raw = localStorage.getItem(`Rackula:layout:${id}`);
    const devices = JSON.parse(raw)?.layout?.racks?.[0]?.devices ?? [];
    return {
      deviceCountUnchanged: devices.length === before,
      toastShown: document.body.innerText.includes("无可用位置"),
    };
  },
  { before: beforeFull, id: LAYOUT_ID },
);

// ---------- 4) 板卡灯：18 盏、间距 4px ----------
result.cardLights = await page.evaluate(() => {
  const group = document.querySelector(".card-lights");
  const circles = [...(group?.querySelectorAll("circle") ?? [])];
  const cy = circles.map((c) => Number(c.getAttribute("cy")));
  const gaps = cy.slice(1).map((v, i) => Math.round((v - cy[i]) * 100) / 100);
  return {
    count: circles.length,
    uniqueGaps: [...new Set(gaps)],
    firstY: cy[0] ?? null,
    lastY: cy[cy.length - 1] ?? null,
  };
});
const bayFrame = page.locator(".rack-device:has(.bay-slot-hints)").first();
if (await bayFrame.count()) {
  await bayFrame.screenshot({ path: `${SHOT_DIR}/_r11-lights.png` });
}

// ---------- 5) 3D 占位模块仍无实体 ----------
const toggle = page.locator('button:has-text("3D"), [aria-label*="3D"]');
if (await toggle.count()) {
  await toggle.first().click();
  await page.waitForTimeout(3000);
}
result.three = await page.evaluate(() => {
  const c = window.__rack3d;
  if (!c) return { noController: true };
  const meshCount = {};
  c.racks[0]?.group?.traverse((o) => {
    if (!o.isMesh) return;
    const id = o.userData?.deviceId;
    if (id) meshCount[id] = (meshCount[id] ?? 0) + 1;
  });
  return {
    placeholderMeshes: {
      first: meshCount["placeholder-first"] ?? 0,
      last: meshCount["placeholder-last"] ?? 0,
    },
    realRailMeshes: {
      breaker: meshCount["brk-a1"] ?? 0,
      psu: meshCount["psu-a1"] ?? 0,
    },
  };
});

result.errors = errors.slice(0, 10);
console.log(JSON.stringify(result, null, 2));
await browser.close();
