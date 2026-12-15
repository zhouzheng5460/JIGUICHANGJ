/**
 * 验证 HD 机柜内部布局（参考图 14-16）：
 * 顶部 2 行接线端子排（白色端子 + 黑色模块）→ 4 个绿色 PCB 模块 → 黑色设备
 * → 3 个 12 槽板卡坞（之间 2U 间隔生成横梁）→ 板卡面板指示灯。
 */
import { chromium } from "playwright-core";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const URL = process.env.RACK3D_URL ?? "http://127.0.0.1:5200/";
const SHOT = process.env.SHOT ?? "C:/Users/Administrator/WorkBuddy/2026-09-15-13-53-44/_hd_layout.png";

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

const dev = (id, type, u, extra = {}) => ({
  id,
  device_type: type,
  position: u * 6, // U1 = position 6
  face: "front",
  ports: [],
  auto_created: false,
  ...extra,
});

const card = (id, type, carrier, slot) => ({
  id,
  device_type: type,
  position: 0,
  face: "front",
  ports: [],
  container_id: carrier,
  slot_id: slot,
  auto_created: false,
});

const layout = {
  version: "26.9.0",
  name: "HD 机柜内部布局",
  racks: [
    {
      id: "hd-rack-1",
      name: "HD 机柜",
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
        dev("bay-1", "hd-frame-12u-bay", 1),
        dev("bay-2", "hd-frame-12u-bay", 15),
        dev("bay-3", "hd-frame-12u-bay", 29),
        dev("black-1", "hd-black-unit", 41),
        dev("pcb-1", "hd-pcb-module", 44),
        dev("term-1", "hd-terminal", 47),
        card("card-1", "hd-card-16ch", "bay-1", "slot-1"),
        card("card-2", "hd-card-16ch", "bay-1", "slot-2"),
        card("card-3", "hd-card-network", "bay-1", "slot-5"),
        card("card-4", "hd-card-comm-a", "bay-2", "slot-1"),
        card("card-5", "hd-card-10ch", "bay-2", "slot-3"),
        card("card-6", "hd-card-analog", "bay-3", "slot-2"),
        card("card-7", "hd-card-comm-b", "bay-3", "slot-6"),
      ],
    },
  ],
  device_types: [
    { slug: "hd-frame-12u-bay", model: "HD 12U 板卡坞", u_height: 12, category: "shelf", subdevice_role: "parent", is_full_depth: false, colour: "#4a7a8a", slots: baySlots(12) },
    { slug: "hd-terminal", model: "HD 接线端子排", u_height: 4, category: "shelf", is_full_depth: false, colour: "#4a7a8a" },
    { slug: "hd-pcb-module", model: "HD PCB 模块", u_height: 3, category: "shelf", is_full_depth: false, colour: "#4a7a8a" },
    { slug: "hd-black-unit", model: "HD 黑色设备", u_height: 3, category: "shelf", is_full_depth: false, colour: "#4a7a8a" },
    { slug: "hd-card-16ch", model: "16 通道板卡", u_height: 2, category: "other", subdevice_role: "child", is_full_depth: false, colour: "#3a6a8a", custom_fields: { hdLightCount: 18 } },
    { slug: "hd-card-10ch", model: "10 通道板卡", u_height: 2, category: "other", subdevice_role: "child", is_full_depth: false, colour: "#3a6a8a", custom_fields: { hdLightCount: 12 } },
    { slug: "hd-card-network", model: "网络板卡", u_height: 2, category: "other", subdevice_role: "child", is_full_depth: false, colour: "#3a6a8a", custom_fields: { hdLightCount: 8 } },
    { slug: "hd-card-comm-a", model: "通信板卡 A", u_height: 2, category: "other", subdevice_role: "child", is_full_depth: false, colour: "#3a6a8a", custom_fields: { hdLightCount: 7 } },
    { slug: "hd-card-comm-b", model: "通信板卡 B (TRXC)", u_height: 2, category: "other", subdevice_role: "child", is_full_depth: false, colour: "#3a6a8a", custom_fields: { hdLightCount: 7 } },
    { slug: "hd-card-analog", model: "模拟量板卡", u_height: 2, category: "other", subdevice_role: "child", is_full_depth: false, colour: "#4a8a6a", custom_fields: { hdLightCount: 2 } },
  ],
  settings: { display_mode: "label", show_labels_on_images: false },
  metadata: { id: "3f2504e0-4f89-11d3-9a0c-0305e82c3306", name: "HD 机柜内部布局", schema_version: "1.1" },
};

const workspace = {
  schemaVersion: 2,
  activeId: "hd-layout",
  openTabs: ["hd-layout"],
  library: {
    "hd-layout": {
      name: "HD 机柜内部布局",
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
    localStorage.setItem("Rackula:layout:hd-layout", JSON.stringify({ layout: body }));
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

await page.evaluate(() => {
  const c = window.__rack3d;
  if (!c) return;
  c.openRackDoors("hd-rack-1");
  // 板卡灯打到"正常"，验证指示灯可见
  for (const id of ["card-1", "card-2", "card-3", "card-4", "card-5", "card-6", "card-7"]) {
    for (let i = 0; i < 18; i += 1) c.setBoardLight(id, i, "normal");
  }
});
await page.waitForTimeout(600);

const stats = await page.evaluate(() => {
  const c = window.__rack3d;
  if (!c) return { noController: true };
  const r = (c.racks ?? [])[0];
  if (!r) return { noRack: true };
  const per = {};
  r.group.traverse((o) => {
    if (!o.isMesh || !o.userData?.deviceId) return;
    const id = o.userData.deviceId;
    per[id] = (per[id] ?? 0) + 1;
  });
  return { meshes: per, boardLights: r.boardLights?.size ?? 0 };
});

const canvasEl = page.locator("canvas").first();
const shots = [];
for (const preset of ["front", "iso"]) {
  await page.evaluate((p) => {
    const c = window.__rack3d;
    if (!c) return;
    c.setViewPreset(p);
  }, preset);
  await page.waitForTimeout(900);
  await page.evaluate(() => {
    const c = window.__rack3d;
    if (!c) return;
    c.focusRack("hd-rack-1");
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

console.log(JSON.stringify({ stats, shots, errors: errors.slice(0, 8) }, null, 2));
await browser.close();
