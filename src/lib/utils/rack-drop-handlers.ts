/**
 * Rack Drop Event Handlers
 * Dispatches resolved drop actions into Svelte custom events.
 * Extracted from Rack.svelte to reduce component size.
 */

import type { DeviceFace } from "$lib/types";
import type { DropAction } from "$lib/utils/rack-drop-coordinator";
import {
  buildCollisionMessage,
  resolveDropAction,
  type DropCoordinateInput,
  type RackDimensions,
} from "$lib/utils/rack-drop-coordinator";
import type { Rack, DeviceType } from "$lib/types";
import type { getLayoutStore } from "$lib/stores/layout.svelte";
import type { getToastStore } from "$lib/stores/toast.svelte";
import { hapticError } from "$lib/utils/haptics";
import { NO_ROOM_MESSAGE } from "$lib/constants/toast-messages";

export interface RackEventCallbacks {
  ondevicemove?: (
    event: CustomEvent<{
      rackId: string;
      deviceIndex: number;
      newPosition: number;
    }>,
  ) => void;
  ondevicemoverack?: (
    event: CustomEvent<{
      sourceRackId: string;
      sourceIndex: number;
      targetRackId: string;
      targetPosition: number;
      face: DeviceFace;
    }>,
  ) => void;
  ondevicedrop?: (
    event: CustomEvent<{
      rackId: string;
      slug: string;
      position: number;
    }>,
  ) => void;
}

/**
 * Dispatch a resolved drop action by firing the appropriate custom event.
 * Handles invalid drops with toast messages and haptic feedback.
 */
export interface DropDispatchContext {
  rack: Rack;
  deviceLibrary: DeviceType[];
  faceFilter?: DeviceFace;
  toastStore: ReturnType<typeof getToastStore>;
  /** Required for container-drop handling in the pointer-drag path. */
  layoutStore?: ReturnType<typeof getLayoutStore>;
  /** Required for container-drop fallback re-resolution. */
  coords?: DropCoordinateInput;
  /** Required for container-drop fallback re-resolution. */
  dims?: RackDimensions;
}

/**
 * Dispatch a resolved drop action by firing the appropriate custom event.
 * Handles invalid drops with toast messages and haptic feedback.
 */
export function dispatchDropAction(
  action: DropAction,
  callbacks: RackEventCallbacks,
  collisionContext?: DropDispatchContext,
): void {
  switch (action.kind) {
    case "internal-move":
      callbacks.ondevicemove?.(
        new CustomEvent("devicemove", {
          detail: {
            rackId: action.rackId,
            deviceIndex: action.deviceIndex,
            newPosition: action.targetU,
          },
        }),
      );
      break;
    case "cross-rack-move":
      callbacks.ondevicemoverack?.(
        new CustomEvent("devicemoverack", {
          detail: {
            sourceRackId: action.sourceRackId,
            sourceIndex: action.sourceIndex,
            targetRackId: action.targetRackId,
            targetPosition: action.targetU,
            face: action.face,
          },
        }),
      );
      break;
    case "palette-drop":
      callbacks.ondevicedrop?.(
        new CustomEvent("devicedrop", {
          detail: {
            rackId: action.rackId,
            slug: action.slug,
            position: action.targetU,
          },
        }),
      );
      break;
    case "container-drop": {
      if (!collisionContext?.layoutStore) break;
      const { layoutStore } = collisionContext;
      const target = action.containerTarget;
      const rackNow = () =>
        layoutStore.racks.find((r) => r.id === action.rackId);
      const childIds = (rack: Rack | undefined) =>
        (rack?.devices ?? [])
          .filter((d) => d.container_id === target.containerId)
          .map((d) => d.id);
      const sourceId =
        action.dragData.type === "rack-device" &&
        action.dragData.sourceRackId === action.rackId &&
        action.dragData.sourceIndex !== undefined
          ? rackNow()?.devices[action.dragData.sourceIndex]?.id
          : undefined;

      // 落在已有模块上：对调两个模块位置，不新增也不删除。
      if (sourceId && target.swapWithDeviceId) {
        layoutStore.swapContainerChildren(
          action.rackId,
          target.containerId,
          sourceId,
          target.swapWithDeviceId,
        );
        break;
      }

      // 拖回自己原来的卡槽：什么也不做，避免「新建 + 删除源」产生抖动。
      if (
        sourceId &&
        target.railInsertIndex === undefined &&
        target.railXStartMM === undefined
      ) {
        const sourceDevice = rackNow()?.devices.find((d) => d.id === sourceId);
        if (
          sourceDevice?.container_id === target.containerId &&
          sourceDevice.slot_id === target.slotId
        ) {
          break;
        }
      }

      // ---- HD 导轨：自由横向摆位，坐标落到 railXStartMM ----
      if (target.railXStartMM !== undefined) {
        const currentIds = childIds(rackNow());

        // 同一条导轨内拖动：只更新坐标，不新增也不删除。
        if (sourceId && currentIds.includes(sourceId)) {
          layoutStore.setDeviceRailX(
            action.rackId,
            sourceId,
            target.railXStartMM,
          );
          break;
        }

        // 同柜已有器件拖到导轨空位：直接改 container_id/slot_id，保留 uuid。
        // 旧的「新建 + 删除」会换 id，逼 3D 重建整柜并丢失灯 / 动画状态。
        const relocated =
          sourceId && action.dragData.sourceRackId === action.rackId
            ? layoutStore.relocateContainerChild(
                action.rackId,
                sourceId,
                target.containerId,
                target.slotId,
                target.position,
              )
            : false;
        const success =
          relocated ||
          layoutStore.placeInContainer(
            action.rackId,
            action.slug,
            target.containerId,
            target.slotId,
            target.position,
          );
        if (success) {
          const newId = relocated
            ? sourceId
            : childIds(rackNow()).find((id) => !currentIds.includes(id));
          if (newId) {
            layoutStore.setDeviceRailX(
              action.rackId,
              newId,
              target.railXStartMM,
            );
          }
          if (
            !relocated &&
            action.dragData.type === "rack-device" &&
            action.dragData.sourceRackId &&
            action.dragData.sourceIndex !== undefined
          ) {
            layoutStore.removeDeviceFromRack(
              action.dragData.sourceRackId,
              action.dragData.sourceIndex,
            );
          }
          break;
        }
        // 放置失败：走下面的通用回退（跳过容器再解析一次）
        if (collisionContext.coords && collisionContext.dims) {
          const fallbackAction = resolveDropAction(
            collisionContext.coords,
            collisionContext.dims,
            collisionContext.rack,
            collisionContext.deviceLibrary,
            action.dragData,
            collisionContext.faceFilter,
            true,
          );
          dispatchDropAction(fallbackAction, callbacks, collisionContext);
        }
        break;
      }

      // 同柜板卡拖到空槽：保留原 device uuid，只换 container_id / slot_id。
      // 这样 3D 走 cardSlot 实例快速路径，不再整柜重建、灯态也不会丢。
      const relocated =
        sourceId && action.dragData.sourceRackId === action.rackId
          ? layoutStore.relocateContainerChild(
              action.rackId,
              sourceId,
              action.containerTarget.containerId,
              action.containerTarget.slotId,
              action.containerTarget.position,
            )
          : false;
      const success =
        relocated ||
        layoutStore.placeInContainer(
          action.rackId,
          action.slug,
          action.containerTarget.containerId,
          action.containerTarget.slotId,
          action.containerTarget.position,
        );
      if (success) {
        if (
          !relocated &&
          action.dragData.type === "rack-device" &&
          action.dragData.sourceRackId &&
          action.dragData.sourceIndex !== undefined
        ) {
          layoutStore.removeDeviceFromRack(
            action.dragData.sourceRackId,
            action.dragData.sourceIndex,
          );
        }
        break;
      }
      // Container placement failed — re-resolve without container detection
      if (collisionContext.coords && collisionContext.dims) {
        const fallbackAction = resolveDropAction(
          collisionContext.coords,
          collisionContext.dims,
          collisionContext.rack,
          collisionContext.deviceLibrary,
          action.dragData,
          collisionContext.faceFilter,
          true, // skip container detection
        );
        dispatchDropAction(fallbackAction, callbacks, collisionContext);
      }
      break;
    }
    case "carrier-drop": {
      if (!collisionContext?.layoutStore) break;
      const { layoutStore } = collisionContext;
      const success = layoutStore.placeDeviceSmart(
        action.rackId,
        action.slug,
        action.targetU,
        action.face,
      );
      if (!success) {
        hapticError();
        collisionContext.toastStore.showToast(NO_ROOM_MESSAGE, "warning", 3000);
        break;
      }
      if (
        action.dragData.type === "rack-device" &&
        action.dragData.sourceRackId &&
        action.dragData.sourceIndex !== undefined
      ) {
        layoutStore.removeDeviceFromRack(
          action.dragData.sourceRackId,
          action.dragData.sourceIndex,
        );
      }
      break;
    }
    case "invalid": {
      hapticError();
      if (collisionContext) {
        // An explicit message (e.g. the honest "requires a chassis" case) wins
        // over the collision-derived one, which has no device to name here.
        const message =
          action.message ??
          buildCollisionMessage(
            action.feedback,
            collisionContext.rack,
            collisionContext.deviceLibrary,
            action.deviceHeight,
            action.targetU,
            action.excludeIndex,
            collisionContext.faceFilter,
          );
        if (message) {
          collisionContext.toastStore.showToast(message, "warning", 3000);
        }
      }
      break;
    }
  }
}
