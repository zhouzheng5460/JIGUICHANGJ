/**
 * HD 器件的「状态注入模拟」数据模型。
 *
 * 设计口径：
 * - 状态存在已放置设备的 `custom_fields.simState`，随布局一起持久化；
 * - 空开是 `switch` 能力，默认「开」（`on !== false`）；
 * - 板卡是 `insertion` 能力，默认「已插入」（`removed !== true`）；
 * - 2D 是权威源，3D 只读同一份数据并播放动画。
 *
 * This module is part of our own code (not upstream Rackula).
 */

import { findBoardCardType } from "$lib/telemetry/hd-lights";
import type { DeviceType, PlacedDevice } from "$lib/types";

export const SIM_STATE_FIELD = "simState";

export type SimCapability = "switch" | "insertion";

export interface DeviceSimState {
  /** switch: true=开、false=关。缺省视为开。 */
  on?: boolean;
  /** insertion: true=拔出、false=插入。缺省视为插入。 */
  removed?: boolean;
  /**
   * 网络板卡 RJ45 口的网线状态：键为面板标签（LAN1 / LAN2…），
   * true=已插入、false=已拔出；缺省视为已插入。独立于整块板卡的 removed。
   */
  lan?: Record<string, boolean>;
}

/** 设备类型是否支持状态模拟，以及是哪一种两态语义。 */
export function simCapabilityOf(
  type?: DeviceType | null,
  slug?: string | null,
): SimCapability | null {
  const declared = type?.custom_fields?.simCapability;
  if (declared === "switch" || declared === "insertion") return declared;
  // 老设备库 / 用户自定义库未必带 capability 标记；slug 兜底保证功能可用。
  const key = slug ?? type?.slug ?? "";
  if (key === "hd-breaker") return "switch";
  if (key.startsWith("hd-card-")) return "insertion";
  return null;
}

/** 读取已放置器件的模拟状态（不会返回 undefined，方便 UI 直接使用）。 */
export function simStateOf(device?: PlacedDevice | null): DeviceSimState {
  const raw = device?.custom_fields?.[SIM_STATE_FIELD];
  if (!raw || typeof raw !== "object") return {};
  const state = raw as Partial<DeviceSimState>;
  const lan: Record<string, boolean> = {};
  if (state.lan && typeof state.lan === "object") {
    for (const [port, plugged] of Object.entries(state.lan)) {
      if (typeof plugged === "boolean") lan[port] = plugged;
    }
  }
  return {
    ...(typeof state.on === "boolean" ? { on: state.on } : {}),
    ...(typeof state.removed === "boolean" ? { removed: state.removed } : {}),
    ...(Object.keys(lan).length > 0 ? { lan } : {}),
  };
}

/** 设备类型面板上有哪些 RJ45 网口（优先读自定义字段，再按已知型号兜底）。 */
export function lanPortsOf(
  type?: DeviceType | null,
  slug?: string | null,
): string[] {
  const declared = type?.custom_fields?.lanPorts;
  if (Array.isArray(declared)) {
    return declared.filter(
      (port): port is string => typeof port === "string" && port.length > 0,
    );
  }
  const known = findBoardCardType(slug ?? type?.slug ?? "")?.lanPorts ?? [];
  return [...known];
}

/** 某个 LAN 口当前是否插着网线（缺省视为已插入）。 */
export function lanIsPlugged(
  device: PlacedDevice | null | undefined,
  port: string,
): boolean {
  return simStateOf(device).lan?.[port] !== false;
}

/** 生成「把某个 LAN 口设为插入/拔出」的状态补丁（不改动其他字段）。 */
export function withLanPlugged(
  device: PlacedDevice | null | undefined,
  port: string,
  plugged: boolean,
): DeviceSimState {
  return {
    lan: { ...(simStateOf(device).lan ?? {}), [port]: plugged },
  };
}

/** 切换单个 LAN 口的网线状态。 */
export function toggleLanState(
  device: PlacedDevice | null | undefined,
  port: string,
): DeviceSimState {
  return withLanPlugged(device, port, !lanIsPlugged(device, port));
}

/** LAN 口按钮文案：按钮显示「点击后会发生的动作」。 */
export function lanActionLabel(port: string, plugged: boolean): string {
  return plugged ? `拔出网线 ${port}` : `插入网线 ${port}`;
}

/** 比较两个状态快照是否等价（含 LAN 口映射，避免多余的历史命令与动画）。 */
export function simStatesEqual(
  a: DeviceSimState | undefined,
  b: DeviceSimState | undefined,
): boolean {
  const left = a ?? {};
  const right = b ?? {};
  if (left.on !== right.on || left.removed !== right.removed) return false;
  const leftLan = left.lan ?? {};
  const rightLan = right.lan ?? {};
  const keys = new Set([...Object.keys(leftLan), ...Object.keys(rightLan)]);
  for (const key of keys) {
    if (leftLan[key] !== rightLan[key]) return false;
  }
  return true;
}

/** 空开当前是否合闸（缺省为开启）。 */
export function breakerIsOn(device?: PlacedDevice | null): boolean {
  return simStateOf(device).on !== false;
}

/** 板卡当前是否拔出（缺省为插入）。 */
export function cardIsRemoved(device?: PlacedDevice | null): boolean {
  return simStateOf(device).removed === true;
}

/** 返回写入补丁后的设备副本；状态清空时移除字段，避免布局里堆积空对象。 */
export function withSimState(
  device: PlacedDevice,
  patch: DeviceSimState | undefined,
): PlacedDevice {
  const next = { ...simStateOf(device), ...(patch ?? {}) };
  const cleaned: DeviceSimState = {};
  if (typeof next.on === "boolean") cleaned.on = next.on;
  if (typeof next.removed === "boolean") cleaned.removed = next.removed;
  const lan: Record<string, boolean> = {};
  if (next.lan && typeof next.lan === "object") {
    for (const [port, plugged] of Object.entries(next.lan)) {
      if (typeof plugged === "boolean") lan[port] = plugged;
    }
  }
  if (Object.keys(lan).length > 0) cleaned.lan = lan;

  const custom_fields = { ...(device.custom_fields ?? {}) };
  if (Object.keys(cleaned).length === 0) delete custom_fields[SIM_STATE_FIELD];
  else custom_fields[SIM_STATE_FIELD] = cleaned;
  return { ...device, custom_fields };
}

/** 状态按钮文案：按钮显示的是「点击后会发生的动作」。 */
export function simActionLabel(
  capability: SimCapability | null,
  state: DeviceSimState,
): string | null {
  if (capability === "switch") {
    return state.on === false ? "合闸（开）" : "分闸（关）";
  }
  if (capability === "insertion") {
    return state.removed === true ? "插入板卡" : "拔出板卡";
  }
  return null;
}

/** 当前状态的简短说明，用于标注列 / 弹窗。 */
export function simStateLabel(
  capability: SimCapability | null,
  state: DeviceSimState,
): string | null {
  if (capability === "switch") return state.on === false ? "关" : "开";
  if (capability === "insertion") return state.removed === true ? "已拔出" : "已插入";
  return null;
}

/** 计算一次切换后的新状态（只写该能力相关的字段）。 */
export function toggleSimState(
  capability: SimCapability,
  current: DeviceSimState,
): DeviceSimState {
  if (capability === "switch") return { on: current.on === false };
  return { removed: current.removed !== true };
}
