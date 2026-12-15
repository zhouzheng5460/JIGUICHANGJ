/**
 * HD cabinet layout-frame rules.
 *
 * The front inset panel is divided into bays by U-shaped crossbeams.
 * A bay holds one layout frame (6U or 12U); each crossbeam occupies 2U and
 * separates adjacent bays. Devices may not be mounted on beam units.
 *
 * Default bay size is 6U, so the repeating unit is 6U frame + 2U beam = 8U:
 *   U1-6   bay 1
 *   U7-8   beam
 *   U9-14  bay 2
 *   U15-16 beam
 *   ...
 * A 12U frame spans two bays by replacing one beam gap — callers can pass a
 * custom bay height when validating such a placement.
 *
 * This module is part of our own code (not upstream Rackula).
 */

/** Beam height in rack units. */
export const BEAM_HEIGHT_U = 2;

/** Default layout frame height in rack units (6U bays). */
export const DEFAULT_BAY_HEIGHT_U = 6;

/** Full repeat period: one bay plus its separating beam. */
export function bayPeriodU(bayHeightU = DEFAULT_BAY_HEIGHT_U): number {
  return bayHeightU + BEAM_HEIGHT_U;
}

/**
 * Whether a 1-indexed U position falls on a forbidden crossbeam.
 * Beams start at U = period - 1 (i.e. U7-8 for 6U bays).
 */
export function isBeamUnit(uPosition: number, bayHeightU = DEFAULT_BAY_HEIGHT_U): boolean {
  if (!Number.isInteger(uPosition) || uPosition < 1) return false;
  const period = bayPeriodU(bayHeightU);
  const within = ((uPosition - 1) % period) + 1;
  return within > bayHeightU;
}

/**
 * Whether a device occupying [startU, startU + heightU - 1] overlaps a beam.
 * Layout frames themselves are exempt (they are the supported structure).
 */
export function overlapsBeam(
  startU: number,
  heightU: number,
  bayHeightU = DEFAULT_BAY_HEIGHT_U,
  isLayoutFrame = false,
): boolean {
  if (isLayoutFrame) return false;
  for (let u = startU; u < startU + heightU; u += 1) {
    if (isBeamUnit(u, bayHeightU)) return true;
  }
  return false;
}

/** Physical beam height in mm for a given unit height. */
export function beamHeightMm(unitMm: number): number {
  return unitMm * BEAM_HEIGHT_U;
}

/** Whether a rack is an HD cabinet (has a custom 74U-style unit height). */
export function isHdRack(rack: {
  form_factor?: string;
  height_mm?: number | null;
}): boolean {
  return rack.form_factor === "hd" || (rack.height_mm ?? 0) > 0;
}

/** Slug prefixes for the three HD layout frame kinds. */
export const HD_FRAME_SLUG_PREFIX = "hd-frame-";
export function isLayoutFrameSlug(slug: string): boolean {
  return slug.startsWith(HD_FRAME_SLUG_PREFIX);
}

/**
 * Compute the 2U crossbeam ranges for the layout frames actually placed in a
 * rack. Beams are NOT periodic: one appears only in the 2U gap *between two
 * adjacent layout frames*. A lone frame has no beam next to it.
 *
 * @param frames - placed layout frames with their absolute U base and height
 * @returns array of inclusive [bottomU, topU] beam ranges (1-indexed U)
 */
export function computeBeamRanges(
  frames: Array<{ bottomU: number; heightU: number }>,
): Array<{ bottom: number; top: number }> {
  const sorted = [...frames]
    .filter((f) => f.bottomU > 0 && f.heightU > 0)
    .sort((a, b) => a.bottomU - b.bottomU);
  const beams: Array<{ bottom: number; top: number }> = [];
  for (let i = 1; i < sorted.length; i += 1) {
    const prev = sorted[i - 1]!;
    const cur = sorted[i]!;
    const prevTop = prev.bottomU + prev.heightU - 1;
    const gap = cur.bottomU - prevTop - 1;
    if (gap === BEAM_HEIGHT_U) {
      beams.push({ bottom: prevTop + 1, top: prevTop + BEAM_HEIGHT_U });
    }
  }
  return beams;
}

/** Whether a 1-indexed U position is a beam derived from placed frames. */
export function isBeamUnitFromFrames(
  uPosition: number,
  beams: Array<{ bottom: number; top: number }>,
): boolean {
  return beams.some((b) => uPosition >= b.bottom && uPosition <= b.top);
}
