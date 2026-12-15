/**
 * 第 18 轮验证（LOD 外观修正 + 开门互斥）：
 *  1. 相机拉远只隐藏柜内构件，门板和侧盖板仍是不透明外观；
 *  2. 柜门关闭时内部可隐藏，开门后恢复；
 *  3. 选中设备后隐藏只到机柜级：其他柜隐藏内部，当前柜内所有内容照常显示；
 *  4. 场景中开门互斥，打开一个柜门后其他柜门自动关闭。
 */
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
import YAML from "yaml";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const URL = process.env.RACK3D_URL ?? "http://localhost:5200/";
const LAYOUT_ID = "hd-r18-shell";
const RACK_COUNT = 8;

const base = YAML.parse(
  readFileSync("C:/Users/Administrator/Desktop/layout.rackula.yaml", "utf8"),
);
const racks = [];
for (let i = 0; i < RACK_COUNT; i += 1) {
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
const layout = {
  ...base,
  metadata: { ...base.metadata, id: LAYOUT_ID, name: "第18轮外观验证" },
  racks,
};
const workspace = {
  schemaVersion: 2,
  activeId: LAYOUT_ID,
  openTabs: [LAYOUT_ID],
  library: {
    [LAYOUT_ID]: {
      name: "第18轮外观验证",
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
    localStorage.setItem(`Rackula:layout:${id}`, JSON.stringify({ layout: body }));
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

// ---------- 1) 远景：内部隐藏，门板 / 侧盖仍可见且不透明 ----------
await page.evaluate(() => window.__rack3d?.resetView());
await page.waitForTimeout(1100);
const farShell = await page.evaluate(() => {
  const c = window.__rack3d;
  return (c?.racks ?? []).map((r) => ({
    id: r.id,
    interiorHidden: r.lodFar === true && r.lodContent?.visible === false,
    doorsVisible: r.doors?.every((d) => d.pivot?.visible === true) ?? false,
    doorsOutsideInterior:
      r.doors?.every((d) => d.pivot?.parent !== r.lodContent) ?? false,
    exteriorMinOpacity: Math.min(
      1,
      ...(r.exteriorMaterials ?? []).map((m) => m.opacity ?? 1),
    ),
    exteriorCount: r.exteriorMaterials?.length ?? 0,
  }));
});

// ---------- 2) 近景关门可隐藏内部，开门恢复 ----------
await page.evaluate(() => {
  window.__rack3d?.focusRack("rack-0");
  window.__rack3d?.closeAllDoors();
});
await page.waitForTimeout(1100);
const closedNear = await page.evaluate(() => {
  const r = window.__rack3d?.racks?.find((x) => x.id === "rack-0");
  return { hidden: r?.lodFar === true && r?.lodContent?.visible === false };
});
await page.evaluate(() => window.__rack3d?.openRackDoors("rack-0", "front"));
await page.waitForTimeout(600);
const openedNear = await page.evaluate(() => {
  const r = window.__rack3d?.racks?.find((x) => x.id === "rack-0");
  return { visible: r?.lodFar === false && r?.lodContent?.visible === true };
});

// ---------- 3) 选中设备：隐藏只到机柜级，同柜内容照常显示 ----------
const deviceState = await page.evaluate(() => {
  const c = window.__rack3d;
  const selectedId =
    (c?.deviceFaces?.keys ? Array.from(c.deviceFaces.keys())[0] : undefined) ??
    c?.lastSceneDevices?.find((d) => d.id.startsWith("card-0-"))?.id ??
    c?.debugProbe(800, 500)?.sceneDevices?.[0]?.id;
  if (!selectedId) return null;
  c.setSelectedDevice(selectedId);
  const rackStates = (c.racks ?? []).map((r) => {
    let visibleMeshes = 0;
    r.lodContent?.traverse((o) => {
      if (o.isMesh === true && o.visible === true) visibleMeshes += 1;
    });
    return {
      id: r.id,
      interiorVisible: r.lodContent?.visible === true,
      visibleMeshes,
    };
  });
  return {
    selectedId,
    rackStates,
    selectedRackVisible:
      rackStates.find((r) => r.id === "rack-0")?.interiorVisible === true,
    otherRacksHidden: rackStates
      .filter((r) => r.id !== "rack-0")
      .every((r) => !r.interiorVisible),
    selectedRackMeshCount:
      rackStates.find((r) => r.id === "rack-0")?.visibleMeshes ?? 0,
  };
});

// ---------- 4) 开门互斥：再开 rack-1 时 rack-0 自动关门 ----------
await page.evaluate(() => window.__rack3d?.setSelectedRack("rack-1"));
await page.waitForTimeout(600);
const doorMutex = await page.evaluate(() => {
  const c = window.__rack3d;
  const read = (rackId) => {
    const r = c?.racks?.find((x) => x.id === rackId);
    return (r?.doors ?? []).map((d) => ({
      face: d.face,
      open: Math.abs(d.target - d.openAngle) < Math.abs(d.target - d.closedAngle),
    }));
  };
  return { rack0: read("rack-0"), rack1: read("rack-1") };
});

const checks = {
  farHidesInterior: farShell.every((r) => r.interiorHidden),
  farKeepsExterior: farShell.every(
    (r) =>
      r.doorsVisible &&
      r.doorsOutsideInterior &&
      r.exteriorCount >= 3 &&
      r.exteriorMinOpacity > 0.95,
  ),
  closedDoorsHideInterior: closedNear.hidden === true,
  openDoorsRestoreInterior: openedNear.visible === true,
  selectionIsRackLevel:
    deviceState?.selectedRackVisible === true &&
    deviceState?.otherRacksHidden === true &&
    deviceState.selectedRackMeshCount > 50,
  doorMutualExclusive:
    doorMutex.rack1.some((d) => d.open) && doorMutex.rack0.every((d) => !d.open),
  noConsoleErrors: errors.length === 0,
};

console.log(
  JSON.stringify(
    {
      checks,
      farShellSample: farShell.slice(0, 3),
      closedNear,
      openedNear,
      deviceState: deviceState
        ? {
            selectedId: deviceState.selectedId,
            selectedRackVisible: deviceState.selectedRackVisible,
            otherRacksHidden: deviceState.otherRacksHidden,
            selectedRackMeshCount: deviceState.selectedRackMeshCount,
            rackStates: deviceState.rackStates.slice(0, 3),
          }
        : null,
      doorMutex,
      errors: errors.slice(0, 10),
    },
    null,
    2,
  ),
);
await browser.close();
