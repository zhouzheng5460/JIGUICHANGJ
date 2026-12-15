/** 诊断：2D 修改板卡在板卡坞中的槽位后，3D 是否走局部同步且无重编译卡死。 */
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
import YAML from "yaml";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const BASE_URL =
  (process.env.RACK3D_URL ?? "http://localhost:5183/") +
  (process.env.RACK3D_QUERY ?? "");
const LAYOUT_ID = "diag-card-slot-move";
const base = YAML.parse(
  readFileSync("C:/Users/Administrator/Desktop/layout.rackula.yaml", "utf8"),
);
const rack = JSON.parse(JSON.stringify(base.racks[0]));
rack.id = "rack-0";
rack.name = "机柜";
// 留一个空槽，让 moveDeviceToSlot（内部模块编辑条上的左右移动）有可达目标。
const cardsByContainer = new Map();
for (const device of rack.devices) {
  if (!device.device_type.startsWith("hd-card-") || !device.container_id) continue;
  const list = cardsByContainer.get(device.container_id) ?? [];
  list.push(device);
  cardsByContainer.set(device.container_id, list);
}
const spareContainer = [...cardsByContainer.values()].find((list) => list.length >= 2);
if (spareContainer) {
  const removed = spareContainer[spareContainer.length - 1];
  rack.devices = rack.devices.filter((device) => device.id !== removed.id);
}
const layout = {
  ...base,
  metadata: { ...base.metadata, id: LAYOUT_ID, name: "板卡槽位移动诊断" },
  racks: [rack],
};
const workspace = {
  schemaVersion: 2,
  activeId: LAYOUT_ID,
  openTabs: [LAYOUT_ID],
  library: {
    [LAYOUT_ID]: {
      name: "板卡槽位移动诊断",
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
await page.waitForTimeout(1800);
const toggle = page.locator('button:has-text("3D"), [aria-label*="3D"]');
if (await toggle.count()) await toggle.first().click();
await page.waitForFunction(
  () => window.__rack3d?.debugProbe?.().rendererReady === true,
  null,
  { timeout: 30000 },
);
await page.waitForFunction(
  () => window.__rack3d?.debugProbe?.().renderPaused === false,
  null,
  { timeout: 30000 },
);
await page.waitForTimeout(1200);

await page.evaluate(async () => {
  const inst = window.__rack3d;
  window.__diag = {
    rebuilds: [],
    renders: [],
    builds: [],
    longTasks: [],
    frames: [],
  };
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        window.__diag.longTasks.push({
          at: +entry.startTime.toFixed(1),
          ms: +entry.duration.toFixed(1),
        });
      }
    }).observe({ entryTypes: ["longtask"] });
  } catch {
    // Edge 某些版本禁用 longtask，忽略即可。
  }
  let lastFrame = performance.now();
  const trackFrame = () => {
    const now = performance.now();
    window.__diag.frames.push(+(now - lastFrame).toFixed(1));
    lastFrame = now;
    requestAnimationFrame(trackFrame);
  };
  requestAnimationFrame(trackFrame);

  const originalSetRacks = inst.setRacks.bind(inst);
  inst.setRacks = (...args) => {
    const start = performance.now();
    const result = originalSetRacks(...args);
    window.__diag.rebuilds.push({
      at: +start.toFixed(1),
      ms: +(performance.now() - start).toFixed(1),
      fastPath: inst.debugProbe().lastSetRacksFastPath === true,
    });
    return result;
  };
  const originalRenderFrame = inst.renderFrame?.bind(inst);
  if (originalRenderFrame) {
    inst.renderFrame = (...args) => {
      const start = performance.now();
      const result = originalRenderFrame(...args);
      window.__diag.renders.push({
        at: +start.toFixed(1),
        ms: +(performance.now() - start).toFixed(1),
      });
      return result;
    };
  }

  const transformed = await fetch("/src/lib/three/rack-scene.ts").then((r) =>
    r.text(),
  );
  const direct = transformed.match(
    /from\s+"(\/node_modules\/\.vite\/deps\/three_webgpu\.js\?[^"]+)"/,
  )?.[1];
  for (const url of [
    ...(direct ? [direct] : []),
    "/node_modules/.vite/deps/three_webgpu.js",
  ]) {
    try {
      const mod = await import(url);
      if (!mod.NodeBuilder) continue;
      const originalBuild = mod.NodeBuilder.prototype.build;
      mod.NodeBuilder.prototype.build = function (...args) {
        const start = performance.now();
        const result = originalBuild.apply(this, args);
        window.__diag.builds.push({
          at: +start.toFixed(1),
          ms: +(performance.now() - start).toFixed(2),
          materialType: this.material?.type ?? "",
        });
        return result;
      };
      break;
    } catch {
      // 继续尝试备用入口。
    }
  }
});

async function runAction(name, action) {
  return page.evaluate(
    async ({ name, action }) => {
      const inst = window.__rack3d;
      const { getLayoutStore } = await import("/src/lib/stores/layout.svelte.ts");
      const store = getLayoutStore();
      const readCardX = () => {
        const out = {};
        for (const rack of store.racks) {
          for (const device of rack.devices) {
            if (!device.device_type.startsWith("hd-card-")) continue;
            const object =
              inst.deviceAnchors.get(device.id) ?? inst.deviceMeshes.get(device.id);
            if (object) {
              out[device.id] = +object
                .getWorldPosition(object.position.clone())
                .x.toFixed(5);
            }
          }
        }
        return out;
      };
      const xBefore = readCardX();
      const before = inst.debugProbe();
      const beforeRebuilds = window.__diag.rebuilds.length;
      const beforeRenders = window.__diag.renders.length;
      const beforeBuilds = window.__diag.builds.length;
      const beforeLongTasks = window.__diag.longTasks.length;
      const beforeFrames = window.__diag.frames.length;

      const actionStarted = performance.now();
      let detail = null;
      let accepted = false;
      if (action === "swap") {
        for (const rack of store.racks) {
          const cards = rack.devices.filter(
            (d) => d.device_type.startsWith("hd-card-") && d.container_id,
          );
          const byContainer = new Map();
          for (const card of cards) {
            const list = byContainer.get(card.container_id) ?? [];
            list.push(card);
            byContainer.set(card.container_id, list);
          }
          for (const [containerId, list] of byContainer) {
            if (list.length < 2 || list[0].slot_id === list[1].slot_id) continue;
            detail = {
              rackId: rack.id,
              containerId,
              firstId: list[0].id,
              secondId: list[1].id,
              firstSlot: list[0].slot_id,
              secondSlot: list[1].slot_id,
            };
            accepted = store.swapContainerChildren(
              rack.id,
              containerId,
              list[0].id,
              list[1].id,
            );
            break;
          }
          if (detail) break;
        }
      } else if (action === "move") {
        for (const rack of store.racks) {
          const cards = rack.devices.filter(
            (d) => d.device_type.startsWith("hd-card-") && d.container_id,
          );
          for (const card of cards) {
            const index = rack.devices.indexOf(card);
            accepted = store.moveDeviceToSlot(rack.id, index);
            if (accepted) {
              detail = {
                rackId: rack.id,
                containerId: card.container_id,
                deviceId: card.id,
                slotAfter: card.slot_id,
                xBefore: xBefore[card.id] ?? null,
              };
              break;
            }
          }
          if (detail) break;
        }
      } else {
        // 真实内部模块编辑条路径：选中板卡 → 调度 move-container-child-right。
        const { getSelectionStore } = await import(
          "/src/lib/stores/selection.svelte.ts"
        );
        const { createActionDispatch } = await import(
          "/src/lib/actions/dispatch.ts"
        );
        const dispatch = createActionDispatch();
        for (const rack of store.racks) {
          const cards = rack.devices.filter(
            (d) => d.device_type.startsWith("hd-card-") && d.container_id,
          );
          for (const card of cards) {
            getSelectionStore().selectDevice(rack.id, card.id, "front");
            await new Promise((resolve) => setTimeout(resolve, 120));
            const slotBefore = card.slot_id;
            dispatch["move-container-child-right"]();
            const moved = store.racks
              .find((r) => r.id === rack.id)
              ?.devices.find((d) => d.id === card.id)?.slot_id !== slotBefore;
            if (moved) {
              accepted = true;
              detail = {
                rackId: rack.id,
                containerId: card.container_id,
                deviceId: card.id,
                slotBefore,
              };
              break;
            }
          }
          if (detail) break;
        }
      }
      const actionMs = +(performance.now() - actionStarted).toFixed(1);
      const deadline = performance.now() + 8000;
      let after = inst.debugProbe();
      while (performance.now() < deadline) {
        after = inst.debugProbe();
        const newRender = window.__diag.renders.some(
          (r) => r.at > window.__diag.renders[beforeRenders]?.at,
        );
        const sceneSynced =
          after.cardSlotFastPathCount > before.cardSlotFastPathCount ||
          after.setRacksCount > before.setRacksCount;
        // 2D store 变更后 3D 同步有 90ms 尾部合批；必须等 sync 信号再采样，
        // 否则会在 debounce 之前读到旧锚点，产生假的 moveSyncedIn3D=false。
        if (
          after.renderPaused === false &&
          after.renderCount > before.renderCount &&
          sceneSynced &&
          (action === "ui-right" || newRender || action === "move")
        ) {
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      const xAfter = readCardX();
      const xChanges = Object.keys(xBefore)
        .filter((id) => xAfter[id] !== undefined && Math.abs(xAfter[id] - xBefore[id]) > 1e-4)
        .map((id) => ({ id, from: xBefore[id], to: xAfter[id] }));
      const renders = window.__diag.renders.slice(beforeRenders);
      const builds = window.__diag.builds.slice(beforeBuilds);
      const rebuilds = window.__diag.rebuilds.slice(beforeRebuilds);
      const frames = window.__diag.frames.slice(beforeFrames);
      return {
        name,
        detail,
        accepted,
        actionMs,
        before: {
          setRacksCount: before.setRacksCount,
          cardSlotFastPathCount: before.cardSlotFastPathCount,
          cardSlotFastPathReject: before.cardSlotFastPathReject,
          renderCount: before.renderCount,
        },
        after: {
          setRacksCount: after.setRacksCount,
          cardSlotFastPathCount: after.cardSlotFastPathCount,
          cardSlotFastPathReject: after.cardSlotFastPathReject,
          renderCount: after.renderCount,
          renderPaused: after.renderPaused,
        },
        setRacksDelta: after.setRacksCount - before.setRacksCount,
        fastPathDelta: after.cardSlotFastPathCount - before.cardSlotFastPathCount,
        xChanges,
        rebuilds,
        renders,
        builds,
        longTasks: window.__diag.longTasks.slice(beforeLongTasks),
        frameGaps: frames.slice(-20),
        maxFrameGapMs: Math.max(0, ...frames),
      };
    },
    { name, action },
  );
}

const swap = await runAction("swapContainerChildren", "swap");
await page.waitForTimeout(400);
const move = await runAction("moveDeviceToSlot", "move");
await page.waitForTimeout(400);
const uiRight = await runAction("ui-move-container-child-right", "ui-right");

const buildMs = (action) => +action.builds.reduce((sum, b) => sum + b.ms, 0).toFixed(2);
const assertions = {
  swapAccepted: swap.accepted === true,
  swapFastPath: swap.setRacksDelta === 0 && swap.fastPathDelta === 1,
  swapNoRebuild: swap.rebuilds.every((r) => r.fastPath === true),
  swapNodeBuildsCheap: swap.builds.length <= 2 && buildMs(swap) < 20,
  swapFirstFrameOk: (swap.renders[0]?.ms ?? Infinity) < 200,
  swapSyncedIn3D: swap.xChanges.length > 0,
  moveAccepted: move.accepted === true,
  moveFastPath: move.setRacksDelta === 0 && move.fastPathDelta === 1,
  moveNoRebuild: move.rebuilds.every((r) => r.fastPath === true),
  moveNoNodeBuild: move.builds.length === 0 && buildMs(move) === 0,
  moveFirstFrameOk: (move.renders[0]?.ms ?? Infinity) < 200,
  moveSyncedIn3D: move.xChanges.length > 0,
  uiRightAccepted: uiRight.accepted === true,
  uiRightFastPath: uiRight.setRacksDelta === 0 && uiRight.fastPathDelta === 1,
  uiRightNoRebuild: uiRight.rebuilds.every((r) => r.fastPath === true),
  uiRightNodeBuildsCheap: uiRight.builds.length <= 4 && buildMs(uiRight) < 50,
  uiRightFirstFrameOk: (uiRight.renders[0]?.ms ?? Infinity) < 200,
  uiRightSyncedIn3D: uiRight.xChanges.length > 0,
  noBrowserErrors: errors.length === 0,
};
const result = {
  ok: Object.values(assertions).every(Boolean),
  assertions,
  swap,
  move,
  uiRight,
  nodeBuildMs: { swap: buildMs(swap), move: buildMs(move), uiRight: buildMs(uiRight) },
  errors,
};
console.log(JSON.stringify(result, null, 2));
await browser.close();
if (!result.ok) process.exitCode = 1;
