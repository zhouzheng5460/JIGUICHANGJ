import { describe, it, expect } from "vitest";
import { canPlaceInSlot } from "$lib/utils/collision";
import { getStarterLibrary } from "$lib/data/starterLibrary";
import { railRoleOf } from "$lib/utils/hd-rail";
import { LayoutSchema } from "$lib/schemas";
import type { DeviceType, Slot } from "$lib/types";

function device(slug: string, category: DeviceType["category"]): DeviceType {
  return {
    slug,
    model: slug,
    manufacturer: "test",
    category,
    u_height: 2,
    slot_width: 1,
    is_full_depth: false,
    front_image: null,
    rear_image: null,
    interfaces: [],
  } as unknown as DeviceType;
}

function hdSlot(kind: "rail" | "bay" | "blank"): Slot {
  return {
    id: "slot-1",
    position: { row: 0, col: 0 },
    width_fraction: 0.125,
    height_units: 1,
    mountKind: kind,
  };
}

describe("HD layout frame slot compatibility", () => {
  const card = device("hd-card-16ch", "other");
  const breaker = device("hd-breaker", "power");

  it("bay accepts only board cards", () => {
    expect(canPlaceInSlot(card, hdSlot("bay"))).toBe(true);
    expect(canPlaceInSlot(breaker, hdSlot("bay"))).toBe(false);
  });

  it("rail and blank accept breakers but not cards", () => {
    expect(canPlaceInSlot(breaker, hdSlot("rail"))).toBe(true);
    expect(canPlaceInSlot(breaker, hdSlot("blank"))).toBe(true);
    expect(canPlaceInSlot(card, hdSlot("rail"))).toBe(false);
    expect(canPlaceInSlot(card, hdSlot("blank"))).toBe(false);
  });

  it("upstream slot rules are unchanged without mountKind", () => {
    const plain: Slot = {
      id: "s",
      position: { row: 0, col: 0 },
      width_fraction: 1,
      height_units: 1,
    };
    expect(canPlaceInSlot(device("1u", "server"), plain)).toBe(false); // 2U > 1U
    expect(canPlaceInSlot(device("1u", "server"), { ...plain, height_units: 2 })).toBe(true);
  });
});

describe("HD layout frame library definitions", () => {
  const lib = getStarterLibrary();

  it("bay 只有 12U（固定 12 列）；rail=1 整幅槽 / blank=8 列，6U 板卡坞不存在", () => {
    expect(lib.find((d) => d.slug === "hd-frame-6u-bay")).toBeUndefined();
    for (const u of [6, 12]) {
      // rail 不再按格子分列：整条导轨一个槽位，能放几个器件由器件实际宽度决定
      const expected = { rail: 1, blank: 8 } as const;
      for (const [kind, count] of Object.entries(expected)) {
        const frame = lib.find((d) => d.slug === `hd-frame-${u}u-${kind}`);
        expect(frame, `hd-frame-${u}u-${kind}`).toBeDefined();
        expect(frame!.u_height).toBe(u);
        expect(frame!.slots).toHaveLength(count);
        for (const [i, slot] of frame!.slots!.entries()) {
          expect(slot.mountKind).toBe(kind);
          expect(slot.height_units).toBe(1); // full frame height
          expect(slot.width_fraction).toBeCloseTo(1 / count);
          expect(slot.position.row).toBe(0);
          expect(slot.position.col).toBe(i);
        }
      }
    }
    const bay = lib.find((d) => d.slug === "hd-frame-12u-bay");
    expect(bay).toBeDefined();
    expect(bay!.u_height).toBe(12);
    expect(bay!.slots).toHaveLength(12);
    for (const [i, slot] of bay!.slots!.entries()) {
      expect(slot.mountKind).toBe("bay");
      expect(slot.width_fraction).toBeCloseTo(1 / 12);
      expect(slot.position.col).toBe(i);
    }
  });

  it("LayoutSchema accepts a board card in an HD bay slot (schema/store agree)", () => {
    const frame = lib.find((d) => d.slug === "hd-frame-12u-bay")!;
    const card = lib.find((d) => d.slug === "hd-card-16ch")!;
    const layout = {
      version: "26.9.0",
      name: "HD slot test",
      racks: [
        {
          id: "r1",
          name: "HD",
          height: 74,
          width: 19,
          desc_units: false,
          form_factor: "hd",
          starting_unit: 1,
          position: 0,
          devices: [
            {
              id: "frame",
              device_type: frame.slug,
              position: 6,
              face: "front",
              ports: [],
              auto_created: false,
            },
            {
              id: "card",
              device_type: card.slug,
              position: 0,
              face: "front",
              ports: [],
              container_id: "frame",
              slot_id: frame.slots![0].id,
              auto_created: false,
            },
          ],
        },
      ],
      device_types: [frame, card],
      settings: { display_mode: "label", show_labels_on_images: false },
      metadata: {
        id: "3f2504e0-4f89-11d3-9a0c-0305e82c3301",
        name: "HD slot test",
        schema_version: "1.1",
      },
    };
    const result = LayoutSchema.safeParse(layout);
    if (!result.success) {
      throw new Error(
        result.error.issues
          .map((i) => `${i.path.join(".")}: ${i.message}`)
          .join(" | "),
      );
    }
    expect(result.data.racks[0].devices).toHaveLength(2);
  });

  it("board cards expose hdLightCount through getStarterLibrary", () => {
    const expected: Record<string, number> = {
      "hd-card-16ch": 18,
      "hd-card-10ch": 12,
      // 网络板卡：RUN/ERR/ACT/SYNC/LINK1/LINK2 共 6 灯，LAN1/LAN2 是网口不是灯
      "hd-card-network": 6,
      "hd-card-comm-a": 7,
      "hd-card-comm-b": 7,
      "hd-card-analog": 2,
    };
    for (const [slug, count] of Object.entries(expected)) {
      const card = lib.find((d) => d.slug === slug);
      expect(card?.custom_fields?.hdLightCount, slug).toBe(count);
    }
  });

  it("导轨器件（空开/电源/大电源）带真实毫米尺寸与 allowRailMount", () => {
    const expected: Record<string, { wMM: number; hMM: number; heat: string }> = {
      "hd-breaker": { wMM: 35.9, hMM: 97.9, heat: "normal" },
      "hd-psu": { wMM: 40, hMM: 130, heat: "hot" },
      "hd-psu-large": { wMM: 132.2, hMM: 160.4, heat: "hot" },
    };
    for (const [slug, spec] of Object.entries(expected)) {
      const dev = lib.find((d) => d.slug === slug);
      expect(dev, slug).toBeDefined();
      expect(dev!.custom_fields?.allowRailMount, slug).toBe(true);
      expect(dev!.custom_fields?.rail?.wMM, slug).toBeCloseTo(spec.wMM, 1);
      expect(dev!.custom_fields?.rail?.hMM, slug).toBeCloseTo(spec.hMM, 1);
      expect(dev!.custom_fields?.rail?.heat, slug).toBe(spec.heat);
      // 板卡不能上导轨
      expect(canPlaceInSlot(lib.find((d) => d.slug === "hd-card-16ch")!, hdSlot("rail"))).toBe(
        false,
      );
    }
  });

  it("导轨首尾占位模块固定吸附到两端", () => {
    const first = lib.find((d) => d.slug === "hd-rail-first");
    const last = lib.find((d) => d.slug === "hd-rail-last");
    expect(first?.model).toBe("首个模块");
    expect(last?.model).toBe("末尾模块");
    expect(railRoleOf(first ?? null)).toBe("first");
    expect(railRoleOf(last ?? null)).toBe("last");
    expect(railRoleOf(lib.find((d) => d.slug === "hd-breaker") ?? null)).toBeNull();
  });
});
