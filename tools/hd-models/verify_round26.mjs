/** 第 26 轮验证：文字图集、聚焦距离、选中轮廓、弹窗近景隐藏（含正交 / xray）。 */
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
  metadata: { ...base.metadata, id: "round26-verify", name: "第26轮验证" },
  racks: [rack],
};
const workspace = {
  schemaVersion: 2,
  activeId: "round26-verify",
  openTabs: ["round26-verify"],
  library: {
    "round26-verify": {
      name: "第26轮验证",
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
      "Rackula:layout:round26-verify",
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
  () =>
    Object.keys(
      window.__rack3d?.debugProbe?.().racks?.[0]?.devicePositions ?? {},
    ).length > 0,
  null,
  { timeout: 30000 },
);

const snap = () =>
  page.evaluate(() => {
    const p = window.__rack3d.debugProbe(10, 10);
    return {
      distance: window.__rack3d.cameraStatus().distance,
      mode: window.__rack3d.cameraStatus().mode,
      fraction: p.racks?.[0]?.screenFraction ?? 0,
      selectedRack: p.selectedRack,
      selectedDevice: p.selectedDevice,
      pickDevice: p.pick?.device?.deviceId ?? null,
      popupVisible: Boolean(document.querySelector('[aria-label="机柜数据"]')),
      atlas: p.racks?.[0]?.labelAtlas ?? null,
      atlasEnabled: p.labelAtlasEnabled,
      focusFill: p.focusFill,
      post: p.post,
      visibleLabelPlanes: p.stats.visibleLabelPlanes,
      mainCalls: p.stats.mainCalls,
    };
  });

// —— 文字图集 ——
await page.evaluate(() => {
  window.__rack3d.openRackDoors("rack-0", "front");
});
await page.waitForTimeout(1600);
const atlasSnap = await snap();
const atlasOk =
  atlasSnap.atlasEnabled &&
  atlasSnap.atlas !== null &&
  atlasSnap.atlas.cells === atlasSnap.atlas.instances &&
  atlasSnap.atlas.cells > 0 &&
  atlasSnap.visibleLabelPlanes === atlasSnap.atlas.instances;

// —— 聚焦距离 / 轮廓参数 ——
const deviceId =
  layout.racks[0].devices.find((d) => String(d.device_type).startsWith("hd-card"))
    ?.id ??
  (await page.evaluate(() => {
    const p = window.__rack3d.debugProbe();
    return Object.keys(p.racks[0].devicePositions)[0];
  }));
await page.evaluate(() => window.__rack3d.focusRack("rack-0"));
await page.waitForTimeout(1800);
const focusSnap = await snap();
// 取景系数是聚焦距离的真相源；补间帧受按需渲染节奏影响，距离仅作记录。
const focusOk =
  focusSnap.focusFill.device >= 0.8 &&
  focusSnap.focusFill.rack >= 0.7 &&
  focusSnap.distance > 1.5;
// 第 27 轮：用户要求「选中轮廓边缘不要模糊」——edgeGlow 归零、描边调细。
// 断言改为：边缘锐利（glow=0）、仍有可见描边（thickness>0、alpha>1）。
const outlineOk =
  (focusSnap.post?.outlineThickness ?? 0) > 0 &&
  (focusSnap.post?.outlineGlow ?? 0) === 0 &&
  (focusSnap.post?.outlineAlpha ?? 0) > 1;

// —— 弹窗近景隐藏 ——
// 用 3D 命中点写回 selection store，才能真正打开机柜弹窗（保持真相源一致）。
const canvas = await page.locator(".rack3d-viewport canvas").boundingBox();
if (!canvas) throw new Error("找不到 3D canvas");
// 弹窗可能盖住画布中央；滚轮落点选左上四分之一，确保事件真的进 canvas。
const cx = canvas.x + canvas.width * 0.22;
const cy = canvas.y + canvas.height * 0.25;
const rackHits = await page.evaluate(() => {
  const c = document.querySelector(".rack3d-viewport canvas");
  const r = c?.getBoundingClientRect();
  if (!r) return [];
  const hits = [];
  for (let gy = 1; gy <= 8; gy += 1) {
    for (let gx = 1; gx <= 10; gx += 1) {
      const x = r.left + (r.width * gx) / 10;
      const y = r.top + (r.height * gy) / 8;
      const p = window.__rack3d.debugProbe(x, y);
      const count = p.racks?.reduce((n, k) => n + (k.hitCount ?? 0), 0) ?? 0;
      if (count > 0 && !p.pick?.device?.deviceId) hits.push({ x, y });
    }
  }
  return hits.slice(0, 8);
});
if (rackHits.length === 0) throw new Error("扫描不到仅命中机柜的点");
for (const hit of rackHits) {
  await page.mouse.click(hit.x, hit.y);
  await page.waitForTimeout(350);
  const visible = await page.locator('[aria-label="机柜数据"]').count();
  if (visible > 0) break;
}
await page.evaluate(() => window.__rack3d.setSelectedDevice(null));
await page.waitForTimeout(400);

async function setDistance(distance) {
  // 正交 FOV 8° 下画面放大，鼠标停在 canvas 上会 hover 命中设备，
  // 使 onFrame 里 picked 非空而跳过机柜弹窗判定；先移出画布排除干扰。
  await page.mouse.move(2, 2);
  await page.evaluate((d) => window.__rack3d.setCameraDistance(d), distance);
  await page.waitForTimeout(500);
  return snap();
}

// 透视：用户参考的 4.65m 显示、3.75m 隐藏。
// 默认视角已改为正交，弹窗距离口径这一段显式切回透视。
await page.evaluate(() => window.__rack3d.setCameraMode("perspective"));
await page.waitForTimeout(400);
const far = await setDistance(4.65);
const near = await setDistance(3.75);
const nearHiddenOk = near.popupVisible === false && near.selectedRack === "rack-0";
const backFar = await setDistance(4.65);
const farShownOk = backFar.popupVisible === true && backFar.selectedRack === "rack-0";

// 正交模拟：8° FOV 下同样的占比阈值对应约 28m 显示、20m 隐藏。
await page.evaluate(() => window.__rack3d.setCameraMode("ortho"));
await page.waitForTimeout(400);
const orthoFar = await setDistance(28);
const orthoNear = await setDistance(20);
const orthoNearHiddenOk =
  orthoNear.mode === "ortho" &&
  orthoFar.popupVisible === true &&
  orthoNear.popupVisible === false &&
  orthoNear.selectedRack === "rack-0";

// xray：透明模式不改相机，占比口径应继续工作（先回到透视 45° 口径）。
await page.evaluate(() => {
  window.__rack3d.setCameraMode("perspective");
  window.__rack3d.setRenderMode("xray");
});
await page.waitForTimeout(400);
const xrayNear = await setDistance(3.75);
const xrayBackFar = await setDistance(4.65);
const xrayFarShownOk =
  xrayNear.popupVisible === false && xrayBackFar.popupVisible === true;

const result = {
  atlasOk,
  atlas: atlasSnap.atlas,
  focusOk,
  focusDeviceId: deviceId,
  focusDistance: focusSnap.distance,
  focusFill: focusSnap.focusFill,
  outlineOk,
  outline: {
    thickness: focusSnap.post?.outlineThickness,
    glow: focusSnap.post?.outlineGlow,
    alpha: focusSnap.post?.outlineAlpha,
    occludedAlpha: focusSnap.post?.outlineOccludedAlpha,
  },
  popup: {
    farFraction: far.fraction,
    farVisible: far.popupVisible,
    nearFraction: near.fraction,
    nearVisible: near.popupVisible,
    nearSelectedRack: near.selectedRack,
    backFarFraction: backFar.fraction,
    backFarVisible: backFar.popupVisible,
    nearHiddenOk,
    farShownOk,
    orthoFarFraction: orthoFar.fraction,
    orthoFarVisible: orthoFar.popupVisible,
    orthoNearFraction: orthoNear.fraction,
    orthoNearVisible: orthoNear.popupVisible,
    orthoNearMode: orthoNear.mode,
    orthoNearSelectedRack: orthoNear.selectedRack,
    orthoNearHiddenOk,
    xrayNearFraction: xrayNear.fraction,
    xrayNearVisible: xrayNear.popupVisible,
    xrayBackFarFraction: xrayBackFar.fraction,
    xrayBackFarVisible: xrayBackFar.popupVisible,
    xrayFarShownOk,
  },
  errors,
};
console.log(JSON.stringify(result, null, 2));

const allOk =
  atlasOk &&
  focusOk &&
  outlineOk &&
  far.popupVisible &&
  nearHiddenOk &&
  farShownOk &&
  orthoNearHiddenOk &&
  xrayFarShownOk &&
  errors.length === 0;
await browser.close();
if (!allOk) process.exitCode = 1;
