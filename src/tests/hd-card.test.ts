import { describe, expect, it } from "vitest";
import {
  HD_CARD_WIDTH_MM,
  hdCardWidthMm,
  hdCardWidthPx,
} from "$lib/utils/hd-card";
import {
  countLightStates,
  demoLightStates,
  lightColourHex,
} from "$lib/telemetry/hd-lights";

describe("HD 板卡固定宽度", () => {
  it("列够宽时用固定物理宽度，不随列宽变胖", () => {
    expect(hdCardWidthMm(61.25)).toBe(HD_CARD_WIDTH_MM);
    expect(hdCardWidthMm(120)).toBe(HD_CARD_WIDTH_MM);
  });

  it("列比板卡窄时按列宽夹紧，绝不溢出槽位", () => {
    expect(hdCardWidthMm(33.5)).toBeCloseTo(33.5 * 0.92, 6);
    expect(hdCardWidthMm(33.5)).toBeLessThan(33.5);
  });

  it("2D：按 mm 换算成像素，同样受列宽夹紧", () => {
    // 49mm × 0.2336 px/mm ≈ 11.45px，列宽 13.8px 时不被夹
    expect(hdCardWidthPx(13.8, 0.2336)).toBeCloseTo(49 * 0.2336, 6);
    // 列只有 8px 时夹到 8 × 0.92
    expect(hdCardWidthPx(8, 0.2336)).toBeCloseTo(8 * 0.92, 6);
  });

  it("2D：没有 mm 换算时退回参考图比例", () => {
    expect(hdCardWidthPx(82, 0)).toBeCloseTo(82 * 0.805, 6);
    expect(hdCardWidthPx(0, 0.2)).toBe(0);
  });
});

describe("HD 板卡灯态演示图案", () => {
  it("同型号每次结果一致", () => {
    expect(demoLightStates("hd-card-16ch", 18)).toEqual(
      demoLightStates("hd-card-16ch", 18),
    );
  });

  it("4 个灯以上时四种状态都会出现", () => {
    for (const slug of [
      "hd-card-16ch",
      "hd-card-10ch",
      "hd-card-network",
      "hd-card-comm-a",
      "hd-card-comm-b",
      "hd-card-analog",
    ]) {
      const states = demoLightStates(slug, 18);
      expect(states).toHaveLength(18);
      for (const state of ["normal", "offline", "fault", "reconnecting"]) {
        expect(states).toContain(state);
      }
    }
  });

  it("灯数不足 4 时不强行凑齐", () => {
    expect(demoLightStates("hd-card-analog", 2)).toHaveLength(2);
  });

  it("各状态灯数统计与灯态一致", () => {
    const states = demoLightStates("hd-card-16ch", 18);
    const counts = countLightStates(states);
    expect(counts.normal + counts.offline + counts.fault + counts.reconnecting).toBe(18);
    expect(counts.normal).toBe(states.filter((s) => s === "normal").length);
  });

  it("灯态颜色是 #rrggbb", () => {
    expect(lightColourHex("normal")).toMatch(/^#[0-9a-f]{6}$/);
    expect(lightColourHex("fault")).toMatch(/^#[0-9a-f]{6}$/);
  });
});
