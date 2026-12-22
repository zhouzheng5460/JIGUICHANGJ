import { describe, it, expect } from "vitest";
import { DeviceCategorySchema } from "$lib/schemas";
import { getStarterLibrary } from "$lib/data/starterLibrary";
import {
  categoryOrder,
  filterProjectPaletteDevices,
  groupDevicesByCategory,
  groupProjectDevicesByType,
  PROJECT_DEFAULT_CATEGORY,
} from "$lib/utils/deviceFilters";

describe("DevicePalette category grouping", () => {
  it("categoryOrder is in sync with DeviceCategorySchema", () => {
    for (const cat of DeviceCategorySchema.options) {
      expect(categoryOrder).toContain(cat);
    }
    for (const cat of categoryOrder) {
      expect(DeviceCategorySchema.options).toContain(cat);
    }
    expect(categoryOrder.length).toBe(new Set(categoryOrder).size);
  });

  it("keeps only the HD bay/rail project devices", () => {
    const slugs = filterProjectPaletteDevices(getStarterLibrary())
      .map((device) => device.slug)
      .sort();

    expect(slugs).toEqual(
      [
        "hd-frame-12u-bay",
        "hd-frame-6u-rail",
        "hd-card-16ch",
        "hd-card-10ch",
        "hd-card-network",
        "hd-card-comm-a",
        "hd-card-comm-b",
        "hd-card-analog",
        "hd-breaker",
        "hd-psu",
        "hd-psu-large",
        "hd-rail-first",
        "hd-rail-last",
      ].sort(),
    );
    expect(slugs).not.toContain("1u-server");
    expect(slugs).not.toContain("1u-pdu");
  });

  it("hides empty categories by omitting them from the grouped map", () => {
    const categories = [
      ...groupDevicesByCategory(
        filterProjectPaletteDevices(getStarterLibrary()),
      ).keys(),
    ].sort();

    expect(categories).toEqual(["other", "power", "shelf"]);
    expect(PROJECT_DEFAULT_CATEGORY).toBe("power");
  });

  it("sub-divides mixed categories by HD device type and omits empty groups", () => {
    const groups = groupProjectDevicesByType(
      filterProjectPaletteDevices(getStarterLibrary()),
    );

    expect(groups.map((group) => group.id)).toEqual([
      "bay-frame",
      "rail-frame",
      "bay-card",
      "rail-device",
    ]);
    // eslint-disable-next-line no-restricted-syntax -- project palette contract: exactly six supported board-card types
    expect(
      groups.find((group) => group.id === "bay-card")?.devices,
    ).toHaveLength(6);
    // eslint-disable-next-line no-restricted-syntax -- project palette contract: breaker + small/large PSU + first/last rail module
    expect(
      groups.find((group) => group.id === "rail-device")?.devices,
    ).toHaveLength(5);
    expect(
      groupProjectDevicesByType([
        getStarterLibrary().find((d) => d.slug === "hd-card-16ch")!,
      ]).map((group) => group.id),
    ).toEqual(["bay-card"]);
  });
});
