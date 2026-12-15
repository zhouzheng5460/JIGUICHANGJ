import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
import YAML from "yaml";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const URL = "http://localhost:5200/";
const id = "diag-door-close";
const base = YAML.parse(readFileSync("C:/Users/Administrator/Desktop/layout.rackula.yaml", "utf8"));
const rack = JSON.parse(JSON.stringify(base.racks[0]));
rack.id = "rack-0";
rack.name = "机柜";
const layout = { ...base, metadata: { ...base.metadata, id }, racks: [rack] };
const ws = { schemaVersion: 2, activeId: id, openTabs: [id], library: { [id]: { name: id, updatedAt: new Date().toISOString(), changesSinceExport: 0, hasEverExported: false, lastExportedAt: null, writeFailed: false, storageMode: "browser" } } };

const browser = await chromium.launch({ executablePath: EDGE, headless: true, args: ["--no-sandbox", "--disable-gpu-sandbox"] });
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 });
page.on("console", (m) => { if (m.type() === "error") console.log("CONSOLE", m.text()); });
page.on("pageerror", (e) => console.log("PAGEERROR", e.message));
await page.addInitScript(({ ws, body, id }) => {
  localStorage.setItem("Rackula:workspace", JSON.stringify(ws));
  localStorage.setItem(`Rackula:layout:${id}`, JSON.stringify({ layout: body }));
}, { ws, body: layout, id });
await page.goto(URL, { waitUntil: "domcontentloaded", timeout: 30000 });
await page.waitForTimeout(3500);
const toggle = page.locator('button:has-text("3D"), [aria-label*="3D"]');
console.log("TOGGLE", await toggle.count());
console.log("BUTTONS", await page.evaluate(() => Array.from(document.querySelectorAll("button")).slice(0, 30).map((b) => ({ text: b.textContent?.trim().slice(0, 40), label: b.getAttribute("aria-label") }))));
if (await toggle.count()) { await toggle.first().click(); }
await page.waitForTimeout(6000);

const read = () => page.evaluate(() => {
  const c = window.__rack3d;
  const r = c?.racks?.[0];
  const doors = (r?.doors ?? []).map((d) => ({
    face: d.face,
    current: +d.current.toFixed(3),
    target: +d.target.toFixed(3),
    closedAngle: d.closedAngle,
    openAngle: +d.openAngle.toFixed(3),
    pivotVisible: d.pivot.visible,
    leafCount: d.pivot.children.filter((o) => o.isMesh).length,
    leafVisible: d.pivot.children.filter((o) => o.isMesh).every((o) => o.visible),
    leaf0: (() => {
      const leaf = d.pivot.children.find((o) => o.isMesh && o.geometry.parameters?.width > 0.3);
      if (!leaf) return null;
      return {
        parentIsContentRoot: d.pivot.parent === r.lodContent,
    parentIsGroup: d.pivot.parent === r.group,
    parentType: d.pivot.parent?.type,
    materialColor: leaf.material?.color?.getHexString?.(),
        materialVisible: leaf.material?.visible,
        transparent: leaf.material?.transparent,
        opacity: leaf.material?.opacity,
        depthWrite: leaf.material?.depthWrite,
        side: leaf.material?.side,
        layers: leaf.layers.mask,
        frustumCulled: leaf.frustumCulled,
        scale: leaf.scale.toArray(),
      };
    })(),
  }));
  const probe = c?.debugProbe(450, 500);
  return {
    doors,
    selected: probe?.selectedRack,
    lodFar: probe?.racks?.[0]?.lodFar,
    lodVisible: probe?.racks?.[0]?.lodDetailVisible,
    mainCalls: probe?.stats?.mainCalls,
  };
});

console.log("INITIAL", JSON.stringify(await read(), null, 2));
await page.evaluate(() => { window.__rack3d.setSelectedRack("rack-0"); });
await page.waitForTimeout(700);
console.log("OPENED", JSON.stringify(await read(), null, 2));
await page.evaluate(() => { window.__rack3d.closeAllDoors(); window.__rack3d.resetView(); window.__rack3d.clearSelection(); });
await page.waitForTimeout(1400);
console.log("CLOSED", JSON.stringify(await read(), null, 2));
await page.screenshot({ path: "G:/Rackula-main/Rackula-main/_diag_door_closed.png" });
console.log("LEAF_WORLD", JSON.stringify(await page.evaluate(() => {
  const r = window.__rack3d?.racks?.[0];
  const out = [];
  r?.doors?.forEach((d) => {
    d.pivot.updateWorldMatrix(true, true);
    d.pivot.children.forEach((o) => {
      if (!o.isMesh) return;
      const v = new (window.__rack3d.racks[0].group.position.constructor)();
      o.getWorldPosition(v);
      out.push({ face: d.face, side: d.pivot.position.x, localX: +o.position.x.toFixed(3), world: v.toArray().map((n) => +n.toFixed(3)), geom: o.geometry.parameters?.width, visible: o.visible });
    });
  });
  return out;
}), null, 2));
await page.evaluate(() => window.__rack3d.setViewPreset("front"));
await page.waitForTimeout(1000);
await page.screenshot({ path: "G:/Rackula-main/Rackula-main/_diag_door_front.png" });
await page.evaluate(() => {
  const r = window.__rack3d.racks[0];
  for (const d of r.doors) {
    const leaf = d.pivot.children.find((o) => o.isMesh && o.geometry.parameters?.width > 0.3);
    if (leaf) leaf.material.color.setHex(0xff0000);
  }
  window.__rack3d.setRenderMode("solid");
});
await page.waitForTimeout(500);
await page.screenshot({ path: "G:/Rackula-main/Rackula-main/_diag_door_red.png" });
await browser.close();
