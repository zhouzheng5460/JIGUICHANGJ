/** 第 25 轮验证：DPR 上限、按需渲染调用数稳定、GTAO 自适应、轮廓收敛。 */
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
import YAML from "yaml";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const BASE_URL = process.env.RACK3D_URL ?? "http://localhost:5173/";
// 第 27 轮起 GTAO 自适应降档默认关闭；本脚本按旧口径显式打开 A/B。
const ADAPTIVE_URL = BASE_URL.includes("?")
  ? `${BASE_URL}&gtaoAdaptive=1`
  : `${BASE_URL}?gtaoAdaptive=1`;
const base = YAML.parse(
  readFileSync("C:/Users/Administrator/Desktop/layout.rackula.yaml", "utf8"),
);
const rack = JSON.parse(JSON.stringify(base.racks[0]));
rack.id = "rack-0";
rack.name = "机柜";
const layout = {
  ...base,
  metadata: { ...base.metadata, id: "verify-round25", name: "第25轮验证" },
  racks: [rack],
};
const workspace = {
  schemaVersion: 2,
  activeId: "verify-round25",
  openTabs: ["verify-round25"],
  library: {
    "verify-round25": {
      name: "第25轮验证",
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
  viewport: { width: 1200, height: 800 },
  deviceScaleFactor: 2,
});
page.setDefaultTimeout(15000);
const errors = [];
page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
page.on("console", (m) => {
  if (m.type() === "error") errors.push(`console: ${m.text()}`);
});
await page.addInitScript(
  ({ ws, body }) => {
    localStorage.setItem("Rackula:workspace", JSON.stringify(ws));
    localStorage.setItem(
      "Rackula:layout:verify-round25",
      JSON.stringify({ layout: body }),
    );
  },
  { ws: workspace, body: layout },
);
await page.goto(ADAPTIVE_URL, { waitUntil: "domcontentloaded", timeout: 30000 });
await page.waitForTimeout(2200);
const toggle = page.locator('button:has-text("3D"), [aria-label*="3D"]');
if (await toggle.count()) await toggle.first().click();
await page.waitForFunction(
  () => window.__rack3d?.debugProbe?.().rendererReady === true,
  null,
  { timeout: 30000 },
);
// 预热 / 首屏 LOD 切换会让最初几帧的 mainCalls 为 0 或中间态；
// 等场景稳定出帧后再采样，避免把编译期当成调用数抖动。
await page.waitForFunction(
  // 按需渲染下静止态不再持续出帧，只要求首帧已经画出来即可；
  // 后续采样会显式 setRenderMode() 触发重绘。
  () => (window.__rack3d?.debugProbe?.().renderCount ?? 0) > 0,
  null,
  { timeout: 30000 },
);
await page.waitForTimeout(600);

const initial = await page.evaluate(() => {
  const p = window.__rack3d.debugProbe();
  return { dprCap: p.dprCap, pixelRatio: p.stats.pixelRatio };
});

const drawCalls = await page.evaluate(async () => {
  const c = window.__rack3d;
  const values = [];
  for (let i = 0; i < 8; i += 1) {
    await new Promise((resolve) => {
      const start = c.frameCount;
      c.setRenderMode("solid");
      const tick = () => {
        if (c.frameCount > start) resolve();
        else requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    // 前两帧仍可能落在预热 / 标脏边界，只比较稳定后的值。
    if (i >= 2) values.push(c.debugProbe().stats.mainCalls);
  }
  return { values, stable: new Set(values).size === 1 };
});

await page.evaluate(() => {
  window.__rack3d.openRackDoors("rack-0", "front");
  window.__rack3d.setRenderMode("solid");
});
await page.waitForFunction(
  () => window.__rack3d.debugProbe().post.gtaoQuality === "interactive",
  null,
  { timeout: 3000 },
);
const interactive = await page.evaluate(() => {
  const p = window.__rack3d.debugProbe();
  return { quality: p.post.gtaoQuality, samples: p.post.gtaoSamples };
});
await page.waitForTimeout(4200);
const restored = await page.evaluate(() => {
  const p = window.__rack3d.debugProbe();
  return { quality: p.post.gtaoQuality, samples: p.post.gtaoSamples };
});

await page.evaluate(() => window.__rack3d.setSelectedRack("rack-0"));
await page.waitForTimeout(300);
const outline = await page.evaluate(() => {
  const p = window.__rack3d.debugProbe();
  return { selected: p.selectedRack, outlined: p.post.outlineSelected };
});

const result = {
  initial,
  dprOk: initial.dprCap === 1.25 && initial.pixelRatio <= 1.25,
  drawCalls,
  interactive,
  restored,
  // 第 27 轮：默认常驻高性能（high samples 24→32）；本脚本显式 ?gtaoAdaptive=1
  // 仍验证降级链路，只有恢复档的 samples 口径变化。
  adaptiveOk:
    interactive.quality === "interactive" &&
    interactive.samples === 8 &&
    restored.quality === "high" &&
    restored.samples === 32,
  outline,
  outlineOk: outline.selected === "rack-0" && outline.outlined > 0,
  errors,
};
const checks = {
  dprOk: result.dprOk,
  drawCallsStable: drawCalls.stable,
  adaptiveOk: result.adaptiveOk,
  outlineOk: result.outlineOk,
  noConsoleErrors: errors.length === 0,
};
result.checks = checks;
console.log(JSON.stringify(result, null, 2));
await browser.close();
if (Object.values(checks).some((v) => !v)) process.exitCode = 1;
