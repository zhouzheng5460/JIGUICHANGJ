/**
 * HD board-card geometry constants shared by the 2D canvas and the 3D scene.
 *
 * Design contract (user-confirmed):
 * - A board card has a FIXED physical front-panel width. It never stretches to
 *   fill whatever column it lands in, so widening a rack does not fatten cards.
 * - Cards must never overflow their slot: when a column is narrower than the
 *   fixed card width (e.g. a 19" rack), the card is clamped to the column.
 * - The 2D card cage reserves a number band above every column so the slot
 *   number is never covered by an inserted card, and the cage title sits in a
 *   header band above the slot well.
 *
 * This module is part of our own code (not upstream Rackula).
 */

import type { DeviceType } from "$lib/types";

/** Fixed front-panel width of an HD board card, in millimetres. */
export const HD_CARD_WIDTH_MM = 49;

/** Number of card columns in an HD bay frame. */
export const HD_BAY_COLUMNS = 12;

/** Upper bound of card width relative to its column, so cards never overflow. */
export const HD_CARD_MAX_COLUMN_FRACTION = 0.92;

/** Reference-diagram card/column width ratio (66 / 82), used as 2D fallback. */
export const HD_CARD_REFERENCE_COLUMN_RATIO = 0.805;

/**
 * Share of a column's height reserved for the slot number (reference: 48 / 494).
 * Cards start below this band so they never cover the number.
 */
export const HD_BAY_NUMBER_BAND_RATIO = 0.097;

/** Share of the frame height reserved for the cage title above the slot well. */
export const HD_BAY_HEADER_RATIO = 0.085;

/** Frame posts (35 mm each) plus the 10 mm interior clearance used by the 3D scene. */
export const HD_INTERIOR_INSET_MM = 80;

/**
 * Card front-panel width in millimetres for a column of `columnMm`.
 * Fixed value, clamped so the card never exceeds its column.
 */
export function hdCardWidthMm(columnMm: number): number {
  if (!Number.isFinite(columnMm) || columnMm <= 0) return HD_CARD_WIDTH_MM;
  return Math.min(HD_CARD_WIDTH_MM, columnMm * HD_CARD_MAX_COLUMN_FRACTION);
}

/**
 * Card width in 2D pixels for a column `columnPx` wide.
 * `pxPerMm` converts the fixed millimetre width into canvas pixels; without it
 * (racks that carry no `width_mm`) the reference ratio is used instead.
 */
export function hdCardWidthPx(columnPx: number, pxPerMm: number): number {
  if (!Number.isFinite(columnPx) || columnPx <= 0) return 0;
  const fixed =
    pxPerMm > 0
      ? HD_CARD_WIDTH_MM * pxPerMm
      : columnPx * HD_CARD_REFERENCE_COLUMN_RATIO;
  return Math.min(fixed, columnPx * HD_CARD_MAX_COLUMN_FRACTION);
}

/**
 * Container is an HD board bay: every slot is a vertical card column.
 * 当前项目只用 12U 板卡坞，但判据按 mountKind 写，便于未来扩展。
 */
export function isBayFrameType(type?: DeviceType | null): boolean {
  const slots = type?.slots ?? [];
  return slots.length > 0 && slots.every((slot) => slot.mountKind === "bay");
}

/**
 * Device can be inserted into an HD board bay.
 * 与 2D/3D/碰撞检测中的板卡判据保持一致：`hd-card-*` 前缀是稳定契约，
 * `hdLightCount` 让自定义板卡也能被识别。
 */
export function isBayCardDeviceType(type?: DeviceType | null): boolean {
  if (!type) return false;
  return (
    type.slug.startsWith("hd-card-") ||
    typeof type.custom_fields?.hdLightCount === "number"
  );
}
