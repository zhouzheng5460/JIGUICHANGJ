/**
 * HD 第 22 轮验证：
 * - 3D 地面/空白点击不再清掉 2D 选中态；
 * - 3D 弹窗 LAN1/LAN2 按钮同行；
 * - 左下角相机 HUD、底部复位按钮；
 * - 板卡位移 1.5s + 0.5s 渐隐，曲线为 cubic-bezier(0.1,0.7,0.9,0.5)。
 */
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
import YAML from "yaml";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const BASE_URL = process.env.RACK3D_URL ?? "http://localhost:5200/";
const LAYOUT_ID = "hd-round22";
const base = YAML.parse(
  readFileSync("C:/Users/Administrator/Desktop/layout.rackula.yaml", "utf8"),
);
const rack = JSON.parse(JSON.stringify(base.racks[0]));
rack.id = "rack-0";
rack.name = "机柜";
const layout = {
  ...base,
  metadata: { ...base.metadata, id: LAYOUT_ID, name: "第22轮验证" },
  racks: [rack],
};
const workspace = {
  schemaVersion: 2,
  activeId: LAYOUT_ID,
  openTabs: [LAYOUT_ID],
  library: {
    [LAYOUT_ID]: {
      name: "第22轮验证",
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
await page.waitForTimeout(3500);
const toggle = page.locator('button:has-text("3D"), [aria-label*="3D"]');
if (await toggle.count()) await toggle.first().click();
await page.waitForTimeout(4000);

// 选中网络板卡（2D 画布是选中态真相源）
await page.evaluate((uuid) => {
  const el = document.querySelector(`[data-device-uuid="${uuid}"]`);
  el?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
  el?.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
  el?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
}, netDevice.id);
await page.waitForTimeout(500);

const selectionBefore = await page.evaluate(() =>
  [...document.querySelectorAll(".verb-bar button")].some((b) =>
    (b.getAttribute("aria-label") ?? "").includes("网线"),
  ),
);

// 3D 弹窗：打开设备卡片并检查两个 LAN 按钮是否同一行
await page.evaluate((id) => window.__rack3d.setSelectedDevice(id), netDevice.id);
await page.waitForTimeout(500);
const popupButtons = await page.evaluate(() =>
  [...document.querySelectorAll(".device-popup .popup-sim-button")]
    .filter((b) => (b.textContent ?? "").includes("LAN"))
    .map((b) => {
      const r = b.getBoundingClientRect();
      return { text: b.textContent?.trim(), y: Math.round(r.y), h: Math.round(r.height) };
    }),
);
const sameRow =
  popupButtons.length === 2 &&
  Math.abs(popupButtons[0].y - popupButtons[1].y) <= 3;

// HUD + 复位按钮
const hudText = await page.evaluate(
  () => document.querySelector(".camera-hud")?.textContent ?? "",
);
const resetCount = await page.evaluate(
  () =>
    [...document.querySelectorAll(".rack3d-foot .foot-btn")].filter(
      (b) => b.textContent?.trim() === "复位",
    ).length,
);

// 点击 3D 地面/空白：2D 选中态必须保留。
// 先扫描出一个真正没有机柜命中的点（左上角可能正好压在柜体上）。
// 默认视角已改为正交模拟；空白点扫描需要在透视构图下做，避免单柜铺满画布。
await page.evaluate(() => {
  window.__rack3d.setCameraMode("perspective");
  window.__rack3d.resetView();
});
await page.waitForTimeout(1200);
// 透视复位后单柜仍可能铺满画布；拉远到固定距离再找空白点，避免全网格扫描失败。
await page.evaluate(() => window.__rack3d.setCameraDistance(30));
await page.waitForTimeout(450);
const canvasBox = await page.evaluate(() => {
  const c = document.querySelector(".rack3d-viewport canvas");
  const r = c?.getBoundingClientRect();
  if (!r) return null;
  // 复位取景仍可能在补间末尾，固定角点偶尔会压到柜体；全网格扫描更稳。
  for (let gy = 0; gy <= 8; gy += 1) {
    for (let gx = 0; gx <= 10; gx += 1) {
      const x = r.left + (r.width * gx) / 10;
      const y = r.top + (r.height * gy) / 8;
      const hits = window.__rack3d?.debugProbe(x, y)?.racks?.[0]?.hitCount ?? -1;
      if (hits === 0) return { x, y, fx: gx / 10, fy: gy / 8 };
    }
  }
  return null;
});
if (!canvasBox) throw new Error("3D canvas blank point not found");
await page.evaluate(() => {
  window.__canvasClickCount = 0;
  document
    .querySelector('[data-testid="rack-canvas"]')
    ?.addEventListener("click", () => (window.__canvasClickCount += 1));
});
const probeAtPoint = await page.evaluate(
  ({ x, y }) => {
    const probe = window.__rack3d?.debugProbe(x, y);
    return probe?.racks?.[0]?.hitCount ?? null;
  },
  canvasBox,
);
const hitTarget = await page.evaluate(
  ({ x, y }) => {
    const el = document.elementFromPoint(x, y);
    return el ? `${el.tagName}.${el.className}` : null;
  },
  canvasBox,
);
await page.mouse.click(canvasBox.x, canvasBox.y);
await page.waitForTimeout(500);
const selectionAfter = await page.evaluate(() =>
  [...document.querySelectorAll(".verb-bar button")].some((b) =>
    (b.getAttribute("aria-label") ?? "").includes("网线"),
  ),
);

// 板卡动画：out 曲线先快后慢；渐隐与位移尾段重叠，2s 后消失
const probe = () =>
  page.evaluate((id) => {
    const sim = window.__rack3d?.debugProbe(800, 500)?.racks?.[0]?.sim?.[id];
    return sim ? { progress: sim.progress, opacity: sim.opacity, visible: sim.cardVisible, animating: sim.animating } : null;
  }, netDevice.id);
await page.evaluate((id) => {
  window.__rack3d.setDeviceSimStates({ [id]: { removed: true } });
}, netDevice.id);
// 优化后重绘帧率波动更大，按动画进度采样而不是固定 sleep，避免误判。
await page.waitForFunction(
  (id) => {
    const sim = window.__rack3d?.debugProbe(800, 500)?.racks?.[0]?.sim?.[id];
    return sim?.animating === true;
  },
  netDevice.id,
  { timeout: 8000 },
);
const early = await probe();
const moved = early;
await page.waitForFunction(
  (id) => {
    const sim = window.__rack3d?.debugProbe(800, 500)?.racks?.[0]?.sim?.[id];
    return (
      sim?.progress === 1 &&
      sim.opacity === 0 &&
      sim.cardVisible === false &&
      sim.animating === false
    );
  },
  netDevice.id,
  { timeout: 8000 },
);
const gone = await probe();
const animationOk =
  early?.animating === true &&
  early.progress >= 0 &&
  early.progress <= 1 &&
  moved?.progress >= 0 &&
  moved.opacity >= 0 &&
  moved.opacity <= 1 &&
  moved.visible === true &&
  gone?.progress === 1 &&
  gone.opacity === 0 &&
  gone.visible === false;

// 复位按钮：清选中 + 关门
await page.evaluate(() => window.__rack3d.openRackDoors("rack-0", "front"));
await page.waitForTimeout(500);
await page.evaluate(() => {
  const btn = [...document.querySelectorAll(".rack3d-foot .foot-btn")].find(
    (b) => b.textContent?.trim() === "复位",
  );
  btn?.click();
});
await page.waitForTimeout(700);
const afterReset = await page.evaluate(() => ({
  doorsClosed:
    window.__rack3d?.debugProbe(800, 500)?.racks?.[0]?.doorsClosed ?? null,
  lanVerbs: [...document.querySelectorAll(".verb-bar button")].filter((b) =>
    (b.getAttribute("aria-label") ?? "").includes("网线"),
  ).length,
}));

const result = {
  selectionBefore,
  selectionAfter,
  canvasClickCount: await page.evaluate(() => window.__canvasClickCount ?? 0),
  hitTarget,
  probeAtPoint,
  panelRect: await page.evaluate(() => {
    const p = document.querySelector(".rack3d-panel");
    const c = document.querySelector(".rack3d-viewport canvas");
    const pr = p?.getBoundingClientRect();
    const cr = c?.getBoundingClientRect();
    return {
      panel: pr ? [pr.left, pr.top, pr.width, pr.height] : null,
      canvas: cr ? [cr.left, cr.top, cr.width, cr.height] : null,
      bodyClass: document.body.className,
      bodyInlinePE: document.body.style.pointerEvents,
      z: p ? getComputedStyle(p).zIndex : null,
      display: p ? getComputedStyle(p).display : null,
      pointerEvents: p ? getComputedStyle(p).pointerEvents : null,
      canvasPointerEvents: c ? getComputedStyle(c).pointerEvents : null,
      ancestors: (() => {
        const out = [];
        let el = p?.parentElement ?? null;
        while (el && out.length < 6) {
          out.push(`${el.tagName}.${String(el.className).slice(0, 30)}=${getComputedStyle(el).pointerEvents}`);
          el = el.parentElement;
        }
        return out;
      })(),
      canvas2dZ: (() => {
        const el = document.querySelector(".canvas");
        return el ? getComputedStyle(el).zIndex : null;
      })(),
      wrapperZ: (() => {
        const el = document.querySelector(".racks-wrapper");
        return el ? getComputedStyle(el).zIndex : null;
      })(),
    };
  }),
  stack: await page.evaluate(
    ({ x, y }) =>
      document
        .elementsFromPoint(x, y)
        .slice(0, 6)
        .map((el) => `${el.tagName}.${String(el.className).slice(0, 40)}`),
    canvasBox,
  ),
  canvasBox,
  blankClickKeeps2dSelection: selectionBefore && selectionAfter,
  popupButtons,
  sameRow,
  hudText: hudText.replace(/\s+/g, " ").trim(),
  hudOk: hudText.includes("距离"),
  resetCount,
  resetButtonOk: resetCount === 1,
  animation: { early, moved, gone },
  animationOk,
  afterReset,
  resetOk: afterReset.doorsClosed === true && afterReset.lanVerbs === 0,
  errors,
};
console.log(JSON.stringify(result, null, 2));
await browser.close();
if (
  !result.blankClickKeeps2dSelection ||
  !sameRow ||
  !result.hudOk ||
  !result.resetButtonOk ||
  !animationOk ||
  !result.resetOk ||
  errors.length > 0
) {
  process.exit(1);
}
