/**
 * Canvas panzoom lifecycle
 *
 * Owns panzoom instance construction with Rackula's wheel and mousedown
 * gating rules, extracted from Canvas.svelte (#1610) so the component only
 * keeps reactive wiring. Logging stays on the same debug channel as before.
 */
import panzoom from "panzoom";
import { debug } from "$lib/utils/debug";
import {
  shiftScrollPan,
  panBlockReason,
  type CanvasPointerTarget,
} from "$lib/utils/canvas-coordinates";
import { getPlacementStore } from "$lib/stores/placement.svelte";

type PanzoomInstance = ReturnType<typeof panzoom>;

export interface CanvasPanzoomOptions {
  minZoom: number;
  maxZoom: number;
  /** 中键拖拽平移期间的画布状态回调（屏蔽选中/放置手势）。 */
  onMiddlePanChange?: (panning: boolean) => void;
  /** 中键平移结束后的视口落库回调。 */
  onMiddlePanCommit?: () => void;
}

/**
 * Minimum distance (in CSS pixels) a single-finger touch must travel before
 * the gesture is treated as a drag/pan rather than a tap. Below this,
 * touchmove events are swallowed so panzoom never fires panstart and a tap is
 * not misread as a micro-drag. This is the foundation for pinch-zoom and
 * two-finger pan (#2463), which build on top of this threshold.
 */
export const DRAG_THRESHOLD_PX = 8;

/**
 * Stateful drag-threshold gate for single-finger touch gestures on the canvas.
 *
 * Records the touchstart position on {@link onStart}, then {@link shouldBlock}
 * returns true for sub-threshold moves (the gesture looks like a tap) and
 * false once the threshold is exceeded (the gesture is a drag). Once exceeded,
 * all subsequent moves in the same gesture pass through so panzoom can pan
 * without per-frame re-evaluation. The gate resets on the next onStart.
 */
export function createTouchDragThreshold(thresholdPx = DRAG_THRESHOLD_PX) {
  let startX = 0;
  let startY = 0;
  let hasExceeded = false;

  return {
    onStart(x: number, y: number): void {
      startX = x;
      startY = y;
      hasExceeded = false;
    },
    shouldBlock(x: number, y: number): boolean {
      if (hasExceeded) return false;
      const distance = Math.hypot(x - startX, y - startY);
      if (distance >= thresholdPx) {
        hasExceeded = true;
        return false;
      }
      return true;
    },
    reset(): void {
      hasExceeded = false;
    },
  };
}

/**
 * Create the panzoom instance for the canvas container.
 *
 * Behaviour:
 * - Shift+scroll pans horizontally instead of zooming.
 * - Normal scroll zooms centered on the cursor (panzoom default).
 * - Mousedown on draggable elements or rack areas blocks panning so
 *   drag-drop and rack selection keep working; only the canvas background
 *   starts a pan.
 * - Double-click zoom is disabled (zoom is handled via the toolbar).
 *
 * The caller owns disposal (via the canvas store).
 */
export function createCanvasPanzoom(
  container: HTMLElement,
  {
    minZoom,
    maxZoom,
    onMiddlePanChange,
    onMiddlePanCommit,
  }: CanvasPanzoomOptions,
): PanzoomInstance {
  // Claim all touch gestures for the canvas so the browser does not intercept
  // pans or pinches with native scrolling/zooming. Panzoom handles panning,
  // and the drag-threshold listeners below disambiguate taps from micro-drags.
  // This is the foundation for pinch-zoom and two-finger pan (#2463).
  container.style.touchAction = "none";

  const threshold = createTouchDragThreshold();
  const placementStore = getPlacementStore();

  // Capture-phase touch listeners that implement the drag threshold. They fire
  // before panzoom's own touchstart (target phase) and document-level touchmove
  // (bubble phase), allowing us to swallow sub-threshold moves so panzoom never
  // fires panstart for a tap.
  const onTouchStart = (e: TouchEvent) => {
    if (e.touches.length !== 1) return;
    // While placing, the touch belongs to the rack (tap-to-place); panzoom's
    // onTouch hook also returns false so it does not claim the gesture.
    if (placementStore.isPlacing) return;
    const touch = e.touches[0];
    if (touch) threshold.onStart(touch.clientX, touch.clientY);
  };

  const onTouchMove = (e: TouchEvent) => {
    if (e.touches.length !== 1) return;
    // While placing, do not intercept: the touch passes through to the rack.
    if (placementStore.isPlacing) return;
    const touch = e.touches[0];
    if (!touch) return;
    if (threshold.shouldBlock(touch.clientX, touch.clientY)) {
      // Sub-threshold movement: suppress panzoom panstart and browser scroll.
      e.preventDefault();
      e.stopPropagation();
    }
  };

  container.addEventListener("touchstart", onTouchStart, {
    capture: true,
    passive: true,
  });
  container.addEventListener("touchmove", onTouchMove, {
    capture: true,
    passive: false,
  });

  const instance = panzoom(container, {
    minZoom,
    maxZoom,
    smoothScroll: false,
    // Disable default zoom on double-click (we handle zoom via toolbar)
    zoomDoubleClickSpeed: 1,
    // While the place or move tool is active, let touch events pass through to
    // the rack SVG for tap-to-place. Returning false tells panzoom not to
    // preventDefault/stopPropagation, so the touch reaches the rack. An edit
    // gesture must not scroll the canvas.
    onTouch: (_e: TouchEvent) => {
      if (placementStore.isPlacing) return false;
      return true;
    },
    // Handle wheel events for zoom and Shift+scroll for horizontal pan
    beforeWheel: (e: WheelEvent) => {
      // Shift+scroll = horizontal pan instead of zoom
      if (e.shiftKey) {
        debug.log("beforeWheel: Shift+scroll, performing horizontal pan");
        // Panzoom doesn't do Shift+scroll pan, so we pan manually using the
        // vertical scroll delta as a horizontal pan amount
        const next = shiftScrollPan(instance.getTransform(), e.deltaY);
        instance.moveTo(next.x, next.y);
        if (e.cancelable) {
          e.preventDefault();
        }
        return true; // Tell panzoom to ignore this wheel event (we handled it)
      }
      // Normal scroll = zoom centered on cursor (panzoom default behavior)
      debug.log("beforeWheel: zoom at cursor position");
      return false; // Let panzoom handle zoom
    },
    // Allow panning only when not interacting with drag targets or racks
    beforeMouseDown: (e: MouseEvent) => {
      const reason = panBlockReason(e.target as CanvasPointerTarget | null);

      if (reason === "draggable") {
        debug.log("beforeMouseDown: blocking pan for draggable element");
        return true; // Block panning, let drag-drop work
      }

      if (reason === "rack-area") {
        debug.log("beforeMouseDown: blocking pan for rack area element");
        return true; // Block panning, let rack selection work
      }

      debug.log("beforeMouseDown: allowing pan on canvas background");
      return false;
    },
    // Filter out drag events from panzoom handling
    filterKey: () => true,
  });

  // panzoom 把「button===1」也当成左键；在容器空白区域（事件 target 就是容器本身）
  // 捕获阶段 stopPropagation 不会阻止同一节点上的 panzoom mousedown 监听，于是
  // panzoom 与这里的中键平移同时写 transform，表现为空白区域移动速度翻倍。
  // 整段中键手势统一用 stopImmediatePropagation，并额外吞掉 mousemove。
  const MIDDLE_BUTTON = 1;
  const MIDDLE_BUTTON_MASK = 4;
  let middlePanCleanup: (() => void) | null = null;

  const onMiddleMouseEvent = (e: MouseEvent): void => {
    if (e.button !== MIDDLE_BUTTON || !container.contains(e.target as Node)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  };

  const onMiddlePointerDown = (e: PointerEvent): void => {
    if (e.pointerType !== "mouse" || e.button !== MIDDLE_BUTTON) return;
    if (!container.contains(e.target as Node)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    middlePanCleanup?.();
    // getTransform() 返回 panzoom 内部对象引用；moveTo() 会原地改它。
    // 若直接保存引用，start.x 会随每次 moveTo 累加，表现为越拖越快。
    const start = { ...instance.getTransform() };
    const startX = e.clientX;
    const startY = e.clientY;
    let moved = false;
    onMiddlePanChange?.(true);
    try {
      container.setPointerCapture(e.pointerId);
    } catch {
      // Tests may not implement pointer capture.
    }

    // panzoom 走的是 document 上的 mousemove；只拦 pointermove 不够。
    const onMiddleMouseMove = (move: MouseEvent): void => {
      if ((move.buttons & MIDDLE_BUTTON_MASK) === 0) return;
      move.preventDefault();
      move.stopImmediatePropagation();
    };
    const onMove = (move: PointerEvent): void => {
      if (move.pointerId !== e.pointerId) return;
      move.preventDefault();
      move.stopImmediatePropagation();
      const dx = move.clientX - startX;
      const dy = move.clientY - startY;
      if (Math.hypot(dx, dy) >= DRAG_THRESHOLD_PX) moved = true;
      if (moved) instance.moveTo(start.x + dx, start.y + dy);
    };
    const cleanup = (): void => {
      document.removeEventListener("mousemove", onMiddleMouseMove, true);
      document.removeEventListener("pointermove", onMove, true);
      document.removeEventListener("pointerup", onUp, true);
      document.removeEventListener("pointercancel", onUp, true);
      try {
        container.releasePointerCapture(e.pointerId);
      } catch {
        // Capture may already be lost.
      }
      middlePanCleanup = null;
    };
    const onUp = (up: PointerEvent): void => {
      if (up.pointerId !== e.pointerId) return;
      cleanup();
      // 与 panzoom 的 panend 口径一致：留给合成 click 一帧窗口后再解除屏蔽。
      window.setTimeout(() => {
        onMiddlePanChange?.(false);
        if (moved) onMiddlePanCommit?.();
      }, 50);
    };
    document.addEventListener("mousemove", onMiddleMouseMove, true);
    document.addEventListener("pointermove", onMove, true);
    document.addEventListener("pointerup", onUp, true);
    document.addEventListener("pointercancel", onUp, true);
    middlePanCleanup = cleanup;
  };
  // 挂在 window 捕获段：机柜/设备内部可能在上层吞掉 pointerdown，只有最外层
  // 统一接管，空白与机柜区域才会走完全相同的中键平移路径。
  window.addEventListener("pointerdown", onMiddlePointerDown, {
    capture: true,
  });
  for (const type of ["mousedown", "mouseup", "click", "auxclick"] as const) {
    window.addEventListener(type, onMiddleMouseEvent, { capture: true });
  }

  // Wrap dispose to clean up the threshold listeners alongside panzoom's own.
  const originalDispose = instance.dispose.bind(instance);
  instance.dispose = () => {
    container.removeEventListener("touchstart", onTouchStart, {
      capture: true,
    });
    container.removeEventListener("touchmove", onTouchMove, {
      capture: true,
    });
    window.removeEventListener("pointerdown", onMiddlePointerDown, {
      capture: true,
    });
    for (const type of ["mousedown", "mouseup", "click", "auxclick"] as const) {
      window.removeEventListener(type, onMiddleMouseEvent, { capture: true });
    }
    middlePanCleanup?.();
    originalDispose();
  };

  debug.log("Panzoom initialized on container:", container);

  return instance;
}
