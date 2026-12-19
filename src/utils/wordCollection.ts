/**
 * 生词整理的数据存储（localStorage）
 * 结构：
 *   CollectionUnit { id, name, createdAt, words: WordEntry[] }
 *   WordEntry { word, uk, us, ukPhonetic, usPhonetic, meaning, pos }
 * 上限：500 词（所有单元合计）
 */

import type { LookupResult } from './wordLookup';

export interface WordEntry {
  word: string;
  uk: string;
  us: string;
  ukPhonetic: string;
  usPhonetic: string;
  meaning: string;
  pos: string;
}

export interface CollectionUnit {
  id: string;
  name: string;
  createdAt: number;
  words: WordEntry[];
  /** 生词来源：阅读填空导入的词表支持「释义拼写」，其余沿用听音辨义 */
  source?: 'cloze' | 'listening' | 'manual';
}

const STORAGE_KEY = 'vocal_collection_v1';
export const COLLECTION_LIMIT = 500;

function uid(): string {
  return `u_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

export function loadUnits(): CollectionUnit[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

export function saveUnits(units: CollectionUnit[]) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(units));
  } catch { /* ignore quota */ }
}

export function totalWordCount(units: CollectionUnit[]): number {
  return units.reduce((s, u) => s + u.words.length, 0);
}

/**
 * 追加到上一单元或新建单元；若超限则自动截断并返回 overflow=true
 */
export function appendOrCreate(
  units: CollectionUnit[],
  words: LookupResult[],
  opts: {
    mode: 'append' | 'new' | 'pick';
    nameHint?: string; // 新单元时的手动命名（可含「真题* / 或其他出处」）
    targetUnitId?: string; // pick 模式下要追加到的目标单元 id
  },
): { next: CollectionUnit[]; added: number; overflow: boolean; atLimit: boolean } {
  const cleaned: WordEntry[] = words
    .map((w) => ({
      word: w.word,
      uk: w.uk,
      us: w.us,
      ukPhonetic: w.ukPhonetic,
      usPhonetic: w.usPhonetic,
      meaning: w.meaning,
      pos: w.pos,
    }))
    // 单元内去重
    .filter((w, i, arr) => arr.findIndex((x) => x.word.toLowerCase() === w.word.toLowerCase()) === i);

  const current = totalWordCount(units);
  const room = Math.max(0, COLLECTION_LIMIT - current);
  const take = cleaned.slice(0, room);
  const overflow = take.length < cleaned.length;
  const atLimit = current + take.length >= COLLECTION_LIMIT;

  let next = [...units];
  if ((opts.mode === 'append' || opts.mode === 'pick') && next.length > 0) {
    // pick 模式用指定 id，否则（append）默认 units[0]
    const idx = opts.mode === 'pick' && opts.targetUnitId
      ? next.findIndex((u) => u.id === opts.targetUnitId)
      : 0;
    if (idx >= 0) {
      const target = next[idx];
      const seen = new Set(target.words.map((w) => w.word.toLowerCase()));
      const fresh = take.filter((w) => !seen.has(w.word.toLowerCase()));
      next[idx] = { ...target, words: [...target.words, ...fresh] };
    }
  } else {
    const base = (opts.nameHint || '').trim() || '生词';
    const name = `${base} · ${formatMonthDay(Date.now())}`;
    next = [{ id: uid(), name, createdAt: Date.now(), words: take }, ...next];
  }
  return { next, added: take.length, overflow, atLimit };
}

/** 按单元顺序（新→旧）把所有单元导出为单个 WordBook 对象，供 StudyPage 使用 */
export function toStudyBook(units: CollectionUnit[]) {
  const sheets = units.map((u) => ({
    id: u.id,
    name: u.name,
    wordCount: u.words.length,
    rows: u.words.map((w) => ({
      word: w.word,
      phonetic: w.usPhonetic || w.ukPhonetic,
      meaning: w.pos ? `${w.pos} ${w.meaning}` : w.meaning,
    })),
  }));
  return {
    id: 'built-in-collection',
    name: '我的生词整理',
    sheets,
  };
}

/** 格式化 2026-11-17 14:32 */
export function formatTimestamp(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 单元命名用：月-日，如 11-18 */
export function formatMonthDay(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
