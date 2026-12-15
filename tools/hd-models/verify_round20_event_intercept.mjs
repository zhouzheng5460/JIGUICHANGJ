/**
 * HD 第 20 轮验证：3D 视窗事件不得穿透到 2D 画布。
 * - 3D 面板内的单击 / 双击 / 指针事件只在该面板内冒泡；
 * - 2D 画布容器与其 panzoom 容器不应收到这些事件；
 * - 3D 视窗自身的双击关门仍然生效。
 */
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
import YAML from "yaml";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const BASE_URL = process.env.RACK3D_URL ?? "http://localhost:5200/";
const LAYOUT_ID = "hd-event-intercept";
const base = YAML.parse(
  readFileSync("C:/Users/Administrator/Desktop/layout.rackula.yaml", "utf8"),
);
const rack = JSON.parse(JSON.stringify(base.racks[0]));
rack.id = "rack-0";
rack.name = "机柜";
const layout = {
  ...base,
  metadata: { ...base.metadata, id: LAYOUT_ID, name: "事件隔离验证" },
  racks: [rack],
};
const workspace = {
  schemaVersion: 2,
  activeId: LAYOUT_ID,
  openTabs: [LAYOUT_ID],
  library: {
    [LAYOUT_ID]: {
      name: "事件隔离验证",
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

const geometry = await page.evaluate(() => {
  const canvas = document.querySelector(".rack3d-viewport canvas");
  const panel = document.querySelector(".rack3d-panel");
  const canvas2d = document.querySelector('[data-testid="rack-canvas"]');
  const panzoom = document.querySelector(".panzoom-container");
  if (!canvas || !panel || !canvas2d) return null;
  const rect = canvas.getBoundingClientRect();
  const log = {
    panelClick: 0,
    canvas2dClick: 0,
    panzoomClick: 0,
    panelDbl: 0,
    canvas2dDbl: 0,
    panelPointerDown: 0,
    canvas2dPointerDown: 0,
  };
  window.__eventInterceptLog = log;
  panel.addEventListener("click", () => (log.panelClick += 1));
  panel.addEventListener("dblclick", () => (log.panelDbl += 1));
  panel.addEventListener("pointerdown", () => (log.panelPointerDown += 1));
  canvas2d.addEventListener("click", () => (log.canvas2dClick += 1));
  canvas2d.addEventListener("dblclick", () => (log.canvas2dDbl += 1));
  canvas2d.addEventListener("pointerdown", () => (log.canvas2dPointerDown += 1));
  panzoom?.addEventListener("click", () => (log.panzoomClick += 1));
  return {
    x: rect.left + 36,
    y: rect.top + 36,
    canvas2dContainsPanel: canvas2d.contains(panel),
    panelParent: panel.parentElement?.className ?? null,
  };
});

if (!geometry) {
  console.log(JSON.stringify({ error: "3D viewport not found", errors }, null, 2));
  await browser.close();
  process.exit(1);
}

// 先开门，随后双击 3D 空白应只触发 3D 的关门逻辑。
await page.evaluate(() => {
  const rackId = window.__rack3d?.debugProbe(800, 500)?.racks?.[0]?.id;
  if (rackId) window.__rack3d?.openRackDoors(rackId, "front");
});
await page.waitForTimeout(800);
const doorsBefore = await page.evaluate(
  () => window.__rack3d?.debugProbe(800, 500)?.racks?.[0]?.doorsClosed ?? null,
);

await page.mouse.click(geometry.x, geometry.y);
await page.waitForTimeout(200);
await page.mouse.dblclick(geometry.x, geometry.y);
await page.waitForTimeout(600);

const after = await page.evaluate(() => ({
  log: { ...window.__eventInterceptLog },
  doorsClosed: window.__rack3d?.debugProbe(800, 500)?.racks?.[0]?.doorsClosed ?? null,
}));

const result = {
  dom: geometry,
  doorsBefore,
  after,
  errors,
  checks: {
    panelReceivedClick: after.log.panelClick > 0,
    panelReceivedDblClick: after.log.panelDbl > 0,
    canvas2dNoClick: after.log.canvas2dClick === 0,
    canvas2dNoDblClick: after.log.canvas2dDbl === 0,
    canvas2dNoPointerDown: after.log.canvas2dPointerDown === 0,
    panzoomNoClick: after.log.panzoomClick === 0,
    dblClickClosedDoors: doorsBefore === false && after.doorsClosed === true,
    noConsoleErrors: errors.length === 0,
  },
};
console.log(JSON.stringify(result, null, 2));
await browser.close();
