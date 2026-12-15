/** 诊断：HD 板卡指示灯是否仍按 blinkHz 闪烁并驱动重绘。 */
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
import YAML from "yaml";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const BASE_URL =
  (process.env.RACK3D_URL ?? "http://localhost:5183/") +
  (process.env.RACK3D_QUERY ?? "");
const LAYOUT_ID = "diag-light-blink";
const base = YAML.parse(
  readFileSync("C:/Users/Administrator/Desktop/layout.rackula.yaml", "utf8"),
);
const rack = JSON.parse(JSON.stringify(base.racks[0]));
rack.id = "rack-0";
rack.name = "机柜";
const layout = {
  ...base,
  metadata: { ...base.metadata, id: LAYOUT_ID, name: "灯闪烁诊断" },
  racks: [rack],
};
const workspace = {
  schemaVersion: 2,
  activeId: LAYOUT_ID,
  openTabs: [LAYOUT_ID],
  library: {
    [LAYOUT_ID]: {
      name: "灯闪烁诊断",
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
await page.waitForTimeout(1200);

const sample = () =>
  page.evaluate(() => {
    const inst = window.__rack3d;
    const probe = inst.debugProbe();
    const lights = [];
    for (const runtime of inst.racks ?? []) {
      for (const [key, light] of runtime.boardLights ?? []) {
        if (!light.blinkHz) continue;
        let rgb = null;
        if (light.kind === "instance" && light.mesh?.instanceColor) {
          const arr = light.mesh.instanceColor.array;
          rgb = [
            +arr[light.index * 3]?.toFixed(4),
            +arr[light.index * 3 + 1]?.toFixed(4),
            +arr[light.index * 3 + 2]?.toFixed(4),
          ];
        }
        lights.push({
          key,
          hz: light.blinkHz,
          blinkOn: light.blinkOn ?? null,
          rgb,
        });
      }
    }
    return {
      blinkEnabled: inst.blinkEnabled,
      renderCount: probe.renderCount,
      lights,
    };
  });

const first = await sample();
await page.waitForTimeout(420);
const second = await sample();
await page.waitForTimeout(420);
const third = await sample();

const blinkLights = first.lights.length;
const changingLights = first.lights.filter((light, index) => {
  const b = second.lights[index];
  const c = third.lights[index];
  if (!b || !c) return false;
  const s = JSON.stringify(light.rgb);
  return s !== JSON.stringify(b.rgb) || s !== JSON.stringify(c.rgb);
}).length;
const renderDelta = third.renderCount - first.renderCount;

const noBlink = (process.env.RACK3D_QUERY ?? "").includes("noBlink=1");
const assertions = {
  blinkEnabled: first.blinkEnabled === !noBlink,
  hasBlinkingLights: blinkLights > 0,
  coloursChange: noBlink ? changingLights === 0 : changingLights > 0,
  rendersDriven: noBlink ? renderDelta === 0 : renderDelta >= 2,
  noBrowserErrors: errors.length === 0,
};
const result = {
  ok: Object.values(assertions).every(Boolean),
  assertions,
  noBlink,
  blinkLights,
  changingLights,
  renderDelta,
  samples: [first, second, third].map((s) => ({
    renderCount: s.renderCount,
    lights: s.lights.slice(0, 6),
  })),
  errors,
};
console.log(JSON.stringify(result, null, 2));
await browser.close();
if (!result.ok) process.exitCode = 1;
