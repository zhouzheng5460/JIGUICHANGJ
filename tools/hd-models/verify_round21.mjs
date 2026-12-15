/**
 * HD 第 21 轮验证：
 * - 网络板卡每个 RJ45 口有独立网线头模型与 2s 插拔动画；
 * - 动画曲线为三次幂（半程进度远小于线性）；
 * - 2D 画布点空白时 3D 复位并关闭所有机柜门。
 */
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
import YAML from "yaml";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const BASE_URL = process.env.RACK3D_URL ?? "http://localhost:5200/";
const LAYOUT_ID = "hd-round21";
const base = YAML.parse(
  readFileSync("C:/Users/Administrator/Desktop/layout.rackula.yaml", "utf8"),
);
const rack = JSON.parse(JSON.stringify(base.racks[0]));
rack.id = "rack-0";
rack.name = "机柜";
const layout = {
  ...base,
  metadata: { ...base.metadata, id: LAYOUT_ID, name: "第21轮验证" },
  racks: [rack],
};
const workspace = {
  schemaVersion: 2,
  activeId: LAYOUT_ID,
  openTabs: [LAYOUT_ID],
  library: {
    [LAYOUT_ID]: {
      name: "第21轮验证",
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
page.setDefaultTimeout(10000);
const errors = [];
page.on("console", (message) => {
  if (message.type() === "error") errors.push(message.text());
});
page.on("pageerror", (error) => errors.push(String(error)));
await page.addInitScript(
  ({ ws, body, id }) => {
    localStorage.setItem("Rackula:workspace", JSON.stringify(ws));
    localStorage.setItem(`Rackula:layout:${id}`, JSON.stringify({ layout: body }));
  },
  { ws: workspace, body: layout, id: LAYOUT_ID },
);
await page.goto(BASE_URL, { waitUntil: "domcontentloaded", timeout: 30000 });
await page.waitForTimeout(3500);
const toggle = page.locator('button:has-text("3D"), [aria-label*="3D"]');
if (await toggle.count()) await toggle.first().click();
await page.waitForTimeout(4000);

const probe = () =>
  page.evaluate((deviceId) => {
    const racks = window.__rack3d?.debugProbe(800, 500)?.racks ?? [];
    const rack0 = racks[0];
    const lan = Object.fromEntries(
      Object.entries(rack0?.lanSim ?? {}).filter(([key]) =>
        key.startsWith(deviceId + ":"),
      ),
    );
    return {
      lan,
      doorsClosed: rack0?.doorsClosed ?? null,
      racks: racks.length,
    };
  }, netDevice.id);

const initial = await probe();
const initialKeys = Object.keys(initial.lan).sort();
const initialOk =
  initial.racks === 1 &&
  initialKeys.join(",") === netDevice.id + ":LAN1," + netDevice.id + ":LAN2" &&
  Object.values(initial.lan).every(
    (state) => state.visible === true && state.opacity === 1 && state.progress === 0,
  );

// 拔出 LAN1：第 24 轮改为 out 曲线，半程进度已接近 1；2s 后网线头消失。
await page.evaluate((deviceId) => {
  window.__rack3d.setDeviceSimStates({
    [deviceId]: { lan: { LAN1: false } },
  });
}, netDevice.id);
await page.waitForTimeout(1000);
const mid = await probe();
await page.waitForTimeout(1400);
const done = await probe();
const key = netDevice.id + ":LAN1";
const cubicOk =
  mid.lan[key]?.animating === true &&
  // 第 24 轮曲线改为 cubic-bezier(0.16,1,0.3,1)，半程约 0.97（先快后慢）
  mid.lan[key].progress > 0.85 &&
  mid.lan[key].progress <= 1 &&
  done.lan[key]?.animating === false &&
  done.lan[key].progress === 1 &&
  done.lan[key].visible === false &&
  done.lan[key].opacity === 0;

// 插回 LAN1：一开始就能看到网线头，2s 后回到插入位。
await page.evaluate((deviceId) => {
  window.__rack3d.setDeviceSimStates({
    [deviceId]: { lan: { LAN1: true } },
  });
}, netDevice.id);
await page.waitForTimeout(120);
const plugStart = await probe();
await page.waitForTimeout(2100);
const plugDone = await probe();
const plugOk =
  plugStart.lan[key]?.visible === true &&
  plugDone.lan[key]?.progress === 0 &&
  plugDone.lan[key]?.visible === true &&
  plugDone.lan[key]?.opacity === 1;

// 2D 编辑条：选中网络板卡后出现按 LAN 口命名的独立按钮。
await page.evaluate((uuid) => {
  const el = document.querySelector(`[data-device-uuid="${uuid}"]`);
  el?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
  el?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
}, netDevice.id);
await page.waitForTimeout(500);
const verbLabels = await page.evaluate(() =>
  [...document.querySelectorAll(".verb-bar button")].map(
    (button) => button.getAttribute("aria-label") ?? "",
  ),
);
const lanVerbs = verbLabels.filter((label) => label.includes("网线"));
const verbsOk = lanVerbs.some((label) => label.includes("LAN1"));

// 2D 画布点空白：选中态清空 → 相机复位的同时关闭所有机柜门。
await page.evaluate(() => {
  window.__rack3d.openRackDoors("rack-0", "front");
});
await page.waitForTimeout(700);
const doorsBefore = (await probe()).doorsClosed;
await page.evaluate(() => {
  const canvas2d = document.querySelector('[data-testid="rack-canvas"]');
  canvas2d?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
});
await page.waitForTimeout(700);
const doorsAfter = (await probe()).doorsClosed;
const doorOk = doorsBefore === false && doorsAfter === true;

const result = {
  netDeviceId: netDevice.id,
  initialKeys,
  initialOk,
  midProgress: mid.lan[key]?.progress ?? null,
  doneProgress: done.lan[key]?.progress ?? null,
  doneVisible: done.lan[key]?.visible ?? null,
  cubicOk,
  plugOk,
  plugStart: plugStart.lan[key] ?? null,
  plugDone: plugDone.lan[key] ?? null,
  doors: { before: doorsBefore, after: doorsAfter },
  doorOk,
  verbLabels,
  lanVerbs,
  verbsOk,
  errors,
};
console.log(JSON.stringify(result, null, 2));
await browser.close();
if (
  !initialOk ||
  !cubicOk ||
  !plugOk ||
  !doorOk ||
  !verbsOk ||
  errors.length > 0
) {
  process.exit(1);
}
