/** 第 25 轮性能验收：DPR 上限 + GTAO 自适应 + 每帧 draw calls。 */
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
  metadata: { ...base.metadata, id: "perf-round25", name: "性能验收" },
  racks: [rack],
};
const workspace = {
  schemaVersion: 2,
  activeId: "perf-round25",
  openTabs: ["perf-round25"],
  library: {
    "perf-round25": {
      name: "性能验收",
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

async function run(dprCap) {
  const page = await browser.newPage({
    viewport: { width: 1200, height: 800 },
    deviceScaleFactor: 2,
  });
  page.setDefaultTimeout(15000);
  await page.addInitScript(
    ({ ws, body }) => {
      localStorage.setItem("Rackula:workspace", JSON.stringify(ws));
      localStorage.setItem(
        "Rackula:layout:perf-round25",
        JSON.stringify({ layout: body }),
      );
    },
    { ws: workspace, body: layout },
  );
  await page.goto(`${BASE_URL}?dpr=${dprCap}`, {
    waitUntil: "domcontentloaded",
    timeout: 30000,
  });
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
    window.__rack3d.setRenderMode("solid");
    window.__rack3d.setSelectedRack(null);
  });
  await page.waitForTimeout(1400);

  const sample = (gtaoOn) =>
    page.evaluate(async (on) => {
      const c = window.__rack3d;
      c.setGtaoEnabled(on);
      await new Promise((r) => setTimeout(r, 180));
      const times = [];
      const calls = new Set();
      for (let i = 0; i < 8; i += 1) {
        await new Promise((resolve) => {
          const start = c.frameCount;
          c.setRenderMode("solid");
          const t0 = performance.now();
          const tick = () => {
            if (c.frameCount > start) {
              times.push(+(performance.now() - t0).toFixed(2));
              calls.add(c.debugProbe().stats.mainCalls);
              resolve();
            } else requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        });
      }
      const stable = times.slice(2).sort((a, b) => a - b);
      const p = c.debugProbe(10, 10);
      return {
        avgMs: +(stable.reduce((a, b) => a + b, 0) / stable.length).toFixed(2),
        p95Ms: stable[Math.floor(stable.length * 0.95)] ?? stable.at(-1),
        maxMs: stable.at(-1),
        mainCalls: p.stats.mainCalls,
        passCalls: p.stats.passCalls,
        cumulativeCalls: p.stats.calls,
        stableCallCount: calls.size,
        backend: p.backend,
        dprCap: p.dprCap,
        gtaoQuality: p.post.gtaoQuality,
      };
    }, gtaoOn);

  const gtaoOn = await sample(true);
  const gtaoOff = await sample(false);
  await page.close();
  return { label: `dpr-${dprCap}`, gtaoOn, gtaoOff };
}

const results = [await run("1.25"), await run("2")];
console.log(JSON.stringify(results, null, 2));
await browser.close();
