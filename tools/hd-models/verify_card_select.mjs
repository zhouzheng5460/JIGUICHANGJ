/** Verify an HD board card inside a cage can be selected, moved and removed. */
import { chromium } from "playwright-core";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const URL = process.env.RACK3D_URL ?? "http://127.0.0.1:5200/";

const slots = Array.from({ length: 6 }, (_, i) => ({
  id: `slot-${i + 1}`, name: `板卡槽 ${i + 1}`,
  position: { row: 0, col: i }, width_fraction: 1/12, height_units: 1,
  mountKind: "bay", accepts: ["other"],
}));
const layout = {
  version: "26.9.0", name: "板卡选中验证",
  racks: [{
    id: "hd-rack-1", name: "HD 测试柜", height: 74, width: 19,
    width_mm: 815, height_mm: 2200, door_type: "double", desc_units: false,
    show_rear: true, form_factor: "hd", starting_unit: 1, position: 0,
    depth_mm: 753,
    devices: [
      { id: "frame-bay", device_type: "hd-frame-12u-bay", position: 6, face: "front", ports: [], auto_created: false },
      { id: "card-1", device_type: "hd-card-16ch", position: 0, face: "front", ports: [], container_id: "frame-bay", slot_id: "slot-1", auto_created: false },
      { id: "card-2", device_type: "hd-card-analog", position: 0, face: "front", ports: [], container_id: "frame-bay", slot_id: "slot-2", auto_created: false },
    ],
  }],
  device_types: [
    { slug: "hd-frame-12u-bay", model: "HD 12U 板卡坞", u_height: 12, category: "shelf", subdevice_role: "parent", is_full_depth: false, colour: "#4a7a8a", slots },
    { slug: "hd-card-16ch", model: "16 通道板卡", u_height: 2, category: "other", subdevice_role: "child", is_full_depth: false, colour: "#3a6a8a", custom_fields: { hdLightCount: 18 } },
    { slug: "hd-card-analog", model: "模拟量板卡", u_height: 2, category: "other", subdevice_role: "child", is_full_depth: false, colour: "#4a8a6a", custom_fields: { hdLightCount: 2 } },
  ],
  settings: { display_mode: "label", show_labels_on_images: false },
  metadata: { id: "3f2504e0-4f89-11d3-9a0c-0305e82c3302", name: "板卡选中验证", schema_version: "1.1" },
};
const workspace = {
  schemaVersion: 2, activeId: "hd-select", openTabs: ["hd-select"],
  library: { "hd-select": { name: "板卡选中验证", updatedAt: new Date().toISOString(), changesSinceExport: 0, hasEverExported: false, lastExportedAt: null, writeFailed: false, storageMode: "browser" } },
};

const browser = await chromium.launch({ executablePath: EDGE, headless: true, args: ["--no-sandbox", "--disable-gpu-sandbox"] });
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
page.setDefaultTimeout(3000);
const errors = [];
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
page.on("pageerror", (e) => errors.push("PAGEERROR: " + e.message));

await page.addInitScript(({ ws, body }) => {
  localStorage.setItem("Rackula:workspace", JSON.stringify(ws));
  localStorage.setItem("Rackula:layout:hd-select", JSON.stringify({ layout: body }));
}, { ws: workspace, body: layout });

await page.goto(URL, { waitUntil: "domcontentloaded", timeout: 30000 });
await page.waitForTimeout(1500);

const result = { childCount: await page.locator(".container-child").count() };

// Click the first board card directly.
const firstCard = page.locator(".container-child").first();
if (await firstCard.count()) {
  await firstCard.click();
  await page.waitForTimeout(500);
}
result.afterClick = {
  selectedNodes: await page.locator(".container-child.selected").count(),
  panelText: (await page.locator("body").innerText()).slice(-500).replace(/\n/g, " | "),
  removeBtn: await page.locator('button:has-text("从机柜移除")').count(),
  slotMoveBtns: await page.locator('button:has-text("↓"), button:has-text("↑")').count(),
  moveBtn: await page.locator('button:has-text("Move to slot"), button:has-text("换槽")').count(),
};

console.log(JSON.stringify({ ...result, errors: errors.slice(0, 8) }, null, 2));
await browser.close();
