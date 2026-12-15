/**
 * HD board-card light models and status mapping.
 *
 * Six card types derived from the reference images. Each card declares its
 * labelled lights in order; each light can be bound to an independent
 * telemetry point. Four visual states are supported:
 *   green solid    = normal
 *   grey / off     = offline
 *   red blinking   = fault / alarm
 *   green blinking = reconnecting
 *
 * This module is part of our own code (not upstream Rackula).
 */

export type LightState = "normal" | "offline" | "fault" | "reconnecting";

/** Visual appearance for a light state (used by both 2D and 3D). */
export interface LightAppearance {
  colour: number;
  blinkHz: number; // 0 = solid
}

export const LIGHT_APPEARANCE: Record<LightState, LightAppearance> = {
  normal: { colour: 0x3ddc84, blinkHz: 0 },
  offline: { colour: 0x6b7280, blinkHz: 0 },
  fault: { colour: 0xe05252, blinkHz: 2 },
  reconnecting: { colour: 0x3ddc84, blinkHz: 1 },
};

/** Map a raw telemetry value to a light state. */
export function lightStateFromValue(value: number | string | boolean | undefined): LightState {
  if (value === undefined || value === null || value === "") return "offline";
  if (typeof value === "boolean") return value ? "normal" : "offline";
  const v = String(value).trim().toLowerCase();
  if (["fault", "alarm", "crit", "error", "故障", "报警"].includes(v)) return "fault";
  if (["reconnect", "reconnecting", "linking", "重连"].includes(v)) return "reconnecting";
  if (["off", "offline", "down", "离线", "停止"].includes(v)) return "offline";
  if (["on", "online", "ok", "up", "run", "running", "正常", "运行"].includes(v)) return "normal";
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? "normal" : "offline";
}

/** A single labelled light on a board card. */
export interface BoardLight {
  id: string;
  label: string;
  /** Optional telemetry point id this light is bound to. */
  pointId?: string;
  state?: LightState;
}

/** Definition of one of the six board-card types. */
export interface BoardCardType {
  slug: string;
  model: string;
  /** Short code printed on the card's front panel (3D annotation). */
  code: string;
  /** 默认机身色（2D / 3D 共用）。不同板卡用不同色系区分型号。 */
  colour: string;
  lights: BoardLight[];
  /** Number of DB-style connectors on the rear panel (from reference images). */
  connectorCount: number;
  /** Front-panel RJ45 ports, labelled in order (network cards only). */
  lanPorts?: string[];
}

function lights(labels: string[]): BoardLight[] {
  return labels.map((label, i) => ({ id: `l${i + 1}`, label }));
}

function channelLights(count: number): string[] {
  return ["RUN", "ERR", ...Array.from({ length: count }, (_, i) => `CH${i + 1}`)];
}

export const BOARD_CARD_TYPES: BoardCardType[] = [
  {
    slug: "hd-card-16ch",
    code: "16CH",
    colour: "#5a78b8",
    model: "16 通道板卡",
    lights: lights(channelLights(16)),
    connectorCount: 16,
  },
  {
    slug: "hd-card-10ch",
    code: "10CH",
    colour: "#4c8f83",
    model: "10 通道板卡",
    lights: lights(channelLights(10)),
    connectorCount: 10,
  },
  {
    slug: "hd-card-network",
    code: "NET",
    colour: "#8a6bb0",
    lanPorts: ["LAN1", "LAN2"],
    model: "网络板卡",
    // LAN1 / LAN2 是前面板上的 RJ45 网口（见 lanPorts），不是指示灯
    lights: lights(["RUN", "ERR", "ACT", "SYNC", "LINK1", "LINK2"]),
    connectorCount: 4,
  },
  {
    slug: "hd-card-comm-a",
    code: "COM-A",
    colour: "#a98452",
    model: "通信板卡 A",
    lights: lights(["RUN", "ERR", "ACT", "LINK1", "LINK2", "DATA1", "DATA2"]),
    connectorCount: 4,
  },
  {
    slug: "hd-card-comm-b",
    code: "TRXC",
    colour: "#9873a8",
    model: "通信板卡 B (TRXC)",
    lights: lights(["RUN", "ERR", "TRXC", "LINK1", "LINK2", "DATA1", "DATA2"]),
    connectorCount: 4,
  },
  {
    slug: "hd-card-analog",
    code: "AN",
    colour: "#6b7690",
    model: "模拟量板卡",
    lights: lights(["2AN", "ERR"]),
    connectorCount: 2,
  },
];

export function findBoardCardType(slug: string): BoardCardType | undefined {
  return BOARD_CARD_TYPES.find((c) => c.slug === slug);
}

/**
 * Deterministic demo pattern for one card type.
 *
 * Until a light is bound to a telemetry point there is no real state, and a
 * card whose lamps are all one colour hides the four-state styling. This
 * seeds a stable mix (green / grey / red / blinking green) per card slug so
 * every card type shows all four appearances, and the same card always looks
 * the same across rebuilds.
 */
export function demoLightStates(slug: string, count: number): LightState[] {
  let hash = 2166136261;
  for (let i = 0; i < slug.length; i += 1) {
    hash ^= slug.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  const states: LightState[] = [];
  for (let i = 0; i < count; i += 1) {
    hash ^= i + 0x9e3779b9;
    hash = Math.imul(hash, 16777619) >>> 0;
    const roll = (hash >>> 8) % 100;
    states.push(
      roll < 58
        ? "normal"
        : roll < 76
          ? "offline"
          : roll < 90
            ? "fault"
            : "reconnecting",
    );
  }
  // Guarantee every state shows up at least once (4+ lamps), so each card type
  // visibly demonstrates all four appearances: borrow a lamp from whichever
  // state currently has the most.
  const required: LightState[] = [
    "normal",
    "offline",
    "fault",
    "reconnecting",
  ];
  if (count >= required.length) {
    for (const state of required) {
      if (states.includes(state)) continue;
      let donor: LightState | null = null;
      let donorCount = 1;
      for (const candidate of required) {
        const n = states.filter((s) => s === candidate).length;
        if (n > donorCount) {
          donor = candidate;
          donorCount = n;
        }
      }
      if (!donor) break;
      const idx = states.lastIndexOf(donor);
      states[idx] = state;
    }
  }
  return states;
}

/** How many lights sit in each state (used by the card's printed legend). */
export function countLightStates(
  states: readonly LightState[],
): Record<LightState, number> {
  const counts: Record<LightState, number> = {
    normal: 0,
    offline: 0,
    fault: 0,
    reconnecting: 0,
  };
  for (const state of states) counts[state] += 1;
  return counts;
}

/** CSS/hex colour for a light state, e.g. `#3ddc84`. */
export function lightColourHex(state: LightState): string {
  return `#${LIGHT_APPEARANCE[state].colour.toString(16).padStart(6, "0")}`;
}
