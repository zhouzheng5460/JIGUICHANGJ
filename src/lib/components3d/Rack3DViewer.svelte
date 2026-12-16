<!--
  Rack3DViewer Component  ——  Rack3D 扩展（非 Rackula 上游代码）

  2D 画布右侧的实时 3D 机柜视图。系统始终满足的约束（EARS 风格）：
  - When 布局发生变更, the viewer shall 在下一帧重建 3D 场景，无需用户手动刷新。
  - When 遥测数据到达, the viewer shall 更新对应设备的指示灯与机身染色，
    不重建整个场景。
  - If 某设备的数据链路中断, then the viewer shall 将其指示灯置为「离线/异常」色，
    而不是保留旧值造成误读。
  - While 面板处于收起状态, the viewer shall 停止渲染循环以释放 GPU 占用。
  - When 用户在 2D 画布选中机柜或设备, the viewer shall 自动将相机聚焦到该对象
    （可由「自动聚焦」开关关闭）。
  - Where 用户点击 3D 场景中的设备, the viewer shall 在该设备的屏幕投影位置
    弹出二维数据卡片，并随相机移动实时跟随。
  - Where 用户需要穿透查看柜内设备, the viewer shall 提供「实体 / 线框 / 透视」
    三种渲染模式。
  - Where 用户切换投影方式或视角预设, the viewer shall 保持当前取景范围不跳变。
  - Where 用户开启摆放模式, the viewer shall 允许在地平面上增删场景元素，
    但**不得**改变机柜与其内部设备的位置。
-->
<script lang="ts">
  import { untrack } from "svelte";
  import { getLayoutStore } from "$lib/stores/layout.svelte";
  import { getSelectionStore } from "$lib/stores/selection.svelte";
  import { getToastStore } from "$lib/stores/toast.svelte";
  import { getTelemetryStore } from "$lib/telemetry/store.svelte";
  import {
    ADAPTER_LABELS,
    ALL_METRICS,
    LINK_STATE_LABELS,
    METRIC_LABELS,
    METRIC_UNITS,
    NUMERIC_METRICS,
    QUALITY_LABELS,
    type MetricKey,
  } from "$lib/telemetry/types";
  import {
    PROP_KIND_LABELS,
    PROP_PALETTE,
    RackSceneController,
    SCENE_THEME_LABELS,
    STATUS_COLOURS,
    VIEW_PRESET_LABELS,
    type CameraMode,
    type DeviceStatus,
    type PropKind,
    type RackSceneDevice,
    type RackSceneRack,
    type RenderMode,
    type SceneTheme,
    type SceneDeviceSimState,
    type ViewPreset,
  } from "$lib/three/rack-scene";
  import { get3DViewStore } from "$lib/three/view.svelte";
  import { organizeRackRow } from "$lib/utils/rack-row";
  import {
    isRailFrameType,
    layoutRailItems,
    makeRailSpec,
    railDeviceSpec,
    railXStartOf,
  } from "$lib/utils/hd-rail";
  import { railLengthMm } from "$lib/utils/collision";
  import { getStarterLibrary } from "$lib/data/starterLibrary";
  import {
    lanActionLabel,
    lanIsPlugged,
    lanPortsOf,
    simActionLabel,
    simCapabilityOf,
    simStateLabel,
    simStateOf,
  } from "$lib/utils/hd-sim-state";
  import {
    toggleDeviceLanStateAt,
    toggleDeviceSimStateAt,
  } from "$lib/actions/selection-actions";
  import {
    demoLightStates,
    findBoardCardType,
    type LightState,
  } from "$lib/telemetry/hd-lights";
  import type { DeviceType, PlacedDevice, Rack } from "$lib/types";

  interface Props {
    open: boolean;
    onclose?: () => void;
  }

  let { open, onclose }: Props = $props();

  const layoutStore = getLayoutStore();
  const selection = getSelectionStore();
  const telemetry = getTelemetryStore();
  const toastStore = getToastStore();
  const view3D = get3DViewStore();

  /**
   * 机柜弹窗的近景隐藏阈值（按机柜屏幕占比，不用绝对距离）：
   * 用户给的 3.75m 约对应占比 0.71，4.65m 约对应 0.57。
   * 0.68/0.58 留回滞区间，避免临界距离反复显隐；低 FOV 正交模拟与 xray
   * 都走同一占比口径，因此切换模式后依然准确。
   */
  const RACK_POPUP_HIDE_FRACTION = 0.68;
  const RACK_POPUP_SHOW_FRACTION = 0.58;

  let canvasEl = $state<HTMLCanvasElement | null>(null);
  let controller: RackSceneController | null = null;
  /** 控制器就绪计数器：让依赖"场景已创建"的 $effect 能正确重跑 */
  let sceneToken = $state(0);
  let sceneError = $state<string | null>(null);
  let deviceCount = $state(0);
  /**
   * 加载进度（第 33 轮）：管线预热阶段与百分比。
   * null = 已完成或尚未开始，此时不遮挡画面。
   * 覆盖层在完成前挡住 3D 视窗，避免用户看到"半成品画面突然变样"。
   */
  let loadProgress = $state<{
    phase: string;
    percent: number;
    done: boolean;
  } | null>(null);
  /**
   * 2D 拖动会连续改写设备位置；整柜重建一次要百毫秒级，逐帧重建会把主线程拖死。
   * 这里做尾部合批：连续变化只在最后一次落位后重建一次。
   */
  let rebuildTimer: number | undefined;
  const REBUILD_DEBOUNCE_MS = 90;
  function scheduleRebuild(): void {
    // 3D 面板关闭时 controller 为空；重开时 canvas effect 会同步 rebuild，
    // 这里不排队，避免过期定时器在 renderer.init() 期间二次重建。
    if (!controller) return;
    if (rebuildTimer !== undefined) window.clearTimeout(rebuildTimer);
    rebuildTimer = window.setTimeout(() => {
      rebuildTimer = undefined;
      rebuild();
      applyStatuses();
    }, REBUILD_DEBOUNCE_MS);
  }

  /** 右下角相机/性能 HUD：低频轮询只读 getter，不参与 3D 渲染循环 */
  type CameraHud = ReturnType<RackSceneController["cameraStatus"]>;
  let cameraHud = $state<CameraHud | null>(null);
  $effect(() => {
    void sceneToken;
    const refresh = () => {
      cameraHud = controller?.cameraStatus() ?? null;
    };
    refresh();
    const timer = window.setInterval(refresh, 200);
    return () => window.clearInterval(timer);
  });

  /** 当前选中的设备（3D 内二维弹窗的主角） */
  let picked = $state<{ rackId: string; deviceId: string } | null>(null);
  /** 弹窗在画布内的像素坐标；placement 由避让选中对象的四个候选方位择优。 */
  type PopupAnchor = {
    x: number;
    y: number;
    flip: boolean;
    placement: "above" | "below" | "left" | "right";
    occluded: boolean;
  };
  let anchor = $state<PopupAnchor | null>(null);
  /**
   * 弹窗尺寸缓存：锚点计算读 DOM 实测尺寸，而弹窗可见性又由锚点的 occluded 决定。
   * 隐藏后 DOM 卸载会把尺寸退回估算值，进而判定「不再遮挡」并重新显示，形成闪烁。
   * 这里只在 DOM 存在时更新缓存，隐藏期间沿用最后一次实测尺寸。
   */
  const popupSize = { width: 248, height: 250 };
  const rackPopupSize = { width: 320, height: 260 };

  /** 当前选中的机柜（机柜整体也是可交互对象） */
  let pickedRack = $state<string | null>(null);
  /**
   * 第 74 轮：3D **单击空白**（地面 / 背景）现在在引擎 `pick()` 里就提前返回，
   * 根本不会回调到这里 —— 单击空白不触发任何事件（不清 2D 选中、不关门、不复位）。
   * 这个标记只服务「点到 xray 机柜外壳」这条仍然会走 `onSelectRack(null)` 的路径：
   * 它同步清选中但不关门 / 不复位相机（复位是**双击**的语义），由下方「无选中」
   * 同步 effect 消费一次后清零。
   */
  let blankClickSuppressReset = false;
  /** 机柜弹窗的屏幕坐标 */
  let rackAnchor = $state<PopupAnchor | null>(null);
  /** 近景时只隐藏机柜弹窗 DOM；选中态 / 轮廓 / 相机聚焦全部保留 */
  let rackPopupNear = $state(false);

  /** 当前选中的场景元素 */
  let selectedPropId = $state<string | null>(null);
  /** 场景元素浮动条的屏幕坐标 */
  let propAnchor = $state<PopupAnchor | null>(null);
  /** 是否正在拖动场景元素（拖动时浮动条不拦截指针，保证能正常松手落位） */
  let propDragging = $state(false);

  /**
   * 弹窗 DOM 引用（非响应式即可）：渲染循环里直接读 `offsetWidth/offsetHeight`。
   * 卡片实际高度由指标行数决定，用常量估算会把卡片顶出视口压到标题栏 / 底部按钮上。
   */
  let devicePopupEl = $state<HTMLDivElement | null>(null);
  let rackPopupEl = $state<HTMLDivElement | null>(null);

  const STATUS_LEGEND: { status: DeviceStatus; label: string }[] = [
    { status: "online", label: "正常" },
    { status: "warn", label: "告警" },
    { status: "crit", label: "严重" },
    { status: "offline", label: "离线" },
    { status: "unknown", label: "未接入" },
  ];

  const STATUS_LABEL: Record<DeviceStatus, string> = {
    online: "正常",
    warn: "告警",
    crit: "严重",
    offline: "离线",
    unknown: "未接入",
  };

  /** 机柜形态中文读法 */
  const FORM_FACTOR_TEXT: Record<string, string> = {
    "4-post-cabinet": "四柱机柜",
    "4-post": "四柱机柜",
    cabinet: "机柜",
    "open-frame": "开放式机架",
    "2-post-rack": "双柱机架",
    "wall-mount": "壁挂机柜",
    hd: "HD 机柜",
  };

  const RENDER_MODES: { mode: RenderMode; label: string; hint: string }[] = [
    { mode: "solid", label: "实体", hint: "默认实体渲染" },
    { mode: "wireframe", label: "线框", hint: "蓝色线框 + 实体材质" },
    { mode: "xray", label: "透视", hint: "蓝色线框 + 半透明机柜" },
  ];

  const CAMERA_MODES: { mode: CameraMode; label: string; hint: string }[] = [
    { mode: "ortho", label: "正交", hint: "正交投影：无透视收缩，适合读尺寸" },
    { mode: "perspective", label: "透视", hint: "透视投影：近大远小，更接近肉眼" },
  ];

  const VIEW_PRESETS: ViewPreset[] = ["iso", "front", "side", "top"];

  /** 三维场景主题（黑 / 白）：仅改配色与打光，不动几何 */
  const SCENE_THEMES: SceneTheme[] = ["dark", "light"];

  const PROP_KINDS: PropKind[] = ["cube", "sphere", "table", "chair"];

  /** 采集平台 status 字段的中文读法 */
  const STATUS_TEXT: Record<string, string> = {
    online: "在线",
    offline: "离线",
    up: "正常",
    down: "故障",
    ok: "正常",
    warn: "告警",
    warning: "告警",
    error: "异常",
    fault: "故障",
    running: "运行中",
    stopped: "已停止",
  };

  const FACE_TEXT: Record<string, string> = {
    front: "正面",
    rear: "背面",
    both: "前后贯通",
  };

  /** 进度条基准上限：优先用绑定阈值 crit，否则用经验满量程 */
  const METRIC_FULL_SCALE: Record<MetricKey, number> = {
    power_w: 3000,
    current_a: 16,
    voltage_v: 250,
    temp_c: 60,
    humidity: 100,
    rpm: 6000,
    status: 0,
    on_off: 0,
  };

  // ---------------------------------------------------------------- 映射
  function toSceneDevices(
    rack: Rack,
    types: DeviceType[] = layoutStore.device_types,
  ): RackSceneDevice[] {
    // Resolve each HD board card's carrier so its 3D position follows the
    // cage's absolute U plus the slot row, not the child's 0-indexed position.
    const cards = new Map<
      string,
      { col: number; count: number; absoluteU: number; containerId: string; heightU: number }
    >();
    for (const placed of rack.devices) {
      if (!placed.device_type.startsWith("hd-card-") || !placed.container_id) continue;
      const carrier = rack.devices.find((d) => d.id === placed.container_id);
      if (!carrier) continue;
      const carrierType = types.find(
        (d) => d.slug === carrier.device_type,
      );
      const slot = carrierType?.slots?.find((s) => s.id === placed.slot_id);
      const col = slot?.position?.col ?? 0;
      const count = carrierType?.slots?.filter((s) => s.mountKind === "bay").length ?? 1;
      cards.set(placed.id, {
        col,
        count,
        // Cards occupy a full-height column of the cage, so their U base is
        // the carrier's own base regardless of column.
        absoluteU: carrier.position / 6,
        containerId: carrier.id,
        // 板卡在 3D 里占满父坞的整列高度（面板满高），不是它自己的 2U
        heightU: carrierType?.u_height ?? 2,
      });
    }

    // HD 导轨：与 2D 用同一套排布引擎（utils/hd-rail.ts）推导每个器件在轨道上的
    // 毫米坐标，3D 只读结果 —— 2D 是权威源，两边永远对得上。
    const rails = new Map<
      string,
      {
        xStartMM: number;
        wMM: number;
        hMM: number;
        dMM: number;
        heat: "normal" | "hot";
        position: number;
        heightU: number;
        containerId: string;
      }
    >();
    for (const frame of rack.devices) {
      const frameType = types.find(
        (d) => d.slug === frame.device_type,
      );
      if (!isRailFrameType(frameType)) continue;
      const items = rack.devices
        .filter((child) => child.container_id === frame.id)
        .map((child) => {
          const spec = railDeviceSpec(
            types.find((d) => d.slug === child.device_type),
          );
          return spec
            ? { id: child.id, spec, xStartMM: railXStartOf(child) }
            : null;
        })
        .filter(
          (
            item,
          ): item is {
            id: string;
            spec: NonNullable<typeof item>["spec"];
            xStartMM: number | undefined;
          } => !!item,
        );
      if (items.length === 0) continue;
      const layout = layoutRailItems(items, makeRailSpec(railLengthMm(rack)));
      for (const item of layout.items) {
        rails.set(item.id, {
          xStartMM: item.xStartMM,
          wMM: item.spec.wMM,
          hMM: item.spec.hMM,
          dMM: item.spec.dMM,
          heat: item.spec.heat,
          // 器件跟着导轨架的绝对位置走（容器子设备自己的 position 是 0 起算的）
          position: frame.position,
          heightU: frameType?.u_height ?? 6,
          containerId: frame.id,
        });
      }
    }

    return rack.devices
      // HD board cards are rendered as individual 3D devices (each carries its
      // own light array); rail devices likewise (they sit at real mm offsets on
      // the DIN rail). Other container children are drawn inside their parent.
      .filter(
        (placed) =>
          !placed.container_id ||
          placed.device_type.startsWith("hd-card-") ||
          rails.has(placed.id),
      )
      .map((placed) => {
        const deviceType = types.find(
          (d) => d.slug === placed.device_type,
        );
        const card = cards.get(placed.id);
        const rail = rails.get(placed.id);
        // 板卡坞自身也要知道列数（6U 坞 = 6 列，12U 坞 = 12 列），
        // 否则 3D 会按默认 12 列画导轨/连接器，与实际卡槽对不上。
        const bayColCount = deviceType?.slots?.filter(
          (s) => s.mountKind === "bay",
        ).length;
        return {
          id: placed.id,
          label:
            placed.name ??
            placed.label ??
            deviceType?.model ??
            deviceType?.name ??
            placed.device_type,
          uHeight: card ? card.heightU : rail ? rail.heightU : (deviceType?.u_height ?? 1),
          slotWidth: deviceType?.slot_width ?? 2,
          // Board cards use carrier-resolved absolute U; a bare position 0
          // would place them below the rack floor (yBottom = -1U).
          // ⚠️ 不要额外 +6：yBottom = (position/6 - 1)·unitM 已经减过 1U，
          // 再加 6 会让整块板卡比板卡坞高 1U（顶部戳出坞外、底部留一条空）。
          position: card ? card.absoluteU * 6 : rail ? rail.position : placed.position,
          face: placed.face,
          // 老布局的 device_types.colour 可能是统一的 other 色；板卡按型号兜底。
          colour:
            placed.colour_override ??
            (placed.device_type.startsWith("hd-card-")
              ? (findBoardCardType(placed.device_type)?.colour ?? deviceType?.colour)
              : deviceType?.colour) ??
            "#4a7a8a",
          isFullDepth: deviceType?.is_full_depth ?? true,
          slug: deviceType?.slug,
          hdLightCount: (deviceType?.custom_fields?.hdLightCount as number) ?? 0,
          hdCardCode: findBoardCardType(deviceType?.slug ?? "")?.code,
          hdLightLabels: findBoardCardType(deviceType?.slug ?? "")?.lights.map(
            (l) => l.label,
          ),
          hdPortLabels: findBoardCardType(deviceType?.slug ?? "")?.lanPorts,
          cardSlotCol: card?.col,
          cardSlotCount: card?.count ?? (bayColCount ? bayColCount : undefined),
          containerId: card?.containerId ?? rail?.containerId,
          rail: rail
            ? {
                xStartMM: rail.xStartMM,
                wMM: rail.wMM,
                hMM: rail.hMM,
                dMM: rail.dMM,
                heat: rail.heat,
              }
            : undefined,
          simCapability: simCapabilityOf(deviceType, placed.device_type) ?? undefined,
          simOn: simStateOf(placed).on !== false,
          simRemoved: simStateOf(placed).removed === true,
          simLan: Object.fromEntries(
            lanPortsOf(deviceType, placed.device_type).map((port) => [
              port,
              lanIsPlugged(placed, port),
            ]),
          ),
        } satisfies RackSceneDevice;
      });
  }

  /**
   * 第 67 轮：首屏预编译用的**合成机柜**。
   *
   * 只放「板卡坞 + 板卡」「导轨架 + 导轨器件」——这四类是新类型首次放置时
   * 编译开销最大的（实测每种 ~320ms 主线程长任务 + ~700ms 帧间隔）。
   * 预编译必须发生在 3D 视窗初次加载时：动作时无论如何优化不掉（TSL 节点图
   * 构建是同步的，`compileAsync` 只能挪走 GPU 侧那一半）。
   *
   * 类型表用 **starter 库 ∪ 布局库**（布局优先）：内置 HD 类型是运行时常量，
   * 并不在 `layout.device_types` 里（`createLayout()` 的注释写明了这点），
   * 空白场景下布局库是空的，只查布局会一个都挑不出来。
   *
   * 合成机柜**不进入布局**，只是把 `toSceneDevices()` 跑一遍拿到与真实放置
   * 完全一致的 `RackSceneDevice`（导轨排布、板卡列号都走同一套引擎）。
   */
  function buildPrewarmRack(): RackSceneRack | null {
    const merged = new Map<string, DeviceType>();
    for (const type of getStarterLibrary()) merged.set(type.slug, type);
    for (const type of layoutStore.device_types) merged.set(type.slug, type);
    const types = [...merged.values()];

    // 板卡坞：有 bay 槽且不是导轨架；导轨架：全部槽都是 rail。
    const bays = types.filter(
      (t) =>
        !isRailFrameType(t) && (t.slots ?? []).some((s) => s.mountKind === "bay"),
    );
    const rails = types.filter((t) => isRailFrameType(t));
    // 板卡按引擎同一套判据识别（`toSceneDevices` 里就是 `hd-card-` 前缀）。
    const cards = types.filter((t) => t.slug.startsWith("hd-card-"));
    // 导轨器件：有 rail 规格（空开 / 电源 / 大电源 / 首尾占位模块）。
    const railDevices = types.filter((t) => !!railDeviceSpec(t));

    const hosts: Array<{ host: DeviceType; children: DeviceType[] }> = [
      ...bays.map((host) => ({ host, children: cards })),
      ...rails.map((host) => ({ host, children: railDevices })),
    ].filter((entry) => entry.children.length > 0);
    if (hosts.length === 0) return null;

    const devices: PlacedDevice[] = [];
    let cursor = 6;
    for (const { host, children } of hosts) {
      const hostId = `__prewarm__${host.slug}`;
      devices.push({
        id: hostId,
        device_type: host.slug,
        position: cursor,
        face: "front",
      });
      const slots = (host.slots ?? []).filter((slot) =>
        isRailFrameType(host) ? slot.mountKind === "rail" : slot.mountKind === "bay",
      );
      if (slots.length > 0) {
        children.forEach((child, index) => {
          devices.push({
            id: `__prewarm__${host.slug}__${child.slug}`,
            device_type: child.slug,
            position: 0,
            face: "front",
            container_id: hostId,
            slot_id: slots[index % slots.length]!.id,
          });
        });
      }
      cursor += (host.u_height ?? 1) * 6;
    }

    const template = layoutStore.racks[0];
    const neededU = hosts.reduce((sum, entry) => sum + (entry.host.u_height ?? 1), 0);
    const rack: Rack = {
      id: "__prewarm__",
      name: "预编译",
      // 合成柜要装得下所有宿主，模板柜太矮就撑高（外壳管线首屏已编译过，
      // 柜高只影响几何位置，不影响材质管线缓存键）。
      height: Math.max(template?.height ?? 24, neededU + 2),
      width: template?.width ?? 19,
      width_mm: template?.width_mm ?? 815,
      height_mm: template?.height_mm,
      depth_mm: template?.depth_mm ?? 1000,
      form_factor: template?.form_factor ?? "4-post-cabinet",
      // 门 / 侧板与真实机柜同配置，首屏已经编译过，这里不必重复。
      door_type: undefined,
      desc_units: false,
      show_rear: true,
      starting_unit: 1,
      position: 0,
      devices,
    };

    return {
      id: rack.id,
      name: rack.name,
      heightU: rack.height,
      widthIn: rack.width,
      widthMm: rack.width_mm,
      heightMm: rack.height_mm,
      depthMm: rack.depth_mm ?? 1000,
      formFactor: rack.form_factor,
      doorType: rack.door_type,
      devices: toSceneDevices(rack, types),
    };
  }

  /**
   * 3D 场景里的机柜排列顺序 = 2D 画布的行顺序。
   * 真相源是 `rack-row.ts:organizeRackRow()`（按 `Rack.position` 排，且组内成员连续），
   * 不能直接用 `layoutStore.racks` 的数组顺序——那个顺序与画布不一致，
   * 会导致用户在画布上调完左右顺序后 3D 里没反应。
   */
  function orderedRacks(): Rack[] {
    return organizeRackRow(layoutStore.racks, layoutStore.rack_groups).flatMap(
      (item) => (item.kind === "rack" ? [item.rack] : item.racks),
    );
  }

  function toSceneRacks(): RackSceneRack[] {
    return orderedRacks().map((rack) => ({
      id: rack.id,
      name: rack.name,
      heightU: rack.height,
      widthIn: rack.width,
      widthMm: rack.width_mm,
      heightMm: rack.height_mm,
      depthMm: rack.depth_mm ?? 1000,
      formFactor: rack.form_factor,
      doorType: rack.door_type,
      devices: toSceneDevices(rack),
    }));
  }

  // ---------------------------------------------------------------- 遥测 → 状态
  /**
   * 由遥测帧推导设备状态。优先级：
   *   链路异常 > 开关关闭/离线 > 阈值超标 > 正常
   * 没有绑定的设备保持"未接入"，绝不用假数据填充。
   */
  function deriveStatus(assetId: string): DeviceStatus | null {
    const binding = telemetry.bindings.find((b) => b.asset_id === assetId);
    if (!binding) return null;

    const frame = telemetry.getFrame(assetId);
    if (!frame) return "unknown";
    if (frame.quality === "bad") return "offline";
    if (frame.quality === "stale") return "warn";

    const { metrics } = frame;
    const onOff = metrics.on_off;
    if (onOff === false) return "offline";

    const statusText =
      typeof metrics.status === "string" ? metrics.status.toLowerCase() : null;
    if (
      statusText &&
      ["offline", "down", "fail", "fault", "error"].includes(statusText)
    ) {
      return "offline";
    }

    let worst: DeviceStatus = "online";
    for (const [metric, threshold] of Object.entries(binding.thresholds ?? {})) {
      const raw = metrics[metric as keyof typeof metrics];
      if (typeof raw !== "number" || !threshold) continue;
      if (raw >= threshold.crit) return "crit";
      if (raw >= threshold.warn) worst = "warn";
    }
    return worst;
  }

  function buildStatusMap(): Record<string, DeviceStatus> {
    const map: Record<string, DeviceStatus> = {};
    for (const rack of layoutStore.racks) {
      // 设备级绑定优先；没有设备级绑定时继承机柜级状态
      const rackStatus = deriveStatus(rack.id);
      for (const placed of rack.devices) {
        const status = deriveStatus(placed.id) ?? rackStatus;
        if (status) map[placed.id] = status;
      }
    }
    return map;
  }

  // ---------------------------------------------------------------- 弹窗数据
  const popup = $derived.by(() => {
    const deviceId = picked?.deviceId;
    if (!deviceId) return null;

    let placed = null;
    let owningRack = null;
    for (const rack of layoutStore.racks) {
      const found = rack.devices.find((d) => d.id === deviceId);
      if (found) {
        placed = found;
        owningRack = rack;
        break;
      }
    }
    if (!placed || !owningRack) return null;

    const deviceType = layoutStore.device_types.find(
      (d) => d.slug === placed.device_type,
    );
    const simCapability = simCapabilityOf(deviceType, placed.device_type);
    const simState = simStateOf(placed);
    const binding = telemetry.bindings.find((b) => b.asset_id === deviceId);
    const frame = binding ? telemetry.getFrame(deviceId) : null;
    const runtime = binding ? telemetry.runtimes[binding.id] : undefined;
    const status = deriveStatus(deviceId) ?? "unknown";

    const name =
      placed.name ?? placed.label ?? deviceType?.model ?? placed.device_type;

    // 进度条：取第一个有数值的绑定指标
    const numericMetrics = (binding?.metrics ?? []).filter((m) =>
      NUMERIC_METRICS.includes(m),
    );
    const barMetric =
      numericMetrics.find((m) => typeof frame?.metrics[m] === "number") ?? null;
    const barValue =
      barMetric && typeof frame?.metrics[barMetric] === "number"
        ? (frame.metrics[barMetric] as number)
        : null;
    const bar = barMetric && barValue !== null
      ? {
          metric: barMetric,
          value: barValue,
          full:
            binding?.thresholds?.[barMetric]?.crit ??
            METRIC_FULL_SCALE[barMetric] ??
            1,
        }
      : null;

    // 折线图：取第一个攒够采样点的指标
    const chartMetric =
      numericMetrics.find((m) => telemetry.getHistory(deviceId, m).length >= 2) ??
      null;
    const chartValues = chartMetric
      ? telemetry.getHistory(deviceId, chartMetric)
      : [];
    const chart =
      chartMetric && chartValues.length >= 2
        ? {
            metric: chartMetric,
            values: chartValues,
            last: chartValues[chartValues.length - 1] as number,
          }
        : null;

    return {
      rackId: owningRack.id,
      deviceId,
      name,
      model: deviceType?.model ?? placed.device_type,
      rackName: owningRack.name,
      simCapability,
      simState,
      simAction: simActionLabel(simCapability, simState),
      simStateText: simStateLabel(simCapability, simState),
      lanPorts: lanPortsOf(deviceType, placed.device_type),
      lanStates: Object.fromEntries(
        lanPortsOf(deviceType, placed.device_type).map((port) => [
          port,
          lanIsPlugged(placed, port),
        ]),
      ),
      uHeight: deviceType?.u_height ?? 1,
      face: FACE_TEXT[placed.face] ?? placed.face,
      binding,
      frame,
      runtime,
      status,
      bar,
      chart,
      // 全部绑定指标都成行展示（功率 / 电流 / 电压 / 温度 / 湿度 / 状态 / 开关 / 转速）；
      // 数值型在下方另有进度条与趋势图，行里给的是精确读数。
      metricRows: orderedMetrics(binding?.metrics),
    };
  });

  // ---------------------------------------------------------------- 机柜弹窗数据
  /**
   * 机柜整体作为一个交互对象时，弹窗展示的是"柜级"信息：
   * 规格 + 柜内设备状态分布 + 柜级采集绑定。设备逐个的属性留给设备弹窗。
   */
  const rackPopup = $derived.by(() => {
    const rackId = pickedRack;
    if (!rackId) return null;
    const rack = layoutStore.racks.find((r) => r.id === rackId);
    if (!rack) return null;

    const counts: Record<DeviceStatus, number> = {
      online: 0,
      warn: 0,
      crit: 0,
      offline: 0,
      unknown: 0,
    };
    for (const placed of rack.devices) {
      const status =
        deriveStatus(placed.id) ?? deriveStatus(rack.id) ?? "unknown";
      counts[status] += 1;
    }
    const total = rack.devices.length;

    // 柜级总体状态取"最坏的那个"，与指示灯语义一致
    let worst: DeviceStatus = "online";
    if (counts.crit > 0) worst = "crit";
    else if (counts.warn > 0) worst = "warn";
    else if (counts.offline > 0) worst = "offline";
    else if (total === 0 || counts.online === 0) worst = "unknown";

    const summary =
      total === 0
        ? "暂无设备"
        : (["online", "warn", "crit", "offline", "unknown"] as DeviceStatus[])
            .filter((status) => counts[status] > 0)
            .map((status) => `${STATUS_LABEL[status]} ${counts[status]}`)
            .join(" · ");

    const binding = telemetry.bindings.find((b) => b.asset_id === rackId);
    const frame = binding ? telemetry.getFrame(rackId) : null;

    // 柜级进度条：取第一个有数值的绑定指标，与设备弹窗同一套口径
    const numericMetrics = (binding?.metrics ?? []).filter((m) =>
      NUMERIC_METRICS.includes(m),
    );
    const barMetric =
      numericMetrics.find((m) => typeof frame?.metrics[m] === "number") ?? null;
    const barValue =
      barMetric && typeof frame?.metrics[barMetric] === "number"
        ? (frame.metrics[barMetric] as number)
        : null;
    const bar =
      barMetric && barValue !== null
        ? {
            metric: barMetric,
            value: barValue,
            full:
              binding?.thresholds?.[barMetric]?.crit ??
              METRIC_FULL_SCALE[barMetric] ??
              1,
          }
        : null;

    return {
      name: rack.name,
      heightU: rack.height,
      widthIn: rack.width,
      depthMm: rack.depth_mm ?? 1000,
      formFactor: FORM_FACTOR_TEXT[rack.form_factor] ?? rack.form_factor,
      deviceCount: total,
      statusColour: STATUS_COLOURS[worst],
      statusText: STATUS_LABEL[worst],
      summary,
      binding,
      frame,
      runtime: binding ? telemetry.runtimes[binding.id] : undefined,
      bar,
      // 全部绑定指标都成行展示
      metricRows: orderedMetrics(binding?.metrics),
    };
  });

  const propSelection = $derived(
    selectedPropId
      ? (view3D.props.find((p) => p.id === selectedPropId) ?? null)
      : null,
  );

  /**
   * 弹窗要展示的指标行 = 绑定的**全部**指标，按 `ALL_METRICS` 的规范顺序排列。
   * 之前只渲染"非数值指标"（状态 / 开关），功率、电流、电压、温度、湿度、转速
   * 这些只有在恰好被选中画进度条时才露出一个值，与 2D「已绑定资产」面板对不上。
   * 数值指标在下方还有进度条 / 趋势图，行里重复列出是刻意的：行给"精确读数"。
   */
  function orderedMetrics(metrics: MetricKey[] | undefined): MetricKey[] {
    if (!metrics?.length) return [];
    const rank = new Map(ALL_METRICS.map((m, i) => [m, i]));
    return [...metrics].sort(
      (a, b) => (rank.get(a) ?? 99) - (rank.get(b) ?? 99),
    );
  }

  function formatMetric(key: MetricKey, value: unknown): string {
    if (value === undefined || value === null) return "—";
    if (typeof value === "boolean") return value ? "开" : "关";
    if (key === "status" && typeof value === "string") {
      return STATUS_TEXT[value.toLowerCase()] ?? value;
    }
    if (typeof value === "number") {
      return `${value}${METRIC_UNITS[key] ?? ""}`;
    }
    return String(value);
  }

  function formatNumber(value: number, key: MetricKey): string {
    const unit = METRIC_UNITS[key] ?? "";
    const rounded = Number.isInteger(value) ? value : value.toFixed(1);
    return `${rounded}${unit}`;
  }

  /** 把采样序列折算成 SVG 折线路径（自动适配 min/max，留 3px 内边距） */
  function sparkPath(values: number[], width: number, height: number): string {
    if (values.length < 2) return "";
    let min = Math.min(...values);
    let max = Math.max(...values);
    if (max - min < 1e-6) {
      min -= 1;
      max += 1;
    }
    const pad = 3;
    const innerHeight = height - pad * 2;
    const stepX = width / (values.length - 1);
    return values
      .map((value, index) => {
        const x = index * stepX;
        const y = pad + innerHeight * (1 - (value - min) / (max - min));
        return `${index === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(" ");
  }

  function closePopup(): void {
    picked = null;
    anchor = null;
  }

  /**
   * 3D 面板是覆盖在 2D 画布区域上的独立交互面。
   * 指针 / 点击 / 双击 / 滚轮事件必须在此止步，不能再冒泡到 canvas-region
   * 里的 2D 画布与 panzoom，否则点 3D 空白会同时触发「画布空白取消选中」、
   * 双击 3D 空白会与画布手势重叠。
   * 只 stopPropagation、不 preventDefault：面板内部按钮、弹窗滚动、OrbitControls
   * 与 canvas 自身的拾取 / 双击关门都发生在目标阶段，不受影响。
   */
  function stopViewerEvent(event: Event): void {
    event.stopPropagation();
  }

  /** 关闭机柜弹窗：同时解除机柜选中（他柜恢复不透明） */
  function closeRackPopup(): void {
    pickedRack = null;
    rackAnchor = null;
    if (!picked) controller?.setSelectedRack(null);
  }

  function setRenderMode(mode: RenderMode): void {
    view3D.setRenderMode(mode);
  }

  function setViewPreset(value: string): void {
    view3D.setViewPreset(value as ViewPreset);
  }

  // ---------------------------------------------------------------- 生命周期
  // 注意：本组件始终挂载，但 <canvas> 只在 open 为真时才渲染。
  // 因此不能用 onMount（那一刻 canvasEl 还是 null），必须用 $effect 跟踪 canvasEl：
  // 面板打开时创建控制器，关闭时销毁，避免重复创建与 GPU 泄漏。
  $effect(() => {
    const canvas = canvasEl;
    if (!canvas) return;

    // 面板关闭期间布局变更留下的尾部重建已经过期：新控制器会在下面按当前
    // racks 全量 rebuild，若不清掉，它会在 renderer.init() 期间再跑一次全量重建。
    if (rebuildTimer !== undefined) {
      window.clearTimeout(rebuildTimer);
      rebuildTimer = undefined;
    }

    let instance: RackSceneController | null = null;
    // 第 72 轮：3D **单击**空白只同步清选中，不关门、不复位相机（复位是双击的语义）。
    // 这个标记由 onSelectRack(null) 置位、由下方「无选中」同步 effect 消费。
    blankClickSuppressReset = false;
    untrack(() => {
      try {
        instance = new RackSceneController(canvas);
        instance.onInitError = (message) => {
          sceneError = `WebGPU/WebGL2 渲染器初始化失败：${message}`;
          // 初始化失败时撤掉加载环，否则会和错误提示叠在一起。
          loadProgress = null;
        };
        // 管线预热可能长达 1–2s；把阶段与百分比交给加载环，避免用户看到
        // 一个没有任何反馈的冻结视窗。done 之后覆盖层自动撤掉。
        instance.onWarmProgress = (progress) => {
          loadProgress = progress.done ? null : progress;
        };
        instance.onSelectRack = (rackId) => {
          pickedRack = rackId;
          rackAnchor = null;
          // 3D 内点选机柜时同步 2D 选中态（2D→3D 见下方 sync 效果）。
          if (rackId) {
            layoutStore.setActiveRack(rackId);
            selection.selectRack(rackId);
            return;
          }
          // 第 74 轮：**单击空白已经不会走到这里**（引擎 pick() 提前返回）。
          // 剩下的唯一来源是 xray 模式点到机柜外壳 —— 那里按「点空白」处理，
          // 必须**同步清掉 2D 选中**，否则 3D 已清、2D 还留着机柜选中，两侧不对齐，
          // 再点那个机柜既选不中也不聚焦（selection key 没变，聚焦 effect 判重返回）。
          // 只在**真的会改变 selection** 时才置抑制标记，避免「没东西可清」时残留、
          // 误吞掉下一次 2D 画布空白单击的复位。
          blankClickSuppressReset = selection.selectedType !== null;
          selection.clearSelection();
        };
        instance.onDoubleClickBlank = () => {
          // 第 75 轮：与 2D 画布单击空白共用同一套「点空白复位」动作。
          resetFromBlank();
        };
        instance.onSelectDevice = (payload) => {
          picked = payload;
          // 选中新设备时先清掉锚点，避免弹窗在新位置"闪"一下旧坐标
          anchor = null;
          if (payload) {
            // 设备弹窗优先，机柜弹窗让位
            pickedRack = null;
            rackAnchor = null;
            // 3D 内选设备时同步 2D 选中态，实现双向联动
            selection.selectDevice(payload.rackId, payload.deviceId);
          } else if (!pickedRack) {
            // 单击空白不会走到这里（引擎提前返回）；这条分支只服务「点中机柜但
            // 没点中设备」，此时机柜弹窗由 onSelectRack 接管，不要关门 / 复位相机。
            rackAnchor = null;
          }
        };
        instance.onSelectProp = (propId) => {
          selectedPropId = propId;
        };
        instance.onPlaceProp = (x, z) => {
          const kind = view3D.armedProp;
          if (!kind) return;
          const id = view3D.addProp(kind, x, z, PROP_PALETTE[0] ?? "#8be9fd");
          selectedPropId = id;
        };
        instance.onPropMoveEnd = (id, x, z) => {
          view3D.moveProp(id, x, z);
          view3D.commitProps();
          propDragging = false;
        };
        instance.onPropMoved = () => {
          propDragging = true;
        };
        instance.onFrame = () => {
          const deviceId = picked?.deviceId ?? null;
          if (
            devicePopupEl &&
            devicePopupEl.offsetWidth > 0 &&
            devicePopupEl.offsetHeight > 0
          ) {
            popupSize.width = devicePopupEl.offsetWidth;
            popupSize.height = devicePopupEl.offsetHeight;
          }
          const next = deviceId
            ? (instance?.getDeviceAnchor(
                deviceId,
                popupSize.width,
                popupSize.height,
              ) ?? null)
            : null;
          // 阈值过滤：避免每帧都触发 Svelte 更新
          if (!next) {
            if (anchor) anchor = null;
          } else if (
            !anchor ||
            anchor.flip !== next.flip ||
            anchor.placement !== next.placement ||
            anchor.occluded !== next.occluded ||
            Math.abs(anchor.x - next.x) > 0.5 ||
            Math.abs(anchor.y - next.y) > 0.5
          ) {
            anchor = next;
          }

          const propId = selectedPropId;
          const nextProp = propId
            ? (instance?.getPropAnchor(propId) ?? null)
            : null;
          if (!nextProp) {
            if (propAnchor) propAnchor = null;
          } else if (
            !propAnchor ||
            Math.abs(propAnchor.x - nextProp.x) > 0.5 ||
            Math.abs(propAnchor.y - nextProp.y) > 0.5
          ) {
            propAnchor = nextProp;
          }

          const rackId = picked ? null : pickedRack;
          if (rackId && instance) {
            const fraction = instance.getRackScreenFraction(rackId);
            if (rackPopupNear) {
              if (fraction <= RACK_POPUP_SHOW_FRACTION) rackPopupNear = false;
            } else if (fraction >= RACK_POPUP_HIDE_FRACTION) {
              rackPopupNear = true;
            }
          } else if (rackPopupNear) {
            rackPopupNear = false;
          }
          // 弹窗被近景隐藏时 DOM 会卸载，用固定兜底尺寸算锚点，恢复显示时不跳位。
          if (
            rackPopupEl &&
            rackPopupEl.offsetWidth > 0 &&
            rackPopupEl.offsetHeight > 0
          ) {
            rackPopupSize.width = rackPopupEl.offsetWidth;
            rackPopupSize.height = rackPopupEl.offsetHeight;
          }
          const nextRack = rackId
            ? (instance?.getRackAnchor(
                rackId,
                rackPopupSize.width,
                rackPopupSize.height,
              ) ?? null)
            : null;
          if (!nextRack) {
            if (rackAnchor) rackAnchor = null;
          } else if (
            !rackAnchor ||
            rackAnchor.flip !== nextRack.flip ||
            rackAnchor.placement !== nextRack.placement ||
            rackAnchor.occluded !== nextRack.occluded ||
            Math.abs(rackAnchor.x - nextRack.x) > 0.5 ||
            Math.abs(rackAnchor.y - nextRack.y) > 0.5
          ) {
            rackAnchor = nextRack;
          }
        };
        controller = instance;
        sceneError = null;
        // 开发期把控制器挂到 window，供端到端探针读取引擎内部状态
        if (import.meta.env.DEV) {
          (window as unknown as Record<string, unknown>).__rack3d = instance;
          // 线上反馈「画面卡死」时，让用户直接跑 __rack3dHealth() 就能拿到
          // 冻结时长、最近 12 次 2D→3D 同步走的路径与耗时、预热超时次数。
          (window as unknown as Record<string, unknown>).__rack3dHealth = () =>
            instance?.health() ?? null;
        }
        rebuild();
        applyStatuses();
        instance.setProps(view3D.props);
        instance.setRenderMode(view3D.renderMode);
        instance.setSceneTheme(view3D.sceneTheme);
        instance.setPlacementMode(view3D.placementMode);
        syncOutlineColour();
        // 先复位取景（确定方位与范围），再套用持久化的相机/视角设置
        instance.resetView();
        instance.setCameraMode(view3D.cameraMode);
        instance.setViewPreset(view3D.viewPreset);
        sceneToken += 1;
      } catch (error) {
        sceneError =
          error instanceof Error ? error.message : "3D 渲染器初始化失败";
        instance = null;
        controller = null;
      }
    });

    return () => {
      if (rebuildTimer !== undefined) {
        window.clearTimeout(rebuildTimer);
        rebuildTimer = undefined;
      }
      instance?.dispose();
      if (controller === instance) controller = null;
      // 关闭面板时清掉加载态，下次打开从 0 重新开始。
      loadProgress = null;
      if (import.meta.env.DEV) {
        delete (window as unknown as Record<string, unknown>).__rack3d;
      }
      picked = null;
      anchor = null;
      pickedRack = null;
      rackAnchor = null;
      propAnchor = null;
      sceneToken += 1;
    };
  });

  // ---------------------------------------------------------------- 同步
  function rebuild(): void {
    if (!controller) return;
    const racks = toSceneRacks();
    controller.setRacks(racks, {
      activeRackId: layoutStore.activeRackId,
    });
    deviceCount = racks.reduce((sum, rack) => sum + rack.devices.length, 0);
    // 拖板卡到空槽会重建设备投影（新 id → 新灯实例，blinkHz 归零）；
    // 灯态注入原本只在控制器创建 / 遥测变化时跑，重建后必须重新注入，
    // 否则新卡的灯不闪、退回默认色。这里补一次，保住动画与颜色。
    applyStatuses();
  }

  function applyStatuses(): void {
    if (!controller) return;
    const statuses = view3D.driveByTelemetry ? buildStatusMap() : {};
    controller.setDeviceStatuses(statuses);

    // HD board-card lights follow the card's device status when it has one:
    // online=green solid, offline=grey, crit=red blink, warn=green blink.
    // With no status at all (nothing bound yet) each card type shows its
    // deterministic demo pattern instead, so all four appearances are visible.
    for (const rack of layoutStore.racks) {
      for (const placed of rack.devices) {
        if (!placed.device_type.startsWith("hd-card-")) continue;
        const type = layoutStore.device_types.find(
          (d) => d.slug === placed.device_type,
        );
        const count = Math.min(
          (type?.custom_fields?.hdLightCount as number) ?? 0,
          32,
        );
        if (!count) continue;
        const status = statuses[placed.id] ?? deriveStatus(placed.id);
        const state: LightState =
          status === "crit"
            ? "fault"
            : status === "warn"
              ? "reconnecting"
              : status === "online"
                ? "normal"
                : "offline";
        const states: LightState[] = status
          ? Array.from({ length: count }, () => state)
          : demoLightStates(placed.device_type, count);
        for (let i = 0; i < count; i += 1) {
          controller.setBoardLight(placed.id, i, states[i] ?? state);
        }
      }
    }
  }

  // 布局结构签名：只有几何相关的字段变化才需要重建场景。
  // ⚠️ 必须带上 `rack.position` 且按行顺序遍历：改排列顺序只动 position，
  //    不进签名的话 3D 永远不会重建（画布上拖完顺序没反应）。
  const layoutSignature = $derived(
    orderedRacks()
      .map(
        (rack) =>
          // width_mm / height_mm / door_type 必须进签名：它们都直接决定 3D 几何
          // （柜宽、自定义单位高度、门扇数），却不在 height / width / form_factor
          // 里。漏掉 door_type 的后果就是「编辑面板切单门 / 双门，3D 里门不变」——
          // 引擎侧 `deviceShapeKey` 是认 doorType 的，但 viewer 压根没触发 rebuild。
          `${rack.id}@${rack.position}:${rack.height}:${rack.width}:${rack.width_mm ?? ""}:${rack.height_mm ?? ""}:${rack.depth_mm ?? 1000}:${rack.form_factor}:${rack.door_type ?? ""}:` +
          rack.devices
            .map(
              (d) =>
                // 导轨器件的横向坐标存在 custom_fields.railXStartMM 里；
                // 不进签名的话 2D 拖完位置，3D 不会重建，位置永远停在old值。
                // slot_id 决定板卡在坞内的 3D 列号；板卡子设备的 position 常同为 0，
                // 只交换 slot_id 时旧签名不变，2D 排完序 3D 会停在旧位置。
                // colour_override 只属于 2D 画布配色，不进 3D 几何签名：
                // 改色若触发全量 setRacks()，WebGPU 编译会让视窗表现为卡死。
                // 设备名同理不进签名（第 34 轮）：3D 里名字只在「复制板卡」时
                // 写进图集小格，drawCardLabel() 画的是型号简称与灯态。
                // 名字留在签名里会让改一次名就走全量重建（≈0.5–1s 冻结）。
                `${d.id}@${d.position}@${d.face}@${d.device_type}@${railXStartOf(d) ?? ""}@${d.container_id ?? ""}@${d.slot_id ?? ""}`,
            )
            .join(","),
      )
      .join("|"),
  );

  // 状态注入签名：只触发轻量动画，不进 layoutSignature（否则拔卡会重建几何、
  // 动画根本来不及播）。缺省值按「开 / 插入」解释，与 3D 场景一致。
  const simSignature = $derived(
    orderedRacks()
      .flatMap((rack) =>
        rack.devices.map((device) => {
          const state = simStateOf(device);
          const lan = Object.entries(state.lan ?? {})
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([port, plugged]) => `${port}=${plugged ? 1 : 0}`)
            .join(",");
          return `${device.id}:${state.on ?? "d"}:${state.removed ?? "d"}:${lan}`;
        }),
      )
      .join("|"),
  );

  const simStateMap = $derived.by<Record<string, SceneDeviceSimState>>(() => {
    const map: Record<string, SceneDeviceSimState> = {};
    for (const rack of orderedRacks()) {
      for (const device of rack.devices) {
        const state = simStateOf(device);
        if (
          state.on === undefined &&
          state.removed === undefined &&
          state.lan === undefined
        ) {
          continue;
        }
        map[device.id] = state;
      }
    }
    return map;
  });

  // 场景元素签名：位置/颜色/数量任一变化都需要重建
  const propSignature = $derived(
    view3D.props
      .map((p) => `${p.id}:${p.kind}:${p.x.toFixed(3)}:${p.z.toFixed(3)}:${p.colour}`)
      .join("|"),
  );

  // 几何重建只依赖布局签名。控制器创建时 canvas effect 已按当前 racks 同步
  // rebuild；这里不再因 sceneToken 追加一次延迟重建，避免它落在异步
  // renderer.init() 期间，和 2D 连续编辑后的尾部重建叠在一起。
  // rebuild() 内部会读取 activeRackId，这些都包在 untrack() 里。
  $effect(() => {
    void layoutSignature;
    untrack(() => scheduleRebuild());
  });

  // 第 67 轮：首屏预编译板卡坞 / 板卡 / 导轨架 / 导轨器件的渲染管线。
  //
  // ⚠️ **默认关闭**，用 `?prewarm=1` 打开。实测它一条管线都命中不了：three 的
  // `programs` 缓存按 shader code 字符串寻址，而 code 里烤进了 builder 内部的
  // uniform 序号与 bind group 布局（`nodeUniform7` / `@binding(0)` vs
  // `nodeUniform9` / `@binding(1)`）。预编译批与真实放置批是两个不同的 builder
  // 上下文，code 必然不同 → 管线 cacheKey 不同 → 白编译，还让首屏多花约 750ms。
  //
  // 真正解决问题的是 `rack-scene.ts` 的 `INSTANCE_ATTR_MIN_CAPACITY`（实例矩阵
  // 改走 vertex attribute，管线数 4/8/17/12 → 1/1/1/5）。等哪天预编译批能与
  // 真实批共用同一个 builder 上下文（例如全局批次池），再把这个开关默认打开。
  //
  // 不能在控制器创建时同步调用：那一刻布局可能还没加载完，自定义类型还没进
  // `device_types`（第一版就栽在这）。这里用 $effect 跟 `device_types` +
  // `sceneToken`，控制器就绪后发一次；守卫按**控制器实例**记 —— 3D 面板关闭
  // 重开会换一个新控制器（新 renderer、管线缓存也是新的），那种情况要再预热。
  let prewarmController: RackSceneController | null = null;
  $effect(() => {
    void sceneToken;
    void layoutStore.device_types;
    const instance = controller;
    if (!instance || prewarmController === instance) return;
    if (!new URLSearchParams(location.search).has("prewarm")) return;
    const rack = untrack(() => buildPrewarmRack());
    if (!rack) return;
    prewarmController = instance;
    untrack(() => instance.setPrewarmRack(rack));
  });

  // 状态注入只驱动动画：空开拨杆角度、板卡 2s 插拔 + 透明拾取占位。
  $effect(() => {
    void sceneToken;
    void simSignature;
    untrack(() => controller?.setDeviceSimStates(simStateMap));
  });

  // GTAO 环境光遮蔽开关：只改后处理，不重建场景。
  $effect(() => {
    void sceneToken;
    const enabled = view3D.gtao;
    untrack(() => controller?.setGtaoEnabled(enabled));
  });

  // 机柜改名即时同步到 3D 顶部文字标签：走轻量 setRackName（只重绘标签纹理，
  // 不重建几何），避免改名要等到切换视图/重建场景才生效。
  // 仅依赖布局里的机柜名（layoutSignature 不含 name，故改名不触发上面的全场景重建）。
  const rackNameMap = $derived(
    new Map(orderedRacks().map((r) => [r.id, r.name ?? r.id] as const)),
  );
  $effect(() => {
    void sceneToken; // 控制器就绪后再同步，避免重建时被覆盖
    if (!controller) return;
    for (const [id, name] of rackNameMap) controller.setRackName(id, name);
  });

  // 切换布局页签：加载该布局专属的摆放元素（R15-2）+ 复位取景（R15-1）。
  // 布局 id 变化才触发，避免侧板开关 / 控制器重建等无关变化误触复位。
  let lastLayoutId = "";
  $effect(() => {
    const layoutId = layoutStore.layout?.metadata?.id ?? "";
    void sceneToken;
    if (!layoutId || !sceneToken) return;
    if (layoutId === lastLayoutId) return;
    lastLayoutId = layoutId;
    untrack(() => {
      // 多页签切换：先让 3D 引擎暂存/复用该布局的场景快照，随后由
      // layoutSignature 的 debounce rebuild 做增量对账（命中缓存时是 no-op）。
      controller?.beginLayoutSwitch(layoutId);
      view3D.loadPropsFor(layoutId);
      controller?.resetView();
    });
  });

  // 遥测外观刷新：只改材质颜色，不重建几何（企划 AC：实时驱动不重排）。
  $effect(() => {
    void telemetry.frames;
    void telemetry.bindings;
    void view3D.driveByTelemetry;
    untrack(() => applyStatuses());
  });

  // 渲染模式切换：只改材质与线框显隐。
  $effect(() => {
    const mode = view3D.renderMode;
    untrack(() => controller?.setRenderMode(mode));
  });

  // 场景主题切换（黑 / 白）：只改配色与打光，不重建几何。
  $effect(() => {
    const theme = view3D.sceneTheme;
    void sceneToken;
    untrack(() => controller?.setSceneTheme(theme));
  });

  // 选中轮廓颜色跟随**页面**主题（不是 3D 场景的黑/白主题）：
  // 页面主题通过 <html data-app-theme> 切换，这里监听属性变化后重读 CSS 变量。
  function syncOutlineColour(): void {
    if (typeof document === "undefined") return;
    const raw = getComputedStyle(document.documentElement)
      .getPropertyValue("--colour-selection")
      .trim();
    if (raw) untrack(() => controller?.setOutlineColour(raw));
  }

  $effect(() => {
    syncOutlineColour();
    if (typeof document === "undefined") return;
    const observer = new MutationObserver(() => syncOutlineColour());
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-app-theme", "class", "style"],
    });
    return () => observer.disconnect();
  });

  // 场景元素重建
  $effect(() => {
    void propSignature;
    void sceneToken;
    untrack(() => controller?.setProps(view3D.props));
  });

  // 元素选中态
  $effect(() => {
    const id = selectedPropId;
    untrack(() => controller?.setSelectedProp(id));
  });

  // 选中态同步（2D 画布 ↔ 3D 视窗 双向）。
  // 以 selection store 为唯一真相：
  //   画布选中机柜 → 3D 整柜选中 + 轮廓 + 打开机柜弹窗 + 他柜半透明
  //   画布选中设备 → 3D 设备选中 + 轮廓 + 打开设备弹窗
  //   画布无选中   → 3D 复位到未选中，关闭所有弹窗与选中效果
  // （3D 内点选会在 onSelectRack / onSelectDevice 里写回同一个 store）
  $effect(() => {
    const type = selection.selectedType;
    const deviceId = selection.selectedDeviceId ?? null;
    const storeRackId = selection.selectedRackId ?? null;
    void sceneToken;
    untrack(() => {
      if (!controller) return;

      if (type === "device" && deviceId) {
        picked = { rackId: storeRackId ?? "", deviceId };
        anchor = null;
        pickedRack = null;
        rackAnchor = null;
        controller.setSelectedDevice(deviceId);
        // 设备所在机柜一并进入选中态（保留"聚焦当前机柜"的观感）
        if (storeRackId) controller.setSelectedRack(storeRackId);
        return;
      }

      if ((type === "rack" || type === "group") && storeRackId) {
        picked = null;
        anchor = null;
        pickedRack = storeRackId;
        rackAnchor = null;
        controller.setSelectedDevice(null);
        controller.setSelectedRack(storeRackId);
        return;
      }

      // 无选中：复位到未选中状态
      const had = picked !== null || pickedRack !== null;
      picked = null;
      anchor = null;
      pickedRack = null;
      rackAnchor = null;
      controller.clearSelection();
      // 第 74 轮：这次清选中是 **xray 下点到机柜外壳**触发的 —— 只清选中，
      // 不关门、不复位相机。单击真正的空白区域已经不会走到这里（引擎提前返回）。
      // 复位留给双击（onDoubleClickBlank 里显式做）。
      if (blankClickSuppressReset) {
        blankClickSuppressReset = false;
        return;
      }
      // 画布点空白 = 退出当前查看状态：相机复位的同时关掉所有柜门。
      // 之前的实现只清选中，门会保持打开（用户报的 bug）。
      controller.closeAllDoors();
      if (had && view3D.autoFocus) controller.resetView();
    });
  });

  // 摆放模式
  $effect(() => {
    const enabled = view3D.placementMode;
    untrack(() => controller?.setPlacementMode(enabled));
  });

  // 相机投影方式
  $effect(() => {
    const mode = view3D.cameraMode;
    untrack(() => controller?.setCameraMode(mode));
  });

  // 视角预设
  $effect(() => {
    const preset = view3D.viewPreset;
    untrack(() => controller?.setViewPreset(preset));
  });

  // 活动机柜变化 → 高亮
  $effect(() => {
    const activeRackId = layoutStore.activeRackId;
    controller?.setActiveRack(activeRackId);
  });

  // 机柜顶部名称标签：选中某柜且弹出其弹窗时隐藏该柜标签（避免与弹窗标题重复）；
  // 弹窗关闭后自动恢复全部标签可见。重建场景后标签默认重新可见，此处会重新套用。
  $effect(() => {
    const hiddenId =
      rackPopup && pickedRack && !rackPopupNear && !rackAnchor?.occluded
        ? pickedRack
        : null;
    void sceneToken;
    untrack(() => {
      if (!controller) return;
      controller.setRackLabelHidden(hiddenId, hiddenId !== null);
    });
  });

  // 自动聚焦：2D 画布选中机柜/设备、或 3D 内点选时把相机推过去。
  // 首次运行只记录基线，避免一打开面板就怼到某个机柜上。
  //
  // ⚠️ 判断依据**只能取 selection store**（选中态的唯一真相源）：
  //   `layoutStore.activeRackId` 是「侧栏活动机柜」语义，2D 画布点空白时
  //   `selection.clearSelection()` 会清掉选中态，但**不会**清 activeRackId；
  //   `pickedRack` 也可能残留。若把它们算进 key，"点空白复位"后 key 仍解析出机柜
  //   → 相机复位完立刻又 tween 回该机柜（现象：复位后跳回去聚焦）。
  //   selection 被清空时 selectedDeviceId / selectedRackId 必为 null，天然不会误触发。
  let lastFocusKey = "";
  /** 上一次聚焦时「设备 id | 所在机柜 id」，用来识别跨柜移动。 */
  let lastFocusDeviceRack = "";

  /**
   * 第 65 轮：聚焦层级按「板卡坞 / 导轨架聚焦自身，设备聚焦父级」。
   *
   * - 板卡（`hd-card-*`）→ 聚焦它所在的**板卡坞**
   * - 导轨器件（空开 / 电源）→ 聚焦它所在的**导轨架**
   * - 板卡坞 / 导轨架本身（没有 `container_id`）→ 聚焦**自身**
   *
   * 理由：这些操作（插拔、复制、横向拖动）改的都是整组零件，镜头怼到单个器件上
   * 反而看不清全貌；聚焦到父级容器才能"看清楚操作"。
   */
  function resolveFocusTarget(deviceId: string): string {
    for (const rack of layoutStore.racks) {
      const placed = rack.devices.find((d) => d.id === deviceId);
      if (!placed) continue;
      return placed.container_id ?? deviceId;
    }
    return deviceId;
  }

  $effect(() => {
    const selectedType = selection.selectedType;
    const deviceId = selection.selectedDeviceId ?? null;
    const rackId = selection.selectedRackId ?? null;
    const groupId = selection.selectedGroupId ?? null;
    const key = `${selectedType ?? ""}|${deviceId ?? ""}|${rackId ?? ""}|${groupId ?? ""}`;
    const token = sceneToken;
    if (!token) return;
    if (!view3D.autoFocus || key === lastFocusKey) {
      lastFocusKey = key;
      return;
    }
    lastFocusKey = key;
    // 无选中 → 聚焦交给"复位"逻辑处理（sync 效果 / 点空白分支），这里不推相机
    if (!deviceId && !rackId && !groupId) return;
    untrack(() => {
      if (deviceId) {
        const deviceRackKey = `${deviceId}|${rackId ?? ""}`;
        const previous = lastFocusDeviceRack;
        lastFocusDeviceRack = deviceRackKey;
        // 第 65 轮：**跨柜移动**完成后聚焦到移入的柜子，并触发一次选中态
        // （`setSelectedRack` 会顺带把柜门打开）。判据是「同一台设备换了机柜」，
        // 单纯在同一个柜子里移动 / 复制不会走这里。
        if (
          previous.startsWith(`${deviceId}|`) &&
          previous !== deviceRackKey &&
          rackId
        ) {
          controller?.setSelectedRack(rackId);
          controller?.focusRack(rackId);
          return;
        }
        controller?.focusDevice(resolveFocusTarget(deviceId));
      } else if (selectedType === "group" && groupId) {
        lastFocusDeviceRack = "";
        const group = layoutStore.rack_groups.find((g) => g.id === groupId);
        const ids = group?.rack_ids?.length
          ? group.rack_ids
          : rackId
            ? [rackId]
            : [];
        if (ids.length > 0) controller?.focusRackGroup(ids);
        else if (rackId) controller?.focusRack(rackId);
      } else if (rackId) {
        lastFocusDeviceRack = "";
        controller?.focusRack(rackId);
      }
    });
  });

  function handleReset(): void {
    controller?.resetView();
  }

  /**
   * 「点空白复位」——3D 双击空白与 **2D 画布单击空白**共用这一套动作：
   * 清 2D/3D 选中、清 activeRackId、关所有柜门、相机回全景。
   *
   * 必须在这里显式关门 / 复位：单击空白已经不会改 selection（引擎 `pick()` 提前
   * 返回），「无选中」同步 effect 不保证会跑；2D 侧同理 —— selection 早已是空时
   * 点空白不会触发任何 effect，但用户仍然期待「点空白 = 复位」。
   */
  function resetFromBlank(): void {
    selection.clearSelection();
    layoutStore.setActiveRack(null);
    picked = null;
    anchor = null;
    pickedRack = null;
    rackAnchor = null;
    blankClickSuppressReset = false;
    controller?.clearSelection();
    controller?.closeAllDoors();
    if (view3D.autoFocus) controller?.resetView();
  }

  // 第 75 轮：2D 画布单击空白 ≡ 3D 双击空白。Canvas.svelte 清掉 2D 侧的
  // selection / activeRackId 后 +1 这个计数，3D 侧的关门 / 相机复位在这里做。
  // 3D 面板没开时没有这个 effect，2D 侧行为不受影响。
  $effect(() => {
    const requests = view3D.resetRequests;
    if (!requests) return;
    untrack(() => {
      if (!controller) return;
      resetFromBlank();
    });
  });

  /** 完整复位：清 2D/3D 选中、关门、相机回到全景（与普通「重置视角」区分）。 */
  function handleFullReset(): void {
    selection.clearSelection();
    layoutStore.setActiveRack(null);
    picked = null;
    pickedRack = null;
    anchor = null;
    rackAnchor = null;
    controller?.clearSelection();
    controller?.closeAllDoors();
    controller?.resetView();
  }

  function handleScreenshot(): void {
    const dataUrl = controller?.screenshot();
    if (!dataUrl) return;
    const link = document.createElement("a");
    link.href = dataUrl;
    link.download = "机柜3D视图.png";
    link.click();
    toastStore.showToast("3D 视图已导出为 PNG", "success");
  }

  function deleteProp(): void {
    if (!selectedPropId) return;
    view3D.removeProp(selectedPropId);
    selectedPropId = null;
  }
</script>

{#if open}
  <!-- svelte-ignore a11y_no_static_element_interactions, a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
  <aside
    class="rack3d-panel"
    aria-label="3D 机柜视图"
    onclick={stopViewerEvent}
    ondblclick={stopViewerEvent}
    onpointerdown={stopViewerEvent}
    onpointerup={stopViewerEvent}
    onmousedown={stopViewerEvent}
    onmouseup={stopViewerEvent}
    ontouchstart={stopViewerEvent}
    ontouchend={stopViewerEvent}
    onwheel={stopViewerEvent}
  >
    <header class="rack3d-head">
      <h2 class="rack3d-title">3D 机柜视图</h2>
      <button
        type="button"
        class="rack3d-close"
        aria-label="关闭 3D 机柜视图"
        title="关闭"
        onclick={() => onclose?.()}>✕</button
      >
    </header>

    <!-- 相机与视角工具条 -->
    <div class="rack3d-tools">
      <div class="tool-seg" role="group" aria-label="相机投影">
        {#each CAMERA_MODES as item (item.mode)}
          <button
            type="button"
            class="seg-btn"
            class:active={view3D.cameraMode === item.mode}
            aria-pressed={view3D.cameraMode === item.mode}
            title={item.hint}
            onclick={() => view3D.setCameraMode(item.mode)}>{item.label}</button
          >
        {/each}
      </div>

      <div class="tool-seg" role="group" aria-label="场景主题">
        {#each SCENE_THEMES as theme (theme)}
          <button
            type="button"
            class="seg-btn"
            class:active={view3D.sceneTheme === theme}
            aria-pressed={view3D.sceneTheme === theme}
            title={theme === "dark"
              ? "暗色场景：近黑底色、冷调打光"
              : "亮色场景：浅灰底色、柔和打光"}
            onclick={() => view3D.setSceneTheme(theme)}
            >{SCENE_THEME_LABELS[theme]}</button
          >
        {/each}
      </div>

      <select
        class="view-select"
        aria-label="视角切换"
        title="视角切换"
        value={view3D.viewPreset}
        onchange={(event) =>
          setViewPreset((event.currentTarget as HTMLSelectElement).value)}
      >
        {#each VIEW_PRESETS as preset (preset)}
          <option value={preset}>{VIEW_PRESET_LABELS[preset]}</option>
        {/each}
      </select>

      <button
        type="button"
        class="tool-btn"
        class:active={view3D.autoFocus}
        aria-pressed={view3D.autoFocus}
        title="选中 2D 画布中的机柜或设备时，3D 相机自动聚焦过去"
        onclick={() => view3D.setAutoFocus(!view3D.autoFocus)}>自动聚焦</button
      >

      <button
        type="button"
        class="tool-btn"
        class:active={view3D.placementMode}
        aria-pressed={view3D.placementMode}
        title="开启后可在地平面上摆放场景元素（机柜与柜内设备不可移动）"
        onclick={() => view3D.setPlacementMode(!view3D.placementMode)}
        >摆放</button
      >
    </div>

    <div class="rack3d-viewport" class:scene-light={view3D.sceneTheme === "light"}>
      <canvas bind:this={canvasEl}></canvas>

      <!-- 加载覆盖层：预热完成前挡住画面，显示真实进度。
           百分比来自控制器分批编译的回调，不是估算值。 -->
      {#if loadProgress}
        <div
          class="rack3d-loading"
          role="status"
          aria-live="polite"
          aria-label="3D 场景加载中，{loadProgress.percent}%"
        >
          <div class="rack3d-loading__ring">
            <svg viewBox="0 0 56 56" aria-hidden="true">
              <circle
                class="rack3d-loading__track"
                cx="28"
                cy="28"
                r="24"
              ></circle>
              <circle
                class="rack3d-loading__bar"
                class:spin={loadProgress.percent < 5}
                cx="28"
                cy="28"
                r="24"
                stroke-dasharray={loadProgress.percent < 5 ? "38 113" : "150.8"}
                stroke-dashoffset={loadProgress.percent < 5
                  ? 0
                  : 150.8 * (1 - loadProgress.percent / 100)}
              ></circle>
            </svg>
            <span class="rack3d-loading__pct">{loadProgress.percent}%</span>
          </div>
          <p class="rack3d-loading__phase">{loadProgress.phase}</p>
          <p class="rack3d-loading__hint">
            正在编译 3D 渲染管线，完成后自动显示画面
          </p>
        </div>
      {/if}

      {#if cameraHud}
        <div class="camera-hud" role="status" aria-label="相机实时参数">
          <span class="hud-line"
            >相机 {cameraHud.mode === "ortho" ? "正交" : "透视"} · {cameraHud.preset}</span
          >
          <span class="hud-line"
            >距离 <b>{cameraHud.distance.toFixed(2)}</b> m（{cameraHud.minDistance}–{cameraHud.maxDistance}）</span
          >
          <span class="hud-line"
            >目标 {cameraHud.target.map((v) => v.toFixed(2)).join(", ")}</span
          >
          <span class="hud-line"
            >{cameraHud.mode === "ortho"
              ? `正交模拟 · FOV ${cameraHud.fov}° · 滚轮推拉距离`
              : `FOV ${cameraHud.fov}°`}</span
          >
          <span class="hud-line"
            >帧率 <b>{cameraHud.fps.toFixed(0)}</b> · 重绘 {cameraHud.redrawFps.toFixed(0)}/s · 调用 <b>{cameraHud.drawCalls}</b></span
          >
          <span class="hud-line"
            >渲染 {cameraHud.renderMs.toFixed(0)}ms · 均 {cameraHud.renderMsAvg.toFixed(0)} · 峰 {cameraHud.renderMsMax.toFixed(0)}</span
          >
          <span class="hud-line"
            >AO {cameraHud.gtaoQuality === "high" ? "高画质" : "交互"} · DPR ≤ {cameraHud.dprCap}</span
          >
        </div>
      {/if}

      {#if sceneError}
        <div class="rack3d-error">
          <p>3D 视图初始化失败：{sceneError}</p>
        </div>
      {/if}

      {#if deviceCount === 0 && !sceneError}
        <div class="rack3d-hint">
          <p>当前布局还没有设备。</p>
          <p>从左侧设备库拖入设备后，这里会实时生成 3D 机箱。</p>
        </div>
      {/if}

      <!-- 三维场景内的二维数据卡片：定位到被点设备的屏幕投影处 -->
      {#if popup && anchor && !anchor.occluded}
        <div
          class="device-popup"
          class:below={anchor.placement === "below"}
          class:left={anchor.placement === "left"}
          class:right={anchor.placement === "right"}
          style="left:{anchor.x}px; top:{anchor.y}px"
          role="dialog"
          aria-label="设备实时数据"
          bind:this={devicePopupEl}
        >
          <header class="popup-head">
            <span
              class="popup-status"
              style="background:{STATUS_COLOURS[popup.status]}"
              aria-hidden="true"
            ></span>
            <span class="popup-name">{popup.name}</span>
            <button
              type="button"
              class="popup-close"
              aria-label="关闭设备数据"
              title="关闭"
              onclick={closePopup}>✕</button
            >
          </header>

          <!-- 静态模块：设备描述卡片（名称已在标题栏），网格布局节约高度 -->
          <div class="static-grid" role="list" aria-label="设备描述">
            <div class="static-card" role="listitem">
              <span class="s-value">{popup.model}</span>
              <span class="s-name">机型</span>
            </div>
            <div class="static-card" role="listitem" title={popup.rackName}>
              <span class="s-value">{popup.uHeight}U · {popup.face}</span>
              <span class="s-name">位置</span>
            </div>
          </div>

          <!-- 状态注入模拟：空开合/分闸、板卡插入/拔出，与 2D 编辑条同一口径 -->
          {#if popup.simCapability}
            <div class="popup-sim-row">
              <span class="popup-sim-state"
                >当前：{popup.simStateText ?? "—"}</span
              >
              <button
                type="button"
                class="popup-sim-button"
                onclick={() =>
                  toggleDeviceSimStateAt(popup.rackId, popup.deviceId)}
              >{popup.simAction}</button
              >
            </div>
          {/if}

          <!-- 网络板卡：按 RJ45 口逐个插拔网线，动画由 3D 场景播放 -->
          {#if popup.lanPorts.length > 0}
            <div class="popup-sim-row">
              <span class="popup-sim-state">网线</span>
              <span class="popup-sim-buttons">
                {#each popup.lanPorts as port (port)}
                  <button
                    type="button"
                    class="popup-sim-button"
                    onclick={() =>
                      toggleDeviceLanStateAt(popup.rackId, popup.deviceId, port)}
                  >{lanActionLabel(port, popup.lanStates[port] !== false)}</button
                  >
                {/each}
              </span>
            </div>
          {/if}

          <!-- 动态模块：全部指标网格卡片，突出数值与名称，压缩弹窗面积 -->
          <div class="metric-grid" role="list" aria-label="设备实时指标">
            {#each popup.metricRows as metric (metric)}
              <div class="metric-card" role="listitem">
                <span class="m-value"
                  >{formatMetric(metric, popup.frame?.metrics[metric])}</span
                >
                <span class="m-name">{METRIC_LABELS[metric]}</span>
              </div>
            {/each}
          </div>

          {#if popup.bar}
            {@const percent = Math.min(
              100,
              Math.max(0, (popup.bar.value / (popup.bar.full || 1)) * 100),
            )}
            <div class="popup-block">
              <div class="block-head">
                <span class="block-label">{METRIC_LABELS[popup.bar.metric]}</span>
                <span class="block-value"
                  >{formatNumber(popup.bar.value, popup.bar.metric)}</span
                >
              </div>
              <div class="bar-track" role="presentation">
                <i class="bar-fill" style="width:{percent}%"></i>
              </div>
            </div>
          {/if}

          {#if popup.chart}
            <div class="popup-block">
              <div class="block-head">
                <span class="block-label"
                  >{METRIC_LABELS[popup.chart.metric]}趋势</span
                >
                <span class="block-value"
                  >{formatNumber(popup.chart.last, popup.chart.metric)}</span
                >
              </div>
              <svg
                class="spark"
                viewBox="0 0 200 44"
                preserveAspectRatio="none"
                aria-hidden="true"
              >
                <path
                  d={sparkPath(popup.chart.values, 200, 44)}
                  fill="none"
                  stroke="var(--spark-colour, #3ddc84)"
                  stroke-width="1.5"
                  stroke-linejoin="round"
                  stroke-linecap="round"
                  vector-effect="non-scaling-stroke"
                />
              </svg>
              <div class="chart-axis">
                <span>最近 {popup.chart.values.length} 次采样</span>
                <span>现在</span>
              </div>
            </div>
          {/if}

          {#if popup.binding}
            {@const state = popup.runtime?.state ?? "idle"}
            {@const quality = popup.frame?.quality ?? "bad"}
            <div class="popup-link">
              <span class="link-key">数据源</span>
              <span class="link-val">{ADAPTER_LABELS[popup.binding.adapter]}</span>
            </div>
            <div class="popup-link">
              <span
                class="link-badge"
                class:live={state === "live"}
                class:degraded={state === "degraded" || state === "connecting"}
                class:error={state === "error"}
                class:idle={state === "idle"}>{LINK_STATE_LABELS[state]}</span
              >
              <span
                class="quality-badge"
                class:good={quality === "good"}
                class:stale={quality === "stale"}
                class:bad={quality === "bad"}>{QUALITY_LABELS[quality]}</span
              >
            </div>
            {#if !popup.frame}
              <p class="popup-note">尚未收到数据帧，等待采集…</p>
            {/if}
          {:else}
            <p class="popup-note">
              该设备未绑定采集源。切换到右侧「遥测」页签新增数据绑定后，
              这里会显示实时指标。
            </p>
          {/if}
        </div>
      {/if}

      <!-- 机柜弹窗：机柜整体也是一个交互对象 -->
      {#if rackPopup && rackAnchor && !rackPopupNear && !rackAnchor.occluded}
        <div
          class="device-popup wide"
          class:below={rackAnchor.placement === "below"}
          class:left={rackAnchor.placement === "left"}
          class:right={rackAnchor.placement === "right"}
          style="left:{rackAnchor.x}px; top:{rackAnchor.y}px"
          role="dialog"
          aria-label="机柜数据"
          bind:this={rackPopupEl}
        >
          <header class="popup-head">
            <span
              class="popup-status"
              style="background:{rackPopup.statusColour}"
              aria-hidden="true"
            ></span>
            <span class="popup-name">{rackPopup.name}</span>
            <button
              type="button"
              class="popup-close"
              aria-label="关闭机柜数据"
              title="关闭"
              onclick={closeRackPopup}>✕</button
            >
          </header>

          <!-- 静态模块：机柜描述类数据，拆成网格卡片节约高度（名称已在标题栏） -->
          <div class="static-grid" role="list" aria-label="机柜描述">
            <div
              class="static-card"
              role="listitem"
              title="{rackPopup.heightU}U · {rackPopup.widthIn}″ · {rackPopup.depthMm}mm"
            >
              <span class="s-value">{rackPopup.heightU}U · {rackPopup.widthIn}″</span>
              <span class="s-name">规格</span>
            </div>
            <div class="static-card" role="listitem">
              <span class="s-value">{rackPopup.formFactor}</span>
              <span class="s-name">形态</span>
            </div>
            <div class="static-card" role="listitem">
              <span class="s-value">{rackPopup.deviceCount} 台</span>
              <span class="s-name">设备数</span>
            </div>
            <div class="static-card" role="listitem">
              <span class="s-value">{rackPopup.statusText}</span>
              <span class="s-name">总体状态</span>
            </div>
          </div>

          <!-- 动态模块：全部指标 4×2 网格卡片，突出数值与名称，节约高度空间 -->
          <div class="metric-grid" role="list" aria-label="机柜实时指标">
            {#each rackPopup.metricRows as metric (metric)}
              <div class="metric-card" role="listitem">
                <span class="m-value"
                  >{formatMetric(metric, rackPopup.frame?.metrics[metric])}</span
                >
                <span class="m-name">{METRIC_LABELS[metric]}</span>
              </div>
            {/each}
          </div>

          <div class="popup-link">
            <span class="link-key">柜内设备状态</span>
            <span class="link-val">{rackPopup.summary}</span>
          </div>

          {#if rackPopup.binding}
            {@const rackState = rackPopup.runtime?.state ?? "idle"}
            {@const rackQuality = rackPopup.frame?.quality ?? "bad"}
            <div class="popup-link">
              <span class="link-key">数据源</span>
              <span class="link-val">{ADAPTER_LABELS[rackPopup.binding.adapter]}</span>
            </div>
            <div class="popup-link">
              <span
                class="link-badge"
                class:live={rackState === "live"}
                class:degraded={rackState === "degraded" || rackState === "connecting"}
                class:error={rackState === "error"}
                class:idle={rackState === "idle"}>{LINK_STATE_LABELS[rackState]}</span
              >
              <span
                class="quality-badge"
                class:good={rackQuality === "good"}
                class:stale={rackQuality === "stale"}
                class:bad={rackQuality === "bad"}>{QUALITY_LABELS[rackQuality]}</span
              >
            </div>
          {:else}
            <p class="popup-note">
              该机柜未绑定采集源。切换到右侧「数据」页签按机柜新增绑定后，
              这里会显示柜级实时指标。
            </p>
          {/if}
        </div>
      {/if}

      <!-- 场景元素浮动条：改色 / 删除 -->
      {#if propSelection && propAnchor && view3D.placementMode}
        <div
          class="prop-bar"
          class:below={propAnchor.flip}
          class:dragging={propDragging}
          style="left:{propAnchor.x}px; top:{propAnchor.y}px"
          role="toolbar"
          aria-label="场景元素"
        >
          <span class="prop-name">{PROP_KIND_LABELS[propSelection.kind]}</span>
          <div class="swatches">
            {#each PROP_PALETTE as colour (colour)}
              <button
                type="button"
                class="swatch"
                class:active={propSelection.colour === colour}
                style="background:{colour}"
                aria-label="颜色 {colour}"
                title="修改颜色"
                onclick={() => view3D.setPropColour(propSelection.id, colour)}
              ></button>
            {/each}
          </div>
          <button
            type="button"
            class="prop-delete"
            aria-label="删除元素"
            title="删除"
            onclick={deleteProp}>✕</button
          >
        </div>
      {/if}

      <!-- 摆放模式下的元素面板 -->
      {#if view3D.placementMode}
        <div class="prop-palette" role="toolbar" aria-label="添加场景元素">
          {#each PROP_KINDS as kind (kind)}
            <button
              type="button"
              class="palette-btn"
              class:active={view3D.armedProp === kind}
              aria-pressed={view3D.armedProp === kind}
              title="选中后点击地面即可放置"
              onclick={() =>
                view3D.armProp(view3D.armedProp === kind ? null : kind)}
              >{PROP_KIND_LABELS[kind]}</button
            >
          {/each}
          {#if view3D.props.length > 0}
            <button
              type="button"
              class="palette-btn ghost"
              title="清空全部场景元素"
              onclick={() => {
                view3D.clearProps();
                selectedPropId = null;
              }}>清空</button
            >
          {/if}
        </div>
        <p class="prop-tip">
          {view3D.armedProp
            ? "点击地面放置 · 拖动元素可平移"
            : "先选一个元素类型，再点击地面放置"}
        </p>
      {/if}

      <div class="rack3d-legend">
        {#each STATUS_LEGEND as item (item.status)}
          <span class="legend-item">
            <i
              class="legend-dot"
              style="background:{STATUS_COLOURS[item.status]}"
            ></i>
            {item.label}
          </span>
        {/each}
      </div>
    </div>

    <div class="rack3d-modes" role="group" aria-label="渲染模式">
      {#each RENDER_MODES as item (item.mode)}
        <button
          type="button"
          class="mode-btn"
          class:active={view3D.renderMode === item.mode}
          aria-pressed={view3D.renderMode === item.mode}
          title={item.hint}
          onclick={() => setRenderMode(item.mode)}>{item.label}</button
        >
      {/each}
    </div>

    <footer class="rack3d-foot">
      <button type="button" class="foot-btn" onclick={handleReset}
        >重置视角</button
      >
      <button
        type="button"
        class="foot-btn"
        title="清除选中、关闭柜门并复位相机"
        onclick={handleFullReset}>复位</button
      >
      <button
        type="button"
        class="foot-btn"
        class:active={view3D.driveByTelemetry}
        onclick={() =>
          view3D.setDriveByTelemetry(!view3D.driveByTelemetry)}>遥测着色</button
      >
      <button
        type="button"
        class="foot-btn"
        class:active={view3D.gtao}
        onclick={() => view3D.setGtao(!view3D.gtao)}>GTAO</button
      >
      <button type="button" class="foot-btn" onclick={handleScreenshot}
        >导出图片</button
      >
    </footer>
  </aside>
{/if}

<style>
  /* 悬浮在 2D 画布右侧，与左侧画布并存（企划 M1：2D 配置体验不降级） */
  .rack3d-panel {
    position: absolute;
    top: var(--space-3);
    right: var(--space-3);
    bottom: var(--space-3);
    width: clamp(320px, 38%, 620px);
    display: flex;
    flex-direction: column;
    /* 边框与按钮统一走设计系统色，不再使用告警红 */
    border: 1px solid var(--colour-border);
    border-radius: var(--radius-md);
    background: var(--drawer-bg, #14161c);
    box-shadow: var(--shadow-lg, 0 12px 32px rgba(0, 0, 0, 0.45));
    overflow: hidden;
    z-index: calc(var(--z-toolbar, 10) + 2);
  }

  .rack3d-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-2);
    padding: var(--space-2) var(--space-3);
    border-bottom: 1px solid var(--colour-border);
    flex-shrink: 0;
  }

  .rack3d-title {
    margin: 0;
    font-size: var(--font-size-base);
    font-weight: var(--font-weight-semibold);
    color: var(--colour-text);
    letter-spacing: 0.02em;
  }

  .rack3d-close {
    width: 28px;
    height: 28px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: none;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--colour-text-muted);
    font-size: 16px;
    line-height: 1;
    cursor: pointer;
    transition:
      background-color var(--duration-fast) var(--ease-out),
      color var(--duration-fast) var(--ease-out);
  }

  .rack3d-close:hover {
    background: var(--colour-surface-hover);
    color: var(--colour-text);
  }

  .rack3d-close:focus-visible {
    outline: 2px solid var(--colour-selection);
    outline-offset: 2px;
  }

  /* ---------------- 相机 / 视角工具条 ---------------- */
  .rack3d-tools {
    display: flex;
    align-items: center;
    gap: var(--space-1);
    padding: var(--space-2) var(--space-2) 0;
    flex-shrink: 0;
    flex-wrap: wrap;
  }

  .tool-seg {
    display: flex;
    flex-shrink: 0;
  }

  .seg-btn {
    padding: var(--space-1) var(--space-2);
    border: 1px solid var(--colour-border);
    background: var(--button-bg);
    color: var(--colour-text-muted);
    font-size: var(--font-size-sm);
    line-height: 1.4;
    cursor: pointer;
    margin-left: -1px;
  }

  .seg-btn:first-child {
    margin-left: 0;
    border-radius: var(--radius-sm) 0 0 var(--radius-sm);
  }

  .seg-btn:last-child {
    border-radius: 0 var(--radius-sm) var(--radius-sm) 0;
  }

  .seg-btn:hover:not(.active) {
    background: var(--button-bg-hover);
    color: var(--colour-text);
  }

  .seg-btn.active {
    background: color-mix(in srgb, var(--colour-selection) 22%, transparent);
    border-color: var(--colour-selection);
    color: var(--colour-text);
    z-index: 1;
  }

  .view-select {
    flex: 1 1 96px;
    min-width: 0;
    padding: var(--space-1) var(--space-2);
    border: 1px solid var(--colour-border);
    border-radius: var(--radius-sm);
    background: var(--button-bg);
    color: var(--colour-text);
    font-size: var(--font-size-sm);
    cursor: pointer;
  }

  .tool-btn {
    flex-shrink: 0;
    padding: var(--space-1) var(--space-2);
    border: 1px solid var(--colour-border);
    border-radius: var(--radius-sm);
    background: var(--button-bg);
    color: var(--colour-text-muted);
    font-size: var(--font-size-sm);
    cursor: pointer;
  }

  .tool-btn:hover {
    background: var(--button-bg-hover);
    color: var(--colour-text);
  }

  .tool-btn.active {
    border-color: var(--colour-selection);
    color: var(--colour-text);
    background: color-mix(in srgb, var(--colour-selection) 22%, transparent);
  }

  .rack3d-viewport {
    position: relative;
    flex: 1;
    min-height: 0;
    margin-top: var(--space-2);
    background: #191a21;
    /* 兜底：任何浮层都不许溢出到面板标题栏 / 渲染模式 / 底部按钮上 */
    overflow: hidden;
  }

  /* 亮色场景：视口底色与浮层同步提亮，否则白底上压深色浮层会脏且糊 */
  .rack3d-viewport.scene-light {
    background: #e9e9e9;
  }

  .rack3d-viewport.scene-light .prop-palette {
    background: rgba(255, 255, 255, 0.88);
    border-color: rgba(0, 0, 0, 0.14);
  }

  .rack3d-viewport.scene-light .prop-tip {
    background: rgba(255, 255, 255, 0.86);
    color: #3a4250;
  }

  .rack3d-viewport.scene-light .rack3d-legend {
    background: rgba(255, 255, 255, 0.8);
    border-color: rgba(0, 0, 0, 0.12);
  }

  .rack3d-viewport.scene-light .legend-item {
    color: #3a4250;
  }

  .rack3d-viewport canvas {
    display: block;
    width: 100%;
    height: 100%;
  }

  /* 加载覆盖层：实色遮住未就绪的画面，环内显示真实百分比 */
  .rack3d-loading {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: var(--space-2);
    background: var(--drawer-bg, #14161c);
    z-index: 3;
  }

  .rack3d-loading__ring {
    position: relative;
    width: 76px;
    height: 76px;
    display: grid;
    place-items: center;
  }

  .rack3d-loading__ring svg {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    transform: rotate(-90deg);
  }

  .rack3d-loading__track,
  .rack3d-loading__bar {
    fill: none;
    stroke-width: 3.5;
  }

  .rack3d-loading__track {
    stroke: var(--colour-border);
    opacity: 0.5;
  }

  .rack3d-loading__bar {
    stroke: var(--colour-selection, #7aa2ff);
    stroke-linecap: round;
    transition: stroke-dashoffset 180ms linear;
    transform-origin: 28px 28px;
  }

  /* 起步阶段（<5%）还没有真实占比：用一段旋转弧表示"正在处理"，
     避免环看起来完全静止。 */
  .rack3d-loading__bar.spin {
    animation: rack3d-ring-spin 1.2s linear infinite;
    transition: none;
  }

  @keyframes rack3d-ring-spin {
    to {
      transform: rotate(360deg);
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .rack3d-loading__bar.spin {
      animation: none;
    }
  }

  .rack3d-loading__pct {
    font-size: 15px;
    font-weight: var(--font-weight-semibold, 600);
    color: var(--colour-text);
    font-variant-numeric: tabular-nums;
  }

  .rack3d-loading__phase {
    margin: 0;
    font-size: var(--font-size-sm);
    color: var(--colour-text);
  }

  .rack3d-loading__hint {
    margin: 0;
    font-size: 11px;
    color: var(--colour-text-muted);
  }

  /* 右下角相机 HUD：只读参数，不拦截 3D 拾取 */
  .camera-hud {
    position: absolute;
    right: var(--space-2, 8px);
    bottom: var(--space-2, 8px);
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 6px 9px;
    border: 1px solid rgba(139, 233, 253, 0.22);
    border-radius: 6px;
    background: rgba(12, 16, 22, 0.72);
    color: #c8d3df;
    font: 11px/1.35 ui-monospace, SFMono-Regular, Consolas, monospace;
    pointer-events: none;
    z-index: 2;
  }

  .camera-hud .hud-line b {
    color: #8be9fd;
    font-weight: 700;
  }

  .scene-light .camera-hud {
    background: rgba(255, 255, 255, 0.82);
    border-color: rgba(0, 0, 0, 0.14);
    color: #3a4250;
  }

  .rack3d-hint,
  .rack3d-error {
    position: absolute;
    inset: auto 0 40%;
    text-align: center;
    padding: 0 var(--space-4);
    color: var(--colour-text-muted);
    font-size: var(--font-size-sm);
    line-height: 1.6;
    pointer-events: none;
  }

  .rack3d-error {
    color: var(--colour-error, #e05252);
  }

  /* ---------------- 三维内的二维设备数据卡片 ---------------- */
  .device-popup {
    position: absolute;
    /* 锚点是设备顶部前缘，卡片浮在其上方 */
    transform: translate(-50%, calc(-100% - 14px));
    width: 248px;
    max-width: calc(100% - 16px);
    /* 指标行数随绑定变化，卡片可能比视口还高 → 限高并内部滚动，
       配合引擎侧的实测尺寸夹取，双重保证不溢出 */
    max-height: calc(100% - 16px);
    overflow-y: auto;
    overscroll-behavior: contain;
    padding: var(--space-2) var(--space-3) var(--space-3);
    border: 1px solid var(--colour-border);
    border-radius: var(--radius-md);
    /* 背景板 80% 透明 + 背景模糊：浮在 3D 场景上不挡视线，靠 blur 保证可读性 */
    background: color-mix(in srgb, var(--drawer-bg, #21222c) 80%, transparent);
    box-shadow: var(--shadow-lg, 0 12px 32px rgba(0, 0, 0, 0.5));
    backdrop-filter: blur(14px);
    -webkit-backdrop-filter: blur(14px);
    z-index: 3;
    pointer-events: auto;
  }

  /* 机柜弹窗：4×2 指标卡片需要更宽的水平空间 */
  .device-popup.wide {
    width: 320px;
  }

  /* 静态描述网格：2×2 卡片，代替逐行罗列以节约高度 */
  .static-grid {
    margin-top: var(--space-2);
    display: grid;
    grid-template-columns: repeat(2, 1fr);
    gap: 4px;
  }

  .static-card {
    display: flex;
    flex-direction: column;
    justify-content: center;
    gap: 1px;
    min-width: 0;
    padding: 5px 6px;
    border-radius: var(--radius-sm);
    background: color-mix(in srgb, var(--colour-text, #fff) 6%, transparent);
  }

  .static-card .s-value {
    font-size: 12px;
    font-weight: var(--font-weight-semibold);
    color: var(--colour-text);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .static-card .s-name {
    font-size: 10px;
    color: var(--colour-text-muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  /* 动态指标网格：突出数值 + 名称，代替逐行罗列以节约高度 */
  .metric-grid {
    margin-top: var(--space-2);
    padding-top: var(--space-2);
    border-top: 1px solid var(--colour-border);
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 4px;
  }

  .metric-card {
    display: flex;
    flex-direction: column;
    justify-content: center;
    gap: 1px;
    min-width: 0;
    padding: 5px 4px;
    border-radius: var(--radius-sm);
    background: color-mix(in srgb, var(--colour-text, #fff) 6%, transparent);
  }

  .metric-card .m-value {
    font-size: 12px;
    font-weight: var(--font-weight-semibold);
    color: var(--colour-text);
    font-variant-numeric: tabular-nums;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .metric-card .m-name {
    font-size: 10px;
    color: var(--colour-text-muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  /* 顶部空间不足时由锚点翻转：卡片改挂在设备下方 */
  .device-popup.below {
    transform: translate(-50%, 14px);
  }

  /* 上下都会挡住选中模型时，改挂到锚点左右两侧 */
  .device-popup.left {
    transform: translate(calc(-100% - 14px), -50%);
  }

  .device-popup.right {
    transform: translate(14px, -50%);
  }

  .popup-head {
    display: flex;
    align-items: center;
    gap: var(--space-1);
  }

  .popup-status {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    flex-shrink: 0;
  }

  .popup-name {
    flex: 1;
    min-width: 0;
    font-size: var(--font-size-sm);
    font-weight: var(--font-weight-semibold);
    color: var(--colour-text);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .popup-close {
    width: 20px;
    height: 20px;
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: none;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--colour-text-muted);
    font-size: 12px;
    line-height: 1;
    cursor: pointer;
  }

  .popup-close:hover {
    background: var(--colour-surface-hover);
    color: var(--colour-text);
  }

  .popup-sim-row {
    display: flex;
    flex-wrap: nowrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-2, 8px);
    margin-top: var(--space-2, 8px);
    padding: var(--space-2, 8px);
    border-radius: 8px;
    background: var(--colour-surface-raised);
  }

  .popup-sim-state {
    font-size: var(--font-size-2xs, 10px);
    color: var(--colour-text-muted);
  }

  .popup-sim-buttons {
    display: inline-flex;
    flex: 1 1 auto;
    flex-wrap: nowrap;
    align-items: center;
    justify-content: flex-end;
    gap: var(--space-1, 6px);
    min-width: 0;
  }

  .popup-sim-button {
    flex: none;
    padding: 4px 8px;
    white-space: nowrap;
    border: 1px solid var(--colour-primary);
    border-radius: 999px;
    background: transparent;
    color: var(--colour-primary);
    font-size: var(--font-size-2xs, 10px);
    cursor: pointer;
  }

  .popup-sim-button:hover {
    background: var(--colour-primary);
    color: var(--colour-text-on-primary);
  }

  .popup-block {
    margin-top: var(--space-2);
    padding-top: var(--space-2);
    border-top: 1px solid var(--colour-border);
  }

  .block-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--space-2);
    font-size: 12px;
    margin-bottom: 5px;
  }

  .block-label {
    font-weight: var(--font-weight-semibold);
    color: var(--colour-text);
  }

  .block-value {
    color: var(--colour-text);
    font-variant-numeric: tabular-nums;
  }

  .bar-track {
    height: 8px;
    border-radius: var(--radius-full);
    background: color-mix(in srgb, var(--colour-border) 70%, transparent);
    overflow: hidden;
  }

  .bar-fill {
    display: block;
    height: 100%;
    border-radius: var(--radius-full);
    background: var(--spark-colour, #3ddc84);
    transition: width 320ms var(--ease-out, ease-out);
  }

  .spark {
    display: block;
    width: 100%;
    height: 44px;
  }

  .chart-axis {
    display: flex;
    justify-content: space-between;
    margin-top: 2px;
    font-size: 10px;
    color: var(--colour-text-muted);
  }

  .popup-link {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-2);
    margin-top: var(--space-2);
    font-size: 11px;
  }

  .link-key {
    font-weight: var(--font-weight-semibold);
    color: var(--colour-text);
  }

  .link-val {
    color: var(--colour-text-muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .link-badge,
  .quality-badge {
    padding: 1px 6px;
    border-radius: var(--radius-full);
    font-size: 10px;
    border: 1px solid var(--colour-border);
    color: var(--colour-text-muted);
    background: transparent;
  }

  .link-badge.live {
    color: #3ddc84;
    border-color: color-mix(in srgb, #3ddc84 45%, transparent);
  }

  .link-badge.degraded {
    color: #e0b341;
    border-color: color-mix(in srgb, #e0b341 45%, transparent);
  }

  .link-badge.error {
    color: #e05252;
    border-color: color-mix(in srgb, #e05252 45%, transparent);
  }

  .quality-badge.good {
    color: #3ddc84;
  }

  .quality-badge.stale {
    color: #e0b341;
  }

  .quality-badge.bad {
    color: #e05252;
  }

  .popup-note {
    margin: var(--space-2) 0 0;
    font-size: 11px;
    line-height: 1.5;
    color: var(--colour-text-muted);
  }

  /* ---------------- 场景元素浮动条 ---------------- */
  .prop-bar {
    position: absolute;
    /* 与模型保持更大间距，避免俯视/浅角下浮动条压住光标导致无法落位 */
    transform: translate(-50%, calc(-100% - 18px));
    display: flex;
    align-items: center;
    gap: var(--space-2);
    padding: var(--space-1) var(--space-2);
    border: 1px solid var(--colour-border);
    border-radius: var(--radius-full);
    background: color-mix(in srgb, var(--drawer-bg, #21222c) 92%, #000 8%);
    box-shadow: var(--shadow-lg, 0 12px 32px rgba(0, 0, 0, 0.5));
    backdrop-filter: blur(10px);
    -webkit-backdrop-filter: blur(10px);
    z-index: 4;
    pointer-events: auto;
  }

  .prop-bar.below {
    transform: translate(-50%, 18px);
  }

  /* 拖动元素时浮动条不拦截指针事件：保证 pointerup 落到画布，
     从而正常结束拖动（松手落位），不会被浮动条"吃掉"鼠标事件 */
  .prop-bar.dragging {
    pointer-events: none;
  }

  .prop-name {
    font-size: 11px;
    font-weight: var(--font-weight-semibold);
    color: var(--colour-text);
    white-space: nowrap;
  }

  .swatches {
    display: flex;
    gap: 4px;
  }

  .swatch {
    width: 14px;
    height: 14px;
    padding: 0;
    border: 1px solid var(--colour-border);
    border-radius: 50%;
    cursor: pointer;
  }

  .swatch.active {
    outline: 2px solid var(--colour-text);
    outline-offset: 1px;
  }

  .prop-delete {
    width: 18px;
    height: 18px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: none;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--colour-text-muted);
    font-size: 11px;
    line-height: 1;
    cursor: pointer;
  }

  .prop-delete:hover {
    background: var(--colour-surface-hover);
    color: var(--colour-text);
  }

  /* ---------------- 元素面板 ---------------- */
  /* 底部同时有「图例（左下）」与「元素面板（居中）」两层，
     必须错开高度，否则窄面板下会横向撞在一起。提示语改挂到顶部。 */
  .prop-palette {
    position: absolute;
    left: 50%;
    transform: translateX(-50%);
    bottom: 34px;
    display: flex;
    gap: var(--space-1);
    padding: 4px;
    border: 1px solid var(--colour-border);
    border-radius: var(--radius-full);
    background: rgba(20, 22, 28, 0.86);
    backdrop-filter: blur(8px);
    -webkit-backdrop-filter: blur(8px);
    z-index: 3;
  }

  .palette-btn {
    padding: 3px var(--space-2);
    border: 1px solid transparent;
    border-radius: var(--radius-full);
    background: transparent;
    color: var(--colour-text-muted);
    font-size: 11px;
    cursor: pointer;
    white-space: nowrap;
  }

  .palette-btn:hover {
    color: var(--colour-text);
    background: var(--colour-surface-hover);
  }

  .palette-btn.active {
    border-color: var(--colour-selection);
    color: var(--colour-text);
    background: color-mix(in srgb, var(--colour-selection) 22%, transparent);
  }

  .palette-btn.ghost {
    color: #e05252;
  }

  .prop-tip {
    position: absolute;
    left: 50%;
    transform: translateX(-50%);
    top: var(--space-2);
    margin: 0;
    padding: 2px var(--space-2);
    border-radius: var(--radius-full);
    background: rgba(20, 22, 28, 0.8);
    font-size: 10px;
    color: var(--colour-text-muted);
    pointer-events: none;
    white-space: nowrap;
    z-index: 2;
  }

  /* ---------------- 图例与工具条 ---------------- */
  .rack3d-legend {
    position: absolute;
    left: var(--space-2);
    bottom: var(--space-2);
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2);
    padding: 4px var(--space-2);
    border-radius: var(--radius-full);
    background: rgba(20, 22, 28, 0.72);
    border: 1px solid var(--colour-border);
  }

  .legend-item {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: 11px;
    color: var(--colour-text-muted);
  }

  .legend-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
  }

  .rack3d-modes {
    display: flex;
    gap: 0;
    padding: var(--space-2) var(--space-2) 0;
    flex-shrink: 0;
  }

  .mode-btn {
    flex: 1;
    min-width: 0;
    padding: var(--space-1) var(--space-2);
    border: 1px solid var(--colour-border);
    background: var(--button-bg);
    color: var(--colour-text-muted);
    font-size: var(--font-size-sm);
    cursor: pointer;
    /* 相邻边框合并，读成一个连接式分段控件 */
    margin-left: -1px;
  }

  .mode-btn:first-child {
    margin-left: 0;
    border-radius: var(--radius-sm) 0 0 var(--radius-sm);
  }

  .mode-btn:last-child {
    border-radius: 0 var(--radius-sm) var(--radius-sm) 0;
  }

  .mode-btn:hover:not(.active) {
    background: var(--button-bg-hover);
    color: var(--colour-text);
  }

  .mode-btn.active {
    background: color-mix(in srgb, var(--colour-selection) 22%, transparent);
    border-color: var(--colour-selection);
    color: var(--colour-text);
    z-index: 1;
  }

  .mode-btn:focus-visible {
    outline: 2px solid var(--colour-selection);
    outline-offset: 2px;
    z-index: 2;
  }

  .rack3d-foot {
    display: flex;
    gap: var(--space-1);
    padding: var(--space-2);
    border-top: 1px solid var(--colour-border);
    flex-shrink: 0;
    flex-wrap: wrap;
  }

  .foot-btn {
    flex: 1;
    min-width: 64px;
    padding: var(--space-1) var(--space-2);
    border: 1px solid var(--colour-border);
    border-radius: var(--radius-sm);
    background: var(--button-bg);
    color: var(--colour-text);
    font-size: var(--font-size-sm);
    cursor: pointer;
  }

  .foot-btn:hover {
    background: var(--button-bg-hover);
  }

  .foot-btn.active {
    border-color: var(--colour-selection);
    color: var(--colour-text);
    background: color-mix(in srgb, var(--colour-selection) 22%, transparent);
  }

  @media (max-width: 1023px) {
    .rack3d-panel {
      width: min(92%, 460px);
    }
  }
</style>
