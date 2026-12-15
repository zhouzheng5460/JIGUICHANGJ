/**
 * 诊断：选中横轨空开并左右移动时，卡死的 577ms 帧尖峰来自哪里。
 *
 * 分场景 A/B：
 *  - continuous：选中 + 横移同帧发生（用户实际操作路径）
 *  - settled：先选中并等相机动画结束，再横移
 *  - no-focus：关闭自动聚焦后选中 + 横移
 *  - prefocus：先手动聚焦同一设备预热渲染管线，再复位后选中 + 横移
 *
 * 只做诊断，不修改产品代码。
 */
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
import YAML from "yaml";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const BASE_URL = process.env.RACK3D_URL ?? "http://localhost:5183/";
const QUERY = process.env.RACK3D_QUERY ?? "";
const SCENARIOS = (process.env.RACK3D_SCENARIOS ?? "continuous,settled,no-focus,prefocus,no-outline,gtao-off,outline-warm")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
const LAYOUT_ID = "diag-rail-move";
const base = YAML.parse(
  readFileSync("C:/Users/Administrator/Desktop/layout.rackula.yaml", "utf8"),
);
const rack = JSON.parse(JSON.stringify(base.racks[0]));
rack.id = "rack-0";
rack.name = "机柜";
const layout = {
  ...base,
  metadata: { ...base.metadata, id: LAYOUT_ID, name: "横轨移动诊断" },
  racks: [rack],
};
const workspace = {
  schemaVersion: 2,
  activeId: LAYOUT_ID,
  openTabs: [LAYOUT_ID],
  library: {
    [LAYOUT_ID]: {
      name: "横轨移动诊断",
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
const results = {};

for (const scenario of SCENARIOS) {
  const context = await browser.newContext({
    viewport: { width: 1200, height: 900 },
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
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
  await page.goto(`${BASE_URL}${QUERY}`, {
    waitUntil: "domcontentloaded",
    timeout: 30000,
  });
  await page.waitForTimeout(1800);
  const toggle = page.locator('button:has-text("3D"), [aria-label*="3D"]');
  if (await toggle.count()) await toggle.first().click();
  await page.waitForFunction(
    () => window.__rack3d?.debugProbe?.().rendererReady === true,
    null,
    { timeout: 30000 },
  );
  await page.waitForTimeout(1000);

  await page.evaluate(() => {
    const inst = window.__rack3d;
    window.__diag = { events: [], renders: [], mark: performance.now() };
    const record = (name, start, ms) => {
      window.__diag.events.push({
        t: +(start - window.__diag.mark).toFixed(1),
        name,
        ms: +ms.toFixed(2),
      });
    };
    const wrap = (name) => {
      const original = inst[name]?.bind(inst);
      if (!original) return;
      inst[name] = (...args) => {
        const start = performance.now();
        const result = original(...args);
        record(name, start, performance.now() - start);
        return result;
      };
    };
    for (const name of [
      "setRacks",
      "clearRacks",
      "refreshSelection",
      "applyRackOpacity",
      "updateRackLod",
      "setSelectedDevice",
      "setSelectedRack",
      "clearSelection",
      "openRackDoors",
      "restoreDoors",
      "applyTheme",
      "setRenderMode",
      "focusDevice",
      "frameBox",
      "renderFrame",
    ]) wrap(name);
  });

  if (scenario === "no-outline") {
    await page.evaluate(() => {
      const original = window.__rack3d.refreshSelection.bind(window.__rack3d);
      window.__rack3d.refreshSelection = (...args) => {
        const result = original(...args);
        // 保留选中 / 开门 / LOD 逻辑，只让轮廓通道没有对象可画。
        window.__rack3d.outlineSelectedObjects.length = 0;
        return result;
      };
    });
  }

  if (scenario === "gtao-off") {
    await page.evaluate(async () => {
      const { get3DViewStore } = await import("/src/lib/three/view.svelte.ts");
      get3DViewStore().setGtao(false);
    });
  }

  if (scenario === "no-focus") {
    await page.evaluate(async () => {
      const { get3DViewStore } = await import("/src/lib/three/view.svelte.ts");
      get3DViewStore().setAutoFocus(false);
    });
  }

  // 找到当前横轨上最右侧的空开，保证 moveContainerChildHorizontally 一定成功。
  const target = await page.evaluate(async () => {
    const { getLayoutStore } = await import("/src/lib/stores/layout.svelte.ts");
    const store = getLayoutStore();
    const railX = (d) => d?.custom_fields?.railXStartMM ?? -1;
    const breaker = store.racks[0].devices
      .filter((d) => d.device_type === "hd-breaker" && d.container_id)
      .sort((a, b) => railX(b) - railX(a))[0];
    return breaker ? { id: breaker.id, x: railX(breaker) } : null;
  });
  if (!target) {
    results[scenario] = { error: "找不到横轨空开", errors };
    await context.close();
    continue;
  }

  if (scenario === "prefocus") {
    await page.evaluate((id) => {
      window.__rack3d.focusDevice(id);
    }, target.id);
    await page.waitForTimeout(1200);
    await page.evaluate(() => window.__rack3d.resetView());
    await page.waitForTimeout(1200);
  }

  if (scenario === "compile-after-rebuild") {
    await page.evaluate(() => {
      const inst = window.__rack3d;
      window.__diag.compiles = [];
      const original = inst.setRacks.bind(inst);
      inst.setRacks = (...args) => {
        const result = original(...args);
        void (async () => {
          const start = performance.now();
          const wasReady = inst.rendererReady;
          inst.rendererReady = false;
          const roots = inst.racks.map((r) => r.lodContent);
          const saved = roots.map((r) => r?.visible ?? false);
          roots.forEach((r) => { if (r) r.visible = true; });
          try {
            await inst.renderer.compileAsync(inst.scene, inst.camera);
          } finally {
            roots.forEach((r, i) => { if (r) r.visible = saved[i]; });
            inst.updateRackLod();
            inst.rendererReady = wasReady;
            inst.markDirty();
            window.__diag.compiles.push(+(performance.now() - start).toFixed(1));
          }
        })();
        return result;
      };
    });
  }

  if (scenario === "compile-warm") {
    await page.evaluate(async () => {
      const inst = window.__rack3d;
      const roots = inst.racks.map((r) => r.lodContent);
      const saved = roots.map((r) => r?.visible ?? false);
      roots.forEach((r) => { if (r) r.visible = true; });
      try {
        await inst.renderer.compileAsync(inst.scene, inst.camera);
      } finally {
        roots.forEach((r, i) => { if (r) r.visible = saved[i]; });
        inst.updateRackLod();
        inst.markDirty();
      }
    });
    await page.waitForTimeout(500);
  }

  if (scenario === "outline-warm") {
    await page.evaluate(async (id) => {
      const { getLayoutStore } = await import("/src/lib/stores/layout.svelte.ts");
      const { getSelectionStore } = await import("/src/lib/stores/selection.svelte.ts");
      getSelectionStore().selectDevice(getLayoutStore().racks[0].id, id);
    }, target.id);
    await page.waitForTimeout(1500);
    await page.evaluate(async () => {
      const { getSelectionStore } = await import("/src/lib/stores/selection.svelte.ts");
      getSelectionStore().clearSelection();
      window.__rack3d.resetView();
    });
    await page.waitForTimeout(1200);
  }

  if (scenario === "settled") {
    await page.evaluate(async (id) => {
      const { getLayoutStore } = await import("/src/lib/stores/layout.svelte.ts");
      const { getSelectionStore } = await import("/src/lib/stores/selection.svelte.ts");
      getSelectionStore().selectDevice(getLayoutStore().racks[0].id, id);
    }, target.id);
    await page.waitForTimeout(1500);
  }

  await page.evaluate(() => {
    window.__diag.mark = performance.now();
    window.__diag.events.length = 0;
    window.__diag.renders.length = 0;
  });

  const action = await page.evaluate(async ({ id, scenarioName }) => {
    const { getLayoutStore } = await import("/src/lib/stores/layout.svelte.ts");
    const { getSelectionStore } = await import("/src/lib/stores/selection.svelte.ts");
    const store = getLayoutStore();
    const railX = (d) => d?.custom_fields?.railXStartMM ?? -1;
    if (scenarioName !== "settled") {
      getSelectionStore().selectDevice(store.racks[0].id, id);
    }
    const before = railX(store.racks[0].devices.find((d) => d.id === id));
    const moved = store.moveContainerChildHorizontally(store.racks[0].id, id, 1);
    const after = railX(store.racks[0].devices.find((d) => d.id === id));
    return { before, after, moved };
  }, { id: target.id, scenarioName: scenario });

  await page.waitForTimeout(1600);
  const end = await page.evaluate(() => {
    const p = window.__rack3d.debugProbe();
  const events = window.__diag.events;
  const renders = events.filter((e) => e.name === "renderFrame");
  const inst = window.__rack3d;
  const rect = inst.canvas.getBoundingClientRect();
  const pickSamples = [];
  for (let i = 0; i < 30; i += 1) {
    inst.pointer.x = ((i % 5) + 0.5) / 5 * 2 - 1;
    inst.pointer.y = ((Math.floor(i / 5) % 6) + 0.5) / 6 * 2 - 1;
    inst.raycaster.setFromCamera(inst.pointer, inst.camera);
    const start = performance.now();
    inst.hitTestRacks();
    pickSamples.push(+(performance.now() - start).toFixed(3));
  }
  pickSamples.sort((a, b) => a - b);
    return {
      distance: window.__rack3d.cameraStatus().distance,
      mode: window.__rack3d.cameraStatus().mode,
      lastSetRacksFastPath: p.lastSetRacksFastPath,
      railFastPathCount: p.railFastPathCount,
      frameCount: p.renderCount,
      renderDirty: p.renderDirty,
      compiles: window.__diag.compiles ?? [],
      pickMedianMs: pickSamples[Math.floor(pickSamples.length / 2)],
      pickMaxMs: pickSamples[pickSamples.length - 1],
      maxRenderMs: Math.max(0, ...renders.map((e) => e.ms)),
      slowRenders: renders.filter((e) => e.ms > 50),
      slowEvents: events.filter((e) => e.ms > 20),
      events: events.slice(0, 80),
      renderCount: renders.length,
    };
  });

  results[scenario] = { target, action, ...end, errors };
  await context.close();
}

console.log(JSON.stringify(results, null, 2));
await browser.close();
