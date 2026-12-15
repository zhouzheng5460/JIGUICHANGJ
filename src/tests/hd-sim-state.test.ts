import { describe, it, expect } from "vitest";
import type { DeviceType, PlacedDevice } from "$lib/types";
import {
  breakerIsOn,
  cardIsRemoved,
  lanActionLabel,
  lanIsPlugged,
  lanPortsOf,
  simActionLabel,
  simCapabilityOf,
  simStateLabel,
  simStateOf,
  simStatesEqual,
  toggleLanState,
  toggleSimState,
  withLanPlugged,
  withSimState,
} from "$lib/utils/hd-sim-state";

function device(
  slug: string,
  custom_fields?: Record<string, unknown>,
): PlacedDevice {
  return {
    id: `d-${slug}`,
    device_type: slug,
    position: 6,
    face: "front",
    custom_fields,
  } as PlacedDevice;
}

function type(slug: string, capability?: string): DeviceType {
  return {
    slug,
    model: slug,
    u_height: 1,
    is_full_depth: false,
    custom_fields: capability ? { simCapability: capability } : {},
  } as DeviceType;
}

describe("HD state injection model", () => {
  it("recognizes switch and insertion capabilities with slug fallback", () => {
    expect(simCapabilityOf(type("hd-breaker"))).toBe("switch");
    expect(simCapabilityOf(null, "hd-card-network")).toBe("insertion");
    expect(simCapabilityOf(type("custom", "insertion"))).toBe("insertion");
    expect(simCapabilityOf(type("hd-psu"))).toBe(null);
  });
  it("treats missing state as breaker on and card inserted", () => {
    expect(breakerIsOn(device("hd-breaker"))).toBe(true);
    expect(cardIsRemoved(device("hd-card-network"))).toBe(false);
    expect(simStateOf(device("hd-breaker", { simState: { on: false } }))).toEqual({
      on: false,
    });
  });
  it("toggles only the capability's own field", () => {
    expect(toggleSimState("switch", {})).toEqual({ on: false });
    expect(toggleSimState("switch", { on: false })).toEqual({ on: true });
    expect(toggleSimState("insertion", {})).toEqual({ removed: true });
    expect(toggleSimState("insertion", { removed: true })).toEqual({
      removed: false,
    });
  });
  it("preserves unrelated custom fields while writing sim state", () => {
    const original = device("hd-psu", { railXStartMM: 42.5 });
    const next = withSimState(original, { removed: true });
    expect(next.custom_fields).toEqual({
      railXStartMM: 42.5,
      simState: { removed: true },
    });
    expect(original.custom_fields).toEqual({ railXStartMM: 42.5 });
  });
  it("describes the next action, not the current state", () => {
    expect(simActionLabel("switch", { on: false })).toBe("合闸（开）");
    expect(simActionLabel("switch", {})).toBe("分闸（关）");
    expect(simActionLabel("insertion", { removed: true })).toBe("插入板卡");
    expect(simActionLabel("insertion", {})).toBe("拔出板卡");
    expect(simStateLabel("insertion", { removed: true })).toBe("已拔出");
    expect(simStateLabel("switch", { on: false })).toBe("关");
  });
  it("resolves RJ45 port labels from known board card types", () => {
    expect(lanPortsOf(null, "hd-card-network")).toEqual(["LAN1", "LAN2"]);
    expect(lanPortsOf(type("custom", "insertion"))).toEqual([]);
    expect(
      lanPortsOf({
        ...type("custom"),
        custom_fields: { lanPorts: ["A", "B", "C"] },
      }),
    ).toEqual(["A", "B", "C"]);
  });
  it("tracks each LAN cable independently without touching card state", () => {
    const original = device("hd-card-network");
    expect(lanIsPlugged(original, "LAN1")).toBe(true);
    const patch = toggleLanState(original, "LAN1");
    expect(patch).toEqual({ lan: { LAN1: false } });
    const unplugged = withSimState(original, patch);
    expect(simStateOf(unplugged)).toEqual({ lan: { LAN1: false } });
    expect(lanIsPlugged(unplugged, "LAN1")).toBe(false);
    expect(lanIsPlugged(unplugged, "LAN2")).toBe(true);

    const both = withSimState(
      unplugged,
      withLanPlugged(unplugged, "LAN2", false),
    );
    expect(simStateOf(both)).toEqual({ lan: { LAN1: false, LAN2: false } });
    expect(lanActionLabel("LAN1", true)).toBe("拔出网线 LAN1");
    expect(lanActionLabel("LAN1", false)).toBe("插入网线 LAN1");
    expect(simStatesEqual(simStateOf(both), { lan: { LAN1: false, LAN2: false } })).toBe(true);
    expect(simStatesEqual(simStateOf(both), { lan: { LAN1: false } })).toBe(false);
  });
});
