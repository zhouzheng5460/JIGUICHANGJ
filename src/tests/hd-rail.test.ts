import { describe, it, expect } from "vitest";
import {
  makeRailSpec,
  layoutRailItems,
  railCanAppend,
  railCanInsert,
  railInsertIndexAt,
  railDeviceSpec,
  allowsRailMount,
  isRailFrameType,
  railPlacementFits,
  railFindFreeStartMM,
  railFindFreeStartNearMM,
  railSnapStartMM,
  clampRailStartMM,
  RAIL_MARGIN_END_MM,
  type RailDeviceSpec,
  type RailItemInput,
} from "$lib/utils/hd-rail";
import { getStarterLibrary } from "$lib/data/starterLibrary";

function spec(wMM: number, heat: "normal" | "hot" = "normal"): RailDeviceSpec {
  return {
    wMM,
    hMM: 90,
    dMM: 60,
    heat,
    minClearanceMM: heat === "hot" ? 9 : 0,
  };
}

function item(id: string, wMM: number, heat: "normal" | "hot" = "normal"): RailItemInput {
  return { id, spec: spec(wMM, heat) };
}

describe("HD 导轨排布引擎（flex 式按实际宽度排布）", () => {
  const rail = makeRailSpec(600); // 有效长度 600 - 2*9 = 582

  it("有效长度 = 导轨长 - 两端余量", () => {
    expect(rail.railLengthMM).toBe(600);
    expect(rail.marginEndMM).toBe(RAIL_MARGIN_END_MM);
    expect(rail.usableMM).toBe(600 - RAIL_MARGIN_END_MM * 2);
  });

  it("空导轨不占长度、不溢出", () => {
    const layout = layoutRailItems([], rail);
    expect(layout.items).toHaveLength(0);
    expect(layout.usedMM).toBe(0);
    expect(layout.overflow).toBe(false);
  });

  it("器件从左端余量处起排，起点吸附到半模（9mm）网格", () => {
    const layout = layoutRailItems([item("a", 35.9), item("b", 40)], rail);
    expect(layout.items[0]!.xStartMM).toBe(9);
    expect(layout.items[0]!.xEndMM).toBeCloseTo(44.9, 5);
    // 44.9 向上吸附到 45
    expect(layout.items[1]!.xStartMM).toBe(45);
    expect(layout.items[1]!.xEndMM).toBe(85);
    expect(layout.items[0]!.gapAfterMM).toBeCloseTo(0.1, 5);
    expect(layout.overflow).toBe(false);
  });

  it("hot 器件与邻居之间留散热间隙（取两者较大值，再吸附到半模网格）", () => {
    const layout = layoutRailItems([item("psu", 40, "hot"), item("brk", 35.9)], rail);
    // 第一个器件起点仍是余量 9；第二个前面至少留 9mm 间隙
    expect(layout.items[0]!.xStartMM).toBe(9);
    expect(layout.items[0]!.xEndMM).toBe(49);
    // 49 + 9 = 58 不是 9mm 的整数倍 → 起点吸附到 63，实际间隙 14mm（≥ 要求的 9mm）
    expect(layout.items[1]!.xStartMM).toBe(63);
    expect(layout.items[0]!.gapAfterMM).toBeGreaterThanOrEqual(9);
    expect(layout.items[0]!.gapAfterMM).toBe(14);
  });

  it("两个 hot 器件之间间隙只取较大值，不叠加", () => {
    const layout = layoutRailItems([item("p1", 40, "hot"), item("p2", 40, "hot")], rail);
    const gap = layout.items[1]!.xStartMM - layout.items[0]!.xEndMM;
    expect(gap).toBeGreaterThanOrEqual(9);
    expect(gap).toBeLessThan(18); // 只取 max(9,9)=9，不是 9+9
  });

  it("总宽超过有效长度 → 溢出并给出超出毫米数", () => {
    const many = Array.from({ length: 12 }, (_, i) => item(`b${i}`, 60));
    const layout = layoutRailItems(many, rail);
    expect(layout.overflow).toBe(true);
    expect(layout.overflowMM).toBeGreaterThan(0);
    expect(layout.items.at(-1)!.warnings).toContain("超出导轨有效长度");
  });

  it("能放几个由实际宽度决定（与格子数无关）", () => {
    const wide = Array.from({ length: 4 }, (_, i) => item(`w${i}`, 132.2, "hot"));
    const narrow = Array.from({ length: 12 }, (_, i) => item(`n${i}`, 35.9));
    expect(layoutRailItems(wide, rail).overflow).toBe(false);
    expect(layoutRailItems(narrow, rail).overflow).toBe(false);
    // 5 个大电源就放不下了
    expect(layoutRailItems([...wide, item("w4", 132.2, "hot")], rail).overflow).toBe(true);
  });

  it("railCanAppend / railCanInsert 按实际宽度判容量", () => {
    const items = [item("a", 40), item("b", 40)];
    expect(railCanAppend(items, item("c", 35.9), rail)).toBe(true);
    expect(railCanAppend(items, item("big", 600), rail)).toBe(false);
    expect(railCanInsert(items, item("c", 35.9), 0, rail)).toBe(true);
    expect(railCanInsert(items, item("big", 600), 1, rail)).toBe(false);
  });

  it("railInsertIndexAt：落在器件左半边插到前面，右半边插到后面", () => {
    const layout = layoutRailItems([item("a", 40), item("b", 40)], rail);
    const [a, b] = layout.items;
    const midA = (a!.xStartMM + a!.xEndMM) / 2;
    const midB = (b!.xStartMM + b!.xEndMM) / 2;
    expect(railInsertIndexAt(layout, a!.xStartMM)).toBe(0);
    expect(railInsertIndexAt(layout, midA - 1)).toBe(0);
    expect(railInsertIndexAt(layout, midA + 1)).toBe(1);
    expect(railInsertIndexAt(layout, midB - 1)).toBe(1);
    expect(railInsertIndexAt(layout, midB + 1)).toBe(2);
    expect(railInsertIndexAt(layout, 9999)).toBe(2);
  });

  it("器件顺序变化会重新推导位置（纯函数、无存储坐标）", () => {
    const items = [item("a", 35.9), item("b", 132.2)];
    const forward = layoutRailItems(items, rail);
    const reversed = layoutRailItems([items[1]!, items[0]!], rail);
    expect(forward.items[0]!.id).toBe("a");
    expect(reversed.items[0]!.id).toBe("b");
    expect(reversed.items[1]!.xStartMM).toBeGreaterThan(forward.items[1]!.xStartMM);
  });

  it("显式毫米坐标覆盖顺序 flex，老布局仍能回退排布", () => {
    const layout = layoutRailItems(
      [{ ...item("a", 40), xStartMM: 180 }, item("b", 35.9)],
      rail,
    );
    expect(layout.items[0]!.xStartMM).toBe(180);
    // b 没有坐标 → 从 a 的末尾继续，吸附到 9mm 网格
    expect(layout.items[1]!.xStartMM).toBe(225);
  });

  it("靠近已有模块边缘时吸附对齐，重叠位置判为放不下", () => {
    const laid = layoutRailItems(
      [{ ...item("a", 40), xStartMM: 100 }],
      rail,
    ).items;
    const snapped = railSnapStartMM(137, spec(35.9), laid, rail);
    expect(snapped).toBe(140);
    expect(railPlacementFits(laid, spec(35.9), snapped, rail)).toBe(true);
    expect(railPlacementFits(laid, spec(35.9), 110, rail)).toBe(false);
  });

  it("落点被夹在导轨两端余量之内", () => {
    expect(clampRailStartMM(999, 40, rail)).toBe(551);
    expect(clampRailStartMM(-50, 40, rail)).toBe(9);
  });
});

describe("HD 导轨器件库定义", () => {
  const lib = getStarterLibrary();

  it("空开 / 电源 / 大电源 的工程尺寸来自参考图", () => {
    const breaker = railDeviceSpec(lib.find((d) => d.slug === "hd-breaker"));
    expect(breaker).not.toBeNull();
    expect(breaker!.wMM).toBeCloseTo(35.9, 1);
    expect(breaker!.hMM).toBeCloseTo(97.9, 1);
    expect(breaker!.heat).toBe("normal");
    expect(breaker!.minClearanceMM).toBe(0);

    const psu = railDeviceSpec(lib.find((d) => d.slug === "hd-psu"));
    expect(psu!.wMM).toBeCloseTo(40, 1);
    expect(psu!.hMM).toBeCloseTo(130, 1);
    expect(psu!.heat).toBe("hot");

    const big = railDeviceSpec(lib.find((d) => d.slug === "hd-psu-large"));
    expect(big!.wMM).toBeCloseTo(132.2, 1);
    expect(big!.hMM).toBeCloseTo(160.4, 1);
  });

  it("板卡不能上导轨；导轨架是单槽 rail 容器", () => {
    expect(allowsRailMount(lib.find((d) => d.slug === "hd-card-16ch"))).toBe(false);
    expect(allowsRailMount(lib.find((d) => d.slug === "hd-psu"))).toBe(true);
    expect(isRailFrameType(lib.find((d) => d.slug === "hd-frame-6u-rail"))).toBe(true);
    expect(isRailFrameType(lib.find((d) => d.slug === "hd-frame-12u-bay"))).toBe(false);
    expect(lib.find((d) => d.slug === "hd-frame-12u-rail")!.slots).toHaveLength(1);
  });
});

describe("railFindFreeStartMM（复制器件时扫描整条导轨空位）", () => {
  const rail = makeRailSpec(600);

  it("源模块紧邻两侧被占时，仍能找到导轨右侧远处的空位", () => {
    // 5 个空开紧密排在左侧（9 / 44.9 / 80.8 / 116.7 / 152.6），右侧大片空白。
    const inputs = Array.from({ length: 5 }, (_, i) =>
      item(`brk-${i}`, 35.9),
    );
    const laid = layoutRailItems(inputs, rail).items;
    const free = railFindFreeStartMM(laid, spec(35.9), rail);
    expect(free).not.toBeUndefined();
    // 右侧优先：落点应在最后一颗空开右缘之后，且不越界。
    const lastEnd = Math.max(...laid.map((i) => i.xEndMM));
    expect(free!).toBeGreaterThanOrEqual(lastEnd);
    expect(railPlacementFits(laid, spec(35.9), free!, rail)).toBe(true);
  });

  it("导轨确实放不下时返回 undefined", () => {
    // 导轨有效 582mm，塞满 17 个 35.9mm 空开（610mm）后无处可放。
    const inputs = Array.from({ length: 17 }, (_, i) =>
      item(`brk-${i}`, 35.9),
    );
    const laid = layoutRailItems(inputs, rail).items;
    expect(railFindFreeStartMM(laid, spec(35.9), rail)).toBeUndefined();
  });

  it("两侧都空时优先右侧（起点大于任一器件起点）", () => {
    const laid = layoutRailItems([item("brk", 35.9)], rail).items;
    const free = railFindFreeStartMM(laid, spec(35.9), rail);
    expect(free!).toBeGreaterThan(laid[0]!.xStartMM);
  });
});

describe("railFindFreeStartNearMM（复制落点：右侧优先且就近）", () => {
  const rail = makeRailSpec(600); // 有效长度 582

  it("两侧都空时落在源器件右侧紧邻", () => {
    const laid = layoutRailItems([item("brk", 35.9)], rail).items;
    const anchor = laid[0]!;
    const free = railFindFreeStartNearMM(laid, spec(35.9), rail, anchor);
    expect(free).toBeCloseTo(anchor.xEndMM, 5);
  });

  it("源器件在中间、两侧都有空位时仍然取右侧", () => {
    // 手动摆位：源器件在 300..335.9，左右都空。
    const laid = layoutRailItems(
      [{ id: "src", spec: spec(35.9), xStartMM: 300 }],
      rail,
    ).items;
    const free = railFindFreeStartNearMM(laid, spec(35.9), rail, laid[0]!);
    expect(free).toBeCloseTo(335.9, 5);
  });

  it("右侧紧邻被占时取右侧**最近**的空位，而不是导轨最右端", () => {
    // 源器件 9..44.9，紧邻右侧 44.9..80.8 被占；右侧远处还有大片空白。
    const laid = layoutRailItems(
      [
        { id: "src", spec: spec(35.9), xStartMM: 9 },
        { id: "right", spec: spec(35.9), xStartMM: 44.9 },
      ],
      rail,
    ).items;
    const src = laid.find((i) => i.id === "src")!;
    const free = railFindFreeStartNearMM(laid, spec(35.9), rail, src);
    expect(free).toBeCloseTo(80.8, 5);
    // 旧口径 railFindFreeStartMM 会直接丢到最右端。
    expect(railFindFreeStartMM(laid, spec(35.9), rail)!).toBeGreaterThan(free!);
  });

  it("右侧整条导轨都放不下时，才退到左侧最近空位", () => {
    // 源器件在最右端：xStart = 600 - 9 - 35.9 = 555.1
    const laid = layoutRailItems(
      [{ id: "src", spec: spec(35.9), xStartMM: 555.1 }],
      rail,
    ).items;
    const src = laid[0]!;
    const free = railFindFreeStartNearMM(laid, spec(35.9), rail, src);
    expect(free).toBeCloseTo(555.1 - 35.9, 5);
  });

  it("左侧也放不下时返回 undefined", () => {
    // 导轨塞满：582 / 35.9 ≈ 16 个，源器件取中间那个。
    const inputs = Array.from({ length: 16 }, (_, i) => ({
      id: `brk-${i}`,
      spec: spec(35.9),
    }));
    const laid = layoutRailItems(inputs, rail).items;
    const src = laid[8]!;
    expect(railFindFreeStartNearMM(laid, spec(35.9), rail, src)).toBeUndefined();
  });
});
