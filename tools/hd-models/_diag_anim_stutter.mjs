/**
 * 诊断：板卡插拔 / 空开开关 / LAN 插拔动画的逐帧卡顿来源。
 * 采样帧间隔、renderFrame 与共享池 update* 的耗时，区分 CPU 重算和后处理成本。
 */
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
import YAML from "yaml";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const BASE_URL =
  (process.env.RACK3D_URL ?? "http://localhost:5183/") +
  (process.env.RACK3D_QUERY ?? "");
const LAYOUT_ID = "diag-anim-stutter";
const base = YAML.parse(
  readFileSync("C:/Users/Administrator/Desktop/layout.rackula.yaml", "utf8"),
);
const racks = ["rack-0", "rack-1", "rack-2"].map((id, i) => {
  const rack = JSON.parse(JSON.stringify(base.racks[0]));
  rack.id = id;
  rack.name = `机柜${i + 1}`;
  return rack;
});
const layout = {
  ...base,
  metadata: { ...base.metadata, id: LAYOUT_ID, name: "动画卡顿诊断" },
  racks,
};
const workspace = {
  schemaVersion: 2,
  activeId: LAYOUT_ID,
  openTabs: [LAYOUT_ID],
  library: {
    [LAYOUT_ID]: {
      name: "动画卡顿诊断",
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

await page.evaluate(() => {
  const inst = window.__rack3d;
  window.__diag = {
    phase: "idle",
    events: [],
    gaps: [],
    lastFrameAt: performance.now(),
  };
  const wrap = (name) => {
    const original = inst[name]?.bind(inst);
    if (!original) return;
    inst[name] = (...args) => {
      const start = performance.now();
      const value = original(...args);
      window.__diag.events.push({
        name,
        phase: window.__diag.phase,
        ms: +(performance.now() - start).toFixed(2),
      });
      return value;
    };
  };
  for (const name of [
    "stepSimAnimations",
    "updateLabelAtlasInstances",
    "updatePooledLights",
    "updateSocketPoolInstances",
    "updatePlaceholderPoolInstances",
    "updateSharedDetailInstances",
    "updateLanPoolInstances",
    "renderFrame",
    "applyRackOpacity",
    "refreshSelection",
  ]) {
    wrap(name);
  }
  const track = () => {
    const now = performance.now();
    window.__diag.gaps.push({
      phase: window.__diag.phase,
      ms: +(now - window.__diag.lastFrameAt).toFixed(2),
    });
    window.__diag.lastFrameAt = now;
    requestAnimationFrame(track);
  };
  requestAnimationFrame(track);
});

const targets = await page.evaluate(() => {
  const inst = window.__rack3d;
  const runtime = inst.racks[0];
  const cardId = [...runtime.simObjects].find(([, sim]) => sim.kind === "card")?.[0];
  const breakerId = [...runtime.simObjects].find(
    ([, sim]) => sim.kind === "breaker",
  )?.[0];
  const lanKey = [...runtime.lanPoolInstances.keys()][0];
  const lanDeviceId = lanKey?.slice(0, lanKey.indexOf(":"));
  const lanPort = lanKey?.slice(lanKey.indexOf(":") + 1);
  const [firstRuntime] = inst.racks;
  return {
    cardId,
    breakerId,
    lanDeviceId,
    lanPort,
    counts: {
      devices: (firstRuntime.cardLabels?.size ?? 0) + (firstRuntime.simObjects?.size ?? 0),
      detailInstances: firstRuntime.sharedDetailBatches?.reduce(
        (n, b) => n + b.instances.length,
        0,
      ),
      lampInstances: firstRuntime.boardLights?.size ?? 0,
      lanInstances: firstRuntime.lanPoolInstances?.size ?? 0,
      socketInstances: firstRuntime.socketPoolInstances?.length ?? 0,
      placeholderInstances: firstRuntime.placeholderPool?.instances?.length ?? 0,
      atlasInstances: firstRuntime.labelAtlas?.instances?.length ?? 0,
    },
  };
});

async function runPhase(name, states, duration) {
  await page.evaluate((phase) => {
    window.__diag.phase = phase;
  }, name);
  await page.evaluate((s) => window.__rack3d.setDeviceSimStates(s), states);
  await page.waitForTimeout(duration);
  return page.evaluate((phase) => {
    const events = window.__diag.events.filter((e) => e.phase === phase);
    const gaps = window.__diag.gaps.filter((g) => g.phase === phase && g.ms < 5000);
    const byName = new Map();
    for (const e of events) {
      const entry = byName.get(e.name) ?? { count: 0, totalMs: 0, maxMs: 0 };
      entry.count += 1;
      entry.totalMs += e.ms;
      entry.maxMs = Math.max(entry.maxMs, e.ms);
      byName.set(e.name, entry);
    }
    const sortedGaps = gaps.map((g) => g.ms).sort((a, b) => a - b);
    const p = (ratio) => sortedGaps[Math.floor((sortedGaps.length - 1) * ratio)] ?? 0;
    return {
      phase,
      frames: gaps.length,
      frameGapAvgMs: gaps.length
        ? +(gaps.reduce((n, g) => n + g.ms, 0) / gaps.length).toFixed(2)
        : 0,
      frameGapP50Ms: +p(0.5).toFixed(2),
      frameGapP95Ms: +p(0.95).toFixed(2),
      frameGapMaxMs: +p(1).toFixed(2),
      events: Object.fromEntries(
        [...byName.entries()].map(([key, value]) => [
          key,
          {
            count: value.count,
            totalMs: +value.totalMs.toFixed(2),
            maxMs: +value.maxMs.toFixed(2),
            avgMs: value.count ? +(value.totalMs / value.count).toFixed(2) : 0,
          },
        ]),
      ),
    };
  }, name);
}

const idle = await runPhase("idle", {}, 1000);
const cardOut = await runPhase(
  "card-out",
  { [targets.cardId]: { removed: true } },
  2300,
);
const cardIn = await runPhase(
  "card-in",
  { [targets.cardId]: { removed: false } },
  2300,
);
const breakerOff = await runPhase(
  "breaker-off",
  { [targets.breakerId]: { on: false } },
  1500,
);
const breakerOn = await runPhase(
  "breaker-on",
  { [targets.breakerId]: { on: true } },
  1500,
);
const lanOut = await runPhase(
  "lan-out",
  { [targets.lanDeviceId]: { lan: { [targets.lanPort]: false } } },
  2300,
);
const lanIn = await runPhase(
  "lan-in",
  { [targets.lanDeviceId]: { lan: { [targets.lanPort]: true } } },
  2300,
);

const animationPhases = { cardOut, cardIn, breakerOff, breakerOn, lanOut, lanIn };
const renderRatios = Object.fromEntries(
  Object.entries(animationPhases).map(([name, phase]) => [
    name,
    phase.frames > 0
      ? +((phase.events.renderFrame?.count ?? 0) / phase.frames).toFixed(3)
      : 0,
  ]),
);
const assertions = {
  renderEveryAnimationFrame: Object.values(renderRatios).every(
    (ratio) => ratio >= 0.75,
  ),
  stableFrameP95: Object.values(animationPhases).every(
    (phase) => phase.frameGapP95Ms <= 33,
  ),
  noBrowserErrors: errors.length === 0,
};
const result = {
  targets,
  phases: { idle, ...animationPhases },
  renderRatios,
  assertions,
  errors,
  ok: Object.values(assertions).every(Boolean),
};
console.log(JSON.stringify(result, null, 2));
await browser.close();
if (!result.ok) process.exitCode = 1;
