/**
 * 第 12 轮验证：
 *  - 导轨架标注参考板卡坞：标题 + 按毫米坐标排序的子设备名 + 状态后缀；
 *  - 空开 / 板卡两态按钮（2D verb bar）与持久化状态；
 *  - 板卡拔出 2s 动画 + 透明拾取占位，插入恢复；
 *  - 空开拨杆角度随开/关变化，模型细节件数量增加；
 *  - 3D 弹窗状态按钮存在（选中设备后打开弹窗）。
 */
import { chromium } from "playwright-core";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const URL = process.env.RACK3D_URL ?? "http://localhost:5200/";
const SHOT_DIR = process.env.SHOT_DIR ?? "C:/Users/Administrator/WorkBuddy/2026-09-15-13-53-44";
const LAYOUT_ID = "hd-r12";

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

const railChild = (id, device_type, xMM, simState) => ({
  id,
  device_type,
  position: 0,
  face: "front",
  ports: [],
  container_id: "frame-rail",
  slot_id: "slot-1",
  auto_created: false,
  custom_fields: { railXStartMM: xMM, ...(simState ? { simState } : {}) },
});

const devices = [
  { id: "frame-bay", device_type: "hd-frame-12u-bay", position: 6, face: "front", ports: [], auto_created: false },
  {
    id: "card-a",
    device_type: "hd-card-16ch",
    position: 0,
    face: "front",
    ports: [],
    container_id: "frame-bay",
    slot_id: "slot-1",
    auto_created: false,
    custom_fields: { simState: { removed: false } },
  },
  { id: "frame-rail", device_type: "hd-frame-6u-rail", position: 90, face: "front", ports: [], auto_created: false },
  railChild("placeholder-first", "hd-rail-first", 9),
  railChild("brk-a1", "hd-breaker", 100, { on: true }),
  railChild("psu-a1", "hd-psu", 250),
  railChild("placeholder-last", "hd-rail-last", 690.1),
];

const layout = {
  version: "26.9.0",
  name: "第 12 轮验证",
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
    { slug: "hd-card-16ch", model: "16 通道板卡", u_height: 2, category: "other", subdevice_role: "child", is_full_depth: false, colour: "#8a6fc0", custom_fields: { hdLightCount: 18, simCapability: "insertion" } },
    {
      slug: "hd-breaker",
      model: "空开",
      u_height: 1,
      category: "other",
      subdevice_role: "child",
      is_full_depth: false,
      colour: "#e8eaee",
      custom_fields: {
        allowRailMount: true,
        simCapability: "switch",
        rail: { wMM: 35.9, hMM: 97.9, dMM: 62, heat: "normal", minClearanceMM: 0 },
      },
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
  metadata: { id: LAYOUT_ID, name: "第 12 轮验证", schema_version: "1.1" },
};

const workspace = {
  schemaVersion: 2,
  activeId: LAYOUT_ID,
  openTabs: [LAYOUT_ID],
  library: {
    [LAYOUT_ID]: {
      name: "第 12 轮验证",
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
// 标注列默认关闭；按 a 打开后再验导轨架标签。
await page.keyboard.press("a");
await page.waitForTimeout(300);

const result = {};
const readDevices = () =>
  page.evaluate((id) => {
    const raw = localStorage.getItem(`Rackula:layout:${id}`);
    return JSON.parse(raw)?.layout?.racks?.[0]?.devices ?? [];
  }, LAYOUT_ID);
const simOf = (all, id) =>
  all.find((d) => d.id === id)?.custom_fields?.simState ?? null;
const clickVerb = async (label) => {
  const button = page.locator(`.verb-bar button[aria-label="${label}"]`).first();
  if (!(await button.count())) return false;
  await button.click();
  await page.waitForTimeout(2700);
  return true;
};
const open3D = async () => {
  const toggle = page.locator('button:has-text("3D"), [aria-label*="3D"]');
  if (await toggle.count()) {
    await toggle.first().click();
    await page.waitForTimeout(3000);
  }
};
const probeSim = () =>
  page.evaluate(() => {
    const c = window.__rack3d;
    if (!c) return null;
    const probe = c.debugProbe(800, 500);
    return probe.racks?.[0]?.sim ?? null;
  });

// ---------- 1) 导轨架标注机制 ----------
result.railAnnotations = await page.evaluate(() => {
  const values = [...document.querySelectorAll(".annotation-column text")].map(
    (el) => el.textContent?.trim() ?? "",
  );
  const idx = values.findIndex((v) => v.includes("HD 6U 导轨架"));
  return {
    titleFound: idx >= 0,
    following: values.slice(idx, idx + 7),
    all: values.slice(0, 24),
  };
});
const railFrame = page.locator(".rack-device:has(.rail-plate)").first();
if (await railFrame.count()) {
  await railFrame.screenshot({ path: `${SHOT_DIR}/_r12-rail-annotations.png` });
}

// ---------- 2) 空开两态按钮 + 3D 拨杆角度 ----------
await page.locator('[data-device-uuid="brk-a1"]').click();
await page.waitForTimeout(350);
result.breakerOnLabel = await page.locator(".verb-bar button").evaluateAll((els) =>
  els.map((el) => el.getAttribute("aria-label")),
);
result.breakerOffClicked = await clickVerb("分闸（关）");
result.breakerOffState = simOf(await readDevices(), "brk-a1");
result.breakerOffDot = await page.locator('[data-device-uuid="brk-a1"] .sim-state-dot.off').count();
await open3D();
result.breakerOff3D = (await probeSim())?.["brk-a1"] ?? null;
result.breakerMeshCount = await page.evaluate(() => {
  let count = 0;
  window.__rack3d?.racks?.[0]?.group?.traverse((o) => {
    if (o.isMesh && o.userData?.deviceId === "brk-a1") count += 1;
  });
  return count;
});
result.breakerOnClicked = await clickVerb("合闸（开）");
result.breakerOnState = simOf(await readDevices(), "brk-a1");
result.breakerOn3D = (await probeSim())?.["brk-a1"] ?? null;

// ---------- 3) 板卡拔出 / 插入动画与透明占位 ----------
await page.locator('[data-device-uuid="card-a"]').click();
await page.waitForTimeout(350);
result.cardPullClicked = await page
  .locator('.verb-bar button[aria-label="拔出板卡"]')
  .first()
  .click()
  .then(async () => {
    await page.waitForTimeout(350);
    return true;
  })
  .catch(() => false);
result.cardMidPull = (await probeSim())?.["card-a"] ?? null;
await page.waitForTimeout(2400);
result.cardRemovedState = simOf(await readDevices(), "card-a");
result.cardRemoved2D = await page.locator('[data-device-uuid="card-a"].removed').textContent();
result.cardPulled3D = (await probeSim())?.["card-a"] ?? null;
if (await railFrame.count()) {
  await railFrame.screenshot({ path: `${SHOT_DIR}/_r12-card-removed.png` });
}

// 3D 弹窗：点击透明占位后应出现「插入板卡」按钮。
const canvas = page.locator("canvas").first();
if (await canvas.count()) {
  const cb = await canvas.boundingBox();
  if (cb) {
    // 用拾取探针在画布内扫描，找到指向 card-a 的屏幕点。
    result.cardPickPoint = await page.evaluate(() => {
      const c = window.__rack3d;
      if (!c) return null;
      const canvasEl = document.querySelector("canvas");
      if (!canvasEl) return null;
      const rect = canvasEl.getBoundingClientRect();
      for (let y = 0.2; y < 0.85; y += 0.06) {
        for (let x = 0.2; x < 0.85; x += 0.06) {
          const px = rect.left + rect.width * x;
          const py = rect.top + rect.height * y;
          const p = c.debugProbe(px, py)?.pick;
          if (p?.device?.deviceId === "card-a") return { x: px, y: py };
        }
      }
      return null;
    });
    if (result.cardPickPoint) {
      await page.mouse.click(result.cardPickPoint.x, result.cardPickPoint.y);
      await page.waitForTimeout(400);
      result.popupButton = await page.locator(".popup-sim-button").first().innerText().catch(() => null);
    }
  }
}

result.cardInsertClicked = await page
  .locator('.verb-bar button[aria-label="插入板卡"]')
  .first()
  .click()
  .then(async () => {
    await page.waitForTimeout(350);
    return true;
  })
  .catch(() => false);
result.cardMidInsert = (await probeSim())?.["card-a"] ?? null;
await page.waitForTimeout(2400);
result.cardInsertedState = simOf(await readDevices(), "card-a");
result.cardInserted3D = (await probeSim())?.["card-a"] ?? null;

result.errors = errors.slice(0, 10);
console.log(JSON.stringify(result, null, 2));
await browser.close();
