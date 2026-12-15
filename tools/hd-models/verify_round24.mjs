/**
 * HD 第 24 轮验证：
 * - 插拔动画统一 ease-out（先快后慢），板卡/网线头双向半透明过渡可见；
 * - 「正交」改用低 FOV 透视模拟，滚轮 dolly 同时改变距离和画面大小；
 * - GTAO 参数升级为小半径 / 全分辨率 / 24 samples；
 * - 点门把手只开门不选柜；
 * - HUD 增加帧率、重绘率与 draw calls。
 */
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
import YAML from "yaml";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const BASE_URL = process.env.RACK3D_URL ?? "http://localhost:5200/";
const LAYOUT_ID = "hd-round24";
const base = YAML.parse(
  readFileSync("C:/Users/Administrator/Desktop/layout.rackula.yaml", "utf8"),
);
const rack = JSON.parse(JSON.stringify(base.racks[0]));
rack.id = "rack-0";
rack.name = "机柜";
const layout = {
  ...base,
  metadata: { ...base.metadata, id: LAYOUT_ID, name: "第24轮验证" },
  racks: [rack],
};
const workspace = {
  schemaVersion: 2,
  activeId: LAYOUT_ID,
  openTabs: [LAYOUT_ID],
  library: {
    [LAYOUT_ID]: {
      name: "第24轮验证",
      updatedAt: new Date().toISOString(),
      changesSinceExport: 0,
      hasEverExported: false,
      lastExportedAt: null,
      writeFailed: false,
      storageMode: "browser",
    },
  },
};
const netDevice = rack.devices.find(
  (device) => device.device_type === "hd-card-network",
);
if (!netDevice) throw new Error("布局中没有网络板卡");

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
await page.waitForTimeout(1600);

const probe = () => page.evaluate(() => window.__rack3d.debugProbe(10, 10));
const status = () => page.evaluate(() => window.__rack3d.cameraStatus());
const initial = await probe();

// 1) HUD 性能信息：DOM 文本 + getter 都要有帧率 / 重绘率 / draw calls
const hudText = await page.evaluate(
  () => document.querySelector(".camera-hud")?.textContent ?? "",
);
const perfStatus = await status();
const hudPerfOk =
  hudText.includes("帧率") &&
  hudText.includes("重绘") &&
  hudText.includes("调用") &&
  typeof perfStatus.fps === "number" &&
  typeof perfStatus.redrawFps === "number" &&
  perfStatus.drawCalls > 0;

// 2) GTAO 参数（小半径 / 高采样 / 全分辨率）
const gtaoOk =
  initial.post?.gtao === true &&
  initial.post.gtaoRadius <= 0.12 &&
  initial.post.gtaoSamples >= 20 &&
  initial.post.gtaoResolutionScale >= 0.9;

// 3) Ease-out + 板卡 / 网线头双向半透明动画（先做，避免后续交互干扰 sim 状态）
const cardProbe = (id) =>
  page.evaluate((deviceId) => {
    const p = window.__rack3d.debugProbe(10, 10);
    return {
      card: p.racks?.[0]?.sim?.[deviceId] ?? null,
      lan1: p.racks?.[0]?.lanSim?.[`${deviceId}:LAN1`] ?? null,
    };
  }, id);

await page.evaluate((id) => {
  window.__rack3d.setDeviceSimStates({ [id]: { removed: true, lan: { LAN1: false } } });
}, netDevice.id);
await page.waitForTimeout(800);
const outMid = await cardProbe(netDevice.id);
await page.waitForTimeout(1500);
const outDone = await cardProbe(netDevice.id);
const easeOutOk =
  outMid.card?.progress > 0.85 &&
  outMid.card.opacity > 0.05 &&
  outMid.card.opacity < 0.95 &&
  outMid.lan1?.progress > 0.85 &&
  outDone.card?.opacity === 0 &&
  outDone.card.cardVisible === false &&
  outDone.lan1?.opacity === 0;

await page.evaluate((id) => {
  window.__rack3d.setDeviceSimStates({ [id]: { removed: false, lan: { LAN1: true } } });
}, netDevice.id);
await page.waitForTimeout(250);
const inMidLan = await cardProbe(netDevice.id);
await page.waitForTimeout(550);
const inMidCard = await cardProbe(netDevice.id);
await page.waitForTimeout(2100);
const inDone = await cardProbe(netDevice.id);
const fadeInOk =
  inMidLan.lan1?.opacity > 0.05 &&
  inMidLan.lan1.opacity < 0.95 &&
  inMidCard.card?.opacity > 0.05 &&
  inMidCard.card.opacity < 0.95 &&
  inDone.card?.opacity === 1 &&
  inDone.lan1?.opacity === 1;

// 4) GTAO 视觉 A/B 截图
await page.screenshot({ path: "_round24_gtao_on.png" });
const gtaoButton = page.locator('button:has-text("GTAO")');
if (await gtaoButton.count()) {
  await gtaoButton.first().click();
  await page.waitForTimeout(500);
  await page.screenshot({ path: "_round24_gtao_off.png" });
  await gtaoButton.first().click();
  await page.waitForTimeout(400);
}

// 5) 点门把手只开门、不选柜（门已开后再点一次也不选）
await page.evaluate(() => window.__rack3d.clearSelection());
const canvasBox = await page.locator(".rack3d-viewport canvas").boundingBox();
const findHandle = async () => {
  const p = await probe();
  return p.doorHandles?.find(
    (h) =>
      h.rackId === "rack-0" &&
      h.face === "front" &&
      canvasBox &&
      h.x > canvasBox.x &&
      h.x < canvasBox.x + canvasBox.width &&
      h.y > canvasBox.y &&
      h.y < canvasBox.y + canvasBox.height,
  );
};
const handle = await findHandle();
if (!handle) throw new Error("找不到可见的前门把手坐标");
await page.mouse.click(handle.x, handle.y);
// 开门动画因按需渲染帧率波动较大，等门完全稳定后再取第二个把手坐标。
await page.waitForTimeout(900);
const afterHandle = await probe();
// 门打开后把手会随门旋转，重新读取屏幕坐标再点，覆盖"门已开"分支。
const handle2 = (await findHandle()) ?? handle;
await page.mouse.click(handle2.x, handle2.y);
await page.waitForTimeout(450);
const afterSecondHandle = await probe();
const handleOk =
  afterHandle.doorsOpen?.["rack-0"]?.front === true &&
  afterHandle.selectedRack === null &&
  afterSecondHandle.selectedRack === null;

// 6) 低 FOV 模拟正交：滚轮同时改变距离与屏幕占幅
await page.evaluate(() => window.__rack3d.setCameraMode("ortho"));
await page.waitForTimeout(400);
const orthoStatusBefore = await status();
const orthoHud = await page.evaluate(
  () => document.querySelector(".camera-hud")?.textContent ?? "",
);
const countHits = () =>
  page.evaluate(() => {
    const c = document.querySelector(".rack3d-viewport canvas");
    const r = c?.getBoundingClientRect();
    if (!r) return 0;
    let hits = 0;
    for (let gy = 1; gy <= 8; gy += 1) {
      for (let gx = 1; gx <= 10; gx += 1) {
        const x = r.left + (r.width * gx) / 10;
        const y = r.top + (r.height * gy) / 8;
        const p = window.__rack3d.debugProbe(x, y);
        hits += p.racks?.reduce((s, one) => s + (one.hitCount ?? 0), 0) ?? 0;
      }
    }
    return hits;
  });
const hitsBefore = await countHits();
await page.mouse.move(canvasBox.x + canvasBox.width / 2, canvasBox.y + canvasBox.height / 2);
await page.mouse.wheel(0, -700);
await page.waitForTimeout(500);
const orthoStatusAfter = await status();
const hitsAfter = await countHits();
const orthoWheelOk =
  orthoHud.includes("正交模拟") &&
  orthoHud.includes("FOV 8°") &&
  orthoStatusBefore.mode === "ortho" &&
  orthoStatusAfter.distance < orthoStatusBefore.distance &&
  hitsAfter > hitsBefore;
await page.screenshot({ path: "_round24_ortho.png" });

const result = {
  hudPerfOk,
  fps: perfStatus.fps,
  redrawFps: perfStatus.redrawFps,
  drawCalls: perfStatus.drawCalls,
  gtaoOk,
  gtao: initial.post,
  easeOutOk,
  fadeInOk,
  outMid,
  outDone,
  inMidLan,
  inMidCard,
  handleOk,
  doorsOpen: afterHandle.doorsOpen?.["rack-0"],
  selectedAfterHandle: afterHandle.selectedRack,
  selectedAfterSecondHandle: afterSecondHandle.selectedRack,
  orthoWheelOk,
  orthoStatusBefore,
  orthoStatusAfter,
  hitsBefore,
  hitsAfter,
  errors,
};
console.log(JSON.stringify(result, null, 2));
await browser.close();
const ok =
  hudPerfOk && gtaoOk && easeOutOk && fadeInOk && handleOk && orthoWheelOk &&
  errors.length === 0;
process.exitCode = ok ? 0 : 1;
