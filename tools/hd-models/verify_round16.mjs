/**
 * 第 16 轮验证 + 性能基准：
 *  - 空开分闸时状态窗变灰、合闸变绿；
 *  - 选中机柜时他柜整体透明度 5%、线框只给选中柜显示；
 *  - hd-demo 模板已进入模板清单、可解析；
 *  - 用 80 设备场景采集 3D 复杂度与交互帧数据，定位性能瓶颈。
 */
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
import YAML from "yaml";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const URL = process.env.RACK3D_URL ?? "http://localhost:5200/";
const LAYOUT_ID = "hd-r16";

const yamlText = readFileSync(
  "C:/Users/Administrator/Desktop/layout.rackula.yaml",
  "utf8",
);
const baseLayout = YAML.parse(yamlText);

// 构造双柜场景：把 racks[0] 复制一份并沿 X 并排（模拟截图里的「机柜 + 副本」）。
const rackA = { ...baseLayout.racks[0], id: "rack-a", name: "机柜", position: 0 };
const rackB = JSON.parse(JSON.stringify(rackA));
rackB.id = "rack-b";
rackB.name = "机柜（副本）";
rackB.position = 1;
// 深拷贝设备并换 id，避免 UUID 冲突影响选中。
rackB.devices = rackB.devices.map((d, i) => ({ ...d, id: `${d.id}-b${i}` }));
const layout = {
  ...baseLayout,
  name: "第16轮性能场景（双柜 160 设备）",
  metadata: { ...baseLayout.metadata, id: LAYOUT_ID, name: "第16轮性能场景" },
  racks: [rackA, rackB],
};
const workspace = {
  schemaVersion: 2,
  activeId: LAYOUT_ID,
  openTabs: [LAYOUT_ID],
  library: {
    [LAYOUT_ID]: {
      name: "第16轮性能场景",
      updatedAt: new Date().toISOString(),
      changesSinceExport: 0, hasEverExported: false, lastExportedAt: null,
      writeFailed: false, storageMode: "browser",
    },
  },
};

const browser = await chromium.launch({
  executablePath: EDGE, headless: true,
  args: ["--no-sandbox", "--disable-gpu-sandbox"],
});
const page = await browser.newPage({
  viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 2,
});
page.setDefaultTimeout(8000);
const errors = [];
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
page.on("pageerror", (e) => errors.push("PAGEERROR: " + e.message));

await page.addInitScript(({ ws, body, id }) => {
  localStorage.setItem("Rackula:workspace", JSON.stringify(ws));
  localStorage.setItem(`Rackula:layout:${id}`, JSON.stringify({ layout: body }));
}, { ws: workspace, body: layout, id: LAYOUT_ID });

await page.goto(URL, { waitUntil: "domcontentloaded", timeout: 30000 });
await page.waitForTimeout(3500);

const result = {};
const probe = () => page.evaluate(() => window.__rack3d?.debugProbe(800, 500) ?? null);

// ---------- 模板清单验证 ----------
result.templateInManifest = await page.evaluate(async () => {
  const res = await fetch("/templates/hd-demo.rackula.yaml");
  if (!res.ok) return false;
  const text = await res.text();
  return text.includes("hd-frame-12u-bay") && text.includes("HD 演示机柜");
});

// ---------- 打开 3D ----------
const toggle = page.locator('button:has-text("3D"), [aria-label*="3D"]');
if (await toggle.count()) { await toggle.first().click(); await page.waitForTimeout(3500); }
const p0 = await probe();
result.stats = p0?.stats ?? null;

// ---------- 1) 空开状态窗颜色 ----------
result.breakerIndicators = await page.evaluate(() => {
  const out = [];
  window.__rack3d?.racks?.forEach((r) => {
    r.group?.traverse((o) => {
      const m = o.material;
      if (!m?.color || !m.userData?.breakerIndicator) return;
      out.push(`#${m.color.getHexString()}`);
    });
  });
  return out;
});

// ---------- 3) 选中机柜：他柜 5% 透明 + 线框只给选中柜 ----------
result.wireBefore = await page.evaluate(() =>
  window.__rack3d?.racks?.map((r) => r.wireGroup?.visible) ?? [],
);
// 用 debugProbe 直接选中 rack-a（通过 controller API）
result.selectOk = await page.evaluate(() => {
  const c = window.__rack3d;
  if (!c?.setSelectedRack) return false;
  c.setSelectedRack("rack-a");
  return true;
});
await page.waitForTimeout(600);
result.opacityAfter = await page.evaluate(() => {
  const c = window.__rack3d;
  if (!c?.racks) return null;
  return c.racks.map((r) => {
    let minOpacity = 1;
    let wire = null;
    r.group?.traverse((o) => {
      const m = o.material;
      if (m && typeof m.opacity === "number" && m.transparent) {
        minOpacity = Math.min(minOpacity, m.opacity);
      }
    });
    wire = r.wireGroup?.visible ?? null;
    return { id: r.id, minOpacity: +minOpacity.toFixed(3), wire };
  });
});

// ---------- 1b) 状态窗切换：关 → 灰、开 → 绿 ----------
result.indicatorToggle = await page.evaluate(() => {
  const c = window.__rack3d;
  if (!c?.setDeviceSimStates) return null;
  // 找第一个空开的 deviceId
  let breakerId = null;
  c.racks?.forEach((r) => r.group?.traverse((o) => {
    if (!breakerId && o.material?.userData?.breakerIndicator && o.userData?.deviceId) {
      breakerId = o.userData.deviceId;
    }
  }));
  if (!breakerId) return { found: false };
  const read = () => {
    let hex = null;
    c.racks?.forEach((r) => r.group?.traverse((o) => {
      if (!hex && o.userData?.deviceId === breakerId && o.material?.userData?.breakerIndicator) {
        hex = `#${o.material.color.getHexString()}`;
      }
    }));
    return hex;
  };
  const before = read();
  c.setDeviceSimStates({ [breakerId]: { on: false } });
  const off = read();
  c.setDeviceSimStates({ [breakerId]: { on: true } });
  const on = read();
  return { found: true, breakerId, before, off, on };
});

// ---------- 3b) wireframe 模式下线框只给选中柜 ----------
result.wireInWireframeMode = await page.evaluate(() => {
  const c = window.__rack3d;
  if (!c?.setRenderMode || !c?.setSelectedRack) return null;
  c.setRenderMode("wireframe");
  c.setSelectedRack("rack-a");
  return c.racks?.map((r) => ({ id: r.id, wire: r.wireGroup?.visible }));
});
await page.waitForTimeout(300);

// ---------- 性能：连续相机阻尼/取景的帧耗时 ----------
result.perf = await page.evaluate(async () => {
  const c = window.__rack3d;
  if (!c) return null;
  const frames = [];
  // 记录 30 次 requestAnimationFrame 间隔（含按需渲染判断）
  await new Promise((resolve) => {
    let last = performance.now();
    let n = 0;
    const tick = () => {
      const now = performance.now();
      frames.push(+(now - last).toFixed(2));
      last = now;
      if (++n >= 30) return resolve();
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  const real = frames.slice(2); // 丢弃前两帧预热
  return {
    avgMs: +(real.reduce((a, b) => a + b, 0) / real.length).toFixed(2),
    maxMs: Math.max(...real),
    idleFrames: real.filter((f) => f < 17).length,
    samples: real.length,
  };
});

result.errors = errors.slice(0, 10);
console.log(JSON.stringify({
  templateInManifest: result.templateInManifest,
  stats: result.stats,
  breakerIndicatorSample: result.breakerIndicators.slice(0, 8),
  indicatorToggle: result.indicatorToggle,
  wireBefore: result.wireBefore,
  selectOk: result.selectOk,
  opacityAfter: result.opacityAfter,
  wireInWireframeMode: result.wireInWireframeMode,
  perf: result.perf,
  errors: result.errors,
}, null, 2));
await browser.close();
