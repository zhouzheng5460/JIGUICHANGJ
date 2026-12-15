/** 最小复现：不注入任何渲染干预，仅对比正交/透视首屏画布像素与 WebGPU 警告。 */
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
import YAML from "yaml";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const BASE_URL =
  (process.env.RACK3D_URL ?? "http://localhost:5183/") +
  (process.env.RACK3D_QUERY ?? "");
const LAYOUT_ID = "diag-ortho-clean";
const base = YAML.parse(
  readFileSync("C:/Users/Administrator/Desktop/layout.rackula.yaml", "utf8"),
);
const source = JSON.parse(JSON.stringify(base.racks[0]));
const racks = [0, 1, 2].map((i) => ({
  ...JSON.parse(JSON.stringify(source)),
  id: `rack-${i}`,
  name: i === 0 ? "机柜" : `机柜（副本${i}）`,
  position: i,
}));
const layout = {
  ...base,
  metadata: { ...base.metadata, id: LAYOUT_ID, name: "正交干净诊断" },
  racks,
};
const workspace = {
  schemaVersion: 2,
  activeId: LAYOUT_ID,
  openTabs: [LAYOUT_ID],
  library: {
    [LAYOUT_ID]: {
      name: "正交干净诊断",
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
const warnings = [];
page.on("console", (m) => {
  if (m.type() === "error" || m.type() === "warning") warnings.push(m.text());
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
await page.waitForTimeout(2500);

const sample = () =>
  page.evaluate(() => {
    const inst = window.__rack3d;
    const probe = document.createElement("canvas");
    probe.width = inst.canvas.width;
    probe.height = inst.canvas.height;
    probe.getContext("2d").drawImage(inst.canvas, 0, 0);
    const ctx = probe.getContext("2d");
    const px = (x, y) => Array.from(ctx.getImageData(x, y, 1, 1).data);
    return {
      mode: inst.cameraStatus().mode,
      centre: px(Math.floor(inst.canvas.width / 2), Math.floor(inst.canvas.height / 2)),
      quarter: px(Math.floor(inst.canvas.width / 4), Math.floor(inst.canvas.height / 3)),
      renderCount: inst.renderCount,
      rendererReady: inst.debugProbe().rendererReady === true,
    };
  });

const ortho = await sample();
await page.screenshot({ path: "_diag_clean_ortho.png" });
const warningsAfterOrtho = warnings.length;

await page.evaluate(() => window.__rack3d.setCameraMode("perspective"));
await page.waitForTimeout(1800);
const perspective = await sample();
await page.screenshot({ path: "_diag_clean_perspective.png" });

const mrtWarnings = warnings.filter((text) =>
  text.includes("Color target has no corresponding fragment stage output"),
);
const assertions = {
  rendererReady: ortho.rendererReady === true && perspective.rendererReady === true,
  // 按需渲染首屏只画一次；切相机模式后再画一次即可证明两模式都出帧。
  bothModesRender:
    ortho.renderCount >= 2 && perspective.renderCount > ortho.renderCount,
  noMrtPipelineWarnings: mrtWarnings.length === 0,
};
const ok = Object.values(assertions).every(Boolean);
console.log(
  JSON.stringify(
    {
      ok,
      assertions,
      ortho,
      perspective,
      warningsAfterOrtho,
      warningsTotal: warnings.length,
      warningSample: [...new Set(warnings.map((w) => w.split("\n")[0]))].slice(0, 12),
    },
    null,
    2,
  ),
);
await browser.close();
if (!ok) process.exitCode = 1;
