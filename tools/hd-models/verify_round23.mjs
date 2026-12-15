/**
 * HD 第 23 轮验证：
 * - 相机 HUD 位于 3D 视窗右下角；
 * - 滚轮改变相机距离而非正交 zoom；
 * - 双击 3D 空白同步复位 2D/3D 选中；
 * - 渲染器已切换 WebGPURenderer + TSL GTAO/Outline 节点（无 adapter 时允许 WebGL2 后端回退）。
 */
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
import YAML from "yaml";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const BASE_URL = process.env.RACK3D_URL ?? "http://localhost:5200/";
const LAYOUT_ID = "hd-round23";
const base = YAML.parse(
  readFileSync("C:/Users/Administrator/Desktop/layout.rackula.yaml", "utf8"),
);
const rack = JSON.parse(JSON.stringify(base.racks[0]));
rack.id = "rack-0";
rack.name = "机柜";
const layout = {
  ...base,
  metadata: { ...base.metadata, id: LAYOUT_ID, name: "第23轮验证" },
  racks: [rack],
};
const workspace = {
  schemaVersion: 2,
  activeId: LAYOUT_ID,
  openTabs: [LAYOUT_ID],
  library: {
    [LAYOUT_ID]: {
      name: "第23轮验证",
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
  viewport: { width: 1600, height: 1000 },
  deviceScaleFactor: 1,
});
page.setDefaultTimeout(15000);
const errors = [];
page.on("console", (m) => {
  if (m.type() === "error") errors.push(m.text());
});
page.on("pageerror", (e) => errors.push(String(e)));
await page.addInitScript(
  ({ ws, body, id }) => {
    localStorage.setItem("Rackula:workspace", JSON.stringify(ws));
    localStorage.setItem(`Rackula:layout:${id}`, JSON.stringify({ layout: body }));
  },
  { ws: workspace, body: layout, id: LAYOUT_ID },
);
await page.goto(BASE_URL, { waitUntil: "domcontentloaded", timeout: 30000 });
await page.waitForTimeout(2500);
const toggle = page.locator('button:has-text("3D"), [aria-label*="3D"]');
if (await toggle.count()) await toggle.first().click();
await page.waitForFunction(
  () => window.__rack3d?.debugProbe?.().rendererReady === true,
  null,
  { timeout: 30000 },
);
// 首屏会先静默编译柜内材质管线，rendererReady 之后还要等第一帧真正出图。
await page.waitForFunction(
  () => (window.__rack3d?.frameCount ?? 0) > 0,
  null,
  { timeout: 30000 },
);
await page.waitForTimeout(1200);

const probe = await page.evaluate(() => window.__rack3d.debugProbe(10, 10));
const rendererOk =
  probe.renderer === "WebGPURenderer" &&
  ["webgpu", "webgl2-fallback"].includes(probe.backend) &&
  probe.post?.outlineNodes === true;

// 首屏必须已经是正交模拟，且相机实例就是 simOrthoCamera；
// 旧实现 mode=ortho / camera=perspectiveCamera，必须切一次模式才恢复距离设定。
const initialCamera = await page.evaluate(() => {
  const inst = window.__rack3d;
  return {
    ...inst.cameraStatus(),
    usesSimOrthoCamera: inst.camera === inst.simOrthoCamera,
  };
});
const firstCameraOk =
  initialCamera.mode === "ortho" &&
  initialCamera.usesSimOrthoCamera === true &&
  Math.abs(initialCamera.fov - 8) < 0.01 &&
  initialCamera.minDistance === 3 &&
  initialCamera.distance >= 3;

// HUD 位置：右下角（离视窗右/下边缘都在 24px 内）
const hud = await page.evaluate(() => {
  const panel = document.querySelector(".rack3d-viewport");
  const el = document.querySelector(".camera-hud");
  if (!panel || !el) return null;
  const p = panel.getBoundingClientRect();
  const r = el.getBoundingClientRect();
  return {
    fromRight: Math.round(p.right - r.right),
    fromBottom: Math.round(p.bottom - r.bottom),
    text: el.textContent ?? "",
  };
});
const hudOk = Boolean(
  hud && hud.fromRight >= 0 && hud.fromRight <= 24 &&
    hud.fromBottom >= 0 && hud.fromBottom <= 24,
);

// 滚轮语义：透视距离变化；正交 zoom 不变、距离变化
const canvas = await page.locator(".rack3d-viewport canvas").boundingBox();
if (!canvas) throw new Error("找不到 3D canvas");
const cx = canvas.x + canvas.width * 0.5;
const cy = canvas.y + canvas.height * 0.5;
await page.mouse.move(cx, cy);
// 默认已改为正交，这里显式切到透视再验滚轮改距离。
await page.evaluate(() => window.__rack3d.setCameraMode("perspective"));
await page.waitForTimeout(300);
await page.mouse.move(cx, cy);
const perspectiveBefore = await page.evaluate(() => window.__rack3d.cameraStatus());
await page.mouse.wheel(0, -500);
await page.waitForTimeout(400);
const perspectiveAfter = await page.evaluate(() => window.__rack3d.cameraStatus());
const perspectiveDistanceOk =
  perspectiveBefore.mode === "perspective" &&
  Math.abs(perspectiveAfter.distance - perspectiveBefore.distance) > 0.01;

await page.evaluate(() => window.__rack3d.setCameraMode("ortho"));
await page.waitForTimeout(300);
await page.mouse.move(cx, cy);
const orthoBefore = await page.evaluate(() => window.__rack3d.cameraStatus());
await page.mouse.wheel(0, -500);
await page.waitForTimeout(400);
const orthoAfter = await page.evaluate(() => window.__rack3d.cameraStatus());
const orthoWheelOk =
  orthoBefore.mode === "ortho" &&
  Math.abs(orthoAfter.orthoZoom - orthoBefore.orthoZoom) < 1e-6 &&
  Math.abs(orthoAfter.distance - orthoBefore.distance) > 0.01;

// 默认正交下低 FOV + 窄视窗会让单柜几乎铺满画面，扫描不到空白点；
// 双击行为与相机模式无关，切回透视再验这一项。
await page.evaluate(() => window.__rack3d.setCameraMode("perspective"));
await page.waitForTimeout(300);

// 双击空白同步复位：先找到机柜命中点选中，再找真空白点双击
const scan = await page.evaluate(() => {
  const c = document.querySelector(".rack3d-viewport canvas");
  const r = c?.getBoundingClientRect();
  if (!r) return null;
  let hit = null;
  let blank = null;
  // 默认正交构图下机柜占比更大，边缘网格也要纳入扫描才能找到真空白点。
  for (let gy = 0; gy <= 8 && (!hit || !blank); gy += 1) {
    for (let gx = 0; gx <= 10; gx += 1) {
      const x = r.left + (r.width * gx) / 10;
      const y = r.top + (r.height * gy) / 8;
      const p = window.__rack3d.debugProbe(x, y);
      const count = p.racks?.reduce((sum, rack) => sum + (rack.hitCount ?? 0), 0) ?? 0;
      if (count > 0 && !hit) hit = { x, y };
      if (count === 0 && !blank) blank = { x, y };
    }
  }
  return { hit, blank };
});
if (!scan?.hit || !scan?.blank) throw new Error("扫描不到机柜命中点或空白点");
await page.mouse.click(scan.hit.x, scan.hit.y);
await page.waitForTimeout(500);
const selectedBefore = await page.evaluate(() => {
  const p = window.__rack3d.debugProbe(10, 10);
  return { rack: p.selectedRack, device: p.selectedDevice, outline: p.post?.outlineSelected };
});
await page.screenshot({ path: "_round23_outline.png" });
// 第 28 轮 FRAME_FILL_SCENE 0.4→0.8 后机柜占画面更大，滚轮推拉后原先扫描的
// 「空白点」可能已被机柜覆盖；双击前重新扫描当前画面下的真实空白点。
const blankNow = await page.evaluate(() => {
  const c = document.querySelector(".rack3d-viewport canvas");
  const r = c?.getBoundingClientRect();
  if (!r) return null;
  for (let gy = 0; gy <= 8; gy += 1) {
    for (let gx = 0; gx <= 10; gx += 1) {
      const x = r.left + (r.width * gx) / 10;
      const y = r.top + (r.height * gy) / 8;
      const p = window.__rack3d.debugProbe(x, y);
      const count = p.racks?.reduce((sum, rack) => sum + (rack.hitCount ?? 0), 0) ?? 0;
      if (count === 0) return { x, y };
    }
  }
  return null;
});
await page.mouse.dblclick(
  blankNow?.x ?? scan.blank.x,
  blankNow?.y ?? scan.blank.y,
);
await page.waitForTimeout(600);
const selectedAfter = await page.evaluate(() => {
  const p = window.__rack3d.debugProbe(10, 10);
  return { rack: p.selectedRack, device: p.selectedDevice, outline: p.post?.outlineSelected };
});
const doubleClickResetOk =
  Boolean(selectedBefore.rack || selectedBefore.device) &&
  selectedAfter.rack === null &&
  selectedAfter.device === null &&
  selectedAfter.outline === 0;

await page.screenshot({ path: "_round23_webgpu.png" });
const result = {
  rendererOk,
  backend: probe.backend,
  firstCameraOk,
  initialCamera,
  hudOk,
  hud,
  perspectiveDistanceOk,
  perspectiveBefore: perspectiveBefore.distance,
  perspectiveAfter: perspectiveAfter.distance,
  orthoWheelOk,
  orthoZoomBefore: orthoBefore.orthoZoom,
  orthoZoomAfter: orthoAfter.orthoZoom,
  orthoDistanceBefore: orthoBefore.distance,
  orthoDistanceAfter: orthoAfter.distance,
  selectedBefore,
  selectedAfter,
  doubleClickResetOk,
  errors,
};
console.log(JSON.stringify(result, null, 2));
await browser.close();
const ok =
  rendererOk && firstCameraOk && hudOk && perspectiveDistanceOk && orthoWheelOk &&
  doubleClickResetOk && errors.length === 0;
process.exitCode = ok ? 0 : 1;
