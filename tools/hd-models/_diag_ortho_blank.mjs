/** 诊断：默认正交模式下 3D 视窗无内容、透视正常。 */
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
import YAML from "yaml";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const BASE_URL =
  (process.env.RACK3D_URL ?? "http://localhost:5183/") +
  (process.env.RACK3D_QUERY ?? "");
const LAYOUT_ID = "diag-ortho-blank";
const base = YAML.parse(
  readFileSync("C:/Users/Administrator/Desktop/layout.rackula.yaml", "utf8"),
);
const source = JSON.parse(JSON.stringify(base.racks[0]));
const racks = [0, 1, 2].map((i) => ({
  ...JSON.parse(JSON.stringify(source)),
  id: `rack-${i}`,
  name: i === 0 ? "机柜" : `机柜（副本${i}）`,
  position: i,
}));
const layout = {
  ...base,
  metadata: { ...base.metadata, id: LAYOUT_ID, name: "正交空白诊断" },
  racks,
};
const workspace = {
  schemaVersion: 2,
  activeId: LAYOUT_ID,
  openTabs: [LAYOUT_ID],
  library: {
    [LAYOUT_ID]: {
      name: "正交空白诊断",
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
const errors = [];
page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
page.on("console", (m) => {
  if (m.type() === "error" || m.type() === "warning") {
    errors.push(`console:${m.type()}: ${m.text()}`);
  }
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
  // 按需渲染下静止态只有首帧，后续分段会显式触发重绘。
  () => (window.__rack3d?.debugProbe?.().renderCount ?? 0) > 0,
  null,
  { timeout: 30000 },
);
await page.waitForTimeout(1200);

const ortho = await page.evaluate(() => {
  const p = window.__rack3d.debugProbe(10, 10);
  return {
    camera: window.__rack3d.cameraStatus(),
    layersMask: window.__rack3d.camera.layers.mask,
    scenePassCameraCurrent:
      window.__rack3d.scenePass?.camera === window.__rack3d.camera,
    outlineCameraCurrent:
      window.__rack3d.outlineNode?.camera === window.__rack3d.camera,
    gtaoProjUniformMatches:
      window.__rack3d.gtaoNode?._cameraProjectionMatrix?.value ===
      window.__rack3d.camera?.projectionMatrix,
    gtaoProjElement0:
      window.__rack3d.gtaoNode?._cameraProjectionMatrix?.value?.elements?.[0] ??
      null,
    cameraProjElement0:
      window.__rack3d.camera?.projectionMatrix?.elements?.[0] ?? null,
    racks: p.racks.map((r) => ({
      id: r.id,
      groupX: r.groupX,
      fraction: r.screenFraction,
      lod: r.lodDetailVisible,
    })),
    stats: {
      visibleMeshes: p.stats?.visibleMeshes ?? null,
      drawCalls: p.stageCalls?.total ?? null,
      renderCount: p.renderCount,
    },
  };
});
await page.screenshot({ path: "_diag_ortho_blank.png" });

const roundTrip = await page.evaluate(async () => {
  const inst = window.__rack3d;
  inst.setCameraMode("perspective");
  await new Promise((r) => setTimeout(r, 400));
  inst.setCameraMode("ortho");
  await new Promise((r) => setTimeout(r, 700));
  const probe = document.createElement("canvas");
  probe.width = inst.canvas.width;
  probe.height = inst.canvas.height;
  probe.getContext("2d").drawImage(inst.canvas, 0, 0);
  return Array.from(
    probe
      .getContext("2d")
      .getImageData(Math.floor(inst.canvas.width / 2), Math.floor(inst.canvas.height / 2), 1, 1)
      .data,
  );
});
await page.screenshot({ path: "_diag_ortho_roundtrip.png" });

const renderTargetInfo = await page.evaluate(async () => {
  const inst = window.__rack3d;
  const rt = inst.scenePass.renderTarget;
  const size = { width: rt?.width ?? null, height: rt?.height ?? null };
  let sample = null;
  try {
    const pixels = await inst.renderer.readRenderTargetPixelsAsync(
      rt,
      Math.floor(size.width / 2),
      Math.floor(size.height / 2),
      1,
      1,
    );
    sample = Array.from(pixels ?? []);
  } catch (error) {
    sample = String(error);
  }
  return { size, sample, canvas: [inst.canvas.width, inst.canvas.height] };
});

const layerTrace = await page.evaluate(async () => {
  const inst = window.__rack3d;
  const original = inst.renderer.render.bind(inst.renderer);
  const trace = [];
  inst.renderer.render = (...args) => {
    const before = inst.renderer.info.render.drawCalls;
    const out = original(...args);
    if (args[0] === inst.scene) {
      trace.push({
        mask: inst.camera.layers.mask,
        cam: inst.camera === inst.simOrthoCamera ? "ortho" : "persp",
        calls: inst.renderer.info.render.drawCalls - before,
      });
    }
    return out;
  };
  inst.setGtaoEnabled(false);
  await new Promise((r) => setTimeout(r, 500));
  inst.setGtaoEnabled(true);
  await new Promise((r) => setTimeout(r, 500));
  inst.renderer.render = original;
  return trace.slice(-16);
});

const noGtao = await page.evaluate(async () => {
  const inst = window.__rack3d;
  inst.setGtaoEnabled(false);
  await new Promise((r) => setTimeout(r, 600));
  return { drawCalls: inst.debugProbe().stageCalls?.total ?? null };
});
await page.screenshot({ path: "_diag_ortho_no_gtao.png" });

const rebuildPost = await page.evaluate(async () => {
  const inst = window.__rack3d;
  inst.postProcessing.needsUpdate = true;
  await new Promise((r) => setTimeout(r, 600));
  const probe = document.createElement("canvas");
  probe.width = inst.canvas.width;
  probe.height = inst.canvas.height;
  probe.getContext("2d").drawImage(inst.canvas, 0, 0);
  return Array.from(
    probe
      .getContext("2d")
      .getImageData(Math.floor(inst.canvas.width / 2), Math.floor(inst.canvas.height / 2), 1, 1)
      .data,
  );
});
await page.screenshot({ path: "_diag_ortho_rebuild_post.png" });

const sceneOnly = await page.evaluate(async () => {
  const inst = window.__rack3d;
  const original = inst.postProcessing.outputNode;
  inst.postProcessing.outputNode = inst.scenePass.getTextureNode("output");
  inst.postProcessing.needsUpdate = true;
  await new Promise((r) => setTimeout(r, 600));
  const rt = inst.scenePass.renderTarget;
  const pixels = await inst.renderer.readRenderTargetPixelsAsync(
    rt,
    Math.floor(rt.width / 2),
    Math.floor(rt.height / 2),
    1,
    1,
  );
  const probe = document.createElement("canvas");
  probe.width = inst.canvas.width;
  probe.height = inst.canvas.height;
  probe.getContext("2d").drawImage(inst.canvas, 0, 0);
  const result = {
    drawCalls: inst.debugProbe().stageCalls?.total ?? null,
    rtPixel: Array.from(pixels ?? []),
    canvasPixel: Array.from(
      probe
        .getContext("2d")
        .getImageData(Math.floor(inst.canvas.width / 2), Math.floor(inst.canvas.height / 2), 1, 1)
        .data,
    ),
  };
  inst.postProcessing.outputNode = original;
  inst.postProcessing.needsUpdate = true;
  inst.setGtaoEnabled(true);
  await new Promise((r) => setTimeout(r, 300));
  return result;
});
await page.screenshot({ path: "_diag_ortho_scene_only.png" });

const rawRender = await page.evaluate(async () => {
  const inst = window.__rack3d;
  inst.renderPaused = true;
  inst.camera.layers.set(0);
  inst.renderer.render(inst.scene, inst.camera);
  await new Promise((r) => setTimeout(r, 400));
  const result = { drawCalls: inst.renderer.info.render.drawCalls };
  inst.renderPaused = false;
  return result;
});
await page.screenshot({ path: "_diag_ortho_raw.png" });

const manualPost = await page.evaluate(async () => {
  const inst = window.__rack3d;
  inst.renderPaused = true;
  inst.postProcessing.render();
  await new Promise((r) => setTimeout(r, 400));
  const probe = document.createElement("canvas");
  probe.width = inst.canvas.width;
  probe.height = inst.canvas.height;
  probe.getContext("2d").drawImage(inst.canvas, 0, 0);
  const result = {
    renderTarget: inst.renderer.getRenderTarget()?.constructor?.name ?? null,
    canvasPixel: Array.from(
      probe
        .getContext("2d")
        .getImageData(Math.floor(inst.canvas.width / 2), Math.floor(inst.canvas.height / 2), 1, 1)
        .data,
    ),
  };
  inst.renderPaused = false;
  return result;
});
await page.screenshot({ path: "_diag_ortho_manual_post.png" });

await page.evaluate(() => window.__rack3d.setCameraMode("perspective"));
await page.waitForTimeout(1200);
const perspective = await page.evaluate(() => {
  const p = window.__rack3d.debugProbe(10, 10);
  return {
    camera: window.__rack3d.cameraStatus(),
    layersMask: window.__rack3d.camera.layers.mask,
    scenePassCameraCurrent:
      window.__rack3d.scenePass?.camera === window.__rack3d.camera,
    outlineCameraCurrent:
      window.__rack3d.outlineNode?.camera === window.__rack3d.camera,
    gtaoProjUniformMatches:
      window.__rack3d.gtaoNode?._cameraProjectionMatrix?.value ===
      window.__rack3d.camera?.projectionMatrix,
    gtaoProjElement0:
      window.__rack3d.gtaoNode?._cameraProjectionMatrix?.value?.elements?.[0] ??
      null,
    cameraProjElement0:
      window.__rack3d.camera?.projectionMatrix?.elements?.[0] ?? null,
    racks: p.racks.map((r) => ({
      id: r.id,
      groupX: r.groupX,
      fraction: r.screenFraction,
      lod: r.lodDetailVisible,
    })),
    stats: {
      visibleMeshes: p.stats?.visibleMeshes ?? null,
      drawCalls: p.stageCalls?.total ?? null,
      renderCount: p.renderCount,
    },
  };
});
await page.screenshot({ path: "_diag_ortho_perspective.png" });

await page.evaluate(() => window.__rack3d.setCameraMode("ortho"));
await page.waitForTimeout(800);
const backToOrtho = await page.evaluate(() => ({
  camera: window.__rack3d.cameraStatus(),
  drawCalls: window.__rack3d.debugProbe().stageCalls?.total ?? null,
}));
await page.screenshot({ path: "_diag_ortho_back.png" });

console.log(
  JSON.stringify(
    { ortho, roundTrip, renderTargetInfo, layerTrace, noGtao, rebuildPost, sceneOnly, rawRender, manualPost, perspective, backToOrtho, errors },
    null,
    2,
  ),
);
await browser.close();
