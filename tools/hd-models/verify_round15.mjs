/**
 * 第 15 轮验证：
 *  - 板卡坞两侧把手移到侧板边缘（x = ±(fw/2 - t/2)），横向宽度 ≤ 侧板厚 t；
 *  - 门把手固定在门扇垂直正中（heightM/2），不跟随板卡坞位置；
 *  - 导轨右侧有空位时复制内部模块成功（不再误报「无可用位置」）；
 *  - 深色模块（大电源 #23272e）上的文字用浅色，避免看不清。
 */
import { chromium } from "playwright-core";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const URL = process.env.RACK3D_URL ?? "http://localhost:5200/";
const LAYOUT_ID = "hd-r15";

const cardTypes = [
  ["hd-card-16ch", "16 通道板卡", 18],
].map(([slug, model, lightCount]) => ({
  slug, model, u_height: 2, category: "other", subdevice_role: "child",
  is_full_depth: false, colour: "#8a6fc0",
  custom_fields: { hdLightCount: lightCount, simCapability: "insertion" },
}));

const baySlot = (i) => ({
  id: `slot-${i + 1}`, name: `板卡槽 ${i + 1}`,
  position: { row: 0, col: i }, width_fraction: 1 / 12,
  height_units: 1, mountKind: "bay", accepts: ["other"],
});
const railSlot = {
  id: "slot-1", name: "安装位 1", position: { row: 0, col: 0 },
  width_fraction: 1, height_units: 1, mountKind: "rail",
  accepts: ["power", "other"],
};

const devices = [
  // 12U 板卡坞 + 1 张卡（验把手贴侧板边缘）
  { id: "frame-bay", device_type: "hd-frame-12u-bay", position: 360, face: "front", ports: [], auto_created: false },
  { id: "card-0", device_type: "hd-card-16ch", position: 0, face: "front", ports: [], container_id: "frame-bay", slot_id: "slot-1", auto_created: false, custom_fields: { simState: { removed: false } } },
  // 导轨架 A：5 个空开紧密排在左侧，右侧大片空白（验复制）
  { id: "frame-rail-a", device_type: "hd-frame-6u-rail", position: 270, face: "front", ports: [], auto_created: false },
  ...Array.from({ length: 5 }, (_, i) => ({
    id: `brk-${i}`, device_type: "hd-breaker", position: 0, face: "front", ports: [],
    container_id: "frame-rail-a", slot_id: "slot-1", auto_created: false,
    custom_fields: { railXStartMM: 9 + i * 35.9 },
  })),
  // 导轨架 B：一个大电源（深色底，验文字对比度）
  { id: "frame-rail-b", device_type: "hd-frame-6u-rail", position: 200, face: "front", ports: [], auto_created: false },
  { id: "psu-big", device_type: "hd-psu-large", position: 0, face: "front", ports: [], container_id: "frame-rail-b", slot_id: "slot-1", auto_created: false, custom_fields: { railXStartMM: 9 } },
];

const deviceTypes = [
  { slug: "hd-frame-12u-bay", model: "HD 12U 板卡坞", u_height: 12, category: "shelf", subdevice_role: "parent", is_full_depth: false, colour: "#6b4fa0", slots: Array.from({ length: 12 }, (_, i) => baySlot(i)) },
  { slug: "hd-frame-6u-rail", model: "HD 6U 导轨架", u_height: 6, category: "shelf", subdevice_role: "parent", is_full_depth: false, colour: "#4a7a8a", slots: [railSlot] },
  ...cardTypes,
  { slug: "hd-breaker", model: "空开", u_height: 1, category: "other", subdevice_role: "child", is_full_depth: false, colour: "#e8eaee", custom_fields: { allowRailMount: true, rail: { wMM: 35.9, hMM: 97.9, dMM: 62, heat: "normal", minClearanceMM: 0 } } },
  { slug: "hd-psu-large", model: "大电源", u_height: 1, category: "power", subdevice_role: "child", is_full_depth: false, colour: "#23272e", custom_fields: { allowRailMount: true, rail: { wMM: 132.2, hMM: 160.4, dMM: 130, heat: "hot", minClearanceMM: 9 } } },
];

const layout = {
  version: "26.9.0", name: "第 15 轮验证",
  racks: [{
    id: "hd-rack-1", name: "HD 验证柜", height: 74, width: 19, width_mm: 815,
    height_mm: 2200, door_type: "double", desc_units: false, show_rear: false,
    form_factor: "hd", starting_unit: 1, position: 0, depth_mm: 753, devices,
  }],
  device_types: deviceTypes,
  settings: { display_mode: "label", show_labels_on_images: false },
  metadata: { id: LAYOUT_ID, name: "第 15 轮验证", schema_version: "1.1" },
};
const workspace = {
  schemaVersion: 2, activeId: LAYOUT_ID, openTabs: [LAYOUT_ID],
  library: { [LAYOUT_ID]: { name: "第 15 轮验证", updatedAt: new Date().toISOString(), changesSinceExport: 0, hasEverExported: false, lastExportedAt: null, writeFailed: false, storageMode: "browser" } },
};

const browser = await chromium.launch({ executablePath: EDGE, headless: true, args: ["--no-sandbox", "--disable-gpu-sandbox"] });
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
await page.waitForTimeout(2600);

const result = {};

// ---------- 4) 深色模块文字对比度 ----------
result.psuLabelFill = await page.evaluate(() => {
  const g = document.querySelector('[data-device-uuid="psu-big"]');
  const t = g?.querySelector(".child-device-label");
  return t ? (t.getAttribute("fill") ?? getComputedStyle(t).fill) : null;
});
result.darkTextOk = result.psuLabelFill === "#f5f7fa";

// ---------- 3) 复制导轨器件：右侧有空位应成功 ----------
const brk = page.locator('[data-device-uuid="brk-4"]').first();
await brk.scrollIntoViewIfNeeded();
await brk.click();
await page.waitForTimeout(400);
const dup = page.locator('.verb-bar button[aria-label="复制所选"], .verb-bar button[aria-label="Duplicate selection"]');
result.dupButtonCount = await dup.count();
result.verbBarLabels = await page.evaluate(() =>
  [...document.querySelectorAll(".verb-bar button")].map((b) => b.getAttribute("aria-label")),
);
if (result.dupButtonCount) {
  await dup.first().click();
  // localStorage 是 2.5s 防抖写入；等久一点再读。
  await page.waitForTimeout(2900);
}
result.copyToast = await page.evaluate(() =>
  [...document.querySelectorAll(".toast, [class*='toast']")].map((t) => t.textContent?.trim()).filter(Boolean).slice(0, 5),
);
result.domBreakerCount = await page.locator('[data-device-uuid^="brk-"]').count();
result.devicesAfterCopy = await page.evaluate((id) => {
  const raw = localStorage.getItem(`Rackula:layout:${id}`);
  return JSON.parse(raw)?.layout?.racks?.[0]?.devices ?? [];
}, LAYOUT_ID);
const newBrk = result.devicesAfterCopy.filter((d) => d.device_type === "hd-breaker");
result.breakerCountAfter = newBrk.length;
result.maxBreakerX = Math.max(...newBrk.map((d) => d.custom_fields?.railXStartMM ?? 0));
// 源 brk-4 在 x=152.6、右缘 188.5；新副本应落在它右侧（紧邻 188.5 或更远），
// 而不是像修复前那样误报「无可用位置」。兜底扫描远处空位由单测覆盖。
result.copyLandedRight = newBrk.length === 6 && result.maxBreakerX >= 188.5 - 0.01;

// ---------- 打开 3D 验证 1、2 ----------
const toggle = page.locator('button:has-text("3D"), [aria-label*="3D"]');
if (await toggle.count()) { await toggle.first().click(); await page.waitForTimeout(3000); }

// 门把手 Y 固定在门扇中间（heightM/2 = 2200mm/2 = 1.1m）
result.doorHandles = await page.evaluate(() => {
  const out = [];
  window.__rack3d?.racks?.[0]?.group?.traverse((o) => {
    if (!o.userData?.doorHandle) return;
    // pivot 位于 y=0，把手 mesh 的 local y 即门扇内的安装高度。
    out.push({ localY: +o.position.y.toFixed(4), face: o.userData.doorHandle.face });
  });
  return out;
});
// 把手 mesh 直接挂在 pivot 下，pivot 在 y=0，故 localY 即门扇内高度。
result.doorYFixed = result.doorHandles.length > 0 &&
  result.doorHandles.every((h) => Math.abs(h.localY - 1.1) < 0.05);

// 板卡坞把手：贴侧板中心，横向宽度 ≤ 侧板厚 t=0.008
result.bayHandles = await page.evaluate(() => {
  const out = [];
  window.__rack3d?.racks?.[0]?.group?.traverse((o) => {
    if (o.userData?.bayHandleMount !== true) return;
    out.push({
      x: +o.position.x.toFixed(4),
      width: +(o.geometry?.parameters?.width ?? 0).toFixed(4),
    });
  });
  return out;
});
const xs = [...new Set(result.bayHandles.map((h) => h.x))].sort((a, b) => a - b);
result.bayHandleSideOk = result.bayHandles.length >= 4 &&
  result.bayHandles.every((h) => h.width <= 0.0081) &&
  xs.some((x) => x < 0) && xs.some((x) => x > 0) &&
  Math.min(...xs.map(Math.abs)) > 0.3;

result.errors = errors.slice(0, 10);
console.log(JSON.stringify({
  psuLabelFill: result.psuLabelFill, darkTextOk: result.darkTextOk,
  dupButtonCount: result.dupButtonCount, verbBarLabels: result.verbBarLabels,
  domBreakerCount: result.domBreakerCount, copyToast: result.copyToast,
  breakerCountAfter: result.breakerCountAfter, maxBreakerX: result.maxBreakerX,
  copyLandedRight: result.copyLandedRight,
  doorHandles: result.doorHandles, doorYFixed: result.doorYFixed,
  bayHandleSample: result.bayHandles.slice(0, 4), bayHandleSideOk: result.bayHandleSideOk,
  errors: result.errors,
}, null, 2));
await browser.close();
