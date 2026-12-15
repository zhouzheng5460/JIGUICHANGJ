<!--
  RackDevice SVG Component
  Renders a device within a rack at the specified U position
-->
<script lang="ts">
  import type {
    DeviceType,
    DisplayMode,
    PlacedDevice,
    PlacedPort,
    PortClickInfo,
    RackView,
  } from "$lib/types";
  import { SvelteMap } from "svelte/reactivity";
  import {
    findBoardCardType,
    demoLightStates,
    lightColourHex,
    type LightState,
  } from "$lib/telemetry/hd-lights";
  import {
    HD_BAY_HEADER_RATIO,
    HD_BAY_NUMBER_BAND_RATIO,
    HD_INTERIOR_INSET_MM,
    hdCardWidthPx,
  } from "$lib/utils/hd-card";
  import {
    layoutRailItems,
    makeRailSpec,
    railDeviceSpec,
    railXStartOf,
    type RailDeviceSpec,
  } from "$lib/utils/hd-rail";
  import {
    cardIsRemoved,
    simActionLabel,
    simCapabilityOf,
    simStateLabel,
    simStateOf,
  } from "$lib/utils/hd-sim-state";
  import {
    getRelativeLuminance,
    hexToRgb,
  } from "$lib/utils/contrast";
  import PortIndicators from "./PortIndicators.svelte";
  import ContainerSlots from "./ContainerSlots.svelte";
  import {
    createRackDeviceDragData,
    setCurrentDragData,
  } from "$lib/utils/dragdrop";
  import {
    showDragTooltip,
    updateDragTooltipPosition,
    hideDragTooltip,
  } from "$lib/stores/dragTooltip.svelte";
  import CategoryIconSVG from "./CategoryIconSVG.svelte";
  import LabelOverlaySVG from "./LabelOverlaySVG.svelte";
  import { getImageStore } from "$lib/stores/images.svelte";
  import { getLayoutStore } from "$lib/stores/layout.svelte";
  import { getTelemetryStore } from "$lib/telemetry/store.svelte";
  import { getCanvasStore } from "$lib/stores/canvas.svelte";
  import { getPlacementStore } from "$lib/stores/placement.svelte";
  import { getConnectionCreationStore } from "$lib/stores/connection-creation.svelte";
  import { placementKey } from "$lib/utils/placement-key";
  import { getViewportStore } from "$lib/utils/viewport.svelte";
  import { useLongPress } from "$lib/utils/gestures";
  import { hapticTap } from "$lib/utils/haptics";
  import { RAIL_WIDTH } from "$lib/constants/layout";
  import {
    fitTextToWidth,
    DEVICE_LABEL_MAX_FONT,
    DEVICE_LABEL_MIN_FONT,
    DEVICE_LABEL_IMAGE_MAX_FONT,
    DEVICE_LABEL_ICON_SPACE_LEFT,
    DEVICE_LABEL_ICON_SPACE_RIGHT,
  } from "$lib/utils/text-sizing";
  import { toHumanUnits } from "$lib/utils/position";
  import { Tween, prefersReducedMotion } from "svelte/motion";
  import { cubicOut } from "svelte/easing";

  interface Props {
    device: DeviceType;
    position: number;
    rackHeight: number;
    rackId: string;
    deviceIndex: number;
    selected: boolean;
    uHeight: number;
    rackWidth: number;
    /** Physical rack width in mm, used to size HD cards at their fixed width. */
    rackWidthMm?: number;
    displayMode?: DisplayMode;
    rackView?: RackView;
    showLabelsOnImages?: boolean;
    placedDeviceName?: string;
    placedDeviceId?: string;
    /** This placement's custom front image reference, if it sets one. */
    frontImageRef?: string;
    /** This placement's custom rear image reference, if it sets one. */
    rearImageRef?: string;
    /** Custom colour override for this placement (overrides device type colour) */
    colourOverride?: string;
    /** Device library for looking up child device types */
    deviceLibrary?: DeviceType[];
    /** Child devices placed inside this container (if container) */
    containerChildDevices?: Array<{
      placedDevice: PlacedDevice;
      originalIndex: number;
    }>;
    /** ID of currently selected child device (for highlighting) */
    selectedChildId?: string | null;
    /** Instantiated port instances for this placement (PlacedDevice.ports), passed alongside device.interfaces (#3089) */
    ports?: PlacedPort[];
    /** Whether a device is being dragged over this container (shows slot overlay) */
    isDragOverContainer?: boolean;
    /** The slot ID currently targeted during drag (null if none) */
    dragTargetSlotId?: string | null;
    /** Whether the current drag target slot is valid for the dragged device */
    isDragTargetValid?: boolean;
    /** HD 导轨拖拽预览：落点起点与器件实际宽度（mm），用于画插入标记与读数 */
    railDropPreview?: {
      xStartMM: number;
      widthMM: number;
      heightMM: number;
      fits: boolean;
    } | null;
    onselect?: (
      event: CustomEvent<{
        deviceId?: string;
        slug: string;
        position: number;
        face: "front" | "rear";
      }>,
    ) => void;
    /** Fired when a container child (e.g. an HD board card) is tapped. The
     * child UUID lets the existing selection/property/delete chain resolve it
     * from rack.devices, exactly like a rack-level device. */
    onchildselect?: (
      event: CustomEvent<{
        deviceId: string;
        slug: string;
        position: number;
        face: "front" | "rear";
      }>,
    ) => void;
    ondragstart?: (
      event: CustomEvent<{ rackId: string; deviceIndex: number }>,
    ) => void;
    ondragend?: () => void;
    onduplicate?: (
      event: CustomEvent<{ rackId: string; deviceIndex: number }>,
    ) => void;
    /** Context menu event with coordinates and device info */
    oncontextmenuopen?: (
      event: CustomEvent<{
        rackId: string;
        deviceIndex: number;
        x: number;
        y: number;
      }>,
    ) => void;
    onPortClick?: (info: PortClickInfo) => void;
  }

  let {
    device,
    position,
    rackHeight,
    rackId,
    deviceIndex,
    selected,
    uHeight,
    rackWidth,
    rackWidthMm,
    displayMode = "label",
    rackView = "front",
    showLabelsOnImages = false,
    placedDeviceName,
    placedDeviceId,
    frontImageRef,
    rearImageRef,
    colourOverride,
    deviceLibrary = [],
    containerChildDevices = [],
    selectedChildId = null,
    ports = [],
    isDragOverContainer = false,
    dragTargetSlotId = null,
    isDragTargetValid = false,
    railDropPreview = null,
    onselect,
    onchildselect,
    ondragstart: ondragstartProp,
    ondragend: ondragendProp,
    onduplicate,
    oncontextmenuopen,
    onPortClick,
  }: Props = $props();

  // Device display name: model or slug
  const deviceName = $derived(device.model ?? device.slug);

  // Display name: custom name if set, otherwise device type name
  const displayName = $derived(placedDeviceName ?? deviceName);

  // Effective colour: placement override or device type colour
  const effectiveColour = $derived(colourOverride ?? device.colour);

  const imageStore = getImageStore();
  const layoutStore = getLayoutStore();
  const telemetry = getTelemetryStore();
  const placementStore = getPlacementStore();
  const connectionCreationStore = getConnectionCreationStore();

  // 该设备图元是否已绑定数据源：**只看设备自身**的绑定。
  // 机柜级绑定不再连带点亮柜内所有设备的状态点（绿点只与当前设备绑定相关）。
  const isBound = $derived(
    !!placedDeviceId &&
      telemetry.bindings.some(
        (b) => b.asset_kind === "device" && b.asset_id === placedDeviceId,
      ),
  );

  // 绑定链路状态灯：取设备自身绑定的运行状态。
  const linkState = $derived.by<string | null>(() => {
    if (!isBound || !placedDeviceId) return null;
    return telemetry.runtimes[placedDeviceId]?.state ?? "idle";
  });

  // 右下角状态点：主要反映「是否已绑定数据源」。绑定即显示醒目绿色；
  // 仅当链路报错（error）才显示红色，其余（live/degraded/connecting/idle）均绿色。
  const dotState = $derived(linkState === "error" ? "error" : "live");

  // Check if display mode shows images (either 'image' or 'image-label')
  const isImageMode = $derived(
    displayMode === "image" || displayMode === "image-label",
  );

  // The physical face currently in view.
  const currentFace = $derived(rackView === "rear" ? "rear" : "front");

  // The back of a full-depth device gets a distinct treatment in the rear view.
  // Keyed on full-depth, so a rear-mounted half-depth device (whose real front
  // you see from the back) is not differentiated.
  const isRearTreatment = $derived(
    currentFace === "rear" && device.is_full_depth !== false,
  );

  // The placement-specific custom image URL for the current face, if present in
  // the store. Kept separate from the device-type fallback so that a missing or
  // failed placement image surfaces as a placeholder instead of silently showing
  // the device-type image in its place.
  const placementImageUrl = $derived.by(() => {
    if (!isImageMode || !placedDeviceId) return null;
    const layoutId = layoutStore.layout.metadata?.id;
    if (!layoutId) return null;
    return (
      imageStore.getImageUrl(
        placementKey(layoutId, placedDeviceId),
        currentFace,
      ) ?? null
    );
  });

  // This placement references a custom image for the face in view.
  const hasImageRefForFace = $derived(
    currentFace === "rear" ? !!rearImageRef : !!frontImageRef,
  );

  // Image to render for the current view.
  // - If the placement references a custom image for this face, that image wins;
  //   while it is absent (loading or failed) we render a placeholder rather than
  //   the device-type image, so the user sees the load state of their own image.
  // - Otherwise fall back to the device-type image (or null, which shows a label).
  const deviceImageUrl = $derived.by(() => {
    if (!isImageMode) return null;
    if (placementImageUrl) return placementImageUrl;
    if (hasImageRefForFace) return null;
    return imageStore.getImageUrl(device.slug, currentFace);
  });

  // Should show image or fall back to label
  const showImage = $derived(isImageMode && deviceImageUrl);

  // Mute the colour body only when no real rear image is shown; the image
  // already differentiates the back, so it stays at full fidelity.
  const isRearMuted = $derived(isRearTreatment && !showImage);

  // The face is expected to carry an image but none is in the store yet: it is
  // still being fetched, or its fetch failed and will retry on the next reopen.
  // Show a graceful placeholder rather than a blank cell or a broken image.
  const showImagePlaceholder = $derived(
    isImageMode && hasImageRefForFace && !placementImageUrl,
  );

  // Accessible name for the device image, naming the device and the face shown.
  const imageAccessibleName = $derived(`${displayName}, ${currentFace} image`);

  // Track dragging state for visual feedback
  let isDragging = $state(false);

  // Viewport detection for mobile-specific interactions
  const viewportStore = getViewportStore();
  const canvasStore = getCanvasStore();

  // SVG group element ref for long-press gesture
  let groupElement: SVGGElement | null = $state(null);
  let longPressPoint = $state<{ x: number; y: number } | null>(null);

  // Rect element ref for pointer capture (Safari 18.x fix #411)
  let rectElement: SVGRectElement | null = $state(null);

  // Pointer tracking for click vs drag detection
  const DRAG_THRESHOLD = 3; // pixels - movement beyond this initiates drag
  type PointerState = "idle" | "pressing" | "dragging";
  let pointerState: PointerState = $state("idle");
  // Tracks whether the long-press gesture fired for the current pointer
  // interaction, so pointerup does not emit a second tap haptic on top of the
  // long-press haptic.
  let longPressFired = $state(false);
  let pointerStartPos: { x: number; y: number } | null = $state(null);
  let activePointerId: number | null = $state(null);

  // Image overflow: how far device images extend past rack rails (Issue #9)
  // Real equipment extends past the rails; this creates realistic front-mounting appearance
  const IMAGE_OVERFLOW = 4;

  // Convert position from internal units (1/6U) to human U units for rendering
  // PlacedDevice.position is stored in internal units (e.g., 6 = U1, 252 = U42)
  const positionHuman = $derived(toHumanUnits(position));

  // Position calculation (SVG y-coordinate, origin at top)
  // y = (rackHeight - positionHuman - device.u_height + 1) * uHeight
  const yPosition = $derived(
    (rackHeight - positionHuman - device.u_height + 1) * uHeight,
  );

  // Settle committed moves (drop, keyboard nudge, undo). Positions are
  // whole-U integers that change only on commit, never per-frame during a
  // drag, so the tween never fights the pointer.
  const yMotion = Tween.of(() => yPosition, {
    duration: 120,
    easing: cubicOut,
  });
  const deviceHeight = $derived(device.u_height * uHeight);
  // Full interior width (between rails)
  const fullWidth = $derived(rackWidth - RAIL_WIDTH * 2);

  // Carrier-first: a rail-mounted device always spans the full interior width.
  // Sub-U / half-width gear mounts inside a carrier (a full-width container);
  // its children are sized by slotGeometry relative to this full width.
  const deviceWidth = $derived(fullWidth);
  const slotXOffset = 0;

  // Container helper: compute slot x offsets and widths for child positioning
  const slotGeometry = $derived.by(() => {
    if (!device.slots?.length)
      return new SvelteMap<
        string,
        { x: number; width: number; y: number; height: number }
      >();

    const geometry = new SvelteMap<
      string,
      { x: number; width: number; y: number; height: number }
    >();
    const bayCount = device.slots.filter((s) => s.mountKind === "bay").length;
    const colW = bayCount > 0 ? deviceWidth / bayCount : deviceWidth;
    let cumulativeX = 0;

    for (const slot of device.slots) {
      if (slot.mountKind === "bay") {
        // Vertical card cage: 12 columns, each full container height.
        geometry.set(slot.id, {
          x: (slot.position?.col ?? 0) * colW,
          width: colW,
          y: 0,
          height: deviceHeight,
        });
        continue;
      }
      const widthFraction = slot.width_fraction ?? 1.0;
      const width = deviceWidth * widthFraction;
      geometry.set(slot.id, {
        x: cumulativeX,
        width,
        y: 0,
        height: deviceHeight,
      });
      cumulativeX += width;
    }

    return geometry;
  });

  // 选中的子模块最后绘制：SVG 没有 z-index，后绘制的元素天然盖在前面的兄弟节点上，
  // 这样紫色选中描边不会被右侧相邻模块压住。数据顺序仍以 containerChildDevices 为准。
  const renderedChildDevices = $derived.by(() => {
    const list = [...containerChildDevices];
    const index = list.findIndex(
      ({ placedDevice }) => placedDevice.id === selectedChildId,
    );
    if (index < 0) return list;
    const [selectedChild] = list.splice(index, 1);
    if (selectedChild) list.push(selectedChild);
    return list;
  });

  // Helper to get child device type from library
  function getChildDeviceType(slug: string): DeviceType | undefined {
    return deviceLibrary.find((d) => d.slug === slug);
  }

  /** Per-light states for an HD board card.
   *  Bound cards follow their telemetry link; unbound cards fall back to the
   *  card type's deterministic demo pattern so all four appearances are
   *  visible without a live data source. */
  function childLightStates(
    childId: string,
    slug: string,
    count: number,
  ): LightState[] {
    const bound = telemetry.bindings.some(
      (b) => b.asset_kind === "device" && b.asset_id === childId,
    );
    if (!bound) return demoLightStates(slug, count);
    const link = telemetry.runtimes[childId]?.state;
    const state: LightState =
      link === "error"
        ? "fault"
        : link === "connecting" || link === "degraded"
          ? "reconnecting"
          : "normal";
    return Array.from({ length: count }, () => state);
  }

  // Slot display name for a container child, falling back to the raw slot id
  // when the slot has no display name (mirrors EditPanelPosition's
  // containerContext.slotName precedence).
  function getSlotName(slotId: string | undefined): string {
    const slot = device.slots?.find((s) => s.id === slotId);
    return slot?.name ?? slotId ?? "Unknown";
  }

  // Calculate child device position within container
  // Position is 0-indexed from bottom of container, Y is SVG coordinate (origin at top)
  function getChildY(childPosition: number, childUHeight: number): number {
    return deviceHeight - (childPosition + childUHeight) * uHeight;
  }

  /**
   * 设备本体上的文字颜色：按背景亮度自适应，深底（如大电源 #23272e）
   * 用浅色字、浅底用深色字，避免同色系导致文字看不清。
   * 背景是 CSS 变量（无法解析亮度）时回退到主题 token。
   */
  function textOnColour(background: string | undefined | null): string {
    const fallback = "var(--colour-text-on-device, #ffffff)";
    if (!background || !/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(background.trim())) {
      return fallback;
    }
    try {
      const { r, g, b } = hexToRgb(background.trim());
      // 相对亮度 > 0.45 视为浅底，用深色字；否则用浅色字。
      return getRelativeLuminance(r, g, b) > 0.45 ? "#1a1d24" : "#f5f7fa";
    } catch {
      return fallback;
    }
  }

  // Calculate available width for centered text (accounting for icon areas)
  // Uses shared constants from text-sizing.ts for consistency with exports
  const textAvailableWidth = $derived(
    deviceWidth - DEVICE_LABEL_ICON_SPACE_LEFT - DEVICE_LABEL_ICON_SPACE_RIGHT,
  );

  // Fit display name to available width with auto-sizing
  const fittedLabel = $derived(
    fitTextToWidth(displayName, {
      maxFontSize: DEVICE_LABEL_MAX_FONT,
      minFontSize: DEVICE_LABEL_MIN_FONT,
      availableWidth: textAvailableWidth,
    }),
  );

  // Image overlay uses slightly smaller max font and full width (no icons in image mode)
  const fittedImageLabel = $derived(
    fitTextToWidth(displayName, {
      maxFontSize: DEVICE_LABEL_IMAGE_MAX_FONT,
      minFontSize: DEVICE_LABEL_MIN_FONT,
      availableWidth: deviceWidth - 16, // Small padding on edges
    }),
  );

  // Image dimensions extend past device rect for realistic appearance
  const imageX = $derived(showImage ? -IMAGE_OVERFLOW : 0);
  const imageWidth = $derived(
    showImage ? deviceWidth + IMAGE_OVERFLOW * 2 : deviceWidth,
  );

  // Unique clipPath ID for this device instance. $props.id() is per component
  // instance, so dual-view front/rear renders and same-type-same-U devices in
  // different racks can never collide (duplicate SVG ids clip with the wrong
  // geometry).
  const uid = $props.id();
  const clipId = `clip-${uid}`;

  // Detect if this device is a container (has slots)
  const isContainer = $derived(
    Array.isArray(device.slots) && device.slots.length > 0,
  );
  const isBayContainer = $derived(
    isContainer && (device.slots ?? []).some((s) => s.mountKind === "bay"),
  );

  // ---- HD 导轨架：电源支架 + DIN 轨道；器件按**实际宽度**自动排布（flex 行）----
  const isRailContainer = $derived(
    isContainer && (device.slots ?? []).some((s) => s.mountKind === "rail"),
  );

  const railLayout = $derived.by(() => {
    if (!isRailContainer) return null;
    const interiorMM =
      rackWidthMm && rackWidthMm > 0
        ? Math.max(0, rackWidthMm - HD_INTERIOR_INSET_MM)
        : 0;
    const mmToPx = interiorMM > 0 ? deviceWidth / interiorMM : 0;
    const items = containerChildDevices
      .map(({ placedDevice }) => {
        const spec = railDeviceSpec(
          getChildDeviceType(placedDevice.device_type),
        );
        return spec
          ? {
              id: placedDevice.id,
              spec,
              xStartMM: railXStartOf(placedDevice),
            }
          : null;
      })
      .filter(
        (item): item is {
          id: string;
          spec: RailDeviceSpec;
          xStartMM: number | undefined;
        } => !!item,
      );
    const layout = layoutRailItems(items, makeRailSpec(interiorMM));
    return { ...layout, mmToPx };
  });

  // ---- HD 板卡坞 2D 版式（还原参考 SVG）----
  // 标题写在上方标题带里；每列顶部留一条编号带，板卡从编号带下方开始画，
  // 因此插卡永远不会盖住槽位编号；卡片按固定物理宽度居中，不随列宽变胖。
  const pxPerMm = $derived(
    rackWidthMm && rackWidthMm > 0 ? rackWidth / rackWidthMm : 0,
  );

  const bayLayout = $derived.by(() => {
    if (!isBayContainer) return null;
    const pad = Math.min(4, deviceWidth * 0.012);
    const headerH = Math.min(
      16,
      Math.max(10, deviceHeight * HD_BAY_HEADER_RATIO),
    );
    const cellTop = headerH + 1;
    // 子设备名称已迁到左侧标注列，坞体不再留底部标签带。
    const cellBottom = deviceHeight - pad - 1;
    const cellH = Math.max(8, cellBottom - cellTop);
    const numBand = Math.min(
      16,
      Math.max(8, cellH * HD_BAY_NUMBER_BAND_RATIO),
    );
    const cardTop = cellTop + numBand;
    const cardH = Math.max(6, cellBottom - cardTop - 1);
    return {
      pad,
      headerH,
      cellTop,
      cellH,
      numBand,
      cardTop,
      cardH,
    };
  });

  // Aria label for accessibility - includes container hierarchy for child devices
  const ariaLabel = $derived.by(() => {
    const base = `${displayName}, ${device.u_height}U ${device.category}`;

    // Convey the device image and the face shown: the SVG <image> has no native
    // accessible name, so the device button announces it instead.
    const imageState = showImage
      ? `, showing ${currentFace} image`
      : showImagePlaceholder
        ? `, ${currentFace} image loading`
        : "";

    const rearState =
      isRearTreatment && !showImage && !showImagePlaceholder ? ", rear" : "";

    // Rack-level device: standard announcement
    return `${base} at U${positionHuman}${imageState}${rearState}${selected ? ", selected" : ""}`;
  });

  // Handle keyboard activation (Enter/Space to select, Tab to enter container)
  function handleKeyDown(event: KeyboardEvent) {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      event.stopPropagation();
      onselect?.(
        new CustomEvent("select", {
          detail: {
            deviceId: placedDeviceId,
            slug: device.slug,
            position,
            face: currentFace,
          },
        }),
      );
    }

    // Tab into container slots when container is selected
    if (event.key === "Tab" && !event.shiftKey && isContainer && selected) {
      // Focus first slot within this device group
      const firstSlot = groupElement?.querySelector("[data-slot-id]");
      if (firstSlot instanceof SVGElement) {
        // Only prevent default if we found a focusable slot to avoid keyboard trap
        event.preventDefault();
        (firstSlot as unknown as HTMLElement).focus();
      }
    }
  }

  // Pointer Events for unified mouse/touch handling (fixes Safari foreignObject bug #397)
  // ---- 容器子设备（HD 板卡等）的拖拽 ----
  // 子设备要能像普通模块一样被拖到别的卡槽：走与父设备同一套
  // rackula:dragmove / dragend 事件 + setCurrentDragData，落点由
  // rack-drop-handlers 的 container-drop 分支处理（先放新槽、再删源）。
  // 监听挂在 document 上而不是子元素上：拖动时指针会离开卡片落到别的槽位，
  // 依赖 SVG <g> 的指针捕获并不可靠。
  let childDragCleanup: (() => void) | null = null;

  function handleChildPointerDown(
    event: PointerEvent,
    child: PlacedDevice,
    childType: DeviceType,
    originalIndex: number,
  ): void {
    if (!event.isPrimary) return;
    // Middle mouse is reserved for canvas panning; never start device selection/drag.
    if (event.pointerType === "mouse" && event.button !== 0) return;
    event.stopPropagation();
    childDragCleanup?.();

    const startX = event.clientX;
    const startY = event.clientY;
    let dragging = false;

    const onMove = (moveEvent: PointerEvent) => {
      if (!dragging) {
        if (
          Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) <
          DRAG_THRESHOLD
        ) {
          return;
        }
        dragging = true;
        setCurrentDragData(
          createRackDeviceDragData(childType, rackId, originalIndex),
        );
        showDragTooltip(childType, moveEvent.clientX, moveEvent.clientY);
        ondragstartProp?.(
          new CustomEvent("dragstart", {
            detail: { rackId, deviceIndex: originalIndex },
          }),
        );
      }
      updateDragTooltipPosition(moveEvent.clientX, moveEvent.clientY);
      document.dispatchEvent(
        new CustomEvent("rackula:dragmove", {
          detail: {
            clientX: moveEvent.clientX,
            clientY: moveEvent.clientY,
            device: childType,
            rackId,
            deviceIndex: originalIndex,
          },
        }),
      );
    };

    const finish = (commit: boolean) => {
      document.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerup", onUp);
      document.removeEventListener("pointercancel", onCancel);
      childDragCleanup = null;
      if (!dragging) return;
      if (commit) {
        document.dispatchEvent(
          new CustomEvent("rackula:dragend", {
            detail: {
              clientX: lastX,
              clientY: lastY,
              device: childType,
              rackId,
              deviceIndex: originalIndex,
            },
          }),
        );
      } else {
        document.dispatchEvent(new CustomEvent("rackula:dragcancel"));
      }
      setCurrentDragData(null);
      hideDragTooltip();
      ondragendProp?.();
    };

    let lastX = startX;
    let lastY = startY;
    const onUp = (upEvent: PointerEvent) => {
      lastX = upEvent.clientX;
      lastY = upEvent.clientY;
      finish(true);
    };
    const onCancel = () => finish(false);

    document.addEventListener("pointermove", onMove);
    document.addEventListener("pointerup", onUp);
    document.addEventListener("pointercancel", onCancel);
    childDragCleanup = () => finish(false);
    void child;
  }

  function handlePointerDown(event: PointerEvent) {
    // Only handle primary pointer (left mouse button or first touch)
    if (!event.isPrimary) return;
    // Middle mouse is reserved for canvas panning; never start device selection/drag.
    if (event.pointerType === "mouse" && event.button !== 0) return;

    // Don't interfere with port clicks
    const target = event.target as Element;
    if (target.closest(".port-indicators")) return;

    event.stopPropagation();
    event.preventDefault(); // Prevent Safari text selection during drag

    // Record starting position for click vs drag detection
    pointerStartPos = { x: event.clientX, y: event.clientY };
    pointerState = "pressing";
    activePointerId = event.pointerId;
    longPressFired = false;

    // Capture pointer to receive events even if cursor leaves element
    // Note: setPointerCapture may not exist in test environments (happy-dom)
    // Safari 18.x fix #411: Capture on the rect element (has explicit geometry)
    if (rectElement?.setPointerCapture) {
      rectElement.setPointerCapture(event.pointerId);
    }
  }

  function handlePointerMove(event: PointerEvent) {
    // Only track the pointer we started with
    if (event.pointerId !== activePointerId) return;
    if (!pointerStartPos) return;

    if (pointerState === "pressing") {
      // Check if we've moved beyond the drag threshold
      const distance = Math.hypot(
        event.clientX - pointerStartPos.x,
        event.clientY - pointerStartPos.y,
      );

      if (distance >= DRAG_THRESHOLD) {
        // Transition to dragging state
        pointerState = "dragging";
        isDragging = true;

        // Set up drag data for drop handling
        const dragData = createRackDeviceDragData(device, rackId, deviceIndex);
        setCurrentDragData(dragData);

        // Show drag tooltip at cursor position
        showDragTooltip(device, event.clientX, event.clientY);

        ondragstartProp?.(
          new CustomEvent("dragstart", { detail: { rackId, deviceIndex } }),
        );
      }
    }

    if (pointerState === "dragging") {
      // Update drag tooltip position
      updateDragTooltipPosition(event.clientX, event.clientY);

      // Dispatch pointermove to document for Rack to track drop position
      // The Rack listens for this via document-level handler
      document.dispatchEvent(
        new CustomEvent("rackula:dragmove", {
          detail: {
            clientX: event.clientX,
            clientY: event.clientY,
            device,
            rackId,
            deviceIndex,
          },
        }),
      );
    }
  }

  function handlePointerUp(event: PointerEvent) {
    if (event.pointerId !== activePointerId) return;

    // Release pointer capture (may not exist in test environments)
    // Exception is safe to ignore: releasePointerCapture throws if the pointer
    // was already released (e.g., by pointercancel or browser gesture handling).
    // This is a normal race condition, not an error condition.
    // Safari 18.x fix #411: Release on the rect element (has explicit geometry)
    if (rectElement?.releasePointerCapture && activePointerId !== null) {
      try {
        rectElement.releasePointerCapture(activePointerId);
      } catch {
        // Already released - safe to ignore
      }
    }

    if (pointerState === "pressing") {
      // No significant movement - this is a click
      event.stopPropagation();
      // Long-press already fired its own haptic, so skip the tap haptic to
      // avoid a double vibration when the press completes as a long-press.
      if (event.pointerType === "touch" && !longPressFired) {
        hapticTap();
      }
      // Placement mode owns this gesture (#2990): a tap while a device is
      // armed for placement completes/attempts placement via the rack-level
      // handler, so selecting the tapped device (and opening its editor)
      // here would contradict the still-armed "Placing" banner.
      if (!placementStore.isPlacing) {
        onselect?.(
          new CustomEvent("select", {
            detail: {
              deviceId: placedDeviceId,
              slug: device.slug,
              position,
              face: currentFace,
            },
          }),
        );
      }
    } else if (pointerState === "dragging") {
      // Complete the drag operation
      document.dispatchEvent(
        new CustomEvent("rackula:dragend", {
          detail: {
            clientX: event.clientX,
            clientY: event.clientY,
            device,
            rackId,
            deviceIndex,
          },
        }),
      );

      setCurrentDragData(null);
      isDragging = false;
      hideDragTooltip();
      ondragendProp?.();
    }

    // Reset state
    pointerState = "idle";
    pointerStartPos = null;
    activePointerId = null;
  }

  function handlePointerCancel(event: PointerEvent) {
    if (event.pointerId !== activePointerId) return;
    cancelActiveDrag();
  }

  // Shared reset path for a pointercancel and an Escape-cancel (#2935): both
  // abort an in-progress drag the same way, restoring pre-drag state without
  // committing a move. Escape can fire while the pointer is still physically
  // down, so it also releases capture that a real pointercancel/pointerup
  // would already have released.
  function cancelActiveDrag() {
    if (rectElement?.releasePointerCapture && activePointerId !== null) {
      try {
        rectElement.releasePointerCapture(activePointerId);
      } catch {
        // Already released - safe to ignore
      }
    }

    if (pointerState === "dragging") {
      // Tell every Rack listening for the pointer-drag events (Safari #397
      // workaround, see rack-pointer-drag.ts) to drop its local preview/hover
      // state without resolving a drop (#2935).
      document.dispatchEvent(new CustomEvent("rackula:dragcancel"));
      setCurrentDragData(null);
      isDragging = false;
      hideDragTooltip();
      ondragendProp?.();
    }

    // Reset state
    pointerState = "idle";
    pointerStartPos = null;
    activePointerId = null;
  }

  // Escape-to-cancel (#2935): a window Escape handler active only while this
  // device is being dragged, so it does not interfere with unrelated Escape
  // presses (e.g. clearing selection).
  $effect(() => {
    if (!isDragging) return;

    function handleWindowKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      cancelActiveDrag();
    }

    window.addEventListener("keydown", handleWindowKeyDown);
    return () => window.removeEventListener("keydown", handleWindowKeyDown);
  });

  function openDeviceContextMenu(x: number, y: number) {
    // If context menu handler is provided, use it; otherwise fall back to duplicate
    if (oncontextmenuopen) {
      oncontextmenuopen(
        new CustomEvent("contextmenuopen", {
          detail: {
            rackId,
            deviceIndex,
            x,
            y,
          },
        }),
      );
      return;
    }

    // Fallback to legacy duplicate behavior
    onduplicate?.(
      new CustomEvent("duplicate", { detail: { rackId, deviceIndex } }),
    );
  }

  // Long-press handler for mobile/tablet (zooms view to the pressed device)
  function handleLongPress() {
    if (!longPressPoint) return;

    longPressFired = true;
    hapticTap();
    longPressPoint = null;

    const rack = layoutStore.getRackById(rackId);
    if (rack) {
      canvasStore.zoomToDevice(rack, deviceIndex, layoutStore.device_types);
    }
  }

  // Context menu handler (right-click) - opens device context menu, unless
  // connection-creation mode is armed (#1932), in which case right-click
  // cancels the mode instead (mirrors Escape). Ports render inside this
  // device's own <g>, so a right-click on a port also reaches this handler.
  function handleContextMenu(event: MouseEvent) {
    event.preventDefault();
    event.stopPropagation();
    if (connectionCreationStore.isCreating) {
      connectionCreationStore.cancelConnection();
      return;
    }
    // Use element bounds as fallback when clientX/Y are outside the device
    // (panzoom transforms can distort coordinates for half-width devices)
    let x = event.clientX;
    let y = event.clientY;
    if (groupElement) {
      const rect = groupElement.getBoundingClientRect();
      if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) {
        x = rect.left + rect.width / 2;
        y = rect.top + rect.height / 2;
      }
    }
    openDeviceContextMenu(x, y);
  }

  // Set up long-press gesture on mobile (reactive to viewport changes)
  $effect(() => {
    if (viewportStore.isMobile && groupElement) {
      const cleanup = useLongPress(groupElement, handleLongPress, {
        onStart: (x, y) => {
          longPressPoint = { x, y };
        },
        onCancel: () => {
          longPressPoint = null;
        },
      });
      return cleanup;
    }
  });
</script>

<g
  bind:this={groupElement}
  data-device-id={device.slug}
  data-device-uuid={placedDeviceId}
  data-device-face={currentFace}
  data-device-position={position}
  data-testid="rack-device"
  transform="translate({RAIL_WIDTH + slotXOffset}, {prefersReducedMotion.current
    ? yPosition
    : yMotion.current})"
  class="rack-device"
  class:selected
  class:dragging={isDragging}
  role="button"
  tabindex="0"
  aria-label={ariaLabel}
  aria-pressed={selected}
  onclick={(e) => {
    // Placement mode owns this gesture (#2990 follow-up): stopping
    // propagation unconditionally here swallowed the click before it ever
    // reached Rack.svelte's rack-level handleClick -> handlePlacementClick
    // path, so a click on an occupied device's body while armed for
    // placement was a silent no-op (no "Can't place device here" toast, no
    // retry cue). Outside placement mode, keep stopping propagation so a
    // device click doesn't also bubble into rack-level selection.
    if (!placementStore.isPlacing) e.stopPropagation();
  }}
  oncontextmenu={handleContextMenu}
  onkeydown={handleKeyDown}
>
  <!-- Device rectangle with pointer events (Safari 18.x fix #411)
       Using explicit geometry rect for pointer events instead of <g> element
       because Safari 18.x doesn't properly compute hit areas on transformed <g> elements -->
  <rect
    bind:this={rectElement}
    data-testid="rack-device-hitbox"
    class="device-rect"
    class:rear-muted={isRearMuted}
    x="0"
    y="0"
    width={deviceWidth}
    height={deviceHeight}
    fill={effectiveColour}
    rx="2"
    ry="2"
    role="presentation"
    aria-hidden="true"
    onpointerdown={handlePointerDown}
    onpointermove={handlePointerMove}
    onpointerup={handlePointerUp}
    onpointercancel={handlePointerCancel}
  />

  <!-- Selection outline -->
  {#if selected}
    <rect
      class="device-selection"
      x="1"
      y="1"
      width={deviceWidth - 2}
      height={deviceHeight - 2}
      rx="2"
      ry="2"
    />
  {/if}

  <!-- Device content: Image, loading placeholder, or Label -->
  {#if showImage}
    <!-- ClipPath for rounded corners on device image -->
    <defs>
      <clipPath id={clipId}>
        <rect
          x={imageX}
          y="0"
          width={imageWidth}
          height={deviceHeight}
          rx="2"
          ry="2"
        />
      </clipPath>
    </defs>
    <!-- Device image: extends past rack rails for realistic front-mounting
         appearance. Keyed on the URL so the fade-in animation re-fires when a
         freshly fetched image replaces a placeholder. The fade is a CSS
         animation, so the global prefers-reduced-motion reset disables it. -->
    {#key deviceImageUrl}
      <image
        class="device-image"
        x={imageX}
        y="0"
        width={imageWidth}
        height={deviceHeight}
        href={deviceImageUrl}
        preserveAspectRatio="xMidYMid slice"
        clip-path="url(#{clipId})"
        role="img"
        aria-label={imageAccessibleName}
      />
    {/key}
    <!-- Label overlay when showLabelsOnImages is true
         Safari 18.x fix #420: Use SVG-native component instead of foreignObject
         to avoid transform inheritance bug -->
    {#if showLabelsOnImages}
      <LabelOverlaySVG
        text={fittedImageLabel.text}
        fontSize={fittedImageLabel.fontSize}
        width={deviceWidth}
        height={deviceHeight}
      />
    {/if}
  {:else if showImagePlaceholder}
    <!-- A custom image is expected here but not yet in the store (still loading,
         or its fetch failed and will retry on the next reopen). Show a quiet
         placeholder over the device rect rather than a blank cell or a broken
         image. The device button's aria-label announces the loading state. -->
    <rect
      class="device-image-placeholder"
      x="0"
      y="0"
      width={deviceWidth}
      height={deviceHeight}
      rx="2"
      ry="2"
      role="presentation"
      aria-hidden="true"
    />
    {#if deviceHeight >= 22}
      <CategoryIconSVG
        category={device.category}
        size={14}
        x={(deviceWidth - 14) / 2}
        y={(deviceHeight - 14) / 2}
      />
    {/if}
  {:else if !isBayContainer}
    <!-- Device name (centered, auto-sized). Bay frames draw their title in the
         header band above the slot well instead, so it never sits on a card. -->
    <text
      class="device-name"
      x={deviceWidth / 2}
      y={deviceHeight / 2}
      dominant-baseline="middle"
      text-anchor="middle"
      style="font-size: {fittedLabel.fontSize}px"
    >
      {fittedLabel.text}
    </text>

    <!-- Category icon (vertically centered)
         Safari 18.x fix #411: Use SVG-native component instead of foreignObject
         to avoid transform inheritance bug -->
    {#if deviceHeight >= 22}
      <CategoryIconSVG
        category={device.category}
        size={14}
        x={8}
        y={(deviceHeight - 14) / 2}
      />
    {/if}
  {/if}

  <!-- Rear affordance: marks this as the back of a full-depth device. -->
  {#if isRearTreatment}
    <text
      class="rear-badge"
      x={deviceWidth - 4}
      y="10"
      text-anchor="end"
      aria-hidden="true"
    >
      REAR
    </text>
  {/if}

  <!-- Port indicators (rendered after device content) -->
  {#if device.interfaces?.length}
    <PortIndicators
      interfaces={device.interfaces}
      {ports}
      {deviceWidth}
      {deviceHeight}
      {rackView}
      {onPortClick}
    />
  {/if}

  <!-- HD board cage: title above the well, slot numbers in their own band, and
       vacancy hints in the card area — always visible so the layout reads like
       the reference diagram (01..12, "空" in unfilled columns). -->
  {#if isBayContainer && bayLayout}
    <g class="bay-slot-hints" role="presentation">
      <text
        class="bay-title"
        x={deviceWidth / 2}
        y={bayLayout.headerH / 2}
        text-anchor="middle"
        dominant-baseline="middle"
      >{displayName}</text>
      <!-- recessed card well: inset from the frame edge, dark slots with
           a visible border so the cage reads like the reference diagram -->
      <rect
        class="bay-well-frame"
        x={bayLayout.pad}
        y={bayLayout.cellTop}
        width={deviceWidth - bayLayout.pad * 2}
        height={bayLayout.cellH}
        rx="3"
      />
      {#each device.slots ?? [] as slot, si (slot.id)}
        {@const geo = slotGeometry.get(slot.id)}
        {#if geo}
          <rect
            class="bay-well-cell"
            x={geo.x + 0.5}
            y={bayLayout.cellTop}
            width={Math.max(1, geo.width - 1)}
            height={bayLayout.cellH}
            rx="2"
          />
          <text
            class="bay-slot-number"
            x={geo.x + geo.width / 2}
            y={bayLayout.cellTop + bayLayout.numBand * 0.68}
            text-anchor="middle"
            font-size={Math.min(10, bayLayout.numBand * 0.7)}
          >{String(si + 1).padStart(2, "0")}</text>
        {/if}
      {/each}
      <!-- 子设备名 / 空槽「未插入」统一由左侧 AnnotationColumn 绘制，坞体本体不再画标签带。 -->
    </g>
  {/if}

  <!-- HD 导轨架：电源支架（蓝色安装板）+ DIN 轨道。器件按实际宽度排在轨道上，
       位置由 utils/hd-rail.ts 推导（相对导轨的毫米坐标 → 像素）。 -->
  {#if isRailContainer && railLayout}
    {@const railH = Math.max(3, 35 * railLayout.mmToPx)}
    {@const marginPx = railLayout.spec.marginEndMM * railLayout.mmToPx}
    {@const railLabelH = Math.max(8, Math.min(15, deviceHeight * 0.16))}
    <g class="rail-frame" role="presentation">
      <rect
        class="rail-plate"
        x="1"
        y="1"
        width={deviceWidth - 2}
        height={deviceHeight - 2}
        rx="2"
      />
      <!-- 导轨架文字标签：架体顶部标题带（与板卡坞标题带同一位置语义） -->
      <rect
        class="rail-label-band"
        x="1"
        y="1"
        width={deviceWidth - 2}
        height={railLabelH}
        rx="2"
      />
      <text
        class="rail-label-text"
        x={deviceWidth / 2}
        y={1 + railLabelH * 0.72}
        text-anchor="middle"
        font-size={Math.max(7, Math.min(11, railLabelH * 0.72))}
      >{deviceName}</text>
      <rect
        class="rail-din"
        x={marginPx}
        y={deviceHeight / 2 - railH / 2}
        width={Math.max(2, deviceWidth - marginPx * 2)}
        height={railH}
        rx="1"
      />
      <rect
        class="rail-din-slot"
        x={marginPx}
        y={deviceHeight / 2 - railH * 0.18}
        width={Math.max(2, deviceWidth - marginPx * 2)}
        height={railH * 0.36}
      />
      {#if railLayout.overflow}
        <text
          class="rail-overflow"
          x={deviceWidth / 2}
          y={railLabelH + 8}
          text-anchor="middle"
        >超出导轨 {Math.round(railLayout.overflowMM)}mm</text>
      {/if}
      <!-- 拖拽预览：按器件实际宽度画出落点，并标出宽度 / 起始坐标；放不下时标红 -->
      {#if isDragOverContainer && railDropPreview}
        {@const ghostX = railDropPreview.xStartMM * railLayout.mmToPx}
        {@const ghostW = Math.max(1.5, railDropPreview.widthMM * railLayout.mmToPx)}
        {@const ghostH = Math.max(
          4,
          Math.min(
            deviceHeight - 2,
            railDropPreview.heightMM * railLayout.mmToPx,
          ),
        )}
        <rect
          class="rail-ghost"
          class:invalid={!railDropPreview.fits}
          x={ghostX}
          y={(deviceHeight - ghostH) / 2}
          width={ghostW}
          height={ghostH}
          rx="1.5"
        />
        <text
          class="rail-ghost-label"
          class:invalid={!railDropPreview.fits}
          x="3"
          y={railLabelH + 8}
          text-anchor="start"
        >{railDropPreview.fits
          ? `宽 ${Math.round(railDropPreview.widthMM)}mm · 起点 ${Math.round(railDropPreview.xStartMM)}mm`
          : `放不下：需要 ${Math.round(railDropPreview.widthMM)}mm`}</text>
      {/if}
    </g>
  {/if}

  <!-- Container slot grid (shown when selected OR during drag-over). Bay frames
       sit below the title band, so the overlay is offset and shortened to
       match the cells drawn above. Rails have no cell grid at all: what fits is
       decided by device widths, so nothing is drawn here. -->
  {#if isContainer && !isRailContainer && (selected || isDragOverContainer)}
    <g transform="translate(0, {bayLayout ? bayLayout.cellTop : 0})">
      <ContainerSlots
        containerType={device}
        containerWidth={deviceWidth}
        containerHeight={bayLayout ? bayLayout.cellH : deviceHeight}
        selectedSlotId={null}
        dropTargetSlotId={isDragOverContainer ? dragTargetSlotId : null}
        isValidDropTarget={isDragTargetValid}
      />
    </g>
  {/if}

  <!-- Container children: devices placed inside this container's slots -->
  {#if isContainer && containerChildDevices.length > 0}
    <g class="container-children">
      {#each renderedChildDevices as { placedDevice: child, originalIndex } (child.id)}
        {@const childType = getChildDeviceType(child.device_type)}
        {@const slotGeo = child.slot_id
          ? slotGeometry.get(child.slot_id)
          : undefined}
        {@const railItem = railLayout?.items.find((i) => i.id === child.id)}
        {#if childType && (railItem || slotGeo)}
          {@const isBayCard =
            child.device_type.startsWith("hd-card-") &&
            device.slots?.some((s) => s.mountKind === "bay")}
          {@const bay = isBayCard ? bayLayout : null}
          {@const childHeight = railItem
            ? railItem.spec.hMM * (railLayout?.mmToPx ?? 0)
            : bay
              ? bay.cardH
              : childType.u_height * uHeight}
          {@const childY = railItem
            ? (deviceHeight - childHeight) / 2
            : bay
              ? bay.cardTop
              : getChildY(child.position, childType.u_height)}
          {@const childWidth = railItem
            ? railItem.spec.wMM * (railLayout?.mmToPx ?? 0)
            : (slotGeo?.width ?? 0)}
          {@const childX = railItem
            ? railItem.xStartMM * (railLayout?.mmToPx ?? 0)
            : (slotGeo?.x ?? 0)}
          <!-- 板卡宽度固定（物理尺寸换算成像素），在列内居中；列很窄时按列宽夹紧 -->
          {@const cardW = bay ? hdCardWidthPx(childWidth, pxPerMm) : childWidth - 4}
          {@const cardX = bay ? (childWidth - cardW) / 2 : 2}
          <!-- 导轨器件：本体就是它的实际宽高，不内缩 -->
          {@const rectX = railItem ? 0 : cardX}
          {@const rectW = railItem ? childWidth : cardW}
          {@const rectY = railItem || isBayCard ? 0 : 1}
          {@const rectH = railItem || isBayCard ? childHeight : childHeight - 2}
          {@const childColour =
            child.colour_override ??
            // 老布局里板卡类型 colour 还是统一的 other 色；
            // 这里按型号兜底，保证不同板卡一眼能分清，用户手动覆盖仍优先。
            (isBayCard
              ? (findBoardCardType(child.device_type)?.colour ?? childType.colour)
              : childType.colour) ??
            "var(--colour-device-default)"}
          {@const childName = child.name ?? childType.model ?? childType.slug}
          {@const isChildSelected = selectedChildId === child.id}
          {@const slotName = getSlotName(child.slot_id)}
          {@const simCapability = simCapabilityOf(childType, child.device_type)}
          {@const simState = simStateOf(child)}
          {@const isRemovedCard = isBayCard && cardIsRemoved(child)}
          {@const simAction = simActionLabel(simCapability, simState)}
          {@const childAriaLabel = `${childName}, ${childType.u_height}U ${childType.category} in ${slotName} of ${displayName} at U${positionHuman}${simAction ? `, ${simAction}` : ""}`}
          <g
            class="container-child"
            class:selected={isChildSelected}
            class:removed={isRemovedCard}
            data-device-uuid={child.id}
            data-device-face={currentFace}
            data-container-child="true"
            transform="translate({childX}, {childY})"
            role="button"
            tabindex="0"
            aria-label={childAriaLabel}
            onclick={(e) => {
              e.stopPropagation();
              onchildselect?.(
                new CustomEvent("childselect", {
                  detail: {
                    deviceId: child.id,
                    slug: child.device_type,
                    position: child.position,
                    face: currentFace,
                  },
                }),
              );
            }}
            onpointerdown={(e) =>
              handleChildPointerDown(e, child, childType, originalIndex)}
            onkeydown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                e.stopPropagation();
                onchildselect?.(
                  new CustomEvent("childselect", {
                    detail: {
                      deviceId: child.id,
                      slug: child.device_type,
                      position: child.position,
                      face: currentFace,
                    },
                  }),
                );
              }
            }}
          >
            <!-- Child device rectangle. HD cards sit inside the card area of
                 their column (below the number band) at a fixed width, so they
                 never cover the slot number nor spill into a neighbour column;
                 non-HD children keep the original geometry. -->
            <rect
              class="child-device-rect"
              class:card-inset={isBayCard}
              x={rectX}
              y={rectY}
              width={rectW}
              height={rectH}
              fill={childColour}
              rx="2"
              ry="2"
            />
            <!-- HD board-card light array: one dot per labelled light, colour
                 driven by the card's own telemetry binding (demo pattern when
                 unbound, so every state is visible). -->
            {#if isBayCard && !isRemovedCard}
              {@const board = findBoardCardType(child.device_type)}
              {#if board}
                {@const lampStates = childLightStates(child.id, child.device_type, board.lights.length)}
                <g class="card-lights" role="img" aria-label="{board.lights.length} 个指示灯">
                  {#each board.lights as lamp, li (lamp.id)}
                    {@const lampState = lampStates[li] ?? "offline"}
                    <circle
                      class="card-lamp {lampState}"
                      cx={cardX + cardW - 2.5}
                      cy={4 + li * 4}
                      r={Math.min(1.6, cardW * 0.08)}
                      fill={lightColourHex(lampState)}
                      opacity={lampState === "offline" ? 0.45 : 1}
                    >
                      <title>{lamp.label}</title>
                    </circle>
                  {/each}
                </g>
              {/if}
            {/if}
            <!-- Selection highlight -->
            {#if isChildSelected}
              {#if isBayCard}
                <rect
                  class="child-selection-highlight card-selected"
                  x={cardX - 1}
                  y={-1}
                  width={cardW + 2}
                  height={childHeight + 2}
                  fill="none"
                  rx="3"
                  ry="3"
                />
              {:else}
                <rect
                  class="child-selection-highlight"
                  x={rectX - 1}
                  y={rectY - 1}
                  width={rectW + 2}
                  height={rectH + 2}
                  fill="none"
                  stroke="var(--colour-selection)"
                  stroke-width="2"
                  rx="3"
                  ry="3"
                />
              {/if}
            {/if}
            <!-- HD 板卡恢复卡面逐字竖排型号；左侧标注列只承担槽位清单，
                 不再用坞体底部横排文字替代板卡身份标识。 -->
            {#if isBayCard && isRemovedCard}
              <text
                class="child-device-label card-removed-label"
                x={cardX + cardW / 2}
                y={childHeight / 2}
                text-anchor="middle"
                dominant-baseline="middle"
                font-size={Math.max(4, Math.min(9, cardW * 0.28))}
                fill={textOnColour(childColour)}
              >已拔出</text>
            {:else if isBayCard}
              {@const cardGlyphs = Array.from(childName).filter((ch) => ch !== " ")}
              {@const cardLineH = Math.max(3.2, Math.min(9, (childHeight - 4) / Math.max(cardGlyphs.length, 1)))}
              {@const cardFont = Math.max(3, Math.min(cardLineH * 0.9, cardW * 0.7, 9))}
              <text
                class="child-device-label card-vertical-label"
                x={cardX + cardW / 2}
                y={Math.max(cardFont, (childHeight - cardLineH * (cardGlyphs.length - 1)) / 2)}
                text-anchor="middle"
                font-size={cardFont}
                fill={textOnColour(childColour)}
              >
                {#each cardGlyphs as glyph, gi (gi)}
                  <tspan x={cardX + cardW / 2} dy={gi === 0 ? 0 : cardLineH}>{glyph}</tspan>
                {/each}
              </text>
            {:else if railItem}
              <!-- 导轨器件必须显示名字：宽得下就横排，窄（如空开 35.9mm）就逐字竖排 -->
              {@const railGlyphs = Array.from(childName).filter((ch) => ch !== " ")}
              {#if rectW >= 30 && railGlyphs.length <= 4}
                <text
                  class="child-device-label"
                  x={rectW / 2}
                  y={rectH / 2}
                  text-anchor="middle"
                  dominant-baseline="middle"
                  font-size={Math.min(11, rectW * 0.28, rectH * 0.4)}
                  fill={textOnColour(childColour)}
                >{railGlyphs.join("")}</text>
              {:else}
                {@const railLineH = Math.max(3.4, Math.min(9, (rectH - 3) / Math.max(railGlyphs.length, 1)))}
                {@const railFont = Math.max(3, Math.min(railLineH * 0.9, rectW * 0.8, 9))}
                <text
                  class="child-device-label rail-vertical-label"
                  x={rectW / 2}
                  y={Math.max(railFont, (rectH - railLineH * (railGlyphs.length - 1)) / 2)}
                  text-anchor="middle"
                  font-size={railFont}
                  fill={textOnColour(childColour)}
                >
                  {#each railGlyphs as glyph, gi (gi)}
                    <tspan x={rectW / 2} dy={gi === 0 ? 0 : railLineH}>{glyph}</tspan>
                  {/each}
                </text>
              {/if}
            {:else}
              <text
                class="child-device-label"
                x={childWidth / 2}
                y={childHeight / 2}
                text-anchor="middle"
                dominant-baseline="middle"
                font-size={Math.min(11, childHeight * 0.6)}
                fill={textOnColour(childColour)}
              >
                {childName.length > 12 ? childName.slice(0, 10) + "…" : childName}
              </text>
            {/if}
            {#if simCapability === "switch"}
              <circle
                class="sim-state-dot {simState.on === false ? 'off' : 'on'}"
                cx={rectW - 3}
                cy={3}
                r={2.2}
              >
                <title>{simStateLabel(simCapability, simState) ?? ""}</title>
              </circle>
            {/if}
          </g>
        {/if}
        {/each}
      </g>
    {/if}

  <!-- 数据绑定状态指示灯：右下角，仅已绑定设备显示，颜色随链路状态变化 -->
  {#if isBound}
    <g
      class="binding-badge"
      transform="translate({Math.max(deviceWidth - 5, 6)}, {Math.max(deviceHeight - 5, 6)})"
      role="img"
      aria-label="已绑定数据源"
    >
      <circle class="binding-ring" r="4.6" />
      <circle class="binding-dot {dotState}" r="3" />
    </g>
  {/if}
  </g>

<style>
  .rack-device {
    /* Enable GPU-accelerated filter animations */
    will-change: filter;
    transition: filter var(--anim-drag-settle, 0.15s) ease-out;
  }

  .rack-device.dragging {
    opacity: 0.7;
    /* Drop shadow provides visual feedback during drag.
		   Note: CSS transform: scale() is NOT used here because SVG <g> elements
		   with existing transform="translate()" attributes will have their
		   CSS transform-origin calculated incorrectly, causing a visual position
		   jump when dragging starts. See Issue #5. */
    filter: drop-shadow(0 4px 8px rgba(0, 0, 0, 0.4));
  }

  /* Hover state: subtle lift before dragging */
  .rack-device:hover:not(.dragging) {
    filter: drop-shadow(0 2px 4px rgba(0, 0, 0, 0.2));
  }

  /* Touch behavior for interactive SVG group
     Safari 18.x fix #411: cursor moved to .device-rect for proper hit area */
  .rack-device {
    /* iOS Safari fixes (#232):
       - Disable Safari's default callout/context menu on long press
       - Prevent text selection during touch gestures
       - Allow pan/pinch zoom but disable double-tap zoom delay */
    -webkit-touch-callout: none;
    -webkit-user-select: none;
    user-select: none;
    touch-action: manipulation;
  }

  /* Focus styling for keyboard navigation */
  .rack-device:focus {
    outline: none;
  }

  .rack-device:focus .device-rect,
  .rack-device:focus-within .device-rect {
    stroke: var(--colour-selection);
    stroke-width: 2;
  }

  /* Focus-visible for keyboard-only focus indication */
  .rack-device:focus-visible .device-rect {
    stroke: var(--colour-selection);
    stroke-width: 2;
  }

  .device-rect {
    stroke: rgba(0, 0, 0, 0.2);
    stroke-width: 1;
    /* Safari 18.x fix #411: cursor on rect element for proper hit area */
    cursor: grab;
  }

  .rack-device:active .device-rect,
  .rack-device.dragging .device-rect {
    cursor: grabbing;
  }

  .device-selection {
    fill: none;
    stroke: var(--colour-selection);
    stroke-width: 2;
    pointer-events: none;
    animation: selection-settle 120ms ease-out;
  }

  /* One-shot settle when the selection rect mounts. No `to` block: the
     animation ends on the computed stroke-width (2 desktop, 3 small screens).
     The global prefers-reduced-motion reset collapses the duration. */
  @keyframes selection-settle {
    from {
      stroke-opacity: 0;
      stroke-width: 4;
    }
  }

  @media (max-width: 430px) {
    .device-selection {
      stroke-width: 3;
    }
  }

  .device-name {
    fill: var(--neutral-50);
    font-size: var(--font-size-device, 13px);
    font-family: var(--font-family, system-ui, sans-serif);
    font-weight: 500;
    text-shadow: 0 1px 2px rgba(0, 0, 0, 0.5);
    pointer-events: none;
    user-select: none;
  }

  .device-rect.rear-muted {
    /* Desaturate and darken the back of a full-depth device so it reads as the
       rear, not a duplicate of the front. Initial values; the frontend-design
       pass tunes these against the design tokens. */
    filter: saturate(0.45) brightness(0.82);
  }

  .rear-badge {
    fill: var(--neutral-50);
    font-size: 8px;
    font-weight: 600;
    letter-spacing: 0.06em;
    opacity: 0.85;
    text-shadow: 0 1px 2px rgba(0, 0, 0, 0.5);
    pointer-events: none;
    user-select: none;
  }

  /* Safari 18.x fix #411: category-icon-wrapper and icon-container CSS removed
     Category icons now use SVG-native CategoryIconSVG component */

  /* Safari 18.x fix #420: label-overlay-wrapper and label-overlay CSS removed
     Label overlays now use SVG-native LabelOverlaySVG component */

  .device-image {
    pointer-events: none;
    /* Fade the image in as its blob resolves. A CSS animation (not a Svelte
       transition: directive) is used deliberately so the global
       prefers-reduced-motion reset in animations.css collapses it to instant. */
    animation: device-image-fade-in 180ms ease-out;
  }

  @keyframes device-image-fade-in {
    from {
      opacity: 0;
    }
    to {
      opacity: 1;
    }
  }

  /* Quiet placeholder shown over the device rect while a custom image for the
     face in view is still loading (or awaiting an auto-retry after a failed
     fetch). Reads as pending media, never a blank or broken cell. */
  .device-image-placeholder {
    pointer-events: none;
    fill: var(--colour-surface-raised);
    opacity: 0.6;
  }

  /* Respect reduced motion preference */
  @media (prefers-reduced-motion: reduce) {
    .rack-device {
      transition: none;
    }
  }

  /* Container child device styles */
  .container-children {
    pointer-events: none;
  }

  .container-child {
    pointer-events: auto;
  }

  /* 点击 <g tabindex="0"> 会拿到浏览器默认焦点轮廓（表现为白色外框），
     与紫色选中描边叠成双框。统一去掉系统轮廓，焦点只用主题色表达。 */
  .container-child:focus,
  .container-child:focus-visible {
    outline: none;
  }

  .container-child:focus .child-device-rect,
  .container-child:focus-visible .child-device-rect {
    stroke: var(--colour-selection);
    stroke-width: 1.5;
  }

  .child-device-rect {
    stroke: var(--neutral-600);
    stroke-width: 0.5;
    transition: filter var(--duration-fast, 150ms) ease-out;
  }

  .container-child:hover .child-device-rect {
    filter: brightness(1.1);
  }

  .container-child.selected .child-device-rect {
    filter: brightness(1.05);
  }

  /* 板卡拔出：保留槽位可点，但视觉上半透明并明示「已拔出」。 */
  .container-child.removed {
    opacity: 0.38;
  }

  .card-removed-label {
    font-weight: 600;
    letter-spacing: 0.04em;
    pointer-events: none;
  }

  /* 空开两态指示点：绿=合闸，灰=分闸。 */
  .sim-state-dot.on {
    fill: #3ddc84;
  }

  .sim-state-dot.off {
    fill: var(--neutral-500);
  }

  .sim-state-dot {
    stroke: rgba(8, 10, 18, 0.55);
    stroke-width: 0.4;
  }

  /* HD board card: fixed-width card inside its column's card area, outlined so
     adjacent cards stay easy to tell apart and grab for dragging. */
  .child-device-rect.card-inset {
    /* 不用白色描边：之前选中卡片时会被误读成第二层白色选中框。 */
    stroke: rgba(8, 10, 18, 0.45);
    stroke-width: 0.6;
  }

  /* HD 板卡指示灯：故障红灯快闪、重连绿灯慢闪（与 3D 灯态一致）。 */
  .card-lamp.fault {
    animation: hd-lamp-blink 0.5s steps(2, jump-none) infinite;
  }

  .card-lamp.reconnecting {
    animation: hd-lamp-blink 1s steps(2, jump-none) infinite;
  }

  @keyframes hd-lamp-blink {
    50% {
      opacity: 0.2;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .card-lamp.fault,
    .card-lamp.reconnecting {
      animation: none;
    }
  }

  .container-child {
    cursor: grab;
  }

  .container-child:active {
    cursor: grabbing;
  }

  .child-selection-highlight {
    pointer-events: none;
  }

  .child-selection-highlight.card-selected {
    stroke: var(--colour-selection);
    stroke-width: 1.5;
    filter: drop-shadow(0 0 3px var(--colour-selection));
  }

  .child-device-label {
    font-family: var(--font-family, system-ui, sans-serif);
    font-weight: 500;
    pointer-events: none;
    user-select: none;
    text-shadow: 0 1px 1px rgba(0, 0, 0, 0.3);
  }

  /* HD 导轨架：电源支架（蓝色安装板）+ DIN 轨道。器件按真实宽度排在轨道上。 */
  .rail-frame {
    pointer-events: none;
  }

  .rail-plate {
    fill: #2456a8;
    stroke: #16386e;
    stroke-width: 1;
  }

  .rail-label-band {
    fill: rgba(10, 20, 45, 0.55);
    stroke: rgba(160, 190, 240, 0.35);
    stroke-width: 0.5;
  }

  .rail-label-text {
    fill: #e8eaee;
    font-weight: 600;
    user-select: none;
  }

  .rail-din {
    fill: #b8bec9;
    stroke: #7d8492;
    stroke-width: 0.5;
  }

  .rail-din-slot {
    fill: #8d94a3;
  }

  .rail-overflow {
    fill: #ff5555;
    font-size: 9px;
    font-weight: 600;
    user-select: none;
  }

  /* 导轨拖拽预览：绿色 = 放得下（只是提示，不占用），红色 = 放不下 */
  .rail-ghost {
    fill: rgba(61, 220, 132, 0.28);
    stroke: #3ddc84;
    stroke-width: 1;
    stroke-dasharray: 3 2;
  }

  .rail-ghost.invalid {
    fill: rgba(255, 85, 85, 0.28);
    stroke: #ff5555;
  }

  .rail-ghost-label {
    fill: #e8eaee;
    font-size: 9px;
    font-weight: 600;
    user-select: none;
    paint-order: stroke;
    stroke: rgba(10, 12, 16, 0.85);
    stroke-width: 2.5px;
  }

  .rail-ghost-label.invalid {
    fill: #ff5555;
  }

  .bay-slot-hints {
    pointer-events: none;
  }

  /* 板卡坞标题：写在槽位区上方的标题带里 */
  .bay-title {
    fill: var(--colour-text-on-device, #ffffff);
    font-size: 10px;
    font-weight: 600;
    user-select: none;
  }

  .bay-well-frame {
    fill: rgba(10, 6, 24, 0.35);
    stroke: rgba(160, 120, 230, 0.45);
    stroke-width: 1;
  }

  .bay-well-cell {
    fill: rgba(8, 5, 20, 0.55);
    stroke: rgba(150, 110, 220, 0.42);
    stroke-width: 0.8;
  }

  .bay-slot-number {
    fill: #d9c6f5;
    font-size: 10px;
    font-weight: 700;
    user-select: none;
  }

  /* 子设备名 / 空槽文字已迁移到左侧 AnnotationColumn，坞体本体不再画标签带。 */

  /* ---------------- 数据绑定状态指示灯 ---------------- */
  .binding-badge {
    pointer-events: none;
  }

  /* 深色描边环：在任何设备底色上都清晰可辨 */
  .binding-ring {
    fill: #0b0c10;
    opacity: 0.6;
  }

  .binding-dot {
    stroke: none;
  }

  .binding-dot.live {
    fill: #3ddc84;
  }

  .binding-dot.degraded {
    fill: #e0b341;
  }

  .binding-dot.error {
    fill: #e05252;
  }

  .binding-dot.connecting {
    fill: #5aa9e6;
  }

  .binding-dot.idle {
    fill: #6b7280;
  }
</style>
