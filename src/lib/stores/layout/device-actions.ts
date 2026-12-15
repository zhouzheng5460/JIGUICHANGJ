/**
 * Public Device Action Flows for Layout Store
 *
 * Extracted from layout.svelte.ts — multi-step device flows that build
 * commands directly (rather than delegating to a single recorded action):
 * duplication, container placement, and cross-rack moves.
 *
 * Snapshot functions are injected because $state.snapshot() is a Svelte
 * rune that must be called from a .svelte.ts file (the facade).
 */

import type { DeviceFace, PlacedDevice } from "$lib/types";
import { UNITS_PER_U } from "$lib/types/constants";
// Rack3D 扩展：复制设备的操作名后缀按当前语言生成
import { withCopySuffix } from "$lib/i18n/default-names";
import {
  canPlaceDevice,
  canPlaceInContainer,
  canPlaceInSlot,
  findValidDropPositions,
  findNextFreeChildPosition,
  findNextSlotForChild,
  railItemsOf,
  railLengthMm,
  requiresCarrier,
  synthesizeCarrierForDevice,
} from "$lib/utils/collision";
import {
  clampRailStartMM,
  isRailFrameType,
  layoutRailItems,
  railFindFreeStartMM,
  makeRailSpec,
  railPlacementFits,
  railDeviceSpec,
  railXStartOf,
  withRailXStart,
} from "$lib/utils/hd-rail";
import {
  simStatesEqual,
  simStateOf,
  type DeviceSimState,
} from "$lib/utils/hd-sim-state";
import { findDeviceType as findDeviceTypeInArray } from "$lib/stores/layout-helpers";
import { findDeviceType } from "$lib/utils/device-lookup";
import { generateId } from "$lib/utils/device";
import { toInternalUnits } from "$lib/utils/position";
import { instantiatePorts } from "$lib/utils/port-utils";
import {
  createPlaceDeviceCommand,
  createAddDeviceTypeCommand,
  createBatchCommand,
  createCrossRackMoveCommand,
  createMoveToSlotCommand,
  createRelocateContainerChildCommand,
  createReorderContainerChildrenCommand,
  createSwapContainerChildrenCommand,
  createSetDeviceRailXCommand,
  createSetDeviceSimStateCommand,
} from "../commands";
import type { LayoutStateAccess } from "./types";
import { getCommandStoreAdapter } from "./command-adapters";
import {
  reorderContainerChildrenRaw,
  swapContainerChildrenRaw,
} from "./mutators";
import { getRackById } from "./rack-actions";
import {
  moveDeviceRecorded,
  placeDeviceRecorded,
} from "./recorded-device-actions";

/** Snapshot function injected by the facade ($state.snapshot is a rune). */
export type SnapshotDeviceFn = (device: PlacedDevice) => PlacedDevice;

/**
 * 内部模块复制：优先右侧空位、其次左侧，两侧都放不下返回「无可用位置」。
 */
function duplicateContainerChild(
  ctx: LayoutStateAccess,
  rackId: string,
  sourceRack: NonNullable<ReturnType<typeof getRackById>>,
  sourceDevice: PlacedDevice,
  deviceType: NonNullable<ReturnType<typeof findDeviceTypeInArray>>,
  snapshotDevice: SnapshotDeviceFn,
): { error?: string; device?: PlacedDevice } {
  const container = sourceRack.devices.find(
    (d) => d.id === sourceDevice.container_id,
  );
  if (!container) return { error: "无可用位置" };

  const containerType = findDeviceTypeInArray(
    ctx.getLayout().device_types,
    container.device_type,
  );
  const siblings = sourceRack.devices.filter(
    (d) => d.container_id === container.id && d.id !== sourceDevice.id,
  );

  let copy: PlacedDevice = {
    ...snapshotDevice(sourceDevice),
    id: generateId(),
    ports: instantiatePorts(deviceType),
  };

  if (isRailFrameType(containerType)) {
    const spec = railDeviceSpec(deviceType);
    if (!spec) return { error: "无可用位置" };
    const railSpec = makeRailSpec(railLengthMm(sourceRack));
    const laid = layoutRailItems(
      railItemsOf(sourceRack, container.id, ctx.getLayout().device_types),
      railSpec,
    ).items;
    const current = laid.find((item) => item.id === sourceDevice.id);
    if (!current) return { error: "无可用位置" };

    const gap = Math.max(current.spec.minClearanceMM, spec.minClearanceMM);
    const candidates = [
      clampRailStartMM(current.xEndMM + gap, spec.wMM, railSpec),
      clampRailStartMM(current.xStartMM - spec.wMM - gap, spec.wMM, railSpec),
    ];
    // 先看源模块紧邻左右；两侧都被占时扫描整条导轨找空位（右侧优先），
    // 避免导轨明明还有空间却提示「无可用位置」。
    const targetX =
      candidates.find((x) => railPlacementFits(laid, spec, x, railSpec)) ??
      railFindFreeStartMM(laid, spec, railSpec);
    if (targetX === undefined) return { error: "无可用位置" };
    copy = withRailXStart(copy, targetX);
  } else if (containerType) {
    const baySlots = (containerType.slots ?? [])
      .filter((slot) => slot.mountKind === "bay")
      .sort(
        (a, b) => (a.position?.col ?? 0) - (b.position?.col ?? 0),
      );
    if (baySlots.length > 0) {
      const currentIndex = Math.max(
        0,
        baySlots.findIndex((slot) => slot.id === sourceDevice.slot_id),
      );
      const occupied = new Set(
        siblings.map((d) => d.slot_id).filter((id): id is string => !!id),
      );
      const targetSlot =
        baySlots.slice(currentIndex + 1).find((slot) => !occupied.has(slot.id)) ??
        baySlots
          .slice(0, currentIndex)
          .reverse()
          .find((slot) => !occupied.has(slot.id));
      if (!targetSlot) return { error: "无可用位置" };
      copy = { ...copy, slot_id: targetSlot.id };
    } else {
      const free = findNextFreeChildPosition(containerType, siblings);
      if (!free) return { error: "无可用位置" };
      copy = { ...copy, slot_id: free.slotId, position: free.position };
    }
  } else {
    return { error: "无可用位置" };
  }

  ctx.setActiveRackId(rackId);
  const adapter = getCommandStoreAdapter(ctx);
  ctx.getHistory().execute(
    createPlaceDeviceCommand(copy, adapter, withCopySuffix(deviceType.model ?? deviceType.slug)),
  );
  ctx.markDirty();
  return { device: copy };
}

/** 把导轨器件移动到显式毫米坐标（可撤销）。 */
export function setDeviceRailX(
  ctx: LayoutStateAccess,
  rackId: string,
  deviceId: string,
  xMM: number | undefined,
): void {
  const rack = getRackById(ctx, rackId);
  if (!rack) return;
  const index = rack.devices.findIndex((d) => d.id === deviceId);
  if (index < 0) return;
  const oldX = railXStartOf(rack.devices[index]);
  if (oldX === xMM) return;

  ctx.setActiveRackId(rackId);
  const adapter = getCommandStoreAdapter(ctx);
  ctx.getHistory().execute(
    createSetDeviceRailXCommand(
      index,
      oldX,
      xMM,
      adapter,
      rack.devices[index]?.name ?? "device",
    ),
  );
  ctx.markDirty();
}

/** 写入器件的状态注入模拟数据（可撤销）。 */
export function setDeviceSimState(
  ctx: LayoutStateAccess,
  rackId: string,
  deviceId: string,
  state: DeviceSimState,
): void {
  const rack = getRackById(ctx, rackId);
  if (!rack) return;
  const index = rack.devices.findIndex((d) => d.id === deviceId);
  if (index < 0) return;
  const current = rack.devices[index];
  if (!current) return;

  const oldState = simStateOf(current);
  if (simStatesEqual(oldState, state)) return;

  ctx.setActiveRackId(rackId);
  const adapter = getCommandStoreAdapter(ctx);
  ctx.getHistory().execute(
    createSetDeviceSimStateCommand(
      index,
      oldState,
      state,
      adapter,
      current.name ?? current.device_type,
    ),
  );
  ctx.markDirty();
}

/**
 * Duplicate a placed device within a rack
 * Places the duplicate in the next available slot on the same face
 * Inherits all properties (custom label, image overrides, colour)
 * Uses undo/redo system for reverting the operation
 * @param ctx - Layout state access
 * @param rackId - Rack ID containing the device
 * @param deviceIndex - Index of the device in rack's devices array
 * @param snapshotDevice - Snapshot function (deep-clones the reactive proxy)
 * @returns The duplicated device or error message
 */
export function duplicateDevice(
  ctx: LayoutStateAccess,
  rackId: string,
  deviceIndex: number,
  snapshotDevice: SnapshotDeviceFn,
): { error?: string; device?: PlacedDevice } {
  const layout = ctx.getLayout();
  const sourceRack = layout.racks.find((r) => r.id === rackId);
  if (!sourceRack) {
    return { error: "Rack not found" };
  }

  if (deviceIndex < 0 || deviceIndex >= sourceRack.devices.length) {
    return { error: "Device not found" };
  }

  const sourceDevice = sourceRack.devices[deviceIndex]!;
  const deviceType = findDeviceTypeInArray(
    layout.device_types,
    sourceDevice.device_type,
  );
  if (!deviceType) {
    return { error: "Device type not found" };
  }

  // 内部模块复制留在原容器内，按左右空位决定落点。
  if (sourceDevice.container_id) {
    return duplicateContainerChild(
      ctx,
      rackId,
      sourceRack,
      sourceDevice,
      deviceType,
      snapshotDevice,
    );
  }

  // Find valid positions on the same face
  const validPositions = findValidDropPositions(
    sourceRack,
    layout.device_types,
    deviceType.u_height,
    sourceDevice.face,
  );

  if (validPositions.length === 0) {
    return { error: "Cannot duplicate: no available space in rack" };
  }

  // Prefer adjacent slot (above or below the source device)
  // Device positions and heights are in internal units
  const heightInternal = toInternalUnits(deviceType.u_height);
  const adjacentAbove = sourceDevice.position + heightInternal;
  const adjacentBelow = sourceDevice.position - heightInternal;

  let targetPosition: number;

  // Check if adjacent above is valid
  if (validPositions.includes(adjacentAbove)) {
    targetPosition = adjacentAbove;
  } else if (
    adjacentBelow >= UNITS_PER_U &&
    validPositions.includes(adjacentBelow)
  ) {
    // Check if adjacent below is valid (and within rack bounds - U1 = UNITS_PER_U)
    targetPosition = adjacentBelow;
  } else {
    // Fall back to first available position
    targetPosition = validPositions[0]!;
  }

  // Create the duplicate device with new ID but inherited properties
  // Use the injected snapshot to deep-clone the reactive proxy and avoid linked state
  const duplicatedDevice: PlacedDevice = {
    ...snapshotDevice(sourceDevice),
    id: generateId(),
    position: targetPosition,
    // Regenerate ports with new IDs
    ports: instantiatePorts(deviceType),
    // Don't copy container_id - duplicates are independent rack-level devices
    container_id: undefined,
    slot_id: undefined,
  };

  // Set active rack so Raw functions target the correct rack
  ctx.setActiveRackId(rackId);

  // Use the undo/redo system via placeDeviceRaw and history
  const history = ctx.getHistory();
  const adapter = getCommandStoreAdapter(ctx);
  const deviceName = deviceType.model ?? deviceType.slug;

  const command = createPlaceDeviceCommand(
    duplicatedDevice,
    adapter,
    withCopySuffix(deviceName),
  );
  history.execute(command);

  // 容器连带复制：板卡坞 / 导轨架的子模块跟着一起复制（各自新 UUID，
  // container_id 指向新父体）。每个子设备单独进历史，撤销时依次回退。
  const children = sourceRack.devices.filter(
    (d) => d.container_id === sourceDevice.id,
  );
  for (const child of children) {
    const childType = findDeviceTypeInArray(
      layout.device_types,
      child.device_type,
    );
    const childCopy: PlacedDevice = {
      ...snapshotDevice(child),
      id: generateId(),
      container_id: duplicatedDevice.id,
      ports: childType ? instantiatePorts(childType) : [],
    };
    history.execute(
      createPlaceDeviceCommand(
        childCopy,
        adapter,
        childType?.model ?? child.device_type,
      ),
    );
  }

  ctx.markDirty();

  return { device: duplicatedDevice };
}

/**
 * Place a device inside a container slot
 * Uses undo/redo support via command pattern
 * @param ctx - Layout state access
 * @param rackId - Target rack ID
 * @param deviceTypeSlug - Device type slug
 * @param containerId - ID of the container device
 * @param slotId - Slot within the container
 * @param position - 0-indexed position within the container
 * @returns true if placed successfully
 */
export function placeInContainer(
  ctx: LayoutStateAccess,
  rackId: string,
  deviceTypeSlug: string,
  containerId: string,
  slotId: string,
  position: number,
): boolean {
  // Validate rack exists
  const targetRack = getRackById(ctx, rackId);
  if (!targetRack) return false;

  // Set active rack so Raw functions target the correct rack
  ctx.setActiveRackId(rackId);

  // Find container device
  const container = targetRack.devices.find((d) => d.id === containerId);
  if (!container) return false;

  const layout = ctx.getLayout();

  // Find device types
  const containerType = findDeviceType(
    container.device_type,
    layout.device_types,
  );
  const childType = findDeviceType(deviceTypeSlug, layout.device_types);

  if (!containerType || !childType) return false;

  // Check collision within container
  if (
    !canPlaceInContainer(
      targetRack,
      layout.device_types,
      container,
      containerType,
      childType,
      slotId,
      position,
    )
  ) {
    return false;
  }

  // Create placed device with container reference
  const placedDevice: PlacedDevice = {
    id: generateId(),
    device_type: deviceTypeSlug,
    position, // 0-indexed within container
    face: container.face, // Inherit parent face
    container_id: containerId,
    slot_id: slotId,
    ports: instantiatePorts(childType),
  };

  // Use command for undo/redo
  const deviceName = childType.model ?? childType.slug;
  const history = ctx.getHistory();
  const adapter = getCommandStoreAdapter(ctx);

  const autoImport =
    childType && !layout.device_types.find((dt) => dt.slug === deviceTypeSlug)
      ? childType
      : undefined;
  const placeCommand = createPlaceDeviceCommand(
    placedDevice,
    adapter,
    deviceName,
  );

  if (autoImport) {
    const importCommand = createAddDeviceTypeCommand(autoImport, adapter);
    const batch = createBatchCommand(`Place ${deviceName}`, [
      importCommand,
      placeCommand,
    ]);
    history.execute(batch);
  } else {
    history.execute(placeCommand);
  }
  ctx.markDirty();

  return true;
}

/**
 * Move a contained child to the next free, fitting cell of its own carrier.
 *
 * Cycles the child through the carrier's cells (wrapping around) without ever
 * detaching it: container_id is preserved and only slot_id changes, so the
 * contained-device guard (#2146) holds by construction. No-op (returns false)
 * when the device is not a carrier child or the carrier has no other reachable
 * cell.
 *
 * @param ctx - Layout state access
 * @param rackId - Rack containing the child and its carrier
 * @param deviceIndex - Index of the child in the rack's devices array
 * @returns true if the child moved to a new cell
 */
export function moveDeviceToSlot(
  ctx: LayoutStateAccess,
  rackId: string,
  deviceIndex: number,
): boolean {
  const targetRack = getRackById(ctx, rackId);
  if (!targetRack) return false;
  if (deviceIndex < 0 || deviceIndex >= targetRack.devices.length) return false;

  const child = targetRack.devices[deviceIndex]!;
  if (!child.container_id || !child.slot_id) return false;

  const layout = ctx.getLayout();
  const childType = findDeviceType(child.device_type, layout.device_types);
  if (!childType) return false;

  const container = targetRack.devices.find((d) => d.id === child.container_id);
  if (!container) return false;
  const containerType = findDeviceType(
    container.device_type,
    layout.device_types,
  );
  if (!containerType) return false;

  const siblings = targetRack.devices.filter(
    (d) => d.container_id === container.id && d.id !== child.id,
  );

  const next = findNextSlotForChild(
    containerType,
    childType,
    child.slot_id,
    siblings,
  );
  if (!next) return false;

  ctx.setActiveRackId(rackId);
  const history = ctx.getHistory();
  const adapter = getCommandStoreAdapter(ctx);
  const deviceName = childType.model ?? childType.slug;

  history.execute(
    createMoveToSlotCommand(
      deviceIndex,
      container.id,
      child.slot_id,
      next.slotId,
      adapter,
      deviceName,
    ),
  );
  ctx.markDirty();
  return true;
}

/**
 * Move an existing contained child into a (possibly different) carrier cell
 * without changing its uuid. Used by drag-to-empty-slot: the old
 * "place new + delete source" path changed the device id and forced a full 3D
 * rack rebuild, which dropped the card's instanced lamps and simState.
 */
export function relocateContainerChild(
  ctx: LayoutStateAccess,
  rackId: string,
  deviceId: string,
  containerId: string,
  slotId: string,
  position: number,
): boolean {
  const rack = getRackById(ctx, rackId);
  if (!rack) return false;
  const deviceIndex = rack.devices.findIndex((d) => d.id === deviceId);
  if (deviceIndex < 0) return false;
  const child = rack.devices[deviceIndex]!;

  const layout = ctx.getLayout();
  const container = rack.devices.find((d) => d.id === containerId);
  if (!container) return false;
  const containerType = findDeviceType(
    container.device_type,
    layout.device_types,
  );
  const childType = findDeviceType(child.device_type, layout.device_types);
  if (!containerType || !childType) return false;

  // Exclude the dragged device itself from the occupancy check: it still sits
  // in its old slot until the command executes.
  if (
    !canPlaceInContainer(
      rack,
      layout.device_types,
      container,
      containerType,
      childType,
      slotId,
      position,
      deviceId,
    )
  ) {
    return false;
  }

  ctx.setActiveRackId(rackId);
  ctx.getHistory().execute(
    createRelocateContainerChildCommand(
      deviceIndex,
      child.container_id,
      child.slot_id,
      containerId,
      slotId,
      getCommandStoreAdapter(ctx),
      childType.model ?? childType.slug,
    ),
  );
  ctx.markDirty();
  return true;
}

/**
 * Place a device carrier-first.
 *
 * Half-width gear cannot register to the rails directly. This flow:
 * 1. Devices with no applicable carrier (full-width) fall through to a normal
 *    rail placement.
 * 2. Otherwise it prefers an existing carrier of the right kind at the target U
 *    that has a free cell, and fills that cell.
 * 3. Failing that, it synthesises a carrier (marked auto_created) at the target
 *    U and places the device in its first cell, as a single undo entry.
 *
 * @param ctx - Layout state access
 * @param rackId - Target rack ID
 * @param deviceTypeSlug - Device type slug being placed
 * @param positionU - U position (human-readable)
 * @param face - Optional face assignment for the rail-placement fall-through
 * @returns true if placed successfully
 */
export function placeDeviceSmart(
  ctx: LayoutStateAccess,
  rackId: string,
  deviceTypeSlug: string,
  positionU: number,
  face?: DeviceFace,
): boolean {
  const targetRack = getRackById(ctx, rackId);
  if (!targetRack) return false;

  const layout = ctx.getLayout();
  const deviceType = findDeviceType(deviceTypeSlug, layout.device_types);
  if (!deviceType) return false;

  const carrierSlug = synthesizeCarrierForDevice(deviceType);

  // Whole-U full-width devices mount directly to the rails.
  if (!carrierSlug) {
    return placeDeviceRecorded(ctx, rackId, deviceTypeSlug, positionU, face);
  }

  ctx.setActiveRackId(rackId);

  // Prefer an existing carrier of the right kind at this U with a free cell.
  const positionInternal = toInternalUnits(positionU);
  const existingCarrier = targetRack.devices.find(
    (d) =>
      !d.container_id &&
      d.device_type === carrierSlug &&
      d.position === positionInternal,
  );

  if (existingCarrier) {
    const carrierType = findDeviceType(carrierSlug, layout.device_types);
    if (!carrierType) return false;
    // Only consider cells the child actually fits (width/height/category).
    const fittingSlots = (carrierType.slots ?? []).filter((slot) =>
      canPlaceInSlot(deviceType, slot),
    );
    if (fittingSlots.length === 0) return false;
    const children = targetRack.devices.filter(
      (d) => d.container_id === existingCarrier.id,
    );
    const free = findNextFreeChildPosition(
      { ...carrierType, slots: fittingSlots },
      children,
    );
    if (!free) return false;
    return placeInContainer(
      ctx,
      rackId,
      deviceTypeSlug,
      existingCarrier.id,
      free.slotId,
      free.position,
    );
  }

  // Synthesise a new carrier and place the child inside it.
  const carrierType = findDeviceType(carrierSlug, layout.device_types);
  if (!carrierType) return false;

  // Carriers are whole-U full-width: validate the rail slot is free.
  if (
    !canPlaceDevice(
      targetRack,
      layout.device_types,
      carrierType.u_height,
      positionInternal,
      undefined,
      "both",
    )
  ) {
    return false;
  }

  // Only place into a cell the child actually fits. The carrier mapping
  // guarantees a fit for the standard sizes; reject odd dimensions rather than
  // commit an invalid placement.
  const fittingSlots = (carrierType.slots ?? []).filter((slot) =>
    canPlaceInSlot(deviceType, slot),
  );
  const free = findNextFreeChildPosition(
    { ...carrierType, slots: fittingSlots },
    [],
  );
  if (!free) return false;

  const carrierDevice: PlacedDevice = {
    id: generateId(),
    device_type: carrierSlug,
    position: positionInternal,
    face: "both",
    auto_created: true,
    ports: instantiatePorts(carrierType),
  };

  const childDevice: PlacedDevice = {
    id: generateId(),
    device_type: deviceTypeSlug,
    position: free.position,
    face: carrierDevice.face,
    container_id: carrierDevice.id,
    slot_id: free.slotId,
    ports: instantiatePorts(deviceType),
  };

  const history = ctx.getHistory();
  const adapter = getCommandStoreAdapter(ctx);
  const childName = deviceType.model ?? deviceType.slug;

  const commands = [];

  // Auto-import the carrier and child types if not already in the layout.
  const carrierImport = !layout.device_types.find(
    (dt) => dt.slug === carrierSlug,
  )
    ? createAddDeviceTypeCommand(carrierType, adapter)
    : undefined;
  if (carrierImport) commands.push(carrierImport);

  const childImport = !layout.device_types.find(
    (dt) => dt.slug === deviceTypeSlug,
  )
    ? createAddDeviceTypeCommand(deviceType, adapter)
    : undefined;
  if (childImport) commands.push(childImport);

  commands.push(createPlaceDeviceCommand(carrierDevice, adapter, "Carrier"));
  commands.push(createPlaceDeviceCommand(childDevice, adapter, childName));

  history.execute(createBatchCommand(`Place ${childName}`, commands));
  ctx.markDirty();

  return true;
}

/**
 * Move a device from one rack to another
 * Supports both within-rack moves (delegates to moveDeviceRecorded) and cross-rack moves.
 * @param ctx - Layout state access
 * @param fromRackId - Source rack ID
 * @param deviceIndex - Device index in the source rack
 * @param toRackId - Target rack ID
 * @param newPosition - New position in U (human-readable)
 * @param face - Optional face assignment
 * @param snapshotDevice - Snapshot function (deep-clones the reactive proxy)
 * @returns true if moved successfully
 */
export function moveDeviceToRack(
  ctx: LayoutStateAccess,
  fromRackId: string,
  deviceIndex: number,
  toRackId: string,
  newPosition: number,
  face: DeviceFace | undefined,
  snapshotDevice: SnapshotDeviceFn,
): boolean {
  // Same-rack move — delegate to existing function (face bundled into single undo entry)
  if (fromRackId === toRackId) {
    return moveDeviceRecorded(ctx, fromRackId, deviceIndex, newPosition, face);
  }

  // Cross-rack move
  const sourceRack = getRackById(ctx, fromRackId);
  const targetRack = getRackById(ctx, toRackId);
  if (!sourceRack || !targetRack) return false;
  if (deviceIndex < 0 || deviceIndex >= sourceRack.devices.length) return false;

  const layout = ctx.getLayout();
  const device = sourceRack.devices[deviceIndex]!;
  const deviceType = findDeviceTypeInArray(
    layout.device_types,
    device.device_type,
  );
  if (!deviceType) return false;

  // Carrier-first rule (#2158/C4): a cross-rack move lands on a rail position in
  // the target rack. A carrier-requiring device cannot rail-mount, so refuse
  // rather than create an invalid placement in the destination rack.
  if (requiresCarrier(deviceType)) return false;

  // Resolve face: use provided face, or infer from device type
  const effectiveFace: DeviceFace =
    face ??
    (deviceType.is_full_depth !== false ? "both" : (device.face ?? "front"));
  const positionInternal = toInternalUnits(newPosition);

  // Validate placement in target rack (no excludeIndex — device isn't in target rack yet)
  if (
    !canPlaceDevice(
      targetRack,
      layout.device_types,
      deviceType.u_height,
      positionInternal,
      undefined,
      effectiveFace,
    )
  ) {
    return false;
  }

  // Collect container children
  const children = sourceRack.devices.filter(
    (d) => d.container_id === device.id,
  );
  const parentSnapshot = snapshotDevice(device);
  const childrenSnapshots = children.map((child) => snapshotDevice(child));

  // Compute removal indices sorted descending for safe removal
  const allRemovals = [
    { index: deviceIndex },
    ...children.map((child) => ({
      index: sourceRack.devices.indexOf(child),
    })),
  ].sort((a, b) => b.index - a.index);
  const sortedRemovalIndices = allRemovals.map((r) => r.index);

  const deviceName = deviceType.model ?? deviceType.slug;

  // Set active rack for command creation
  ctx.setActiveRackId(fromRackId);

  const history = ctx.getHistory();
  const adapter = getCommandStoreAdapter(ctx);

  const command = createCrossRackMoveCommand(
    fromRackId,
    sortedRemovalIndices,
    toRackId,
    positionInternal,
    effectiveFace,
    parentSnapshot,
    childrenSnapshots,
    adapter,
    deviceName,
    layout.metadata?.id ?? "",
  );

  history.execute(command);
  ctx.markDirty();
  return true;
}

/**
 * Reorder the children of a container (HD rail: order = position on the rail).
 * Runs through the history system so it can be undone.
 *
 * @returns true when the new order was applied
 */
export function reorderContainerChildren(
  ctx: LayoutStateAccess,
  rackId: string,
  containerId: string,
  orderedIds: readonly string[],
): boolean {
  const rack = getRackById(ctx, rackId);
  if (!rack) return false;

  const children = rack.devices.filter((d) => d.container_id === containerId);
  if (children.length !== orderedIds.length) return false;
  const known = new Set(children.map((child) => child.id));
  if (orderedIds.some((id) => !known.has(id))) return false;

  ctx.setActiveRackId(rackId);
  const history = ctx.getHistory();
  const adapter = getCommandStoreAdapter(ctx);
  const command = createReorderContainerChildrenCommand(
    rackId,
    containerId,
    orderedIds,
    {
      reorderContainerChildrenRaw: (r, c, ids) =>
        reorderContainerChildrenRaw(ctx, r, c, ids),
      getContainerChildIds: (r, c) => {
        const target = getRackById(ctx, r);
        return (target?.devices ?? [])
          .filter((d) => d.container_id === c)
          .map((d) => d.id);
      },
    },
    `Reorder devices on rail`,
  );
  void adapter;
  history.execute(command);
  return true;
}

/** Swap two children of the same container (undoable). */
export function swapContainerChildren(
  ctx: LayoutStateAccess,
  rackId: string,
  containerId: string,
  firstId: string,
  secondId: string,
): boolean {
  const rack = getRackById(ctx, rackId);
  if (!rack) return false;
  const children = rack.devices.filter((d) => d.container_id === containerId);
  if (
    !children.some((d) => d.id === firstId) ||
    !children.some((d) => d.id === secondId)
  ) {
    return false;
  }

  ctx.setActiveRackId(rackId);
  const command = createSwapContainerChildrenCommand(
    rackId,
    containerId,
    firstId,
    secondId,
    {
      swapContainerChildrenRaw: (r, c, a, b) =>
        swapContainerChildrenRaw(ctx, r, c, a, b),
    },
  );
  ctx.getHistory().execute(command);
  ctx.markDirty();
  return true;
}

/**
 * Move a container child one position left/right. Only bay frames (card slots)
 * and rail frames (flex modules) support it; free-layout containers do not.
 * Occupied neighbours are swapped; empty neighbours are moved into.
 */
export function moveContainerChildHorizontally(
  ctx: LayoutStateAccess,
  rackId: string,
  childId: string,
  direction: -1 | 1,
): boolean {
  const rack = getRackById(ctx, rackId);
  if (!rack) return false;
  const child = rack.devices.find((d) => d.id === childId);
  if (!child?.container_id) return false;

  const container = rack.devices.find((d) => d.id === child.container_id);
  const containerType = container
    ? findDeviceTypeInArray(ctx.getLayout().device_types, container.device_type)
    : undefined;
  const slot = containerType?.slots?.find((s) => s.id === child.slot_id);
  const mountKind = slot?.mountKind;
  if (mountKind !== "bay" && mountKind !== "rail") return false;

  if (mountKind === "rail") {
    const spec = railDeviceSpec(
      findDeviceTypeInArray(ctx.getLayout().device_types, child.device_type),
    );
    if (!spec) return false;
    const railSpec = makeRailSpec(railLengthMm(rack));
    const laid = layoutRailItems(
      railItemsOf(rack, child.container_id, ctx.getLayout().device_types),
      railSpec,
    ).items;
    const current = laid.find((item) => item.id === childId);
    if (!current) return false;
    const targetX = clampRailStartMM(
      current.xStartMM + direction * railSpec.snapMM,
      spec.wMM,
      railSpec,
    );
    if (
      !railPlacementFits(
        laid.filter((item) => item.id !== childId),
        spec,
        targetX,
        railSpec,
      )
    ) {
      return false;
    }
    setDeviceRailX(ctx, rackId, childId, targetX);
    return true;
  }

  const slots = [...(containerType?.slots ?? [])]
    .filter((s) => s.mountKind === "bay")
    .sort((a, b) => (a.position?.col ?? 0) - (b.position?.col ?? 0));
  const col = slots.findIndex((s) => s.id === child.slot_id);
  const targetSlot = slots[col + direction];
  if (col < 0 || !targetSlot) return false;

  const neighbour = rack.devices.find(
    (d) => d.container_id === child.container_id && d.slot_id === targetSlot.id,
  );
  if (neighbour) {
    return swapContainerChildren(
      ctx,
      rackId,
      child.container_id,
      childId,
      neighbour.id,
    );
  }

  const deviceIndex = rack.devices.findIndex((d) => d.id === childId);
  if (deviceIndex < 0) return false;
  ctx.setActiveRackId(rackId);
  const adapter = getCommandStoreAdapter(ctx);
  const command = createMoveToSlotCommand(
    deviceIndex,
    child.container_id,
    child.slot_id,
    targetSlot.id,
    adapter,
    child.name ?? containerType?.model ?? "device",
  );
  ctx.getHistory().execute(command);
  ctx.markDirty();
  return true;
}
