/**
 * clozeApi —— 阅读填空（public/cloze/index.html）分类的共享 API
 *
 * cloze 工具本身独立部署在 public/cloze/index.html，不走 React store。
 * 它的全部数据（categories + exercises）存 localStorage['wordBlanks.v1']，
 * 云端则通过 POST /api/cloze 同步。
 *
 * UploadPage 首页左侧导航要展示动态分类列表，ClozePage 独立路由
 * 里 iframe 嵌入 cloze.html —— 这两个 React 页面和 cloze.html 之间
 * 都通过本文件做双向同步。
 *
 * 双向同步流程：
 *   cloze.html 内部改分类
 *     → localStorage.setItem('wordBlanks.v1')
 *     → fetch POST /api/cloze
 *     → postMessage({type:'vocal-cloze-sync'}) 给父窗口
 *     → window.dispatchEvent('vocal-cloze-change') （同页面内广播）
 *
 *   UploadPage/ClozePage 改分类
 *     → localStorage.setItem('wordBlanks.v1')
 *     → fetch POST /api/cloze
 *     → window.dispatchEvent('vocal-cloze-change') （同页面内广播）
 *     → ClozePage 监听到后 iframe.contentWindow.postMessage 通知 cloze.html 刷新
 */

export const CLOZE_STORAGE_KEY = 'wordBlanks.v1';

export interface ClozeCategory {
  id: string;
  name: string;
  /** cloze 内部排序用（早期数据可能没有） */
  order?: number;
}

export interface ClozeExercise {
  id: string;
  title: string;
  tokens: unknown[];
  attempts?: unknown[];
  starred?: boolean;
  catId?: string;
  createdAt?: number;
  demo?: boolean;
  [key: string]: unknown;
}

export interface ClozeState {
  categories: ClozeCategory[];
  exercises: ClozeExercise[];
}

/** 空 state */
function emptyState(): ClozeState {
  return { categories: [], exercises: [] };
}

/** 读 localStorage，解析失败或字段缺失时降级为空 state */
export function readLocal(): ClozeState {
  try {
    const raw = localStorage.getItem(CLOZE_STORAGE_KEY);
    if (!raw) return emptyState();
    const d = JSON.parse(raw) as Partial<ClozeState>;
    return {
      categories: Array.isArray(d.categories) ? d.categories.slice() : [],
      exercises: Array.isArray(d.exercises) ? d.exercises : [],
    };
  } catch {
    return emptyState();
  }
}

/** 写 localStorage + 广播事件 + 异步云端同步 */
function persist(state: ClozeState): void {
  try {
    localStorage.setItem(CLOZE_STORAGE_KEY, JSON.stringify(state));
  } catch {
    /* 忽略存储不足 */
  }
  window.dispatchEvent(new CustomEvent('vocal-cloze-change', { detail: state }));
  cloudPush(state);
}

/** 云端推送（debounce 600ms，和 cloze.html 内逻辑一致） */
let _cloudTimer: ReturnType<typeof setTimeout> | null = null;
function cloudPush(state: ClozeState): void {
  clearTimeout(_cloudTimer ?? undefined);
  _cloudTimer = setTimeout(() => {
    try {
      fetch('/api/cloze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          data: sanitizeForCloud(state),
          updatedAt: Date.now(),
        }),
      }).catch(() => {});
    } catch {
      /* 网络失败静默 */
    }
  }, 600);
}

/** 云端只存 exercises 本体，attempts（做题记录）+ starred（本地偏好）剥掉 */
function sanitizeForCloud(state: ClozeState): ClozeState {
  return {
    categories: state.categories.slice(),
    exercises: state.exercises.map((e) => {
      const { attempts, starred, ...rest } = e as unknown as Record<string, unknown>;
      return rest as ClozeExercise;
    }),
  };
}

/** 从云端拉取最新文档，成功则合并本地并返回 */
export async function cloudLoad(silent = false): Promise<ClozeState | null> {
  try {
    const res = await fetch('/api/cloze');
    if (!res.ok) return null;
    const j = (await res.json()) as { ok?: boolean; data?: ClozeState };
    if (!j?.ok || !j.data) return null;
    const server = j.data;
    const local = readLocal();

    // 保留本地 attempts + starred + 离线新建的未上传题目
    const localAttempts: Record<string, unknown[]> = {};
    const localStarred: Record<string, boolean> = {};
    const localEx: Record<string, ClozeExercise> = {};
    local.exercises.forEach((e) => {
      if (!e?.id) return;
      localEx[e.id] = e;
      localAttempts[e.id] = Array.isArray(e.attempts) ? e.attempts : [];
      localStarred[e.id] = !!e.starred;
    });
    const serverIds = new Set<string>();
    const mergedExercises: ClozeExercise[] = [];
    (server.exercises || []).forEach((ex) => {
      if (!ex?.id) return;
      serverIds.add(ex.id);
      mergedExercises.push({
        ...ex,
        attempts: localAttempts[ex.id] ?? [],
        starred: localStarred[ex.id] ?? false,
      });
    });
    // 本地离线新建的一并保留
    local.exercises.forEach((ex) => {
      if (!ex?.id || serverIds.has(ex.id)) return;
      mergedExercises.push(ex);
    });

    const merged: ClozeState = {
      categories: Array.isArray(server.categories)
        ? server.categories
        : local.categories,
      exercises: mergedExercises,
    };
    // 本地优先（离线新建的分类如果云端还没有，也保留）
    const serverCatIds = new Set(merged.categories.map((c) => c.id));
    local.categories.forEach((c) => {
      if (!serverCatIds.has(c.id)) merged.categories.push(c);
    });
    persist(merged);
    if (!silent) {
      window.dispatchEvent(
        new CustomEvent('vocal-cloze-sync-toast', {
          detail: { msg: '已同步云端（做题记录、标星仅保存在本机）' },
        }),
      );
    }
    return merged;
  } catch {
    return null;
  }
}

/* ===================== 分类 CRUD ===================== */

function uid(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

function norm(s: string): string {
  return String(s ?? '').trim().toLocaleLowerCase();
}

export function addCategory(name: string): ClozeCategory | null {
  name = (name || '').trim();
  if (!name) return null;
  const state = readLocal();
  if (state.categories.some((c) => norm(c.name) === norm(name))) return null;
  const cat: ClozeCategory = { id: uid(), name };
  state.categories.push(cat);
  persist(state);
  return cat;
}

export function renameCategory(id: string, name: string): boolean {
  name = (name || '').trim();
  if (!name) return false;
  const state = readLocal();
  const idx = state.categories.findIndex((c) => c.id === id);
  if (idx < 0) return false;
  if (state.categories.some((c, i) => i !== idx && norm(c.name) === norm(name))) return false;
  state.categories[idx] = { ...state.categories[idx], name };
  persist(state);
  return true;
}

export function deleteCategory(id: string): void {
  const state = readLocal();
  state.categories = state.categories.filter((c) => c.id !== id);
  // 分类下的题目变「未分类」
  state.exercises.forEach((ex) => {
    if (ex.catId === id) ex.catId = '';
  });
  persist(state);
}

/** reorder：按传入 id 数组顺序重排 categories */
export function reorderCategories(ids: string[]): void {
  const state = readLocal();
  const map = new Map(state.categories.map((c) => [c.id, c] as const));
  const ordered: ClozeCategory[] = [];
  ids.forEach((id) => {
    const c = map.get(id);
    if (c) ordered.push(c);
  });
  // 兜底：map 里剩下的也追加
  state.categories.forEach((c) => {
    if (!ids.includes(c.id)) ordered.push(c);
  });
  state.categories = ordered;
  persist(state);
}

/* ===================== 订阅 ===================== */

export type ClozeChangeListener = (state: ClozeState) => void;

/**
 * 监听 cloze 分类变化（同页面内 cloze.html / ClozePage / UploadPage 任何一方改了都会触发）。
 * 返回 unsubscribe。
 *
 * 触发源：
 *   1. 本文件的 persist() → CustomEvent('vocal-cloze-change')
 *   2. cloze.html 在 iframe 里 postMessage('vocal-cloze-sync')
 *   3. 其他标签页 storage 事件
 */
export function onChange(fn: ClozeChangeListener): () => void {
  const handler = (ev: Event) => {
    const detail = (ev as CustomEvent<ClozeState>).detail;
    if (detail) fn(detail);
  };
  window.addEventListener('vocal-cloze-change', handler);

  // cloze.html iframe 发来的同步消息（同页面内 storage 事件不会触发，所以用 postMessage）
  const msgHandler = (ev: MessageEvent) => {
    if (ev.origin !== window.location.origin) return;
    const data = ev.data as { type?: string; categories?: ClozeCategory[]; exercises?: unknown[] };
    if (!data || data.type !== 'vocal-cloze-sync') return;
    const state = readLocal();
    fn(state);
  };
  window.addEventListener('message', msgHandler);

  // 跨标签页（同 origin）
  const storageHandler = (ev: StorageEvent) => {
    if (ev.key !== CLOZE_STORAGE_KEY) return;
    const s = readLocal();
    fn(s);
  };
  window.addEventListener('storage', storageHandler);

  return () => {
    window.removeEventListener('vocal-cloze-change', handler);
    window.removeEventListener('message', msgHandler);
    window.removeEventListener('storage', storageHandler);
  };
}

/**
 * cloze.html 的 iframe（可能不存在）要主动同步本文件的变化。
 * ClozePage 在 iframe 就绪后调用 setIframeWindow(contentWindow)。
 */
let _iframes: Window[] = [];
export function registerIframe(win: Window | null): () => void {
  if (!win) return () => {};
  if (!_iframes.includes(win)) _iframes.push(win);
  const handler = (ev: Event) => {
    const detail = (ev as CustomEvent).detail as ClozeState | undefined;
    if (!detail) return;
    win.postMessage({ type: 'vocal-cloze-refresh', state: detail }, '*');
  };
  window.addEventListener('vocal-cloze-change', handler);
  // 首次也发一下，让 iframe 立即拿到最新分类
  const initState = readLocal();
  win.postMessage({ type: 'vocal-cloze-refresh', state: initState }, '*');
  return () => {
    window.removeEventListener('vocal-cloze-change', handler);
    _iframes = _iframes.filter((w) => w !== win);
  };
}

/* ===================== 视图同步 ===================== */

/**
 * UploadPage 首页二级菜单选择了 view/catId 后，通过本函数通知所有 cloze
 * iframe 切换视图。ClozePage embedded 模式会收到 vocal-cloze-view-change
 * 消息重新拼 iframeSrc；cloze.html 独立页也会收到并切换 view。
 */
export function setClozeView(view: { type: string; catId?: string }): void {
  // 广播给所有 iframe（ClozePage embedded 模式的 iframe + 独立打开的 cloze.html）
  const msg = { type: 'vocal-cloze-view-change', view: view.type, catId: view.catId };
  _iframes.forEach((w) => {
    try {
      w.postMessage(msg, '*');
    } catch {
      /* iframe 已销毁 */
    }
  });
  // 关键：同时广播到当前 window，让 ClozePage（embedded 模式的宿主 React 组件）
  // 自己的 window message handler 也能收到并重新拼 iframeSrc 刷新 iframe。
  // 之前漏掉这行，导致第一次点分类时 iframe 还没注册进 _iframes → 消息丢失。
  try { window.postMessage(msg, window.location.origin); } catch {}
}
