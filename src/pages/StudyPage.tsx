/**
 * StudyPage - 学习页（第三页）
 *
 * 页面用途：
 *   根据用户在选择页（/select）选定的词书和单词表，进入学习模式进行单词记忆练习。
 *
 * 两种学习模式（由 studyConfig.mode 决定）：
 *   1. 识别背诵（word-meaning）：卡片正面显示单词（可点击发音），释义默认隐藏，
 *      用户先尝试回忆释义，再点击卡片或"显示释义"查看答案。
 *   2. 听音辨义（meaning-word）：卡片正面只显示一个大号发音按钮，
 *      用户先听发音尝试回想单词和释义，再点击卡片显示单词 + 释义。
 */
import { useEffect, useLayoutEffect, useMemo, useState, useCallback, useRef } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import {
  ArrowLeft,
  Volume2,
  Eye,
  EyeOff,
  Shuffle,
  BookOpen,
  Headphones,
  Sparkles,
  PencilLine,
  Check,
  X,
  Trophy,
  Star,
  MessageSquareText,
  Send,
  Camera,
  Download,
  Copy,
  Timer,
  ChevronLeft,
  ChevronRight,
  Lightbulb,
  Loader2,
  StickyNote,
  Trash2,
} from 'lucide-react';
import { useAppStore } from '@/store/appStore';
import { playWordAudio } from '@/utils/audioUtils';
import { getMnemonic } from '@/utils/mnemonicUtils';
import type { WordItem, WordMnemonic, StudyMode, LookSubMode, SpellingSubMode } from '@/types';
import { cn, generateId, canUseForcedFullscreen, roundAccuracy } from '@/lib/utils';
import * as XLSX from 'xlsx';

/**
 * StudyWord - 学习态单词对象类型
 *   在原始 WordItem 的基础上额外附带：
 *   - uid: 每个单词在当前学习会话中的唯一标识（用于独立控制单卡展开/发音状态）
 *   - sheetName: 该单词所属单词表的名称（卡片顶部显示）
 */
interface StudyWord extends WordItem {
  uid: string;
  sheetName: string;
  extra?: WordMnemonic;
}

/**
 * shuffleArray - Fisher-Yates 洗牌算法（通用泛型版本）
 *   作用：将传入数组的元素顺序随机打乱，返回一个新数组（不修改原数组）
 *   实现要点：
 *     1. 拷贝原数组避免副作用；
 *     2. 从末尾向前遍历，每轮在 [0, i] 区间内取一个随机下标 j；
 *     3. 交换 a[i] 与 a[j]，最终得到等概率的随机排列。
 */
function shuffleArray<T>(arr: T[]): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/**
 * 拼写输入允许的字符集合：英文字母、空格及常见半角标点符号
 *   - 用于过滤掉中文及全角字符，但保留空格 / 标点让用户可以输入
 *   - 空格与标点仅作为可见输入内容，核对时由 normalizeSpelling 忽略，不影响判断
 */
const SPELLING_ALLOWED_CHARS = "a-zA-Z \\-'.,!?;:()\\[\\]{}\"/\\\\@#&*+=_~`^%$";
// 匹配「不在允许集合内」的字符，用于清洗输入（全局替换）
const SPELLING_DISALLOWED_RE = new RegExp(`[^${SPELLING_ALLOWED_CHARS}]`, 'g');

export default function StudyPage() {
  // =========================
  // 路由与全局状态读取
  // =========================
  const navigate = useNavigate();
  const location = useLocation();

  // 支持从固定词表入口直接传入词表（CET4 等）
  // navigate('/study', { state: { source: 'cet4', mode, subMode, words: StudyWord[] } })
  const externalWords = useMemo<StudyWord[] | null>(() => {
    const st = location.state as { source?: string; words?: StudyWord[]; title?: string; mode?: StudyMode; subMode?: LookSubMode | SpellingSubMode } | null;
    if (st?.words && Array.isArray(st.words) && st.words.length > 0) {
      return st.words.map((w) => ({ ...w, uid: w.uid || generateId(), sheetName: w.sheetName || (st.source === 'cet4' ? 'CET4 List 09–15' : st.title || '固定词表') }));
    }
    return null;
  }, [location.state]);
  const externalSource = externalWords ? ((location.state as { source?: string })?.source || 'external') : null;
  const externalMode = externalWords ? ((location.state as { mode?: StudyMode })?.mode ?? 'word-meaning') : null;
  const externalSubMode = externalWords ? ((location.state as { subMode?: LookSubMode | SpellingSubMode })?.subMode) : null;
  // 外部词表（如生词整理 → 释义拼写）进入时，返回目标改为来源页
  const backTo = externalSource === 'collection' ? '/collection' : '/select';
  // 当前选中词书的 id
  const currentBookId = useAppStore((s) => s.currentBookId);
  // 按 ID 查找词表（内置优先）
  const findBookById = useAppStore((s) => s.findBookById);
  // 学习配置：包含学习模式 + 选中的单词表 id 列表
  const studyConfig = useAppStore((s) => s.studyConfig);
  // ===== 标星模块：全局状态 =====
  // 切换某个单词标星状态的方法
  const toggleStarredWord = useAppStore((s) => s.toggleStarredWord);
  // 标星单词列表（响应式，用于触发组件重渲染）
  const starredWords = useAppStore((s) => s.starredWords);
  // 清空本次学习会话所有标星的方法（返回选择页/离开学习页时调用）
  const resetStarredWords = useAppStore((s) => s.resetStarredWords);

  // 当前学习模式：默认识别背诵；外部词表优先用传入的 mode
  const mode: StudyMode = externalMode || studyConfig?.mode || 'word-meaning';
  // 用户勾选的单词表 id 列表
  const selectedSheetIds = studyConfig?.selectedSheetIds || [];
  // 看词/看意 子模式：仅当 mode==='word-meaning' 时有值（看词识别 / 释义识别）
  const lookSubMode: LookSubMode = externalSubMode === 'word-meaning' || externalSubMode === 'meaning-word'
    ? externalSubMode : (studyConfig?.lookSubMode || 'word-meaning');
  // 单词拼写子模式：仅当 mode==='spelling' 时有值（释义拼写 / 单词拼写）
  const spellingSubMode: SpellingSubMode | undefined =
    (externalSubMode === 'meaning-spelling' || externalSubMode === 'audio-spelling')
      ? externalSubMode : studyConfig?.spellingSubMode;

  // =========================
  // 派生数据：用 useMemo 避免重复计算
  // =========================

  // 根据 currentBookId 找到对应的词书对象
  const currentBook = useMemo(
    () => findBookById(currentBookId) || null,
    [findBookById, currentBookId]
  );

  // 从当前词书中按 selectedSheetIds 筛选出所有单词，
  // 扁平化为 StudyWord[] 数组（每个单词附加 uid + sheetName）
  // 同时按「单词文本」去重：同一个单词不管在几个 sheet 里出现，
  // 整个学习会话中只保留一份（避免拼写模式下被当成多道题重复考查、错词列表重复）
  const baseWords = useMemo<StudyWord[]>(() => {
    // 外部词表来源（固定词表入口）优先
    if (externalWords) return externalWords;
    if (!currentBook) return [];
    const selectedSheets = currentBook.sheets.filter((sh) =>
      selectedSheetIds.includes(sh.id)
    );
    const result: StudyWord[] = [];
    // 用小写 trim 后的单词文本作 key，做不区分大小写的去重
    const seen = new Set<string>();
    for (const sh of selectedSheets) {
      for (const w of sh.words) {
        const key = w.word.trim().toLowerCase();
        if (!key || seen.has(key)) continue;
        seen.add(key);
        result.push({
          ...w,
          uid: generateId(),   // 为每个单词生成会话内唯一 id
          sheetName: sh.name,  // 记录来自哪个单词表（去重后保留首次出现的来源）
        });
      }
    }
    return result;
  }, [externalWords, currentBook, selectedSheetIds]);

  // 选中的单词表名称（去重，结果页"检查内容"展示用）
  const selectedSheetNames = useMemo<string[]>(() => {
    const set = new Set<string>();
    baseWords.forEach((w) => set.add(w.sheetName));
    return Array.from(set);
  }, [baseWords]);

  // =========================
  // 组件内部状态（useState）
  // =========================

  /**
   * words - 当前渲染的单词列表（可被乱序）
   *   初始值来自 baseWords；点击"乱序"按钮会使用 shuffleArray 重新排序。
   */
  const [words, setWords] = useState<StudyWord[]>([]);

  /**
   * revealedMap - 每张卡片的"释义是否已展开"状态映射表
   *   结构：{ [uid: string]: boolean }
   *   - key:   StudyWord.uid
   *   - value: true 表示已展开释义，false/不存在表示未展开
   */
  const [revealedMap, setRevealedMap] = useState<Record<string, boolean>>({});

  /**
   * allRevealed - "一键显示/隐藏所有释义"按钮的总开关
   *   true  表示当前所有卡片都处于展开状态（再次点击则一键收起）
   *   false 表示当前按单卡各自状态控制（再次点击则一键全部展开）
   */
  const [allRevealed, setAllRevealed] = useState(false);

  /**
   * playingUid - 当前正在播放发音的单词 uid
   *   - 有值时：对应卡片上的发音按钮高亮并显示脉冲动画
   *   - null 时：无发音播放
   *   作用：避免重复触发发音 + 提供视觉反馈
   */
  const [playingUid, setPlayingUid] = useState<string | null>(null);

  // ===== 标星模块：本地 UI 状态 =====
  /**
   * showStarredOnly - 是否只显示已标星的单词（筛选开关）
   *   - true：只渲染被打星标的单词卡片；
   *   - false：渲染全部单词（默认行为）。
   *   仅在「识别背诵」和「听音辨义」两种非拼写模式下生效。
   */
  const [showStarredOnly, setShowStarredOnly] = useState(false);

  /**
   * exportModalOpen - 「导出标星单词」弹窗的开关
   *   - true：显示导出弹窗（表格展示所有标星单词 + 下载按钮）
   *   - false：隐藏弹窗
   */
  const [exportModalOpen, setExportModalOpen] = useState(false);
  /** 弹窗卡片 ref：用于 copy 拦截时判断选中范围是否在弹窗内 */
  const exportModalRef = useRef<HTMLDivElement | null>(null);

  /**
   * mnemonicHover - 「助记」悬浮卡片的当前单词与位置
   *   - null：不显示
   *   - { word, left, top, btnRect }：在按钮旁边显示该单词的助记卡片（fixed 定位，不遮挡/不虚化页面）
   *     btnRect 用于卡片渲染后测量实际高度，若底部溢出则翻到按钮上方显示
   */
  const [mnemonicHover, setMnemonicHover] = useState<{ word: StudyWord; left: number; top: number; btnRect: DOMRect } | null>(null);
  /** mnemonicData - 当前悬浮单词的助记内容（本地 + 联网结果） */
  const [mnemonicData, setMnemonicData] = useState<WordMnemonic | null>(null);
  /** mnemonicLoading - 是否正在联网查找助记 */
  const [mnemonicLoading, setMnemonicLoading] = useState(false);
  /** 鼠标移出后的延迟关闭定时器（便于移入弹窗继续阅读） */
  const mnemonicCloseTimer = useRef<number | null>(null);
  /** 助记卡片 DOM 引用，用于渲染后测量实际高度并决定是否向上翻转 */
  const mnemonicCardRef = useRef<HTMLDivElement>(null);

  /**
   * 打开助记悬浮卡片：以触发按钮为锚点，优先显示在右侧，右侧放不下则显示在左侧。
   * 页面不出现遮罩、不模糊，只在该单词旁边弹出一张小卡片。
   */
  const openMnemonic = useCallback((word: StudyWord, btn: HTMLElement) => {
    if (mnemonicCloseTimer.current) {
      window.clearTimeout(mnemonicCloseTimer.current);
      mnemonicCloseTimer.current = null;
    }
    const CARD_W = 420;
    const GAP = 10;
    const MARGIN = 12;
    const r = btn.getBoundingClientRect();
    let left = r.right + GAP;
    if (left + CARD_W > window.innerWidth - MARGIN) {
      left = Math.max(MARGIN, r.left - CARD_W - GAP);
    }
    // 初始 top 对齐按钮顶部；渲染后若底部溢出视口，再由布局效果翻到按钮上方
    const top = Math.max(MARGIN, r.top - 8);
    setMnemonicHover({ word, left, top, btnRect: r });
    setMnemonicData(word.extra || null);
    // 表格已自带完整助记（口诀+速记）时，无需联网，直接显示
    const hasFullMnemonic = !!(word.extra?.rhyme && word.extra?.quick);
    setMnemonicLoading(!hasFullMnemonic);
  }, []);

  /** 延迟关闭，给鼠标留出移入悬浮卡片的时间 */
  const scheduleCloseMnemonic = useCallback(() => {
    if (mnemonicCloseTimer.current) window.clearTimeout(mnemonicCloseTimer.current);
    mnemonicCloseTimer.current = window.setTimeout(() => {
      setMnemonicHover(null);
      mnemonicCloseTimer.current = null;
    }, 220);
  }, []);

  const cancelCloseMnemonic = useCallback(() => {
    if (mnemonicCloseTimer.current) {
      window.clearTimeout(mnemonicCloseTimer.current);
      mnemonicCloseTimer.current = null;
    }
  }, []);

  // 悬浮期间联网查找助记；鼠标移开或换词后丢弃旧结果
  // 仅依赖单词本身（word.word），避免卡片翻转（top 变化）时重复请求
  const hoverWordKey = mnemonicHover?.word.word;
  useEffect(() => {
    if (!mnemonicHover) return;
    let cancelled = false;
    const { word } = mnemonicHover;
    // 表格已自带口诀+速记时，直接使用 extra，不再触发任何联网请求
    if (word.extra?.rhyme && word.extra?.quick) {
      setMnemonicLoading(false);
      return;
    }
    setMnemonicLoading(true);
    getMnemonic(word.word, word.meaning, (partial) => {
      if (!cancelled) setMnemonicData(partial);
    }, word.extra)
      .then((data) => {
        if (cancelled) return;
        setMnemonicData(data);
        setMnemonicLoading(false);
      })
      .catch(() => {
        if (!cancelled) setMnemonicLoading(false);
      });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hoverWordKey]);

  // 卡片渲染后测量实际高度：若底部溢出视口，则翻到按钮上方显示，保证内容完整可见
  useLayoutEffect(() => {
    if (!mnemonicHover || !mnemonicCardRef.current) return;
    const el = mnemonicCardRef.current;
    const h = el.scrollHeight;
    const { top, btnRect } = mnemonicHover;
    const MARGIN = 12;
    const GAP = 10;
    if (top + h > window.innerHeight - MARGIN) {
      // 优先向上翻转：卡片底部贴在按钮上方
      const aboveTop = btnRect.top - h - GAP;
      const newTop = aboveTop >= MARGIN ? aboveTop : MARGIN;
      if (Math.abs(newTop - top) > 1) {
        setMnemonicHover((prev) => (prev ? { ...prev, top: newTop } : prev));
      }
    }
  }, [mnemonicHover, mnemonicData]);

  // 悬浮卡片打开时，滚动或改变窗口大小就关闭，避免卡片脱离单词位置
  useEffect(() => {
    if (!mnemonicHover) return;
    const close = () => setMnemonicHover(null);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
    };
  }, [mnemonicHover]);

  // ===== 标星模块：派生数据 =====
  /**
   * displayWords - 最终要渲染的单词列表
   *   仅在非拼写模式下根据 showStarredOnly 开关进行筛选：
   *   - showStarredOnly = true  → 只保留已标星单词（通过 starredWords 判断）
   *   - showStarredOnly = false → 保持 words 原样
   *   拼写模式下不筛选，直接返回 words。
   */
  const displayWords = useMemo<StudyWord[]>(() => {
    if (mode === 'spelling') return words;
    if (!showStarredOnly) return words;
    return words.filter((w) => starredWords.includes(w.word));
  }, [words, showStarredOnly, mode, starredWords]);

  /**
   * starredWordItems - 当前学习会话中已标星的单词对象列表（含 word + meaning）
   *   用于「导出标星单词」弹窗展示，以及导出 Excel 文件。
   *   只取本次学习词表中存在的标星词，保证释义能查到。
   */
  const starredWordItems = useMemo<StudyWord[]>(() => {
    return words.filter((w) => starredWords.includes(w.word));
  }, [words, starredWords]);

  /**
   * starredWordGroups - 标星（错词）按所属单元分组，用于「导出标星」弹窗分单元展示
   *   分组顺序 = 单词在本次学习列表中首次出现的顺序，保证与上方单元名称一致
   *   每个词附带 globalIndex：跨单元的全局序号（1,2,3...N），整体顺延、不按单元重置
   */
  const starredWordGroups = useMemo<{ name: string; words: (StudyWord & { globalIndex: number })[] }[]>(() => {
    let idx = 0;
    const order: string[] = [];
    const map = new Map<string, (StudyWord & { globalIndex: number })[]>();
    for (const w of starredWordItems) {
      const name = w.sheetName || '未命名单元';
      let list = map.get(name);
      if (!list) { list = []; map.set(name, list); order.push(name); }
      list.push({ ...w, globalIndex: ++idx });
    }
    return order.map((name) => ({ name, words: map.get(name) as (StudyWord & { globalIndex: number })[] }));
  }, [starredWordItems]);

  /**
   * starredAccuracy - 背诵准确率（计时背诵 / 导出错词共用）
   *   标星的单词视为错误，未标星的视为正确
   *   准确率 = (总词数 - 标星数) / 总词数
   */
  const starredAccuracy = useMemo(() => {
    const total = words.length;
    const wrong = starredWords.length;
    const correct = total - wrong;
    // 取整规则：小数部分 ≥0.8 进一位，否则舍去（例如 98.8%→99%，98.7%→98%）
    return total > 0 ? roundAccuracy((correct / total) * 100) : 100;
  }, [words.length, starredWords.length]);

  // ===== 计时背诵模块：本地 UI 状态 =====
  /**
   * recitePickerOpen - 「计时背诵」时间选择浮层的开关
   *   - true：显示时间选项浮层（5 / 7 / 10 / 15 秒）
   *   - false：隐藏浮层
   *   仅在「识别背诵」和「听音辨义」两种非拼写模式下使用
   */
  const [recitePickerOpen, setRecitePickerOpen] = useState(false);

  /**
   * reciteActive - 是否正在计时背诵中（弹窗已弹出，背景虚化）
   *   - true：显示背诵弹窗，每词独立倒计时
   *   - false：不显示弹窗
   */
  const [reciteActive, setReciteActive] = useState(false);

  /**
   * reciteSeconds - 每个单词的倒计时秒数（用户从 5 / 7 / 10 / 15 中选择）
   */
  const [reciteSeconds, setReciteSeconds] = useState(5);

  /**
   * reciteIndex - 计时背诵当前做到第几个单词（words 数组下标）
   */
  const [reciteIndex, setReciteIndex] = useState(0);

  /**
   * reciteRemaining - 当前单词的剩余秒数（实时递减，弹窗倒计时显示用）
   */
  const [reciteRemaining, setReciteRemaining] = useState(0);

  /**
   * reciteList - 计时背诵的单词队列（启动背诵时对单词列表做的快照）
   *   - 默认（未开启「只看标星」）：全部单词
   *   - 开启「只看标星」：仅包含当时已标星的单词
   *   使用快照而非动态列表：背诵过程中新标星的单词不会插入队列，进度稳定可控
   */
  const [reciteList, setReciteList] = useState<StudyWord[]>([]);

  /**
   * reciteRevealed - 当前单词的释义/单词是否已展开
   *   - false：隐藏释义（或单词），只显示正面内容
   *   - true：已点击展开，显示完整内容
   *   切换到新单词时自动重置为 false（见下方 useEffect）
   */
  const [reciteRevealed, setReciteRevealed] = useState(false);

  /**
   * reciteKeyPressed - 快捷键触发的按钮按压状态（用于显示按键反馈）
   *   - 'remember'：刚按了 ↑ 键，记住按钮显示按压效果
   *   - 'mark'：刚按了 ↓ 键，标星按钮显示按压效果
   *   - null：无按压
   *   按下后 150ms 自动清除
   */
  const [reciteKeyPressed, setReciteKeyPressed] = useState<'remember' | 'mark' | null>(null);

  // =========================
  // 【学习笔记弹窗】可拖动 + 可调整大小
  // 内容仅当前页面会话内有效，退出即清空；位置/大小持久化
  // =========================
  const [noteOpen, setNoteOpen] = useState(false);
  const [noteContent, setNoteContent] = useState<string>('');
  const [noteOrder, setNoteOrder] = useState<'normal' | 'reverse'>('normal');
  const [notePos, setNotePos] = useState<{ x: number; y: number }>(() => {
    try {
      const raw = localStorage.getItem('study-note-pos');
      if (raw) return JSON.parse(raw);
    } catch {}
    return { x: 80, y: 120 };
  });
  const [noteSize, setNoteSize] = useState<{ w: number; h: number }>(() => {
    try {
      const raw = localStorage.getItem('study-note-size');
      if (raw) return JSON.parse(raw);
    } catch {}
    return { w: 360, h: 320 };
  });
  // 拖拽 / resize refs
  const noteDragRef = useRef<{ dx: number; dy: number } | null>(null);
  const noteResizeRef = useRef<{ startX: number; startY: number; startW: number; startH: number } | null>(null);
  const noteMinSize = { w: 240, h: 180 };

  // 仅位置 / 大小持久化（内容不持久化）
  useEffect(() => {
    try { localStorage.setItem('study-note-pos', JSON.stringify(notePos)); } catch {}
  }, [notePos]);
  useEffect(() => {
    try { localStorage.setItem('study-note-size', JSON.stringify(noteSize)); } catch {}
  }, [noteSize]);

  // 笔记弹窗：拖拽 + resize 事件（document 级监听）
  const handleNoteDragStart = (e: React.MouseEvent) => {
    noteDragRef.current = { dx: e.clientX - notePos.x, dy: e.clientY - notePos.y };
    e.preventDefault();
  };
  const handleNoteResizeStart = (e: React.MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
    noteResizeRef.current = { startX: e.clientX, startY: e.clientY, startW: noteSize.w, startH: noteSize.h };
  };
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (noteDragRef.current) {
        setNotePos({ x: e.clientX - noteDragRef.current.dx, y: Math.max(0, e.clientY - noteDragRef.current.dy) });
      }
      if (noteResizeRef.current) {
        const r = noteResizeRef.current;
        setNoteSize({
          w: Math.max(noteMinSize.w, r.startW + e.clientX - r.startX),
          h: Math.max(noteMinSize.h, r.startH + e.clientY - r.startY),
        });
      }
    };
    const onUp = () => { noteDragRef.current = null; noteResizeRef.current = null; };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => { window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp); };
  }, []);

  // =========================
  // 【单词拼写模式】专属状态
  // =========================

  /**
   * spellingIndex - 拼写模式当前做到第几个单词（words 数组下标）
   *   拼写模式是按顺序一个一个单词过，不像其他模式是平铺卡片
   */
  const [spellingIndex, setSpellingIndex] = useState(0);

  /**
   * answers - 每个单词的用户输入答案（数组，索引对应单词索引）
   */
  const [answers, setAnswers] = useState<string[]>([]);

  /**
   * locked - 每个单词是否已锁定（锁定后不可修改）
   */
  const [locked, setLocked] = useState<boolean[]>([]);

  /**
   * results - 每个单词的提交结果（null=未提交，true=正确，false=错误）
   */
  const [results, setResults] = useState<(boolean | null)[]>([]);

  /**
   * chineseInputFlags - 每个单词是否曾在「中文输入法」下输入过（数组）
   *   - 只要该单词的输入框触发过 IME 合成（compositionend），即标记为 true
   *   - 被标记的单词在核对时一律判定为错误，即使拼写内容正确
   */
  const [chineseInputFlags, setChineseInputFlags] = useState<boolean[]>([]);

  /**
   * perWordTimers - 每个单词的剩余秒数（数组）
   */
  const [perWordTimers, setPerWordTimers] = useState<number[]>([]);
  const PER_WORD_SECONDS = 15;

  /**
   * totalElapsedMs - 拼写模式整体累计用时（毫秒）
   *   从进入第一个单词就开始计时，桌面始终显示，不会随页面滚动消失
   */
  const [totalElapsedMs, setTotalElapsedMs] = useState(0);

  /**
   * 统计数据：正确数 / 错误数 / 超时数
   */
  const [stats, setStats] = useState<{ correct: number; wrong: number; timeout: number }>({
    correct: 0,
    wrong: 0,
    timeout: 0,
  });

  /**
   * wrongRecords - 拼写模式所有错题记录（结果页展示用）
   *  - 单词对象（含 word / meaning / sheetName）
   *  - 用户答案（空字符串表示超时或没填就判错）
   *  - 是否属于超时
   */
  interface WrongRecord {
    word: StudyWord;
    userAnswer: string;
    isTimeout: boolean;
    // 是否因「使用中文输入法」而判错（即使拼写内容正确也算错）
    isChinese?: boolean;
  }
  const [wrongRecords, setWrongRecords] = useState<WrongRecord[]>([]);

  /**
   * hintVisible - 释义拼写模式下的"首字母提示"是否显示
   *   默认显示（按用户需求：输入框内提示首字母）；一键隐藏按钮可隐藏它
   */
  const [hintVisible, setHintVisible] = useState(true);

  // 用于自动 focus 输入框的 ref（改为数组）
  const spellingInputRefs = useRef<(HTMLInputElement | null)[]>([]);
  // 整体计时器 ID（引用，用于卸载时清理）
  const totalTimerRef = useRef<number | null>(null);

  /**
   * 卡片点击「延迟切换」计时器
   *   目的：双击选中单词准备复制时，不能被当成「切换释义显示/隐藏」。
   *   做法：单击后先不切换，等一小段时间；若这期间发生了第二次点击（双击），
   *        就取消这次切换，让用户安心选中并复制文字。
   */
  const cardClickTimerRef = useRef<number | null>(null);

  // —— 强制全屏相关 ——
  // 标记「正在主动离开学习页」：主动退出（如卸载、点返回）会触发 fullscreenchange，
  // 需靠这个标记跳过「退出全屏 → 回首页」的强制逻辑，避免误跳转。
  const leavingStudyRef = useRef(false);

  /**
   * 拼写输入规范化（供正确性比对用）：
   *   - 去掉所有空格
   *   - 全部转成小写
   *   这样 "Apple " " apple"  "APPLE" 都会被判定为和 apple 相同
   */
  const normalizeSpelling = (s: string) =>
    // 核对时忽略空格与标点符号：只保留字母和数字，再转小写
    // 这样用户输入的空格、连字符、逗号等不会影响判断结果
    s.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();

  // =========================
  // 初始化副作用（useEffect）
  // =========================

  /**
   * 初始化/重置学习页状态
   *   触发条件：词书、选中单词表、派生单词列表发生变化（即进入页面或重新选择时）
   *   行为：
   *     1. 若未选择词书或单词表为空，说明是非法进入，重定向回 /select 选择页；
   *     2. 否则：重置 words 为 baseWords（恢复初始顺序）、
   *              清空 revealedMap（所有卡片回到未展开）、
   *              allRevealed 回到 false、
   *              拼写模式专属状态也一并重置。
   */
  useEffect(() => {
    if (!externalWords && (!currentBook || selectedSheetIds.length === 0)) {
      navigate(backTo);
      return;
    }
    // —— 标星模块：每次进入学习页（换词表/换模式/重新开始）都确保标星是全新的空状态 ——
    resetStarredWords();
    // 识别背诵/听音辨义：保持原表顺序；
    // 单词拼写：'all' 整体拼写=全部单词随机乱序；'random' 随机抽测=乱序后取前 N 个
    let finalWords: StudyWord[] = baseWords;
    if (mode === 'spelling') {
      const shuffled = shuffleArray(baseWords);
      const quizCount = studyConfig?.spellingQuizCount || 0;
      finalWords =
        studyConfig?.spellingFlow === 'random' && quizCount > 0
          ? shuffled.slice(0, quizCount)
          : shuffled;
    }
    setWords(finalWords);
    setRevealedMap({});
    setAllRevealed(false);
    // 同时把"只看标星"开关也关掉（新会话默认显示全部单词）
    setShowStarredOnly(false);
    // —— 拼写模式初始化（数组长度按最终单词数：整体=全部，抽测=抽出的数量）——
    setSpellingIndex(0);
    const initCount = mode === 'spelling' ? finalWords.length : 0;
    setAnswers(new Array(initCount).fill(''));
    setLocked(new Array(initCount).fill(false));
    setResults(new Array(initCount).fill(null));
    setChineseInputFlags(new Array(initCount).fill(false));
    setPerWordTimers(new Array(initCount).fill(PER_WORD_SECONDS));
    setTotalElapsedMs(0);
    setStats({ correct: 0, wrong: 0, timeout: 0 });
    setWrongRecords([]);
    setHintVisible(true);
    setPlayingUid(null);
  }, [currentBook, selectedSheetIds, baseWords, navigate, PER_WORD_SECONDS, mode, studyConfig, resetStarredWords, externalWords, backTo]);

  /**
   * 离开学习页（返回选择页/跳首页/浏览器后退等）时：
   *   清空本次会话所有标星，保证下次进入学习页是完全全新的空状态
   *   标星规则：仅限本次选择的单元，一旦返回选择单元页即全部取消
   */
  useEffect(() => {
    return () => {
      resetStarredWords();
    };
  }, [resetStarredWords]);

  /**
   * 强制全屏：进入学习页后必须处于全屏状态
   *   规则（网站强制要求）：
   *     - 选好词表单元 + 学习模式，点「开始学习」进入本页后，立即请求浏览器全屏；
   *     - 一旦用户退出全屏（按 Esc、F11、点右上退出等），页面强制返回选择词表单元页 '/select'.
   *   适配说明：
   *     - iPad / iOS 等不支持可靠全屏的设备直接跳过整段逻辑（不请求、不监听、不跳转），
   *       避免它们进页面后因全屏异常被误踢回选择页，保证正常使用。
   *   实现要点：
   *     - 只在词表合法（不会被上面的 effect 重定向回 /select）时才启用；
   *     - 主动离开（卸载/点返回）时也会触发 fullscreenchange，用 leavingStudyRef 跳过误判；
   *     - 卸载时移除监听并退出全屏，避免影响其它页面。
   */
  useEffect(() => {
    // 词表非法时，上面的 effect 会重定向到 /select，这里不启用全屏逻辑
    if (!currentBook || selectedSheetIds.length === 0) return;
    // 只有单词拼写模块才强制全屏
    if (mode !== 'spelling') return;
    // iPad/iOS 等不支持可靠全屏的设备：完全跳过强制全屏，让页面正常使用
    if (!canUseForcedFullscreen()) return;

    leavingStudyRef.current = false;
    const rootEl = document.documentElement;

    // 请求进入全屏（部分浏览器要求用户手势触发；点「开始学习」跳转本页通常仍在手势上下文内）
    const enterFullscreen = () => {
      const req = rootEl.requestFullscreen?.bind(rootEl);
      if (req && !document.fullscreenElement) {
        // 某些环境（如未处于用户手势中）会 reject，静默忽略即可，
        // 后续 fullscreenchange 若检测到没进全屏并不会误跳转（初始本就非全屏）
        void req().catch(() => {});
      }
    };

    // 全屏状态变化：若「已退出全屏」且不是主动离开，则强制返回选择词表单元页
    const handleFullscreenChange = () => {
      if (leavingStudyRef.current) return;
      if (!document.fullscreenElement) {
        leavingStudyRef.current = true;
        navigate(backTo);
      }
    };

    document.addEventListener('fullscreenchange', handleFullscreenChange);
    // 延迟一帧再请求，确保页面已挂载、仍在点击手势上下文内
    const t = window.setTimeout(enterFullscreen, 0);

    return () => {
      window.clearTimeout(t);
      // 标记为主动离开，避免卸载时退出全屏又触发一次跳转
      leavingStudyRef.current = true;
      document.removeEventListener('fullscreenchange', handleFullscreenChange);
      if (document.fullscreenElement) {
        void document.exitFullscreen?.().catch(() => {});
      }
    };
  }, [currentBook, selectedSheetIds, navigate, mode, backTo]);

  // =========================
  // 交互回调（useCallback 包装，避免不必要的子组件重渲染）
  // =========================

  /**
   * toggleReveal - 切换单张卡片的释义展开/收起状态
   *   @param uid - 目标单词的 uid
   *   实现：使用函数式更新，保留其它卡片的状态不变，仅翻转目标 uid 的布尔值。
   */
  const toggleReveal = useCallback((uid: string) => {
    setRevealedMap((prev) => ({ ...prev, [uid]: !prev[uid] }));
  }, []);

  /**
   * handleCardClick - 卡片点击（已支持选中文字复制）
   *   规则：
   *     1. 若当前有选中文字（用户正在拖选准备复制）→ 不切换显示/隐藏；
   *     2. 双击选词（250ms 内的第二次点击）→ 取消切换，方便用户双击选中单词后复制；
   *     3. 普通单击单词 / 释义区域 → 正常切换释义显示/隐藏。
   */
  const handleCardClick = useCallback(
    (uid: string) => {
      // 情况 1：页面上已有非空的文字选区 → 认为用户在选中复制，不做切换
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed && sel.toString().trim() !== '') return;

      // 情况 2：短时间内的第二次点击 → 属于双击选词，取消上一次待执行的切换
      if (cardClickTimerRef.current !== null) {
        window.clearTimeout(cardClickTimerRef.current);
        cardClickTimerRef.current = null;
        return;
      }

      // 情况 3：普通单击 → 延迟 250ms 再切换；期间若发生双击则在上一步被取消
      cardClickTimerRef.current = window.setTimeout(() => {
        cardClickTimerRef.current = null;
        toggleReveal(uid);
      }, 250);
    },
    [toggleReveal],
  );

  /**
   * toggleAllReveal - 一键显示/隐藏所有卡片的释义
   *   逻辑：
   *     1. 翻转 allRevealed 开关；
   *     2. 若下一个状态是"全部显示"：
   *          遍历 words 构建一个 { uid: true } 全展开映射表；
   *     3. 若下一个状态是"全部隐藏"：
   *          直接把 revealedMap 清空为 {}。
   *   依赖：words（构建全展开表需要遍历）
   */
  const toggleAllReveal = useCallback(() => {
    setAllRevealed((prev) => {
      const next = !prev;
      if (next) {
        const all: Record<string, boolean> = {};
        words.forEach((w) => (all[w.uid] = true));
        setRevealedMap(all);
      } else {
        setRevealedMap({});
      }
      return next;
    });
  }, [words]);

  /**
   * handlePlay - 播放指定单词的发音
   *   @param word - 单词文本（传给音频工具）
   *   @param uid  - 单词 uid（用于高亮对应发音按钮）
   *   流程：
   *     1. 设置 playingUid = uid，让按钮进入"播放中"视觉状态；
   *     2. 调用 playWordAudio（异步）播放发音；
   *     3. 无论成功或失败（catch 中静默忽略），在 finally 里：
   *        仅当当前 playingUid 仍是该 uid 时才清空为 null，
   *        避免用户快速连点时覆盖了其它卡片的播放状态。
   */
  const handlePlay = useCallback(async (word: string, uid: string) => {
    setPlayingUid(uid);
    try {
      await playWordAudio(word);
    } catch (e) {
      // ignore
    } finally {
      setPlayingUid((p) => (p === uid ? null : p));
    }
  }, []);

  // =========================
  // 【单词拼写模式】专属交互回调
  // =========================

  /**
   * 播放当前拼写单词的发音（带防抖：避免每按一个键就连发）
   */
  const playCurrentSpellingWord = useCallback(async () => {
    const cur = words[spellingIndex];
    if (!cur) return;
    setPlayingUid(cur.uid);
    try {
      await playWordAudio(cur.word);
    } finally {
      setPlayingUid((p) => (p === cur.uid ? null : p));
    }
  }, [words, spellingIndex]);

  /**
   * 提交当前单词（锁定并跳转下一个）
   *   - 锁定当前单词（不可修改）
   *   - 判定当前答案正确/错误
   *   - 自动跳转到下一个单词并开始计时
   */
  const submitCurrentWord = useCallback((index: number) => {
    if (index >= words.length) return;
    if (locked[index]) return;
    
    const cur = words[index];
    const userAns = normalizeSpelling(answers[index] || '');
    const rightAns = normalizeSpelling(cur.word);
    // 中文输入法输入过的单词一律判错，即使拼写内容正确
    const usedChinese = !!chineseInputFlags[index];
    const correct = userAns === rightAns && !usedChinese;
    
    setLocked((prev) => {
      const next = [...prev];
      next[index] = true;
      return next;
    });
    
    setResults((prev) => {
      const next = [...prev];
      next[index] = correct;
      return next;
    });
    
    if (!correct) {
      setWrongRecords((prev) => {
        if (prev.some(r => r.word.uid === cur.uid)) return prev;
        return [...prev, {
          word: cur,
          userAnswer: answers[index] || '',
          isTimeout: false,
          isChinese: usedChinese,
        }];
      });
    }
    
    const nextIndex = index + 1;
    if (nextIndex < words.length) {
      setSpellingIndex(nextIndex);
      setPerWordTimers((prev) => {
        const next = [...prev];
        next[index] = 0;
        next[nextIndex] = PER_WORD_SECONDS;
        return next;
      });
      requestAnimationFrame(() => {
        spellingInputRefs.current[nextIndex]?.focus();
      });
    } else {
      // 最后一个单词确认 → 拼写流程已全部结束，自动进入结果页
      setSpellingIndex(nextIndex);
      setPerWordTimers((prev) => {
        const next = [...prev];
        next[index] = 0;
        return next;
      });
    }
  }, [words, answers, locked, chineseInputFlags]);

  /**
   * 锁定当前单词答案（用于超时场景）
   *   - 锁定后自动跳转到下一个未锁定的单词
   *   - 下一个单词自动开始计时
   */
  const lockSpellingWord = useCallback((index: number, isTimeout: boolean) => {
    if (locked[index]) return;
    
    const cur = words[index];
    const userAns = normalizeSpelling(answers[index] || '');
    const rightAns = normalizeSpelling(cur.word);
    // 中文输入法输入过的单词一律判错，即使拼写内容正确
    const usedChinese = !!chineseInputFlags[index];
    const correct = userAns === rightAns && !isTimeout && !usedChinese;
    
    setLocked((prev) => {
      const next = [...prev];
      next[index] = true;
      return next;
    });
    
    setResults((prev) => {
      const next = [...prev];
      next[index] = correct;
      return next;
    });
    
    // 统计数据由 useEffect 从 results/wrongRecords 派生，这里不再直接 setStats
    // 避免与 useEffect 的计算结果冲突（如增量更新 vs 全量重算的竞态）
    
    if (!correct) {
      setWrongRecords((prev) => {
        if (prev.some(r => r.word.uid === cur.uid)) return prev;
        return [...prev, {
          word: cur,
          userAnswer: answers[index] || '',
          isTimeout,
          isChinese: usedChinese,
        }];
      });
    }
    
    const nextIndex = index + 1;
    if (nextIndex < words.length) {
      setSpellingIndex(nextIndex);
      setPerWordTimers((prev) => {
        const next = [...prev];
        next[index] = 0;
        next[nextIndex] = PER_WORD_SECONDS;
        return next;
      });
      requestAnimationFrame(() => {
        spellingInputRefs.current[nextIndex]?.focus();
      });
    } else {
      // 最后一个单词确认 → 拼写流程已全部结束，自动进入结果页
      setSpellingIndex(nextIndex);
      setPerWordTimers((prev) => {
        const next = [...prev];
        next[index] = 0;
        return next;
      });
    }
  }, [words, answers, locked, chineseInputFlags]);

  /**
   * 单词拼写模式 · 重新开始（乱序）：把本轮所有状态清零
   */
  const resetSpellingAfterShuffle = useCallback(() => {
    setSpellingIndex(0);
    setAnswers(new Array(words.length).fill(''));
    setLocked(new Array(words.length).fill(false));
    setResults(new Array(words.length).fill(null));
    setChineseInputFlags(new Array(words.length).fill(false));
    setPerWordTimers(new Array(words.length).fill(PER_WORD_SECONDS));
    setHintVisible(true);
    setStats({ correct: 0, wrong: 0, timeout: 0 });
    setWrongRecords([]);
    setTotalElapsedMs(0);
    setPlayingUid(null);
    requestAnimationFrame(() => spellingInputRefs.current[0]?.focus());
  }, [words.length, PER_WORD_SECONDS]);

  // 覆盖原 doShuffle：乱序后如果是拼写模式，把索引也重置
  // 重新定义：
  const baseDoShuffle = useCallback(() => {
    setWords((prev) => shuffleArray(prev));
  }, []);
  // 先卸载原 doShuffle（用重定义方式）：
  // 这里把原 doShuffle 的逻辑替换掉（见 JSX 按钮里用 wrappedDoShuffle）
  const wrappedDoShuffle = useCallback(() => {
    baseDoShuffle();
    if (mode === 'spelling') {
      resetSpellingAfterShuffle();
    }
  }, [baseDoShuffle, mode, resetSpellingAfterShuffle]);

  // =========================
  // 【单词拼写模式】计时器副作用
  // =========================

  /**
   * 整体计时器：仅拼写模式下运行，每 100ms 加 100ms（更高精度）
   *   当所有单词完成时（全部锁定）暂停计时
   */
  useEffect(() => {
    if (mode !== 'spelling') return;
    if (words.length === 0) return;
    
    // 结果页显示时彻底停止计时（hard stop，不等 locked 全部 true）
    if (spellingIndex >= words.length) {
      if (totalTimerRef.current !== null) {
        window.clearInterval(totalTimerRef.current);
        totalTimerRef.current = null;
      }
      return;
    }
    
    const checkAndTick = () => {
      const allLocked = locked.length > 0 && locked.every(l => l);
      if (!allLocked) {
        setTotalElapsedMs((t) => t + 100);
      }
    };
    
    totalTimerRef.current = window.setInterval(checkAndTick, 100);
    return () => {
      if (totalTimerRef.current !== null) {
        window.clearInterval(totalTimerRef.current);
        totalTimerRef.current = null;
      }
    };
  }, [mode, words.length, locked, spellingIndex]);

  /**
   * 使用 useRef 保存 lockSpellingWord 的最新引用，避免计时器因依赖变化而中断
   */
  const lockSpellingWordRef = useRef(lockSpellingWord);
  lockSpellingWordRef.current = lockSpellingWord;

  /**
   * 每词 15 秒倒计时：单个单词单独计时，只有当前单词拼写时计时
   *   - 到 0 时：判为超时错误，自动统计并锁定
   *   - 已锁定的单词停止倒计时
   *   - 切换单词时，当前单词开始计时，之前的单词停止计时（保留剩余时间）
   *   - 使用 useRef 确保计时器不会因输入操作而中断暂停
   */
  useEffect(() => {
    if (mode !== 'spelling') return;
    if (spellingIndex >= words.length) return;
    if (locked[spellingIndex]) return;
    
    const timerId = window.setInterval(() => {
      setPerWordTimers((prev) => {
        const next = [...prev];
        if (next[spellingIndex] <= 1) {
          next[spellingIndex] = 0;
          setTimeout(() => {
            lockSpellingWordRef.current(spellingIndex, true);
          }, 200);
        } else {
          next[spellingIndex] -= 1;
        }
        return next;
      });
    }, 1000);
    
    return () => {
      window.clearInterval(timerId);
    };
  }, [mode, spellingIndex, words.length, locked]);

  /**
   * 单词拼写模式：进入一个新单词时，立刻自动播放一次发音
   *   - 依赖项 spellingIndex 变化即触发（换到新单词自动播）
   */
  useEffect(() => {
    if (mode !== 'spelling') return;
    if (spellingSubMode !== 'audio-spelling') return;
    if (spellingIndex >= words.length) return;
    // 延迟 120ms，等输入框挂好再播放
    const t = window.setTimeout(() => {
      void playCurrentSpellingWord();
    }, 120);
    return () => window.clearTimeout(t);
  }, [mode, spellingSubMode, spellingIndex, words.length, playCurrentSpellingWord]);

  /**
   * 进入拼写模式/切题后，自动 focus 输入框（键盘直接打）
   */
  useEffect(() => {
    if (mode !== 'spelling') return;
    requestAnimationFrame(() => spellingInputRefs.current[spellingIndex]?.focus());
  }, [mode, spellingIndex]);

  /**
   * 实时计算统计数据：监听 results 数组变化，所有被判定正确/错误的单词都计入统计
   */
  useEffect(() => {
    if (mode !== 'spelling') return;
    const correct = results.filter(r => r === true).length;
    const wrong = results.filter(r => r === false).length;
    const timeoutCount = wrongRecords.filter(r => r.isTimeout).length;
    setStats({ correct, wrong, timeout: timeoutCount });
  }, [results, wrongRecords, mode]);

  /**
   * 拼写模式：全局快捷键（window 级别）
   *   - Enter 回车键 → 当前单词未锁定 → 锁定当前单词（不跳转）
   *   - Tab 键 → 当前单词已锁定 → 跳到下一个单词
   */
  useEffect(() => {
    if (mode !== 'spelling') return;
    if (spellingIndex >= words.length) return;
    const handler = (e: KeyboardEvent) => {
      const active = document.activeElement;
      if (active && active.tagName === 'INPUT') {
        const inputIndex = spellingInputRefs.current.indexOf(active as HTMLInputElement);
        if (inputIndex !== -1) {
          if (e.key === 'Enter') {
            e.preventDefault();
            if (!locked[inputIndex] && (answers[inputIndex] || '').trim()) {
              submitCurrentWord(inputIndex);
            }
          }
          if (e.key === 'Tab') {
            e.preventDefault();
            const nextIndex = Math.min(inputIndex + 1, words.length - 1);
            if (locked[inputIndex]) {
              setSpellingIndex(nextIndex);
              requestAnimationFrame(() => {
                spellingInputRefs.current[nextIndex]?.focus();
              });
            }
          }
          return;
        }
      }
      if (active && active.tagName === 'BUTTON') return;

      if (e.key === 'Enter') {
        if (!locked[spellingIndex] && (answers[spellingIndex] || '').trim()) {
          submitCurrentWord(spellingIndex);
        }
        return;
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [mode, spellingIndex, words.length, locked, answers, submitCurrentWord]);

  // 统一总毫秒数格式化：mm:ss.S（分:秒.1位小数）
  const formatTotalTime = (ms: number) => {
    const totalSec = Math.floor(ms / 1000);
    const mm = String(Math.floor(totalSec / 60)).padStart(2, '0');
    const ss = String(totalSec % 60).padStart(2, '0');
    const tenths = Math.floor((ms % 1000) / 100);
    return `${mm}:${ss}.${tenths}`;
  };

  // 返回选择页（主动离开：先置离开标记，避免退出全屏被误判为「返回首页」）
  const goBack = () => {
    leavingStudyRef.current = true;
    if (document.fullscreenElement) {
      void document.exitFullscreen?.().catch(() => {});
    }
    navigate(backTo);
  };

  /**
   * handleExportStarredExcel - 将当前所有标星单词导出为 Excel 文件
   *   - 表头与导入词表一致：第 1 列「单词」、第 2 列「释义」
   *   - 仅导出已标星的单词，文件名带时间戳避免覆盖
   */
  const handleExportStarredExcel = () => {
    if (starredWordItems.length === 0) return;
    // 二维数组：首行表头 + 每行 [单词, 释义]
    const aoa: (string | number)[][] = [
      ['单词', '释义'],
      ...starredWordItems.map((w) => [w.word, w.meaning]),
    ];
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    // 调整列宽，让单词和释义显示更完整
    ws['!cols'] = [{ wch: 24 }, { wch: 60 }];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, '标星单词');
    const ts = new Date();
    const stamp = `${ts.getFullYear()}${String(ts.getMonth() + 1).padStart(2, '0')}${String(ts.getDate()).padStart(2, '0')}`;
    XLSX.writeFile(wb, `标星单词_${stamp}.xlsx`);
  };

  /**
   * buildFullCopyText - 构建「一键复制全部」的纯文本
   *   格式：
   *     第 1 行：单元名称（多个用顿号连接，一行显示）
   *     第 2 行：统计数据 `共 N 词 · 错 X · 对 Y · 准确率 Z%`
   *     （空一行）
   *     错词列表：多单元时分单元分组，每行 `序号\t单词\t释义`（序号整体连续 1→N）
   */
  const buildFullCopyText = useCallback(() => {
    const lines: string[] = [];
    // 头部第一行：单元名称（多个也一行）
    lines.push(selectedSheetNames.join('、'));
    // 头部第二行：统计数据
    lines.push(`共 ${words.length} 词 · 错 ${starredWordItems.length} · 对 ${words.length - starredWordItems.length} · 准确率 ${starredAccuracy}%`);
    lines.push(''); // 空一行分隔头部和错词列表

    for (const group of starredWordGroups) {
      // 多单元时每个分组前加单元名称；单个单元时头部已经有了，不再重复
      if (starredWordGroups.length > 1) lines.push(group.name);
      for (const w of group.words) {
        lines.push(`${w.globalIndex}\t${w.word}\t${w.meaning}`);
      }
      if (starredWordGroups.indexOf(group) < starredWordGroups.length - 1) lines.push('');
    }
    return lines.join('\n');
  }, [selectedSheetNames, words.length, starredWordItems.length, starredAccuracy, starredWordGroups]);

  /** 一键复制成功的临时反馈状态（1.5s 后自动消失） */
  const [copyToast, setCopyToast] = useState(false);

  /**
   * handleCopyAllStarred - 弹窗底部「一键复制」按钮点击
   *   优先用 navigator.clipboard.writeText（异步），失败降级到 execCommand('copy')（同步）
   *   成功后显示 1.5s 反馈
   */
  const handleCopyAllStarred = useCallback(async () => {
    if (starredWordItems.length === 0) return;
    const text = buildFullCopyText();
    const doCopy = () => {
      // 降级方案：创建临时 textarea → select → execCommand('copy')
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      document.body.appendChild(ta);
      ta.select();
      try {
        const ok = document.execCommand('copy');
        document.body.removeChild(ta);
        return ok;
      } catch {
        document.body.removeChild(ta);
        return false;
      }
    };
    let ok = false;
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        ok = true;
      }
    } catch { /* 继续降级 */ }
    if (!ok) ok = doCopy();
    if (ok) {
      setCopyToast(true);
      window.setTimeout(() => setCopyToast(false), 1500);
    }
  }, [starredWordItems.length, buildFullCopyText]);

  /**
   * handleCopyStarredFiltered - 导出弹窗内强制 copy 格式化
   *   - 只拦截弹窗范围内的 copy 事件
   *   - 从当前用户选中的 DOM 范围里提取被覆盖的错词 <li> 行
   *   - 每行严格输出 `序号\t单词\t释义`，粘贴到 Excel 自动分三列、同行显示
   *   - 没选中任何错词行时放行默认行为（不破坏用户选单元名等场景）
   */
  const handleCopyStarredFiltered = useCallback((e: ClipboardEvent) => {
    const modal = exportModalRef.current;
    if (!modal) return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return;

    // 选中范围必须和弹窗有交集
    let intersects = false;
    for (let i = 0; i < sel.rangeCount; i++) {
      const range = sel.getRangeAt(i);
      if (modal.contains(range.commonAncestorContainer)) { intersects = true; break; }
    }
    if (!intersects) return;

    // 收集弹窗内所有错词 <li>，判断每一行是否被选中覆盖
    const allLis = modal.querySelectorAll<HTMLLIElement>('li[data-word-row]');
    const picked: HTMLLIElement[] = [];
    allLis.forEach((li) => {
      for (let i = 0; i < sel.rangeCount; i++) {
        const range = sel.getRangeAt(i);
        if (range.intersectsNode(li)) { picked.push(li); break; }
      }
    });

    if (picked.length === 0) return; // 没选错词行，放行默认行为

    // 从每个 li 里读取三个 span：序号 / 单词 / 释义
    const lines: string[] = picked.map((li) => {
      const spans = li.querySelectorAll('span');
      const idx = (spans[0]?.textContent ?? '').trim();
      const word = (spans[1]?.textContent ?? '').trim();
      const meaning = (spans[2]?.textContent ?? '').trim();
      return `${idx}\t${word}\t${meaning}`;
    });

    e.clipboardData?.setData('text/plain', lines.join('\n'));
    e.preventDefault();
  }, []);

  // 弹窗打开期间，只在弹窗范围内启用 copy 格式化
  useEffect(() => {
    if (!exportModalOpen) return;
    document.addEventListener('copy', handleCopyStarredFiltered);
    return () => document.removeEventListener('copy', handleCopyStarredFiltered);
  }, [exportModalOpen, handleCopyStarredFiltered]);

  // =========================
  // 【计时背诵模式】交互回调
  // =========================

  /**
   * startRecite - 用户在时间选择浮层中选定秒数后启动计时背诵
   *   @param seconds - 每个单词的倒计时秒数（5 / 7 / 10 / 15）
   *   行为：关闭浮层 → 打开背诵弹窗 → 从第 0 个单词开始，倒计时设为选定秒数
   */
  const startRecite = (seconds: number) => {
    // 生成背诵队列快照：
    //   - 「只看标星」开启时 → 仅当前已标星的单词
    //   - 否则 → 全部单词
    const list = showStarredOnly
      ? words.filter((w) => starredWords.includes(w.word))
      : words;
    setReciteList(list);
    setReciteSeconds(seconds);
    setReciteIndex(0);
    setReciteRemaining(seconds);
    setRecitePickerOpen(false);
    setReciteActive(true);
  };

  /**
   * reciteRemember - 点击「记住」：取消当前单词的标星（若有），跳转下一个
   *   - 已标星的单词 → 移除标星（背诵标星单词时表示"已掌握"，标星数量实时 -1）
   *   - 未标星的单词 → 保持原样
   *   - 倒计时重置为 reciteSeconds，切到下一个单词
   *   - 若已是最后一个单词 → 关闭弹窗
   */
  const reciteRemember = () => {
    const cur = reciteList[reciteIndex];
    // 记住 = 取消标星：如果当前单词已标星则移除，标星数量实时更新
    if (cur && starredWords.includes(cur.word)) {
      toggleStarredWord(cur.word);
    }
    const next = reciteIndex + 1;
    if (next >= reciteList.length) {
      // 全部背完：进入烟花庆祝状态，2 秒后自动关闭弹窗
      finishRecite();
    } else {
      // 同时重置倒计时和释义显示状态：避免上一个单词展开中切下一词时闪一下
      setReciteRemaining(reciteSeconds);
      setReciteRevealed(false);
      setReciteIndex(next);
    }
  };

  /**
   * reciteMark - 点击「标星」：标记当前单词并跳转下一个
   *   - 如果当前单词尚未标星 → 加入标星列表（toggleStarredWord）
   *   - 已标星的单词不会被取消（避免重复切换）
   *   - 倒计时重置，切到下一个单词；若是最后一个 → 关闭弹窗
   */
  const reciteMark = () => {
    const cur = reciteList[reciteIndex];
    if (cur && !starredWords.includes(cur.word)) {
      toggleStarredWord(cur.word);
    }
    const next = reciteIndex + 1;
    if (next >= reciteList.length) {
      // 全部背完：进入烟花庆祝状态，2 秒后自动关闭弹窗
      finishRecite();
    } else {
      // 同时重置释义显示状态
      setReciteRemaining(reciteSeconds);
      setReciteRevealed(false);
      setReciteIndex(next);
    }
  };

  /**
   * recitePrev - 点击「上一词」：回到上一个单词，倒计时重置
   *   - 已是第一个单词时无效
   *   - 标星状态不受影响（之前标记过的单词仍保持标星）
   */
  const recitePrev = () => {
    if (reciteIndex <= 0) return;
    setReciteRemaining(reciteSeconds);
    setReciteRevealed(false);
    setReciteIndex(reciteIndex - 1);
  };

  /**
   * reciteNext - 点击「下一词」：跳到下一个单词，不标记
   *   与「记住」功能一致：跳转下一词、不做标记
   */
  const reciteNext = () => {
    const next = reciteIndex + 1;
    if (next >= reciteList.length) {
      // 全部背完：进入烟花庆祝状态，2 秒后自动关闭弹窗
      finishRecite();
    } else {
      // 同时重置释义显示状态
      setReciteRemaining(reciteSeconds);
      setReciteRevealed(false);
      setReciteIndex(next);
    }
  };

  /**
   * reciteClose - 退出计时背诵（手动关闭弹窗）
   *   标星结果已实时写入全局 store，关闭后单词展示页自动反映标星状态
   */
  const reciteClose = () => {
    setReciteActive(false);
  };

  /**
   * finishRecite - 全部单词背完后调用：关闭背诵蒙层，直接切换到「只看标星」视图
   *   直接进入错词复盘，不再弹出结果统计弹窗
   */
  const finishRecite = () => {
    setReciteActive(false);
    // 有标星（没记住）的单词时自动打开「只看标星」，直接展示这些错词
    if (useAppStore.getState().starredWords.length > 0) setShowStarredOnly(true);
  };

  /**
   * 超时处理 ref：保存最新的超时动作（标记当前单词 + 跳转下一个）
   *   使用 ref 是为了让 setInterval 回调始终调用最新闭包，避免因依赖变化导致计时器中断
   *   （与拼写模式 lockSpellingWordRef 同一模式）
   */
  const reciteTimeoutRef = useRef<() => void>(() => {});
  reciteTimeoutRef.current = () => {
    const cur = reciteList[reciteIndex];
    // 超时 = 标星：如果尚未标星则加入标星列表
    if (cur && !starredWords.includes(cur.word)) {
      toggleStarredWord(cur.word);
    }
    const next = reciteIndex + 1;
    if (next >= reciteList.length) {
      // 全部背完：进入烟花庆祝状态，2 秒后自动关闭弹窗
      finishRecite();
    } else {
      setReciteRemaining(reciteSeconds);
      setReciteRevealed(false);
      setReciteIndex(next);
    }
  };

  /**
   * 计时背诵 · 每词独立倒计时
   *   - 仅在背诵弹窗激活时运行
   *   - 每秒递减 1，到 0 时自动标记当前单词并跳转下一个
   *   - 依赖 reciteIndex 变化时重新启动计时（切到新单词 → 新的 15 秒倒计时）
   *   - 超时动作通过 ref 调用，避免将 action 函数放入依赖导致计时器重启
   */
  useEffect(() => {
    if (!reciteActive) return;
    if (reciteIndex >= reciteList.length) {
      setReciteActive(false);
      return;
    }
    // 无限制模式（reciteSeconds=0）不启动倒计时，手动操作为主
    if (reciteSeconds <= 0) return;

    const timerId = window.setInterval(() => {
      setReciteRemaining((prev) => {
        if (prev <= 1) {
          // 倒计时归零：延迟调用超时动作，避免在 setState 回调中直接调用其它 setState
          window.setTimeout(() => reciteTimeoutRef.current(), 0);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);

    return () => window.clearInterval(timerId);
  }, [reciteActive, reciteIndex, reciteList.length]);

  /**
   * 听音辨义模式下的计时背诵：进入一个新单词时自动播放发音
   *   - 依赖 reciteIndex 变化即触发（换到新单词自动播放）
   */
  useEffect(() => {
    if (!reciteActive) return;
    if (mode !== 'audio-meaning') return;
    if (reciteIndex >= reciteList.length) return;
    const cur = reciteList[reciteIndex];
    if (!cur) return;
    const t = window.setTimeout(() => {
      void playWordAudio(cur.word);
    }, 120);
    return () => window.clearTimeout(t);
  }, [reciteActive, reciteIndex, mode, reciteList]);

  /**
   * 切换到新单词时自动重置「展开」状态
   *   - reciteIndex 变化（记住/标星/上一词/下一词/超时跳转）时触发
   *   - reciteActive 变化（启动/关闭）时触发
   */
  useEffect(() => {
    setReciteRevealed(false);
  }, [reciteIndex, reciteActive]);

  /**
   * 计时背诵 · 键盘快捷键（仅在背诵弹窗激活时生效）
   *   - ← 左方向键：上一词
   *   - → 右方向键：下一词
   *   - ↑ 上方向键：查看释义 / 单词（展开当前单词的答案）
   *   - ↓ 下方向键：标星（标记并跳下一词）
   *   - 空格键：记住（取消标星（若有）并跳下一词）
   *   - Shift 键：播放当前单词发音（长按不重复播放）
   *   动作通过 ref 调用最新闭包，监听器只在 reciteActive 切换时重新绑定
   */
  const reciteActionsRef = useRef({
    next: reciteNext,
    prev: recitePrev,
    remember: reciteRemember,
    mark: reciteMark,
    speak: () => {},
  });
  reciteActionsRef.current = {
    next: reciteNext,
    prev: recitePrev,
    remember: reciteRemember,
    mark: reciteMark,
    // 播放当前背诵单词的发音（闭包始终引用最新的 reciteIndex / reciteList）
    speak: () => {
      const cur = reciteList[reciteIndex];
      if (cur) void playWordAudio(cur.word);
    },
  };
  useEffect(() => {
    if (!reciteActive) return;
    // 触发某个按钮的按压反馈：设置状态后 150ms 自动清除
    const flashPressed = (key: 'remember' | 'mark') => {
      setReciteKeyPressed(key);
      window.setTimeout(() => setReciteKeyPressed(null), 150);
    };
    const handler = (e: KeyboardEvent) => {
      switch (e.key) {
        case 'ArrowRight':
          e.preventDefault();
          reciteActionsRef.current.next();
          break;
        case 'ArrowLeft':
          e.preventDefault();
          reciteActionsRef.current.prev();
          break;
        case 'ArrowUp':
        case ' ':
        case 'Spacebar':
          e.preventDefault();
          // 上方向键 / 空格键：切换当前单词答案的展开 / 收起（释义/单词）
          setReciteRevealed((v) => !v);
          break;
        case 'ArrowDown':
        case 'm':
        case 'M':
          e.preventDefault();
          flashPressed('mark');
          reciteActionsRef.current.mark();
          break;
        case 'n':
        case 'N':
          e.preventDefault();
          // N 键：记住（取消标星（若有）并跳下一词）
          flashPressed('remember');
          reciteActionsRef.current.remember();
          break;
        case 'Shift':
          // Shift 键：播放当前单词发音；e.repeat 过滤长按重复触发
          if (e.repeat) break;
          e.preventDefault();
          reciteActionsRef.current.speak();
          break;
        case 'b':
        case 'B':
          // B 键：播放当前单词发音（与 Shift 等价，方便单键触发）
          if (e.repeat) break;
          e.preventDefault();
          reciteActionsRef.current.speak();
          break;
        default:
          break;
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [reciteActive]);

  // 单词为空时的加载占位（通常发生在初始化尚未完成时）
  if (words.length === 0) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#FAF8F2]">
        <div className="text-center">
          <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-2xl bg-white shadow-md">
            <BookOpen className="h-8 w-8 animate-pulse text-white" />
          </div>
          <p className="text-slate-500">正在加载词表...</p>
        </div>
      </div>
    );
  }

  // 根据当前模式计算顶部显示的文案和图标（新增释义识别子模式 + 单词拼写模式）
  const titleModeLabel: string =
    mode === 'word-meaning'
      ? lookSubMode === 'meaning-word'
        ? '释义识别'
        : '识别背诵'
      : mode === 'spelling'
        ? spellingSubMode === 'meaning-spelling'
          ? '单词拼写 · 释义拼写'
          : '单词拼写 · 单词拼写'
        : '听音辨义';
  const TitleIcon =
    mode === 'word-meaning'
      ? lookSubMode === 'meaning-word'
        ? MessageSquareText
        : Eye
      : mode === 'spelling'
        ? PencilLine
        : Headphones;

  return (
    <div className="relative min-h-screen bg-[#FAF8F2] pb-12">
      

      {/* 顶部 Sticky 工具栏（滚动固定）：左侧返回，中间模式信息，右侧工具按钮 */}
      <div className="sticky top-0 z-20 border-b border-slate-200/70 bg-white/80 backdrop-blur-lg">
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-3 px-6 py-4">
          {/* 左：返回选择页按钮 */}
          <button
            onClick={goBack}
            className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 px-4 py-2 text-sm font-medium text-slate-600 transition hover:bg-slate-200 hover:text-[#234C3F]"
          >
            <ArrowLeft className="h-4 w-4" />
            返回选择
          </button>
          {/* 中：模式图标 + 模式名称 + 词书信息（大屏显示完整，小屏仅显示徽标） */}
          <div className="flex min-w-0 items-center gap-2">
            {/* 彩色渐变图标 */}
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#234C3F] shadow-md">
              <TitleIcon className="h-4.5 w-4.5 text-white" />
            </div>
            {/* sm 及以上：显示模式名 + 词书名 + 单词总数（若开启筛选则显示 筛选/总数） */}
            <div className="min-w-0 hidden sm:block">
              <p className="truncate text-sm font-semibold text-slate-800">{titleModeLabel}</p>
              <p className="truncate text-xs text-slate-500">
                {/* 词表名只显示前 4 个字，后面用省略号替代 */}
                {currentBook?.fileName ? `${currentBook.fileName.slice(0, 4)}…` : ''} · {words.length} 词
                {/* 非拼写模式：始终实时显示已标星数量，方便学习过程中掌握收藏情况 */}
                {mode !== 'spelling' && (
                  <>
                    {' · '}
                    已标星{' '}
                    <span className="font-bold text-amber-600">{starredWords.length}</span>
                  </>
                )}
              </p>
            </div>
            {/* sm 以下：显示精简的模式徽标 */}
            <span className="inline-flex items-center gap-1 rounded-full bg-[#E8ECE3] px-3 py-1 text-xs font-semibold text-[#234C3F] sm:hidden">
              <Sparkles className="h-3 w-3" />
              {titleModeLabel}
            </span>
          </div>
          {/* 右：操作按钮
              - 识别背诵/听音辨义：一键显隐释义 + 只显示标星
              - 拼写模式：切换"首字母提示/提示显示"
           */}
          <div className="flex items-center gap-2">
            {mode === 'spelling' ? (
              <button
                onClick={() => setHintVisible((v) => !v)}
                title={hintVisible ? '隐藏首字母提示' : '显示首字母提示'}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-full px-3.5 py-2 text-xs font-medium shadow-sm transition-all',
                  hintVisible
                    ? 'bg-[#234C3F] text-white hover:brightness-105'
                    : 'bg-white text-slate-700 ring-1 ring-slate-200 hover:bg-slate-50 hover:text-[#234C3F]'
                )}
              >
                {hintVisible ? (
                  <>
                    <EyeOff className="h-4 w-4" />
                    <span className="hidden sm:inline">隐藏提示</span>
                  </>
                ) : (
                  <>
                    <Eye className="h-4 w-4" />
                    <span className="hidden sm:inline">显示提示</span>
                  </>
                )}
              </button>
            ) : (
              <>
                {/* 按钮 1：一键显隐（仅非拼写模式）—— 释义识别：显隐单词；其它：显隐释义 */}
                <button
                  onClick={toggleAllReveal}
                  title={
                    allRevealed
                      ? mode === 'word-meaning' && lookSubMode === 'meaning-word'
                        ? '一键隐藏所有单词'
                        : '一键隐藏所有释义'
                      : mode === 'word-meaning' && lookSubMode === 'meaning-word'
                        ? '一键显示所有单词'
                        : '一键显示所有释义'
                  }
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-full px-3.5 py-2 text-xs font-medium shadow-sm transition-all',
                    allRevealed
                      ? 'bg-[#234C3F] text-white hover:brightness-105'
                      : 'bg-white text-slate-700 ring-1 ring-slate-200 hover:bg-slate-50 hover:text-[#234C3F]'
                  )}
                >
                  {allRevealed ? (
                    <>
                      <EyeOff className="h-4 w-4" />
                      <span className="hidden sm:inline">
                        {mode === 'word-meaning' && lookSubMode === 'meaning-word'
                          ? '隐藏单词'
                          : '隐藏释义'}
                      </span>
                    </>
                  ) : (
                    <>
                      <Eye className="h-4 w-4" />
                      <span className="hidden sm:inline">
                        {mode === 'word-meaning' && lookSubMode === 'meaning-word'
                          ? '显示单词'
                          : '显示释义'}
                      </span>
                    </>
                  )}
                </button>
                {/* 按钮 2：只显示标星单词（仅非拼写模式） */}
                <button
                  onClick={() => setShowStarredOnly((v) => !v)}
                  title={
                    showStarredOnly
                      ? '显示全部单词（当前只看标星）'
                      : '只显示已打星标的单词'
                  }
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-full px-3.5 py-2 text-xs font-medium shadow-sm transition-all',
                    showStarredOnly
                      ? 'bg-[#234C3F] text-white hover:brightness-105 shadow-[#C7D5C0]'
                      : 'bg-white text-slate-700 ring-1 ring-slate-200 hover:bg-slate-50 hover:text-amber-600'
                  )}
                >
                  <Star
                    className={cn('h-4 w-4', showStarredOnly ? 'fill-current' : '')}
                  />
                  <span className="hidden sm:inline">只看标星</span>
                  {/* 标星单词个数：始终实时显示，方便在学习过程中掌握收藏数量 */}
                  <span
                    className={cn(
                      'ml-0.5 inline-flex min-w-[1.25rem] items-center justify-center rounded-full px-1.5 text-[10px] font-bold',
                      showStarredOnly
                        ? 'bg-white/30 text-white'
                        : 'bg-amber-100 text-amber-700'
                    )}
                  >
                    {starredWords.length}
                  </span>
                </button>
                {/* 按钮 3：导出标星单词（仅非拼写模式）—— 弹窗展示并支持下载 Excel */}
                <button
                  onClick={() => setExportModalOpen(true)}
                  disabled={starredWordItems.length === 0}
                  title="导出已标星的单词（Excel 格式）"
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-full px-3.5 py-2 text-xs font-medium shadow-sm transition-all',
                    starredWordItems.length === 0
                      ? 'cursor-not-allowed bg-slate-100 text-slate-300 ring-1 ring-slate-200'
                      : 'bg-white text-slate-700 ring-1 ring-slate-200 hover:bg-slate-50 hover:text-emerald-600'
                  )}
                >
                  <Download className="h-4 w-4" />
                  <span className="hidden sm:inline">导出标星</span>
                </button>
                {/* 按钮 4：计时背诵（仅非拼写模式）—— 选择每词秒数后弹窗背诵 */}
                {/* 「只看标星」开启且无标星单词时禁用（背诵队列为空） */}
                <button
                  onClick={() => setRecitePickerOpen(true)}
                  disabled={showStarredOnly && starredWords.length === 0}
                  title={
                    showStarredOnly && starredWords.length === 0
                      ? '当前「只看标星」且没有标星单词，无法开始计时背诵'
                      : '计时背诵：每词独立倒计时，超时或标记的单词自动加入标星'
                  }
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-full px-3.5 py-2 text-xs font-medium shadow-sm transition-all',
                    showStarredOnly && starredWords.length === 0
                      ? 'cursor-not-allowed bg-slate-100 text-slate-300 ring-1 ring-slate-200'
                      : 'bg-[#234C3F] text-white hover:brightness-105'
                  )}
                >
                  <Timer className="h-4 w-4" />
                  <span className="hidden sm:inline">计时背诵</span>
                </button>
              </>
            )}
            {/* 乱序按钮：点击后重新随机排列单词 */}
            <button
              onClick={wrappedDoShuffle}
              title="乱序排列"
              className="inline-flex items-center gap-1.5 rounded-full bg-white px-3.5 py-2 text-xs font-medium text-slate-700 shadow-sm ring-1 ring-slate-200 transition hover:bg-slate-50 hover:text-[#234C3F]"
            >
              <Shuffle className="h-4 w-4" />
              <span className="hidden sm:inline">乱序</span>
            </button>
            {/* 笔记按钮：打开可拖动可调整大小的学习笔记弹窗（仅非拼写模式） */}
            {mode !== 'spelling' && (
              <button
                onClick={() => setNoteOpen(v => !v)}
                title="学习笔记（可拖动、可调整大小，自动保存）"
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-full px-3.5 py-2 text-xs font-medium shadow-sm transition-all',
                  noteOpen
                    ? 'bg-amber-100 text-amber-700 ring-1 ring-amber-300 hover:bg-amber-50'
                    : 'bg-white text-slate-700 ring-1 ring-slate-200 hover:bg-slate-50 hover:text-amber-600'
                )}
              >
                <StickyNote className="h-4 w-4" />
                <span className="hidden sm:inline">笔记</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {/* 主内容区：根据 mode 切换 识别背诵 / 单词拼写 / 听音辨义 */}
      <div className="mx-auto max-w-5xl px-6 py-8">
        {mode === 'word-meaning' ? (
          // 模式 A：识别背诵 - 卡片头（序号徽标+词表名+标星）+ 卡片体（单词+发音按钮 + 释义展开区）
          displayWords.length === 0 ? (
            // 「只看标星」模式下没有任何标星单词时 → 友好空状态引导
            <div className="mx-auto max-w-md py-16 text-center">
              <div className="mx-auto mb-5 flex h-20 w-20 items-center justify-center rounded-3xl bg-[#234C3F] shadow-md">
                <Star className="h-10 w-10 text-amber-400" />
              </div>
              <h3 className="text-lg font-extrabold text-slate-800">还没有任何标星的单词</h3>
              <p className="mt-2 text-sm text-slate-500">
                点击卡片右上角的 ⭐ 星标按钮，把需要重点复习的单词收藏起来吧～
              </p>
              <button
                onClick={() => setShowStarredOnly(false)}
                className="mt-6 inline-flex items-center gap-2 rounded-full bg-[#234C3F] px-5 py-2.5 text-sm font-semibold text-white shadow-lg shadow-[#C7D5C0] transition hover:shadow-xl"
              >
                <BookOpen className="h-4 w-4" />
                返回查看全部单词
              </button>
            </div>
          ) : (
            <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
              {displayWords.map((w, idx) => {
              const revealed = !!revealedMap[w.uid];
              const starred = starredWords.includes(w.word);
              return (
                <div
                  key={w.uid}
                  className={cn(
                    'group overflow-hidden rounded-2xl border bg-white shadow-sm transition-all duration-200 hover:-translate-y-0.5 hover:shadow-lg',
                    revealed ? 'border-[#C7D5C0]' : 'border-slate-200/80',
                    starred ? 'ring-2 ring-amber-300/70' : ''
                  )}
                >
                  {/* 卡片头：渐变底条带，左侧序号徽标，中间单词表名，右侧标星按钮 */}
                  <div className="flex items-center justify-between border-b border-[#C7D5C0] bg-[#E8ECE3] px-4 py-2.5">
                    <span className="inline-flex items-center gap-1.5 rounded-md bg-white/80 px-2 py-0.5 text-[11px] font-medium text-[#234C3F]">
                      <BookOpen className="h-3 w-3" />
                      {String(idx + 1).padStart(3, '0')}
                    </span>
                    <span className="truncate text-[11px] text-slate-500 flex-1 mx-2 text-center">
                      {w.sheetName}
                    </span>
                    {/* 助记按钮：鼠标悬停即在该词旁边弹出助记卡片（点击/触摸同样可用） */}
                    {lookSubMode === 'word-meaning' && (
                      <button
                        onMouseEnter={(e) => openMnemonic(w, e.currentTarget)}
                        onMouseLeave={scheduleCloseMnemonic}
                        onFocus={(e) => openMnemonic(w, e.currentTarget)}
                        onBlur={scheduleCloseMnemonic}
                        onClick={(e) => {
                          e.stopPropagation();
                          openMnemonic(w, e.currentTarget);
                        }}
                        title="查看助记方法"
                        className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-violet-400 transition-all hover:bg-violet-50 hover:text-violet-600 hover:scale-110"
                      >
                        <Lightbulb className="h-3.5 w-3.5" />
                      </button>
                    )}
                    {/* 标星按钮：点击切换星标，stopPropagation 避免触发卡片展开 */}
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleStarredWord(w.word);
                      }}
                      title={starred ? '取消星标' : '标记星标，重点复习'}
                      className={cn(
                        'flex h-6 w-6 shrink-0 items-center justify-center rounded-md transition-all',
                        starred
                          ? 'text-amber-500 hover:bg-amber-100 hover:scale-110'
                          : 'text-slate-300 hover:text-amber-400 hover:bg-amber-50 hover:scale-110'
                      )}
                    >
                      <Star className={cn('h-3.5 w-3.5', starred ? 'fill-current' : '')} />
                    </button>
                  </div>
                  {/* 卡片主体 */}
                  <div className="p-5">
                    {/* 整块可点击区域：点击切换 revealed（展开/收起）
                      这里不用 select-none，允许用户选中并复制单词/释义；
                      拖选文字或双击选词时不会触发显示/隐藏（见 handleCardClick） */}
                  <div
                    onClick={() => handleCardClick(w.uid)}
                    className="cursor-pointer"
                  >
                      {lookSubMode === 'word-meaning' ? (
                        <>
                          {/* ===== 识别背诵（原逻辑）：上方单词+发音，下方释义展开区 ===== */}
                          <div className="flex items-start justify-between gap-2">
                            <p className="flex-1 break-words text-2xl font-bold tracking-tight text-slate-900 transition group-hover:text-[#234C3F]">
                              {w.word}
                            </p>
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                handlePlay(w.word, w.uid);
                              }}
                              className={cn(
                                'flex h-10 w-10 shrink-0 items-center justify-center rounded-xl transition-all',
                                playingUid === w.uid
                                  ? 'bg-[#234C3F] text-white shadow-md shadow-[#C7D5C0] animate-pulse'
                                  : 'bg-[#E8ECE3] text-[#234C3F] hover:bg-[#E0E8DF] hover:scale-105'
                              )}
                              title="播放发音"
                            >
                              <Volume2 className="h-5 w-5" />
                            </button>
                          </div>
                          <div className="mt-4">
                            {/*
                              隐藏态固定两行高度（84px），提示文字居中；
                              展开态 min-h-[84px] 保持同一最小高度，
                                - 一行释义垂直居中；
                                - 正好两行时刚好用满；
                                - 超过两行自动撑高，下方元素正常下移。
                              84px 由来：p-4(32px 垂直 padding) + text-base×leading-relaxed×2(52px)。
                            */}
                            <div
                              className={cn(
                                'rounded-xl border p-4',
                                'transition-[background,border-color,box-shadow,opacity] duration-300',
                                revealed
                                  ? // flex items-center 让释义在固定两行空间里垂直居中；
                                    // 超过两行时容器随内容撑高，flex 依然生效但高度刚好等于内容，视觉无影响
                                    'flex items-center border border-[#5A6B60] bg-white opacity-100 shadow-sm min-h-[84px]'
                                  : 'border-dashed border-slate-300 bg-slate-100/70 opacity-90 h-[84px]'
                              )}
                            >
                              {revealed ? (
                                // text-center 让释义左右也居中，配合父容器 flex items-center 实现完全居中
                                <p className="w-full text-center text-base font-medium leading-relaxed text-slate-900">
                                  {w.meaning}
                                </p>
                              ) : (
                                <div className="flex h-full items-center justify-center gap-1.5 text-xs font-medium text-slate-500">
                                  <Eye className="h-3.5 w-3.5" />
                                  点击单词或此处查看释义
                                </div>
                              )}
                            </div>
                          </div>
                        </>
                      ) : (
                        <>
                          {/* ===== 释义识别（新逻辑）：上方显示中文释义，下方展开英文单词+发音 ===== */}
                          <div className="min-h-[3.5rem] flex items-center">
                            <p className="flex-1 break-words text-xl font-bold tracking-tight leading-snug text-slate-900 transition group-hover:text-[#234C3F]">
                              {w.meaning}
                            </p>
                          </div>
                          <div className="mt-4">
                            {/* 隐藏态同样固定高度，展开态用 min-h 保证不抖动 */}
                            <div
                              className={cn(
                                'rounded-xl border p-4',
                                'transition-[background,border-color,box-shadow,opacity] duration-300',
                                revealed
                                  ? 'border border-[#5A6B60] bg-white opacity-100 shadow-sm min-h-[84px]'
                                  : 'border-dashed border-slate-300 bg-slate-100/70 opacity-90 h-[84px]'
                              )}
                            >
                              {revealed ? (
                                <div className="flex items-center justify-between gap-2">
                                  <p className="flex-1 break-words text-xl font-bold tracking-tight text-slate-900">
                                    {w.word}
                                  </p>
                                  <button
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      handlePlay(w.word, w.uid);
                                    }}
                                    className={cn(
                                      'flex h-10 w-10 shrink-0 items-center justify-center rounded-xl transition-all',
                                      playingUid === w.uid
                                        ? 'bg-[#234C3F] text-white shadow-md shadow-[#C7D5C0] animate-pulse'
                                        : 'bg-white text-[#234C3F] hover:bg-[#E8ECE3] hover:scale-105 ring-1 ring-indigo-200'
                                    )}
                                    title="播放发音"
                                  >
                                    <Volume2 className="h-5 w-5" />
                                  </button>
                                </div>
                              ) : (
                                <div className="flex items-center justify-center gap-1.5 text-xs font-medium text-slate-500">
                                  <Eye className="h-3.5 w-3.5" />
                                  点击释义或此处查看英文单词
                                </div>
                              )}
                            </div>
                          </div>
                        </>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
            </div>
          )
        ) : mode === 'spelling' ? (
          // 模式 C：单词拼写（子模式 释义拼写 / 单词拼写）
          // 单卡片居中布局，顶部进度条，中间题目/输入区，底部提交+下一题
          <div className="mx-auto max-w-2xl">
            {spellingIndex >= words.length ? (
              // —— 全部做完：结果总结页面 ——
              (() => {
                // ====== 派生数据：准确率 / 是否达标 / 检查时间 / 模式文案 ======
                const accuracyVal =
                  words.length === 0 ? 0 : (stats.correct / words.length) * 100;
                // 取整规则：小数部分 ≥0.8 进一位，否则舍去（例如 98.8%→99%，98.7%→98%）
                const accuracyNum = roundAccuracy(accuracyVal);
                const accuracyStr = `${accuracyNum}%`;
                // 合格判定与展示值保持一致，避免出现「显示 90% 却判不合格」的矛盾
                const passed = accuracyNum >= 90;
                // 因「使用中文输入法」而被判错的单词数量
                const chineseCount = wrongRecords.filter((r) => r.isChinese).length;
                // 检查时间（当前系统时间）
                const checkTimeStr = new Date().toLocaleString('zh-CN', {
                  year: 'numeric', month: '2-digit', day: '2-digit',
                  hour: '2-digit', minute: '2-digit', hour12: false,
                });
                const modeText =
                  spellingSubMode === 'meaning-spelling' ? '释义拼写' : '单词拼写';
                return (
              <div className="overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-xl">
                {/* —— 顶部祝贺/鼓励横幅（按准确率 ≥90 切换：墨绿=合格，深红=不合格） —— */}
                <div
                  className={cn(
                    'relative px-6 py-4 text-center text-white',
                    passed
                      ? 'bg-[#234C3F]'
                      : 'bg-[#8B3A2E]'
                  )}
                >
                  <div className="mx-auto flex items-center justify-center gap-2">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-white/15 backdrop-blur">
                      <Trophy className="h-5 w-5" />
                    </div>
                    {passed ? (
                      <div className="text-center">
                        <h2 className="text-lg font-extrabold sm:text-xl">🎉 恭喜你，闯关成功！</h2>
                        <p className="mt-0.5 text-xs text-white/90">
                          准确率 {accuracyStr}，超过 90% 合格线，太棒啦，继续保持！
                        </p>
                      </div>
                    ) : (
                      <div className="text-center">
                        <h2 className="text-lg font-extrabold sm:text-xl">💪 很遗憾，再接再厉！</h2>
                        <p className="mt-0.5 text-xs text-white/90">
                          当前准确率 {accuracyStr}，合格线是 90%。别灰心，复习错题，再来一遍一定能过！
                        </p>
                      </div>
                    )}
                  </div>
                  <p className="mt-2 text-[11px] text-white/80">
                    模式：单词拼写 · {modeText}　·　共 {words.length} 个单词　·　总用时{' '}
                    <span className="font-mono font-bold">{formatTotalTime(totalElapsedMs)}</span>
                  </p>
                </div>

                {/* —— 统计区 —— */}
                {/* 第 1 行：检查时间（占 1 列，与下方准确率格同宽）+ 检查内容（占 3 列，居中） */}
                <div className="grid grid-cols-4 border-b border-slate-100 bg-white">
                  <div className="border-r border-slate-100 px-4 py-3 text-center">
                    <p className="text-[10px] font-medium uppercase tracking-wider text-slate-500">
                      检查时间
                    </p>
                    <p className="mt-1 break-words text-sm font-bold text-slate-800">
                      {checkTimeStr}
                    </p>
                  </div>
                  <div className="col-span-3 px-4 py-3 text-center">
                    <p className="text-[10px] font-medium uppercase tracking-wider text-slate-500">
                      检查内容（词表）
                    </p>
                    <div className="mt-1 flex flex-wrap items-center justify-center gap-1">
                      {/* 随机抽测模式：在单元标签前显示「随机抽测」琥珀色标签，与整体检查区分 */}
                      {mode === 'spelling' && studyConfig?.spellingFlow === 'random' && (
                        <span className="inline-block rounded-md bg-amber-100 px-1.5 py-0.5 text-[11px] font-bold text-amber-700">
                          随机抽测 · {words.length} 个
                        </span>
                      )}
                      {selectedSheetNames.length === 0 ? (
                        <span className="text-xs text-slate-400">-</span>
                      ) : (
                        selectedSheetNames.map((n) => (
                          <span
                            key={n}
                            className="inline-block truncate rounded-md bg-[#E8ECE3] px-1.5 py-0.5 text-[11px] font-semibold text-[#234C3F] max-w-full"
                          >
                            {n}
                          </span>
                        ))
                      )}
                    </div>
                  </div>
                </div>
                {/* 第 2 行：准确率 + 总词数 + 正确 + 错误 同行，字号保持原样 */}
                <div className="grid grid-cols-4 gap-px border-b border-slate-100 bg-slate-100">
                  <div className="flex flex-col items-center justify-center bg-white px-2 py-3">
                    <p className="text-[10px] font-medium uppercase tracking-wider text-slate-500">
                      准确率
                    </p>
                    <p
                      className={cn(
                        'mt-1 font-mono text-4xl font-black tabular-nums',
                        passed ? 'text-emerald-600' : 'text-[#8B3A2E]'
                      )}
                    >
                      {accuracyStr}
                    </p>
                  </div>
                  <div className="flex flex-col items-center justify-center bg-white px-2 py-3">
                    <p className="text-[10px] font-medium uppercase tracking-wider text-slate-500">
                      总词数
                    </p>
                    <p className="mt-1 font-mono text-2xl font-extrabold text-slate-800">
                      {words.length}
                    </p>
                  </div>
                  <div className="flex flex-col items-center justify-center bg-white px-2 py-3">
                    <p className="text-[10px] font-medium uppercase tracking-wider text-slate-500">
                      正确
                    </p>
                    <p className="mt-1 font-mono text-2xl font-extrabold text-emerald-600">
                      {stats.correct}
                    </p>
                  </div>
                  <div className="flex flex-col items-center justify-center bg-white px-2 py-3">
                    <p className="text-[10px] font-medium uppercase tracking-wider text-slate-500">
                      错误
                    </p>
                    <p className="mt-1 font-mono text-2xl font-extrabold text-[#8B3A2E]">
                      {stats.wrong}
                    </p>
                  </div>
                </div>

                {/* —— 准确率下方：所有错题列表（正确单词 / 释义 / 错误拼写） —— */}
                <div className="px-6 py-4">
                  {wrongRecords.length === 0 ? (
                    <div className="rounded-2xl border-2 border-dashed border-emerald-200 bg-emerald-50/60 p-5 text-center">
                      <div className="mx-auto mb-2 flex h-12 w-12 items-center justify-center rounded-full bg-[#E0E8DF] text-emerald-600">
                        <Check className="h-7 w-7" />
                      </div>
                      <p className="text-base font-bold text-[#234C3F]">
                        全对，没有任何错误单词！🏆
                      </p>
                      <p className="mt-1 text-xs text-[#234C3F]/70">
                        太棒啦，这组词表已完全掌握
                      </p>
                    </div>
                  ) : (
                    <div>
                      <div className="mb-3 flex items-end justify-between gap-3">
                        <div>
                          <h3 className="text-base font-extrabold text-slate-800">
                            📋 错题列表（共 {wrongRecords.length} 个）
                            {(stats.timeout > 0 || chineseCount > 0) && (
                              <span className="ml-2 align-middle text-xs font-medium text-slate-400">
                                {stats.timeout > 0 && `${stats.timeout} 超时`}
                                {stats.timeout > 0 && chineseCount > 0 && ' · '}
                                {chineseCount > 0 && `${chineseCount} 中文输入`}
                              </span>
                            )}
                          </h3>
                          <p className="mt-0.5 text-xs text-slate-500">
                            显示正确单词、中文释义、以及你当时拼写的错误答案
                          </p>
                        </div>
                      </div>
                      <ul className="divide-y divide-slate-100 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
                        {wrongRecords.map((rec, idx) => (
                          <li
                            key={idx}
                            className="grid gap-3 px-4 py-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)] sm:items-start"
                          >
                            {/* 1. 正确单词 + 发音 */}
                            <div>
                              <p className="text-[10px] font-medium uppercase tracking-wider text-slate-400">
                                ✅ 正确单词
                              </p>
                              <div className="mt-1 flex items-center gap-2">
                                <p className="break-all font-mono text-lg font-black text-slate-800">
                                  {rec.word.word}
                                </p>
                                <button
                                  onClick={(e) => e.preventDefault()}
                                  onMouseEnter={() => {
                                    setPlayingUid(rec.word.uid);
                                    void playWordAudio(rec.word.word).finally(() =>
                                      setPlayingUid((p) =>
                                        p === rec.word.uid ? null : p
                                      )
                                    );
                                  }}
                                  className={cn(
                                    'flex h-7 w-7 shrink-0 cursor-help items-center justify-center rounded-lg transition',
                                    playingUid === rec.word.uid
                                      ? 'bg-[#234C3F] text-white shadow animate-pulse'
                                      : 'bg-[#E8ECE3] text-[#234C3F] hover:bg-[#E0E8DF]'
                                  )}
                                  title="鼠标悬停到图标上播放发音；点击不发音"
                                >
                                  <Volume2 className="h-3.5 w-3.5" />
                                </button>
                              </div>
                              <p className="mt-0.5 text-[10px] text-slate-400">
                                来自：{rec.word.sheetName}
                              </p>
                            </div>
                            {/* 2. 中文释义 */}
                            <div>
                              <p className="text-[10px] font-medium uppercase tracking-wider text-slate-400">
                                📖 中文释义
                              </p>
                              <p className="mt-1 text-sm font-semibold leading-relaxed text-slate-700">
                                {rec.word.meaning}
                              </p>
                            </div>
                            {/* 3. 你拼写的错误答案 */}
                            <div>
                              <p className="text-[10px] font-medium uppercase tracking-wider text-slate-400">
                                ❌ 你的答案
                                {rec.isTimeout && (
                                  <span className="ml-1 rounded bg-amber-100 px-1 py-0.5 text-amber-700">
                                    超时
                                  </span>
                                )}
                                {rec.isChinese && (
                                  <span className="ml-1 rounded bg-orange-100 px-1 py-0.5 text-orange-700">
                                    中文输入
                                  </span>
                                )}
                              </p>
                              <p className="mt-1 break-all font-mono text-base font-bold text-rose-600 line-through decoration-2 decoration-rose-400/70">
                                {rec.userAnswer || (
                                  <span className="italic text-[#8B3A2E]/80 no-underline">
                                    （空，未作答）
                                  </span>
                                )}
                              </p>
                            </div>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>

                {/* —— 底部按钮 —— */}
                <div className="space-y-3 border-t border-slate-100 px-6 py-6 sm:flex sm:space-y-0 sm:gap-3">
                  <button
                    onClick={wrappedDoShuffle}
                    className="flex w-full items-center justify-center gap-2 rounded-2xl border-2 border-slate-200 bg-white px-5 py-3 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 sm:w-1/2"
                  >
                    <Shuffle className="h-4 w-4" />
                    重新开始（乱序）
                  </button>
                  <button
                    onClick={goBack}
                    className="flex w-full items-center justify-center gap-2 rounded-2xl bg-[#234C3F] px-5 py-3 text-sm font-semibold text-white shadow-lg shadow-[#C7D5C0] transition hover:shadow-xl sm:w-1/2"
                  >
                    <ArrowLeft className="h-4 w-4" />
                    返回选择页
                  </button>
                </div>
              </div>
                );
              })()
            ) : (
              // —— 单词拼写：全单词列表界面 ——
              <SpellingListUI
                words={words}
                spellingSubMode={spellingSubMode!}
                answers={answers}
                setAnswers={(index, value) => {
                  setAnswers((prev) => {
                    const next = [...prev];
                    next[index] = value;
                    return next;
                  });
                }}
                locked={locked}
                setLocked={setLocked}
                results={results}
                setResults={setResults}
                setWrongRecords={setWrongRecords}
                perWordTimers={perWordTimers}
                currentIndex={spellingIndex}
                setCurrentIndex={setSpellingIndex}
                hintVisible={hintVisible}
                inputRefs={spellingInputRefs}
                onSubmitWord={submitCurrentWord}
                onFocusWord={(index) => {
                  setPerWordTimers((prev) => {
                    const next = [...prev];
                    if (next[index] === undefined || next[index] === 0) {
                      next[index] = PER_WORD_SECONDS;
                    }
                    return next;
                  });
                }}
                onChineseInput={(index) => {
                  // 标记该单词使用了中文输入法（后续核对一律判错）
                  setChineseInputFlags((prev) => {
                    const next = [...prev];
                    next[index] = true;
                    return next;
                  });
                }}
                playingUid={playingUid}
                stats={stats}
                totalElapsedMs={totalElapsedMs}
                formatTotalTime={formatTotalTime}
                onSubmit={() => {
                  // 提交时：所有尚未锁定的单词统一判分（有答案按实际比对，无答案记为错）
                  // 统计数据由 useEffect 从 results/wrongRecords 派生
                  for (let i = 0; i < words.length; i++) {
                    if (locked[i]) continue;
                    
                    const cur = words[i];
                    const userAns = (answers[i] || '').trim().toLowerCase();
                    const rightAns = cur.word.trim().toLowerCase();
                    const usedChinese = !!chineseInputFlags[i];
                    
                    let correct: boolean;
                    if (!answers[i].trim()) {
                      // 空答案：直接判错
                      correct = false;
                    } else {
                      // 有答案：按实际比对（中文输入法一律判错）
                      correct = userAns === rightAns && !usedChinese;
                    }
                    
                    setLocked((prev) => { const next = [...prev]; next[i] = true; return next; });
                    setResults((prev) => { const next = [...prev]; next[i] = correct; return next; });
                    
                    if (!correct) {
                      setWrongRecords((prev) => {
                        if (prev.some(r => r.word.uid === cur.uid)) return prev;
                        return [...prev, { word: cur, userAnswer: answers[i] || '', isTimeout: false, isChinese: usedChinese }];
                      });
                    }
                  }
                  setSpellingIndex(words.length);
                }}
              />
            )}
          </div>
        ) : (
          // 模式 B：听音辨义 - 卡片头(序号+词表名+标星)+大号发音按钮+展开区(单词+释义)
          displayWords.length === 0 ? (
            // 「只看标星」模式下没有任何标星单词时 → 友好空状态引导
            <div className="mx-auto max-w-md py-16 text-center">
              <div className="mx-auto mb-5 flex h-20 w-20 items-center justify-center rounded-3xl bg-[#234C3F] shadow-md">
                <Star className="h-10 w-10 text-amber-400" />
              </div>
              <h3 className="text-lg font-extrabold text-slate-800">还没有任何标星的单词</h3>
              <p className="mt-2 text-sm text-slate-500">
                点击卡片右上角的 ⭐ 星标按钮，把需要重点复习的单词收藏起来吧～
              </p>
              <button
                onClick={() => setShowStarredOnly(false)}
                className="mt-6 inline-flex items-center gap-2 rounded-full bg-[#234C3F] px-5 py-2.5 text-sm font-semibold text-white shadow-lg shadow-[#C7D5C0] transition hover:shadow-xl"
              >
                <Headphones className="h-4 w-4" />
                返回查看全部单词
              </button>
            </div>
          ) : (
            <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
              {displayWords.map((w, idx) => {
                const revealed = !!revealedMap[w.uid];
                const starred = starredWords.includes(w.word);
                return (
                  <div
                    key={w.uid}
                    className={cn(
                      'group overflow-hidden rounded-2xl border bg-white shadow-sm transition-all duration-200 hover:-translate-y-0.5 hover:shadow-lg',
                      revealed ? 'border-[#C7D5C0]' : 'border-slate-200/80',
                      starred ? 'ring-2 ring-amber-300/70' : ''
                    )}
                  >
                    {/* 卡片头：左侧耳机图标 + 序号，中间单词表名，右侧标星按钮 */}
                    <div className="flex items-center justify-between border-b border-[#C7D5C0] bg-[#E8ECE3] px-4 py-2.5">
                      <span className="inline-flex items-center gap-1.5 rounded-md bg-white/80 px-2 py-0.5 text-[11px] font-medium text-[#234C3F]">
                        <Headphones className="h-3 w-3" />
                        {String(idx + 1).padStart(3, '0')}
                      </span>
                      <span className="truncate text-[11px] text-slate-500 flex-1 mx-2 text-center">
                        {w.sheetName}
                      </span>
                      {/* 标星按钮：stopPropagation 避免触发整张卡片的展开/收起 */}
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleStarredWord(w.word);
                        }}
                        title={starred ? '取消星标' : '标记星标，重点复习'}
                        className={cn(
                          'flex h-6 w-6 shrink-0 items-center justify-center rounded-md transition-all',
                          starred
                            ? 'text-amber-500 hover:bg-amber-100 hover:scale-110'
                            : 'text-slate-300 hover:text-amber-400 hover:bg-amber-50 hover:scale-110'
                        )}
                      >
                        <Star className={cn('h-3.5 w-3.5', starred ? 'fill-current' : '')} />
                      </button>
                    </div>
                    {/* 卡片主体 */}
                    <div className="p-5">
                      {/* 居中的大号发音按钮 */}
                      <div className="flex justify-center">
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            handlePlay(w.word, w.uid);
                          }}
                          className={cn(
                            'flex h-20 w-20 items-center justify-center rounded-3xl shadow-lg transition-all duration-200 hover:scale-105',
                            playingUid === w.uid
                              ? 'bg-[#234C3F] text-white shadow-xl shadow-[#C7D5C0] animate-pulse'
                              : 'bg-[#234C3F] text-white shadow-xl shadow-[#C7D5C0] hover:shadow-2xl hover:shadow-[#C7D5C0]'
                          )}
                          title="播放发音"
                        >
                          <Volume2 className="h-10 w-10" />
                        </button>
                      </div>
                      {/* 答案区：单词 + 释义（未展开时只显示提示）
                          只有点击这一块（单词/释义位置）才切换显示隐藏；
                          选中文字复制时不会触发（见 handleCardClick） */}
                      <div className="mt-5">
                        <div
                          onClick={() => handleCardClick(w.uid)}
                          className={cn(
                            'cursor-pointer overflow-hidden rounded-xl border transition-all duration-300',
                            revealed
                              ? 'max-h-96 border-[#C7D5C0] bg-transparent p-4 opacity-100'
                              : 'max-h-14 border-dashed border-slate-200 bg-slate-50/60 p-3 opacity-80'
                          )}
                        >
                          {revealed ? (
                            <div className="space-y-3 text-center">
                              <p className="text-2xl font-bold tracking-tight text-slate-900">
                                {w.word}
                              </p>
                              <div className="mx-auto h-px w-12 bg-slate-200" />
                              <p className="text-sm leading-relaxed text-slate-700">{w.meaning}</p>
                            </div>
                          ) : (
                            <div className="flex items-center justify-center gap-1.5 text-xs text-slate-400">
                              <Eye className="h-3.5 w-3.5" />
                              点击此处显示单词和释义
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )
        )}
      </div>

      {/* 导出标星单词弹窗：遮罩层 + 居中卡片，z-50 保证在最上层 */}
      {exportModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-sm px-4"
          onClick={() => setExportModalOpen(false)}
        >
          {/* 弹窗卡片：阻止点击冒泡关闭；copy 事件在 ref 范围内按选中行强制格式化 */}
          <div
            ref={exportModalRef}
            onClick={(e) => e.stopPropagation()}
            className="relative flex max-h-[85vh] w-full max-w-2xl flex-col rounded-3xl bg-white shadow-2xl"
          >
            {/* 右上角关闭按钮 × */}
            <button
              onClick={() => setExportModalOpen(false)}
              className="absolute right-4 top-4 flex h-8 w-8 items-center justify-center rounded-full text-slate-400 transition hover:bg-slate-100 hover:text-slate-600"
            >
              <X className="h-5 w-5" />
            </button>
            {/* 弹窗头部：图标 + 标题 + 说明 */}
            <div className="border-b border-slate-100 px-6 py-5">
              <div className="flex items-center gap-3">
                <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-[#234C3F] text-white shadow-lg shadow-[#C7D5C0]">
                  <Download className="h-6 w-6" />
                </div>
                <div className="min-w-0">
                  <h3 className="truncate text-lg font-extrabold text-slate-800">
                    {/* 标题：词表名全部显示，仅去掉 .xlsx/.xls 后缀 */}
                    {(currentBook?.fileName || '标星单词').replace(/\.(xlsx|xls)$/i, '')}
                  </h3>
                  {/* 副标题分两行：第一行单元名称（多个也用一行显示），第二行统计 */}
                  <div className="mt-1 space-y-0.5">
                    <p className="truncate text-xs font-medium leading-snug text-slate-600">
                      {selectedSheetNames.join('、')}
                    </p>
                    <p className="text-xs text-slate-500">
                      共<span className="font-bold text-slate-700"> {words.length} </span>词
                      {' · '}错<span className="font-bold text-[#8B3A2E]"> {starredWordItems.length} </span>
                      {' · '}对<span className="font-bold text-emerald-600"> {words.length - starredWordItems.length} </span>
                      {' · '}准确率<span className="font-bold text-slate-700"> {starredAccuracy}%</span>
                    </p>
                  </div>
                </div>
              </div>
            </div>

            {/* 错词区域：按单元分组展示（多单元时先显示单元名，再显示该单元的错词） */}
            <div className="flex-1 overflow-auto px-6 py-4">
              {starredWordItems.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-12 text-center">
                  <Star className="h-10 w-10 text-slate-300" />
                  <p className="mt-3 text-sm text-slate-400">还没有标星任何单词</p>
                </div>
              ) : (
                <div className="space-y-4">
                  {starredWordGroups.map((group) => (
                    <div key={group.name}>
                      {/* 单元名称（只有多个单元时才显示分组标题） */}
                      {starredWordGroups.length > 1 && (
                        <h4 className="mb-1.5 flex items-center gap-2 text-xs font-bold text-slate-700">
                          <span className="h-3.5 w-1 rounded-full bg-[#E8ECE3]0" />
                          {group.name}
                        </h4>
                      )}
                      {/* 错词：序号 + 单词 + 释义，三列整体左对齐；序号跨单元整体顺延 */}
                      <ul className="divide-y divide-slate-100">
                        {group.words.map((w) => (
                          <li
                            key={w.uid}
                            data-word-row
                            className="grid grid-cols-[1.75rem_5.5rem_minmax(0,1fr)] items-baseline gap-x-3 py-2 text-left"
                          >
                            <span className="w-full text-center text-xs font-medium text-slate-400 tabular-nums">
                              {w.globalIndex}
                            </span>
                            <span className="text-left text-sm font-semibold tracking-tight text-slate-800">
                              {w.word}
                            </span>
                            <span className="text-left text-xs text-slate-500">{w.meaning}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* 底部操作区：一键复制 + 下载 + 关闭 */}
            <div className="relative flex items-center gap-3 border-t border-slate-100 px-6 py-4">
              {/* 复制成功 Toast：绝对定位居中，1.5s 后自动消失 */}
              {copyToast && (
                <div className="pointer-events-none absolute left-1/2 top-1/2 z-10 -translate-x-1/2 -translate-y-1/2 rounded-xl bg-slate-800/90 px-4 py-2 text-xs font-semibold text-white shadow-lg">
                  已复制到剪贴板
                </div>
              )}
              <button
                onClick={handleCopyAllStarred}
                disabled={starredWordItems.length === 0}
                className={cn(
                  'flex flex-1 items-center justify-center gap-2 rounded-2xl py-2.5 text-sm font-bold text-white shadow-lg transition-all',
                  starredWordItems.length === 0
                    ? 'cursor-not-allowed bg-slate-300 shadow-none'
                    : 'bg-[#234C3F] shadow-[#C7D5C0] hover:shadow-xl hover:shadow-[#C7D5C0] active:translate-y-0.5'
                )}
              >
                <Copy className="h-4 w-4" />
                一键复制
              </button>
              <button
                onClick={handleExportStarredExcel}
                disabled={starredWordItems.length === 0}
                className={cn(
                  'flex flex-1 items-center justify-center gap-2 rounded-2xl py-2.5 text-sm font-bold text-white shadow-lg transition-all',
                  starredWordItems.length === 0
                    ? 'cursor-not-allowed bg-slate-300 shadow-none'
                    : 'bg-[#234C3F] shadow-[#C7D5C0] hover:shadow-xl hover:shadow-[#C7D5C0] active:translate-y-0.5'
                )}
              >
                <Download className="h-4 w-4" />
                下载 Excel
              </button>
              <button
                onClick={() => setExportModalOpen(false)}
                className="flex-1 rounded-2xl border-2 border-slate-200 bg-white py-2.5 text-sm font-semibold text-slate-500 transition hover:bg-slate-50 hover:text-slate-700"
              >
                关闭
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ===== 计时背诵 · 时间选择浮层 ===== */}
      {/* 点击工具栏「计时背诵」按钮后出现，选择每词倒计时秒数 */}
      {recitePickerOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-sm px-4"
          onClick={() => setRecitePickerOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="relative w-full max-w-md rounded-3xl bg-white p-6 shadow-2xl"
          >
            {/* 右上角关闭 */}
            <button
              onClick={() => setRecitePickerOpen(false)}
              className="absolute right-4 top-4 flex h-8 w-8 items-center justify-center rounded-full text-slate-400 transition hover:bg-slate-100 hover:text-slate-600"
            >
              <X className="h-5 w-5" />
            </button>
            {/* 头部：图标 + 标题 */}
            <div className="mb-5 flex items-center gap-3">
              <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-[#234C3F] text-white shadow-lg shadow-[#C7D5C0]">
                <Timer className="h-6 w-6" />
              </div>
              <div>
                <h3 className="text-lg font-extrabold text-slate-800">计时背诵</h3>
                <p className="text-xs text-slate-500">
                  选择每个单词的倒计时秒数，超时未操作将自动标星
                </p>
              </div>
            </div>
            {/* 4 个时间选项（5 秒改为无限制） */}
            <div className="grid grid-cols-2 gap-3">
              {[
                { sec: 0, label: '无限制', sub: '手动操作' },
                { sec: 7, label: '7', sub: '秒 / 词' },
                { sec: 10, label: '10', sub: '秒 / 词' },
                { sec: 15, label: '15', sub: '秒 / 词' },
              ].map((opt) => (
                <button
                  key={opt.sec}
                  onClick={() => startRecite(opt.sec)}
                  className="flex flex-col items-center gap-1 rounded-2xl border-2 border-[#C7D5C0] bg-white py-5 transition-all hover:border-[#234C3F] hover:bg-[#E8ECE3] active:translate-y-0.5"
                >
                  <span className="font-mono text-3xl font-black text-[#234C3F]">{opt.label}</span>
                  <span className="text-xs font-medium text-[#5A6B60]">{opt.sub}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* ===== 计时背诵 · 背诵弹窗（背景虚化，仅显示弹窗） ===== */}
      {reciteActive && reciteIndex < reciteList.length && (() => {
        const cur = reciteList[reciteIndex];
        if (!cur) return null;
        const starred = starredWords.includes(cur.word);
        // 当前背诵队列中已标星的单词数（实时跟随标星操作更新）
        const reciteStarredCount = reciteList.filter((w) => starredWords.includes(w.word)).length;
        // 鼠标点击 / ↑ 键：切换答案展开 ↔ 收起
        const toggleReveal = () => setReciteRevealed((v) => !v);

        // ===== 进度条参数 =====
        // 进度条填充宽度
        const barWidthPct = (reciteIndex / Math.max(1, reciteList.length)) * 100;
        // 判断当前背诵模式的展示形式
        // - 识别背诵（lookSubMode==='word-meaning'）：正面显示单词，点击查看释义
        // - 释义识别（lookSubMode==='meaning-word'）：正面显示释义，点击查看单词
        // - 听音辨义（mode==='audio-meaning'）：正面显示发音按钮，点击查看单词+释义
        const isWordMeaningMode = mode === 'word-meaning' && lookSubMode === 'word-meaning';
        const isMeaningWordMode = mode === 'word-meaning' && lookSubMode === 'meaning-word';
        // 听音辨义模式作为 else 分支（mode === 'audio-meaning'）
        return (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-md px-2 sm:px-4"
            // 计时检查期间禁止复制单词/释义：屏蔽复制、剪切和右键菜单（防止抄写答案）
            onCopy={(e) => e.preventDefault()}
            onCut={(e) => e.preventDefault()}
            onContextMenu={(e) => e.preventDefault()}
          >
            {/* 卡片 + 两侧导航箭头（横向 flex：左箭头 | 卡片 | 右箭头） */}
            <div className="flex w-full max-w-2xl items-center gap-2 sm:gap-4">
              {/* 左侧：上一词（仅图标） */}
              <button
                onClick={recitePrev}
                disabled={reciteIndex <= 0}
                title="上一词（←）"
                className={cn(
                  'flex h-10 w-10 shrink-0 items-center justify-center rounded-full shadow-lg transition-all sm:h-12 sm:w-12',
                  reciteIndex <= 0
                    ? 'cursor-not-allowed bg-slate-200/80 text-slate-300'
                    : 'bg-white text-slate-600 hover:bg-violet-50 hover:text-violet-600 hover:scale-110 active:translate-y-0.5'
                )}
              >
                <ChevronLeft className="h-5 w-5 sm:h-6 sm:w-6" />
              </button>

              {/* 弹窗主体（select-none：计时检查时文字不可选中，配合上面的复制拦截彻底防抄写） */}
              <div className="relative min-w-0 flex-1 select-none overflow-hidden rounded-3xl bg-white shadow-2xl">
              {/* —— 顶部进度条 + 关闭按钮 —— */}
              <div className="flex items-center justify-between border-b border-[#1A3B2F] bg-[#234C3F] px-8 py-4">
                <div className="flex items-center gap-2">
                  <Timer className="h-4 w-4 text-[#C7D5C0]" />
                  <span className="text-sm font-bold text-white">
                    第 <span className="font-black">{reciteIndex + 1}</span> / {reciteList.length} 个
                    <span className="ml-1 font-normal text-[#C7D5C0]/50">·</span>
                    <span className="ml-1 text-[#E8A54B] font-bold">标星<span className="font-black">{reciteStarredCount}</span>个</span>
                    <span className="ml-1 font-normal text-[#C7D5C0]/50">·</span>
                    {(() => {
                      const total = reciteList.length;
                      const wrong = reciteStarredCount;
                      const correct = total - wrong;
                      const acc = total > 0 ? roundAccuracy((correct / total) * 100) : 100;
                      return (
                        <span className={cn('ml-1 font-bold', acc >= 90 ? 'text-[#D7E473]' : 'text-[#FFB199]')}>
                          准确率<span>{acc}</span>%
                        </span>
                      );
                    })()}
                  </span>
                </div>
                <button
                  onClick={reciteClose}
                  title="退出计时背诵"
                  className="flex h-8 w-8 items-center justify-center rounded-full text-[#C7D5C0] transition hover:bg-[#1A3B2F] hover:text-white"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
              {/* 顶部进度条 —— 圆头 + 平滑过渡（跟随换词一点点滑动，非瞬移） */}
              <div className="h-1.5 w-full rounded-full bg-[#C7D5C0]/30">
                <div
                  className="h-full rounded-full bg-[#9CA961] transition-[width] duration-700 ease-out"
                  style={{ width: `${barWidthPct}%` }}
                />
              </div>

              {/* —— 单词展示区 —— 倒计时环居中置于顶部，内容根据模式展示 */}
              <div className="px-8 py-8">
                {/* 顶部居中：圆形倒计时 + 标星状态（无限制模式不渲染圆环） */}
                <div className="mb-6 flex flex-col items-center">
                  {reciteSeconds > 0 && (
                    <div className="relative h-20 w-20">
                      <svg className="h-20 w-20 -rotate-90" viewBox="0 0 36 36">
                        {/* 底色轨道 */}
                        <path
                          d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831"
                          fill="none" stroke="#e2e8f0" strokeWidth="3" strokeLinecap="round"
                        />
                        {/* 进度弧：圆头 + CSS 动画线性递减并伴随颜色渐变（紫→橙→红） */}
                        <path
                          key={`${reciteIndex}-${reciteSeconds}`}
                          d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831"
                          fill="none"
                          strokeWidth="3"
                          strokeLinecap="round"
                          strokeDasharray="100"
                          style={{
                            animation: `recite-deplete ${reciteSeconds}s linear forwards, recite-color-fade ${reciteSeconds}s linear forwards`,
                          }}
                        />
                      </svg>
                      <div className="absolute inset-0 flex items-center justify-center">
                        {/* 数字颜色与圆环同步：紫 → 橙 → 红，随时间平滑过渡 */}
                        <span
                          key={`num-${reciteIndex}-${reciteSeconds}`}
                          className="font-mono text-2xl font-black tabular-nums"
                          style={{
                            animation: `recite-text-color-fade ${reciteSeconds}s linear forwards`,
                          }}
                        >
                          {reciteRemaining}
                        </span>
                      </div>
                    </div>
                  )}
                  {starred && (
                    <div className="mt-2 flex items-center gap-1 text-xs font-medium text-amber-600">
                      <Star className="h-3 w-3 fill-current" />
                      已标星
                    </div>
                  )}
                </div>

                {/* —— 根据背诵模式显示不同内容 —— */}
                {isWordMeaningMode ? (
                  // ===== 识别背诵：正面显示单词，上方播放发音，下方点击查看释义 =====
                  <div className="text-center">
                    <p className="break-words text-4xl font-black tracking-tight text-slate-900">
                      {cur.word}
                    </p>
                    <div className="mx-auto my-4 h-px w-16 bg-[#C7D5C0]" />
                    {/* 上方：播放发音按钮 */}
                    <button
                      onClick={() => void playWordAudio(cur.word)}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-[#234C3F] px-4 py-2 text-sm font-medium text-white transition-all hover:brightness-95 hover:scale-105"
                      title="播放发音"
                    >
                      <Volume2 className="h-4 w-4" />
                      播放发音
                    </button>
                    {/* 下方：点击查看/收起释义（同一块区域点击或 ↑ 键均可切换）
                        固定为两行高度，一行时上下居中，超过两行自动增加 */}
                    <div
                      className="mt-3 flex min-h-[66px] items-center justify-center"
                    >
                      {reciteRevealed ? (
                        <button
                          onClick={toggleReveal}
                          title="点击收起（↑）"
                          className="w-full cursor-pointer break-words bg-transparent text-xl leading-relaxed text-slate-900 focus:outline-none"
                        >
                          {cur.meaning}
                        </button>
                      ) : (
                        <button
                          onClick={toggleReveal}
                          className="text-xl leading-relaxed text-slate-400 opacity-40 focus:outline-none"
                        >
                          点击查看释义
                        </button>
                      )}
                    </div>
                  </div>
                ) : isMeaningWordMode ? (
                  // ===== 释义识别：正面显示释义，上方播放发音，下方点击查看单词 =====
                  <div className="text-center">
                    <p className="break-words text-2xl font-bold tracking-tight leading-snug text-slate-900">
                      {cur.meaning}
                    </p>
                    <div className="mx-auto my-4 h-px w-16 bg-[#C7D5C0]" />
                    {/* 上方：播放发音按钮 */}
                    <button
                      onClick={() => void playWordAudio(cur.word)}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-[#234C3F] px-4 py-2 text-sm font-medium text-white transition-all hover:brightness-95 hover:scale-105"
                      title="播放发音"
                    >
                      <Volume2 className="h-4 w-4" />
                      播放发音
                    </button>
                    {/* 下方：固定最小高度容器，revealed 前后高度不抖动；
                        text-4xl 单词一行 ≈ 3.15rem，给 min-h-[3.5rem] 足够 */}
                    <div className="mt-3 min-h-[3.5rem] flex items-center justify-center">
                      {reciteRevealed ? (
                        <button
                          onClick={toggleReveal}
                          title="点击收起（↑）"
                          className="w-full cursor-pointer break-words bg-transparent text-4xl font-black leading-tight tracking-tight text-slate-900 focus:outline-none"
                        >
                          {cur.word}
                        </button>
                      ) : (
                        <button
                          onClick={toggleReveal}
                          className="text-4xl font-black leading-tight tracking-tight text-slate-400 opacity-40 focus:outline-none"
                        >
                          点击查看单词
                        </button>
                      )}
                    </div>
                  </div>
                ) : (
                  // ===== 听音辨义：上方播放发音，下方点击查看单词+释义 =====
                  // 下方内容区固定最小高度（= revealed 状态下单词1行 + 分隔线 + 释义1行），
                  // 保证显示意思后弹窗整体高度不变，除非内容超过一行自动撑开
                  <div className="text-center">
                    {/* 上方：大号播放发音按钮 */}
                    <button
                      onClick={() => void playWordAudio(cur.word)}
                      className="mx-auto flex h-24 w-24 items-center justify-center rounded-full bg-[#C7D5C0] text-[#234C3F] shadow-sm transition hover:scale-105 hover:brightness-95"
                      title="点击播放发音"
                    >
                      <Volume2 className="h-12 w-12" />
                    </button>
                    <p className="mt-4 text-sm font-medium text-[#5A6B60]">
                      点击喇叭播放发音，尝试回想单词和释义
                    </p>
                    {/* 下方：固定最小高度容器，revealed 前后高度不抖动 */}
                    <div className="mt-4 min-h-[7rem] flex items-center justify-center">
                      {reciteRevealed ? (
                        <button
                          onClick={toggleReveal}
                          title="点击收起（↑）"
                          className="w-full cursor-pointer focus:outline-none"
                        >
                          <p className="break-words text-4xl font-black leading-tight tracking-tight text-[#234C3F]">
                            {cur.word}
                          </p>
                          <div className="mx-auto my-3 h-px w-16 bg-[#C7D5C0]" />
                          <p className="break-words text-xl leading-relaxed text-slate-700">
                            {cur.meaning}
                          </p>
                        </button>
                      ) : (
                        <button
                          onClick={toggleReveal}
                          className="text-4xl font-black tracking-tight text-slate-400 opacity-40 focus:outline-none"
                        >
                          显示单词和释义
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* —— 底部操作按钮区（仅记住 / 标星，导航箭头已移至卡片两侧） —— */}
              <div className="border-t border-slate-100 bg-slate-50/60 px-8 py-5">
                <div className="flex gap-3">
                  <button
                    onClick={reciteRemember}
                    className={cn(
                      'flex flex-1 items-center justify-center gap-2 rounded-2xl bg-[#C7D5C0] py-3.5 text-base font-bold text-[#234C3F] shadow-md transition-all hover:brightness-95 active:translate-y-0.5',
                      reciteKeyPressed === 'remember' && 'scale-95 brightness-90 shadow-inner translate-y-0.5'
                    )}
                  >
                    <Check className="h-5 w-5" />
                    记住
                  </button>
                  <button
                    onClick={reciteMark}
                    className={cn(
                      'flex flex-1 items-center justify-center gap-2 rounded-2xl bg-[#E8A54B] py-3.5 text-base font-bold text-white shadow-md transition-all hover:brightness-95 active:translate-y-0.5',
                      reciteKeyPressed === 'mark' && 'scale-95 brightness-90 shadow-inner translate-y-0.5'
                    )}
                  >
                    <Star className="h-5 w-5" />
                    标星
                  </button>
                </div>
                {/* 快捷键提示 */}
                <p className="mt-3 text-center text-[11px] text-slate-400">
                  快捷键：← 上一词 · → 下一词 · ↑/空格 显示/收起释义 · ↓/M 标星 · N 记住 · Shift/B 播放发音
                </p>
              </div>

              </div>

              {/* 右侧：下一词（仅图标） */}
              <button
                onClick={reciteNext}
                disabled={reciteIndex >= reciteList.length - 1}
                title="下一词（→）"
                className={cn(
                  'flex h-10 w-10 shrink-0 items-center justify-center rounded-full shadow-lg transition-all sm:h-12 sm:w-12',
                  reciteIndex >= reciteList.length - 1
                    ? 'cursor-not-allowed bg-slate-200/80 text-slate-300'
                    : 'bg-white text-slate-600 hover:bg-violet-50 hover:text-violet-600 hover:scale-110 active:translate-y-0.5'
                )}
              >
                <ChevronRight className="h-5 w-5 sm:h-6 sm:w-6" />
              </button>
            </div>
          </div>
        );
      })()}

      {/* ===== 助记悬浮卡片：鼠标悬停「助记」按钮时在单词旁边出现，无遮罩、不模糊页面 ===== */}
      {mnemonicHover && (() => {
        const { word, left, top } = mnemonicHover;
        const mn = mnemonicData;
        const accent = mn?.accent || '#4f46e5';
        const tint = mn?.tint || '#eef2ff';
        const splitParts = mn?.splitParts || [];
        const family = mn?.family || [];
        // 四份固定词表均为「钩子版」，用「钩子 / 同族」；用户自传词表沿用「速记 / 词根扩展」
        const isBuiltInBook = !!currentBook?.id?.startsWith('built-in-');
        const quickLabel = isBuiltInBook ? '钩子' : '速记';
        const familyLabel = isBuiltInBook ? '同族' : '词根扩展';
        // 词根词缀：按 + 拆成「词根 + 括号说明」的片段，便于加粗词根
        const splitSegments = splitParts
          .join(' ')
          .split(/\s*\+\s*/)
          .filter(Boolean);
        const hasMnemonic = !!(
          mn?.rhyme || mn?.quick || mn?.etymology || mn?.caution ||
          mn?.usage || mn?.phoneticSplit ||
          splitParts.length > 0 || family.length > 0
        );
        return (
          <div
            ref={mnemonicCardRef}
            style={{
              position: 'fixed',
              left,
              top,
              width: 'min(420px, calc(100vw - 24px))',
              maxHeight: Math.max(220, window.innerHeight - top - 12),
            }}
            className="z-50 overflow-y-auto rounded-2xl bg-white p-5 shadow-2xl ring-1 ring-slate-200/80"
            onMouseEnter={cancelCloseMnemonic}
            onMouseLeave={scheduleCloseMnemonic}
          >
            {/* 头部：单词 + 音标 + 关闭 */}
            <div className="flex items-start justify-between gap-3">
              <div className="flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
                <h3 className="text-[19px] font-bold leading-tight tracking-tight text-slate-900">
                  {word.word}
                </h3>
                {(mn?.phonetic || word.phonetic) && (
                  <span className="font-mono text-[11px] text-slate-400">
                    {mn?.phonetic || word.phonetic}
                  </span>
                )}
              </div>
              <button
                onClick={() => setMnemonicHover(null)}
                title="关闭"
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-slate-400 transition hover:bg-slate-100 hover:text-slate-600"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* 释义 */}
            <p className="mt-1.5 text-[13.5px] leading-relaxed text-slate-700">{word.meaning}</p>

            {/* 词根词缀：标签 + 词根加粗 + 括号说明灰色 */}
            {splitSegments.length > 0 && (
              <div className="mt-3 flex items-start gap-2">
                <span
                  className="mt-0.5 shrink-0 rounded-md px-1.5 py-0.5 text-[10.5px] font-semibold"
                  style={{ backgroundColor: tint, color: accent }}
                >
                  词根词缀
                </span>
                <div className="flex flex-wrap items-baseline gap-x-1 gap-y-0.5 text-[13px] leading-relaxed">
                  {splitSegments.map((seg, i) => {
                    const m = seg.match(/^([^（(]+)([（(].*)?$/);
                    const root = (m?.[1] ?? seg).trim();
                    const rest = (m?.[2] ?? '').trim();
                    return (
                      <span key={`${seg}-${i}`} className="inline-flex items-baseline">
                        {i > 0 && <span className="mx-1 font-normal text-slate-400">+</span>}
                        <span className="font-semibold text-slate-900">{root}</span>
                        {rest && <span className="ml-1 text-slate-400">{rest}</span>}
                      </span>
                    );
                  })}
                </div>
              </div>
            )}

            {/* 词源 */}
            {mn?.etymology && (
              <div className="mt-3 flex items-start gap-2">
                <span className="mt-0.5 shrink-0 rounded-md bg-slate-100 px-1.5 py-0.5 text-[10.5px] font-semibold text-slate-500">
                  词源
                </span>
                <p className="text-[12.5px] leading-relaxed text-slate-600">{mn.etymology}</p>
              </div>
            )}

            {/* 口诀 */}
            {mn?.rhyme && (
              <div className="mt-3 flex items-start gap-2">
                <span
                  className="mt-0.5 shrink-0 rounded-md px-1.5 py-0.5 text-[10.5px] font-semibold"
                  style={{ backgroundColor: tint, color: accent }}
                >
                  口诀
                </span>
                <p className="text-[13px] leading-relaxed text-slate-800">{mn.rhyme}</p>
              </div>
            )}

            {/* 钩子（速记）：浅紫底色块，内容带序号圆标 */}
            {mn?.quick && (
              <div className="mt-3 rounded-xl px-3 py-2.5" style={{ backgroundColor: tint }}>
                <span
                  className="inline-block rounded-md bg-white px-2 py-0.5 text-[10.5px] font-semibold shadow-sm"
                  style={{ color: accent }}
                >
                  {quickLabel}
                </span>
                <div className="mt-2 flex items-start gap-2">
                  <span
                    className="mt-[1px] flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[9px] font-bold text-white"
                    style={{ backgroundColor: accent }}
                  >
                    1
                  </span>
                  <p className="text-[13px] leading-relaxed text-slate-800">{mn.quick}</p>
                </div>
              </div>
            )}

            {/* 音标拆分 */}
            {mn?.phoneticSplit && (
              <div className="mt-3 flex items-start gap-2">
                <span className="mt-0.5 shrink-0 rounded-md bg-slate-100 px-1.5 py-0.5 text-[10.5px] font-semibold text-slate-500">
                  音标拆分
                </span>
                <p className="font-mono text-[13px] tracking-[0.08em] text-slate-600">
                  {mn.phoneticSplit}
                </p>
              </div>
            )}

            {/* 用法：琥珀色虚线框 */}
            {mn?.usage && (
              <div className="mt-3 flex items-start gap-2 rounded-xl border border-dashed border-amber-300 bg-amber-50/70 px-3 py-2.5">
                <span className="mt-0.5 shrink-0 rounded-md bg-amber-100 px-1.5 py-0.5 text-[10.5px] font-semibold text-amber-700">
                  用法
                </span>
                <p className="text-[12.5px] leading-relaxed text-slate-700">{mn.usage}</p>
              </div>
            )}

            {/* 同族 / 词根扩展：标签 + 单词胶囊 */}
            {family.length > 0 && (
              <div className="mt-3 flex items-start gap-2">
                <span className="mt-0.5 shrink-0 rounded-md bg-slate-100 px-1.5 py-0.5 text-[10.5px] font-semibold text-slate-500">
                  {familyLabel}
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {family.map((f) => (
                    <span
                      key={f}
                      className="rounded-md bg-slate-100 px-2 py-0.5 text-[11.5px] text-slate-600"
                    >
                      {f}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {/* 易错：浅红底 */}
            {mn?.caution && (
              <div className="mt-3 flex items-start gap-2 rounded-xl bg-[#E6B4A9]/30 px-3 py-2.5">
                <span className="mt-0.5 shrink-0 rounded-md bg-white px-1.5 py-0.5 text-[10.5px] font-semibold text-rose-600">
                  易错
                </span>
                <p className="text-[12px] leading-relaxed text-rose-700">{mn.caution}</p>
              </div>
            )}

            {/* 联网中 / 无数据兜底 */}
            {mnemonicLoading && (
              <div className="mt-2.5 flex items-center gap-2 rounded-lg bg-slate-50 p-2.5 text-[12px] text-slate-500">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                {hasMnemonic ? '口诀/速记生成中…' : '正在联网查找助记…'}
              </div>
            )}
            {!mnemonicLoading && !hasMnemonic && (
              <div className="mt-2.5 rounded-lg bg-slate-50 p-2.5 text-[12px] text-slate-500">
                该词暂未找到可用的口诀与速记，可以先结合释义和发音记忆。
              </div>
            )}
          </div>
        );
      })()}

      {/* ============ 可拖动 + 可调整大小的学习笔记弹窗（悬浮层，脱离文档流） ============ */}
      {noteOpen && (
        <div
          className="fixed z-[9999] overflow-hidden rounded-xl border border-amber-300 bg-amber-50 shadow-2xl shadow-amber-900/15"
          style={{ left: notePos.x, top: notePos.y, width: noteSize.w, height: noteSize.h }}
        >
          {/* 标题栏（可拖动） */}
          <div
            onMouseDown={handleNoteDragStart}
            className="flex cursor-move items-center justify-between gap-2 bg-amber-100/80 px-3 py-1.5 select-none"
          >
            <div className="flex items-center gap-1.5 text-amber-800">
              <StickyNote className="h-3.5 w-3.5" />
              <span className="text-xs font-semibold tracking-wide">学习笔记</span>
              {/* 正序 / 倒序 切换 */}
              <div className="ml-1 flex items-center overflow-hidden rounded-md border border-amber-300/70 bg-amber-50/60 text-[10.5px] font-medium">
                <button
                  onClick={() => {
                    if (noteOrder !== 'normal') {
                      setNoteContent((c) => c.split('\n').reverse().join('\n'));
                      setNoteOrder('normal');
                    }
                  }}
                  className={`px-1.5 py-0.5 transition ${noteOrder === 'normal' ? 'bg-amber-400/80 text-white' : 'text-amber-700 hover:bg-amber-200/60'}`}
                  title="正序：新内容追加到末尾"
                >正序</button>
                <button
                  onClick={() => {
                    if (noteOrder !== 'reverse') {
                      setNoteContent((c) => c.split('\n').reverse().join('\n'));
                      setNoteOrder('reverse');
                    }
                  }}
                  className={`px-1.5 py-0.5 transition ${noteOrder === 'reverse' ? 'bg-amber-400/80 text-white' : 'text-amber-700 hover:bg-amber-200/60'}`}
                  title="倒序：新内容插到最上面"
                >倒序</button>
              </div>
            </div>
            <div className="flex items-center gap-1">
              <button
                onClick={() => setNoteContent('')}
                title="清空"
                className="rounded p-0.5 text-amber-700/60 hover:bg-amber-200 hover:text-amber-900"
              >
                <Trash2 className="h-3 w-3" />
              </button>
              <button
                onClick={() => setNoteOpen(false)}
                title="关闭"
                className="rounded p-0.5 text-amber-700/60 hover:bg-amber-200 hover:text-amber-900"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          </div>
          {/* 编辑区 */}
          <textarea
            value={noteContent}
            onChange={(e) => setNoteContent(e.target.value)}
            onKeyDown={(e) => {
              if (noteOrder !== 'reverse') return;
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                setNoteContent((c) => '\n' + c);
                const ta = e.currentTarget;
                // 等 React 把新 value 同步进 DOM 后再定位光标
                requestAnimationFrame(() => {
                  requestAnimationFrame(() => {
                    ta.focus();
                    ta.setSelectionRange(0, 0);
                  });
                });
              }
            }}
            placeholder={noteOrder === 'reverse' ? '倒序模式：新内容自动在最上面...' : '在这里记下学习过程中的想法、重点单词、例句...'}
            className="block h-[calc(100%-28px)] w-full resize-none bg-transparent px-3 py-2 text-[21px] leading-relaxed text-slate-800 placeholder:text-amber-700/40 focus:outline-none"
          style={{ fontFamily: "'Times New Roman', Times, serif" }}
            spellCheck={false}
          />
          {/* 右下角 resize 手柄 */}
          <div
            onMouseDown={handleNoteResizeStart}
            className="absolute right-0 bottom-0 h-3 w-3 cursor-se-resize"
            title="拖动调整大小"
          >
            <svg viewBox="0 0 10 10" className="h-full w-full text-amber-500/60">
              <path d="M 1 9 L 9 1 M 5 9 L 9 5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" fill="none" />
            </svg>
          </div>
        </div>
      )}
    </div>
  );
}

/* ========================================================================
 *  单词拼写题目的 UI 组件（内联定义，方便复用）
 *  封装：进度条 + 15秒倒计时环 + 题目区（释义 / 发音按钮） + 输入框 + 提交结果反馈
 * ====================================================================== */
interface SpellingListUIProps {
  words: StudyWord[];
  spellingSubMode: SpellingSubMode;
  answers: string[];
  setAnswers: (index: number, value: string) => void;
  locked: boolean[];
  setLocked: React.Dispatch<React.SetStateAction<boolean[]>>;
  results: (boolean | null)[];
  setResults: React.Dispatch<React.SetStateAction<(boolean | null)[]>>;
  setWrongRecords: React.Dispatch<React.SetStateAction<{ word: StudyWord; userAnswer: string; isTimeout: boolean; isChinese?: boolean; }[]>>;
  perWordTimers: number[];
  currentIndex: number;
  setCurrentIndex: (index: number) => void;
  hintVisible: boolean;
  inputRefs: React.RefObject<(HTMLInputElement | null)[]>;
  onSubmitWord: (index: number) => void;
  onFocusWord: (index: number) => void;
  // 检测到某个单词使用了中文输入法时回调（用于标记该单词判错）
  onChineseInput: (index: number) => void;
  playingUid: string | null;
  onSubmit: () => void;
  stats: { correct: number; wrong: number; timeout: number };
  totalElapsedMs: number;
  formatTotalTime: (ms: number) => string;
}

function SpellingListUI(props: SpellingListUIProps) {
  const {
    words, spellingSubMode, answers, setAnswers, locked, setLocked, results, setResults,
    setWrongRecords, perWordTimers, currentIndex, setCurrentIndex, hintVisible,
    inputRefs, onSubmitWord, onFocusWord, onChineseInput, playingUid, onSubmit, stats,
    totalElapsedMs, formatTotalTime,
  } = props;

  const maxSeconds = 15;

  const hasFocusedRef = useRef<boolean[]>(new Array(words.length).fill(false));

  // 检测到中文（IME 合成）输入时的提示：提醒用户切换为英文输入法
  // 记录触发提示的输入框索引；-1 表示不显示
  const [imeWarnIndex, setImeWarnIndex] = useState<number>(-1);
  const imeWarnTimerRef = useRef<number | null>(null);

  // 弹出「请切换英文输入法」提示，并在数秒后自动消失
  const showImeWarn = (index: number) => {
    setImeWarnIndex(index);
    if (imeWarnTimerRef.current) {
      window.clearTimeout(imeWarnTimerRef.current);
    }
    imeWarnTimerRef.current = window.setTimeout(() => {
      setImeWarnIndex(-1);
    }, 2500);
  };

  const handleInputChange = (index: number, value: string) => {
    if (!locked[index]) {
      // 清洗输入：只保留英文字母、空格及常见半角标点，过滤中文/全角字符。
      // 说明：始终执行清洗（不因合成态而 return），避免标志位卡死导致英文无法输入。
      // 中文/IME 相关内容的最终拦截与提示由 onCompositionEnd 负责。
      const filtered = value.replace(SPELLING_DISALLOWED_RE, '');
      setAnswers(index, filtered);
    }
  };

  const handleInputFocus = (index: number) => {
    if (!locked[index]) {
      setCurrentIndex(index);
      onFocusWord(index);
      
      for (let i = 0; i < index; i++) {
        if (!locked[i]) {
          setLocked((prev) => {
            const next = [...prev];
            next[i] = true;
            return next;
          });
          setResults((prev) => {
            const next = [...prev];
            next[i] = false;
            return next;
          });
          setWrongRecords((prev) => [
            ...prev,
            {
              word: words[i],
              userAnswer: '',
              isTimeout: false,
            },
          ]);
        }
      }
      
      if (spellingSubMode === 'audio-spelling' && !hasFocusedRef.current[index]) {
        hasFocusedRef.current[index] = true;
        const cur = words[index];
        if (cur) {
          setTimeout(() => {
            void playWordAudio(cur.word);
          }, 100);
        }
      }
    }
  };

  const handleKeyDown = (index: number, e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (!locked[index] && answers[index].trim()) {
        onSubmitWord(index);
      }
    }
    
    if (e.key === 'Tab') {
      e.preventDefault();
      const nextIndex = Math.min(index + 1, words.length - 1);
      if (locked[index]) {
        setCurrentIndex(nextIndex);
        requestAnimationFrame(() => {
          inputRefs.current[nextIndex]?.focus();
        });
      }
    }
  };

  return (
    <div className="relative overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-xl">
      <div className="fixed top-20 right-6 z-50 rounded-2xl border border-slate-200 bg-white/95 px-6 py-4 shadow-xl backdrop-blur">
        <div className="flex items-center justify-between gap-8">
          <div className="text-left">
            <p className="text-xs font-medium uppercase tracking-wider text-slate-500">
              当前进度
            </p>
            <p className="font-mono text-lg font-extrabold text-[#234C3F]">
              {currentIndex} / {words.length}
            </p>
          </div>
          <div className="h-8 w-px bg-slate-200" />
          <div className="text-right">
            <p className="text-xs font-medium uppercase tracking-wider text-slate-500">
              总用时
            </p>
            <p className="font-mono text-lg font-extrabold text-[#234C3F]">
              {formatTotalTime(totalElapsedMs)}
            </p>
          </div>
        </div>
        <div className="mt-4 pt-4 border-t border-slate-100">
          <div className="flex items-center justify-between">
            <div className="text-center">
              <p className="text-xs font-medium text-slate-500">正确</p>
              <p className="font-mono text-lg font-bold text-emerald-600">{stats.correct}</p>
            </div>
            <div className="text-center">
              <p className="text-xs font-medium text-slate-500">错误</p>
              <p className="font-mono text-lg font-bold text-[#8B3A2E]">{stats.wrong}</p>
            </div>
            <div className="text-center">
              <p className="text-xs font-medium text-slate-500">准确率</p>
              <p className="font-mono text-lg font-bold text-[#234C3F]">
                {stats.correct + stats.wrong > 0 ? Math.round((stats.correct / (stats.correct + stats.wrong)) * 100) : 0}%
              </p>
            </div>
          </div>
        </div>
      </div>

      <div className="h-1.5 w-full bg-slate-100">
        <div
          className="h-full bg-[#234C3F] transition-all"
          style={{ width: `${(currentIndex / Math.max(1, words.length)) * 100}%` }}
        />
      </div>

      <div className="border-b border-[#C7D5C0] bg-[#E8ECE3] px-6 py-4">
        <div className="flex items-center">
          <div>
            <p className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
              单词拼写模式
            </p>
            <p className="mt-0.5 text-lg font-extrabold tabular-nums text-slate-800">
              共 <span className="text-[#234C3F]">{words.length}</span> 个单词
            </p>
          </div>
        </div>
      </div>

      <div className="divide-y divide-slate-100">
        {words.map((word, index) => {
          const answer = answers[index] || '';
          const isLocked = locked[index];
          const result = results[index];
          const timer = perWordTimers[index] || 0;
          const isCurrent = !isLocked && index === currentIndex;
          const firstLetter = word.word.charAt(0);
          const letterCount = word.word.length;
          const pct = Math.max(0, Math.min(1, timer / maxSeconds));
          const nowCorrect = result === true;
          const nowWrong = result === false;

          return (
            <div
              key={word.uid}
              className={cn(
                'px-6 py-5 transition-all',
                isCurrent ? 'bg-[#E8ECE3]/30' : '',
                isLocked && nowCorrect ? 'bg-emerald-50/30' : '',
                isLocked && nowWrong ? 'bg-[#E6B4A9]/30/30' : ''
              )}
            >
              <div className="flex items-center gap-2 mb-3">
                <span className={cn(
                  'flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[10px] font-extrabold',
                  isCurrent ? 'bg-[#E0E8DF] text-[#234C3F]' :
                  nowCorrect ? 'bg-[#E0E8DF] text-[#234C3F]' :
                  nowWrong ? 'bg-rose-100 text-rose-700' :
                  'bg-slate-100 text-slate-600'
                )}>
                  {index + 1}
                </span>
                <span className="text-xs font-medium text-slate-500">{word.sheetName}</span>
              </div>

              {spellingSubMode === 'meaning-spelling' ? (
                <>
                  <p className="text-lg font-semibold text-slate-800 mb-2">{word.meaning}</p>
                  <div className="flex items-center gap-4 mb-4 text-sm text-slate-600">
                    {isCurrent && timer > 0 && (
                      <div className="relative h-8 w-8 shrink-0">
                        <svg className="h-8 w-8 -rotate-90" viewBox="0 0 36 36">
                          <path
                            d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831"
                            fill="none" stroke="#e2e8f0" strokeWidth="3"
                          />
                          <path
                            d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831"
                            fill="none"
                            stroke={timer <= 3 ? '#f43f5e' : '#4f46e5'}
                            strokeWidth="3"
                            strokeDasharray={`${pct * 100}, 100`}
                            className="transition-all"
                          />
                        </svg>
                        <div className="absolute inset-0 flex items-center justify-center">
                          <span className={cn('text-[10px] font-bold', timer <= 3 ? 'text-[#8B3A2E]' : 'text-slate-800')}>
                            {timer}
                          </span>
                        </div>
                      </div>
                    )}
                    {hintVisible && (
                      <>
                        <span className="inline-flex items-center gap-1.5 rounded-md bg-[#E8ECE3] px-2.5 py-1 text-xs font-mono font-bold text-[#234C3F]">
                          <span>首字母：{firstLetter}</span>
                        </span>
                        <span className="inline-flex items-center gap-1.5 rounded-md bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-600">
                          共 {letterCount} 个字母
                        </span>
                      </>
                    )}
                  </div>
                </>
              ) : (
                <>
                  <div className="flex items-center gap-3 mb-3">
                    {timer > 0 && (
                      <div className="relative h-8 w-8 shrink-0">
                        <svg className="h-8 w-8 -rotate-90" viewBox="0 0 36 36">
                          <path
                            d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831"
                            fill="none" stroke="#e2e8f0" strokeWidth="3"
                          />
                          <path
                            d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831"
                            fill="none"
                            stroke={timer <= 3 ? '#f43f5e' : '#4f46e5'}
                            strokeWidth="3"
                            strokeDasharray={`${pct * 100}, 100`}
                            className="transition-all"
                          />
                        </svg>
                        <div className="absolute inset-0 flex items-center justify-center">
                          <span className={cn('text-[10px] font-bold', timer <= 3 ? 'text-[#8B3A2E]' : 'text-slate-800')}>
                            {timer}
                          </span>
                        </div>
                      </div>
                    )}
                    <button
                      onClick={() => {
                        setCurrentIndex(index);
                        const cur = words[index];
                        if (cur) {
                          void playWordAudio(cur.word);
                        }
                      }}
                      className={cn(
                        'flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition',
                        playingUid === word.uid
                          ? 'bg-[#234C3F] text-white animate-pulse'
                          : 'bg-[#E0E8DF] text-[#234C3F] hover:bg-indigo-200'
                      )}
                      title="点击播放发音"
                    >
                      <Volume2 className="h-4 w-4" />
                    </button>
                    {hintVisible && (
                      <>
                        <span className="inline-flex items-center gap-1.5 rounded-md bg-[#E8ECE3] px-2.5 py-1 text-xs font-mono font-bold text-[#234C3F]">
                          首字母：{firstLetter}
                        </span>
                        <span className="inline-flex items-center gap-1.5 rounded-md bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-600">
                          共 {letterCount} 个字母
                        </span>
                      </>
                    )}
                  </div>
                </>
              )}

              <div className="relative">
                <input
                  ref={(el) => { inputRefs.current[index] = el; }}
                  type="text"
                  value={answer}
                  disabled={isLocked}
                  onChange={(e) => handleInputChange(index, e.target.value)}
                  onFocus={() => handleInputFocus(index)}
                  onKeyDown={(e) => handleKeyDown(index, e)}
                  onCompositionStart={() => {
                    // IME 合成一开始（在中文输入法下敲下第一个字母就会触发），
                    // 立即判定该单词使用了中文输入法：标记为错误 + 弹出「请切换英文输入法」提示。
                    // 这样哪怕只在中文输入法下输入一个字母，也会按错误计算。
                    if (locked[index]) return;
                    onChineseInput(index);
                    showImeWarn(index);
                  }}
                  onCompositionEnd={() => {
                    // 合成结束再兜底标记一次（防止某些输入法不触发 start）。
                    // 此处不撤销输入内容（允许保留），核对时一律判为错误。
                    if (locked[index]) return;
                    onChineseInput(index);
                    showImeWarn(index);
                  }}
                  onPaste={(e) => {
                    // 禁止粘贴，只能一个一个字母手动输入
                    e.preventDefault();
                  }}
                  onCopy={(e) => {
                    // 禁止复制
                    e.preventDefault();
                  }}
                  onDrop={(e) => {
                    // 禁止拖拽文本进入输入框
                    e.preventDefault();
                  }}
                  inputMode="text"
                  lang="en"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  placeholder={isLocked ? '' : '输入单词...'}
                  className={cn(
                    'w-full rounded-xl border px-4 py-3 font-mono text-base font-semibold outline-none transition-all',
                    isLocked
                      ? nowCorrect
                        ? 'border-[#C7D5C0] bg-emerald-50 text-emerald-800'
                        : 'border-rose-300 bg-[#E6B4A9]/30 text-rose-800'
                      : isCurrent
                        ? 'border-[#5A6B60] bg-white focus:border-[#234C3F] focus:ring-2 focus:ring-indigo-100'
                        : 'border-slate-200 bg-slate-50/50 text-slate-800'
                  )}
                />
                {isLocked && (
                  <div className={cn(
                    'absolute right-3 top-1/2 -translate-y-1/2 flex h-6 w-6 items-center justify-center rounded-full text-white',
                    nowCorrect ? 'bg-emerald-500' : 'bg-[#E6B4A9]/300'
                  )}>
                    {nowCorrect ? <Check className="h-4 w-4" /> : <X className="h-4 w-4" />}
                  </div>
                )}
              </div>

              {imeWarnIndex === index && !isLocked && (
                <div className="mt-2 flex items-center gap-1.5 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-700">
                  <span>⚠️</span>
                  <span>检测到中文输入法，请切换为英文输入法！本词已判为错误。</span>
                </div>
              )}

              {isLocked && nowWrong && (
                <div className="mt-3 rounded-xl border border-[#E6B4A9] bg-[#E6B4A9]/30/60 p-3">
                  <div className="flex items-start gap-2 text-sm">
                    <span className="text-xs font-medium text-[#8B3A2E]">正确答案：</span>
                    <span className="font-mono font-extrabold text-slate-800">{word.word}</span>
                    {answer && (
                      <>
                        <span className="text-slate-400">·</span>
                        <span className="font-mono text-rose-600 line-through">你的答案：{answer}</span>
                      </>
                    )}
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>

      <div className="border-t border-[#C7D5C0] bg-[#E8ECE3] px-6 py-4">
        <button
          onClick={onSubmit}
          className="w-full flex items-center justify-center gap-2 rounded-2xl bg-[#234C3F] px-6 py-3 text-base font-bold text-white shadow-lg shadow-[#C7D5C0] transition-all hover:shadow-xl hover:shadow-[#C7D5C0] active:translate-y-0.5"
        >
          <Send className="h-5 w-5" />
          提交答案
        </button>
      </div>
    </div>
  );
}
