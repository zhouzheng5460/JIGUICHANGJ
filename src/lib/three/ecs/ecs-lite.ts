/**
 * Rack3D ECS-lite 渲染实体表。
 *
 * 设计边界：
 * - 2D layout store 仍是唯一真相源；这里只保存 3D 渲染投影需要的数据。
 * - 组件使用 SoA 平行数组，实体 id 是本会话内单调递增的整数，不和 2D UUID 互相替代。
 * - 系统只做数据推进与脏标记，不创建 Mesh / Material，不触发 WebGPU 管线变化。
 * - 当前阶段接入状态/动画与位置增量，静态建模仍由 RackSceneController 负责。
 */

export const EntityKind = {
  Static: 0,
  Card: 1,
  Breaker: 2,
  Lan: 3,
} as const;
export type EntityKindValue = (typeof EntityKind)[keyof typeof EntityKind];

/** 渲染池脏位：系统管线用它决定本帧要刷新哪些 InstancedMesh 池。 */
export const RenderDirtyBit = {
  Card: 1 << 0,
  Breaker: 1 << 1,
  Lan: 1 << 2,
} as const;

export type EaseFn = (x: number) => number;

export interface MotionView {
  active: boolean;
  done: boolean;
  from: number;
  to: number;
  rawTime: number;
  progress: number;
  /** 板卡位移专用：前 CARD_MOVE_MS / CARD_SIM_MS 段完成。 */
  moveEased: number;
  /** 板卡/网线渐隐专用：从 CARD_FADE_START 起与位移尾段重叠。 */
  fadeEased: number;
}

export interface AdvanceOptions {
  cardMoveRatio: number;
  cardFadeStart: number;
}

export interface EcsLiteStats {
  entities: number;
  activeEntities: number;
  deactivatedEntities: number;
  activeMotions: number;
  systemTicks: number;
  motionWrites: number;
  transformWrites: number;
  stateWrites: number;
  lastAdvanced: number;
  renderDirty: number;
  renderSlots: number;
  resets: number;
}

/** 一个实体可以占用多个实例池槽位（detail / 灯 / 图集 / 占位 / LAN 等）。 */
export interface EcsRenderSlot {
  batchKey: string;
  index: number;
}

/** 调试探针用：不暴露可变数组，避免外部意外改写 ECS 内部状态。 */
export interface EcsEntityView {
  key: string;
  eid: number;
  active: boolean;
  kind: EntityKindValue;
  generation: number;
  batch: string | null;
  instanceIndex: number;
  visible: boolean;
  slots: EcsRenderSlot[];
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

export class EcsLiteWorld {
  private capacity = 0;
  private nextEid = 1;
  private keyToEid = new Map<string, number>();
  private keys: Array<string | undefined> = [];

  private active: Uint8Array<ArrayBufferLike> = new Uint8Array(0);
  private kind: Uint8Array<ArrayBufferLike> = new Uint8Array(0);
  private version: Uint32Array<ArrayBufferLike> = new Uint32Array(0);

  /** 位置 / 速度组件：位置参与横轨和换槽快速路径，速度预留给连续运动。 */
  private transformX: Float32Array<ArrayBufferLike> = new Float32Array(0);
  private transformY: Float32Array<ArrayBufferLike> = new Float32Array(0);
  private transformZ: Float32Array<ArrayBufferLike> = new Float32Array(0);
  private velocityX: Float32Array<ArrayBufferLike> = new Float32Array(0);
  private velocityY: Float32Array<ArrayBufferLike> = new Float32Array(0);
  private velocityZ: Float32Array<ArrayBufferLike> = new Float32Array(0);

  /** 动画组件：startedAt/duration 用 Float64，避免长时间会话的毫秒精度损失。 */
  private motionActive: Uint8Array<ArrayBufferLike> = new Uint8Array(0);
  private motionDone: Uint8Array<ArrayBufferLike> = new Uint8Array(0);
  private motionFrom: Float32Array<ArrayBufferLike> = new Float32Array(0);
  private motionTo: Float32Array<ArrayBufferLike> = new Float32Array(0);
  private motionStartedAt: Float64Array<ArrayBufferLike> = new Float64Array(0);
  private motionDuration: Float64Array<ArrayBufferLike> = new Float64Array(0);
  private motionRaw: Float32Array<ArrayBufferLike> = new Float32Array(0);
  private motionProgress: Float32Array<ArrayBufferLike> = new Float32Array(0);
  private motionMoveEased: Float32Array<ArrayBufferLike> = new Float32Array(0);
  private motionFadeEased: Float32Array<ArrayBufferLike> = new Float32Array(0);

  /** 渲染组件：实例槽位与脏标记，不持有 Three.js 对象引用。 */
  private renderBatch: Array<string | undefined> = [];
  private renderInstance: Int32Array<ArrayBufferLike> = new Int32Array(0);
  private renderVisible: Uint8Array<ArrayBufferLike> = new Uint8Array(0);
  private renderVersion: Uint32Array<ArrayBufferLike> = new Uint32Array(0);
  /** 常驻投影实体的多池实例槽位；单个 eid 可同时出现在多个 InstancedMesh 中。 */
  private renderSlots: Array<EcsRenderSlot[]> = [];

  private renderDirty = 0;
  private systemTicks = 0;
  private motionWrites = 0;
  private transformWrites = 0;
  private stateWrites = 0;
  private lastAdvanced = 0;
  private resets = 0;

  private readonly motionView: MotionView = {
    active: false,
    done: false,
    from: 0,
    to: 0,
    rawTime: 0,
    progress: 0,
    moveEased: 0,
    fadeEased: 0,
  };

  constructor() {
    this.reset();
  }

  /** 全量重建时清空会话内实体；累计计数器保留，便于诊断长期行为。 */
  reset(): void {
    this.capacity = 0;
    this.nextEid = 1;
    this.keyToEid.clear();
    this.keys = [];

    this.active = new Uint8Array(0);
    this.kind = new Uint8Array(0);
    this.version = new Uint32Array(0);
    this.transformX = new Float32Array(0);
    this.transformY = new Float32Array(0);
    this.transformZ = new Float32Array(0);
    this.velocityX = new Float32Array(0);
    this.velocityY = new Float32Array(0);
    this.velocityZ = new Float32Array(0);
    this.motionActive = new Uint8Array(0);
    this.motionDone = new Uint8Array(0);
    this.motionFrom = new Float32Array(0);
    this.motionTo = new Float32Array(0);
    this.motionStartedAt = new Float64Array(0);
    this.motionDuration = new Float64Array(0);
    this.motionRaw = new Float32Array(0);
    this.motionProgress = new Float32Array(0);
    this.motionMoveEased = new Float32Array(0);
    this.motionFadeEased = new Float32Array(0);
    this.renderBatch = [];
    this.renderInstance = new Int32Array(0);
    this.renderVisible = new Uint8Array(0);
    this.renderVersion = new Uint32Array(0);
    this.renderSlots = [];

    this.renderDirty = 0;
    this.lastAdvanced = 0;
    this.resets += 1;
  }

  private ensure(size: number): void {
    if (size <= this.capacity) return;
    const next = Math.max(64, this.capacity * 2, size);
    const f32 = (
      source: Float32Array<ArrayBufferLike>,
    ): Float32Array<ArrayBufferLike> => {
      const target = new Float32Array(next);
      target.set(source);
      return target;
    };
    const f64 = (
      source: Float64Array<ArrayBufferLike>,
    ): Float64Array<ArrayBufferLike> => {
      const target = new Float64Array(next);
      target.set(source);
      return target;
    };
    const u8 = (
      source: Uint8Array<ArrayBufferLike>,
    ): Uint8Array<ArrayBufferLike> => {
      const target = new Uint8Array(next);
      target.set(source);
      return target;
    };
    const u32 = (
      source: Uint32Array<ArrayBufferLike>,
    ): Uint32Array<ArrayBufferLike> => {
      const target = new Uint32Array(next);
      target.set(source);
      return target;
    };
    const i32 = (
      source: Int32Array<ArrayBufferLike>,
    ): Int32Array<ArrayBufferLike> => {
      const target = new Int32Array(next);
      target.set(source);
      return target;
    };

    this.active = u8(this.active);
    this.kind = u8(this.kind);
    this.version = u32(this.version);
    this.transformX = f32(this.transformX);
    this.transformY = f32(this.transformY);
    this.transformZ = f32(this.transformZ);
    this.velocityX = f32(this.velocityX);
    this.velocityY = f32(this.velocityY);
    this.velocityZ = f32(this.velocityZ);
    this.motionActive = u8(this.motionActive);
    this.motionDone = u8(this.motionDone);
    this.motionFrom = f32(this.motionFrom);
    this.motionTo = f32(this.motionTo);
    this.motionStartedAt = f64(this.motionStartedAt);
    this.motionDuration = f64(this.motionDuration);
    this.motionRaw = f32(this.motionRaw);
    this.motionProgress = f32(this.motionProgress);
    this.motionMoveEased = f32(this.motionMoveEased);
    this.motionFadeEased = f32(this.motionFadeEased);
    this.renderInstance = i32(this.renderInstance);
    this.renderVisible = u8(this.renderVisible);
    this.renderVersion = u32(this.renderVersion);
    this.capacity = next;
  }

  getEntityId(key: string): number | undefined {
    return this.keyToEid.get(key);
  }

  /** 已有实体不覆盖 kind；sim 注册时显式调用 setKind() 升级类型。 */
  getOrCreate(key: string, initialKind: EntityKindValue): number {
    const existing = this.keyToEid.get(key);
    if (existing !== undefined) {
      // 删除后又被撤销恢复：eid 保持不变，只提升 generation 并重新激活。
      // 这样实例槽位与 2D UUID 的映射不会因一次误删而整体抖动。
      if ((this.active[existing] ?? 0) === 0) {
        this.active[existing] = 1;
        this.renderVisible[existing] = 1;
        this.version[existing] = (this.version[existing] ?? 0) + 1;
        this.markRenderDirty(this.kind[existing] ?? initialKind);
      }
      return existing;
    }
    const eid = this.nextEid;
    this.nextEid += 1;
    this.ensure(eid + 1);
    this.keyToEid.set(key, eid);
    this.keys[eid] = key;
    this.active[eid] = 1;
    this.kind[eid] = initialKind;
    this.version[eid] = 1;
    this.renderVisible[eid] = 1;
    this.renderSlots[eid] = [];
    return eid;
  }

  setKind(eid: number, kind: EntityKindValue): void {
    if (eid <= 0 || eid >= this.nextEid) return;
    this.kind[eid] = kind;
    this.version[eid] = (this.version[eid] ?? 0) + 1;
  }

  registerRender(eid: number, batchKey: string, instanceIndex: number): void {
    if (eid <= 0 || eid >= this.nextEid) return;
    this.renderBatch[eid] = batchKey;
    this.renderInstance[eid] = instanceIndex;
    this.renderVersion[eid] = (this.renderVersion[eid] ?? 0) + 1;
  }

  setRenderVisible(eid: number, visible: boolean): void {
    if (eid <= 0 || eid >= this.nextEid) return;
    const next = visible ? 1 : 0;
    if ((this.renderVisible[eid] ?? 0) === next) return;
    this.renderVisible[eid] = next;
    this.renderVersion[eid] = (this.renderVersion[eid] ?? 0) + 1;
    this.markRenderDirty(this.kind[eid] ?? EntityKind.Static);
  }

  /** 清空该实体的全部实例槽位记录；GPU 实例批重建后由 controller 重新登记。 */
  clearRenderSlots(eid: number): void {
    if (eid <= 0 || eid >= this.nextEid) return;
    this.renderSlots[eid] = [];
    this.renderVersion[eid] = (this.renderVersion[eid] ?? 0) + 1;
  }

  /** 登记一个实例池槽位；同一 eid 可登记 detail / 灯 / 图集 / LAN 等多个槽位。 */
  addRenderSlot(eid: number, batchKey: string, index: number): void {
    if (eid <= 0 || eid >= this.nextEid) return;
    const list = this.renderSlots[eid] ?? [];
    list.push({ batchKey, index });
    this.renderSlots[eid] = list;
    this.renderVersion[eid] = (this.renderVersion[eid] ?? 0) + 1;
  }

  getRenderSlots(eid: number): EcsRenderSlot[] {
    if (eid <= 0 || eid >= this.nextEid) return [];
    return (this.renderSlots[eid] ?? []).map((slot) => ({ ...slot }));
  }

  /**
   * 2D 设备删除：投影实体退休而不立刻释放。
   * eid / generation 保留，实例槽位改为隐藏，撤销恢复时可直接复用。
   */
  deactivate(key: string): boolean {
    const eid = this.keyToEid.get(key);
    if (eid === undefined || (this.active[eid] ?? 0) === 0) return false;
    this.active[eid] = 0;
    this.renderVisible[eid] = 0;
    this.motionActive[eid] = 0;
    this.motionDone[eid] = 0;
    this.version[eid] = (this.version[eid] ?? 0) + 1;
    this.markRenderDirty(this.kind[eid] ?? EntityKind.Static);
    return true;
  }

  /** 真正移除 key→eid 映射；eid 本身不复用，避免旧引用误命中。 */
  release(key: string): boolean {
    const eid = this.keyToEid.get(key);
    if (eid === undefined) return false;
    this.deactivate(key);
    this.keyToEid.delete(key);
    this.keys[eid] = undefined;
    this.renderSlots[eid] = [];
    return true;
  }

  isActive(key: string): boolean {
    const eid = this.keyToEid.get(key);
    return eid !== undefined && (this.active[eid] ?? 0) === 1;
  }

  /** 用 2D 权威数据覆盖投影位置，而不是在旧值上叠加增量。 */
  setTransform(key: string, x: number, y: number, z: number): void {
    const eid = this.getOrCreate(key, EntityKind.Static);
    this.transformX[eid] = x;
    this.transformY[eid] = y;
    this.transformZ[eid] = z;
    this.version[eid] = (this.version[eid] ?? 0) + 1;
    this.transformWrites += 1;
  }

  /** 调试快照：只读实体视角，供 debugProbe 暴露稳定 eid 与实例槽位。 */
  listEntities(): EcsEntityView[] {
    const views: EcsEntityView[] = [];
    for (const [key, eid] of this.keyToEid) {
      views.push({
        key,
        eid,
        active: (this.active[eid] ?? 0) === 1,
        kind: (this.kind[eid] ?? EntityKind.Static) as EntityKindValue,
        generation: this.version[eid] ?? 0,
        batch: this.renderBatch[eid] ?? null,
        instanceIndex: this.renderInstance[eid] ?? -1,
        visible: (this.renderVisible[eid] ?? 0) === 1,
        slots: this.getRenderSlots(eid),
      });
    }
    return views;
  }

  private markRenderDirty(kind: number): void {
    if (kind === EntityKind.Card) this.renderDirty |= RenderDirtyBit.Card;
    else if (kind === EntityKind.Breaker) {
      this.renderDirty |= RenderDirtyBit.Breaker;
    } else if (kind === EntityKind.Lan) this.renderDirty |= RenderDirtyBit.Lan;
  }

  applyTransformDelta(key: string, dx: number, dy = 0, dz = 0): void {
    const eid = this.getOrCreate(key, EntityKind.Static);
    this.transformX[eid] = (this.transformX[eid] ?? 0) + dx;
    this.transformY[eid] = (this.transformY[eid] ?? 0) + dy;
    this.transformZ[eid] = (this.transformZ[eid] ?? 0) + dz;
    this.version[eid] = (this.version[eid] ?? 0) + 1;
    this.transformWrites += 1;
  }

  getTransform(key: string): { x: number; y: number; z: number } {
    const eid = this.keyToEid.get(key);
    if (eid === undefined) return { x: 0, y: 0, z: 0 };
    return {
      x: this.transformX[eid] ?? 0,
      y: this.transformY[eid] ?? 0,
      z: this.transformZ[eid] ?? 0,
    };
  }

  startMotion(
    eid: number,
    from: number,
    to: number,
    startedAt: number,
    duration: number,
  ): void {
    if (eid <= 0 || eid >= this.nextEid) return;
    this.ensure(eid + 1);
    this.motionActive[eid] = 1;
    this.motionDone[eid] = 0;
    this.motionFrom[eid] = from;
    this.motionTo[eid] = to;
    this.motionStartedAt[eid] = startedAt;
    this.motionDuration[eid] = Math.max(1, duration);
    this.motionRaw[eid] = 0;
    this.motionProgress[eid] = from;
    this.motionMoveEased[eid] = from;
    this.motionFadeEased[eid] = to > from ? 1 : 0;
    this.stateWrites += 1;
    this.motionWrites += 1;
    this.markRenderDirty(this.kind[eid] ?? EntityKind.Static);
  }

  /** motionSystem：只推进组件数组并打脏位，不接触 Three.js 对象。 */
  advance(now: number, ease: EaseFn, options: AdvanceOptions): number {
    let advanced = 0;
    const moveRatio = Math.min(1, Math.max(0.01, options.cardMoveRatio));
    const fadeStart = Math.min(1, Math.max(0, options.cardFadeStart));
    for (let eid = 1; eid < this.nextEid; eid += 1) {
      if ((this.active[eid] ?? 0) === 0 || (this.motionActive[eid] ?? 0) === 0) {
        continue;
      }
      const startedAt = this.motionStartedAt[eid] ?? 0;
      const duration = this.motionDuration[eid] ?? 1;
      const raw = clamp01((now - startedAt) / duration);
      const from = this.motionFrom[eid] ?? 0;
      const to = this.motionTo[eid] ?? 0;
      const delta = to - from;
      const moveT = clamp01(raw / moveRatio);
      const fadeT = clamp01((raw - fadeStart) / (1 - fadeStart));

      this.motionRaw[eid] = raw;
      this.motionProgress[eid] = from + delta * ease(raw);
      this.motionMoveEased[eid] = from + delta * ease(moveT);
      this.motionFadeEased[eid] = ease(fadeT);
      this.motionDone[eid] = raw >= 1 ? 1 : 0;
      advanced += 1;
      this.markRenderDirty(this.kind[eid] ?? EntityKind.Static);
    }
    this.lastAdvanced = advanced;
    this.systemTicks += 1;
    return advanced;
  }

  getMotion(eid: number): MotionView {
    const view = this.motionView;
    if (eid <= 0 || eid >= this.nextEid || (this.motionActive[eid] ?? 0) === 0) {
      view.active = false;
      view.done = false;
      view.from = 0;
      view.to = 0;
      view.rawTime = 0;
      view.progress = 0;
      view.moveEased = 0;
      view.fadeEased = 0;
      return view;
    }
    view.active = true;
    view.done = (this.motionDone[eid] ?? 0) === 1;
    view.from = this.motionFrom[eid] ?? 0;
    view.to = this.motionTo[eid] ?? 0;
    view.rawTime = this.motionRaw[eid] ?? 0;
    view.progress = this.motionProgress[eid] ?? 0;
    view.moveEased = this.motionMoveEased[eid] ?? 0;
    view.fadeEased = this.motionFadeEased[eid] ?? 0;
    return view;
  }

  finishMotion(eid: number): void {
    if (eid <= 0 || eid >= this.nextEid || (this.motionActive[eid] ?? 0) === 0) {
      return;
    }
    const to = this.motionTo[eid] ?? 0;
    this.motionActive[eid] = 0;
    this.motionDone[eid] = 0;
    this.motionRaw[eid] = 1;
    this.motionProgress[eid] = to;
    this.motionMoveEased[eid] = to;
    this.motionFadeEased[eid] = to > 0 ? 0 : 1;
  }

  consumeRenderDirty(): number {
    const dirty = this.renderDirty;
    this.renderDirty = 0;
    return dirty;
  }

  stats(): EcsLiteStats {
    let activeEntities = 0;
    let deactivatedEntities = 0;
    let activeMotions = 0;
    let renderSlots = 0;
    for (let eid = 1; eid < this.nextEid; eid += 1) {
      if ((this.active[eid] ?? 0) !== 0) activeEntities += 1;
      else deactivatedEntities += 1;
      if ((this.motionActive[eid] ?? 0) !== 0) activeMotions += 1;
      renderSlots += (this.renderSlots[eid] ?? []).length;
    }
    return {
      entities: this.nextEid - 1,
      activeEntities,
      deactivatedEntities,
      activeMotions,
      systemTicks: this.systemTicks,
      motionWrites: this.motionWrites,
      transformWrites: this.transformWrites,
      stateWrites: this.stateWrites,
      lastAdvanced: this.lastAdvanced,
      renderDirty: this.renderDirty,
      renderSlots,
      resets: this.resets,
    };
  }
}
