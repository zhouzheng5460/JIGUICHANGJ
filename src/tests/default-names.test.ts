import { describe, it, expect } from "vitest";
import { withCopySuffix, copySuffix } from "$lib/i18n/default-names";

/**
 * 复制命名规则。名称是**持久化数据**（写进 localStorage 与导出 YAML），
 * 改口径会直接影响已有布局，所以两个分支都要锁住。
 */
describe("withCopySuffix", () => {
  it("appends 1 to a name that does not end in a digit", () => {
    expect(withCopySuffix("First Rack")).toBe("First Rack1");
    expect(withCopySuffix("空开")).toBe("空开1");
  });

  it("increments a trailing number instead of stacking a new one", () => {
    expect(withCopySuffix("空开1")).toBe("空开2");
    expect(withCopySuffix("Rack 9")).toBe("Rack 10");
  });

  it("keeps the prefix intact when the name is only digits", () => {
    expect(withCopySuffix("7")).toBe("8");
  });

  it("is idempotent in shape: repeated copies keep counting", () => {
    let name = "空开";
    for (const expected of ["空开1", "空开2", "空开3"]) {
      name = withCopySuffix(name);
      expect(name).toBe(expected);
    }
  });
});

describe("copySuffix", () => {
  it("renders the nth copy as a bare number", () => {
    expect(copySuffix(1)).toBe("1");
    expect(copySuffix(12)).toBe("12");
  });
});
