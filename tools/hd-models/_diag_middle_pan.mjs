/** 中键拖拽 2D 画布：对比空白 / 机柜框 / 设备上起手，检查平移速度是否一致。 */
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
import YAML from "yaml";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const BASE_URL = process.env.RACK3D_URL ?? "http://localhost:5183/";
const LAYOUT_ID = "diag-middle-pan";
const base = YAML.parse(
  readFileSync("C:/Users/Administrator/Desktop/layout.rackula.yaml", "utf8"),
);
const rack = JSON.parse(JSON.stringify(base.racks[0]));
rack.id = "rack-0";
rack.name = "机柜";
const layout = {
  ...base,
  metadata: { ...base.metadata, id: LAYOUT_ID, name: "中键平移诊断" },
  racks: [rack],
};
const workspace = {
  schemaVersion: 2,
  activeId: LAYOUT_ID,
  openTabs: [LAYOUT_ID],
  library: {
    [LAYOUT_ID]: {
      name: "中键平移诊断",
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
await page.waitForSelector('[data-testid="rack-device"]');
await page.waitForTimeout(500);

await page.evaluate(() => {
  const container = document.querySelector(".panzoom-container");
  window.__panMetrics = {
    pan: 0,
    panstart: 0,
    panend: 0,
    mousedownBubble: 0,
    mousemoveDocBubble: 0,
  };
  for (const type of ["pan", "panstart", "panend"]) {
    container.addEventListener(type, () => {
      window.__panMetrics[type] += 1;
    });
  }
  container.addEventListener(
    "mousedown",
    () => {
      window.__panMetrics.mousedownBubble += 1;
    },
    false,
  );
  document.addEventListener(
    "mousemove",
    () => {
      window.__panMetrics.mousemoveDocBubble += 1;
    },
    false,
  );
});

const parseTransform = (raw) => {
  const match = raw?.match(/matrix\(([^)]+)\)/);
  if (!match) return null;
  const values = match[1].split(",").map((value) => Number(value.trim()));
  return { scale: values[0], x: values[4], y: values[5] };
};
const getTransform = async () =>
  parseTransform(
    await page.evaluate(() => {
      const container = document.querySelector(".panzoom-container");
      return container ? getComputedStyle(container).transform : null;
    }),
  );
const getSelected = () =>
  page.evaluate(
    () =>
      document
        .querySelector('[data-testid="rack-device"][aria-pressed="true"]')
        ?.getAttribute("data-device-uuid") ?? null,
  );

// 先左键选中一台设备，建立不会被中键平移改变的基准选中态。
await page.locator('[data-testid="rack-device"]').first().click();
await page.waitForTimeout(150);
const selectedBefore = await getSelected();

const targets = await page.evaluate(() => {
  const out = {};
  const deviceEls = [...document.querySelectorAll('[data-testid="rack-device"]')];
  const device = deviceEls[1] ?? deviceEls[0];
  if (device) {
    const rect = device.getBoundingClientRect();
    out.device = {
      x: rect.x + rect.width / 2,
      y: rect.y + rect.height / 2,
      uuid: device.getAttribute("data-device-uuid"),
    };
  }
  const rack = document.querySelector(".rack-container");
  if (rack) {
    const rect = rack.getBoundingClientRect();
    // 机柜顶部标题栏通常没有设备，适合作为「机柜区域空白」起手点。
    out.rack = { x: rect.x + rect.width / 2, y: rect.y + 8 };
  }
  const container = document.querySelector(".panzoom-container");
  if (container) {
    const rect = container.getBoundingClientRect();
    for (let y = rect.top + 40; y < rect.bottom - 40; y += 24) {
      for (let x = rect.left + 20; x < rect.right - 20; x += 24) {
        const el = document.elementFromPoint(x, y);
        if (!el || el.closest(".panzoom-container") !== container) continue;
        if (el.closest('[data-testid="rack-device"]') || el.closest(".rack-container")) continue;
        out.blank = { x, y, hit: el.tagName };
        break;
      }
      if (out.blank) break;
    }
  }
  return out;
});

const initial = await getTransform();
const run = async (label, target) => {
  if (!target) return { label, skipped: true };
  await page.evaluate(async (transform) => {
    const { getCanvasStore } = await import("/src/lib/stores/canvas.svelte.ts");
    getCanvasStore().moveTo(transform.x, transform.y);
    for (const key of Object.keys(window.__panMetrics)) window.__panMetrics[key] = 0;
  }, initial);
  await page.waitForTimeout(80);
  const before = await getTransform();
  await page.mouse.move(target.x, target.y);
  await page.mouse.down({ button: "middle" });
  await page.mouse.move(target.x + 140, target.y + 70, { steps: 8 });
  await page.mouse.up({ button: "middle" });
  await page.waitForTimeout(180);
  const after = await getTransform();
  const metrics = await page.evaluate(() => ({ ...window.__panMetrics }));
  return {
    label,
    target,
    before,
    after,
    delta: after && before ? { x: after.x - before.x, y: after.y - before.y } : null,
    metrics,
  };
};

const cases = [];
for (const label of ["blank", "rack", "device"]) {
  cases.push(await run(label, targets[label]));
}
const selectedAfter = await getSelected();
const deltas = Object.fromEntries(
  cases.filter((item) => item.delta).map((item) => [item.label, item.delta.x]),
);
const consistent =
  Math.max(...Object.values(deltas)) - Math.min(...Object.values(deltas)) <= 2;
const assertions = {
  selectionUnchanged: selectedAfter === selectedBefore,
  sameSpeedEverywhere: consistent,
  noErrors: errors.length === 0,
};
const result = {
  assertions,
  ok: Object.values(assertions).every(Boolean),
  selectedBefore,
  selectedAfter,
  initial,
  cases,
  deltas,
  errors,
};
console.log(JSON.stringify(result, null, 2));
await browser.close();
process.exitCode = result.ok ? 0 : 1;
