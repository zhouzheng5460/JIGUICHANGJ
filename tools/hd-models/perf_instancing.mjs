/**
 * 静态设备 InstancedMesh A/B 基准：
 *  - 默认 URL：开启顶点色合并 + 静态设备实例化；
 *  - ?noInstancing=1：关闭实例化，但仍保留顶点色合并，作为对照。
 * 场景：单柜 80 设备，打开前门使内部完整显示（关门 LOD 会隐藏内部，测不到差异）。
 */
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
import YAML from "yaml";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const BASE_URL = process.env.RACK3D_URL ?? "http://localhost:5200/";
const LAYOUT_ID = "hd-instancing-bench";
const base = YAML.parse(
  readFileSync("C:/Users/Administrator/Desktop/layout.rackula.yaml", "utf8"),
);
const rack = JSON.parse(JSON.stringify(base.racks[0]));
rack.id = "rack-0";
rack.name = "机柜";
const layout = {
  ...base,
  metadata: { ...base.metadata, id: LAYOUT_ID, name: "实例化基准" },
  racks: [rack],
};
const workspace = {
  schemaVersion: 2,
  activeId: LAYOUT_ID,
  openTabs: [LAYOUT_ID],
  library: {
    [LAYOUT_ID]: {
      name: "实例化基准",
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

async function measure(enabled) {
  const url = enabled ? BASE_URL : `${BASE_URL}?noInstancing=1`;
  const page = await browser.newPage({
    viewport: { width: 1600, height: 1000 },
    deviceScaleFactor: 2,
  });
  page.setDefaultTimeout(10000);
  await page.addInitScript(
    ({ ws, body, id }) => {
      localStorage.setItem("Rackula:workspace", JSON.stringify(ws));
      localStorage.setItem(`Rackula:layout:${id}`, JSON.stringify({ layout: body }));
    },
    { ws: workspace, body: layout, id: LAYOUT_ID },
  );
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
  await page.waitForTimeout(3500);
  const toggle = page.locator('button:has-text("3D"), [aria-label*="3D"]');
  if (await toggle.count()) await toggle.first().click();
  await page.waitForTimeout(4500);

  await page.evaluate(() => {
    window.__rack3d?.clearSelection();
    window.__rack3d?.openRackDoors("rack-0", "front");
  });
  await page.waitForTimeout(1600);

  const stats = await page.evaluate(() => {
    const probe = window.__rack3d?.debugProbe(800, 500);
    let batches = 0;
    let instances = 0;
    let proxies = 0;
    window.__rack3d?.racks?.[0]?.group?.traverse((object) => {
      if (object.userData?.instancedStaticDetails === true) {
        batches += 1;
        instances += object.count ?? 0;
      }
      if (object.userData?.instanceOutlineProxy === true) proxies += 1;
    });
    return {
      instancingEnabled: probe?.instancingEnabled ?? null,
      mainCalls: probe?.stats?.mainCalls ?? null,
      meshes: probe?.stats?.meshes ?? null,
      materials: probe?.stats?.materials ?? null,
      batches,
      instances,
      proxies,
    };
  });

  const timing = await page.evaluate(async () => {
    const c = window.__rack3d;
    const times = [];
    for (let i = 0; i < 8; i += 1) {
      await new Promise((resolve) => {
        const start = c.frameCount;
        c.setRenderMode("solid");
        const t0 = performance.now();
        const tick = () => {
          if (c.frameCount > start) {
            times.push(+(performance.now() - t0).toFixed(2));
            return resolve();
          }
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
    }
    const samples = times.slice(2);
    return {
      avgMs: +(samples.reduce((a, b) => a + b, 0) / samples.length).toFixed(2),
      maxMs: Math.max(...samples),
    };
  });

  await page.close();
  return { instancing: enabled, ...stats, ...timing };
}

/** 交替开关跑 3 轮，用中位数抵消首轮预热与宿主抖动。 */
function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

const runs = [];
for (let round = 0; round < 3; round += 1) {
  const enabledFirst = round % 2 === 0;
  runs.push(await measure(enabledFirst));
  runs.push(await measure(!enabledFirst));
}
const onRuns = runs.filter((run) => run.instancing);
const offRuns = runs.filter((run) => !run.instancing);
const summarise = (samples) => ({
  ...samples[0],
  avgMs: median(samples.map((sample) => sample.avgMs)),
  maxMs: median(samples.map((sample) => sample.maxMs)),
});
const on = summarise(onRuns);
const off = summarise(offRuns);
console.log(
  JSON.stringify(
    {
      rounds: runs,
      instancingOn: on,
      instancingOff: off,
      savedCalls: off.mainCalls - on.mainCalls,
      savedMeshes: off.meshes - on.meshes,
    },
    null,
    2,
  ),
);
await browser.close();
