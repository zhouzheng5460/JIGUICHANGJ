/** 临时性能诊断（第24轮问题定位）：GTAO / Outline / DPR / 后端 A/B。 */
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
  metadata: { ...base.metadata, id: "perf-probe-24", name: "性能诊断" },
  racks: [rack],
};
const workspace = {
  schemaVersion: 2,
  activeId: "perf-probe-24",
  openTabs: ["perf-probe-24"],
  library: {
    "perf-probe-24": {
      name: "性能诊断",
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

async function run(label, { dpr, forceWebGL }) {
  const page = await browser.newPage({
    viewport: { width: 1200, height: 800 },
    deviceScaleFactor: dpr,
  });
  page.setDefaultTimeout(15000);
  await page.addInitScript(
    ({ ws, body }) => {
      localStorage.setItem("Rackula:workspace", JSON.stringify(ws));
      localStorage.setItem(
        "Rackula:layout:perf-probe-24",
        JSON.stringify({ layout: body }),
      );
    },
    { ws: workspace, body: layout },
  );
  await page.goto(
    forceWebGL ? `${BASE_URL}?forceWebGL=1` : BASE_URL,
    { waitUntil: "domcontentloaded", timeout: 30000 },
  );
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
  await page.waitForTimeout(900);

  const sample = (gtaoOn) =>
    page.evaluate(async (on) => {
      const c = window.__rack3d;
      c.setGtaoEnabled(on);
      await new Promise((r) => setTimeout(r, 150));
      const times = [];
      for (let i = 0; i < 6; i += 1) {
        await new Promise((resolve) => {
          const start = c.frameCount;
          c.setRenderMode(i % 2 ? "solid" : "wireframe");
          const t0 = performance.now();
          const tick = () => {
            if (c.frameCount > start) {
              times.push(+(performance.now() - t0).toFixed(2));
              resolve();
            } else requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        });
      }
      const stable = times.slice(2);
      const p = c.debugProbe(10, 10);
      return {
        avgMs: +(stable.reduce((a, b) => a + b, 0) / stable.length).toFixed(2),
        maxMs: Math.max(...stable),
        mainCalls: p.stats?.mainCalls,
        totalCalls: p.stats?.calls,
        backend: p.backend,
      };
    }, gtaoOn);

  const noSelectionOn = await sample(true);
  const noSelectionOff = await sample(false);
  await page.evaluate(() => window.__rack3d.setSelectedRack("rack-0"));
  await page.waitForTimeout(400);
  const selectedOn = await sample(true);
  const selectedOff = await sample(false);

  await page.close();
  return { label, dpr, noSelectionOn, noSelectionOff, selectedOn, selectedOff };
}

const results = [
  await run("webgpu-dpr2", { dpr: 2, forceWebGL: false }),
  await run("webgpu-dpr1", { dpr: 1, forceWebGL: false }),
  await run("webgl2-dpr2", { dpr: 2, forceWebGL: true }),
];
console.log(JSON.stringify(results, null, 2));
await browser.close();
