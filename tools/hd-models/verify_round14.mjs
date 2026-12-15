/**
 * 第 14 轮验证：
 *  - 机柜门把手回到两扇门的中缝侧（local.x 与 doorSide 符号相反，且明显偏离铰链）；
 *  - 3D 板卡面板恢复深灰实物色 0x23272e，不再跟随 2D 六种型号色（无型号 dataColour）；
 *  - 板卡坞两侧 U 形把手带安装座（bayHandleMount），不再悬空；
 *  - 标注列只显示设备名/字段值，不叠加「开/关/已插入/已拔出」状态后缀。
 */
import { chromium } from "playwright-core";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const URL = process.env.RACK3D_URL ?? "http://localhost:5200/";
const LAYOUT_ID = "hd-r14";

const BOARD_TYPES = [
  ["hd-card-16ch", "16 通道板卡", 18],
  ["hd-card-10ch", "10 通道板卡", 12],
  ["hd-card-network", "网络板卡", 6],
  ["hd-card-comm-a", "通信板卡 A", 7],
  ["hd-card-comm-b", "通信板卡 B (TRXC)", 7],
  ["hd-card-analog", "模拟量板卡", 2],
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

const devices = [];
for (const [frameIndex, pos] of [360, 270].entries()) {
  const frameId = `frame-bay-${frameIndex}`;
  devices.push({
    id: frameId,
    device_type: "hd-frame-12u-bay",
    position: pos,
    face: "front",
    ports: [],
    auto_created: false,
  });
  for (let col = 0; col < 12; col += 1) {
    const [slug] = BOARD_TYPES[col % BOARD_TYPES.length];
    devices.push({
      id: `card-${frameIndex}-${col}`,
      device_type: slug,
      position: 0,
      face: "front",
      ports: [],
      container_id: frameId,
      slot_id: `slot-${col + 1}`,
      auto_created: false,
      custom_fields: { simState: { removed: false } },
    });
  }
}
devices.push({
  id: "frame-rail",
  device_type: "hd-frame-6u-rail",
  position: 180,
  face: "front",
  ports: [],
  auto_created: false,
});
devices.push({
  id: "brk-a1",
  device_type: "hd-breaker",
  position: 0,
  face: "front",
  ports: [],
  container_id: "frame-rail",
  slot_id: "slot-1",
  auto_created: false,
  custom_fields: { railXStartMM: 100, simState: { on: true } },
});

// 板卡 device_type 全部给同一个旧 colour，验证 3D 面板绝不再跟随该型号色。
const MODEL_COLOUR = "#8a6fc0";
const cardTypes = BOARD_TYPES.map(([slug, model, lightCount]) => ({
  slug,
  model,
  u_height: 2,
  category: "other",
  subdevice_role: "child",
  is_full_depth: false,
  colour: MODEL_COLOUR,
  custom_fields: { hdLightCount: lightCount, simCapability: "insertion" },
}));

const deviceTypes = [
  {
    slug: "hd-frame-12u-bay",
    model: "HD 12U 板卡坞",
    u_height: 12,
    category: "shelf",
    subdevice_role: "parent",
    is_full_depth: false,
    colour: "#6b4fa0",
    slots: baySlots(),
  },
  {
    slug: "hd-frame-6u-rail",
    model: "HD 6U 导轨架",
    u_height: 6,
    category: "shelf",
    subdevice_role: "parent",
    is_full_depth: false,
    colour: "#4a7a8a",
    slots: railSlots(),
  },
  ...cardTypes,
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
      rail: {
        wMM: 35.9,
        hMM: 97.9,
        dMM: 62,
        heat: "normal",
        minClearanceMM: 0,
      },
    },
  },
];

const layout = {
  version: "26.9.0",
  name: "第 14 轮验证",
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
  device_types: deviceTypes,
  settings: { display_mode: "label", show_labels_on_images: false },
  metadata: { id: LAYOUT_ID, name: "第 14 轮验证", schema_version: "1.1" },
};

const workspace = {
  schemaVersion: 2,
  activeId: LAYOUT_ID,
  openTabs: [LAYOUT_ID],
  library: {
    [LAYOUT_ID]: {
      name: "第 14 轮验证",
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
const page = await browser.newPage({
  viewport: { width: 1600, height: 1000 },
  deviceScaleFactor: 2,
});
page.setDefaultTimeout(6000);
const errors = [];
page.on("console", (m) => {
  if (m.type() === "error") errors.push(m.text());
});
page.on("pageerror", (e) => errors.push("PAGEERROR: " + e.message));

await page.addInitScript(({ ws, body, id }) => {
  localStorage.setItem("Rackula:workspace", JSON.stringify(ws));
  localStorage.setItem(`Rackula:layout:${id}`, JSON.stringify({ layout: body }));
}, { ws: workspace, body: layout, id: LAYOUT_ID });

await page.goto(URL, { waitUntil: "domcontentloaded", timeout: 30000 });
await page.waitForTimeout(2600);
// 标注列默认关闭，按 a 打开后再验证标注文本。
await page.keyboard.press("a");
await page.waitForTimeout(300);

const result = {};
const probe = () =>
  page.evaluate(() => window.__rack3d?.debugProbe(800, 500) ?? null);

// ---------- 4) 标注列不带状态后缀（打开 3D 前，2D 画布已渲染标注） ----------
result.annotationTexts = await page.evaluate(() =>
  [...document.querySelectorAll(".annotation-column text")]
    .map((el) => (el.textContent ?? "").trim())
    .filter(Boolean),
);
const STATUS_RE = /已插入|已拔出|·\s*开\b|·\s*关\b|·\s*(合闸|分闸)/;
result.statusSuffixTexts = result.annotationTexts.filter((t) =>
  STATUS_RE.test(t),
);

// ---------- 打开 3D ----------
const toggle = page.locator('button:has-text("3D"), [aria-label*="3D"]');
result.opened3D = (await toggle.count()) > 0;
if (result.opened3D) {
  await toggle.first().click();
  await page.waitForTimeout(3000);
}

// ---------- 1) 门把手在中缝侧 ----------
result.doorHandles = await page.evaluate(() => {
  const out = [];
  window.__rack3d?.racks?.[0]?.group?.traverse((o) => {
    if (!o.userData?.doorHandle) return;
    out.push({
      localX: +o.position.x.toFixed(4),
      side: o.userData.doorHandle.doorSide,
      face: o.userData.doorHandle.face,
      // local.x 与门扇 side 异号 => 在两门中缝侧；同号 => 铰链侧。
      onCentreSeam: o.position.x * o.userData.doorHandle.doorSide < 0,
    });
  });
  return out;
});
result.allHandlesOnSeam =
  result.doorHandles.length > 0 &&
  result.doorHandles.every((h) => h.onCentreSeam && Math.abs(h.localX) > 0.15);

// ---------- 2) 板卡面板恢复深灰，不再跟随型号色 ----------
result.card3D = await page.evaluate(() => {
  const colours = new Set();
  let darkPanelMeshes = 0;
  let modelColourMeshes = 0;
  let cardsWithDataColour = 0;
  window.__rack3d?.racks?.[0]?.group?.traverse((o) => {
    const id = o.userData?.deviceId;
    if (!o.isMesh || typeof id !== "string" || !id.startsWith("card-")) return;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    for (const m of mats) {
      if (!m?.color) continue;
      const hex = `#${m.color.getHexString()}`;
      colours.add(hex);
      if (hex === "#23272e") darkPanelMeshes += 1;
      if (hex.toLowerCase() === "#8a6fc0") modelColourMeshes += 1;
      if (m.userData?.dataColour) cardsWithDataColour += 1;
    }
  });
  return {
    colours: [...colours].sort(),
    darkPanelMeshes,
    modelColourMeshes,
    cardsWithDataColour,
  };
});
result.panelDarkOk =
  result.card3D.darkPanelMeshes > 0 &&
  result.card3D.modelColourMeshes === 0 &&
  result.card3D.cardsWithDataColour === 0;

// ---------- 3) 板卡坞把手安装座（两侧各 2 个，两个 12U 坞共 8 个） ----------
result.bayHandleMounts = await page.evaluate(() => {
  let count = 0;
  const xs = [];
  window.__rack3d?.racks?.[0]?.group?.traverse((o) => {
    if (o.userData?.bayHandleMount === true) {
      count += 1;
      xs.push(+o.position.x.toFixed(4));
    }
  });
  return { count, xs: [...new Set(xs)].sort((a, b) => a - b) };
});
result.bayHandleMountsOk =
  result.bayHandleMounts.count >= 8 &&
  result.bayHandleMounts.xs.some((x) => x < 0) &&
  result.bayHandleMounts.xs.some((x) => x > 0);

result.errors = errors.slice(0, 10);
console.log(
  JSON.stringify(
    {
      statusSuffixTexts: result.statusSuffixTexts,
      annotationSample: result.annotationTexts.slice(0, 8),
      doorHandles: result.doorHandles,
      allHandlesOnSeam: result.allHandlesOnSeam,
      card3D: result.card3D,
      panelDarkOk: result.panelDarkOk,
      bayHandleMounts: result.bayHandleMounts,
      bayHandleMountsOk: result.bayHandleMountsOk,
      errors: result.errors,
    },
    null,
    2,
  ),
);
await browser.close();
