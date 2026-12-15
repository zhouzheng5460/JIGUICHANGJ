/** 临时诊断：渲染画面是否停止（按需渲染 / 相机拖动 / 后处理状态切换）。 */
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
import YAML from "yaml";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const BASE_URL = process.env.RACK3D_URL ?? "http://localhost:5173/";
const base = YAML.parse(
  readFileSync("C:/Users/Administrator/Desktop/layout.rackula.yaml", "utf8"),
);
const rack = JSON.parse(JSON.stringify(base.racks[0]));
rack.id = "rack-0";
rack.name = "机柜";
const layout = {
  ...base,
  metadata: { ...base.metadata, id: "freeze-probe", name: "渲染停止诊断" },
  racks: [rack],
};
const workspace = {
  schemaVersion: 2,
  activeId: "freeze-probe",
  openTabs: ["freeze-probe"],
  library: {
    "freeze-probe": {
      name: "渲染停止诊断",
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
      "Rackula:layout:freeze-probe",
      JSON.stringify({ layout: body }),
    );
  },
  { ws: workspace, body: layout },
);
await page.goto(BASE_URL, { waitUntil: "domcontentloaded", timeout: 30000 });
await page.waitForTimeout(2200);
const toggle = page.locator('button:has-text("3D"), [aria-label*="3D"]');
if (await toggle.count()) await toggle.first().click();
await page.waitForFunction(
  () => window.__rack3d?.debugProbe?.().rendererReady === true,
  null,
  { timeout: 30000 },
);
await page.evaluate(() => {
  window.__rack3d.openRackDoors("rack-0", "front");
  window.__rack3d.setSelectedRack(null);
});
await page.waitForTimeout(800);

const modeToggle = await page.evaluate(async () => {
  const c = window.__rack3d;
  const results = [];
  for (let i = 0; i < 6; i += 1) {
    const before = c.frameCount;
    c.setRenderMode(i % 2 ? "wireframe" : "solid");
    await new Promise((resolve) => {
      const t0 = performance.now();
      const tick = () => {
        if (c.frameCount > before || performance.now() - t0 > 3000) resolve();
        else requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    results.push({
      mode: i % 2 ? "wireframe" : "solid",
      delta: c.frameCount - before,
    });
  }
  return results;
});

const canvas = page.locator("canvas").first();
const box = await canvas.boundingBox();
const beforeDrag = await page.evaluate(() => ({
  frames: window.__rack3d.frameCount,
  cameraPos: window.__rack3d.debugProbe().cameraPos,
}));
if (box) {
  await page.mouse.move(box.x + box.width * 0.62, box.y + box.height * 0.42);
  await page.mouse.down();
  for (let i = 1; i <= 12; i += 1) {
    await page.mouse.move(
      box.x + box.width * 0.62 + i * 9,
      box.y + box.height * 0.42 + i * 2,
    );
    await page.waitForTimeout(18);
  }
  await page.mouse.up();
}
await page.waitForTimeout(500);
const afterDrag = await page.evaluate(() => ({
  frames: window.__rack3d.frameCount,
  cameraPos: window.__rack3d.debugProbe().cameraPos,
}));

const qualitySamples = [];
let elapsed = 0;
for (const target of [0, 300, 600, 1200, 2000]) {
  if (target > elapsed) {
    await page.waitForTimeout(target - elapsed);
    elapsed = target;
  }
  const sample = await page.evaluate(() => {
    const p = window.__rack3d.debugProbe();
    return {
      quality: p.post.gtaoQuality,
      samples: p.post.gtaoSamples,
      calls: p.stats.mainCalls,
      frames: window.__rack3d.frameCount,
    };
  });
  qualitySamples.push({ at: target, ...sample });
}

const idleStart = await page.evaluate(() => window.__rack3d.frameCount);
await page.waitForTimeout(1500);
const idleEnd = await page.evaluate(() => window.__rack3d.frameCount);

const probe = await page.evaluate(() => window.__rack3d.debugProbe());
console.log(
  JSON.stringify(
    {
      modeToggle,
      drag: {
        delta: afterDrag.frames - beforeDrag.frames,
        cameraMoved:
          JSON.stringify(beforeDrag.cameraPos) !==
          JSON.stringify(afterDrag.cameraPos),
        before: beforeDrag.cameraPos,
        after: afterDrag.cameraPos,
      },
      idleDelta: idleEnd - idleStart,
      qualitySamples,
      rendererReady: probe.rendererReady,
      backend: probe.backend,
      gtao: probe.post,
      stats: probe.stats,
      errors,
    },
    null,
    2,
  ),
);
await browser.close();
