/**
 * 诊断：2D 布局删除 / 新建 / 移动设备时，3D setRacks() 被调用的频次与耗时。
 * 只做诊断，不修改产品代码。
 */
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
import YAML from "yaml";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const BASE_URL = process.env.RACK3D_URL ?? "http://localhost:5173/";
const base = YAML.parse(readFileSync("C:/Users/Administrator/Desktop/layout.rackula.yaml", "utf8"));
const rack = JSON.parse(JSON.stringify(base.racks[0]));
rack.id = "rack-0";
rack.name = "机柜";
const layout = { ...base, metadata: { ...base.metadata, id: "diag-rebuild", name: "诊断重建" }, racks: [rack] };
const workspace = {
  schemaVersion: 2,
  activeId: "diag-rebuild",
  openTabs: ["diag-rebuild"],
  library: {
    "diag-rebuild": {
      name: "诊断重建",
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
const page = await browser.newPage({ viewport: { width: 1200, height: 900 }, deviceScaleFactor: 1 });
page.setDefaultTimeout(15000);
const errors = [];
page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
page.on("console", (m) => { if (m.type() === "error") errors.push(`console: ${m.text()}`); });
await page.addInitScript(({ ws, body }) => {
  localStorage.setItem("Rackula:workspace", JSON.stringify(ws));
  localStorage.setItem("Rackula:layout:diag-rebuild", JSON.stringify({ layout: body }));
}, { ws: workspace, body: layout });
await page.goto(BASE_URL, { waitUntil: "domcontentloaded", timeout: 30000 });
await page.waitForTimeout(2000);
const toggle = page.locator('button:has-text("3D"), [aria-label*="3D"]');
if (await toggle.count()) await toggle.first().click();
await page.waitForFunction(() => window.__rack3d?.debugProbe?.().rendererReady === true, null, { timeout: 30000 });

await page.evaluate(() => {
  const inst = window.__rack3d;
  window.__diag = { rebuilds: [], renders: [] };
  const originalSetRacks = inst.setRacks.bind(inst);
  inst.setRacks = (...args) => {
    const start = performance.now();
    const result = originalSetRacks(...args);
    window.__diag.rebuilds.push({
      at: +start.toFixed(1),
      ms: +(performance.now() - start).toFixed(1),
      racks: args[0]?.length ?? 0,
      devices: (args[0] ?? []).reduce((n, r) => n + (r.devices?.length ?? 0), 0),
    });
    return result;
  };
  const originalRenderFrame = inst.renderFrame?.bind(inst);
  if (originalRenderFrame) {
    inst.renderFrame = (...args) => {
      const start = performance.now();
      const result = originalRenderFrame(...args);
      window.__diag.renders.push(+(performance.now() - start).toFixed(1));
      if (window.__diag.renders.length > 2000) window.__diag.renders.shift();
      return result;
    };
  }
});

const before = await page.evaluate(() => {
  const p = window.__rack3d.debugProbe(10, 10);
  let shells = 0;
  let inNoInstancing = 0;
  let proxyShells = 0;
  window.__rack3d.racks[0].group.traverse((o) => {
    if (o.userData?.deviceShell === true) {
      shells += 1;
      let node = o.parent;
      while (node) {
        if (node.userData?.noInstancing === true) {
          inNoInstancing += 1;
          break;
        }
        node = node.parent;
      }
    }
    if (o.userData?.instanceOutlineProxy === true) proxyShells += 1;
  });
  const plainDevice = [];
  window.__rack3d.racks[0].group.traverse((o) => {
    const mesh = o;
    if (!mesh.isMesh || mesh.isInstancedMesh) return;
    const ud = mesh.userData ?? {};
    if (typeof ud.deviceId !== "string") return;
    if (
      ud.mergedDetail ||
      ud.deviceShell ||
      ud.simPlaceholder ||
      ud.bayHandleMount ||
      ud.doorHandle !== undefined ||
      ud.lightIndex !== undefined ||
      ud.breakerIndicator ||
      ud.lanCable ||
      ud.noInstancing
    ) return;
    if (mesh.material?.vertexColors) return;
    const geo = mesh.geometry?.parameters ?? {};
    plainDevice.push({
      keys: Object.keys(ud),
      geo: Object.entries(geo).map(([k, v]) => `${k}=${typeof v === "number" ? +v.toFixed(4) : v}`).join(","),
      colour: mesh.material?.color?.getHexString?.() ?? null,
      transparent: mesh.material?.transparent === true,
      vertexColors: mesh.material?.vertexColors === true,
      opacity: mesh.material?.opacity ?? 1,
      noInst: (() => {
        let node = mesh.parent;
        while (node) {
          if (node.userData?.noInstancing === true) return true;
          node = node.parent;
        }
        return false;
      })(),
      device: ud.deviceId,
    });
  });
  const byGeo = {};
  for (const item of plainDevice) byGeo[item.geo] = (byGeo[item.geo] ?? 0) + 1;
  const stateMeshes = [];
  window.__rack3d.racks[0].group.traverse((o) => {
    const mesh = o;
    if (!mesh.isMesh || mesh.isInstancedMesh) return;
    const ud = mesh.userData ?? {};
    const flagged =
      ud.simPlaceholder ||
      ud.bayHandleMount ||
      ud.doorHandle !== undefined ||
      ud.lightIndex !== undefined ||
      ud.breakerIndicator ||
      ud.lanCable ||
      ud.noInstancing;
    if (!flagged) return;
    const geo = mesh.geometry?.parameters ?? {};
    stateMeshes.push({
      keys: Object.keys(ud),
      geo: Object.entries(geo).map(([k, v]) => `${k}=${typeof v === "number" ? +v.toFixed(4) : v}`).join(","),
    });
  });
  const stateByGeo = {};
  for (const item of stateMeshes) stateByGeo[item.geo] = (stateByGeo[item.geo] ?? 0) + 1;
  return {
    renderCount: p.renderCount,
    renderDirty: p.renderDirty,
    deviceCount: Object.keys(p.racks[0]?.devicePositions ?? {}).length,
    shells,
    inNoInstancing,
    proxyShells,
    plainDeviceCount: plainDevice.length,
    plainDeviceByGeo: Object.entries(byGeo).sort((a, b) => b[1] - a[1]).slice(0, 20),
    plainDeviceSamples: plainDevice.slice(0, 8),
    stateMeshCount: stateMeshes.length,
    stateByGeo: Object.entries(stateByGeo).sort((a, b) => b[1] - a[1]).slice(0, 20),
    stateSamples: stateMeshes.slice(0, 12),
  };
});

const actions = await page.evaluate(async () => {
  const { getLayoutStore } = await import("/src/lib/stores/layout.svelte.ts");
  const { railXStartOf } = await import("/src/lib/utils/hd-rail.ts");
  const store = getLayoutStore();
  const start = performance.now();
  const log = [];
  const tick = () => new Promise((resolve) => setTimeout(resolve, 60));

  // 模拟 2D 拖动：连续多次改导轨位置，每次留一帧给 effect。
  for (let i = 0; i < 12; i += 1) {
    const rack = store.racks[0];
    const device = rack.devices.find((d) => railXStartOf(d) !== undefined);
    if (!device) break;
    try {
      store.setDeviceRailX(rack.id, device.id, (railXStartOf(device) ?? 0) + (i % 2 === 0 ? 9 : -9));
    } catch (e) { log.push(`move ${i} error: ${e.message}`); }
    await tick();
  }
  log.push(`moves done, rebuilds=${window.__diag.rebuilds.length}`);

  // 模拟删除 + 新建，重复 3 轮。
  for (let i = 0; i < 3; i += 1) {
    const rack = store.racks[0];
    const slug = rack.devices.find((d) => d.container_id === undefined)?.device_type ?? rack.devices[0]?.device_type;
    const index = rack.devices.findIndex((d) => d.device_type === slug && d.container_id === undefined);
    if (index < 0 || !slug) break;
    try {
      store.removeDeviceFromRack(rack.id, index);
      await tick();
      const ok = store.placeDevice(rack.id, slug, 1 + i);
      log.push(`cycle ${i}: place=${ok}`);
      await tick();
    } catch (e) { log.push(`cycle ${i} error: ${e.message}`); }
  }

  await new Promise((resolve) => setTimeout(resolve, 2000));
  return { log, elapsedMs: +(performance.now() - start).toFixed(1) };
});

const after = await page.evaluate(() => {
  const p = window.__rack3d.debugProbe(10, 10);
  return {
    renderCount: p.renderCount,
    renderDirty: p.renderDirty,
    deviceCount: Object.keys(p.racks[0]?.devicePositions ?? {}).length,
    rebuilds: window.__diag.rebuilds,
    renderSamples: window.__diag.renders.slice(-20),
  };
});

// 追加复现：关闭 3D 面板 → 2D 创建/修改空开 → 重新打开 3D 面板。
await page.evaluate(async () => {
  const { get3DViewStore } = await import("/src/lib/three/view.svelte.ts");
  get3DViewStore().set(false);
});
await page.waitForTimeout(500);
const closed = await page.evaluate(() => ({
  hasController: Boolean(window.__rack3d),
  canvasCount: document.querySelectorAll(".rack3d-viewport canvas").length,
}));

const breakerEdit = await page.evaluate(async () => {
  const { getLayoutStore } = await import("/src/lib/stores/layout.svelte.ts");
  const store = getLayoutStore();
  const rack = store.racks[0];
  const beforeIds = new Set(rack.devices.map((d) => d.id));
  const rail = rack.devices.find((d) => String(d.device_type).includes("rail"));
  let placed = false;
  if (rail) {
    placed = store.placeInContainer(rack.id, "hd-breaker", rail.id, "slot-1", rail.position);
  }
  if (!placed) placed = store.placeDeviceSmart(rack.id, "hd-breaker", 1);
  const afterDevices = store.racks[0].devices;
  const created = afterDevices.find((d) => d.device_type === "hd-breaker" && !beforeIds.has(d.id));
  let modified = false;
  let railX = null;
  if (created) {
    const index = afterDevices.findIndex((d) => d.id === created.id);
    store.updateDeviceName(rack.id, index, "诊断空开");
    store.updateDeviceColour(rack.id, index, "#ffb020");
    store.setDeviceRailX(rack.id, created.id, 120);
    railX = store.racks[0].devices.find((d) => d.id === created.id)?.custom_fields?.railXStartMM ?? null;
    modified = true;
  }
  return {
    placed,
    createdId: created?.id ?? null,
    modified,
    railX,
    deviceCount: afterDevices.length,
  };
});
await page.waitForTimeout(400);

await page.evaluate(async () => {
  const { get3DViewStore } = await import("/src/lib/three/view.svelte.ts");
  get3DViewStore().set(true);
});
await page.waitForFunction(
  () => window.__rack3d?.debugProbe?.().rendererReady === true,
  null,
  { timeout: 30000 },
);
await page.waitForTimeout(1200);
const reopenedStart = await page.evaluate(() => {
  const inst = window.__rack3d;
  window.__diag.reopen = { rebuilds: [], renders: [] };
  const originalSetRacks = inst.setRacks.bind(inst);
  inst.setRacks = (...args) => {
    const start = performance.now();
    const result = originalSetRacks(...args);
    window.__diag.reopen.rebuilds.push(+(performance.now() - start).toFixed(1));
    return result;
  };
  const originalRenderFrame = inst.renderFrame?.bind(inst);
  if (originalRenderFrame) {
    inst.renderFrame = (...args) => {
      const start = performance.now();
      const result = originalRenderFrame(...args);
      window.__diag.reopen.renders.push(+(performance.now() - start).toFixed(1));
      return result;
    };
  }
  const p = inst.debugProbe(10, 10);
  return {
    backend: p.backend,
    frameCount: p.renderCount,
    renderDirty: p.renderDirty,
    deviceCount: Object.keys(p.racks[0]?.devicePositions ?? {}).length,
  };
});
await page.evaluate(() => window.__rack3d.markDirty?.());
await page.waitForTimeout(1000);
const reopenedEnd = await page.evaluate(() => {
  const p = window.__rack3d.debugProbe(10, 10);
  return {
    frameCount: p.renderCount,
    renderDirty: p.renderDirty,
    rebuilds: window.__diag.reopen.rebuilds,
    renderSamples: window.__diag.reopen.renders.slice(-12),
  };
});
const breakerReopen = {
  closed,
  breakerEdit,
  reopenedStart,
  reopenedEnd,
  frameDelta: reopenedEnd.frameCount - reopenedStart.frameCount,
};

// 追加复现：3D 面板保持打开，直接创建/修改空开，检查是否还能继续出帧。
const breakerWhileOpenStart = await page.evaluate(() => {
  const p = window.__rack3d.debugProbe(10, 10);
  return { frameCount: p.renderCount, deviceCount: Object.keys(p.racks[0]?.devicePositions ?? {}).length };
});
const breakerWhileOpenEdit = await page.evaluate(async () => {
  const { getLayoutStore } = await import("/src/lib/stores/layout.svelte.ts");
  const store = getLayoutStore();
  const rack = store.racks[0];
  const beforeIds = new Set(rack.devices.map((d) => d.id));
  const rail = rack.devices.find((d) => String(d.device_type).includes("rail"));
  let placed = false;
  if (rail) placed = store.placeInContainer(rack.id, "hd-breaker", rail.id, "slot-1", rail.position);
  if (!placed) placed = store.placeDeviceSmart(rack.id, "hd-breaker", 1);
  const devices = store.racks[0].devices;
  const created = devices.find((d) => d.device_type === "hd-breaker" && !beforeIds.has(d.id));
  if (created) {
    const index = devices.findIndex((d) => d.id === created.id);
    store.updateDeviceName(rack.id, index, "诊断空开2");
    store.updateDeviceColour(rack.id, index, "#22cc88");
  }
  return { placed, createdId: created?.id ?? null, deviceCount: devices.length };
});
await page.waitForTimeout(1400);
const breakerWhileOpenEnd = await page.evaluate(() => {
  const p = window.__rack3d.debugProbe(10, 10);
  return {
    frameCount: p.renderCount,
    renderDirty: p.renderDirty,
    rebuilds: window.__diag.reopen.rebuilds,
    renderSamples: window.__diag.reopen.renders.slice(-12),
  };
});
const breakerWhileOpen = {
  start: breakerWhileOpenStart,
  edit: breakerWhileOpenEdit,
  end: breakerWhileOpenEnd,
  frameDelta: breakerWhileOpenEnd.frameCount - breakerWhileOpenStart.frameCount,
};

// 用户路径：选中已创建的空开，用编辑条左移/右移调整横轨位置。
const breakerSelectedMoveStart = await page.evaluate(() => {
  const p = window.__rack3d.debugProbe(10, 10);
  return {
    frameCount: p.renderCount,
    deviceCount: Object.keys(p.racks[0]?.devicePositions ?? {}).length,
    distance: window.__rack3d.cameraStatus().distance,
    mode: window.__rack3d.cameraStatus().mode,
  };
});
const breakerSelectedMoveAction = await page.evaluate(async () => {
  const { getLayoutStore } = await import("/src/lib/stores/layout.svelte.ts");
  const { getSelectionStore } = await import("/src/lib/stores/selection.svelte.ts");
  const store = getLayoutStore();
  const selection = getSelectionStore();
  const rack = store.racks[0];
  const railX = (d) => d?.custom_fields?.railXStartMM ?? -1;
  const breaker = rack.devices
    .filter((d) => d.device_type === "hd-breaker" && d.container_id)
    .sort((a, b) => railX(b) - railX(a))[0];
  if (!breaker) return { moved: false, before: null, after: null, selectedType: null };
  selection.selectDevice(rack.id, breaker.id);
  const before = railX(breaker);
  const moved = store.moveContainerChildHorizontally(rack.id, breaker.id, 1);
  const after = railX(store.racks[0].devices.find((d) => d.id === breaker.id));
  return { moved, before, after, selectedType: selection.selectedType, deviceId: breaker.id };
});
await page.waitForTimeout(1400);
const breakerSelectedMoveEnd = await page.evaluate(() => {
  const p = window.__rack3d.debugProbe(10, 10);
  return {
    frameCount: p.renderCount,
    renderDirty: p.renderDirty,
    distance: window.__rack3d.cameraStatus().distance,
    mode: window.__rack3d.cameraStatus().mode,
    lastSetRacksFastPath: p.lastSetRacksFastPath,
    railFastPathCount: p.railFastPathCount,
    rebuilds: window.__diag.reopen.rebuilds,
    renderSamples: window.__diag.reopen.renders.slice(-12),
  };
});
const breakerSelectedMove = {
  start: breakerSelectedMoveStart,
  action: breakerSelectedMoveAction,
  end: breakerSelectedMoveEnd,
  frameDelta: breakerSelectedMoveEnd.frameCount - breakerSelectedMoveStart.frameCount,
};

// 第一次选中近景会编译轮廓/后处理管线（一次性）。再移动一次同设备，
// 用来确认常规移动不再出现长帧；这里才是「局部同步是否卡住」的判定点。
const breakerSecondMoveStart = await page.evaluate(() => {
  const p = window.__rack3d.debugProbe(10, 10);
  window.__diag.secondMoveRenderMark = window.__diag.reopen.renders.length;
  return { frameCount: p.renderCount, railFastPathCount: p.railFastPathCount };
});
const breakerSecondMoveAction = await page.evaluate(async () => {
  const { getLayoutStore } = await import("/src/lib/stores/layout.svelte.ts");
  const store = getLayoutStore();
  const rack = store.racks[0];
  const railX = (d) => d?.custom_fields?.railXStartMM ?? -1;
  const breaker = rack.devices
    .filter((d) => d.device_type === "hd-breaker" && d.container_id)
    .sort((a, b) => railX(b) - railX(a))[0];
  if (!breaker) return { moved: false, before: null, after: null };
  const before = railX(breaker);
  const moved = store.moveContainerChildHorizontally(rack.id, breaker.id, -1);
  const after = railX(store.racks[0].devices.find((d) => d.id === breaker.id));
  return { moved, before, after };
});
await page.waitForTimeout(1400);
const breakerSecondMoveEnd = await page.evaluate(() => {
  const p = window.__rack3d.debugProbe(10, 10);
  return {
    frameCount: p.renderCount,
    lastSetRacksFastPath: p.lastSetRacksFastPath,
    railFastPathCount: p.railFastPathCount,
    renderSamples: window.__diag.reopen.renders.slice(
      window.__diag.secondMoveRenderMark ?? -12,
    ),
  };
});
const breakerSecondMove = {
  start: breakerSecondMoveStart,
  action: breakerSecondMoveAction,
  end: breakerSecondMoveEnd,
  frameDelta: breakerSecondMoveEnd.frameCount - breakerSecondMoveStart.frameCount,
};

const assertions = {
  closedCleanup: closed.hasController === false && closed.canvasCount === 0,
  breakerCreatedAndModified:
    breakerEdit.placed === true &&
    breakerEdit.modified === true &&
    breakerEdit.railX === 120,
  reopenKeepsRendering: breakerReopen.frameDelta > 0,
  openEditKeepsRendering: breakerWhileOpen.frameDelta > 0,
  selectedRailMoveKeepsRendering:
    breakerSelectedMove.action.moved === true &&
    breakerSelectedMove.action.after > breakerSelectedMove.action.before &&
    breakerSelectedMove.frameDelta > 0,
  selectedRailMoveUsesFastPath:
    breakerSelectedMove.end.lastSetRacksFastPath === true &&
    breakerSelectedMove.end.railFastPathCount > 0,
  selectedRailMoveNoLongFrame:
    breakerSecondMove.action.moved === true &&
    breakerSecondMove.frameDelta > 0 &&
    breakerSecondMove.end.lastSetRacksFastPath === true &&
    Math.max(...breakerSecondMove.end.renderSamples, 0) < 250,
  noBrowserErrors: errors.length === 0,
};
const ok = Object.values(assertions).every(Boolean);
console.log(JSON.stringify({ ok, assertions, before, actions, after, breakerReopen, breakerWhileOpen, breakerSelectedMove, breakerSecondMove, errors }, null, 2));
await browser.close();
if (!ok) process.exitCode = 1;
