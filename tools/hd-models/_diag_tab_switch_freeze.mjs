/**
 * 诊断：多页签切换布局时，3D 是否全量重建 / 节点重编译 / 首帧卡死。
 */
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
import YAML from "yaml";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const BASE_URL =
  (process.env.RACK3D_URL ?? "http://localhost:5183/") +
  (process.env.RACK3D_QUERY ?? "");
const A_ID = "diag-tab-a";
const B_ID = "diag-tab-b";

const aBase = YAML.parse(
  readFileSync("C:/Users/Administrator/Desktop/layout.rackula.yaml", "utf8"),
);
const aLayout = {
  ...aBase,
  metadata: { ...aBase.metadata, id: A_ID, name: "机柜" },
};
const bLayout = YAML.parse(
  readFileSync(
    "G:/Rackula-main/Rackula-main/static/templates/hd-demo.rackula.yaml",
    "utf8",
  ),
);
bLayout.metadata = { ...bLayout.metadata, id: B_ID, name: "HD 演示机柜" };
const workspace = {
  schemaVersion: 2,
  activeId: A_ID,
  openTabs: [A_ID, B_ID],
  library: Object.fromEntries(
    [
      [A_ID, "机柜"],
      [B_ID, "HD 演示机柜"],
    ].map(([id, name]) => [
      id,
      {
        name,
        updatedAt: new Date().toISOString(),
        changesSinceExport: 0,
        hasEverExported: false,
        lastExportedAt: null,
        writeFailed: false,
        storageMode: "browser",
      },
    ]),
  ),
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
  ({ ws, a, b }) => {
    localStorage.setItem("Rackula:workspace", JSON.stringify(ws));
    localStorage.setItem(`Rackula:layout:${a.metadata.id}`, JSON.stringify({ layout: a }));
    localStorage.setItem(`Rackula:layout:${b.metadata.id}`, JSON.stringify({ layout: b }));
  },
  { ws: workspace, a: aLayout, b: bLayout },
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
          userData: Object.keys(renderObject.object?.userData ?? {}).join(","),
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
    // ignore
  }
  let lastFrame = performance.now();
  const track = () => {
    const now = performance.now();
    window.__diag.frames.push(+(now - lastFrame).toFixed(1));
    lastFrame = now;
    requestAnimationFrame(track);
  };
  requestAnimationFrame(track);
});

const tabInfo = await page.evaluate((targetName) => {
  const domTabs = [
    ...document.querySelectorAll('[role="tab"][data-testid^="layout-tab-"]'),
  ].map((el) => ({
    id: el.id.replace(/^layout-tab-/, ""),
    text: el.innerText.trim(),
    selected: el.getAttribute("aria-selected") === "true",
  }));
  return {
    startup: {
      config: window.__RACKULA_CONFIG__ ?? null,
      workspaceRaw: localStorage.getItem("Rackula:workspace"),
      bodyText: document.body.innerText.slice(0, 400),
    },
    tabs: domTabs,
    target: domTabs.find((tab) => tab.text.includes(targetName)) ?? null,
  };
}, bLayout.metadata.name);

let result;
if (!tabInfo.target) {
  result = {
    error: `target tab not found: ${bLayout.metadata.name}`,
    startup: tabInfo.startup,
    tabs: tabInfo.tabs,
  };
} else {
  const before = await page.evaluate(() => ({
    probe: window.__rack3d.debugProbe(),
    renderAt: window.__diag.renders.at(-1) ?? 0,
    rebuildsLen: window.__diag.rebuilds.length,
    node: { ...window.__diag.nodeCache, keys: [...window.__diag.nodeCache.keys] },
    now: performance.now(),
  }));
  const startedAt = performance.now();
  await page
    .locator(`[data-testid="layout-tab-${tabInfo.target.id}"]`)
    .click({ timeout: 15000 });
  const actionMs = +(performance.now() - startedAt).toFixed(1);
  const deadline = performance.now() + 15000;
  let after = await page.evaluate(() => ({
    probe: window.__rack3d.debugProbe(),
    renders: [...window.__diag.renders],
    rebuilds: [...window.__diag.rebuilds],
    renderDurations: [...window.__diag.renderDurations],
    longTasks: [...window.__diag.longTasks],
    frames: [...window.__diag.frames],
    node: { ...window.__diag.nodeCache, keys: [...window.__diag.nodeCache.keys] },
    activeTab: document
      .querySelector('[data-testid^="layout-tab-"][aria-selected="true"]')
      ?.id?.replace(/^layout-tab-/, ""),
  }));
  while (performance.now() < deadline) {
    const newRender = after.renders.some((t) => t > before.renderAt);
    if (after.probe.renderPaused === false && newRender) break;
    await page.waitForTimeout(50);
    after = await page.evaluate(() => ({
      probe: window.__rack3d.debugProbe(),
      renders: [...window.__diag.renders],
      rebuilds: [...window.__diag.rebuilds],
      renderDurations: [...window.__diag.renderDurations],
      longTasks: [...window.__diag.longTasks],
      frames: [...window.__diag.frames],
      node: { ...window.__diag.nodeCache, keys: [...window.__diag.nodeCache.keys] },
      activeTab: document
        .querySelector('[data-testid^="layout-tab-"][aria-selected="true"]')
        ?.id?.replace(/^layout-tab-/, ""),
    }));
  }
  const beforeProbe = before.probe;
  const afterProbe = after.probe;
  const newRenders = after.renders.filter((t) => t > before.renderAt);
  result = {
    actionMs,
    settleMs: +(performance.now() - startedAt).toFixed(1),
    startup: tabInfo.startup,
    tabs: tabInfo.tabs,
    targetLayoutId: B_ID,
    targetTabId: tabInfo.target.id,
    activeTabId: after.activeTab ?? null,
    before: {
      setRacksCount: beforeProbe.setRacksCount,
      rackRebuildCount: beforeProbe.rackRebuildCount,
      warmCount: beforeProbe.warmCount,
      racks: beforeProbe.racks?.length ?? null,
      geometries: beforeProbe.stats?.geometries,
      textures: beforeProbe.stats?.textures,
    },
    after: {
      setRacksCount: afterProbe.setRacksCount,
      rackRebuildCount: afterProbe.rackRebuildCount,
      rackDeltaCount: afterProbe.rackDeltaCount,
      warmCount: afterProbe.warmCount,
      renderPaused: afterProbe.renderPaused,
      renderCount: afterProbe.renderCount,
      racks: afterProbe.racks?.length ?? null,
      geometries: afterProbe.stats?.geometries,
      textures: afterProbe.stats?.textures,
      sharedBatchMaterial: afterProbe.sharedBatchMaterial,
      sceneCache: afterProbe.sceneCache,
    },
    setRacksDelta: afterProbe.setRacksCount - beforeProbe.setRacksCount,
    rackRebuildDelta: afterProbe.rackRebuildCount - beforeProbe.rackRebuildCount,
    rackDeltaDelta: afterProbe.rackDeltaCount - (beforeProbe.rackDeltaCount ?? 0),
    warmDelta: afterProbe.warmCount - beforeProbe.warmCount,
    rebuilds: after.rebuilds.slice(before.rebuildsLen),
    renderDurations: after.renderDurations.slice(-12),
    longTasks: after.longTasks.filter((task) => task.at >= before.now),
    maxFrameGapMs: Math.max(0, ...after.frames),
    node: {
      hits: after.node.hits - before.node.hits,
      misses: after.node.misses - before.node.misses,
      sample: after.node.keys.slice(before.node.keys.length, 30),
    },
    firstNewRenderGapMs: newRenders.length
      ? +(newRenders[0] - before.renderAt).toFixed(1)
      : null,
  };

  const backTabId = tabInfo.tabs.find((tab) => tab.selected)?.id;
  if (backTabId) {
    const readState = () =>
      page.evaluate(() => ({
        probe: window.__rack3d.debugProbe(),
        renders: [...window.__diag.renders],
        rebuilds: [...window.__diag.rebuilds],
        longTasks: [...window.__diag.longTasks],
        frames: [...window.__diag.frames],
        node: {
          ...window.__diag.nodeCache,
          keys: [...window.__diag.nodeCache.keys],
        },
        now: performance.now(),
        activeTab: document
          .querySelector('[data-testid^="layout-tab-"][aria-selected="true"]')
          ?.id?.replace(/^layout-tab-/, ""),
      }));
    const beforeBack = await readState();
    const backStartedAt = performance.now();
    await page
      .locator(`[data-testid="layout-tab-${backTabId}"]`)
      .click({ timeout: 15000 });
    const backActionMs = +(performance.now() - backStartedAt).toFixed(1);
    let afterBack = await readState();
    const deadlineBack = performance.now() + 4000;
    while (performance.now() < deadlineBack) {
      const newRender =
        afterBack.probe.renderCount > beforeBack.probe.renderCount ||
        afterBack.renders.some((t) => t > beforeBack.renderAt);
      if (afterBack.probe.renderPaused === false && newRender) break;
      await page.waitForTimeout(50);
      afterBack = await readState();
    }
    const beforeProbeBack = beforeBack.probe;
    const afterProbeBack = afterBack.probe;
    const newRendersBack = afterBack.renders.filter(
      (t) => t > beforeBack.renderAt,
    );
    result.cacheSwitch = {
      targetTabId: backTabId,
      activeTabId: afterBack.activeTab ?? null,
      actionMs: backActionMs,
      settleMs: +(performance.now() - backStartedAt).toFixed(1),
      rackRebuildDelta:
        afterProbeBack.rackRebuildCount - beforeProbeBack.rackRebuildCount,
      setRacksDelta:
        afterProbeBack.setRacksCount - beforeProbeBack.setRacksCount,
      sceneCache: afterProbeBack.sceneCache,
      sceneCacheHitsDelta:
        (afterProbeBack.sceneCache?.hits ?? 0) -
        (beforeProbeBack.sceneCache?.hits ?? 0),
      sceneCacheMissesDelta:
        (afterProbeBack.sceneCache?.misses ?? 0) -
        (beforeProbeBack.sceneCache?.misses ?? 0),
      renderCountDelta:
        afterProbeBack.renderCount - beforeProbeBack.renderCount,
      renderPaused: afterProbeBack.renderPaused,
      rebuilds: afterBack.rebuilds.slice(after.rebuilds.length),
      longTasks: afterBack.longTasks.filter((task) => task.at >= beforeBack.now),
      maxFrameGapMs: Math.max(0, ...afterBack.frames),
      firstNewRenderGapMs: newRendersBack.length
        ? +(newRendersBack[0] - beforeBack.renderAt).toFixed(1)
        : null,
    };
    result.cacheSwitch.ok =
      result.cacheSwitch.activeTabId === backTabId &&
      result.cacheSwitch.rackRebuildDelta === 0 &&
      result.cacheSwitch.sceneCacheHitsDelta >= 1;
  }
}
result.errors = errors;
result.ok =
  !result.error &&
  result.activeTabId === result.targetTabId &&
  result.after?.renderPaused === false &&
  (result.cacheSwitch?.ok ?? true) &&
  errors.length === 0;
console.log(JSON.stringify(result, null, 2));
await browser.close();
if (!result.ok) process.exitCode = 1;
