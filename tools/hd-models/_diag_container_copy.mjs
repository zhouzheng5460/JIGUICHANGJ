/**
 * 诊断：复制“含空开的导轨架容器”时的 2D 命令、3D 重建与渲染恢复成本。
 * 对照组：复制单个空开子模块。
 */
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
import YAML from "yaml";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const BASE_URL =
  (process.env.RACK3D_URL ?? "http://localhost:5183/") +
  (process.env.RACK3D_QUERY ?? "");
const LAYOUT_ID = "diag-container-copy";
const base = YAML.parse(
  readFileSync("C:/Users/Administrator/Desktop/layout.rackula.yaml", "utf8"),
);
const source = JSON.parse(JSON.stringify(base.racks[0]));
source.id = "rack-0";
source.name = "机柜";
// 只保留一条导轨架及其子模块，并放到机柜中部，确保复制容器时有相邻空位。
const childrenOf = (device) =>
  source.devices.filter((child) => child.container_id === device.id);
const railSeed = source.devices.find(
  (d) =>
    !d.container_id &&
    childrenOf(d).some((child) => child.device_type === "hd-breaker"),
);
if (railSeed) {
  const children = childrenOf(railSeed);
  const railIds = new Set([railSeed.id, ...children.map((d) => d.id)]);
  const railPos = railSeed.position;
  const heightOf = (d) =>
    (base.device_types.find((t) => t.slug === d.device_type)?.u_height ?? 1) * 6;
  const freeStart = railPos - 72;
  const freeEnd = railPos + 108;
  // 按设备实际跨度清出导轨架上下相邻 U 位，避免跨越高设备的起点落在窗口外。
  source.devices = source.devices.filter(
    (d) =>
      railIds.has(d.id) ||
      d.position + heightOf(d) <= freeStart ||
      d.position >= freeEnd,
  );
  const remainingIds = new Set(source.devices.map((d) => d.id));
  source.devices = source.devices.filter(
    (d) => !d.container_id || remainingIds.has(d.container_id),
  );
}
const layout = {
  ...base,
  metadata: { ...base.metadata, id: LAYOUT_ID, name: "容器复制诊断" },
  racks: [source],
};
const workspace = {
  schemaVersion: 2,
  activeId: LAYOUT_ID,
  openTabs: [LAYOUT_ID],
  library: {
    [LAYOUT_ID]: {
      name: "容器复制诊断",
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
const cdp = await page.context().newCDPSession(page);
await cdp.send("Profiler.enable");
await cdp.send("Profiler.setSamplingInterval", { interval: 100 });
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

await page.evaluate(async () => {
  const { getHistoryStore } = await import("/src/lib/stores/history.svelte.ts");
  const inst = window.__rack3d;
  window.__diag = {
    rebuilds: [],
    renders: [],
    commands: [],
    events: [],
    longTasks: [],
    frames: [],
    builds: [],
  };
  const transformed = await fetch("/src/lib/three/rack-scene.ts").then((r) =>
    r.text(),
  );
  const direct = transformed.match(
    /from\s+"(\/node_modules\/\.vite\/deps\/three_webgpu\.js\?[^"]+)"/,
  )?.[1];
  const candidates = [
    ...(direct ? [direct] : []),
    ...performance
      .getEntriesByType("resource")
      .map((entry) => entry.name)
      .filter((name) => name.includes("three_webgpu.js")),
    "/node_modules/.vite/deps/three_webgpu.js",
    "/@id/three/webgpu",
  ];
  let webgpuUrl = null;
  let mod = null;
  for (const candidate of candidates) {
    try {
      const loaded = await import(candidate);
      if (loaded.MeshStandardNodeMaterial || loaded.NodeMaterial) {
        webgpuUrl = candidate;
        mod = loaded;
        break;
      }
    } catch {
      // 继续试下一个 Vite 模块入口。
    }
  }
  const instrumented = [];
  if (mod) {
    const constructors = [
      mod.NodeBuilder,
      mod.NodeMaterial,
      mod.MeshStandardNodeMaterial,
      mod.MeshBasicNodeMaterial,
    ].filter(Boolean);
    const seen = new Set();
    for (const ctor of constructors) {
      let proto = ctor.prototype;
      while (proto && proto !== Object.prototype) {
        if (typeof proto.build === "function" && !seen.has(proto)) {
          seen.add(proto);
          const originalBuild = proto.build;
          const ctorName = ctor.name;
          proto.build = function (...args) {
            const at = performance.now();
            const result = originalBuild.apply(this, args);
            window.__diag.builds.push({
              at: +at.toFixed(1),
              ms: +(performance.now() - at).toFixed(2),
              ctor: ctorName,
              name: this.name || "",
              uuid: this.uuid,
              type: this.type,
              materialName: this.material?.name ?? "",
              materialType: this.material?.type ?? "",
              objectName: this.object?.name ?? "",
              objectType: this.object?.type ?? "",
              geometryType: this.geometry?.type ?? "",
            });
            return result;
          };
          instrumented.push(ctor.name);
        }
        proto = Object.getPrototypeOf(proto);
      }
    }
  }
  const nodes = inst.renderer?._nodes ?? inst.renderer?.nodes;
  window.__diag.nodeCache = { hits: 0, misses: 0, keys: [] };
  if (nodes?.getForRender) {
    const originalGetForRender = nodes.getForRender.bind(nodes);
    nodes.getForRender = (renderObject) => {
      const hit = nodes.nodeBuilderCache?.has(renderObject.initialCacheKey) === true;
      window.__diag.nodeCache[hit ? "hits" : "misses"] += 1;
      if (!hit) {
        window.__diag.nodeCache.keys.push({
          key: renderObject.initialCacheKey,
          materialUuid: renderObject.material?.uuid ?? null,
          materialType: renderObject.material?.type ?? null,
          objectType: renderObject.object?.type ?? null,
          objectUuid: renderObject.object?.uuid ?? null,
          isInstanced: renderObject.object?.isInstancedMesh === true,
          geometryType: renderObject.geometry?.type ?? null,
          userData: Object.keys(renderObject.object?.userData ?? {}).join(","),
        });
      }
      return originalGetForRender(renderObject);
    };
  }
  window.__diag.instrumentation = {
    url: webgpuUrl ?? null,
    constructors: instrumented,
    resources: performance
      .getEntriesByType("resource")
      .map((entry) => entry.name)
      .filter((name) => name.includes("three"))
      .slice(0, 20),
  };
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        window.__diag.longTasks.push({
          at: +entry.startTime.toFixed(1),
          ms: +entry.duration.toFixed(1),
          name: entry.name,
        });
      }
    }).observe({ entryTypes: ["longtask"] });
  } catch {
    // 某些 Edge 版本禁用 longtask，忽略即可。
  }
  let lastFrame = performance.now();
  const trackFrame = () => {
    const now = performance.now();
    window.__diag.frames.push(+(now - lastFrame).toFixed(1));
    lastFrame = now;
    requestAnimationFrame(trackFrame);
  };
  requestAnimationFrame(trackFrame);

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
      window.__diag.renders.push(+performance.now().toFixed(1));
      return originalRenderFrame(...args);
    };
  }
  const history = getHistoryStore();
  const originalExecute = history.execute.bind(history);
  history.execute = (command) => {
    const start = performance.now();
    originalExecute(command);
    window.__diag.commands.push({
      at: +start.toFixed(1),
      ms: +(performance.now() - start).toFixed(1),
      description: command?.description ?? "",
    });
  };
  const wrap = (name) => {
    const original = inst[name]?.bind(inst);
    if (!original) return;
    inst[name] = (...args) => {
      const start = performance.now();
      const result = original(...args);
      window.__diag.events.push({
        name,
        at: +start.toFixed(1),
        ms: +(performance.now() - start).toFixed(1),
      });
      return result;
    };
  };
  for (const name of [
    "setSelectedDevice",
    "focusDevice",
    "openRackDoors",
    "setActiveRack",
    "refreshSelection",
    "updateRackLod",
    "applyRackOpacity",
    "frameBox",
    "renderFrame",
  ]) {
    wrap(name);
  }
});

const target = await page.evaluate(async () => {
  const { getLayoutStore } = await import("/src/lib/stores/layout.svelte.ts");
  const store = getLayoutStore();
  const rack = store.racks[0];
  const rail = rack.devices.find(
    (d) =>
      !d.container_id &&
      rack.devices.some(
        (c) => c.container_id === d.id && c.device_type === "hd-breaker",
      ),
  );
  if (!rail) return null;
  const children = rack.devices.filter((d) => d.container_id === rail.id);
  const breaker = children.find((d) => d.device_type === "hd-breaker");
  return {
    rackId: rack.id,
    railId: rail.id,
    railIndex: rack.devices.indexOf(rail),
    childCount: children.length,
    breakerId: breaker?.id ?? null,
    breakerIndex: breaker ? rack.devices.indexOf(breaker) : null,
    deviceCount: rack.devices.length,
  };
});
if (!target || !target.breakerId) {
  console.log(JSON.stringify({ error: "rail container or breaker not found", target }));
  await browser.close();
  process.exit(1);
}

function summarizeProfile(profile, startMs, endMs, originMs) {
  const byId = new Map(profile.nodes.map((node) => [node.id, node]));
  const self = new Map();
  const samples = profile.samples ?? [];
  const deltas = profile.timeDeltas ?? [];
  let at = originMs;
  for (let i = 0; i < samples.length; i += 1) {
    at += (deltas[i] ?? 0) / 1000;
    if (at < startMs || at > endMs) continue;
    const frame = byId.get(samples[i])?.callFrame;
    if (!frame) continue;
    const key = `${frame.functionName || "(anonymous)"}|${frame.url}|${frame.lineNumber + 1}`;
    self.set(key, (self.get(key) ?? 0) + 1);
  }
  return Array.from(self.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 18)
    .map(([key, hits]) => {
      const [name, url, line] = key.split("|");
      return { name, url: url.replace(/^https?:\/\/[^/]+/, ""), line: +line, hits };
    });
}

async function runAction(name, action, withProfile = false) {
  if (withProfile) {
    await page.evaluate(() => {
      window.__diag.profileStart = performance.now();
    });
    await cdp.send("Profiler.start");
  }
  const result = await page.evaluate(
    async ({ name, action }) => {
      const inst = window.__rack3d;
      const { getLayoutStore } = await import("/src/lib/stores/layout.svelte.ts");
      const store = getLayoutStore();
      const before = inst.debugProbe();
      const beforeDeviceCount = store.racks[0].devices.length;
      const beforeRebuilds = window.__diag.rebuilds.length;
      const beforeCommands = window.__diag.commands.length;
      const beforeEvents = window.__diag.events.length;
      const beforeLongTasks = window.__diag.longTasks.length;
      const beforeFrames = window.__diag.frames.length;
      const beforeBuilds = window.__diag.builds.length;
      const beforeNodeCache = {
        hits: window.__diag.nodeCache.hits,
        misses: window.__diag.nodeCache.misses,
        keys: window.__diag.nodeCache.keys.length,
      };
      const beforeRenderAt = window.__diag.renders.at(-1) ?? 0;
      const startedAt = performance.now();
      const targetInfo = window.__diag.target;
      let actionResult;
      if (action === "single") {
        actionResult = store.duplicateDevice(targetInfo.rackId, targetInfo.breakerIndex);
      } else if (action === "ui") {
        const button = document.querySelector(
          'button[aria-label="复制所选"]',
        );
        if (!button) throw new Error("duplicate-selection button not found");
        button.click();
        actionResult = { uiClicked: true };
      } else {
        actionResult = store.duplicateDevice(targetInfo.rackId, targetInfo.railIndex);
      }
      const actionMs = +(performance.now() - startedAt).toFixed(1);
      const deadline = performance.now() + 15000;
      let after = inst.debugProbe();
      while (performance.now() < deadline) {
        after = inst.debugProbe();
        const newRender = window.__diag.renders.some((t) => t > beforeRenderAt);
        if (actionResult?.error) break;
        const rebuilt =
          after.setRacksCount > before.setRacksCount ||
          after.rackRebuildCount > before.rackRebuildCount;
        if (after.renderPaused === false && rebuilt && newRender) break;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      const settleMs = +(performance.now() - startedAt).toFixed(1);
      const commands = window.__diag.commands.slice(beforeCommands);
      const rebuilds = window.__diag.rebuilds.slice(beforeRebuilds);
      const newRenders = window.__diag.renders.filter((t) => t > beforeRenderAt);
      return {
        name,
        actionResult,
        actionMs,
        settleMs,
        deviceDelta: store.racks[0].devices.length - beforeDeviceCount,
        deviceDeltaEngine: after.deviceDeltaCount - before.deviceDeltaCount,
        before: {
          setRacksCount: before.setRacksCount,
          rackRebuildCount: before.rackRebuildCount,
          warmCount: before.warmCount,
          renderCount: before.renderCount,
          deviceCount: beforeDeviceCount,
          sharedBatchMaterial: before.sharedBatchMaterial,
        },
        after: {
          setRacksCount: after.setRacksCount,
          rackRebuildCount: after.rackRebuildCount,
          warmCount: after.warmCount,
          renderCount: after.renderCount,
          renderPaused: after.renderPaused,
          lastSetRacksFastPath: after.lastSetRacksFastPath,
          sharedBatchMaterial: after.sharedBatchMaterial,
          ecs: after.ecs,
        },
        setRacksDelta: after.setRacksCount - before.setRacksCount,
        rackRebuildDelta: after.rackRebuildCount - before.rackRebuildCount,
        warmDelta: after.warmCount - before.warmCount,
        renderDelta: after.renderCount - before.renderCount,
        firstRenderGapMs: newRenders.length ? +(newRenders[0] - startedAt).toFixed(1) : null,
        commands,
        commandCount: commands.length,
        commandMs: +(commands.reduce((n, c) => n + c.ms, 0)).toFixed(1),
        maxCommandMs: commands.length ? Math.max(...commands.map((c) => c.ms)) : 0,
        rebuilds,
        maxRebuildMs: rebuilds.length ? Math.max(...rebuilds.map((r) => r.ms)) : 0,
        events: window.__diag.events.slice(beforeEvents),
        builds: window.__diag.builds.slice(beforeBuilds),
        instrumentation: window.__diag.instrumentation,
        nodeCacheBefore: beforeNodeCache,
        nodeCacheAfter: {
          hits: window.__diag.nodeCache.hits,
          misses: window.__diag.nodeCache.misses,
          keys: window.__diag.nodeCache.keys.length,
          missKeys: window.__diag.nodeCache.keys.slice(beforeNodeCache.keys),
        },
        longTasks: window.__diag.longTasks.slice(beforeLongTasks),
        frameGaps: window.__diag.frames.slice(beforeFrames),
        maxFrameGapMs: Math.max(0, ...window.__diag.frames.slice(beforeFrames)),
      };
    },
    { name, action },
  );
  if (withProfile) {
    const { profile } = await cdp.send("Profiler.stop");
    const origin = await page.evaluate(() => window.__diag.profileStart ?? 0);
    const render = result.events
      .filter((event) => event.name === "renderFrame")
      .sort((a, b) => b.ms - a.ms)[0];
    result.cpuWindow = render
      ? { at: render.at, ms: render.ms }
      : null;
    result.cpu = render
      ? summarizeProfile(profile, render.at, render.at + render.ms, origin)
      : summarizeProfile(profile, 0, Number.POSITIVE_INFINITY, origin);
  }
  return result;
}

await page.evaluate((t) => {
  window.__diag.target = t;
}, target);

const single = await runAction("duplicateSingleBreaker", "single");
await page.waitForTimeout(500);
await page.evaluate(async (t) => {
  const { getSelectionStore } = await import("/src/lib/stores/selection.svelte.ts");
  getSelectionStore().selectDevice(t.rackId, t.railId);
}, target);
await page.waitForFunction(
  () => !!document.querySelector('button[aria-label="复制所选"]'),
  null,
  { timeout: 10000 },
);
await page.waitForTimeout(500);
const container = await runAction("duplicateRailContainerUi", "ui", true);

const final = await page.evaluate(() => {
  const inst = window.__rack3d;
  const p = inst.debugProbe();
  return {
    deviceCount: inst.lastSceneDevices?.length ?? null,
    setRacksCount: p.setRacksCount,
    warmCount: p.warmCount,
    renderCount: p.renderCount,
    renderPaused: p.renderPaused,
    ecs: p.ecs,
  };
});

const assertions = {
  singleBreakerCopied:
    single.deviceDelta === 1 &&
    (single.setRacksDelta + single.rackRebuildDelta >= 1 ||
      single.deviceDeltaEngine === 1),
  containerCopied:
    container.deviceDelta >= target.childCount + 1 &&
    container.setRacksDelta + container.rackRebuildDelta >= 1,
  singleRebuildPerAction: single.rebuilds.length === 1 && container.rebuilds.length === 1,
  noRepeatedWarm: single.warmDelta === 0 && container.warmDelta === 0,
  renderResumed: final.renderPaused === false && container.renderDelta > 0,
  noBrowserErrors: errors.length === 0,
};
const ok = Object.values(assertions).every(Boolean);
console.log(JSON.stringify({ ok, assertions, target, single, container, final, errors }, null, 2));
await browser.close();
if (!ok) process.exitCode = 1;
