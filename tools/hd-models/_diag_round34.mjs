/** 第 34 轮回归：2D 改色不重建、FPS 抖动来源、副本短命名、空开底座角度、板卡整卡渐隐。 */
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
import YAML from "yaml";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const BASE_URL = process.env.RACK3D_URL ?? "http://localhost:5183/";
const LAYOUT_ID = "diag-round34";
const base = YAML.parse(
  readFileSync("C:/Users/Administrator/Desktop/layout.rackula.yaml", "utf8"),
);
const rack = JSON.parse(JSON.stringify(base.racks[0]));
rack.id = "rack-0";
rack.name = "机柜";
const layout = {
  ...base,
  metadata: { ...base.metadata, id: LAYOUT_ID, name: "第34轮诊断" },
  racks: [rack],
};
const workspace = {
  schemaVersion: 2,
  activeId: LAYOUT_ID,
  openTabs: [LAYOUT_ID],
  library: {
    [LAYOUT_ID]: {
      name: "第34轮诊断",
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
const errors = [];

async function openPage(query = "") {
  const page = await browser.newPage({
    viewport: { width: 1400, height: 900 },
    deviceScaleFactor: 1,
  });
  page.setDefaultTimeout(20000);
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
  await page.goto(BASE_URL + query, { waitUntil: "domcontentloaded", timeout: 30000 });
  await page.waitForTimeout(1800);
  const toggle = page.locator('button:has-text("3D"), [aria-label*="3D"]');
  if (await toggle.count()) await toggle.first().click();
  await page.waitForFunction(
    () => window.__rack3d?.debugProbe?.().rendererReady === true,
    null,
    { timeout: 30000 },
  );
  await page.waitForTimeout(2200);
  return page;
}

async function sampleFps(page, durationMs = 2600) {
  return page.evaluate(async (duration) => {
    const c = window.__rack3d;
    const samples = [];
    const t0 = performance.now();
    while (performance.now() - t0 < duration) {
      const s = c.cameraStatus();
      samples.push({
        fps: s.fps,
        redrawFps: s.redrawFps,
        renderMs: s.renderMs,
        renderMsAvg: s.renderMsAvg,
        renderMsMax: s.renderMsMax,
        drawCalls: s.drawCalls,
      });
      await new Promise((resolve) => setTimeout(resolve, 220));
    }
    const avg = (key) =>
      +(samples.reduce((sum, s) => sum + s[key], 0) / samples.length).toFixed(2);
    return {
      count: samples.length,
      fpsAvg: avg("fps"),
      fpsMin: Math.min(...samples.map((s) => s.fps)),
      redrawAvg: avg("redrawFps"),
      renderMsAvg: avg("renderMsAvg"),
      renderMsMax: Math.max(...samples.map((s) => s.renderMsMax)),
      drawCalls: samples.at(-1)?.drawCalls ?? 0,
    };
  }, durationMs);
}

const page = await openPage();
const fpsDefault = await sampleFps(page);

// 1) 2D 改色：不得触发 setRacks 全量重建，3D 仍可持续出帧。
const colour = await page.evaluate(async () => {
  const { getLayoutStore } = await import("/src/lib/stores/layout.svelte.ts");
  const store = getLayoutStore();
  const r = store.racks[0];
  const index = r.devices.findIndex((d) => d.device_type === "hd-breaker");
  if (index < 0) return null;
  const before = window.__rack3d.debugProbe();
  store.updateDeviceColour(r.id, index, "#ff3366");
  await new Promise((resolve) => setTimeout(resolve, 500));
  const after = window.__rack3d.debugProbe();
  return {
    index,
    beforeRebuilds: before.setRacksCount,
    afterRebuilds: after.setRacksCount,
    beforeFrames: before.renderCount,
    afterFrames: after.renderCount,
    colour: r.devices[index].colour_override,
    bodyColour: after.racks[0]?.sceneDevices?.[0]?.colour ?? null,
  };
});

// 2) 副本短命名：直接断言 i18n 纯函数。
const naming = await page.evaluate(async () => {
  const mod = await import("/src/lib/i18n/default-names.ts");
  return {
    first: mod.withCopySuffix("空开"),
    next: mod.withCopySuffix("空开1"),
    layoutSuffix: mod.copySuffix(3),
    rack: mod.withCopySuffix("机柜"),
  };
});

// 3) 空开底座固定：切换开关时 pivot 转动，圆柱底座 rotation.x 不变。
const breaker = await page.evaluate(async () => {
  const { getLayoutStore } = await import("/src/lib/stores/layout.svelte.ts");
  const { getSelectionStore } = await import("/src/lib/stores/selection.svelte.ts");
  const store = getLayoutStore();
  const r = store.racks[0];
  const device = r.devices.find((d) => d.device_type === "hd-breaker");
  if (!device) return null;
  getSelectionStore().selectDevice(r.id, device.id);
  const before = window.__rack3d.debugProbe().racks[0].sim[device.id];
  const old = device.custom_fields?.simState ?? { on: true };
  store.setDeviceSimState(r.id, device.id, { ...old, on: old.on === false });
  await new Promise((resolve) => setTimeout(resolve, 450));
  const during = window.__rack3d.debugProbe().racks[0].sim[device.id];
  return { id: device.id, before, during };
});

// 4) 板卡整卡渐隐：共享 detail 逐实例 alpha 必须跟着材质 opacity 一起下降。
const cardFade = await page.evaluate(async () => {
  const { getLayoutStore } = await import("/src/lib/stores/layout.svelte.ts");
  const store = getLayoutStore();
  const r = store.racks[0];
  const device = r.devices.find((d) => d.device_type.startsWith("hd-card-"));
  if (!device) return null;
  const old = device.custom_fields?.simState ?? {};
  const before = window.__rack3d.debugProbe().racks[0];
  store.setDeviceSimState(r.id, device.id, { ...old, removed: true });
  await new Promise((resolve) => setTimeout(resolve, 1250));
  const probe = window.__rack3d.debugProbe().racks[0];
  const mid = {
    alphaMin: probe.sim[device.id]?.sharedAlpha?.min ?? null,
    alphaCount: probe.sim[device.id]?.sharedAlpha?.count ?? 0,
    opacity: probe.sim[device.id]?.opacity ?? null,
    opacityTransparent: probe.sim[device.id]?.opacityTransparent ?? null,
    progress: probe.sim[device.id]?.progress ?? null,
  };
  await new Promise((resolve) => setTimeout(resolve, 1100));
  const end = window.__rack3d.debugProbe().racks[0];
  return {
    id: device.id,
    beforeAlphaMin: before.sim[device.id]?.sharedAlpha?.min ?? null,
    mid,
    endAlphaMin: end.sim[device.id]?.sharedAlpha?.min ?? null,
    endOpacity: end.sim[device.id]?.opacity ?? null,
    endVisible: end.sim[device.id]?.cardVisible ?? null,
  };
});
await page.close();

// 5) FPS A/B：关掉灯闪烁后静止态是否稳定，用来定位 rAF 掉帧来源。
const noBlinkPage = await openPage("?noBlink=1");
const fpsNoBlink = await sampleFps(noBlinkPage);
await noBlinkPage.close();
await browser.close();

const assertions = {
  // 2D 改色不进 layoutSignature：不重建，也不必额外重绘静止帧。
  colourNoRebuild:
    colour !== null &&
    colour.beforeRebuilds === colour.afterRebuilds &&
    colour.afterFrames >= colour.beforeFrames,
  shortCopyNames:
    naming.first === "空开1" &&
    naming.next === "空开2" &&
    naming.layoutSuffix === "3" &&
    naming.rack === "机柜1",
  breakerBaseFixed:
    breaker !== null &&
    Math.abs(breaker.before.baseRotationX - Math.PI / 2) < 0.01 &&
    Math.abs(breaker.during.baseRotationX - Math.PI / 2) < 0.01 &&
    Math.abs(breaker.during.rotationX - breaker.before.rotationX) > 0.05,
  cardModelFades:
    cardFade !== null &&
    cardFade.beforeAlphaMin > 0.95 &&
    cardFade.mid.alphaCount > 0 &&
    cardFade.mid.alphaMin < 0.95 &&
    cardFade.mid.alphaMin > 0 &&
    cardFade.mid.opacityTransparent === true &&
    cardFade.endAlphaMin <= 0.01 &&
    cardFade.endOpacity <= 0.02,
  noErrors: errors.length === 0,
};

const result = {
  assertions,
  ok: Object.values(assertions).every(Boolean),
  fpsDefault,
  fpsNoBlink,
  colour,
  naming,
  breaker,
  cardFade,
  errors,
};
console.log(JSON.stringify(result, null, 2));
process.exitCode = result.ok ? 0 : 1;
