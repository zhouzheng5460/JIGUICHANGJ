/**
 * Rackula Constants
 * Based on spec.md Section 18.2 and other sections
 */

import type { DeviceCategory, RackView, DeviceFace } from "./index";

/**
 * Default colours for each device category
 * From BRAND.md v0.6.0 - Muted Dracula palette for WCAG AA compliance
 *
 * Active categories: Muted Dracula variants (desaturated/darkened for readability)
 * Passive categories: Dracula neutral colours for reduced visual noise
 */
export const CATEGORY_COLOURS: Record<DeviceCategory, string> = {
  // Active categories - Muted Dracula (WCAG AA compliant)
  server: "#4A7A8A", // muted cyan (4.8:1)
  network: "#7968A6", // muted purple (4.6:1, issue #3016)
  firewall: "#C0392B", // alert red (5.4:1) - distinct from muted power red
  storage: "#3D7A4A", // muted green (5.2:1)
  power: "#A84A4A", // muted red (5.1:1)
  kvm: "#926A40", // muted orange (4.6:1, issue #3016)
  "av-media": "#A85A7A", // muted pink (4.7:1)
  cooling: "#75753F", // muted yellow (4.6:1, issue #3016)
  chassis: "#5A6A8A", // muted blue-gray for blade chassis (4.5:1)

  // Passive categories - Dracula neutrals (unchanged)
  shelf: "#6272A4", // comment - utility
  blank: "#44475A", // selection - fades into background
  "cable-management": "#6272A4", // comment - utility
  "patch-panel": "#6272A4", // comment - passive infrastructure
  other: "#6272A4", // comment - generic fallback
} as const;

/**
 * All device categories for iteration
 */
export const ALL_CATEGORIES: readonly DeviceCategory[] = [
  "server",
  "network",
  "firewall",
  "patch-panel",
  "power",
  "storage",
  "kvm",
  "av-media",
  "cooling",
  "shelf",
  "blank",
  "cable-management",
  "chassis",
  "other",
] as const;

/**
 * Common rack heights for quick selection
 */
export const COMMON_RACK_HEIGHTS: readonly number[] = [
  12, 18, 24, 42, 48,
] as const;

/**
 * Rack height constraints
 */
export const MIN_RACK_HEIGHT = 1;
export const MAX_RACK_HEIGHT = 100;

/**
 * Device height constraints
 */
export const MIN_DEVICE_HEIGHT = 0.5;
export const MAX_DEVICE_HEIGHT = 42;

/**
 * Number of internal units per rack unit (1U).
 *
 * Kept at 6 so device heights stay integer: the smallest device is 0.5U, which
 * is 3 internal units. Carrier-first (#2158) puts rails on whole-U boundaries
 * only, so rail positions are multiples of 6; sub-U gear mounts inside a
 * carrier rather than at a fractional rail offset.
 *
 * This avoids floating-point precision issues in collision detection.
 */
export const UNITS_PER_U = 6;

/**
 * Maximum number of racks allowed per layout
 * v0.6.0: Multi-rack support enabled
 */
export const MAX_RACKS = 10;

/**
 * Standard rack width in inches (19" rack)
 */
export const STANDARD_RACK_WIDTH = 19;

/**
 * Narrow rack width (10" rack)
 */
export const NARROW_RACK_WIDTH = 10;

/**
 * Broadcast/audio rack width (21" rack)
 */
export const BROADCAST_RACK_WIDTH = 21;

/**
 * Telco rack width (23" rack)
 */
export const TELCO_RACK_WIDTH = 23;

/**
 * Allowed rack widths
 */
export const ALLOWED_RACK_WIDTHS: readonly number[] = [10, 19, 21, 23] as const;

/**
 * Default internal rack depth in millimetres.
 */
export const DEFAULT_RACK_DEPTH_MM = 1000;

/**
 * HD 机柜的标准参数。
 *
 * 单一真相源：新建机柜（`createDefaultRack` 遇到 `form_factor === "hd"`）与
 * 编辑面板「机柜形式切到 HD」（`EditPanelRack.handleFormFactorChange`）都从这里取。
 *
 * 以前这两处各写各的 —— 新建只带深度、切形态带全套 —— 于是"初次创建的 HD 机柜"
 * 和"切到别的形态再切回 HD"得到的机柜不是同一个东西（缺 width_mm / height_mm /
 * 双开门，3D 里 U 高度和门都不一样）。
 *
 * 数值取自 `static/templates/hd-demo.rackula.yaml` 的真实机柜定义。
 */
export const HD_RACK_DEFAULTS = {
  /** 74U —— HD 柜的标准高度。 */
  height: 74,
  /** 815mm 宽（比 19" 的 482.6mm 宽，HD 柜是宽柜）。 */
  width_mm: 815,
  /** 2200mm 高 —— 配合 74U 得到自定义单位高度（≈29.73mm/U）。 */
  height_mm: 2200,
  /** 753mm 内部深度。 */
  depth_mm: 753,
  /** HD 柜前后都是双开门。 */
  door_type: "double" as const,
};

/**
 * Default base weight of an empty rack, in kilograms.
 */
export const DEFAULT_RACK_BASE_WEIGHT = 0;

/**
 * Common internal rack depths in millimetres for quick selection.
 */
export const RACK_DEPTH_PRESETS_MM: readonly number[] = [
  450, 600, 800, 1000, 1200,
] as const;

/**
 * Default rack view (front-facing)
 */
export const DEFAULT_RACK_VIEW: RackView = "front";

/**
 * Default device face (front-mounted)
 */
export const DEFAULT_DEVICE_FACE: DeviceFace = "front";

/**
 * Image Constants (v0.1.0)
 */

/**
 * Supported image MIME types for device images.
 *
 * SECURITY: SVG is intentionally excluded to prevent XSS attacks.
 * SVG files can contain embedded JavaScript that executes when rendered.
 * By only accepting raster formats, we avoid this attack vector entirely.
 * See: https://github.com/RackulaLives/Rackula/issues/102
 */
export const SUPPORTED_IMAGE_FORMATS: readonly string[] = [
  "image/png",
  "image/jpeg",
  "image/webp",
] as const;

/**
 * Maximum image file size in megabytes
 */
export const MAX_IMAGE_SIZE_MB = 5;

/**
 * Maximum image file size in bytes
 */
export const MAX_IMAGE_SIZE_BYTES = MAX_IMAGE_SIZE_MB * 1024 * 1024;

/**
 * Archive Constants (v0.1.0)
 */

/**
 * Layout filename inside the archive
 */
export const LAYOUT_FILENAME = "layout.json";

/**
 * Images folder inside the archive
 */
export const IMAGES_FOLDER = "images";
