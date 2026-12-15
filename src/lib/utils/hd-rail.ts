/**
 * HD 导轨（DIN rail）排布引擎。
 *
 * 设计契约（用户确认）：
 * - 轨道上能放多少器件**按实际宽度**算，不是按格子数。
 * - 器件可以被拖到导轨上的**任意横向位置**；两个模块靠近时才吸附对齐。
 *   位置保存在 `custom_fields.railXStartMM`（相对导轨左端，mm），2D 是权威源、3D 只读。
 * - 老布局没有该字段时回退到「按数组顺序从左往右排」的兼容模式，避免数据迁移。
 * - 散热：hot 器件带最小间隙，相邻器件之间取两者间隙的较大值。
 * - 越界：超出导轨有效长度或与相邻模块重叠都视为放不下。
 *
 * This module is part of our own code (not upstream Rackula).
 */

import type { DeviceType, PlacedDevice } from "$lib/types";

/** 标准模数：1 模 = 18mm */
export const RAIL_MOD_MM = 18;
/** 吸附步长：半模 9mm */
export const RAIL_SNAP_MM = 9;
/** 导轨两端余量（各留半模） */
export const RAIL_MARGIN_END_MM = 9;
/** hot 器件默认最小散热间隙 */
export const RAIL_DEFAULT_HOT_CLEARANCE_MM = 9;

/** 持久化字段名：器件在导轨上的实际起点（mm）。 */
export const RAIL_X_FIELD = "railXStartMM";

export type RailHeatType = "normal" | "hot";

/** 器件在导轨上的工程参数（毫米）。 */
export interface RailDeviceSpec {
  wMM: number;
  hMM: number;
  dMM: number;
  heat: RailHeatType;
  minClearanceMM: number;
}

/** 参与排布的器件。`xStartMM` 省略时按兼容模式顺序排布。 */
export interface RailItemInput {
  id: string;
  spec: RailDeviceSpec;
  xStartMM?: number;
}

export interface RailLayoutItem extends RailItemInput {
  xStartMM: number;
  xEndMM: number;
  /** 该器件与下一个器件之间的间隙 */
  gapAfterMM: number;
  warnings: string[];
}

export interface RailSpec {
  railLengthMM: number;
  marginEndMM: number;
  usableMM: number;
  modMM: number;
  snapMM: number;
}

export interface RailLayout {
  spec: RailSpec;
  items: RailLayoutItem[];
  /** 已占用长度（含间隙与吸附留白，不含两端余量） */
  usedMM: number;
  /** 是否超出有效长度 */
  overflow: boolean;
  /** 超出多少毫米（未超出为 0） */
  overflowMM: number;
}

export function makeRailSpec(railLengthMM: number): RailSpec {
  const length = Number.isFinite(railLengthMM) && railLengthMM > 0 ? railLengthMM : 0;
  const usableMM = Math.max(0, length - RAIL_MARGIN_END_MM * 2);
  return {
    railLengthMM: length,
    marginEndMM: RAIL_MARGIN_END_MM,
    usableMM,
    modMM: RAIL_MOD_MM,
    snapMM: RAIL_SNAP_MM,
  };
}

function snapUp(value: number, step: number): number {
  if (step <= 0) return value;
  return Math.ceil(value / step - 1e-9) * step;
}

function roundMM(value: number): number {
  return Math.round(value * 100) / 100;
}

function maxStartMM(wMM: number, spec: RailSpec): number {
  return Math.max(spec.marginEndMM, spec.railLengthMM - spec.marginEndMM - wMM);
}

export function clampRailStartMM(
  value: number,
  wMM: number,
  spec: RailSpec,
): number {
  if (!Number.isFinite(value)) return spec.marginEndMM;
  return roundMM(Math.min(maxStartMM(wMM, spec), Math.max(spec.marginEndMM, value)));
}

/** 读取一个已放置器件保存的导轨横坐标；没有坐标的老设备返回 undefined。 */
export function railXStartOf(device?: PlacedDevice | null): number | undefined {
  const raw = device?.custom_fields?.[RAIL_X_FIELD];
  return typeof raw === "number" && Number.isFinite(raw) ? raw : undefined;
}

/** 返回带新导轨坐标的设备副本（不改原对象）。 */
export function withRailXStart(
  device: PlacedDevice,
  xMM: number | undefined,
): PlacedDevice {
  const custom_fields = { ...(device.custom_fields ?? {}) };
  if (xMM === undefined) delete custom_fields[RAIL_X_FIELD];
  else custom_fields[RAIL_X_FIELD] = roundMM(xMM);
  return { ...device, custom_fields };
}

/**
 * 排布：有 `xStartMM` 的器件用持久化坐标，其余器件回退到顺序 flex 排布。
 * 位置是相对导轨左端的毫米坐标，不是画布像素；画布 / 3D 再各自换算。
 */
export function layoutRailItems(
  items: readonly RailItemInput[],
  spec: RailSpec,
): RailLayout {
  const laid: RailLayoutItem[] = [];
  let cursor = spec.marginEndMM;

  items.forEach((item, index) => {
    const previous = laid[index - 1];
    // 相邻器件之间的散热间隙：只要有一方是 hot，就取两者间隙的较大值
    const gapBefore = previous
      ? Math.max(previous.spec.minClearanceMM, item.spec.minClearanceMM)
      : 0;
    const autoStart = snapUp(cursor + gapBefore, spec.snapMM);
    const start =
      item.xStartMM !== undefined
        ? clampRailStartMM(item.xStartMM, item.spec.wMM, spec)
        : autoStart;
    const end = start + item.spec.wMM;
    const warnings: string[] = [];
    if (end > spec.railLengthMM - spec.marginEndMM + 1e-6) {
      warnings.push("超出导轨有效长度");
    }
    laid.push({
      ...item,
      xStartMM: start,
      xEndMM: end,
      gapAfterMM: 0,
      warnings,
    });
    cursor = Math.max(cursor, end);
  });

  // 间隙按实际横向顺序计算，不能沿用数组顺序（手动摆位后两者可能不同）。
  const sorted = [...laid].sort((a, b) => a.xStartMM - b.xStartMM);
  for (let i = 0; i < sorted.length - 1; i += 1) {
    const current = sorted[i]!;
    const next = sorted[i + 1]!;
    const gap = next.xStartMM - current.xEndMM;
    const required = Math.max(
      current.spec.minClearanceMM,
      next.spec.minClearanceMM,
    );
    current.gapAfterMM = gap;
    if (gap < required - 1e-6) {
      current.warnings.push("与相邻模块重叠或间隙不足");
    }
  }

  const last = sorted[sorted.length - 1];
  const usedMM = last ? last.xEndMM - spec.marginEndMM : 0;
  const overflowMM = Math.max(0, usedMM - spec.usableMM);
  return {
    spec,
    items: laid,
    usedMM,
    overflow: overflowMM > 1e-6,
    overflowMM,
  };
}

/** 起点是否落在导轨内、且与所有现有器件保持足够间隙。 */
export function railPlacementFits(
  items: readonly RailLayoutItem[],
  candidate: RailDeviceSpec,
  xStartMM: number,
  spec: RailSpec,
): boolean {
  const start = clampRailStartMM(xStartMM, candidate.wMM, spec);
  const end = start + candidate.wMM;
  if (start < spec.marginEndMM - 1e-6 || end > spec.railLengthMM - spec.marginEndMM + 1e-6) {
    return false;
  }
  for (const item of items) {
    const gap =
      start >= item.xEndMM
        ? start - item.xEndMM
        : item.xStartMM - end;
    const required = Math.max(item.spec.minClearanceMM, candidate.minClearanceMM);
    if (gap < required - 1e-6) return false;
  }
  return true;
}

/**
 * 光标位置 → 实际落点起点：先夹到导轨内，再在 `snapMM` 范围内吸附到
 * 「已有模块左右边缘 / 相邻摆放 / 导轨两端」。吸附后仍失败则退到最近的可放位置。
 */
export function railSnapStartMM(
  desiredMM: number,
  candidate: RailDeviceSpec,
  items: readonly RailLayoutItem[],
  spec: RailSpec,
): number {
  const wanted = clampRailStartMM(desiredMM, candidate.wMM, spec);
  const anchors: number[] = [spec.marginEndMM, maxStartMM(candidate.wMM, spec)];

  for (const item of items) {
    const gap = Math.max(item.spec.minClearanceMM, candidate.minClearanceMM);
    // 左边缘对齐 / 右边缘对齐
    anchors.push(item.xStartMM);
    anchors.push(item.xEndMM - candidate.wMM);
    // 紧贴左侧 / 紧贴右侧（保留散热间隙）
    anchors.push(item.xStartMM - candidate.wMM - gap);
    anchors.push(item.xEndMM + gap);
  }

  let best = wanted;
  let bestDistance = Infinity;
  for (const anchor of anchors) {
    const clamped = clampRailStartMM(anchor, candidate.wMM, spec);
    const distance = Math.abs(clamped - wanted);
    if (distance <= spec.snapMM && distance < bestDistance) {
      best = clamped;
      bestDistance = distance;
    }
  }
  if (railPlacementFits(items, candidate, best, spec)) return best;

  // 松手位置与某模块重叠：贴到它左 / 右侧最近的可放位置。
  const alternatives: number[] = [];
  for (const item of items) {
    const gap = Math.max(item.spec.minClearanceMM, candidate.minClearanceMM);
    alternatives.push(item.xStartMM - candidate.wMM - gap, item.xEndMM + gap);
  }
  let fallback = best;
  let fallbackDistance = Infinity;
  for (const alt of alternatives) {
    const clamped = clampRailStartMM(alt, candidate.wMM, spec);
    if (!railPlacementFits(items, candidate, clamped, spec)) continue;
    const distance = Math.abs(clamped - wanted);
    if (distance < fallbackDistance) {
      fallback = clamped;
      fallbackDistance = distance;
    }
  }
  return fallback;
}

/** 还能不能再放一个器件（自由位置模式下按现有坐标找空位）。 */
export function railCanAppend(
  items: readonly RailItemInput[],
  candidate: RailItemInput,
  spec: RailSpec,
): boolean {
  const laid = layoutRailItems(items, spec).items;
  const start = railSnapStartMM(
    laid.length ? Math.max(...laid.map((i) => i.xEndMM)) : spec.marginEndMM,
    candidate.spec,
    laid,
    spec,
  );
  return railPlacementFits(laid, candidate.spec, start, spec);
}

/**
 * 在整条导轨上扫描一个能放下 candidate 的空位：优先右侧、其次左侧。
 * 用于「复制内部模块」——源模块紧邻两侧被占时，只要导轨别处有空位也应能放下，
 * 不能只看源模块左右紧邻的一格。
 *
 * ⚠️ 它取的是**最右**的那个空位（起点从大到小扫），落点会离源模块很远。
 * 复制内部模块请用 `railFindFreeStartNearMM()`（右侧优先、且就近）。
 */
export function railFindFreeStartMM(
  items: readonly RailLayoutItem[],
  candidate: RailDeviceSpec,
  spec: RailSpec,
): number | undefined {
  const anchors: number[] = [maxStartMM(candidate.wMM, spec), spec.marginEndMM];
  for (const item of items) {
    const gap = Math.max(item.spec.minClearanceMM, candidate.minClearanceMM);
    anchors.push(item.xEndMM + gap);
    anchors.push(item.xStartMM - candidate.wMM - gap);
  }
  // 起点从大到小（右侧优先），去重后逐个验证；clamp 保证在导轨有效范围内。
  const unique = [
    ...new Set(anchors.map((a) => clampRailStartMM(a, candidate.wMM, spec))),
  ].sort((a, b) => b - a);
  for (const start of unique) {
    if (railPlacementFits(items, candidate, start, spec)) return start;
  }
  return undefined;
}

/**
 * 第 71 轮：以**源器件**为锚点找空位 —— 右侧优先、且**就近**。
 *
 * 复制内部模块的落点口径（用户确认）：
 *   1. 源器件**右侧**有空间 → 沿右侧创建，取离源器件**最近**的那个空位
 *      （紧邻右缘放不下时，依次往右找空档，而不是直接跳到导轨最右端）；
 *   2. 右侧整条导轨都放不下 → 才退到**左侧**，同样取最近的那个空位；
 *   3. 都放不下返回 undefined。
 *
 * 与 `railFindFreeStartMM()` 的区别：那个从最右往左扫，会把复制出来的器件
 * 丢到导轨最右端，和源器件隔着老远 —— 再拖动源器件时非常容易摆乱。
 *
 * 只影响「复制」的落点选择，**不碰** `railSnapStartMM()` / 拖拽吸附那一套。
 */
export function railFindFreeStartNearMM(
  items: readonly RailLayoutItem[],
  candidate: RailDeviceSpec,
  spec: RailSpec,
  anchor: { xStartMM: number; xEndMM: number },
): number | undefined {
  const anchors: number[] = [maxStartMM(candidate.wMM, spec), spec.marginEndMM];
  for (const item of items) {
    const gap = Math.max(item.spec.minClearanceMM, candidate.minClearanceMM);
    anchors.push(item.xEndMM + gap);
    anchors.push(item.xStartMM - candidate.wMM - gap);
  }
  // clamp 保证在导轨有效范围内；去重后逐个验证能不能放。
  const fits = [
    ...new Set(anchors.map((a) => clampRailStartMM(a, candidate.wMM, spec))),
  ].filter((start) => railPlacementFits(items, candidate, start, spec));
  // 能放下的位置必然整块落在源器件右侧或左侧（重叠的会被 railPlacementFits 拒掉）。
  const right = fits
    .filter((start) => start >= anchor.xEndMM - 1e-6)
    .sort((a, b) => a - b);
  if (right.length > 0) return right[0];
  const left = fits
    .filter((start) => start + candidate.wMM <= anchor.xStartMM + 1e-6)
    .sort((a, b) => b - a);
  if (left.length > 0) return left[0];
  return undefined;
}

/**
 * 兼容旧调用：有 insertIndex 时仍按插入位置顺序排布后判断。
 * 新拖拽落点直接用 `railPlacementFits`，不再依赖插入序号。
 */
export function railCanInsert(
  items: readonly RailItemInput[],
  candidate: RailItemInput,
  insertIndex: number,
  spec: RailSpec,
): boolean {
  const next = [...items];
  next.splice(Math.max(0, Math.min(insertIndex, next.length)), 0, candidate);
  return !layoutRailItems(next, spec).overflow;
}

/**
 * 鼠标在导轨上的位置（mm）→ 插入序号（仅兼容旧布局的无坐标模式）。
 */
export function railInsertIndexAt(
  layout: RailLayout,
  xMM: number,
): number {
  for (let i = 0; i < layout.items.length; i += 1) {
    const item = layout.items[i]!;
    const middle = (item.xStartMM + item.xEndMM) / 2;
    if (xMM < middle) return i;
  }
  return layout.items.length;
}

/** 从设备类型里读导轨器件参数（`custom_fields.rail`）。 */
export function railDeviceSpec(type?: DeviceType | null): RailDeviceSpec | null {
  const raw = type?.custom_fields?.rail as Partial<RailDeviceSpec> | undefined;
  if (!raw || typeof raw.wMM !== "number" || raw.wMM <= 0) return null;
  const heat: RailHeatType = raw.heat === "hot" ? "hot" : "normal";
  return {
    wMM: raw.wMM,
    hMM: typeof raw.hMM === "number" && raw.hMM > 0 ? raw.hMM : 90,
    dMM: typeof raw.dMM === "number" && raw.dMM > 0 ? raw.dMM : 60,
    heat,
    minClearanceMM:
      typeof raw.minClearanceMM === "number"
        ? Math.max(0, raw.minClearanceMM)
        : heat === "hot"
          ? RAIL_DEFAULT_HOT_CLEARANCE_MM
          : 0,
  };
}

/** 设备类型是否允许装在导轨上。 */
export function allowsRailMount(type?: DeviceType | null): boolean {
  return !!railDeviceSpec(type);
}

/** 容器类型是否是导轨架（单槽、mountKind = rail）。 */
export function isRailFrameType(type?: DeviceType | null): boolean {
  const slots = type?.slots ?? [];
  return slots.length > 0 && slots.every((s) => s.mountKind === "rail");
}

/**
 * 导轨两端占位模块的固定角色：first = 只能排在最左，last = 只能排在最右；
 * 普通器件返回 null，按光标位置自由放置。
 */
export function railRoleOf(type?: DeviceType | null): "first" | "last" | null {
  const role = type?.custom_fields?.railRole;
  return role === "first" || role === "last" ? role : null;
}
