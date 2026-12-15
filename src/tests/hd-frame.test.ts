import { describe, it, expect } from "vitest";
import {
  isBeamUnit,
  overlapsBeam,
  beamHeightMm,
  isHdRack,
  DEFAULT_BAY_HEIGHT_U,
  BEAM_HEIGHT_U,
  computeBeamRanges,
  isBeamUnitFromFrames,
} from "$lib/utils/hd-frame";

describe("HD layout frame rules", () => {
  it("places 2U beams after each 6U bay", () => {
    expect(DEFAULT_BAY_HEIGHT_U).toBe(6);
    expect(BEAM_HEIGHT_U).toBe(2);
    // U1-6 = bay, U7-8 = beam, U9-14 = bay, U15-16 = beam
    for (const u of [1, 2, 3, 4, 5, 6, 9, 10, 11, 12, 13, 14]) {
      expect(isBeamUnit(u)).toBe(false);
    }
    for (const u of [7, 8, 15, 16, 23, 24]) {
      expect(isBeamUnit(u)).toBe(true);
    }
  });

  it("blocks ordinary devices overlapping a beam", () => {
    expect(overlapsBeam(1, 6)).toBe(false); // exact bay
    expect(overlapsBeam(7, 2)).toBe(true); // on beam
    expect(overlapsBeam(6, 3)).toBe(true); // straddles into beam
    expect(overlapsBeam(9, 6)).toBe(false); // second bay
  });

  it("exempts layout frames from beam blocking", () => {
    expect(overlapsBeam(1, 12, 6, true)).toBe(false);
  });

  it("returns physical beam height", () => {
    const unit = 2200 / 74;
    expect(beamHeightMm(unit)).toBeCloseTo((2200 / 74) * 2, 8);
  });

  it("generates a beam only in the 2U gap between two placed frames", () => {
    // One lone frame: no beam anywhere.
    expect(computeBeamRanges([{ bottomU: 1, heightU: 12 }])).toEqual([]);
    // Two 6U frames with a 2U gap at U7-8.
    const two = computeBeamRanges([
      { bottomU: 1, heightU: 6 },
      { bottomU: 9, heightU: 6 },
    ]);
    expect(two).toEqual([{ bottom: 7, top: 8 }]);
    expect(isBeamUnitFromFrames(7, two)).toBe(true);
    expect(isBeamUnitFromFrames(8, two)).toBe(true);
    expect(isBeamUnitFromFrames(6, two)).toBe(false);
    expect(isBeamUnitFromFrames(9, two)).toBe(false);
    // Gap too small or too large: no beam.
    expect(computeBeamRanges([
      { bottomU: 1, heightU: 6 },
      { bottomU: 8, heightU: 6 },
    ])).toEqual([]);
    expect(computeBeamRanges([
      { bottomU: 1, heightU: 6 },
      { bottomU: 12, heightU: 6 },
    ])).toEqual([]);
  });

  it("detects HD racks by form factor or custom height", () => {
    expect(isHdRack({ form_factor: "hd" })).toBe(true);
    expect(isHdRack({ height_mm: 2200 })).toBe(true);
    expect(isHdRack({ form_factor: "4-post-cabinet" })).toBe(false);
  });
});
