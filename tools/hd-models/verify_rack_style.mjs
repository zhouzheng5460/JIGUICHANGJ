/**
 * 验证 HD 机柜外观细化：蓝色双开门、上部黑色百叶窗、中缝黑色把手、底部两排白色散热孔、侧板。
 * 门保持关闭，取正面 / 等轴 / 侧面三张截图。
 */
import { chromium } from "playwright-core";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const URL = process.env.RACK3D_URL ?? "http://127.0.0.1:5200/";
const SHOT = process.env.SHOT ?? "C:/Users/Administrator/WorkBuddy/2026-09-15-13-53-44/_rack_style.png";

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
  name: "HD 机柜外观验证",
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
      ],
    },
  ],
  device_types: [
    { slug: "hd-frame-12u-bay", model: "HD 12U 板卡坞", u_height: 12, category: "shelf", subdevice_role: "parent", is_full_depth: false, colour: "#4a7a8a", slots: baySlots(12) },
    { slug: "hd-card-16ch", model: "16 通道板卡", u_height: 2, category: "other", subdevice_role: "child", is_full_depth: false, colour: "#3a6a8a", custom_fields: { hdLightCount: 18 } },
  ],
  settings: { display_mode: "label", show_labels_on_images: false },
  metadata: { id: "3f2504e0-4f89-11d3-9a0c-0305e82c3305", name: "HD 机柜外观验证", schema_version: "1.1" },
};

const workspace = {
  schemaVersion: 2,
  activeId: "hd-style",
  openTabs: ["hd-style"],
  library: {
    "hd-style": {
      name: "HD 机柜外观验证",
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
    localStorage.setItem("Rackula:layout:hd-style", JSON.stringify({ layout: body }));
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

const stats = await page.evaluate(() => {
  const c = window.__rack3d;
  if (!c) return { noController: true };
  const r = (c.racks ?? [])[0];
  if (!r) return { noRack: true };
  let doorParts = 0;
  let handleParts = 0;
  const colours = {};
  for (const door of r.doors ?? []) {
    door.pivot.traverse((o) => {
      if (!o.isMesh) return;
      doorParts += 1;
      if (o.userData?.doorHandle) handleParts += 1;
      const hex = o.material?.color ? o.material.color.getHexString() : "none";
      colours[hex] = (colours[hex] ?? 0) + 1;
    });
  }
  return {
    doors: (r.doors ?? []).length,
    doorParts,
    handleParts,
    colours,
    detailMaterials: r.detailMaterials?.length ?? 0,
  };
});

const canvasEl = page.locator("canvas").first();
const shots = [];
for (const preset of ["front", "iso", "side"]) {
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
