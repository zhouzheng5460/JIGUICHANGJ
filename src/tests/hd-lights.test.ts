import { describe, it, expect } from "vitest";
import {
  BOARD_CARD_TYPES,
  LIGHT_APPEARANCE,
  lightStateFromValue,
  findBoardCardType,
} from "$lib/telemetry/hd-lights";

describe("HD board card lights", () => {
  it("contains exactly six card types from the reference images", () => {
    expect(BOARD_CARD_TYPES).toHaveLength(6);
    expect(BOARD_CARD_TYPES.map((c) => c.slug)).toEqual([
      "hd-card-16ch",
      "hd-card-10ch",
      "hd-card-network",
      "hd-card-comm-a",
      "hd-card-comm-b",
      "hd-card-analog",
    ]);
  });

  it("matches the light counts of the six types", () => {
    expect(findBoardCardType("hd-card-16ch")?.lights).toHaveLength(18); // RUN/ERR + CH1-16
    expect(findBoardCardType("hd-card-10ch")?.lights).toHaveLength(12);
    // 网络板卡：RUN/ERR/ACT/SYNC/LINK1/LINK2 共 6 灯；LAN1/LAN2 是 RJ45 网口，不是灯
    expect(findBoardCardType("hd-card-network")?.lights).toHaveLength(6);
    expect(findBoardCardType("hd-card-network")?.lanPorts).toEqual(["LAN1", "LAN2"]);
    expect(findBoardCardType("hd-card-comm-b")?.lights).toHaveLength(7); // TRXC
    expect(findBoardCardType("hd-card-analog")?.lights).toHaveLength(2);
  });

  it("gives every board-card type a distinct default body colour", () => {
    const colours = BOARD_CARD_TYPES.map((c) => c.colour);
    expect(colours.every((colour) => /^#[0-9a-f]{6}$/i.test(colour))).toBe(true);
    expect(new Set(colours).size).toBe(BOARD_CARD_TYPES.length);
  });

  it("maps the four required states with correct blink behaviour", () => {
    expect(LIGHT_APPEARANCE.normal.colour).toBe(0x3ddc84);
    expect(LIGHT_APPEARANCE.normal.blinkHz).toBe(0);
    expect(LIGHT_APPEARANCE.offline.colour).toBe(0x6b7280);
    expect(LIGHT_APPEARANCE.fault.colour).toBe(0xe05252);
    expect(LIGHT_APPEARANCE.fault.blinkHz).toBe(2);
    expect(LIGHT_APPEARANCE.reconnecting.colour).toBe(0x3ddc84);
    expect(LIGHT_APPEARANCE.reconnecting.blinkHz).toBe(1);
  });

  it("derives state from telemetry values", () => {
    expect(lightStateFromValue("running")).toBe("normal");
    expect(lightStateFromValue(true)).toBe("normal");
    expect(lightStateFromValue(0)).toBe("offline");
    expect(lightStateFromValue("故障")).toBe("fault");
    expect(lightStateFromValue("reconnecting")).toBe("reconnecting");
    expect(lightStateFromValue(undefined)).toBe("offline");
  });
});
