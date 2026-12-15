/**
 * 第 7 轮验证：
 *  - 3D 不再画 U 位分割线
 *  - 单张板卡可删除（先选中板卡坞，再点板卡，Delete 只删这张卡）
 *  - 板卡面板：一列灯 + 一列文字；网络板卡有 RJ45 网口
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

const layout = {
  version: "26.9.0",
  name: "第 7 轮验证",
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
        { id: "card-1", device_type: "hd-card-16ch", position: 0, face: "front", ports: [], container_id: "frame-bay", slot_id: "slot-1", auto_created: false },
        { id: "card-2", device_type: "hd-card-network", position: 0, face: "front", ports: [], container_id: "frame-bay", slot_id: "slot-2", auto_created: false },
        { id: "card-3", device_type: "hd-card-10ch", position: 0, face: "front", ports: [], container_id: "frame-bay", slot_id: "slot-3", auto_created: false },
      ],
    },
  ],
  device_types: [
    { slug: "hd-frame-12u-bay", model: "HD 12U 板卡坞", u_height: 12, category: "shelf", subdevice_role: "parent", is_full_depth: false, colour: "#4a7a8a", slots: baySlots(12) },
    { slug: "hd-card-16ch", model: "16 通道板卡", u_height: 2, category: "other", subdevice_role: "child", is_full_depth: false, colour: "#3a6a8a", custom_fields: { hdLightCount: 18 } },
    { slug: "hd-card-network", model: "网络板卡", u_height: 2, category: "other", subdevice_role: "child", is_full_depth: false, colour: "#6a3a8a", custom_fields: { hdLightCount: 6 } },
    { slug: "hd-card-10ch", model: "10 通道板卡", u_height: 2, category: "other", subdevice_role: "child", is_full_depth: false, colour: "#8a6a3a", custom_fields: { hdLightCount: 12 } },
  ],
  settings: { display_mode: "label", show_labels_on_images: false },
  metadata: { id: "3f2504e0-4f89-11d3-9a0c-0305e82c3307", name: "第 7 轮验证", schema_version: "1.1" },
};

const workspace = {
  schemaVersion: 2,
  activeId: "hd-r7",
  openTabs: ["hd-r7"],
  library: {
    "hd-r7": {
      name: "第 7 轮验证",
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
  localStorage.setItem("Rackula:layout:hd-r7", JSON.stringify({ layout: body }));
}, { ws: workspace, body: layout });

await page.goto(URL, { waitUntil: "domcontentloaded", timeout: 30000 });
await page.waitForTimeout(1800);

const result = {};
const readCards = () =>
  page.evaluate(() => {
    const raw = localStorage.getItem("Rackula:layout:hd-r7");
    if (!raw) return null;
    const devices = JSON.parse(raw)?.layout?.racks?.[0]?.devices ?? [];
    return devices
      .filter((d) => (d.device_type ?? "").startsWith("hd-card-"))
      .map((d) => ({ id: d.id, type: d.device_type, slot: d.slot_id }));
  });

// ---------- 1) 先选中板卡坞，再点板卡 → Delete 只删这张卡 ----------
const bayHit = page.locator(".rack-device:has(.bay-well-frame) .device-rect").first();
if (await bayHit.count()) {
  await bayHit.click({ position: { x: 3, y: 3 } });
  await page.waitForTimeout(400);
}
result.baySelected = await page.locator(".rack-device:has(.bay-well-frame) .device-selection").count();

const firstCard = page.locator(".container-child").first();
if (await firstCard.count()) {
  await firstCard.click();
  await page.waitForTimeout(400);
}
result.cardSelected = await page.locator(".container-child.selected").count();
result.selectedLabel = await page.evaluate(() => {
  const el = document.querySelector(".container-child.selected");
  return el ? el.getAttribute("aria-label") : null;
});

await page.keyboard.press("Delete");
await page.waitForTimeout(2600);
result.afterDelete = await readCards();
result.childrenLeft = await page.locator(".container-child").count();
result.bayStillThere = await page.locator(".rack-device:has(.bay-well-frame)").count();

// ---------- 2) 3D ----------
const toggle = page.locator('button:has-text("3D"), [aria-label*="3D"]');
if (await toggle.count()) {
  await toggle.first().click();
  await page.waitForTimeout(3000);
}

result.three = await page.evaluate(() => {
  const c = window.__rack3d;
  if (!c) return { noController: true };
  const rack = c.racks[0];
  let ticks = 0;
  const textPlanes = {};
  const ports = {};
  rack.group.traverse((o) => {
    if (o.userData?.rackTick === true) ticks += 1;
    if (!o.isMesh) return;
    const id = o.userData?.deviceId;
    if (!id) return;
    if (o.material?.map) textPlanes[id] = (textPlanes[id] ?? 0) + 1;
    const p = o.geometry?.parameters;
    if (p?.width && Math.abs(p.width - 0.026) < 0.006 && Math.abs(p.height - 0.02) < 0.002) {
      ports[id] = (ports[id] ?? 0) + 1;
    }
  });
  return {
    ticks,
    textPlanes,
    portFrames: ports,
    boardLights: [...rack.boardLights.keys()].length,
  };
});

const canvasEl = page.locator("canvas").first();
const shots = [];
for (const [id, name] of [["card-2", "network"], ["card-1", "16ch"]]) {
  await page.evaluate((deviceId) => {
    const c = window.__rack3d;
    if (!c) return;
    c.openRackDoors("hd-rack-1", "front");
    c.setSelectedDevice(deviceId);
    c.focusDevice(deviceId);
  }, id);
  await page.waitForTimeout(2200);
  if (await canvasEl.count()) {
    const path = `${SHOT_DIR}/_r7-card-${name}.png`;
    await canvasEl.screenshot({ path });
    shots.push(path);
  }
}
result.shots = shots;

// ---------- 3) GTAO A/B ----------
result.gtao = await page.evaluate(() => {
  const c = window.__rack3d;
  if (!c) return null;
  return {
    enabled: c.gtao,
    hasPass: Boolean(c.gtaoPass),
    hasAoTarget: Boolean(c.aoRT),
  };
});

await page.evaluate(() => {
  const c = window.__rack3d;
  if (!c) return;
  c.clearSelection();
  c.setViewPreset("iso");
  c.focusRack("hd-rack-1");
});
await page.waitForTimeout(2000);
if (await canvasEl.count()) {
  await canvasEl.screenshot({ path: `${SHOT_DIR}/_r7-gtao-on.png` });
}
await page.evaluate(() => window.__rack3d?.setGtaoEnabled(false));
await page.waitForTimeout(1200);
if (await canvasEl.count()) {
  await canvasEl.screenshot({ path: `${SHOT_DIR}/_r7-gtao-off.png` });
}
await page.evaluate(() => window.__rack3d?.setGtaoEnabled(true));

console.log(JSON.stringify({ ...result, errors: errors.slice(0, 10) }, null, 2));
await browser.close();
