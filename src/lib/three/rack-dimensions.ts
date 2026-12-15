/**
 * Rack physical dimension helpers (HD cabinet support).
 *
 * Design contract:
 * - Legacy racks store `width` as a nominal inch enum (10/19/21/23) and no
 *   explicit height in millimetres. Those values MUST keep working.
 * - New racks may carry `width_mm` / `height_mm` as the authoritative physical
 *   size. HD cabinets use `height_mm = 2200` with `height = 74` so the custom
 *   unit height is computed exactly (2200 / 74), never rounded to a constant.
 * - Every geometry path (2D canvas, 3D scene, popups) must call these helpers
 *   instead of touching `rack.width` directly, so mm/inch stay consistent.
 *
 * This module is part of our own code (not upstream Rackula).
 */

import { BASE_RACK_WIDTH } from "$lib/constants/layout";

/** EIA-310 standard rack unit = 44.45 mm (used when no custom height is set). */
export const STANDARD_UNIT_MM = 44.45;

/** Millimetres per inch. */
export const MM_PER_INCH = 25.4;

/** Nominal inch width that BASE_RACK_WIDTH was calibrated against. */
export const REFERENCE_WIDTH_MM = 19 * MM_PER_INCH; // 482.6

export type RackDoorType = "single" | "double";

/** Minimal rack shape accepted by the helpers (avoids importing the full type). */
export interface DimensionedRack {
  width: number;
  height: number;
  width_mm?: number | null;
  height_mm?: number | null;
}

/**
 * Authoritative rack width in millimetres.
 * Prefers `width_mm`; falls back to the legacy nominal inch value.
 */
export function rackWidthMm(rack: DimensionedRack): number {
  return typeof rack.width_mm === "number" && rack.width_mm > 0
    ? rack.width_mm
    : rack.width * MM_PER_INCH;
}

/**
 * Authoritative rack height in millimetres.
 * Prefers `height_mm`; falls back to height × standard unit height.
 */
export function rackHeightMm(rack: DimensionedRack): number {
  return typeof rack.height_mm === "number" && rack.height_mm > 0
    ? rack.height_mm
    : rack.height * STANDARD_UNIT_MM;
}

/**
 * Physical height of ONE rack unit, in millimetres.
 * For HD cabinets this is 2200 / 74 ≈ 29.7297 — kept as a computed value,
 * never written as a rounded literal.
 */
export function rackUnitMm(rack: DimensionedRack): number {
  return rackHeightMm(rack) / rack.height;
}

/** Width in metres (Three.js world units). */
export function rackWidthMeters(rack: DimensionedRack): number {
  return rackWidthMm(rack) / 1000;
}

/** Height in metres (Three.js world units). */
export function rackHeightMeters(rack: DimensionedRack): number {
  return rackHeightMm(rack) / 1000;
}

/** Unit height in metres (Three.js world units). */
export function rackUnitMeters(rack: DimensionedRack): number {
  return rackUnitMm(rack) / 1000;
}

/**
 * 2D canvas width in pixels, scaled from the 19" reference.
 * Replaces `Math.round((BASE_RACK_WIDTH * rack.width) / 19)`.
 */
export function rackWidthPx(rack: DimensionedRack): number {
  return Math.round((BASE_RACK_WIDTH * rackWidthMm(rack)) / REFERENCE_WIDTH_MM);
}

/**
 * Display string for a rack's width, in millimetres.
 * Uses up to one decimal so 482.6 stays exact and custom values stay readable.
 */
export function formatWidthMm(rack: DimensionedRack): string {
  const value = rackWidthMm(rack);
  return `${Math.round(value * 10) / 10} mm`;
}
