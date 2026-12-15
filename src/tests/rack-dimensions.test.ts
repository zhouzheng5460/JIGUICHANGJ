import { describe, it, expect } from "vitest";
import {
  STANDARD_UNIT_MM,
  rackWidthMm,
  rackHeightMm,
  rackUnitMm,
  rackWidthMeters,
  rackWidthPx,
  formatWidthMm,
} from "$lib/three/rack-dimensions";

describe("rack physical dimensions", () => {
  const legacy19 = { width: 19 as const, height: 42 };

  it("falls back to the legacy inch enum when width_mm is absent", () => {
    expect(rackWidthMm(legacy19)).toBeCloseTo(482.6, 4);
    expect(formatWidthMm(legacy19)).toBe("482.6 mm");
  });

  it("uses width_mm as the authoritative value when present", () => {
    expect(rackWidthMm({ ...legacy19, width_mm: 815 })).toBe(815);
    expect(rackWidthMeters({ ...legacy19, width_mm: 815 })).toBeCloseTo(0.815, 6);
  });

  it("keeps the standard 44.45mm unit for legacy racks", () => {
    expect(STANDARD_UNIT_MM).toBe(44.45);
    expect(rackHeightMm(legacy19)).toBeCloseTo(42 * 44.45, 4);
    expect(rackUnitMm(legacy19)).toBeCloseTo(44.45, 6);
  });

  describe("HD cabinet (74U / 2200mm)", () => {
    const hd = { width: 19 as const, height: 74, width_mm: 815, height_mm: 2200 };

    it("computes an exact, non-rounded custom unit height", () => {
      const unit = rackUnitMm(hd);
      expect(unit).toBeCloseTo(2200 / 74, 10);
      expect(unit).not.toBe(29.73); // never the rounded literal
      expect(unit * 74).toBeCloseTo(2200, 8); // exact division round-trips
    });

    it("uses full physical dimensions", () => {
      expect(rackWidthMm(hd)).toBe(815);
      expect(rackHeightMm(hd)).toBe(2200);
    });

    it("scales 2D pixels from mm, not the legacy inch enum", () => {
      const hdPx = rackWidthPx(hd);
      const fake482 = rackWidthPx({ ...hd, width_mm: 482.6 });
      expect(hdPx).toBeGreaterThan(fake482);
    });
  });

  it("rejects non-positive overrides by falling back", () => {
    expect(rackWidthMm({ ...legacy19, width_mm: 0 })).toBeCloseTo(482.6, 4);
    expect(rackHeightMm({ ...legacy19, height_mm: -1 })).toBeCloseTo(42 * 44.45, 4);
  });
});
