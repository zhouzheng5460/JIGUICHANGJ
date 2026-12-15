/**
 * 验证板卡插入板卡坞后的编辑能力：可选中、可换槽（拖拽）、可删除。
 */
import { chromium } from "playwright-core";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const URL = process.env.RACK3D_URL ?? "http://localhost:5200/";

const slots = Array.from({ length: 12 }, (_, i) => ({
  id: `slot-${i + 1}`,
  name: `板卡槽 ${i + 1}`,
  position: { row: 0, col: i },
  width_fraction: 1 / 12,
  height_units: 1,
  mountKind: "bay",
  accepts: ["other"],
}));

const layout = {
  version: "26.9.0",
  name: "板卡编辑验证",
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
      ],
    },
  ],
  device_types: [
    { slug: "hd-frame-12u-bay", model: "HD 12U 板卡坞", u_height: 12, category: "shelf", subdevice_role: "parent", is_full_depth: false, colour: "#4a7a8a", slots },
    { slug: "hd-card-16ch", model: "16 通道板卡", u_height: 2, category: "other", subdevice_role: "child", is_full_depth: false, colour: "#3a6a8a", custom_fields: { hdLightCount: 18 } },
  ],
  settings: { display_mode: "label", show_labels_on_images: false },
  metadata: { id: "3f2504e0-4f89-11d3-9a0c-0305e82c3307", name: "板卡编辑验证", schema_version: "1.1" },
};

const workspace = {
  schemaVersion: 2,
  activeId: "hd-edit",
  openTabs: ["hd-edit"],
  library: {
    "hd-edit": {
      name: "板卡编辑验证",
      updatedAt: new Date().toISOString(),
      changesSinceExport: 0,
      hasEverExported: false,
      lastExportedAt: null,
      writeFailed: false,
      storageMode: "browser",
    },
  },
};

const browser = await chromium.launch({ executablePath: EDGE, headless: true, args: ["--no-sandbox", "--disable-gpu-sandbox"] });
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
page.setDefaultTimeout(4000);
const errors = [];
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
page.on("pageerror", (e) => errors.push("PAGEERROR: " + e.message));

await page.addInitScript(({ ws, body }) => {
  localStorage.setItem("Rackula:workspace", JSON.stringify(ws));
  localStorage.setItem("Rackula:layout:hd-edit", JSON.stringify({ layout: body }));
}, { ws: workspace, body: layout });

await page.goto(URL, { waitUntil: "domcontentloaded", timeout: 30000 });
await page.waitForTimeout(1500);

const result = { childCount: await page.locator(".container-child").count() };

await page.evaluate(() => {
  window.__drag = { move: 0, end: 0, cancel: 0, lastEnd: null };
  document.addEventListener("rackula:dragmove", () => { window.__drag.move++; });
  document.addEventListener("rackula:dragend", (e) => {
    window.__drag.end++;
    window.__drag.lastEnd = { index: e.detail?.deviceIndex, slug: e.detail?.device?.slug };
  });
  document.addEventListener("rackula:dragcancel", () => { window.__drag.cancel++; });
});

// 1) 点击选中
const card = page.locator(".container-child").first();
if (await card.count()) {
  await card.click();
  await page.waitForTimeout(500);
}
result.selected = await page.locator(".container-child.selected").count();

// 2) 拖拽到第 5 槽（换槽）
const slotCells = page.locator(".bay-well-cell");
result.slotCellCount = await slotCells.count();
if ((await card.count()) && (await slotCells.count()) >= 5) {
  const from = await card.boundingBox();
  const to = await slotCells.nth(4).boundingBox();
  if (from && to) {
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(from.x + from.width / 2 + 12, from.y + from.height / 2 + 12, { steps: 4 });
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 8 });
    await page.mouse.up();
    await page.waitForTimeout(700);
  }
}
result.dragEvents = await page.evaluate(() => window.__drag);
result.afterDragDom = await page.evaluate(() => {
  const cells = [...document.querySelectorAll(".bay-well-cell")].map((c) => {
    const r = c.getBoundingClientRect();
    return { x: r.x, w: r.width };
  });
  const child = document.querySelector(".container-child");
  const cr = child ? child.getBoundingClientRect() : null;
  let col = -1;
  if (cr) {
    const cx = cr.x + cr.width / 2;
    col = cells.findIndex((c) => cx >= c.x && cx <= c.x + c.w);
  }
  const empties = [...document.querySelectorAll(".bay-slot-empty")].map((e) => e.textContent);
  return { cardCol: col, cellCount: cells.length, emptySlots: empties.length };
});
result.afterDrag = await page.evaluate(() => {
  const raw = localStorage.getItem("Rackula:layout:hd-edit");
  if (!raw) return null;
  const parsed = JSON.parse(raw);
  const devices = parsed?.layout?.racks?.[0]?.devices ?? [];
  return devices.filter((d) => d.id.startsWith("card")).map((d) => ({ id: d.id, slot: d.slot_id }));
});

// 3) 重新选中并按 Delete 删除
const card2 = page.locator(".container-child").first();
if (await card2.count()) {
  await card2.click();
  await page.waitForTimeout(300);
  await page.keyboard.press("Delete");
  await page.waitForTimeout(700);
}
result.afterDelete = await page.evaluate(() => {
  const raw = localStorage.getItem("Rackula:layout:hd-edit");
  if (!raw) return null;
  const parsed = JSON.parse(raw);
  const devices = parsed?.layout?.racks?.[0]?.devices ?? [];
  return devices.filter((d) => d.id.startsWith("card")).map((d) => ({ id: d.id, slot: d.slot_id }));
});
result.childrenLeft = await page.locator(".container-child").count();

console.log(JSON.stringify({ ...result, errors: errors.slice(0, 8) }, null, 2));
await browser.close();
