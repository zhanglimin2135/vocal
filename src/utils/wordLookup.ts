/**
 * 单词释义抓取（共享工具）
 *   释义：有道词典 suggest 接口（JSONP，无跨域限制），返回「词性 + 中文释义」，
 *         例：n. （非正式的）谈话，交谈；<旧>社交，交际
 *   音标：dictionaryapi.dev（CORS 允许），取英/美两套
 *   发音：有道 dictvoice（type 1=英音, 2=美音）
 *   兜底：MyMemory 机器翻译（仅在找不到有道词条时使用）
 */

export interface LookupResult {
  word: string;
  uk: string;         // 英音音频 URL
  us: string;         // 美音音频 URL
  ukPhonetic: string; // 英式音标
  usPhonetic: string; // 美式音标
  meaning: string;    // 含词性的释义（n. xxx；v. xxx）
  pos: string;        // 保留字段（释义中已含词性，此处不再重复拼接）
}

const CACHE_KEY = 'vocal_lookup_cache_v1';
const cache = new Map<string, LookupResult>();
let cbSeq = 0;

/** 从 localStorage 载入持久缓存，避免刷新后重复抓取 */
function loadCache() {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return;
    const obj = JSON.parse(raw) as Record<string, LookupResult>;
    for (const k of Object.keys(obj)) {
      const v = obj[k];
      if (v && typeof v.word === 'string' && typeof v.meaning === 'string') cache.set(k, v);
    }
  } catch { /* ignore */ }
}
loadCache();

let saveTimer: number | null = null;
/** 延后写盘，避免频繁 JSON.stringify */
function persistCache() {
  if (saveTimer) window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    try {
      const obj: Record<string, LookupResult> = {};
      cache.forEach((v, k) => { obj[k] = v; });
      localStorage.setItem(CACHE_KEY, JSON.stringify(obj));
    } catch { /* ignore */ }
  }, 800);
}

/** 带超时的 fetch：超时返回 null，避免个别接口卡死整批抓取 */
async function fetchWithTimeout(url: string, ms: number): Promise<Response | null> {
  if (typeof AbortController === 'undefined') {
    try { return await fetch(url); } catch { return null; }
  }
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, { signal: ctrl.signal });
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}

/** 有道发音地址（type 1=英音, 2=美音） */
export function youdaoVoice(word: string, type: 1 | 2): string {
  return `https://dict.youdao.com/dictvoice?type=${type}&audio=${encodeURIComponent(word)}`;
}

/** 百度翻译 TTS 兜底（lan=en 美音, lan=uk 英音） */
export function baiduVoice(word: string, accent: 'uk' | 'us' = 'us'): string {
  const lan = accent === 'uk' ? 'uk' : 'en';
  return `https://fanyi.baidu.com/gettts?lan=${lan}&text=${encodeURIComponent(word)}&spd=3&source=web`;
}

/** JSONP 请求（用于有道接口，绕过 CORS） */
function jsonp<T>(url: string, param: string, timeout = 4000): Promise<T | null> {
  return new Promise((resolve) => {
    const name = `__vocal_cb_${Date.now().toString(36)}_${cbSeq++}`;
    const script = document.createElement('script');
    let settled = false;
    const cleanup = () => {
      if (script.parentNode) script.parentNode.removeChild(script);
      try { delete (window as unknown as Record<string, unknown>)[name]; } catch { /* ignore */ }
    };
    const finish = (data: T | null) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(data);
    };
    (window as unknown as Record<string, unknown>)[name] = (data: T) => finish(data);
    script.onerror = () => finish(null);
    window.setTimeout(() => finish(null), timeout);
    script.src = `${url}${url.includes('?') ? '&' : '?'}${param}=${name}`;
    document.body.appendChild(script);
  });
}

interface YoudaoEntry { entry?: string; explain?: string }

/**
 * 精简释义：每个词性最多保留 3 个义项
 *   有道格式：`n. 遗产，遗赠物；遗留问题，后遗症; adj. xxx`
 *   词性之间用半角分号分隔，同一词性的多个义项用全角分号分隔
 */
function trimMeaning(text: string): string {
  if (!text) return '';
  const groups = text.split(/;\s*(?=[a-z]{1,6}\.\s)/i);
  const out = groups
    .map((g) => {
      const senses = g.split('；').map((s) => s.trim()).filter(Boolean);
      return senses.slice(0, 3).join('；');
    })
    .filter(Boolean);
  return out.join('; ');
}

/** 有道 suggest：优先取与查询词完全一致的词条，否则取第一条 */
async function youdaoExplain(word: string): Promise<string> {
  const res = await jsonp<{ data?: { entries?: YoudaoEntry[] } }>(
    `https://dict.youdao.com/suggest?num=5&ver=3.0&doctype=json&cache=false&le=en&q=${encodeURIComponent(word)}`,
    'callback',
  );
  const entries = res?.data?.entries;
  if (!Array.isArray(entries) || entries.length === 0) return '';
  const lower = word.trim().toLowerCase();
  const exact = entries.find((e) => String(e.entry || '').trim().toLowerCase() === lower);
  const picked = exact || entries[0];
  return trimMeaning(String(picked.explain || '').trim());
}

/** 音标：dictionaryapi.dev（带简单词形还原；每个词形限时 2s，最多试 3 个） */
async function fetchPhonetics(word: string): Promise<{ uk: string; us: string }> {
  if (/[\u4e00-\u9fa5]/.test(word) || word.includes(' ')) return { uk: '', us: '' };
  const base = word.trim().toLowerCase();
  const forms = Array.from(new Set([
    base,
    base.replace(/s$/, ''),
    base.replace(/es$/, ''),
    base.replace(/ed$/, ''),
    base.replace(/ing$/, ''),
  ])).filter(Boolean).slice(0, 3);

  for (const form of forms) {
    try {
      const r = await fetchWithTimeout(`https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(form)}`, 2000);
      if (!r || !r.ok) continue;
      const arr = await r.json();
      if (!Array.isArray(arr) || arr.length === 0) continue;
      let uk = '';
      let us = '';
      for (const item of arr) {
        const phs = Array.isArray(item?.phonetics) ? item.phonetics : [];
        for (const p of phs) {
          const text = String(p?.text || '');
          const audio = String(p?.audio || '');
          if (!us && /[-_]us\./i.test(audio)) us = text;
          if (!uk && /[-_]uk\./i.test(audio)) uk = text;
        }
      }
      if (!uk && !us) {
        const single = String(arr[0]?.phonetic || '');
        if (single) uk = single;
      }
      if (uk || us) return { uk, us };
    } catch { /* 继续尝试下一个词形 */ }
  }
  return { uk: '', us: '' };
}

/** MyMemory 兜底翻译 */
async function fallbackMyMemory(word: string): Promise<string> {
  try {
    const res = await fetchWithTimeout(`https://api.mymemory.translated.net/get?q=${encodeURIComponent(word)}&langpair=en|zh-CN`, 3500);
    if (!res || !res.ok) return '';
    const json = await res.json();
    const t = json?.responseData?.translatedText;
    return typeof t === 'string' ? t.trim() : '';
  } catch {
    return '';
  }
}

/**
 * 查一个单词/短语：释义（含词性）+ 英/美音标 + 发音地址
 * 抓取失败时 meaning 仍会返回兜底文本，不会抛错
 * 释义优先返回：音标只给 2.5s 预算，超时就不等了（释义已足够展示）
 */
export async function lookupWord(raw: string): Promise<LookupResult> {
  const word = raw.trim();
  if (!word) {
    return { word, uk: '', us: '', ukPhonetic: '', usPhonetic: '', meaning: '', pos: '' };
  }
  const key = word.toLowerCase();
  if (cache.has(key)) return cache.get(key)!;

  const explainPromise = youdaoExplain(word).catch(() => '');
  // 音标有独立预算，超时直接返回空，绝不阻塞释义
  const phoneticPromise = Promise.race([
    fetchPhonetics(word).catch(() => ({ uk: '', us: '' })),
    new Promise<{ uk: string; us: string }>((resolve) => window.setTimeout(() => resolve({ uk: '', us: '' }), 2500)),
  ]);

  const explain = await explainPromise;
  const meaning = explain || (await fallbackMyMemory(word));
  const phonetics = await phoneticPromise;

  const result: LookupResult = {
    word,
    uk: youdaoVoice(word, 1),
    us: youdaoVoice(word, 2),
    ukPhonetic: phonetics.uk,
    usPhonetic: phonetics.us,
    meaning,
    pos: '',
  };
  cache.set(key, result);
  persistCache();
  return result;
}

/** 并发批量抓取（默认 8 路并发，显著快于之前的 4 路） */
export async function lookupBatch(
  words: string[],
  onProgress?: (done: number, total: number, current: string) => void,
  concurrency = 8,
): Promise<LookupResult[]> {
  const clean = Array.from(new Set(words.map((w) => w.trim()).filter(Boolean)));
  const out: LookupResult[] = new Array(clean.length);
  let idx = 0;
  let done = 0;
  const total = clean.length;

  async function worker() {
    while (true) {
      const i = idx++;
      if (i >= total) return;
      const w = clean[i];
      onProgress?.(done, total, w);
      try {
        out[i] = await lookupWord(w);
      } catch {
        out[i] = { word: w, uk: '', us: '', ukPhonetic: '', usPhonetic: '', meaning: '', pos: '' };
      }
      done++;
      onProgress?.(done, total, w);
    }
  }

  const n = Math.max(1, Math.min(concurrency, total));
  await Promise.all(Array.from({ length: n }, () => worker()));
  return out.filter(Boolean);
}
