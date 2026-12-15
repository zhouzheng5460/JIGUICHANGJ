/**
 * 多柜扩展性压测：1/4/8 柜（每柜 80 设备），验证 P0 合并后 draw call 与重绘耗时
 * 随柜数增长的斜率，评估几十柜场景的可行性。
 */
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
import YAML from "yaml";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const URL = process.env.RACK3D_URL ?? "http://localhost:5200/";
const base = YAML.parse(readFileSync("C:/Users/Administrator/Desktop/layout.rackula.yaml", "utf8"));

function makeLayout(n, id) {
  const racks = [];
  for (let i = 0; i < n; i += 1) {
    const r = JSON.parse(JSON.stringify(base.racks[0]));
    r.id = `rack-${i}`;
    r.name = `机柜 ${i + 1}`;
    r.position = i;
    r.devices = r.devices.map((d, j) => ({ ...d, id: `${d.id}-r${i}d${j}` }));
    racks.push(r);
  }
  return { ...base, metadata: { ...base.metadata, id }, racks };
}

const browser = await chromium.launch({ executablePath: EDGE, headless: true, args: ["--no-sandbox", "--disable-gpu-sandbox"] });

async function measure(n) {
  const id = `scale-${n}`;
  const layout = makeLayout(n, id);
  const ws = { schemaVersion: 2, activeId: id, openTabs: [id], library: { [id]: { name: id, updatedAt: new Date().toISOString(), changesSinceExport: 0, hasEverExported: false, lastExportedAt: null, writeFailed: false, storageMode: "browser" } } };
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 2 });
  page.setDefaultTimeout(10000);
  await page.addInitScript(({ ws, body, lid }) => {
    localStorage.setItem("Rackula:workspace", JSON.stringify(ws));
    localStorage.setItem(`Rackula:layout:${lid}`, JSON.stringify({ layout: body }));
  }, { ws, body: layout, lid: id });
  await page.goto(URL, { waitUntil: "domcontentloaded", timeout: 30000 });
  await page.waitForTimeout(4000);
  const toggle = page.locator('button:has-text("3D"), [aria-label*="3D"]');
  if (await toggle.count()) { await toggle.first().click(); await page.waitForTimeout(4500); }

  const stats = await page.evaluate(() => window.__rack3d?.debugProbe(800, 500)?.stats ?? null);
  const timing = await page.evaluate(async () => {
    const c = window.__rack3d;
    const times = [];
    for (let i = 0; i < 6; i += 1) {
      await new Promise((resolve) => {
        const start = c.frameCount;
        c.setRenderMode(i % 2 ? "solid" : "wireframe");
        const t0 = performance.now();
        const tick = () => {
          if (c.frameCount > start) { times.push(+(performance.now() - t0).toFixed(2)); return resolve(); }
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
    }
    const s = times.slice(2);
    return { avgMs: +(s.reduce((a, b) => a + b, 0) / s.length).toFixed(2), maxMs: Math.max(...s) };
  });
  await page.close();
  return { racks: n, devices: n * 80, mainCalls: stats?.mainCalls, meshes: stats?.meshes, materials: stats?.materials, ...timing };
}

const out = [];
for (const n of [1, 4, 8]) out.push(await measure(n));
console.log(JSON.stringify(out, null, 2));
await browser.close();
