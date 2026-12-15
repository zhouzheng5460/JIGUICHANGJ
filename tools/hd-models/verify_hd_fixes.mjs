/**
 * Verify the two reported HD bugs are fixed in the real UI:
 *  1) switching form factor to hd applies 74U / 815mm / double-door defaults
 *  2) layout-frame slot outlines stay inside the frame, and cards can drop in
 */
import { chromium } from "playwright-core";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const URL = process.env.RACK3D_URL ?? "http://127.0.0.1:5200/";

function makeLayout(seed) {
  const kind = seed.split("-").pop();
  return {
    version: "26.9.0",
    name: "HD 修复验证",
    racks: [
      {
        id: "hd-rack-1",
        name: "HD 测试柜",
        height: 74,
        width: 19,
        width_mm: 815,
        height_mm: 2200,
        door_type: "double",
        desc_units: false,
        show_rear: true,
        form_factor: "hd",
        starting_unit: 1,
        position: 0,
        depth_mm: 753,
        devices: [
          {
            id: "frame-bay",
            device_type: seed,
            position: 6, // U1 = 6 internal units
            face: "front",
            ports: [],
            auto_created: false,
          },
          {
            id: "card-1",
            device_type: kind === "bay" ? "hd-card-16ch" : "hd-breaker",
            position: 0,
            face: "front",
            ports: [],
            container_id: "frame-bay",
            slot_id: "slot-1",
            auto_created: false,
          },
        ],
      },
    ],
    device_types: [
      {
        slug: `hd-frame-12u-${kind}`, model: "HD 12U 布局架", u_height: 12,
        category: "shelf", subdevice_role: "parent", is_full_depth: false,
        colour: "#4a7a8a",
        slots: Array.from({ length: kind === "bay" ? 12 : kind === "rail" ? 4 : 8 }, (_, i) => ({
          id: `slot-${i + 1}`, name: `安装位 ${i + 1}`,
          position: { row: 0, col: i },
          width_fraction: 1 / (kind === "bay" ? 12 : kind === "rail" ? 4 : 8),
          height_units: 1, mountKind: kind,
        })),
      },
      {
        slug: "hd-breaker", model: "HD 空开", u_height: 1,
        category: "power", is_full_depth: false, colour: "#8a7a4a",
      },
      {
        slug: "hd-card-16ch", model: "16 通道板卡", u_height: 2,
        category: "other", subdevice_role: "child", is_full_depth: false,
        colour: "#4a7a8a", custom_fields: { hdLightCount: 18 },
      },
    ],
    settings: { display_mode: "label", show_labels_on_images: false },
    metadata: { id: "3f2504e0-4f89-11d3-9a0c-0305e82c3301", name: "HD 修复验证", schema_version: "1.1" },
  };
}

function makeWorkspace() {
  return {
    schemaVersion: 2,
    activeId: "hd-fix",
    openTabs: ["hd-fix"],
    library: {
      "hd-fix": {
        name: "HD 修复验证",
        updatedAt: new Date().toISOString(),
        changesSinceExport: 0,
        hasEverExported: false,
        lastExportedAt: null,
        writeFailed: false,
        storageMode: "browser",
      },
    },
  };
}

async function run(kind) {
  const layout = makeLayout(`hd-frame-12u-${kind}`);
  const browser = await chromium.launch({
    executablePath: EDGE,
    headless: true,
    args: ["--no-sandbox", "--disable-gpu-sandbox"],
  });
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  page.setDefaultTimeout(3000);
  const errors = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  page.on("pageerror", (e) => errors.push("PAGEERROR: " + e.message));

  await page.addInitScript(
    ({ ws, body }) => {
      localStorage.setItem("Rackula:workspace", JSON.stringify(ws));
      localStorage.setItem("Rackula:layout:hd-fix", JSON.stringify({ layout: body }));
    },
    { ws: makeWorkspace(), body: layout },
  );

  await page.goto(URL, { waitUntil: "domcontentloaded", timeout: 30000 });
  await page.waitForTimeout(1200);

  const diag = {
    body: (await page.locator("body").innerText()).slice(0, 260),
    ls: await page.evaluate(() => ({
      ws: localStorage.getItem("Rackula:workspace"),
      layout: (localStorage.getItem("Rackula:layout:hd-fix") || "").slice(0, 200),
    })),
  };
  const bodyText = await page.locator("body").innerText();
  const canvasArea = bodyText.slice(-400).replace(/\n/g, " | ");
  console.log("BODY_TAIL:", canvasArea);
  console.log("STORED_DEVICES:", await page.evaluate(() => {
    const raw = localStorage.getItem("Rackula:layout:hd-fix");
    if (!raw) return "none";
    const o = JSON.parse(raw);
    return JSON.stringify(o.layout?.racks?.[0]?.devices ?? []).slice(0, 500);
  }));
  console.log("RACK_DEVICE_NODES:", await page.locator(".rack-device").count());
  // Click the layout-frame device to reveal its slot grid (shown when selected)
  const frameNode = page.locator(".rack-device").first();
  if (await frameNode.count()) {
    const fb = await frameNode.boundingBox();
    if (fb) await page.mouse.click(fb.x + fb.width / 2, fb.y + fb.height / 2);
    await page.waitForTimeout(400);
  }
  const frameBox = await frameNode.boundingBox().catch(() => null);
  if (frameBox) {
    await page.screenshot({
      path: `C:/Users/Administrator/AppData/Local/Temp/hd_bay_reference_v3.png`,
      clip: {
        x: Math.max(0, frameBox.x - 30),
        y: Math.max(0, frameBox.y - 10),
        width: Math.min(frameBox.width + 60, 600),
        height: Math.min(frameBox.height + 20, 400),
      },
    });
  }
  const slots = page.locator(".container-slot");
  const n = await slots.count();
  const boxes = [];
  for (let i = 0; i < Math.min(n, 20); i++) {
    const b = await slots.nth(i).boundingBox();
    if (b) boxes.push({ x: +b.x.toFixed(1), y: +b.y.toFixed(1), w: +b.width.toFixed(1), h: +b.height.toFixed(1) });
  }
  const svgCount = await page.locator("svg.rack-svg").count();
  const svgBox = svgCount ? await page.locator("svg.rack-svg").first().boundingBox().catch(() => null) : null;
  const slotNumbersBeforeSelect = await page.locator(".bay-slot-number").count();
  const slotNumbers = await page.locator(".bay-slot-number").allTextContents();
  const emptyHints = await page.locator(".bay-slot-empty").count();
  const verticalText = await page.locator(".card-vertical-label").count();
  const bayWellCells = await page.locator(".bay-well-cell").count();
  const bayWellFrame = await page.locator(".bay-well-frame").count();
  const childCount = await page.locator(".container-child").count();
  const childBox = childCount ? await page.locator(".container-child").first().boundingBox() : null;
  const childLabel = childCount ? await page.locator(".container-child text").first().textContent() : null;

  // Select the rack so the edit panel shows its properties
  if (await page.locator(".rack-container").count()) {
    await page.locator(".rack-container").first().click({ position: { x: 5, y: 5 } }).catch(() => {});
  }
  await page.waitForTimeout(400);
  const val = async (sel) => (await page.locator(sel).count()) ? page.locator(sel).inputValue().catch(() => null) : null;
  const panel = {
    width: await val("#rack-width"),
    height: await val("#rack-height"),
    door: await val("#rack-door-type"),
    form: await val("#rack-form-factor"),
  };

  // Switch form factor away and back to hd to test the auto-default handler
  if (await page.locator("#rack-form-factor").count()) {
    await page.locator("#rack-form-factor").selectOption("4-post").catch(() => {});
    await page.waitForTimeout(300);
    await page.locator("#rack-form-factor").selectOption("hd").catch(() => {});
    await page.waitForTimeout(400);
  }
  const afterSwitch = {
    width: await val("#rack-width"),
    height: await val("#rack-height"),
    door: await val("#rack-door-type"),
  };

  console.log(
    JSON.stringify(
      {
        kind,
        slots: n,
        boxes,
        svgHeight: svgBox ? +svgBox.height.toFixed(1) : null,
        slotNumbersBeforeSelect,
        slotNumbers: slotNumbers.slice(0, 12),
        emptyHints,
        verticalText,
        bayWellCells,
        bayWellFrame,
        childCount,
        childBox: childBox ? { x: +childBox.x.toFixed(1), y: +childBox.y.toFixed(1), w: +childBox.width.toFixed(1), h: +childBox.height.toFixed(1) } : null,
        childLabel,
        panel,
        afterSwitch,
        errors: errors.slice(0, 8),
      },
      null,
      2,
    ),
  );
  await browser.close();
}

await run(process.env.HD_KIND ?? "bay");
