/**
 * 诊断：单柜 80 设备场景下 3D mesh 的构成，按设备 slug / 构件角色 / 材质分组，
 * 找出 draw call 的主要来源，为静态几何合并提供数据依据。
 */
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
import YAML from "yaml";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const URL = process.env.RACK3D_URL ?? "http://localhost:5200/";
const LAYOUT_ID = "diag-mesh";
const base = YAML.parse(readFileSync("C:/Users/Administrator/Desktop/layout.rackula.yaml", "utf8"));
const layout = {
  ...base,
  metadata: { ...base.metadata, id: LAYOUT_ID },
};
const workspace = {
  schemaVersion: 2, activeId: LAYOUT_ID, openTabs: [LAYOUT_ID],
  library: { [LAYOUT_ID]: { name: "diag", updatedAt: new Date().toISOString(), changesSinceExport: 0, hasEverExported: false, lastExportedAt: null, writeFailed: false, storageMode: "browser" } },
};

const browser = await chromium.launch({ executablePath: EDGE, headless: true, args: ["--no-sandbox", "--disable-gpu-sandbox"] });
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 2 });
page.setDefaultTimeout(8000);
await page.addInitScript(({ ws, body, id }) => {
  localStorage.setItem("Rackula:workspace", JSON.stringify(ws));
  localStorage.setItem(`Rackula:layout:${id}`, JSON.stringify({ layout: body }));
}, { ws: workspace, body: layout, id: LAYOUT_ID });
await page.goto(URL, { waitUntil: "domcontentloaded", timeout: 30000 });
await page.waitForTimeout(3500);
const toggle = page.locator('button:has-text("3D"), [aria-label*="3D"]');
if (await toggle.count()) { await toggle.first().click(); await page.waitForTimeout(3500); }

// 建 deviceId → slug 映射
const idToSlug = Object.fromEntries(base.racks[0].devices.map((d) => [d.id, d.device_type]));

const breakdown = await page.evaluate((map) => {
  const c = window.__rack3d;
  const bySlug = {};
  const byMaterial = {};
  const byRole = {};
  let totalMeshes = 0;
  let totalLeds = 0;
  c.racks[0].group.traverse((o) => {
    if (!o.isMesh) return;
    totalMeshes += 1;
    const slug = map[o.userData?.deviceId] ?? o.userData?.deviceId ?? "__none__";
    bySlug[slug] = (bySlug[slug] ?? 0) + 1;
    const m = o.material;
    const hex = m?.color ? `#${m.color.getHexString()}` : "none";
    byMaterial[hex] = (byMaterial[hex] ?? 0) + 1;
    // 构件角色：从 userData 推断
    let role = "other";
    for (const key of ["breakerIndicator", "bayHandleMount", "doorHandle", "cardLamp", "deviceLamp"]) {
      if (o.userData?.[key]) { role = key; break; }
    }
    byRole[role] = (byRole[role] ?? 0) + 1;
    if (hex === "#2fbf5a" || hex === "#50fa7b") totalLeds += 1;
  });
  // 每个设备的 mesh 明细（取一个典型设备）
  const perDevice = {};
  for (const [deviceId, slug] of Object.entries(map)) {
    if (perDevice[slug]) continue;
    let n = 0;
    c.racks[0].group.traverse((o) => {
      if (o.isMesh && o.userData?.deviceId === deviceId) n += 1;
    });
    if (n > 0) perDevice[slug] = n;
  }
  return { totalMeshes, bySlug, byMaterial, byRole, perDevice, totalLeds };
}, idToSlug);

// 排序输出
const sortObj = (o) => Object.fromEntries(Object.entries(o).sort((a, b) => b[1] - a[1]));
console.log(JSON.stringify({
  totalMeshes: breakdown.totalMeshes,
  bySlug: sortObj(breakdown.bySlug),
  perDeviceTypicalMeshCount: sortObj(breakdown.perDevice),
  byRole: sortObj(breakdown.byRole),
  topMaterials: Object.fromEntries(Object.entries(sortObj(breakdown.byMaterial)).slice(0, 25)),
  materialVariants: Object.keys(breakdown.byMaterial).length,
  totalLeds: breakdown.totalLeds,
}, null, 2));
await browser.close();
