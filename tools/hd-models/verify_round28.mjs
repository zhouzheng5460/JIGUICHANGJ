/** 第 28 轮验证：描边 4px、整体聚焦减半、文字提亮、渲染消耗分解。 */
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
import YAML from "yaml";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const BASE_URL = process.env.RACK3D_URL ?? "http://localhost:5173/";
const base = YAML.parse(
  readFileSync("C:/Users/Administrator/Desktop/layout.rackula.yaml", "utf8"),
);
const sourceRack = JSON.parse(JSON.stringify(base.racks[0]));
const racks = [0, 1, 2].map((i) => ({
  ...JSON.parse(JSON.stringify(sourceRack)),
  id: `rack-${i}`,
  name: i === 0 ? "机柜" : `机柜（副本${i}）`,
  position: i,
}));
const layout = {
  ...base,
  metadata: { ...base.metadata, id: "round28-verify", name: "第28轮验证" },
  racks,
  rack_groups: [
    { id: "group-0", name: "并柜组", rack_ids: ["rack-0", "rack-1", "rack-2"] },
  ],
};
const workspace = {
  schemaVersion: 2,
  activeId: "round28-verify",
  openTabs: ["round28-verify"],
  library: {
    "round28-verify": {
      name: "第28轮验证",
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
  viewport: { width: 1200, height: 900 },
  deviceScaleFactor: 1,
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
      "Rackula:layout:round28-verify",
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
await page.waitForFunction(
  () => (window.__rack3d?.debugProbe?.().racks?.length ?? 0) >= 3,
  null,
  { timeout: 30000 },
);

const snap = () =>
  page.evaluate(() => {
    const p = window.__rack3d.debugProbe(10, 10);
    return {
      distance: window.__rack3d.cameraStatus().distance,
      mode: window.__rack3d.cameraStatus().mode,
      post: p.post,
      focusFill: p.focusFill,
      stageCalls: p.stageCalls,
      stats: p.stats,
      labelAtlas: p.racks?.[0]?.labelAtlas ?? null,
      labelAtlasEnabled: p.labelAtlasEnabled,
    };
  });

// —— 1. 描边 4px（锐利，无 glow）——
await page.evaluate(() => window.__rack3d.setSelectedRack("rack-0"));
await page.waitForTimeout(700);
const outlineSnap = await snap();
const outlineOk =
  (outlineSnap.post?.outlineThickness ?? 0) >= 3.5 &&
  (outlineSnap.post?.outlineGlow ?? 99) === 0;
await page.screenshot({ path: "_round28_outline_4px.png" });

// —— 2. 整体聚焦减半：正交 resetView 后距离应约 44m（原 89.13m）——
await page.evaluate(() => {
  window.__rack3d.setSelectedRack(null);
  window.__rack3d.setCameraMode("ortho");
});
await page.waitForTimeout(400);
await page.evaluate(() => window.__rack3d.resetView());
await page.waitForTimeout(1400);
const resetSnap = await snap();
const focusHalvedOk =
  resetSnap.focusFill.scene >= 0.79 &&
  resetSnap.distance < 60 &&
  resetSnap.distance > 15;
await page.screenshot({ path: "_round28_overall_focus.png" });

// —— 3. 文字提亮：图集可见 + 全部标签格存在（颜色改动由截图人工复核）——
await page.evaluate(() => window.__rack3d.openRackDoors("rack-0", "front"));
await page.waitForTimeout(1500);
const textSnap = await snap();
const textOk =
  textSnap.labelAtlasEnabled &&
  textSnap.labelAtlas !== null &&
  textSnap.labelAtlas.cells === textSnap.labelAtlas.instances &&
  textSnap.labelAtlas.visible === true;
await page.screenshot({ path: "_round28_text_color.png" });

// —— 4. 渲染消耗分解 ——
await page.evaluate(() => window.__rack3d.setSelectedDevice(null));
await page.waitForTimeout(500);
const perfSnap = await snap();
const breakdown = perfSnap.stats?.breakdown ?? {};
const perfBreakdownOk =
  typeof breakdown.plainMeshes === "number" &&
  typeof breakdown.instancedMeshes === "number" &&
  typeof breakdown.shadowCasters === "number" &&
  typeof perfSnap.stageCalls?.scene === "number";

const result = {
  outlineOk,
  outline: {
    thickness: outlineSnap.post?.outlineThickness,
    glow: outlineSnap.post?.outlineGlow,
    alpha: outlineSnap.post?.outlineAlpha,
  },
  focusHalvedOk,
  resetDistance: resetSnap.distance,
  sceneFill: resetSnap.focusFill.scene,
  textOk,
  labelAtlas: textSnap.labelAtlas,
  perfBreakdownOk,
  stageCalls: perfSnap.stageCalls,
  breakdown,
  errors,
};
console.log(JSON.stringify(result, null, 2));
await browser.close();
if (
  !(
    outlineOk &&
    focusHalvedOk &&
    textOk &&
    perfBreakdownOk &&
    errors.length === 0
  )
) {
  process.exitCode = 1;
}
