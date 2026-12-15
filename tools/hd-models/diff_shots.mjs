/** 比较两张截图的像素差异（用于 GTAO 开关等 A/B 断言）。 */
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const [a, b] = process.argv.slice(2);

const browser = await chromium.launch({ executablePath: EDGE, headless: true });
const page = await browser.newPage();
const result = await page.evaluate(
  async ({ aB64, bB64 }) => {
    const load = (b64) =>
      new Promise((resolve) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.src = `data:image/png;base64,${b64}`;
      });
    const [ia, ib] = await Promise.all([load(aB64), load(bB64)]);
    const w = ia.width;
    const h = ia.height;
    const read = (img) => {
      const c = document.createElement("canvas");
      c.width = w;
      c.height = h;
      const ctx = c.getContext("2d");
      ctx.drawImage(img, 0, 0);
      return ctx.getImageData(0, 0, w, h).data;
    };
    const da = read(ia);
    const db = read(ib);
    let changed = 0;
    let sum = 0;
    let max = 0;
    for (let i = 0; i < da.length; i += 4) {
      const d =
        Math.abs(da[i] - db[i]) +
        Math.abs(da[i + 1] - db[i + 1]) +
        Math.abs(da[i + 2] - db[i + 2]);
      sum += d;
      if (d > 24) changed += 1;
      if (d > max) max = d;
    }
    const px = da.length / 4;
    return {
      size: `${w}x${h}`,
      changedPct: +((changed / px) * 100).toFixed(2),
      meanDiff: +(sum / px / 3).toFixed(3),
      maxDiff: max,
    };
  },
  {
    aB64: readFileSync(a).toString("base64"),
    bB64: readFileSync(b).toString("base64"),
  },
);
console.log(JSON.stringify(result, null, 2));
await browser.close();
