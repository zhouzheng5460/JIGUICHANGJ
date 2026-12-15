/**
 * 性能瓶颈分析：用 80 设备 HD 场景（单柜 / 双柜）测重绘帧耗时，
 * 并对 GTAO 开关做 A/B 对照，定位瓶颈来源。输出供优化建议使用。
 */
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
import YAML from "yaml";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const URL = process.env.RACK3D_URL ?? "http://localhost:5200/";
const yamlText = readFileSync(
  "C:/Users/Administrator/Desktop/layout.rackula.yaml", "utf8",
);
const base = YAML.parse(yamlText);

function makeLayout(rackCount, id) {
  const racks = [];
  for (let i = 0; i < rackCount; i += 1) {
    const r = JSON.parse(JSON.stringify(base.racks[0]));
    r.id = `rack-${i}`;
    r.name = i === 0 ? "机柜" : `机柜 ${i + 1}`;
    r.position = i;
    r.devices = r.devices.map((d, j) => ({ ...d, id: `${d.id}-r${i}d${j}` }));
    racks.push(r);
  }
  return {
    ...base,
    metadata: { ...base.metadata, id, name: `性能分析 ${rackCount} 柜` },
    racks,
  };
}

const browser = await chromium.launch({
  executablePath: EDGE, headless: true,
  args: ["--no-sandbox", "--disable-gpu-sandbox"],
});

async function measure(rackCount) {
  const id = `perf-${rackCount}`;
  const layout = makeLayout(rackCount, id);
  const workspace = {
    schemaVersion: 2, activeId: id, openTabs: [id],
    library: { [id]: { name: `perf-${rackCount}`, updatedAt: new Date().toISOString(), changesSinceExport: 0, hasEverExported: false, lastExportedAt: null, writeFailed: false, storageMode: "browser" } },
  };
  const page = await browser.newPage({
    viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 2,
  });
  page.setDefaultTimeout(8000);
  await page.addInitScript(({ ws, body, lid }) => {
    localStorage.setItem("Rackula:workspace", JSON.stringify(ws));
    localStorage.setItem(`Rackula:layout:${lid}`, JSON.stringify({ layout: body }));
  }, { ws: workspace, body: layout, lid: id });
  await page.goto(URL, { waitUntil: "domcontentloaded", timeout: 30000 });
  await page.waitForTimeout(3500);
  const toggle = page.locator('button:has-text("3D"), [aria-label*="3D"]');
  if (await toggle.count()) { await toggle.first().click(); await page.waitForTimeout(3500); }

  // 测「强制重绘一帧」的耗时：连续切换 renderMode 触发 markDirty，
  // 记录相邻两次 redraw 之间的间隔（用 renderCount 变化识别真实重绘帧）。
  const sampleRedraw = (gtaoOn) => page.evaluate(async (on) => {
    const c = window.__rack3d;
    if (!c) return null;
    c.setGtaoEnabled?.(on);
    const times = [];
    for (let i = 0; i < 8; i += 1) {
      await new Promise((resolve) => {
        const startCount = c.frameCount;
        // 触发一次重绘
        c.setRenderMode(i % 2 ? "solid" : "wireframe");
        const last = performance.now();
        const tick = () => {
          if (c.frameCount > startCount) {
            times.push(+(performance.now() - last).toFixed(2));
            return resolve();
          }
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
    }
    const stable = times.slice(2); // 丢弃预热
    return {
      avgMs: +(stable.reduce((a, b) => a + b, 0) / stable.length).toFixed(2),
      maxMs: Math.max(...stable),
      samples: stable.length,
    };
  }, gtaoOn);

  const stats = await page.evaluate(() => window.__rack3d?.debugProbe(800, 500)?.stats ?? null);
  const withGtao = await sampleRedraw(true);
  const withoutGtao = await sampleRedraw(false);

  await page.close();
  return { rackCount, stats, withGtao, withoutGtao };
}

const results = [];
for (const n of [1, 2]) {
  results.push(await measure(n));
}
console.log(JSON.stringify(results, null, 2));
await browser.close();
