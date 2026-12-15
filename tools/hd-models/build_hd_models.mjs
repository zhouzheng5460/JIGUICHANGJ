/**
 * HD cabinet static model builder (offline tool).
 *
 * Uses Forma (GPL-3.0) ONLY at build time to generate .glb assets.
 * Forma's WASM is NEVER bundled into the frontend — output GLBs are plain
 * data files, so the MIT-licensed app stays clean.
 *
 * Usage:
 *   node tools/hd-models/build_hd_models.mjs
 *
 * Requires network access on first run (npx downloads forma-3d WASM).
 */

import { execSync } from "node:child_process";
import { mkdirSync, writeFileSync, existsSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = resolve(HERE, "../../static/hd-models");
mkdirSync(OUT, { recursive: true });

/** Board card definitions: slug -> [label count, connector count] */
const CARDS = [
  ["hd-card-16ch", 18, 16],
  ["hd-card-10ch", 12, 10],
  ["hd-card-network", 8, 4],
  ["hd-card-comm-a", 7, 4],
  ["hd-card-comm-b", 7, 4],
  ["hd-card-analog", 2, 2],
];

function forma(pipe, args = []) {
  const input = resolve(HERE, "_tmp.forma");
  writeFileSync(input, pipe, "utf8");
  const cmd = [
    "npx -y forma-3d eval --scene --unit mm",
    ...args.map((a) => `"${a}"`),
    `"${input}"`,
  ].join(" ");
  execSync(cmd, { stdio: ["ignore", "inherit", "inherit"], cwd: HERE, shell: true });
}

/**
 * Board card: faceplate with handle, PCB body, ejector tabs and a row of
 * connector blocks. Unit is mm; model is centred around origin.
 */
function cardPipe(slug, lightCount, connectorCount) {
  return `
# ${slug}
face = box(30, 160, 4, at=(0,0,0))
  | bevel(all, 1.2, segs=1)
  | mat("faceplate", color=(0.36,0.40,0.45), metallic=0.45, roughness=0.42)

handle = box(4, 26, 6, at=(-17,0,0))
  | bevel(vertical, 1.0, segs=1)
  | mat("handle", color=(0.52,0.56,0.60), metallic=0.3, roughness=0.5)

pcb = box(26, 150, 1.6, at=(0,0,-3))
  | mat("pcb", color=(0.10,0.45,0.22), metallic=0.05, roughness=0.75)

ejector_top = box(3, 8, 5, at=(15, 72, 0))
  | mat("ejector", color=(0.28,0.30,0.34), metallic=0.4, roughness=0.5)
ejector_bot = box(3, 8, 5, at=(15, -72, 0))
  | mat("ejector", color=(0.28,0.30,0.34), metallic=0.4, roughness=0.5)

leds = box(1.6, 2.4, 1.0, at=(8, 0, 2.4))
  | pattern_linear(${Math.min(lightCount, 32)}, step=(0, 4.2, 0))
  | mat("led", color=(0.35,0.85,0.52), metallic=0.0, roughness=0.25)

connectors = box(2.2, 5, 2.5, at=(-8, 0, -4.4))
  | pattern_linear(${Math.min(connectorCount, 20)}, step=(0, 7.0, 0))
  | mat("connector", color=(0.72,0.74,0.78), metallic=0.25, roughness=0.6)
`;
}

/** Other HD structural parts. */
const PARTS = {
  "hd-breaker": `
body = box(18, 90, 62, at=(0,0,0)) | bevel(all, 1.5, segs=1)
  | mat("breaker", color=(0.88,0.88,0.86), metallic=0.02, roughness=0.65)
lever = box(6, 18, 8, at=(0,30,34))
  | mat("lever", color=(0.32,0.34,0.36), metallic=0.1, roughness=0.55)
mount = box(10, 6, 40, at=(0,0,-32)) | pattern_linear(2, step=(0,70,0))
  | mat("rail", color=(0.55,0.57,0.60), metallic=0.5, roughness=0.4)
`,
  "hd-power": `
body = box(40, 110, 115, at=(0,0,0)) | bevel(vertical, 2, segs=1)
  | mat("psu", color=(0.14,0.15,0.17), metallic=0.2, roughness=0.5)
terminal = box(24, 12, 8, at=(0,-45,60))
  | mat("terminal", color=(0.10,0.55,0.20), metallic=0.1, roughness=0.6)
  | pattern_linear(3, step=(0,0,0))
led = box(4, 3, 2, at=(12,40,58))
  | mat("led", color=(0.35,0.85,0.52), metallic=0.0, roughness=0.25)
`,
  "hd-rail": `
rail = box(6, 600, 20, at=(0,0,0)) | bevel(vertical, 1, segs=1)
  | mat("rail", color=(0.58,0.60,0.63), metallic=0.6, roughness=0.35)
hole = cyl(1.5, 22, at=(0,0,0)) | pattern_linear(30, step=(0,20,0))
  | mat("hole", color=(0.25,0.26,0.28), metallic=0.4, roughness=0.5)
`,
  "hd-crossbeam": `
beam = box(700, 60, 75, at=(0,0,0)) | bevel(vertical, 2, segs=1)
  | mat("beam", color=(0.42,0.45,0.49), metallic=0.5, roughness=0.45)
lip = box(700, 8, 12, at=(0,26,38))
  | mat("lip", color=(0.55,0.58,0.61), metallic=0.45, roughness=0.4)
`,
  "hd-bay-frame": `
frame = box(700, 540, 45, at=(0,0,0)) | bevel(vertical, 2, segs=1)
  | mat("frame", color=(0.48,0.50,0.54), metallic=0.45, roughness=0.45)
slot = box(50, 500, 3, at=(0,0,24)) | pattern_linear(12, step=(56,0,0))
  | mat("slot", color=(0.20,0.22,0.25), metallic=0.2, roughness=0.6)
`,
};

for (const [slug, lights, connectors] of CARDS) {
  const glb = resolve(OUT, `${slug}.glb`);
  if (existsSync(glb)) {
    console.log(`skip ${slug} (exists)`);
    continue;
  }
  console.log(`building ${slug} ...`);
  forma(cardPipe(slug, lights, connectors), ["--out", glb]);
}

for (const [slug, pipe] of Object.entries(PARTS)) {
  const glb = resolve(OUT, `${slug}.glb`);
  if (existsSync(glb)) {
    console.log(`skip ${slug} (exists)`);
    continue;
  }
  console.log(`building ${slug} ...`);
  forma(pipe, ["--out", glb]);
}

console.log("HD models ready in", OUT);
