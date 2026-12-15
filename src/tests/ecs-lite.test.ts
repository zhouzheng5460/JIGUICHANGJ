import { describe, expect, it } from "vitest";
import {
  EcsLiteWorld,
  EntityKind,
  RenderDirtyBit,
} from "$lib/three/ecs/ecs-lite";

const identity = (x: number): number => x;

describe("ECS-lite world", () => {
  it("keeps stable ids for 2D keys and upgrades sim entity kinds", () => {
    const world = new EcsLiteWorld();
    const eid = world.getOrCreate("rack-1:card-1", EntityKind.Static);
    expect(world.getOrCreate("rack-1:card-1", EntityKind.Static)).toBe(eid);
    expect(world.getEntityId("rack-1:card-1")).toBe(eid);

    world.setKind(eid, EntityKind.Card);
    expect(world.stats().activeEntities).toBe(1);
    expect(world.stats().entities).toBe(1);
  });

  it("accumulates transform deltas from local sync fast paths", () => {
    const world = new EcsLiteWorld();
    world.applyTransformDelta("rack-1:breaker-1", 0.009);
    world.applyTransformDelta("rack-1:breaker-1", -0.004);
    const transform = world.getTransform("rack-1:breaker-1");
    expect(transform.x).toBeCloseTo(0.005, 6);
    expect(transform.y).toBe(0);
    expect(transform.z).toBe(0);
    expect(world.stats().transformWrites).toBe(2);
  });

  it("advances motion components and exposes render dirty bits", () => {
    const world = new EcsLiteWorld();
    const eid = world.getOrCreate("rack-1:card-1", EntityKind.Card);
    world.startMotion(eid, 0, 1, 1000, 2000);
    expect(world.consumeRenderDirty() & RenderDirtyBit.Card).toBe(
      RenderDirtyBit.Card,
    );

    expect(world.advance(2000, identity, {
      cardMoveRatio: 0.75,
      cardFadeStart: 0.35,
    })).toBe(1);
    const motion = world.getMotion(eid);
    expect(motion.active).toBe(true);
    expect(motion.rawTime).toBeCloseTo(0.5, 5);
    expect(motion.progress).toBeCloseTo(0.5, 5);
    expect(motion.moveEased).toBeCloseTo(2 / 3, 5);
    expect(motion.fadeEased).toBeCloseTo(0.230769, 5);
    expect(world.consumeRenderDirty() & RenderDirtyBit.Card).toBe(
      RenderDirtyBit.Card,
    );
    expect(world.consumeRenderDirty()).toBe(0);
  });

  it("finishes motion at target and keeps state for the next toggle", () => {
    const world = new EcsLiteWorld();
    const eid = world.getOrCreate("rack-1:breaker-1", EntityKind.Breaker);
    world.startMotion(eid, 0, 1, 0, 100);
    world.advance(100, identity, {
      cardMoveRatio: 0.75,
      cardFadeStart: 0.35,
    });
    expect(world.getMotion(eid).done).toBe(true);
    world.finishMotion(eid);
    expect(world.getMotion(eid).active).toBe(false);
    expect(world.stats().activeMotions).toBe(0);
  });

  it("retires projections without losing eid or generation", () => {
    const world = new EcsLiteWorld();
    const key = "rack-1:card-1";
    const eid = world.getOrCreate(key, EntityKind.Card);
    world.addRenderSlot(eid, "rack-1|shared-detail|bucket-a", 3);
    world.addRenderSlot(eid, "rack-1|label-atlas", 7);
    expect(world.getRenderSlots(eid)).toHaveLength(2);

    expect(world.deactivate(key)).toBe(true);
    expect(world.isActive(key)).toBe(false);
    expect(world.getEntityId(key)).toBe(eid);
    expect(world.listEntities()[0]?.visible).toBe(false);
    expect(world.stats().deactivatedEntities).toBe(1);

    expect(world.getOrCreate(key, EntityKind.Card)).toBe(eid);
    expect(world.isActive(key)).toBe(true);
    expect((world.listEntities()[0]?.generation ?? 0) >= 2).toBe(true);
  });

  it("overwrites projected transform from 2D authority", () => {
    const world = new EcsLiteWorld();
    world.applyTransformDelta("rack-1:breaker-1", 0.5);
    world.setTransform("rack-1:breaker-1", 0.125, 0.25, 0.375);
    expect(world.getTransform("rack-1:breaker-1")).toEqual({
      x: 0.125,
      y: 0.25,
      z: 0.375,
    });
    expect(world.stats().transformWrites).toBe(2);
  });
});
