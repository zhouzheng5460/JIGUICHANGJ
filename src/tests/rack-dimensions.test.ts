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

    it("draws the 2D cabinet to its physical aspect ratio (matches 3D)", () => {
      // U stack is height * U_HEIGHT_PX tall; width must keep widthMm / heightMm.
      const px = rackWidthPx(hd);
      expect(px).toBe(Math.round((74 * 22 * 815) / 2200));
      const drawnRatio = px / (74 * 22);
      expect(drawnRatio).toBeCloseTo(815 / 2200, 2);
    });

    it("is isotropic: horizontal px/mm equals vertical px/mm", () => {
      const pxPerMmX = rackWidthPx(hd) / rackWidthMm(hd);
      const pxPerMmY = (74 * 22) / rackHeightMm(hd);
      expect(pxPerMmX).toBeCloseTo(pxPerMmY, 2);
    });
  });

  describe("rackWidthPx regimes", () => {
    it("leaves legacy racks on the 19-inch reference scale", () => {
      expect(rackWidthPx({ width: 19, height: 42 })).toBe(220);
      expect(rackWidthPx({ width: 23, height: 42 })).toBe(
        Math.round((220 * 23 * 25.4) / (19 * 25.4)),
      );
    });

    it("keeps the legacy scale when only one physical dimension is declared", () => {
      // width_mm alone (no height_mm): vertical scale is still the standard U.
      expect(rackWidthPx({ width: 19, height: 74, width_mm: 815 })).toBe(
        Math.round((220 * 815) / (19 * 25.4)),
      );
      // height_mm alone (no width_mm): horizontal scale is still the 19" reference.
      expect(rackWidthPx({ width: 19, height: 74, height_mm: 2200 })).toBe(220);
    });

    it("ignores non-positive physical overrides", () => {
      expect(
        rackWidthPx({ width: 19, height: 74, width_mm: 0, height_mm: 2200 }),
      ).toBe(220);
      expect(
        rackWidthPx({ width: 19, height: 74, width_mm: 815, height_mm: -1 }),
      ).toBe(Math.round((220 * 815) / (19 * 25.4)));
    });
  });

  it("rejects non-positive overrides by falling back", () => {
    expect(rackWidthMm({ ...legacy19, width_mm: 0 })).toBeCloseTo(482.6, 4);
    expect(rackHeightMm({ ...legacy19, height_mm: -1 })).toBeCloseTo(42 * 44.45, 4);
  });
});
