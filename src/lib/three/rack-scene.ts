/**
 * Rack3D 机柜三维场景引擎
 * ============================================================================
 * 与框架无关的 Three.js 封装：输入"机柜 + 设备 + 场景元素"的归一化描述，
 * 输出可交互的 3D 场景。Svelte 侧只需要把布局 store 映射成本文件的
 * RackSceneRack[] / SceneProp[]。
 *
 * 建模规则（对齐企划 M2 表 2.1，全部为规则化程序建模，不依赖任何外部模型）：
 *   u_height          → 设备高度 = U 数 × 44.45mm（EIA-310 标准 1U）
 *   is_full_depth     → 全深机箱 / 半深机箱
 *   category / colour → 材质基色
 *   face              → 安装面（front / rear / both）
 *   position          → 以 1/6U 为最小单位的机架内位置
 *   bayed 分组        → 多柜沿 X 轴排列，柜间距 100mm
 *   运行状态（遥测）   → 面板指示灯颜色 + 机身材质整体染色
 *
 * 交互分层：
 *   - 机柜与柜内设备：**只读**，仅支持选中/聚焦，位置由布局数据决定；
 *   - 场景元素（Prop）：可在地平面上摆放、拖动、改色，机柜视为整体不可拆。
 */

import * as THREE from "three";
import {
  MeshBasicNodeMaterial,
  MeshStandardNodeMaterial,
  PostProcessing,
  WebGPURenderer,
} from "three/webgpu";
import {
  attribute,
  float,
  materialOpacity,
  mrt,
  normalView,
  output,
  pass,
  texture,
  uniform,
  uv,
  vec2,
} from "three/tsl";
import GTAONode from "three/examples/jsm/tsl/display/GTAONode.js";
import OutlineNode from "three/examples/jsm/tsl/display/OutlineNode.js";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import {
  LIGHT_APPEARANCE,
  countLightStates,
  type LightState,
} from "$lib/telemetry/hd-lights";
import { computeBeamRanges } from "$lib/utils/hd-frame";
import { hdCardWidthMm } from "$lib/utils/hd-card";
import { RAIL_MARGIN_END_MM } from "$lib/utils/hd-rail";
import {
  EcsLiteWorld,
  EntityKind,
  RenderDirtyBit,
  type EntityKindValue,
} from "./ecs/ecs-lite";
import { cubicBezierEase } from "./ecs/easing";

// 状态图标（用户提供的 iconfont SVG，单色字形；以 ?raw 引入后解析 path 数据）
import normalIcon from "./status-icons/正常.svg?raw";
import warnIcon from "./status-icons/告警.svg?raw";
import critIcon from "./status-icons/严重.svg?raw";
import offlineIcon from "./status-icons/离线.svg?raw";

/** EIA-310：1U = 44.45mm */
export const U_HEIGHT_M = 0.04445;
/** Rackula 内部定位单位：每 U 分 6 格 */
export const UNITS_PER_U = 6;
/** 并柜间距 100mm */
const BAY_GAP_M = 0.1;
/** HD 板卡前面板厚度（6mm） */
const CARD_PANEL_T = 0.006;
/**
 * HD 板卡坞 open frame 的顶 / 底 / 侧板厚度（8mm）。
 * 板卡在坞内按「整列高度」铺满时，上下各让出这一层板厚，避免面板与框板共面。
 */
const BAY_FRAME_T = 0.008;
/** HD 机柜柜体蓝（参考图的蓝色双开门机柜） */
const HD_CABINET_BLUE = 0x2b5fa5;
/** 设备前沿相对柜体前框的退让量：设备要缩在门框后面，不能贴脸 */
const DEVICE_FRONT_INSET_M = 0.07;

/** 机柜物理宽度：width_mm 优先，否则回退到旧英寸字段 */
function rackWidthMeters(rack: RackSceneRack): number {
  return (rack.widthMm ?? rack.widthIn * 25.4) / 1000;
}
/** 机柜物理高度：height_mm 优先，否则按标准 U 高计算 */
function rackHeightMeters(rack: RackSceneRack): number {
  return (rack.heightMm ?? rack.heightU * 44.45) / 1000;
}
/** 单 U 物理高度：HD 柜按 heightMm/heightU 精确等分 */
function rackUnitMeters(rack: RackSceneRack): number {
  return rackHeightMeters(rack) / rack.heightU;
}

/** 透视相机的基准视场角 */
const PERSPECTIVE_FOV = 45;
/**
 * 「正交」模式改用低 FOV 透视相机模拟：真正交投影下改变相机距离不会改变画面大小，
 * 与用户要求的「滚轮改变距离」在物理上冲突。8° 远摄投影视觉上足够接近正交，
 * 同时保留距离语义与 OrbitControls 原生 dolly。
 */
const ORTHO_SIM_FOV = 8;
/** 正交模拟是 8° 远摄：距离小于 3m 时构图几乎不变且容易穿进机柜，直接夹住。 */
const ORTHO_MIN_DISTANCE_M = 3;
/**
 * 正交模式下板卡聚焦距离固定下限：3m 时设备详情弹窗会挡住板卡本体，
 * 4.3m 是用户按画面占比校准过的距离，可让弹窗按既有屏占比规则自动收起。
 */
const ORTHO_CARD_FOCUS_DISTANCE_M = 4.3;
/** 透视模式仍允许贴近设备看细节。 */
const PERSPECTIVE_MIN_DISTANCE_M = 0.2;

/** 第 25 轮性能：默认把 DPR 夹到 1.25，避免高分屏下 GTAO 片元成本爆炸。 */
const DEFAULT_DPR_CAP = 1.25;
/** `?dpr=2` / `?quality=high` 可恢复到高清档，供截图与 A/B 对照。 */
const HIGH_DPR_CAP = 2;
/** 交互结束后多久恢复高质量 GTAO（仅 ?gtaoAdaptive=1 旧行为使用）。 */
const GTAO_IDLE_RESTORE_MS = 450;
/**
 * 第 27 轮：用户明确要求 GTAO 稳定高质量，默认常驻 high。
 * 交互期降档保留为 `?gtaoAdaptive=1` 的 A/B，不再默认启用。
 */
const GTAO_HIGH_SAMPLES = 32;
const GTAO_INTERACTIVE_SAMPLES = 8;
const GTAO_HIGH_RESOLUTION_SCALE = 1;
const GTAO_INTERACTIVE_RESOLUTION_SCALE = 0.5;
const GTAO_ADAPTIVE_PARAM = "gtaoAdaptive";
type GtaoQuality = "high" | "interactive";

function readDprCap(): number {
  if (typeof window === "undefined") return DEFAULT_DPR_CAP;
  const params = new URLSearchParams(window.location.search);
  const raw = params.get("dpr") ?? params.get("quality");
  if (raw === "2" || raw === "high") return HIGH_DPR_CAP;
  if (raw === "1") return 1;
  if (raw === "1.25") return 1.25;
  return DEFAULT_DPR_CAP;
}

/** 设备运行状态（由遥测层推导） */
export type DeviceStatus = "unknown" | "online" | "warn" | "crit" | "offline";

export const STATUS_COLOURS: Record<DeviceStatus, string> = {
  unknown: "#5a6478",
  online: "#3ddc84",
  warn: "#e0b341",
  crit: "#e05252",
  offline: "#6b7280",
};

/**
 * 机身整体染色强度：状态越异常，机身越向状态色靠拢。
 * 正常态只做轻微偏色，避免"一片绿"失去设备本色。
 */
const STATUS_TINTS: Record<DeviceStatus, number> = {
  unknown: 0,
  online: 0.35,
  warn: 0.62,
  crit: 0.72,
  offline: 0.65,
};

/**
 * 渲染模式（企划 M2 展示层）
 * - `solid`     默认实体渲染
 * - `wireframe` 蓝色线框 + 实体材质（看得清轮廓与结构）
 * - `xray`      蓝色线框 + 机柜半透明（能看穿机柜看到内部设备）
 */
export type RenderMode = "solid" | "wireframe" | "xray";

/**
 * 相机投影方式。
 * Rack3D 默认使用**正交相机**：机柜是规则几何体，正交投影没有透视收缩，
 * 更适合工程标注与尺寸判读。
 */
export type CameraMode = "ortho" | "perspective";

/** 视角预设 */
export type ViewPreset = "iso" | "front" | "side" | "top";

export const VIEW_PRESET_LABELS: Record<ViewPreset, string> = {
  iso: "默认视图（斜视）",
  front: "正视图",
  side: "侧视图",
  top: "顶视图",
};

/** 视角预设对应的相机方位向量（目标点 → 相机） */
const VIEW_DIRECTIONS: Record<ViewPreset, THREE.Vector3> = {
  iso: new THREE.Vector3(0.55, 0.4, 0.73).normalize(),
  front: new THREE.Vector3(0, 0.08, 1).normalize(),
  side: new THREE.Vector3(1, 0.08, 0).normalize(),
  // 顶视图留一点 Z 分量，避免与 +Y 轴完全共线导致方位角退化
  top: new THREE.Vector3(0, 1, 0.02).normalize(),
};

/** 可摆放的基础场景元素 */
export type PropKind = "cube" | "sphere" | "table" | "chair";

export const PROP_KIND_LABELS: Record<PropKind, string> = {
  cube: "立方体",
  sphere: "球体",
  table: "桌子",
  chair: "椅子",
};

/** 场景元素：只记录地平面坐标，高度由模型自身决定（地面优先交互） */
export interface SceneProp {
  id: string;
  kind: PropKind;
  /** 地平面 X（米） */
  x: number;
  /** 地平面 Z（米） */
  z: number;
  /** 绕 Y 轴旋转（弧度） */
  rotation: number;
  /** 主色 */
  colour: string;
}

/** 场景元素可选配色（Dracula 主题色板） */
export const PROP_PALETTE: readonly string[] = [
  "#8be9fd",
  "#50fa7b",
  "#f1fa8c",
  "#ffb86c",
  "#ff79c6",
  "#bd93f9",
  "#f8f8f2",
  "#6272a4",
];

/** 线框颜色：取主题主色 cyan，与「活动机柜高亮」的蓝紫 `#7aa2ff` 区分开 */
const WIRE_COLOUR = 0x8be9fd;
/** 活动机柜高亮色 */
const HIGHLIGHT_COLOUR = 0x7aa2ff;
/** 选中描边色：取主题选中色（粉），与青色线框区分 */
const SELECT_COLOUR = 0xff79c6;

/**
 * 三维场景主题（黑 / 白）。
 *
 * 两套主题都刻意**压低彩度**：机身做灰度化，只保留状态色（绿 / 琥珀 / 红）
 * 承担语义。配色与打光风格对齐参考图「Future Smart Campus」——
 * 近黑的视口底色、浅灰地面、柔和而不刺眼的多光源。
 */
export type SceneTheme = "dark" | "light";

export const SCENE_THEME_LABELS: Record<SceneTheme, string> = {
  dark: "暗色",
  light: "亮色",
};

interface ThemePalette {
  /** 视口清屏色（本场景不使用雾，仅作为背景） */
  background: number;
  /** 地面网格：主线 / 次线 */
  gridMajor: number;
  gridMinor: number;
  /**
   * 地面网格线不透明度。网格只是"地面在哪"的参考，太实会喧宾夺主
   * （尤其亮色主题下深色线在浅底上非常扎眼），统一压到 30%。
   */
  gridOpacity: number;
  /** 地面底板。**与背景同色**：地面只靠网格线示意，不再做成一块可辨的"板" */
  floor: number;
  /** 机柜框架 / 侧板 / U 位刻度线 */
  frame: number;
  side: number;
  tick: number;
  /** 线框叠加层颜色（亮色主题下青色不可见，换深青） */
  wire: number;
  /** 机身灰度化强度：0 = 保留原色，1 = 完全灰度 */
  mono: number;
  /** 设备前面板凹槽 / 指示灯底壳：暗主题下近黑，亮主题下必须是中灰 */
  bezel: number;
  ledBase: number;
  /** 机身明度基准：把各种基色收敛到同一档明度，避免深浅差异过大 */
  deviceLightness: number;
  /**
   * 材质金属度 / 粗糙度。
   * 关键坑位：three.js 的 MeshStandardMaterial 在**没有环境贴图**时，
   * 金属度越高漫反射越少、镜面又无处可反射 → 直接渲染成近黑。
   * 暗色主题下"近黑金属"是想要的效果，亮色主题下就是灾难（浅底黑块），
   * 所以必须由主题决定，而不是写死在材质里。
   */
  frameMetalness: number;
  frameRoughness: number;
  deviceMetalness: number;
  deviceRoughness: number;
  sideMetalness: number;
  /** 环境光 / 半球光 / 主光 / 补光 */
  ambient: number;
  ambientIntensity: number;
  hemiSky: number;
  hemiGround: number;
  hemiIntensity: number;
  keyIntensity: number;
  fillColour: number;
  fillIntensity: number;
  /** 实体模式下侧板的不透明度 */
  sideOpacity: number;
}

const THEMES: Record<SceneTheme, ThemePalette> = {
  dark: {
    // #191a21：与 2D 画布背景一致（用户指定）；配合合并通道的 sRGB 输出编码，
    // 所见即所得（此前合并通道缺这步编码，任何背景色都会显示得远比设定值黑）
    background: 0x191a21,
    gridMajor: 0x4a5364,
    gridMinor: 0x2f3644,
    gridOpacity: 0.3,
    // 地面与背景同色（0x191a21）：地面不再是一块可辨的"板"，
    // 只靠 30% 的网格线示意"地面在哪"，机柜因此显得干净、不压背景。
    floor: 0x191a21,
    frame: 0x828c99,
    side: 0x39404c,
    tick: 0x4b5361,
    wire: 0x8be9fd,
    mono: 0.85,
    bezel: 0x1b1f27,
    ledBase: 0x2a2f3a,
    deviceLightness: 0.72,
    // 金属度从 0.65 降到 0.35：无环境贴图时金属度会让漫反射变暗，
    // 暗色主题保留一点金属感即可，整体亮度靠降低金属度 + 提高半球光拿到。
    frameMetalness: 0.35,
    frameRoughness: 0.6,
    deviceMetalness: 0.12,
    deviceRoughness: 0.6,
    sideMetalness: 0.15,
    ambient: 0xffffff,
    ambientIntensity: 0.72,
    hemiSky: 0xe6edfa,
    // 半球光的地面色决定"朝下 / 背光面"的补光强度。
    // 原值 0x2b313c 太暗，等于把模型的暗部又压了一遍，这里提到中灰。
    hemiGround: 0x59626f,
    hemiIntensity: 2.8,
    keyIntensity: 2.2,
    fillColour: 0xa8c4ff,
    fillIntensity: 1.45,
    sideOpacity: 0.32,
  },
  light: {
    background: 0xe9e9e9,
    gridMajor: 0xa4acb7,
    gridMinor: 0xc5cbd3,
    gridOpacity: 0.3,
    // 同暗色：地面与背景同色（0xe9e9e9）。旧值 0xe8ebef 比背景还亮，
    // 整块地面白得发飘，把机柜压成了剪影。
    floor: 0xe9e9e9,
    frame: 0xb2bac4,
    side: 0xd6dbe2,
    tick: 0xc0c7d0,
    wire: 0x0e7490,
    mono: 0.88,
    bezel: 0x7c848e,
    ledBase: 0x9aa2ac,
    deviceLightness: 0.88,
    // 亮色主题刻意做成"哑光"：低金属度 + 高粗糙度，避免浅底上的黑块
    frameMetalness: 0.06,
    frameRoughness: 0.82,
    deviceMetalness: 0.04,
    deviceRoughness: 0.62,
    sideMetalness: 0.05,
    ambient: 0xffffff,
    ambientIntensity: 1.0,
    hemiSky: 0xffffff,
    hemiGround: 0xced3da,
    hemiIntensity: 2.3,
    keyIntensity: 1.9,
    fillColour: 0xdce6ff,
    fillIntensity: 1.0,
    sideOpacity: 0.55,
  },
};

/** 把数据里的基色折算成当前主题下的机身色（灰度化 + 明度收敛） */
function themeDeviceColour(
  dataColour: THREE.Color,
  palette: ThemePalette,
): THREE.Color {
  const out = dataColour.clone();
  const lum = 0.2126 * out.r + 0.7152 * out.g + 0.0722 * out.b;
  out.lerp(new THREE.Color(lum, lum, lum), palette.mono);
  const target = palette.deviceLightness;
  out.lerp(new THREE.Color(target, target, target), 0.3);
  return out;
}

/**
 * 静态细节几何合并（性能 P0）：把同一父容器下、同一材质实例、同一 deviceId 的
 * 多个静态 detail mesh 合成一个 mesh，显著降低 draw call。
 *
 * 安全性约束：
 * - 只合并登记在 detailMaterials 里的实物色固定件（PCB / D-sub / 导轨 / 螺丝 / 拉手…），
 *   机身、灯、文字标注、侧板、框架都不动；
 * - 保留交互标记（doorHandle / bayHandleMount / breakerIndicator / lightIndex）的 mesh 独立；
 * - 同组内 deviceId 必须一致，避免跨设备合并破坏拾取与状态动画；
 * - 材质实例不变 → applyRackOpacity 的降透明链路照常生效；
 * - 变换烘焙进几何体，合并 mesh 挂回原父容器 → 动画 Group（cardGroup）位移仍生效。
 *
 * @returns 合并掉的 mesh 数（原 mesh 数 - 新 mesh 数）
 */
function mergeStaticDetailMeshes(
  group: THREE.Group,
  detailMaterials: ReadonlySet<THREE.Material>,
): number {
  // key = parent + material + deviceId，值 = 同组 mesh
  type Bucket = { parent: THREE.Object3D; material: THREE.Material; deviceId: string; meshes: THREE.Mesh[] };
  const buckets = new Map<string, Bucket>();

  group.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh || Array.isArray(mesh.material)) return;
    const ud = mesh.userData;
    // 交互 / 验证标记件保持独立。
    if (ud.doorHandle || ud.bayHandleMount || ud.breakerIndicator || ud.lightIndex !== undefined) return;
    // 设备外壳与交互占位盒要独立保留，否则设备级「只留半透明外壳」会失效。
    if (ud.deviceShell || ud.simPlaceholder) return;
    if (ud.noShadow && ud.opacity === 0) return;
    const mat = mesh.material as THREE.Material;
    if (!detailMaterials.has(mat)) return;
    const deviceId = typeof ud.deviceId === "string" ? ud.deviceId : "";
    const parent = mesh.parent;
    if (!parent) return;
    // 用 parent.uuid + material.uuid + deviceId 作为分组键
    const key = `${parent.uuid}|${mat.uuid}|${deviceId}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { parent, material: mat, deviceId, meshes: [] };
      buckets.set(key, bucket);
    }
    bucket.meshes.push(mesh);
  });

  let removed = 0;
  for (const bucket of buckets.values()) {
    if (bucket.meshes.length < 2) continue;
    const baked: THREE.BufferGeometry[] = [];
    let anyShadow = false;
    for (const mesh of bucket.meshes) {
      mesh.updateMatrix();
      const g = mesh.geometry.clone();
      g.applyMatrix4(mesh.matrix);
      // 第 42 轮：mergeGeometries 要求所有输入**属性集合完全一致**。
      // 只要有任何一个几何缺 normal，合并结果就整体缺这个概念 ——
      // WebGPU 侧会报 `THREE.TSL: Vertex attribute "normal" not found on geometry`，
      // 该材质的光照直接退化为常量。这里统一补齐，保证合并前后属性齐整。
      if (!g.getAttribute("normal")) g.computeVertexNormals();
      baked.push(g);
      anyShadow = anyShadow || mesh.castShadow;
    }
    let merged: THREE.BufferGeometry | null = null;
    try {
      merged = mergeGeometries(baked, false);
    } catch {
      merged = null;
    }
    for (const g of baked) g.dispose();
    if (!merged) continue;

    const combined = new THREE.Mesh(merged, bucket.material);
    combined.castShadow = anyShadow;
    combined.receiveShadow = false;
    combined.userData = {
      rackId: bucket.meshes[0]!.userData.rackId,
      deviceId: bucket.deviceId,
      mergedDetail: true,
    };
    bucket.parent.add(combined);
    for (const mesh of bucket.meshes) {
      mesh.parent?.remove(mesh);
      mesh.geometry.dispose();
      removed += 1;
    }
  }
  return removed;
}

/**
 * 单设备静态细节顶点色合并（性能下一步，A/B 可用 ?noVertexMerge=1 关闭）：
 * 在 P0 同材质合并之后，把同一父容器、同一 deviceId 的多个 detail mesh
 * 再合成一个 mesh，用顶点颜色保留各零件原本的实物色。
 *
 * 安全性约束：
 * - 只处理 detailMaterials 里的固定色静态件；机身 / 状态灯 / 文字面片 /
 *   空开状态窗 / 插拔占位盒 / 把手安装座全部保持独立；
 * - 机身材质必须独立，否则状态染色与主题折算会乘到顶点色上导致颜色错乱；
 * - 新材质仍登记进 detailMaterials，降透明 / xray 链路照常生效；
 * - 合并 mesh 保留 rackId / deviceId，拾取与选中轮廓链不变。
 */
function mergeDeviceDetailVertexColors(
  group: THREE.Group,
  detailMaterials: THREE.MeshStandardMaterial[],
  excludedMaterials: ReadonlySet<THREE.Material>,
): number {
  type Bucket = {
    parent: THREE.Object3D;
    deviceId: string;
    meshes: THREE.Mesh[];
    roughnessSum: number;
    metalnessSum: number;
  };
  const eligible = new Set<THREE.Material>(detailMaterials);
  const buckets = new Map<string, Bucket>();

  group.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh || Array.isArray(mesh.material)) return;
    const ud = mesh.userData;
    const deviceId = ud.deviceId;
    if (typeof deviceId !== "string" || deviceId.length === 0) return;
    // 状态 / 动画 / 交互件必须独立。
    if (
      ud.deviceShell ||
      ud.lightIndex !== undefined ||
      ud.breakerIndicator ||
      ud.simPlaceholder ||
      ud.bayHandleMount ||
      ud.doorHandle ||
      ud.noShadow
    ) return;
    // 空开拨杆挂在可旋转 pivot 下；合并到父级会破坏开关动画。
    let pivotAncestor: THREE.Object3D | null = mesh;
    while (pivotAncestor) {
      if (pivotAncestor.userData?.simBreakerPivot === true) return;
      pivotAncestor = pivotAncestor.parent;
    }

    const mat = mesh.material as THREE.MeshStandardMaterial;
    if (!eligible.has(mat) || excludedMaterials.has(mat)) return;
    // 状态窗标记在 material.userData 上（不是 mesh.userData），必须在这里排除，
    // 否则空开状态窗会被顶点色合并，状态切换与探针都会失效。
    if (mat.userData?.breakerIndicator || mat.userData?.blinkHz) return;
    if (mat.transparent || mat.map) return;
    const parent = mesh.parent;
    if (!parent) return;

    const key = `${parent.uuid}|${deviceId}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = {
        parent,
        deviceId,
        meshes: [],
        roughnessSum: 0,
        metalnessSum: 0,
      };
      buckets.set(key, bucket);
    }
    bucket.meshes.push(mesh);
    bucket.roughnessSum += mat.roughness ?? 0.6;
    bucket.metalnessSum += mat.metalness ?? 0.1;
  });

  let removed = 0;
  for (const bucket of buckets.values()) {
    if (bucket.meshes.length < 2) continue;
    const baked: THREE.BufferGeometry[] = [];
    let anyShadow = false;
    for (const mesh of bucket.meshes) {
      mesh.updateMatrix();
      const geometry = mesh.geometry.clone();
      geometry.applyMatrix4(mesh.matrix);
      const position = geometry.getAttribute("position");
      if (!position) {
        geometry.dispose();
        continue;
      }
      const colour = (mesh.material as THREE.MeshStandardMaterial).color;
      const colors = new Float32Array(position.count * 3);
      for (let i = 0; i < position.count; i += 1) {
        colors[i * 3] = colour.r;
        colors[i * 3 + 1] = colour.g;
        colors[i * 3 + 2] = colour.b;
      }
      geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
      // 同上：缺 normal 会让合并结果整体丢失法线，TSL 报 "normal not found"。
      if (!geometry.getAttribute("normal")) geometry.computeVertexNormals();
      baked.push(geometry);
      anyShadow = anyShadow || mesh.castShadow;
    }
    if (baked.length < 2) {
      for (const geometry of baked) geometry.dispose();
      continue;
    }

    let merged: THREE.BufferGeometry | null = null;
    try {
      merged = mergeGeometries(baked, false);
    } catch {
      merged = null;
    }
    for (const geometry of baked) geometry.dispose();
    if (!merged) continue;

    const count = bucket.meshes.length;
    const material = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      roughness: bucket.roughnessSum / count,
      metalness: bucket.metalnessSum / count,
    });
    material.userData.mergedVertexDetails = true;
    const combined = new THREE.Mesh(merged, material);
    combined.castShadow = anyShadow;
    combined.receiveShadow = false;
    combined.userData = {
      rackId: bucket.meshes[0]!.userData.rackId,
      deviceId: bucket.deviceId,
      mergedDetail: true,
      mergedVertexDetails: true,
    };
    bucket.parent.add(combined);
    for (const mesh of bucket.meshes) {
      mesh.parent?.remove(mesh);
      mesh.geometry.dispose();
      removed += 1;
    }
    // 新材质也要参与降透明 / xray，不能成为漏网的实心细节。
    detailMaterials.push(material);
  }
  return removed;
}

/**
 * 静态设备实例化：把同一机柜内「几何完全相同 + 材质参数相同」的顶点色 detail
 * 合成一个 InstancedMesh，用实例矩阵还原各自位置，进一步压低 draw call。
 *
 * 安全性约束：
 * - 只处理 `mergedVertexDetails` 网格；动画/状态件所在祖先打 `noInstancing` 后排除；
 * - 几何按包围盒中心归零，实例矩阵把中心位移补回来，所以相同型号即使装在
 *   不同 U 位 / 不同导轨横坐标也能共用一份几何；
 * - 每柜独立批次，材质仍留在 detailMaterials，降透明 / xray 链路不变；
 * - 每个实例生成一个只在遮罩层渲染的轮廓代理，保证选中单个实例不会描出整批；
 * - 批 mesh 带 `instancedDeviceIds`，拾取时把 instanceId 映射回 deviceId。
 */
function geometryFingerprint(geometry: THREE.BufferGeometry): string {
  let hash = 0x811c9dc5;
  const mix = (value: number): void => {
    hash ^= Math.round(value * 1e5) | 0;
    hash = Math.imul(hash, 0x01000193);
  };
  for (const name of ["position", "normal", "color", "uv"] as const) {
    const attribute = geometry.getAttribute(name);
    if (!attribute) {
      mix(-1);
      continue;
    }
    mix(attribute.itemSize);
    mix(attribute.count);
    const array = attribute.array as ArrayLike<number>;
    for (let i = 0; i < array.length; i += 1) mix(array[i] ?? 0);
  }
  const index = geometry.getIndex();
  mix(index?.count ?? -1);
  if (index) {
    const array = index.array as ArrayLike<number>;
    for (let i = 0; i < array.length; i += 1) mix(array[i] ?? 0);
  }
  return `${hash >>> 0}:${geometry.getAttribute("position")?.count ?? 0}`;
}

/**
 * 给 InstancedMesh 生成 uuid。
 *
 * 历史做法是「同机柜同桶永远复用同一个 uuid」，目的是让 three/webgpu 的
 * `RenderObject.getMaterialCacheKey()`（它把 `InstancedMesh.uuid` 编进
 * NodeBuilder 缓存键）跨重建命中缓存，省掉 30+ 个实例批重新 build 节点图。
 *
 * **这条捷径是错的，已废弃。** 决定性证据（tools/_probe-drawguard.mjs）：
 * 场景里**没有任何**网格满足 `count > instanceColor.count`，但 WebGPU 仍然报
 *
 *   `Instance range (first: 0, count: 216) requires a larger buffer (2592)
 *    than the bound buffer size (648) of the vertex buffer at slot 2 with stride 12`
 *   → `[Invalid CommandBuffer] is invalid due to a previous error`
 *
 * 也就是说：新网格复用了旧网格 uuid 对应的**缓存绑定**，绑的是旧实例属性
 * buffer（54 个实例），画的却是新实例数（72 / 216）。命令缓冲区作废后画面
 * 直接冻结 —— 表现为「复制完就卡死」「拉近报错」「板卡坞模型丢失」。
 *
 * 现在每个 InstancedMesh 都拿**全局唯一**的 uuid：前四段仍由桶 key 决定
 * （便于日志里认得出是哪个批），最后一段是单调递增序号，永不重复。
 */
let instancedUuidSeq = 0;

function stableInstancedUuid(key: string): string {
  const fnv = (seed: number): number => {
    let hash = seed >>> 0;
    for (let i = 0; i < key.length; i += 1) {
      hash ^= key.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash;
  };
  const hex = [
    fnv(0x811c9dc5),
    fnv(0x01000193),
    fnv(0x9e3779b9),
    fnv(0x85ebca6b),
  ]
    .map((value) => value.toString(16).padStart(8, "0"))
    .join("");
  instancedUuidSeq += 1;
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${instancedUuidSeq
    .toString(16)
    .padStart(12, "0")}`;
}

/** 保留调用点（uuid 已全局唯一，无需归还占用）。 */
function releaseInstancedUuid(_uuid: string): void {
  /* no-op */
}

/** 供 health() 暴露：已分配的实例批 uuid 数。 */
export function instancedUuidCollisionCount(): number {
  return instancedUuidSeq;
}

function instancingMaterialFingerprint(material: THREE.MeshStandardMaterial): string {
  return [
    material.vertexColors ? 1 : 0,
    // 非顶点色合并件（导轨 detail）颜色固定在材质上，必须进指纹，否则不同色会被错批。
    material.vertexColors ? 0 : (material.color?.getHex() ?? 0),
    Math.round((material.roughness ?? 0) * 1e4),
    Math.round((material.metalness ?? 0) * 1e4),
    material.side,
    material.transparent ? 1 : 0,
  ].join(":");
}

function hasNoInstancingAncestor(object: THREE.Object3D | null): boolean {
  let node = object;
  while (node) {
    if (node.userData?.noInstancing === true) return true;
    node = node.parent;
  }
  return false;
}

/** 第 57 轮：detail 合批准入被拒的原因（整柜合批与增量合批共用同一套规则）。 */
type DetailBatchReject =
  | "not-mesh"
  | "instanced"
  | "no-device"
  | "bad-material"
  | "merged-no-instancing"
  | "merged-transparent"
  | "shell-disabled"
  | "interactive"
  | "transparent"
  | "vertex-colors"
  | "no-instancing";

interface DetailBatchVerdict {
  ok: boolean;
  reason?: DetailBatchReject;
  isMergedDetail: boolean;
  outlineProxy: boolean;
}

/**
 * 第 57 轮：把「能不能进共享 detail 批」的判定抽出来。
 *
 * 以前这段规则只写在 `batchStaticDeviceDetails()` 里，而增量路径（从零建模 /
 * 增量克隆）压根不跑合批 —— 实测增量新增的卡 14 个 mesh 里 11 个本可合批，
 * 却全部裸奔成独立 Mesh + 独立材质。抽成公共函数后两条路径共用，避免规则漂移。
 */
function detailBatchEligibility(
  mesh: THREE.Mesh,
  instanceColorEnabled: boolean,
  shellPartsEnabled: boolean,
): DetailBatchVerdict {
  if ((mesh as THREE.InstancedMesh).isInstancedMesh === true) {
    return { ok: false, reason: "instanced", isMergedDetail: false, outlineProxy: false };
  }
  const ud = mesh.userData as Record<string, unknown>;
  const isMergedDetail = ud.mergedDetail === true;
  const deviceId = ud.deviceId;
  if (typeof deviceId !== "string" || deviceId.length === 0) {
    return { ok: false, reason: "no-device", isMergedDetail, outlineProxy: false };
  }
  const material = mesh.material as THREE.MeshStandardMaterial;
  if (!material?.isMeshStandardMaterial || material.map) {
    return { ok: false, reason: "bad-material", isMergedDetail, outlineProxy: false };
  }
  const noInstancing = hasNoInstancingAncestor(mesh);
  if (isMergedDetail) {
    // 板卡 detail 的父组（cardGroup）带 noInstancing，但同型号板卡的合并几何
    // 完全一致，可以在实例批里用「每实例独立矩阵」表达各自的插拔位移。
    if (!instanceColorEnabled && noInstancing) {
      return { ok: false, reason: "merged-no-instancing", isMergedDetail, outlineProxy: false };
    }
    // 板卡 detail 的材质为了整卡渐隐被标成 transparent；进入共享批后逐卡渐隐
    // 改由实例 alpha 表达，所以允许进批。
    if (material.transparent && !instanceColorEnabled) {
      return { ok: false, reason: "merged-transparent", isMergedDetail, outlineProxy: false };
    }
    return { ok: true, isMergedDetail, outlineProxy: !noInstancing };
  }
  if (!shellPartsEnabled) {
    return { ok: false, reason: "shell-disabled", isMergedDetail, outlineProxy: false };
  }
  const interactive =
    ud.deviceShell === true ||
    ud.simPlaceholder === true ||
    ud.doorHandle !== undefined ||
    ud.lightIndex !== undefined ||
    ud.breakerIndicator === true ||
    ud.lanCable === true ||
    ud.noInstancing === true;
  if (interactive) {
    return { ok: false, reason: "interactive", isMergedDetail, outlineProxy: false };
  }
  if (material.transparent && !instanceColorEnabled) {
    return { ok: false, reason: "transparent", isMergedDetail, outlineProxy: false };
  }
  if (material.vertexColors) {
    return { ok: false, reason: "vertex-colors", isMergedDetail, outlineProxy: false };
  }
  if (noInstancing && !instanceColorEnabled) {
    return { ok: false, reason: "no-instancing", isMergedDetail, outlineProxy: false };
  }
  return { ok: true, isMergedDetail, outlineProxy: false };
}

interface InstanceBucket {
  key: string;
  geometry: THREE.BufferGeometry;
  material: THREE.MeshStandardMaterial;
  castShadow: boolean;
  items: Array<{
    mesh: THREE.Mesh;
    matrix: THREE.Matrix4;
    centre: THREE.Vector3;
    /** 静态 detail 才需要轮廓代理；板卡内 detail / 设备壳体件沿用整组轮廓。 */
    outlineProxy: boolean;
    /** 合批前的原始颜色，空开状态窗用它初始化 instanceColor。 */
    colour: THREE.Color;
  }>;
  /** 空开状态窗批：材质基色改白，颜色完全由 instanceColor 决定。 */
  isIndicator: boolean;
}

/** 临时诊断：静态 detail 实例批的筛选过程计数。 */
export const batchDebug = {
  traversed: 0,
  eligible: 0,
  buckets: 0,
  items: 0,
  shellCandidate: 0,
  shellReject: {
    disabled: 0,
    interactive: 0,
    noInstancing: 0,
    transparent: 0,
    vertexColors: 0,
    noDevice: 0,
    badMaterial: 0,
  },
};

/**
 * 共享 detail 批材质缓存。
 *
 * 每次全量重建都会重新生成 InstancedMesh；若顺带新建 MeshStandardNodeMaterial，
 * WebGPU 会在下一帧为每个材质重建 NodeBuilder / shader，复制带多个子模块的容器时
 * 实测一次重编译 0.9–1.1s。材质按「机柜 + 几何无关指纹」缓存后，同指纹批次复用
 * 同一个材质实例，NodeBuilder 只在本机柜第一次使用时构建。
 * 机柜 id 进 key 是为了保持逐柜透明度 / xray 状态互不串色。
 */
const sharedBatchMaterialCache = new Map<string, MeshStandardNodeMaterial>();
const sharedLanPoolMaterialCache = new Map<string, MeshStandardNodeMaterial>();
const sharedSocketPoolMaterialCache = new Map<string, MeshStandardNodeMaterial>();
/**
 * 灯池颜色完全走 instanceColor，材质本身没有逐柜状态，可全场景复用。
 *
 * 第 61 轮：从 `MeshBasicMaterial` 换成 `MeshBasicNodeMaterial` —— 板卡插拔时
 * 指示灯必须跟着整卡一起渐隐。旧材质没有 `opacityNode`，逐实例 alpha 无处可挂，
 * 用户看到的就是「卡都淡没了，一排彩色指示灯还亮在原地」。
 *
 * 第 65 轮：渐隐改成**噪点透明**（`alphaHash`），材质回到不透明通道。
 */
const sharedLampInstancedMaterial = new MeshBasicNodeMaterial({
  color: 0xffffff,
  toneMapped: false,
  transparent: false,
  alphaHash: true,
  depthWrite: true,
});
sharedLampInstancedMaterial.userData.sharedPoolMaterial = true;
sharedLampInstancedMaterial.opacityNode = attribute(
  "lampAlpha",
  "float",
) as unknown as ReturnType<typeof float>;
let sharedBatchMaterialHits = 0;
let sharedBatchMaterialMisses = 0;



// ---- 第 58 轮：设备主体（deviceShell）实例批 ----
const sharedShellMaterialCache = new Map<string, MeshStandardNodeMaterial>();
let shellUnitGeometry: THREE.BoxGeometry | null = null;
/** 主体溢出批序号：同一个机柜可能有多个主体批，uuid 必须全局唯一。 */
let shellBatchSeq = 0;
/**
 * 主体批容量下限。实例只有矩阵 + 颜色 + alpha + emissive，512 个槽位不到 60KB，
 * 但能覆盖「一个柜子塞满板卡 + 复制几次整坞」的场景，避免频繁开溢出批。
 */
const SHELL_BATCH_MIN_CAPACITY = 512;
function shellBatchCapacity(demand: number): number {
  return Math.max(poolCapacity(Math.max(1, demand)), SHELL_BATCH_MIN_CAPACITY);
}
function getShellUnitGeometry(): THREE.BoxGeometry {
  if (!shellUnitGeometry) {
    shellUnitGeometry = new THREE.BoxGeometry(1, 1, 1);
    shellUnitGeometry.userData.sharedGlobal = true;
  }
  return shellUnitGeometry;
}

/**
 * 轮廓代理材质：代理挂在 `PROXY_IDLE_LAYER` 上、相机看不到、射线打不到，
 * 它存在的唯一目的是「给 `Box3.setFromObject` 一个非空包围盒」+「当变换载体」。
 * 全场景共用一个实例，克隆体也共享（`sharedPoolMaterial` 让
 * `cloneMaterialsForDevice()` 跳过它）。
 */
const shellProxyMaterial = new THREE.MeshBasicMaterial({ color: 0x000000 });
shellProxyMaterial.userData = { sharedPoolMaterial: true, shellProxy: true };

/**
 * 设备主体实例批材质：颜色全走 instanceColor，渐隐走 `shellAlpha`，
 * 状态强调走 `shellEmissive` —— 三者都是实例属性，材质本身整柜共用一个。
 * 旧实现每台设备一个 `MeshStandardMaterial`，42 张卡就是 42 个材质 + 42 次
 * 节点图构建。
 */
function getShellBatchMaterial(rackId: string): MeshStandardNodeMaterial {
  const cached = sharedShellMaterialCache.get(rackId);
  if (cached) return cached;
  const material = new MeshStandardNodeMaterial({
    color: 0xffffff,
    roughness: 0.5,
    metalness: 0.3,
    transparent: false,
    alphaHash: true,
    depthWrite: true,
  });
  material.userData = { sharedBatchCache: true, shellBatch: true };
  material.opacityNode = (
    attribute("shellAlpha", "float") as unknown as ReturnType<typeof float>
  ).mul(materialOpacity) as unknown as ReturnType<typeof float>;
  material.emissiveNode = attribute("shellEmissive", "vec3");
  sharedShellMaterialCache.set(rackId, material);
  return material;
}

function getSharedBatchMaterial(
  rackId: string,
  baseMaterial: THREE.MeshStandardMaterial,
  isIndicator: boolean,
): MeshStandardNodeMaterial {
  const key = [
    rackId,
    instancingMaterialFingerprint(baseMaterial),
    baseMaterial.depthWrite ? 1 : 0,
    isIndicator ? 1 : 0,
  ].join("|");
  const cached = sharedBatchMaterialCache.get(key);
  if (cached) {
    sharedBatchMaterialHits += 1;
    return cached;
  }
  sharedBatchMaterialMisses += 1;
  const material = new MeshStandardNodeMaterial({
    color: baseMaterial.color.clone(),
    roughness: baseMaterial.roughness,
    metalness: baseMaterial.metalness,
    vertexColors: baseMaterial.vertexColors,
    side: baseMaterial.side,
    // 第 65 轮：噪点透明 —— 不进透明通道，`depthWrite` 不再需要为混合让步。
    transparent: false,
    alphaHash: true,
    depthWrite: true,
  });
  material.userData = {
    ...baseMaterial.userData,
    sharedBatchCache: true,
  };
  const alphaNode = attribute(
    "batchAlpha",
    "float",
  ) as unknown as ReturnType<typeof float>;
  material.opacityNode = alphaNode.mul(
    materialOpacity,
  ) as unknown as ReturnType<typeof float>;
  if (isIndicator) material.color.setHex(0xffffff);
  sharedBatchMaterialCache.set(key, material);
  return material;
}

function getLanPoolMaterial(
  rackId: string,
  spec: { color: number; roughness: number; metalness: number },
): MeshStandardNodeMaterial {
  const key = `${rackId}|${spec.color}|${Math.round(spec.roughness * 1e4)}|${Math.round(spec.metalness * 1e4)}`;
  const cached = sharedLanPoolMaterialCache.get(key);
  if (cached) return cached;
  const material = new MeshStandardNodeMaterial({
    color: spec.color,
    roughness: spec.roughness,
    metalness: spec.metalness,
    // 第 65 轮：网线头改噪点透明。旧实现是 `transparent + depthWrite: false`
    // （拔线时要能透出后面的插座），于是所有实例化网格世界位置都是 `[0,0,0]`、
    // 投影 z 相同，透明排序退化成按 id 画，网线头被后建的 detail / 主体批盖掉
    // （第 62 轮）。噪点透明不进透明通道，这类排序问题从根上消失。
    transparent: false,
    alphaHash: true,
    depthWrite: true,
  });
  material.userData.sharedPoolMaterial = true;
  const alphaNode = attribute(
    "poolAlpha",
    "float",
  ) as unknown as ReturnType<typeof float>;
  material.opacityNode = alphaNode as unknown as ReturnType<typeof float>;
  sharedLanPoolMaterialCache.set(key, material);
  return material;
}

/**
 * 实例池按「当前需求 + 冗余」预分配：新增同类设备只写空闲槽位，不再新建
 * InstancedMesh / BufferGeometry / NodeBuilder。mesh.count 仍只覆盖在用槽位，
 * 多余容量在写入前不参与绘制。
 */
/**
 * 第 61 轮：插座池材质（仅 `?socketPool=1` 开启时使用）。
 *
 * 旧实现用裸 `MeshStandardMaterial` 并登记进 `detailMaterials`，于是
 * ① 没有逐实例 alpha，整卡拔出时插座要等卡完全消失才零缩放；
 * ② 还会被 `applyRackOpacity` 复位成 `transparent = false`。
 * 这里与 LAN 池同构：NodeMaterial + `socketAlpha`，并由 `applyRackOpacity`
 * 的「始终 transparent」守卫接管。
 */
function getSocketPoolMaterial(
  rackId: string,
  spec: { color: number; roughness: number; metalness: number },
): MeshStandardNodeMaterial {
  const key = `${rackId}|socket|${spec.color}|${Math.round(spec.roughness * 1e4)}|${Math.round(spec.metalness * 1e4)}`;
  const cached = sharedSocketPoolMaterialCache.get(key);
  if (cached) return cached;
  const material = new MeshStandardNodeMaterial({
    color: spec.color,
    roughness: spec.roughness,
    metalness: spec.metalness,
    transparent: false,
    alphaHash: true,
    depthWrite: true,
  });
  material.userData.sharedPoolMaterial = true;
  material.opacityNode = attribute(
    "socketAlpha",
    "float",
  ) as unknown as ReturnType<typeof float>;
  sharedSocketPoolMaterialCache.set(key, material);
  return material;
}

/**
 * 第 62 轮（A3）· 第 63 轮修正：给无光照材质的几何补一份**单位**法线。
 *
 * `EdgesGeometry` / `GridHelper` / Sprite 的几何只有 position（+uv / color）。
 * three/webgpu 的节点图在顶点阶段仍会引用 `normal`，缺属性时每个材质报一次
 * `THREE.TSL: Vertex attribute "normal" not found on geometry`（实测正好 3 条：
 * 线框材质、机柜标签 Sprite、地面网格）。
 *
 * ⚠️ **第 62 轮补的是「全零」法线，那是错的**：主通道是 MRT（output + normalView），
 * `normalLocal` 经 `transformNormalToView(...).normalize()` —— 归一化零向量得 NaN，
 * NaN 写进法线缓冲后 GTAO 采样到 NaN，`sceneColour * gtao` 整片变黑。
 * 用户看到的症状是「机柜标签变成黑块、地面网格样式不对」。
 *
 * three 自己在缺属性时的回退值是 `vec3(0, 1, 0)`（见 nodes/accessors/Normal.js 的
 * `normalLocal`），所以这里补**同一个**单位向量：像素级等价于改动前，只是控制台干净。
 */
function ensureNormalAttribute(
  geometry: THREE.BufferGeometry,
  fallback: readonly [number, number, number] = [0, 1, 0],
): void {
  if (geometry.getAttribute("normal")) return;
  const count = geometry.getAttribute("position")?.count ?? 0;
  if (count === 0) return;
  const normals = new Float32Array(count * 3);
  for (let i = 0; i < count; i += 1) {
    normals[i * 3] = fallback[0];
    normals[i * 3 + 1] = fallback[1];
    normals[i * 3 + 2] = fallback[2];
  }
  geometry.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
}

function disposeGpuResources(
  geometries: Set<THREE.BufferGeometry>,
  materials: Set<THREE.Material>,
  textures: Set<THREE.Texture>,
): void {
  for (const geometry of geometries) geometry.dispose();
  for (const material of materials) material.dispose();
  for (const texture of textures) texture.dispose();
}

// 第 37 轮：冗余从 25% / 最少 2 提高到 50% / 最少 6。
// 池满时 tryApplyDeviceDelta 会退整柜重建（实测 256ms + 新材质首帧编译，
// 用户感知就是"加一个空坞就卡死"）。HD 坞的细节件每批通常只有 2–3 个实例，
// 旧冗余只够再加 2 个坞，加第 4 个就 reject。提高冗余让常见编辑不再触发回退，
// 多出的 InstancedMesh 容量不参与绘制（mesh.count 只覆盖在用槽位），几乎零成本。
/** 单批预热的硬超时：超时即放弃该批，避免 renderPaused 永久挂住。 */
const WARM_BATCH_TIMEOUT_MS = 8000;
/** 看门狗：暂停超过这么久就强制解锁（正常单批预热 1–2s 内结束）。 */
const RENDER_PAUSE_WATCHDOG_MS = 12000;
// 第 46 轮：再放宽一档。
// 用户现场报过 `Instance range count:202 requires a larger buffer (3232)
// than the bound buffer size (2160) ... stride 12` —— 即某个池的实例数
// 超过了构造时的容量，WebGPU 命令缓冲区直接作废、后续每帧都不再渲染。
// 容量只在建柜时按需求分配，增量新增设备不会扩容，所以冗余必须留得足够大。
const POOL_SPARE_RATIO = 2.0;
const POOL_SPARE_MIN = 24;
/**
 * 第 67 轮：实例批容量的**下限**。
 *
 * three r180 的 `InstanceNode.setup()` 里有一条硬分叉（`nodes/accessors/
 * InstanceNode.js`）：实例数 ≤ 1000 时实例矩阵走 **uniform buffer**，WGSL 里
 * 写成 `struct NodeBuffer_<自增 id>Struct { value : array<mat4x4<f32>, N> }`；
 * > 1000 才走 **vertex attribute**，名字固定。
 *
 * uniform buffer 那条路的 code 里同时烤进了「buffer 的自增 id」和「数组长度」，
 * 于是**每个新建批次生成的 shader code 都独一无二** → three 的 `programs` 缓存
 * （按 code 字符串寻址）永不命中 → 管线 cacheKey 永不相同。实测每放一种新设备
 * 都要新建 4~17 条管线，首屏预编译一条都命中不了，就是这个原因。
 *
 * 把容量统一抬到 1000 以上，实例矩阵改走 vertex attribute，code 里就只剩
 * 固定的 attribute 布局 —— 同几何 + 同材质的批次才能真正复用管线。
 * 代价是每批 64KB 实例矩阵缓冲（1024 × 16 × 4B），`mesh.count` 只覆盖在用槽位，
 * 不参与绘制。
 */
const INSTANCE_ATTR_MIN_CAPACITY = 1024;
function poolCapacity(demand: number): number {
  const spare = demand + Math.max(POOL_SPARE_MIN, Math.ceil(demand * POOL_SPARE_RATIO));
  // `?instUbo=1`：对照组开关，恢复「按需容量 + uniform buffer」的旧行为。
  if (new URLSearchParams(location.search).has("instUbo")) return spare;
  return Math.max(INSTANCE_ATTR_MIN_CAPACITY, spare);
}
const HIDDEN_INSTANCE_MATRIX = new THREE.Matrix4().makeScale(0, 0, 0);

// 第 56 轮：灯的几何统一成**单位盒**，尺寸烘进实例矩阵。
// 之前每种灯尺寸各建一个 BoxGeometry，池只能按几何引用匹配，于是「从零建模」
// 每种型号各建一个专属池、克隆溢出又各建一个 —— 实测 14 张卡涨到 15 个灯池。
// 单位盒 + 缩放之后，全机柜所有灯共用同一个几何与同一个材质，可以合并成 1 个池，
// 增量复制时也永远能复用同一个池（不再需要溢出池）。
const LAMP_DEPTH = 0.002;
let lampUnitGeometry: THREE.BoxGeometry | null = null;
/** 灯溢出池序号：保证同一个源池派生出的多个溢出池 uuid 不撞车。 */
let lampOverflowSeq = 0;
/** 增量 detail 批序号：同一个 key 可能有多个批（追加 / 溢出），uuid 必须各不相同。 */
let detailBatchSeq = 0;
function getLampUnitGeometry(): THREE.BoxGeometry {
  if (!lampUnitGeometry) {
    lampUnitGeometry = new THREE.BoxGeometry(1, 1, 1);
    // 模块级共享几何：柜子被整体移除时不能跟着 dispose（否则下一个柜要重新上传）。
    lampUnitGeometry.userData.sharedGlobal = true;
  }
  return lampUnitGeometry;
}
/**
 * 第 61 轮：灯池几何必须**每个池一份**。
 *
 * `lampAlpha` 是实例属性、只能挂在 geometry 上。共用单位盒会让所有灯池绑到
 * 同一份 alpha 缓冲 —— 各池的实例下标毫无关系，A 卡的灯淡出会把 B 卡同下标的
 * 灯一起抹掉。所以每个池克隆一份单位盒（24 个顶点，代价可忽略）并挂自己的 alpha。
 */
function createLampPoolGeometry(capacity: number): {
  geometry: THREE.BufferGeometry;
  alphaAttribute: THREE.InstancedBufferAttribute;
} {
  const geometry = getLampUnitGeometry().clone();
  // `clone()` 只复制 userData 的**引用**；沿用 sharedGlobal 标记会让这份几何
  // 永远不被 dispose。换成池私有的 userData。
  geometry.userData = { lampPoolGeometry: true };
  const alphaAttribute = new THREE.InstancedBufferAttribute(
    new Float32Array(capacity).fill(1),
    1,
  );
  alphaAttribute.setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute("lampAlpha", alphaAttribute);
  return { geometry, alphaAttribute };
}
/**
 * 第 56 轮：灯池容量下限。
 * 灯实例只有矩阵 + 颜色，512 个槽位不到 40KB，但能覆盖绝大多数「复制几张卡 /
 * 复制整坞」的场景，避免每复制几次就再开一个溢出池（= 多一个 draw call）。
 */
const LAMP_POOL_MIN_CAPACITY = 512;
function lampPoolCapacity(demand: number): number {
  return Math.max(poolCapacity(demand), LAMP_POOL_MIN_CAPACITY);
}
function allocatePoolSlot(runtime: RackRuntime, mesh: THREE.InstancedMesh): number {
  const free = runtime.poolFreeSlots.get(mesh);
  if (!free || free.length === 0) return -1;
  // 第 56 轮：取**最小**空闲下标（shift）而不是 pop。
  // 收尾代码按 `[count..capacity)` 重算空闲列表，只有「从低往高分配」时这个口径
  // 才是对的；pop 会把 count 顶到容量上限，重算就把空闲列表清空了。
  const index = free.shift()!;
  mesh.count = Math.max(mesh.count, index + 1);
  return index;
}

function releasePoolSlot(
  runtime: RackRuntime,
  mesh: THREE.InstancedMesh,
  index: number,
  alpha?: THREE.InstancedBufferAttribute,
): void {
  mesh.setMatrixAt(index, HIDDEN_INSTANCE_MATRIX);
  mesh.instanceMatrix.needsUpdate = true;
  if (alpha) {
    alpha.setX(index, 0);
    alpha.needsUpdate = true;
  }
  const free = runtime.poolFreeSlots.get(mesh);
  if (free && !free.includes(index)) free.push(index);
}

function hideUnusedInstances(
  mesh: THREE.InstancedMesh,
  from: number,
  capacity: number,
  alpha?: THREE.InstancedBufferAttribute,
): void {
  for (let i = from; i < capacity; i += 1) {
    mesh.setMatrixAt(i, HIDDEN_INSTANCE_MATRIX);
    if (alpha) alpha.setX(i, 0);
  }
  mesh.instanceMatrix.needsUpdate = true;
  if (alpha) alpha.needsUpdate = true;
}

function batchStaticDeviceDetails(
  rackId: string,
  group: THREE.Group,
  target: THREE.Group,
  deviceMeshes: Map<string, THREE.Object3D>,
  instanceColorEnabled: boolean,
  shellPartsEnabled: boolean,
): SharedDetailBatch[] {
  const buckets = new Map<string, InstanceBucket>();
  batchDebug.traversed = 0;
  batchDebug.eligible = 0;
  batchDebug.buckets = 0;
  batchDebug.items = 0;
  batchDebug.shellCandidate = 0;
  batchDebug.shellReject.disabled = 0;
  batchDebug.shellReject.interactive = 0;
  batchDebug.shellReject.noInstancing = 0;
  batchDebug.shellReject.transparent = 0;
  batchDebug.shellReject.vertexColors = 0;
  batchDebug.shellReject.noDevice = 0;
  batchDebug.shellReject.badMaterial = 0;
  group.updateMatrixWorld(true);
  const inverseRack = group.matrixWorld.clone().invert();

  group.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh) return;
    batchDebug.traversed += 1;
    // 第 57 轮：准入规则抽到 detailBatchEligibility()，增量合批共用同一套。
    const verdict = detailBatchEligibility(
      mesh,
      instanceColorEnabled,
      shellPartsEnabled,
    );
    if (!verdict.isMergedDetail) {
      if (verdict.reason === "no-device") batchDebug.shellReject.noDevice += 1;
      else if (verdict.reason === "bad-material") batchDebug.shellReject.badMaterial += 1;
      else if (verdict.reason === "shell-disabled") batchDebug.shellReject.disabled += 1;
      else if (verdict.reason === "interactive") batchDebug.shellReject.interactive += 1;
      else if (verdict.reason === "transparent") batchDebug.shellReject.transparent += 1;
      else if (verdict.reason === "vertex-colors") batchDebug.shellReject.vertexColors += 1;
      else if (verdict.reason === "no-instancing") batchDebug.shellReject.noInstancing += 1;
    }
    if (!verdict.ok) return;
    batchDebug.eligible += 1;
    const outlineProxy = verdict.outlineProxy;
    // 第 30 轮：导轨器件的 detail 由 mergeStaticDetailMeshes 输出（无顶点色），
    // 几何里烘着设备的世界 X 位置。这里统一按包围盒中心归零，用实例矩阵还原位置，
    // 于是同型号导轨器件即使分布在不同 U 位 / X 位也能共用一个实例批。
    // 第 31 轮：把「设备壳体件」（板卡坞框架、PCB 背板、侧导轨等）也纳入同一批。
    // 这类件此前没有 mergedDetail 标记，但几何指纹重复 30~36 次，是 192 件的大头。
    const material = mesh.material as THREE.MeshStandardMaterial;

    const geometry = mesh.geometry.clone();
    if (!geometry.boundingBox) geometry.computeBoundingBox();
    const box = geometry.boundingBox;
    if (!box || box.isEmpty()) {
      geometry.dispose();
      return;
    }
    const centre = box.getCenter(new THREE.Vector3());
    geometry.translate(-centre.x, -centre.y, -centre.z);

    const key = `${geometryFingerprint(geometry)}|${instancingMaterialFingerprint(material)}|${mesh.castShadow ? 1 : 0}|${outlineProxy ? 1 : 0}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = {
        key,
        geometry,
        material,
        castShadow: mesh.castShadow,
        items: [],
        isIndicator: material.userData?.breakerIndicator === true,
      };
      buckets.set(key, bucket);
    } else {
      // 同 key 的几何完全一致，保留第一份即可。
      geometry.dispose();
    }
    // 记录相对实例批父节点（target=rack 的 contentRoot）的静态基准矩阵；
    // 动画时按 parent（可能是 cardGroup）的实时世界矩阵重算。
    const relative = new THREE.Matrix4()
      .multiplyMatrices(inverseRack, mesh.matrixWorld)
      .multiply(new THREE.Matrix4().makeTranslation(centre.x, centre.y, centre.z));
    bucket.items.push({
      mesh,
      matrix: relative,
      centre: centre.clone(),
      outlineProxy,
      colour: material.color.clone(),
    });
  });

  const batches: SharedDetailBatch[] = [];
  for (const bucket of buckets.values()) {
    if (bucket.items.length < 2) {
      bucket.geometry.dispose();
      continue;
    }
    const ids = bucket.items.map((item) => String(item.mesh.userData.deviceId));
    // 逐实例 alpha：旧实现靠 cardGroup.visible 在动画结束后一次性隐藏共享件，
    // 导致板卡 PCB / 壳体在拔出中途仍是实心，只有文字和灯在淡出。
    // 共享材质不能逐卡改 opacity，这里和 LAN 池一样挂实例属性，透明度=材质 opacity × 实例 alpha。
    const capacity = poolCapacity(bucket.items.length);
    const alphas = new Float32Array(capacity).fill(1);
    const alphaAttribute = new THREE.InstancedBufferAttribute(alphas, 1);
    alphaAttribute.setUsage(THREE.DynamicDrawUsage);
    bucket.geometry.setAttribute("batchAlpha", alphaAttribute);

    // 空开状态窗：原材质会随设备状态改色，若直接作为批材质，一台切换会
    // 染掉整批（而且 sim.indicator 指向的原材质已不再被渲染）。改成白色基材质，
    // 每实例用 instanceColor 表达各自的绿 / 灰，状态切换只改对应实例。
    const baseMaterial = bucket.material;
    const batchMaterial = getSharedBatchMaterial(
      rackId,
      baseMaterial,
      bucket.isIndicator,
    );
    const batch = new THREE.InstancedMesh(
      bucket.geometry,
      batchMaterial,
      capacity,
    );
    batch.count = bucket.items.length;
    batch.uuid = stableInstancedUuid(`${rackId}|shared-detail|${bucket.key}`);
    batch.castShadow = bucket.castShadow;
    batch.receiveShadow = false;
    // 实例矩阵包含各实例的真实位置；关闭包围球裁剪，避免不同位置被错误剔除。
    batch.frustumCulled = false;
    batch.userData = {
      rackId: bucket.items[0]!.mesh.userData.rackId,
      instancedDeviceIds: ids,
      instancedStaticDetails: true,
      instancedShellParts: bucket.items.some((item) => !item.outlineProxy),
      breakerIndicatorBatch: bucket.isIndicator,
    };
    const instances: SharedDetailInstance[] = [];
    const indicatorInstances: SharedDetailBatch["indicatorInstances"] = [];
    for (let i = 0; i < bucket.items.length; i += 1) {
      const item = bucket.items[i]!;
      const deviceId = ids[i]!;
      batch.setMatrixAt(i, item.matrix);
      if (bucket.isIndicator) {
        batch.setColorAt(i, item.colour);
        indicatorInstances.push({ deviceId, index: i });
      }

      // 记录每个实例的父组与局部矩阵：动画或横轨位移时重算。
      // 旧实现只登记 noInstancing 祖先（板卡 cardGroup）内的件；导轨器件本体
      // 挂在各自的 railGroup 下，横轨快速路径平移 railGroup 后，静态实例矩阵
      // 仍停在旧位置，表现为「轮廓跟着走、可见模型没跟上」。这里统一登记所有
      // 带 deviceId 的实例，静态件多算一次矩阵的成本只在状态变化时发生。
      if (instanceColorEnabled) {
        instances.push({
          index: i,
          parent: item.mesh.parent!,
          localMatrix: item.mesh.matrix.clone(),
          centreOffset: new THREE.Matrix4().makeTranslation(
            item.centre.x,
            item.centre.y,
            item.centre.z,
          ),
          deviceId,
        });
        // 不能在这里 continue：导轨器件 / 非板卡设备的可见件被合批后，
        // deviceMeshes 需要这里创建的轮廓代理作为选中 / 聚焦目标；只有板卡
        // 这类 noInstancing 祖先下的件才不该建代理（outlineProxy=false）。
      }
      // 设备壳体件沿用 cage / cardGroup 的整体轮廓，不需要实例轮廓代理，
      // 更不能覆盖 deviceMeshes，否则设备级聚焦会退化成单个零件。
      if (!item.outlineProxy) continue;

      // 轮廓代理只在遮罩层出现：选中单个实例时不会描出整批设备。
      const proxy = new THREE.Mesh(bucket.geometry, bucket.material);
      proxy.applyMatrix4(item.matrix);
      proxy.castShadow = false;
      proxy.receiveShadow = false;
      proxy.raycast = () => {};
      proxy.layers.set(PROXY_IDLE_LAYER);
      proxy.userData = {
        rackId: batch.userData.rackId,
        deviceId,
        instanceOutlineProxy: true,
      };
      target.add(proxy);
      deviceMeshes.set(deviceId, proxy);
    }
    hideUnusedInstances(batch, bucket.items.length, capacity, alphaAttribute);
    batch.instanceMatrix.needsUpdate = true;
    if (bucket.isIndicator && batch.instanceColor) {
      batch.instanceColor.needsUpdate = true;
    }
    target.add(batch);
    batches.push({
      mesh: batch,
      key: bucket.key,
      instances,
      indicatorInstances,
      alphaAttribute,
      sourceMaterial: baseMaterial,
    });

    for (const item of bucket.items) {
      item.mesh.parent?.remove(item.mesh);
      item.mesh.geometry.dispose();
    }
  }
  batchDebug.buckets = buckets.size;
  batchDebug.items = [...buckets.values()].reduce(
    (sum, bucket) => sum + bucket.items.length,
    0,
  );
  return batches;
}

/** 把所有拔出态透明拾取盒合成一个实例批；空槽不生成，拔出后才显示。 */
function buildPlaceholderPool(
  rackId: string,
  group: THREE.Group,
  target: THREE.Group,
): PlaceholderPoolRuntime | null {
  const buckets = new Map<
    string,
    {
      key: string;
      geometry: THREE.BufferGeometry;
      material: THREE.MeshBasicMaterial;
      items: Array<{ mesh: THREE.Mesh; matrix: THREE.Matrix4; deviceId: string }>;
    }
  >();
  group.updateMatrixWorld(true);
  const inverseRack = group.matrixWorld.clone().invert();
  group.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh || mesh.userData?.simPlaceholder !== true) return;
    const deviceId = mesh.userData.deviceId;
    if (typeof deviceId !== "string" || !deviceId) return;
    const material = mesh.material as THREE.MeshBasicMaterial;
    if (!material?.isMeshBasicMaterial) return;
    const geometry = mesh.geometry;
    const key = `${geometryFingerprint(geometry)}|${material.opacity}|${material.side}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = {
        key,
        geometry: geometry.clone(),
        material,
        items: [],
      };
      buckets.set(key, bucket);
    }
    const matrix = new THREE.Matrix4()
      .multiplyMatrices(inverseRack, mesh.matrixWorld)
      .scale(mesh.visible ? new THREE.Vector3(1, 1, 1) : new THREE.Vector3(0, 0, 0));
    bucket.items.push({ mesh, matrix, deviceId });
  });
  if (buckets.size === 0) return null;

  const meshes: THREE.InstancedMesh[] = [];
  const instances: PlaceholderPoolInstance[] = [];
  for (const bucket of buckets.values()) {
    const capacity = poolCapacity(bucket.items.length);
    const batch = new THREE.InstancedMesh(
      bucket.geometry,
      bucket.material,
      capacity,
    );
    batch.count = bucket.items.length;
    batch.uuid = stableInstancedUuid(`${rackId}|placeholder|${bucket.key}`);
    batch.castShadow = false;
    batch.receiveShadow = false;
    batch.frustumCulled = false;
    batch.userData = {
      instancedDeviceIds: bucket.items.map((item) => item.deviceId),
      simPlaceholders: true,
    };
    bucket.items.forEach((item, index) => {
      batch.setMatrixAt(index, item.matrix);
      instances.push({
        index,
        deviceId: item.deviceId,
        source: item.mesh,
        batch,
        matrix: item.matrix,
      });
      item.mesh.parent?.remove(item.mesh);
      item.mesh.geometry.dispose();
    });
    hideUnusedInstances(batch, bucket.items.length, capacity);
    batch.instanceMatrix.needsUpdate = true;
    // 初始按全隐藏处理，setRacks() 末尾的同步会按真实可见性打开对应桶。
    batch.visible = false;
    target.add(batch);
    meshes.push(batch);
  }
  return { meshes, instances };
}

/** 二维数据卡片估算尺寸（CSS 像素）：仅用于把弹窗夹取在视口内 */
/** 按材质把一组静态盒体烘成一个 Mesh：每桶只剩 1 次 draw call。 */
function mergeStaticMeshes(
  meshes: THREE.Mesh[],
  target: THREE.Object3D,
  userData: Record<string, unknown> = {},
): THREE.Mesh[] {
  if (meshes.length <= 1) {
    for (const mesh of meshes) {
      Object.assign(mesh.userData, userData);
      target.add(mesh);
    }
    return meshes;
  }
  const buckets = new Map<THREE.Material, THREE.Mesh[]>();
  for (const mesh of meshes) {
    const material = mesh.material as THREE.Material;
    const bucket = buckets.get(material);
    if (bucket) bucket.push(mesh);
    else buckets.set(material, [mesh]);
  }
  const mergedMeshes: THREE.Mesh[] = [];
  for (const [material, group] of buckets) {
    const baked = group.map((mesh) => {
      mesh.updateMatrix();
      const geometry = mesh.geometry.clone().applyMatrix4(mesh.matrix);
      // mergeGeometries 要求属性集合一致；缺 normal 会让整体丢失法线，
      // WebGPU 侧报 `THREE.TSL: Vertex attribute "normal" not found`。
      if (!geometry.getAttribute("normal")) geometry.computeVertexNormals();
      return geometry;
    });
    const merged =
      baked.length === 1 ? baked[0]! : mergeGeometries(baked, false);
    if (!merged) {
      for (const mesh of group) {
        Object.assign(mesh.userData, userData);
        target.add(mesh);
      }
      if (baked.length > 1) for (const geometry of baked) geometry.dispose();
      continue;
    }
    if (baked.length > 1) for (const geometry of baked) geometry.dispose();
    const result = new THREE.Mesh(merged, material);
    result.castShadow = group.some((mesh) => mesh.castShadow);
    result.receiveShadow = group.some((mesh) => mesh.receiveShadow);
    Object.assign(result.userData, userData);
    target.add(result);
    mergedMeshes.push(result);
    for (const mesh of group) mesh.geometry.dispose();
  }
  return mergedMeshes;
}

const POPUP_WIDTH = 248;
const POPUP_HEIGHT = 250;
/** 卡片与锚点的间距 */
const POPUP_GAP = 14;
/** 卡片与视口边缘的安全边距 */
const POPUP_MARGIN = 8;
/** 四个方位都避不开时，重叠超过卡片面积这个比例就隐藏弹窗。 */
/** 弹窗与选中模型的重叠超过模型自身投影的该比例才隐藏，避免窄视窗下弹窗常驻消失。 */
const POPUP_OCCLUDED_RATIO = 0.45;

type PopupPlacement = "above" | "below" | "left" | "right";
interface PopupScreenBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}
type PopupAnchor = {
  x: number;
  y: number;
  flip: boolean;
  placement: PopupPlacement;
  occluded: boolean;
} | null;

/** 场景元素浮动条的估算尺寸 */
const BAR_WIDTH = 208;
const BAR_HEIGHT = 44;

/** 点击 / 拖拽判定阈值（CSS 像素） */
const CLICK_SLOP = 5;

/**
 * 取景填充比：目标在视窗「较吃紧的那一维」上占的比例。
 * 距离 = 需要的半高 / 填充比，所以 0.8 = 目标约占视窗 80%。
 * 第 13 轮曾整体减半导致聚焦过远；第 26 轮回调：机柜 40%→72%、设备 35%→80%，
 * 复位全场景仍保持 40%（要看到整排机柜，不宜过近）。
 */
const FRAME_FILL_RACK = 0.72;
/** 并柜组 / 多机柜聚焦：整体宽度占视窗约 75%（对齐用户截图构图）。 */
const FRAME_FILL_GROUP = 0.75;
const FRAME_FILL_DEVICE = 0.8;
/**
 * 全场景取景（视角预设 / 重置视角 / 清空选中）：整排机柜宽度占视窗比例。
 * 第 28 轮用户截图反馈整体聚焦过远（正交 89.13m），要求缩短到 50%：
 * 填充比翻倍 0.4→0.8，取景距离随之减半。
 */
const FRAME_FILL_SCENE = 0.8;

/** 选中轮廓：ID/深度遮罩层（该层对象只在遮罩通道渲染） */
const MASK_LAYER = 1;
/** 实例轮廓代理未选中时所在层：既不在主通道也不在遮罩通道 */
const PROXY_IDLE_LAYER = 2;
/**
 * 轮廓粗细（像素，按 OutlineNode 的模糊半径折算）。
 * 第 28 轮用户反馈 1.1 太细：提到 4 像素宽的自然描边。
 * 仍保持 edgeGlow=0 + 全分辨率（downSampleRatio=1），所以是清晰实线而非泛光。
 */
const OUTLINE_THICKNESS = 4;
/**
 * 未被遮挡的轮廓强度。
 * 第 34 轮用户反馈选中高光仍偏淡：此前只把 wireframe 提到 0.8，
 * 粉色 Outline 本体仍是 1.25。这里直接提高 Outline 强度（加法混合），
 * 保持 edgeGlow=0 / 4px 实线，不靠泛光糊边。
 */
const OUTLINE_ALPHA = 2.2;
/**
 * **被遮挡**的轮廓强度。
 * 被柜体/设备挡住的那一段轮廓不整个抹掉，而是以较低强度显示 ——
 * 既保留"选中物体在这个方位"的空间感，又明显弱于露出来的那一段。
 *
 * 第 34 轮随可见段一起提到 1.3；比值约 0.59，仍然弱于满强度段，
 * 但在深色柜体 / 板卡背面叠色下不会退化成几乎看不见的暗红。
 */
const OUTLINE_OCCLUDED_ALPHA = 1.3;

export interface RackSceneDevice {
  id: string;
  label: string;
  /** 高度（U） */
  uHeight: number;
  /** 1 = 半宽，2 = 全宽 */
  slotWidth: 1 | 2;
  /** 位置（内部单位，从机柜底部起算） */
  position: number;
  face: "front" | "rear" | "both";
  /** 设备基色 */
  colour: string;
  isFullDepth: boolean;
  /** 已绑定的指标摘要（用于悬浮提示） */
  metrics?: Record<string, string>;
  /** HD 板卡灯位数（0 = 普通设备，不生成灯阵） */
  hdLightCount?: number;
  /** HD 板卡面板上印的型号简称（如 16CH / NET / TRXC） */
  hdCardCode?: string;
  /** HD 板卡每个灯位的标签（RUN / ERR / CH1…），按灯位顺序 */
  hdLightLabels?: string[];
  /** HD 板卡前面板上的 RJ45 网口标签（LAN1 / LAN2…） */
  hdPortLabels?: string[];
  /** 设备 slug（用于识别 hd-frame 布局架） */
  slug?: string;
  /** HD 板卡所在的卡槽列号（0..11），由父板卡坞的 slot.position.col 解析 */
  cardSlotCol?: number;
  /** 父板卡坞的卡槽总数（12），用于在 3D 里画出插槽组 */
  cardSlotCount?: number;
  /** 父板卡坞的 UUID，用于把板卡盒挂到坞体而不是悬空 */
  containerId?: string;
  /**
   * HD 导轨器件：排布结果（相对导轨左端的起点）与实际尺寸，全部毫米。
   * 设置后该设备按导轨排布渲染（而不是按 U 位槽位），2D 是权威源、3D 只读。
   */
  rail?: {
    xStartMM: number;
    wMM: number;
    hMM: number;
    dMM: number;
    heat: "normal" | "hot";
  };
  /** 状态注入能力：空开=开关、板卡=插拔。 */
  simCapability?: "switch" | "insertion";
  /** 空开：true=合闸（拨杆朝上），false=分闸（拨杆朝下）。 */
  simOn?: boolean;
  /** 板卡：true=已拔出，false=已插入。 */
  simRemoved?: boolean;
  /** 网络板卡各 RJ45 口的网线状态：true=插入、false=拔出。 */
  simLan?: Record<string, boolean>;
}

/** 3D 侧收到的轻量状态快照；缺省字段按默认状态（开 / 插入）解释。 */
export interface SceneDeviceSimState {
  on?: boolean;
  removed?: boolean;
  /** RJ45 口网线：true=插入、false=拔出；缺省视为插入。 */
  lan?: Record<string, boolean>;
}

export interface RackSceneRack {
  id: string;
  name: string;
  heightU: number;
  /** 机柜宽度（英寸，旧字段，保留兼容） */
  widthIn: number;
  /** 权威物理宽度 mm；设置后覆盖 widthIn */
  widthMm?: number;
  /** 权威物理高度 mm；与 heightU 配合可得出自定义 U 高（HD 柜） */
  heightMm?: number;
  depthMm: number;
  formFactor: string;
  /** 门型：single=单开，double=双开（HD 柜前后均为双开） */
  doorType?: "single" | "double";
  devices: RackSceneDevice[];
}

export interface RackSceneOptions {
  /** 高亮的机柜 */
  activeRackId?: string | null;
  /** 高亮的设备 */
  selectedDeviceId?: string | null;
  /** 是否渲染半透明侧板（柜式机柜） */
  showSidePanels?: boolean;
}

/** HD 板卡面板文字标注：画布纹理贴在一块小平面上的"灯数 + 各颜色灯数"。 */
interface CardLabelRuntime {
  /** 旧路径：每标签独立 Mesh；图集路径下为 null。 */
  mesh: THREE.Mesh | null;
  canvas: HTMLCanvasElement;
  /** 旧路径：每标签独立纹理；图集路径下为 null。 */
  texture: THREE.CanvasTexture | null;
  /** 图集路径：共享纹理 / InstancedMesh / 该标签在图集里的小格。 */
  atlas: LabelAtlasRuntime | null;
  cell: LabelAtlasCell | null;
  /** 面板上印的型号简称（16CH / NET / TRXC…），可为空 */
  code: string;
  /** 上一次绘制的灯态签名，灯态没变就不重绘 */
  sig: string;
}

/** 单个文字标签在共享图集里的格子（像素坐标 + 归一化 UV）。 */
interface LabelAtlasCell {
  key: string;
  canvas: HTMLCanvasElement;
  x: number;
  y: number;
  w: number;
  h: number;
  u: number;
  v: number;
  du: number;
  dv: number;
}

/** 文字图集的一个实例：局部矩阵 + 所属父组（动画时用于重算矩阵）。 */
interface LabelAtlasInstance {
  index: number;
  parent: THREE.Object3D;
  localMatrix: THREE.Matrix4;
  deviceId: string;
  /** 当前占用的图集 cell key；删除设备时归还给 freeCells 复用。 */
  cellKey?: string;
}

/**
 * 跨设备共享几何的静态 detail 实例：与文字图集同理，实例矩阵按所属父组
 * （可能是会插拔位移的 cardGroup）实时重算，使板卡 detail 也能进入实例批。
 */
interface SharedDetailInstance {
  index: number;
  /** 会插拔位移的父组（通常是 cardGroup），动画期间按它的实时世界矩阵重算。 */
  parent: THREE.Object3D;
  /** detail 网格相对父组的局部矩阵。 */
  localMatrix: THREE.Matrix4;
  /** 几何按包围盒中心归零后，实例矩阵末尾要补回的中心平移。 */
  centreOffset: THREE.Matrix4;
  deviceId: string;
}

/** 一个共享 detail 实例批（几何 + 材质由 InstancedMesh 持有）。 */
interface SharedDetailBatch {
  mesh: THREE.InstancedMesh;
  /** 分桶键（几何指纹 + 材质指纹 + 投影 + 轮廓代理），增量追加时靠它找同一批。 */
  key: string;
  instances: SharedDetailInstance[];
  /** 空开状态窗：合批后颜色必须逐实例驱动，否则切换只改到不再渲染的原材质。 */
  indicatorInstances: Array<{ deviceId: string; index: number }>;
  /** 板卡拔出时整卡渐隐：共享材质不能逐卡改 opacity，改走逐实例 alpha。 */
  alphaAttribute?: THREE.InstancedBufferAttribute;
  /** 合批前材质，用于把原整卡渐隐列表里的共享件摘掉。 */
  sourceMaterial: THREE.Material;
}

/**
 * 设备主体实例。
 *
 * 第 58 轮修正：主体 Mesh 被摘掉后，**变换载体改成一个留在层级里的轮廓代理**
 * （单位盒 × 缩放，`PROXY_IDLE_LAYER` + `raycast` 空实现）。实例矩阵直接取
 * 代理的世界矩阵，于是「板卡插拔 / 横向换槽 / 竖向移动 / 跨柜移动」这些
 * 快速路径只要照旧移动 `deviceMeshes` / `deviceModelGroups` 里的对象，
 * 主体实例就自动跟上，不需要为实例批再写一条平移链路。
 */
interface ShellBatchInstance {
  index: number;
  deviceId: string;
  /** 变换载体：轮廓代理（同时是 deviceMeshes / deviceModelGroups 的登记对象）。 */
  carrier: THREE.Object3D;
  /** 主题驱动的设备才有数据原色；板卡面板 / HD 单元是固定实物色，不随主题折算。 */
  dataColour: THREE.Color | null;
  /** 当前主题下的机身色（状态染色总是从它出发）。 */
  baseColour: THREE.Color;
  currentColour: THREE.Color;
}

interface ShellBatchRuntime {
  mesh: THREE.InstancedMesh;
  material: THREE.MeshStandardMaterial;
  instances: ShellBatchInstance[];
  /** 整卡渐隐：共享材质不能逐卡改 opacity，改走逐实例 alpha。 */
  alphaAttribute: THREE.InstancedBufferAttribute;
  /** 状态强调（crit / warn）：逐实例自发光颜色。 */
  emissiveAttribute: THREE.InstancedBufferAttribute;
}

/** 第 58 轮：建模阶段收集的设备主体描述，建模结束后打成实例批。 */
interface ShellDescriptor {
  deviceId: string;
  /** 变换载体（轮廓代理）。 */
  carrier: THREE.Object3D;
  colour: THREE.Color;
  dataColour: THREE.Color | null;
}

/** 拔出后的透明拾取盒共享池：可见性由 sim.placeholder.visible 驱动。 */
interface PlaceholderPoolInstance {
  index: number;
  deviceId: string;
  /** 拔出状态载体：visible 由状态机继续切换。 */
  source: THREE.Mesh;
  /** 实际渲染的共享实例批。 */
  batch: THREE.InstancedMesh;
  matrix: THREE.Matrix4;
}

interface PlaceholderPoolRuntime {
  meshes: THREE.InstancedMesh[];
  instances: PlaceholderPoolInstance[];
}

/**
 * 每柜一张文字图集 + 一个 InstancedMesh。
 * UV 偏移走实例属性 atlasUv，透明度走 atlasAlpha：灯态汇总只重画对应格子，
 * 不新建 mesh / material / texture。
 */
interface LabelAtlasRuntime {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  texture: THREE.CanvasTexture;
  material: MeshBasicNodeMaterial;
  mesh: THREE.InstancedMesh;
  cells: Map<string, LabelAtlasCell>;
  instances: LabelAtlasInstance[];
  alphaAttribute: THREE.InstancedBufferAttribute;
  uvAttribute: THREE.InstancedBufferAttribute;
  /** 预留的空闲图集 cell key；新增设备只占一个 cell，不重建纹理。 */
  freeCells: string[];
  /** 第 59 轮：图集当前边长（像素）。扩容后变大，实例下标 / cellKey 不变。 */
  size: number;
  /** 第 59 轮：货架式装箱游标 —— 增量新增的标签从游标往后排。 */
  cursorX: number;
  cursorY: number;
  rowH: number;
}

/** 建模阶段收集的文字平面描述，机柜建模结束后统一打成图集。 */
interface LabelPlaneDescriptor {
  key: string;
  deviceId: string;
  canvas: HTMLCanvasElement;
  planeW: number;
  planeH: number;
  px: number;
  py: number;
  z: number;
  faceSign: number;
  parent: THREE.Object3D;
  alpha: number;
}

/** 状态注入模拟的 3D 运行时：板卡插拔位移 / 空开拨杆角度。 */
interface DeviceSimRuntime {
  kind: "card" | "breaker" | "lan";
  /** 板卡 = 整块板卡 Group；空开 = 可动拨杆 pivot；网线 = 网线头 Group。 */
  object: THREE.Object3D;
  /** 插拔渐隐用材质（板卡整机 / 网线头），统一改 opacity。 */
  fadeMaterials?: THREE.Material[];
  /** 当前渐隐系数，供共享实例批逐实例驱动 alpha（1=实体，0=消失）。 */
  fadeOpacity?: number;
  /** 板卡拔出后才显示的透明拾取立方体（只对应 2D 中真实存在的卡位）。 */
  placeholder?: THREE.Mesh;
  /** 前面板朝向：+1 前面、-1 后面。 */
  faceSign: number;
  /** 空开合闸状态窗材质：关=灰、开=绿，随状态切换。 */
  indicator?: THREE.MeshStandardMaterial;
  /** 空开拨杆底座：固定朝向，不应随 pivot 一起翻转。 */
  basePart?: THREE.Object3D;
  /** 0=插入/分闸，1=拔出/合闸。 */
  progress: number;
  from: number;
  to: number;
  startedAt: number;
  duration: number;
}

const CARD_LABEL_W = 160;
const CARD_LABEL_H = 240;
/** 板卡拔出动画：沿面板法线向外平移后隐藏（约一个前面板进深）。 */
const CARD_EXTRACT_M = 0.13;
/** 状态动画时长：板卡插拔 2s（需求口径），空开拨杆 1.2s。 */
/** 板卡动画总时长 2s：前 1.5s 完成位移；透明度从第 0.7s 开始渐变，结束时完全消失。 */
const CARD_MOVE_MS = 1500;
const CARD_SIM_MS = 2000;
/** 渐隐与位移重叠，否则等板卡完全移出视窗后才开始淡出，用户看不到半透明过程。 */
const CARD_FADE_START = 0.35;
/**
 * 空开拨杆时长。旧的 450ms 叠加 cubic-bezier(0.16,1,0.3,1) 后约 200ms 就走完
 * 九成行程，视觉上等同于瞬间跳变（用户反馈「开关动画失效」）。保持同一条
 * ease-out 曲线，只把总时长拉到 1.2s，让中间姿态至少可见数帧。
 */
const BREAKER_SIM_MS = 1200;
/** 网线头插拔动画：2s，与板卡插拔同一口径。 */
const LAN_CABLE_SIM_MS = 2000;
/** 网线头拔出后沿端口法线外移的距离（不绘制线缆本体）。 */
const LAN_CABLE_EXTRACT_M = 0.045;
/**
 * 第 62 轮：网线头池的 `renderOrder`。
 *
 * 网线头材质是 `transparent: true` + **`depthWrite: false`**（拔线时要能透出
 * 后面的插座）。而所有实例化网格的世界位置都是 `[0,0,0]` → 投影 z 完全相同，
 * three.js 的透明排序会退化成**按 `id` 升序**绘制。网线头池建得早（id 小），
 * 增量路径后建的 detail 批 / 主体批（id 大）会**后画**，而网线头没写深度 →
 * 后画的插座、面板直接把它盖掉 —— 用户看到的就是「网线模型不显示了」。
 *
 * 第 61 轮把 detail 批材质改成始终 `transparent = true`（从 opaque 通道挪进
 * transparent 通道）之后，这个雷才真正炸开：以前 detail 批走不透明通道，
 * 一定先画完，网线头永远在最上面。
 *
 * 修法不是开 `depthWrite`（那会让淡出中的网线头在后面挖出一个洞），
 * 而是把它排到所有实体批**之后**画（文字图集是 1），让它正常混合在已画好的
 * 插座 / 面板之上。
 */
const LAN_POOL_RENDER_ORDER = 2;
const BREAKER_ON_ANGLE = -0.52;
const BREAKER_OFF_ANGLE = 0.52;
/** 空开状态窗：合闸绿 / 分闸灰。 */
const BREAKER_INDICATOR_ON = 0x2fbf5a;
const BREAKER_INDICATOR_OFF = 0x6b7280;

/**
 * 刷新透明度时只在渲染管线相关字段真的变化时才 needsUpdate。
 * WebGPU 会把 needsUpdate 解释成重新编译管线：旧实现每次选中 / 开门都把
 * 上百个材质标脏，首点击会卡 0.5–1s。单独改 opacity 不需要重编译。
 */
function setMaterialOpacityState(
  material: THREE.Material,
  transparent: boolean,
  opacity: number,
  depthWrite: boolean,
): void {
  const pipelineChanged =
    material.transparent !== transparent ||
    material.depthWrite !== depthWrite;
  material.transparent = transparent;
  material.opacity = opacity;
  material.depthWrite = depthWrite;
  if (pipelineChanged) material.needsUpdate = true;
}

/**
 * 横轨位移快速路径：判断两份布局是否只在 `rail.xStartMM` 上不同。
 * 2D 拖动空开 / 电源时会连续改这个值；若每次都走 setRacks() 全量重建，
 * 会连带重建上百材质和几何，下一次近景渲染触发 WebGPU 管线编译而卡住。
 */
function cloneSceneRacks(racks: RackSceneRack[]): RackSceneRack[] {
  return JSON.parse(JSON.stringify(racks)) as RackSceneRack[];
}

function railStableRackKey(rack: RackSceneRack): string {
  return JSON.stringify({
    ...rack,
    devices: rack.devices.map((device) => ({
      ...device,
      rail: device.rail ? { ...device.rail, xStartMM: 0 } : undefined,
    })),
  });
}

/**
 * 板卡坞槽位快速路径的稳定性键：忽略 `cardSlotCol`。
 * 2D 横向移动板卡只改这一列号，3D 只需平移 cardGroup / anchor /
 * 共享实例矩阵，不能重建整柜（用户实测会卡住数秒）。
 */
function cardSlotStableRackKey(rack: RackSceneRack): string {
  // 2D 换槽时用 `{...device, slot_id, position}` 重建对象，属性插入顺序可能变化；
  // JSON.stringify 会因此误判「稳定键不同」。这里把每个设备的键排序后再比较。
  const deviceKey = (device: RackSceneDevice): string => {
    const copy: Record<string, unknown> = { ...device, cardSlotCol: null };
    return Object.keys(copy)
      .sort()
      // lastSceneRacks 经 JSON 克隆会丢掉 undefined；新数据仍可能带 undefined，
      // 稳定键必须同样省略，否则首帧后任何换槽都会误判为全量变化。
      .filter((key) => copy[key] !== undefined)
      .map((key) => `${key}=${JSON.stringify(copy[key])}`)
      .join("&");
  };
  return JSON.stringify({
    ...rack,
    devices: rack.devices.map(deviceKey),
  });
}

/** 板卡槽位列中心在柜体局部坐标里的 X；与 buildRack() 内的公式保持一致。 */
function cardSlotX(rack: RackSceneRack, col: number, colCount: number): number {
  const interiorWidth = rackWidthMeters(rack) - 0.035 * 2 - 0.01;
  return -interiorWidth / 2 + (col + 0.5) * (interiorWidth / colCount);
}

/**
 * 常驻投影的稳定键：忽略只写 Transform / State / InstanceBuffer 的字段。
 * 2D 颜色不进 3D；sim 状态走 setDeviceSimStates()；轨位与槽位由通用 diff 平移。
 * 其余字段（名字、U 位、容器、灯数、网口标签等）变化才允许全量重建。
 */
function projectionStableRackKey(rack: RackSceneRack): string {
  const deviceKey = (device: RackSceneDevice): string => {
    const copy: Record<string, unknown> = {
      ...device,
      // 第 34 轮：名字/配色/卡槽列/模拟态都不影响「几何投影」，
      // 置空后才不会因为改一次设备名就让 stableKey 变化 → 拒绝增量 →
      // 单柜整体重建（实测 182ms，用户感知为一次卡顿）。
      label: null,
      colour: null,
      cardSlotCol: null,
      simOn: undefined,
      simRemoved: undefined,
      simLan: undefined,
    };
    if (device.rail) {
      copy.rail = { ...device.rail, xStartMM: 0 };
    }
    return Object.keys(copy)
      .sort()
      .filter((key) => copy[key] !== undefined)
      .map((key) => `${key}=${JSON.stringify(copy[key])}`)
      .join("&");
  };
  return JSON.stringify({
    ...rack,
    devices: rack.devices.map(deviceKey),
  });
}

/** 设备在柜体局部坐标里的投影 X：导轨按 mm，板卡按列中心，其他为 0。 */
function deviceProjectionX(
  rack: RackSceneRack,
  device: RackSceneDevice,
): number {
  if (device.rail) return device.rail.xStartMM / 1000;
  if (device.cardSlotCol !== undefined) {
    return cardSlotX(
      rack,
      device.cardSlotCol,
      device.cardSlotCount ?? 12,
    );
  }
  return 0;
}

/** 静态细节几何合并开关（性能优化 P0）：同父容器 + 同材质的固定件合并成单 mesh。 */
const MERGE_STATIC_DETAILS = true;
/** A/B 开关：URL 带 ?noVertexMerge=1 时关闭单设备顶点色合并 */
const VERTEX_MERGE_DISABLE_PARAM = "noVertexMerge";
/** A/B 开关：URL 带 ?noInstancing=1 时关闭静态设备 InstancedMesh 批处理 */
const INSTANCING_DISABLE_PARAM = "noInstancing";
/** `?noLightInstancing=1` 关闭板卡灯实例化，回到每灯一个 Mesh/Material 的 A/B。 */
const LIGHT_INSTANCING_DISABLE_PARAM = "noLightInstancing";
/** `?noSharedDepth=1` 关闭轮廓与主通道的深度共享，回到 OutlineNode 自带深度预通道 A/B。 */
const SHARED_DEPTH_DISABLE_PARAM = "noSharedDepth";
/** `?noLabelAtlas=1` 关闭文字图集，回到每标签一个 Mesh / Texture 的 A/B。 */
const LABEL_ATLAS_DISABLE_PARAM = "noLabelAtlas";
/**
 * `?noInstanceColor=1` 关闭跨设备共享 detail 实例批：板卡内的合并 detail
 * 退回每卡独立 Mesh（原 noInstancing 约束）。A/B 用实例矩阵跟随 cardGroup 动画。
 */
const INSTANCE_COLOR_DISABLE_PARAM = "noInstanceColor";
/** `?noLanPool=1` 关闭 RJ45 网线头共享池，回到每口 3 Mesh / 3 Material 的 A/B。 */
const LAN_POOL_DISABLE_PARAM = "noLanPool";
/**
 * `?socketPool=1` 打开 RJ45 插座共享池。实测插座几何从 detail 摘出后并不能让
 * 基座几何跨设备复用（导轨器件才是唯一几何来源），反而多 2 个 draw call，
 * 因此默认关闭，仅作为 A/B 保留。
 */
const SOCKET_POOL_ENABLE_PARAM = "socketPool";

/** 第 31 轮：机柜静态件（框架 / 侧板 / 门饰件）合并 A/B。 */
const STATIC_MERGE_DISABLE_PARAM = "noStaticMerge";
/** 第 31 轮：拔出态透明拾取盒共享池 A/B。 */
const PLACEHOLDER_POOL_DISABLE_PARAM = "noPlaceholderPool";
/** 灯闪烁 A/B：静止态 FPS 抖动诊断用，默认开启。 */
const BLINK_DISABLE_PARAM = "noBlink";
/** `?noEcs=1` 保留旧动画取值口径的 A/B；ECS-lite 组件仍会记录数据。 */
const ECS_DISABLE_PARAM = "noEcs";
/** 文字图集单元留白，避免线性过滤把相邻格子的字带到当前四边形。 */
const LABEL_ATLAS_PADDING = 2;
/** 单柜文字图集最大边长；超过则回退旧路径，避免创建失控的大纹理。 */
const LABEL_ATLAS_MAX_SIZE = 4096;
/**
 * 第 53 轮：图集预留格子的数量。
 * 预留格子**只给增量克隆的汇总标注用**（lights / port 这类静态标签直接共享
 * 模板的格子），所以按「汇总标注数量」折算，而不是按实例容量折算。
 *
 * 第 55 轮：比例从 0.5 提到 1.0、下限从 8 提到 16。
 * 实测一个 14 张卡的柜子按 0.5 只预留 8 个格子，克隆 8 次就 `atlas-full`
 * → 退整柜重建。格子用尽是「克隆很多卡」时的性能问题，不是正确性问题，
 * 但代价是每柜图集面积变大（64 个预留格子 ≈ 2.6M px，仍在 4096² 之内；
 * 超出时 `buildLabelAtlas` 会逐级减半重试）。
 */
const LABEL_ATLAS_SPARE_MIN = 16;
const LABEL_ATLAS_SPARE_RATIO = 1.0;
const LABEL_ATLAS_SPARE_MAX = 64;
/**
 * 第 59 轮：图集实例容量下限。
 * 实例只有矩阵 + 4 个 UV 浮点 + 1 个 alpha，256 个槽位不到 12KB，
 * 但能覆盖「一个柜子塞满板卡」的场景，避免增量加标签时因为槽位见底而退整柜重建。
 */
const LABEL_ATLAS_MIN_CAPACITY = 256;
/** 第 59 轮：增量按需建图集时的起始边长。 */
const LABEL_ATLAS_LAZY_SIZE = 2048;
/** `?labelAtlasStart=512` 覆盖起始边长（验证扩容链路用）。 */
const LABEL_ATLAS_LAZY_SIZE_PARAM = "labelAtlasStart";
function labelAtlasLazySize(): number {
  if (typeof window === "undefined") return LABEL_ATLAS_LAZY_SIZE;
  const raw = new URLSearchParams(window.location.search).get(
    LABEL_ATLAS_LAZY_SIZE_PARAM,
  );
  const parsed = raw ? Number.parseInt(raw, 10) : Number.NaN;
  return Number.isFinite(parsed) && parsed >= 256
    ? parsed
    : LABEL_ATLAS_LAZY_SIZE;
}

/**
 * 远景机柜 LOD（性能 P3）：机柜在画面里只占视窗高度的很小一部分时，
 * 柜内细节（设备、板卡、灯、文字、合并 detail）已不可辨，直接整组隐藏；
 * 只保留框架 / 侧板 / 门 / 顶部名称标签，支撑几十柜全景。
 * 回滞区间避免临界缩放时反复显隐闪烁。
 */
// 第 39 轮：按屏幕占比切细节的阈值已废弃（用户判定收益不明显、观感忽有忽无）。
// 柜内显隐改为只看「门是否关」+「是否被选中」，见 updateRackLod()。
// rackScreenFraction() 仍保留：设备弹窗的近景判定还在用它。

/** 灯态 → 标注里的短字与颜色（与灯本体的四态颜色一致） */
const CARD_LABEL_TOKENS: {
  state: LightState;
  text: string;
  colour: string;
}[] = [
  { state: "normal", text: "绿", colour: "#3ddc84" },
  { state: "offline", text: "灰", colour: "#9aa1ad" },
  { state: "fault", text: "红", colour: "#e05252" },
  { state: "reconnecting", text: "闪", colour: "#7be0a5" },
];

function drawCardLabel(
  label: CardLabelRuntime,
  states: readonly LightState[],
): void {
  const ctx = label.canvas.getContext("2d");
  if (!ctx) return;
  const W = label.canvas.width;
  const H = label.canvas.height;
  ctx.clearRect(0, 0, W, H);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";

  const counts = countLightStates(states);
  // 第 28 轮：板卡文字在深色面板上偏黑，统一提到 70% 白（#ffffff 走 b3 灰阶）
  // 的浅色，保证贴到 #23272e 深灰实物面板上仍有足够对比度。
  const labelWhite = "#ffffff";
  const lines: { text: string; colour: string; size: number }[] = [];
  if (label.code) lines.push({ text: label.code, colour: labelWhite, size: 34 });
  lines.push({ text: `灯 ${states.length}`, colour: labelWhite, size: 30 });
  for (const token of CARD_LABEL_TOKENS) {
    lines.push({
      text: `${token.text} ${counts[token.state]}`,
      colour: token.colour,
      size: 28,
    });
  }

  const step = H / lines.length;
  lines.forEach((line, i) => {
    ctx.font = `700 ${line.size}px system-ui, "Segoe UI", sans-serif`;
    ctx.fillStyle = line.colour;
    ctx.fillText(line.text, W / 2, step * (i + 0.5));
  });
  if (label.atlas && label.cell) paintLabelAtlasCell(label.atlas, label.cell);
  else if (label.texture) label.texture.needsUpdate = true;
}

/** 只重画图集里被改动的小格，不动 mesh / material / texture 对象本身。 */
function paintLabelAtlasCell(
  atlas: LabelAtlasRuntime,
  cell: LabelAtlasCell,
): void {
  atlas.ctx.clearRect(cell.x, cell.y, cell.w, cell.h);
  // 第 53 轮：**必须缩放到格子内**，不能按 canvas 原始尺寸画。
  // 增量克隆时新 canvas 的尺寸取自 `sourceCanvas.width || 160`，与建柜时
  // 打包出来的格子尺寸不一定一致；按原尺寸 drawImage 会**溢出到相邻格子**，
  // 把邻居卡的文字糊掉 —— 用户看到的就是「复制整坞后文字贴图纹理错误」。
  atlas.ctx.drawImage(
    cell.canvas,
    cell.x + LABEL_ATLAS_PADDING,
    cell.y + LABEL_ATLAS_PADDING,
    Math.max(1, cell.w - LABEL_ATLAS_PADDING * 2),
    Math.max(1, cell.h - LABEL_ATLAS_PADDING * 2),
  );
  atlas.texture.needsUpdate = true;
}

/** 货架式排布：成功返回图集边长与小格；放不下返回 null 交给旧路径。 */
function packLabelAtlas(
  descriptors: readonly LabelPlaneDescriptor[],
  spareCount = 0,
  spareCanvas?: HTMLCanvasElement,
  startSize = 512,
): { size: number; cells: LabelAtlasCell[] } | null {
  // 第 53 轮：预留格子必须按**汇总标注的真实尺寸**打包。
  // 旧代码在这里现建一个 2×2 的占位 canvas，于是所有预留格子的 w/h 只有
  // 2+2*padding 像素、UV 只覆盖图集里 2×2 的一块。增量克隆把 160×240 的
  // 汇总文字画进这样的格子，等于把整块文字压成 2×2 的糊块 ——
  // 用户看到的就是「复制整坞后文字贴图纹理错误」。
  const spare =
    spareCanvas ??
    (() => {
      const fallback = document.createElement("canvas");
      fallback.width = CARD_LABEL_W;
      fallback.height = CARD_LABEL_H;
      return fallback;
    })();
  let size = Math.max(512, startSize);
  while (size <= LABEL_ATLAS_MAX_SIZE) {
    let x = 0;
    let y = 0;
    let rowH = 0;
    const cells: LabelAtlasCell[] = [];
    let ok = true;
    for (let i = 0; i < descriptors.length + spareCount; i += 1) {
      const desc = descriptors[i];
      const canvas = desc?.canvas ?? spare;
      const w = canvas.width + LABEL_ATLAS_PADDING * 2;
      const h = canvas.height + LABEL_ATLAS_PADDING * 2;
      if (x + w > size) {
        x = 0;
        y += rowH;
        rowH = 0;
      }
      if (y + h > size) {
        ok = false;
        break;
      }
      cells.push({
        key: desc?.key ?? `__spare:${i - descriptors.length}`,
        canvas,
        x,
        y,
        w,
        h,
        // CanvasTexture 默认 flipY：图集顶边对应 v=1，底边对应 v=0。
        u: (x + LABEL_ATLAS_PADDING) / size,
        v: 1 - (y + LABEL_ATLAS_PADDING + canvas.height) / size,
        du: canvas.width / size,
        dv: canvas.height / size,
      });
      x += w;
      rowH = Math.max(rowH, h);
    }
    if (ok) return { size, cells };
    size *= 2;
  }
  return null;
}

/**
 * 图集打不下时的兜底：逐标签一个平面 + 一张 CanvasTexture。
 * 建柜阶段 `addLabelPlane` 在图集模式下只登记描述、返回 `{plane:null,texture:null}`，
 * 所以一旦 `buildLabelAtlas` 返回 null 而没有兜底，整柜文字会**全部消失**。
 */
function createLegacyLabelPlane(
  desc: LabelPlaneDescriptor,
  rackId: string,
  labelMaterials: THREE.Material[],
): { plane: THREE.Mesh; texture: THREE.CanvasTexture } {
  const texture = new THREE.CanvasTexture(desc.canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  const material = new THREE.MeshBasicMaterial({
    map: texture,
    transparent: true,
    depthWrite: false,
    toneMapped: false,
  });
  labelMaterials.push(material);
  const plane = new THREE.Mesh(
    new THREE.PlaneGeometry(desc.planeW, desc.planeH),
    material,
  );
  plane.position.set(desc.px, desc.py, desc.z);
  if (desc.faceSign < 0) plane.rotation.y = Math.PI;
  plane.userData.rackId = rackId;
  plane.userData.deviceId = desc.deviceId;
  // 第 54 轮：独立平面要能被增量克隆认出来（`Object3D.clone(true)` 会 JSON 深拷贝
  // userData，字符串标记会保留）。否则克隆从零建模出来的设备时找不到它的标签平面。
  plane.userData.labelKey = desc.key;
  // 透明文字平面不参与阴影贴图；否则每张标签都要在 shadow pass 里再画一次。
  plane.userData.noShadow = true;
  plane.castShadow = false;
  plane.raycast = () => {};
  return { plane, texture };
}

/**
 * 把机柜建模阶段收集到的所有文字平面合并成单张图集 + 一个 InstancedMesh。
 *
 * `allowEmpty`：增量按需建图集时 descriptors 是空的（柜子是空柜起步、后来才加设备），
 * 这时也要建出一张只有预留格子的图集，否则增量标签永远只能走独立平面。
 */
function buildLabelAtlas(
  rackId: string,
  descriptors: readonly LabelPlaneDescriptor[],
  parent: THREE.Object3D,
  labelMaterials: THREE.Material[],
  options: { allowEmpty?: boolean; startSize?: number; spare?: number } = {},
): LabelAtlasRuntime | null {
  if (descriptors.length === 0 && !options.allowEmpty) return null;
  const capacity = Math.max(
    poolCapacity(descriptors.length),
    LABEL_ATLAS_MIN_CAPACITY,
  );
  // 第 53 轮：预留格子按汇总标注的真实尺寸建，并且**不再跟实例容量绑定**。
  // 旧代码 `spareCount = capacity - descriptors.length`，一个 24 张标签的柜子会
  // 预留 48 个格子；这些格子如果都按 160×240 打包会把图集顶到 4096² 之外。
  // 现在只按「汇总标注数量」折算，并逐步减半重试，实在放不下就不预留。
  const spareCanvas = document.createElement("canvas");
  spareCanvas.width = CARD_LABEL_W;
  spareCanvas.height = CARD_LABEL_H;
  // 第 60 轮：静态标签改用内容签名 key 之后，同一柜里会出现**重复 key**
  // （10 张 16CH 卡 → 10 个相同的 `lights|…` 描述）。打包只能按唯一 key 排一次：
  // 否则 `cells.set` 互相覆盖，被覆盖掉的格子白占面积，图集白白被顶大。
  // 实例仍按**全部** descriptors 建，UV 指向共享格子（内容按签名必然一致）。
  const uniqueDescriptors: LabelPlaneDescriptor[] = [];
  const seenKeys = new Set<string>();
  for (const desc of descriptors) {
    if (seenKeys.has(desc.key)) continue;
    seenKeys.add(desc.key);
    uniqueDescriptors.push(desc);
  }
  const summaryCount = uniqueDescriptors.reduce(
    (total, desc) => (desc.key.startsWith("summary:") ? total + 1 : total),
    0,
  );
  const wantSpare =
    options.spare ??
    Math.min(
      LABEL_ATLAS_SPARE_MAX,
      Math.max(
        LABEL_ATLAS_SPARE_MIN,
        Math.ceil(summaryCount * LABEL_ATLAS_SPARE_RATIO),
      ),
    );
  let packed: { size: number; cells: LabelAtlasCell[] } | null = null;
  for (const spare of [wantSpare, wantSpare >> 1, wantSpare >> 2, 0]) {
    packed = packLabelAtlas(
      uniqueDescriptors,
      spare,
      spareCanvas,
      options.startSize ?? 512,
    );
    if (packed) break;
  }
  if (!packed) return null;
  const atlasCanvas = document.createElement("canvas");
  atlasCanvas.width = packed.size;
  atlasCanvas.height = packed.size;
  const ctx = atlasCanvas.getContext("2d");
  if (!ctx) return null;

  const cells = new Map<string, LabelAtlasCell>();
  const freeCells: string[] = [];
  packed.cells.forEach((cell, i) => {
    // 第 60 轮：打包输入是去重后的 `uniqueDescriptors`，这里的下标必须跟它对齐
    // （旧代码用 `descriptors[i]`，重复 key 时会错位到别的格子）。
    const desc = uniqueDescriptors[i];
    const key = desc?.key ?? `__spare:${i - uniqueDescriptors.length}`;
    cells.set(key, cell);
    if (!desc) freeCells.push(key);
    ctx.drawImage(
      cell.canvas,
      cell.x + LABEL_ATLAS_PADDING,
      cell.y + LABEL_ATLAS_PADDING,
    );
  });

  const textureNode = new THREE.CanvasTexture(atlasCanvas);
  textureNode.colorSpace = THREE.SRGBColorSpace;
  textureNode.minFilter = THREE.LinearFilter;
  textureNode.magFilter = THREE.LinearFilter;
  textureNode.anisotropy = 4;

  const uvOffsets = new Float32Array(capacity * 4);
  const alphas = new Float32Array(capacity);
  const geometry = new THREE.PlaneGeometry(1, 1);
  const uvAttribute = new THREE.InstancedBufferAttribute(uvOffsets, 4);
  const alphaAttribute = new THREE.InstancedBufferAttribute(alphas, 1);
  alphaAttribute.setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute("atlasUv", uvAttribute);
  geometry.setAttribute("atlasAlpha", alphaAttribute);

  // 类型声明没有给 attribute() 生成 swizzle 成员，运行时节点本身支持；这里只收窄类型。
  type TslScalar = ReturnType<typeof float>;
  const atlasUv = attribute("atlasUv", "vec4") as unknown as Record<
    "x" | "y" | "z" | "w",
    TslScalar
  >;
  const atlasAlpha = attribute(
    "atlasAlpha",
    "float",
  ) as unknown as TslScalar;
  const sampled = texture(
    textureNode,
    vec2(
      atlasUv.x.add(atlasUv.z.mul(uv().x)),
      atlasUv.y.add(atlasUv.w.mul(uv().y)),
    ),
  );
  const material = new MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    // 文字是标注层，不应被色调映射压暗；与自发光灯实例保持一致。
    toneMapped: false,
  });
  material.colorNode = sampled.rgb;
  material.opacityNode = sampled.a.mul(materialOpacity).mul(atlasAlpha);
  labelMaterials.push(material);

  const mesh = new THREE.InstancedMesh(geometry, material, capacity);
  mesh.count = descriptors.length;
  mesh.uuid = stableInstancedUuid(`${rackId}|label-atlas`);
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.userData.labelAtlas = true;
  mesh.userData.noShadow = true;
  mesh.castShadow = false;
  mesh.raycast = () => {};
  mesh.renderOrder = 1;

  const instances: LabelAtlasInstance[] = [];
  const dummy = new THREE.Object3D();
  descriptors.forEach((desc, i) => {
    const cell = cells.get(desc.key)!;
    uvOffsets.set([cell.u, cell.v, cell.du, cell.dv], i * 4);
    alphas[i] = desc.alpha;
    dummy.position.set(desc.px, desc.py, desc.z);
    dummy.rotation.set(0, desc.faceSign < 0 ? Math.PI : 0, 0);
    dummy.scale.set(desc.planeW, desc.planeH, 1);
    dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);
    instances.push({
      index: i,
      parent: desc.parent,
      localMatrix: dummy.matrix.clone(),
      deviceId: desc.deviceId,
      cellKey: desc.key,
    });
  });
  hideUnusedInstances(mesh, descriptors.length, capacity, alphaAttribute);
  uvAttribute.needsUpdate = true;
  alphaAttribute.needsUpdate = true;
  mesh.instanceMatrix.needsUpdate = true;
  parent.add(mesh);

  // 装箱游标：从已排好的格子底边之下另起一行，增量标签从这里往后排。
  let cursorY = 0;
  for (const cell of cells.values()) {
    cursorY = Math.max(cursorY, cell.y + cell.h);
  }

  return {
    canvas: atlasCanvas,
    ctx,
    texture: textureNode,
    material,
    mesh,
    cells,
    instances,
    alphaAttribute,
    uvAttribute,
    freeCells,
    size: packed.size,
    cursorX: 0,
    cursorY,
    rowH: 0,
  };
}

// ---- 第 59 轮：图集按需分配格子 + 扩容 ----

/** 货架式分配一个格子；放不下返回 null（调用方先 grow 再重试）。 */
function tryAllocAtlasCell(
  atlas: LabelAtlasRuntime,
  key: string,
  canvas: HTMLCanvasElement,
): LabelAtlasCell | null {
  const w = canvas.width + LABEL_ATLAS_PADDING * 2;
  const h = canvas.height + LABEL_ATLAS_PADDING * 2;
  let { cursorX, cursorY, rowH } = atlas;
  if (cursorX + w > atlas.size) {
    cursorX = 0;
    cursorY += rowH;
    rowH = 0;
  }
  if (cursorY + h > atlas.size) return null;
  const cell: LabelAtlasCell = {
    key,
    canvas,
    x: cursorX,
    y: cursorY,
    w,
    h,
    u: (cursorX + LABEL_ATLAS_PADDING) / atlas.size,
    v: 1 - (cursorY + LABEL_ATLAS_PADDING + canvas.height) / atlas.size,
    du: canvas.width / atlas.size,
    dv: canvas.height / atlas.size,
  };
  atlas.cursorX = cursorX + w;
  atlas.cursorY = cursorY;
  atlas.rowH = Math.max(rowH, h);
  atlas.cells.set(key, cell);
  // **必须立刻把像素画进图集画布**。
  // 只有扩容重排（growLabelAtlas）会重画所有格子；按需分配的新格子如果不在这里画，
  // 就一直是空的 —— 静态标签（灯列 / 端口）永远不会被 `drawCardLabel` 重绘，
  // 于是整列文字消失，只有会被重绘的汇总标注看起来正常。
  paintLabelAtlasCell(atlas, cell);
  return cell;
}

/**
 * 扩容图集：把所有格子重新排进更大的画布。
 *
 * **实例下标 / cellKey / 槽位全部不变** —— 只换画布、纹理与材质的采样节点。
 * 代价是一次材质节点图重建（约 1s），所以只在格子真的放不下时才做。
 */
function growLabelAtlas(atlas: LabelAtlasRuntime, minSize: number): boolean {
  let size = atlas.size;
  while (size < minSize && size < LABEL_ATLAS_MAX_SIZE) size *= 2;
  if (size <= atlas.size) return false;

  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return false;

  // 货架式重排：先**试排**（不改任何 cell），全部放得下才提交。
  // 直接边排边改会在失败时留下半改的格子坐标，UV 与画布对不上。
  const ordered = [...atlas.cells.values()].sort(
    (a, b) => b.h - a.h || b.w - a.w,
  );
  const placement: Array<{ cell: LabelAtlasCell; x: number; y: number }> = [];
  let x = 0;
  let y = 0;
  let rowH = 0;
  for (const cell of ordered) {
    if (x + cell.w > size) {
      x = 0;
      y += rowH;
      rowH = 0;
    }
    if (y + cell.h > size) return false;
    placement.push({ cell, x, y });
    x += cell.w;
    rowH = Math.max(rowH, cell.h);
  }

  for (const { cell, x: cx, y: cy } of placement) {
    cell.x = cx;
    cell.y = cy;
    cell.u = (cx + LABEL_ATLAS_PADDING) / size;
    cell.v = 1 - (cy + LABEL_ATLAS_PADDING + cell.canvas.height) / size;
    cell.du = cell.canvas.width / size;
    cell.dv = cell.canvas.height / size;
    ctx.drawImage(
      cell.canvas,
      cell.x + LABEL_ATLAS_PADDING,
      cell.y + LABEL_ATLAS_PADDING,
      Math.max(1, cell.w - LABEL_ATLAS_PADDING * 2),
      Math.max(1, cell.h - LABEL_ATLAS_PADDING * 2),
    );
  }

  const nextTexture = new THREE.CanvasTexture(canvas);
  nextTexture.colorSpace = THREE.SRGBColorSpace;
  nextTexture.minFilter = THREE.LinearFilter;
  nextTexture.magFilter = THREE.LinearFilter;
  nextTexture.anisotropy = 4;

  // 材质对象**不换**（`labelMaterials` 里的引用保持有效），只换采样节点。
  type TslScalar = ReturnType<typeof float>;
  const atlasUv = attribute("atlasUv", "vec4") as unknown as Record<
    "x" | "y" | "z" | "w",
    TslScalar
  >;
  const atlasAlpha = attribute(
    "atlasAlpha",
    "float",
  ) as unknown as TslScalar;
  const sampled = texture(
    nextTexture,
    vec2(
      atlasUv.x.add(atlasUv.z.mul(uv().x)),
      atlasUv.y.add(atlasUv.w.mul(uv().y)),
    ),
  );
  atlas.material.colorNode = sampled.rgb;
  // **opacityNode 也必须一起换** —— 它引用的是同一个 `sampled`（含纹理采样）。
  // 只换 colorNode 会让透明度继续采样旧纹理（已被替换），整批文字直接不可见。
  atlas.material.opacityNode = sampled.a.mul(materialOpacity).mul(atlasAlpha);
  atlas.material.needsUpdate = true;

  atlas.canvas = canvas;
  atlas.ctx = ctx;
  atlas.texture = nextTexture;
  atlas.size = size;
  atlas.cursorX = x;
  atlas.cursorY = y;
  atlas.rowH = rowH;

  // 所有实例的 UV 必须按新边长重写。
  const uvArray = atlas.uvAttribute.array as Float32Array;
  for (const instance of atlas.instances) {
    const cell = instance.cellKey ? atlas.cells.get(instance.cellKey) : undefined;
    if (!cell) continue;
    uvArray.set([cell.u, cell.v, cell.du, cell.dv], instance.index * 4);
  }
  atlas.uvAttribute.needsUpdate = true;
  return true;
}

/** 分配一个格子；当前画布放不下就逐级扩容，到上限仍放不下返回 null。 */
function allocAtlasCell(
  atlas: LabelAtlasRuntime,
  key: string,
  canvas: HTMLCanvasElement,
): LabelAtlasCell | null {
  // 第 60 轮：同 key 已存在就**直接复用**（内容签名共享）。
  // 格子可能已经被归还进 `freeCells` —— 必须把它从空闲池里摘出来，
  // 否则它既被这个实例采样、又会被下一次 `takeFreeAtlasCell` 发给别的标签，
  // 两边互相覆盖像素。
  const existing = atlas.cells.get(key);
  if (existing) {
    const freeIndex = atlas.freeCells.indexOf(key);
    if (freeIndex >= 0) atlas.freeCells.splice(freeIndex, 1);
    return existing;
  }
  // 逐级翻倍重试：一个 1307px 高的灯标签在 512² / 1024² 里都放不下，
  // 只扩一次就会误判成「图集满了」→ 退回独立平面。
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const direct = tryAllocAtlasCell(atlas, key, canvas);
    if (direct) return direct;
    if (atlas.size >= LABEL_ATLAS_MAX_SIZE) return null;
    if (!growLabelAtlas(atlas, atlas.size * 2)) return null;
  }
  return tryAllocAtlasCell(atlas, key, canvas);
}

/**
 * 从空闲池里取一个格子，**改挂到新 key 上**。
 *
 * 第 60 轮：静态标签改成内容签名 key 之后，「空闲格子还挂在旧 key 上」从无害变成真隐患
 * —— 旧代码 pop 之后不删旧 key，同内容的新卡会通过 `cells.get(key)` 认领到一个
 * 已经被汇总标注改写过的格子，文字直接串到别的卡上。
 * 所以取走时必须把格子从旧 key 摘掉、挂到新 key，并同步 `cell.key`
 * （实例的 `cellKey` 取自 `cell.key`，扩容重排也靠它反查）。
 */
function takeFreeAtlasCell(
  atlas: LabelAtlasRuntime,
  newKey: string,
): LabelAtlasCell | null {
  while (atlas.freeCells.length > 0) {
    const oldKey = atlas.freeCells.pop();
    if (!oldKey || oldKey === newKey) continue;
    const cell = atlas.cells.get(oldKey);
    if (!cell) continue;
    atlas.cells.delete(oldKey);
    cell.key = newKey;
    atlas.cells.set(newKey, cell);
    return cell;
  }
  return null;
}

/** 把一个标签描述写进图集（分配格子 + 实例槽位）。槽位用尽返回 -1。 */
function appendAtlasLabel(
  runtime: RackRuntime,
  atlas: LabelAtlasRuntime,
  descriptor: LabelPlaneDescriptor,
): number {
  const cell = allocAtlasCell(atlas, descriptor.key, descriptor.canvas);
  if (!cell) return -1;
  const index = allocatePoolSlot(runtime, atlas.mesh);
  if (index < 0) return -1;
  const dummy = new THREE.Object3D();
  dummy.position.set(descriptor.px, descriptor.py, descriptor.z);
  dummy.rotation.set(0, descriptor.faceSign < 0 ? Math.PI : 0, 0);
  dummy.scale.set(descriptor.planeW, descriptor.planeH, 1);
  dummy.updateMatrix();
  atlas.mesh.setMatrixAt(index, dummy.matrix);
  (atlas.uvAttribute.array as Float32Array).set(
    [cell.u, cell.v, cell.du, cell.dv],
    index * 4,
  );
  atlas.alphaAttribute.setX(index, descriptor.alpha);
  atlas.instances.push({
    index,
    parent: descriptor.parent,
    localMatrix: dummy.matrix.clone(),
    deviceId: descriptor.deviceId,
    cellKey: descriptor.key,
  });
  atlas.mesh.instanceMatrix.needsUpdate = true;
  atlas.uvAttribute.needsUpdate = true;
  atlas.alphaAttribute.needsUpdate = true;
  return index;
}

type BoardLightRuntime =
  | {
      kind: "material";
      material: THREE.MeshStandardMaterial;
      blinkHz: number;
      baseIntensity: number;
      blinkOn?: boolean;
    }
  | {
      kind: "instance";
      mesh: THREE.InstancedMesh;
      index: number;
      /** 跨设备共享池：随 cardGroup 插拔重算矩阵时用的父组与局部矩阵。 */
      parent?: THREE.Object3D;
      localMatrix?: THREE.Matrix4;
      deviceId?: string;
      baseColour: THREE.Color;
      currentColour: THREE.Color;
      blinkHz: number;
      baseIntensity: number;
      blinkOn?: boolean;
    };

/** 建模阶段收集的灯描述：机柜建模结束后统一打成跨设备共享实例池。 */
interface LampPoolDescriptor {
  deviceId: string;
  /** 该设备内的灯序号，保持 boardLights key 不变。 */
  index: number;
  parent: THREE.Object3D;
  localMatrix: THREE.Matrix4;
  size: number;
  colour: THREE.Color;
}

/** 建模阶段收集的 RJ45 网线头单元描述，建模结束后按尺寸+部件打成共享池。 */
interface LanPoolDescriptor {
  deviceId: string;
  portLabel: string;
  /** 0=外壳 1=卡扣 2=尾部应力套 */
  part: number;
  dimensions: [number, number, number];
  parent: THREE.Object3D;
  localMatrix: THREE.Matrix4;
  faceSign: number;
  alpha: number;
}

/** 单个网口实例在共享池中的位置（三个部件各一条）。 */
interface LanPoolInstance {
  mesh: THREE.InstancedMesh;
  index: number;
  parent: THREE.Object3D;
  localMatrix: THREE.Matrix4;
  alphaAttribute: THREE.InstancedBufferAttribute;
  faceSign: number;
}

/** RJ45 插座（框 / 腔 / 金手指）从按卡烘焙的 detail 里摘出，做共享几何池。 */
interface SocketPoolDescriptor {
  deviceId: string;
  part: number;
  dimensions: [number, number, number];
  parent: THREE.Object3D;
  localMatrix: THREE.Matrix4;
}

interface SocketPoolInstance {
  mesh: THREE.InstancedMesh;
  index: number;
  parent: THREE.Object3D;
  localMatrix: THREE.Matrix4;
  deviceId: string;
}

/** 一个设备在某实例池里占用的槽位（池 + index），供设备级增删复用。 */
interface DeviceInstanceSlot {
  mesh: THREE.InstancedMesh;
  index: number;
}

/** 单设备占用的全部实例槽位。shell 目前并入 detail 批，保留字段便于演进。 */
interface DeviceInstanceSlots {
  detail: DeviceInstanceSlot[];
  shell: DeviceInstanceSlot[];
  lamps: DeviceInstanceSlot[];
  lan: DeviceInstanceSlot[];
  sockets: DeviceInstanceSlot[];
  placeholders: DeviceInstanceSlot[];
  atlas: DeviceInstanceSlot[];
}

function emptyDeviceInstanceSlots(): DeviceInstanceSlots {
  return {
    detail: [],
    shell: [],
    lamps: [],
    lan: [],
    sockets: [],
    placeholders: [],
    atlas: [],
  };
}

/**
 * 模板克隆**实际会复制**的槽位列表。
 * `buildDeviceIncremental` 与 `tryApplyDeviceDelta` 的槽位预算必须用同一份口径 ——
 * 旧代码预算扣的是 `Object.values(slots)`（全部 7 类），而克隆只复制 5 类
 * （`shell` 已并入 detail 批、`placeholders` 归 scopedRebuild 负责），
 * 多扣的两类会让预算提前见底，报出**假的 `no-free-slot`** 并退整柜重建。
 */
function copyableSlotLists(slots: DeviceInstanceSlots): DeviceInstanceSlot[][] {
  return [slots.detail, slots.lamps, slots.lan, slots.sockets, slots.atlas];
}

/** 诊断用：把实例池 mesh 认成人类可读的名字（拒绝原因里带上它）。 */
function describePoolMesh(mesh: THREE.InstancedMesh): string {
  const flags = mesh.userData ?? {};
  if (flags.pooledLamps === true) return "lamps";
  if (flags.pooledLan === true) return "lan";
  if (flags.pooledSocket === true) return "socket";
  if (flags.labelAtlas === true) return "atlas";
  if (flags.pooledPlaceholder === true) return "placeholder";
  return `detail-${mesh.uuid.slice(0, 6)}`;
}

interface RackRuntime {
  id: string;
  group: THREE.Group;
  /** deviceId → 该设备占用的所有实例池槽位；设备级增删只读写这里。 */
  deviceSlots: Map<string, DeviceInstanceSlots>;
  /** 各实例池的空闲槽位栈；新增设备从这里取，删除后归还。 */
  poolFreeSlots: Map<THREE.InstancedMesh, number[]>;
  /** 灯池网格（按尺寸分桶），设备级增删按同尺寸复用空闲槽位。 */
  lampPoolMeshes: THREE.InstancedMesh[];
  /** 初始建模用的 per-device 构造器；整柜重建时由 buildRack 注入。 */
  buildFromScratch?: (device: RackSceneDevice) => void;
  /** 机柜高度（米），远景 LOD 用它估算屏幕占比 */
  heightM: number;
  /** 柜内细节总组：远景 / 关门 / 选中他柜时只切这一组的 visible */
  lodContent: THREE.Group;
  /** 柜内细节是否当前被隐藏（远景、关门或选中他柜） */
  lodFar: boolean;
  /**
   * HD 柜 U 形隔离架（第 43 轮）：只在相邻两坞 gap == 2U 时由
   * `computeBeamRanges()` 推导出来。它是**派生几何**，坞一移动就必须重算，
   * 否则会"坞走了、架子留在原地"（用户看到的就是这个）。
   */
  isolationBeams: THREE.Mesh[];
  isolationBeamMaterial: THREE.MeshStandardMaterial | null;
  /** 蓝色线框叠加层中与柜内细节重合的部分（随 LOD 一起隐藏） */
  contentWireGroup: THREE.Group;
  /** 柜体外观件（门板、侧盖板）材质：远景 LOD 必须保持可见 */
  exteriorMaterials: THREE.MeshStandardMaterial[];
  /**
   * 本柜已建模的设备 id 集合。
   *
   * 第 64 轮（阶段 B）：这里原本是「设备 id → 材质列表」的账本，用来给
   * 主题重着色 / 状态染色 / 整柜降透明三条链路遍历材质。主体进实例批
   * （第 58 轮）之后逐设备材质已经清零，账本里只剩板卡坞那个 0.0001 占位盒的
   * 材质——三条链路实际都在空转。删掉材质、只留 id：状态汇总 chips 仍然需要
   * 「本柜有哪些设备」这份名单。
   */
  deviceIds: Set<string>;
  /** 设备 id → 指示灯材质 */
  deviceLeds: Map<string, THREE.MeshStandardMaterial>;
  /** 机柜框架（立柱 / 顶底板 / 侧板）材质，用于 xray 模式切换透明度 */
  frameMaterials: THREE.MeshStandardMaterial[];
  /** 侧板材质（xray 下要更透明） */
  sideMaterials: THREE.MeshStandardMaterial[];
  /** 蓝色线框叠加层（solid 模式下隐藏） */
  wireGroup: THREE.Group;
  /** 线框材质（主题切换要改色；亮色主题下青色不可见，需换深青） */
  wireMaterials: THREE.LineBasicMaterial[];
  /** 机柜顶部常驻名称标签（Sprite + 画布纹理；选中且该柜弹窗打开时隐藏） */
  labelSprite: THREE.Sprite | null;
  /** 机柜实体宽度（世界单位），用于约束标签最大宽度 ≤ 机柜宽 */
  rackWidthM: number;
  /**
   * 机柜实体高度（世界单位）。共享 detail 批的越界守卫要用它判断
   * 「实例矩阵算到柜外」—— 之前这个字段不存在，守卫恒为 false，是死代码。
   */
  rackHeightM: number;
  /** 标签显示的名称（机柜名），状态汇总重绘时复用 */
  labelName: string;
  /** 状态汇总签名：内容未变时跳过重绘，避免逐帧重建纹理（性能） */
  labelSig: string;
  /** 设备面板凹槽 / 指示灯底壳：颜色也随主题走 */
  bezelMaterials: THREE.MeshStandardMaterial[];
  ledMaterials: THREE.MeshStandardMaterial[];
  /**
   * 固定色细节件（HD 板卡坞的 PCB 背板 / D-sub 连接器 / 卡槽导轨 / 拉手 / 螺丝，
   * 以及板卡面板上的元器件）。它们的颜色是"实物色"，不随主题折算；
   * 但选中其他机柜时必须跟着整机一起降透明，否则会留下悬空的实心件。
   */
  detailMaterials: THREE.MeshStandardMaterial[];
  /**
   * HD 板卡灯：key = `${deviceId}:${lightId}`。
   * 默认按设备合并成 InstancedMesh，用 instanceColor 表达各灯颜色；
   * `?noLightInstancing=1` 时回退为每灯一个 MeshStandardMaterial。
   */
  boardLights: Map<string, BoardLightRuntime>;
  /** 状态注入模拟运行时：板卡插拔 / 空开拨杆，key = deviceId */
  simObjects: Map<string, DeviceSimRuntime>;
  /** 网线头插拔运行时：键 = `${deviceId}:${portLabel}` */
  lanSimObjects: Map<string, DeviceSimRuntime>;
  /** HD 板卡面板文字标注（灯数 + 各颜色灯数），灯态变化时重绘 */
  cardLabels: Map<string, CardLabelRuntime>;
  /** 文字标注材质：跟随"选中他柜降透明 / xray"一起处理 */
  labelMaterials: THREE.Material[];
  /** 每柜文字图集；旧路径（?noLabelAtlas=1）为 null。 */
  labelAtlas: LabelAtlasRuntime | null;
  /** 跨设备共享几何的 detail 实例批（含板卡，动画时同步矩阵）。 */
  sharedDetailBatches: SharedDetailBatch[];
  /**
   * 设备主体盒体实例批（N 个 deviceShell → 1 个 InstancedMesh）。
   * 槽位用尽时追加溢出批而不是替换现有批 —— 零引用迁移风险。
   */
  shellBatches: ShellBatchRuntime[];
  /** 拔出态透明拾取盒共享池。 */
  placeholderPool: PlaceholderPoolRuntime | null;
  /** RJ45 网线头共享实例池：键 = `${deviceId}:${portLabel}`。 */
  lanPoolMeshes: THREE.InstancedMesh[];
  lanPoolInstances: Map<string, LanPoolInstance[]>;
  /** RJ45 插座共享池：与网线头分离，插网口时插座始终保留。 */
  socketPoolMeshes: THREE.InstancedMesh[];
  socketPoolInstances: SocketPoolInstance[];
  /** 双开门：每扇门一个绕铰链旋转的 Group，开门动画只改其 rotation.y */
  doors: {
    pivot: THREE.Group;
    openAngle: number;
    closedAngle: number;
    current: number;
    target: number;
    /** 与相机聚焦使用同一条缓出曲线，保证开门/聚焦同步结束。 */
    from: number;
    startedAt: number;
    duration: number;
    side: "front-left" | "front-right" | "rear-left" | "rear-right";
    /** 门所在的安装面：前门 / 后门各开各的 */
    face: "front" | "rear";
  }[];
}

/** 多页签切换时暂存一套完整 3D 场景；只摘出画面，不释放 GPU 资源。 */
interface CachedScene {
  racks: RackRuntime[];
  lastSceneDevices: RackSceneDevice[];
  lastSceneRacks: RackSceneRack[];
  sceneWidth: number;
  sceneHeight: number;
  deviceMeshes: Map<string, THREE.Object3D>;
  deviceModelGroups: Map<string, THREE.Object3D>;
  deviceAnchors: Map<string, THREE.Object3D>;
  rackAnchors: Map<string, THREE.Object3D>;
  deviceFaces: Map<
    string,
    { rackId: string; face: "front" | "rear" }
  >;
  boardLightStates: Map<string, LightState[]>;
  doorState: Map<string, { front: boolean; rear: boolean }>;
  ecsSimEntities: WeakMap<DeviceSimRuntime, number>;
}

/**
 * 建模结束后按 deviceId 汇总各池实例槽位。这一步不改变任何渲染状态，
 * 只是把已经写进实例矩阵的槽位登记成账本，供后续设备级增 / 删复用。
 */
/**
 * 第 52 轮：给克隆体换上一套**独立**的材质实例，返回新建的材质列表。
 *
 * `Object3D.clone(true)` 只复制引用，模板与克隆的 Mesh 指向同一批 material。
 * 拔出动画直接改 `sim.fadeMaterials` 里材质的 opacity，共用材质就会让
 * 「拔出一张卡」变成「一整片卡一起渐隐」。
 *
 * 注意：`Material.clone()` 内部用 `JSON.parse(JSON.stringify(userData))` 复制
 * userData，会把 `dataColour` / `baseColour` 这类 THREE.Color 压成普通对象，
 * 后续主题折算与状态染色会直接崩。这里克隆后**用浅拷贝覆盖回去**，保留引用。
 *
 * 共享池 / 共享批材质（`sharedBatchCache` / `sharedPoolMaterial`）不克隆：
 * 克隆它们会破坏池化，也会让逐实例 alpha 失效。
 */
function cloneMaterialsForDevice(
  clone: THREE.Object3D,
): THREE.MeshStandardMaterial[] {
  const created: THREE.MeshStandardMaterial[] = [];
  const cache = new Map<THREE.Material, THREE.Material>();
  const convert = (material: THREE.Material): THREE.Material => {
    if (
      material.userData?.sharedBatchCache === true ||
      material.userData?.sharedPoolMaterial === true
    ) {
      return material;
    }
    const hit = cache.get(material);
    if (hit) return hit;
    const next = material.clone();
    next.userData = { ...material.userData };
    cache.set(material, next);
    created.push(next as THREE.MeshStandardMaterial);
    return next;
  };
  clone.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh) return;
    if (Array.isArray(mesh.material)) {
      mesh.material = mesh.material.map(convert);
    } else if (mesh.material) {
      mesh.material = convert(mesh.material);
    }
  });
  return created;
}

/**
 * 第 65 轮：板卡 / 网线的渐隐从「真透明」改成**噪点透明**（hashed alpha）。
 *
 * 真透明的问题：① 材质必须 `transparent = true`，整批进透明通道，绘制顺序从
 * 「不透明物体先画」变成「按 renderOrder / z / id 排序」——所有实例化网格世界
 * 位置都是 `[0,0,0]`，投影 z 完全相同，排序退化，历史上已经因此把网线头盖掉
 * 过一次（第 62 轮）；② 混合本身有额外开销，叠 33 层 detail 的 PCB 会累积。
 *
 * 噪点透明的做法：`transparent = false` + `alphaHash = true`。片元按
 * `diffuseColor.a < getAlphaHashThreshold(positionLocal)` 丢弃，于是
 * ① 全部回到不透明通道，深度排序问题从根上消失；
 * ② 不再需要 `depthWrite: false` 这种「给后面挖洞」的妥协；
 * ③ 不做混合，开销更低。alpha = 1 时阈值永远 ≤ 1，不会误丢像素。
 *
 * 注意：**文字图集不能这样做** —— 它是带 alpha 通道的贴图，抖动会把字直接
 * 打碎。图集仍然走真透明（`renderOrder = 1` + `depthWrite = false`）。
 */
function setDitheredFade(material: THREE.Material): void {
  const changed =
    material.transparent !== false ||
    material.alphaHash !== true ||
    material.depthWrite !== true;
  material.transparent = false;
  material.alphaHash = true;
  material.depthWrite = true;
  if (changed) material.needsUpdate = true;
}

/**
 * 收集某个卡组自己的渐隐材质（拔出动画改 opacity 用）。
 * 网线头（`lanCable`）走自己的插拔通道，不参与整卡渐隐；
 * 共享池 / 共享批材质也不参与（改它们会影响批内所有设备）。
 */
function collectCardFadeMaterials(object: THREE.Object3D): THREE.Material[] {
  const materials = new Set<THREE.Material>();
  object.traverse((child) => {
    const mesh = child as THREE.Mesh;
    if (!mesh.isMesh || mesh.userData.lanCable === true) return;
    const candidates = Array.isArray(mesh.material)
      ? mesh.material
      : [mesh.material];
    for (const material of candidates) {
      if (!material) continue;
      if (
        material.userData?.sharedBatchCache === true ||
        material.userData?.sharedPoolMaterial === true
      ) {
        continue;
      }
      setDitheredFade(material);
      materials.add(material);
    }
  });
  return [...materials];
}

/**
 * 收集某个网线头自己那组渐隐材质（`?noLanPool=1` 的独立 Mesh 路径用）。
 * 克隆体的网线头材质已经被 `cloneMaterialsForDevice()` 换成独立实例，
 * 这里只负责把它们重新收集成一份**属于克隆卡**的列表。
 */
function collectLanFadeMaterials(object: THREE.Object3D): THREE.Material[] {
  const materials = new Set<THREE.Material>();
  object.traverse((child) => {
    const mesh = child as THREE.Mesh;
    if (!mesh.isMesh) return;
    const candidates = Array.isArray(mesh.material)
      ? mesh.material
      : [mesh.material];
    for (const material of candidates) {
      if (!material) continue;
      setDitheredFade(material);
      materials.add(material);
    }
  });
  return [...materials];
}

function collectDeviceInstanceSlots(runtime: RackRuntime): Map<string, DeviceInstanceSlots> {  const slots = new Map<string, DeviceInstanceSlots>();
  // indicatorInstances 与 instances 会指向同一槽位，按列表去重。
  const seen = new WeakMap<DeviceInstanceSlot[], Set<string>>();
  const push = (list: DeviceInstanceSlot[], slot: DeviceInstanceSlot): void => {
    let owned = seen.get(list);
    if (!owned) {
      owned = new Set<string>();
      seen.set(list, owned);
    }
    const key = `${slot.mesh.uuid}:${slot.index}`;
    if (owned.has(key)) return;
    owned.add(key);
    list.push(slot);
  };
  const slotsOf = (deviceId: string): DeviceInstanceSlots => {
    let entry = slots.get(deviceId);
    if (!entry) {
      entry = emptyDeviceInstanceSlots();
      slots.set(deviceId, entry);
    }
    return entry;
  };
  for (const batch of runtime.sharedDetailBatches) {
    for (const instance of batch.instances) {
      push(slotsOf(instance.deviceId).detail, {
        mesh: batch.mesh,
        index: instance.index,
      });
    }
    for (const instance of batch.indicatorInstances) {
      push(slotsOf(instance.deviceId).detail, {
        mesh: batch.mesh,
        index: instance.index,
      });
    }
  }
  for (const light of runtime.boardLights.values()) {
    if (light.kind !== "instance" || !light.deviceId) continue;
    slotsOf(light.deviceId).lamps.push({ mesh: light.mesh, index: light.index });
  }
  for (const [key, instances] of runtime.lanPoolInstances) {
    const deviceId = key.slice(0, key.indexOf(":"));
    if (!deviceId) continue;
    for (const instance of instances) {
      slotsOf(deviceId).lan.push({ mesh: instance.mesh, index: instance.index });
    }
  }
  for (const instance of runtime.socketPoolInstances) {
    slotsOf(instance.deviceId).sockets.push({
      mesh: instance.mesh,
      index: instance.index,
    });
  }
  const placeholderPool = runtime.placeholderPool;
  if (placeholderPool) {
    for (const instance of placeholderPool.instances) {
      slotsOf(instance.deviceId).placeholders.push({
        mesh: instance.batch,
        index: instance.index,
      });
    }
  }
  if (runtime.labelAtlas) {
    for (const instance of runtime.labelAtlas.instances) {
      slotsOf(instance.deviceId).atlas.push({
        mesh: runtime.labelAtlas.mesh,
        index: instance.index,
      });
    }
  }
  return slots;
}

/** 相机取景动画（聚焦机柜 / 设备 / 复位）：球坐标最短弧插值，避免跨视角转圈 */
interface FramingTween {
  fromTarget: THREE.Vector3;
  toTarget: THREE.Vector3;
  fromRadius: number;
  toRadius: number;
  fromAzimuth: number;
  toAzimuth: number;
  fromPolar: number;
  toPolar: number;
  fromHalf: number;
  toHalf: number;
  startedAt: number;
  duration: number;
}

/** 把「相机位置 - 目标」分解为球坐标（方位角 / 极角 / 半径） */
function cameraSpherical(
  position: THREE.Vector3,
  target: THREE.Vector3,
): { radius: number; azimuth: number; polar: number } {
  const dir = position.clone().sub(target);
  const radius = Math.max(dir.length(), 1e-4);
  const azimuth = Math.atan2(dir.x, dir.z);
  const polar = Math.acos(clamp(dir.y / radius, -1, 1));
  return { radius, azimuth, polar };
}

/** 角度差取余到 (-π, π]，保证沿最短弧插值（不会转一大圈） */
function wrapPi(a: number): number {
  let x = a;
  while (x > Math.PI) x -= 2 * Math.PI;
  while (x <= -Math.PI) x += 2 * Math.PI;
  return x;
}

/** 由球坐标 + 目标点还原相机位置 */
function sphericalToPosition(
  radius: number,
  azimuth: number,
  polar: number,
  target: THREE.Vector3,
): THREE.Vector3 {
  const sinP = Math.sin(polar);
  return new THREE.Vector3(
    target.x + radius * sinP * Math.sin(azimuth),
    target.y + radius * Math.cos(polar),
    target.z + radius * sinP * Math.cos(azimuth),
  );
}

/** 兜底色：当设备未定义颜色时使用静音青（与 Rackula server 类目一致） */
const FALLBACK_COLOUR = "#4a7a8a";

/**
 * 「选中了某个机柜」时，其它机柜**外壳**的降透明度档位。
 *
 * 第 65 轮：柜内设备不再参与降透明（用户口径「透明模式只对柜子部件生效」），
 * 所以原来的 `DIM_DEVICE_OPACITY` / `DIM_LED_OPACITY` 已经没有使用点，删掉。
 */
const DIM_FRAME_OPACITY = 0.05;
const DIM_SIDE_OPACITY = 0.05;

/**
 * 机柜顶部常驻名称标签：用画布纹理画一张"深色药丸 + 白字"的 Sprite。
 * 深色药丸在暗色与亮色背景下都可读，因此不随主题重绘；depthTest 关掉 +
 * renderOrder 顶到最高，保证标签始终浮在机柜之上（即便机柜转到背面）。
 */
/** 机柜标签上的状态汇总小项：状态图标 + 计数文本 */
interface LabelChip {
  text: string;
  /** 状态类型，决定画哪一个图标（online/warn/crit/offline） */
  status: DeviceStatus;
  color: string;
}

/**
 * 机柜顶部常驻名称标签：用画布纹理画一张"深色药丸 + 白字"的 Sprite。
 * 深色药丸在暗色与亮色背景下都可读，因此不随主题重绘；depthTest 关掉 +
 * renderOrder 顶到最高，保证标签始终浮在机柜之上（即便机柜转到背面）。
 *
 * 标签可叠加一行状态汇总（彩色圆点 + 计数，如「3/4 ● 1 ● 1」）：
 * 仅展示非 0 的状态类型，按提示类型换行并居中，整体宽度不超过机柜宽度。
 */
function makeRackLabelSprite(
  name: string,
  chips: LabelChip[] = [],
  maxWidthPx = 240,
): THREE.Sprite {
  const { canvas, aspect } = renderLabelTexture(name, chips, maxWidthPx);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.minFilter = THREE.LinearFilter;
  const material = new THREE.SpriteMaterial({
    map: texture,
    transparent: true,
    depthTest: false,
    depthWrite: false,
  });
  const sprite = new THREE.Sprite(material);
  // 第 62 轮（A3）· 第 63 轮修正：Sprite 的共享几何只有 position/uv，补**单位**法线
  // （零法线归一化后是 NaN，会把 MRT 法线缓冲写坏 → 标签渲染成黑块）。
  ensureNormalAttribute(sprite.geometry);
  // 高度基准 0.18 世界单位，宽度按画布比例伸缩（文字越长标签越宽）。
  // 实际每帧尺寸由 updateLabelPixels() 换算成固定像素高，这里只是首帧前的初值。
  sprite.userData.labelAspect = aspect;
  sprite.scale.set(0.18 * aspect, 0.18, 1);
  sprite.renderOrder = 999;
  // 名称标签只是装饰性叠加层，绝不能参与射线拾取：
  // 否则点机柜顶部附近会误命中标签、或在 xray 下挡住柜内设备的穿透点击。
  sprite.raycast = () => {};
  return sprite;
}

/** 圆角矩形路径（兼容无 ctx.roundRect 的环境） */
function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

/**
 * 各状态对应的图标子路径（从用户提供的 SVG 中解析）。
 * 这些 SVG 是"单色图标字体"风格：主体是一个大圆盘、细节是 X / 感叹号 / 对勾 /
 * 斜杠。若整团填充同色会变成实心圆盘、辨识度差，因此**只取细节子路径**，
 * 画在状态色底盘上（白色字形），既保留状态色、又一眼可辨形状。
 * 索引取自各文件「以 M 开头的有效 path」顺序：
 *   正常  → [圆盘, 对勾]           取对勾
 *   告警  → [圆盘, 感叹号]         取感叹号
 *   严重  → [X 臂1, X 臂2, 圆盘]    取 X 两臂
 *   离线  → [月牙, 圆+斜杠]         取圆+斜杠（断连符）
 */
function svgIconPaths(raw: string): string[] {
  const out: string[] = [];
  const re = /d="(M[^"]*)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw)) !== null) {
    if (m[1]) out.push(m[1]);
  }
  return out;
}

const STATUS_ICON_PATHS: Record<string, string[]> = {
  online: svgIconPaths(normalIcon).filter((_, i) => i === 1),
  warn: svgIconPaths(warnIcon).filter((_, i) => i === 1),
  crit: svgIconPaths(critIcon).filter((_, i) => i === 0 || i === 1),
  offline: svgIconPaths(offlineIcon).filter((_, i) => i === 1),
};

/** 在 (cx,cy) 处画一个"状态色底盘 + 白色字形"的状态图标（替代纯色圆点） */
function drawStatusIcon(
  ctx: CanvasRenderingContext2D,
  status: DeviceStatus,
  cx: number,
  cy: number,
  tokenR: number,
): void {
  const colour =
    STATUS_COLOURS[status as keyof typeof STATUS_COLOURS] ?? "#888888";
  ctx.beginPath();
  ctx.arc(cx, cy, tokenR, 0, Math.PI * 2);
  ctx.fillStyle = colour;
  ctx.fill();
  const ds = STATUS_ICON_PATHS[status];
  if (!ds || ds.length === 0) return;
  // viewBox 1024×1024 → 缩放到底盘内（直径约 tokenR*1.7），并以底盘中心对齐
  const s = (tokenR * 1.7) / 512;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(s, s);
  ctx.translate(-512, -512);
  ctx.fillStyle = "#f4f6fb";
  for (const d of ds) ctx.fill(new Path2D(d));
  ctx.restore();
}

/**
 * 渲染标签纹理（机柜名 + 可选状态汇总）。
 * - 机柜名 + 状态汇总作为**一个整体内容块**，垂直居中于深色药丸（上下对称留白）；
 * - 状态汇总按 maxWidthPx 折行（每个类型独立成 chip、居中），类型间留间距；
 * - 每个 chip 由「状态图标（底盘+字形）+ 计数」构成，替代原先的纯色圆点；
 * - 返回的 canvas 宽高比用于 Sprite 缩放，配合 maxWidthPx 约束标签不会比机柜宽太多。
 */
function renderLabelTexture(
  name: string,
  chips: LabelChip[],
  maxWidthPx: number,
): { canvas: HTMLCanvasElement; aspect: number } {
  const nameFont =
    "600 30px -apple-system, 'Segoe UI', 'Microsoft YaHei', system-ui, sans-serif";
  const chipFont =
    "600 26px -apple-system, 'Segoe UI', 'Microsoft YaHei', system-ui, sans-serif";
  const padX = 26;
  const padY = 12; // 上下对称留白 → 内容整体垂直居中
  const tokenR = 11;
  const tokenTextGap = 8;
  const chipGapX = 18;
  const nameH = 38;
  const chipLineH = 28;
  const lineGap = 8;

  type LaidChip = {
    text: string;
    status: DeviceStatus;
    color: string;
    w: number;
    textW: number;
  };

  const measure = document.createElement("canvas").getContext("2d");
  let nameW = 140;
  const laid: LaidChip[] = [];
  if (measure) {
    measure.font = nameFont;
    nameW = measure.measureText(name).width;
    measure.font = chipFont;
    for (const c of chips) {
      const textW = measure.measureText(c.text).width;
      laid.push({
        text: c.text,
        status: c.status,
        color: c.color,
        textW,
        w: tokenR * 2 + tokenTextGap + textW,
      });
    }
  }

  // 按 maxWidthPx 把 chip 贪心折行（每个类型一行起始，超出则换行，每行居中）
  const lines: LaidChip[][] = [];
  if (laid.length > 0) {
    let cur: LaidChip[] = [];
    let curW = 0;
    for (const c of laid) {
      const add = (cur.length === 0 ? 0 : chipGapX) + c.w;
      if (curW + add > maxWidthPx && cur.length > 0) {
        lines.push(cur);
        cur = [c];
        curW = c.w;
      } else {
        cur.push(c);
        curW += add;
      }
    }
    if (cur.length > 0) lines.push(cur);
  }

  const lineWidths = lines.map((l) =>
    l.reduce((s, c, i) => s + (i === 0 ? 0 : chipGapX) + c.w, 0),
  );
  const chipBlockW = lineWidths.length ? Math.max(...lineWidths) : 0;
  const contentW = Math.max(nameW, chipBlockW);
  const contentH =
    nameH + (lines.length > 0 ? lineGap + lines.length * chipLineH : 0);
  // 画布宽度按「文字内容的最大宽度」自适应（机柜名可能超过 chip 折行上限，
  // 之前的上限钳制会把长机柜名截断），不再做上限裁切；
  // maxWidthPx 仅用于状态 chips 的折行。
  const canvasW = Math.max(120, Math.ceil(contentW) + padX * 2);
  const canvasH = Math.max(48, Math.ceil(contentH) + padY * 2);

  const canvas = document.createElement("canvas");
  canvas.width = canvasW;
  canvas.height = canvasH;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    // 深色药丸底（铺满整张 canvas，内容块已垂直居中）
    ctx.fillStyle = "rgba(18,20,26,0.82)";
    roundRectPath(ctx, 4, 4, canvasW - 8, canvasH - 8, 14);
    ctx.fill();
    ctx.strokeStyle = "rgba(139,233,253,0.45)";
    ctx.lineWidth = 2;
    roundRectPath(ctx, 4, 4, canvasW - 8, canvasH - 8, 14);
    ctx.stroke();

    const contentTop = (canvasH - contentH) / 2;

    // 机柜名（内容块顶部，垂直居中于 nameH 行）
    ctx.fillStyle = "#e8eaf0";
    ctx.font = nameFont;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(name, canvasW / 2, contentTop + nameH / 2);

    // 状态汇总行（按提示类型换行、居中）
    let y = contentTop + nameH + (lines.length > 0 ? lineGap : 0);
    for (const line of lines) {
      const lw = line.reduce(
        (s, c, i) => s + (i === 0 ? 0 : chipGapX) + c.w,
        0,
      );
      let x = (canvasW - lw) / 2;
      const cy = y + chipLineH / 2;
      for (const c of line) {
        drawStatusIcon(ctx, c.status, x + tokenR, cy, tokenR);
        x += tokenR * 2 + tokenTextGap;
        ctx.fillStyle = "#e8eaf0";
        ctx.font = chipFont;
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        ctx.fillText(c.text, x, cy);
        x += c.textW + chipGapX;
      }
      y += chipLineH;
    }
  }

  return { canvas, aspect: canvas.width / canvas.height };
}

function safeColour(value: string | undefined): string {
  if (!value) return FALLBACK_COLOUR;
  const trimmed = value.trim();
  return /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(trimmed)
    ? trimmed
    : FALLBACK_COLOUR;
}

/** 材质是否为半透明：射线拾取时用它决定"看穿"还是"挡住" */
function isTransparent(object: THREE.Object3D): boolean {
  const material = (object as THREE.Mesh).material as
    | THREE.Material
    | THREE.Material[]
    | undefined;
  if (!material) return false;
  if (Array.isArray(material)) return material.some((m) => m.transparent);
  return material.transparent === true;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

/** 相机聚焦与开门共用同一时长/曲线，避免正交下门先开完、镜头还在飞。 */
const FRAMING_TWEEN_MS = 500;

/** 缓出：起步快、收尾稳，适合"跳到目标"的镜头运动 */
function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

/**
 * 状态动画缓动已抽到 ./ecs/easing：ECS-lite motionSystem 与现有动画路径
 * 共用同一条 cubic-bezier(0.16, 1, 0.3, 1) 曲线，避免两处实现漂移。
 */

export class RackSceneController {
  /** 第 23 轮起统一走 WebGPURenderer（无 WebGPU adapter 时由 three 自动回退 WebGL2 后端）。 */
  private renderer: WebGPURenderer;
  private rendererReady = false;
  private scene: THREE.Scene;
  private perspectiveCamera: THREE.PerspectiveCamera;
  /** 仅保留用于状态口径；实际渲染由 simOrthoCamera 承担 */
  private orthoCamera: THREE.OrthographicCamera;
  /** 低 FOV 透视相机：UI 的「正交」模式用它模拟，滚轮 dolly 才有视觉效果 */
  private simOrthoCamera: THREE.PerspectiveCamera;
  private camera: THREE.PerspectiveCamera | THREE.OrthographicCamera;
  private controls: OrbitControls;
  private raycaster = new THREE.Raycaster();
  private pointer = new THREE.Vector2();
  private clock = new THREE.Clock();

  private root = new THREE.Group();
  private racks: RackRuntime[] = [];
  /** 多页签布局场景缓存：切走只摘出画面，切回直接复用 GPU 对象。 */
  private sceneCache = new Map<string, CachedScene>();
  private static readonly MAX_SCENE_CACHE = 4;
  private activeSceneCacheKey = "";
  private sceneCacheHits = 0;
  private sceneCacheMisses = 0;
  /** 最近一次下发到场景的设备数据（仅调试探针使用） */
  private lastSceneDevices: RackSceneDevice[] = [];
  /** 最近一次下发到场景的整份布局快照，用于识别「只改横轨位置」的快速路径 */
  private lastSceneRacks: RackSceneRack[] = [];
  /** 横轨位移快速路径命中次数（诊断用） */
  private railFastPathCount = 0;
  private cardSlotFastPathCount = 0;
  private cardSlotFastPathReject = "";
  /** 常驻投影通用 diff 命中次数：覆盖轨位/槽位之外的局部位置变化。 */
  private projectionFastPathCount = 0;
  /** 纯 U 位平移（坞/设备换 U 位）走的快速路径次数 */
  private verticalFastPathCount = 0;
  /**
   * 机柜 LOD 重算的触发状态（第 38 轮）。
   * `updateRackLod()` 要遍历所有柜、按相机距离算屏幕占比再切 visible。
   * 旧实现放在 renderFrame 开头**每帧都跑**，画面静止时也在白算。
   * 现在只在「相机真的动了」或「几何/选中变了」时重算。
   * 用数值签名而不是脏标记：漏设 dirty 会导致画面缺件，签名不会漏。
   */
  private lodForceDirty = true;
  /**
   * 冻结看门狗（第 40 轮）。
   *
   * 症状：数据是对的、刷新后也正确，但操作之后 3D 画面再也不动。
   * 根因是 `renderPaused` 依赖 `warmPipelines()` 的 finally 解除，
   * 一旦某批 `compileAsync` 永不 resolve（设备丢失 / 驱动卡住），
   * 这个标志就永久为 true —— 渲染循环还在跑，但每帧都直接 return。
   *
   * 两道防线：
   *   1. 每批预热带超时（WARM_BATCH_TIMEOUT_MS），超时即放弃该批；
   *   2. animate 里检测「暂停超过 WATCHDOG_MS」，强制解锁并记一次自愈。
   */
  private renderPausedSince = 0;
  private freezeRecoveries = 0;
  private lastFreezeAt = 0;
  private warmTimeouts = 0;
  /** 实例数被钳制到 buffer 容量的次数（>0 说明有池容量算小了） */
  private poolCountClamps = 0;
  /**
   * 第 51 轮：**全场景实例化网格登记表**。
   *
   * 旧的越界钳制只在 `refreshRuntimePools()` 里跑，而且只比 `instanceMatrix.count`。
   * 现场仍然报：
   *   `Instance range (first: 0, count: 72) requires a larger buffer (864)
   *    than the bound buffer size (648) of the vertex buffer at slot 2 with stride 12`
   * stride 12 = instanceColor(vec3)。也就是说 `instanceColor` 比 `instanceMatrix`
   * 短（`setColorAt` 是在 instanceMatrix 容量更小的时刻首次创建的），
   * 只比矩阵容量根本拦不住。
   *
   * 现在改成：所有 InstancedMesh 登记进这张表，**每帧出图前**统一过一遍
   * `normalizeInstancedMesh()`，保证任何一条提交都不会越界。
   */
  private instancedMeshes = new Set<THREE.InstancedMesh>();
  /** instanceColor 被扩容的次数（health 暴露）。 */
  private poolColorGrows = 0;
  /** 共享 detail 批越界守卫命中次数：非 0 说明有实例被误隐藏，要查。 */
  private detailOutOfRackCount = 0;
  private lastError = "";
  /** 最近若干次 setRacks 的路径 / 耗时，供 __rack3d.health() 诊断 */
  private recentOps: Array<{
    path: string;
    ms: number;
    racks: number;
    at: number;
  }> = [];
  private projectionReconcileCount = 0;
  private projectionDeactivateCount = 0;
  /** 单柜增量重建次数：设备增删只重建受影响机柜，不再清空全场景。 */
  private rackRebuildCount = 0;
  /** 设备级增删（零 GPU 重建）次数。 */
  private deviceDeltaCount = 0;
  private deviceDeltaReject = "";
  private buildDeviceReject = "";
  /**
   * 第 54 轮：增量路径拒绝原因计数器。
   * 之前只有「最后一次拒绝原因」一个字符串，看不出分布 —— 到底是
   * `no-template` 还是 `pool-exhausted` 主导整柜重建，只能靠人肉翻日志。
   * 这里按原因累计次数，`health()` 暴露，探针直接读。
   */
  private rejectStats = new Map<string, number>();
  /** 实际命中的分派分支计数（rail / cardSlot / deviceDelta / scopedRebuild / full…）。 */
  private pathStats = new Map<string, number>();
  private noteReject(reason: string): void {
    const parts = reason.split(":");
    const key = parts.length > 2 ? `${parts[0]}:${parts[1]}` : reason;
    this.rejectStats.set(key, (this.rejectStats.get(key) ?? 0) + 1);
  }
  private rackDeltaCount = 0;
  private rackDeltaReject = "";
  private lastSetRacksFastPath = false;
  /**
   * 单柜/设备级替换后，旧 GPU 对象不能立刻 dispose：WebGPU 节点缓存仍可能
   * 在下一帧引用旧纹理（Textures.get 的 WeakMap 异常）。先入队，等新场景出过
   * 至少一帧且超过冷却时间后再释放；viewer 销毁时强制清空。
   */
  private pendingGpuReleases: Array<{
    geometries: Set<THREE.BufferGeometry>;
    materials: Set<THREE.Material>;
    textures: Set<THREE.Texture>;
    queuedAtRender: number;
    queuedAt: number;
  }> = [];
  private static readonly GPU_RELEASE_COOLDOWN_MS = 1500;

  /**
   * 第 51 轮：**释放前的引用守卫**（A 方案第 3 步「资源注册表」的最小可用形态）。
   *
   * 背景：`disposeRuntimes()` 是「按旧 runtime 的对象树收集几何 / 材质 / 纹理」，
   * 它假设「被收集到的资源只有旧对象在用」。这个假设在两处不成立：
   *
   *   1. `THREE.Sprite` 的几何是 three 模块级**全局共享**的同一个 BufferGeometry。
   *      旧机柜的标签 Sprite 被回收时会把新机柜标签 Sprite 正在用的顶点/索引
   *      buffer 一起销毁 → 之后每一帧都报
   *      `[Buffer (unlabeled)] used in submit while destroyed`，
   *      WebGPU 会让整条 command buffer 作废 → **画面彻底冻结**，
   *      直到某次操作重建出新的 Sprite 才恢复（用户看到的正是
   *      "放入板卡坞就卡死，选中整个柜子又恢复"）。
   *   2. `tryApplyDeviceDelta` 的模板克隆是 `Object3D.clone(true)`，
   *      克隆体与模板**共享同一份 geometry / material**。模板设备被删除时
   *      它的几何进了回收队列，但克隆体还在场景里渲染。
   *
   * 所以任何一次 dispose 之前，都必须反查「当前场景里还有谁在用」。
   * 命中就跳过，宁可多留一点显存，也绝不销毁仍在被提交的 buffer。
   */
  private collectLiveResources(exclude: readonly RackRuntime[] = []): {
    geometries: Set<THREE.BufferGeometry>;
    materials: Set<THREE.Material>;
    textures: Set<THREE.Texture>;
  } {
    const geometries = new Set<THREE.BufferGeometry>();
    const materials = new Set<THREE.Material>();
    const textures = new Set<THREE.Texture>();
    const addMaterial = (material: THREE.Material | undefined): void => {
      if (!material) return;
      materials.add(material);
      const withMaps = material as THREE.Material & {
        map?: THREE.Texture | null;
        alphaMap?: THREE.Texture | null;
        emissiveMap?: THREE.Texture | null;
      };
      for (const texture of [
        withMaps.map,
        withMaps.alphaMap,
        withMaps.emissiveMap,
      ]) {
        if (texture) textures.add(texture);
      }
    };
    this.scene.traverse((object) => {
      const mesh = object as THREE.Mesh;
      if (mesh.geometry) geometries.add(mesh.geometry);
      const material = mesh.material as THREE.Material | THREE.Material[];
      if (Array.isArray(material)) material.forEach(addMaterial);
      else addMaterial(material);
    });
    // 仍在使用的 runtime 私有纹理（图集 / 板卡标签）不在材质 map 上。
    // 正在被回收的 runtime 不算「仍在使用」，否则它们自己的纹理永远释放不掉。
    for (const runtime of this.racks) {
      if (exclude.includes(runtime)) continue;
      if (runtime.labelAtlas) textures.add(runtime.labelAtlas.texture);
      for (const label of runtime.cardLabels.values()) {
        if (label.texture) textures.add(label.texture);
      }
    }
    return { geometries, materials, textures };
  }

  /** 剔除仍被场景引用的资源，返回真正可以安全释放的部分。 */
  private pruneReleasable(
    entry: {
      geometries: Set<THREE.BufferGeometry>;
      materials: Set<THREE.Material>;
      textures: Set<THREE.Texture>;
    },
    exclude: readonly RackRuntime[] = [],
  ): {
    geometries: Set<THREE.BufferGeometry>;
    materials: Set<THREE.Material>;
    textures: Set<THREE.Texture>;
  } {
    const live = this.collectLiveResources(exclude);
    const geometries = new Set<THREE.BufferGeometry>();
    const materials = new Set<THREE.Material>();
    const textures = new Set<THREE.Texture>();
    for (const geometry of entry.geometries) {
      // 模块级共享几何（灯单位盒）永不释放。
      if (geometry.userData?.sharedGlobal === true) continue;
      if (!live.geometries.has(geometry)) geometries.add(geometry);
    }
    for (const material of entry.materials) {
      if (!live.materials.has(material)) materials.add(material);
    }
    for (const texture of entry.textures) {
      if (!live.textures.has(texture)) textures.add(texture);
    }
    return { geometries, materials, textures };
  }

  /** 引用守卫命中次数（health() 暴露，用于确认守卫真的在起作用）。 */
  private releaseGuardHits = 0;
  /** 首屏 / 全量重建后的管线预热期间暂停出帧，避免新材质在用户交互时才编译 */
  private renderPaused = false;
  private warmPending = false;
  private warmQueued = false;
  /**
   * 分批预热进度（第 33 轮）：外壳一批 + 每台柜的柜内细节各一批。
   * `warmedRackIds` 记录已编译过细节批的柜，新增 / 复制机柜只补新柜那一批，
   * 不再整场重来。全量重建会清空（材质是新建的，旧批次的成果不再适用）。
   */
  private warmedRackIds = new Set<string>();
  /**
   * 第 67 轮：首屏预编译用的**合成机柜**（viewer 传入）。
   *
   * 场景只认「已放置的设备」，拿不到设备库，所以由 viewer 合成一台机柜
   * （板卡坞 + 板卡 / 导轨架 + 导轨器件）交过来，这里建一台**隐藏的临时
   * runtime** 把它编译掉。
   *
   * ⚠️ 编译完**绝对不能 dispose**：`Pipelines` 按 `usedTimes` 引用计数，
   * 归零会 `_releasePipeline()` 把管线销毁（`common/Pipelines.js:196-215`），
   * 预热就白做了。所以临时 runtime 编译完只 `visible = false`，对象留着。
   */
  private prewarmRack: RackSceneRack | null = null;
  private prewarmRuntime: RackRuntime | null = null;
  private prewarmDone = false;
  private warmSkeletonReady = false;
  private warmTotalBatches = 0;
  private warmDoneBatches = 0;
  /** 预热进度回调：加载环据此显示阶段与百分比 */
  onWarmProgress:
    | ((progress: { phase: string; percent: number; done: boolean }) => void)
    | null = null;
  private propGroup = new THREE.Group();
  /** 供地平面拾取使用的数学平面（y = 0） */
  private groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  /** 摆放模式下淡显的地面提示面 */
  private groundHint: THREE.Mesh;

  private frameHandle: number | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private disposed = false;

  /**
   * 按需渲染：空闲时不再每帧跑主通道 + GTAO + 遮罩 + 合成。
   * 只有相机/选中/状态/门/插拔动画/灯闪烁相位变化才置脏。
   * 之前 3D 常驻 60fps 会直接抢走 2D 画布的帧预算。
   */
  private renderDirty = true;
  /** ECS-lite 渲染实体表：2D 布局的 3D 投影，不反向修改 2D store。 */
  private ecs = new EcsLiteWorld();
  /** DeviceSimRuntime → ECS 实体，避免每帧按字符串查表。 */
  private ecsSimEntities = new WeakMap<DeviceSimRuntime, number>();
  /** A/B 开关：关闭后动画仍写入 ECS，但取值回到旧本地计算口径。 */
  private ecsEnabled =
    typeof window === "undefined" ||
    !new URLSearchParams(window.location.search).has(ECS_DISABLE_PARAM);
  /** 单设备顶点色合并开关（浏览器 URL 查询参数可关闭，供性能 A/B 对照） */
  private vertexMergeEnabled =
    typeof window === "undefined" ||
    !new URLSearchParams(window.location.search).has(VERTEX_MERGE_DISABLE_PARAM);
  /** 静态设备实例化开关（浏览器 URL 查询参数可关闭，供性能 A/B 对照） */
  private instancingEnabled =
    typeof window === "undefined" ||
    !new URLSearchParams(window.location.search).has(INSTANCING_DISABLE_PARAM);
  /** 板卡灯按设备合并为 InstancedMesh，用 instanceColor 表达不同灯色。 */
  private lightInstancingEnabled =
    typeof window === "undefined" ||
    !new URLSearchParams(window.location.search).has(
      LIGHT_INSTANCING_DISABLE_PARAM,
    );
  /** 轮廓复用主通道深度，避免每帧再跑一遍全场景深度预通道。 */
  private sharedDepthEnabled =
    typeof window === "undefined" ||
    !new URLSearchParams(window.location.search).has(SHARED_DEPTH_DISABLE_PARAM);
  /** 文字图集：每柜一张纹理 + 一个 InstancedMesh，UV / alpha 走实例属性。 */
  private labelAtlasEnabled =
    typeof window === "undefined" ||
    !new URLSearchParams(window.location.search).has(
      LABEL_ATLAS_DISABLE_PARAM,
    );
  /**
   * 跨设备共享 detail 实例批：允许 noInstancing 祖先（板卡 cardGroup）内的
   * 合并 detail 也进入批次，靠每实例独立矩阵跟随插拔动画。
   */
  private instanceColorEnabled =
    typeof window === "undefined" ||
    !new URLSearchParams(window.location.search).has(
      INSTANCE_COLOR_DISABLE_PARAM,
    );
  /** RJ45 网线头共享实例池开关（逐口 alpha 走实例属性）。 */
  private lanPoolEnabled =
    typeof window === "undefined" ||
    !new URLSearchParams(window.location.search).has(LAN_POOL_DISABLE_PARAM);
  /** RJ45 插座（框/腔/金手指）共享几何池开关。 */
  private socketPoolEnabled =
    typeof window !== "undefined" &&
    new URLSearchParams(window.location.search).has(SOCKET_POOL_ENABLE_PARAM);
  /** 机柜静态件按材质合并：关掉用于 A/B 对照。 */
  private staticMergeEnabled =
    typeof window === "undefined" ||
    !new URLSearchParams(window.location.search).has(STATIC_MERGE_DISABLE_PARAM);
  /** 透明拾取盒共享池：关掉用于 A/B 对照。 */
  private placeholderPoolEnabled =
    typeof window === "undefined" ||
    !new URLSearchParams(window.location.search).has(
      PLACEHOLDER_POOL_DISABLE_PARAM,
    );
  /** 灯闪烁：静止态 FPS 抖动诊断用，A/B 可关。 */
  private blinkEnabled =
    typeof window === "undefined" ||
    !new URLSearchParams(window.location.search).has(BLINK_DISABLE_PARAM);
  /** 旧的自适应降档默认关闭；`?gtaoAdaptive=1` 恢复用于 A/B。 */
  private gtaoAdaptiveEnabled =
    typeof window !== "undefined" &&
    new URLSearchParams(window.location.search).has(GTAO_ADAPTIVE_PARAM);
  /** 仅用于性能验证：按需渲染后空闲期不应继续累积帧。 */
  private renderCount = 0;
  /** 全量 setRacks 次数：验证 2D 改色不触发 3D 重建。 */
  private setRacksCount = 0;
  /** 管线预热次数/耗时：诊断机柜增删、复制后是否被重复 compileAsync 卡住。 */
  private warmCount = 0;
  private warmLastMs = 0;
  private warmTotalMs = 0;
  private warmSkipped = 0;
  /** WebGPU 管线按 shader + vertex layout 缓存，同一渲染器只需预热一次。 */
  private warmDone = false;
  /** HUD 性能采样窗口（1s）：rAF 帧率 + 实际重绘帧率 + 上一帧 draw calls */
  private perfWindowStart = 0;
  private perfFrames = 0;
  private perfRenders = 0;
  private perfFps = 0;
  private perfRedrawFps = 0;
  /** 单帧渲染耗时（ms）：区分「rAF 被阻塞」与「按需渲染次数变多」。 */
  private perfLastRenderMs = 0;
  private perfAvgRenderMs = 0;
  private perfMaxRenderMs = 0;
  private perfRenderMsSum = 0;
  /** 上一帧真实 draw calls / pass 次数 / 三角形数（供性能诊断） */
  private lastMainCalls = 0;
  private lastPassCalls = 0;
  private lastMainTriangles = 0;
  /** 上一帧 draw calls 按后处理阶段拆分（诊断用，不改变渲染流程） */
  private stageCalls = {
    scene: 0,
    gtao: 0,
    outline: 0,
    composite: 0,
    total: 0,
  };
  /** 本帧实际采用的 DPR 上限（URL A/B 可覆盖） */
  private dprCap = readDprCap();
  private markDirty = (): void => {
    this.renderDirty = true;
  };

  /**
   * 相机拖动 / 滚轮 / 插拔动画期间的可选 GTAO 降档。
   * 第 27 轮默认常驻高质量；只有 `?gtaoAdaptive=1` 才进入交互低档。
   */
  private markInteractive = (): void => {
    if (!this.gtaoAdaptiveEnabled) return;
    this.interactiveUntil = performance.now() + GTAO_IDLE_RESTORE_MS;
    this.applyGtaoQuality("interactive");
  };

  /** OrbitControls change 同时标脏 + 进入交互质量档。 */
  private handleControlsChange = (): void => {
    this.markDirty();
    this.markInteractive();
  };

  /** 场景尺寸（米），用于自适应相机 */
  private sceneWidth = 1;
  private sceneHeight = 1;

  /** 画布 CSS 尺寸，用于把三维坐标投影成弹窗的屏幕坐标 */
  private viewWidth = 1;
  private viewHeight = 1;
  private viewAspect = 1;

  /** 当前渲染模式 */
  private renderMode: RenderMode = "solid";
  /** 当前场景主题（黑 / 白） */
  private sceneTheme: SceneTheme = "dark";
  /** 当前相机投影方式 */
  private cameraMode: CameraMode = "ortho";
  /** 当前视角预设 */
  private viewPreset: ViewPreset = "iso";
  /** 正交相机取景半高（米）；透视相机下同步记录等效值，便于两相机互切 */
  private orthoHalfHeight = 1;

  /** 环境光照对象（主题切换时改颜色与强度） */
  private ambientLight: THREE.AmbientLight | null = null;
  private hemiLight: THREE.HemisphereLight | null = null;
  private keyLight: THREE.DirectionalLight | null = null;
  private fillLight: THREE.DirectionalLight | null = null;
  private grid: THREE.GridHelper | null = null;
  private floor: THREE.Mesh | null = null;

  /** 最近一次下发的设备状态（主题切换后要重新上色） */
  private lastStatuses: Record<string, DeviceStatus> = {};

  /** 是否处于摆放模式（左键操作场景元素，否则操作相机/选中） */
  private placementMode = false;
  /** 当前选中的场景元素 */
  private selectedPropId: string | null = null;
  /** 当前选中的设备 */
  private selectedDeviceId: string | null = null;

  /** 设备 id → 机身 Mesh（选中描边需要） */
  private deviceMeshes = new Map<string, THREE.Object3D>();
  /**
   * 设备可见几何的真实父组。deviceMeshes 可能被共享批的轮廓代理覆盖，
   * 横轨快速路径必须同时平移真实父组，否则共享实例留在旧位置。
   */
  private deviceModelGroups = new Map<string, THREE.Object3D>();
  /** 设备 id → 弹窗锚点（设备顶部前缘） */
  private deviceAnchors = new Map<string, THREE.Object3D>();
  /** 场景元素 id → 浮动条锚点（元素顶部） */
  private propAnchors = new Map<string, THREE.Object3D>();
  /** 场景元素 id → 该元素的全部材质（改色需要） */
  private propMaterials = new Map<string, THREE.MeshStandardMaterial[]>();
  /** 机柜 id → 机柜弹窗锚点（柜顶中心） */
  private rackAnchors = new Map<string, THREE.Object3D>();

  /** 当前选中的机柜（与 2D 活动机柜是两件事：这里管轮廓 + 他柜半透明） */
  private selectedRackId: string | null = null;
  /** 2D 画布的活动机柜（只影响 U 位刻度线高亮），主题切换后需要复原高亮 */
  private activeRackId: string | null = null;

  /** 门的开合状态（跨场景重建保留）：rackId → 前/后门是否打开 */
  private doorState = new Map<string, { front: boolean; rear: boolean }>();
  /** 设备 id → { 机柜 id, 安装面 }，选中设备时据此自动开对应面的门 */
  private deviceFaces = new Map<
    string,
    { rackId: string; face: "front" | "rear" }
  >();
  /** 设备 id → 每个灯位的当前状态（面板文字标注据此统计各颜色灯数） */
  private boardLightStates = new Map<string, LightState[]>();

  // ---- WebGPU / TSL 后处理管线 ----
  /** 节点后处理入口：主通道 → GTAO → 选中轮廓 → 输出色彩变换 */
  private postProcessing!: PostProcessing;
  private scenePass!: ReturnType<typeof pass>;
  private gtaoNode!: GTAONode;
  private outlineNode!: OutlineNode;
  /** OutlineNode 通过 selectedObjects 决定给谁描边（替代旧 MASK_LAYER 遮罩通道） */
  private outlineSelectedObjects: THREE.Object3D[] = [];
  /** 轮廓颜色 uniform：跟随主题；隐藏段用同色低亮 */
  private outlineVisibleColour!: ReturnType<typeof uniform>;
  private outlineHiddenColour!: ReturnType<typeof uniform>;
  /** 当前是否有选中对象可描边 */
  private maskActive = false;
  private gtaoEnabled = true;
  /** 第 25 轮性能：静止高质量，交互中低质量；idle 后自动恢复。 */
  private gtaoQuality: GtaoQuality = "high";
  private interactiveUntil = 0;

  /** 取景动画 */
  private tween: FramingTween | null = null;

  /** 点击选中回调（传出机柜 id） */
  onSelectRack: ((rackId: string | null) => void) | null = null;

  /** 点击设备回调（传出 { rackId, deviceId }；点空白处传 null） */
  onSelectDevice:
    | ((payload: { rackId: string; deviceId: string } | null) => void)
    | null = null;

  /** 点击场景元素回调 */
  onSelectProp: ((propId: string | null) => void) | null = null;

  /** 在指定地面坐标新建元素（摆放模式下点击地面时触发） */
  onPlaceProp: ((x: number, z: number) => void) | null = null;

  /** 元素被拖动到新位置（拖拽过程中持续触发，用于实时同步） */
  onPropMoved: ((propId: string, x: number, z: number) => void) | null = null;

  /** 元素拖动结束（用于落库持久化） */
  onPropMoveEnd: ((propId: string, x: number, z: number) => void) | null = null;

  /** 每帧回调（用于让二维弹窗跟随三维锚点移动） */
  onFrame: (() => void) | null = null;

  /** 双击 3D 空白：由上层决定要不要同步复位 2D 选中态。 */
  onDoubleClickBlank: (() => void) | null = null;

  /** WebGPU 初始化失败：异步错误不能从构造函数抛出，交给上层显示。 */
  onInitError: ((message: string) => void) | null = null;

  constructor(private canvas: HTMLCanvasElement) {
    // three 自带 WebGPU 不可用时回退 WebGL2 后端；?forceWebGL=1 供 A/B 对照。
    const forceWebGL =
      typeof window !== "undefined" &&
      new URLSearchParams(window.location.search).has("forceWebGL");
    this.renderer = new WebGPURenderer({
      canvas,
      antialias: true,
      alpha: false,
      forceWebGL,
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, this.dprCap));
    // Renderer 自带动画循环才会自动 reset；这里用手动 rAF + PostProcessing，
    // 不手动 reset 时 renderer.info.render.calls 会逐帧累加，HUD 显示会越来越大。
    this.renderer.info.autoReset = false;
    // 地面阴影：开启阴影贴图。低分辨率 + 软阴影（PCFSoft）换取性能，
    // 阴影只投到独立的 ShadowMaterial 接影板，不渲染到地面本身。
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    // 与 THEMES.dark.background 保持一致（applyTheme 会按主题再刷一次）
    this.renderer.setClearColor(0x191a21, 1);

    // 关键：three.js 的 `raycaster.params.Line.threshold` 默认是 **1（世界单位）**，
    // 也就是 1 米。本场景整体只有 ~1 米见方，于是机柜的 U 位刻度线与线框叠加层
    // 会「全屏处处命中」，多机柜拾取永远锁定到第一个机柜（后排机柜点不中）。
    // 收紧到 4mm，让线框只在其真实位置附近才可能被命中。
    this.raycaster.params.Line = { threshold: 0.004 };
    this.raycaster.params.Points = { threshold: 0.01 };

    this.scene = new THREE.Scene();
    // 刻意**不使用雾**：本场景整体只有 ~1 米见方，任何有意义的 fog near/far 都会
    // 把机柜"洗"成背景色，导致模型发灰、暗部更暗（用户明确要求去掉雾效果）。
    // 需要纵深层次时靠地面网格 + 光照方向表达，而不是靠雾。

    this.perspectiveCamera = new THREE.PerspectiveCamera(
      PERSPECTIVE_FOV,
      1,
      // 第 66 轮：near 从 0.01 抬到 0.05，深度缓冲精度提高 5 倍。
      // 透视相机最近只能推到 PERSPECTIVE_MIN_DISTANCE_M = 0.2m，0.05 不会被裁到，
      // 却能让贴面零件（柜门百叶 / 面板丝印 / 标签）在远景下不再互相打架。
      0.05,
      200,
    );
    this.orthoCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.05, 60);
    this.simOrthoCamera = new THREE.PerspectiveCamera(
      ORTHO_SIM_FOV,
      1,
      0.05,
      200,
    );
    // 与 cameraMode / view store 默认值一致：面板首次打开就是低 FOV 正交模拟。
    // 旧实现 mode=ortho 但 camera=perspectiveCamera，首次 setCameraMode(view3D)
    // 会走错折算分支，必须切一次模式才恢复，这是首屏相机距离不生效的根因。
    this.camera = this.simOrthoCamera;

    // 注意：必须先注册自己的指针监听，再创建 OrbitControls。
    // 同一个元素上的同类监听按注册顺序触发，先注册才能在 OrbitControls 之前
    // 把 controls.enabled 关掉（拖动场景元素时不能让相机跟着转）。
    canvas.addEventListener("pointerdown", this.handlePointerDown);
    canvas.addEventListener("pointermove", this.handlePointerMove);
    canvas.addEventListener("pointerup", this.handlePointerUp);
    canvas.addEventListener("pointercancel", this.handlePointerUp);
    canvas.addEventListener("dblclick", this.handleDoubleClick);

    this.controls = this.createControls();

    this.scene.add(this.root);
    this.scene.add(this.propGroup);

    this.groundHint = this.buildGroundHint();
    this.scene.add(this.groundHint);

    this.buildEnvironment();
    this.buildPostPipeline();

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(canvas.parentElement ?? canvas);
    this.resize();
    // 用微任务启动：调用方（viewer）在构造返回后立刻挂 onWarmProgress 回调，
    // 若这里同步执行到第一个 await，初始化阶段的第一条进度就会丢在回调设置之前，
    // 加载环要等 0.9s 才亮起来。
    queueMicrotask(() => void this.initRenderer());
  }

  /** WebGPURenderer 初始化是异步的：就绪后才启动按需渲染循环。 */
  private async initRenderer(): Promise<void> {
    try {
      // 上下文创建本身要 0.3–0.9s（WebGPU 设备握手 / WebGL2 上下文 + 后处理 RT）。
      // 尽早把加载环亮起来，别让用户先看到一段纯空白的视窗。
      this.warmPending = true;
      this.emitWarmProgress("初始化渲染器", 0);
      await this.renderer.init();
      if (this.disposed) return;
      this.warmPending = false;
      this.rendererReady = true;
      this.resize();
      this.markDirty();
      // WebGPU 首次画到某类材质 / 几何时会编译渲染管线，实测首次选中设备
      // 近景要 600–900ms。先在不显示给用户的阶段把柜内细节编译掉。
      void this.warmPipelines();
      this.animate();
    } catch (error) {
      // 初始化失败时把挂起标记复位，否则 warmPipelines() 会一直被
      // "上一轮预热还在跑"挡住，加载环也停在 0% 不动。
      this.warmPending = false;
      const message = error instanceof Error ? error.message : String(error);
      this.onInitError?.(message);
    }
  }

  /**
   * 首屏预编译（第 33 轮：分批 + 可增量）。
   *
   * 旧实现一次性 `compileAsync(整个 scene)`：HD 74U / 80 设备实测单批 1.6–2.0s，
   * 期间 `renderPaused = true`，主线程被一条超长任务占满 —— 进度环根本动不了，
   * 用户只看到视窗冻结。
   *
   * 现在拆成两类批次：
   *   1. 外壳批：柜体 / 门板 / 侧盖板（决定"画面能不能看"）；
   *   2. 细节批：每台柜的 `lodContent` 单独一批（柜内 80 个设备的结构件）。
   *
   * 每批之间 `await` 一次宏任务，把主线程让出去：进度环能刷新、关闭按钮能响应。
   * 已编译过的柜记进 `warmedRackIds`，后续复制 / 新增机柜只补新柜那一批，
   * 不再整场重来。
   *
   * 对外通过 `onWarmProgress` 上报进度，供加载环显示。
   */
  private async warmPipelines(): Promise<void> {
    if (this.disposed || !this.rendererReady) return;
    if (new URLSearchParams(location.search).has("noWarm")) return;
    if (this.warmPending) {
      // 连续两次全量重建时只保留最新的一次预热，避免编译任务叠在一起。
      this.warmQueued = true;
      this.warmSkipped += 1;
      return;
    }

    // 待编译的柜：skeleton 之后，只补没预热过的柜。
    const pendingRacks = this.racks.filter(
      (runtime) => !this.warmedRackIds.has(runtime.id),
    );
    const needSkeleton = !this.warmSkeletonReady;
    // 第 67 轮：合成机柜（板卡坞 / 板卡 / 导轨架 / 导轨器件）也算一批。
    const needPrewarm = this.prewarmRack !== null && !this.prewarmDone;
    if (!needSkeleton && pendingRacks.length === 0 && !needPrewarm) {
      this.warmSkipped += 1;
      return;
    }

    const startedAt = performance.now();
    this.warmCount += 1;
    this.warmPending = true;
    this.renderPaused = true;
    this.renderPausedSince = performance.now();
    this.warmTotalBatches =
      (needSkeleton ? 1 : 0) + pendingRacks.length + (needPrewarm ? 1 : 0);
    this.warmDoneBatches = 0;
    this.emitWarmProgress("准备渲染管线", 0);

    const roots = this.racks.map((runtime) => runtime.lodContent);
    const saved = roots.map((root) => root?.visible ?? false);
    // 外壳批要保持柜内隐藏，否则"外壳批"其实又变回全场景。
    for (const root of roots) if (root) root.visible = false;

    // compileAsync 会按当前 renderer 的 renderTarget / MRT 构建材质管线。
    // 主通道是颜色 + 法线双附件 MRT；若在默认单附件状态下预热，WebGPU 会缓存
    // 只有 fragment output 0 的管线，之后在 MRT 通道里校验失败（targets[1] 没有
    // 对应输出），整个命令缓冲被丢弃，表现为首屏视窗空白。
    // 因此预热必须挂在 scenePass 自己的 RT / MRT 上，结束后恢复原状态。
    const renderer = this.renderer as unknown as {
      getRenderTarget: () => THREE.WebGLRenderTarget | null;
      getMRT: () => unknown;
      setRenderTarget: (target: THREE.WebGLRenderTarget | null) => void;
      setMRT: (mrt: unknown) => void;
    };
    const scenePass = this.scenePass as unknown as {
      renderTarget: THREE.WebGLRenderTarget;
      _mrt?: unknown;
    };
    const previousTarget = renderer.getRenderTarget();
    const previousMrt = renderer.getMRT();
    const hasPassContext = Boolean(scenePass.renderTarget && scenePass._mrt);
    if (hasPassContext) {
      renderer.setRenderTarget(scenePass.renderTarget);
      renderer.setMRT(scenePass._mrt);
    }

    const compileOne = async (target: THREE.Object3D): Promise<void> => {
      try {
        // 第 40 轮：加硬超时。`compileAsync` 在设备丢失 / 驱动卡住时可能
        // 永不 resolve，而 `renderPaused` 依赖这里返回才解除 —— 那就是
        // 「数据对、画面死」的直接成因。超时后放弃该批，让渲染继续。
        await Promise.race([
          this.renderer.compileAsync(target, this.camera),
          new Promise<void>((_resolve, rejectTimer) => {
            setTimeout(
              () => rejectTimer(new Error("compile-timeout")),
              WARM_BATCH_TIMEOUT_MS,
            );
          }),
        ]);
      } catch {
        // 单批失败 / 超时都不阻断整体：回退到首次渲染时即时编译。
        this.warmTimeouts += 1;
      }
      this.warmDoneBatches += 1;
      this.emitWarmProgress("编译渲染管线", this.warmProgressRatio());
      // 让出一帧：进度环 / 关闭按钮才有机会响应。
      await new Promise<void>((resolve) => {
        requestAnimationFrame(() => setTimeout(resolve, 0));
      });
    };

    try {
      if (needSkeleton) {
        await compileOne(this.root);
        if (this.disposed) return;
        this.warmSkeletonReady = true;
      }
      let index = 0;
      for (const runtime of pendingRacks) {
        if (this.disposed) return;
        index += 1;
        if (runtime.lodContent) runtime.lodContent.visible = true;
        this.emitWarmProgress(
          `准备柜内细节 ${index}/${pendingRacks.length}`,
          this.warmProgressRatio(),
        );
        await compileOne(runtime.lodContent);
        if (runtime.lodContent) runtime.lodContent.visible = false;
        this.warmedRackIds.add(runtime.id);
      }
      if (needPrewarm && this.prewarmRack) {
        const rack = this.prewarmRack;
        this.emitWarmProgress("预编译设备库", this.warmProgressRatio());
        // 建一台**隐藏的临时 runtime**。它不进 `this.racks`，因此不参与任何
        // 增量快速路径、不进 LOD、不被 clearRacks() 回收。
        const runtime = this.buildRack(rack, true);
        this.root.add(runtime.group);
        this.updateSharedDetailInstances(runtime);
        this.updatePooledLights(runtime);
        this.updateLanPoolInstances(runtime);
        this.updateSocketPoolInstances(runtime);
        this.updatePlaceholderPoolInstances(runtime);
        this.updateShellInstances(runtime);
        await compileOne(runtime.group);
        // ⚠️ 只藏起来，**不能 dispose** —— 管线缓存按 usedTimes 引用计数，
        // 归零会被 _releasePipeline() 销毁，预热就白做了。
        runtime.group.visible = false;
        this.prewarmRuntime = runtime;
        this.prewarmDone = true;
      }
    } finally {
      if (hasPassContext) {
        renderer.setRenderTarget(previousTarget);
        renderer.setMRT(previousMrt);
      }
      roots.forEach((root, index) => {
        if (root) root.visible = saved[index] ?? false;
      });
      this.updateRackLod();
      this.renderPaused = false;
      this.renderPausedSince = 0;
      this.warmPending = false;
      this.warmDone = true;
      this.warmLastMs = +(performance.now() - startedAt).toFixed(1);
      this.warmTotalMs = +(this.warmTotalMs + this.warmLastMs).toFixed(1);
      this.emitWarmProgress("首帧就绪", 1);
      this.markDirty();
      if (this.warmQueued) {
        this.warmQueued = false;
        this.warmSkipped += 1;
        // 第 40 轮：预热期间又来了新柜时，旧实现只是丢掉标记 ——
        // 那些柜就永远没有预热过，用户首次打开时现场编译（数百 ms 的卡顿）。
        // 这里补排一轮；warmPipelines 开头会检查是否真有未预热的柜，
        // 没有就直接 return，不会空转。
        queueMicrotask(() => void this.warmPipelines());
      }
    }
  }

  /**
   * 第 67 轮：设置首屏预编译用的合成机柜。
   * 传 `null` 关闭。设置后如果预热已经跑完会立刻补跑一批。
   */
  setPrewarmRack(rack: RackSceneRack | null): void {
    if (this.disposed) return;
    // `?noPrewarm=1`：对照组开关，用来量"不做首屏预编译"时的首屏与首次放置耗时。
    if (new URLSearchParams(location.search).has("noPrewarm")) return;
    this.prewarmRack = rack;
    this.prewarmDone = false;
    if (this.rendererReady) void this.warmPipelines();
  }

  private warmProgressRatio(): number {
    if (this.warmTotalBatches <= 0) return 1;
    return Math.min(1, this.warmDoneBatches / this.warmTotalBatches);
  }

  /** 记录一次 2D→3D 同步：走了哪条路径、花了多久。 */
  private recordOp(path: string, startedAt: number, rackCount: number): void {
    this.recentOps.push({
      path,
      ms: +(performance.now() - startedAt).toFixed(1),
      racks: rackCount,
      at: Date.now(),
    });
    if (this.recentOps.length > 12) this.recentOps.shift();
  }

  /**
   * 健康快照：线上反馈时让用户直接跑 `__rack3d.health()` 就能定位。
   * 重点看 `frozenForMs`（画面冻了多久）与 `recentOps` 里最后一条的 path/ms。
   */
  health(): Record<string, unknown> {
    const frozenForMs = this.renderPaused
      ? Math.round(performance.now() - this.renderPausedSince)
      : 0;
    return {
      frozen: this.renderPaused,
      frozenForMs,
      freezeRecoveries: this.freezeRecoveries,
      lastFreezeAt: this.lastFreezeAt,
      warmTimeouts: this.warmTimeouts,
      poolCountClamps: this.poolCountClamps,
      poolColorGrows: this.poolColorGrows,
      instancedMeshes: this.instancedMeshes.size,
      instancedUuidCollisions: instancedUuidCollisionCount(),
      releaseGuardHits: this.releaseGuardHits,
      pendingGpuReleases: this.pendingGpuReleases.length,
      warmPending: this.warmPending,
      warmQueued: this.warmQueued,
      warmCount: this.warmCount,
      warmLastMs: this.warmLastMs,
      lastError: this.lastError,
      renderCount: this.renderCount,
      setRacksCount: this.setRacksCount,
      recentOps: [...this.recentOps],
      rejectStats: Object.fromEntries(this.rejectStats),
      pathStats: Object.fromEntries(this.pathStats),
    };
  }

  private emitWarmProgress(phase: string, ratio: number): void {
    if (this.disposed) return;
    this.onWarmProgress?.({
      phase,
      percent: Math.round(Math.max(0, Math.min(1, ratio)) * 100),
      done: !this.warmPending && ratio >= 1,
    });
  }

  // ------------------------------------------------------------ Selection Outline
  /**
   * 构建「深度 / ID 遮罩 + 合并通道」的选中轮廓管线。
   *
   * 三段式：
   *   1. 主通道：整个场景渲染进 `sceneRT`（颜色 + 深度纹理）；
   *   2. 遮罩通道：只把**选中对象**渲染进 `maskRT`（纯色 + 独立深度纹理）；
   *   3. 合并通道：全屏四边形同时采样两张颜色与两张深度，
   *      对遮罩做邻域膨胀得到轮廓环，并用深度比较判断该处是否被其它几何体遮挡。
   *
   * 这样做的好处正是需求里说的两点：轮廓**屏幕空间等宽**（不受物体远近影响），
   * 且因为参与深度比较，会被前方几何体**正确遮挡**。
   */
  private buildPostPipeline(): void {
    // 主通道：颜色 + 法线 MRT + 深度。GTAONode 直接从 PassNode 取纹理，
    // 不再需要 WebGL 专用的 GTAOPass / WebGLRenderTarget / GLSL 合成着色器。
    this.scenePass = pass(this.scene, this.camera);
    this.scenePass.setMRT(
      mrt({
        output,
        normal: normalView,
      }),
    );

    const sceneColour = this.scenePass.getTextureNode("output");
    const sceneDepth = this.scenePass.getTextureNode("depth");
    const sceneNormal = this.scenePass.getTextureNode("normal");

    this.gtaoNode = new GTAONode(sceneDepth, sceneNormal, this.camera);
    // 第 27 轮：默认常驻高质量。半径略放大、采样 24→32、远距离样本权重提高，
    // 让设备与层板之间的接触阴影稳定可见；按需渲染 + DPR 1.25 仍能缓存静止帧。
    this.gtaoNode.resolutionScale = GTAO_HIGH_RESOLUTION_SCALE;
    this.gtaoNode.radius.value = 0.12;
    this.gtaoNode.distanceExponent.value = 1.4;
    this.gtaoNode.thickness.value = 0.75;
    this.gtaoNode.scale.value = 1;
    this.gtaoNode.samples.value = GTAO_HIGH_SAMPLES;
    this.gtaoNode.distanceFallOff.value = 0.5;

    this.outlineNode = new OutlineNode(this.scene, this.camera, {
      selectedObjects: this.outlineSelectedObjects,
      edgeThickness: float(OUTLINE_THICKNESS),
      // 用户明确要求边缘不要模糊：关掉 glow，且不再半分辨率检测 / 模糊。
      edgeGlow: float(0),
      downSampleRatio: 1,
    });

    const selectedColour = new THREE.Color(SELECT_COLOUR);
    this.outlineVisibleColour = uniform(selectedColour.clone());
    this.outlineHiddenColour = uniform(
      selectedColour
        .clone()
        .multiplyScalar(OUTLINE_OCCLUDED_ALPHA / OUTLINE_ALPHA),
    );
    // @types/three 对 TSL uniform(Color) 推断过宽，这里用 any 绕过类型层；运行时节点类型为 vec3。
    const outlineColour = (this.outlineNode as any).visibleEdge
      .mul(this.outlineVisibleColour as any)
      .add((this.outlineNode as any).hiddenEdge.mul(this.outlineHiddenColour as any))
      .mul(OUTLINE_ALPHA);

    this.postProcessing = new PostProcessing(this.renderer);
    this.postProcessing.outputNode = sceneColour
      .mul(this.gtaoNode.getTextureNode())
      .add(outlineColour);
    this.installStageProfiling();
    this.installSharedOutlineDepth(sceneDepth);
  }

  /**
   * 轮廓通道两件事：
   * 1. 深度共享：复用主通道 PassNode 的深度纹理，跳过 OutlineNode 的全场景深度预通道；
   * 2. 图层路由：OutlineNode 只按 selectedObjects 渲染，静态实例化产生的轮廓代理放在
   *    MASK_LAYER（主通道不可见），遮罩通道必须把相机临时切到该层，否则细小的导轨器件
   *    / 空开选中时没有任何网格被画进遮罩，表现为「有选中但看不到轮廓」。
   */
  private installSharedOutlineDepth(sceneDepth: unknown): void {
    const outline = this.outlineNode as unknown as {
      _depthTextureUniform?: { value: unknown };
      updateBefore?: (frame: unknown) => void;
    };
    const sharedTexture = (sceneDepth as { value?: unknown } | null)?.value;
    const sharedActive = Boolean(
      this.sharedDepthEnabled && outline._depthTextureUniform && sharedTexture,
    );
    if (sharedTexture && outline._depthTextureUniform) {
      outline._depthTextureUniform.value = sharedTexture;
    }

    let sceneRenderIndex = 0;
    const originalRender = this.renderer.render.bind(this.renderer);
    (this.renderer as unknown as { render: (...args: unknown[]) => unknown }).render =
      (...args: unknown[]): unknown => {
        if (args[0] === this.scene) {
          sceneRenderIndex += 1;
          // 第 1 次是 OutlineNode 的深度预通道；共享深度时直接跳过。
          if (sharedActive && sceneRenderIndex === 1) return undefined;
          // 第 2 次是「只画选中对象」的遮罩通道：必须让 MASK_LAYER 可见。
          // 未共享深度时第 1 次仍要画非选中对象到深度，保持默认层。
          const camera = this.camera as THREE.Camera;
          camera.layers.set(sceneRenderIndex === 2 ? MASK_LAYER : 0);
        }
        return Reflect.apply(originalRender, this.renderer, args);
      };

    const originalUpdateBefore = outline.updateBefore;
    if (!originalUpdateBefore) return;
    outline.updateBefore = (frame: unknown): void => {
      sceneRenderIndex = 0;
      const camera = this.camera as THREE.Camera;
      const savedLayers = camera.layers.mask;
      try {
        originalUpdateBefore.call(outline, frame);
      } finally {
        camera.layers.mask = savedLayers;
      }
    };
  }

  /**
   * 轻量阶段统计：包住 PassNode / GTAONode / OutlineNode 的 updateBefore，
   * 用 renderer.info.drawCalls 的增量判断每个阶段占了多少 draw call。
   * 只用于 debugProbe，不参与任何业务逻辑。
   */
  private installStageProfiling(): void {
    type StageNode = { updateBefore?: (frame: unknown) => void };
    const wrap = (
      node: unknown,
      key: "scene" | "gtao" | "outline",
    ): void => {
      const target = node as StageNode | null;
      if (!target || typeof target.updateBefore !== "function") return;
      const original = target.updateBefore;
      target.updateBefore = (frame: unknown): void => {
        const before = this.renderer.info.render.drawCalls;
        original.call(target, frame);
        this.stageCalls[key] += this.renderer.info.render.drawCalls - before;
      };
    };
    wrap(this.scenePass, "scene");
    wrap(this.gtaoNode, "gtao");
    wrap(this.outlineNode, "outline");
  }

  /** 切换正交/透视后，PassNode / GTAONode / OutlineNode 都必须改挂新相机。 */
  private syncPostProcessingCamera(): void {
    if (!this.scenePass || !this.gtaoNode || !this.outlineNode) return;
    (this.scenePass as unknown as { camera: THREE.Camera }).camera = this.camera;
    (this.outlineNode as unknown as { camera: THREE.Camera }).camera =
      this.camera;
    const ao = this.gtaoNode as unknown as {
      _cameraNear: { object: THREE.Camera };
      _cameraFar: { object: THREE.Camera };
      _cameraProjectionMatrix: { value: THREE.Matrix4 };
      _cameraProjectionMatrixInverse: { value: THREE.Matrix4 };
    };
    ao._cameraNear.object = this.camera;
    ao._cameraFar.object = this.camera;
    ao._cameraProjectionMatrix.value = this.camera.projectionMatrix;
    ao._cameraProjectionMatrixInverse.value =
      this.camera.projectionMatrixInverse;
  }

  /** TSL PassNode / GTAONode / OutlineNode 每帧按 drawingBufferSize 自动 setSize。 */
  private resizeRenderTargets(): void {
    // 无需手动 resize；保留调用点，避免遗漏画布尺寸变化时的标脏。
  }

  /**
   * 单个实例化网格的越界守卫。
   * 保证 `mesh.count` 不超过**任何一条**实例属性的容量
   * （instanceMatrix / instanceColor / 几何上的实例属性如 batchAlpha）。
   */
  private normalizeInstancedMesh(mesh: THREE.InstancedMesh): void {
    const capacity = mesh.instanceMatrix?.count ?? 0;
    if (capacity <= 0) {
      if (mesh.count !== 0) {
        mesh.count = 0;
        this.poolCountClamps += 1;
      }
      return;
    }
    // instanceColor 比矩阵短时**扩容**而不是截断：截断会让后面的实例永远画不出来
    // （用户看到的是"板卡坞模型丢失"）。
    const colour = mesh.instanceColor;
    if (colour && colour.count < capacity) {
      const grown = new Float32Array(capacity * 3).fill(1);
      const src = colour.array as Float32Array;
      grown.set(src.subarray(0, Math.min(src.length, capacity * 3)));
      const next = new THREE.InstancedBufferAttribute(grown, 3);
      next.setUsage(THREE.DynamicDrawUsage);
      mesh.instanceColor = next;
      this.poolColorGrows += 1;
    }
    let limit = capacity;
    if (mesh.instanceColor) limit = Math.min(limit, mesh.instanceColor.count);
    const geometry = mesh.geometry;
    if (geometry) {
      for (const name of Object.keys(geometry.attributes)) {
        const attr = geometry.attributes[
          name
        ] as THREE.InstancedBufferAttribute;
        if (attr?.isInstancedBufferAttribute === true) {
          limit = Math.min(limit, attr.count);
        }
      }
    }
    if (mesh.count > limit) {
      mesh.count = Math.max(0, limit);
      this.poolCountClamps += 1;
    }
  }

  /** 每帧出图前调用：任何一条提交都不允许实例越界。 */
  private guardInstancedMeshes(): void {
    for (const mesh of this.instancedMeshes) {
      this.normalizeInstancedMesh(mesh);
    }
  }

  /**
   * 释放延期的旧 GPU 对象。必须等新场景至少渲染一帧，且过了冷却时间，
   * 否则 WebGPU 节点缓存仍指向旧纹理。viewer dispose() 时强制全量释放。
   */
  private flushGpuReleases(force = false): void {
    if (this.pendingGpuReleases.length === 0) return;
    const now = performance.now();
    const pending: typeof this.pendingGpuReleases = [];
    for (const entry of this.pendingGpuReleases) {
      const cooled =
        this.renderCount > entry.queuedAtRender + 1 &&
        now - entry.queuedAt >= RackSceneController.GPU_RELEASE_COOLDOWN_MS;
      if (force || cooled) {
        // 第 51 轮：入队到真正释放之间，场景可能又有人接手了这些资源
        // （模板克隆共享几何是最典型的例子），所以释放前再守卫一次。
        const safe = this.pruneReleasable(entry);
        const guarded =
          entry.geometries.size -
          safe.geometries.size +
          (entry.materials.size - safe.materials.size) +
          (entry.textures.size - safe.textures.size);
        if (guarded > 0) this.releaseGuardHits += guarded;
        // 几何体与材质可在冷却后回收；纹理仍可能被 WebGPU 节点缓存按稳定
        // uuid 复用，提前 dispose 会让 Textures.get 抛 WeakMap 异常，因此只
        // 在 viewer 销毁时随 clearRacks(releaseGpu=true) 一起释放。
        disposeGpuResources(
          safe.geometries,
          safe.materials,
          force ? safe.textures : new Set(),
        );
      } else {
        pending.push(entry);
      }
    }
    this.pendingGpuReleases = pending;
  }

  /** 一帧的完整渲染：TSL Pass（主通道+MRT）→ GTAO → 选中轮廓 → 输出 */
  private renderFrame(): void {
    const renderStart = performance.now();
    this.renderCount += 1;
    this.perfRenders += 1;
    // 相机缩放 / 移动后才决定这一帧要画哪些柜内细节；只切 contentRoot，
    // 不影响插拔动画与透明占位盒自身的 visible。
    // 第 38 轮：只在相机位姿 / 缩放真的变化、或场景本身被标记为脏时才重算，
    // 避免静止画面每帧遍历所有机柜算屏幕占比。
    this.syncRackLodIfNeeded();
    if (!this.rendererReady || this.renderPaused) return;
    // WebGPURenderer 的手动 rAF 不会自动 reset；每帧先清零，
    // 否则 HUD / debugProbe 读到的 draw calls 会持续累加。
    this.renderer.info.reset();
    this.stageCalls.scene = 0;
    this.stageCalls.gtao = 0;
    this.stageCalls.outline = 0;
    this.stageCalls.composite = 0;
    // 第 51 轮：出图前统一守卫实例越界（stride 12 的 instanceColor 是重灾区）。
    this.guardInstancedMeshes();
    this.postProcessing.render();
    // WebGPUInfo.render.calls 是进程累计值；drawCalls / frameCalls 才是本帧数据。
    this.lastMainCalls = this.renderer.info.render.drawCalls;
    this.lastPassCalls = this.renderer.info.render.frameCalls;
    this.lastMainTriangles = this.renderer.info.render.triangles;
    this.stageCalls.total = this.lastMainCalls;
    this.stageCalls.composite = Math.max(
      0,
      this.stageCalls.total -
        this.stageCalls.scene -
        this.stageCalls.gtao -
        this.stageCalls.outline,
    );
    this.flushGpuReleases();
    const renderMs = performance.now() - renderStart;
    this.perfLastRenderMs = renderMs;
    this.perfRenderMsSum += renderMs;
    this.perfMaxRenderMs = Math.max(this.perfMaxRenderMs, renderMs);
  }

  /** 用当前相机新建一套轨道控制器（相机切换时必须重建） */
  private createControls(): OrbitControls {
    const controls = new OrbitControls(this.camera, this.canvas);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.minDistance =
      this.cameraMode === "ortho"
        ? ORTHO_MIN_DISTANCE_M
        : PERSPECTIVE_MIN_DISTANCE_M;
    // 低 FOV 模拟正交时等效距离可达数十米，必须放宽上限，否则全景会被夹到 30m。
    controls.maxDistance = 200;
    controls.maxPolarAngle = Math.PI * 0.495;
    controls.target.set(0, 0.9, 0);
    // 轨道阻尼期间每帧都会触发 change；没有这个监听，按需渲染会把拖动/惯性吃掉。
    controls.addEventListener("change", this.handleControlsChange);
    controls.update();
    return controls;
  }

  // ------------------------------------------------------------ 环境
  /**
   * 光照按"棚拍"思路布置，目标是**模型通体明亮、暗部不糊**：
   *   1. 环境光抬底     —— 保证任何朝向的面都有基础亮度
   *   2. 半球光（主角） —— 天空色照顶面、地面色照底面/背光面，
   *                        专门用来"照亮暗部"（比纯方向光更柔、不留死黑）
   *   3. 主光给方向感   —— 高强度方向光，制造明暗对比与体积感
   *   4. 补光压死黑     —— 冷色补光从反侧铺过来，抵消主光的硬阴影
   * 关键：金属度会让漫反射变暗（无环境贴图时尤其明显），所以材质的金属度
   * 统一压到很低，亮度主要靠光照 + 低金属度拿到，而不是靠调高 emissive。
   * 场景**不使用雾**（雾会把远景洗成背景色，直接拉低整体亮度）。
   */
  private buildEnvironment(): void {
    this.ambientLight = new THREE.AmbientLight(0xffffff, 0.72);
    this.scene.add(this.ambientLight);

    // 半球光：sky 打亮朝上的面，ground 打亮朝下/背光的面（"照亮暗部"的主力）
    this.hemiLight = new THREE.HemisphereLight(0xe6edfa, 0x59626f, 2.8);
    this.scene.add(this.hemiLight);

    this.keyLight = new THREE.DirectionalLight(0xffffff, 2.2);
    this.keyLight.position.set(2.5, 4, 3);
    // 主光作为唯一阴影投射源：低分辨率贴图 + 较宽半径换性能，软边即可。
    this.keyLight.castShadow = true;
    this.keyLight.shadow.mapSize.set(1024, 1024);
    this.keyLight.shadow.camera.near = 0.5;
    this.keyLight.shadow.camera.far = 14;
    const sc = this.keyLight.shadow.camera as THREE.OrthographicCamera;
    sc.left = -2.5;
    sc.right = 2.5;
    sc.top = 2.5;
    sc.bottom = -2.5;
    sc.updateProjectionMatrix();
    this.keyLight.shadow.bias = -0.0006;
    this.keyLight.shadow.normalBias = 0.02;
    this.keyLight.shadow.radius = 5;
    this.scene.add(this.keyLight);

    this.fillLight = new THREE.DirectionalLight(0xa8c4ff, 1.45);
    this.fillLight.position.set(-3, 2, -2.5);
    this.scene.add(this.fillLight);

    // 地面底板：让机柜"落在台面上"，而不是浮在虚空里（参考图也是浅灰地面）。
    // 无光材质（MeshBasicMaterial）：不接受任何光照影响，颜色只由主题决定，
    // 切主题/切视角时地面亮度恒定，不会随打光变化而忽明忽暗。
    this.floor = new THREE.Mesh(
      new THREE.PlaneGeometry(60, 60),
      new THREE.MeshBasicMaterial({ color: 0x191a21 }),
    );
    this.floor.rotation.x = -Math.PI / 2;
    this.floor.position.y = -0.015;
    this.scene.add(this.floor);

    this.grid = new THREE.GridHelper(24, 48, 0x4a5364, 0x2f3644);
    // 第 62 轮（A3）· 第 63 轮修正：GridHelper 的几何只有 position/color，补**单位**法线
    // （零法线会让 GTAO 采样到 NaN → 网格线样式异常）。
    ensureNormalAttribute(this.grid.geometry);
    // 网格只是"地面在哪"的参考，必须半透明（具体数值由 THEMES.gridOpacity 给，
    // 见 applyTheme）。GridHelper 可能是单材质也可能是数组，两种都兼容。
    const gridMaterials = (
      Array.isArray(this.grid.material) ? this.grid.material : [this.grid.material]
    ) as THREE.LineBasicMaterial[];
    for (const m of gridMaterials) m.transparent = true;
    this.grid.position.y = -0.012;
    this.scene.add(this.grid);

    // 阴影接影板：独立半透明平面（ShadowMaterial），只承接机柜的平面投影，
    // 以"透明度通道"呈现阴影——不作用到地面 MeshBasicMaterial 上，
    // 因此地面始终无光、不会随打光产生颜色变化。
    // 位置略高于地面（-0.015）、略低于网格（-0.012），避免与地面/网格 z-fighting。
    const shadowCatcher = new THREE.Mesh(
      new THREE.PlaneGeometry(60, 60),
      new THREE.ShadowMaterial({ color: 0x000000, opacity: 0.42 }),
    );
    shadowCatcher.rotation.x = -Math.PI / 2;
    shadowCatcher.position.y = -0.0135;
    shadowCatcher.receiveShadow = true;
    shadowCatcher.material.depthWrite = false;
    // 接影板不可拾取：点地面应落到真正的地面/机柜，而不是被这块透明板拦截。
    shadowCatcher.raycast = () => {};
    this.scene.add(shadowCatcher);

    this.applyTheme();
  }

  /** 切换场景主题（黑 / 白）：只改颜色与光照，不重建几何 */
  setSceneTheme(theme: SceneTheme): void {
    this.sceneTheme = theme;
    this.applyTheme();
  }

  get theme(): SceneTheme {
    return this.sceneTheme;
  }

  /** 把当前主题调色板铺到背景 / 地面 / 光照 / 机柜与机身材质上 */
  private applyTheme(): void {
    const p = THEMES[this.sceneTheme];

    this.renderer.setClearColor(p.background, 1);
    // 场景不使用雾（见构造函数说明）：这里不再同步雾色，切主题只改清屏色。

    if (this.ambientLight) {
      this.ambientLight.color.setHex(p.ambient);
      this.ambientLight.intensity = p.ambientIntensity;
    }
    if (this.hemiLight) {
      this.hemiLight.color.setHex(p.hemiSky);
      this.hemiLight.groundColor.setHex(p.hemiGround);
      this.hemiLight.intensity = p.hemiIntensity;
    }
    if (this.keyLight) this.keyLight.intensity = p.keyIntensity;
    if (this.fillLight) {
      this.fillLight.color.setHex(p.fillColour);
      this.fillLight.intensity = p.fillIntensity;
    }

    if (this.floor) {
      (this.floor.material as THREE.MeshBasicMaterial).color.setHex(p.floor);
    }
    if (this.grid) {
      const materials = (
        Array.isArray(this.grid.material) ? this.grid.material : [this.grid.material]
      ) as THREE.LineBasicMaterial[];
      // GridHelper 材质顺序：0 = 主线，1 = 次线
      materials.forEach((m, i) => {
        m.color.setHex(i === 0 ? p.gridMajor : p.gridMinor);
        m.transparent = true;
        m.opacity = p.gridOpacity;
      });
    }

    for (const runtime of this.racks) {
      for (const m of runtime.frameMaterials) {
        m.color.setHex(p.frame);
        m.metalness = p.frameMetalness;
        m.roughness = p.frameRoughness;
      }
      for (const m of runtime.sideMaterials) {
        m.color.setHex(p.side);
        m.metalness = p.sideMetalness;
      }
      for (const m of runtime.wireMaterials) m.color.setHex(p.wire);
      for (const m of runtime.bezelMaterials) m.color.setHex(p.bezel);
      for (const m of runtime.ledMaterials) m.color.setHex(p.ledBase);
      // 机身：第 64 轮（阶段 B）起没有逐设备材质了，主题折算只走实例属性。
      this.retintShellInstances(runtime, p);
    }
    const hintMaterial = this.groundHint.material as THREE.MeshBasicMaterial;
    hintMaterial.color.setHex(p.wire);
    // U 位刻度线的"非高亮"色也随主题走；先统一改掉，再复原活动机柜高亮
    for (const runtime of this.racks) {
      runtime.group.traverse((object) => {
        const line = object as THREE.Line;
        if (
          line.isLine &&
          object.userData.rackTick === true &&
          line.material instanceof THREE.LineBasicMaterial
        ) {
          line.material.color.setHex(p.tick);
        }
      });
    }
    this.setActiveRack(this.activeRackId);

    this.applyRackOpacity();
    this.setDeviceStatuses(this.lastStatuses);
  }

  /** 摆放模式下淡显的地面：提示"这里可以点/可以放" */
  private buildGroundHint(): THREE.Mesh {
    const mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(24, 24),
      new THREE.MeshBasicMaterial({
        color: WIRE_COLOUR,
        transparent: true,
        opacity: 0.05,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
    );
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.y = 0.001;
    mesh.visible = false;
    return mesh;
  }

  // -------------------------------------------------- 常驻投影实体（ECS-lite）

  /** 2D 设备 → 投影实体键；LAN 口有独立实体，便于逐口 motion。 */
  private projectionKeysForRacks(racks: RackSceneRack[]): Set<string> {
    const keys = new Set<string>();
    for (const rack of racks) {
      for (const device of rack.devices) {
        keys.add(`${rack.id}:${device.id}`);
        for (const port of Object.keys(device.simLan ?? {})) {
          keys.add(`${rack.id}:${device.id}:lan:${port}`);
        }
      }
    }
    return keys;
  }

  /**
   * setRacks() 入口的生命周期对账：2D 删除的设备只退休投影，不清空 eid 表。
   * 撤销恢复时同一个 2D UUID 会回到原来的 eid，实例槽位不发生整体抖动。
   */
  private reconcileProjectionLifecycle(racks: RackSceneRack[]): void {
    const desired = this.projectionKeysForRacks(racks);
    let deactivated = 0;
    for (const view of this.ecs.listEntities()) {
      if (desired.has(view.key)) continue;
      if (this.ecs.deactivate(view.key)) deactivated += 1;
    }
    this.projectionReconcileCount += 1;
    this.projectionDeactivateCount += deactivated;
  }

  /**
   * 把本柜所有实例池槽位登记到 ECS 投影实体上。
   * 这里只建立映射，不改动任何 InstancedMesh；实际矩阵仍由原有 update* 函数推进。
   */
  private registerProjectionSlots(runtime: RackRuntime): void {
    const cleared = new Set<string>();
    const primary = new Set<string>();
    const register = (
      key: string,
      kind: EntityKindValue,
      batchKey: string,
      index: number,
    ): void => {
      const eid = this.ecs.getOrCreate(key, kind);
      if (!cleared.has(key)) {
        this.ecs.clearRenderSlots(eid);
        cleared.add(key);
      }
      this.ecs.addRenderSlot(eid, batchKey, index);
      if (!primary.has(key)) {
        this.ecs.registerRender(eid, batchKey, index);
        primary.add(key);
      }
    };

    for (const batch of runtime.sharedDetailBatches) {
      const batchKey = `${runtime.id}|shared-detail|${batch.mesh.uuid}`;
      for (const instance of batch.instances) {
        register(`${runtime.id}:${instance.deviceId}`, EntityKind.Static, batchKey, instance.index);
      }
    }
    if (runtime.labelAtlas) {
      const batchKey = `${runtime.id}|label-atlas|${runtime.labelAtlas.mesh.uuid}`;
      for (const instance of runtime.labelAtlas.instances) {
        register(`${runtime.id}:${instance.deviceId}`, EntityKind.Static, batchKey, instance.index);
      }
    }
    if (runtime.placeholderPool) {
      for (const instance of runtime.placeholderPool.instances) {
        register(
          `${runtime.id}:${instance.deviceId}`,
          EntityKind.Static,
          `${runtime.id}|placeholder|${instance.batch.uuid}`,
          instance.index,
        );
      }
    }
    for (const light of runtime.boardLights.values()) {
      if (light.kind !== "instance" || !light.deviceId) continue;
      register(
        `${runtime.id}:${light.deviceId}`,
        EntityKind.Static,
        `${runtime.id}|lights|${light.mesh.uuid}`,
        Number.isInteger(light.index) ? light.index : 0,
      );
    }
    for (const instance of runtime.socketPoolInstances) {
      register(
        `${runtime.id}:${instance.deviceId}`,
        EntityKind.Static,
        `${runtime.id}|sockets|${instance.mesh.uuid}`,
        instance.index,
      );
    }
    for (const [key, instances] of runtime.lanPoolInstances) {
      const separator = key.indexOf(":");
      if (separator < 0) continue;
      const deviceId = key.slice(0, separator);
      const port = key.slice(separator + 1);
      for (const instance of instances) {
        register(
          `${runtime.id}:${deviceId}:lan:${port}`,
          EntityKind.Lan,
          `${runtime.id}|lan|${instance.mesh.uuid}`,
          instance.index,
        );
      }
    }
  }

  /**
   * 通用投影 diff：只要几何/文字结构没变，2D 位置变化就只写 Transform +
   * 现有实例池，不再走全量 clearRacks()。轨位与槽位旧快速路径仍保留在前面，
   * 这里兜住其他组合变化（例如同一次操作同时改轨位和槽位）。
   */
  private tryApplyProjectionDelta(racks: RackSceneRack[]): boolean {
    if (this.disposed || this.racks.length === 0) return false;
    if (this.lastSceneRacks.length !== racks.length) return false;

    const deltas: Array<{
      runtime: RackRuntime;
      key: string;
      deviceId: string;
      dx: number;
    }> = [];
    for (let i = 0; i < racks.length; i += 1) {
      const oldRack = this.lastSceneRacks[i];
      const newRack = racks[i];
      const runtime = this.racks[i];
      if (!oldRack || !newRack || !runtime) return false;
      if (oldRack.id !== newRack.id) return false;
      if (projectionStableRackKey(oldRack) !== projectionStableRackKey(newRack)) {
        return false;
      }
      const oldById = new Map(oldRack.devices.map((device) => [device.id, device]));
      const newById = new Map(newRack.devices.map((device) => [device.id, device]));
      if (oldById.size !== newById.size) return false;
      for (const [deviceId, newDevice] of newById) {
        const oldDevice = oldById.get(deviceId);
        if (!oldDevice) return false;
        const dx = deviceProjectionX(newRack, newDevice) - deviceProjectionX(oldRack, oldDevice);
        if (Math.abs(dx) < 1e-9) continue;
        deltas.push({
          runtime,
          key: `${runtime.id}:${deviceId}`,
          deviceId,
          dx,
        });
      }
    }

    this.lastSceneRacks = cloneSceneRacks(racks);
    this.lastSceneDevices = racks.flatMap((rack) => rack.devices);
    this.lastSetRacksFastPath = true;
    this.projectionFastPathCount += 1;
    if (deltas.length === 0) {
      this.markDirty();
      return true;
    }

    const touched = new Set<RackRuntime>();
    for (const delta of deltas) {
      const movable = new Set<THREE.Object3D>();
      const group = this.deviceMeshes.get(delta.deviceId);
      const modelGroup = this.deviceModelGroups.get(delta.deviceId);
      const anchor = this.deviceAnchors.get(delta.deviceId);
      if (group) movable.add(group);
      if (modelGroup) movable.add(modelGroup);
      for (const object of movable) object.position.x += delta.dx;
      if (anchor) anchor.position.x += delta.dx;
      this.ecs.applyTransformDelta(delta.key, delta.dx);
      for (const wireRoot of [
        delta.runtime.wireGroup,
        delta.runtime.contentWireGroup,
      ]) {
        wireRoot.traverse((object) => {
          if (object.userData.deviceId === delta.deviceId) {
            object.position.x += delta.dx;
          }
        });
      }
      touched.add(delta.runtime);
    }
    const shiftedByRuntime = new Map<RackRuntime, Set<string>>();
    for (const delta of deltas) {
      let set = shiftedByRuntime.get(delta.runtime);
      if (!set) {
        set = new Set();
        shiftedByRuntime.set(delta.runtime, set);
      }
      set.add(delta.deviceId);
    }
    for (const runtime of touched) {
      this.refreshRuntimePools(runtime, shiftedByRuntime.get(runtime));
    }
    this.markDirty();
    return true;
  }

  // ------------------------------------------------------------ 构建
  /**
   * 纯 U 位平移快速路径（第 35 轮）。
   *
   * 移动一台 HD 板卡坞时，坞内 12 张板卡的 U 位是从父坞推导的
   * （`toSceneDevices`: `absoluteU = carrier.position / 6`），坞与全部子卡的
   * `position` 会同时变化 → 形状指纹全变 → 增量被拒 → 整柜重建（实测 233ms，
   * 加上新材质首帧编译在弱机器上就是用户说的"卡死"）。
   *
   * 但纯 U 位移动**只是 Y 平移**：几何、材质、槽位关系全都不变。
   * 这里把「除 position 外形状指纹完全一致」的变化识别出来，只平移
   * deviceMeshes / modelGroup / anchor / 线框，再重算实例池矩阵，不碰任何
   * Mesh / Material 的创建。
   */
  private tryApplyVerticalDelta(racks: RackSceneRack[]): boolean {
    if (this.disposed || this.racks.length === 0) return false;
    if (this.lastSceneRacks.length !== racks.length) return false;

    const deltas: Array<{
      runtime: RackRuntime;
      rack: RackSceneRack;
      device: RackSceneDevice;
      deviceId: string;
      dy: number;
    }> = [];

    for (let i = 0; i < racks.length; i += 1) {
      const oldRack = this.lastSceneRacks[i];
      const newRack = racks[i];
      const runtime = this.racks[i];
      if (!oldRack || !newRack || !runtime) return false;
      if (oldRack.id !== newRack.id) return false;
      // 柜体本身不能变（高度 / 深度 / 形态）；变了要真重建。
      if (this.deviceShapeKey(oldRack) !== this.deviceShapeKey(newRack)) {
        return false;
      }
      if (oldRack.devices.length !== newRack.devices.length) return false;
      const oldById = new Map(oldRack.devices.map((d) => [d.id, d]));
      for (const newDevice of newRack.devices) {
        const oldDevice = oldById.get(newDevice.id);
        if (!oldDevice) return false;
        // 除 position 外必须完全一致（型号 / 安装面 / 父坞 / 槽位 / 导轨横向坐标）。
        if (
          this.deviceShapeKeyOfDevice(oldDevice, false) !==
          this.deviceShapeKeyOfDevice(newDevice, false)
        ) {
          return false;
        }
        // ⚠️ 必须用 rackUnitMeters(rack) 而不是常量 U_HEIGHT_M：
        // HD 柜是 2200 mm / 74U ≈ 29.73 mm 每 U，不是 EIA 标准的 44.45 mm。
        // 用常量会让每次移动多走 1/3 的位移，误差累积后坞会和相邻坞穿插。
        const dy =
          ((newDevice.position - oldDevice.position) / UNITS_PER_U) *
          rackUnitMeters(newRack);
        if (Math.abs(dy) < 1e-9) continue;
        deltas.push({
          runtime,
          rack: newRack,
          device: newDevice,
          deviceId: newDevice.id,
          dy,
        });
      }
    }

    // 没有实际位移就交回后续路径，不要吞掉这次变更。
    if (deltas.length === 0) return false;

    this.lastSceneRacks = cloneSceneRacks(racks);
    this.lastSceneDevices = racks.flatMap((rack) => rack.devices);
    this.lastSetRacksFastPath = true;
    this.verticalFastPathCount += 1;

    const touched = new Set<RackRuntime>();
    for (const delta of deltas) {
      const group = this.deviceMeshes.get(delta.deviceId);
      const modelGroup = this.deviceModelGroups.get(delta.deviceId);
      const anchor = this.deviceAnchors.get(delta.deviceId);
      if (group) group.position.y += delta.dy;
      // deviceMeshes 与 deviceModelGroups 常常是同一个对象（设备机身 / 坞框 /
      // 板卡组），重复平移会变成两倍位移，必须去重。
      if (modelGroup && modelGroup !== group) modelGroup.position.y += delta.dy;
      if (anchor) anchor.position.y += delta.dy;
      for (const wireRoot of [
        delta.runtime.wireGroup,
        delta.runtime.contentWireGroup,
      ]) {
        wireRoot.traverse((object) => {
          if (object.userData.deviceId === delta.deviceId) {
            object.position.y += delta.dy;
          }
        });
      }
      // ECS 投影的 y 同步：拾取与弹窗锚点读的是这份数据。
      this.ecs.setTransform(
        `${delta.runtime.id}:${delta.deviceId}`,
        deviceProjectionX(delta.rack, delta.device),
        anchor?.position.y ?? 0,
        anchor?.position.z ?? 0,
      );
      touched.add(delta.runtime);
    }
    // 实例池（共享细节 / 图集 / 灯 / 网口 / 占位）的矩阵按 anchor 世界位置重算。
    // 只重算被移动的设备，避免每拖一次就把整柜几百个实例矩阵重算 + 整块上传。
    const movedByRuntime = new Map<RackRuntime, Set<string>>();
    for (const delta of deltas) {
      let set = movedByRuntime.get(delta.runtime);
      if (!set) {
        set = new Set();
        movedByRuntime.set(delta.runtime, set);
      }
      set.add(delta.deviceId);
    }
    for (const runtime of touched) {
      this.refreshRuntimePools(runtime, movedByRuntime.get(runtime));
    }
    this.markDirty();
    return true;
  }

  /**
   * 横轨位移专用快速路径。
   * 只改 `rail.xStartMM` 时，直接平移对应 railGroup / anchor，并重算共享实例矩阵；
   * 不重建机柜，避免每次拖动都触发上百材质 + 几何重建和后续 WebGPU 管线编译。
   */
  private tryApplyRailDelta(racks: RackSceneRack[]): boolean {
    if (this.disposed || this.racks.length === 0) return false;
    if (this.lastSceneRacks.length !== racks.length) return false;

    const deltas: {
        runtime: RackRuntime;
        group: THREE.Object3D | undefined;
        modelGroup: THREE.Object3D | undefined;
        anchor: THREE.Object3D;
      deviceId: string;
      dx: number;
    }[] = [];
    for (let i = 0; i < racks.length; i += 1) {
      const oldRack = this.lastSceneRacks[i];
      const newRack = racks[i];
      if (!oldRack || !newRack) return false;
      if (oldRack.id !== newRack.id) return false;
      if (railStableRackKey(oldRack) !== railStableRackKey(newRack)) return false;
      if (oldRack.devices.length !== newRack.devices.length) return false;
      for (let j = 0; j < newRack.devices.length; j += 1) {
        const oldDevice = oldRack.devices[j];
        const newDevice = newRack.devices[j];
        if (!oldDevice || !newDevice) return false;
        if (oldDevice.id !== newDevice.id) return false;
        if (!oldDevice.rail || !newDevice.rail) continue;
        const dx = (newDevice.rail.xStartMM - oldDevice.rail.xStartMM) / 1000;
        if (Math.abs(dx) < 1e-9) continue;
        const runtime = this.racks[i];
        const group = this.deviceMeshes.get(newDevice.id);
        const anchor = this.deviceAnchors.get(newDevice.id);
        // 首尾占位件只有 anchor，没有可见 railGroup；只移动 anchor 即可。
        if (!anchor || !runtime) return false;
        deltas.push({
          runtime,
          group,
          modelGroup: this.deviceModelGroups.get(newDevice.id),
          anchor,
          deviceId: newDevice.id,
          dx,
        });
      }
    }

    this.lastSceneRacks = cloneSceneRacks(racks);
    this.lastSceneDevices = racks.flatMap((rack) => rack.devices);
    this.lastSetRacksFastPath = true;
    this.railFastPathCount += 1;
    if (deltas.length === 0) {
      this.markDirty();
      return true;
    }

    const touched = new Set<RackRuntime>();
    for (const delta of deltas) {
      // deviceMeshes 可能是轮廓代理，真实几何父组（railGroup）单独记录；
      // 两者都平移，代理负责选中/轮廓，父组负责共享实例矩阵。
      const movable = new Set<THREE.Object3D>();
      if (delta.group) movable.add(delta.group);
      if (delta.modelGroup) movable.add(delta.modelGroup);
      for (const object of movable) object.position.x += delta.dx;
      // 同上：deltas 收集时 anchor 存在，应用时可能已被释放，取到才动。
      delta.anchor?.position && (delta.anchor.position.x += delta.dx);
      this.ecs.applyTransformDelta(
        `${delta.runtime.id}:${delta.deviceId}`,
        delta.dx,
      );
      for (const wireRoot of [
        delta.runtime.wireGroup,
        delta.runtime.contentWireGroup,
      ]) {
        wireRoot.traverse((object) => {
          if (object.userData.deviceId === delta.deviceId) {
            object.position.x += delta.dx;
          }
        });
      }
      touched.add(delta.runtime);
    }
    for (const runtime of touched) {
      this.refreshRuntimePools(runtime);
    }
    this.markDirty();
    return true;
  }

  /**
   * 快速路径的统一收尾：重算所有共享实例池的矩阵。
   * 灯 / 网口 / 插座 / 拾取盒的 parent 都指向会移动的父组（cardGroup / railGroup），
   * 漏掉任意一个都会让对应实例滞留在移动前的位置。
   */
  private refreshRuntimePools(
    runtime: RackRuntime,
    onlyDeviceIds?: Set<string>,
  ): void {
    runtime.group.updateWorldMatrix(true, true);
    // 第 51 轮：越界守卫统一收口到 normalizeInstancedMesh()（每帧出图前也会跑一遍），
    // 这里不再做「只比 instanceMatrix」的局部钳制 —— 那拦不住 stride 12 的 instanceColor。
    for (const mesh of runtime.poolFreeSlots.keys()) {
      this.normalizeInstancedMesh(mesh);
    }
    this.updateSharedDetailInstances(runtime, onlyDeviceIds);
    this.updateLabelAtlasInstances(runtime);
    this.updatePooledLights(runtime);
    this.updateSocketPoolInstances(runtime);
    this.updateLanPoolInstances(runtime);
    this.updatePlaceholderPoolInstances(runtime);
    this.updateShellInstances(runtime);
  }

  /**
   * 板卡坞内横向换槽快速路径。
   * 只改 `cardSlotCol` 时平移整块 cardGroup / 锚点 / 线框，并重算共享实例、
   * 文字图集、灯池与网口池；不重建整柜，避免改一次位置就卡住数秒。
   */
  private tryApplyCardSlotDelta(racks: RackSceneRack[]): boolean {
    const reject = (reason: string): false => {
      this.cardSlotFastPathReject = reason;
      this.noteReject(`cardSlot:${reason}`);
      return false;
    };
    if (this.disposed || this.racks.length === 0) return reject("no-runtime");
    if (this.lastSceneRacks.length !== racks.length) return reject("rack-count");

    const deltas: Array<{
      runtime: RackRuntime;
      deviceId: string;
      dx: number;
    }> = [];
    for (let i = 0; i < racks.length; i += 1) {
      const oldRack = this.lastSceneRacks[i];
      const newRack = racks[i];
      if (!oldRack || !newRack) return reject("missing-rack");
      if (oldRack.id !== newRack.id) return reject("rack-id");
      const oldKey = cardSlotStableRackKey(oldRack);
      const newKey = cardSlotStableRackKey(newRack);
      if (oldKey !== newKey) {
        let pos = 0;
        while (pos < Math.min(oldKey.length, newKey.length) && oldKey[pos] === newKey[pos]) {
          pos += 1;
        }
        return reject(
          `stable-key@${pos}:ids=${oldRack.devices.map((d) => d.id).join(",")}|${newRack.devices.map((d) => d.id).join(",")}:${oldKey.slice(pos, pos + 140)}|${newKey.slice(pos, pos + 140)}`,
        );
      }
      if (oldRack.devices.length !== newRack.devices.length) {
        return reject("device-count");
      }
      for (let j = 0; j < newRack.devices.length; j += 1) {
        const oldDevice = oldRack.devices[j];
        const newDevice = newRack.devices[j];
        if (!oldDevice || !newDevice) return reject("missing-device");
        if (oldDevice.id !== newDevice.id) return reject("device-id");
        const oldCol = oldDevice.cardSlotCol;
        const newCol = newDevice.cardSlotCol;
        if (oldCol === undefined || newCol === undefined || oldCol === newCol) {
          continue;
        }
        const colCount = newDevice.cardSlotCount ?? oldDevice.cardSlotCount ?? 12;
        const dx = cardSlotX(newRack, newCol, colCount) - cardSlotX(oldRack, oldCol, colCount);
        if (Math.abs(dx) < 1e-9) continue;
        const runtime = this.racks[i];
        const group = this.deviceMeshes.get(newDevice.id);
        const anchor = this.deviceAnchors.get(newDevice.id);
        if (!runtime || !group || !anchor) return reject("missing-object");
        deltas.push({ runtime, deviceId: newDevice.id, dx });
      }
    }

    this.lastSceneRacks = cloneSceneRacks(racks);
    this.lastSceneDevices = racks.flatMap((rack) => rack.devices);
    this.lastSetRacksFastPath = true;
    this.cardSlotFastPathCount += 1;
    if (deltas.length === 0) {
      this.markDirty();
      return true;
    }

    const touched = new Set<RackRuntime>();
    for (const delta of deltas) {
      // 第 47 轮：**不要用非空断言**。
      // 复制板卡 / 从列表拖入 / 复制已建设备时，某些槽位的设备还在建立过程中，
      // `deviceMeshes` / `deviceModelGroups` / `deviceAnchors` 里可能取不到对象。
      // 旧写法 `get(id)!` 直接取 `.position.x` 会抛
      //   `Cannot read properties of undefined`
      // → 整个 applyRacks 中断 → 3D 停在半坏状态（画面错位/冻结）。
      // 这里改为「取得到才动」，动不了就跳过，绝不让同步流程抛异常。
      const movable: THREE.Object3D[] = [];
      const meshOf = this.deviceMeshes.get(delta.deviceId);
      const modelOf = this.deviceModelGroups.get(delta.deviceId);
      if (meshOf) movable.push(meshOf);
      if (modelOf && modelOf !== meshOf) movable.push(modelOf);
      for (const object of movable) object.position.x += delta.dx;
      const anchorOf = this.deviceAnchors.get(delta.deviceId);
      if (anchorOf) anchorOf.position.x += delta.dx;
      this.ecs.applyTransformDelta(
        `${delta.runtime.id}:${delta.deviceId}`,
        delta.dx,
      );
      for (const wireRoot of [
        delta.runtime.wireGroup,
        delta.runtime.contentWireGroup,
      ]) {
        wireRoot.traverse((object) => {
          if (object.userData.deviceId === delta.deviceId) {
            object.position.x += delta.dx;
          }
        });
      }
      touched.add(delta.runtime);
    }
    for (const runtime of touched) {
      this.refreshRuntimePools(runtime);
    }
    this.markDirty();
    return true;
  }

  /** 按当前 runtimes 重新沿 X 排列并居中，供单柜替换后复用。 */
  private layoutRackRuntimes(): void {
    let cursorX = 0;
    for (const runtime of this.racks) {
      runtime.group.position.x = cursorX + runtime.rackWidthM / 2;
      cursorX += runtime.rackWidthM + BAY_GAP_M;
    }
    const shift = Math.max(cursorX - BAY_GAP_M, 0.5) / 2;
    for (const runtime of this.racks) runtime.group.position.x -= shift;
  }

  private deviceShapeKey(rack: RackSceneRack): string {
    return [
      rack.id,
      rack.heightU,
      rack.widthIn,
      rack.widthMm ?? "",
      rack.heightMm ?? "",
      rack.depthMm,
      rack.formFactor,
      rack.doorType ?? "",
    ].join("|");
  }

  private deviceShapeKeyOfDevice(
    device: RackSceneDevice,
    includePosition = true,
  ): string {
    return [
      device.id,
      device.slug ?? "",
      // 第 35 轮：`includePosition = false` 用于「纯 U 位平移」判定。
      // 坞内的板卡 U 位是从父坞的 position 推导出来的（见 Rack3DViewer 的
      // toSceneDevices：absoluteU = carrier.position / 6），所以移动一台板卡坞
      // 会让坞 + 12 张卡的 position **同时**变化。position 留在指纹里时，
      // 13 个设备一次全被判成「形状变了」→ 只能整柜重建（实测 233ms）。
      // 去掉后即可走 tryApplyVerticalDelta 只做 Y 平移。
      includePosition ? device.position : "",
      device.face,
      device.containerId ?? "",
      device.cardSlotCol ?? "",
      device.cardSlotCount ?? "",
      device.rail?.xStartMM ?? "",
      // 第 34 轮：设备名**不参与**形状指纹。
      // 3D 里设备名只用于「复制板卡时写进图集小格」（见 tryApplyCardSlotDelta），
      // drawCardLabel() 画的是型号简称与灯态，与名字无关。名字进指纹会让
      // 改一次名就判定"形状变了"→ 拒绝增量 → 单柜整体重建（200–400ms）。
    ].join("|");
  }

  /**
   * 设备增删的零 GPU 重建路径：只 clone 同型号模板的对象层级并写空闲实例槽位。
   * 多柜同时变化 / 机柜本身变化 / 找不到模板或空闲槽位时返回 false 走兜底。
   */
  private tryApplyDeviceDelta(
    racks: RackSceneRack[],
    options: RackSceneOptions,
  ): boolean {
    const reject = (reason: string): false => {
      this.deviceDeltaReject = reason;
      this.noteReject(`deviceDelta:${reason}`);
      return false;
    };
    if (this.disposed || this.racks.length === 0) return reject("no-runtime");
    if (racks.length !== this.racks.length) return reject("rack-count");
    // 第 37 轮：支持「多柜同时变化」。
    // 旧实现只允许一个柜变（`if (changedIndex >= 0) return reject("multiple-racks")`），
    // 而跨柜搬运板卡坞必然同时改两个柜 —— 每次都落到全量重建（实测 1.7s）。
    // 现在按柜收集变化，**逐柜独立**找模板与槽位预算（模板必须来自同一个 runtime，
    // 否则实例池槽位对不上），最后统一「先释放、再克隆」。
    const plans: Array<{
      index: number;
      runtime: RackRuntime;
      newRack: RackSceneRack;
      added: RackSceneDevice[];
      removed: RackSceneDevice[];
      /** `null` = 柜里没有同型号模板，改为从零增量建模。 */
      templates: Map<string, RackSceneDevice | null>;
    }> = [];

    for (let i = 0; i < racks.length; i += 1) {
      const oldRack = this.lastSceneRacks[i];
      const newRack = racks[i];
      const runtime = this.racks[i];
      if (!oldRack || !newRack || !runtime) return reject("missing-rack");
      if (this.deviceShapeKey(oldRack) !== this.deviceShapeKey(newRack)) {
        return reject("rack-shape");
      }
      const oldIds = new Set(oldRack.devices.map((device) => device.id));
      const newIds = new Set(newRack.devices.map((device) => device.id));
      const rackAdded = newRack.devices.filter((device) => !oldIds.has(device.id));
      const rackRemoved = oldRack.devices.filter((device) => !newIds.has(device.id));
      // 保留设备的几何字段不能变（位移 / 换槽由前面的快速路径处理）。
      for (const device of newRack.devices) {
        if (rackAdded.includes(device)) continue;
        const before = oldRack.devices.find((item) => item.id === device.id);
        if (!before) return reject("missing-device");
        if (
          this.deviceShapeKeyOfDevice(before) !==
          this.deviceShapeKeyOfDevice(device)
        ) {
          return reject("retained-device-shape");
        }
      }
      if (rackAdded.length + rackRemoved.length === 0) continue;
      // 拔出态新增设备需要透明拾取盒，模板克隆路径不负责重建它，交给 scoped rebuild。
      if (rackAdded.some((device) => device.simRemoved === true)) {
        return reject("added-has-placeholder");
      }
      plans.push({
        index: i,
        runtime,
        newRack,
        added: rackAdded,
        removed: rackRemoved,
        templates: new Map(),
      });
    }
    if (plans.length === 0) return reject("no-change");

    // 逐柜配槽：模板只能取自**本柜**（同一 runtime 的实例池），
    // 槽位预算也按本柜分配，否则跨柜搬运会拿到别的柜的槽位而整体错位。
    //
    // 模板偏好顺序：
    //   1) 同 slug + 同父容器 + **没有透明拾取占位盒**（最干净，克隆结果与原件一致）；
    //   2) 退而求其次，只要求同 slug + 同结构类型，**不再要求无占位盒**。
    // 第 2 条是第 37 轮加的：HD 板卡几乎每张都带 1 个透明拾取占位槽（供拔出动画用），
    // 旧条件把它们全部排除，导致「跨柜搬运板卡坞」永远 no-template → 回退整柜重建
    // （实测 1.4s）。新增设备本身已由 `added-has-placeholder` 保证不是拔出态，
    // 所以拿带占位盒的模板克隆是安全的。
    for (const plan of plans) {
      const removedIds = new Set(plan.removed.map((device) => device.id));
      const localOld = this.lastSceneRacks[plan.index]?.devices ?? [];
      const budget = new Map<THREE.InstancedMesh, number>();
      for (const mesh of plan.runtime.poolFreeSlots.keys()) {
        budget.set(mesh, plan.runtime.poolFreeSlots.get(mesh)?.length ?? 0);
      }
      for (const device of plan.added) {
        const template =
          localOld.find(
            (item) =>
              !removedIds.has(item.id) &&
              item.slug === device.slug &&
              !!item.rail === !!device.rail &&
              (item.cardSlotCol === undefined) ===
                (device.cardSlotCol === undefined) &&
              item.containerId === device.containerId &&
              (plan.runtime.deviceSlots.get(item.id)?.placeholders.length ?? 0) === 0,
          ) ??
          localOld.find(
            (item) =>
              !removedIds.has(item.id) &&
              item.slug === device.slug &&
              !!item.rail === !!device.rail &&
              (item.cardSlotCol === undefined) ===
                (device.cardSlotCol === undefined),
          );
        if (!template) {
          // 第 54 轮：柜里没有同型号 → **从零增量建模**，不再退整柜重建。
          // 实测 `no-template` 占整柜重建的 7/9，是「拖入另一种板卡就卡顿」的主因。
          // 从零建模不消耗现有共享池槽位（它建的是本设备专属小池），所以不扣预算。
          if (!plan.runtime.buildFromScratch) {
            return reject(`no-template:${device.slug ?? "?"}`);
          }
          plan.templates.set(device.id, null);
          continue;
        }
        const slots = plan.runtime.deviceSlots.get(template.id);
        // 第 55 轮：**纯 Mesh 设备没有槽位条目是正常的**。
        // `collectDeviceInstanceSlots()` 只为在实例池里出现过的 deviceId 建条目，
        // 而板卡坞 / 导轨架 / 端子排这类设备不占任何池槽位（纯 Object3D 层级）。
        // 旧代码把「没有条目」当成「模板不可用」直接退整柜重建 ——
        // 「复制整坞每次都失败」就是这个。没有条目 = 没有槽位要复制，预算自然为空。
        const templateSlots = slots ?? emptyDeviceInstanceSlots();
        // 第 54 轮：预算口径必须与 buildDeviceIncremental 的 copyableSlots 一致，
        // 否则会多扣 shell / placeholders，报出假的 no-free-slot。
        for (const list of copyableSlotLists(templateSlots)) {
          for (const slot of list) {
            const left = (budget.get(slot.mesh) ?? 0) - 1;
            if (left < 0) {
              // 第 54 轮：预算见底不再一律退整柜重建 —— 灯池可以追加溢出池
              // （见 ensureLampPoolCapacity），交给 buildDeviceIncremental 处理。
              // 第 57 轮：detail 批也能追加溢出批（见 ensureDetailBatchCapacity）。
              // 只有不支持扩容的池才在这里拦。
              const growable =
                slot.mesh.userData?.pooledLamps === true ||
                slot.mesh.userData?.instancedStaticDetails === true;
              if (!growable) {
                return reject(`no-free-slot@${describePoolMesh(slot.mesh)}`);
              }
            }
            budget.set(slot.mesh, left);
          }
        }
        plan.templates.set(device.id, template);
      }
    }

    if (options.activeRackId !== undefined) {
      this.activeRackId = options.activeRackId;
    }
    // 先释放所有柜的删除项，再统一克隆新增项：跨柜搬运时源柜的坞要等
    // 目标柜克隆完成后才回收槽位，顺序反过来会让模板半途失效。
    for (const plan of plans) {
      for (const device of plan.removed) {
        this.releaseDevice(plan.runtime, device.id);
      }
    }
    for (const plan of plans) {
      for (const device of plan.added) {
        const template = plan.templates.get(device.id);
        if (template === null || template === undefined) {
          // 从零增量建模（模板为 null）。抛错就按增量失败处理，交给 scopedRebuild 兜底。
          try {
            plan.runtime.buildFromScratch?.(device);
          } catch (error) {
            this.buildDeviceReject =
              error instanceof Error ? error.message : String(error);
            return reject("from-scratch-failed");
          }
        } else if (
          !this.buildDeviceIncremental(
            plan.runtime,
            plan.newRack,
            device,
            template,
          )
        ) {
          return reject("incremental-failed");
        }
        const key = `${plan.newRack.id}:${device.id}`;
        this.ecs.getOrCreate(key, EntityKind.Static);
        const anchor = this.deviceAnchors.get(device.id);
        this.ecs.setTransform(
          key,
          deviceProjectionX(plan.newRack, device),
          anchor?.position.y ?? 0,
          anchor?.position.z ?? 0,
        );
        for (const port of Object.keys(device.simLan ?? {})) {
          this.ecs.getOrCreate(`${key}:lan:${port}`, EntityKind.Lan);
        }
      }
    }
    for (const plan of plans) {
      for (const device of plan.removed) {
        this.ecs.deactivate(`${plan.newRack.id}:${device.id}`);
        for (const port of Object.keys(device.simLan ?? {})) {
          this.ecs.deactivate(`${plan.newRack.id}:${device.id}:lan:${port}`);
        }
      }
    }
    this.lastSceneRacks = cloneSceneRacks(racks);
    this.lastSceneDevices = racks.flatMap((rack) => rack.devices);
    this.applyRackOpacity();
    this.refreshSelection();
    this.restoreDoors();
    this.deviceDeltaCount += 1;
    this.deviceDeltaReject = "";
    this.lastSetRacksFastPath = true;
    this.markDirty();
    return true;
  }

  /** 按池找到逐实例 alpha 属性（detail / LAN / 图集 / 灯池共用不同字段）。 */
  private alphaAttributeOf(
    runtime: RackRuntime,
    mesh: THREE.InstancedMesh,
  ): THREE.InstancedBufferAttribute | undefined {
    if (runtime.labelAtlas?.mesh === mesh) return runtime.labelAtlas.alphaAttribute;
    // 第 61 轮：灯池的 alpha 挂在各自的池几何上（见 createLampPoolGeometry）。
    if (mesh.userData?.pooledLamps === true) {
      return mesh.geometry.getAttribute("lampAlpha") as
        | THREE.InstancedBufferAttribute
        | undefined;
    }
    // 第 61 轮：插座池同理（`socketAlpha`）。
    if (mesh.userData?.pooledSocket === true) {
      return mesh.geometry.getAttribute("socketAlpha") as
        | THREE.InstancedBufferAttribute
        | undefined;
    }
    for (const batch of runtime.sharedDetailBatches) {
      if (batch.mesh === mesh) return batch.alphaAttribute;
    }
    for (const instances of runtime.lanPoolInstances.values()) {
      for (const instance of instances) {
        if (instance.mesh === mesh) return instance.alphaAttribute;
      }
    }
    return undefined;
  }

  /**
   * 第 54 轮：**灯池溢出扩容**。
   *
   * 槽位用尽时**不替换现有 mesh**，而是追加一个同几何 / 同材质的溢出池。
   * 替换 mesh 要把 `lampPoolMeshes` / `poolFreeSlots` / `boardLights` /
   * `deviceSlots` / `instancedMeshes` / 场景图 / ECS 映射里所有按引用持有的
   * 账本全部迁移一遍，漏一处就是悬空引用；溢出池只是在列表尾部多一项，
   * 现有 mesh 一个字节都不动。
   *
   * 只支持灯池（`userData.pooledLamps`）。其它池的实例属性挂在 geometry 上
   * （LAN 的 `poolAlpha`、图集的 `atlasUv/atlasAlpha`、detail 批的 `batchAlpha`），
   * 扩容要连 geometry 一起换，风险高，暂时仍走整柜重建兜底。
   */
  private ensureLampPoolCapacity(
    runtime: RackRuntime,
    mesh: THREE.InstancedMesh,
    missing: number,
    exclude?: ReadonlySet<THREE.InstancedMesh>,
  ): THREE.InstancedMesh | null {
    if (mesh.userData?.pooledLamps !== true) return null;
    const need = Math.max(1, missing);
    // 第 55 轮：**先复用已有池**。模板会在克隆卡之间漂移（复制整坞时第二轮匹配
    // 会挑到任意一张同型号卡），如果每次槽位不够都新建一个溢出池，池数量会随
    // 复制次数线性膨胀 —— 实测 14 张卡涨到 24 个灯池 = 24 个 draw call。
    // 同几何 + 同材质的池对实例来说是等价的（灯的尺寸 / 材质由它们决定）。
    // `exclude`：本次克隆里已经当过源 / 已被别的源池认领的池，不能再被重复认领，
    // 否则两个源池共用一个目标池，容量会被重复计算。
    for (const candidate of runtime.lampPoolMeshes) {
      if (exclude?.has(candidate)) continue;
      // 第 61 轮：每个灯池有自己的几何（挂各自的 lampAlpha），不能再按几何身份
      // 判等价 —— 否则永远匹配不上，池数量会随复制次数线性膨胀。
      if (candidate.material !== mesh.material) continue;
      if ((runtime.poolFreeSlots.get(candidate)?.length ?? 0) >= need) {
        return candidate;
      }
    }
    const capacity = lampPoolCapacity(need);
    const overflow = new THREE.InstancedMesh(
      createLampPoolGeometry(capacity).geometry,
      mesh.material,
      capacity,
    );
    // 第 51 轮：uuid 必须全局唯一，跨重建复用会让新网格复用旧网格的属性绑定。
    // 第 56 轮：种子必须带序号 —— 只用 `mesh.uuid` 的话，同一个源池派生出来的
    // 多个溢出池 uuid 完全相同（实测 4 个池撞成同一个 uuid），NodeBuilder 缓存键
    // 就会把它们的实例属性绑到同一份缓冲上。
    lampOverflowSeq += 1;
    overflow.uuid = stableInstancedUuid(
      `${runtime.id}|lamp-overflow|${mesh.uuid}|${lampOverflowSeq}`,
    );
    overflow.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    overflow.count = 0;
    overflow.castShadow = false;
    overflow.receiveShadow = false;
    overflow.frustumCulled = false;
    overflow.userData = {
      ...mesh.userData,
      pooledLamps: true,
      instancedDeviceIds: [],
    };
    // 灯的颜色走 instanceColor 驱动，共享材质下必须预建且长度不能短于容量，
    // 否则越界守卫会把它夹到 0（灯全灭）。
    const colours = new Float32Array(capacity * 3).fill(1);
    const colourAttribute = new THREE.InstancedBufferAttribute(colours, 3);
    colourAttribute.setUsage(THREE.DynamicDrawUsage);
    overflow.instanceColor = colourAttribute;
    hideUnusedInstances(overflow, 0, capacity);

    runtime.lodContent.add(overflow);
    runtime.lampPoolMeshes.push(overflow);
    const free: number[] = [];
    for (let i = 0; i < capacity; i += 1) free.push(i);
    runtime.poolFreeSlots.set(overflow, free);
    this.instancedMeshes.add(overflow);
    return overflow;
  }

  /**
   * 第 57 轮（阶段 1 第一步）：**新建一个共享 detail 批**。
   *
   * 与 `batchStaticDeviceDetails()` 的差别只有两处：
   * 1. 整柜合批要求「同 key 至少 2 个实例」才建批；增量路径必须允许 1 个起建，
   *    否则第一张卡永远合不了批。
   * 2. uuid 带全局序号 —— 同一个 key 在增量路径下会有多个批（追加 / 溢出），
   *    共用 uuid 会让 NodeBuilder 把它们的实例属性绑到同一份缓冲上。
   */
  private createDetailBatch(
    runtime: RackRuntime,
    rackId: string,
    key: string,
    geometry: THREE.BufferGeometry,
    baseMaterial: THREE.MeshStandardMaterial,
    castShadow: boolean,
    isIndicator: boolean,
    demand: number,
  ): SharedDetailBatch {
    const capacity = poolCapacity(Math.max(1, demand));
    const alphas = new Float32Array(capacity).fill(1);
    const alphaAttribute = new THREE.InstancedBufferAttribute(alphas, 1);
    alphaAttribute.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute("batchAlpha", alphaAttribute);
    const batchMaterial = getSharedBatchMaterial(rackId, baseMaterial, isIndicator);
    const mesh = new THREE.InstancedMesh(geometry, batchMaterial, capacity);
    mesh.count = 0;
    detailBatchSeq += 1;
    mesh.uuid = stableInstancedUuid(
      `${rackId}|shared-detail-inc|${key}|${detailBatchSeq}`,
    );
    mesh.castShadow = castShadow;
    mesh.receiveShadow = false;
    mesh.frustumCulled = false;
    mesh.userData = {
      rackId,
      instancedDeviceIds: [],
      instancedStaticDetails: true,
      instancedShellParts: false,
      breakerIndicatorBatch: isIndicator,
    };
    hideUnusedInstances(mesh, 0, capacity, alphaAttribute);
    runtime.lodContent.add(mesh);
    runtime.detailMaterials.push(
      batchMaterial as unknown as THREE.MeshStandardMaterial,
    );
    const free: number[] = [];
    for (let i = 0; i < capacity; i += 1) free.push(i);
    runtime.poolFreeSlots.set(mesh, free);
    this.instancedMeshes.add(mesh);
    const batch: SharedDetailBatch = {
      mesh,
      key,
      instances: [],
      indicatorInstances: [],
      alphaAttribute,
      sourceMaterial: baseMaterial,
    };
    runtime.sharedDetailBatches.push(batch);
    return batch;
  }

  /**
   * 第 57 轮：**detail 批溢出扩容**（给增量克隆用）。
   *
   * 槽位不够时追加一个同 key 的新批，而不是替换现有批 —— 替换要把
   * `sharedDetailBatches` / `poolFreeSlots` / `deviceSlots` / `instancedMeshes` /
   * 场景图里所有按引用持有的账本迁移一遍，漏一处就是悬空引用。
   * `batchAlpha` 挂在 geometry 上，所以新批必须用**克隆出来的几何**，
   * 否则两个批会共用同一份 alpha 缓冲。
   */
  private ensureDetailBatchCapacity(
    runtime: RackRuntime,
    batch: SharedDetailBatch,
    need: number,
    exclude?: ReadonlySet<THREE.InstancedMesh>,
  ): SharedDetailBatch | null {
    for (const candidate of runtime.sharedDetailBatches) {
      if (candidate === batch) continue;
      if (candidate.key !== batch.key) continue;
      if (exclude?.has(candidate.mesh)) continue;
      if ((runtime.poolFreeSlots.get(candidate.mesh)?.length ?? 0) >= need) {
        return candidate;
      }
    }
    const source = batch.mesh;
    const geometry = source.geometry.clone();
    return this.createDetailBatch(
      runtime,
      String(source.userData?.rackId ?? ""),
      batch.key,
      geometry,
      batch.sourceMaterial as THREE.MeshStandardMaterial,
      source.castShadow,
      batch.mesh.userData?.breakerIndicatorBatch === true,
      need,
    );
  }

  // ================= 第 58 轮：设备主体实例批 =================

  private createShellBatch(
    runtime: RackRuntime,
    rackId: string,
    demand: number,
  ): ShellBatchRuntime {
    const capacity = shellBatchCapacity(demand);
    const geometry = getShellUnitGeometry().clone();
    const alphas = new Float32Array(capacity).fill(1);
    const alphaAttribute = new THREE.InstancedBufferAttribute(alphas, 1);
    alphaAttribute.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute("shellAlpha", alphaAttribute);
    const emissives = new Float32Array(capacity * 3);
    const emissiveAttribute = new THREE.InstancedBufferAttribute(emissives, 3);
    emissiveAttribute.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute("shellEmissive", emissiveAttribute);

    const material = getShellBatchMaterial(rackId);
    shellBatchSeq += 1;
    const mesh = new THREE.InstancedMesh(geometry, material, capacity);
    mesh.count = 0;
    // uuid 必须全局唯一：`RenderObject.getMaterialCacheKey()` 会把它编进
    // NodeBuilder 缓存键，撞车会让实例属性绑到同一份缓冲。
    mesh.uuid = stableInstancedUuid(`${rackId}|shell-batch|${shellBatchSeq}`);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.castShadow = true;
    mesh.receiveShadow = false;
    mesh.frustumCulled = false;
    mesh.userData = {
      rackId,
      noShadow: false,
      // 拾取按 `instanceId` 反查设备，**必须按下标对齐**（不是去重集合）。
      instancedDeviceIds: new Array<string>(capacity),
      instancedShellParts: true,
      shellBatch: true,
    };
    hideUnusedInstances(mesh, 0, capacity, alphaAttribute);
    runtime.lodContent.add(mesh);
    const free: number[] = [];
    for (let i = 0; i < capacity; i += 1) free.push(i);
    runtime.poolFreeSlots.set(mesh, free);
    this.instancedMeshes.add(mesh);
    const batch: ShellBatchRuntime = {
      mesh,
      material: material as unknown as THREE.MeshStandardMaterial,
      instances: [],
      alphaAttribute,
      emissiveAttribute,
    };
    runtime.shellBatches.push(batch);
    return batch;
  }

  /** 找一个空闲槽位够用的主体批；没有就开溢出批（**追加，不替换现有批**）。 */
  private acquireShellBatch(
    runtime: RackRuntime,
    rackId: string,
    need: number,
  ): ShellBatchRuntime {
    for (const batch of runtime.shellBatches) {
      if ((runtime.poolFreeSlots.get(batch.mesh)?.length ?? 0) > 0) return batch;
    }
    return this.createShellBatch(runtime, rackId, Math.max(need, 16));
  }

  /**
   * 把设备主体写进实例批。
   *
   * 每实例：矩阵 = 载体（轮廓代理）相对 `lodContent` 的世界矩阵；
   * 颜色走 `instanceColor`；渐隐走 `shellAlpha`；状态强调走 `shellEmissive`。
   */
  private appendShellInstances(
    runtime: RackRuntime,
    rackId: string,
    descriptors: ShellDescriptor[],
  ): void {
    if (descriptors.length === 0) return;
    const touched = new Set<ShellBatchRuntime>();
    for (const descriptor of descriptors) {
      const batch = this.acquireShellBatch(runtime, rackId, descriptors.length);
      const mesh = batch.mesh;
      const index = allocatePoolSlot(runtime, mesh);
      if (index < 0) continue;
      const ids = mesh.userData.instancedDeviceIds as string[];
      ids[index] = descriptor.deviceId;
      batch.instances.push({
        index,
        deviceId: descriptor.deviceId,
        carrier: descriptor.carrier,
        dataColour: descriptor.dataColour?.clone() ?? null,
        baseColour: descriptor.colour.clone(),
        currentColour: descriptor.colour.clone(),
      });
      mesh.setColorAt(index, descriptor.colour);
      batch.alphaAttribute.setX(index, 1);
      batch.emissiveAttribute.setXYZ(index, 0, 0, 0);
      touched.add(batch);
    }
    for (const batch of touched) {
      if (batch.mesh.instanceColor) batch.mesh.instanceColor.needsUpdate = true;
      batch.alphaAttribute.needsUpdate = true;
      batch.emissiveAttribute.needsUpdate = true;
    }
    // 矩阵统一由 updateShellInstances 按载体实时世界矩阵算一次。
    this.updateShellInstances(runtime);
  }

  /**
   * 按载体实时矩阵重算主体实例；板卡完全拔出后零缩放收起。
   * 载体就是 `deviceMeshes` / `deviceModelGroups` 里登记的对象，所以所有
   * 快速路径（竖向移动 / 横向换槽 / 跨柜移动 / 插拔动画）照旧生效。
   */
  private updateShellInstances(runtime: RackRuntime): void {
    if (runtime.shellBatches.length === 0) return;
    runtime.lodContent.updateWorldMatrix(true, false);
    const inverseContent = runtime.lodContent.matrixWorld.clone().invert();
    const matrix = new THREE.Matrix4();
    const hiddenScale = new THREE.Vector3(0, 0, 0);
    for (const batch of runtime.shellBatches) {
      if (batch.instances.length === 0) continue;
      const alphas = batch.alphaAttribute.array as Float32Array;
      for (const instance of batch.instances) {
        instance.carrier.updateWorldMatrix(true, false);
        matrix.copy(inverseContent).multiply(instance.carrier.matrixWorld);
        const sim = runtime.simObjects.get(instance.deviceId);
        if (sim?.kind === "card") {
          alphas[instance.index] = sim.fadeOpacity ?? 1;
          if (!sim.object.visible) matrix.scale(hiddenScale);
        } else {
          alphas[instance.index] = 1;
        }
        batch.mesh.setMatrixAt(instance.index, matrix);
      }
      batch.mesh.instanceMatrix.needsUpdate = true;
      batch.alphaAttribute.needsUpdate = true;
    }
  }

  /** 主题切换：主题驱动的机身从数据原色重新折算，批材质跟着换粗糙度 / 金属度。 */
  private retintShellInstances(
    runtime: RackRuntime,
    palette: (typeof THEMES)[keyof typeof THEMES],
  ): void {
    for (const batch of runtime.shellBatches) {
      batch.material.roughness = palette.deviceRoughness;
      batch.material.metalness = palette.deviceMetalness;
      let touched = false;
      for (const instance of batch.instances) {
        if (!instance.dataColour) continue;
        instance.baseColour.copy(themeDeviceColour(instance.dataColour, palette));
        batch.mesh.setColorAt(instance.index, instance.baseColour);
        touched = true;
      }
      if (touched && batch.mesh.instanceColor) batch.mesh.instanceColor.needsUpdate = true;
    }
  }

  /** 查某台设备的主体实例记录（增量克隆时当模板用）。 */  private findShellInstance(
    runtime: RackRuntime,
    deviceId: string,
  ): ShellBatchInstance | null {
    for (const batch of runtime.shellBatches) {
      const hit = batch.instances.find(
        (instance) => instance.deviceId === deviceId,
      );
      if (hit) return hit;
    }
    return null;
  }

  /** 归还某台设备占用的主体槽位（不 dispose 任何 GPU 对象）。 */
  private releaseShellDevice(runtime: RackRuntime, deviceId: string): void {
    for (const batch of runtime.shellBatches) {
      const owned = batch.instances.filter(
        (instance) => instance.deviceId === deviceId,
      );
      if (owned.length === 0) continue;
      const ids = batch.mesh.userData.instancedDeviceIds as string[];
      for (const instance of owned) {
        releasePoolSlot(runtime, batch.mesh, instance.index, batch.alphaAttribute);
        batch.emissiveAttribute.setXYZ(instance.index, 0, 0, 0);
        ids[instance.index] = "";
      }
      batch.emissiveAttribute.needsUpdate = true;
      batch.instances = batch.instances.filter(
        (instance) => instance.deviceId !== deviceId,
      );
    }
  }

  // ================= 第 59 轮：文字图集按需创建 / 扩容 =================

  /**
   * 按需建图集。
   *
   * 空柜起步、后来才加设备时，建柜阶段没有任何标签可打包，`runtime.labelAtlas`
   * 会一直是 null —— 增量标签于是永远只能走「独立平面 + 独立 CanvasTexture」，
   * 每张卡 2 个材质。实测 `_probe-fromscratch` / `_probe-cardcopy` 的图集都是 null。
   */
  private ensureLabelAtlas(runtime: RackRuntime): LabelAtlasRuntime | null {
    if (runtime.labelAtlas) return runtime.labelAtlas;
    if (!this.labelAtlasEnabled) return null;
    const atlas = buildLabelAtlas(
      runtime.id,
      [],
      runtime.lodContent,
      runtime.labelMaterials,
      { allowEmpty: true, startSize: labelAtlasLazySize(), spare: 0 },
    );
    if (!atlas) return null;
    runtime.labelAtlas = atlas;
    const free: number[] = [];
    for (let i = 0; i < atlas.mesh.instanceMatrix.count; i += 1) free.push(i);
    runtime.poolFreeSlots.set(atlas.mesh, free);
    this.instancedMeshes.add(atlas.mesh);
    return atlas;
  }

  /**
   * 第 57 轮（阶段 1 第一步）：**增量路径也跑 detail 合批**。
   *
   * 背景：实测增量新增的板卡 14 个 mesh 里有 11 个本可合批，却全部裸奔成
   * 独立 Mesh + 独立材质（每卡 10 个材质）；`sharedDetailBatches` 在纯增量
   * 流程里始终是 0。整柜重建走 `batchStaticDeviceDetails()`，增量路径以前
   * 压根没有对应实现。
   *
   * `disposeSourceGeometry`：从零建模的设备几何是新建的，可以 dispose；
   * 增量克隆出来的 Mesh 与模板**共享几何**，dispose 会把模板一起毁掉。
   */
  private appendDeviceDetailBatches(
    runtime: RackRuntime,
    rackId: string,
    deviceId: string,
    disposeSourceGeometry: boolean,
  ): number {
    if (!this.instancingEnabled) return 0;
    const group = this.deviceModelGroups.get(deviceId);
    if (!group) return 0;
    const target = runtime.lodContent;
    // 顺序要紧：updateMatrixWorld 只用父节点**当前**的 matrixWorld，不会往上刷新。
    // 先把批父节点（lodContent）整条链刷好，再刷设备组，否则实例矩阵会按陈旧的
    // 父矩阵算 —— 跨柜搬运时设备组刚被收进新柜的 contentRoot，最容易踩到。
    target.updateWorldMatrix(true, false);
    group.updateMatrixWorld(true);
    const inverseTarget = target.matrixWorld.clone().invert();

    const buckets = new Map<string, InstanceBucket>();
    group.traverse((object) => {
      const mesh = object as THREE.Mesh;
      if (!mesh.isMesh) return;
      const verdict = detailBatchEligibility(
        mesh,
        this.instanceColorEnabled,
        true,
      );
      if (!verdict.ok) return;
      const material = mesh.material as THREE.MeshStandardMaterial;
      const geometry = mesh.geometry.clone();
      if (!geometry.boundingBox) geometry.computeBoundingBox();
      const box = geometry.boundingBox;
      if (!box || box.isEmpty()) {
        geometry.dispose();
        return;
      }
      const centre = box.getCenter(new THREE.Vector3());
      geometry.translate(-centre.x, -centre.y, -centre.z);
      const key = `${geometryFingerprint(geometry)}|${instancingMaterialFingerprint(material)}|${mesh.castShadow ? 1 : 0}|${verdict.outlineProxy ? 1 : 0}`;
      let bucket = buckets.get(key);
      if (!bucket) {
        bucket = {
          key,
          geometry,
          material,
          castShadow: mesh.castShadow,
          items: [],
          isIndicator: material.userData?.breakerIndicator === true,
        };
        buckets.set(key, bucket);
      } else {
        geometry.dispose();
      }
      const relative = new THREE.Matrix4()
        .multiplyMatrices(inverseTarget, mesh.matrixWorld)
        .multiply(new THREE.Matrix4().makeTranslation(centre.x, centre.y, centre.z));
      bucket.items.push({
        mesh,
        matrix: relative,
        centre: centre.clone(),
        outlineProxy: verdict.outlineProxy,
        colour: material.color.clone(),
      });
    });

    let batched = 0;
    // 体积最大的已合批件：整组被合空时用它建轮廓代理（聚焦 / 选中要取包围盒）。
    let largest: {
      geometry: THREE.BufferGeometry;
      material: THREE.Material;
      matrix: THREE.Matrix4;
      volume: number;
    } | null = null;
    const toDispose: THREE.BufferGeometry[] = [];
    for (const bucket of buckets.values()) {
      const need = bucket.items.length;
      let batch: SharedDetailBatch | undefined;
      for (const candidate of runtime.sharedDetailBatches) {
        if (candidate.key !== bucket.key) continue;
        if ((runtime.poolFreeSlots.get(candidate.mesh)?.length ?? 0) < need) continue;
        batch = candidate;
        break;
      }
      if (batch) {
        // 复用已有批：这份几何只用来算指纹，建批时才需要。
        bucket.geometry.dispose();
      } else {
        batch = this.createDetailBatch(
          runtime,
          rackId,
          bucket.key,
          bucket.geometry,
          bucket.material,
          bucket.castShadow,
          bucket.isIndicator,
          need,
        );
      }
      const mesh = batch.mesh;
      batch.mesh.userData.instancedShellParts =
        batch.mesh.userData.instancedShellParts === true ||
        bucket.items.some((item) => !item.outlineProxy);
      const deviceIds = mesh.userData.instancedDeviceIds as string[];
      for (const item of bucket.items) {
        const index = allocatePoolSlot(runtime, mesh);
        if (index < 0) break;
        mesh.setMatrixAt(index, item.matrix);
        if (batch.alphaAttribute) batch.alphaAttribute.setX(index, 1);
        if (bucket.isIndicator) {
          mesh.setColorAt(index, item.colour);
          batch.indicatorInstances.push({ deviceId, index });
        }
        // 与整柜合批同口径：只有 instanceColor 路径才登记逐实例重算账本。
        if (this.instanceColorEnabled) {
          batch.instances.push({
            index,
            parent: item.mesh.parent!,
            localMatrix: item.mesh.matrix.clone(),
            centreOffset: new THREE.Matrix4().makeTranslation(
              item.centre.x,
              item.centre.y,
              item.centre.z,
            ),
            deviceId,
          });
        }
        // 第 65 轮：`instancedDeviceIds` 必须**按实例下标写入**。
        // 旧实现是 `if (!includes) push(deviceId)` —— 追加到数组末尾，而
        // `deviceIdFromHit()` 按 `ids[hit.instanceId]` 取值，于是增量合批出来的
        // 设备机身全部映射到错误的设备（甚至 undefined），表现为「机身点不动，
        // 只有独立 Mesh 的拨杆能点」。
        deviceIds[index] = deviceId;
        if (item.outlineProxy) {
          const proxy = new THREE.Mesh(bucket.geometry, bucket.material);
          proxy.applyMatrix4(item.matrix);
          proxy.castShadow = false;
          proxy.receiveShadow = false;
          proxy.raycast = () => {};
          proxy.layers.set(PROXY_IDLE_LAYER);
          proxy.userData = {
            rackId,
            deviceId,
            instanceOutlineProxy: true,
          };
          target.add(proxy);
          this.deviceMeshes.set(deviceId, proxy);
        }
        const sourceGeometry = item.mesh.geometry;
        if (!sourceGeometry.boundingBox) sourceGeometry.computeBoundingBox();
        const sourceBox = sourceGeometry.boundingBox;
        if (sourceBox) {
          const size = sourceBox.getSize(new THREE.Vector3());
          const volume = size.x * size.y * size.z;
          if (!largest || volume > largest.volume) {
            largest = {
              geometry: item.mesh.geometry,
              material: item.mesh.material as THREE.Material,
              matrix: new THREE.Matrix4().multiplyMatrices(
                inverseTarget,
                item.mesh.matrixWorld,
              ),
              volume,
            };
          }
        }
        item.mesh.parent?.remove(item.mesh);
        if (disposeSourceGeometry) toDispose.push(item.mesh.geometry);
        batched += 1;
      }
      mesh.instanceMatrix.needsUpdate = true;
      if (bucket.isIndicator && mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      if (batch.alphaAttribute) batch.alphaAttribute.needsUpdate = true;
    }

    if (batched > 0) {
      // 第 57 轮：整组被合空时必须补一个轮廓代理。
      // `focusDevice()` / 选中描边都用 `Box3.setFromObject(deviceMeshes.get(id))`
      // 取包围盒 —— 板卡坞的 mesh 全部合批后组里一个 Mesh 都不剩，空盒会让
      // 聚焦直接失效（相机不动）。整柜重建路径靠 `mergedDetail` 的轮廓代理兜住，
      // 增量路径以前没有对应实现。
      //
      // ⚠️ 第 65 轮试过「只要有合批件就无条件换成 `largest`」，实测**更差**：
      // 板卡坞的代理从 0.719×0.341 退化成一块 0.735×0.008 的薄板，板卡的代理
      // 从前面板退化成 PCB 背板（宽度只剩 2mm）。`deviceMeshes` 同时服务「选中
      // 描边轮廓」和「聚焦包围盒」，单个零件本来就两头不讨好；真正的解法是给
      // 聚焦单独维护一份并集包围盒（未做）。这里保持原判据。
      const entry = this.deviceMeshes.get(deviceId);
      let usable = false;
      if (entry) {
        entry.updateWorldMatrix(true, true);
        usable = !new THREE.Box3().setFromObject(entry).isEmpty();
      }
      if (!usable && largest) {
        const proxy = new THREE.Mesh(largest.geometry, largest.material);
        proxy.applyMatrix4(largest.matrix);
        proxy.castShadow = false;
        proxy.receiveShadow = false;
        proxy.raycast = () => {};
        proxy.layers.set(PROXY_IDLE_LAYER);
        proxy.userData = {
          rackId,
          deviceId,
          instanceOutlineProxy: true,
        };
        target.add(proxy);
        this.deviceMeshes.set(deviceId, proxy);
        // 代理还在用这份几何，不能 dispose。
        const keep = toDispose.indexOf(largest.geometry);
        if (keep >= 0) toDispose.splice(keep, 1);
      }
      for (const geometry of toDispose) geometry.dispose();

      // 已进共享批的 mesh 已从 cardGroup 摘除：按当前仍在组里的真实 Mesh
      // 重建整卡渐隐材质列表（与 buildRack 收尾同口径）。
      const sim = runtime.simObjects.get(deviceId);
      if (sim?.kind === "card") {
        const materials = new Set<THREE.Material>();
        sim.object.traverse((object) => {
          const mesh = object as THREE.Mesh;
          if (!mesh.isMesh || mesh.userData.lanCable === true) return;
          // 第 58 轮：轮廓代理用的是全场景共享材质，不能进整卡渐隐列表。
          if (mesh.userData.instanceOutlineProxy === true) return;
          const candidates = Array.isArray(mesh.material)
            ? mesh.material
            : [mesh.material];
          for (const material of candidates) {
            if (!material) continue;
            material.transparent = true;
            materials.add(material);
          }
        });
        sim.fadeMaterials = [...materials];
      }
    }
    return batched;
  }

  /**
   * 设备级增量构建：用同型号设备已建好的 3D 投影作模板，克隆对象层级并复用
   * 所有 InstancedMesh / 几何 / 材质 / 图集纹理，只写空闲实例槽位。
   * 找不到模板或空闲槽位不足时返回 false，交给单柜 scoped rebuild 兜底。
   */
  private buildDeviceIncremental(
    runtime: RackRuntime,
    rack: RackSceneRack,
    device: RackSceneDevice,
    template: RackSceneDevice,
  ): boolean {
    const reject = (reason: string): false => {
      this.buildDeviceReject = reason;
      this.noteReject(`buildDevice:${reason}`);
      return false;
    };
    const templateId = template.id;
    // 第 55 轮：纯 Mesh 设备（板卡坞 / 导轨架 / 端子排）不占实例池槽位，
    // `deviceSlots` 里没有它们的条目是正常的 —— 按「空槽位表」处理，只克隆
    // Object3D 层级即可。旧代码在这里直接 reject，导致「复制整坞」永远退整柜重建。
    const templateSlots =
      runtime.deviceSlots.get(templateId) ?? emptyDeviceInstanceSlots();
    const sourceGroup = this.deviceModelGroups.get(templateId);
    if (!sourceGroup) return reject("no-template-model");
    // 第 37 轮：不再因「模板带透明拾取盒」直接拒绝。
    // HD 板卡每张都带 1 个占位槽（供拔出动画拾取），旧检查让它们全部无法当模板，
    // 跨柜搬运板卡坞就必然回退整柜重建。新设备本身已由上层 added-has-placeholder
    // 保证不是拔出态，因此**跳过占位槽、只复制可见件槽位**即可。
    // 口径与 tryApplyDeviceDelta 的槽位预算共用 `copyableSlotLists()`。
    const copyableSlots = copyableSlotLists(templateSlots);

    const needed = new Map<THREE.InstancedMesh, number>();
    for (const slots of copyableSlots) {
      for (const slot of slots) {
        needed.set(slot.mesh, (needed.get(slot.mesh) ?? 0) + 1);
      }
    }
    // 第 54 轮：槽位不够时先试着给灯池追加**溢出池**，而不是直接退整柜重建。
    // `redirect` 把「模板槽位所在的池」映射到「真正有容量的池」，
    // 下面所有 copySlot / 账本写入都走 `targetOf()`。
    const redirect = new Map<THREE.InstancedMesh, THREE.InstancedMesh>();
    const targetOf = (mesh: THREE.InstancedMesh): THREE.InstancedMesh =>
      redirect.get(mesh) ?? mesh;
    // 第 57 轮：detail 批也要能溢出扩容，否则增量克隆一旦槽位不够就退整柜重建。
    const batchOf = new Map<THREE.InstancedMesh, SharedDetailBatch>();
    for (const batch of runtime.sharedDetailBatches) batchOf.set(batch.mesh, batch);
    const batchRedirect = new Map<SharedDetailBatch, SharedDetailBatch>();
    // 已被认领的池（源池本身 + 已经重定向过去的目标池），避免两个源池抢同一个池。
    const claimed = new Set<THREE.InstancedMesh>(needed.keys());
    for (const [mesh, count] of needed) {
      const free = runtime.poolFreeSlots.get(mesh)?.length ?? 0;
      if (free >= count) continue;
      // 第 56 轮：必须按 **count** 申请，不能按 `count - free`。
      // `copySlot` 只从 `targetOf(mesh)`（重定向后的池）分配，源池自己的空闲槽位
      // 根本用不上；按差值申请会让目标池只够一部分槽位，克隆到一半就
      // `slot-alloc-failed` 退整柜重建。
      const sourceBatch = batchOf.get(mesh);
      if (sourceBatch) {
        const grownBatch = this.ensureDetailBatchCapacity(
          runtime,
          sourceBatch,
          count,
          claimed,
        );
        if (!grownBatch) {
          return reject(`pool-exhausted@${describePoolMesh(mesh)}`);
        }
        redirect.set(mesh, grownBatch.mesh);
        batchRedirect.set(sourceBatch, grownBatch);
        claimed.add(grownBatch.mesh);
        continue;
      }
      const grown = this.ensureLampPoolCapacity(runtime, mesh, count, claimed);
      if (!grown) {
        return reject(`pool-exhausted@${describePoolMesh(mesh)}`);
      }
      redirect.set(mesh, grown);
      claimed.add(grown);
    }
    // 第 59 轮：删掉 `atlas-full` 预检。
    // 格子现在可以按需分配、放不下自动扩容，预检会把「还有地方」的情况误判成拒绝；
    // 真到 4096² 上限还放不下时，克隆路径里的 `fail("atlas-no-cell")` 会走事务回滚。

    // 事务快照：增量建模失败时只回滚本次新增，不污染旧 runtime 与全局索引。
    const existed = {
      modelGroup: this.deviceModelGroups.has(device.id),
      mesh: this.deviceMeshes.has(device.id),
      face: this.deviceFaces.has(device.id),
      anchor: this.deviceAnchors.has(device.id),
      sim: runtime.simObjects.has(device.id),
      device: runtime.deviceIds.has(device.id),
      led: runtime.deviceLeds.has(device.id),
      label: runtime.cardLabels.has(device.id),
      lightState: this.boardLightStates.has(device.id),
    };
    const lengths = {
      sockets: runtime.socketPoolInstances.length,
      atlas: runtime.labelAtlas?.instances.length ?? 0,
      batchInstances: runtime.sharedDetailBatches.map((b) => b.instances.length),
      batchIndicators: runtime.sharedDetailBatches.map(
        (b) => b.indicatorInstances.length,
      ),
    };
    const freeCellsBefore = runtime.labelAtlas
      ? [...runtime.labelAtlas.freeCells]
      : [];
    const poolCounts = new Map(
      [...runtime.poolFreeSlots.keys()].map((mesh) => [mesh, mesh.count]),
    );
    const poolFreeBefore = new Map(
      [...runtime.poolFreeSlots].map(([mesh, free]) => [mesh, [...free]]),
    );
    const allocated: DeviceInstanceSlot[] = [];
    let clone: THREE.Object3D | undefined;
    let cloneParent: THREE.Object3D | undefined;
    let anchorClone: THREE.Object3D | undefined;
    /** 第 69 轮：克隆体补出来的轮廓代理（回滚时要一起摘掉）。 */
    let proxyClone: THREE.Object3D | undefined;
    const rollback = (): void => {
      for (const slot of allocated) {
        releasePoolSlot(
          runtime,
          slot.mesh,
          slot.index,
          this.alphaAttributeOf(runtime, slot.mesh),
        );
      }
      for (const [mesh, free] of poolFreeBefore) runtime.poolFreeSlots.set(mesh, free);
      for (const [mesh, count] of poolCounts) mesh.count = count;
      cloneParent?.remove(clone!);
      clone?.traverse((object) => {
        if ((object as THREE.InstancedMesh).isInstancedMesh === true) {
          this.instancedMeshes.delete(object as THREE.InstancedMesh);
        }
      });
      anchorClone?.parent?.remove(anchorClone);
      proxyClone?.parent?.remove(proxyClone);
      const drop = <V>(map: Map<string, V>, key: string, wasPresent: boolean): void => {
        if (!wasPresent) map.delete(key);
      };
      drop(this.deviceModelGroups, device.id, existed.modelGroup);
      drop(this.deviceMeshes, device.id, existed.mesh);
      drop(this.deviceFaces, device.id, existed.face);
      drop(this.deviceAnchors, device.id, existed.anchor);
      drop(this.boardLightStates, device.id, existed.lightState);
      drop(runtime.simObjects, device.id, existed.sim);
      if (!existed.device) runtime.deviceIds.delete(device.id);
      drop(runtime.deviceLeds, device.id, existed.led);
      drop(runtime.cardLabels, device.id, existed.label);
      for (const key of [...runtime.boardLights.keys()]) {
        if (key.startsWith(`${device.id}:`)) runtime.boardLights.delete(key);
      }
      for (const key of [...runtime.lanPoolInstances.keys()]) {
        if (key.startsWith(`${device.id}:`)) runtime.lanPoolInstances.delete(key);
      }
      for (const key of [...runtime.lanSimObjects.keys()]) {
        if (key.startsWith(`${device.id}:`)) runtime.lanSimObjects.delete(key);
      }
      runtime.socketPoolInstances.length = lengths.sockets;
      runtime.sharedDetailBatches.forEach((batch, i) => {
        batch.instances.length = lengths.batchInstances[i] ?? 0;
        batch.indicatorInstances.length = lengths.batchIndicators[i] ?? 0;
      });
      if (runtime.labelAtlas) {
        runtime.labelAtlas.instances.length = lengths.atlas;
        runtime.labelAtlas.freeCells = [...freeCellsBefore];
      }
    };
    const fail = (reason: string): false => {
      rollback();
      return reject(reason);
    };

    const deltaX =
      deviceProjectionX(rack, device) - deviceProjectionX(rack, template);
    // 第 41 轮：增量克隆过去只处理横向 deltaX，**完全没有 Y（U 位）**。
    // 复制/移动一个坞到另一个 U 位时，克隆体会留在模板原来的高度上 ——
    // 这就是"2D 正确、3D 里坞位置不对/叠在一起"的直接原因。
    // 单位必须用 rackUnitMeters(rack)：HD 柜 1U = 2200/74 ≈ 29.73mm。
    const deltaY =
      ((device.position - template.position) / UNITS_PER_U) * rackUnitMeters(rack);
    const yShift = new THREE.Matrix4().makeTranslation(0, deltaY, 0);
    const belongsTo = (object: THREE.Object3D, id: string): boolean => {
      if (object.userData?.simBreakerPivot === true) return true;
      let hit = false;
      object.traverse((child) => {
        if ((child.userData as Record<string, unknown>).deviceId === id) hit = true;
      });
      return hit;
    };
    let parent: THREE.Object3D;
    if (device.rail) {
      // 导轨器件：模板的 railGroup 里可能混有别的器件，只克隆属于模板的那一部分。
      clone = new THREE.Group();
      for (const child of [...sourceGroup.children]) {
        if (belongsTo(child, templateId)) clone.add(child.clone(true));
      }
      if (clone.children.length === 0) {
        const tagged = [...sourceGroup.children].filter((child) =>
          belongsTo(child, templateId),
        ).length;
        return fail(
          `rail-clone-empty:${template.slug ?? ""}:${sourceGroup.children.length}:${tagged}`,
        );
      }
      // 第 70 轮：克隆体必须与模板**平级**，不能挂成模板的子节点。
      // 旧实现 `parent = sourceGroup`（按「多台器件共用一个 railGroup」写的），
      // 但 `buildRailObject()` 给**每台**导轨器件各建一个 railGroup —— 于是复制
      // 出来的空开全成了首个空开的子节点，`tryApplyRailDelta()` 平移首个空开的
      // railGroup 时它们被整组带着走（现象：改首个空开位置，其他空开跟着跑）。
      // 这里继承模板的局部变换后挂到模板的父节点下。
      parent = sourceGroup.parent ?? runtime.lodContent;
      clone.position.copy(sourceGroup.position);
      clone.quaternion.copy(sourceGroup.quaternion);
      clone.scale.copy(sourceGroup.scale);
    } else {
      clone = sourceGroup.clone(true);
      parent = sourceGroup.parent ?? runtime.lodContent;
    }
    clone.position.x += deltaX;
    clone.position.y += deltaY;
    clone.traverse((object) => {
      if (typeof object.userData?.deviceId === "string") {
        object.userData.deviceId = device.id;
      }
    });
    // 第 52 轮：**克隆体必须拥有自己的材质实例**。
    // `Object3D.clone(true)` 只复制引用 —— 模板卡与克隆卡的 Mesh 指向**同一批
    // material 对象**。而拔出动画是直接改 `sim.fadeMaterials` 里材质的 opacity，
    // 于是拔出一张克隆卡，模板卡和所有同样引用这批材质的卡会一起渐隐
    // （用户看到的「拔出动画导致多个板卡隐藏，涉及到非选中的板卡」）。
    // buildRack 里每张卡本来就是独立材质，克隆路径必须保持这个不变量。
    //
    // 第 64 轮（阶段 B）：主体 / detail / 灯 / 网口全部进池或进共享批之后，
    // 这条调用在默认路径下已经**克隆不出任何材质**（返回值恒为空），只剩
    // `?noLanPool=1` / `?noLabelAtlas=1` 两条回退路径还需要它。
    cloneMaterialsForDevice(clone);
    parent.add(clone);
    // 第 70 轮：挂到新父节点后立刻刷新整条链的世界矩阵 —— 下面的
    // `appendDeviceDetailBatches()` 要按 `group.updateMatrixWorld(true)` 算实例
    // 矩阵，父链不刷新会用旧矩阵（导轨器件刚换父节点时最容易踩）。
    clone.updateWorldMatrix(true, true);
    // 第 51 轮：克隆体里的实例化网格也要登记，否则越界守卫看不到它们。
    clone.traverse((object) => {
      if ((object as THREE.InstancedMesh).isInstancedMesh === true) {
        this.instancedMeshes.add(object as THREE.InstancedMesh);
      }
    });
    cloneParent = parent;
    this.deviceModelGroups.set(device.id, clone);
    this.deviceMeshes.set(device.id, clone);
    const face = this.deviceFaces.get(templateId);
    if (face) this.deviceFaces.set(device.id, { ...face });
    const sourceAnchor = this.deviceAnchors.get(templateId);
    if (sourceAnchor?.parent) {
      const anchor = sourceAnchor.clone();
      anchor.position.x += deltaX;
      anchor.position.y += deltaY;
      sourceAnchor.parent.add(anchor);
      anchorClone = anchor;
      this.deviceAnchors.set(device.id, anchor);
    }
    // 第 64 轮（阶段 B）：材质账本已删，只登记 id。
    runtime.deviceIds.add(device.id);
    const led = runtime.deviceLeds.get(templateId);
    if (led) runtime.deviceLeds.set(device.id, led);
    const templateSim = runtime.simObjects.get(templateId);
    if (templateSim) {
      const sim: DeviceSimRuntime = {
        ...templateSim,
        object: clone,
        // 第 52 轮：**不能沿用模板的渐隐材质**。
        // 旧代码 `[...templateSim.fadeMaterials]` 只是数组浅拷贝，里面装的仍是
        // **模板卡自己的材质对象**。拔出动画直接改这些材质的 opacity
        // （见 animateSim / setFadeOpacity），于是拔出克隆卡会把模板卡、
        // 以及所有同样引用这批材质的卡一起渐隐 —— 这就是「拔出动画导致多个
        // 板卡隐藏，涉及到非选中的板卡」。
        // 这里按克隆体自己的 Mesh 重建列表，口径与 buildRack 收尾那段一致。
        fadeMaterials: collectCardFadeMaterials(clone),
        fadeOpacity: 1,
        placeholder: undefined,
        progress: 0,
        from: 0,
        to: 0,
        startedAt: 0,
      };
      if (templateSim.kind === "breaker") {
        const findTagged = (key: string): THREE.Object3D | undefined => {
          let found: THREE.Object3D | undefined;
          clone.traverse((object) => {
            if (!found && object.userData?.[key] === true) found = object;
          });
          return found;
        };
        const pivot = findTagged("simBreakerPivot");
        const base = findTagged("simBreakerBase");
        let indicator = templateSim.indicator;
        clone.traverse((object) => {
          const mesh = object as THREE.Mesh;
          const mat = mesh.material as THREE.MeshStandardMaterial | undefined;
          if (mat?.userData?.simBreakerIndicator === true) indicator = mat;
        });
        if (pivot) sim.object = pivot;
        if (base) sim.basePart = base;
        if (indicator) sim.indicator = indicator;
      }
      runtime.simObjects.set(device.id, sim);
    }

    // 同一模板槽位只分配一个新槽位（indicator 与 detail 会重复引用）。
    const indexMap = new Map<THREE.InstancedMesh, Map<number, number>>();
    const allocFail = (mesh: THREE.InstancedMesh): false => {
      let lampEntries = 0;
      for (const key of runtime.boardLights.keys()) {
        if (key.startsWith(`${templateId}:`)) lampEntries += 1;
      }
      const neededDump = [...needed.entries()]
        .map(([m, c]) => `${describePoolMesh(m)}=${c}`)
        .join(",");
      const poolsDump = runtime.lampPoolMeshes
        .map(
          (m) =>
            `${m.uuid.slice(0, 6)}/cap${m.instanceMatrix.count}/free${
              runtime.poolFreeSlots.get(m)?.length ?? -1
            }`,
        )
        .join(",");
      return fail(
        `slot-alloc-failed@${describePoolMesh(mesh)}` +
          `(free=${runtime.poolFreeSlots.get(targetOf(mesh))?.length ?? -1},` +
          `cap=${targetOf(mesh).instanceMatrix.count},need=${needed.get(mesh) ?? 0},` +
          `lampEntries=${lampEntries},tpl=${templateId.slice(0, 6)},dev=${device.id.slice(0, 6)},` +
          `needed{${neededDump}},pools{${poolsDump}})`,
      );
    };
    const copySlot = (mesh: THREE.InstancedMesh, oldIndex: number): number => {
      // 第 54 轮：槽位分配走 `targetOf()`（可能是扩容出来的溢出池），
      // 但矩阵 / 颜色 / alpha 仍然从**模板所在的池**按 oldIndex 读。
      const target = targetOf(mesh);
      let perMesh = indexMap.get(target);
      if (!perMesh) {
        perMesh = new Map();
        indexMap.set(target, perMesh);
      }
      const mapped = perMesh.get(oldIndex);
      if (mapped !== undefined) return mapped;
      const index = allocatePoolSlot(runtime, target);
      if (index < 0) return -1;
      allocated.push({ mesh: target, index });
      perMesh.set(oldIndex, index);
      // 槽位矩阵要按新设备的 U 位平移；否则坞内的卡、灯、导轨全部停在
      // 模板原来的高度（视觉上就是"坞搬走了，零件还留在原地"）。
      const copied = this.instanceMatrixAt(mesh, oldIndex);
      if (deltaY !== 0) copied.premultiply(yShift);
      target.setMatrixAt(index, copied);
      const colour = this.instanceColourAt(mesh, oldIndex);
      if (colour && target.instanceColor) target.setColorAt(index, colour);
      const sourceAlpha = this.alphaAttributeOf(runtime, mesh);
      const targetAlpha = this.alphaAttributeOf(runtime, target);
      if (sourceAlpha && targetAlpha) {
        targetAlpha.setX(index, sourceAlpha.getX(oldIndex));
      }
      // 第 65 轮：`instancedDeviceIds` 是**按实例下标索引**的拾取映射。
      // 旧实现只在 `appendShellInstances` 里写对过；克隆路径漏写，导致复制 /
      // 跨柜搬运出来的设备机身点不动（只有带 `userData.deviceId` 的独立 Mesh
      // —— 比如空开拨杆 —— 还能点中），正是用户报的「点击范围只覆盖拨杆」。
      const ids = target.userData.instancedDeviceIds as string[] | undefined;
      if (ids) ids[index] = device.id;
      return index;
    };
    const commit = (mesh: THREE.InstancedMesh): void => {
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      const alpha = this.alphaAttributeOf(runtime, mesh);
      if (alpha) alpha.needsUpdate = true;
    };

    for (const [key, light] of runtime.boardLights) {
      if (!key.startsWith(`${templateId}:`) || light.kind !== "instance") continue;
      const index = copySlot(light.mesh, light.index);
      if (index < 0) return allocFail(light.mesh);
      const lampMesh = targetOf(light.mesh);
      commit(lampMesh);
      const suffix = key.slice(templateId.length + 1);
      runtime.boardLights.set(`${device.id}:${suffix}`, {
        ...light,
        // 第 54 轮：槽位可能落在扩容出来的溢出池里，账本必须记**实际**的 mesh。
        mesh: lampMesh,
        index,
        parent: clone,
        // 第 52 轮：**必须改写 deviceId**。
        // 旧代码只 `{...light}`，克隆出来的灯仍然挂着模板卡的 deviceId，于是：
        //   ① `updatePooledLights()` 用 `deviceId` 反查「权威父组」
        //      （`this.deviceModelGroups.get(light.deviceId)`），把克隆卡的 18 颗灯
        //      全部重新绑回模板卡 → 克隆卡面板上**一颗灯都没有**，灯全画在原卡上；
        //   ② 灯的显隐跟着 `runtime.simObjects.get(light.deviceId)`，
        //      模板卡一拔出，所有克隆卡的灯一起消失 —— 即「拔出动画牵连非选中板卡」；
        //   ③ `collectDeviceInstanceSlots()` 按 `light.deviceId` 记账，
        //      克隆卡的灯槽位被记到模板卡名下（模板卡 lamps 18→36→54），
        //      后续删除模板卡会把克隆卡的灯一起置零。
        deviceId: device.id,
        baseColour: light.baseColour.clone(),
        currentColour: light.currentColour.clone(),
        blinkHz: 0,
        blinkOn: undefined,
      });
    }
    // —— 网线头 ——
    // 第 53 轮：**网线头的状态载体不能退化成整张卡组**。
    // 池模式（默认）下 buildRack 建的 `cableGroup` 只是一个游离的 Object3D，
    // 从来没有 `parent.add()` 进场景图，所以 `clone.traverse` 永远找不到它；
    // 旧代码 `object: cable ?? clone` 于是把**整张克隆卡**当成了网线头载体：
    //   · `updateLanPoolInstances()` 用 `sim.object.position.z - lanBaseZ(0)`
    //     算网线头位移，而板卡拔出动画正好会改这个 z ——
    //     用户看到的就是「拔出板卡动画触发了 LAN 拔出动画」；
    //   · 反过来，一次 LAN 插拔会 `sim.object.visible = ...` / 改 z，
    //     直接把整张卡隐藏或挪走。
    // 这里按 buildRack 的口径给克隆卡新建一个独立载体。
    const cloneLanSim = (
      port: string,
      templateLan: DeviceSimRuntime,
      poolInstances: LanPoolInstance[],
    ): void => {
      const plugged = device.simLan?.[port] !== false;
      const baseZ =
        (templateLan.object.userData.lanBaseZ as number | undefined) ?? 0;
      let cable: THREE.Object3D | undefined;
      clone.traverse((object) => {
        if (!cable && object.userData?.lanPort === port) cable = object;
      });
      let carrier: THREE.Object3D;
      let fadeMaterials: THREE.Material[];
      if (cable) {
        // 独立 Mesh 路径（`?noLanPool=1`）：克隆体里确实带着网线头，
        // 但它的材质已经由 cloneMaterialsForDevice() 换成独立实例，
        // 渐隐列表必须重新收集，不能沿用模板那份数组引用。
        carrier = cable;
        carrier.userData.lanBaseZ = baseZ;
        carrier.position.z = baseZ;
        fadeMaterials = collectLanFadeMaterials(carrier);
      } else {
        carrier = new THREE.Object3D();
        carrier.userData.lanCable = true;
        carrier.userData.lanPort = port;
        carrier.userData.lanBaseZ = baseZ;
        // 初始 z 必须与基准一致，否则首次动画前会被当作「已拔出 baseZ 距离」。
        carrier.position.z = baseZ;
        fadeMaterials = [];
      }
      carrier.visible = plugged;
      runtime.lanSimObjects.set(`${device.id}:${port}`, {
        kind: "lan",
        object: carrier,
        fadeMaterials,
        faceSign: templateLan.faceSign,
        progress: plugged ? 0 : 1,
        from: plugged ? 0 : 1,
        to: plugged ? 0 : 1,
        startedAt: 0,
        duration: templateLan.duration,
      });
      // copySlot 拷的是**模板口**的逐实例 alpha；新卡按自己的 simLan 覆写。
      const alpha = plugged ? 1 : 0;
      for (const instance of poolInstances) {
        instance.alphaAttribute.setX(instance.index, alpha);
        instance.alphaAttribute.needsUpdate = true;
      }
    };

    for (const [key, instances] of runtime.lanPoolInstances) {
      if (!key.startsWith(`${templateId}:`)) continue;
      const port = key.slice(templateId.length + 1);
      const next: LanPoolInstance[] = [];
      for (const old of instances) {
        const index = copySlot(old.mesh, old.index);
        if (index < 0) return allocFail(old.mesh);
        const target = targetOf(old.mesh);
        commit(target);
        next.push({ ...old, mesh: target, index, parent: clone });
      }
      runtime.lanPoolInstances.set(`${device.id}:${port}`, next);
      const templateLan = runtime.lanSimObjects.get(key);
      if (templateLan) cloneLanSim(port, templateLan, next);
    }
    // `?noLanPool=1` 的独立 Mesh 路径：池实例表是空的，上面的循环不会跑到，
    // 但模板的网线头确实在克隆体里，这里补建状态载体。
    for (const key of [...runtime.lanSimObjects.keys()]) {
      if (!key.startsWith(`${templateId}:`)) continue;
      const port = key.slice(templateId.length + 1);
      if (runtime.lanSimObjects.has(`${device.id}:${port}`)) continue;
      const templateLan = runtime.lanSimObjects.get(key);
      if (templateLan) cloneLanSim(port, templateLan, []);
    }
    for (const old of runtime.socketPoolInstances) {
      if (old.deviceId !== templateId) continue;
      const index = copySlot(old.mesh, old.index);
      if (index < 0) return allocFail(old.mesh);
      const target = targetOf(old.mesh);
      commit(target);
      runtime.socketPoolInstances.push({
        ...old,
        mesh: target,
        index,
        parent: clone,
        deviceId: device.id,
      });
    }
    for (const batch of runtime.sharedDetailBatches) {
      // 第 57 轮：槽位不够时实例记录必须写进**重定向后的批**，否则新实例的
      // 矩阵 / alpha 永远不会被 updateSharedDetailInstances 重算。
      const targetBatch = batchRedirect.get(batch) ?? batch;
      for (const old of batch.instances) {
        if (old.deviceId !== templateId) continue;
        const index = copySlot(batch.mesh, old.index);
        if (index < 0) return allocFail(batch.mesh);
        commit(targetOf(batch.mesh));
        targetBatch.instances.push({
          ...old,
          index,
          parent: clone,
          localMatrix: old.localMatrix.clone(),
          centreOffset: old.centreOffset.clone(),
          deviceId: device.id,
        });
      }
      for (const old of batch.indicatorInstances) {
        if (old.deviceId !== templateId) continue;
        const index = indexMap.get(targetOf(batch.mesh))?.get(old.index);
        if (index !== undefined) {
          targetBatch.indicatorInstances.push({ deviceId: device.id, index });
        }
      }
    }

    // —— 文字图集 ——
    // 第 53 轮：**按模板 cellKey 分组**，不再「所有实例共用一个新格子」。
    // 旧代码只 pop 一个空闲格子，然后把模板的**全部**图集实例（灯标签 / 端口标签 /
    // 汇总标注）都指向它 —— 灯标签和端口标签的 UV 尺寸与汇总标注完全不同，
    // 于是它们的四边形采样到了错误的纹理区域，用户看到的就是
    // 「复制整坞后文字贴图纹理错误」。
    // 现在的口径：
    //   · lights / port 这类**静态标签**内容与模板完全一致 → 直接共享模板的格子，
    //     不占新格子、不重画（删除时按引用计数归还，见 removeDevice）；
    //   · summary 会随灯态重绘 → 必须独占一个新格子。
    const atlas = runtime.labelAtlas;
    const templateLabel = runtime.cardLabels.get(templateId);
    if (atlas && templateLabel) {
      const templateInstances = atlas.instances.filter(
        (instance) => instance.deviceId === templateId,
      );
      if (templateInstances.length === 0) return fail("atlas-no-template-instance");
      // 汇总标注的格子**不能靠 `summary:${templateId}` 这个 key 认**：
      // 克隆卡的汇总实例指向的是 `__spare:N` 预留格子，拿克隆卡当模板时
      // 这个 key 对不上，整组就被漏掉（表现为 atlas-no-summary-instance → 退整柜重建）。
      // `cardLabels` 里记录的 `cell` 才是权威来源。
      const summaryKey = templateLabel.cell?.key ?? `summary:${templateId}`;
      const groups = new Map<string, LabelAtlasInstance[]>();
      for (const instance of templateInstances) {
        const key = instance.cellKey ?? summaryKey;
        const list = groups.get(key);
        if (list) list.push(instance);
        else groups.set(key, [instance]);
      }

      let summaryCell: LabelAtlasCell | null = null;
      let summaryCanvas: HTMLCanvasElement | null = null;
      for (const [templateCellKey, list] of groups) {
        let targetCell: LabelAtlasCell;
        if (templateCellKey === summaryKey) {
          // 第 44 轮：源像素优先取模板**图集 cell 里的 canvas**（那是真正渲染出去的
          // 内容），而不是 `templateLabel.canvas` —— 后者在某些路径下尺寸会变成 0，
          // 一旦按 0 宽新建 canvas，新卡就是空白，而且 0 宽会沿着复制链继续传染。
          const sourceCanvas =
            atlas.cells.get(templateCellKey)?.canvas ??
            templateLabel.cell?.canvas ??
            templateLabel.canvas;
          const canvas = document.createElement("canvas");
          canvas.width = sourceCanvas.width || CARD_LABEL_W;
          canvas.height = sourceCanvas.height || CARD_LABEL_H;
          const ctx = canvas.getContext("2d");
          if (ctx && sourceCanvas.width > 0) {
            ctx.drawImage(sourceCanvas, 0, 0);
            ctx.font = `${Math.round(canvas.height * 0.16)}px sans-serif`;
            ctx.fillStyle = "#ffffff";
            ctx.textAlign = "center";
            ctx.fillText(device.label, canvas.width / 2, canvas.height * 0.9);
          }
          // 第 59 轮：预留格子用完就**按需分配**（放不下自动扩容），
          // 不再 `atlas-no-cell` → 退整柜重建。
          // 第 60 轮：取空闲格子必须走 `takeFreeAtlasCell` —— 它会把格子从旧 key
          // 摘掉改挂到新 key，否则同内容的新卡会认领到这个已被汇总改写的格子。
          const summaryKeyForDevice = `summary:${device.id}`;
          const cell =
            takeFreeAtlasCell(atlas, summaryKeyForDevice) ??
            allocAtlasCell(atlas, summaryKeyForDevice, canvas);
          if (!cell) return fail("atlas-no-cell");
          // 汇总标注会随灯态重绘，必须独占格子并换成自己的 canvas。
          // （`allocAtlasCell` 命中已有 key 时不会换 canvas，所以这里无条件覆盖。）
          cell.canvas = canvas;
          paintLabelAtlasCell(atlas, cell);
          summaryCell = cell;
          summaryCanvas = canvas;
          targetCell = cell;
        } else {
          const cell = atlas.cells.get(templateCellKey);
          if (!cell) return fail("atlas-missing-template-cell");
          targetCell = cell;
        }
        for (const oldInstance of list) {
          const index = copySlot(atlas.mesh, oldInstance.index);
          if (index < 0) return allocFail(atlas.mesh);
          atlas.uvAttribute.set(
            [targetCell.u, targetCell.v, targetCell.du, targetCell.dv],
            index * 4,
          );
          atlas.instances.push({
            index,
            parent: clone,
            localMatrix: oldInstance.localMatrix.clone(),
            deviceId: device.id,
            // cellKey 必须跟着**实际采样到的格子**走：
            // 共享标签指向模板格子，汇总标注指向新格子。删除设备时按引用计数归还。
            cellKey: targetCell.key,
          });
        }
      }
      atlas.uvAttribute.needsUpdate = true;
      commit(atlas.mesh);
      if (!summaryCell || !summaryCanvas) return fail("atlas-no-summary-instance");
      if (import.meta.env.DEV && runtime.cardLabels.has(device.id)) {
        console.warn(
          "[rack3d] cardLabel 被覆盖",
          device.id,
          new Error().stack?.split("\n").slice(1, 4).join(" | "),
        );
      }
      runtime.cardLabels.set(device.id, {
        ...templateLabel,
        canvas: summaryCanvas,
        atlas,
        cell: summaryCell,
        // 继承模板的灯态签名：否则下一次 setBoardLight 会认为"需要重画"，
        // 在没有灯态数据的情况下清空它。
        sig: templateLabel.sig,
      });
    } else if (templateLabel?.mesh) {
      // 第 54 轮：**模板用的是独立平面标签**（从零建模出来的设备，或者图集打不下
      // 时走了 createLegacyLabelPlane 兜底）。旧代码在 `runtime.labelAtlas` 为 null
      // 时整个图集块被跳过，克隆卡因此**一个文字都没有** ——
      // 「复制从零建模出来的板卡没有文字」就是这个。
      //
      // `Object3D.clone(true)` 已经把模板的标签平面一起深拷贝进克隆体了，
      // `cloneMaterialsForDevice()` 也给过它独立材质；这里只需要把**纹理**换成
      // 克隆卡自己的 canvas，否则两张卡共用一张画布，灯态重绘会互相覆盖。
      const sourceKey = `summary:${templateId}`;
      let plane: THREE.Mesh | undefined;
      clone.traverse((object) => {
        const mesh = object as THREE.Mesh;
        if (!plane && mesh.isMesh && mesh.userData?.labelKey === sourceKey) {
          plane = mesh;
        }
      });
      if (plane) {
        const sourceCanvas = templateLabel.canvas;
        const canvas = document.createElement("canvas");
        canvas.width = sourceCanvas.width || CARD_LABEL_W;
        canvas.height = sourceCanvas.height || CARD_LABEL_H;
        const ctx = canvas.getContext("2d");
        if (ctx && sourceCanvas.width > 0) {
          ctx.drawImage(sourceCanvas, 0, 0);
          ctx.font = `${Math.round(canvas.height * 0.16)}px sans-serif`;
          ctx.fillStyle = "#ffffff";
          ctx.textAlign = "center";
          ctx.fillText(device.label, canvas.width / 2, canvas.height * 0.9);
        }
        const texture = new THREE.CanvasTexture(canvas);
        texture.colorSpace = THREE.SRGBColorSpace;
        texture.anisotropy = 4;
        const material = (plane as THREE.Mesh).material as THREE.MeshBasicMaterial;
        if (material && !Array.isArray(material)) {
          material.map = texture;
          material.needsUpdate = true;
        }
        if (import.meta.env.DEV && runtime.cardLabels.has(device.id)) {
          console.warn(
            "[rack3d] cardLabel 被覆盖",
            device.id,
            new Error().stack?.split("\n").slice(1, 4).join(" | "),
          );
        }
        runtime.cardLabels.set(device.id, {
          ...templateLabel,
          mesh: plane,
          canvas,
          texture,
          atlas: null,
          cell: null,
          sig: templateLabel.sig,
        });
      }
    }

    // 第 58 轮：克隆体里的主体已经是一个**轮廓代理**（模板建柜时就摘掉了真 Mesh），
    // 这里只补一条实例记录 —— 颜色沿用模板当前色，主题切换照旧从 dataColour 折算。
    {
      let shellCarrier: THREE.Object3D | null = null;
      clone.traverse((object) => {
        if (!shellCarrier && object.userData?.shellCarrier === true) {
          shellCarrier = object;
        }
      });
      const templateShell = this.findShellInstance(runtime, templateId);
      if (shellCarrier && templateShell) {
        this.appendShellInstances(runtime, rack.id, [
          {
            deviceId: device.id,
            carrier: shellCarrier,
            colour: templateShell.currentColour.clone(),
            dataColour: templateShell.dataColour?.clone() ?? null,
          },
        ]);
      }
    }

    // 第 57 轮：模板已经合过批时克隆体里只剩交互件 / 标签，这里是 no-op；
    // 模板没合过批（例如整柜重建里的旧设备）时补上。
    this.appendDeviceDetailBatches(runtime, rack.id, device.id, false);
    // 第 69 轮：模板的 `deviceMeshes` 若是**独立轮廓代理**（挂在 lodContent 下、
    // 不在模型组里），`sourceGroup.clone(true)` 克隆出来的层级就是空的 ——
    // `focusDevice()` / 选中描边都用 `Box3.setFromObject(deviceMeshes.get(id))`，
    // 空盒会让聚焦直接失效（现象：复制已插板卡的板卡坞后，点副本里的板卡
    // 选中了但镜头不动）。`appendDeviceDetailBatches` 的兜底只在 `batched > 0`
    // 时才跑，克隆体继承的是模板**已经合空**的层级（batched === 0），这里补上。
    proxyClone =
      this.cloneTemplateOutlineProxy(
        runtime,
        device.id,
        templateId,
        deltaX,
        deltaY,
      ) ?? undefined;
    runtime.deviceSlots = collectDeviceInstanceSlots(runtime);
    this.syncIncrementalPools(runtime);
    return true;
  }

  /**
   * 第 69 轮：给增量克隆出来、对象层级为空（包围盒为空）的设备补一个轮廓代理。
   *
   * 只在克隆体的 `deviceMeshes` 登记对象取不到任何几何时才动手；模板自己的
   * 登记对象就是模型组时（`deviceMeshes === deviceModelGroups`）说明模板本来就
   * 靠组里的真实 Mesh 出包围盒，克隆体已经继承，无需补。
   *
   * 返回新建的代理对象（没有需要补的返回 null），调用方负责在事务回滚时移除。
   */
  private cloneTemplateOutlineProxy(
    runtime: RackRuntime,
    deviceId: string,
    templateId: string,
    deltaX: number,
    deltaY: number,
  ): THREE.Object3D | null {
    const entry = this.deviceMeshes.get(deviceId);
    if (entry) {
      entry.updateWorldMatrix(true, true);
      if (!new THREE.Box3().setFromObject(entry).isEmpty()) return null;
    }
    const templateEntry = this.deviceMeshes.get(templateId);
    if (!templateEntry) return null;
    if (templateEntry === this.deviceModelGroups.get(templateId)) return null;
    const source = templateEntry as THREE.Mesh;
    if (source.isMesh !== true || !source.geometry) return null;
    source.updateMatrix();
    const proxy = new THREE.Mesh(source.geometry, source.material);
    proxy.applyMatrix4(source.matrix);
    proxy.position.x += deltaX;
    proxy.position.y += deltaY;
    proxy.castShadow = false;
    proxy.receiveShadow = false;
    // 代理不参与拾取：真正的点击目标在实例批里。
    proxy.raycast = () => {};
    proxy.layers.set(PROXY_IDLE_LAYER);
    proxy.userData = {
      rackId: runtime.id,
      deviceId,
      instanceOutlineProxy: true,
    };
    (source.parent ?? runtime.lodContent).add(proxy);
    this.deviceMeshes.set(deviceId, proxy);
    return proxy;
  }

  /** 读取实例矩阵副本，供模板槽位复制到新槽位。 */
  private instanceMatrixAt(
    mesh: THREE.InstancedMesh,
    index: number,
  ): THREE.Matrix4 {
    const matrix = new THREE.Matrix4();
    mesh.getMatrixAt(index, matrix);
    return matrix;
  }

  private instanceColourAt(
    mesh: THREE.InstancedMesh,
    index: number,
  ): THREE.Color | null {
    if (!mesh.instanceColor) return null;
    const colour = new THREE.Color();
    mesh.getColorAt(index, colour);
    return colour;
  }

  /** 增量增删后统一刷新共享池，口径与快速路径一致。 */
  private syncIncrementalPools(runtime: RackRuntime): void {
    this.refreshRuntimePools(runtime);
    this.markDirty();
  }

  /**
   * 删除设备：按账本把实例槽位置零并归还，不 dispose 任何 GPU 对象。
   */
  private releaseDevice(runtime: RackRuntime, deviceId: string): void {
    const slots = runtime.deviceSlots.get(deviceId);
    if (slots) {
      for (const slot of slots.detail) {
        releasePoolSlot(runtime, slot.mesh, slot.index);
      }
      for (const slot of slots.lamps) {
        // 第 61 轮：归还灯槽位时把 alpha 也清零，避免下一个占用者继承残留透明度。
        releasePoolSlot(
          runtime,
          slot.mesh,
          slot.index,
          this.alphaAttributeOf(runtime, slot.mesh),
        );
      }
      for (const slot of slots.lan) {
        releasePoolSlot(runtime, slot.mesh, slot.index);
      }
      for (const slot of slots.sockets) {
        releasePoolSlot(
          runtime,
          slot.mesh,
          slot.index,
          this.alphaAttributeOf(runtime, slot.mesh),
        );
      }
      for (const slot of slots.placeholders) {
        releasePoolSlot(runtime, slot.mesh, slot.index);
      }
      for (const slot of slots.atlas) {
        releasePoolSlot(runtime, slot.mesh, slot.index, runtime.labelAtlas?.alphaAttribute);
      }
    }
    for (const batch of runtime.sharedDetailBatches) {
      // 第 65 轮：删设备必须**归还 detail 批槽位并清掉拾取映射**。
      // 旧实现只把 `batch.instances` 里的记录过滤掉，槽位既没归还（泄漏，复制
      // 几次就把批撑满）、矩阵也没隐藏（残影），`instancedDeviceIds[index]` 还
      // 留着已删设备的 id —— 之后这块「空槽」被新设备复用时，射线会把它认成
      // 那台已经不存在的设备。
      const ids = batch.mesh.userData.instancedDeviceIds as string[] | undefined;
      const owned = [
        ...batch.instances.filter((instance) => instance.deviceId === deviceId),
        ...batch.indicatorInstances.filter(
          (instance) => instance.deviceId === deviceId,
        ),
      ];
      for (const instance of owned) {
        releasePoolSlot(runtime, batch.mesh, instance.index, batch.alphaAttribute);
        if (ids) ids[instance.index] = "";
      }
      batch.instances = batch.instances.filter(
        (instance) => instance.deviceId !== deviceId,
      );
      batch.indicatorInstances = batch.indicatorInstances.filter(
        (instance) => instance.deviceId !== deviceId,
      );
    }
    for (const key of runtime.boardLights.keys()) {
      if (key.startsWith(`${deviceId}:`)) runtime.boardLights.delete(key);
    }
    for (const key of runtime.lanPoolInstances.keys()) {
      if (key.startsWith(`${deviceId}:`)) runtime.lanPoolInstances.delete(key);
    }
    for (const key of runtime.lanSimObjects.keys()) {
      if (key.startsWith(`${deviceId}:`)) runtime.lanSimObjects.delete(key);
    }
    runtime.socketPoolInstances = runtime.socketPoolInstances.filter(
      (instance) => instance.deviceId !== deviceId,
    );
    if (runtime.placeholderPool) {
      runtime.placeholderPool.instances = runtime.placeholderPool.instances.filter(
        (instance) => instance.deviceId !== deviceId,
      );
    }
    if (runtime.labelAtlas) {
      // 第 53 轮：格子现在**可以被多个实例共享**（克隆卡的灯标签 / 端口标签直接
      // 指向模板的格子），所以归还必须按引用计数：只有最后一个使用者被删掉时
      // 才把格子放回 freeCells，否则删掉模板卡会把克隆卡的文字一起抹掉。
      const removed = runtime.labelAtlas.instances.filter(
        (instance) => instance.deviceId === deviceId,
      );
      runtime.labelAtlas.instances = runtime.labelAtlas.instances.filter(
        (instance) => instance.deviceId !== deviceId,
      );
      const stillUsed = new Set<string>();
      for (const instance of runtime.labelAtlas.instances) {
        if (instance.cellKey) stillUsed.add(instance.cellKey);
      }
      for (const instance of removed) {
        const key = instance.cellKey;
        if (!key || stillUsed.has(key)) continue;
        if (!runtime.labelAtlas.freeCells.includes(key)) {
          runtime.labelAtlas.freeCells.push(key);
        }
      }
    }
    // DEV 埋点：卡标签被删掉后若没有重新画，卡片就会变成"有面板、没文字"。
    // 出现这种症状时打开控制台看这条，就能知道是哪个 id 在什么栈上被回收了。
    if (import.meta.env.DEV && runtime.cardLabels.has(deviceId)) {
      console.warn(
        "[rack3d] cardLabel 被回收",
        deviceId,
        new Error().stack?.split("\n").slice(2, 5).join(" | "),
      );
    }
    runtime.simObjects.delete(deviceId);
    runtime.cardLabels.delete(deviceId);
    runtime.deviceIds.delete(deviceId);
    // 第 58 轮：主体实例槽位也要归还，否则删卡后槽位泄漏、复制几次就开溢出批。
    this.releaseShellDevice(runtime, deviceId);
    runtime.deviceLeds.delete(deviceId);
    runtime.deviceSlots.delete(deviceId);
    this.boardLightStates.delete(deviceId);
    const group = this.deviceModelGroups.get(deviceId);
    group?.parent?.remove(group);
    this.deviceModelGroups.delete(deviceId);
    // 第 69 轮：轮廓代理是**独立对象**（挂在 lodContent 下，不在模型组里），
    // 只删 map 条目会把它留在场景图里成为孤儿。整柜重建时随 group 一起回收，
    // 增量删除必须显式摘掉。
    const outlineEntry = this.deviceMeshes.get(deviceId);
    if (outlineEntry && outlineEntry !== group) {
      outlineEntry.parent?.remove(outlineEntry);
    }
    this.deviceMeshes.delete(deviceId);
    this.deviceFaces.delete(deviceId);
    const anchor = this.deviceAnchors.get(deviceId);
    anchor?.parent?.remove(anchor);
    this.deviceAnchors.delete(deviceId);
  }

  /**
   * 整柜增删快速路径：复制 / 删除机柜时只构建或移除变化的 RackRuntime，
   * 其余机柜的 Mesh / Material / InstancedMesh / 图集纹理保持原对象。
   *
   * 只在柜序未重排（旧序列是新序列的子序列）时接受，避免跨柜排序变化
   * 需要逐柜重排时走这里造成位置错乱。失败仍回退 scoped / 全量重建。
   */
  private tryApplyRackDelta(
    racks: RackSceneRack[],
    options: RackSceneOptions,
  ): boolean {
    const reject = (reason: string): false => {
      this.rackDeltaReject = reason;
      this.noteReject(`rackDelta:${reason}`);
      return false;
    };
    if (this.disposed || this.racks.length === 0) return reject("no-runtime");
    const oldIds = this.racks.map((runtime) => runtime.id);
    const newIds = racks.map((rack) => rack.id);
    if (newIds.length === oldIds.length) return reject("no-count-change");
    if (new Set(oldIds).size !== oldIds.length || new Set(newIds).size !== newIds.length) {
      return reject("duplicate-rack-id");
    }
    const isSubsequence = (small: string[], large: string[]): boolean => {
      let cursor = 0;
      for (const id of large) {
        if (id === small[cursor]) cursor += 1;
        if (cursor === small.length) return true;
      }
      return small.length === 0;
    };

    const removing = newIds.length < oldIds.length;
    if (!removing && newIds.length !== oldIds.length + 1) {
      return reject("rack-count-jump");
    }
    if (removing && newIds.length !== oldIds.length - 1) {
      return reject("rack-count-jump");
    }
    const retainedIds = removing ? newIds : oldIds;
    const changedIds = removing ? oldIds : newIds;
    if (!isSubsequence(retainedIds, changedIds)) return reject("rack-order-changed");

    if (options.activeRackId !== undefined) {
      this.activeRackId = options.activeRackId;
    }

    if (removing) {
      const removedId = changedIds.find((id) => !retainedIds.includes(id));
      if (!removedId) return reject("no-removed-rack");
      const index = this.racks.findIndex((runtime) => runtime.id === removedId);
      if (index < 0) return reject("removed-runtime-missing");
      const oldRack = this.lastSceneRacks[index];
      const runtime = this.racks[index]!;
      this.disposeRuntimes(
        [runtime],
        (oldRack?.devices ?? []).map((device) => device.id),
        [removedId],
        false,
      );
      this.racks.splice(index, 1);
    } else {
      const addedId = changedIds.find((id) => !retainedIds.includes(id));
      if (!addedId) return reject("no-added-rack");
      const newRack = racks.find((rack) => rack.id === addedId);
      if (!newRack) return reject("added-rack-missing");
      const index = newIds.indexOf(addedId);
      const runtime = this.buildRack(newRack, true);
      for (const device of newRack.devices) {
        const key = `${newRack.id}:${device.id}`;
        this.ecs.getOrCreate(key, EntityKind.Static);
        const anchor = this.deviceAnchors.get(device.id);
        this.ecs.setTransform(
          key,
          deviceProjectionX(newRack, device),
          anchor?.position.y ?? 0,
          anchor?.position.z ?? 0,
        );
        for (const port of Object.keys(device.simLan ?? {})) {
          this.ecs.getOrCreate(`${key}:lan:${port}`, EntityKind.Lan);
        }
      }
      this.updateSharedDetailInstances(runtime);
      this.updateLabelAtlasInstances(runtime);
      this.updatePooledLights(runtime);
      this.updateSocketPoolInstances(runtime);
      this.updateLanPoolInstances(runtime);
      this.updatePlaceholderPoolInstances(runtime);
      this.updateShellInstances(runtime);
      this.registerProjectionSlots(runtime);
      this.racks.splice(index, 0, runtime);
      this.root.add(runtime.group);
      if (this.activeRackId === newRack.id) this.highlightRack(runtime, true);
    }

    this.lastSceneRacks = cloneSceneRacks(racks);
    this.lastSceneDevices = racks.flatMap((rack) => rack.devices);
    this.layoutRackRuntimes();
    this.sceneWidth = Math.max(
      this.racks.reduce((sum, item) => sum + item.rackWidthM + BAY_GAP_M, 0) -
        BAY_GAP_M,
      0.5,
    );
    this.sceneHeight = Math.max(
      ...racks.map((rack) => rackHeightMeters(rack)),
      0.5,
    );
    this.applyTheme();
    this.setRenderMode(this.renderMode);
    this.refreshSelection();
    this.restoreDoors();
    this.rackDeltaCount += 1;
    this.rackDeltaReject = "";
    this.lastSetRacksFastPath = true;
    this.markDirty();
    // 新柜的材质是全新实例，且它不在 warmedRackIds 里；这里补一次预热
    // 只会编译这一台柜（增量），不会把整排机柜重来一遍。
    void this.warmPipelines();
    return true;
  }

  /**
   * 单柜 scoped rebuild：只替换受影响的 RackRuntime，其他机柜的 Mesh /
   * Material / InstancedMesh / 图集纹理保持原对象，不再随一次复制全场景 dispose。
   * 这是设备级增量失败时的兜底层。
   */
  private tryApplyRackScopedRebuild(
    racks: RackSceneRack[],
    options: RackSceneOptions,
  ): boolean {
    if (this.disposed || this.racks.length === 0) return false;
    if (this.lastSceneRacks.length !== racks.length) return false;

    const changed: number[] = [];
    for (let i = 0; i < racks.length; i += 1) {
      const oldRack = this.lastSceneRacks[i];
      const newRack = racks[i];
      if (!oldRack || !newRack || oldRack.id !== newRack.id) return false;
      if (projectionStableRackKey(oldRack) !== projectionStableRackKey(newRack)) {
        changed.push(i);
      }
    }
    // 多个机柜同时变化仍走全量路径，避免单柜路径叠加导致状态不一致。
    if (changed.length !== 1) return false;

    const index = changed[0]!;
    const oldRack = this.lastSceneRacks[index]!;
    const newRack = racks[index]!;
    const oldRuntime = this.racks[index]!;
    if (options.activeRackId !== undefined) {
      this.activeRackId = options.activeRackId;
    }

    // 单柜路径先只摘除场景引用，不 dispose GPU 对象：
    // 共享批材质按 rackId 缓存且 uuid 稳定，过早 dispose 会让 WebGPU 节点缓存
    // 继续引用已释放的纹理，表现为后续每帧 Textures.get 的 WeakMap 异常。
    this.disposeRuntimes(
      [oldRuntime],
      oldRack.devices.map((device) => device.id),
      [oldRuntime.id],
      false,
    );
    this.racks.splice(index, 1);

    const runtime = this.buildRack(newRack, true);
    for (const device of newRack.devices) {
      const key = `${newRack.id}:${device.id}`;
      this.ecs.getOrCreate(key, EntityKind.Static);
      const anchor = this.deviceAnchors.get(device.id);
      this.ecs.setTransform(
        key,
        deviceProjectionX(newRack, device),
        anchor?.position.y ?? 0,
        anchor?.position.z ?? 0,
      );
      for (const port of Object.keys(device.simLan ?? {})) {
        this.ecs.getOrCreate(`${key}:lan:${port}`, EntityKind.Lan);
      }
    }
    // 第 45 轮：这里先不要写实例矩阵 —— 此刻 `runtime.group` 还没 add 进 root，
    // `layoutRackRuntimes()` 也还没跑，`lodContent.matrixWorld` 不是最终值。
    // 用这份"尚未布局"的世界矩阵去算 `inverse(contentRoot) × parentWorld …`，
    // 整批实例会整体偏移（实测偏移 67U，坞被画到柜底以下）。
    // 改为在 layoutRackRuntimes() 之后统一重算一次。
    this.registerProjectionSlots(runtime);
    if (this.activeRackId === newRack.id) this.highlightRack(runtime, true);

    this.racks.splice(index, 0, runtime);
    this.root.add(runtime.group);
    this.lastSceneRacks = cloneSceneRacks(racks);
    this.lastSceneDevices = racks.flatMap((rack) => rack.devices);
    this.layoutRackRuntimes();
    // 布局完成、group 已在 root 下，此刻世界矩阵才是最终值，再写实例矩阵。
    this.refreshRuntimePools(runtime);
    this.sceneWidth = Math.max(
      this.racks.reduce((sum, item) => sum + item.rackWidthM + BAY_GAP_M, 0) -
        BAY_GAP_M,
      0.5,
    );
    this.sceneHeight = Math.max(
      ...racks.map((rack) => rackHeightMeters(rack)),
      0.5,
    );

    this.applyTheme();
    this.setRenderMode(this.renderMode);
    this.refreshSelection();
    this.restoreDoors();
    this.rackRebuildCount += 1;
    this.lastSetRacksFastPath = false;
    this.markDirty();
    // 单柜重建不重新预热：新增的只是少量同类型材质，WebGPU 管线缓存命中率高，
    // 实测重建到可见约 250ms。整柜重编译要 700ms+，反而把"复制一个坞"拖慢。
    return true;
  }

  /**
   * 多页签切换入口。切走时只把整套场景从画面摘下并暂存，切回命中缓存则
   * 直接挂回原 GPU 对象，不再走 clearRacks() → buildRack() 的百毫秒级重建。
   */
  beginLayoutSwitch(layoutId: string): boolean {
    if (this.disposed) return false;
    const nextKey = layoutId || "";
    if (nextKey === this.activeSceneCacheKey) return false;

    // 选中态属于当前页签，切走时立刻清掉，避免旧 id 在新场景里误描边。
    this.selectedDeviceId = null;
    this.selectedRackId = null;
    // OutlineNode 构造时持有这个数组的引用，清空必须原地操作，不能重新赋值。
    this.outlineSelectedObjects.length = 0;
    this.maskActive = false;

    if (this.activeSceneCacheKey && this.racks.length) {
      this.sceneCache.set(this.activeSceneCacheKey, this.captureScene());
      while (this.sceneCache.size > RackSceneController.MAX_SCENE_CACHE) {
        const oldestKey = this.sceneCache.keys().next().value;
        if (!oldestKey) break;
        const evicted = this.sceneCache.get(oldestKey);
        this.sceneCache.delete(oldestKey);
        if (evicted) this.disposeRuntimes(evicted.racks, [], [], false);
      }
    }
    this.activeSceneCacheKey = nextKey;

    const cached = nextKey ? this.sceneCache.get(nextKey) : undefined;
    if (!cached) {
      this.sceneCacheMisses += 1;
      return false;
    }
    this.sceneCache.delete(nextKey);
    this.sceneCacheHits += 1;
    this.restoreCachedScene(cached);
    this.lastSetRacksFastPath = true;
    return true;
  }

  /** 摘出当前场景画面，保留全部 GPU 对象与设备索引账本。 */
  private captureScene(): CachedScene {
    for (const runtime of this.racks) this.root.remove(runtime.group);
    const snapshot: CachedScene = {
      racks: this.racks,
      lastSceneDevices: this.lastSceneDevices,
      lastSceneRacks: this.lastSceneRacks,
      sceneWidth: this.sceneWidth,
      sceneHeight: this.sceneHeight,
      deviceMeshes: new Map(this.deviceMeshes),
      deviceModelGroups: new Map(this.deviceModelGroups),
      deviceAnchors: new Map(this.deviceAnchors),
      rackAnchors: new Map(this.rackAnchors),
      deviceFaces: new Map(this.deviceFaces),
      boardLightStates: new Map(this.boardLightStates),
      doorState: new Map(this.doorState),
      ecsSimEntities: this.ecsSimEntities,
    };
    this.racks = [];
    return snapshot;
  }

  /** 把暂存场景重新挂回画面并恢复所有按 id 索引的运行时状态。 */
  private restoreCachedScene(cached: CachedScene): void {
    this.racks = cached.racks;
    this.lastSceneDevices = cached.lastSceneDevices;
    this.lastSceneRacks = cached.lastSceneRacks;
    this.sceneWidth = cached.sceneWidth;
    this.sceneHeight = cached.sceneHeight;
    this.deviceMeshes = cached.deviceMeshes;
    this.deviceModelGroups = cached.deviceModelGroups;
    this.deviceAnchors = cached.deviceAnchors;
    this.rackAnchors = cached.rackAnchors;
    this.deviceFaces = cached.deviceFaces;
    this.boardLightStates = cached.boardLightStates;
    this.doorState = cached.doorState;
    this.ecsSimEntities = cached.ecsSimEntities;
    for (const runtime of this.racks) this.root.add(runtime.group);

    this.reconcileProjectionLifecycle(cached.lastSceneRacks);
    this.applyTheme();
    this.setRenderMode(this.renderMode);
    this.refreshSelection();
    this.restoreDoors();
    this.markDirty();
  }

  /** 用新的机柜数据重建场景（幂等，可反复调用） */
  /**
   * 2D 布局 → 3D 场景的同步入口（第 40 轮：加了熔断与可观测）。
   *
   * 设计约束：**这个函数永远不能把引擎留在"冻结"状态**。
   * 之前的写法一旦内部抛异常或卡在某个异步上，`renderPaused` 会永久为 true，
   * 表现为"数据是对的、刷新后也正确，但画面再也不动"——正是线上反馈的现象。
   *
   * 现在：所有分支都在 try 里，异常时强制解锁暂停并记录；同时记录每次走的
   * 路径与耗时（`recentOps`），出问题时 `__rack3d.health()` 能直接看到
   * 「卡在哪条路径、卡了多久」。
   */
  setRacks(racks: RackSceneRack[], options: RackSceneOptions = {}): void {
    if (this.disposed) return;
    const startedAt = performance.now();
    let path = "unknown";
    try {
      path = this.applyRacks(racks, options);
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : String(error);
      this.recordOp("threw", startedAt, racks.length);
      // 兜底：无论发生什么，别把画面锁死。
      this.renderPaused = false;
      this.renderPausedSince = 0;
      this.warmPending = false;
      this.warmQueued = false;
      this.markDirty();
      return;
    }
    // 场景（重）建过之后，设备材质和卡标签都是新的空对象，
    // 必须让下一次 setDeviceStatuses 真正跑一遍 —— 第 34 轮那句
    // "状态没变就提前返回" 会让重建后的标签永远画不出来。
    this.lastStatuses = {};
    // 隔离架是「坞 U 位」的派生几何：这两条路径没重建整柜，
    // 所以必须在这里补一次重算，否则坞移走了、2U 隔离架还钉在旧 U 位。
    if (path === "vertical" || path === "deviceDelta" || path === "cardSlot") {
      this.refreshAllIsolationBeams(racks);
    }
    this.recordOp(path, startedAt, racks.length);
    this.pathStats.set(path, (this.pathStats.get(path) ?? 0) + 1);
  }

  /** 真正的分派体；返回实际走的分支名，供诊断与熔断记录。 */
  private applyRacks(
    racks: RackSceneRack[],
    options: RackSceneOptions,
  ): string {
    // 场景可能改了几何 / 位置 / 内容根，LOD 需要重算一次
    this.lodForceDirty = true;
    // 先对账投影生命周期：删除的设备只退休实体，撤销恢复时 eid 不变。
    this.reconcileProjectionLifecycle(racks);
    if (this.tryApplyRailDelta(racks)) return "rail";
    if (this.tryApplyCardSlotDelta(racks)) return "cardSlot";
    if (this.tryApplyProjectionDelta(racks)) return "projection";
    // 纯 U 位平移（含"移动板卡坞 → 坞内 12 张卡一起换 U 位"）只改 Y，
    // 不重建任何几何，放在增删设备之前拦住这类高频操作。
    if (this.tryApplyVerticalDelta(racks)) return "vertical";
    if (this.tryApplyRackDelta(racks, options)) return "rackDelta";
    if (this.tryApplyDeviceDelta(racks, options)) return "deviceDelta";
    if (this.tryApplyRackScopedRebuild(racks, options)) return "scopedRebuild";
    this.lastSetRacksFastPath = false;
    this.setRacksCount += 1;
    this.clearRacks();
    this.lastSceneDevices = racks.flatMap((rack) => rack.devices);
    this.lastSceneRacks = cloneSceneRacks(racks);

    // 侧板隐藏功能已移除：机柜外观恒显，合并后的侧板也不参与 LOD。
    const showSide = true;
    let cursorX = 0;

    // 记录活动机柜（供重建 / 切主题后复原高亮）
    if (options.activeRackId !== undefined) {
      this.activeRackId = options.activeRackId;
    }

    for (const rack of racks) {
      const runtime = this.buildRack(rack, showSide);
      // 常驻投影：设备 eid 跨全量重建保持不变，位置用 2D 权威值覆盖而不是累加。
      for (const device of rack.devices) {
        const key = `${rack.id}:${device.id}`;
        this.ecs.getOrCreate(key, EntityKind.Static);
        const anchor = this.deviceAnchors.get(device.id);
        this.ecs.setTransform(
          key,
          deviceProjectionX(rack, device),
          anchor?.position.y ?? 0,
          anchor?.position.z ?? 0,
        );
        for (const port of Object.keys(device.simLan ?? {})) {
          this.ecs.getOrCreate(`${key}:lan:${port}`, EntityKind.Lan);
        }
      }
      // 沿 X 轴并排，柜间距 100mm
      const rackWidthM = rackWidthMeters(rack);
      runtime.group.position.x = cursorX + rackWidthM / 2;
      cursorX += rackWidthM + BAY_GAP_M;

      if (this.activeRackId === rack.id) {
        this.highlightRack(runtime, true);
      }
      this.racks.push(runtime);
      this.root.add(runtime.group);
      // 初始已拔出的板卡要立刻把共享 detail / 灯实例收起来，避免空槽残留几何。
      this.updateSharedDetailInstances(runtime);
      this.updatePooledLights(runtime);
      this.updateLanPoolInstances(runtime);
      this.updateSocketPoolInstances(runtime);
      this.updatePlaceholderPoolInstances(runtime);
      this.updateShellInstances(runtime);
      // 实例池建好后把槽位登记到 ECS 投影；后续动画/位移只改这些槽位的 buffer。
      this.registerProjectionSlots(runtime);
    }

    this.sceneWidth = Math.max(cursorX - BAY_GAP_M, 0.5);
    this.sceneHeight = Math.max(
      ...racks.map((r) => rackHeightMeters(r)),
      0.5,
    );

    // 把整排机柜居中到原点。否则相机对准的是 x=0（机柜排的最左端），
    // 造成「相机怼在机柜内部、只拍到局部」的取景问题。
    const shift = this.sceneWidth / 2;
    for (const runtime of this.racks) {
      runtime.group.position.x -= shift;
    }

    // 重建后让新场景继承当前主题 / 渲染模式 / 选中态 / 遥测状态
    // （遮罩层与所有材质都是新建的，必须全部重算一遍）
    this.applyTheme();
    this.setRenderMode(this.renderMode);
    this.refreshSelection();
    // 2D 视图的增删改会整柜重建，这里把门的开合复原回去（不自动关门）
    this.restoreDoors();
    // 第 33 轮：新增 / 复制的机柜会带来全新材质。必须在这里**同步**把
    // renderPaused 置上，否则中间那一帧会先用未编译的管线渲染一次
    // （实测复制一柜后首帧 525ms，整段时间画面冻结且没有反馈）。
    // warmPipelines() 在第一个 await 之前只做批次准备，同步开销很小。
    void this.warmPipelines();
    return "full";
  }

  /**
   * 释放一组机柜运行时的 GPU 资源与设备级索引。
   * 单柜增量重建与全量 clearRacks() 共用同一套回收逻辑，避免两处口径漂移。
   */
  private disposeRuntimes(
    runtimes: RackRuntime[],
    deviceIds: Iterable<string>,
    rackIds: Iterable<string>,
    releaseGpu = true,
  ): void {
    const geometries = new Set<THREE.BufferGeometry>();
    const materials = new Set<THREE.Material>();
    const textures = new Set<THREE.Texture>();
    const collectMaterial = (material: THREE.Material | undefined): void => {
      if (!material || materials.has(material)) return;
      // 跨重建复用的共享批材质只随 controller 生命周期释放，不能跟着旧场景 dispose。
      if (
        material.userData?.sharedBatchCache === true ||
        material.userData?.sharedPoolMaterial === true
      ) {
        return;
      }
      materials.add(material);
      const withMaps = material as THREE.Material & {
        map?: THREE.Texture | null;
        alphaMap?: THREE.Texture | null;
        emissiveMap?: THREE.Texture | null;
      };
      for (const texture of [
        withMaps.map,
        withMaps.alphaMap,
        withMaps.emissiveMap,
      ]) {
        if (texture) textures.add(texture);
      }
    };

    for (const runtime of runtimes) {
      runtime.group.traverse((object) => {
        const mesh = object as THREE.Mesh;
        // 第 51 轮：Sprite 的几何是 three 模块级全局共享的，绝不能跟旧柜一起回收。
        if (mesh.geometry && !(object as THREE.Sprite).isSprite) {
          geometries.add(mesh.geometry);
        }
        if ((object as THREE.InstancedMesh).isInstancedMesh === true) {
          this.instancedMeshes.delete(object as THREE.InstancedMesh);
          // 第 51 轮：归还 uuid 占用，下次重建才能拿回基础 uuid 命中节点缓存。
          releaseInstancedUuid((object as THREE.InstancedMesh).uuid);
        }
        const material = mesh.material as THREE.Material | THREE.Material[];
        if (Array.isArray(material)) material.forEach(collectMaterial);
        else collectMaterial(material);
      });
      // 图集 / 旧标签纹理不挂在材质 map 上时也要释放，否则反复重建会泄漏 GPU 纹理。
      if (runtime.labelAtlas) textures.add(runtime.labelAtlas.texture);
      for (const label of runtime.cardLabels.values()) {
        if (label.texture) textures.add(label.texture);
      }
      const spriteMaterial = runtime.labelSprite?.material as
        | (THREE.Material & { map?: THREE.Texture | null })
        | undefined;
      if (spriteMaterial?.map) textures.add(spriteMaterial.map);
      collectMaterial(spriteMaterial);
      this.root.remove(runtime.group);
    }
    // 第 51 轮：旧对象已从场景摘掉，此时反查「还有谁在用」才是准确的。
    // 模板克隆共享几何、Sprite 共享几何都会被这一步挡住。
    const safe = this.pruneReleasable({ geometries, materials, textures }, runtimes);
    const guarded =
      geometries.size -
      safe.geometries.size +
      (materials.size - safe.materials.size) +
      (textures.size - safe.textures.size);
    if (guarded > 0) this.releaseGuardHits += guarded;
    if (releaseGpu) {
      disposeGpuResources(safe.geometries, safe.materials, safe.textures);
    } else if (safe.geometries.size || safe.materials.size || safe.textures.size) {
      // 过渡形态：不在重建同帧释放；由 flushGpuReleases() 在后续空闲帧回收。
      this.pendingGpuReleases.push({
        geometries: safe.geometries,
        materials: safe.materials,
        textures: safe.textures,
        queuedAtRender: this.renderCount,
        queuedAt: performance.now(),
      });
    }

    for (const id of deviceIds) {
      this.deviceAnchors.delete(id);
      this.deviceMeshes.delete(id);
      this.deviceModelGroups.delete(id);
      this.deviceFaces.delete(id);
      this.boardLightStates.delete(id);
    }
    for (const id of rackIds) {
      this.rackAnchors.delete(id);
      // 被移除的柜不再算"已预热"：撤销恢复时是全新材质，需要重新编译。
      this.warmedRackIds.delete(id);
    }
  }

  /**
   * 清空场景。
   * `releaseGpu=false`（默认）时把 GPU 资源交给 `pendingGpuReleases` 延迟回收：
   * 重建是在事件回调里同步执行的，而当前帧的 command buffer 可能刚编码完尚未提交，
   * 此刻 `dispose()` 会触发 `[Buffer] used in submit while destroyed`，
   * WebGPU 下会让整条 command buffer 作废（后续帧全不渲染）。
   * 只有 viewer 真正销毁时才传 true 立即释放。
   */
  private clearRacks(releaseGpu = false): void {
    const deviceIds = this.lastSceneRacks.flatMap((rack) =>
      rack.devices.map((device) => device.id),
    );
    const rackIds = this.racks.map((runtime) => runtime.id);
    this.disposeRuntimes(this.racks, deviceIds, rackIds, releaseGpu);
    this.racks = [];
    // 全量重建的材质都是新建实例，旧的"已预热柜"账本不再适用；
    // 不清空会让新建的柜被误判成"已编译过"，首次开门又现场编译。
    this.warmedRackIds.clear();
    this.warmSkeletonReady = false;
    // 常驻投影：GPU 对象可以重建，但 eid / generation 必须跨重建保留。
    // 生命周期对账由 setRacks() 入口的 reconcileProjectionLifecycle() 负责；
    // 真正的 ecs.reset() 只发生在 viewer dispose()。
    this.ecsSimEntities = new WeakMap<DeviceSimRuntime, number>();
  }

  /** 静态件合并的统一入口，保留 `?noStaticMerge=1` A/B。 */
  private finishStaticMerge(
    meshes: THREE.Mesh[],
    target: THREE.Object3D,
    userData: Record<string, unknown>,
  ): void {
    if (!this.staticMergeEnabled) {
      for (const mesh of meshes) {
        Object.assign(mesh.userData, userData);
        target.add(mesh);
      }
      return;
    }
    mergeStaticMeshes(meshes, target, userData);
  }

  private buildRack(rack: RackSceneRack, showSide: boolean): RackRuntime {
    const group = new THREE.Group();
    const widthM = rackWidthMeters(rack);
    const depthM = rack.depthMm / 1000;
    const heightM = rackHeightMeters(rack);
    const unitM = rackUnitMeters(rack);

    const deviceIds = new Set<string>();
    const deviceLeds = new Map<string, THREE.MeshStandardMaterial>();
    const boardLights = new Map<string, BoardLightRuntime>();
    const simObjects = new Map<string, DeviceSimRuntime>();
    const lanSimObjects = new Map<string, DeviceSimRuntime>();
    const cardLabels = new Map<string, CardLabelRuntime>();
    const labelMaterials: THREE.Material[] = [];
    const labelDescriptors: LabelPlaneDescriptor[] = [];
    const frameMaterials: THREE.MeshStandardMaterial[] = [];
    const sideMaterials: THREE.MeshStandardMaterial[] = [];
    const wireMaterials: THREE.LineBasicMaterial[] = [];
    const bezelMaterials: THREE.MeshStandardMaterial[] = [];
    const ledMaterials: THREE.MeshStandardMaterial[] = [];
    const detailMaterials: THREE.MeshStandardMaterial[] = [];
    const exteriorMaterials: THREE.MeshStandardMaterial[] = [];
    // 按当前主题取初值，保证首帧（尚未 applyTheme）就是对的颜色
    const palette = THEMES[this.sceneTheme];
    // 灯是自发光的指示件：实例化后用 instanceColor 直接给颜色，不走灯光着色。
    const lampInstancedMaterial = sharedLampInstancedMaterial;
    // 第 30 轮：灯不再每卡一个 mesh，先收集描述，建模结束后按尺寸打成共享池。
    const lampPoolDescriptors: LampPoolDescriptor[] = [];
    const shellDescriptors: ShellDescriptor[] = [];
    const lanPoolDescriptors: LanPoolDescriptor[] = [];
    const socketPoolDescriptors: SocketPoolDescriptor[] = [];

    // 蓝色线框叠加层：与实体完全重合，靠显隐切换渲染模式。
    // 只对盒体建线框（球体 / 细刻度线建线框会又贵又看不清）。
    // 拆成结构件与柜内细节两套：远景 LOD 隐藏细节时，细节线框也一起隐藏，
    // 否则几十柜全景下 wireframe 模式仍会为每个设备留一条 draw call。
    const wireGroup = new THREE.Group();
    wireGroup.visible = false;
    group.add(wireGroup);
    // 柜内细节总组：建模结束后把带 deviceId 的对象统一挂进来，LOD 只切它。
    const contentRoot = new THREE.Group();
    const contentWireGroup = new THREE.Group();
    contentWireGroup.visible = false;
    contentRoot.add(contentWireGroup);
    group.add(contentRoot);
    // 线框叠加层：透明度 80% + 叠加（Additive）混合模式，让蓝色线框在实体之上
    // "发光式"叠绘，而不是普通半透明压暗。depthWrite 关掉避免线框互相遮挡写深度。
    const wireMaterial = new THREE.LineBasicMaterial({
      color: palette.wire,
      transparent: true,
      opacity: 0.8,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    wireMaterials.push(wireMaterial);
    const addWire = (mesh: THREE.Mesh, content = false): void => {
      const edgeGeometry = new THREE.EdgesGeometry(mesh.geometry);
      // 第 62 轮（A3）· 第 63 轮修正：EdgesGeometry 只有 position，补**单位**法线
      // （零法线归一化后是 NaN，会污染 MRT 法线缓冲）。
      ensureNormalAttribute(edgeGeometry);
      const edges = new THREE.LineSegments(edgeGeometry, wireMaterial);
      edges.position.copy(mesh.position);
      edges.rotation.copy(mesh.rotation);
      edges.scale.copy(mesh.scale);
      // 快速路径需要同步平移线框；普通 mesh 的 deviceId 透传给对应 edges。
      if (typeof mesh.userData.deviceId === "string") {
        edges.userData.deviceId = mesh.userData.deviceId;
      }
      (content ? contentWireGroup : wireGroup).add(edges);
    };

    // ---- 机柜框架：4 根立柱 + 顶底板 ----
    const postSize = 0.035;
    const frameMaterial = new THREE.MeshStandardMaterial({
      color: palette.frame,
      roughness: palette.frameRoughness,
      metalness: palette.frameMetalness,
    });
    frameMaterials.push(frameMaterial);
    exteriorMaterials.push(frameMaterial);

    const postPositions: [number, number][] = [
      [-widthM / 2 + postSize / 2, depthM / 2 - postSize / 2],
      [widthM / 2 - postSize / 2, depthM / 2 - postSize / 2],
      [-widthM / 2 + postSize / 2, -depthM / 2 + postSize / 2],
      [widthM / 2 - postSize / 2, -depthM / 2 + postSize / 2],
    ];
    /** 柜体静态件先收集，建模末尾按材质合并：框架一桶、侧板一桶。 */
    const shellMeshes: THREE.Mesh[] = [];
    const addShellMesh = (mesh: THREE.Mesh): void => {
      // 机柜本体（立柱 / 顶底板 / 侧板）不属于任何设备，
      // 打标记让末尾的「兜底归属」跳过它们。
      mesh.userData.rackShell = true;
      shellMeshes.push(mesh);
      addWire(mesh);
    };
    for (const [x, z] of postPositions) {
      const post = new THREE.Mesh(
        new THREE.BoxGeometry(postSize, heightM, postSize),
        frameMaterial,
      );
      post.position.set(x, heightM / 2, z);
      addShellMesh(post);
    }

    // 顶底板贴在柜体**外表面**（而不是嵌进柜内）：
    // 柜内净高就是 heightM，最高 U 的设备顶面会贴到 heightM，
    // 若把板厚(12mm)嵌进来，最高那台设备必然与顶板互相穿插（穿模）。
    const plateGeometry = new THREE.BoxGeometry(widthM, 0.012, depthM);
    const basePlate = new THREE.Mesh(plateGeometry, frameMaterial);
    basePlate.position.set(0, -0.006, 0);
    addShellMesh(basePlate);
    const topPlate = new THREE.Mesh(plateGeometry, frameMaterial);
    topPlate.position.set(0, heightM + 0.006, 0);
    addShellMesh(topPlate);

    // ---- 柜式机柜的侧板 ----
    // 4-post 柜：半透明深灰，便于看到柜内；
    // HD 柜：参考图是实心蓝色柜体，用固定蓝（走 detailMaterials：xray 下变透、选中他柜时降透明）。
    if (showSide && (rack.formFactor === "4-post-cabinet" || rack.formFactor === "hd")) {
      const isHd = rack.formFactor === "hd";
      const sideMaterial = new THREE.MeshStandardMaterial({
        color: isHd ? HD_CABINET_BLUE : palette.side,
        roughness: 0.7,
        metalness: isHd ? 0.15 : palette.sideMetalness,
        transparent: !isHd,
        opacity: isHd ? 1 : palette.sideOpacity,
        side: THREE.DoubleSide,
      });
      for (const sign of [-1, 1]) {
        const side = new THREE.Mesh(
          new THREE.BoxGeometry(0.006, heightM, depthM),
          sideMaterial,
        );
        side.position.set((sign * widthM) / 2, heightM / 2, 0);
        addShellMesh(side);
      }
      // 侧盖板属于机柜外观，远景 LOD 不能隐藏；HD 侧板是固定蓝实物色。
      exteriorMaterials.push(sideMaterial);
      if (!isHd) sideMaterials.push(sideMaterial);
    }

    // 框架 6 件 + 侧板 2 件 → 2 个静态 Mesh；wireframe 已经按原件单独生成。
    this.finishStaticMerge(shellMeshes, group, {
      rackId: rack.id,
      rackShell: true,
    });

    // ---- HD 柜双开门（前后各两扇，把手可点开） ----
    const doors = this.buildRackDoors(
      rack,
      group,
      widthM,
      heightM,
      depthM,
      detailMaterials,
      exteriorMaterials,
    );

    // ---- HD 柜 U 形隔离横梁：只在相邻两个板卡架之间的 2U 间距生成 ----
    const isolationBeams: THREE.Mesh[] = [];
    let beamMaterial: THREE.MeshStandardMaterial | null = null;
    if (rack.formFactor === "hd") {
      const frameUnits = rack.devices
        .filter((d) => !!d.slug?.startsWith("hd-frame-"))
        .map((d) => ({
          bottomU: d.position / UNITS_PER_U,
          heightU: d.uHeight,
        }));
      // 隔离架是**派生几何**（由坞的 U 位推导）：坞一移动就要重算，
      // 否则会出现"坞走了、架子留在原地"。这里先内联建一次（buildRack 里
      // runtime 还没初始化，不能调用 refreshIsolationBeams），
      // 同时把 mesh 收进 isolationBeams，供增量路径整批重建。
      beamMaterial = new THREE.MeshStandardMaterial({
        color: palette.frame,
        roughness: 0.6,
        metalness: palette.frameMetalness,
      });
      const beamH = unitM * 2;
      const beamW = widthM - postSize * 2 - 0.01;
      const beamD = depthM - postSize * 2;
      const plateT = beamH * 0.18;
      for (const range of computeBeamRanges(frameUnits)) {
        const y = (range.bottom - 1) * unitM + beamH / 2;
        const parts: Array<[number, number, number, number, number, number]> = [
          [beamW, plateT, beamD, 0, y - beamH / 2 + plateT / 2, 0],
          [plateT, beamH, beamD, -beamW / 2 + plateT / 2, y, 0],
          [plateT, beamH, beamD, beamW / 2 - plateT / 2, y, 0],
        ];
        for (const [w, h, d, px, py, pz] of parts) {
          const beam = new THREE.Mesh(
            new THREE.BoxGeometry(w, h, d),
            beamMaterial,
          );
          beam.position.set(px, py, pz);
          // 派生几何：由坞的 U 位推导，不归属任何设备，
          // 兜底归属（tagOrphanParts）必须跳过它。
          beam.userData.isolationBeam = true;
          contentRoot.add(beam);
          isolationBeams.push(beam);
        }
      }
    }

    // ---- U 位参考线：不再绘制 ----
    // 逐 U 的横向细线画在柜体前框平面上，而设备前沿要退到门框以内，
    // 于是这些线会横穿所有设备面板（HD 柜 74U 时尤其密集、非常杂乱）。
    // 2D 画布已经有完整的 U 位刻度，3D 里不再重复。

    // ---- 设备机箱 ----
    const interiorWidth = widthM - postSize * 2 - 0.01;
    // HD 导轨：每条导轨上器件的最大进深（把电源支架退到器件后面，别让器件戳出门框）
    const railDepthByFrame = new Map<string, number>();
    for (const d of rack.devices) {
      if (!d.rail || !d.containerId) continue;
      const depth = d.rail.dMM / 1000;
      railDepthByFrame.set(
        d.containerId,
        Math.max(railDepthByFrame.get(d.containerId) ?? 0, depth),
      );
    }
    const buildDevice = (device: RackSceneDevice): void => {
      const deviceHeight = Math.max(device.uHeight, 0.5) * unitM;

      // HD 导轨架（电源支架 + DIN 轨道）与导轨器件：整套单独建模，不走 U 位盒体
      const isRailFrame =
        !!device.slug?.startsWith("hd-frame-") && device.slug.includes("-rail");
      if (isRailFrame || device.rail) {
        this.buildRailObject(rack, group, device, {
          interiorWidth,
          depthM,
          unitM,
          deviceHeight,
          detailMaterials,
          deviceIds,
          simObjects,
          railDepthM:
            railDepthByFrame.get(
              device.rail ? (device.containerId ?? "") : device.id,
            ) ?? 0.13,
        });
        return;
      }

      // HD board cards occupy one full-height column of the 12-slot cage.
      const isCard = device.cardSlotCol !== undefined;
      // The cage itself is an open frame (top/bottom/sides + rear PCB), not a
      // solid box that hides the cards inserted inside it.
      const isBayFrame = !!device.slug?.startsWith("hd-frame-") && device.slug.includes("-bay");
      // HD 机柜内部设备（参考图 14-16）：接线端子排 / PCB 模块 / 黑色设备
      const isTerminalUnit = device.slug === "hd-terminal";
      const isPcbUnit = device.slug === "hd-pcb-module";
      const isBlackUnit = device.slug === "hd-black-unit";
      const isHdUnit = isTerminalUnit || isPcbUnit || isBlackUnit;
      const colCount = device.cardSlotCount ?? 12;
      const deviceWidth = isCard
        ? interiorWidth / colCount
        : device.slotWidth === 1
          ? interiorWidth / 2
          : interiorWidth;
      // 板卡前面板宽度是固定物理值（49mm），不随柜宽 / 列宽自适应变胖；
      // 列比板卡还窄时（如 19" 柜）按列宽夹紧，保证板卡不会溢出槽位。
      const cardPanelW = isCard
        ? hdCardWidthMm((interiorWidth / colCount) * 1000) / 1000
        : 0;

      const fullDepth = device.isFullDepth ? depthM * 0.78 : depthM * 0.34;
      const deviceDepth = Math.max(0.12, fullDepth);

      const baseColour = new THREE.Color(safeColour(device.colour));
      const themedColour = themeDeviceColour(baseColour, palette);
      const material = new THREE.MeshStandardMaterial({
        color: themedColour,
        roughness: palette.deviceRoughness,
        metalness: palette.deviceMetalness,
        emissive: new THREE.Color(0x000000),
        emissiveIntensity: 0,
      });
      // 两级颜色：
      //   dataColour = 数据里的原始基色（切换主题时从这里重新折算，永不丢失）
      //   baseColour = 当前主题下的机身色（状态染色总是从它出发，避免多帧叠加漂移）
      material.userData.dataColour = baseColour.clone();
      material.userData.baseColour = themedColour;

      // 机箱盒体比槽位略矮，留出设备之间的视觉缝隙
      //
      // ⚠️ 板卡例外：3D 只从 2D 画布取「板卡坞的位置」，**不继承 2D 为标题带 /
      // 槽位编号带（01..12）留的高度偏移**。早期实现让板卡沿用通用设备的
      // 「0.94 + 底部对齐」，于是板卡整体偏下、顶部留一条空（用户反馈「板卡位置偏下」）。
      // 现在板卡在坞内按整列高度铺满：上下只让出坞框顶 / 底板的厚度，垂直居中。
      const boxHeight = isCard
        ? Math.max(0.02, deviceHeight - BAY_FRAME_T * 2)
        : deviceHeight * 0.94;
      // 安装面方向：rear 挂载的设备，面板细节一律朝后
      const fs = device.face === "rear" ? -1 : 1;
      // HD 板卡坞用 open frame 代替实心盒，让插入的板卡可见；
      // HD 板卡本体 = 一块竖直的前面板（PCB / 元器件 / 连接器在 cardGroup 里另建）。
      const body = isBayFrame
        ? new THREE.Mesh(new THREE.BoxGeometry(0.0001, 0.0001, 0.0001), material)
        : isCard
          ? new THREE.Mesh(
              new THREE.BoxGeometry(cardPanelW, boxHeight, CARD_PANEL_T),
              material,
            )
          : new THREE.Mesh(
              new THREE.BoxGeometry(deviceWidth, boxHeight, deviceDepth),
              material,
            );

      // Rackula 内部约定：U1 对应 position = UNITS_PER_U（6），即内部单位以 1 起算，
      // 而机箱底板在 y = 0。故需减 1U，U1 设备才会贴底，UN 设备顶面才刚好齐平柜顶。
      // 若直接用 position / UNITS_PER_U，所有设备会整体上移 1U，顶柜设备溢出柜顶。
      const yBottom = (device.position / UNITS_PER_U - 1) * unitM;
      // 位置以**盒体包围盒底部**为基准（而不是槽位中心）：否则盒体比槽位矮，
      // 按中心对齐会让设备整体上浮、上下各留一条缝，看起来"穿模"。
      // 板卡例外（见上面 boxHeight 的说明）：坞内整列高度铺满 + 垂直居中，
      // 不再沿用「底部对齐」，否则板卡会整体偏下。
      const yCenter = isCard
        ? yBottom + deviceHeight / 2
        : yBottom + boxHeight / 2;

      // 安装面决定 Z 位置；both 表示贯穿前后。
      // 设备前沿要**退到柜体前框以内**（不是贴着门面），参考图里设备是坐在搁板上、
      // 明显缩在门框后面的。postSize*0.3 只有 10mm，等于贴脸，看起来"伸出柜外"。
      let zCenter = 0;
      if (device.face === "front") {
        zCenter = depthM / 2 - deviceDepth / 2 - DEVICE_FRONT_INSET_M;
      } else if (device.face === "rear") {
        zCenter = -depthM / 2 + deviceDepth / 2 + DEVICE_FRONT_INSET_M;
      }

      // 半宽设备靠左；HD 板卡按列号在坞内横向居中
      const xCenter = isCard
        ? -interiorWidth / 2 + (device.cardSlotCol! + 0.5) * (interiorWidth / colCount)
        : device.slotWidth === 1
          ? -interiorWidth / 4
          : 0;

      // 板卡坞 / 板卡的细节件都挂进各自的组：选中描边与聚焦取景以组为对象，
      // 否则会退化成那个 0.0001 的占位盒（无描边、相机怼到无穷近）。
      let cage: THREE.Group | null = null;
      let cardGroup: THREE.Group | null = null;
      // 面板所在平面（板卡的前面板贴在这里）
      const panelZ = zCenter + fs * (deviceDepth / 2);

      body.position.set(xCenter, yCenter, isCard ? panelZ + fs * (CARD_PANEL_T / 2) : zCenter);
      body.userData.rackId = rack.id;
      body.userData.deviceId = device.id;
      // 设备外壳：设备级「只留半透明壳体」时必须保留这一个 mesh。
      body.userData.deviceShell = true;
      group.add(body);
      if (!isBayFrame) addWire(body, true);

      // HD 板卡坞 open frame：金属外壳 + 绿色 PCB 背板 + 顶部 12 列 D-sub 连接器
      // + 前后两排卡槽导轨 + 两侧 U 形拉手 + 四角螺丝 + 底部支脚。
      // 中央保持中空，插进去的板卡（另行渲染）才能被看到。
      if (isBayFrame) {
        cage = new THREE.Group();
        group.add(cage);
        const frameMat = new THREE.MeshStandardMaterial({
          color: themeDeviceColour(new THREE.Color(safeColour(device.colour)), palette),
          roughness: palette.deviceRoughness,
          metalness: palette.deviceMetalness,
        });
        frameMaterials.push(frameMat);
        // 实物色细节件：不随主题折算颜色，但登记进 detailMaterials，
        // 这样"选中其他机柜"时它们会跟着整柜一起降透明。
        const detail = (hex: number, roughness: number, metalness: number) => {
          const m = new THREE.MeshStandardMaterial({ color: hex, roughness, metalness });
          detailMaterials.push(m);
          return m;
        };
        const pcbMat = detail(0x2e8b3d, 0.72, 0.08);
        const dbBlueMat = detail(0x2a6fd6, 0.45, 0.25);
        const dbGreenMat = detail(0x3fbf6a, 0.55, 0.15);
        const guideMat = detail(0xe4e8ee, 0.6, 0.1);
        const handleMat = detail(0x2b3038, 0.5, 0.4);
        const screwMat = detail(0x9aa4af, 0.35, 0.6);
        const footMat = detail(0x1f2329, 0.8, 0.2);

        const fw = deviceWidth;
        const fh = deviceHeight;
        const fd = deviceDepth;
        const t = BAY_FRAME_T;
        const colW = fw / colCount;
        const leftX = xCenter - fw / 2;
        const frameY = yBottom + fh / 2;
        const backZ = zCenter - fs * (fd / 2); // 背板所在平面
        const addPart = (
          geo: THREE.BufferGeometry,
          mat: THREE.Material,
          px: number,
          py: number,
          pz: number,
        ) => {
          const part = new THREE.Mesh(geo, mat);
          part.position.set(px, py, pz);
          part.userData.rackId = rack.id;
          part.userData.deviceId = device.id;
          cage!.add(part);
          return part;
        };

        // —— 外壳：顶 / 底板 + 左 / 右侧板（灰蓝金属，随主题 frame 色）——
        addPart(new THREE.BoxGeometry(fw, t, fd), frameMat, xCenter, yBottom + t / 2, zCenter);
        addPart(new THREE.BoxGeometry(fw, t, fd), frameMat, xCenter, yBottom + fh - t / 2, zCenter);
        addPart(new THREE.BoxGeometry(t, fh, fd), frameMat, leftX + t / 2, frameY, zCenter);
        addPart(new THREE.BoxGeometry(t, fh, fd), frameMat, leftX + fw - t / 2, frameY, zCenter);
        // 面板上下折边：把"机箱面板"的边框读出来，中间仍然敞开给板卡
        addPart(
          new THREE.BoxGeometry(fw, t * 1.8, t * 1.2),
          frameMat,
          xCenter,
          yBottom + fh - t * 0.9,
          panelZ - fs * t * 0.6,
        );
        addPart(
          new THREE.BoxGeometry(fw, t * 1.8, t * 1.2),
          frameMat,
          xCenter,
          yBottom + t * 0.9,
          panelZ - fs * t * 0.6,
        );

        // —— 绿色 PCB 背板（靠后），板卡插在它前面 ——
        addPart(
          new THREE.BoxGeometry(fw - t * 2, fh - t * 2, t),
          pcbMat,
          xCenter,
          frameY,
          backZ + fs * t * 1.5,
        );
        // 背板外侧一排 D-sub（后视图可见）：绿边框 + 蓝色本体
        for (let c = 0; c < colCount; c += 1) {
          const cx = leftX + (c + 0.5) * colW;
          addPart(
            new THREE.BoxGeometry(colW * 0.66, fh * 0.16, t),
            dbGreenMat,
            cx,
            frameY + fh * 0.2,
            backZ + fs * t * 0.55,
          );
          addPart(
            new THREE.BoxGeometry(colW * 0.48, fh * 0.11, t * 0.9),
            dbBlueMat,
            cx,
            frameY + fh * 0.2,
            backZ + fs * t * 0.3,
          );
        }

        // —— 顶部 12 列 D-sub 连接器（俯视图可见）：绿边框 + 蓝色本体 ——
        const dbDepth = Math.min(0.06, fd * 0.2);
        const dbRowZ = zCenter + fs * (fd / 2 - dbDepth / 2 - t * 2);
        const topY = yBottom + fh;
        for (let c = 0; c < colCount; c += 1) {
          const cx = leftX + (c + 0.5) * colW;
          addPart(
            new THREE.BoxGeometry(colW * 0.66, t * 0.5, dbDepth * 1.18),
            dbGreenMat,
            cx,
            topY + t * 0.25,
            dbRowZ,
          );
          addPart(
            new THREE.BoxGeometry(colW * 0.48, t * 0.5, dbDepth * 0.86),
            dbBlueMat,
            cx,
            topY + t * 0.6,
            dbRowZ,
          );
        }

        // —— 两排卡槽导轨：每排 colCount 条白色竖条，立在每列的右边界上 ——
        // 第 42 轮：高度从 `fh * 0.08`（12U 坞上是 0.96U ≈ 29mm）压到 6mm 级。
        // 原来的比例下，12 条 1U 高的白条排在一起，从远处看就是一整块白色隔板，
        // 用户会读成"坞之间多生成了隔板"。导轨只该是细卡位，不是挡板。
        const guideH = Math.min(0.012, fh * 0.03);
        const guideW = Math.max(0.003, colW * 0.08);
        for (const gy of [yBottom + t * 2 + guideH / 2, yBottom + fh - t * 2 - guideH / 2]) {
          for (let c = 0; c < colCount; c += 1) {
            addPart(
              new THREE.BoxGeometry(guideW, guideH, t * 1.2),
              guideMat,
              leftX + (c + 1) * colW - guideW / 2,
              gy,
              panelZ + fs * t * 0.3,
            );
          }
        }

        // —— 两侧 U 形拉手（压在左右侧板实体上，横向宽度不超出侧板厚度）——
        // 把手必须贴着板卡坞两侧的金属侧板，而不是浮在中间绿色 PCB / 板卡区。
        // 侧板中心在 xCenter ± (fw/2 - t/2)，厚度 t；把手横向宽度整体 ≤ t。
        const handleH = Math.min(0.08, fh * 0.28);
        const armLen = 0.016;
        const barT = Math.min(0.005, t * 0.55);
        for (const sx of [-1, 1]) {
          const hx = xCenter + sx * (fw / 2 - t / 2);
          for (const sy of [-1, 1]) {
            // 安装座压在侧板外表面上（宽度 ≤ t），U 形把手从安装座伸出。
            const mount = addPart(
              new THREE.BoxGeometry(t * 0.9, handleH * 0.32, t * 1.4),
              handleMat,
              hx,
              frameY + sy * (handleH / 2),
              panelZ + fs * (t * 0.7),
            );
            mount.userData.bayHandleMount = true;
            addPart(
              new THREE.BoxGeometry(barT, barT, armLen),
              handleMat,
              hx,
              frameY + sy * (handleH / 2),
              panelZ + fs * (armLen / 2),
            );
          }
          addPart(
            new THREE.BoxGeometry(barT, handleH + barT, barT),
            handleMat,
            hx,
            frameY,
            panelZ + fs * armLen,
          );
        }

        // —— 四角螺丝 ——
        const screwR = Math.min(0.004, fh * 0.02);
        const screwGeo = new THREE.CylinderGeometry(screwR, screwR, t * 0.8, 10);
        screwGeo.rotateX(Math.PI / 2);
        for (const sx of [-1, 1]) {
          for (const sy of [0, 1]) {
            addPart(
              screwGeo,
              screwMat,
              xCenter + sx * (fw / 2 - t * 1.2),
              yBottom + (sy === 0 ? t * 0.9 : fh - t * 0.9),
              panelZ + fs * t * 0.6,
            );
          }
        }

        // —— 底部支脚（四角各一个，落在槽位下方的 3% 缝隙里）——
        const footW = Math.min(0.02, fw * 0.06);
        const footH = Math.min(0.006, deviceHeight * 0.03);
        for (const sx of [-1, 1]) {
          for (const sz of [-1, 1]) {
            addPart(
              new THREE.BoxGeometry(footW, footH, footW),
              footMat,
              xCenter + sx * (fw / 2 - footW),
              yBottom - footH / 2,
              zCenter + sz * (fd / 2 - footW),
            );
          }
        }
      }

      // HD 板卡：竖直插板 = 深色前面板 + 绿色 PCB 薄板 + 元器件 + 后端 DB 连接器。
      // 板卡占满板卡坞的整列高度（uHeight 传的是父坞的 U 高，不是板卡自己的 2U）。
      // 插槽关系由板卡坞的导轨 / 背板表达，这里不再套一个把卡片包住的实心凹槽盒。
      if (isCard) {
        cardGroup = new THREE.Group();
        // 板卡插拔动画会移动整个 Group，内部静态件不能抽成实例批。
        cardGroup.userData.noInstancing = true;
        group.add(cardGroup);
        // 3D 面板使用参考图里的深灰实物色，不跟随 2D 型号配色；
        // 2D 的默认色只用于画布区分，不能改变 3D 模型外观。
        const panelMat = new THREE.MeshStandardMaterial({
          color: 0x23272e,
          roughness: 0.6,
          metalness: 0.2,
        });
        detailMaterials.push(panelMat);
        body.material = panelMat;
        cardGroup.add(body);

        const detail = (hex: number, roughness: number, metalness: number) => {
          const m = new THREE.MeshStandardMaterial({ color: hex, roughness, metalness });
          detailMaterials.push(m);
          return m;
        };
        const pcbMat = detail(0x2e8b3d, 0.72, 0.08);
        const chipMat = detail(0x15181d, 0.5, 0.3);
        const capMat = detail(0xc9b48a, 0.6, 0.2);
        const dbBlueMat = detail(0x2a6fd6, 0.45, 0.25);
        const dbGreenMat = detail(0x3fbf6a, 0.55, 0.15);
        const screwMat = detail(0x9aa4af, 0.35, 0.6);
        const handleMat = detail(0x2b3038, 0.5, 0.4);

        const panelW = cardPanelW;
        const frontZ = panelZ + fs * CARD_PANEL_T; // 面板外表面
        const addCardPart = (
          geo: THREE.BufferGeometry,
          mat: THREE.Material,
          px: number,
          py: number,
          pz: number,
        ) => {
          const part = new THREE.Mesh(geo, mat);
          part.position.set(px, py, pz);
          part.userData.rackId = rack.id;
          part.userData.deviceId = device.id;
          cardGroup!.add(part);
          return part;
        };

        // —— 绿色 PCB 薄板：从面板背后一直插到背板前 ——
        const cardLen = Math.max(0.05, deviceDepth - CARD_PANEL_T - 0.03);
        const pcbT = 0.0018;
        const pcbZ = panelZ - fs * (CARD_PANEL_T + cardLen / 2);
        addCardPart(
          new THREE.BoxGeometry(pcbT, boxHeight * 0.92, cardLen),
          pcbMat,
          xCenter,
          yCenter,
          pcbZ,
        );
        // —— PCB 上的元器件（芯片 / 电容），只长在 +X 一面 ——
        for (let i = 0; i < 3; i += 1) {
          addCardPart(
            new THREE.BoxGeometry(0.003, boxHeight * 0.1, 0.022),
            chipMat,
            xCenter + pcbT / 2 + 0.0015,
            yCenter + boxHeight * (0.26 - i * 0.22),
            panelZ - fs * (CARD_PANEL_T + cardLen * (0.3 + i * 0.16)),
          );
        }
        for (let i = 0; i < 2; i += 1) {
          addCardPart(
            new THREE.BoxGeometry(0.004, 0.008, 0.008),
            capMat,
            xCenter + pcbT / 2 + 0.002,
            yCenter + boxHeight * (0.12 - i * 0.3),
            panelZ - fs * (CARD_PANEL_T + cardLen * 0.78),
          );
        }
        // —— 后端 DB 连接器（板卡插入背板的那一端）——
        const rearZ = panelZ - fs * (CARD_PANEL_T + cardLen);
        addCardPart(
          new THREE.BoxGeometry(0.011, boxHeight * 0.5, 0.012),
          dbGreenMat,
          xCenter,
          yCenter,
          rearZ + fs * 0.008,
        );
        addCardPart(
          new THREE.BoxGeometry(0.007, boxHeight * 0.42, 0.012),
          dbBlueMat,
          xCenter,
          yCenter,
          rearZ + fs * 0.005,
        );

        // —— 面板：上下螺丝 + 底部拉手 ——
        // 灯列 / 文字列 / 网口 / 汇总标注由下面的灯阵区块统一排版，
        // 这里只保留不参与排版的固定件。
        const screwGeo = new THREE.CylinderGeometry(0.003, 0.003, 0.002, 10);
        screwGeo.rotateX(Math.PI / 2);
        for (const sy of [-1, 1]) {
          addCardPart(
            screwGeo,
            screwMat,
            xCenter,
            yCenter + sy * boxHeight * 0.47,
            frontZ + fs * 0.001,
          );
        }
        addCardPart(
          new THREE.BoxGeometry(panelW * 0.55, 0.006, 0.012),
          handleMat,
          xCenter,
          yCenter - boxHeight * 0.43,
          frontZ + fs * 0.006,
        );

        // ---- 状态注入：板卡插入 / 拔出 ----
        // 拔出的板卡会先沿面板法线外移再隐藏；隐藏后留下一个完全透明的拾取
        // 立方体，让用户点空位也能打开面板并重新插入。空槽（2D 无该卡）
        // 根本不会走到这段建模逻辑，因此不会生成幽灵占位。
        const removed = device.simRemoved === true;
        const placeholderMat = new THREE.MeshBasicMaterial({
          color: 0x000000,
          transparent: true,
          opacity: 0,
          depthWrite: false,
          side: THREE.DoubleSide,
        });
        const placeholder = new THREE.Mesh(
          new THREE.BoxGeometry(
            Math.max(panelW, 0.02),
            boxHeight,
            Math.max(0.03, deviceDepth * 0.4),
          ),
          placeholderMat,
        );
        placeholder.position.set(xCenter, yCenter, zCenter);
        placeholder.userData.rackId = rack.id;
        placeholder.userData.deviceId = device.id;
        placeholder.userData.noShadow = true;
        placeholder.userData.simPlaceholder = true;
        placeholder.visible = removed;
        group.add(placeholder);

        // 板卡渐隐需要整块卡的所有材质一起淡出（面板 /  PCB / 灯 / 文字）。
        // 这些材质都是本卡私有，改 opacity 不会影响其它设备。
        const cardFadeMaterials: THREE.Material[] = [];
        cardGroup.traverse((obj) => {
          const mesh = obj as THREE.Mesh;
          if (!mesh.isMesh || mesh.userData.lanCable === true) return;
          const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
          for (const mat of mats) {
            if (!mat || cardFadeMaterials.includes(mat)) continue;
            setDitheredFade(mat);
            mat.opacity = removed ? 0 : 1;
            cardFadeMaterials.push(mat);
          }
        });

        cardGroup.visible = !removed;
        cardGroup.position.z = removed ? fs * CARD_EXTRACT_M : 0;
        simObjects.set(device.id, {
          kind: "card",
          object: cardGroup,
          fadeMaterials: cardFadeMaterials,
          fadeOpacity: removed ? 0 : 1,
          placeholder,
          faceSign: fs,
          progress: removed ? 1 : 0,
          from: removed ? 1 : 0,
          to: removed ? 1 : 0,
          startedAt: 0,
          duration: CARD_SIM_MS,
        });
      }

      // HD 机柜内部设备（参考图 14-16）：机身换成深色底座，细节件贴在安装面上。
      //   端子排 = 2 行白色端子 + 右侧黑色模块
      //   PCB 模块 = 4 块绿色 PCB（带芯片与白色连接器）
      //   黑色设备 = 深色机箱 + 散热槽 + 指示灯
      let unitGroup: THREE.Group | null = null;
      if (isHdUnit) {
        unitGroup = new THREE.Group();
        group.add(unitGroup);
        const detail = (hex: number, roughness: number, metalness: number) => {
          const m = new THREE.MeshStandardMaterial({ color: hex, roughness, metalness });
          detailMaterials.push(m);
          return m;
        };
        const baseMat = detail(0x23272e, 0.6, 0.2);
        body.material = baseMat;
        unitGroup.add(body);

        const faceZ = panelZ; // 机身朝安装面的那一面
        const W = deviceWidth;
        const H = boxHeight;
        const addUnitPart = (
          geo: THREE.BufferGeometry,
          mat: THREE.Material,
          px: number,
          py: number,
          pz: number,
        ) => {
          const part = new THREE.Mesh(geo, mat);
          part.position.set(px, py, pz);
          part.userData.rackId = rack.id;
          part.userData.deviceId = device.id;
          unitGroup!.add(part);
          return part;
        };

        if (isTerminalUnit) {
          const whiteMat = detail(0xe8eaee, 0.55, 0.05);
          const blackMat = detail(0x15181d, 0.5, 0.3);
          const cols = 12;
          const areaW = W * 0.8; // 左侧 80% 排端子，右侧留给黑色模块
          const colW = areaW / cols;
          for (const sy of [-1, 1]) {
            const y = yCenter + sy * H * 0.22;
            for (let c = 0; c < cols; c += 1) {
              addUnitPart(
                new THREE.BoxGeometry(colW * 0.72, H * 0.3, 0.014),
                whiteMat,
                xCenter - W / 2 + (c + 0.5) * colW,
                y,
                faceZ + fs * 0.007,
              );
            }
            addUnitPart(
              new THREE.BoxGeometry(W * 0.14, H * 0.34, 0.016),
              blackMat,
              xCenter + W / 2 - W * 0.09,
              y,
              faceZ + fs * 0.008,
            );
          }
        } else if (isPcbUnit) {
          const greenMat = detail(0x2e8b3d, 0.72, 0.08);
          const chipMat = detail(0x15181d, 0.5, 0.3);
          const connMat = detail(0xe8eaee, 0.55, 0.05);
          const modW = W / 4;
          for (let i = 0; i < 4; i += 1) {
            const mx = xCenter - W / 2 + (i + 0.5) * modW;
            addUnitPart(
              new THREE.BoxGeometry(modW * 0.86, H * 0.84, 0.006),
              greenMat,
              mx,
              yCenter,
              faceZ + fs * 0.003,
            );
            addUnitPart(
              new THREE.BoxGeometry(modW * 0.3, H * 0.22, 0.004),
              chipMat,
              mx - modW * 0.15,
              yCenter + H * 0.14,
              faceZ + fs * 0.008,
            );
            addUnitPart(
              new THREE.BoxGeometry(modW * 0.2, H * 0.14, 0.004),
              chipMat,
              mx + modW * 0.18,
              yCenter - H * 0.06,
              faceZ + fs * 0.008,
            );
            addUnitPart(
              new THREE.BoxGeometry(modW * 0.5, H * 0.1, 0.008),
              connMat,
              mx,
              yCenter - H * 0.32,
              faceZ + fs * 0.01,
            );
          }
        } else {
          const ventMat = detail(0x11141a, 0.9, 0.1);
          const ledMat = new THREE.MeshStandardMaterial({
            color: 0x0f2a1a,
            emissive: new THREE.Color(0x3ddc84),
            emissiveIntensity: 1.3,
            roughness: 0.3,
          });
          detailMaterials.push(ledMat);
          for (let i = 0; i < 4; i += 1) {
            addUnitPart(
              new THREE.BoxGeometry(W * 0.5, 0.004, 0.002),
              ventMat,
              xCenter,
              yCenter + H * (0.2 - i * 0.1),
              faceZ + fs * 0.0006,
            );
          }
          for (const sx of [-1, 1]) {
            addUnitPart(
              new THREE.BoxGeometry(0.006, 0.006, 0.002),
              ledMat,
              xCenter + sx * W * 0.42,
              yCenter + H * 0.3,
              faceZ + fs * 0.001,
            );
          }
        }
      }

      // —— 第 58 轮：设备主体改由实例批渲染 ——
      // 必须在**所有重新挂载 / 换材质之后**做：板卡会把 body 挪进 cardGroup 并
      // 换成固定深灰面板材质，HD 单元会把它挪进 unitGroup。提前摘掉会让后面那两处
      // `xxx.add(body)` 把已 dispose 的几何重新挂回场景（双绘 + 崩）。
      // 板卡坞的 body 是 0.0001 的占位盒，没有渲染价值，跳过。
      let shellProxy: THREE.Mesh | null = null;
      if (!isBayFrame) {
        const params = (body.geometry as THREE.BoxGeometry).parameters;
        const host = body.parent ?? group;
        const bodyMaterial = body.material as THREE.MeshStandardMaterial;
        shellProxy = new THREE.Mesh(getShellUnitGeometry(), shellProxyMaterial);
        shellProxy.position.copy(body.position);
        shellProxy.rotation.copy(body.rotation);
        shellProxy.scale.set(params.width, params.height, params.depth);
        shellProxy.castShadow = false;
        shellProxy.receiveShadow = false;
        shellProxy.raycast = () => {};
        shellProxy.layers.set(PROXY_IDLE_LAYER);
        shellProxy.userData = {
          rackId: rack.id,
          deviceId: device.id,
          // deviceShell：让顶点色合并 / 静态合并 / detail 合批全部跳过代理。
          deviceShell: true,
          instanceOutlineProxy: true,
          shellCarrier: true,
        };
        host.add(shellProxy);
        host.remove(body);
        body.geometry.dispose();
        shellDescriptors.push({
          deviceId: device.id,
          carrier: shellProxy,
          colour: bodyMaterial.color.clone(),
          // 只有用原始机身材质的设备才随主题折算；板卡面板 / HD 单元是固定实物色。
          dataColour: body.material === material ? baseColour.clone() : null,
        });
      }

      const deviceModelGroup = cage ?? cardGroup ?? unitGroup ?? shellProxy ?? body;

      this.deviceMeshes.set(device.id, deviceModelGroup);
      // 板卡/坞的整体组与 deviceMeshes 相同，但显式登记后槽位快速路径
      // 可以把「轮廓目标」和「真实父组」统一处理，避免后续代理覆盖时漏移动。
      this.deviceModelGroups.set(device.id, deviceModelGroup);
      // 记下设备所在的机柜与安装面：选中设备时自动开对应面的门
      this.deviceFaces.set(device.id, {
        rackId: rack.id,
        face: device.face === "rear" ? "rear" : "front",
      });

      // 弹窗锚点：设备顶部前缘。弹窗浮在设备上方，不会被机身挡住。
      const anchor = new THREE.Object3D();
      anchor.position.set(
        xCenter,
        yCenter + boxHeight / 2,
        zCenter + deviceDepth / 2,
      );
      group.add(anchor);
      this.deviceAnchors.set(device.id, anchor);

      // 前面板细节：一条横向凹槽 + 状态指示灯（遥测驱动）。
      // 板卡坞是敞开框架、板卡有自己的面板细节，这两样会挡住它们 → 跳过。
      // 板卡 / 坞的状态由板卡灯阵表达。
      if (!isBayFrame && !isCard && !isHdUnit) {
        const bezelMaterial = new THREE.MeshStandardMaterial({
          color: palette.bezel,
          roughness: 0.85,
          metalness: 0.1,
        });
        bezelMaterials.push(bezelMaterial);
        const bezel = new THREE.Mesh(
          new THREE.BoxGeometry(deviceWidth * 0.96, boxHeight * 0.1, 0.008),
          bezelMaterial,
        );
        bezel.position.set(
          xCenter,
          yCenter + boxHeight * 0.32,
          zCenter +
            (device.face === "rear"
              ? -deviceDepth / 2 - 0.004
              : deviceDepth / 2 + 0.004),
        );
        group.add(bezel);
        // 面板凹槽与指示灯也归属该设备，否则点击它们会打断拾取链
        bezel.userData.rackId = rack.id;
        bezel.userData.deviceId = device.id;

        const ledMaterial = new THREE.MeshStandardMaterial({
          color: palette.ledBase,
          emissive: new THREE.Color(STATUS_COLOURS.unknown),
          emissiveIntensity: 0.6,
          roughness: 0.3,
        });
        ledMaterials.push(ledMaterial);
        const led = new THREE.Mesh(
          new THREE.SphereGeometry(Math.min(0.008, boxHeight * 0.16), 12, 12),
          ledMaterial,
        );
        led.position.set(
          xCenter + deviceWidth / 2 - 0.03,
          yCenter + boxHeight * 0.18,
          zCenter +
            (device.face === "rear"
              ? -deviceDepth / 2 - 0.006
              : deviceDepth / 2 + 0.006),
        );
        group.add(led);
        led.userData.rackId = rack.id;
        led.userData.deviceId = device.id;
        deviceLeds.set(device.id, ledMaterial);
      }

      // 第 64 轮：主体进实例批后没有逐设备材质了，只登记 id。
      deviceIds.add(device.id);

      // HD 板卡面板排版（参考图）：一列灯 + 一列文字，每个灯右侧印它的标签；
      // 网络板卡在灯列下方另有 RJ45 网口（LAN1 / LAN2）；底部是汇总标注
      // （型号 + 灯总数 + 各颜色灯数）。灯位各自独立材质，可单独绑定遥测点位。
      if (device.hdLightCount && device.hdLightCount > 0) {
        const count = Math.min(device.hdLightCount, 32);
        const panelW = isCard ? cardPanelW : deviceWidth * 0.9;
        const lightLabels = device.hdLightLabels ?? [];
        const portLabels = device.hdPortLabels ?? [];
        const lampSize = Math.min(0.0055, panelW * 0.13);
        const faceZ = isCard
          ? panelZ + fs * (CARD_PANEL_T + 0.001)
          : zCenter + fs * (deviceDepth / 2 + 0.008);

        // —— 自上而下的分区 ——
        const lampTop = yCenter + boxHeight * 0.42;
        const portW = Math.min(0.026, panelW * 0.54);
        const portH = 0.02;
        const portLabelH = 0.009;
        const portBlockH = portH + portLabelH + 0.007;
        const portsTotalH = portLabels.length * portBlockH;
        const summaryH = boxHeight * 0.13;
        const bottomReserve = boxHeight * 0.1; // 拉手 + 底部螺丝
        const lampBottomLimit =
          yCenter -
          boxHeight * 0.5 +
          bottomReserve +
          summaryH +
          portsTotalH +
          0.008;
        const pitch =
          count > 0 ? Math.min(0.014, (lampTop - lampBottomLimit) / count) : 0;
        const lampX = xCenter - panelW * 0.3;

        const parent = cardGroup ?? group;
        const addLabelPlane = (
          canvas: HTMLCanvasElement,
          planeW: number,
          planeH: number,
          px: number,
          py: number,
          key: string,
        ): { plane: THREE.Mesh | null; texture: THREE.CanvasTexture | null } => {
          const z = faceZ + fs * 0.0004;
          if (this.labelAtlasEnabled) {
            // 图集路径：只登记描述，等机柜建模结束后统一打成一张纹理 + 一个实例网格。
            labelDescriptors.push({
              key,
              deviceId: device.id,
              canvas,
              planeW,
              planeH,
              px,
              py,
              z,
              faceSign: fs,
              parent,
              alpha: device.simRemoved ? 0 : 1,
            });
            return { plane: null, texture: null };
          }
          const { plane, texture } = createLegacyLabelPlane(
            {
              key,
              deviceId: device.id,
              canvas,
              planeW,
              planeH,
              px,
              py,
              z,
              faceSign: fs,
              parent,
              alpha: device.simRemoved ? 0 : 1,
            },
            rack.id,
            labelMaterials,
          );
          parent.add(plane);
          return { plane, texture };
        };
        // —— 灯列 ——
        // 默认把同一设备的所有灯合并成一个 InstancedMesh：灯是纯状态件，
        // 颜色用 instanceColor 表达，没必要每个灯一个 Mesh / Material。
        const lampPositions: THREE.Vector3[] = [];
        for (let i = 0; i < count; i += 1) {
          lampPositions.push(
            new THREE.Vector3(lampX, lampTop - (i + 0.5) * pitch, faceZ),
          );
        }
        if (this.lightInstancingEnabled && count > 0) {
          // 只收集描述：整个机柜建模结束后按尺寸统一成池，避免每卡一个 draw call。
          const initial = new THREE.Color(LIGHT_APPEARANCE.offline.colour);
          for (let i = 0; i < count; i += 1) {
            const dummy = new THREE.Object3D();
            dummy.position.copy(lampPositions[i]!);
            // 第 56 轮：灯几何统一为单位盒，尺寸烘进实例矩阵（见 getLampUnitGeometry）。
            dummy.scale.set(lampSize, lampSize, LAMP_DEPTH);
            dummy.updateMatrix();
            lampPoolDescriptors.push({
              deviceId: device.id,
              index: i,
              parent,
              localMatrix: dummy.matrix.clone(),
              size: lampSize,
              colour: initial.clone(),
            });
          }
        } else {
          for (let i = 0; i < count; i += 1) {
            const lampMat = new THREE.MeshStandardMaterial({
              color: palette.ledBase,
              emissive: new THREE.Color(LIGHT_APPEARANCE.offline.colour),
              emissiveIntensity: 1.2,
              roughness: 0.25,
            });
            const lamp = new THREE.Mesh(
              new THREE.BoxGeometry(lampSize, lampSize, 0.002),
              lampMat,
            );
            lamp.position.copy(lampPositions[i]!);
            lamp.userData.rackId = rack.id;
            lamp.userData.deviceId = device.id;
            lamp.userData.lightIndex = i;
            parent.add(lamp);
            boardLights.set(`${device.id}:${i}`, {
              kind: "material",
              material: lampMat,
              blinkHz: 0,
              baseIntensity: 1.2,
            });
          }
        }

        // —— 文字列：每个灯右侧印它的标签 ——
        if (isCard && lightLabels.length > 0) {
          const rows = Math.min(count, lightLabels.length);
          const planeW = panelW * 0.56;
          const planeH = Math.max(0.004, pitch * rows);
          const canvas = document.createElement("canvas");
          // 窄长灯标签不需要 256px 宽：降到 160px 可让整柜图集稳定塞进 4096²，
          // 同时仍保留 4~5 个字符的清晰度。
          canvas.width = 160;
          canvas.height = Math.max(
            32,
            Math.round((160 * planeH) / planeW),
          );
          const ctx = canvas.getContext("2d");
          if (ctx) {
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            // 第 28 轮：板卡灯标签提亮到接近纯白，避免深色面板上显黑。
            ctx.fillStyle = "#ffffff";
            ctx.textBaseline = "middle";
            ctx.textAlign = "left";
            const rowPx = canvas.height / rows;
            ctx.font = `700 ${Math.max(8, Math.round(rowPx * 0.62))}px system-ui, "Segoe UI", sans-serif`;
            for (let i = 0; i < rows; i += 1) {
              ctx.fillText(lightLabels[i] ?? "", 4, rowPx * (i + 0.5));
            }
          }
          addLabelPlane(
            canvas,
            planeW,
            planeH,
            xCenter + panelW * 0.14,
            lampTop - planeH / 2,
            // 第 60 轮：静态标签改用**内容签名**做 key，同型号的卡共享一个格子。
            // 旧 key 是 `lights:${device.id}`，每张新放的卡都独占一个 164×1307 的格子
            // （≈214k px），一柜 36 张卡就能把 4096² 图集顶满 → 整柜退回独立平面。
            // 签名只收「决定画布内容」的量：画布尺寸 + 行数 + 实际印上去的文字。
            // （内容只由卡型 + 坞几何决定，与 device.id 无关，所以同签名必然同像素。）
            `lights|${canvas.width}x${canvas.height}|${rows}|${JSON.stringify(
              lightLabels.slice(0, rows),
            )}`,
          );
        }

        // —— RJ45 网口（LAN1 / LAN2…）：白框 + 深色腔体 + 卡扣缺口 + 金手指 ——
        if (isCard && portLabels.length > 0) {
          // 第 30 轮：插座单元按尺寸共享几何池，口数差异只体现为索引数量，
          // 基座 detail 不再因网口数不同而变成唯一几何。
          let frameMat: THREE.MeshStandardMaterial | null = null;
          let cavityMat: THREE.MeshStandardMaterial | null = null;
          let pinMat: THREE.MeshStandardMaterial | null = null;
          if (!this.socketPoolEnabled) {
            frameMat = new THREE.MeshStandardMaterial({
              color: 0xd8dde4,
              roughness: 0.55,
              metalness: 0.15,
            });
            cavityMat = new THREE.MeshStandardMaterial({
              color: 0x0b0d10,
              roughness: 0.85,
              metalness: 0.1,
            });
            pinMat = new THREE.MeshStandardMaterial({
              color: 0xd9a441,
              roughness: 0.35,
              metalness: 0.7,
            });
            detailMaterials.push(frameMat, cavityMat, pinMat);
          }
          let cursorY = lampTop - count * pitch - 0.006;
          portLabels.forEach((portLabel, index) => {
            const cy = cursorY - portH / 2;
            const px = xCenter;
            const socketParts: Array<[
              number,
              [number, number, number],
              number,
              number,
              number,
            ]> = [
              [3, [portW, portH, 0.003], 0, 0, 0.0005],
              [4, [portW * 0.82, portH * 0.72, 0.003], 0, portH * 0.04, 0.0012],
              [4, [portW * 0.34, portH * 0.22, 0.003], 0, -portH * 0.3, 0.0012],
            ];
            if (this.socketPoolEnabled) {
              for (const [part, dimensions, ox, oy, oz] of socketParts) {
                const dummy = new THREE.Object3D();
                dummy.position.set(px + ox, cy + oy, faceZ + fs * oz);
                dummy.updateMatrix();
                socketPoolDescriptors.push({
                  deviceId: device.id,
                  part,
                  dimensions,
                  parent,
                  localMatrix: dummy.matrix.clone(),
                });
              }
              for (let p = 0; p < 8; p += 1) {
                const dummy = new THREE.Object3D();
                dummy.position.set(
                  px - portW * 0.28 + p * portW * 0.08,
                  cy + portH * 0.22,
                  faceZ + fs * 0.0018,
                );
                dummy.updateMatrix();
                socketPoolDescriptors.push({
                  deviceId: device.id,
                  part: 5,
                  dimensions: [portW * 0.045, portH * 0.2, 0.002],
                  parent,
                  localMatrix: dummy.matrix.clone(),
                });
              }
            } else {
              for (const [part, dimensions, ox, oy, oz] of socketParts) {
                const partMesh = new THREE.Mesh(
                  new THREE.BoxGeometry(...dimensions),
                  part === 3 ? frameMat! : cavityMat!,
                );
                partMesh.position.set(px + ox, cy + oy, faceZ + fs * oz);
                partMesh.userData.rackId = rack.id;
                partMesh.userData.deviceId = device.id;
                parent.add(partMesh);
              }
              for (let p = 0; p < 8; p += 1) {
                const pin = new THREE.Mesh(
                  new THREE.BoxGeometry(portW * 0.045, portH * 0.2, 0.002),
                  pinMat!,
                );
                pin.position.set(
                  px - portW * 0.28 + p * portW * 0.08,
                  cy + portH * 0.22,
                  faceZ + fs * 0.0018,
                );
                pin.userData.rackId = rack.id;
                pin.userData.deviceId = device.id;
                parent.add(pin);
              }
            }
            // 网口标签
            const canvas = document.createElement("canvas");
            canvas.width = 192;
            canvas.height = 48;
            const ctx = canvas.getContext("2d");
            if (ctx) {
              ctx.clearRect(0, 0, canvas.width, canvas.height);
              ctx.fillStyle = "#ffffff";
              ctx.textAlign = "center";
              ctx.textBaseline = "middle";
              ctx.font = '700 30px system-ui, "Segoe UI", sans-serif';
              ctx.fillText(portLabel, canvas.width / 2, canvas.height / 2);
            }
            addLabelPlane(
              canvas,
              portW * 1.1,
              portLabelH,
              px,
              cursorY - portH - portLabelH / 2,
              // 第 60 轮：同样是内容签名 —— 画布只印 portLabel 一个词，
              // 所以「LAN1 / LAN2」全柜只需要两个格子，而不是每张网络卡各两个。
              `port|${canvas.width}x${canvas.height}|${portLabel}`,
            );
            cursorY -= portBlockH;
            void index;

            // —— RJ45 网线头（不绘制线缆）——
            // 第 30 轮：同尺寸网线头单元打成共享实例池；每口仍是 3 个部件，
            // 但全柜只占 3 个 draw call。逐口 alpha 走实例属性，动画只改这张卡的变换。
            // `?noLanPool=1` 保留旧的每口独立 Mesh / Material 路径供 A/B。
            const plugged = device.simLan?.[portLabel] !== false;
            const cableGroup = new THREE.Object3D();
            cableGroup.userData.lanCable = true;
            cableGroup.userData.lanPort = portLabel;
            cableGroup.userData.lanBaseZ = faceZ;
            // 共享池下这个 Object3D 只是状态载体：初始 z 必须与基准一致，
            // 否则首次动画前会被当作「已拔出 faceZ 距离」而整体偏移。
            cableGroup.position.z = faceZ;
            const fadeMaterials: THREE.MeshStandardMaterial[] = [];
            let lanSimObject: THREE.Object3D = cableGroup;
            if (this.lanPoolEnabled) {
              const addCablePart = (
                part: number,
                dimensions: [number, number, number],
                ox: number,
                oy: number,
                oz: number,
              ) => {
                const dummy = new THREE.Object3D();
                dummy.position.set(px + ox, cy + oy, faceZ + fs * oz);
                dummy.updateMatrix();
                lanPoolDescriptors.push({
                  deviceId: device.id,
                  portLabel,
                  part,
                  dimensions,
                  parent,
                  localMatrix: dummy.matrix.clone(),
                  faceSign: fs,
                  alpha: plugged ? 1 : 0,
                });
              };
              addCablePart(0, [portW * 0.76, portH * 0.68, 0.012], 0, 0, 0.007);
              addCablePart(1, [portW * 0.3, portH * 0.18, 0.006], 0, portH * 0.36, 0.011);
              addCablePart(2, [portW * 0.56, portH * 0.52, 0.01], 0, 0, 0.018);
            } else {
              const group = new THREE.Group();
              group.position.set(px, cy, faceZ);
              group.userData.lanCable = true;
              group.userData.lanPort = portLabel;
              group.userData.lanBaseZ = faceZ;
              group.userData.noInstancing = true;
              const cableMat = (
                hex: number,
                roughness: number,
                metalness: number,
              ) => {
                const m = new THREE.MeshStandardMaterial({
                  color: hex,
                  roughness,
                  metalness,
                  opacity: 1,
                });
                setDitheredFade(m);
                fadeMaterials.push(m);
                return m;
              };
              const shellMat = cableMat(0xb8c0c9, 0.45, 0.25);
              const latchMat = cableMat(0x2b3038, 0.5, 0.3);
              const bootMat = cableMat(0x1c2026, 0.65, 0.15);
              const addCablePart = (
                geo: THREE.BufferGeometry,
                mat: THREE.Material,
                ox: number,
                oy: number,
                oz: number,
              ) => {
                const part = new THREE.Mesh(geo, mat);
                part.position.set(ox, oy, fs * oz);
                part.userData.noShadow = true;
                part.userData.lanCable = true;
                part.userData.deviceId = device.id;
                part.raycast = () => {};
                group.add(part);
              };
              addCablePart(
                new THREE.BoxGeometry(portW * 0.76, portH * 0.68, 0.012),
                shellMat, 0, 0, 0.007,
              );
              addCablePart(
                new THREE.BoxGeometry(portW * 0.3, portH * 0.18, 0.006),
                latchMat, 0, portH * 0.36, 0.011,
              );
              addCablePart(
                new THREE.BoxGeometry(portW * 0.56, portH * 0.52, 0.01),
                bootMat, 0, 0, 0.018,
              );
              group.visible = plugged;
              for (const mat of fadeMaterials) mat.opacity = plugged ? 1 : 0;
              parent.add(group);
              lanSimObject = group;
            }
            lanSimObjects.set(`${device.id}:${portLabel}`, {
              kind: "lan",
              object: lanSimObject,
              fadeMaterials,
              faceSign: fs,
              progress: plugged ? 0 : 1,
              from: plugged ? 0 : 1,
              to: plugged ? 0 : 1,
              startedAt: 0,
              duration: LAN_CABLE_SIM_MS,
            });
          });
        }

        // —— 汇总标注：型号 + 灯总数 + 各颜色灯数（灯态变化时重绘）——
        if (isCard) {
          const labelCanvas = document.createElement("canvas");
          labelCanvas.width = CARD_LABEL_W;
          labelCanvas.height = CARD_LABEL_H;
          const { plane, texture } = addLabelPlane(
            labelCanvas,
            panelW * 0.86,
            summaryH,
            xCenter,
            yCenter - boxHeight * 0.5 + bottomReserve + summaryH / 2,
            `summary:${device.id}`,
          );
          const labelRuntime: CardLabelRuntime = {
            mesh: plane,
            canvas: labelCanvas,
            texture,
            atlas: null,
            cell: null,
            code: device.hdCardCode ?? "",
            sig: "",
          };
          cardLabels.set(device.id, labelRuntime);
          // 第 44 轮：**建完立刻画一次**。
          // 旧逻辑只在灯态下发（setBoardLight → refreshCardLabel）时才画，
          // 而图集是在这之后打包的 —— 一旦某次重建没有后续灯态下发
          // （复制坞走 scopedRebuild、且设备未绑定遥测），
          // 画布永远是空白，打包进图集后就是"有面板、没文字"。
          const initialStates =
            this.boardLightStates.get(device.id) ??
            Array.from(
              { length: device.hdLightCount ?? 0 },
              () => "offline" as LightState,
            );
          if (initialStates.length > 0) {
            drawCardLabel(labelRuntime, initialStates);
            labelRuntime.sig = initialStates.join(",");
          }
        }

        // 初始灯态（全灭），随后由 setBoardLight 逐灯覆盖；标注据此重绘
        this.boardLightStates.set(
          device.id,
          Array.from({ length: count }, () => "offline" as LightState),
        );
        this.refreshCardLabel(device.id);
      }
    };
    for (const device of rack.devices) buildDevice(device);

    // 第 30 轮：灯单元跨设备共享实例池。同尺寸灯共用一个 InstancedMesh，
    // 每个实例保留父组与局部矩阵，板卡插拔时统一重算（不再每卡一个 draw call）。
    // 第 56 轮：灯几何统一为单位盒（尺寸烘进实例矩阵），全柜所有灯合并成 **1 个池**，
    // 不再按灯尺寸分桶 —— 增量复制时永远复用同一个池，不会再溢出新建。
    if (this.lightInstancingEnabled && lampPoolDescriptors.length > 0) {
      const capacity = lampPoolCapacity(lampPoolDescriptors.length);
      const mesh = new THREE.InstancedMesh(
        createLampPoolGeometry(capacity).geometry,
        lampInstancedMaterial,
        capacity,
      );
      mesh.count = lampPoolDescriptors.length;
      mesh.uuid = stableInstancedUuid(`${rack.id}|lamp-pool`);
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.userData = {
        rackId: rack.id,
        noShadow: true,
        noInstancing: true,
        pooledLamps: true,
        instancedDeviceIds: lampPoolDescriptors.map(
          (descriptor) => descriptor.deviceId,
        ),
      };
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      mesh.frustumCulled = false;
      lampPoolDescriptors.forEach((descriptor, index) => {
        mesh.setMatrixAt(index, descriptor.localMatrix);
        mesh.setColorAt(index, descriptor.colour);
        boardLights.set(`${descriptor.deviceId}:${descriptor.index}`, {
          kind: "instance",
          mesh,
          index,
          parent: descriptor.parent,
          localMatrix: descriptor.localMatrix,
          deviceId: descriptor.deviceId,
          baseColour: descriptor.colour.clone(),
          currentColour: descriptor.colour.clone(),
          blinkHz: 0,
          baseIntensity: 1.2,
        });
      });
      hideUnusedInstances(mesh, lampPoolDescriptors.length, capacity);
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      contentRoot.add(mesh);
    }

    // 第 30 轮：RJ45 网线头按尺寸 + 部件打成共享池；逐口 alpha 走实例属性。
    const lanPools: THREE.InstancedMesh[] = [];
    const lanPoolInstances = new Map<string, LanPoolInstance[]>();
    if (this.lanPoolEnabled && lanPoolDescriptors.length > 0) {
      const lanBuckets = new Map<string, LanPoolDescriptor[]>();
      for (const descriptor of lanPoolDescriptors) {
        const key = [
          descriptor.part,
          ...descriptor.dimensions.map((value) => Math.round(value * 1e6)),
        ].join(":");
        const bucket = lanBuckets.get(key);
        if (bucket) bucket.push(descriptor);
        else lanBuckets.set(key, [descriptor]);
      }
      const partSpecs = [
        { color: 0xb8c0c9, roughness: 0.45, metalness: 0.25 },
        { color: 0x2b3038, roughness: 0.5, metalness: 0.3 },
        { color: 0x1c2026, roughness: 0.65, metalness: 0.15 },
      ];
      for (const bucket of lanBuckets.values()) {
        const first = bucket[0]!;
        const spec = partSpecs[first.part] ?? partSpecs[0]!;
        const geometry = new THREE.BoxGeometry(...first.dimensions);
        const capacity = poolCapacity(bucket.length);
        const alphas = new Float32Array(capacity);
        const alphaAttribute = new THREE.InstancedBufferAttribute(alphas, 1);
        alphaAttribute.setUsage(THREE.DynamicDrawUsage);
        geometry.setAttribute("poolAlpha", alphaAttribute);
        const material = getLanPoolMaterial(rack.id, spec);
        const mesh = new THREE.InstancedMesh(geometry, material, capacity);
        mesh.count = bucket.length;
        mesh.uuid = stableInstancedUuid(
          `${rack.id}|lan-pool|${first.part}|${first.dimensions
            .map((value) => Math.round(value * 1e6))
            .join(",")}`,
        );
        mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        mesh.castShadow = false;
        mesh.receiveShadow = false;
        mesh.frustumCulled = false;
        mesh.userData = {
          rackId: rack.id,
          noShadow: true,
          noInstancing: true,
          pooledLan: true,
          instancedDeviceIds: bucket.map((descriptor) => descriptor.deviceId),
          instancedLanPorts: bucket.map((descriptor) => descriptor.portLabel),
        };
        // 第 62 轮：必须排在所有实体批之后画（见 LAN_POOL_RENDER_ORDER）。
        mesh.renderOrder = LAN_POOL_RENDER_ORDER;
        bucket.forEach((descriptor, index) => {
          mesh.setMatrixAt(index, descriptor.localMatrix);
          alphas[index] = descriptor.alpha;
          const key = `${descriptor.deviceId}:${descriptor.portLabel}`;
          const list = lanPoolInstances.get(key) ?? [];
          list.push({
            mesh,
            index,
            parent: descriptor.parent,
            localMatrix: descriptor.localMatrix,
            alphaAttribute,
            faceSign: descriptor.faceSign,
          });
          lanPoolInstances.set(key, list);
        });
        hideUnusedInstances(mesh, bucket.length, capacity, alphaAttribute);
        mesh.instanceMatrix.needsUpdate = true;
        alphaAttribute.needsUpdate = true;
        contentRoot.add(mesh);
        lanPools.push(mesh);
      }
    }

    // 第 30 轮：RJ45 插座同样按尺寸 + 部件打成共享池。插座几何从设备 detail
    // 中摘出后，基座 detail 的几何指纹不再随网口数量变化，可跨设备复用。
    const socketPools: THREE.InstancedMesh[] = [];
    const socketPoolInstances: SocketPoolInstance[] = [];
    if (this.socketPoolEnabled && socketPoolDescriptors.length > 0) {
      const socketBuckets = new Map<string, SocketPoolDescriptor[]>();
      for (const descriptor of socketPoolDescriptors) {
        const key = [
          descriptor.part,
          ...descriptor.dimensions.map((value) => Math.round(value * 1e6)),
        ].join(":");
        const bucket = socketBuckets.get(key);
        if (bucket) bucket.push(descriptor);
        else socketBuckets.set(key, [descriptor]);
      }
      const socketSpecs = [
        { color: 0xd8dde4, roughness: 0.55, metalness: 0.15 },
        { color: 0x0b0d10, roughness: 0.85, metalness: 0.1 },
        { color: 0xd9a441, roughness: 0.35, metalness: 0.7 },
      ];
      for (const bucket of socketBuckets.values()) {
        const first = bucket[0]!;
        const spec = socketSpecs[first.part] ?? socketSpecs[0]!;
        // 第 61 轮：改用带 `socketAlpha` 的 NodeMaterial，整卡拔出时插座跟着渐隐。
        // 不再登记进 `detailMaterials`（那里会被复位成 transparent=false），
        // 降透明 / xray 由 `applyRackOpacity` 的插座池守卫接管。
        const material = getSocketPoolMaterial(rack.id, spec);
        const capacity = poolCapacity(bucket.length);
        const geometry = new THREE.BoxGeometry(...first.dimensions);
        const alphaAttribute = new THREE.InstancedBufferAttribute(
          new Float32Array(capacity).fill(1),
          1,
        );
        alphaAttribute.setUsage(THREE.DynamicDrawUsage);
        geometry.setAttribute("socketAlpha", alphaAttribute);
        const mesh = new THREE.InstancedMesh(geometry, material, capacity);
        mesh.count = bucket.length;
        mesh.uuid = stableInstancedUuid(
          `${rack.id}|socket-pool|${first.part}|${first.dimensions
            .map((value) => Math.round(value * 1e6))
            .join(",")}`,
        );
        mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        mesh.castShadow = true;
        mesh.receiveShadow = false;
        mesh.frustumCulled = false;
        mesh.userData = {
          rackId: rack.id,
          noShadow: false,
          noInstancing: true,
          pooledSocket: true,
          instancedDeviceIds: bucket.map((descriptor) => descriptor.deviceId),
        };
        bucket.forEach((descriptor, index) => {
          mesh.setMatrixAt(index, descriptor.localMatrix);
          socketPoolInstances.push({
            mesh,
            index,
            parent: descriptor.parent,
            localMatrix: descriptor.localMatrix,
            deviceId: descriptor.deviceId,
          });
        });
        hideUnusedInstances(mesh, bucket.length, capacity, alphaAttribute);
        mesh.instanceMatrix.needsUpdate = true;
        alphaAttribute.needsUpdate = true;
        contentRoot.add(mesh);
        socketPools.push(mesh);
      }
    }

    // 文字图集：每柜所有灯标签 / 端口标签 / 汇总标注合成一张纹理 + 一个实例网格。
    // 必须在设备循环之后建，才能一次性拿到本柜全部标签。
    const labelAtlas = this.labelAtlasEnabled
      ? buildLabelAtlas(rack.id, labelDescriptors, contentRoot, labelMaterials)
      : null;
    if (labelAtlas) {
      for (const [deviceId, label] of cardLabels) {
        label.atlas = labelAtlas;
        label.cell = labelAtlas.cells.get(`summary:${deviceId}`) ?? null;
        // 设备循环里画布已填好，但当时图集还没建；这里强制刷一次对应小格。
        label.sig = "";
        this.refreshCardLabel(deviceId);
      }
    } else if (this.labelAtlasEnabled) {
      // 第 53 轮：图集打不下（超大柜）时**必须兜底**。
      // 设备循环里 `addLabelPlane` 在图集模式下只登记描述、返回 `{plane:null,
      // texture:null}`；旧代码此时什么都不做，整柜文字直接消失。
      for (const descriptor of labelDescriptors) {
        const { plane, texture } = createLegacyLabelPlane(
          descriptor,
          rack.id,
          labelMaterials,
        );
        descriptor.parent.add(plane);
        if (!descriptor.key.startsWith("summary:")) continue;
        const label = cardLabels.get(descriptor.deviceId);
        if (!label) continue;
        label.mesh = plane;
        label.texture = texture;
        label.atlas = null;
        label.cell = null;
      }
    }

    // 机柜弹窗锚点：柜顶中心正上方
    const rackAnchor = new THREE.Object3D();
    rackAnchor.position.set(0, heightM + 0.05, 0);
    group.add(rackAnchor);
    this.rackAnchors.set(rack.id, rackAnchor);

    // 机柜顶部常驻名称标签：浮在柜顶正上方，默认可见；
    // 选中该柜且弹出弹窗时由 setRackLabelHidden() 隐藏，避免与弹窗重复。
    // 标签最大宽度按机柜实体宽度折算（不超过机柜宽），状态汇总超宽时换行
    const labelMaxW = clamp(Math.round((widthM / 0.18) * 64), 200, 380);
    const labelSprite = makeRackLabelSprite(rack.name ?? rack.id, [], labelMaxW);
    labelSprite.position.set(0, heightM + 0.14, 0);
    group.add(labelSprite);

    // 投影只保留柜体 / 设备主体 / 门板等大体积件。细小 detail（连接器、导轨、
    // 螺丝、端口文字）在阴影贴图里几乎看不出来，却会逐件多一次 draw call。
    const shadowDetailExclusions = new Set<THREE.Material>(detailMaterials);
    group.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (!mesh.isMesh || mesh.userData.noShadow === true) return;
      const material = mesh.material as THREE.Material | undefined;
      if (
        material &&
        (shadowDetailExclusions.has(material) ||
          material.transparent ||
          Boolean((material as THREE.MeshBasicMaterial).map))
      ) {
        mesh.castShadow = false;
        return;
      }
      mesh.castShadow = true;
    });

    // 性能 P0：合并同父 + 同材质 + 同设备的静态细节件，降低 draw call。
    // 必须在 castShadow 遍历之后，合并出的新 mesh 才能继承投影状态。
    if (MERGE_STATIC_DETAILS) {
      mergeStaticDetailMeshes(group, new Set(detailMaterials));
    }
    // 性能下一步：同一设备内跨材质的静态 detail 用顶点色再合成一个 mesh。
    if (this.vertexMergeEnabled) {
      mergeDeviceDetailVertexColors(
        group,
        detailMaterials,
        new Set<THREE.Material>([
          ...bezelMaterials,
          ...ledMaterials,
          ...labelMaterials,
          ...[...boardLights.values()].flatMap((light) =>
            light.kind === "material" ? [light.material] : [],
          ),
        ]),
      );
    }
    // 性能下一步：顶点色合并后的静态 detail 按几何签名做 InstancedMesh 批处理。
    // 动画 / 状态件已在各自 Group 上标记 noInstancing，不会进入批次。
    const sharedDetailBatches = this.instancingEnabled
      ? batchStaticDeviceDetails(
          rack.id,
          group,
          contentRoot,
          this.deviceMeshes,
          this.instanceColorEnabled,
          true,
        )
      : [];
    // 所有共享批材质都要跟着整柜透明度 / xray 走；空开状态窗同样是克隆材质。
    for (const batch of sharedDetailBatches) {
      detailMaterials.push(batch.mesh.material as THREE.MeshStandardMaterial);
    }
    // 已进共享批的 detail 材质不能再逐卡改 opacity（会影响批内所有卡）。
    // 与顶点色 detail 的处理一致：从整卡渐隐列表摘掉，拔出改由逐实例 alpha 收起。
    if (sharedDetailBatches.length > 0) {
      const batchedMaterials = new Set<THREE.Material>(
        sharedDetailBatches.flatMap((batch) => [
          batch.sourceMaterial,
          batch.mesh.material as THREE.Material,
        ]),
      );
      for (const sim of simObjects.values()) {
        if (sim.kind !== "card" || !sim.fadeMaterials) continue;
        sim.fadeMaterials = sim.fadeMaterials.filter(
          (material) => !batchedMaterials.has(material),
        );
      }
    }

    // 顶点色合并 / 静态实例化会替换 cardGroup 内部的 detail 材质：建模阶段收集的
    // cardFadeMaterials 还指向已被移除的旧材质，合并后的绿色 PCB / 芯片等因此不会
    // 跟着渐隐。这里按当前仍在 cardGroup 里的真实 Mesh 重建渐隐材质列表；
    // 已进共享批的 mesh 已从 cardGroup 摘除，继续走 batchAlpha 逐实例渐隐。
    for (const sim of simObjects.values()) {
      if (sim.kind !== "card") continue;
      const materials = new Set<THREE.Material>();
      sim.object.traverse((object) => {
        const mesh = object as THREE.Mesh;
        if (!mesh.isMesh || mesh.userData.lanCable === true) return;
        // 第 58 轮：轮廓代理用的是全场景共享材质，改它的 opacity 会牵连所有设备。
        if (mesh.userData.instanceOutlineProxy === true) return;
        const candidates = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const material of candidates) {
          if (!material) continue;
          material.transparent = true;
          materials.add(material);
        }
      });
      sim.fadeMaterials = [...materials];
    }

    // 透明拾取盒共享池：拔出态可见性由 sim.placeholder.visible 驱动。
    const placeholderPool = this.placeholderPoolEnabled
      ? buildPlaceholderPool(rack.id, group, contentRoot)
      : null;

    // 性能 P3：把柜内设备统一收进 contentRoot。原对象引用（deviceMeshes /
    // cardLabels / simObjects / deviceAnchors 等）不变；contentRoot 不做位移，
    // 重挂后局部坐标也不变。LOD 只切 contentRoot.visible，不碰子对象自身的
    // visible（插拔动画、透明拾取盒仍由状态机独立控制）。
    // 门板属于外观件，绝不进内部组（关门隐藏内部时门必须保留）。
    const doorPivots = new Set<THREE.Object3D>(doors.map((door) => door.pivot));
    for (const child of [...group.children]) {
      if (child === contentRoot || child === wireGroup || doorPivots.has(child)) continue;
      let ownsDevice = false;
      child.traverse((object) => {
        if (typeof object.userData.deviceId === "string") ownsDevice = true;
      });
      if (ownsDevice) contentRoot.add(child);
    }

    const runtime: RackRuntime = {
      id: rack.id,
      group,
      deviceSlots: new Map(),
      poolFreeSlots: new Map(),
      lampPoolMeshes: [],
      heightM,
      lodContent: contentRoot,
      lodFar: false,
      isolationBeams,
      isolationBeamMaterial: beamMaterial,
      contentWireGroup,
      exteriorMaterials,
      deviceIds,
      deviceLeds,
      frameMaterials,
      sideMaterials,
      wireMaterials,
      bezelMaterials,
      ledMaterials,
      detailMaterials,
      wireGroup,
      labelSprite,
      boardLights,
      simObjects,
      lanSimObjects,
      cardLabels,
      labelMaterials,
      labelAtlas,
      sharedDetailBatches,
      shellBatches: [],
      placeholderPool,
      lanPoolMeshes: lanPools,
      lanPoolInstances,
      socketPoolMeshes: socketPools,
      socketPoolInstances,
      rackWidthM: widthM,
      rackHeightM: heightM,
      labelName: rack.name ?? rack.id,
      labelSig: "",
      doors,
    };
    // 第 58 轮：设备主体实例批（必须在 buildDevice 全部跑完、runtime 建好之后）。
    this.appendShellInstances(runtime, rack.id, shellDescriptors);
    runtime.deviceSlots = collectDeviceInstanceSlots(runtime);
    // 第 54 轮：**从零增量建模**。
    // 旧代码这里只是 `runtime.buildFromScratch = buildDevice`，但从来没人调用；
    // 而且直接调用也不对 —— `buildDevice` 只往 `lampPoolDescriptors` /
    // `lanPoolDescriptors` / `socketPoolDescriptors` / `labelDescriptors` 里 push，
    // 这些收集器在收尾阶段就已经被打包消费过了，增量 push 的描述符**不会产生任何
    // 渲染实例**（灯 / 网线头 / 插座 / 文字全都不出现）。
    //
    // 做法：记下游标 → 调 buildDevice → 把新增描述符**从共享收集器里摘出来**，
    // 为这一台设备建**专属小池**（不进共享池、不动图集），标签走独立平面。
    // 代价是新设备多几个 draw call；收益是消掉 `no-template` 导致的整柜重建
    // （实测占整柜重建的 7/9）。
    runtime.buildFromScratch = (device: RackSceneDevice): void => {
      const mark = {
        lamp: lampPoolDescriptors.length,
        lan: lanPoolDescriptors.length,
        socket: socketPoolDescriptors.length,
        label: labelDescriptors.length,
        shell: shellDescriptors.length,
      };
      buildDevice(device);
      const newLamps = lampPoolDescriptors.splice(mark.lamp);
      const newLans = lanPoolDescriptors.splice(mark.lan);
      const newSockets = socketPoolDescriptors.splice(mark.socket);
      const newLabels = labelDescriptors.splice(mark.label);
      const newShells = shellDescriptors.splice(mark.shell);
      const created: THREE.InstancedMesh[] = [];

      // —— 灯：优先复用本柜已有的灯池（单位盒 + 共享材质，语义完全等价）——
      if (this.lightInstancingEnabled && newLamps.length > 0) {
        const need = newLamps.length;
        let pool: THREE.InstancedMesh | null = null;
        for (const candidate of runtime.lampPoolMeshes) {
          if (candidate.userData?.pooledLamps !== true) continue;
          if ((runtime.poolFreeSlots.get(candidate)?.length ?? 0) >= need) {
            pool = candidate;
            break;
          }
        }
        if (!pool) {
          // 留足冗余：后续拿这台设备当模板复制时，专属池也要有空闲槽位。
          const capacity = lampPoolCapacity(need);
          const mesh = new THREE.InstancedMesh(
            createLampPoolGeometry(capacity).geometry,
            lampInstancedMaterial,
            capacity,
          );
          mesh.count = 0;
          mesh.uuid = stableInstancedUuid(`${rack.id}|lamp-pool-inc|${device.id}`);
          mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
          mesh.userData = {
            rackId: rack.id,
            noShadow: true,
            noInstancing: true,
            pooledLamps: true,
            instancedDeviceIds: [],
          };
          mesh.castShadow = false;
          mesh.receiveShadow = false;
          mesh.frustumCulled = false;
          hideUnusedInstances(mesh, 0, capacity);
          contentRoot.add(mesh);
          runtime.lampPoolMeshes.push(mesh);
          // 注意：**不要** push 进 created —— 收尾循环会按 `[count..capacity)`
          // 重算空闲槽位，而 allocatePoolSlot 是从尾部 pop（count 被顶到容量上限），
          // 重算会把空闲列表清空，后续设备就再也复用不到这个池了。
          const free: number[] = [];
          for (let i = 0; i < capacity; i += 1) free.push(i);
          runtime.poolFreeSlots.set(mesh, free);
          this.instancedMeshes.add(mesh);
          pool = mesh;
        }
        for (const descriptor of newLamps) {
          const index = allocatePoolSlot(runtime, pool);
          if (index < 0) break;
          pool.setMatrixAt(index, descriptor.localMatrix);
          pool.setColorAt(index, descriptor.colour);
          boardLights.set(`${descriptor.deviceId}:${descriptor.index}`, {
            kind: "instance",
            mesh: pool,
            index,
            parent: descriptor.parent,
            localMatrix: descriptor.localMatrix,
            deviceId: descriptor.deviceId,
            baseColour: descriptor.colour.clone(),
            currentColour: descriptor.colour.clone(),
            blinkHz: 0,
            baseIntensity: 1.2,
          });
        }
        pool.instanceMatrix.needsUpdate = true;
        if (pool.instanceColor) pool.instanceColor.needsUpdate = true;
      }

      // —— 网线头：按 部件 + 尺寸 分桶 ——
      if (this.lanPoolEnabled && newLans.length > 0) {
        const partSpecs = [
          { color: 0xb8c0c9, roughness: 0.45, metalness: 0.25 },
          { color: 0x2b3038, roughness: 0.5, metalness: 0.3 },
          { color: 0x1c2026, roughness: 0.65, metalness: 0.15 },
        ];
        const buckets = new Map<string, LanPoolDescriptor[]>();
        for (const descriptor of newLans) {
          const key = [
            descriptor.part,
            ...descriptor.dimensions.map((value) => Math.round(value * 1e6)),
          ].join(":");
          const bucket = buckets.get(key);
          if (bucket) bucket.push(descriptor);
          else buckets.set(key, [descriptor]);
        }
        for (const bucket of buckets.values()) {
          const first = bucket[0]!;
          const spec = partSpecs[first.part] ?? partSpecs[0]!;
          const geometry = new THREE.BoxGeometry(...first.dimensions);
          const capacity = poolCapacity(bucket.length);
          const alphas = new Float32Array(capacity);
          const alphaAttribute = new THREE.InstancedBufferAttribute(alphas, 1);
          alphaAttribute.setUsage(THREE.DynamicDrawUsage);
          geometry.setAttribute("poolAlpha", alphaAttribute);
          const mesh = new THREE.InstancedMesh(
            geometry,
            getLanPoolMaterial(rack.id, spec),
            capacity,
          );
          mesh.count = bucket.length;
          mesh.uuid = stableInstancedUuid(
            `${rack.id}|lan-pool-inc|${device.id}|${first.part}|${first.dimensions
              .map((value) => Math.round(value * 1e6))
              .join(",")}`,
          );
          mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
          mesh.castShadow = false;
          mesh.receiveShadow = false;
          mesh.frustumCulled = false;
          mesh.userData = {
            rackId: rack.id,
            noShadow: true,
            noInstancing: true,
            pooledLan: true,
            instancedDeviceIds: bucket.map((descriptor) => descriptor.deviceId),
            instancedLanPorts: bucket.map((descriptor) => descriptor.portLabel),
          };
          // 第 62 轮：必须排在所有实体批之后画（见 LAN_POOL_RENDER_ORDER）。
          mesh.renderOrder = LAN_POOL_RENDER_ORDER;
          bucket.forEach((descriptor, index) => {
            mesh.setMatrixAt(index, descriptor.localMatrix);
            alphas[index] = descriptor.alpha;
            const key = `${descriptor.deviceId}:${descriptor.portLabel}`;
            const list = lanPoolInstances.get(key) ?? [];
            list.push({
              mesh,
              index,
              parent: descriptor.parent,
              localMatrix: descriptor.localMatrix,
              alphaAttribute,
              faceSign: descriptor.faceSign,
            });
            lanPoolInstances.set(key, list);
          });
          hideUnusedInstances(mesh, bucket.length, capacity, alphaAttribute);
          mesh.instanceMatrix.needsUpdate = true;
          alphaAttribute.needsUpdate = true;
          contentRoot.add(mesh);
          runtime.lanPoolMeshes.push(mesh);
          created.push(mesh);
        }
      }

      // —— RJ45 插座：按 部件 + 尺寸 分桶 ——
      if (this.socketPoolEnabled && newSockets.length > 0) {
        const socketSpecs = [
          { color: 0xd8dde4, roughness: 0.55, metalness: 0.15 },
          { color: 0x0b0d10, roughness: 0.85, metalness: 0.1 },
          { color: 0xd9a441, roughness: 0.35, metalness: 0.7 },
        ];
        const buckets = new Map<string, SocketPoolDescriptor[]>();
        for (const descriptor of newSockets) {
          const key = [
            descriptor.part,
            ...descriptor.dimensions.map((value) => Math.round(value * 1e6)),
          ].join(":");
          const bucket = buckets.get(key);
          if (bucket) bucket.push(descriptor);
          else buckets.set(key, [descriptor]);
        }
        for (const bucket of buckets.values()) {
          const first = bucket[0]!;
          const spec = socketSpecs[first.part] ?? socketSpecs[0]!;
          // 第 61 轮：与全量建池同构 —— NodeMaterial + `socketAlpha`。
          const material = getSocketPoolMaterial(rack.id, spec);
          const capacity = poolCapacity(bucket.length);
          const geometry = new THREE.BoxGeometry(...first.dimensions);
          const alphaAttribute = new THREE.InstancedBufferAttribute(
            new Float32Array(capacity).fill(1),
            1,
          );
          alphaAttribute.setUsage(THREE.DynamicDrawUsage);
          geometry.setAttribute("socketAlpha", alphaAttribute);
          const mesh = new THREE.InstancedMesh(geometry, material, capacity);
          mesh.count = bucket.length;
          mesh.uuid = stableInstancedUuid(
            `${rack.id}|socket-pool-inc|${device.id}|${first.part}|${first.dimensions
              .map((value) => Math.round(value * 1e6))
              .join(",")}`,
          );
          mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
          mesh.castShadow = true;
          mesh.receiveShadow = false;
          mesh.frustumCulled = false;
          mesh.userData = {
            rackId: rack.id,
            noShadow: false,
            noInstancing: true,
            pooledSocket: true,
            instancedDeviceIds: bucket.map((descriptor) => descriptor.deviceId),
          };
          bucket.forEach((descriptor, index) => {
            mesh.setMatrixAt(index, descriptor.localMatrix);
            socketPoolInstances.push({
              mesh,
              index,
              parent: descriptor.parent,
              localMatrix: descriptor.localMatrix,
              deviceId: descriptor.deviceId,
            });
          });
          hideUnusedInstances(mesh, bucket.length, capacity, alphaAttribute);
          mesh.instanceMatrix.needsUpdate = true;
          alphaAttribute.needsUpdate = true;
          contentRoot.add(mesh);
          runtime.socketPoolMeshes.push(mesh);
          created.push(mesh);
        }
      }

      // —— 文字：第 59 轮起增量标签也进图集 ——
      // 图集没有就按需建一张（空柜起步的柜子建柜时没有任何标签可打包），
      // 格子不够就扩容。仍然放不下才退回独立平面 + CanvasTexture。
      const labelAtlas = newLabels.length > 0 ? this.ensureLabelAtlas(runtime) : null;
      for (const descriptor of newLabels) {
        const isSummary = descriptor.key.startsWith("summary:");
        const appended = labelAtlas
          ? appendAtlasLabel(runtime, labelAtlas, descriptor)
          : -1;
        if (appended >= 0 && labelAtlas) {
          if (!isSummary) continue;
          const label = cardLabels.get(descriptor.deviceId);
          if (!label) continue;
          label.mesh = null;
          label.texture = null;
          label.atlas = labelAtlas;
          label.cell = labelAtlas.cells.get(descriptor.key) ?? null;
          continue;
        }
        const { plane, texture } = createLegacyLabelPlane(
          descriptor,
          rack.id,
          labelMaterials,
        );
        descriptor.parent.add(plane);
        if (!isSummary) continue;
        const label = cardLabels.get(descriptor.deviceId);
        if (!label) continue;
        label.mesh = plane;
        label.texture = texture;
        label.atlas = null;
        label.cell = null;
      }

      // —— 收养进 contentRoot（LOD / 关门只切这一组，留在 group 上会穿透）——
      const adopted: THREE.Object3D[] = [];
      for (const child of [...group.children]) {
        if (child === contentRoot || child === wireGroup || doorPivots.has(child)) {
          continue;
        }
        let owns = false;
        child.traverse((object) => {
          if (object.userData?.deviceId === device.id) owns = true;
        });
        if (!owns) continue;
        contentRoot.add(child);
        adopted.push(child);
      }

      // —— 投影标记（与 buildRack 收尾同口径）——
      const shadowExclusions = new Set<THREE.Material>(detailMaterials);
      for (const root of adopted) {
        root.traverse((obj) => {
          const mesh = obj as THREE.Mesh;
          if (!mesh.isMesh || mesh.userData.noShadow === true) return;
          const material = mesh.material as THREE.Material | undefined;
          if (
            material &&
            (shadowExclusions.has(material) ||
              material.transparent ||
              Boolean((material as THREE.MeshBasicMaterial).map))
          ) {
            mesh.castShadow = false;
            return;
          }
          mesh.castShadow = true;
        });
      }

      // —— 第 57 轮：增量设备也进共享 detail 批 ——
      // 必须放在投影标记之后：合批键里带 castShadow，顺序反了会分错批。
      // 从零建模的几何是新建的，合批后可以 dispose。
      this.appendDeviceDetailBatches(runtime, rack.id, device.id, true);

      // —— 第 58 轮：增量设备的主体也进实例批 ——
      // 载体代理已经被上面的「收养」搬进 contentRoot，这里只需登记实例。
      this.appendShellInstances(runtime, rack.id, newShells);

      // —— 账本：槽位、空闲槽位、越界守卫登记 ——
      runtime.deviceSlots = collectDeviceInstanceSlots(runtime);
      for (const mesh of created) {
        const capacity = mesh.instanceMatrix.count;
        const free: number[] = [];
        for (let i = mesh.count; i < capacity; i += 1) free.push(i);
        runtime.poolFreeSlots.set(mesh, free);
        this.instancedMeshes.add(mesh);
      }
      this.markDirty();
    };
    // 收集所有跨设备池的空闲槽位。mesh.count 只覆盖在用槽位，容量来自
    // instanceMatrix.count；新增设备先取这里，取不到才回退整柜重建。
    const poolMeshes: THREE.InstancedMesh[] = [
      ...runtime.sharedDetailBatches.map((batch) => batch.mesh),
      ...(runtime.placeholderPool?.meshes ?? []),
      ...runtime.lanPoolMeshes,
      ...runtime.socketPoolMeshes,
      ...(runtime.labelAtlas ? [runtime.labelAtlas.mesh] : []),
    ];
    contentRoot.traverse((object) => {
      const mesh = object as THREE.InstancedMesh;
      if (mesh.isInstancedMesh && mesh.userData?.pooledLamps === true) {
        runtime.lampPoolMeshes.push(mesh);
        poolMeshes.push(mesh);
      }
    });
    for (const mesh of poolMeshes) {
      const capacity = mesh.instanceMatrix.count;
      const free: number[] = [];
      for (let i = mesh.count; i < capacity; i += 1) free.push(i);
      runtime.poolFreeSlots.set(mesh, free);
    }
    // 第 43 轮：兜底补齐归属。
    // 增量移动（tryApplyVerticalDelta / tryApplyProjectionDelta / tryApplyRailDelta）
    // 全靠 `userData.deviceId` 找对象。历史上有些内部件创建时漏了这行标注
    // （例如坞的顶盖：735 × 683 × 11mm，恰好落在坞 A 顶面 U24），
    // 于是移动坞后它就"留在原地" —— 用户看到的就是"隔板没跟着走"。
    // 这里按 Y 位置给**唯一覆盖**的设备补上归属；有歧义（被多个设备覆盖）就不标，
    // 宁可保持原样也不挂错。
    this.tagOrphanParts(rack, group, unitM);
    // 第 51 轮：登记本柜所有实例化网格，供每帧越界守卫使用。
    group.traverse((object) => {
      if ((object as THREE.InstancedMesh).isInstancedMesh === true) {
        this.instancedMeshes.add(object as THREE.InstancedMesh);
      }
    });
    return runtime;
  }

  /** 对所有机柜重算隔离架（增量路径收尾用）。 */
  private refreshAllIsolationBeams(racks: RackSceneRack[]): void {
    for (const runtime of this.racks) {
      const match = racks.find((rack) => rack.id === runtime.id);
      if (!match) continue;
      this.refreshIsolationBeams(runtime, match, runtime.lodContent, rackUnitMeters(match), {
        widthM: rackWidthMeters(match),
        depthM: match.depthMm / 1000,
        postSize: 0.035,
      });
    }
  }

  /**
   * 重算 HD 柜的 U 形隔离架（第 43 轮）。
   *
   * 隔离架只在「相邻两个坞的 gap 恰好等于 2U」时出现（`computeBeamRanges` 的
   * 唯一触发条件），是彻头彻尾的**派生几何**。它在 buildRack 时算一次是对的，
   * 但增量移动坞后必须重算 —— 否则坞移走了、架子还钉在原来的 U 位，
   * 就是用户看到的"隔板没在正确位置生成"。
   *
   * 全删重建：每个 range 只有 3 个 box，量极小，比维护差量映射可靠得多。
   */
  private refreshIsolationBeams(
    runtime: RackRuntime,
    rack: RackSceneRack,
    contentRoot: THREE.Object3D,
    unitM: number,
    dims: { widthM: number; depthM: number; postSize: number },
  ): void {
    // 第 46 轮：**不要 dispose**。
    // 上一版每次重算都 remove + geometry.dispose() 再新建，但上一帧提交的
    // GPU 命令缓冲区可能还在队列里引用这个 buffer —— WebGPU 会报
    // `[Buffer] used in submit while destroyed`，随后整帧命令缓冲区作废。
    // 改为「复用现有 mesh、只改位置与可见性，不足才补建」，永不在热路径销毁资源。

    const frameUnits = rack.devices
      .filter((device) => !!device.slug?.startsWith("hd-frame-"))
      .map((device) => ({
        bottomU: device.position / UNITS_PER_U,
        heightU: device.uHeight ?? 12,
      }));
    const beamRanges = computeBeamRanges(frameUnits);
    if (beamRanges.length === 0) return;

    const beamMaterial = runtime.isolationBeamMaterial;
    if (!beamMaterial) return;
    const beamH = unitM * 2;
    // 隔离架 = 贯穿柜内净宽与**全深**的搁板（U 形：底板 + 两侧竖板）。
    const beamW = dims.widthM - dims.postSize * 2 - 0.01;
    const beamD = dims.depthM - dims.postSize * 2;
    const plateT = beamH * 0.18;
    let used = 0;
    for (const range of beamRanges) {
      const y = (range.bottom - 1) * unitM + beamH / 2;
      const parts: Array<[number, number, number, number, number, number]> = [
        [beamW, plateT, beamD, 0, y - beamH / 2 + plateT / 2, 0],
        [plateT, beamH, beamD, -beamW / 2 + plateT / 2, y, 0],
        [plateT, beamH, beamD, beamW / 2 - plateT / 2, y, 0],
      ];
      for (const [w, h, d, px, py, pz] of parts) {
        let beam = runtime.isolationBeams[used];
        if (!beam) {
          beam = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), beamMaterial);
          beam.userData.isolationBeam = true;
          contentRoot.add(beam);
          runtime.isolationBeams.push(beam);
        }
        beam.position.set(px, py, pz);
        beam.visible = true;
        used += 1;
      }
    }
    // 多出来的旧架只隐藏，不销毁（下次复用）
    for (let i = used; i < runtime.isolationBeams.length; i += 1) {
      const beam = runtime.isolationBeams[i];
      if (beam) beam.visible = false;
    }
  }

  /**
   * 给机柜内部未标注 deviceId 的静态件补归属（只补无歧义的）。
   * 机柜本体（rackShell）与已标注的件跳过。
   */
  private tagOrphanParts(
    rack: RackSceneRack,
    group: THREE.Group,
    unitM: number,
  ): void {
    const ranges = rack.devices.map((device) => {
      const bottom = (device.position / UNITS_PER_U - 1) * unitM;
      const height = Math.max(device.uHeight ?? 1, 0.5) * unitM;
      return { id: device.id, y0: bottom - 0.012, y1: bottom + height + 0.012 };
    });
    // 必须递归：漏标的件常常挂在中间层 Group（如坞的 cage/框架组）下，
    // 只扫 group.children 会全部漏掉。
    group.traverse((child) => {
      const mesh = child as THREE.Mesh;
      if (!mesh.isMesh) return;
      const ud = mesh.userData as Record<string, unknown>;
      if (
        typeof ud.deviceId === "string" ||
        ud.rackShell === true ||
        ud.isolationBeam === true
      ) {
        return;
      }
      const y = child.position.y;
      let matched: string | null = null;
      let count = 0;
      for (const range of ranges) {
        if (y >= range.y0 && y <= range.y1) {
          matched = range.id;
          count += 1;
        }
      }
      if (matched && count === 1) ud.deviceId = matched;
    });
  }

  /**
   * HD 导轨建模（2D 是权威源，这里只读排布结果）：
   * - 导轨架 = 电源支架（蓝色安装板）+ 35mm DIN 轨道 —— 该模块的基础模型；
   * - 导轨器件（空开 / 电源 / 大电源）按**相对导轨左端的毫米坐标**摆在轨道上，
   *   器件本体就是它的实际宽 / 高 / 进深，不按 U 位拉伸。
   */
  private buildRailObject(
    rack: RackSceneRack,
    group: THREE.Group,
    device: RackSceneDevice,
    ctx: {
      interiorWidth: number;
      depthM: number;
      unitM: number;
      deviceHeight: number;
      detailMaterials: THREE.MeshStandardMaterial[];
      deviceIds: Set<string>;
      simObjects: Map<string, DeviceSimRuntime>;
      railDepthM: number;
    },
  ): void {
    const {
      interiorWidth,
      depthM,
      unitM,
      deviceHeight,
      detailMaterials,
      deviceIds,
      simObjects,
      railDepthM,
    } = ctx;

    const fs = device.face === "rear" ? -1 : 1;
    // 器件前沿与其它设备一样退在门框以内；支架再往里退一个"最大器件进深"
    const frontPlane =
      fs > 0 ? depthM / 2 - DEVICE_FRONT_INSET_M : -depthM / 2 + DEVICE_FRONT_INSET_M;
    const plateT = 0.006;
    const plateZ = frontPlane - fs * (railDepthM + plateT);
    const yBottom = (device.position / UNITS_PER_U - 1) * unitM;
    const yMid = yBottom + deviceHeight / 2;

    const railGroup = new THREE.Group();
    group.add(railGroup);
    // 实物色细节件：不随主题改色，但登记进 detailMaterials，
    // 这样"选中其他机柜"时它们会跟着整柜一起降透明。
    const detail = (hex: number, roughness: number, metalness: number) => {
      const m = new THREE.MeshStandardMaterial({ color: hex, roughness, metalness });
      detailMaterials.push(m);
      return m;
    };
    const add = (
      geo: THREE.BufferGeometry,
      mat: THREE.Material,
      px: number,
      py: number,
      pz: number,
    ): THREE.Mesh => {
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(px, py, pz);
      mesh.userData.rackId = rack.id;
      mesh.userData.deviceId = device.id;
      railGroup.add(mesh);
      return mesh;
    };

    const register = (anchorX: number, anchorY: number, anchorZ: number): void => {
      this.deviceMeshes.set(device.id, railGroup);
      this.deviceModelGroups.set(device.id, railGroup);
      this.deviceFaces.set(device.id, {
        rackId: rack.id,
        face: device.face === "rear" ? "rear" : "front",
      });
      const anchor = new THREE.Object3D();
      anchor.position.set(anchorX, anchorY, anchorZ);
      group.add(anchor);
      this.deviceAnchors.set(device.id, anchor);
    };

    // 首尾占位模块只参与导轨 flex 排布（2D 决定位置），3D 不生成任何可见实体。
    // 仍登记锚点 / 面信息，保持选中、聚焦与整柜降透明链路不报错。
    if (device.slug === "hd-rail-first" || device.slug === "hd-rail-last") {
      deviceIds.add(device.id);
      const placeholderX = device.rail
        ? -interiorWidth / 2 + device.rail.xStartMM / 1000 + device.rail.wMM / 2000
        : 0;
      register(placeholderX, yMid, frontPlane);
      return;
    }

    // ---------------- 导轨架：电源支架 + DIN 轨道 ----------------
    if (!device.rail) {
      const plateMat = detail(0x2456a8, 0.55, 0.25);
      const dinMat = detail(0xb8bec9, 0.35, 0.7);
      const slotMat = detail(0x6d7480, 0.5, 0.5);
      const screwMat = detail(0x9aa4af, 0.35, 0.6);

      const plateH = deviceHeight * 0.96;
      add(
        new THREE.BoxGeometry(interiorWidth, plateH, plateT),
        plateMat,
        0,
        yMid,
        plateZ,
      );
      // 35mm DIN 轨道：两端各留半模（9mm），与 2D 排布引擎同一常量
      const marginM = RAIL_MARGIN_END_MM / 1000;
      const dinLen = Math.max(0.05, interiorWidth - marginM * 2);
      const dinT = 0.0075;
      add(
        new THREE.BoxGeometry(dinLen, 0.035, dinT),
        dinMat,
        0,
        yMid,
        plateZ + fs * (plateT / 2 + dinT / 2),
      );
      add(
        new THREE.BoxGeometry(dinLen, 0.012, 0.002),
        slotMat,
        0,
        yMid,
        plateZ + fs * (plateT / 2 + dinT + 0.0005),
      );
      for (const sx of [-1, 1]) {
        for (const sy of [-1, 1]) {
          const screw = add(
            new THREE.CylinderGeometry(0.005, 0.005, 0.004, 12),
            screwMat,
            sx * (interiorWidth / 2 - 0.012),
            yMid + sy * (plateH / 2 - 0.012),
            plateZ + fs * (plateT / 2 + 0.002),
          );
          screw.rotation.x = Math.PI / 2;
        }
      }
      deviceIds.add(device.id);
      register(0, yBottom + deviceHeight, frontPlane);
      return;
    }

    // ---------------- 导轨器件：按实际毫米尺寸摆在轨道上 ----------------
    const r = device.rail;
    const w = r.wMM / 1000;
    const h = r.hMM / 1000;
    const d = r.dMM / 1000;
    const x = -interiorWidth / 2 + r.xStartMM / 1000 + w / 2;
    const z = plateZ + fs * (plateT / 2 + d / 2);
    const front = z + fs * (d / 2);

    // 器件本体用**实物色**（空开浅灰 / 电源深灰）。2D 的 colour_override
    // 只用于画布区分，不进 3D：改色不应重建场景，也不应改变真实设备外观。
    // 状态染色会把深色机身拉成灰白，所以它走 detailMaterials（固定色、随整柜降透明），
    // 而不是按主题折算 + 状态染色的逐设备材质（阶段 B 后已无此账本）。
    const slug = device.slug ?? "";
    const railBodyColour = slug.startsWith("hd-psu") ? "#23272e" : "#e8eaee";
    const bodyMaterial = new THREE.MeshStandardMaterial({
      color: new THREE.Color(safeColour(railBodyColour)),
      roughness: 0.6,
      metalness: 0.15,
    });
    detailMaterials.push(bodyMaterial);
    deviceIds.add(device.id);
    add(new THREE.BoxGeometry(w, h, d), bodyMaterial, x, yMid, z);

    if (slug === "hd-breaker") {
      // 空开细化：DIN 卡扣 + 凹陷面板 + 上下接线端子 + 铭牌 + 可翻转拨杆。
      // 拨杆绕 X 轴转动，尖端在正视图里上/下摆动：朝上=合闸，朝下=分闸。
      const shellMat = detail(0xf2f3f5, 0.5, 0.12);
      const recessMat = detail(0xc8ccd2, 0.55, 0.1);
      const leverMat = detail(0x1b1f26, 0.5, 0.3);
      const leverTipMat = detail(0xe86a2a, 0.45, 0.15);
      const screwMat = detail(0x9aa4af, 0.35, 0.6);
      const windowMat = detail(0x2fbf5a, 0.4, 0.1);
      windowMat.userData.simBreakerIndicator = true;
      windowMat.userData.breakerIndicator = true;
      const plateMat = detail(0xffffff, 0.6, 0.05);
      const terminalMat = detail(0x8d949f, 0.55, 0.35);

      // 面板凹槽与铭牌
      add(
        new THREE.BoxGeometry(w * 0.84, h * 0.84, 0.0025),
        recessMat,
        x,
        yMid,
        front + fs * 0.0012,
      );
      add(
        new THREE.BoxGeometry(w * 0.62, h * 0.08, 0.0016),
        plateMat,
        x,
        yMid - h * 0.25,
        front + fs * 0.003,
      );
      // 上下接线端子：灰体 + 两颗螺钉，模拟 iC65N 的夹线结构
      for (const sy of [-1, 1]) {
        add(
          new THREE.BoxGeometry(w * 0.72, h * 0.09, 0.007),
          terminalMat,
          x,
          yMid + sy * h * 0.4,
          front + fs * 0.0035,
        );
        for (const sx of [-1, 1]) {
          const screw = add(
            new THREE.CylinderGeometry(0.0035, 0.0035, 0.003, 10),
            screwMat,
            x + sx * w * 0.18,
            yMid + sy * h * 0.4,
            front + fs * 0.007,
          );
          screw.rotation.x = Math.PI / 2;
        }
      }
      // 合闸状态窗
      add(
        new THREE.BoxGeometry(w * 0.2, h * 0.055, 0.002),
        windowMat,
        x + w * 0.25,
        yMid + h * 0.2,
        front + fs * 0.004,
      );
      // 背面 DIN 卡扣（侧面可见，强化「卡在轨道上」的形态）
      add(
        new THREE.BoxGeometry(w * 0.56, h * 0.16, 0.01),
        shellMat,
        x,
        yMid - h * 0.36,
        z - fs * (d / 2 - 0.006),
      );

      // 可动拨杆：底座固定，摇臂 + 橙色端帽绕 X 轴旋转。
      // 旧实现把底座也挂进 leverPivot，分闸/合闸时圆柱跟着倾斜 0.52rad，
      // 参考图里它始终是圆形端面朝向观察者的水平圆柱，所以底座要留在 railGroup。
      const leverX = x - w * 0.08;
      const leverY = yMid + h * 0.05;
      const leverZ = front + fs * 0.005;
      const base = new THREE.Mesh(
        new THREE.CylinderGeometry(w * 0.17, w * 0.17, 0.006, 16),
        screwMat,
      );
      base.position.set(leverX, leverY, leverZ);
      base.rotation.x = Math.PI / 2;
      base.userData.rackId = rack.id;
      base.userData.deviceId = device.id;
      base.userData.simBreakerBase = true;
      railGroup.add(base);

      const leverPivot = new THREE.Group();
      // 拨杆随开关状态旋转，摇臂零件必须保留独立 Group，不能进实例批。
      leverPivot.userData.noInstancing = true;
      leverPivot.userData.simBreakerPivot = true;
      leverPivot.position.set(leverX, leverY, leverZ);
      railGroup.add(leverPivot);
      const addLeverPart = (
        geo: THREE.BufferGeometry,
        mat: THREE.Material,
        pz: number,
      ): THREE.Mesh => {
        const part = new THREE.Mesh(geo, mat);
        part.position.z = pz;
        part.userData.rackId = rack.id;
        part.userData.deviceId = device.id;
        // 拨杆零件必须留在 pivot 里参与旋转；否则顶点色合并 + detail 批会把
        // 它们搬进共享实例批，pivot 变空，开关动画只剩一个空 Group 在转。
        part.userData.noInstancing = true;
        leverPivot.add(part);
        return part;
      };
      addLeverPart(
        new THREE.BoxGeometry(w * 0.24, h * 0.1, 0.02),
        leverMat,
        fs * 0.012,
      );
      addLeverPart(
        new THREE.BoxGeometry(w * 0.26, h * 0.055, 0.007),
        leverTipMat,
        fs * 0.026,
      );
      const on = device.simOn !== false;
      leverPivot.rotation.x = on ? BREAKER_ON_ANGLE : BREAKER_OFF_ANGLE;
      windowMat.color.setHex(on ? BREAKER_INDICATOR_ON : BREAKER_INDICATOR_OFF);
      simObjects.set(device.id, {
        kind: "breaker",
        object: leverPivot,
        faceSign: fs,
        indicator: windowMat,
        basePart: base,
        progress: on ? 1 : 0,
        from: on ? 1 : 0,
        to: on ? 1 : 0,
        startedAt: 0,
        duration: BREAKER_SIM_MS,
      });
    } else if (slug.startsWith("hd-psu")) {
      // 电源 / 大电源：散热槽 + 运行灯 + 底部接线端子（大电源另带风扇）
      const ventMat = detail(0x0c0e12, 0.9, 0.1);
      const termMat = detail(0xd8dde4, 0.55, 0.1);
      const ledMat = new THREE.MeshStandardMaterial({
        color: 0x0f2a1a,
        emissive: new THREE.Color(0x3ddc84),
        emissiveIntensity: 1.3,
        roughness: 0.3,
      });
      detailMaterials.push(ledMat);
      const isLarge = slug === "hd-psu-large";
      const ventW = isLarge ? w * 0.58 : w * 0.78;
      const ventX = isLarge ? x - w * 0.17 : x;
      const vents = isLarge ? 7 : 6;
      for (let i = 0; i < vents; i += 1) {
        add(
          new THREE.BoxGeometry(ventW, h * 0.035, 0.002),
          ventMat,
          ventX,
          yMid + h * (0.34 - i * 0.07),
          front + fs * 0.001,
        );
      }
      add(
        new THREE.BoxGeometry(0.005, 0.005, 0.002),
        ledMat,
        x - w * 0.36,
        yMid + h * 0.44,
        front + fs * 0.0012,
      );
      const terms = isLarge ? 8 : 4;
      const termW = (w * 0.84) / terms;
      for (let i = 0; i < terms; i += 1) {
        add(
          new THREE.BoxGeometry(termW * 0.72, h * 0.1, 0.006),
          termMat,
          x - w * 0.42 + (i + 0.5) * termW,
          yMid - h * 0.38,
          front + fs * 0.003,
        );
      }
      if (isLarge) {
        const fan = add(
          new THREE.CylinderGeometry(h * 0.2, h * 0.2, 0.004, 24),
          ventMat,
          x + w * 0.28,
          yMid + h * 0.12,
          front + fs * 0.002,
        );
        fan.rotation.x = Math.PI / 2;
        const hub = add(
          new THREE.CylinderGeometry(h * 0.06, h * 0.06, 0.006, 16),
          detail(0x3a4049, 0.5, 0.4),
          x + w * 0.28,
          yMid + h * 0.12,
          front + fs * 0.003,
        );
        hub.rotation.x = Math.PI / 2;
      }
    }

    register(x, yMid + h / 2, front);
  }

  /**
   * 机柜门建模（单开门 / 双开门）。
   * 前后各一扇（单开）或各两扇（双开），绕外侧铰链旋转；门把手带
   * userData.doorHandle 供拾取。门默认关闭，点击把手开门，双击空白关门
   * （动画在 animate 里插值）。
   *
   * `doorType` 为 undefined（老布局 / 未设置）时不画门。
   */
  private buildRackDoors(
    rack: RackSceneRack,
    group: THREE.Group,
    widthM: number,
    heightM: number,
    depthM: number,
    detailMaterials: THREE.MeshStandardMaterial[],
    exteriorMaterials: THREE.MeshStandardMaterial[],
  ): RackRuntime["doors"] {
    const doors: RackRuntime["doors"] = [];
    if (rack.doorType !== "single" && rack.doorType !== "double") return doors;
    /**
     * 单开门：整幅一扇，铰链在右侧（+X），把手落在对侧。
     * 双开门：左右各一扇，铰链都在外侧，把手落在中缝两侧。
     * 门扇宽度与铰链侧是仅有的两处差异，其余零件（把手 / 百叶 / 散热孔）
     * 都按门扇自身尺寸比例摆放，两种门共用同一套建模代码。
     */
    const single = rack.doorType === "single";
    const signs: readonly (1 | -1)[] = single ? [1] : [-1, 1];

    // 柜体蓝 / 把手与百叶黑 / 散热孔白都是实物色，不随主题折算
    const doorMaterial = new THREE.MeshStandardMaterial({
      color: HD_CABINET_BLUE,
      roughness: 0.55,
      metalness: 0.15,
      side: THREE.DoubleSide,
      // 第 66 轮：门扇整体**向远处**推一点深度偏置。
      // 把手 / 百叶 / 散热孔都贴在门扇外表面上，远景下两者深度差只有几毫米，
      // 24 位深度缓冲在 60m 处分辨率约 4mm（near=0.05），正好卡在临界点上，
      // 于是门面与零件互相"顶" —— 用户看到的就是柜门左上角一片噪点闪烁。
      // 偏置只加在**门扇**上（不是零件上），零件之间的前后关系完全不受影响，
      // 不会出现"百叶底板盖住叶片"这类反转。
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 2,
    });
    const blackMaterial = new THREE.MeshStandardMaterial({
      color: 0x1b1e24,
      roughness: 0.5,
      metalness: 0.25,
    });
    const ventMaterial = new THREE.MeshStandardMaterial({
      color: 0xd8dde4,
      roughness: 0.6,
      metalness: 0.05,
    });
    // 百叶叶片比底板略亮，正面看也能读出"一条条叶片"而不是一块黑板
    const slatMaterial = new THREE.MeshStandardMaterial({
      color: 0x39404b,
      roughness: 0.5,
      metalness: 0.25,
    });
    // 门板是外观件，远景 LOD 必须保留；把手 / 百叶 / 散热孔仍归实物色细节。
    exteriorMaterials.push(doorMaterial);
    detailMaterials.push(blackMaterial, ventMaterial, slatMaterial);

    const leafW = single ? widthM : widthM / 2;
    // 门扇必须从柜底一直盖到柜顶（heightM）。此前用 0.98×heightM，
    // 顶部会留一条缝，从外面能直接看到柜内。
    const leafH = heightM;
    const leafT = 0.012;
    // 把手固定在门扇垂直正中，只与门本身相关；之前跟随最低板卡坞位置会
    // 随用户增删模块上下漂移，不符合真实机柜门把手的安装位置。
    const handleY = leafH * 0.5;
    const faces: { z: number; front: boolean }[] = [
      { z: depthM / 2 + leafT, front: true },
      { z: -depthM / 2 - leafT, front: false },
    ];

    for (const face of faces) {
      // 门扇外表面法线方向：前门 +Z，后门 -Z
      const out = face.front ? 1 : -1;
      const surfZ = out * (leafT / 2);
      /**
       * 第 66 轮：门板零件的 z 定位。
       *
       * `protrusion` = 零件**外表面**离门扇外表面的距离，`thickness` = 零件厚度。
       * 零件一律**埋进门扇 2mm**（`protrusion - thickness` 为负），这样零件的
       * 内表面不会和门扇外表面共面 —— 共面是 z-fighting 最直接的来源；
       * 同时外表面离门面从原来的 2~4mm 抬到 12mm 以上。
       *
       * 为什么 2~4mm 不够：默认全景下相机距目标 60m，24 位深度缓冲在
       * near=0.05 时分辨率约 4mm，零件与门面的深度差正好卡在临界点上，
       * 实测默认机位下百叶区域有 42% 的像素被门面"顶掉"（tools/_probe-door-zfight.mjs）。
       */
      const partZ = (protrusion: number, thickness: number): number =>
        surfZ + out * (protrusion - thickness / 2);
      for (const sign of signs) {
        // 铰链在外侧：左扇铰链在 -width/2，右扇在 +width/2
        const pivot = new THREE.Group();
        pivot.position.set(sign * (widthM / 2), 0, face.z);
        group.add(pivot);

        const leaf = new THREE.Mesh(
          new THREE.BoxGeometry(leafW, leafH, leafT),
          doorMaterial,
        );
        leaf.position.set(-sign * (leafW / 2), leafH / 2, 0);
        leaf.castShadow = true;
        pivot.add(leaf);

        // 门板上的把手 / 百叶 / 散热孔原本每扇门 27 个 Mesh；
        // 按材质烘成 3 个 Mesh 后，每扇门只剩门板 + 把手 + 3 桶细节。
        const doorPartBuckets = new Map<THREE.Material, THREE.Mesh[]>();
        const addDoorPart = (
          geo: THREE.BufferGeometry,
          mat: THREE.Material,
          px: number,
          py: number,
          pz: number,
          keepSeparate = false,
        ) => {
          const part = new THREE.Mesh(geo, mat);
          part.position.set(px, py, pz);
          if (keepSeparate) {
            pivot.add(part);
          } else {
            const bucket = doorPartBuckets.get(mat);
            if (bucket) bucket.push(part);
            else doorPartBuckets.set(mat, [part]);
          }
          return part;
        };

        // 双开门把手应在两扇门的中缝侧（内侧），不是铰链侧。
        // 保留底板让把手看起来拧在门板实体上，开门时也不会像悬空。
        const handleX = -sign * (leafW * 0.86);
        addDoorPart(
          new THREE.BoxGeometry(0.05, leafH * 0.2, 0.014),
          blackMaterial,
          handleX,
          handleY,
          partZ(0.012, 0.014),
        );
        const handle = addDoorPart(
          new THREE.BoxGeometry(0.018, leafH * 0.16, 0.036),
          blackMaterial,
          handleX,
          handleY,
          partZ(0.034, 0.036),
          true,
        );
        handle.userData.doorHandle = {
          rackId: rack.id,
          doorSide: sign,
          face: face.front ? ("front" as const) : ("rear" as const),
        };

        // 上部黑色百叶窗：深色底板 + 6 条横向叶片
        const louvreW = leafW * 0.62;
        const louvreH = leafH * 0.13;
        const louvreY = leafH * 0.82;
        addDoorPart(
          new THREE.BoxGeometry(louvreW, louvreH, 0.014),
          blackMaterial,
          -sign * (leafW / 2),
          louvreY,
          partZ(0.012, 0.014),
        );
        // 叶片比底板再凸出 10mm：外表面 22mm vs 底板 12mm，两者在远景下也分得开
        for (let i = 0; i < 6; i += 1) {
          addDoorPart(
            new THREE.BoxGeometry(louvreW * 0.94, louvreH * 0.07, 0.012),
            slatMaterial,
            -sign * (leafW / 2),
            louvreY + (2.5 - i) * (louvreH / 6),
            partZ(0.022, 0.012),
          );
        }

        // 底部两排白色散热孔
        for (let row = 0; row < 2; row += 1) {
          for (let col = 0; col < 9; col += 1) {
            addDoorPart(
              new THREE.BoxGeometry(leafW * 0.05, leafH * 0.012, 0.014),
              ventMaterial,
              -sign * (leafW * (0.12 + col * 0.095)),
              leafH * (0.05 + row * 0.03),
              partZ(0.012, 0.014),
            );
          }
        }

        for (const parts of doorPartBuckets.values()) {
          this.finishStaticMerge(parts, pivot, {
            rackId: rack.id,
            doorPart: true,
          });
        }

        const closedAngle = 0;
        // Leaf extends inward from the outer hinge. To swing OUT of the cabinet
        // (not through its interior), front doors rotate +sign and rear doors
        // rotate -sign about Y. The old inverted sign drove leaves through
        // the frame before reaching the open pose.
        const openAngle = sign * (face.front ? 1 : -1) * 1.9;
        doors.push({
          pivot,
          openAngle,
          closedAngle,
          current: closedAngle,
          target: closedAngle,
          from: closedAngle,
          startedAt: 0,
          duration: FRAMING_TWEEN_MS,
          side: `${face.front ? "front" : "rear"}-${sign < 0 ? "left" : "right"}`,
          face: face.front ? "front" : "rear",
        });
      }
    }
    return doors;
  }

  /**
   * 设置 HD 板卡单个灯的状态。
   * key 格式：`${deviceId}:${lightIndex}`。
   * 闪烁由 animate 循环按 blinkHz 驱动。
   */
  setBoardLight(deviceId: string, index: number, state: LightState): void {
    const states = this.boardLightStates.get(deviceId);
    if (states && index >= 0 && index < states.length) states[index] = state;
    for (const runtime of this.racks) {
      const light = runtime.boardLights.get(`${deviceId}:${index}`);
      if (!light) continue;
      const look = LIGHT_APPEARANCE[state];
      const intensity = look.blinkHz > 0 ? 1.4 : 1.0;
      if (light.kind === "instance") {
        light.baseColour.setHex(look.colour);
        light.currentColour.copy(light.baseColour).multiplyScalar(intensity);
        light.mesh.setColorAt(light.index, light.currentColour);
        if (light.mesh.instanceColor) light.mesh.instanceColor.needsUpdate = true;
        light.blinkHz = look.blinkHz;
        light.baseIntensity = intensity;
        light.blinkOn = undefined;
      } else {
        light.material.emissive.setHex(look.colour);
        light.material.emissiveIntensity = intensity;
        light.blinkHz = look.blinkHz;
        light.baseIntensity = intensity;
        light.blinkOn = undefined;
      }
      this.refreshCardLabel(deviceId);
      return;
    }
    this.refreshCardLabel(deviceId);
    this.markDirty();
  }

  /** 灯态变了就重绘该板卡面板上的"灯数 / 各颜色灯数"文字标注 */
  private refreshCardLabel(deviceId: string): void {
    const states = this.boardLightStates.get(deviceId);
    if (!states) return;
    // 空灯态不重画：`drawCardLabel` 会先 clearRect 再画，灯态为空时
    // 只能画出"灯 0"这种残片（甚至什么都不画），把原本正常的标签毁掉。
    if (states.length === 0) return;
    const sig = states.join(",");
    for (const runtime of this.racks) {
      const label = runtime.cardLabels.get(deviceId);
      if (!label || label.sig === sig) continue;
      label.sig = sig;
      drawCardLabel(label, states);
      return;
    }
  }

  /** 选中轮廓颜色：跟随页面主题（外层传 CSS 颜色串，如 "#ff79c6" / "rgb(...)"） */
  setOutlineColour(colour: THREE.ColorRepresentation): void {
    if (!this.outlineVisibleColour || !this.outlineHiddenColour) return;
    const visible = this.outlineVisibleColour as unknown as {
      value: THREE.Color;
    };
    const hidden = this.outlineHiddenColour as unknown as {
      value: THREE.Color;
    };
    visible.value.set(colour);
    hidden.value
      .set(colour)
      .multiplyScalar(OUTLINE_OCCLUDED_ALPHA / OUTLINE_ALPHA);
    this.markDirty();
  }

  /**
   * 切换 GTAO 质量档：交互期降采样，静止后恢复高质量。
   * GTAO 开关是独立开关，关闭时任何质量档都保持 scale=0。
   */
  private applyGtaoQuality(quality: GtaoQuality): void {
    if (!this.gtaoNode || this.gtaoQuality === quality) return;
    this.gtaoQuality = quality;
    const interactive = quality === "interactive";
    this.gtaoNode.resolutionScale = interactive
      ? GTAO_INTERACTIVE_RESOLUTION_SCALE
      : GTAO_HIGH_RESOLUTION_SCALE;
    this.gtaoNode.samples.value = interactive
      ? GTAO_INTERACTIVE_SAMPLES
      : GTAO_HIGH_SAMPLES;
    this.gtaoNode.scale.value = this.gtaoEnabled ? 0.9 : 0;
    this.markDirty();
  }

  /** GTAO 环境光遮蔽开关：scale=0 时 pow(ao,0)=1，等价于关闭但不重建节点图 */
  setGtaoEnabled(enabled: boolean): void {
    this.gtaoEnabled = enabled;
    if (this.gtaoNode) this.gtaoNode.scale.value = enabled ? 0.9 : 0;
    this.markDirty();
  }

  get gtao(): boolean {
    return this.gtaoEnabled;
  }

  /**
   * 打开指定机柜某一面的门（默认前门）。前后门各开各的：开前门不会带动后门。
   * 状态记在 doorState 里，2D 视图改动触发场景重建时门保持原样，不会被自动关上。
   */
  openRackDoors(rackId: string, face: "front" | "rear" = "front"): boolean {
    // 开门会改变「柜内是否可见」的 LOD 判定输入
    this.lodForceDirty = true;
    const state = this.doorState.get(rackId) ?? { front: false, rear: false };
    state[face] = true;
    this.doorState.set(rackId, state);
    const runtime = this.racks.find((r) => r.id === rackId);
    if (!runtime || runtime.doors.length === 0) return false;
    // 场景内开门互斥：当前柜开门后，其余柜两面门全部关闭。
    // 同一柜的前/后门仍按面独立，不互相关闭。
    for (const other of this.racks) {
      if (other.id !== rackId) this.closeRackDoors(other.id);
    }
    const now = performance.now();
    for (const door of runtime.doors) {
      if (door.face !== face || door.target === door.openAngle) continue;
      door.from = door.current;
      door.target = door.openAngle;
      door.startedAt = now;
      door.duration = FRAMING_TWEEN_MS;
    }
    this.markDirty();
    return true;
  }

  /** 关闭指定机柜某一面的门；不传 face 则两面都关 */
  closeRackDoors(rackId: string, face?: "front" | "rear"): void {
    this.lodForceDirty = true;
    const state = this.doorState.get(rackId) ?? { front: false, rear: false };
    if (face) state[face] = false;
    else state.front = state.rear = false;
    this.doorState.set(rackId, state);
    const runtime = this.racks.find((r) => r.id === rackId);
    if (!runtime) return;
    const now = performance.now();
    for (const door of runtime.doors) {
      if (face && door.face !== face) continue;
      if (door.target === door.closedAngle) continue;
      door.from = door.current;
      door.target = door.closedAngle;
      door.startedAt = now;
      door.duration = FRAMING_TWEEN_MS;
    }
    this.markDirty();
  }

  /** 关闭所有机柜的门（双击空白触发） */
  closeAllDoors(): void {
    const now = performance.now();
    for (const runtime of this.racks) {
      this.doorState.set(runtime.id, { front: false, rear: false });
      for (const door of runtime.doors) {
        if (door.target === door.closedAngle) continue;
        door.from = door.current;
        door.target = door.closedAngle;
        door.startedAt = now;
        door.duration = FRAMING_TWEEN_MS;
      }
    }
    this.markDirty();
  }

  /** 重建后按 doorState 复原门的开合（直接到位，不播放动画） */
  private restoreDoors(): void {
    for (const runtime of this.racks) {
      const state = this.doorState.get(runtime.id);
      if (!state) continue;
      for (const door of runtime.doors) {
        const open = state[door.face];
        door.target = open ? door.openAngle : door.closedAngle;
        door.current = door.target;
        door.from = door.current;
        door.startedAt = 0;
        door.pivot.rotation.y = door.current;
      }
    }
  }

  private highlightRack(runtime: RackRuntime, highlight: boolean): void {
    runtime.group.traverse((object) => {
      const line = object as THREE.Line;
      // 只处理 U 位刻度线；线框叠加层有独立配色，不参与活动机柜高亮
      if (
        line.isLine &&
        object.userData.rackTick === true &&
        line.material instanceof THREE.LineBasicMaterial
      ) {
        line.material.color.set(
          highlight ? HIGHLIGHT_COLOUR : THEMES[this.sceneTheme].tick,
        );
      }
    });
  }

  /** 高亮当前选中的机柜（与 2D 画布联动） */
  setActiveRack(rackId: string | null): void {
    // 记住 id：切换主题时 applyTheme 会重设刻度线颜色，需要据此复原高亮
    this.activeRackId = rackId;
    for (const runtime of this.racks) {
      this.highlightRack(runtime, runtime.id === rackId);
    }
  }

  // ------------------------------------------------------------ 遥测驱动
  /**
   * 用运行时状态刷新设备外观。
   * 状态语义：unknown 未知 / online 正常 / warn 告警 / crit 严重 / offline 离线
   *
   * 两层表现：
   *   1. 指示灯颜色（精确状态）
   *   2. 机身整体向状态色靠拢（远距离也能一眼看出异常设备）
   */
  setDeviceStatuses(statuses: Record<string, DeviceStatus>): void {
    // 第 34 轮：状态没变就直接返回。
    // 遥测每 3s 推一帧，旧实现无条件把 80 台设备的材质色/自发光重写一遍并
    // markDirty()，静止的视窗因此每 3s 被强制重绘一帧 —— 既白费 GPU，
    // 也让"按需渲染"在空闲时永远退不出渲染循环。
    const previous = this.lastStatuses ?? {};
    const nextKeys = Object.keys(statuses);
    let changed = nextKeys.length !== Object.keys(previous).length;
    if (!changed) {
      for (const key of nextKeys) {
        if (previous[key] !== statuses[key]) {
          changed = true;
          break;
        }
      }
    }
    if (!changed) return;
    // 记住最新状态：切换主题会重算机身色，必须据此重新染色（否则状态会丢）
    this.lastStatuses = statuses;
    for (const runtime of this.racks) {
      for (const deviceId of runtime.deviceIds) {
        const status = statuses[deviceId] ?? "unknown";
        const led = runtime.deviceLeds.get(deviceId);
        if (led) {
          led.emissive.set(STATUS_COLOURS[status]);
          led.emissiveIntensity = status === "unknown" ? 0.5 : 1.6;
        }
      }
      // 第 58 轮：主体进实例批的设备没有逐设备材质，状态染色改写实例属性。
      // 只染**主题驱动**的机身（板卡面板 / HD 单元是固定实物色，旧实现也没染它们）。
      for (const batch of runtime.shellBatches) {
        let touched = false;
        for (const instance of batch.instances) {
          if (!instance.dataColour) continue;
          const status = statuses[instance.deviceId] ?? "unknown";
          const tint = STATUS_TINTS[status];
          const colour = instance.baseColour
            .clone()
            .lerp(new THREE.Color(STATUS_COLOURS[status]), tint);
          const emphasise = status === "crit" || status === "warn";
          instance.currentColour.copy(colour);
          batch.mesh.setColorAt(instance.index, colour);
          // 旧实现是 emissive = 状态色 + emissiveIntensity 0.22，等价于乘 0.22。
          const emissive = new THREE.Color(
            emphasise ? STATUS_COLOURS[status] : 0x000000,
          ).multiplyScalar(emphasise ? 0.22 : 0);
          batch.emissiveAttribute.setXYZ(
            instance.index,
            emissive.r,
            emissive.g,
            emissive.b,
          );
          touched = true;
        }
        if (!touched) continue;
        if (batch.mesh.instanceColor) batch.mesh.instanceColor.needsUpdate = true;
        batch.emissiveAttribute.needsUpdate = true;
      }
    }
    // 同步刷新机柜顶部的状态汇总标签（仅在汇总变化时重绘纹理，性能安全）
    this.updateRackStatusLabels();
    this.markDirty();
  }

  /**
   * 下发空开 / 板卡的状态模拟值。只启动动画，不重建几何：
   * - 板卡拔出/插入：2s 沿前面板法线的插拔动画，拔出结束后显示透明拾取占位；
   * - 空开：拨杆从当前角度转到「上=开 / 下=关」的目标角度。
   */
  /**
   * 空开状态窗合批后不再由原材质渲染：状态切换必须写对应实例的 instanceColor。
   * 每台设备只找自己那一条记录，不会把整批染成同一颜色。
   */
  private setSharedIndicatorColour(
    runtime: RackRuntime,
    deviceId: string,
    on: boolean,
  ): void {
    const colour = new THREE.Color(
      on ? BREAKER_INDICATOR_ON : BREAKER_INDICATOR_OFF,
    );
    for (const batch of runtime.sharedDetailBatches) {
      if (batch.mesh.userData.breakerIndicatorBatch !== true) continue;
      let changed = false;
      for (const item of batch.indicatorInstances) {
        if (item.deviceId !== deviceId) continue;
        batch.mesh.setColorAt(item.index, colour);
        changed = true;
      }
      if (changed && batch.mesh.instanceColor) {
        batch.mesh.instanceColor.needsUpdate = true;
      }
    }
  }

  /** 把 3D 状态运行时挂到 ECS-lite 实体上；key 由调用方带 rackId 前缀。 */
  private ensureEcsSimEntity(
    _runtime: RackRuntime,
    key: string,
    sim: DeviceSimRuntime,
    kind: EntityKindValue,
  ): number {
    let eid = this.ecsSimEntities.get(sim);
    if (eid === undefined) {
      eid = this.ecs.getOrCreate(key, kind);
      this.ecsSimEntities.set(sim, eid);
    }
    this.ecs.setKind(eid, kind);
    return eid;
  }

  setDeviceSimStates(states: Record<string, SceneDeviceSimState>): void {
    const now = performance.now();
    for (const runtime of this.racks) {
      for (const [deviceId, sim] of runtime.simObjects) {
        const patch = states[deviceId] ?? {};
        const target =
          sim.kind === "card"
            ? patch.removed === true
              ? 1
              : 0
            : patch.on === false
              ? 0
              : 1;
        if (sim.to === target && sim.startedAt > 0) continue;
        if (sim.to === target && Math.abs(sim.progress - target) < 1e-6) continue;
        const eid = this.ensureEcsSimEntity(
          runtime,
          `${runtime.id}:${deviceId}`,
          sim,
          sim.kind === "card" ? EntityKind.Card : EntityKind.Breaker,
        );
        sim.from = sim.progress;
        sim.to = target;
        sim.startedAt = now;
        sim.duration =
          sim.kind === "card" || sim.kind === "lan"
            ? CARD_SIM_MS
            : BREAKER_SIM_MS;
        this.ecs.startMotion(eid, sim.from, sim.to, now, sim.duration);
        // 空开状态窗随合闸 / 分闸切换颜色，与拨杆动画同步下发（关=灰、开=绿）。
        if (sim.indicator) {
          sim.indicator.color.setHex(
            target === 1 ? BREAKER_INDICATOR_ON : BREAKER_INDICATOR_OFF,
          );
          this.setSharedIndicatorColour(runtime, deviceId, target === 1);
        }
        if (sim.kind === "card") {
          // 拔出从完全不透明起步，插入从全透明淡入；避免上一轮残留状态污染首帧。
          const startOpacity = target === 1 ? 1 : 0;
          sim.fadeOpacity = startOpacity;
          for (const mat of sim.fadeMaterials ?? []) mat.opacity = startOpacity;
          sim.object.visible = true;
          if (sim.placeholder && target === 0) {
            // 插入一开始就把透明占位藏掉，让同一位置的板卡立刻可点。
            sim.placeholder.visible = false;
          }
        }
      }

      // 网线头插拔：每个 RJ45 口独立启动 2s 动画，不影响整块板卡。
      for (const [key, sim] of runtime.lanSimObjects) {
        const separator = key.indexOf(":");
        if (separator < 0) continue;
        const deviceId = key.slice(0, separator);
        const port = key.slice(separator + 1);
        const plugged = states[deviceId]?.lan?.[port] !== false;
        const target = plugged ? 0 : 1;
        if (sim.to === target && sim.startedAt > 0) continue;
        if (sim.to === target && Math.abs(sim.progress - target) < 1e-6) continue;
        const eid = this.ensureEcsSimEntity(
          runtime,
          `${runtime.id}:${deviceId}:lan:${port}`,
          sim,
          EntityKind.Lan,
        );
        sim.from = sim.progress;
        sim.to = target;
        sim.startedAt = now;
        sim.duration = LAN_CABLE_SIM_MS;
        this.ecs.startMotion(eid, sim.from, sim.to, now, sim.duration);
        // 拔出从不透明起步，插入从透明淡入；首帧即进入正确的 out 曲线状态。
        const startOpacity = target === 1 ? 1 : 0;
        for (const mat of sim.fadeMaterials ?? []) mat.opacity = startOpacity;
        sim.object.visible = target === 1 || startOpacity > 0;
      }
    }
    this.markDirty();
  }

  /** 重绘某个机柜标签的纹理（状态汇总变化时调用） */
  private paintRackLabel(
    runtime: RackRuntime,
    name: string,
    chips: LabelChip[],
    maxWidthPx: number,
  ): void {
    const sprite = runtime.labelSprite;
    if (!sprite) return;
    const { canvas, aspect } = renderLabelTexture(name, chips, maxWidthPx);
    const old = sprite.material.map;
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.minFilter = THREE.LinearFilter;
    sprite.material.map = tex;
    sprite.material.needsUpdate = true;
    if (old) old.dispose();
    sprite.userData.labelAspect = aspect;
    this.markDirty();
  }

  /** 按当前设备状态算出某机柜的状态汇总 chips 与签名 */
  private computeStatusChips(
    runtime: RackRuntime,
  ): { chips: LabelChip[]; sig: string } {
    const deviceIds = [...runtime.deviceIds];
    const total = deviceIds.length;
    let online = 0;
    let warn = 0;
    let crit = 0;
    let offline = 0;
    for (const id of deviceIds) {
      const s = this.lastStatuses[id] ?? "unknown";
      if (s === "online") online++;
      else if (s === "warn") warn++;
      else if (s === "crit") crit++;
      else if (s === "offline") offline++;
    }
    const chips: LabelChip[] = [];
    if (online > 0)
      chips.push({
        text: `${online}/${total}`,
        status: "online",
        color: STATUS_COLOURS.online,
      });
    if (warn > 0)
      chips.push({ text: `${warn}`, status: "warn", color: STATUS_COLOURS.warn });
    if (crit > 0)
      chips.push({ text: `${crit}`, status: "crit", color: STATUS_COLOURS.crit });
    if (offline > 0)
      chips.push({
        text: `${offline}`,
        status: "offline",
        color: STATUS_COLOURS.offline,
      });
    const sig = chips.map((c) => `${c.text}:${c.color}`).join("|");
    return { chips, sig };
  }

  /**
   * 用当前设备状态为每个机柜重算状态汇总标签。
   * 仅当某机柜的汇总签名变化时才重绘纹理，避免逐帧重建（性能）。
   * 汇总类型：在线数/总数(绿) · 告警数(黄) · 严重数(红) · 离线数(灰)，
   * 仅展示非 0 的类型；未接入(unknown)不计入任何类型，但仍计入总数。
   */
  private updateRackStatusLabels(): void {
    for (const runtime of this.racks) {
      const { chips, sig } = this.computeStatusChips(runtime);
      if (sig === runtime.labelSig) continue;
      runtime.labelSig = sig;
      const maxW = clamp(
        Math.round(((runtime.rackWidthM || 0.5) / 0.18) * 64),
        200,
        380,
      );
      this.paintRackLabel(runtime, runtime.labelName || runtime.id, chips, maxW);
    }
  }

  /**
   * 机柜改名时只重绘顶部标签纹理（不重建几何），让 3D 文字标签即时跟随
   * 名称变化，无需等到切换视图/重建场景。内容宽度随新名称自适应。
   */
  setRackName(rackId: string, name: string): void {
    const runtime = this.racks.find((r) => r.id === rackId);
    if (!runtime) return;
    if (runtime.labelName === name) return;
    runtime.labelName = name;
    const { chips, sig } = this.computeStatusChips(runtime);
    runtime.labelSig = sig; // 名字变了必然重绘；同步 sig 以免丢失后续状态变化
    const maxW = clamp(
      Math.round(((runtime.rackWidthM || 0.5) / 0.18) * 64),
      200,
      380,
    );
    this.paintRackLabel(runtime, name, chips, maxW);
  }

  // ------------------------------------------------------------ 选中（轮廓 / 遮罩）
  /**
   * 选中设备。
   * 轮廓不再用「外扩的 EdgesGeometry 线框」，而是走 **深度/ID 遮罩 + 合并通道**
   * （见 `buildPostPipeline`）：轮廓在屏幕空间等宽，且会被前方几何体正确遮挡。
   */
  setSelectedDevice(deviceId: string | null): void {
    this.selectedDeviceId = deviceId;
    // 选中设备时自动打开它所在那一面的门（前挂设备开前门，后挂设备开后门）
    if (deviceId) {
      const where = this.deviceFaces.get(deviceId);
      if (where) this.openRackDoors(where.rackId, where.face);
    }
    this.refreshSelection();
  }

  /**
   * 选中机柜（视为一个整体）。
   * 柜体与其内部设备一起进入遮罩，形成整柜轮廓；同时其它机柜转为半透明。
   */
  setSelectedRack(rackId: string | null): void {
    this.selectedRackId = rackId;
    // 选中机柜时开前门，方便直接看到柜内
    if (rackId) this.openRackDoors(rackId, "front");
    this.refreshSelection();
  }

  /**
   * 第 25 轮性能：选中整柜时只把外壳交给 OutlineNode。
   * 旧实现把整个 rack group（含柜内 80+ 设备）交给遮罩通道，轮廓看起来一样，
   * 但遮罩 pass 会把内部设备也画一遍。这里排除 contentRoot / wireGroup。
   */
  private collectRackOutlineTargets(runtime: RackRuntime): THREE.Object3D[] {
    const targets: THREE.Object3D[] = [];
    for (const child of runtime.group.children) {
      if (child === runtime.lodContent || child === runtime.wireGroup) continue;
      child.traverse((object) => {
        if ((object as THREE.Mesh).isMesh || (object as THREE.Line).isLine) {
          targets.push(object);
        }
      });
    }
    return targets;
  }

  /**
   * 重算选中态：
   *   1. 把选中对象（或其整个机柜）标到 MASK_LAYER，供遮罩通道单独渲染；
   *   2. 选中机柜时其它机柜半透明；
   *   3. 决定合并通道是否开启。
   * 轮廓只画一个，优先级：场景元素 > 设备 > 机柜。
   */
  private refreshSelection(): void {
    for (const runtime of this.racks) {
      // 实例轮廓代理平时放在空闲层：主通道和遮罩通道都不画；
      // 选中时再切到遮罩层，避免所有实例同时被描边或在主通道重叠一份几何。
      runtime.group.traverse((object) => {
        if (object.userData?.instanceOutlineProxy === true) {
          object.layers.set(PROXY_IDLE_LAYER);
        } else {
          object.layers.disable(MASK_LAYER);
        }
      });
    }
    for (const child of this.propGroup.children) {
      child.traverse((object) => object.layers.disable(MASK_LAYER));
    }

    let outlined: THREE.Object3D | null = null;

    if (this.selectedPropId) {
      outlined =
        this.propGroup.children.find(
          (child) => child.userData.propId === this.selectedPropId,
        ) ?? null;
    } else if (this.selectedDeviceId) {
      outlined = this.deviceMeshes.get(this.selectedDeviceId) ?? null;
    } else if (this.selectedRackId) {
      outlined =
        this.racks.find((runtime) => runtime.id === this.selectedRackId)?.group ??
        null;
    }

    if (outlined) {
      if (outlined.userData?.instanceOutlineProxy === true) {
        outlined.layers.set(MASK_LAYER);
      } else {
        outlined.traverse((object) => object.layers.enable(MASK_LAYER));
      }
    }
    this.maskActive = outlined !== null;
    // WebGPU 的 OutlineNode 不接受 layer mask，直接给它对象列表；
    // MASK_LAYER 仍保留给拾取/旧诊断口径，不参与渲染通道。
    this.outlineSelectedObjects.length = 0;
    if (outlined) {
      if (this.selectedRackId && !this.selectedDeviceId && !this.selectedPropId) {
        const runtime = this.racks.find((r) => r.id === this.selectedRackId);
        if (runtime) {
          this.outlineSelectedObjects.push(...this.collectRackOutlineTargets(runtime));
        }
      } else {
        this.outlineSelectedObjects.push(outlined);
      }
    }

    // 选中柜 / 选中设备要强制显示柜内细节；相机未变时也要立刻重算 LOD。
    this.updateRackLod();
    this.applyRackOpacity();
    this.markDirty();
  }

  /** 选中柜 / 选中设备所在柜必须始终显示细节，避免点中后模型凭空缺件 */
  private isLodForcedFull(runtime: RackRuntime): boolean {
    if (this.selectedRackId === runtime.id) return true;
    if (this.selectedDeviceId) {
      return (
        this.deviceFaces.get(this.selectedDeviceId)?.rackId === runtime.id
      );
    }
    return false;
  }

  /**
   * 机柜高度在当前相机下占视窗高度的比例（诊断 / 弹窗近景判定用）。
   * 低 FOV 正交模拟走透视分支，自动使用 8° FOV 折算，因此和真实画面一致。
   */
  getRackScreenFraction(rackId: string): number {
    const runtime = this.racks.find((r) => r.id === rackId);
    return runtime ? this.rackScreenFraction(runtime) : 0;
  }

  /** 机柜高度在当前相机下占视窗高度的比例（正交看 zoom，透视看距离） */
  private rackScreenFraction(runtime: RackRuntime): number {
    const cam = this.camera;
    const ortho = cam as THREE.OrthographicCamera;
    let visibleHeight: number;
    if (ortho.isOrthographicCamera === true) {
      visibleHeight = (ortho.top - ortho.bottom) / (ortho.zoom || 1);
    } else {
      const persp = cam as THREE.PerspectiveCamera;
      const dx = persp.position.x - runtime.group.position.x;
      const dy = persp.position.y - runtime.heightM / 2;
      const dz = persp.position.z;
      const dist = Math.max(0.001, Math.hypot(dx, dy, dz));
      visibleHeight =
        2 * dist * Math.tan((persp.fov * Math.PI) / 360);
    }
    return runtime.heightM / Math.max(visibleHeight, 0.001);
  }

  /**
   * 柜门两面都关着时，柜内构件对外不可见，可以整组隐藏。
   *
   * **没有门的机柜必须返回 false**：`doorState` 里没有记录时旧实现直接当"关着"，
   * 于是 `door_type` 为 undefined 的机柜（老布局 / 手动清空）柜内被整组隐藏，
   * 用户看到的就是"一台空柜"。有没有门要看 `runtime.doors.length`。
   */
  private areRackDoorsClosed(rackId: string): boolean {
    const runtime = this.racks.find((r) => r.id === rackId);
    if (!runtime || runtime.doors.length === 0) return false;
    const state = this.doorState.get(rackId);
    return !state || (!state.front && !state.rear);
  }

  /**
   * 柜内细节显隐策略（只到机柜级，不对柜内单个设备生效）：
   * - 远景（屏幕占比 < 0.28，回滞 0.04）隐藏内部，但门板 / 侧盖板始终保留；
   * - 柜门全关时隐藏内部；选中该柜或选中该柜设备时强制恢复；
   * - 选中柜 / 设备时，只隐藏其他机柜的内部，当前柜内所有设备照常显示。
   */
  /**
   * 按需重算机柜 LOD：只有相机位姿 / 缩放变化，或场景被显式标脏时才跑。
   * 用 4 个数值当签名（位置 xyz + zoom / 正交半高），比字符串拼接便宜，
   * 也不会像布尔脏标记那样因为漏某个调用点就永远不更新。
   */
  private syncRackLodIfNeeded(): void {
    // 柜内显隐不再依赖相机距离，只由「门状态 / 选中态 / 场景重建」驱动，
    // 因此不需要每帧比较相机矩阵。
    if (!this.lodForceDirty) return;
    this.lodForceDirty = false;
    this.updateRackLod();
  }

  /**
   * 柜内显隐（第 39 轮：去掉屏幕占比判定）。
   *
   * 用户反馈：按「机柜占视窗高度比」切细节，实际观感上是"拉远拉近画面忽有忽无"，
   * 收益又不明显。现在只用两条**用户能理解**的规则：
   *
   *   1. 门全关 → 隐藏内部（本来就看不见，隐藏是纯收益）；
   *   2. 选中了某台柜 / 某台设备 → 其余柜只留外壳，聚焦当前关注对象。
   *
   * 不再有 `screenFraction` 阈值、回滞、`forced && !far` 那一套。
   * `lodFar` 字段保留但语义改为"内部目前被隐藏"，线框 / xray 仍在读它。
   */
  private updateRackLod(): void {
    const hasSelection =
      this.selectedRackId !== null || this.selectedDeviceId !== null;
    for (const runtime of this.racks) {
      const focused = this.isLodForcedFull(runtime);
      const doorsClosed = this.areRackDoorsClosed(runtime.id);
      // 有选中时，只有被关注的那台柜保留内部
      const shellOnly = hasSelection && !focused;
      const hideInterior = doorsClosed || shellOnly;
      runtime.lodFar = hideInterior;
      runtime.lodContent.visible = !hideInterior;
      runtime.contentWireGroup.visible = this.wireVisibleFor(runtime);
    }
  }

  /** 线框只在非 solid、非降透明、非远景 LOD 的柜上显示 */
  private wireVisibleFor(runtime: RackRuntime): boolean {
    if (this.renderMode === "solid") return false;
    if (
      this.selectedRackId !== null &&
      runtime.id !== this.selectedRackId
    ) {
      return false;
    }
    return !runtime.lodFar;
  }

  /**
   * 依据「渲染模式 + 选中态」刷新**机柜外壳**的透明度与线框可见性。
   *
   * 第 65 轮：**透明模式只对柜子部件生效**（用户口径）。
   * 参与透明的只有：框架 / 立柱 / 顶底板、侧板、门板与门饰件、蓝色线框、
   * 柜顶名称标签。柜内设备 —— 板卡、板卡坞内部件、HD 单元、导轨器件、空开、
   * 指示灯、网线头、文字图集 —— **一律不参与**：要么保持不透明，要么只由自己
   * 的插拔渐隐（噪点透明）控制。
   *
   * 旧实现还会把 `shellBatches` / `detailMaterials` / `bezelMaterials` /
   * `ledMaterials` / `deviceLeds` / 灯池 / 插座池一起降透明，并因此需要一整套
   * 「板卡渐隐不能被整柜透明度覆盖」的兜底（`fadingCardMaterials` +
   * `applyDeviceOpacity`）和「共享批材质必须始终 transparent」的守卫。
   * 柜内设备不再参与后，这些全部删除。
   */
  private applyRackOpacity(): void {
    const xray = this.renderMode === "xray";
    for (const runtime of this.racks) {
      // 选中了某个机柜时，其余机柜的外壳压暗为半透明，突出当前关注对象
      const dimmed =
        this.selectedRackId !== null && runtime.id !== this.selectedRackId;

      // 线框只给当前选中对象显示：选中某柜时他柜隐藏线框，避免 5% 透明的柜子
      // 还套着一层发光蓝线框抢视线；无选中或 xray 模式仍按渲染模式正常显示。
      runtime.wireGroup.visible = this.wireVisibleFor(runtime);
      runtime.contentWireGroup.visible = runtime.wireGroup.visible;

      // 柜内细节已隐藏时，xray 不再把柜壳也淡掉，否则远景只剩线框、看不到门和侧盖。
      const shellXray = xray && !runtime.lodFar;

      for (const material of runtime.frameMaterials) {
        const seeThrough = shellXray || dimmed;
        setMaterialOpacityState(
          material,
          seeThrough,
          dimmed ? DIM_FRAME_OPACITY : shellXray ? 0.2 : 1,
          !seeThrough,
        );
      }

      for (const material of runtime.sideMaterials) {
        setMaterialOpacityState(
          material,
          true,
          dimmed
            ? DIM_SIDE_OPACITY
            : shellXray
              ? 0.08
              : THEMES[this.sceneTheme].sideOpacity,
          !(shellXray || dimmed),
        );
      }

      // 门板 / HD 侧盖：远景或关门后必须仍是可辨识的实体外壳。
      for (const material of runtime.exteriorMaterials) {
        const seeThrough = shellXray || dimmed;
        setMaterialOpacityState(
          material,
          seeThrough,
          dimmed ? DIM_FRAME_OPACITY : shellXray ? 0.25 : 1,
          !seeThrough,
        );
      }

      // 柜顶名称标签：他柜压暗时跟着淡一点，本柜保持原亮度。
      const labelMaterial = runtime.labelSprite?.material as
        | THREE.Material
        | undefined;
      if (labelMaterial) {
        setMaterialOpacityState(labelMaterial, true, dimmed ? 0.35 : 1, false);
      }
    }
  }

  get selectedDevice(): string | null {
    return this.selectedDeviceId;
  }

  get selectedRack(): string | null {
    return this.selectedRackId;
  }

  /** 已渲染帧数（轻量 getter，不跑射线检测，供性能探针精确识别重绘帧） */
  get frameCount(): number {
    return this.renderCount;
  }

  /** 是否没有任何选中对象 */
  get hasSelection(): boolean {
    return (
      this.selectedDeviceId !== null ||
      this.selectedRackId !== null ||
      this.selectedPropId !== null
    );
  }

  /** 清空全部选中（点击空白处时调用） */
  clearSelection(): void {
    this.selectedDeviceId = null;
    this.selectedRackId = null;
    this.selectedPropId = null;
    this.refreshSelection();
  }

  /**
   * 控制机柜顶部常驻名称标签的显隐。
   * 语义：当 `rackId` 对应机柜被选中且弹出弹窗时，`hidden=true` 隐藏它的标签；
   * 传 `null`（或 `hidden=false`）则恢复全部标签可见。
   * 重建场景（setRacks）后标签默认重新可见，调用方负责在需要时重新隐藏。
   */
  setRackLabelHidden(rackId: string | null, hidden: boolean): void {
    for (const runtime of this.racks) {
      if (!runtime.labelSprite) continue;
      runtime.labelSprite.visible = !(hidden && runtime.id === rackId);
    }
  }

  // ------------------------------------------------------------ 渲染模式
  /**
   * 切换渲染模式。
   * - `solid`     隐藏线框，机柜不透明（默认）
   * - `wireframe` 叠加蓝色线框，材质保持实体
   * - `xray`      叠加蓝色线框，机柜框架与侧板转半透明，可看穿柜体
   */
  setRenderMode(mode: RenderMode): void {
    this.renderMode = mode;
    // 线框可见性依赖 renderMode，LOD 也要跟着重算
    this.lodForceDirty = true;
    // 线框可见性与透明度都受「渲染模式 + 选中态」影响，统一由 applyRackOpacity 计算
    this.applyRackOpacity();
    this.markDirty();
  }

  // ------------------------------------------------------------ 相机
  get cameraProjection(): CameraMode {
    return this.cameraMode;
  }

  get preset(): ViewPreset {
    return this.viewPreset;
  }

  /** 右下角 HUD 用的实时相机 / 性能参数（只读，不触发渲染）。 */
  cameraStatus(): {
    mode: CameraMode;
    preset: ViewPreset;
    distance: number;
    minDistance: number;
    maxDistance: number;
    target: [number, number, number];
    position: [number, number, number];
    fov: number;
    orthoZoom: number;
    fps: number;
    redrawFps: number;
    renderMs: number;
    renderMsAvg: number;
    renderMsMax: number;
    drawCalls: number;
    gtaoQuality: GtaoQuality;
    gtaoAdaptiveEnabled: boolean;
    dprCap: number;
  } {
    const round = (n: number): number => +n.toFixed(3);
    return {
      mode: this.cameraMode,
      preset: this.viewPreset,
      distance: round(this.camera.position.distanceTo(this.controls.target)),
      minDistance: this.controls.minDistance,
      maxDistance: this.controls.maxDistance,
      target: this.controls.target.toArray().map((n) => round(n)) as [
        number,
        number,
        number,
      ],
      position: this.camera.position.toArray().map((n) => round(n)) as [
        number,
        number,
        number,
      ],
      fov:
        this.cameraMode === "ortho"
          ? this.simOrthoCamera.fov
          : this.perspectiveCamera.fov,
      orthoZoom: round(this.orthoCamera.zoom),
      fps: round(this.perfFps),
      redrawFps: round(this.perfRedrawFps),
      renderMs: round(this.perfLastRenderMs),
      renderMsAvg: round(this.perfAvgRenderMs),
      renderMsMax: round(this.perfMaxRenderMs),
      drawCalls: this.lastMainCalls,
      gtaoQuality: this.gtaoQuality,
      gtaoAdaptiveEnabled: this.gtaoAdaptiveEnabled,
      dprCap: this.dprCap,
    };
  }

  /**
   * 把相机目标距离设到指定值（保持当前朝向），供诊断 / 端到端验证精确复现
   * 「3.75m 隐藏、4.65m 显示」这类距离口径；正常交互仍走 OrbitControls dolly。
   */
  setCameraDistance(distance: number): void {
    const target = this.controls.target.clone();
    const direction = this.currentDirection();
    const fov =
      this.cameraMode === "ortho" ? ORTHO_SIM_FOV : PERSPECTIVE_FOV;
    const minDistance =
      this.cameraMode === "ortho"
        ? ORTHO_MIN_DISTANCE_M
        : PERSPECTIVE_MIN_DISTANCE_M;
    const safeDistance = Math.max(distance, minDistance);
    const halfHeight = safeDistance * Math.tan((fov * Math.PI) / 360);
    this.applyFraming(target, direction, safeDistance, halfHeight, true);
    this.markInteractive();
  }

  /**
   * 切换正交 / 透视投影。
   * 会按当前实际取景范围换算，**切换前后画面构图保持一致**，不会跳变。
   */
  setCameraMode(mode: CameraMode): void {
    if (mode === this.cameraMode) return;
    this.tween = null;

    const target = this.controls.target.clone();
    const direction = this.camera.position.clone().sub(target);
    if (direction.lengthSq() < 1e-8) direction.copy(VIEW_DIRECTIONS.iso);
    direction.normalize();

    // 统一折算成"在目标处需要覆盖的半高"
    const halfHeight =
      this.cameraMode === "perspective"
        ? this.currentDistance(target) *
          Math.tan((PERSPECTIVE_FOV * Math.PI) / 360)
        : this.orthoHalfHeight;

    this.cameraMode = mode;
    // 「正交」模式实际用低 FOV 透视相机：滚轮 dolly 才能同时改变距离与画面大小。
    this.camera = mode === "ortho" ? this.simOrthoCamera : this.perspectiveCamera;

    const distance = this.distanceForHalfHeight(halfHeight);
    this.applyFraming(target, direction, distance, halfHeight);

    // OrbitControls 与具体相机实例绑定，切相机必须重建
    this.controls.removeEventListener("change", this.handleControlsChange);
    this.controls.dispose();
    this.controls = this.createControls();
    this.controls.target.copy(target);
    this.applyFraming(target, direction, distance, halfHeight);
    // WebGPU 节点后处理持有相机引用；切相机后必须重挂，否则 AO/轮廓仍用旧投影。
    this.syncPostProcessingCamera();
    this.markInteractive();
  }

  /** 切换到预设视角：换方位后按整个场景重新取景，保证各视角构图一致 */
  setViewPreset(preset: ViewPreset): void {
    this.viewPreset = preset;
    const box = this.sceneBox();
    if (!box.isEmpty()) {
      this.frameBox(box, FRAME_FILL_SCENE, true, VIEW_DIRECTIONS[preset].clone());
    }
  }

  /** 视角复位：相机平滑过渡到整个场景（保证全部设备都可见，约 0.5s 动画） */
  resetView(): void {
    const box = this.sceneBox();
    if (!box.isEmpty()) {
      this.frameBox(
        box,
        FRAME_FILL_SCENE,
        false,
        VIEW_DIRECTIONS[this.viewPreset].clone(),
      );
    }
  }

  /** 相机聚焦到指定机柜（宽度约占视窗 80%） */
  focusRack(rackId: string): void {
    const runtime = this.racks.find((r) => r.id === rackId);
    if (!runtime) return;
    this.frameBox(
      this.rackBodyBox(runtime),
      FRAME_FILL_RACK,
      false,
      this.faceViewDirection("front"),
    );
  }

  /**
   * 聚焦时机位方向（由目标指向相机）。
   *
   * 第 51 轮：聚焦必须让**机柜正面朝向相机**。旧实现沿用当前视角方向
   * （`currentDirection()`），用户转过视角再点聚焦，相机就停在侧面 ——
   * 柜体侧板、门板会整块挡住目标设备，看起来像"聚焦到了空地"或"模型丢了"。
   * 这里统一给出正/背面方向，只带一点点俯角，避免正对时顶框压住顶部设备。
   */
  private faceViewDirection(face: "front" | "rear"): THREE.Vector3 {
    const z = face === "rear" ? -1 : 1;
    return new THREE.Vector3(0, 0.12, z).normalize();
  }

  /**
   * 聚焦并柜组 / 多机柜：取所有成员柜体的并集，按整体宽度占比取景。
   * 之前 group 选中只聚焦活动柜，导致多柜构图忽近忽远。
   */
  focusRackGroup(rackIds: readonly string[]): void {
    const ids = new Set(rackIds.filter(Boolean));
    if (ids.size === 0) return;
    const box = new THREE.Box3();
    for (const runtime of this.racks) {
      if (ids.has(runtime.id)) box.union(this.rackBodyBox(runtime));
    }
    if (box.isEmpty()) return;
    const direction = this.faceViewDirection("front");
    if (ids.size === 1) {
      this.frameBox(box, FRAME_FILL_RACK, false, direction);
      return;
    }
    this.frameBox(box, FRAME_FILL_GROUP, false, direction);
  }

  /**
   * 相机聚焦到指定设备。
   * 填充比 0.8——设备约占屏幕 80%，近景能看清面板文字和灯，
   * 实际能推多近仍受视口宽高比与纵深约束。
   *
   * 第 51 轮：改为**正面朝向相机**取景（背面设备走背面），不再沿用当前视角。
   */
  focusDevice(deviceId: string): void {
    const mesh = this.deviceMeshes.get(deviceId);
    if (!mesh) return;
    // 板卡在正交模拟下原本会被 ORTHO_MIN_DISTANCE_M 夹到 3m，详情弹窗会挡住
    // 模型。用户按画面占比校准的距离是 4.3m，这里只对板卡抬高下限；
    // 其它设备仍沿用通用最近距离。
    const isHdCard =
      this.lastSceneDevices.some(
        (device) =>
          device.id === deviceId && device.slug?.startsWith("hd-card-") === true,
      );
    const minDistance =
      this.cameraMode === "ortho" && isHdCard
        ? ORTHO_CARD_FOCUS_DISTANCE_M
        : undefined;
    const face = this.deviceFaces.get(deviceId)?.face ?? "front";
    let box = new THREE.Box3().setFromObject(mesh);
    if (box.isEmpty()) {
      // 第 69 轮：登记对象被合批合空（没有任何几何子节点）时退到实例槽位并集，
      // 至少保证「点得中就推得近」。空盒时相机完全不动，是最容易被当成
      // "聚焦坏了"的症状。
      box = this.deviceInstanceBox(deviceId);
      if (box.isEmpty()) return;
    }
    this.frameBox(
      box,
      FRAME_FILL_DEVICE,
      false,
      this.faceViewDirection(face),
      minDistance,
    );
  }

  /**
   * 第 69 轮：按设备占用的实例槽位算并集包围盒（兜底用）。
   *
   * `deviceMeshes` 同时服务「选中描边」和「聚焦取景」，合批后经常只剩一个
   * 轮廓代理甚至空层级；这里直接读实例批里该设备占的槽位，取它们的并集。
   */
  private deviceInstanceBox(deviceId: string): THREE.Box3 {
    const box = new THREE.Box3();
    const rackId = this.deviceFaces.get(deviceId)?.rackId;
    const runtime =
      this.racks.find((candidate) => candidate.id === rackId) ?? this.racks[0];
    if (!runtime) return box;
    const world = new THREE.Matrix4();
    const instance = new THREE.Matrix4();
    const part = new THREE.Box3();
    const add = (mesh: THREE.InstancedMesh, index: number): void => {
      if (index < 0 || index >= mesh.instanceMatrix.count) return;
      const geometry = mesh.geometry;
      if (!geometry.boundingBox) geometry.computeBoundingBox();
      const bounds = geometry.boundingBox;
      if (!bounds || bounds.isEmpty()) return;
      mesh.updateWorldMatrix(true, false);
      mesh.getMatrixAt(index, instance);
      world.multiplyMatrices(mesh.matrixWorld, instance);
      box.union(part.copy(bounds).applyMatrix4(world));
    };
    const slots = runtime.deviceSlots.get(deviceId);
    if (slots) {
      for (const list of [slots.detail, slots.shell]) {
        for (const slot of list) add(slot.mesh, slot.index);
      }
    }
    for (const batch of runtime.shellBatches) {
      for (const item of batch.instances) {
        if (item.deviceId === deviceId) add(batch.mesh, item.index);
      }
    }
    return box;
  }

  /**
   * 默认 / 复位取景的包围盒 = **只算机柜排**，不含摆放模式的场景元素。
   * 以前会把 propGroup 一起并进去，用户在角落放一个小元素就会把整排机柜推小，
   * 与"复位 = 看全部机柜"的预期不符。
   */
  private sceneBox(): THREE.Box3 {
    const width = Math.max(this.sceneWidth, 0.3);
    const height = Math.max(this.sceneHeight, 0.3);
    const depth = Math.max(this.rackDepth(), 0.3);
    const box = new THREE.Box3(
      new THREE.Vector3(-width / 2, 0, -depth / 2),
      new THREE.Vector3(width / 2, height, depth / 2),
    );
    if (box.isEmpty()) {
      box.setFromCenterAndSize(
        new THREE.Vector3(0, 0.3, 0),
        new THREE.Vector3(1, 0.6, 1),
      );
    }
    return box;
  }

  /**
   * 机柜**本体**包围盒（显式排除顶部名称标签 Sprite）。
   * `setFromObject(runtime.group)` 会把标签一起算进去，而标签浮在柜顶、宽度比柜体还宽，
   * 一旦计入就会把取景包围盒撑大、把相机推远，让机柜本体显得更小。
   * 取景与纵深只关心机柜本体，名称标签是装饰叠加层，必须跳过。
   */
  private rackBodyBox(runtime: RackRuntime): THREE.Box3 {
    const box = new THREE.Box3();
    runtime.group.updateWorldMatrix(true, true);
    const tmp = new THREE.Box3();
    runtime.group.traverse((obj) => {
      if (obj === runtime.labelSprite) return;
      const mesh = obj as THREE.Mesh;
      const isTarget =
        (obj as THREE.Mesh).isMesh ||
        (obj as THREE.LineSegments).isLineSegments;
      if (isTarget && mesh.geometry) {
        tmp.setFromObject(mesh);
        if (!tmp.isEmpty()) box.union(tmp);
      }
    });
    return box;
  }

  /**
   * 把相机聚焦到给定包围盒。
   *
   * 用相机自身的右/上/前三个轴把包围盒投影到视平面上，得到**真正需要覆盖的
   * 宽高**。这比"取包围球半径"贴合得多：1U 设备是扁长条，它的包围球半径
   * （≈半对角线 0.46m）比设备实际高度（0.04m）大一个数量级，用球会导致
   * 点选设备后镜头几乎不推近、设备仍然看不清。
   *
   * @param fill 目标在视窗「较吃紧的那一维」上占的比例（0.8 = 占 80%）。
   *   竖长视口下机柜/设备都是横向更吃紧，所以实际表现就是"宽度占 80%/85%"。
   */
  private frameBox(
    box: THREE.Box3,
    fill: number,
    instant = false,
    direction?: THREE.Vector3,
    minDistanceOverride?: number,
  ): void {
    if (box.isEmpty()) return;

    const center = box.getCenter(new THREE.Vector3());
    const half = box.getSize(new THREE.Vector3()).multiplyScalar(0.5);

    // 取景基准轴。
    // 指定 direction 时必须**由该方向现算**一套正交基：此时相机还没转过去，
    // 读 camera.matrixWorld 拿到的是上一帧的朝向，会导致切视角后构图偏大偏小。
    const axes = direction
      ? this.axesFor(direction)
      : this.cameraAxes(this.camera);

    // 包围盒在某一轴上的投影半宽 = Σ |half_i · axis_i|（盒体支撑函数，精确值）
    const extentOn = (axis: THREE.Vector3): number =>
      Math.abs(half.x * axis.x) +
      Math.abs(half.y * axis.y) +
      Math.abs(half.z * axis.z);
    const halfWidth = extentOn(axes.right);
    const halfHeight = extentOn(axes.up);
    const halfDepth = extentOn(axes.forward);

    const aspect = Math.max(this.viewAspect, 0.2);
    // 低 FOV 模拟正交时取景距离要按 8° 折算，否则切模式后构图会突然放大。
    const activeFov =
      this.cameraMode === "ortho" ? ORTHO_SIM_FOV : PERSPECTIVE_FOV;
    const vFov = (activeFov * Math.PI) / 180;
    const safeFill = clamp(fill, 0.2, 1);
    // 竖长视口下横向更吃紧，取两者较大值，否则会被裁切；
    // 再除以填充比 → 放大到"目标刚好占视窗 safeFill"的距离。
    const requiredHalfHeight =
      Math.max(halfHeight, halfWidth / aspect) / safeFill;

    const defaultMinDistance =
      this.cameraMode === "ortho"
        ? ORTHO_MIN_DISTANCE_M
        : PERSPECTIVE_MIN_DISTANCE_M;
    const minDistance =
      minDistanceOverride === undefined
        ? defaultMinDistance
        : Math.max(defaultMinDistance, minDistanceOverride);
    const distance = Math.max(
      requiredHalfHeight / Math.tan(vFov / 2) + halfDepth,
      minDistance,
    );

    this.applyFraming(
      center,
      direction ?? this.currentDirection(),
      distance,
      requiredHalfHeight,
      instant,
    );
  }

  /** 相机当前的右 / 上 / 后方三个单位轴（与 three 的 lookAt 约定一致） */
  private cameraAxes(camera: THREE.Camera): {
    right: THREE.Vector3;
    up: THREE.Vector3;
    forward: THREE.Vector3;
  } {
    camera.updateMatrix();
    camera.updateMatrixWorld(true);
    return {
      right: new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0),
      up: new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 1),
      forward: new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 2),
    };
  }

  /** 由「目标 → 相机」方向推出对应的右 / 上 / 后方轴 */
  private axesFor(direction: THREE.Vector3): {
    right: THREE.Vector3;
    up: THREE.Vector3;
    forward: THREE.Vector3;
  } {
    const forward = direction.clone().normalize(); // 相机后方轴
    const worldUp = new THREE.Vector3(0, 1, 0);
    const right = new THREE.Vector3().crossVectors(worldUp, forward);
    if (right.lengthSq() < 1e-8) right.set(1, 0, 0);
    right.normalize();
    const up = new THREE.Vector3().crossVectors(forward, right).normalize();
    return { right, up, forward };
  }

  /** 场景纵深（米）：取最深的那个机柜（不含顶部名称标签） */
  private rackDepth(): number {
    let deepest = 0.6;
    for (const rack of this.racks) {
      const box = this.rackBodyBox(rack);
      deepest = Math.max(deepest, box.max.z - box.min.z);
    }
    return deepest;
  }

  /** 当前模式下，覆盖给定半高所需的相机距离（两种模式都是透视投影） */
  private distanceForHalfHeight(halfHeight: number): number {
    const fov =
      this.cameraMode === "ortho" ? ORTHO_SIM_FOV : PERSPECTIVE_FOV;
    return halfHeight / Math.tan((fov * Math.PI) / 360);
  }

  private currentDistance(target: THREE.Vector3): number {
    const distance = this.camera.position.distanceTo(target);
    if (distance > 1e-4) return distance;
    return this.distanceForHalfHeight(this.orthoHalfHeight);
  }

  private currentDirection(): THREE.Vector3 {
    const direction = this.camera.position
      .clone()
      .sub(this.controls.target);
    if (direction.lengthSq() < 1e-8) return VIEW_DIRECTIONS.iso.clone();
    return direction.normalize();
  }

  /**
   * 应用一次取景。
   * @param instant 立即生效；否则补间到目标（镜头平滑推进）
   */
  private applyFraming(
    center: THREE.Vector3,
    direction: THREE.Vector3,
    distance: number,
    halfHeight: number,
    instant = true,
  ): void {
    this.markDirty();
    const safeDistance = Math.max(distance, 0.2);
    const position = center
      .clone()
      .addScaledVector(direction.clone().normalize(), safeDistance);

    if (!instant) {
      const fromS = cameraSpherical(this.camera.position, this.controls.target);
      const toS = cameraSpherical(position, center);
      this.tween = {
        fromTarget: this.controls.target.clone(),
        toTarget: center.clone(),
        fromRadius: fromS.radius,
        toRadius: toS.radius,
        fromAzimuth: fromS.azimuth,
        toAzimuth: toS.azimuth,
        fromPolar: fromS.polar,
        toPolar: toS.polar,
        fromHalf: this.orthoHalfHeight,
        toHalf: halfHeight,
        startedAt: performance.now(),
        duration: FRAMING_TWEEN_MS,
      };
      return;
    }

    this.tween = null;
    this.orthoHalfHeight = Math.max(halfHeight, 0.02);
    this.controls.target.copy(center);
    this.camera.position.copy(position);
    if (this.cameraMode === "ortho") {
      // 低 FOV 模拟正交：构图完全由距离决定，zoom 永远保持 1。
      this.simOrthoCamera.zoom = 1;
      this.simOrthoCamera.aspect = this.viewAspect;
    }
    this.camera.updateProjectionMatrix();
    this.controls.update();
  }

  /** 只更新正交相机的取景范围，不动 zoom（滚轮缩放由 zoom 承担） */
  private setOrthoExtent(halfHeight: number): void {
    const h = Math.max(halfHeight, 0.02);
    this.orthoCamera.top = h;
    this.orthoCamera.bottom = -h;
    this.orthoCamera.left = -h * this.viewAspect;
    this.orthoCamera.right = h * this.viewAspect;
    this.orthoCamera.updateProjectionMatrix();
  }

  /** 驱动取景补间（球坐标最短弧插值，避免跨视角转圈）；返回本帧是否在动 */
  private stepTween(): boolean {
    const tween = this.tween;
    if (!tween) return false;

    const raw = (performance.now() - tween.startedAt) / tween.duration;
    const t = clamp(raw, 0, 1);
    const k = easeOutCubic(t);

    // 目标点线性插值
    const target = new THREE.Vector3().lerpVectors(
      tween.fromTarget,
      tween.toTarget,
      k,
    );
    // 方位角 / 极角沿最短弧插值（角度差取余到 ±π，避免大角度转圈）
    const azimuth =
      tween.fromAzimuth + wrapPi(tween.toAzimuth - tween.fromAzimuth) * k;
    const polar = tween.fromPolar + wrapPi(tween.toPolar - tween.fromPolar) * k;
    const radius = tween.fromRadius + (tween.toRadius - tween.fromRadius) * k;
    this.camera.position.copy(
      sphericalToPosition(radius, azimuth, polar, target),
    );
    this.controls.target.copy(target);

    const halfHeight =
      tween.fromHalf + (tween.toHalf - tween.fromHalf) * k;
    // 只记录等效半高供模式互切；正交模拟相机的构图已由 radius 插值驱动。
    this.orthoHalfHeight = halfHeight;

    if (t >= 1) this.tween = null;
    return true;
  }

  // ------------------------------------------------------------ 二维卡片定位
  /**
   * 把三维锚点投影为画布内的 CSS 像素坐标。
   * 坐标会被夹取到视口内（否则靠近边缘的对象会把卡片顶出面板被裁掉），
   * 并在锚点上方空间不足时置 `flip = true`，让调用方把卡片翻到下方。
   */
  private projectAnchor(
    object: THREE.Object3D,
    cardWidth: number,
    cardHeight: number,
    avoid?: PopupScreenBox | null,
  ): PopupAnchor {
    const world = new THREE.Vector3();
    object.getWorldPosition(world);
    const projected = world.clone().project(this.camera);
    if (projected.z > 1) return null; // 相机背后

    const rawX = ((projected.x + 1) / 2) * this.viewWidth;
    const rawY = ((1 - projected.y) / 2) * this.viewHeight;

    // 卡片尺寸必须先收敛到视口装得下的上限，保证候选位置都能完整落在画布内。
    const w = clamp(cardWidth, 0, Math.max(0, this.viewWidth - POPUP_MARGIN * 2));
    const h = clamp(
      cardHeight,
      0,
      Math.max(0, this.viewHeight - POPUP_MARGIN * 2),
    );
    const gap = POPUP_GAP;
    const rect = (left: number, top: number): PopupScreenBox => ({
      left: clamp(left, POPUP_MARGIN, Math.max(POPUP_MARGIN, this.viewWidth - w - POPUP_MARGIN)),
      top: clamp(top, POPUP_MARGIN, Math.max(POPUP_MARGIN, this.viewHeight - h - POPUP_MARGIN)),
      right: 0,
      bottom: 0,
    });
    const candidates: Array<{ placement: PopupPlacement; box: PopupScreenBox }> = [];
    const add = (placement: PopupPlacement, left: number, top: number): void => {
      const box = rect(left, top);
      box.right = box.left + w;
      box.bottom = box.top + h;
      candidates.push({ placement, box });
    };
    add("above", rawX - w / 2, rawY - gap - h);
    add("below", rawX - w / 2, rawY + gap);
    add("right", rawX + gap, rawY - h / 2);
    add("left", rawX - gap - w, rawY - h / 2);

    const overlapArea = (a: PopupScreenBox, b: PopupScreenBox): number =>
      Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) *
      Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));

    // 优先选与选中对象屏幕包围盒重叠最小的方位；四边都避不开时再交给调用方隐藏。
    let best = candidates[0]!;
    if (avoid) {
      let bestOverlap = Number.POSITIVE_INFINITY;
      for (const candidate of candidates) {
        const overlap = overlapArea(candidate.box, avoid);
        if (overlap < bestOverlap) {
          bestOverlap = overlap;
          best = candidate;
        }
      }
    }
    const box = best.box;
    // 以「模型被遮住多少」而不是「弹窗有多大」为判据：卡片越铺满视窗，
    // 用弹窗面积做分母反而比例越小，会让真正压住模型的弹窗漏过隐藏条件。
    const avoidArea = avoid
      ? Math.max(1, (avoid.right - avoid.left) * (avoid.bottom - avoid.top))
      : 0;
    const occluded =
      !!avoid && overlapArea(box, avoid) > avoidArea * POPUP_OCCLUDED_RATIO;
    switch (best.placement) {
      case "above":
        return { x: box.left + w / 2, y: box.bottom + gap, flip: false, placement: "above", occluded };
      case "below":
        return { x: box.left + w / 2, y: box.top - gap, flip: true, placement: "below", occluded };
      case "left":
        return { x: box.right + gap, y: box.top + h / 2, flip: false, placement: "left", occluded };
      case "right":
        return { x: box.left - gap, y: box.top + h / 2, flip: false, placement: "right", occluded };
    }
  }

  /** 世界包围盒投影为画布像素矩形，供弹窗避让选中对象。 */
  private projectWorldBox(box: THREE.Box3): PopupScreenBox | null {
    if (box.isEmpty()) return null;
    let left = Number.POSITIVE_INFINITY;
    let top = Number.POSITIVE_INFINITY;
    let right = Number.NEGATIVE_INFINITY;
    let bottom = Number.NEGATIVE_INFINITY;
    const point = new THREE.Vector3();
    for (const x of [box.min.x, box.max.x]) {
      for (const y of [box.min.y, box.max.y]) {
        for (const z of [box.min.z, box.max.z]) {
          point.set(x, y, z).project(this.camera);
          const sx = ((point.x + 1) / 2) * this.viewWidth;
          const sy = ((1 - point.y) / 2) * this.viewHeight;
          left = Math.min(left, sx);
          top = Math.min(top, sy);
          right = Math.max(right, sx);
          bottom = Math.max(bottom, sy);
        }
      }
    }
    return Number.isFinite(left) ? { left, top, right, bottom } : null;
  }

  /**
   * 设备数据卡片的屏幕锚点。
   * `cardWidth/cardHeight` 请传**实测**的卡片尺寸：指标行数量不同会让卡片高度
   * 差出上百像素，用常量估算会把卡片顶出视口（压到标题栏 / 底部按钮上）。
   * 不传则退回默认估算值。
   */
  getDeviceAnchor(
    deviceId: string,
    cardWidth?: number,
    cardHeight?: number,
  ): PopupAnchor {
    const anchor = this.deviceAnchors.get(deviceId);
    if (!anchor) return null;
    const mesh = this.deviceMeshes.get(deviceId);
    const avoid = mesh
      ? this.projectWorldBox(new THREE.Box3().setFromObject(mesh))
      : null;
    return this.projectAnchor(
      anchor,
      cardWidth ?? POPUP_WIDTH,
      cardHeight ?? POPUP_HEIGHT,
      avoid,
    );
  }

  /** 设备本体在画布内的投影矩形，供避让诊断核对弹窗是否真的让开了模型。 */
  getDeviceScreenBox(deviceId: string): PopupScreenBox | null {
    const mesh = this.deviceMeshes.get(deviceId);
    return mesh ? this.projectWorldBox(new THREE.Box3().setFromObject(mesh)) : null;
  }

  /** 机柜数据卡片的屏幕锚点（柜顶中心），避让机柜本体投影 */
  getRackAnchor(
    rackId: string,
    cardWidth?: number,
    cardHeight?: number,
  ): PopupAnchor {
    const anchor = this.rackAnchors.get(rackId);
    if (!anchor) return null;
    const runtime = this.racks.find((item) => item.id === rackId);
    const avoid = runtime
      ? this.projectWorldBox(this.rackBodyBox(runtime))
      : null;
    return this.projectAnchor(
      anchor,
      cardWidth ?? POPUP_WIDTH,
      cardHeight ?? POPUP_HEIGHT,
      avoid,
    );
  }

  /** 场景元素浮动条的屏幕锚点 */
  getPropAnchor(propId: string): PopupAnchor {
    const anchor = this.propAnchors.get(propId);
    return anchor ? this.projectAnchor(anchor, BAR_WIDTH, BAR_HEIGHT) : null;
  }

  // ------------------------------------------------------------ 场景元素
  /** 摆放模式开关：开启后左键用于选择/拖动元素、点击地面新建元素 */
  setPlacementMode(enabled: boolean): void {
    this.placementMode = enabled;
    this.groundHint.visible = enabled;
    this.markDirty();
  }

  get placement(): boolean {
    return this.placementMode;
  }

  /** 重建全部场景元素（幂等） */
  setProps(props: SceneProp[]): void {
    this.clearProps();
    for (const prop of props) {
      const group = this.buildProp(prop);
      this.propGroup.add(group);
    }
    this.setSelectedProp(this.selectedPropId);
  }

  private clearProps(): void {
    for (const child of [...this.propGroup.children]) {
      child.traverse((object) => {
        const mesh = object as THREE.Mesh;
        if (mesh.geometry) mesh.geometry.dispose();
        const material = mesh.material as THREE.Material | THREE.Material[];
        if (Array.isArray(material)) material.forEach((m) => m.dispose());
        else material?.dispose();
      });
      this.propGroup.remove(child);
    }
    this.propAnchors.clear();
    this.propMaterials.clear();
  }

  /** 程序化生成基础元素：全部以"地面为基准"摆放 */
  private buildProp(prop: SceneProp): THREE.Group {
    const group = new THREE.Group();
    group.position.set(prop.x, 0, prop.z);
    group.rotation.y = prop.rotation;
    group.userData.propId = prop.id;

    const material = new THREE.MeshStandardMaterial({
      color: new THREE.Color(safeColour(prop.colour)),
      roughness: 0.62,
      metalness: 0.08,
    });
    material.userData.baseColour = new THREE.Color(safeColour(prop.colour));

    const addPart = (
      geometry: THREE.BufferGeometry,
      position: [number, number, number],
    ): void => {
      const mesh = new THREE.Mesh(geometry, material);
      mesh.position.set(...position);
      mesh.userData.propId = prop.id;
      group.add(mesh);
    };

    let topY = 0.4;
    switch (prop.kind) {
      case "cube": {
        addPart(new THREE.BoxGeometry(0.4, 0.4, 0.4), [0, 0.2, 0]);
        topY = 0.4;
        break;
      }
      case "sphere": {
        addPart(new THREE.SphereGeometry(0.22, 24, 18), [0, 0.22, 0]);
        topY = 0.44;
        break;
      }
      case "table": {
        addPart(new THREE.BoxGeometry(1.1, 0.05, 0.68), [0, 0.72, 0]);
        for (const sx of [-1, 1]) {
          for (const sz of [-1, 1]) {
            addPart(new THREE.BoxGeometry(0.06, 0.7, 0.06), [
              sx * 0.5,
              0.35,
              sz * 0.28,
            ]);
          }
        }
        topY = 0.745;
        break;
      }
      case "chair": {
        addPart(new THREE.BoxGeometry(0.44, 0.05, 0.44), [0, 0.44, 0]);
        addPart(new THREE.BoxGeometry(0.44, 0.46, 0.05), [0, 0.68, -0.2]);
        for (const sx of [-1, 1]) {
          for (const sz of [-1, 1]) {
            addPart(new THREE.BoxGeometry(0.05, 0.42, 0.05), [
              sx * 0.18,
              0.21,
              sz * 0.18,
            ]);
          }
        }
        topY = 0.91;
        break;
      }
    }

    // 浮动条锚点：元素正上方，保证浮动条不会被模型挡住
    const anchor = new THREE.Object3D();
    anchor.position.set(0, topY + 0.06, 0);
    group.add(anchor);
    this.propAnchors.set(prop.id, anchor);
    this.propMaterials.set(prop.id, [material]);

    return group;
  }

  /** 选中场景元素：同样走遮罩轮廓（与设备/机柜视觉一致） */
  setSelectedProp(propId: string | null): void {
    this.selectedPropId = propId;
    this.refreshSelection();
  }

  /** 修改场景元素颜色（浮动条改色） */
  setPropColour(propId: string, colour: string): void {
    const materials = this.propMaterials.get(propId);
    if (!materials) return;
    for (const material of materials) {
      const base = new THREE.Color(safeColour(colour));
      material.userData.baseColour = base.clone();
      material.color.copy(base);
      this.markDirty();
    }
  }

  get selectedProp(): string | null {
    return this.selectedPropId;
  }

  // ------------------------------------------------------------ 视图尺寸
  /** 仅重算画布尺寸 */
  resize(): void {
    if (this.disposed) return;
    const parent = this.canvas.parentElement;
    const width = Math.max(1, parent?.clientWidth ?? this.canvas.clientWidth);
    const height = Math.max(1, parent?.clientHeight ?? this.canvas.clientHeight);
    this.renderer.setSize(width, height, false);
    this.viewWidth = width;
    this.viewHeight = height;
    this.viewAspect = width / height;
    this.perspectiveCamera.aspect = this.viewAspect;
    this.perspectiveCamera.updateProjectionMatrix();
    this.simOrthoCamera.aspect = this.viewAspect;
    this.simOrthoCamera.updateProjectionMatrix();
    this.setOrthoExtent(this.orthoHalfHeight);
    // 后处理渲染目标必须跟随画布尺寸（含 DPR），否则遮罩/主通道会错位。
    // GTAONode / OutlineNode 构造时持有相机引用与投影矩阵 uniform；尺寸变化后
    // 必须重新同步，否则 AO 采样与遮罩深度会用旧投影。首屏空白的真正根因在
    // warmPipelines() 的 MRT 上下文（见该函数注释），这里只负责投影同步。
    this.syncPostProcessingCamera();
    this.resizeRenderTargets();
    this.markDirty();
  }

  /** 导出当前帧为 PNG dataURL */
  screenshot(): string {
    return this.renderer.domElement.toDataURL("image/png");
  }

  // ------------------------------------------------------------ 交互
  /** pointerdown 起点，用于把「点击」与「拖拽」区分开 */
  private pointerDownAt: { x: number; y: number } | null = null;
  /** 正在拖动的场景元素 */
  private draggingProp: { id: string; offsetX: number; offsetZ: number } | null =
    null;

  private handlePointerDown = (event: PointerEvent): void => {
    if (event.button !== 0) return;
    this.pointerDownAt = { x: event.clientX, y: event.clientY };
    this.tween = null;

    if (!this.placementMode) return;

    const hit = this.pickProp(event);
    if (!hit) return;

    const point = this.groundPoint(event);
    if (!point) return;

    // 命中元素 → 进入拖动。这里先于 OrbitControls 执行，禁用控制器避免相机跟着转。
    const group = hit.object.parent;
    const originX = group?.position.x ?? 0;
    const originZ = group?.position.z ?? 0;
    this.draggingProp = {
      id: hit.propId,
      offsetX: originX - point.x,
      offsetZ: originZ - point.z,
    };
    this.controls.enabled = false;
    this.setSelectedProp(hit.propId);
    this.onSelectProp?.(hit.propId);
  };

  private handlePointerMove = (event: PointerEvent): void => {
    const dragging = this.draggingProp;
    if (!dragging) return;
    const point = this.groundPoint(event);
    if (!point) return;

    const x = point.x + dragging.offsetX;
    const z = point.z + dragging.offsetZ;
    const group = this.propGroup.children.find(
      (c) => c.userData.propId === dragging.id,
    );
    if (group) {
      group.position.x = x;
      group.position.z = z;
      this.markDirty();
    }
    this.onPropMoved?.(dragging.id, x, z);
  };

  private handlePointerUp = (event: PointerEvent): void => {
    const start = this.pointerDownAt;
    this.pointerDownAt = null;

    if (this.draggingProp) {
      const { id } = this.draggingProp;
      this.draggingProp = null;
      this.controls.enabled = true;
      const group = this.propGroup.children.find(
        (c) => c.userData.propId === id,
      );
      if (group) this.onPropMoveEnd?.(id, group.position.x, group.position.z);
      return;
    }

    if (!start) return;
    // 位移超过阈值视为拖拽旋转，不触发选中/摆放
    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > CLICK_SLOP) {
      return;
    }
    this.pick(event);
  };

  /** 双击空白处关闭所有机柜的门；点中机柜/设备时不关（避免误触） */
  private handleDoubleClick = (event: MouseEvent): void => {
    this.updatePointer(event as unknown as PointerEvent);
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const hits = this.raycaster
      .intersectObject(this.root, true)
      .filter(
        (hit) =>
          !(hit.object as THREE.Line).isLine &&
          !(hit.object as THREE.Sprite).isSprite,
      );
    if (hits.length === 0) {
      this.closeAllDoors();
      this.onDoubleClickBlank?.();
    }
  };

  /** 射线与地面（y = 0）求交，得到地平面坐标 */
  private groundPoint(event: PointerEvent): THREE.Vector3 | null {
    this.updatePointer(event);
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const point = new THREE.Vector3();
    return this.raycaster.ray.intersectPlane(this.groundPlane, point)
      ? point
      : null;
  }

  private updatePointer(event: PointerEvent): void {
    const rect = this.canvas.getBoundingClientRect();
    this.pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
  }

  /** 命中场景元素 */
  private pickProp(
    event: PointerEvent,
  ): { propId: string; object: THREE.Object3D } | null {
    this.updatePointer(event);
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const hits = this.raycaster.intersectObjects(this.propGroup.children, true);
    for (const hit of hits) {
      let node: THREE.Object3D | null = hit.object;
      while (node) {
        const propId = node.userData?.propId;
        if (typeof propId === "string") return { propId, object: hit.object };
        node = node.parent;
      }
    }
    return null;
  }

  /** 射线检测不检查 visible；远景 LOD 隐藏后必须手工排除不可见对象 */
  private isVisibleInScene(object: THREE.Object3D | null): boolean {
    let node = object;
    while (node) {
      if (!node.visible) return false;
      node = node.parent;
    }
    return true;
  }

  private pick(event: PointerEvent): void {
    this.updatePointer(event);
    this.raycaster.setFromCamera(this.pointer, this.camera);

    // 门把手优先：点是把手就开门，不再走机柜选中逻辑
    const doorHits = this.raycaster
      .intersectObject(this.root, true)
      .filter((hit) => this.isVisibleInScene(hit.object));
    for (const hit of doorHits) {
      let node: THREE.Object3D | null = hit.object;
      while (node) {
        const handle = node.userData?.doorHandle as
          | { rackId: string; face?: "front" | "rear" }
          | undefined;
        if (handle && typeof handle.rackId === "string") {
          // 点门把手只开门 / 保持开门，绝不继续走机柜选中：
          // 门已开时 openRackDoors() 会返回 false，旧逻辑会 fallthrough 选中机柜，
          // 进而改变 LOD / 半透明状态，出现"门开了但柜内无模型"的观感。
          this.openRackDoors(handle.rackId, handle.face ?? "front");
          return;
        }
        node = node.parent;
      }
    }

    // 摆放模式优先处理场景元素与地面
    if (this.placementMode) {
      const prop = this.pickProp(event);
      if (prop) {
        this.setSelectedProp(prop.propId);
        this.onSelectProp?.(prop.propId);
        return;
      }
      // 点到元素以外 → 取消选中，并在有工具元素时落地
      this.setSelectedProp(null);
      this.onSelectProp?.(null);
      const point = this.groundPoint(event);
      if (!point) return;
      // 地面点若被机柜挡住则不落地：否则会"穿柜"把元素放到机柜背后，
      // 与用户在屏幕上看到的落点不一致。
      const blockers = this.raycaster
        .intersectObject(this.root, true)
        .filter(
          (hit) =>
            this.isVisibleInScene(hit.object) &&
            !(hit.object as THREE.Line).isLine &&
            // 柜顶名称 Sprite 是装饰叠加层，尺寸按屏幕占比缩放；
            // 低 FOV 正交模拟下它会覆盖大片画面，不能参与拾取。
            !(hit.object as THREE.Sprite).isSprite,
        );
      const nearest = blockers[0];
      const groundDistance = this.raycaster.ray.origin.distanceTo(point);
      if (nearest && nearest.distance < groundDistance) return;
      this.onPlaceProp?.(point.x, point.z);
      return;
    }

    const { rackId, device } = this.hitTestRacks();

    // 第 74 轮：单击**空白区域**（既没命中机柜也没命中设备）不触发任何事件 ——
    // 不清 3D 选中、不改活动机柜、不回调 viewer、不动相机 / 门。
    // 早期版本点空白会「清选中」，用户反馈这会连带清掉 2D 画布选中、造成两侧不对齐；
    // 现在要清选中 / 复位请**双击**空白（handleDoubleClick → onDoubleClickBlank）。
    // 必须在 setSelectedRack / 任何回调**之前**返回，才是真正的「什么都不发生」。
    if (rackId === null && device === null) return;

    // 透视（xray）模式下**机柜外壳不参与选中**：
    // 柜体此时是半透明的，用户看到、想点的是柜内设备。若仍允许外壳选中，
    // 命中链上外壳必然排在设备前面，点哪儿都会先整柜选中，把设备级交互挡掉。
    // 因此 xray 下只有命中设备才算选中；点到外壳或空处一律按「点空白」处理。
    const shellPickOff = this.renderMode === "xray" && device === null;
    const effectiveRackId = shellPickOff ? null : rackId;

    // 机柜整体也是可交互对象：命中机柜即选中该柜（他柜转半透明 + 整柜轮廓）
    this.setSelectedRack(effectiveRackId);

    if (effectiveRackId) {
      this.setActiveRack(effectiveRackId);
      this.onSelectRack?.(effectiveRackId);
    } else {
      this.onSelectRack?.(null);
    }
    this.onSelectDevice?.(device);
  }

  /** 命中对象 → deviceId：优先直接标记，其次把 InstancedMesh 的 instanceId 映射回设备 */
  private deviceIdFromHit(hit: THREE.Intersection): string | null {
    const direct = hit.object.userData?.deviceId;
    if (typeof direct === "string" && direct.length > 0) return direct;
    const object = hit.object as THREE.InstancedMesh;
    if (object.isInstancedMesh === true && hit.instanceId !== undefined) {
      const ids = object.userData?.instancedDeviceIds as string[] | undefined;
      const id = ids?.[hit.instanceId];
      // 第 65 轮：空串是「已归还 / 未分配」的槽位标记，必须当作**没命中设备**。
      // 旧实现返回 `ids[i] ?? null` —— 空串不是 null/undefined，于是命中链在这里
      // 断掉并把空 id 当成设备上报，表现就是「点上去什么反应都没有」。
      return typeof id === "string" && id.length > 0 ? id : null;
    }
    return null;
  }

  /**
   * 命中的是否是「池 / 批里没有归属的槽位」（已归还 / 从未分配）。
   * 这类实例矩阵是零缩放，属于不可见残影，不应该挡住后面的真设备。
   */
  private isUnownedPoolHit(hit: THREE.Intersection): boolean {
    const object = hit.object as THREE.InstancedMesh;
    if (object.isInstancedMesh !== true || hit.instanceId === undefined) {
      return false;
    }
    return Array.isArray(object.userData?.instancedDeviceIds);
  }

  /**
   * 机柜 / 设备射线拾取。
   * 返回命中的机柜 id 与设备（可为 null）。
   *
   * 关键点：必须**对每个机柜单独取最近命中**，再在所有机柜里比距离取全局最近；
   * 不能"先命中的机柜就 break"——否则前排机柜只要有任何几何体被射线擦到，
   * 后面所有机柜就永远选不中（多柜场景下的典型故障）。
   */
  private hitTestRacks(): {
    rackId: string | null;
    device: { rackId: string; deviceId: string } | null;
  } {
    let best: { rackId: string; distance: number } | null = null;
    let bestDevice: { rackId: string; deviceId: string; distance: number } | null =
      null;

    for (const runtime of this.racks) {
      // 第 65 轮：**池 / 批的射线包围球必须每次拾取前作废**。
      // three 的 `InstancedMesh.raycast()` 先用**缓存的 `boundingSphere`** 做快速
      // 剔除（`if (this.boundingSphere === null) this.computeBoundingSphere()`），
      // 实例矩阵改了它不会自动重算。池 / 批的实例矩阵一直在变（增量克隆、槽位复用、
      // 归还、插拔动画），新实例一旦落在旧包围球之外，**整个批会被射线直接跳过**。
      // 用户报的症状正是这个：空开复制 / 跨柜搬运之后，机身（合批件）完全点不动，
      // 只有带 `userData.deviceId` 的独立 Mesh（拨杆）还能点中。
      // 这些批本来就 `frustumCulled = false`，包围球只服务于射线，重算成本可接受。
      runtime.group.traverse((object) => {
        const instanced = object as THREE.InstancedMesh;
        if (instanced.isInstancedMesh !== true) return;
        if (!Array.isArray(instanced.userData?.instancedDeviceIds)) return;
        instanced.boundingSphere = null;
      });

      // 线（U 位刻度线、线框叠加层）纯装饰，不参与拾取：
      // 它们没有归属信息，且射线与线的判定是"距离阈值"而非精确相交，很容易误命中。
      const hits = this.raycaster
        .intersectObject(runtime.group, true)
        .filter(
          (hit) =>
            this.isVisibleInScene(hit.object) &&
            !(hit.object as THREE.Line).isLine &&
            // 柜顶名称 Sprite 是装饰叠加层，尺寸按屏幕占比缩放；
            // 低 FOV 正交模拟下它会覆盖大片画面，不能参与拾取。
            !(hit.object as THREE.Sprite).isSprite,
        );
      if (hits.length === 0) continue;

      const nearest = hits[0];
      if (!nearest) continue;
      if (!best || nearest.distance < best.distance) {
        best = { rackId: runtime.id, distance: nearest.distance };
      }

      // 沿命中链找第一个归属明确的物体：
      //   - 命中设备（机身 / 面板 / 指示灯）→ 选中该设备
      //   - 命中不透明但不属于任何设备（机柜立柱、顶底板）→ 视为遮挡，停止
      //   - 命中半透明件（侧板、xray 下的柜体）→ 继续往后找，实现"看穿柜体点设备"
      for (const hit of hits) {
        const deviceId = this.deviceIdFromHit(hit);
        if (deviceId !== null) {
          if (!bestDevice || hit.distance < bestDevice.distance) {
            bestDevice = { rackId: runtime.id, deviceId, distance: hit.distance };
          }
          break;
        }
        // 第 65 轮：池 / 批里「未分配或已归还」的槽位不构成遮挡。
        // 它们的矩阵是零缩放，正常情况下射线打不到；但第 65 轮把板卡 / 网线的
        // 渐隐改成噪点透明后，这些材质不再是 `transparent`，一旦被打中就会
        // 命中链直接断掉、把后面的真设备挡掉。
        if (this.isUnownedPoolHit(hit)) continue;
        if (!isTransparent(hit.object)) break;
      }
    }

    // 设备必须比机柜更近才算命中设备，否则只是点到了机柜外壳
    if (bestDevice && (!best || bestDevice.distance <= best.distance + 1e-4)) {
      return {
        rackId: bestDevice.rackId,
        device: { rackId: bestDevice.rackId, deviceId: bestDevice.deviceId },
      };
    }
    return { rackId: best?.rackId ?? null, device: null };
  }

  /**
   * 诊断接口（仅供端到端探针使用）：对画布坐标做一次射线测试并回传逐机柜详情。
   * 不参与业务逻辑，也不改变任何状态。
   */
  debugProbe(clientX: number, clientY: number): unknown {
    const rect = this.canvas.getBoundingClientRect();
    this.pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    this.pointer.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const pickResult = this.hitTestRacks();
    return {
      camera: this.cameraMode,
      renderMode: this.renderMode,
      renderer: "WebGPURenderer",
      backend: (this.renderer.backend as { isWebGPUBackend?: boolean })
        ?.isWebGPUBackend
        ? "webgpu"
        : "webgl2-fallback",
      rendererReady: this.rendererReady,
      renderDirty: this.renderDirty,
      dprCap: this.dprCap,
      sharedDepthEnabled: this.sharedDepthEnabled,
      labelAtlasEnabled: this.labelAtlasEnabled,
      instanceColorEnabled: this.instanceColorEnabled,
      batchDebug: { ...batchDebug },
      lanPoolEnabled: this.lanPoolEnabled,
      socketPoolEnabled: this.socketPoolEnabled,
      staticMergeEnabled: this.staticMergeEnabled,
      detailOutOfRackCount: this.detailOutOfRackCount,
      placeholderPoolEnabled: this.placeholderPoolEnabled,
      lastSetRacksFastPath: this.lastSetRacksFastPath,
      railFastPathCount: this.railFastPathCount,
      cardSlotFastPathCount: this.cardSlotFastPathCount,
      cardSlotFastPathReject: this.cardSlotFastPathReject,
      stageCalls: { ...this.stageCalls },
      post: {
        gtao: this.gtaoEnabled,
        gtaoQuality: this.gtaoQuality,
        gtaoRadius: this.gtaoNode?.radius.value ?? null,
        gtaoSamples: this.gtaoNode?.samples.value ?? null,
        gtaoResolutionScale: this.gtaoNode?.resolutionScale ?? null,
        outlineNodes: Boolean(this.outlineNode),
        outlineSelected: this.outlineSelectedObjects.length,
        outlineThickness:
          (
            this.outlineNode as unknown as {
              edgeThicknessNode?: { value?: number };
            }
          ).edgeThicknessNode?.value ?? null,
        outlineGlow:
          (
            this.outlineNode as unknown as {
              edgeGlowNode?: { value?: number };
            }
          ).edgeGlowNode?.value ?? null,
        outlineAlpha: OUTLINE_ALPHA,
        outlineOccludedAlpha: OUTLINE_OCCLUDED_ALPHA,
      },
      doorsOpen: Object.fromEntries(
        [...this.doorState].map(([id, state]) => [id, { ...state }]),
      ),
      /** 门的实时翻转进度，供聚焦/开门同步诊断。 */
      doorAnimation: Object.fromEntries(
        this.racks.map((runtime) => [
          runtime.id,
          Object.fromEntries(
            (["front", "rear"] as const).map((face) => {
              const doors = runtime.doors.filter((door) => door.face === face);
              const openAngle = Math.abs(doors[0]?.openAngle || 1);
              return [
                face,
                {
                  progress: +(Math.max(
                    0,
                    ...doors.map((door) => Math.abs(door.current) / openAngle),
                  ) || 0).toFixed(3),
                  animating: doors.some((door) => door.startedAt > 0),
                  current: +(doors[0]?.current ?? 0).toFixed(3),
                  from: +(doors[0]?.from ?? 0).toFixed(3),
                  target: +(doors[0]?.target ?? 0).toFixed(3),
                },
              ];
            }),
          ),
        ]),
      ),
      // 门把手屏幕坐标：E2E 用真实点击验证「只开门、不选柜」
      doorHandles: (() => {
        const handles: Array<{ rackId: string; face: string; x: number; y: number }> = [];
        this.scene.traverse((object) => {
          const handle = object.userData?.doorHandle as
            | { rackId: string; face?: string }
            | undefined;
          if (!handle) return;
          const world = object.getWorldPosition(new THREE.Vector3()).project(this.camera);
          handles.push({
            rackId: handle.rackId,
            face: handle.face ?? "front",
            x: rect.left + ((world.x + 1) / 2) * rect.width,
            y: rect.top + ((1 - world.y) / 2) * rect.height,
          });
        });
        return handles;
      })(),
      lineThreshold: this.raycaster.params.Line?.threshold ?? null,
      cameraPos: this.camera.position.toArray().map((n) => +n.toFixed(3)),
      target: this.controls.target.toArray().map((n) => +n.toFixed(3)),
      renderCount: this.renderCount,
      setRacksCount: this.setRacksCount,
      rackRebuildCount: this.rackRebuildCount,
      deviceDeltaCount: this.deviceDeltaCount,
      deviceDeltaReject: this.deviceDeltaReject,
      buildDeviceReject: this.buildDeviceReject,
      rejectStats: Object.fromEntries(this.rejectStats),
      pathStats: Object.fromEntries(this.pathStats),
      rackDeltaCount: this.rackDeltaCount,
      rackDeltaReject: this.rackDeltaReject,
      pendingGpuReleases: this.pendingGpuReleases.length,
      deviceSlotDevices: this.racks.reduce(
        (sum, runtime) => sum + runtime.deviceSlots.size,
        0,
      ),
      deviceSlotCount: this.racks.reduce(
        (sum, runtime) =>
          sum +
          [...runtime.deviceSlots.values()].reduce(
            (n, slots) =>
              n +
              slots.detail.length +
              slots.lamps.length +
              slots.lan.length +
              slots.sockets.length +
              slots.placeholders.length +
              slots.atlas.length,
            0,
          ),
        0,
      ),
      projectionFastPathCount: this.projectionFastPathCount,
      verticalFastPathCount: this.verticalFastPathCount,
      projectionReconcileCount: this.projectionReconcileCount,
      projectionDeactivateCount: this.projectionDeactivateCount,
      projection: {
        entities: this.ecs.listEntities().slice(0, 80),
        total: this.ecs.stats().entities,
      },
      warmCount: this.warmCount,
      warmLastMs: this.warmLastMs,
      warmTotalMs: this.warmTotalMs,
      warmSkipped: this.warmSkipped,
      warmDone: this.warmDone,
      renderPaused: this.renderPaused,
      sharedBatchMaterial: {
        size: sharedBatchMaterialCache.size,
        hits: sharedBatchMaterialHits,
        misses: sharedBatchMaterialMisses,
      },
      sceneCache: {
        size: this.sceneCache.size,
        hits: this.sceneCacheHits,
        misses: this.sceneCacheMisses,
        activeKey: this.activeSceneCacheKey,
      },
      ecs: this.ecs.stats(),
      // 场景复杂度快照（性能分析用）：renderer.info 是上一帧的真实绘制统计。
      stats: (() => {
        const info = this.renderer.info;
        let meshes = 0;
        let lines = 0;
        let sprites = 0;
        let materials = 0;
        let visibleMeshes = 0;
        let visibleLabelPlanes = 0;
        let visibleInstancedMeshes = 0;
        let visibleShadowCasters = 0;
        // 第 28 轮：按可见对象类别拆分，供渲染消耗占比分析（每个非实例化可见
        // mesh 约等于主场景通道 1 次 draw call；实例化/图集为 1 次覆盖多件）。
        const breakdown = {
          plainMeshes: 0,
          instancedMeshes: 0,
          labelAtlasMeshes: 0,
          labelAtlasCells: 0,
          legacyLabelMeshes: 0,
          lampInstances: 0,
          shadowCasters: 0,
        };
        // 第 28 轮分析：plain mesh 按"能否按设备合并"细分，判断优化空间。
        const plainBreakdown = {
          deviceShell: 0,
          mergedDetail: 0,
          mergedDetailInCard: 0,
          mergedDetailStaticUnique: 0,
          vertexColored: 0,
          stateAnim: 0,
          rackShell: 0,
          other: 0,
        };
        this.scene.traverse((o) => {
          if ((o as THREE.Mesh).isMesh) meshes += 1;
          else if ((o as THREE.Line).isLine) lines += 1;
          else if ((o as THREE.Sprite).isSprite) sprites += 1;
          const m = (o as THREE.Mesh).material;
          if (m) materials += Array.isArray(m) ? m.length : 1;
          if (!this.isVisibleInScene(o)) return;
          const mesh = o as THREE.Mesh;
          if (!mesh.isMesh) return;
          // 轮廓代理挂在 PROXY_IDLE_LAYER 上、相机看不到，不计入渲染统计。
          if (mesh.userData.instanceOutlineProxy === true) return;
          visibleMeshes += 1;
          const instanced = (mesh as THREE.InstancedMesh).isInstancedMesh === true;
          if (instanced) visibleInstancedMeshes += 1;
          if (mesh.castShadow) {
            visibleShadowCasters += 1;
            breakdown.shadowCasters += 1;
          }
          if (mesh.userData.labelAtlas === true) {
            breakdown.labelAtlasMeshes += 1;
            breakdown.labelAtlasCells += (mesh as THREE.InstancedMesh).count;
            visibleLabelPlanes += (mesh as THREE.InstancedMesh).count;
          } else if (instanced) {
            breakdown.instancedMeshes += 1;
          } else {
            breakdown.plainMeshes += 1;
            // plain mesh 细分：有 deviceId 的是柜内设备件，否则是机柜外壳/场景件。
            const ud = mesh.userData as Record<string, unknown>;
            const hasDevice = typeof ud.deviceId === "string" && ud.deviceId.length > 0;
            const isStateAnim =
              ud.simPlaceholder === true ||
              ud.bayHandleMount === true ||
              ud.doorHandle !== undefined ||
              ud.lightIndex !== undefined ||
              ud.breakerIndicator === true ||
              ud.lanCable === true ||
              ud.noInstancing === true;
            const pm = mesh.material as THREE.MeshStandardMaterial | undefined;
            if (ud.deviceShell === true) plainBreakdown.deviceShell += 1;
            else if (isStateAnim) plainBreakdown.stateAnim += 1;
            else if (ud.mergedDetail === true) {
              plainBreakdown.mergedDetail += 1;
              // 细分：在 noInstancing 祖先（板卡 cardGroup）内 = 动画约束无法实例化；
              // 否则是静态件，理论上可按几何指纹跨设备实例化。
              if (hasNoInstancingAncestor(mesh)) plainBreakdown.mergedDetailInCard += 1;
              else plainBreakdown.mergedDetailStaticUnique += 1;
            } else if (pm?.vertexColors === true) plainBreakdown.vertexColored += 1;
            else if (hasDevice) plainBreakdown.deviceShell += 1;
            else if (typeof ud.rackId === "string") plainBreakdown.rackShell += 1;
            else plainBreakdown.other += 1;
          }
          const mat = mesh.material as THREE.Material | undefined;
          if (mat && mat.transparent && (mat as THREE.MeshBasicMaterial).map) {
            breakdown.legacyLabelMeshes += 1;
            visibleLabelPlanes += 1;
          }
        });
        return {
          mainCalls: this.lastMainCalls,
          passCalls: this.lastPassCalls,
          mainTriangles: this.lastMainTriangles,
          // 进程累计值仅用于对照，HUD 不再显示它，避免误认为 draw calls 暴涨。
          calls: info.render.calls,
          triangles: info.render.triangles,
          points: info.render.points,
          lines: info.render.lines,
          geometries: info.memory.geometries,
          textures: info.memory.textures,
          meshes,
          lineObjects: lines,
          sprites,
          materials,
          visibleMeshes,
          visibleLabelPlanes,
          visibleInstancedMeshes,
          visibleShadowCasters,
          breakdown,
          plainBreakdown,
          pixelRatio: this.renderer.getPixelRatio(),
        };
      })(),
      vertexMergeEnabled: this.vertexMergeEnabled,
      instancingEnabled: this.instancingEnabled,
      focusFill: {
        rack: FRAME_FILL_RACK,
        group: FRAME_FILL_GROUP,
        device: FRAME_FILL_DEVICE,
        scene: FRAME_FILL_SCENE,
      },
      sceneDevices: this.lastSceneDevices
        .filter((device) => device.id.startsWith("card-0-"))
        .map((device) => ({
          id: device.id,
          colour: device.colour,
        })),
      selectedRack: this.selectedRackId,
      selectedDevice: this.selectedDeviceId,
      maskActive: this.maskActive,
      pick: pickResult,
      racks: this.racks.map((runtime) => {
        const hits = this.raycaster
          .intersectObject(runtime.group, true)
          .filter(
            (hit) =>
              this.isVisibleInScene(hit.object) &&
              !(hit.object as THREE.Line).isLine &&
              !(hit.object as THREE.Sprite).isSprite,
          );
        const devicePositions = Object.fromEntries(
          [...this.deviceMeshes].map(([id, object]) => [
            id,
            object.position.toArray().map((n) => +n.toFixed(4)),
          ]),
        );
        // 导轨器件的可见几何直接落在 rack group 内，deviceMeshes 的局部坐标恒为 0；
        // 真正跟随 railXStartMM 的是 anchor，性能探针同时导出它。
        const deviceAnchors = Object.fromEntries(
          [...this.deviceAnchors].map(([id, object]) => [
            id,
            object.position.toArray().map((n) => +n.toFixed(4)),
          ]),
        );
        // 图集 / 共享池都有预分配空槽，全局 alpha min 恒为 0；诊断必须按设备
        // 读取在用实例的 alpha，才能判断「这块板卡主体」是否真的渐隐。
        const cardSharedAlpha = (deviceId: string) => {
          let min = 1;
          let max = 0;
          let count = 0;
          for (const batch of runtime.sharedDetailBatches) {
            for (const instance of batch.instances) {
              if (instance.deviceId !== deviceId) continue;
              const value = batch.alphaAttribute?.getX(instance.index) ?? 1;
              min = Math.min(min, value);
              max = Math.max(max, value);
              count += 1;
            }
          }
          return count > 0
            ? { min: +min.toFixed(3), max: +max.toFixed(3), count }
            : null;
        };
        const sim = Object.fromEntries(
          [...runtime.simObjects].map(([id, state]) => [
            id,
            {
              kind: state.kind,
              progress: +state.progress.toFixed(3),
              animating: state.startedAt > 0,
              cardVisible: state.object.visible,
              opacity: +(state.fadeMaterials?.[0]?.opacity ?? 1).toFixed(3),
              opacityTransparent: state.fadeMaterials?.[0]?.transparent ?? false,
              sharedAlpha:
                state.kind === "card" ? cardSharedAlpha(id) : null,
              placeholderVisible: state.placeholder?.visible ?? false,
              rotationX: +state.object.rotation.x.toFixed(3),
              baseRotationX: state.basePart
                ? +state.basePart.rotation.x.toFixed(3)
                : null,
            },
          ]),
        );
        const lanSim = Object.fromEntries(
          [...runtime.lanSimObjects].map(([key, state]) => [
            key,
            {
              progress: +state.progress.toFixed(3),
              animating: state.startedAt > 0,
              visible: state.object.visible,
              offsetZ: +(
                state.object.position.z -
                ((state.object.userData.lanBaseZ as number | undefined) ?? 0)
              ).toFixed(4),
              // 共享池没有逐口材质：从实例 alpha 属性读真实渐隐值。
              opacity: +(() => {
                const pooled = runtime.lanPoolInstances.get(key)?.[0];
                if (pooled) return pooled.alphaAttribute.getX(pooled.index);
                return state.fadeMaterials?.[0]?.opacity ?? 1;
              })().toFixed(3),
            },
          ]),
        );
        return {
          id: runtime.id,
          groupX: +runtime.group.position.x.toFixed(3),
          lodFar: runtime.lodFar,
          lodDetailVisible: runtime.lodContent.visible,
          doorsClosed: this.areRackDoorsClosed(runtime.id),
          screenFraction: +this.rackScreenFraction(runtime).toFixed(3),
          hitCount: hits.length,
          first: hits.slice(0, 4).map((hit) => ({
            distance: +hit.distance.toFixed(3),
            type: hit.object.type,
            rackId: hit.object.userData?.rackId ?? null,
            deviceId: this.deviceIdFromHit(hit),
          })),
          devicePositions,
          deviceAnchors,
          labelAtlas: runtime.labelAtlas
            ? {
                size: runtime.labelAtlas.canvas.width,
                cells: runtime.labelAtlas.cells.size,
                instances: runtime.labelAtlas.instances.length,
                visible: runtime.labelAtlas.mesh.visible,
              }
            : null,
          sharedDetailBatches: runtime.sharedDetailBatches.length,
          sharedDetailInstances: runtime.sharedDetailBatches.reduce(
            (sum, batch) => sum + batch.instances.length,
            0,
          ),
          // 板卡拔出动画中共享 detail 的逐实例 alpha 范围，验证整卡模型确实渐隐。
          sharedDetailAlphaMin: runtime.sharedDetailBatches.reduce(
            (min, batch) =>
              batch.alphaAttribute
                ? Math.min(
                    min,
                    ...Array.from(batch.alphaAttribute.array as Float32Array),
                  )
                : min,
            1,
          ),
          sharedDetailAlphaMax: runtime.sharedDetailBatches.reduce(
            (max, batch) =>
              batch.alphaAttribute
                ? Math.max(
                    max,
                    ...Array.from(batch.alphaAttribute.array as Float32Array),
                  )
                : max,
            0,
          ),
          shellPartsBatched: runtime.sharedDetailBatches
            .filter((batch) => batch.mesh.userData?.instancedShellParts === true)
            .reduce((sum, batch) => sum + batch.mesh.count, 0),
          placeholderPoolMeshes: runtime.placeholderPool?.meshes.length ?? 0,
          placeholderPoolInstances: runtime.placeholderPool?.instances.length ?? 0,
          lampPoolMeshes: new Set(
            [...runtime.boardLights.values()]
              .filter((light) => light.kind === "instance")
              .map((light) =>
                light.kind === "instance" ? light.mesh.uuid : "",
              ),
          ).size,
          lanPoolMeshes: runtime.lanPoolMeshes.length,
          lanPoolInstances: runtime.lanPoolInstances.size,
          socketPoolMeshes: runtime.socketPoolMeshes.length,
          socketPoolInstances: runtime.socketPoolInstances.length,
          sim,
          lanSim,
        };
      }),
    };
  }

  // ------------------------------------------------------------ 渲染循环
  /** 机柜名标签的固定屏幕高度（CSS 像素）：不随相机距离近大远小 */
  private static readonly LABEL_HEIGHT_PX = 30;
  #labelScratch = new THREE.Vector3();

  /**
   * 每帧把机柜名标签的世界尺寸换算成固定像素高：
   * - 正交相机：可视高度 = (top-bottom)/zoom，与距离无关；
   * - 透视相机：可视高度 = 2·dist·tan(fov/2)，随距离变化 → 按距离反算。
   * 宽度按画布宽高比伸缩（标签纹理本身已按文字长度自适应）。
   */
  private updateLabelPixels(): void {
    const vh = this.canvas.clientHeight;
    if (!vh) return;
    const ortho = this.camera as THREE.OrthographicCamera;
    const isOrtho = ortho.isOrthographicCamera === true;
    const persp = this.camera as THREE.PerspectiveCamera;
    const tanHalf = Math.tan((persp.fov * Math.PI) / 360);
    for (const runtime of this.racks) {
      const sprite = runtime.labelSprite;
      if (!sprite || !sprite.visible) continue;
      let worldPerPx: number;
      if (isOrtho) {
        worldPerPx = (ortho.top - ortho.bottom) / (ortho.zoom || 1) / vh;
      } else {
        sprite.getWorldPosition(this.#labelScratch);
        const dist = Math.max(
          0.001,
          persp.position.distanceTo(this.#labelScratch),
        );
        worldPerPx = (2 * dist * tanHalf) / vh;
      }
      const h = worldPerPx * RackSceneController.LABEL_HEIGHT_PX;
      const aspect = (sprite.userData.labelAspect as number) || 4;
      sprite.scale.set(h * aspect, h, 1);
    }
  }

  /** 逐帧推进板卡插拔 / 空开拨杆动画（不触发布局重建）；返回本帧是否在动 */
  private stepSimAnimations(): boolean {
    const now = performance.now();
    let animating = false;
    // opacity 只有在 material.transparent=true 时才会被渲染管线采纳；
    // 只改 opacity 会让板卡主体保持实心（文字 / 灯走实例 alpha 才正常渐隐）。
    const setFadeOpacity = (
      materials: THREE.Material[] | undefined,
      opacity: number,
    ): void => {
      for (const material of materials ?? []) {
        setMaterialOpacityState(
          material,
          opacity < 0.999,
          opacity,
          opacity >= 0.999,
        );
      }
    };

    // ECS-lite motionSystem：只推进组件数组和脏位，不创建 / 销毁 Three.js 对象。
    this.ecs.advance(now, cubicBezierEase, {
      cardMoveRatio: CARD_MOVE_MS / CARD_SIM_MS,
      cardFadeStart: CARD_FADE_START,
    });
    const dirty = this.ecs.consumeRenderDirty();
    const cardChanged = (dirty & RenderDirtyBit.Card) !== 0;
    const lanChanged = (dirty & RenderDirtyBit.Lan) !== 0;
    const breakerChanged = (dirty & RenderDirtyBit.Breaker) !== 0;

    const advanceOne = (
      runtime: RackRuntime,
      key: string,
      sim: DeviceSimRuntime,
      kind: EntityKindValue,
    ): void => {
      if (sim.startedAt <= 0) return;
      const eid = this.ensureEcsSimEntity(runtime, key, sim, kind);
      const sample = this.ecs.getMotion(eid);
      if (this.ecsEnabled && !sample.active) return;
      animating = true;

      const rawTime = this.ecsEnabled
        ? sample.rawTime
        : Math.max(0, Math.min(1, (now - sim.startedAt) / sim.duration));
      const delta = sim.to - sim.from;
      const removing = delta > 0;
      const rawEased = cubicBezierEase(rawTime);

      if (sim.kind === "card") {
        // 位移 1.5s 完成；透明度从第 0.7s 起与位移尾段重叠。
        const moveT = Math.min(1, rawTime / (CARD_MOVE_MS / CARD_SIM_MS));
        const fadeT = Math.min(
          1,
          Math.max(0, (rawTime - CARD_FADE_START) / (1 - CARD_FADE_START)),
        );
        const moveEased = this.ecsEnabled
          ? sample.moveEased
          : sim.from + delta * cubicBezierEase(moveT);
        const fadeEased = this.ecsEnabled
          ? sample.fadeEased
          : cubicBezierEase(fadeT);
        sim.progress = moveEased;
        sim.object.position.z = sim.faceSign * sim.progress * CARD_EXTRACT_M;
        // 插入和拔出都用 out 曲线：先快后慢；插入淡入、拔出淡出。
        const fade = removing ? 1 - fadeEased : fadeEased;
        sim.fadeOpacity = fade;
        setFadeOpacity(sim.fadeMaterials, fade);
        const gone = removing && fade <= 0.02;
        sim.object.visible = !gone;
        // 完全消失后才露出透明拾取立方体，空槽仍然没有占位盒。
        if (sim.placeholder) sim.placeholder.visible = gone;
      } else if (sim.kind === "lan") {
        sim.progress = this.ecsEnabled ? sample.progress : sim.from + delta * rawEased;
        const baseZ = (sim.object.userData.lanBaseZ as number | undefined) ?? 0;
        sim.object.position.z =
          baseZ + sim.faceSign * sim.progress * LAN_CABLE_EXTRACT_M;
        // 网线头仍按整段 rawTime 渐隐，不用板卡的 0.35 延迟起点。
        const opacity = removing ? 1 - rawEased : rawEased;
        sim.fadeOpacity = opacity;
        setFadeOpacity(sim.fadeMaterials, opacity);
        sim.object.visible = opacity > 0.02;
      } else {
        sim.progress = this.ecsEnabled ? sample.progress : sim.from + delta * rawEased;
        sim.object.rotation.x =
          BREAKER_OFF_ANGLE +
          sim.progress * (BREAKER_ON_ANGLE - BREAKER_OFF_ANGLE);
      }

      const done = this.ecsEnabled ? sample.done : rawTime >= 1;
      if (done) {
        sim.progress = sim.to;
        sim.startedAt = 0;
        this.ecs.finishMotion(eid);
      }
    };

    for (const runtime of this.racks) {
      for (const [deviceId, sim] of runtime.simObjects) {
        advanceOne(
          runtime,
          `${runtime.id}:${deviceId}`,
          sim,
          sim.kind === "card" ? EntityKind.Card : EntityKind.Breaker,
        );
      }
      for (const [key, sim] of runtime.lanSimObjects) {
        advanceOne(runtime, `${runtime.id}:lan:${key}`, sim, EntityKind.Lan);
      }
      if (cardChanged || lanChanged || breakerChanged) {
        if (cardChanged) {
          this.updateLabelAtlasInstances(runtime);
          this.updatePooledLights(runtime);
          this.updateSocketPoolInstances(runtime);
          this.updatePlaceholderPoolInstances(runtime);
          // 第 58 轮：主体实例的逐实例 alpha / 拔出后零缩放也要跟着板卡动画走。
          this.updateShellInstances(runtime);
        }
        // 板卡插拔、空开拨杆都会改变共享实例的父组矩阵。
        if (cardChanged || breakerChanged) {
          this.updateSharedDetailInstances(runtime);
        }
        this.updateLanPoolInstances(runtime);
      }
    }
    return animating;
  }

  /**
   * 板卡插拔时，图集实例网格不跟着 cardGroup 走，需要按父组局部变换重算实例矩阵；
   * alpha 同步成该卡当前淡入 / 淡出进度，避免拔出的卡还留着文字。
   */
  private updateLabelAtlasInstances(runtime: RackRuntime): void {
    const atlas = runtime.labelAtlas;
    if (!atlas) return;
    const matrix = new THREE.Matrix4();
    for (const instance of atlas.instances) {
      instance.parent.updateMatrix();
      matrix.copy(instance.parent.matrix);
      let parent = instance.parent.parent;
      while (parent && parent !== runtime.lodContent) {
        parent.updateMatrix();
        matrix.premultiply(parent.matrix);
        parent = parent.parent;
      }
      matrix.multiply(instance.localMatrix);
      atlas.mesh.setMatrixAt(instance.index, matrix);

      let alpha = 1;
      const sim = runtime.simObjects.get(instance.deviceId);
      if (sim?.kind === "card") {
        // 文字只跟板卡自身拔插 fade 走；材质 opacity 还包含整柜降透明 / xray，
        // 读它会让未选中机柜的文字在动画期间被二次压暗。
        alpha = sim.object.visible ? (sim.fadeOpacity ?? 1) : 0;
      }
      if (atlas.alphaAttribute.getX(instance.index) !== alpha) {
        atlas.alphaAttribute.setX(instance.index, alpha);
      }
    }
    atlas.mesh.instanceMatrix.needsUpdate = true;
    atlas.alphaAttribute.needsUpdate = true;
  }

  /**
   * 共享 detail 实例批不跟随 cardGroup：板卡插拔时按父组实时世界矩阵重算实例矩阵。
   * 已完全拔出的卡把实例缩放为 0（共享材质不能逐实例改 opacity），
   * 与旧路径 cardGroup.visible=false 的观感一致。
   */
  private updateSharedDetailInstances(
    runtime: RackRuntime,
    onlyDeviceIds?: Set<string>,
  ): void {
    if (runtime.sharedDetailBatches.length === 0) return;
    runtime.lodContent.updateWorldMatrix(true, false);
    const inverseContent = runtime.lodContent.matrixWorld.clone().invert();
    const matrix = new THREE.Matrix4();
    const hiddenScale = new THREE.Vector3(0, 0, 0);
    for (const batch of runtime.sharedDetailBatches) {
      if (batch.instances.length === 0) continue;
      const alphas = batch.alphaAttribute?.array as Float32Array | undefined;
      let minIndex = Number.POSITIVE_INFINITY;
      let maxIndex = -1;
      let written = 0;
      for (const instance of batch.instances) {
        // 第 38 轮：可以只重算受影响的设备。增量路径每次只动几个设备，
        // 旧实现却把整批几百个实例矩阵重算一遍再整块上传。
        if (onlyDeviceIds && !onlyDeviceIds.has(instance.deviceId)) continue;
        instance.parent.updateWorldMatrix(true, false);
        matrix
          .copy(inverseContent)
          .multiply(instance.parent.matrixWorld)
          .multiply(instance.localMatrix)
          .multiply(instance.centreOffset);
        const sim = runtime.simObjects.get(instance.deviceId);
        const alpha = sim?.kind === "card" ? (sim.fadeOpacity ?? 1) : 1;
        if (alphas) alphas[instance.index] = alpha;
        if (sim?.kind === "card" && !sim.object.visible) {
          matrix.scale(hiddenScale);
        }
        // 第 45 轮兜底：实例矩阵若被算到机柜之外（负数 Y 或超过柜高），
        // 说明这次乘法用了错的父矩阵 —— 直接隐藏，别让它画到柜底/柜外
        // （用户看到的就是"柜底多出一根 12U 长条 + 选中高光错位"）。
        const wy = matrix.elements[13];
        const outOfRack =
          !Number.isFinite(wy) ||
          wy < -0.05 ||
          wy > runtime.rackHeightM + 0.05;
        if (outOfRack) {
          // 第 59 轮：这个守卫之前是死代码（`rackHeightM` 字段不存在 → 恒 false）。
          // 字段补上之后它真的生效了，所以必须能观测：一旦误伤正常实例，
          // `detailOutOfRackCount` 会立刻涨，探针直接读得到。
          this.detailOutOfRackCount += 1;
          matrix.copy(HIDDEN_INSTANCE_MATRIX);
        }
        batch.mesh.setMatrixAt(instance.index, matrix);
        written += 1;
        if (instance.index < minIndex) minIndex = instance.index;
        if (instance.index > maxIndex) maxIndex = instance.index;
      }
      if (written === 0) continue;
      // 只有确实少改了几个槽位时才做局部上传；改动过半就整块传，
      // 免得几十个分散区间的 draw-call 提交比一次 bufferSubData 还贵。
      const partial = written < batch.instances.length;
      if (partial) {
        batch.mesh.instanceMatrix.clearUpdateRanges();
        batch.mesh.instanceMatrix.addUpdateRange(
          minIndex * 16,
          (maxIndex - minIndex + 1) * 16,
        );
        if (batch.alphaAttribute) {
          batch.alphaAttribute.clearUpdateRanges();
          batch.alphaAttribute.addUpdateRange(
            minIndex,
            maxIndex - minIndex + 1,
          );
        }
      }
      batch.mesh.instanceMatrix.needsUpdate = true;
      if (batch.alphaAttribute) batch.alphaAttribute.needsUpdate = true;
    }
  }

  /** 灯池同样不跟随 cardGroup：插拔时按父组实时矩阵重算，拔出后零缩放收起。 */
  private updatePooledLights(runtime: RackRuntime): void {
    let dirty = false;
    runtime.lodContent.updateWorldMatrix(true, false);
    const inverseContent = runtime.lodContent.matrixWorld.clone().invert();
    const matrix = new THREE.Matrix4();
    const hiddenScale = new THREE.Vector3(0, 0, 0);
    const meshes = new Set<THREE.InstancedMesh>();
    const alphaAttributes = new Set<THREE.InstancedBufferAttribute>();
    for (const light of runtime.boardLights.values()) {
      if (light.kind !== "instance" || !light.localMatrix) continue;
      // 兜底：灯的父组引用可能在板卡换槽 / 跨坞移动后失效（滞留旧父组）。
      // 用 2D 设备当前的真实父组重绑，等价于修空开时对 railGroup 的重新取用。
      const authoritative = light.deviceId
        ? this.deviceModelGroups.get(light.deviceId)
        : undefined;
      const parent = authoritative ?? light.parent;
      if (!parent) continue;
      light.parent = parent;
      meshes.add(light.mesh);
      parent.updateWorldMatrix(true, false);
      matrix
        .copy(inverseContent)
        .multiply(parent.matrixWorld)
        .multiply(light.localMatrix);
      const sim = light.deviceId
        ? runtime.simObjects.get(light.deviceId)
        : undefined;
      if (sim?.kind === "card" && !sim.object.visible) matrix.scale(hiddenScale);
      light.mesh.setMatrixAt(light.index, matrix);
      // 第 61 轮：指示灯必须跟着整卡渐隐。旧实现只做矩阵（拔出后零缩放），
      // 中途灯一直是实心 —— 用户看到「卡淡没了，指示灯还亮在原地」。
      const alphaAttribute = light.mesh.geometry.getAttribute(
        "lampAlpha",
      ) as THREE.InstancedBufferAttribute | null;
      if (alphaAttribute) {
        const fade =
          sim?.kind === "card"
            ? sim.object.visible
              ? (sim.fadeOpacity ?? 1)
              : 0
            : 1;
        (alphaAttribute.array as Float32Array)[light.index] = fade;
        alphaAttributes.add(alphaAttribute);
      }
      dirty = true;
    }
    if (dirty) for (const mesh of meshes) mesh.instanceMatrix.needsUpdate = true;
    for (const attribute of alphaAttributes) attribute.needsUpdate = true;
  }

  /**
   * 网线头共享池：按每个口的插拔进度叠加 z 位移与逐口 alpha；
   * 整卡拔出时该卡所有网口一并收起。
   */
  private updateLanPoolInstances(runtime: RackRuntime): void {
    if (runtime.lanPoolInstances.size === 0) return;
    runtime.lodContent.updateWorldMatrix(true, false);
    const inverseContent = runtime.lodContent.matrixWorld.clone().invert();
    const matrix = new THREE.Matrix4();
    const move = new THREE.Matrix4();
    const hiddenScale = new THREE.Vector3(0, 0, 0);
    const meshes = new Set<THREE.InstancedMesh>();
    const alphaAttributes = new Set<THREE.InstancedBufferAttribute>();
    for (const [key, instances] of runtime.lanPoolInstances) {
      const sim = runtime.lanSimObjects.get(key);
      if (!sim) continue;
      const separator = key.indexOf(":");
      const deviceId = separator > 0 ? key.slice(0, separator) : "";
      const cardSim = runtime.simObjects.get(deviceId);
      const cardGone = cardSim?.kind === "card" && !cardSim.object.visible;
      // 第 61 轮：网线头必须跟着**整卡**的渐隐一起淡出。旧代码只看网线自己的
      // 插拔进度（`1 - sim.progress`），整卡拔出时网线头一直保持不透明，
      // 要等卡完全消失才一起零缩放 —— 中途看起来就是「网线头悬在半空」。
      const cardFade =
        cardSim?.kind === "card"
          ? cardSim.object.visible
            ? (cardSim.fadeOpacity ?? 1)
            : 0
          : 1;
      const alpha = cardGone
        ? 0
        : Math.min(Math.max(0, 1 - sim.progress), cardFade);
      const baseZ = (sim.object.userData.lanBaseZ as number | undefined) ?? 0;
      move.makeTranslation(0, 0, sim.object.position.z - baseZ);
      for (const instance of instances) {
        instance.parent.updateWorldMatrix(true, false);
        matrix
          .copy(inverseContent)
          .multiply(instance.parent.matrixWorld)
          .multiply(instance.localMatrix)
          .multiply(move);
        if (alpha <= 0.02) matrix.scale(hiddenScale);
        instance.mesh.setMatrixAt(instance.index, matrix);
        if (instance.alphaAttribute.getX(instance.index) !== alpha) {
          instance.alphaAttribute.setX(instance.index, alpha);
        }
        meshes.add(instance.mesh);
        alphaAttributes.add(instance.alphaAttribute);
      }
    }
    for (const mesh of meshes) mesh.instanceMatrix.needsUpdate = true;
    for (const attribute of alphaAttributes) attribute.needsUpdate = true;
  }

  /** 插座池跟随 cardGroup 插拔；整卡拔出时零缩放收起。 */
  private updateSocketPoolInstances(runtime: RackRuntime): void {
    if (runtime.socketPoolInstances.length === 0) return;
    runtime.lodContent.updateWorldMatrix(true, false);
    const inverseContent = runtime.lodContent.matrixWorld.clone().invert();
    const matrix = new THREE.Matrix4();
    const hiddenScale = new THREE.Vector3(0, 0, 0);
    const meshes = new Set<THREE.InstancedMesh>();
    const alphaAttributes = new Set<THREE.InstancedBufferAttribute>();
    for (const instance of runtime.socketPoolInstances) {
      instance.parent.updateWorldMatrix(true, false);
      matrix
        .copy(inverseContent)
        .multiply(instance.parent.matrixWorld)
        .multiply(instance.localMatrix);
      const sim = runtime.simObjects.get(instance.deviceId);
      if (sim?.kind === "card" && !sim.object.visible) matrix.scale(hiddenScale);
      instance.mesh.setMatrixAt(instance.index, matrix);
      // 第 61 轮：插座跟着整卡渐隐（旧实现只在卡完全消失后零缩放）。
      const alphaAttribute = instance.mesh.geometry.getAttribute(
        "socketAlpha",
      ) as THREE.InstancedBufferAttribute | null;
      if (alphaAttribute) {
        const fade =
          sim?.kind === "card"
            ? sim.object.visible
              ? (sim.fadeOpacity ?? 1)
              : 0
            : 1;
        (alphaAttribute.array as Float32Array)[instance.index] = fade;
        alphaAttributes.add(alphaAttribute);
      }
      meshes.add(instance.mesh);
    }
    for (const mesh of meshes) mesh.instanceMatrix.needsUpdate = true;
    for (const attribute of alphaAttributes) attribute.needsUpdate = true;
  }

  /** 拾取盒共享池：状态机仍切 source.visible，这里按可见性收起 / 放回实例。 */
  private updatePlaceholderPoolInstances(runtime: RackRuntime): void {
    const pool = runtime.placeholderPool;
    if (!pool || pool.instances.length === 0) return;
    const matrix = new THREE.Matrix4();
    const hidden = new THREE.Vector3(0, 0, 0);
    const visibleByBatch = new Map<THREE.InstancedMesh, boolean>();
    for (const instance of pool.instances) {
      const visible = instance.source.visible;
      matrix.copy(instance.matrix);
      if (!visible) matrix.scale(hidden);
      instance.batch.setMatrixAt(instance.index, matrix);
      visibleByBatch.set(
        instance.batch,
        visible || (visibleByBatch.get(instance.batch) ?? false),
      );
    }
    // 全部隐藏的桶直接跳过：共享池不能像旧单件那样被 renderer 剔除，
    // 不显式关掉 visible 会白送一次 draw call。
    for (const [mesh, visible] of visibleByBatch) {
      mesh.visible = visible;
      mesh.instanceMatrix.needsUpdate = true;
    }
  }

  private animate = (): void => {
    if (this.disposed) return;
    this.frameHandle = requestAnimationFrame(this.animate);
    const now = performance.now();
    // 第 40 轮看门狗：预热卡住时强制解锁，保证「数据对但画面死」不再出现。
    if (this.renderPaused) {
      if (
        this.renderPausedSince > 0 &&
        now - this.renderPausedSince > RENDER_PAUSE_WATCHDOG_MS
      ) {
        this.freezeRecoveries += 1;
        this.lastFreezeAt = Date.now();
        this.renderPaused = false;
        this.renderPausedSince = 0;
        this.warmPending = false;
        this.warmQueued = false;
        this.markDirty();
      }
    } else if (this.renderPausedSince !== 0) {
      this.renderPausedSince = 0;
    }
    if (this.perfWindowStart === 0) this.perfWindowStart = now;
    this.perfFrames += 1;
    const elapsed = now - this.perfWindowStart;
    if (elapsed >= 1000) {
      this.perfFps = (this.perfFrames * 1000) / elapsed;
      this.perfRedrawFps = (this.perfRenders * 1000) / elapsed;
      this.perfAvgRenderMs =
        this.perfRenders > 0 ? this.perfRenderMsSum / this.perfRenders : 0;
      this.perfWindowStart = now;
      this.perfFrames = 0;
      this.perfRenders = 0;
      this.perfRenderMsSum = 0;
      this.perfMaxRenderMs = 0;
    }
    // 补间 / 插拔 / 开门只要有一处在动，就标记需要渲染，并进入交互质量档。
    let animatingNow = this.stepTween();
    if (this.stepSimAnimations()) animatingNow = true;
    // 门与相机共用 FRAMING_TWEEN_MS + easeOutCubic：正交下聚焦与开门同步结束。
    for (const runtime of this.racks) {
      for (const door of runtime.doors) {
        if (door.startedAt <= 0 || door.current === door.target) continue;
        const raw = clamp((now - door.startedAt) / door.duration, 0, 1);
        door.current = door.from + (door.target - door.from) * easeOutCubic(raw);
        if (raw >= 1) {
          door.current = door.target;
          door.startedAt = 0;
        }
        door.pivot.rotation.y = door.current;
        animatingNow = true;
      }
    }
    // markInteractive() 在未开启 GTAO 自适应档时直接返回，本身不会置 renderDirty。
    // 动画每帧都改了实例缓冲/材质/门角度，必须显式标脏，否则只有灯闪烁等
    // 噪声事件顺带出帧，实际渲染频率会掉到 4–5fps。
    if (animatingNow) {
      this.markDirty();
      this.markInteractive();
    }

    // HD 板卡灯闪烁：绿闪=重连中(1Hz)、红闪=故障(2Hz)。
    // 只在明暗相位翻转时改材质并请求一帧，避免为了让灯闪而常驻 60fps。
    // THREE.Clock.elapsedTime 只有调用 getElapsedTime()/getDelta() 才推进；
    // 直接读字段会永远停在 0，灯闪烁因此不再触发。这里统一推进一次。
    const t = this.clock.getElapsedTime();
    if (this.blinkEnabled) for (const runtime of this.racks) {
      for (const light of runtime.boardLights.values()) {
        const hz = light.blinkHz;
        if (!hz || hz <= 0) continue;
        const on = Math.sin(t * Math.PI * 2 * hz) > 0;
        if (light.blinkOn === on) continue;
        light.blinkOn = on;
        const level = light.baseIntensity * (on ? 1 : 0.15);
        if (light.kind === "instance") {
          light.currentColour.copy(light.baseColour).multiplyScalar(level);
          light.mesh.setColorAt(light.index, light.currentColour);
          if (light.mesh.instanceColor) light.mesh.instanceColor.needsUpdate = true;
        } else {
          light.material.emissiveIntensity = level;
        }
        this.markDirty();
      }
    }

    // 轨道阻尼会在 change 事件里标脏；这里仍每帧 update 保持手感。
    this.controls.update();
    // 交互停止后恢复第 24 轮的高质量 GTAO；质量切换会自行 markDirty。
    if (
      this.gtaoQuality === "interactive" &&
      now >= this.interactiveUntil
    ) {
      this.applyGtaoQuality("high");
    }
    if (!this.renderDirty) return;
    this.renderDirty = false;
    this.updateLabelPixels();
    this.renderFrame();
    // 通知外部刷新二维弹窗位置（相机/选中态刚变化时才需要）
    this.onFrame?.();
  };

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.frameHandle !== null) cancelAnimationFrame(this.frameHandle);
    this.resizeObserver?.disconnect();
    this.controls.removeEventListener("change", this.handleControlsChange);
    this.canvas.removeEventListener("pointerdown", this.handlePointerDown);
    this.canvas.removeEventListener("pointermove", this.handlePointerMove);
    this.canvas.removeEventListener("pointerup", this.handlePointerUp);
    this.canvas.removeEventListener("pointercancel", this.handlePointerUp);
    this.canvas.removeEventListener("dblclick", this.handleDoubleClick);
    this.controls.dispose();
    this.clearProps();
    for (const cached of this.sceneCache.values()) {
      this.disposeRuntimes(cached.racks, [], [], false);
    }
    this.sceneCache.clear();
    this.clearRacks(true);
    // 第 67 轮：预编译用的临时 runtime 只在 viewer 生命周期结束时回收
    // （运行期必须留着，否则管线缓存的 usedTimes 归零会被销毁）。
    if (this.prewarmRuntime) {
      this.disposeRuntimes(
        [this.prewarmRuntime],
        this.prewarmRack?.devices.map((device) => device.id) ?? [],
        [this.prewarmRuntime.id],
        true,
      );
      this.prewarmRuntime = null;
    }
    // viewer 销毁时旧资源已不可能再被节点缓存引用，强制回收队列。
    this.flushGpuReleases(true);
    // viewer 生命周期结束才真正释放投影实体表；普通布局变化不再重置 eid。
    this.ecs.reset();
    this.groundHint.geometry.dispose();
    (this.groundHint.material as THREE.Material).dispose();
    // 释放 WebGPU 节点后处理管线
    this.gtaoNode?.dispose();
    this.outlineNode?.dispose();
    this.postProcessing?.dispose();
    for (const material of sharedBatchMaterialCache.values()) material.dispose();
    sharedBatchMaterialCache.clear();
    for (const material of sharedLanPoolMaterialCache.values()) material.dispose();
    sharedLanPoolMaterialCache.clear();
    for (const material of sharedSocketPoolMaterialCache.values()) material.dispose();
    sharedSocketPoolMaterialCache.clear();
    sharedLampInstancedMaterial.dispose();
    this.renderer.dispose();
  }
}
