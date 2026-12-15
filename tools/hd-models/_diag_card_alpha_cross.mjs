/** 板卡动画跨机柜串扰诊断：文字图集 alpha、共享 detail alpha、背板材质透明度。 */
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import YAML from "yaml";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const BASE_URL = process.env.RACK3D_URL ?? "http://localhost:5183/";
const LAYOUT_ID = "diag-card-alpha-cross";
const base = YAML.parse(
  readFileSync("C:/Users/Administrator/Desktop/layout.rackula.yaml", "utf8"),
);

const makeRack = (id, name) => {
  const rack = JSON.parse(JSON.stringify(base.racks[0]));
  rack.id = id;
  rack.name = name;
  const bay = rack.devices.find((d) => d.device_type === "hd-frame-12u-bay");
  const cards = rack.devices.filter(
    (d) => d.container_id === bay.id && d.device_type.startsWith("hd-card-"),
  );
  bay.id = randomUUID();
  const chosen = cards.slice(0, 2);
  const keep = new Set([bay.id]);
  chosen.forEach((card, index) => {
    card.id = randomUUID();
    card.container_id = bay.id;
    card.slot_id = `slot-${index + 1}`;
    card.custom_fields = {
      ...(card.custom_fields ?? {}),
      simState: { ...(card.custom_fields?.simState ?? {}), removed: false },
    };
    keep.add(card.id);
  });
  rack.devices = [bay, ...chosen];
  return { rack, bayId: bay.id, cardIds: chosen.map((c) => c.id) };
};

const rackA = makeRack("rack-a", "机柜A");
const rackB = makeRack("rack-b", "机柜B");
const layout = {
  ...base,
  metadata: { ...base.metadata, id: LAYOUT_ID, name: "跨柜透明诊断" },
  racks: [rackA.rack, rackB.rack],
};
const workspace = {
  schemaVersion: 2,
  activeId: LAYOUT_ID,
  openTabs: [LAYOUT_ID],
  library: {
    [LAYOUT_ID]: {
      name: "跨柜透明诊断",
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
const toggle = page.locator('button:has-text("3D"), [aria-label*="3D"]');
if (await toggle.count()) await toggle.first().click();
await page.waitForFunction(
  () => window.__rack3d?.debugProbe?.().rendererReady === true,
  null,
  { timeout: 30000 },
);
await page.waitForTimeout(1200);

const sample = () =>
  page.evaluate(
    ({ a, b }) => {
      const inst = window.__rack3d;
      const readRack = (rackId, cardIds, bayId) => {
        const runtime = inst.racks.find((item) => item.id === rackId);
        if (!runtime) return null;
        const atlas = runtime.labelAtlas;
        const atlasByDevice = {};
        for (const instance of atlas.instances) {
          const alpha = atlas.alphaAttribute.getX(instance.index);
          (atlasByDevice[instance.deviceId] ??= []).push(+alpha.toFixed(3));
        }
        const sims = Object.fromEntries(
          cardIds.map((id) => {
            const state = runtime.simObjects.get(id);
            return [
              id,
              {
                fadeOpacity: +(state?.fadeOpacity ?? 1).toFixed(3),
                materialOpacity: +(state?.fadeMaterials?.[0]?.opacity ?? 1).toFixed(3),
                transparent: state?.fadeMaterials?.[0]?.transparent ?? null,
                fadeMaterialCount: state?.fadeMaterials?.length ?? 0,
                mergedMaterialCount: (state?.fadeMaterials ?? []).filter(
                  (material) => material.userData?.mergedVertexDetails === true,
                ).length,
                sharedAlphas: runtime.sharedDetailBatches
                  .flatMap((batch) =>
                    batch.instances
                      .filter((item) => item.deviceId === id)
                      .map((item) => +(batch.alphaAttribute?.getX(item.index) ?? 1).toFixed(3)),
                  ),
              },
            ];
          }),
        );
        let backplane = null;
        runtime.lodContent.traverse((object) => {
          if (object.userData?.deviceId !== bayId || !object.isMesh) return;
          const material = Array.isArray(object.material) ? object.material[0] : object.material;
          if (material?.color?.getHexString?.() !== "2e8b3d") return;
          backplane = {
            opacity: +material.opacity.toFixed(3),
            transparent: material.transparent,
          };
        });
        return {
          atlasByDevice,
          atlasMaterialOpacity: +atlas.material.opacity.toFixed(3),
          sims,
          backplane,
        };
      };
      return {
        rackA: readRack(a.rackId, a.cardIds, a.bayId),
        rackB: readRack(b.rackId, b.cardIds, b.bayId),
        probe: inst.debugProbe().racks.map((r) => ({ id: r.id, screenFraction: r.screenFraction })),
      };
    },
    {
      a: { rackId: rackA.rack.id, cardIds: rackA.cardIds, bayId: rackA.bayId },
      b: { rackId: rackB.rack.id, cardIds: rackB.cardIds, bayId: rackB.bayId },
    },
  );

const before = await sample();
await page.evaluate(
  async ({ rackId, deviceId }) => {
    const { getSelectionStore } = await import(
      "/src/lib/stores/selection.svelte.ts"
    );
    getSelectionStore().selectDevice(rackId, deviceId);
  },
  { rackId: rackA.rack.id, deviceId: rackA.cardIds[0] },
);
await page.waitForTimeout(200);
await page.evaluate(
  ({ rackId, deviceId }) => {
    const store = window.__diagLayoutStore;
    void store;
    window.dispatchEvent(
      new CustomEvent("rackula:diag-set-sim", { detail: { rackId, deviceId, removed: true } }),
    );
  },
  { rackId: rackA.rack.id, deviceId: rackA.cardIds[0] },
);
await page.evaluate(
  async ({ rackId, deviceId }) => {
    const { getLayoutStore } = await import("/src/lib/stores/layout.svelte.ts");
    const store = getLayoutStore();
    const device = store.racks
      .find((rack) => rack.id === rackId)
      ?.devices.find((item) => item.id === deviceId);
    if (!device) throw new Error("target card missing");
    store.setDeviceSimState(rackId, deviceId, {
      ...(device.custom_fields?.simState ?? {}),
      removed: true,
    });
  },
  { rackId: rackA.rack.id, deviceId: rackA.cardIds[0] },
);
await page.waitForTimeout(900);
const mid = await sample();
await page.waitForTimeout(1400);
const end = await sample();

const targetId = rackA.cardIds[0];
const otherId = rackB.cardIds[0];
const read = (phase, rackKey, deviceId) => {
  const rack = phase[rackKey];
  const sim = rack.sims[deviceId];
  const atlas = rack.atlasByDevice[deviceId] ?? [];
  const shared = sim.sharedAlphas;
  return {
    fade: sim.fadeOpacity,
    materialOpacity: sim.materialOpacity,
    transparent: sim.transparent,
    atlasMin: atlas.length ? Math.min(...atlas) : null,
    sharedMin: shared.length ? Math.min(...shared) : null,
    sharedMax: shared.length ? Math.max(...shared) : null,
    atlasMaterialOpacity: rack.atlasMaterialOpacity,
  };
};

const t0 = read(before, "rackA", targetId);
const t1 = read(mid, "rackA", targetId);
const t2 = read(end, "rackA", targetId);
const o1 = read(mid, "rackB", otherId);
const o2 = read(end, "rackB", otherId);
const near = (a, b, epsilon = 0.05) => Math.abs(a - b) <= epsilon;

// 目标板卡：文字 / 灯 / 共享 detail / 私有材质必须同一条 fade 曲线。
const targetFadeStarted = t0.fade > 0.95 && t1.fade > 0 && t1.fade < 0.95 && t2.fade <= 0.01;
const targetPrivateMaterialFade =
  near(t1.materialOpacity, t1.fade) &&
  t1.transparent === true &&
  t2.materialOpacity <= 0.02;
const targetSharedDetailFade =
  t0.sharedMin > 0.95 &&
  t1.sharedMin > 0 &&
  near(t1.sharedMin, t1.fade) &&
  near(t1.sharedMax, t1.fade) &&
  t2.sharedMin <= 0.01;
const targetTextFade =
  t0.atlasMin > 0.95 &&
  t1.atlasMin > 0 &&
  near(t1.atlasMin, t1.fade) &&
  t2.atlasMin <= 0.01;

// 未选中机柜：文字保持原色亮度，只有实体背景按整柜 5% 降透明。
const otherTextKeepsColour =
  o1.atlasMin >= 0.99 &&
  o2.atlasMin >= 0.99 &&
  o1.atlasMaterialOpacity >= 0.99 &&
  o2.atlasMaterialOpacity >= 0.99 &&
  o1.fade >= 0.99 &&
  o2.fade >= 0.99 &&
  o1.sharedMin >= 0.99 &&
  o2.sharedMin >= 0.99;
const otherBodyStillDimmed = o1.materialOpacity <= 0.06 && o2.materialOpacity <= 0.06;

const assertions = {
  targetFadeStarted,
  targetPrivateMaterialFade,
  targetSharedDetailFade,
  targetTextFade,
  otherTextKeepsColour,
  otherBodyStillDimmed,
  noPageErrors: errors.length === 0,
};
const ok = Object.values(assertions).every(Boolean);

const result = {
  ok,
  assertions,
  samples: {
    target: { before: t0, mid: t1, end: t2 },
    otherRack: { mid: o1, end: o2 },
  },
  errors,
  raw: { before, mid, end },
};
console.log(JSON.stringify(result, null, 2));
await browser.close();
if (!ok) process.exitCode = 1;
