<!--
  AnnotationColumn Component
  Displays metadata field values aligned with device U positions
  Positioned to the left of the rack view
-->
<script lang="ts">
  import type {
    Rack as RackType,
    DeviceType,
    PlacedDevice,
    AnnotationField,
  } from "$lib/types";
  import {
    U_HEIGHT_PX,
    RAIL_WIDTH,
    RACK_PADDING_HIDDEN,
    ANNOTATION_WIDTH,
    ANNOTATION_TRUNCATE_LENGTH,
    ANNOTATION_TRUNCATE_LENGTH_COMPACT,
    ANNOTATION_WIDTH_COMPACT,
  } from "$lib/constants/layout";
  import { toHumanUnits } from "$lib/utils/position";
  import { effectiveFace } from "$lib/utils/effective-face";
  import { HD_BAY_HEADER_RATIO } from "$lib/utils/hd-card";
  import { isRailFrameType, railXStartOf } from "$lib/utils/hd-rail";

  interface Props {
    rack: RackType;
    deviceLibrary: DeviceType[];
    annotationField: AnnotationField;
    /** Width of the annotation column in pixels */
    width?: number;
    /** Filter to show only front or rear mounted devices */
    faceFilter?: "front" | "rear";
  }

  interface AnnotationEntry {
    id: string;
    value: string;
    y: number;
    isEmpty: boolean;
    /** 容器子设备 / 空槽的标注，缩进显示，与设备本体标注区分。 */
    isChild?: boolean;
  }

  let {
    rack,
    deviceLibrary,
    annotationField,
    width = ANNOTATION_WIDTH,
    faceFilter,
  }: Props = $props();

  // Determine truncation length based on width
  const truncateLength = $derived(
    width <= ANNOTATION_WIDTH_COMPACT
      ? ANNOTATION_TRUNCATE_LENGTH_COMPACT
      : ANNOTATION_TRUNCATE_LENGTH,
  );

  // Padding from right edge for text alignment
  const TEXT_PADDING = 8;

  // Create a lookup map for device types
  const deviceTypeMap = $derived(
    new Map(deviceLibrary.map((dt) => [dt.slug, dt])),
  );

  // Get the value for a specific annotation field from a placed device
  function getAnnotationValue(
    placedDevice: PlacedDevice,
    deviceType: DeviceType | undefined,
    field: AnnotationField,
  ): string {
    switch (field) {
      case "name":
        return placedDevice.name ?? deviceType?.model ?? deviceType?.slug ?? "";
      case "ip": {
        // Read from custom_fields.ip
        const ip = placedDevice.custom_fields?.ip;
        return typeof ip === "string" ? ip : "";
      }
      case "notes":
        return placedDevice.notes ?? "";
      case "asset_tag":
        return deviceType?.asset_tag ?? "";
      case "serial":
        return deviceType?.serial_number ?? "";
      case "manufacturer":
        return deviceType?.manufacturer ?? "";
      default:
        return "";
    }
  }

  // Calculate Y position for a device annotation (vertically centered)
  // Position is in internal units (1/6U), must convert to human U for calculation
  function getAnnotationY(positionInternal: number, uHeight: number): number {
    // Convert internal units to human U
    const positionU = toHumanUnits(positionInternal);
    // SVG Y = (rackHeight - positionU - u_height + 1) * U_HEIGHT + offset
    // We add RACK_PADDING_HIDDEN (since dual-view hides rack name) + RAIL_WIDTH (top bar)
    const topOffset = RACK_PADDING_HIDDEN + RAIL_WIDTH;
    const deviceTopY =
      (rack.height - positionU - uHeight + 1) * U_HEIGHT_PX + topOffset;
    const deviceHeight = uHeight * U_HEIGHT_PX;
    // Return center Y position
    return deviceTopY + deviceHeight / 2;
  }

  // Calculate total SVG height to match rack
  const svgHeight = $derived(
    RACK_PADDING_HIDDEN + RAIL_WIDTH * 2 + rack.height * U_HEIGHT_PX,
  );

  // Filter devices by face if faceFilter is provided. Full-depth devices occupy
  // both faces, so they annotate on either side.
  const filteredDevices = $derived(
    faceFilter
      ? rack.devices.filter((d) => {
          const face = effectiveFace(d, deviceTypeMap.get(d.device_type));
          return face === "both" || face === faceFilter;
        })
      : rack.devices,
  );

  /**
   * HD 容器架（板卡坞 / 导轨架）的子设备标注统一排在左侧标注列：
   * - 容器本身的名字落在标题带高度；
   * - 板卡坞每个 bay 槽一位，自上而下排满坞体高度，空槽显示「未插入」；
   * - 导轨架没有离散槽位，按实际毫米坐标从左到右排序后自上而下均分显示。
   * 标签只显示设备名/字段值，不叠加开/关、插入/拔出等状态；状态由交互按钮与
   * 设备本体表达。标签不再画在布局卡片底部，避免和板卡本体抢空间。
   */
  const annotations = $derived.by(() => {
    const entries: AnnotationEntry[] = [];

    /** 子设备标注文本：字段值 → 名称兜底。 */
    const labelForChild = (child: PlacedDevice): string => {
      const childType = deviceTypeMap.get(child.device_type);
      const text = getAnnotationValue(child, childType, annotationField);
      if (text) return text;
      return (
        child.name ??
        childType?.model ??
        childType?.slug ??
        child.device_type
      );
    };

    for (const device of filteredDevices) {
      // 容器子设备已由父容器在标题带下方逐项列出；这里跳过，避免同一张卡
      // 既出现在槽位清单里、又作为顶层设备重复出现一次。
      if (device.container_id) continue;

      const deviceType = deviceTypeMap.get(device.device_type);
      const uHeight = deviceType?.u_height ?? 1;
      const value = getAnnotationValue(device, deviceType, annotationField);
      const y = getAnnotationY(device.position, uHeight);
      const baySlots = (deviceType?.slots ?? []).filter(
        (slot) => slot.mountKind === "bay",
      );
      const isRail = isRailFrameType(deviceType);
      const containerHeight = uHeight * U_HEIGHT_PX;
      const containerTop = y - containerHeight / 2;

      if (baySlots.length === 0 && !isRail) {
        entries.push({
          id: device.id,
          value: value || "—",
          y,
          isEmpty: !value,
        });
        continue;
      }

      // 与 2D 标题带保持一致：容器名在标题带，子设备名在标题带下方。
      const headerH = isRail
        ? Math.max(8, Math.min(15, containerHeight * 0.16))
        : Math.min(16, Math.max(10, containerHeight * HD_BAY_HEADER_RATIO));
      entries.push({
        id: device.id,
        value: value || "—",
        y: containerTop + headerH / 2,
        isEmpty: !value,
      });

      if (isRail) {
        // 导轨：真空位不生成标注；只列 2D 中真实存在的子设备。
        const children = rack.devices
          .filter((d) => d.container_id === device.id)
          .slice()
          .sort((a, b) => {
            const ax = railXStartOf(a) ?? Number.MAX_SAFE_INTEGER;
            const bx = railXStartOf(b) ?? Number.MAX_SAFE_INTEGER;
            return ax - bx || a.position - b.position;
          });
        children.forEach((child, index) => {
          entries.push({
            id: `${device.id}:rail:${child.id}`,
            value: labelForChild(child),
            y:
              containerTop +
              headerH +
              ((index + 0.5) * (containerHeight - headerH)) /
                Math.max(1, children.length),
            isEmpty: false,
            isChild: true,
          });
        });
        continue;
      }

      baySlots.forEach((slot, index) => {
        const child = rack.devices.find(
          (d) => d.container_id === device.id && d.slot_id === slot.id,
        );
        entries.push({
          id: `${device.id}:${slot.id}`,
          value: child ? labelForChild(child) : "未插入",
          y:
            containerTop +
            headerH +
            ((index + 0.5) * (containerHeight - headerH)) / baySlots.length,
          isEmpty: !child,
          isChild: true,
        });
      });
    }

    return entries;
  });

  // Truncate long values
  function truncate(value: string, maxLength: number): string {
    if (value.length <= maxLength) return value;
    return value.slice(0, maxLength - 1) + "…";
  }
</script>

<div class="annotation-column" style="width: {width}px;">
  <svg
    {width}
    height={svgHeight}
    viewBox="0 0 {width} {svgHeight}"
    class="annotation-svg"
    role="presentation"
    aria-hidden="true"
  >
    {#each annotations as annotation (annotation.id)}
      <text
        x={width - TEXT_PADDING}
        y={annotation.y}
        class="annotation-text"
        class:child={annotation.isChild}
        class:empty={annotation.isEmpty}
        dominant-baseline="middle"
        text-anchor="end"
      >
        <title>{annotation.value}</title>
        {truncate(annotation.value, truncateLength)}
      </text>
    {/each}
  </svg>
</div>

<style>
  .annotation-column {
    display: flex;
    flex-shrink: 0;
  }

  .annotation-svg {
    display: block;
  }

  .annotation-text {
    font-family: var(
      --font-family-mono,
      "SF Mono",
      "Monaco",
      "Consolas",
      monospace
    );
    font-size: var(--font-size-2xs, 10px);
    fill: var(--colour-text);
    user-select: none;
  }

  .annotation-text.child {
    font-size: var(--font-size-3xs, 9px);
    opacity: 0.92;
  }

  .annotation-text.empty {
    fill: var(--colour-text-muted);
    opacity: 0.5;
  }

  .annotation-text.child.empty {
    opacity: 0.7;
  }
</style>
