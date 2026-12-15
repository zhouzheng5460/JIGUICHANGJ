/**
 * 第 6 轮回归验证：
 *  2D 板卡坞版式（标题在上 / 编号不被遮挡 / 固定宽度不溢出）、板卡换槽持久化、
 *  拖到布局架不出现 U 位红色虚线、3D 板卡固定宽度 + 灯数/颜色数标注、
 *  前后门各自独立 + 选中设备自动开对应面门、选中轮廓色跟随页面主题。
 */
import { chromium } from "playwright-core";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const URL = process.env.RACK3D_URL ?? "http://localhost:5200/";
const SHOT_DIR = process.env.SHOT_DIR ?? "C:/Users/Administrator/WorkBuddy/2026-09-15-13-53-44";

const baySlots = (n) =>
  Array.from({ length: n }, (_, i) => ({
    id: `slot-${i + 1}`,
    name: `板卡槽 ${i + 1}`,
    position: { row: 0, col: i },
    width_fraction: 1 / n,
    height_units: 1,
    mountKind: "bay",
    accepts: ["other"],
  }));

const railSlots = (n) =>
  Array.from({ length: n }, (_, i) => ({
    id: `rail-${i + 1}`,
    name: `滑轨位 ${i + 1}`,
    position: { row: 0, col: i },
    width_fraction: 1 / n,
    height_units: 1,
    mountKind: "rail",
    accepts: ["other"],
  }));

const layout = {
  version: "26.9.0",
  name: "第 6 轮验证",
  racks: [
    {
      id: "hd-rack-1",
      name: "HD 测试柜",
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
        { id: "frame-bay", device_type: "hd-frame-12u-bay", position: 6, face: "front", ports: [], auto_created: false },
        { id: "frame-rail", device_type: "hd-frame-12u-rail", position: 78, face: "front", ports: [], auto_created: false },
        { id: "card-1", device_type: "hd-card-16ch", position: 0, face: "front", ports: [], container_id: "frame-bay", slot_id: "slot-1", auto_created: false },
        { id: "card-2", device_type: "hd-card-10ch", position: 0, face: "front", ports: [], container_id: "frame-bay", slot_id: "slot-3", auto_created: false },
        { id: "rear-1", device_type: "hd-black-unit", position: 6, face: "rear", ports: [], auto_created: false },
      ],
    },
  ],
  device_types: [
    { slug: "hd-frame-12u-bay", model: "HD 12U 板卡坞", u_height: 12, category: "shelf", subdevice_role: "parent", is_full_depth: false, colour: "#4a7a8a", slots: baySlots(12) },
    { slug: "hd-frame-12u-rail", model: "HD 12U 导轨架", u_height: 12, category: "shelf", subdevice_role: "parent", is_full_depth: false, colour: "#5a6a7a", slots: railSlots(4) },
    { slug: "hd-card-16ch", model: "16 通道板卡", u_height: 2, category: "other", subdevice_role: "child", is_full_depth: false, colour: "#3a6a8a", custom_fields: { hdLightCount: 18 } },
    { slug: "hd-card-10ch", model: "10 通道板卡", u_height: 2, category: "other", subdevice_role: "child", is_full_depth: false, colour: "#8a6a3a", custom_fields: { hdLightCount: 12 } },
    { slug: "hd-black-unit", model: "黑色设备", u_height: 3, category: "other", is_full_depth: false, colour: "#23272e" },
  ],
  settings: { display_mode: "label", show_labels_on_images: false },
  metadata: { id: "3f2504e0-4f89-11d3-9a0c-0305e82c3306", name: "第 6 轮验证", schema_version: "1.1" },
};

const workspace = {
  schemaVersion: 2,
  activeId: "hd-r6",
  openTabs: ["hd-r6"],
  library: {
    "hd-r6": {
      name: "第 6 轮验证",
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
page.setDefaultTimeout(4000);
const errors = [];
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
page.on("pageerror", (e) => errors.push("PAGEERROR: " + e.message));

await page.addInitScript(({ ws, body }) => {
  localStorage.setItem("Rackula:workspace", JSON.stringify(ws));
  localStorage.setItem("Rackula:layout:hd-r6", JSON.stringify({ layout: body }));
}, { ws: workspace, body: layout });

await page.goto(URL, { waitUntil: "domcontentloaded", timeout: 30000 });
await page.waitForTimeout(1800);

const result = {};

// ---------- 1) 2D 版式 ----------
result.layout2d = await page.evaluate(() => {
  const bay = [...document.querySelectorAll(".rack-device")].find((g) => g.querySelector(".bay-well-frame"));
  if (!bay) return { noBay: true };
  const box = (el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, right: r.right, bottom: r.bottom }; };
  const title = bay.querySelector(".bay-title");
  const well = bay.querySelector(".bay-well-frame");
  const cells = [...bay.querySelectorAll(".bay-well-cell")].map(box);
  const numbers = [...bay.querySelectorAll(".bay-slot-number")].map((el) => ({ ...box(el), text: el.textContent }));
  const cards = [...bay.querySelectorAll(".container-child")].map((g) => {
    const rect = g.querySelector(".child-device-rect");
    return { ...box(rect), label: g.getAttribute("aria-label") };
  });
  // 板卡坞内部宽度（px）对应 3D 的 interiorWidth = 815 - 80 = 735mm
  const bayRect = box(bay.querySelector(".device-rect"));
  const pxPerMm = bayRect.w / 735;
  const colW = cells.length ? cells[0].w : 0;
  const expectedCardW = Math.min(49 * pxPerMm, colW * 0.92);
  const covered = [];
  for (const card of cards) {
    for (const num of numbers) {
      const overlapX = card.x < num.right && card.right > num.x;
      const overlapY = card.y < num.bottom && card.bottom > num.y;
      if (overlapX && overlapY) covered.push(num.text);
    }
  }
  const overflow = cards.filter((card) =>
    !cells.some((c) => card.x >= c.x - 0.6 && card.right <= c.right + 0.6 && card.y >= c.y - 0.6 && card.bottom <= c.bottom + 0.6),
  ).length;
  return {
    title: title ? { text: title.textContent, ...box(title) } : null,
    well: well ? box(well) : null,
    titleAboveWell: title && well ? box(title).bottom <= box(well).y + 0.6 : false,
    cellCount: cells.length,
    numberCount: numbers.length,
    numberTexts: numbers.map((n) => n.text).join(","),
    colW,
    pxPerMm,
    expectedCardW,
    cards: cards.map((c) => ({ w: c.w, h: c.h, x: c.x, y: c.y })),
    cardWidthOk: cards.every((c) => Math.abs(c.w - expectedCardW) < 0.8),
    numbersCovered: covered,
    cardsOverflowing: overflow,
  };
});

// 2D 截图（板卡坞特写）
const bayEl = page.locator(".rack-device:has(.bay-well-frame)").first();
if (await bayEl.count()) {
  await bayEl.screenshot({ path: `${SHOT_DIR}/_r6-bay-2d.png` });
}

// ---------- 2) 拖到布局架：不出现 U 位虚线 ----------
const card = page.locator(".container-child").first();
const railLabel = page.locator('.device-name:has-text("HD 12U 导轨架")').first();
const slotCells = page.locator(".bay-well-cell");
result.dragOverRail = { skipped: true };
if ((await card.count()) && (await railLabel.count()) && (await slotCells.count()) >= 5) {
  const from = await card.boundingBox();
  const rail = await railLabel.boundingBox();
  const to = await slotCells.nth(4).boundingBox();
  if (from && rail && to) {
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(from.x + from.width / 2 + 14, from.y + from.height / 2 + 14, { steps: 4 });
    await page.mouse.move(rail.x + rail.width / 2, rail.y + rail.height / 2, { steps: 8 });
    await page.waitForTimeout(250);
    result.dragOverRail = await page.evaluate(() => ({
      dropPreview: document.querySelectorAll(".drop-preview").length,
      uSlotDropTarget: document.querySelectorAll(".u-slot.drop-target").length,
    }));
    // 继续拖到第 5 槽并松手
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 8 });
    await page.waitForTimeout(200);
    await page.mouse.up();
    await page.waitForTimeout(2600);
  }
}

const readSlots = () =>
  page.evaluate(() => {
    const raw = localStorage.getItem("Rackula:layout:hd-r6");
    if (!raw) return null;
    const devices = JSON.parse(raw)?.layout?.racks?.[0]?.devices ?? [];
    return devices
      .filter((d) => (d.device_type ?? "").startsWith("hd-card-"))
      .map((d) => ({ id: d.id, type: d.device_type, slot: d.slot_id }));
  });

result.afterDrag = await readSlots();
result.afterDragDom = await page.evaluate(() => {
  const cells = [...document.querySelectorAll(".bay-well-cell")].map((c) => {
    const r = c.getBoundingClientRect();
    return { x: r.x, w: r.width };
  });
  const child = document.querySelector(".container-child");
  if (!child) return null;
  const rect = child.querySelector(".child-device-rect").getBoundingClientRect();
  const cx = rect.x + rect.width / 2;
  return {
    cardCol: cells.findIndex((c) => cx >= c.x && cx <= c.x + c.w),
    emptySlots: document.querySelectorAll(".bay-slot-empty").length,
  };
});

// ---------- 3) 删除 ----------
const card2 = page.locator(".container-child").first();
if (await card2.count()) {
  await card2.click();
  await page.waitForTimeout(300);
  await page.keyboard.press("Delete");
  await page.waitForTimeout(2600);
}
result.afterDelete = await readSlots();
result.childrenLeft = await page.locator(".container-child").count();

// ---------- 4) 3D ----------
const toggle = page.locator('button:has-text("3D"), [aria-label*="3D"]');
if (await toggle.count()) {
  await toggle.first().click();
  await page.waitForTimeout(3000);
}

result.three = await page.evaluate(() => {
  const c = window.__rack3d;
  if (!c) return { noController: true };
  const rack = (c.racks ?? [])[0];
  if (!rack) return { noRack: true };

  // 板卡面板宽度（固定 49mm）与标注
  const panels = [];
  const labels = [];
  rack.group.traverse((o) => {
    if (!o.isMesh) return;
    const id = o.userData?.deviceId;
    if (!id) return;
    const params = o.geometry?.parameters;
    if (params?.width && params?.depth !== undefined && Math.abs(params.depth - 0.006) < 1e-6) {
      panels.push({ id, widthM: params.width });
    }
  });
  for (const [id, label] of rack.cardLabels ?? []) {
    const ctx = label.canvas.getContext("2d");
    const data = ctx.getImageData(0, 0, label.canvas.width, label.canvas.height).data;
    let ink = 0;
    for (let i = 3; i < data.length; i += 4) if (data[i] > 20) ink += 1;
    labels.push({ id, code: label.code, inkPixels: ink });
  }

  return {
    cardPanels: panels,
    cardLabels: labels,
    boardLights: [...(rack.boardLights?.keys() ?? [])].length,
    labelMaterials: rack.labelMaterials?.length ?? 0,
    doors: (rack.doors ?? []).map((d) => ({ face: d.face, side: d.side, target: d.target, open: d.openAngle, closed: d.closedAngle })),
  };
});

// 门：开前门不应带动后门；选中背面设备应自动开后门
result.doors = await page.evaluate(async () => {
  const c = window.__rack3d;
  if (!c) return null;
  const rack = c.racks[0];
  const snap = () => rack.doors.map((d) => ({ face: d.face, target: d.target, open: d.openAngle, closed: d.closedAngle }));
  c.closeAllDoors();
  const before = snap();
  c.openRackDoors("hd-rack-1", "front");
  const afterFront = snap();
  c.setSelectedDevice("rear-1");
  const afterSelectRear = snap();
  return { before, afterFront, afterSelectRear };
});

// 轮廓色跟随主题
result.outline = await page.evaluate(async () => {
  const c = window.__rack3d;
  if (!c) return null;
  const read = () => ({
    css: getComputedStyle(document.documentElement).getPropertyValue("--colour-selection").trim(),
    uniform: c.compositeMaterial?.uniforms?.uColour?.value?.getHexString?.() ?? null,
  });
  const dark = read();
  document.documentElement.dataset.appTheme = "ocean";
  await new Promise((r) => setTimeout(r, 500));
  const ocean = read();
  delete document.documentElement.dataset.appTheme;
  await new Promise((r) => setTimeout(r, 300));
  return { dark, ocean };
});

// 3D 正面截图
await page.evaluate(() => {
  const c = window.__rack3d;
  if (!c) return;
  c.setViewPreset("front");
  c.focusRack("hd-rack-1");
  c.openRackDoors("hd-rack-1", "front");
});
await page.waitForTimeout(2000);
const canvasEl = page.locator("canvas").first();
if (await canvasEl.count()) {
  await canvasEl.screenshot({ path: `${SHOT_DIR}/_r6-card-3d.png` });
}

// 板卡特写：确认面板文字标注（型号 / 灯数 / 各颜色灯数）可读
const movedId = (result.afterDelete ?? [])[0]?.id;
if (movedId && (await canvasEl.count())) {
  await page.evaluate((id) => {
    const c = window.__rack3d;
    if (!c) return;
    c.setSelectedDevice(id);
    c.focusDevice(id);
  }, movedId);
  await page.waitForTimeout(2200);
  await canvasEl.screenshot({ path: `${SHOT_DIR}/_r6-card-label.png` });
}

// 2D 视图改动不应把已开的门关上（3D 与 2D 同屏时验证）
result.doorAfter2dEdit = await page.evaluate(async () => {
  const c = window.__rack3d;
  if (!c) return null;
  c.openRackDoors("hd-rack-1", "front");
  await new Promise((r) => setTimeout(r, 300));
  return {
    before: c.racks[0].doors.map((d) => ({ face: d.face, target: d.target })),
    twoDStillMounted: document.querySelectorAll(".rack-device").length > 0,
  };
});

// 在 2D 里删掉剩下的那张板卡 → 场景重建 → 门应保持打开
const lastCard = page.locator(".container-child").first();
if (await lastCard.count()) {
  await lastCard.click();
  await page.waitForTimeout(300);
  await page.keyboard.press("Delete");
  await page.waitForTimeout(2600);
}
result.doorAfter2dEdit.after = await page.evaluate(() => {
  const c = window.__rack3d;
  if (!c || !c.racks[0]) return null;
  return {
    doors: c.racks[0].doors.map((d) => ({ face: d.face, target: d.target })),
    cardsLeft: [...(c.racks[0].boardLights?.keys() ?? [])].length,
  };
});

console.log(JSON.stringify({ ...result, errors: errors.slice(0, 10) }, null, 2));
await browser.close();
