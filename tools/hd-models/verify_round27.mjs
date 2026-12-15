/** 第 27 轮验证：正交最近距离、并柜组聚焦、清晰轮廓、设备轮廓、常驻高质量 GTAO。 */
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
  metadata: { ...base.metadata, id: "round27-verify", name: "第27轮验证" },
  racks,
  rack_groups: [
    { id: "group-0", name: "并柜组", rack_ids: ["rack-0", "rack-1", "rack-2"] },
  ],
};
const workspace = {
  schemaVersion: 2,
  activeId: "round27-verify",
  openTabs: ["round27-verify"],
  library: {
    "round27-verify": {
      name: "第27轮验证",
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
      "Rackula:layout:round27-verify",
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
  page.evaluate(() => ({
    camera: window.__rack3d.cameraStatus(),
    post: window.__rack3d.debugProbe(10, 10).post,
    focusFill: window.__rack3d.debugProbe(10, 10).focusFill,
    racks: window.__rack3d.debugProbe(10, 10).racks.map((r) => ({
      id: r.id,
      fraction: r.screenFraction,
    })),
    selectedDevice: window.__rack3d.debugProbe(10, 10).selectedDevice,
  }));

// —— 1. 正交最近距离 3m ——
// 默认视角已改为正交，先显式切到透视才能读到透视自己的 minDistance。
await page.evaluate(() => window.__rack3d.setCameraMode("perspective"));
await page.waitForTimeout(300);
const perspectiveMin = await page.evaluate(
  () => window.__rack3d.cameraStatus().minDistance,
);
await page.evaluate(() => window.__rack3d.setCameraMode("ortho"));
await page.waitForTimeout(400);
await page.evaluate(() => window.__rack3d.setCameraDistance(1));
await page.waitForTimeout(400);
const orthoSnap = await snap();
const orthoMinOk =
  perspectiveMin === 0.2 &&
  orthoSnap.camera.mode === "ortho" &&
  orthoSnap.camera.minDistance === 3 &&
  orthoSnap.camera.distance >= 3;

// —— 2. 并柜组聚焦宽度占比 ——
await page.evaluate(() =>
  window.__rack3d.focusRackGroup(["rack-0", "rack-1", "rack-2"]),
);
await page.waitForTimeout(900);
const groupSnap = await snap();
await page.screenshot({ path: "_round27_group_focus.png" });
const groupOk =
  groupSnap.focusFill.group >= 0.75 &&
  groupSnap.racks.length >= 3 &&
  groupSnap.camera.distance > orthoSnap.camera.distance;

// —— 3/4. 清晰轮廓 + 柜内设备轮廓 ——
await page.evaluate(() => {
  window.__rack3d.setCameraMode("perspective");
  window.__rack3d.openRackDoors("rack-0", "front");
});
await page.waitForTimeout(1400);
const breakerId = layout.racks[0].devices.find(
  (d) => d.device_type === "hd-breaker",
)?.id;
if (!breakerId) throw new Error("布局里找不到空开设备");
await page.evaluate((id) => {
  window.__rack3d.setSelectedDevice(id);
  window.__rack3d.focusDevice(id);
}, breakerId);
await page.waitForTimeout(1200);
await page.screenshot({ path: "_round27_device_outline.png" });
const deviceSnap = await snap();
// 第 28 轮用户要求描边加粗到 4px（仍无 glow 保持锐利），断言同步到新口径。
const crispOutlineOk =
  (deviceSnap.post?.outlineThickness ?? 0) >= 3.5 &&
  (deviceSnap.post?.outlineGlow ?? 99) === 0;
const deviceOutlineOk =
  deviceSnap.selectedDevice === breakerId &&
  (deviceSnap.post?.outlineSelected ?? 0) > 0;

// —— 5. 常驻高质量 GTAO ——
const gtaoSnap = await snap();
const gtaoHighOk =
  gtaoSnap.camera.gtaoQuality === "high" &&
  gtaoSnap.camera.gtaoAdaptiveEnabled === false &&
  (gtaoSnap.post?.gtaoSamples ?? 0) === 32 &&
  (gtaoSnap.post?.gtaoRadius ?? 0) >= 0.12;

const result = {
  orthoMinOk,
  perspectiveMin,
  orthoMin: orthoSnap.camera.minDistance,
  orthoDistanceAfterClamp: orthoSnap.camera.distance,
  groupOk,
  groupFocusFill: groupSnap.focusFill.group,
  groupDistance: groupSnap.camera.distance,
  crispOutlineOk,
  outlineThickness: deviceSnap.post?.outlineThickness,
  outlineGlow: deviceSnap.post?.outlineGlow,
  deviceOutlineOk,
  selectedDevice: deviceSnap.selectedDevice,
  outlineSelected: deviceSnap.post?.outlineSelected,
  gtaoHighOk,
  gtao: {
    quality: gtaoSnap.camera.gtaoQuality,
    adaptive: gtaoSnap.camera.gtaoAdaptiveEnabled,
    samples: gtaoSnap.post?.gtaoSamples,
    radius: gtaoSnap.post?.gtaoRadius,
  },
  errors,
};
console.log(JSON.stringify(result, null, 2));

const allOk =
  orthoMinOk &&
  groupOk &&
  crispOutlineOk &&
  deviceOutlineOk &&
  gtaoHighOk &&
  errors.length === 0;
await browser.close();
if (!allOk) process.exitCode = 1;
