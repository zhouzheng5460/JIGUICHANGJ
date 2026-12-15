/**
 * 诊断：三柜场景下复制整个机柜时，3D 是否发生全量重建 / NodeBuilder 重编译 / 长帧卡死。
 */
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
import YAML from "yaml";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const BASE_URL =
  (process.env.RACK3D_URL ?? "http://localhost:5183/") +
  (process.env.RACK3D_QUERY ?? "");
const LAYOUT_ID = "diag-rack-copy-freeze";
const base = YAML.parse(
  readFileSync("C:/Users/Administrator/Desktop/layout.rackula.yaml", "utf8"),
);
const racks = ["rack-0", "rack-1", "rack-2"].map((id, i) => {
  const rack = JSON.parse(JSON.stringify(base.racks[0]));
  rack.id = id;
  rack.name = `机柜${i + 1}`;
  return rack;
});
const layout = {
  ...base,
  metadata: { ...base.metadata, id: LAYOUT_ID, name: "整柜复制卡顿诊断" },
  racks,
};
const workspace = {
  schemaVersion: 2,
  activeId: LAYOUT_ID,
  openTabs: [LAYOUT_ID],
  library: {
    [LAYOUT_ID]: {
      name: "整柜复制卡顿诊断",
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
  viewport: { width: 1400, height: 900 },
  deviceScaleFactor: 1,
});
page.setDefaultTimeout(15000);
const errors = [];
page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
page.on("console", (m) => {
  if (m.type() === "error") errors.push(`console: ${m.text()}`);
});
await page.addInitScript(
  ({ ws, body, id }) => {
    localStorage.setItem("Rackula:workspace", JSON.stringify(ws));
    localStorage.setItem(`Rackula:layout:${id}`, JSON.stringify({ layout: body }));
  },
  { ws: workspace, body: layout, id: LAYOUT_ID },
);
await page.goto(BASE_URL, { waitUntil: "domcontentloaded", timeout: 30000 });
await page.waitForTimeout(1800);
const toggle = page.locator('button:has-text("3D"), [aria-label*="3D"]');
if (await toggle.count()) await toggle.first().click();
await page.waitForFunction(
  () => window.__rack3d?.debugProbe?.().rendererReady === true,
  null,
  { timeout: 30000 },
);
await page.waitForFunction(
  () => window.__rack3d?.debugProbe?.().renderPaused === false,
  null,
  { timeout: 30000 },
);

await page.evaluate(() => {
  const inst = window.__rack3d;
  window.__diag = {
    rebuilds: [],
    renders: [],
    renderDurations: [],
    longTasks: [],
    frames: [],
    events: [],
    nodeCache: { hits: 0, misses: 0, keys: [] },
  };
  const nodes = inst.renderer?._nodes ?? inst.renderer?.nodes;
  if (nodes?.getForRender) {
    const original = nodes.getForRender.bind(nodes);
    nodes.getForRender = (renderObject) => {
      const hit = nodes.nodeBuilderCache?.has(renderObject.initialCacheKey) === true;
      window.__diag.nodeCache[hit ? "hits" : "misses"] += 1;
      if (!hit) {
        window.__diag.nodeCache.keys.push({
          materialType: renderObject.material?.type ?? null,
          objectType: renderObject.object?.type ?? null,
          isInstanced: renderObject.object?.isInstancedMesh === true,
          objectUuid: renderObject.object?.uuid ?? null,
          rackId: renderObject.object?.userData?.rackId ?? null,
        });
      }
      return original(renderObject);
    };
  }
  const originalSetRacks = inst.setRacks.bind(inst);
  inst.setRacks = (...args) => {
    const start = performance.now();
    const result = originalSetRacks(...args);
    window.__diag.rebuilds.push({
      at: +start.toFixed(1),
      ms: +(performance.now() - start).toFixed(1),
      racks: args[0]?.length ?? 0,
      devices: (args[0] ?? []).reduce((n, r) => n + (r.devices?.length ?? 0), 0),
      fastPath: inst.debugProbe().lastSetRacksFastPath === true,
    });
    return result;
  };
  const originalRenderFrame = inst.renderFrame?.bind(inst);
  if (originalRenderFrame) {
    inst.renderFrame = (...args) => {
      const start = performance.now();
      window.__diag.renders.push(+start.toFixed(1));
      const result = originalRenderFrame(...args);
      window.__diag.renderDurations.push(+(performance.now() - start).toFixed(1));
      return result;
    };
  }
  for (const name of [
    "buildRack",
    "layoutRackRuntimes",
    "applyTheme",
    "setRenderMode",
    "refreshSelection",
    "restoreDoors",
    "updateRackLod",
    "registerProjectionSlots",
    "updateSharedDetailInstances",
    "updateLabelAtlasInstances",
    "updatePooledLights",
    "updateLanPoolInstances",
    "updateSocketPoolInstances",
    "updatePlaceholderPoolInstances",
    "warmPipelines",
  ]) {
    const original = inst[name]?.bind(inst);
    if (!original) continue;
    inst[name] = (...args) => {
      const start = performance.now();
      const value = original(...args);
      window.__diag.events.push({
        name,
        at: +start.toFixed(1),
        ms: +(performance.now() - start).toFixed(1),
      });
      return value;
    };
  }
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        window.__diag.longTasks.push({
          at: +entry.startTime.toFixed(1),
          ms: +entry.duration.toFixed(1),
        });
      }
    }).observe({ entryTypes: ["longtask"] });
  } catch {
    // ignore unsupported longtask
  }
  let lastFrame = performance.now();
  const trackFrame = () => {
    const now = performance.now();
    window.__diag.frames.push(+(now - lastFrame).toFixed(1));
    lastFrame = now;
    requestAnimationFrame(trackFrame);
  };
  requestAnimationFrame(trackFrame);
});

const result = await page.evaluate(async () => {
  const inst = window.__rack3d;
  const { getLayoutStore } = await import("/src/lib/stores/layout.svelte.ts");
  const store = getLayoutStore();
  const before = inst.debugProbe();
  const beforeRenderAt = window.__diag.renders.at(-1) ?? 0;
  const beforeLongTasks = window.__diag.longTasks.length;
  const beforeRebuilds = window.__diag.rebuilds.length;
  const beforeEvents = window.__diag.events.length;
  const beforeNode = { ...window.__diag.nodeCache };
  const startedAt = performance.now();
  const copy = store.duplicateRack("rack-2");
  const actionMs = +(performance.now() - startedAt).toFixed(1);
  const deadline = performance.now() + 15000;
  let after = inst.debugProbe();
  while (performance.now() < deadline) {
    after = inst.debugProbe();
    const newRender = window.__diag.renders.some((t) => t > beforeRenderAt);
    if (
      after.renderPaused === false &&
      (after.setRacksCount > before.setRacksCount ||
        after.rackDeltaCount > before.rackDeltaCount) &&
      newRender
    ) break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  const newRenders = window.__diag.renders.filter((t) => t > beforeRenderAt);
  return {
    actionMs,
    settleMs: +(performance.now() - startedAt).toFixed(1),
    copyResult: copy?.rack?.id ?? copy?.error ?? null,
    rackCount: store.racks.length,
    deviceCount: store.racks.reduce((n, r) => n + r.devices.length, 0),
    before: {
      setRacksCount: before.setRacksCount,
      rackRebuildCount: before.rackRebuildCount,
      warmCount: before.warmCount,
      geometries: before.stats?.geometries,
      textures: before.stats?.textures,
      rackDeltaCount: before.rackDeltaCount,
    },
    after: {
      setRacksCount: after.setRacksCount,
      rackRebuildCount: after.rackRebuildCount,
      warmCount: after.warmCount,
      renderPaused: after.renderPaused,
      renderCount: after.renderCount,
      geometries: after.stats?.geometries,
      textures: after.stats?.textures,
      deviceDeltaCount: after.deviceDeltaCount,
      rackDeltaCount: after.rackDeltaCount,
      rackDeltaReject: after.rackDeltaReject,
      sharedBatchMaterial: after.sharedBatchMaterial,
    },
    setRacksDelta: after.setRacksCount - before.setRacksCount,
    rackRebuildDelta: after.rackRebuildCount - before.rackRebuildCount,
    rackDeltaDelta: after.rackDeltaCount - before.rackDeltaCount,
    warmDelta: after.warmCount - before.warmCount,
    rebuilds: window.__diag.rebuilds.slice(beforeRebuilds),
    events: window.__diag.events.slice(beforeEvents),
    renderDurations: window.__diag.renderDurations.slice(-12),
    longTasks: window.__diag.longTasks.slice(beforeLongTasks),
    maxFrameGapMs: Math.max(0, ...window.__diag.frames),
    node: {
      hits: window.__diag.nodeCache.hits - beforeNode.hits,
      misses: window.__diag.nodeCache.misses - beforeNode.misses,
      keys: window.__diag.nodeCache.keys.slice(beforeNode.keys.length, 40),
    },
    firstNewRenderGapMs: newRenders.length
      ? +(newRenders[0] - beforeRenderAt).toFixed(1)
      : null,
  };
});
result.errors = errors;
result.assertions = {
  actionApplied:
    !!result.copyResult &&
    result.rackCount === 4 &&
    result.deviceCount === 320,
  rackDeltaZeroRebuild:
    result.setRacksDelta === 0 &&
    result.rackRebuildDelta === 0 &&
    result.rackDeltaDelta === 1 &&
    result.after.rackDeltaReject === "" &&
    result.rebuilds.every((rebuild) => rebuild.fastPath === true),
  noLongFreeze:
    result.longTasks.every((task) => task.ms < 800) &&
    result.maxFrameGapMs < 800 &&
    Math.max(0, ...result.renderDurations) < 200,
  noRepeatedWarm: result.warmDelta === 0,
  noErrors: errors.length === 0,
};
result.ok = Object.values(result.assertions).every(Boolean);
console.log(JSON.stringify(result, null, 2));
await browser.close();
if (!result.ok) process.exitCode = 1;
