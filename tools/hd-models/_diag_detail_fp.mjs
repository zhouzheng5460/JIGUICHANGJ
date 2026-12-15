/** 临时诊断：统计板卡内 mergedDetail 的几何指纹分布，定位 108 件唯一几何的成因。 */
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
import YAML from "yaml";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const BASE_URL = process.env.RACK3D_URL ?? "http://localhost:5173/";
const base = YAML.parse(readFileSync("C:/Users/Administrator/Desktop/layout.rackula.yaml", "utf8"));
const rack = JSON.parse(JSON.stringify(base.racks[0]));
rack.id = "rack-0";
rack.name = "机柜";
const layout = { ...base, metadata: { ...base.metadata, id: "diag-fp", name: "指纹诊断" }, racks: [rack] };
const workspace = {
  schemaVersion: 2,
  activeId: "diag-fp",
  openTabs: ["diag-fp"],
  library: { "diag-fp": { name: "指纹诊断", updatedAt: new Date().toISOString(), changesSinceExport: 0, hasEverExported: false, lastExportedAt: null, writeFailed: false, storageMode: "browser" } },
};
const browser = await chromium.launch({ executablePath: EDGE, headless: true, args: ["--no-sandbox", "--disable-gpu-sandbox"] });
const page = await browser.newPage({ viewport: { width: 1200, height: 900 }, deviceScaleFactor: 1 });
page.setDefaultTimeout(15000);
await page.addInitScript(({ ws, body }) => {
  localStorage.setItem("Rackula:workspace", JSON.stringify(ws));
  localStorage.setItem("Rackula:layout:diag-fp", JSON.stringify({ layout: body }));
}, { ws: workspace, body: layout });
await page.goto(BASE_URL, { waitUntil: "domcontentloaded", timeout: 30000 });
await page.waitForTimeout(2000);
const toggle = page.locator('button:has-text("3D"), [aria-label*="3D"]');
if (await toggle.count()) await toggle.first().click();
await page.waitForFunction(() => window.__rack3d?.debugProbe?.().rendererReady === true, null, { timeout: 30000 });
await page.evaluate(() => window.__rack3d.openRackDoors("rack-0", "front"));
await page.waitForTimeout(1500);

const result = await page.evaluate(() => {
  const hash = (arr) => {
    let h = 0x811c9dc5;
    for (let i = 0; i < arr.length; i++) {
      h ^= Math.round(arr[i] * 1e5) | 0;
      h = Math.imul(h, 0x01000193);
    }
    return h >>> 0;
  };
  const rt = window.__rack3d.racks[0];
  const rows = [];
  rt.group.traverse((o) => {
    if (!o.isMesh || o.isInstancedMesh || o.userData?.mergedDetail !== true) return;
    const g = o.geometry;
    const pos = g.getAttribute("position");
    const col = g.getAttribute("color");
    const uv = g.getAttribute("uv");
    const nrm = g.getAttribute("normal");
    rows.push({
      deviceId: o.userData.deviceId,
      count: pos?.count ?? 0,
      posHash: hash(pos?.array ?? []),
      colHash: hash(col?.array ?? []),
      uvHash: hash(uv?.array ?? []),
      nrmHash: hash(nrm?.array ?? []),
      material: o.material?.uuid,
      vertexColors: o.material?.vertexColors === true,
      materialStandard: o.material?.isMeshStandardMaterial === true,
      materialTransparent: o.material?.transparent === true,
      materialMap: Boolean(o.material?.map),
      hasDeviceId: typeof o.userData?.deviceId === "string" && o.userData.deviceId.length > 0,
      bounds: (() => {
        g.computeBoundingBox();
        const b = g.boundingBox;
        return [b.min.toArray().map((n) => +n.toFixed(4)), b.max.toArray().map((n) => +n.toFixed(4))];
      })(),
      code: (window.__rack3d.lastSceneDevices ?? []).find((d) => d.id === o.userData.deviceId)?.hdCardCode ?? null,
      noInstancing: (() => {
        let n = o;
        while (n) {
          if (n.userData?.noInstancing === true) return true;
          n = n.parent;
        }
        return false;
      })(),
      normalizedPosHash: (() => {
        const arr = pos?.array ?? [];
        const min = [Infinity, Infinity, Infinity];
        const max = [-Infinity, -Infinity, -Infinity];
        for (let i = 0; i < arr.length; i += 3) {
          for (let k = 0; k < 3; k += 1) {
            const v = arr[i + k];
            if (v < min[k]) min[k] = v;
            if (v > max[k]) max[k] = v;
          }
        }
        const c = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
        const out = [];
        for (let i = 0; i < arr.length; i += 3) {
          out.push(arr[i] - c[0], arr[i + 1] - c[1], arr[i + 2] - c[2]);
        }
        return hash(out);
      })(),
    });
  });
  const grouped = {};
  for (const r of rows) {
    const key = `${r.posHash}:${r.colHash}:${r.uvHash}:${r.nrmHash}`;
    grouped[key] = (grouped[key] ?? 0) + 1;
  }
  return {
    total: rows.length,
    uniqueFull: Object.keys(grouped).length,
    uniqueByPos: new Set(rows.map((r) => r.posHash)).size,
    uniqueByNormalizedPos: new Set(rows.map((r) => r.normalizedPosHash)).size,
    withNoInstancing: rows.filter((r) => r.noInstancing).length,
    batchEligible: rows.filter((r) => r.materialStandard && !r.materialTransparent && !r.materialMap && r.hasDeviceId).length,
    byVertexColors: { true: rows.filter((r) => r.vertexColors).length, false: rows.filter((r) => !r.vertexColors).length },
    uniqueByCol: new Set(rows.map((r) => r.colHash)).size,
    uniqueByCount: new Set(rows.map((r) => r.count)).size,
    topGroups: Object.entries(grouped).sort((a, b) => b[1] - a[1]).slice(0, 12).map(([k, n]) => ({ key: k, n })),
    sample: rows.slice(0, 12).map((r) => ({ deviceId: r.deviceId, count: r.count, posHash: r.posHash, colHash: r.colHash, vertexColors: r.vertexColors, bounds: r.bounds, code: r.code, noInstancing: r.noInstancing, normalizedPosHash: r.normalizedPosHash })),
  };
});
console.log(JSON.stringify(result, null, 2));
await browser.close();
