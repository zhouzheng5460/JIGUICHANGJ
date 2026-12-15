/**
 * Layout Serialization and Factory Functions
 */

import type { Layout, Rack, FormFactor } from "$lib/types";
import { HD_RACK_DEFAULTS } from "$lib/types/constants";
import { VERSION } from "$lib/version";
import { SCHEMA_VERSION } from "$lib/schemas/migrations";
import { generateId } from "./device";
// Rack3D 扩展：默认布局名按当前语言生成（名称是持久化数据，不能靠 DOM 词典层翻译）
import { defaultLayoutName } from "$lib/i18n/default-names";

/**
 * Create a new empty layout
 * @param name - Layout name (defaults to the locale's default layout name)
 * @returns New Layout object with empty device_types (starter library is a runtime constant)
 */
export function createLayout(name: string = defaultLayoutName()): Layout {
  return {
    version: VERSION,
    name,
    racks: [], // Empty - the first rack is created directly on the canvas
    device_types: [], // Starter library is a runtime constant, not stored in layout
    settings: {
      display_mode: "label",
      show_labels_on_images: false,
    },
    metadata: {
      id: generateId(),
      name,
      schema_version: SCHEMA_VERSION,
    },
  };
}

/**
 * HD 机柜的默认内部深度（mm）。
 *
 * @deprecated 用 `HD_RACK_DEFAULTS.depth_mm` —— 那里是 HD 全套参数的单一真相源
 * （宽度 / 高度 / 深度 / 双开门），新建机柜与「切形态到 HD」共用。
 */
export const HD_DEFAULT_DEPTH_MM = HD_RACK_DEFAULTS.depth_mm;

/**
 * Create a rack with application-level defaults
 * @param name - Rack name
 * @param height - Rack height in U
 * @param width - Rack width (10 or 19)
 * @param form_factor - Form factor
 * @param desc_units - Whether units are numbered top-down
 * @param starting_unit - First U number
 * @param show_rear - Show rear view on canvas (default: true)
 * @returns A new Rack object
 */
export function createDefaultRack(
  name: string,
  height: number,
  width: 10 | 19 | 21 | 23 = 19,
  form_factor: FormFactor = "4-post-cabinet",
  desc_units: boolean = false,
  starting_unit: number = 1,
  show_rear: boolean = true,
  id: string = "rack-1",
): Rack {
  return {
    id,
    name,
    height,
    width,
    desc_units,
    show_rear,
    form_factor,
    starting_unit,
    position: 0,
    devices: [],
    // HD 柜带全套标准参数（宽 815 / 高 2200 / 深 753 / 双开门），与「编辑面板
    // 切形态到 HD」用的是同一个常量 —— 两处不一致会让"新建的 HD 柜"和
    // "切到别的形态再切回 HD"得到不同的机柜（3D 里 U 高度和门都不一样）。
    // `height_mm` 只在高度确实是 74U 时才写：它与 height 共同决定单位高度
    // （2200 / 74 ≈ 29.73mm），调用方传了别的 U 数时硬套 2200 会算错。
    ...(form_factor === "hd"
      ? {
          width_mm: HD_RACK_DEFAULTS.width_mm,
          depth_mm: HD_RACK_DEFAULTS.depth_mm,
          door_type: HD_RACK_DEFAULTS.door_type,
          ...(height === HD_RACK_DEFAULTS.height
            ? { height_mm: HD_RACK_DEFAULTS.height_mm }
            : {}),
        }
      : {}),
    view: "front", // Runtime only
  };
}
