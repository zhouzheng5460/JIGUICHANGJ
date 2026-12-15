/**
 * 诊断：2D 新建机柜 / 删除机柜 / 复制机柜 / 复制元素时，3D 的重建与预热成本。
 * 采集 setRacks 耗时、warmPipelines 次数与耗时、渲染恢复间隔。
 */
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
import YAML from "yaml";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const BASE_URL =
  (process.env.RACK3D_URL ?? "http://localhost:5183/") +
  (process.env.RACK3D_QUERY ?? "");
const LAYOUT_ID = "diag-rack-lifecycle";
const base = YAML.parse(
  readFileSync("C:/Users/Administrator/Desktop/layout.rackula.yaml", "utf8"),
);
const source = JSON.parse(JSON.stringify(base.racks[0]));
source.id = "rack-0";
source.name = "机柜";
const layout = {
  ...base,
  metadata: { ...base.metadata, id: LAYOUT_ID, name: "机柜生命周期诊断" },
  racks: [source],
};
const workspace = {
  schemaVersion: 2,
  activeId: LAYOUT_ID,
  openTabs: [LAYOUT_ID],
  library: {
    [LAYOUT_ID]: {
      name: "机柜生命周期诊断",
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
page.setDefaultTimeout(15000);
const errors = [];
page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}\n${e.stack ?? ""}`));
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

await page.evaluate(() => {
  const inst = window.__rack3d;
  window.__diag = { rebuilds: [], renders: [], actions: {}, addedRackId: null };
  const originalSetRacks = inst.setRacks.bind(inst);
  inst.setRacks = (...args) => {
    const start = performance.now();
    const result = originalSetRacks(...args);
    window.__diag.rebuilds.push({
      at: +start.toFixed(1),
      ms: +(performance.now() - start).toFixed(1),
      racks: args[0]?.length ?? 0,
      devices: (args[0] ?? []).reduce((n, r) => n + (r.devices?.length ?? 0), 0),
      fastPath: inst.debugProbe().lastSetRacksFastPath === true,
    });
    return result;
  };
  const originalRenderFrame = inst.renderFrame?.bind(inst);
  if (originalRenderFrame) {
    inst.renderFrame = (...args) => {
      window.__diag.renders.push(+performance.now().toFixed(1));
      return originalRenderFrame(...args);
    };
  }
});

async function runAction(name, source) {
  return page.evaluate(
    async ({ name, source }) => {
      const inst = window.__rack3d;
      const before = inst.debugProbe();
      const beforeRebuilds = window.__diag.rebuilds.length;
      const beforeRenderAt = window.__diag.renders.at(-1) ?? 0;
      const startedAt = performance.now();
      // eslint-disable-next-line no-new-func -- diagnostic-only action injector
      const actionResult = new Function(
        "store",
        "diag",
        `return (async () => { ${source} })()`,
      )(
        (await import("/src/lib/stores/layout.svelte.ts")).getLayoutStore(),
        window.__diag,
      );
      const actionResultValue = await actionResult;
      const actionMs = +(performance.now() - startedAt).toFixed(1);
      const deadline = performance.now() + 12000;
      let after = inst.debugProbe();
      while (performance.now() < deadline) {
        after = inst.debugProbe();
        const newRender = window.__diag.renders.some((t) => t > beforeRenderAt);
        // 必须等这次 2D 操作对应的全量 setRacks 真正落地；仅看 renderCount
        // 会被选中态变化触发的渲染抢先满足，导致把上一次重建算到本次。
        const rebuilt =
          after.setRacksCount > before.setRacksCount ||
          after.rackRebuildCount > before.rackRebuildCount;
        if (after.renderPaused === false && rebuilt && newRender) {
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      const newRenders = window.__diag.renders.filter((t) => t > beforeRenderAt);
      const record = {
        actionMs,
        settleMs: +(performance.now() - startedAt).toFixed(1),
        actionResult: actionResultValue ?? null,
        setRacksDelta: after.setRacksCount - before.setRacksCount,
        rackRebuildDelta: after.rackRebuildCount - before.rackRebuildCount,
        rackDeltaEngine: after.rackDeltaCount - before.rackDeltaCount,
        warmDelta: after.warmCount - before.warmCount,
        warmLastMs: after.warmLastMs,
        renderPaused: after.renderPaused,
        renderDelta: after.renderCount - before.renderCount,
        firstRenderGapMs: newRenders.length
          ? +(newRenders[0] - beforeRenderAt).toFixed(1)
          : null,
        rebuilds: window.__diag.rebuilds.slice(beforeRebuilds),
        rackCount: after.racks?.length ?? null,
        deviceCount: after.stats?.plainMeshes ?? null,
        geometriesDelta:
          (after.stats?.geometries ?? 0) - (before.stats?.geometries ?? 0),
        texturesDelta:
          (after.stats?.textures ?? 0) - (before.stats?.textures ?? 0),
      };
      window.__diag.actions[name] = record;
      return record;
    },
    { name, source },
  );
}

const add = await runAction(
  "addRack",
  "const r = store.addRack('新机柜', 74, 19, 'hd'); diag.addedRackId = r?.id ?? null; return r?.id ?? null;",
);
const remove = await runAction(
  "deleteRack",
  "store.deleteRack(diag.addedRackId); return diag.addedRackId;",
);
const duplicateRack = await runAction(
  "duplicateRack",
  "const r = store.duplicateRack('rack-0'); return r?.rack?.id ?? r?.error ?? null;",
);
const duplicateDevice = await runAction(
  "duplicateDevice",
  "let out={id:null}; for (let i=0;i<store.racks[0].devices.length;i++){ const r=store.duplicateDevice('rack-0', i); if(!r?.error){ out={id:r.device?.id ?? null,index:i}; break; } out={id:null,index:i,error:r.error}; } return out;",
);

const deleteDevice = await runAction(
  "deleteDevice",
  "const id = window.__diag.actions.duplicateDevice.actionResult.id; const i = store.racks[0].devices.findIndex((d) => d.id === id); const ok = store.removeDeviceFromRack('rack-0', i); return ok ? id : null;",
);

// 延期 GPU 释放有 1.5s 冷却 + 至少两帧；等它排空后再采样。
await page.waitForTimeout(1800);
const final = await page.evaluate(() => {
  const p = window.__rack3d.debugProbe();
  const runtimes = (window.__rack3d.racks ?? []).map((runtime) => ({
    id: runtime.id,
    keys: Object.keys(runtime).slice(0, 40),
    slots: runtime.deviceSlots?.size ?? -1,
    detailBatches: runtime.sharedDetailBatches?.length ?? -1,
    detailInstances: (runtime.sharedDetailBatches ?? []).reduce(
      (n, batch) => n + (batch.instances?.length ?? 0),
      0,
    ),
    indicatorInstances: (runtime.sharedDetailBatches ?? []).reduce(
      (n, batch) => n + (batch.indicatorInstances?.length ?? 0),
      0,
    ),
    lamps: runtime.boardLights?.size ?? -1,
    lanKeys: runtime.lanPoolInstances?.size ?? -1,
    sockets: runtime.socketPoolInstances?.length ?? -1,
    placeholders: runtime.placeholderPool?.instances?.length ?? -1,
    atlasInstances: runtime.labelAtlas?.instances?.length ?? -1,
    atlasFreeCells: runtime.labelAtlas?.freeCells?.length ?? -1,
    groupChildren: runtime.group?.children?.length ?? -1,
    contentChildren: runtime.lodContent?.children?.length ?? -1,
    wireChildren: runtime.contentWireGroup?.children?.length ?? -1,
  }));
  const breakerSamples = (window.__rack3d.lastSceneDevices ?? [])
    .filter((device) => device.slug === "hd-breaker")
    .slice(0, 2)
    .map((device) => {
      const group = window.__rack3d.deviceModelGroups?.get(device.id);
      return {
        id: device.id,
        children: (group?.children ?? []).map((child) => ({
          type: child.type,
          deviceId: child.userData?.deviceId ?? null,
          pivot: child.userData?.simBreakerPivot === true,
          childCount: child.children?.length ?? 0,
          taggedChildren: (() => {
            let n = 0;
            child.traverse?.((o) => {
              if (typeof o.userData?.deviceId === "string") n++;
            });
            return n;
          })(),
        })),
      };
    });
  const lastSceneRacks = (window.__rack3d.lastSceneRacks ?? []).map((rack) => ({
    id: rack.id,
    devices: rack.devices?.length ?? -1,
    firstDevice: rack.devices?.[0]
      ? {
          id: rack.devices[0].id,
          slug: rack.devices[0].slug,
          position: rack.devices[0].position,
          containerId: rack.devices[0].containerId,
          cardSlotCol: rack.devices[0].cardSlotCol,
        }
      : null,
  }));
  return {
    setRacksCount: p.setRacksCount,
    warmCount: p.warmCount,
    warmLastMs: p.warmLastMs,
    warmTotalMs: p.warmTotalMs,
    warmSkipped: p.warmSkipped,
    renderCount: p.renderCount,
    renderPaused: p.renderPaused,
    pendingGpuReleases: p.pendingGpuReleases,
    deviceDeltaCount: p.deviceDeltaCount,
    rackDeltaCount: p.rackDeltaCount,
    deviceDeltaReject: p.deviceDeltaReject,
    buildDeviceReject: p.buildDeviceReject,
    rackDeltaReject: p.rackDeltaReject,
    deviceSlotDevices: p.deviceSlotDevices,
    deviceSlotCount: p.deviceSlotCount,
    plainMeshes: p.stats?.breakdown?.plainMeshes ?? null,
    instancingEnabled: p.instancingEnabled,
    runtimes,
    lastSceneRacks,
    breakerSamples,
  };
});
const result = {
  query: process.env.RACK3D_QUERY ?? "",
  actions: { add, remove, duplicateRack, duplicateDevice, deleteDevice },
  final,
  errors,
  assertions: {
    actionsApplied:
      add.actionResult !== null &&
      remove.actionResult === add.actionResult &&
      typeof duplicateRack.actionResult === "string" &&
      duplicateDevice.actionResult?.id !== null &&
      deleteDevice.actionResult === duplicateDevice.actionResult.id,
    rackDeltaZeroRebuild: [add, remove, duplicateRack].every(
      (a) =>
        a.setRacksDelta === 0 &&
        a.rackRebuildDelta === 0 &&
        a.rackDeltaEngine === 1 &&
        a.rebuilds.length <= 1 &&
        a.rebuilds.every((r) => r.fastPath === true),
    ) && final.rackDeltaCount === 3,
    deviceDeltaZeroRebuild: [duplicateDevice, deleteDevice].every(
      (a) =>
        a.setRacksDelta === 0 &&
        a.rackRebuildDelta === 0 &&
        a.rebuilds.length <= 1 &&
        a.rebuilds.every((r) => r.fastPath === true),
    ) &&
      final.deviceDeltaCount === 2 &&
      final.deviceDeltaReject === "" &&
      final.buildDeviceReject === "",
    deviceDeltaGpuStable: [duplicateDevice, deleteDevice].every(
      (a) => a.geometriesDelta === 0 && a.texturesDelta === 0,
    ),
    noRepeatedWarm: [
      add,
      remove,
      duplicateRack,
      duplicateDevice,
      deleteDevice,
    ].every((a) => a.warmDelta === 0 && a.warmLastMs === final.warmLastMs),
    renderResumed: [
      add,
      remove,
      duplicateRack,
      duplicateDevice,
      deleteDevice,
    ].every((a) => a.renderPaused === false && a.renderDelta > 0),
    noErrors: errors.length === 0,
    gpuReleasesDrained: final.pendingGpuReleases === 0,
    deviceSlotLedgerPopulated: final.deviceSlotDevices > 0 && final.deviceSlotCount > 0,
  },
};
result.ok = Object.values(result.assertions).every(Boolean);
console.log(JSON.stringify(result, null, 2));
await browser.close();
if (!result.ok) process.exitCode = 1;
