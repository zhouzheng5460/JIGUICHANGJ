/**
 * Verb-bar projection: maps the action registry onto the floating verb bars
 * shown when a device or rack is selected. Consumers render these lists
 * directly; dispatch is wired at the call site.
 *
 * Priority: when isDeviceSelected is true, the device list is used regardless
 * of isRackSelected (device selection takes precedence).
 *
 * Two projection modes: the desktop floating verb bar filters out disabled
 * verbs (getVerbsForSelection), while the mobile selection inspector keeps
 * disabled verbs visible but flagged (getSelectionVerbsWithState) so the user
 * sees the control but cannot activate it at a rack boundary.
 */

import {
  getActionById,
  resolveActionLabel,
  type ActionDefinition,
  type ActionEnabledContext,
  type ActionId,
} from "$lib/actions/registry";

/** 按选中设备实际网口数量动态追加，避免非网络板卡显示四个灰色 LAN 按钮。 */
const LAN_PORT_VERB_IDS: ActionId[] = [
  "toggle-lan-port-0",
  "toggle-lan-port-1",
  "toggle-lan-port-2",
  "toggle-lan-port-3",
];

/** Ordered verb ids shown when a device is selected. */
export const DEVICE_VERB_IDS: ActionId[] = [
  "move-device-up",
  "move-device-down",
  "move-device-slot",
  "toggle-sim-state",
  "duplicate-selection",
  "delete-selection",
];

/** Container children get horizontal position verbs instead of U/slot/flip. */
export const CONTAINER_CHILD_VERB_IDS: ActionId[] = [
  "move-container-child-left",
  "move-container-child-right",
  "toggle-sim-state",
  "duplicate-selection",
  "delete-selection",
];

/** Ordered verb ids shown when a rack is selected. */
export const RACK_VERB_IDS: ActionId[] = [
  "duplicate-selection",
  "focus-rack",
  "export-rack",
  "delete-selection",
];

/**
 * Return the verb bar actions appropriate for the current selection, filtered
 * by each action's enabledWhen predicate. Returns an empty array when nothing
 * is selected. Preserves list order.
 */
function idsForSelection(ctx: ActionEnabledContext): ActionId[] {
  if (ctx.isDeviceSelected) {
    const base =
      ctx.canMoveContainerChildLeft || ctx.canMoveContainerChildRight
        ? CONTAINER_CHILD_VERB_IDS
        : DEVICE_VERB_IDS;
    const lanCount = Math.min(
      ctx.lanPorts?.length ?? 0,
      LAN_PORT_VERB_IDS.length,
    );
    // 插在「切换状态」之后、复制/删除之前，和桌面编辑条的顺序一致。
    const simIndex = base.indexOf("toggle-sim-state");
    const cut = simIndex >= 0 ? simIndex + 1 : base.length;
    return [
      ...base.slice(0, cut),
      ...LAN_PORT_VERB_IDS.slice(0, lanCount),
      ...base.slice(cut),
    ];
  }
  if (ctx.isRackSelected) return RACK_VERB_IDS;
  return [];
}

export function getVerbsForSelection(
  ctx: ActionEnabledContext,
): ActionDefinition[] {
  const ids = idsForSelection(ctx);
  if (ids.length === 0) return [];

  const result: ActionDefinition[] = [];
  for (const id of ids) {
    const action = getActionById(id);
    if (!action) continue;
    if (action.enabledWhen === undefined || action.enabledWhen(ctx)) {
      result.push(action);
    }
  }
  return result;
}

/** A projected verb with its resolved disabled state, for surfaces that show disabled controls. */
export interface SelectionVerbItem {
  id: ActionId;
  label: string;
  disabled: boolean;
}

/**
 * Project the selection verbs with their enabledWhen-derived disabled state.
 * Unlike getVerbsForSelection (which filters out disabled verbs for the
 * desktop floating bar), this keeps every verb visible so the mobile
 * selection inspector can render disabled buttons at rack boundaries rather
 * than hiding the control. Returns an empty array when nothing is selected.
 */
export function getSelectionVerbsWithState(
  ctx: ActionEnabledContext,
): SelectionVerbItem[] {
  const ids = idsForSelection(ctx);
  if (ids.length === 0) return [];

  const result: SelectionVerbItem[] = [];
  for (const id of ids) {
    const action = getActionById(id);
    if (!action) continue;
    result.push({
      id: action.id,
      label: resolveActionLabel(action, ctx),
      disabled: action.enabledWhen ? !action.enabledWhen(ctx) : false,
    });
  }
  return result;
}
