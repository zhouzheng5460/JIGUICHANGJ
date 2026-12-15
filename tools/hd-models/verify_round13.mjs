/**
 * 第 13 轮验证：
 *  - 2D 导轨横向位置同步到 3D（layoutSignature 带 railXStartMM）；
 *  - 六种板卡默认色不同，且老布局统一 colour 也能按 slug 兜底；
 *  - 聚焦填充比整体减半（0.4 / 0.35 / 0.4）；
 *  - 3D 空闲按需渲染，2D 拖拽卡顿与灯闪烁 / 3D 的对照数据；
 *  - 门把手落到铰链侧、板卡坞实体边缘高度。
 */
import { chromium } from "playwright-core";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const URL = process.env.RACK3D_URL ?? "http://localhost:5200/";
const SHOT_DIR =
  process.env.SHOT_DIR ?? "C:/Users/Administrator/WorkBuddy/2026-09-15-13-53-44";
const LAYOUT_ID = "hd-r13";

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
// 两个 12U 板卡坞，共 24 张卡，覆盖 6 种型号；故意全部放进同一机柜。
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
  id: "rail-first",
  device_type: "hd-rail-first",
  position: 0,
  face: "front",
  ports: [],
  container_id: "frame-rail",
  slot_id: "slot-1",
  auto_created: false,
  custom_fields: { railXStartMM: 9 },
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
devices.push({
  id: "psu-a1",
  device_type: "hd-psu",
  position: 0,
  face: "front",
  ports: [],
  container_id: "frame-rail",
  slot_id: "slot-1",
  auto_created: false,
  custom_fields: { railXStartMM: 250 },
});

// 板卡 device_type 全部给同一个旧 colour，验证按 slug 的默认色兜底生效。
const cardTypes = BOARD_TYPES.map(([slug, model, lightCount]) => ({
  slug,
  model,
  u_height: 2,
  category: "other",
  subdevice_role: "child",
  is_full_depth: false,
  colour: "#8a6fc0",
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
  {
    slug: "hd-psu",
    model: "电源",
    u_height: 1,
    category: "power",
    subdevice_role: "child",
    is_full_depth: false,
    colour: "#23272e",
    custom_fields: {
      allowRailMount: true,
      rail: {
        wMM: 40,
        hMM: 130,
        dMM: 110,
        heat: "hot",
        minClearanceMM: 9,
      },
    },
  },
  {
    slug: "hd-rail-first",
    model: "首个模块",
    u_height: 1,
    category: "other",
    subdevice_role: "child",
    is_full_depth: false,
    colour: "#4b515a",
    custom_fields: {
      allowRailMount: true,
      railRole: "first",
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
  name: "第 13 轮验证",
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
  metadata: { id: LAYOUT_ID, name: "第 13 轮验证", schema_version: "1.1" },
};

const workspace = {
  schemaVersion: 2,
  activeId: LAYOUT_ID,
  openTabs: [LAYOUT_ID],
  library: {
    [LAYOUT_ID]: {
      name: "第 13 轮验证",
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
  // 性能采样：长任务统计不依赖外部 profiling 工具。
  window.__longTasks = [];
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        window.__longTasks.push(+entry.duration.toFixed(1));
      }
    }).observe({ entryTypes: ["longtask"] });
  } catch {
    // 某些浏览器版本不支持 longtask，忽略即可。
  }
}, { ws: workspace, body: layout, id: LAYOUT_ID });

await page.goto(URL, { waitUntil: "domcontentloaded", timeout: 30000 });
await page.waitForTimeout(2500);

const result = {};
const probe = () =>
  page.evaluate(() => {
    const c = window.__rack3d;
    if (!c) return null;
    return c.debugProbe(800, 500);
  });
const readRailX = () =>
  page.evaluate((id) => {
    const raw = localStorage.getItem(`Rackula:layout:${id}`);
    const list = JSON.parse(raw)?.layout?.racks?.[0]?.devices ?? [];
    return list.find((d) => d.id === "brk-a1")?.custom_fields?.railXStartMM ?? null;
  }, LAYOUT_ID);
const open3D = async () => {
  const toggle = page.locator('button:has-text("3D"), [aria-label*="3D"]');
  if (!(await toggle.count())) return false;
  await toggle.first().click();
  await page.waitForTimeout(3000);
  return true;
};

// ---------- 1) 板卡默认色区分（2D 老布局兜底） ----------
result.cardColours2D = await page.evaluate(() => {
  const out = {};
  const ids = [
    "card-0-0",
    "card-0-1",
    "card-0-2",
    "card-0-3",
    "card-0-4",
    "card-0-5",
  ];
  for (const id of ids) {
    const el = document.querySelector(
      `[data-device-uuid="${id}"] .child-device-rect.card-inset`,
    );
    out[id] = el?.getAttribute("fill") ?? null;
  }
  return out;
});
result.cardColoursDistinct =
  new Set(Object.values(result.cardColours2D).filter(Boolean)).size === 6;
await page.screenshot({ path: `${SHOT_DIR}/_r13-card-colours.png` });

// ---------- 2) 打开 3D：板卡颜色 / 门把手 / 空闲帧数 ----------
result.opened3D = await open3D();
const probeAfterOpen = await probe();
result.focusFill = probeAfterOpen?.focusFill ?? null;
result.sceneDevices = probeAfterOpen?.sceneDevices ?? null;
result.cardColours3D = await page.evaluate(() => {
  const out = {};
  const wanted = new Set([
    "card-0-0",
    "card-0-1",
    "card-0-2",
    "card-0-3",
    "card-0-4",
    "card-0-5",
  ]);
  window.__rack3d?.racks?.[0]?.group?.traverse((o) => {
    const id = o.userData?.deviceId;
    if (!o.isMesh || typeof id !== "string" || !wanted.has(id)) return;
    out[id] ??= [];
    const materials = Array.isArray(o.material) ? o.material : [o.material];
    for (const m of materials) {
      if (m?.color) {
        const hex = `#${m.color.getHexString()}`;
        if (!out[id].includes(hex)) out[id].push(hex);
      }
    }
  });
  return out;
});
result.cardBodyMeta = await page.evaluate(() => {
  const out = {};
  const wanted = new Set([
    "card-0-0",
    "card-0-1",
    "card-0-2",
    "card-0-3",
    "card-0-4",
    "card-0-5",
  ]);
  window.__rack3d?.racks?.[0]?.group?.traverse((o) => {
    const id = o.userData?.deviceId;
    if (!o.isMesh || typeof id !== "string" || !wanted.has(id)) return;
    const m = o.material;
    if (!m?.userData?.dataColour || id in out) return;
    out[id] = {
      data: `#${m.userData.dataColour.getHexString()}`,
      preserveHue: m.userData.preserveHue === true,
      current: `#${m.color.getHexString()}`,
    };
  });
  return out;
});
result.doorHandles = await page.evaluate(() => {
  const out = [];
  window.__rack3d?.racks?.[0]?.group?.traverse((o) => {
    if (!o.userData?.doorHandle) return;
    out.push({
      x: +o.position.x.toFixed(4),
      y: +o.position.y.toFixed(4),
      z: +o.position.z.toFixed(4),
      side: o.userData.doorHandle.doorSide,
      face: o.userData.doorHandle.face,
    });
  });
  return out;
});
const frames0 = (await probe())?.renderCount ?? 0;
await page.waitForTimeout(1200);
const frames1 = (await probe())?.renderCount ?? 0;
result.idle3DFramesPer1p2s = frames1 - frames0;

// ---------- 4) 导轨位置：2D 拖动 → 3D 坐标 ----------
const breaker = page.locator('[data-device-uuid="brk-a1"]').first();
await breaker.scrollIntoViewIfNeeded();
const dragBreaker = async (dx) => {
  const box = await breaker.boundingBox();
  if (!box) return [];
  await page.evaluate(() => {
    window.__longTasks = [];
  });
  const y = box.y + box.height / 2;
  const x0 = box.x + box.width / 2;
  await page.mouse.move(x0, y);
  await page.mouse.down();
  for (let i = 1; i <= 12; i += 1) {
    await page.mouse.move(x0 + (dx * i) / 12, y, { steps: 1 });
  }
  await page.mouse.up();
  // 只统计拖拽这段时间，不要把 2.5s 后的 localStorage 防抖写入算进来。
  const duringDrag = await page.evaluate(() => window.__longTasks ?? []);
  await page.waitForTimeout(2600);
  return duringDrag;
};
// 首次拖动物料/Svelte 组件会预热，先跑一次不计入性能采样。
await dragBreaker(60);

result.railXBefore = await readRailX();
result.rail3DBefore = (await probe())?.racks?.[0]?.deviceAnchors?.["brk-a1"] ?? null;
result.dragLongTasksWith3D = await dragBreaker(60);
result.railXAfter = await readRailX();
result.rail3DAfter = (await probe())?.racks?.[0]?.deviceAnchors?.["brk-a1"] ?? null;
result.railSyncOk =
  result.railXBefore !== result.railXAfter &&
  Math.abs((result.rail3DAfter?.[0] ?? 0) - (result.rail3DBefore?.[0] ?? 0)) > 0.001;

// 关灯闪烁对照：预热后只改 CSS，同样拖一段。
await page.addStyleTag({
  content:
    ".card-lamp.fault,.card-lamp.reconnecting{animation:none!important}",
});
result.dragLongTasksNoLampBlink = await dragBreaker(-60);

// 关掉 3D 视窗再拖一次，判断长任务来自 3D 还是 2D 画布本身。
if (result.opened3D) {
  const toggle = page.locator('button:has-text("3D"), [aria-label*="3D"]');
  if (await toggle.count()) {
    await toggle.first().click();
    await page.waitForTimeout(1200);
  }
}
result.closed3D = (await probe()) === null;
result.dragLongTasks3DClosed = await dragBreaker(60);

result.errors = errors.slice(0, 10);
console.log(
  JSON.stringify(
    {
      cardColours2D: result.cardColours2D,
      cardColoursDistinct: result.cardColoursDistinct,
      cardBodyMeta: result.cardBodyMeta,
      focusFill: result.focusFill,
      doorHandles: result.doorHandles,
      idle3DFramesPer1p2s: result.idle3DFramesPer1p2s,
      railSyncOk: result.railSyncOk,
      railXBefore: result.railXBefore,
      railXAfter: result.railXAfter,
      rail3DBefore: result.rail3DBefore,
      rail3DAfter: result.rail3DAfter,
      dragLongTasksWith3D: result.dragLongTasksWith3D,
      dragLongTasksNoLampBlink: result.dragLongTasksNoLampBlink,
      dragLongTasks3DClosed: result.dragLongTasks3DClosed,
      errors: result.errors,
    },
    null,
    2,
  ),
);
await browser.close();
