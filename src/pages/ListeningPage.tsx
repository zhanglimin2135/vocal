/**
 * ListeningPage —— 听力精听「目录页」
 *   进入听力精听后首先看到的页面：展示所有已收集的精听材料（上传的链接 / 导入的网页）。
 *
 *   顶部入口：
 *     - 「上传音频」：在应用内全屏打开音频拆分工具（audio-splitter），在那里拆分并生成播放页
 *   两种收集方式：
 *     - 粘贴分享链接 → 生成外链卡片（点击在新标签页打开）
 *     - 导入「下载网页」得到的 .html 文件 → 解析句数/时长，网页本体存 IndexedDB
 *   排序：
 *     - 手动拖拽卡片调整顺序，点「完成排序」保存
 *
 *   同时导出 splitByLines / buildFromTexts / splitSegment / removeSegmentAt / segBreakpoints
 *   这些工具函数被 ListeningUpload / ListeningEditor 直接引用。
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  ArrowLeft, Volume2, Plus, Link2, FileUp, GripVertical, Trash2, ExternalLink, Pencil,
  Music2, Loader2, X, Check, ListMusic, Sparkles, Lock, Search,
} from 'lucide-react';
import { useAppStore } from '@/store/appStore';
import type { ListeningCategory, ListeningEntry, SentenceSegment } from '@/types';
import { getHtmlPage, saveHtmlPage, deleteHtmlPage } from '@/utils/htmlStore';
import { cloudFetchHtml, cloudUploadHtml, isCloudEnabled } from '@/utils/cloudStore';
import { injectLookup } from '@/utils/lookupInject';
import { cn } from '@/lib/utils';

// ============================================
// 精听目录大类
// ============================================

/** 目录的四个大类（标签顺序即页面展示顺序） */
export const LISTENING_CATEGORIES: { id: ListeningCategory; label: string }[] = [
  { id: 'toefl-new', label: 'TOEFL（新版）' },
  { id: 'toefl-old', label: 'TOEFL（旧版）' },
  { id: 'toefl-junior', label: 'TOEFL Junior' },
  { id: 'ielts', label: '雅思（IELTS）' },
];

/** 旧数据没有 category 字段，统一归入 TOEFL（新版） */
export function categoryOf(entry: ListeningEntry): ListeningCategory {
  return entry.category || 'toefl-new';
}

/** 分类 id → 显示名称 */
export function categoryLabel(id: ListeningCategory): string {
  return LISTENING_CATEGORIES.find((c) => c.id === id)?.label || 'TOEFL（新版）';
}

// ============================================
// 工具函数（export 给 ListeningUpload / ListeningEditor 复用）
// ============================================

/** 音频拆分工具地址（本地内置副本，便于把播放页的「分享」换成「上传到目录」） */
export const AUDIO_SPLITTER_URL = '/splitter/index.html';

/** 唯一 ID */
export function generateId(): string {
  return `s_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

/** 按换行分句（一行一句，过滤空行） */
export function splitByLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/** 分句结束时间 → 时间数组 */
export function segBreakpoints(segs: SentenceSegment[]): number[] {
  return segs.slice(0, -1).map((s) => s.endTime);
}

/** 按文本均分时间 → SentenceSegment[] */
export function buildFromTexts(texts: string[], duration: number): SentenceSegment[] {
  if (texts.length === 0 || duration <= 0) return [];
  const step = duration / texts.length;
  return texts.map((t, i) => ({
    id: generateId(),
    text: t,
    translation: '',
    startTime: i * step,
    endTime: (i + 1) * step,
  }));
}

/** 拆分某个分句为两个：前半 [startTime, splitTime]，后半 [splitTime, endTime] */
export function splitSegment(
  segments: SentenceSegment[],
  idx: number,
  splitTime: number,
  textA: string,
  textB: string
): SentenceSegment[] {
  if (idx < 0 || idx >= segments.length) return segments;
  const orig = segments[idx];
  const segA: SentenceSegment = {
    id: generateId(), text: textA, translation: '',
    startTime: orig.startTime, endTime: splitTime,
  };
  const segB: SentenceSegment = {
    id: generateId(), text: textB, translation: '',
    startTime: splitTime, endTime: orig.endTime,
  };
  return [...segments.slice(0, idx), segA, segB, ...segments.slice(idx + 1)];
}

/** 删除某个分句（合并到前一个 / 后一个） */
export function removeSegmentAt(
  segments: SentenceSegment[],
  idx: number
): SentenceSegment[] {
  if (segments.length <= 1) return segments;
  if (idx === 0) {
    const merged = {
      ...segments[1],
      text: segments[0].text + ' ' + segments[1].text,
      startTime: segments[0].startTime,
    };
    return [merged, ...segments.slice(2)];
  }
  const prev = segments[idx - 1];
  const cur = segments[idx];
  const merged = {
    ...prev,
    text: prev.text + ' ' + cur.text,
    endTime: cur.endTime,
  };
  const out: SentenceSegment[] = [
    ...segments.slice(0, idx - 1),
    merged,
    ...segments.slice(idx + 1),
  ];
  // 对齐后续分句的 startTime（保证无缝衔接）
  for (let i = 1; i < out.length; i++) {
    out[i] = { ...out[i], startTime: out[i - 1].endTime };
  }
  return out;
}

// ============================================
// 页面内部工具
// ============================================

/** 从 URL 推导一个可读标题（跨域抓取失败时的兜底） */
function titleFromUrl(raw: string): string {
  try {
    const u = new URL(raw);
    const code = u.searchParams.get('sharecode') || u.searchParams.get('code');
    if (code) return `分享课程 ${code}`;
    const seg = decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() || '');
    if (seg) return seg.replace(/\.html?$/i, '');
    return u.hostname;
  } catch {
    return '未命名精听';
  }
}

/**
 * 从「下载网页」生成的 HTML 文本里提取元信息：
 *   该页面内嵌 var D = { lines: [{t,s,e,x}], dur, name, ... }
 */
function parseShareHtml(html: string): { title: string; lineCount: number; duration: number } {
  let title = '';
  let lineCount = 0;
  let duration = 0;

  // 1) 内嵌数据：var D = { ... };
  const startIdx = html.search(/var\s+D\s*=\s*\{/);
  if (startIdx >= 0) {
    const braceStart = html.indexOf('{', startIdx);
    let depth = 0;
    let end = -1;
    for (let i = braceStart; i < html.length; i++) {
      const ch = html[i];
      if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) { end = i; break; }
      }
    }
    if (end > braceStart) {
      const jsonText = html.slice(braceStart, end + 1);
      try {
        const data = JSON.parse(jsonText) as {
          name?: string; dur?: number; lines?: unknown[];
        };
        if (data.name) title = String(data.name).replace(/\.[^.]+$/, '');
        if (typeof data.dur === 'number') duration = data.dur;
        if (Array.isArray(data.lines)) lineCount = data.lines.length;
      } catch {
        /* 解析失败则继续用正则兜底 */
      }
    }
  }

  // 2) <title>xxx · 逐句听练</title>
  if (!title) {
    const m = html.match(/<title>([\s\S]*?)<\/title>/i);
    if (m) title = m[1].replace(/<[^>]+>/g, '').replace(/·\s*逐句听练.*$/s, '').trim();
  }

  return { title: title || '', lineCount, duration };
}

/** 秒 → mm:ss */
function fmtDuration(sec?: number): string {
  if (!sec || !isFinite(sec) || sec <= 0) return '';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

/** 时间戳 → 月/日 */
function fmtDate(ts: number): string {
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

// ============================================
// 主组件
// ============================================

/**
 * CategoryPicker - 导入时的「大类」选择器
 *   上传（粘贴链接 / 导入网页）时必须选择归属哪一类
 */
function CategoryPicker({
  value,
  onChange,
}: {
  value: ListeningCategory;
  onChange: (v: ListeningCategory) => void;
}) {
  return (
    <div className="grid grid-cols-2 gap-2">
      {LISTENING_CATEGORIES.map((c) => (
        <button
          key={c.id}
          type="button"
          onClick={() => onChange(c.id)}
          className={cn(
            'rounded-xl border px-3 py-2 text-xs font-semibold transition',
            value === c.id
              ? 'border-[#234C3F] bg-[#E8ECE3] text-[#234C3F] ring-2 ring-indigo-100'
              : 'border-slate-200 bg-white text-slate-600 hover:border-[#C7D5C0] hover:text-[#234C3F]',
          )}
        >
          {c.label}
        </button>
      ))}
    </div>
  );
}

export default function ListeningPage(props: {
  embedded?: boolean;
  initialCategory?: ListeningCategory;
} = {}) {
  const { embedded = false, initialCategory } = props;
  const navigate = useNavigate();
  const location = useLocation();
  const entries = useAppStore((s) => s.listeningEntries);
  const addListeningEntry = useAppStore((s) => s.addListeningEntry);
  const removeListeningEntry = useAppStore((s) => s.removeListeningEntry);
  const renameListeningEntry = useAppStore((s) => s.renameListeningEntry);
  const reorderListeningEntries = useAppStore((s) => s.reorderListeningEntries);
  const loadListeningEntriesFromCloud = useAppStore((s) => s.loadListeningEntriesFromCloud);

  // 每次进入目录页都从云端拉取最新目录（多设备共享）；未配置云端时自动跳过
  useEffect(() => {
    void loadListeningEntriesFromCloud();
  }, [loadListeningEntriesFromCloud]);

  // 当前选中的大类（默认 TOEFL 新版；嵌入首页时可通过 prop 指定）
  const [activeCategory, setActiveCategory] = useState<ListeningCategory>(
    initialCategory || 'toefl-new'
  );
  // 嵌入模式下，外部 prop 变化时同步更新（例如首页左侧二级菜单切换分类）
  useEffect(() => {
    if (initialCategory && initialCategory !== activeCategory) {
      setActiveCategory(initialCategory);
    }
  }, [initialCategory]);
  // 导入弹窗里选择的目标大类
  const [formCategory, setFormCategory] = useState<ListeningCategory>('toefl-new');

  // 导入弹窗：null=关闭 / 'link'=粘贴链接
  const [dialog, setDialog] = useState<null | 'link'>(null);
  const [linkInput, setLinkInput] = useState('');
  const [titleInput, setTitleInput] = useState('');
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState('');

  // 排序模式（拖拽 + 序号输入）
  const [sorting, setSorting] = useState(false);
  // 排序模式下每张卡片的「目标序号」输入框值（entry.id → 字符串）
  const [rankInputs, setRankInputs] = useState<Record<string, string>>({});
  // 排序模式下多选的条目 id（按选择顺序无关，移动时保持它们在列表中的相对顺序）
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  // 多选整体移动的目标序号输入值
  const [groupRank, setGroupRank] = useState('');
  // 排序后需要恢复的滚动位置（避免页面跳动到移动后的位置）
  const scrollLockRef = useRef<number | null>(null);
  // 目录搜索关键词
  const [search, setSearch] = useState('');
  // 拖拽排序：记录被拖拽条目的 id 与当前悬停的目标 id
  const dragFromRef = useRef<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);

  const htmlInputRef = useRef<HTMLInputElement | null>(null);

  // ===== 密码保护：上传音频 / 粘贴链接 / 导入网页 / 排序 需要先输入密码 =====
  const UNLOCK_PASSWORD = '11111111111';
  const [pwdOpen, setPwdOpen] = useState(false);
  const [pwdInput, setPwdInput] = useState('');
  const [pwdError, setPwdError] = useState('');
  /** 校验通过后要继续执行的动作 */
  const pendingActionRef = useRef<(() => void) | null>(null);

  /** 受保护入口统一走这里：每次都先弹密码框，校验通过才执行 */
  const requireUnlock = useCallback((action: () => void) => {
    pendingActionRef.current = action;
    setPwdInput('');
    setPwdError('');
    setPwdOpen(true);
  }, []);

  const submitPassword = () => {
    if (pwdInput.trim() !== UNLOCK_PASSWORD) {
      setPwdError('密码不正确，请重试');
      return;
    }
    setPwdOpen(false);
    const action = pendingActionRef.current;
    pendingActionRef.current = null;
    action?.();
  };

  // ===== 导入网页：先解析，再让用户确认/修改名称 =====
  const [pendingFiles, setPendingFiles] = useState<
    { html: string; title: string; lineCount?: number; duration?: number }[]
  >([]);
  const [pendingTitle, setPendingTitle] = useState('');

  // ===== 重命名条目（受密码保护） =====
  const [renameTarget, setRenameTarget] = useState<ListeningEntry | null>(null);
  const [renameValue, setRenameValue] = useState('');

  const handleRename = useCallback((entry: ListeningEntry, e: React.MouseEvent) => {
    e.stopPropagation();
    requireUnlock(() => {
      setRenameTarget(entry);
      setRenameValue(entry.title);
    });
  }, [requireUnlock]);

  const submitRename = () => {
    if (!renameTarget) return;
    const title = renameValue.trim();
    if (!title) return;
    renameListeningEntry(renameTarget.id, title);
    setRenameTarget(null);
  };

  // 从「添加音频」页直接上传拆分结果：跳到本页时带着刚打包好的播放页 HTML
  useEffect(() => {
    const st = location.state as { splitHtml?: string; splitName?: string } | null;
    if (!st || !st.splitHtml) return;
    const meta = parseShareHtml(st.splitHtml);
    const title = (st.splitName || meta.title || '未命名精听').trim();
    setPendingFiles([{
      html: st.splitHtml,
      title,
      lineCount: meta.lineCount || undefined,
      duration: meta.duration || undefined,
    }]);
    setPendingTitle(title);
    navigate(location.pathname, { replace: true, state: null });
  }, [location.state, location.pathname, navigate]);

  // 打开某个目录条目（点击目录或分享直接跳转，无需密码）
  const openEntry = useCallback(async (entry: ListeningEntry) => {
    if (entry.kind === 'link' && entry.url) {
      window.open(entry.url, '_blank', 'noopener,noreferrer');
      return;
    }
    if (entry.kind === 'html' && entry.htmlKey) {
      // 优先从云端读取（任何电脑都能打开别人上传的网页）；失败再退回本地 IndexedDB
      let html = await cloudFetchHtml(entry.htmlKey);
      if (!html) html = await getHtmlPage(entry.htmlKey);
      if (!html) {
        alert('网页文件已丢失，请重新导入这份 .html');
        return;
      }
      // 打开前注入「划词查义 + 生词本」脚本：选中单词显示释义，可加入生词本并限时检查
      const patched = injectLookup(html, entry.title);
      const url = URL.createObjectURL(new Blob([patched], { type: 'text/html;charset=utf-8' }));
      window.open(url, '_blank', 'noopener,noreferrer');
      // 给新标签页留出加载时间后释放
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    }
  }, []);

  // 删除条目
  const handleDelete = useCallback((entry: ListeningEntry, e: React.MouseEvent) => {
    e.stopPropagation();
    requireUnlock(async () => {
      if (!confirm(`确定删除「${entry.title}」吗？`)) return;
      removeListeningEntry(entry.id);
      if (entry.htmlKey) {
        try { await deleteHtmlPage(entry.htmlKey); } catch { /* 忽略 */ }
      }
    });
  }, [removeListeningEntry, requireUnlock]);

  // ===== 粘贴链接导入 =====
  // 输入框变化时，若标题未被手动改过，则跟着链接自动推导
  const handleLinkChange = (v: string) => {
    setLinkInput(v);
    setImportError('');
    setTitleInput(v.trim() ? titleFromUrl(v.trim()) : '');
  };

  const handleImportLink = async () => {
    const url = linkInput.trim();
    if (!/^https?:\/\//i.test(url)) {
      setImportError('请输入以 http:// 或 https:// 开头的链接');
      return;
    }
    setImporting(true);
    setImportError('');
    let title = titleInput.trim() || titleFromUrl(url);

    // 尝试抓取网页标题（同源/允许跨域时成功；外部站点通常会被 CORS 拦截，自动回退）
    try {
      const res = await fetch(url, { mode: 'cors' });
      if (res.ok) {
        const text = await res.text();
        const m = text.match(/<title>([\s\S]*?)<\/title>/i);
        const fetched = m ? m[1].replace(/<[^>]+>/g, '').trim() : '';
        if (fetched && fetched !== '音频拆分 · 逐句听练') title = fetched;
      }
    } catch {
      /* CORS 或网络失败：使用推导标题 */
    }

    addListeningEntry({
      id: generateId(),
      title,
      kind: 'link',
      category: formCategory,
      url,
      createdAt: Date.now(),
      order: entries.length,
    });
    setImporting(false);
    setDialog(null);
    setLinkInput('');
    setTitleInput('');
    setActiveCategory(formCategory); // 切到导入的目标分类，便于看到新条目
    setSorting(true); // 抓取成功后自动回到目录并进入排序
  };

  // ===== 导入 .html 网页文件：先解析出默认名称，再弹窗让用户确认/修改 =====
  const handleHtmlFiles = useCallback(async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setImporting(true);
    try {
      const parsed: { html: string; title: string; lineCount?: number; duration?: number }[] = [];
      for (const file of Array.from(files)) {
        const html = await file.text();
        const meta = parseShareHtml(html);
        parsed.push({
          html,
          title: meta.title || file.name.replace(/\.html?$/i, ''),
          lineCount: meta.lineCount || undefined,
          duration: meta.duration || undefined,
        });
      }
      if (parsed.length) {
        setPendingFiles(parsed);
        setPendingTitle(parsed[0].title);
      }
    } catch (err) {
      console.error(err);
      alert('导入网页失败，请确认文件是「下载网页」生成的 .html');
    } finally {
      setImporting(false);
      if (htmlInputRef.current) htmlInputRef.current.value = '';
    }
  }, []);

  /** 确认当前这份网页的名称并加入目录；多文件时依次处理 */
  const confirmPendingImport = async () => {
    if (!pendingFiles.length) return;
    const current = pendingFiles[0];
    const name = pendingTitle.trim() || current.title || '未命名精听';
    setImporting(true);
    try {
      const id = generateId();
      // 先上传到云端（配置了 Supabase 时），其他电脑才看得到；同时存一份本地
      const uploaded = await cloudUploadHtml(id, current.html);
      await saveHtmlPage(id, current.html);
      if (isCloudEnabled && !uploaded) {
        console.warn('[cloud] 网页上传云端失败，当前仅本机可见');
      }
      addListeningEntry({
        id,
        title: name,
        kind: 'html',
        category: formCategory,
        htmlKey: id,
        lineCount: current.lineCount,
        duration: current.duration,
        createdAt: Date.now(),
        order: 0,
      });
      const rest = pendingFiles.slice(1);
      setPendingFiles(rest);
      setPendingTitle(rest[0]?.title || '');
      setActiveCategory(formCategory); // 切到导入的目标分类，便于看到新条目
      if (rest.length === 0) setSorting(true);
    } catch (err) {
      console.error(err);
      alert('保存网页失败，可能是浏览器存储空间不足');
    } finally {
      setImporting(false);
    }
  };


  // ===== 当前分类下的条目 =====
  const categoryEntries = entries.filter((e) => categoryOf(e) === activeCategory);

  // ===== 排序（仅作用于当前分类，其他分类的顺序不变） =====

  /**
   * moveEntriesToRank - 在当前分类内把一组条目整体移动到目标序号（1-based）
   *   未选中的条目自动顺延，选中条目之间保持原有相对顺序
   *   排序完成后恢复滚动位置，页面停留在操作前的位置
   */
  const moveEntriesToRank = (movingIds: string[], rankInput: string) => {
    const ids = categoryEntries.map((e) => e.id);
    const movingSet = new Set(movingIds);
    const moving = ids.filter((id) => movingSet.has(id));
    if (moving.length === 0) return;
    const rest = ids.filter((id) => !movingSet.has(id));
    const raw = parseInt(rankInput, 10);
    if (Number.isNaN(raw)) return;
    // 目标序号 clamp 到 [1, 未移动条目数 + 1]
    const to = Math.max(1, Math.min(rest.length + 1, raw)) - 1;
    const nextIds = [...rest.slice(0, to), ...moving, ...rest.slice(to)];
    if (nextIds.join() === ids.join()) return;

    // 记录滚动位置：重排后恢复，避免页面跟着条目跳到新位置
    scrollLockRef.current = window.scrollY;

    // 重新拼出全局顺序：按分类顺序依次排列各分类的条目
    const ordered: string[] = [];
    for (const c of LISTENING_CATEGORIES) {
      if (c.id === activeCategory) {
        ordered.push(...nextIds);
      } else {
        ordered.push(...entries.filter((e) => categoryOf(e) === c.id).map((e) => e.id));
      }
    }
    reorderListeningEntries(ordered);
    // 移动后清空输入框，避免显示旧值
    setRankInputs((prev) => {
      const next = { ...prev };
      for (const id of moving) delete next[id];
      return next;
    });
  };

  /** 单张卡片按序号移动 */
  const moveEntryToRank = (id: string, rankInput: string) => {
    moveEntriesToRank([id], rankInput);
  };

  /** 多选整体移动 */
  const moveSelectedToRank = () => {
    if (selectedIds.length === 0) return;
    moveEntriesToRank(selectedIds, groupRank);
    setGroupRank('');
  };

  /** 排序模式下切换单张卡片的选中状态 */
  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => (
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    ));
  };

  /** 退出排序模式并清空排序相关的临时状态 */
  const exitSorting = () => {
    setSorting(false);
    setRankInputs({});
    setSelectedIds([]);
    setGroupRank('');
  };

  // 重排引起的滚动恢复：在布局完成后把滚动位置拉回操作前
  useLayoutEffect(() => {
    if (scrollLockRef.current == null) return;
    const y = scrollLockRef.current;
    scrollLockRef.current = null;
    window.scrollTo({ top: y, behavior: 'auto' });
  }, [entries]);

  // ===== 拖拽排序（卡片之间） =====
  const onDragStart = (id: string) => {
    dragFromRef.current = id;
  };
  const onDragOver = (id: string, e: React.DragEvent) => {
    e.preventDefault();
    if (dragOverId !== id) setDragOverId(id);
  };
  const onDrop = (targetId: string) => {
    const fromId = dragFromRef.current;
    dragFromRef.current = null;
    setDragOverId(null);
    if (!fromId || fromId === targetId) return;
    // 拖动的是已选中的卡片时，整组一起移动
    const group = selectedIds.includes(fromId) ? selectedIds : [fromId];
    const groupSet = new Set(group);
    const rest = categoryEntries.map((e) => e.id).filter((id) => !groupSet.has(id));
    const pos = rest.indexOf(targetId);
    if (pos < 0) return;
    moveEntriesToRank(group, String(pos + 1));
  };

  // 搜索过滤：按名称匹配（不区分大小写），范围仅限当前分类
  const keyword = search.trim().toLowerCase();
  const visibleEntries = keyword
    ? categoryEntries.filter((e) => e.title.toLowerCase().includes(keyword))
    : categoryEntries;
  /** 条目在当前分类中的序号（1-based） */
  const rankOf = (id: string) => categoryEntries.findIndex((e) => e.id === id) + 1;

  return (
    <>
      {!embedded && (
        <div className="sticky top-0 z-20 border-b border-slate-200/80 bg-white/80 backdrop-blur">
          <div className="mx-auto flex max-w-5xl items-center justify-between gap-3 px-6 py-3">
            <button
              onClick={() => navigate('/')}
              className="inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-sm text-slate-600 transition hover:bg-slate-100"
            >
              <ArrowLeft className="h-4 w-4" />
              返回首页
            </button>
            <span className="inline-flex items-center gap-1.5 rounded-full bg-[#234C3F] px-3 py-1 text-xs font-semibold text-white shadow-sm">
              <Volume2 className="h-3.5 w-3.5" />
              听力精听
            </span>
            <button
              onClick={() => requireUnlock(() => navigate('/listening/splitter'))}
              className="inline-flex items-center gap-1.5 rounded-full bg-[#234C3F] px-4 py-2 text-sm font-semibold text-white shadow-md shadow-[#C7D5C0] transition hover:-translate-y-0.5 hover:shadow-lg"
            >
              <Plus className="h-4 w-4" />
              上传音频
            </button>
          </div>
        </div>
      )}

      <div className={cn(
        embedded ? 'w-full' : 'min-h-screen bg-[#FAF8F2]'
      )}>
        <div className={cn(
          embedded ? '' : 'mx-auto max-w-6xl px-4 py-6 sm:px-6'
        )}>
          <div className={cn(
            'flex rounded-3xl border border-slate-200/80 bg-white shadow-[0_10px_40px_-14px_rgba(79,70,229,.18)]',
            embedded
              ? 'min-h-[600px]'
              : 'min-h-[calc(100vh-7rem)] lg:h-[calc(100vh-7rem)] lg:min-h-0 lg:overflow-hidden'
          )}>
          {/* 左侧导航：分类目录（整高浅灰，右侧带分隔线） */}
          <aside className="hidden w-56 shrink-0 flex-col overflow-hidden rounded-l-3xl border-r border-slate-100 bg-slate-50/60 px-3 py-4 lg:flex lg:overflow-y-auto">
            <div className="flex items-center gap-2.5 px-2">
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#E0E8DF]/70 text-[#234C3F]">
                <ListMusic className="h-4 w-4" />
              </span>
              <div className="min-w-0">
                <p className="text-[13px] font-bold text-slate-700">精听导航</p>
                <p className="text-[11px] text-slate-400">按分类筛选</p>
              </div>
            </div>

            <div className="mt-5">
              <p className="px-2 text-[11px] font-semibold tracking-wide text-slate-400">精听分类</p>
              <nav className="mt-2 space-y-1">
                {LISTENING_CATEGORIES.map((c) => {
                  const count = entries.filter((e) => categoryOf(e) === c.id).length;
                  const active = c.id === activeCategory;
                  return (
                    <button
                      key={c.id}
                      onClick={() => {
                        setActiveCategory(c.id);
                        setSearch('');
                        setSelectedIds([]);
                        setGroupRank('');
                      }}
                      className={cn(
                        'flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left text-[13px] transition',
                        active
                          ? 'bg-[#E8ECE3]/90 font-semibold text-[#234C3F]'
                          : 'text-[#5A6B60] hover:bg-white/80 hover:text-[#234C3F]',
                      )}
                    >
                      <span className="truncate">{c.label}</span>
                      <span
                        className={cn(
                          'shrink-0 rounded-full px-1.5 py-0.5 text-[11px] font-semibold tabular-nums',
                          active ? 'bg-white text-[#234C3F]' : 'bg-slate-100 text-slate-500',
                        )}
                      >
                        {count}
                      </span>
                    </button>
                  );
                })}
              </nav>
            </div>

            <p className="mt-auto rounded-xl bg-white/70 px-3 py-2 text-[11px] leading-relaxed text-slate-400">
              上传音频时选择分类，条目就会出现在对应目录下
            </p>
          </aside>

          <section className="min-w-0 flex-1 px-5 py-5 sm:px-7 lg:flex lg:min-h-0 lg:flex-col">
            {/* 内层头部：标题 + 工具条（与阅读填空目录页一致） */}
            <header className="mb-5 flex flex-wrap items-start justify-between gap-3 lg:flex-none">
          <div className="flex min-w-0 items-start gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#234C3F] text-white shadow-sm shadow-[#C7D5C0]">
              <Volume2 className="h-5 w-5" />
            </span>
            <div className="min-w-0">
              <h1 className="truncate text-xl font-extrabold tracking-tight text-slate-800">
                {categoryLabel(activeCategory)}
              </h1>
              <p className="mt-0.5 text-[13px] text-slate-500">
                共 {categoryEntries.length} 个精听 · 点开即可逐句精听、查看释义
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="搜索精听名称"
                className="w-44 rounded-xl border border-slate-200 bg-white py-2 pl-9 pr-8 text-[13px] text-slate-700 outline-none transition placeholder:text-slate-400 focus:border-[#5A6B60] focus:ring-2 focus:ring-indigo-100 sm:w-56"
              />
              {search && (
                <button
                  onClick={() => setSearch('')}
                  title="清空搜索"
                  className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full p-0.5 text-slate-400 transition hover:bg-slate-100 hover:text-slate-600"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
            <span className="text-xs text-slate-400">
              共 {categoryEntries.length} 条{keyword ? ` · 匹配 ${visibleEntries.length} 条` : ''}
            </span>
            {!sorting && categoryEntries.length > 1 && (
              <button
                onClick={() => requireUnlock(() => setSorting(true))}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-600 shadow-sm transition hover:border-[#C7D5C0] hover:text-[#234C3F]"
              >
                <GripVertical className="h-3.5 w-3.5" />
                排序
              </button>
            )}
          </div>
        </header>
        <input
          ref={htmlInputRef}
          type="file"
          accept=".html,.htm,text/html"
          multiple
          className="hidden"
          onChange={(e) => handleHtmlFiles(e.target.files)}
        />

        {/* 排序提示条（吸顶，滚动时始终可见） */}
        {sorting && categoryEntries.length > 0 && (
          <div className="sticky top-[64px] z-30 mb-6 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#C7D5C0] bg-[#E8ECE3]/95 px-4 py-3 shadow-sm backdrop-blur">
            <p className="flex items-center gap-2 text-sm text-indigo-800">
              <Sparkles className="h-4 w-4" />
              {selectedIds.length > 0
                ? `已选 ${selectedIds.length} 项：输入目标序号后点「整体移动」，这组条目会按原顺序一起移动`
                : `点卡片可多选整体移动；也可按单张卡片输入目标序号（1 ~ ${categoryEntries.length}）`}
            </p>
            <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
              {selectedIds.length > 0 && (
                <>
                  <span className="text-[11px] font-medium text-[#234C3F]">移动到序号</span>
                  <input
                    type="number"
                    min={1}
                    max={categoryEntries.length}
                    placeholder=""
                    value={groupRank}
                    onChange={(e) => setGroupRank(e.target.value.replace(/[^0-9]/g, ''))}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        moveSelectedToRank();
                      }
                    }}
                    className="h-7 w-16 rounded-md border border-[#5A6B60] bg-white px-2 text-center text-sm font-semibold text-[#234C3F] outline-none transition focus:border-[#234C3F]"
                  />
                  <span className="text-[11px] text-slate-400">/ {categoryEntries.length}</span>
                  <button
                    onClick={moveSelectedToRank}
                    className="rounded-md bg-indigo-600 px-3 py-1 text-[11px] font-semibold text-white transition hover:bg-[#E8ECE3]0"
                  >
                    整体移动
                  </button>
                  <button
                    onClick={() => { setSelectedIds([]); setGroupRank(''); }}
                    className="rounded-md border border-[#C7D5C0] bg-white px-3 py-1 text-[11px] font-medium text-[#234C3F] transition hover:bg-[#E8ECE3]"
                  >
                    取消选择
                  </button>
                </>
              )}
              <button
                onClick={exitSorting}
                className="inline-flex items-center gap-1.5 rounded-full bg-indigo-600 px-4 py-1.5 text-sm font-semibold text-white shadow-sm shadow-[#C7D5C0] transition hover:bg-[#E8ECE3]0"
              >
                <Check className="h-4 w-4" />
                完成排序
              </button>
            </div>
          </div>
        )}

        {/* 目录列表（仅此区域滚动，导航与标题固定） */}
        <div className="lg:min-h-0 lg:flex-1 lg:overflow-y-auto lg:pr-1">
        {visibleEntries.length === 0 && keyword ? (
          <div className="rounded-3xl border-2 border-dashed border-slate-200 bg-white/70 px-8 py-14 text-center">
            <Search className="mx-auto mb-3 h-8 w-8 text-slate-300" />
            <h2 className="text-base font-semibold text-slate-700">没有找到匹配的精听</h2>
            <p className="mt-1 text-sm text-slate-500">
              当前分类「{categoryLabel(activeCategory)}」下没有名称包含「{search.trim()}」的条目
            </p>
            <button
              onClick={() => setSearch('')}
              className="mt-5 inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-4 py-2 text-sm text-slate-600 shadow-sm transition hover:border-[#C7D5C0] hover:text-[#234C3F]"
            >
              <X className="h-4 w-4" />
              清空搜索
            </button>
          </div>
        ) : entries.length === 0 ? (
          <div className="rounded-3xl border-2 border-dashed border-[#C7D5C0] bg-white/70 px-8 py-16 text-center">
            <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-2xl bg-[#234C3F] shadow-lg shadow-[#C7D5C0]">
              <Music2 className="h-8 w-8 text-white" />
            </div>
            <h2 className="text-base font-semibold text-slate-800">目录还是空的</h2>
            <p className="mx-auto mt-1 max-w-md text-sm text-slate-500">
              点右上角「上传音频」去拆分音频，完成后把「分享 / 下载网页」的链接粘贴进来，
              或直接导入下载好的 .html 网页文件（导入时选择所属大类）
            </p>
            <div className="mt-6 flex items-center justify-center gap-3">
              <button
                onClick={() => requireUnlock(() => navigate('/listening/splitter'))}
                className="inline-flex items-center gap-1.5 rounded-full bg-[#234C3F] px-5 py-2 text-sm font-semibold text-white shadow-md transition hover:-translate-y-0.5"
              >
                <Plus className="h-4 w-4" />
                上传音频
              </button>
              <button
                onClick={() => requireUnlock(() => { setFormCategory(activeCategory); setDialog('link'); })}
                className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-5 py-2 text-sm font-medium text-slate-700 transition hover:bg-slate-50"
              >
                <Link2 className="h-4 w-4" />
                粘贴链接
              </button>
            </div>
          </div>
        ) : categoryEntries.length === 0 ? (
          <div className="rounded-3xl border-2 border-dashed border-[#C7D5C0] bg-white/70 px-8 py-16 text-center">
            <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-2xl bg-[#234C3F] shadow-lg shadow-[#C7D5C0]">
              <Music2 className="h-8 w-8 text-white" />
            </div>
            <h2 className="text-base font-semibold text-slate-800">
              「{categoryLabel(activeCategory)}」分类下还没有精听
            </h2>
            <p className="mx-auto mt-1 max-w-md text-sm text-slate-500">
              点「粘贴链接」或「导入网页」添加，导入时选择「{categoryLabel(activeCategory)}」即可归入本类
            </p>
            <div className="mt-6 flex items-center justify-center gap-3">
              <button
                onClick={() => requireUnlock(() => { setFormCategory(activeCategory); setDialog('link'); })}
                className="inline-flex items-center gap-1.5 rounded-full bg-[#234C3F] px-5 py-2 text-sm font-semibold text-white shadow-md transition hover:-translate-y-0.5"
              >
                <Link2 className="h-4 w-4" />
                粘贴链接
              </button>
              <button
                onClick={() => requireUnlock(() => { setFormCategory(activeCategory); htmlInputRef.current?.click(); })}
                className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-5 py-2 text-sm font-medium text-slate-700 transition hover:bg-slate-50"
              >
                <FileUp className="h-4 w-4" />
                导入网页
              </button>
            </div>
          </div>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2">
            {visibleEntries.map((entry) => {
              const rank = rankOf(entry.id); // 当前分类内的 1-based 序号
              const rankValue = rankInputs[entry.id] ?? '';
              return (
              <div
                key={entry.id}
                draggable={sorting}
                onDragStart={() => onDragStart(entry.id)}
                onDragOver={(e) => onDragOver(entry.id, e)}
                onDrop={() => onDrop(entry.id)}
                onDragEnd={() => { dragFromRef.current = null; setDragOverId(null); }}
                onClick={() => { if (sorting) toggleSelect(entry.id); else openEntry(entry); }}
                className={cn(
                  'group relative flex cursor-pointer flex-col rounded-2xl border bg-white p-4 shadow-sm transition-all',
                  'border-slate-200/80 hover:-translate-y-0.5 hover:border-[#C7D5C0] hover:shadow-md',
                  sorting && 'cursor-grab active:cursor-grabbing',
                  sorting && selectedIds.includes(entry.id) && 'border-[#234C3F] ring-2 ring-indigo-300',
                  dragOverId === entry.id && 'border-indigo-400 ring-2 ring-indigo-200',
                )}
              >
                <div className="flex items-center gap-2.5">
                  {/* 多选框（排序模式显示） */}
                  {sorting && (
                    <span
                      className={cn(
                        'flex h-4 w-4 shrink-0 items-center justify-center rounded border transition',
                        selectedIds.includes(entry.id)
                          ? 'border-[#234C3F] bg-indigo-600 text-white'
                          : 'border-slate-300 bg-white text-[#234C3F]',
                      )}
                    >
                      <Check className="h-3 w-3" />
                    </span>
                  )}
                  {/* 序号：浅色底方框 + 上下居中 */}
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-[#E0E8DF] text-[11px] font-semibold tabular-nums text-[#234C3F]">
                    {String(rank).padStart(2, '0')}
                  </span>
                  {/* 标题（视觉主体）+ 元信息 */}
                  <div className="min-w-0 flex-1">
                    <h3 className="truncate text-[15px] font-bold leading-6 text-[#234C3F] transition group-hover:brightness-90">
                      {entry.title}
                    </h3>
                    <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-slate-400">
                      {!!entry.lineCount && <span>{entry.lineCount} 句</span>}
                      {!!fmtDuration(entry.duration) && <span>{fmtDuration(entry.duration)}</span>}
                      <span>{fmtDate(entry.createdAt)}</span>
                      <span className="inline-flex items-center gap-1 text-slate-400/90">
                        {entry.kind === 'link'
                          ? <Link2 className="h-3 w-3" />
                          : <Music2 className="h-3 w-3" />}
                        {entry.kind === 'link' ? '分享链接' : '本地网页'}
                      </span>
                    </p>
                  </div>
                  {/* 拖拽手柄（排序模式显示） */}
                  {sorting && <GripVertical className="h-5 w-5 shrink-0 text-slate-300" />}
                  {/* 操作：平时淡显，悬停加深 */}
                  {!sorting && (
                    <div className="-mr-1 flex shrink-0 items-center gap-0.5 opacity-60 transition group-hover:opacity-100">
                      <button
                        onClick={(e) => { e.stopPropagation(); openEntry(entry); }}
                        title="打开"
                        className="rounded-full p-1.5 text-slate-400 transition hover:bg-[#E8ECE3] hover:text-[#234C3F]"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                      </button>
                      <button
                        onClick={(e) => handleRename(entry, e)}
                        title="重命名"
                        className="rounded-full p-1.5 text-slate-400 transition hover:bg-amber-50 hover:text-amber-600"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                      <button
                        onClick={(e) => handleDelete(entry, e)}
                        title="删除"
                        className="rounded-full p-1.5 text-slate-400 transition hover:bg-[#E6B4A9]/40 hover:text-[#8B3A2E]"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  )}
                </div>
                {/* 排序模式：移动到序号输入框 */}
                {sorting && (
                  <div className="mt-3 flex items-center gap-2 pl-[34px]" onClick={(e) => e.stopPropagation()}>
                    <span className="text-[11px] text-[#234C3F]">移动到序号</span>
                    <input
                      type="number"
                      min={1}
                      max={categoryEntries.length}
                      placeholder={String(rank)}
                      value={rankValue}
                      onChange={(e) => {
                        const v = e.target.value.replace(/[^0-9]/g, '');
                        setRankInputs((prev) => ({ ...prev, [entry.id]: v }));
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          moveEntryToRank(entry.id, rankValue || String(rank));
                        }
                      }}
                      className="h-7 w-16 rounded-md border border-[#C7D5C0] bg-[#E8ECE3]/50 px-2 text-center text-sm font-semibold text-[#234C3F] outline-none transition focus:border-indigo-400 focus:bg-white"
                    />
                    <span className="text-[11px] text-slate-400">/ {categoryEntries.length}</span>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        moveEntryToRank(entry.id, rankValue || String(rank));
                      }}
                      className="rounded-md bg-indigo-600 px-3 py-1 text-[11px] font-semibold text-white transition hover:bg-[#E8ECE3]0"
                    >
                      确定
                    </button>
                  </div>
                )}
              </div>
              );
            })}
          </div>
        )}

        </div>
          </section>
        </div>
      </div>

      {/* ===== 粘贴链接弹窗 ===== */}
      {dialog === 'link' && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/30 px-4 backdrop-blur-sm"
          onClick={() => { if (!importing) setDialog(null); }}
        >
          <div
            className="w-full max-w-lg rounded-2xl bg-white p-6 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-4 flex items-start justify-between">
              <div>
                <h3 className="flex items-center gap-2 text-base font-bold text-slate-800">
                  <Link2 className="h-4 w-4 text-[#234C3F]" />
                  粘贴精听链接
                </h3>
                <p className="mt-1 text-xs text-slate-500">
                  在拆分工具里点「🔗 分享」拿到播放页链接，粘贴到这里即可生成目录卡片
                </p>
              </div>
              <button
                onClick={() => setDialog(null)}
                className="rounded-full p-1.5 text-slate-400 transition hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <label className="mb-1 block text-xs font-medium text-slate-500">分类（选择上传到哪一类）</label>
            <CategoryPicker value={formCategory} onChange={setFormCategory} />

            <label className="mb-1 mt-3 block text-xs font-medium text-slate-500">链接</label>
            <input
              autoFocus
              value={linkInput}
              onChange={(e) => handleLinkChange(e.target.value)}
              placeholder="https://audio-splitter-study.app.workbuddy.host/?sharecode=..."
              className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-700 outline-none transition focus:border-indigo-400 focus:bg-white focus:ring-2 focus:ring-indigo-100"
            />

            <label className="mb-1 mt-3 block text-xs font-medium text-slate-500">名称（可修改，目录中显示此名称）</label>
            <input
              value={titleInput}
              onChange={(e) => setTitleInput(e.target.value)}
              placeholder="自动抓取，也可手动填写"
              className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-700 outline-none transition focus:border-indigo-400 focus:bg-white focus:ring-2 focus:ring-indigo-100"
            />

            {importError && <p className="mt-2 text-xs text-[#8B3A2E]">{importError}</p>}

            <div className="mt-5 flex justify-end gap-2">
              <button
                onClick={() => setDialog(null)}
                disabled={importing}
                className="rounded-full px-4 py-2 text-sm text-slate-500 transition hover:bg-slate-100"
              >
                取消
              </button>
              <button
                onClick={handleImportLink}
                disabled={importing}
                className="inline-flex items-center gap-1.5 rounded-full bg-[#234C3F] px-5 py-2 text-sm font-semibold text-white shadow-md transition hover:-translate-y-0.5 disabled:opacity-60"
              >
                {importing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
                {importing ? '正在抓取…' : '抓取并添加'}
              </button>
            </div>
          </div>
        </div>
      )}
      {/* ===== 导入网页：确认 / 修改名称 ===== */}
      {pendingFiles.length > 0 && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/30 px-4 backdrop-blur-sm">
          <div className="w-full max-w-lg rounded-2xl bg-white p-6 shadow-2xl">
            <div className="mb-4">
              <h3 className="flex items-center gap-2 text-base font-bold text-slate-800">
                <FileUp className="h-4 w-4 text-[#234C3F]" />
                给这份精听起个名称
              </h3>
              <p className="mt-1 text-xs text-slate-500">
                目录中会显示下面的名称
                {pendingFiles.length > 1 && `（还有 ${pendingFiles.length - 1} 份待命名）`}
                {!!pendingFiles[0]?.lineCount && ` · 共 ${pendingFiles[0].lineCount} 句`}
                {!!fmtDuration(pendingFiles[0]?.duration) && ` · ${fmtDuration(pendingFiles[0].duration)}`}
              </p>
            </div>
            <input
              autoFocus
              value={pendingTitle}
              onChange={(e) => setPendingTitle(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && !importing) confirmPendingImport(); }}
              placeholder="例如：四级听力 Unit 3"
              className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-700 outline-none transition focus:border-indigo-400 focus:bg-white focus:ring-2 focus:ring-indigo-100"
            />
            <label className="mb-1 mt-3 block text-xs font-medium text-slate-500">分类（选择上传到哪一类）</label>
            <CategoryPicker value={formCategory} onChange={setFormCategory} />
            <div className="mt-5 flex justify-end gap-2">
              <button
                onClick={() => { setPendingFiles([]); setPendingTitle(''); }}
                disabled={importing}
                className="rounded-full px-4 py-2 text-sm text-slate-500 transition hover:bg-slate-100"
              >
                取消
              </button>
              <button
                onClick={confirmPendingImport}
                disabled={importing}
                className="inline-flex items-center gap-1.5 rounded-full bg-[#234C3F] px-5 py-2 text-sm font-semibold text-white shadow-md transition hover:-translate-y-0.5 disabled:opacity-60"
              >
                {importing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
                保存到目录
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ===== 密码保护弹窗 ===== */}
      {pwdOpen && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/40 px-4 backdrop-blur-sm"
          onClick={() => setPwdOpen(false)}
        >
          <div
            className="w-full max-w-sm rounded-2xl bg-white p-6 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-4 flex items-start justify-between">
              <div>
                <h3 className="flex items-center gap-2 text-base font-bold text-slate-800">
                  <Lock className="h-4 w-4 text-[#234C3F]" />
                  需要密码
                </h3>
                <p className="mt-1 text-xs text-slate-500">该操作受保护，请输入密码后继续</p>
              </div>
              <button
                onClick={() => setPwdOpen(false)}
                className="rounded-full p-1.5 text-slate-400 transition hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <input
              autoFocus
              type="password"
              value={pwdInput}
              onChange={(e) => { setPwdInput(e.target.value); setPwdError(''); }}
              onKeyDown={(e) => { if (e.key === 'Enter') submitPassword(); }}
              placeholder="请输入密码"
              className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm tracking-widest text-slate-700 outline-none transition focus:border-indigo-400 focus:bg-white focus:ring-2 focus:ring-indigo-100"
            />
            {pwdError && <p className="mt-2 text-xs text-[#8B3A2E]">{pwdError}</p>}
            <div className="mt-5 flex justify-end gap-2">
              <button
                onClick={() => setPwdOpen(false)}
                className="rounded-full px-4 py-2 text-sm text-slate-500 transition hover:bg-slate-100"
              >
                取消
              </button>
              <button
                onClick={submitPassword}
                className="inline-flex items-center gap-1.5 rounded-full bg-[#234C3F] px-5 py-2 text-sm font-semibold text-white shadow-md transition hover:-translate-y-0.5"
              >
                <Check className="h-4 w-4" />
                确定
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ===== 重命名弹窗 ===== */}
      {renameTarget && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/40 px-4 backdrop-blur-sm"
          onClick={() => setRenameTarget(null)}
        >
          <div
            className="w-full max-w-sm rounded-2xl bg-white p-6 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-4 flex items-start justify-between">
              <div>
                <h3 className="flex items-center gap-2 text-base font-bold text-slate-800">
                  <Pencil className="h-4 w-4 text-[#234C3F]" />
                  重命名
                </h3>
                <p className="mt-1 text-xs text-slate-500">修改后会同步到所有设备</p>
              </div>
              <button
                onClick={() => setRenameTarget(null)}
                className="rounded-full p-1.5 text-slate-400 transition hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <input
              autoFocus
              value={renameValue}
              onChange={(e) => setRenameValue(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') submitRename(); }}
              placeholder="请输入新的名称"
              className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-700 outline-none transition focus:border-indigo-400 focus:bg-white focus:ring-2 focus:ring-indigo-100"
            />
            <div className="mt-5 flex justify-end gap-2">
              <button
                onClick={() => setRenameTarget(null)}
                className="rounded-full px-4 py-2 text-sm text-slate-500 transition hover:bg-slate-100"
              >
                取消
              </button>
              <button
                onClick={submitRename}
                disabled={!renameValue.trim()}
                className="inline-flex items-center gap-1.5 rounded-full bg-[#234C3F] px-5 py-2 text-sm font-semibold text-white shadow-md transition hover:-translate-y-0.5 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Check className="h-4 w-4" />
                保存
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
    </>
  );
}
