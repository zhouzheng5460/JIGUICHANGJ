/**
 * 验证 HD 板卡坞细化建模：外壳 / PCB 背板 / 顶部 D-sub / 两排导轨 / U 形拉手 / 四角螺丝 / 支脚。
 * 同时验证 6U 坞按 6 列建模（而非默认 12 列）。
 */
import { chromium } from "playwright-core";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const URL = process.env.RACK3D_URL ?? "http://127.0.0.1:5200/";
const SHOT = process.env.SHOT ?? "C:/Users/Administrator/WorkBuddy/2026-09-15-13-53-44/_bay_model.png";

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

const layout = {
  version: "26.9.0",
  name: "板卡坞建模验证",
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
        { id: "frame-12", device_type: "hd-frame-12u-bay", position: 6, face: "front", ports: [], auto_created: false },
        { id: "card-1", device_type: "hd-card-16ch", position: 0, face: "front", ports: [], container_id: "frame-12", slot_id: "slot-1", auto_created: false },
        { id: "card-2", device_type: "hd-card-16ch", position: 0, face: "front", ports: [], container_id: "frame-12", slot_id: "slot-2", auto_created: false },
        { id: "card-3", device_type: "hd-card-network", position: 0, face: "front", ports: [], container_id: "frame-12", slot_id: "slot-5", auto_created: false },
        { id: "frame-6", device_type: "hd-frame-6u-bay", position: 96, face: "front", ports: [], auto_created: false },
        { id: "card-4", device_type: "hd-card-analog", position: 0, face: "front", ports: [], container_id: "frame-6", slot_id: "slot-2", auto_created: false },
      ],
    },
  ],
  device_types: [
    { slug: "hd-frame-12u-bay", model: "HD 12U 板卡坞", u_height: 12, category: "shelf", subdevice_role: "parent", is_full_depth: false, colour: "#4a7a8a", slots: baySlots(12) },
    { slug: "hd-frame-6u-bay", model: "HD 6U 板卡坞", u_height: 6, category: "shelf", subdevice_role: "parent", is_full_depth: false, colour: "#4a7a8a", slots: baySlots(6) },
    { slug: "hd-card-16ch", model: "16 通道板卡", u_height: 2, category: "other", subdevice_role: "child", is_full_depth: false, colour: "#3a6a8a", custom_fields: { hdLightCount: 18 } },
    { slug: "hd-card-network", model: "网络板卡", u_height: 2, category: "other", subdevice_role: "child", is_full_depth: false, colour: "#3a6a8a", custom_fields: { hdLightCount: 8 } },
    { slug: "hd-card-analog", model: "模拟量板卡", u_height: 2, category: "other", subdevice_role: "child", is_full_depth: false, colour: "#4a8a6a", custom_fields: { hdLightCount: 2 } },
  ],
  settings: { display_mode: "label", show_labels_on_images: false },
  metadata: { id: "3f2504e0-4f89-11d3-9a0c-0305e82c3304", name: "板卡坞建模验证", schema_version: "1.1" },
};

const workspace = {
  schemaVersion: 2,
  activeId: "hd-bay",
  openTabs: ["hd-bay"],
  library: {
    "hd-bay": {
      name: "板卡坞建模验证",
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
page.setDefaultTimeout(3000);
const errors = [];
page.on("console", (m) => {
  if (m.type() === "error") errors.push(m.text());
});
page.on("pageerror", (e) => errors.push("PAGEERROR: " + e.message));

await page.addInitScript(
  ({ ws, body }) => {
    localStorage.setItem("Rackula:workspace", JSON.stringify(ws));
    localStorage.setItem("Rackula:layout:hd-bay", JSON.stringify({ layout: body }));
  },
  { ws: workspace, body: layout },
);
await page.goto(URL, { waitUntil: "domcontentloaded", timeout: 30000 });
await page.waitForTimeout(1500);

const toggle = page.locator('button:has-text("3D"), [aria-label*="3D"]');
if (await toggle.count()) {
  await toggle.first().click();
  await page.waitForTimeout(2500);
}

// 铺满 3D 面板，截图才看得清细节
const fill = page.locator('button:has-text("铺满")');
if (await fill.count()) {
  await fill.first().click();
  await page.waitForTimeout(800);
}

// 开门 + 正面视角 + 聚焦 12U 板卡坞
await page.evaluate(() => {
  const c = window.__rack3d;
  if (!c) return;
  c.openRackDoors("hd-rack-1");
  c.setViewPreset("front");
});
await page.waitForTimeout(900);
await page.evaluate(() => {
  const c = window.__rack3d;
  if (!c) return;
  c.focusDevice("frame-12");
});
await page.waitForTimeout(1600);

const result = await page.evaluate(() => {
  const c = window.__rack3d;
  if (!c) return { noController: true };
  const out = {};
  for (const r of c.racks ?? []) {
    const per = {};
    for (const id of ["frame-12", "frame-6"]) {
      const counts = {};
      let total = 0;
      let guidesMinY = Infinity;
      let guidesMaxY = -Infinity;
      r.group.traverse((o) => {
        if (!o.isMesh || o.userData?.deviceId !== id) return;
        const m = o.material;
        const hex = m?.color ? m.color.getHexString() : "none";
        counts[hex] = (counts[hex] ?? 0) + 1;
        total += 1;
        // 白色导轨条：记录上下两排的 y 范围
        if (hex === "e4e8ee") {
          guidesMinY = Math.min(guidesMinY, o.position.y);
          guidesMaxY = Math.max(guidesMaxY, o.position.y);
        }
      });
      per[id] = {
        total,
        counts,
        guideRows: guidesMinY === Infinity ? 0 : +((guidesMaxY - guidesMinY) / 1).toFixed(3) > 0 ? 2 : 1,
        guidesMinY: guidesMinY === Infinity ? null : +guidesMinY.toFixed(4),
        guidesMaxY: guidesMaxY === Infinity ? null : +guidesMaxY.toFixed(4),
      };
    }
    out[r.id] = per;
  }
  return { canvas: !!c.canvas, racks: out, detailMaterials: (c.racks ?? []).map((r) => r.detailMaterials?.length ?? 0) };
});

const canvasEl = page.locator("canvas").first();
const shots = [];
for (const preset of ["front", "iso", "top"]) {
  await page.evaluate((p) => {
    const c = window.__rack3d;
    if (!c) return;
    c.setViewPreset(p);
  }, preset);
  await page.waitForTimeout(900);
  await page.evaluate(() => {
    const c = window.__rack3d;
    if (!c) return;
    c.focusDevice("frame-12");
  });
  await page.waitForTimeout(1500);
  const path = SHOT.replace(/\.png$/, `-${preset}.png`);
  if (await canvasEl.count()) {
    await canvasEl.screenshot({ path });
  } else {
    await page.screenshot({ path, fullPage: false });
  }
  shots.push(path);
}
console.log(JSON.stringify({ ...result, shots, errors: errors.slice(0, 8) }, null, 2));
await browser.close();
