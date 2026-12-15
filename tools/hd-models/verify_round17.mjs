/**
 * 第 17 轮验证（性能 P3 远景机柜 LOD）：
 *  - 几十柜全景时远柜柜内细节整组隐藏，draw call 显著下降；
 *  - focusRack 后目标柜恢复细节，其他远柜仍保持 LOD；
 *  - 选中远柜时强制显示其细节，避免"选中后凭空缺件"；
 *  - 远景隐藏的设备不参与射线拾取。
 */
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
import YAML from "yaml";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const URL = process.env.RACK3D_URL ?? "http://localhost:5200/";
const LAYOUT_ID = "hd-r17-lod";
const RACK_COUNT = 8;

const base = YAML.parse(
  readFileSync("C:/Users/Administrator/Desktop/layout.rackula.yaml", "utf8"),
);

function makeLayout(n, id) {
  const racks = [];
  for (let i = 0; i < n; i += 1) {
    const rack = JSON.parse(JSON.stringify(base.racks[0]));
    rack.id = `rack-${i}`;
    rack.name = `机柜 ${i + 1}`;
    rack.position = i;
    rack.devices = rack.devices.map((device, j) => ({
      ...device,
      id: `${device.id}-r${i}d${j}`,
    }));
    racks.push(rack);
  }
  return {
    ...base,
    name: "第17轮 LOD 场景（8 柜 640 设备）",
    metadata: { ...base.metadata, id, name: "第17轮 LOD 场景" },
    racks,
  };
}

const layout = makeLayout(RACK_COUNT, LAYOUT_ID);
const workspace = {
  schemaVersion: 2,
  activeId: LAYOUT_ID,
  openTabs: [LAYOUT_ID],
  library: {
    [LAYOUT_ID]: {
      name: "第17轮 LOD 场景",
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
  deviceScaleFactor: 2,
});
page.setDefaultTimeout(10000);
const errors = [];
page.on("console", (m) => {
  if (m.type() === "error") errors.push(m.text());
});
page.on("pageerror", (e) => errors.push("PAGEERROR: " + e.message));

await page.addInitScript(
  ({ ws, body, id }) => {
    localStorage.setItem("Rackula:workspace", JSON.stringify(ws));
    localStorage.setItem(
      `Rackula:layout:${id}`,
      JSON.stringify({ layout: body }),
    );
  },
  { ws: workspace, body: layout, id: LAYOUT_ID },
);

await page.goto(URL, { waitUntil: "domcontentloaded", timeout: 30000 });
await page.waitForTimeout(3500);
const toggle = page.locator('button:has-text("3D"), [aria-label*="3D"]');
if (await toggle.count()) {
  await toggle.first().click();
  await page.waitForTimeout(4500);
}

const snapshot = () =>
  page.evaluate(() => {
    const probe = window.__rack3d?.debugProbe(800, 500);
    if (!probe) return null;
    return {
      mainCalls: probe.stats?.mainCalls ?? null,
      meshes: probe.stats?.meshes ?? null,
      racks: probe.racks.map((rack) => ({
        id: rack.id,
        lodFar: rack.lodFar,
        visible: rack.lodDetailVisible,
        fraction: rack.screenFraction,
      })),
    };
  });

// 全景：resetView 保证 8 柜都在取景里
await page.evaluate(() => window.__rack3d?.resetView());
await page.waitForTimeout(1100);
const overview = await snapshot();

// 聚焦首个柜并打开柜门：目标柜恢复细节（关门时内部可被隐藏）
await page.evaluate(() => {
  window.__rack3d?.focusRack("rack-0");
  window.__rack3d?.openRackDoors("rack-0", "front");
});
await page.waitForTimeout(1200);
const focused = await snapshot();

// 全景下选中远柜：即使很小也必须显示它的细节
await page.evaluate(() => {
  window.__rack3d?.clearSelection();
  window.__rack3d?.resetView();
});
await page.waitForTimeout(1100);
await page.evaluate(() => window.__rack3d?.setSelectedRack("rack-7"));
await page.waitForTimeout(500);
const selectedFar = await snapshot();

// 全景无选中时，隐藏细节不应出现在射线命中里
await page.evaluate(() => {
  window.__rack3d?.clearSelection();
  window.__rack3d?.resetView();
});
await page.waitForTimeout(1100);
const pickHits = await page.evaluate(() => {
  const probe = window.__rack3d?.debugProbe(800, 500);
  return (probe?.racks ?? []).flatMap((rack) =>
    rack.first.map((hit) => ({
      rackId: rack.id,
      deviceId: hit.deviceId,
      lodFar: rack.lodFar,
    })),
  );
});

const visibleInOverview = overview?.racks.filter((r) => r.visible) ?? [];
const hiddenInOverview = overview?.racks.filter((r) => !r.visible) ?? [];
const focusedRack = focused?.racks.find((r) => r.id === "rack-0");
const selectedRack = selectedFar?.racks.find((r) => r.id === "rack-7");
const hiddenDeviceHits = pickHits.filter(
  (hit) => hit.deviceId && hit.lodFar,
).length;

const checks = {
  overviewHasFarRacks: hiddenInOverview.length >= 4,
  overviewReducesCalls: (overview?.mainCalls ?? 9999) < 400,
  focusedRackRestored: focusedRack?.visible === true && focusedRack.lodFar === false,
  selectedFarRackRestored: selectedRack?.visible === true,
  hiddenDetailsNotPickable: hiddenDeviceHits === 0,
  noConsoleErrors: errors.length === 0,
};

console.log(
  JSON.stringify(
    {
      checks,
      overview: {
        mainCalls: overview?.mainCalls,
        meshes: overview?.meshes,
        farCount: hiddenInOverview.length,
        visibleCount: visibleInOverview.length,
        fractions: overview?.racks.map((r) => r.fraction),
      },
      focused: {
        mainCalls: focused?.mainCalls,
        rack0: focusedRack,
      },
      selectedFar: {
        rack7: selectedRack,
      },
      hiddenDeviceHits,
      errors: errors.slice(0, 10),
    },
    null,
    2,
  ),
);
await browser.close();
