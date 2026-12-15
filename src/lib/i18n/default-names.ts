/**
 * 新建对象 / 复制对象的默认名称
 * ============================================================================
 * 名称是**持久化数据**（写进 localStorage 与导出 YAML），不是纯展示层文案，
 * 因此不能靠运行期 DOM 词典层翻译 —— 必须在创建时就按当前语言生成。
 *
 * 上游原本硬编码英文默认名（Racky McRackface / My Layout / "… (Copy)"），
 * 这里按 locale 收口成三个函数，调用方只认这几个函数，不再写死字符串。
 */

import { isChinese } from "./locale";

/** 新建机柜的默认名（重名时上游会追加 " 2"、" 3"…） */
export function defaultRackName(): string {
  return isChinese() ? "机柜" : "Racky McRackface";
}

/** 新建布局的默认名 */
export function defaultLayoutName(): string {
  return isChinese() ? "我的布局" : "My Layout";
}

/** 并柜新增一柜的默认名（bayNumber 从 2 起） */
export function bayRackName(bayNumber: number): string {
  return isChinese() ? `并柜 ${bayNumber}` : `Bay ${bayNumber}`;
}

/**
 * 复制对象的名字：原名字 + 数字。
 * 旧口径 `空开（副本1）` / `空开 (Copy)` 太长，用户要求紧凑的 `空开1`。
 * 若原名本身以数字结尾，直接递增，避免 `空开11` 这种叠加。
 */
export function withCopySuffix(name: string): string {
  const match = name.match(/^(.*?)(\d+)$/);
  if (match) return `${match[1]}${Number(match[2]) + 1}`;
  return `${name}1`;
}

/**
 * 布局库复制命名后缀：第 n 份副本就是数字 n（n 从 1 起）。
 * 调用方拼成 `<base>1` / `<base>2`，不再写“副本 / Copy”。
 */
export function copySuffix(n: number): string {
  return String(n);
}
