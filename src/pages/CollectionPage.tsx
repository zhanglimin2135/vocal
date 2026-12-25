/**
 * 生词整理页面
 *   首页固定词表下的入口；支持用户手动输入单词/词组（/ 或换行分隔），
 *   自动抓取发音与释义后存为一个单元；可追加到上一单元或新建单元。
 *
 *   单元内：
 *     - 生词本样式（序号 / 单词 / 发音 / 释义 / 删除 / 一键复制本单元）
 *     - 看词识意（识别背诵计时弹窗）
 *     - 听音辨义（听音辨义计时弹窗）
 *
 *   总量上限 500 词；450 / 480 / 500 时弹窗提示。
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowLeft, Plus, Sparkles, Copy, Download, Trash2, Volume2, BookOpen, SpellCheck, Headphones,
  AlertTriangle, BookMarked, Check, Timer, ChevronDown, ChevronUp, Loader2, X,
} from 'lucide-react';
import * as XLSX from 'xlsx';
import { useAppStore } from '@/store/appStore';
import { playWordAudio } from '@/utils/audioUtils';
import { lookupBatch, youdaoVoice, type LookupResult } from '@/utils/wordLookup';
import {
  loadUnits, saveUnits, totalWordCount, appendOrCreate, formatTimestamp,
  type CollectionUnit, type WordEntry, COLLECTION_LIMIT,
} from '@/utils/wordCollection';
import ReciteQuiz, { type QuizWord } from '@/components/ReciteQuiz';
import { cn, canUseForcedFullscreen, generateId } from '@/lib/utils';
import type { StudyWord, SpellingFlow } from '@/types';

/** 把原始输入拆成数组（支持 '/' '、' '，' 和换行分隔） */
function splitInput(raw: string): string[] {
  return raw
    .split(/[\/、，,；;\n\r]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** 剪贴板写文本（失败走 execCommand 兜底） */
function copyText(text: string): Promise<boolean> {
  const fallback = (s: string) => {
    try {
      const ta = document.createElement('textarea');
      ta.value = s; ta.style.position = 'fixed'; ta.style.top = '-1000px';
      document.body.appendChild(ta); ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch { return false; }
  };
  if (navigator.clipboard?.writeText) {
    return navigator.clipboard.writeText(text).then(() => true).catch(() => fallback(text));
  }
  return Promise.resolve(fallback(text));
}

/** 清洗单元格内容：去掉制表符与换行，避免粘贴到表格时列错位/断行 */
function cellText(s: string | undefined | null): string {
  return String(s ?? '').replace(/[\t\r\n]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
}

/** 单词行：序号 / 单词 / 释义 三列，Tab 分隔 → 粘贴到 Excel/WPS 各占一格 */
function wordRow(idx: number, w: WordEntry): string {
  const meaning = w.pos ? `${w.pos} ${w.meaning}` : w.meaning;
  return [String(idx), cellText(w.word), cellText(meaning)].join('\t');
}

/** 生成单元的复制文本（和听力精听一致） */
function buildUnitCopy(unit: CollectionUnit): string {
  const lines: string[] = [cellText(unit.name)];
  for (let i = 0; i < unit.words.length; i++) {
    lines.push(wordRow(i + 1, unit.words[i]));
  }
  return lines.join('\n');
}

/** 生成所有单元的复制文本 */
function buildAllCopy(units: CollectionUnit[]): string {
  const lines: string[] = [];
  let globalIdx = 0;
  for (const u of units) {
    lines.push(cellText(u.name));
    for (const w of u.words) {
      globalIdx++;
      lines.push(wordRow(globalIdx, w));
    }
  }
  return lines.join('\n');
}

/** 把所有单元导出 xlsx：两个 sheet——「全表」和按单元拆分 */
function exportXlsx(units: CollectionUnit[]) {
  const wb = XLSX.utils.book_new();
  const allRows: string[][] = [];
  let globalIdx = 0;
  allRows.push(['序号', '单词', '释义']);
  for (const u of units) {
    allRows.push([u.name, formatTimestamp(u.createdAt)]);
    for (const w of u.words) {
      globalIdx++;
      allRows.push([String(globalIdx), w.word, w.pos ? `${w.pos} ${w.meaning}` : w.meaning]);
    }
  }
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(allRows), '全表');
  for (const u of units) {
    const rows = [
      ['序号', '单词', '释义'],
      ...u.words.map((w, i) => [String(i + 1), w.word, w.pos ? `${w.pos} ${w.meaning}` : w.meaning]),
    ];
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), u.name.slice(0, 28));
  }
  const stamp = formatTimestamp(Date.now()).replace(/[: ]/g, '-');
  XLSX.writeFile(wb, `生词整理-${stamp}.xlsx`);
}

export default function CollectionPage() {
  const navigate = useNavigate();
  const hydrate = useAppStore((s) => s.hydrate);

  const [units, setUnits] = useState<CollectionUnit[]>(() => loadUnits());
  const [inputOpen, setInputOpen] = useState(false);
  const [inputRaw, setInputRaw] = useState('');
  const [loading, setLoading] = useState(false);
  const [progress, setProgress] = useState({ done: 0, total: 0, current: '' });
  const [parsedBatch, setParsedBatch] = useState<LookupResult[] | null>(null);
  const [showConfirm, setShowConfirm] = useState(false);
  const [modeConfirm, setModeConfirm] = useState<'append' | 'new' | 'pick'>('new');
  const [targetUnitId, setTargetUnitId] = useState<string>('');
  const [nameHint, setNameHint] = useState('真题2026');
  const [limitPopup, setLimitPopup] = useState<null | { total: number; threshold: number; atLimit: boolean; overflow: boolean }>(null);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [toast, setToast] = useState('');
  const toastTimer = useRef<number | null>(null);

  const [quiz, setQuiz] = useState<null | { unitId: string; mode: 'word-meaning' | 'meaning-word'; seconds: number; title: string }>(null);
  const [quizPick, setQuizPick] = useState<null | { unitId: string; mode: 'word-meaning' | 'meaning-word'; title: string }>(null);
  /* 释义拼写：先选范围（整体拼写 / 随机抽测），再进入学习页 */
  const [spellPick, setSpellPick] = useState<null | { unitId: string; title: string }>(null);
  const [spellCount, setSpellCount] = useState('');
  const [spellErr, setSpellErr] = useState('');

  const totalCount = useMemo(() => totalWordCount(units), [units]);

  useEffect(() => { hydrate(); }, [hydrate]);
  useEffect(() => { saveUnits(units); }, [units]);

  const showToast = (msg: string) => {
    setToast(msg);
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(''), 1600);
  };

  /** 单元内单词发音：走 playWordAudio，带口音偏好，内部自动停掉上一次播放 */
  const playAudio = (_url: string, word: string, accent: 'us' | 'uk' = 'us') => {
    if (!word) return;
    void playWordAudio(word, accent);
  };

  // ====== 输入 → 抓取 → 确认 ======
  const startImport = async () => {
    const words = splitInput(inputRaw);
    if (words.length === 0) { showToast('请输入至少一个单词'); return; }
    if (words.length > 120) { showToast('单次建议不超过 120 个，以免抓取过慢'); }

    setLoading(true);
    setProgress({ done: 0, total: words.length, current: '' });
    try {
      const results = await lookupBatch(words, (done, total, cur) => {
        setProgress({ done, total, current: cur });
      });
      setParsedBatch(results);
      if (results.length === 0) {
        showToast('未抓取到任何释义，请检查网络');
      }
    } finally {
      setLoading(false);
    }
  };

  const confirmImport = async () => {
    if (!parsedBatch || parsedBatch.length === 0) return;
    // pick 模式需要先选一个目标单元
    if (modeConfirm === 'pick' && !targetUnitId) { showToast('请先选择一个已有单元'); return; }
    // 计算两种模式下的数量，判断是否超限
    const current = totalWordCount(units);
    // 目标单元（pick）或 上一单元（append）去重后 room
    const target = modeConfirm === 'pick'
      ? units.find((u) => u.id === targetUnitId)
      : modeConfirm === 'append' && units.length > 0
        ? units[0]
        : null;
    const targetWords = target ? target.words.map((w) => w.word.toLowerCase()) : [];
    const deduped = parsedBatch.filter((w) => !targetWords.includes(w.word.toLowerCase()));
    const room = Math.max(0, COLLECTION_LIMIT - current);
    const take = deduped.slice(0, room);
    const overflow = take.length < deduped.length;
    const newTotal = current + take.length;

    const updated = appendOrCreate(units, parsedBatch, {
      mode: modeConfirm,
      nameHint,
      targetUnitId: modeConfirm === 'pick' ? targetUnitId : undefined,
    });
    setUnits(updated.next);

    // 清零
    setInputRaw('');
    setParsedBatch(null);
    setShowConfirm(false);
    setTargetUnitId('');
    setInputOpen(false);

    // 上限提示（达到阈值就弹）
    if (newTotal >= 500 || updated.atLimit) {
      setLimitPopup({ total: updated.next.reduce((s, u) => s + u.words.length, 0), threshold: 500, atLimit: true, overflow });
    } else if (newTotal >= 480) {
      setLimitPopup({ total: newTotal, threshold: 480, atLimit: false, overflow });
    } else if (newTotal >= 450) {
      setLimitPopup({ total: newTotal, threshold: 450, atLimit: false, overflow });
    }

    showToast(updated.added > 0 ? `已加入 ${updated.added} 词` : '这些词都已在上一单元里');
  };

  // ====== 单元操作 ======
  const deleteUnit = (id: string) => {
    setUnits((us) => us.filter((u) => u.id !== id));
    showToast('单元已删除');
  };

  const deleteWord = (unitId: string, wordIdx: number) => {
    setUnits((us) => us.map((u) => u.id !== unitId ? u : { ...u, words: u.words.filter((_, i) => i !== wordIdx) }));
  };

  const deleteAllUnits = () => {
    setUnits([]);
    setExpanded({});
    setConfirmClearAll(false);
    showToast('全部单元已删除');
  };

  const copyUnit = async (u: CollectionUnit) => {
    const ok = await copyText(buildUnitCopy(u));
    showToast(ok ? `已复制「${u.name}」` : '复制失败，请手动选择');
  };

  const copyAll = async () => {
    const ok = await copyText(buildAllCopy(units));
    showToast(ok ? '全部单元已复制' : '复制失败，请手动选择');
  };

  const exportAll = () => {
    if (units.length === 0) { showToast('还没有单元'); return; }
    exportXlsx(units);
  };

  const toggleExpand = (id: string) => setExpanded((e) => ({ ...e, [id]: !e[id] }));

  const openQuiz = (u: CollectionUnit, mode: 'word-meaning' | 'meaning-word') => {
    if (u.words.length === 0) { showToast('单元里还没有单词'); return; }
    setQuizPick({ unitId: u.id, mode, title: u.name });
  };

  /** 打开「释义拼写」范围选择弹窗 */
  const openSpell = (u: CollectionUnit) => {
    if (u.words.length === 0) { showToast('单元里还没有单词'); return; }
    setSpellPick({ unitId: u.id, title: u.name });
    setSpellCount('');
    setSpellErr('');
  };

  /** 校验并进入学习页（释义拼写，与固定词表的单词拼写规则一致） */
  const goSpell = (flow: SpellingFlow, count?: number) => {
    if (!spellPick) return;
    const unit = units.find((u) => u.id === spellPick.unitId);
    if (!unit || unit.words.length === 0) { showToast('单元里还没有单词'); return; }
    const total = unit.words.length;
    let quizCount: number | undefined;
    if (flow === 'random') {
      const n = Number(count);
      if (!Number.isFinite(n) || !Number.isInteger(n) || n < 5) { setSpellErr('最少 5 个'); return; }
      if (n > total) { setSpellErr(`最多 ${total} 个`); return; }
      quizCount = n;
    }
    const setStudyConfig = useAppStore.getState().setStudyConfig;
    setStudyConfig({
      selectedSheetIds: [],
      mode: 'spelling',
      lookSubMode: undefined,
      spellingSubMode: 'meaning-spelling',
      spellingFlow: flow,
      spellingQuizCount: quizCount,
    });
    const words: StudyWord[] = unit.words.map((w) => ({
      word: w.word,
      meaning: w.meaning,
      phonetic: w.usPhonetic || w.ukPhonetic || undefined,
      uid: generateId(),
      sheetName: unit.name,
    }));
    setSpellPick(null);
    if (canUseForcedFullscreen() && !document.fullscreenElement) {
      void document.documentElement.requestFullscreen().catch(() => {});
    }
    navigate('/study', {
      state: { source: 'collection', title: unit.name, mode: 'spelling', subMode: 'meaning-spelling', words },
    });
  };

  const currentUnit = quiz ? units.find((u) => u.id === quiz.unitId) : null;
  // 用 useMemo 固定 words 引用：ReciteQuiz 内部据此只乱序一次，不会每次渲染重排
  const quizWords: QuizWord[] = useMemo(
    () => currentUnit?.words.map((w) => ({
      word: w.word,
      uk: w.uk, us: w.us, ukPhonetic: w.ukPhonetic, usPhonetic: w.usPhonetic, meaning: w.meaning,
    })) ?? [],
    [currentUnit],
  );

  return (
    <div className="mx-auto min-h-screen max-w-5xl px-5 py-7">
      {/* 顶部返回 + 批量按钮 */}
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <button onClick={() => navigate('/')} className="inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-800">
          <ArrowLeft className="h-4 w-4" /> 返回首页
        </button>
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => setInputOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#234C3F] px-4 py-1.5 text-xs font-bold text-white shadow-sm transition hover:brightness-105"
          >
            <Plus className="h-3.5 w-3.5" /> 添加单词
          </button>
          <button
            onClick={copyAll}
            disabled={units.length === 0}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[#C7D5C0] bg-[#E8ECE3] px-3.5 py-1.5 text-xs font-semibold text-[#234C3F] transition hover:bg-[#E0E8DF] disabled:opacity-40"
          >
            <Copy className="h-3.5 w-3.5" /> 一键复制全部单元
          </button>
          <button
            onClick={exportAll}
            disabled={units.length === 0}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#234C3F] px-3.5 py-1.5 text-xs font-semibold text-white shadow-sm transition hover:brightness-105 disabled:opacity-40"
          >
            <Download className="h-3.5 w-3.5" /> 导出词表（xlsx）
          </button>
          <button
            onClick={() => setConfirmClearAll(true)}
            disabled={units.length === 0}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[#E6B4A9] bg-[#E6B4A9]/30 px-3.5 py-1.5 text-xs font-semibold text-rose-600 transition hover:bg-rose-100 disabled:opacity-40"
          >
            <Trash2 className="h-3.5 w-3.5" /> 删除全部单元
          </button>
        </div>
      </div>

      {/* 标题 + 统计 */}
      <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold text-slate-900">
            <BookMarked className="h-6 w-6 text-[#234C3F]" />
            生词整理
          </h1>
          <p className="mt-1 text-sm text-slate-500">
            共 <b className="text-slate-700">{units.length}</b> 单元 ·
            <b className="text-slate-700"> {totalCount}</b> 词
            <span className="ml-2 text-slate-400">（上限 {COLLECTION_LIMIT}）</span>
          </p>
        </div>
      </div>

      {/* 输入弹窗：点「添加单词」后打开 */}
      {inputOpen && (
        <div className="fixed inset-0 z-[2147483647] flex items-center justify-center bg-slate-900/55 p-4 backdrop-blur-sm">
          <div className="flex max-h-[88vh] w-full max-w-xl flex-col overflow-hidden rounded-3xl bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-100 px-6 py-4">
              <h3 className="flex items-center gap-2 text-base font-bold text-slate-900">
                <Sparkles className="h-4 w-4 text-violet-500" />
                添加单词
              </h3>
              <button onClick={() => setInputOpen(false)} className="rounded-full p-1 text-slate-400 hover:bg-slate-100"><X className="h-5 w-5" /></button>
            </div>

            <div className="min-h-0 flex-1 overflow-auto px-6 py-4">
              <label className="mb-2 block text-xs font-semibold text-slate-600">
                输入单词 / 词组（每行一个，或用 / 、 ， 分隔）
              </label>
              <textarea
                autoFocus
                value={inputRaw}
                onChange={(e) => setInputRaw(e.target.value)}
                placeholder={'legacy\nambiguous  /  take into account\n换句话说，也就是说'}
                rows={8}
                className="w-full resize-none rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-sm text-slate-800 outline-none transition focus:border-[#C7D5C0] focus:bg-white focus:ring-2 focus:ring-violet-100"
              />
              <div className="mt-2 text-xs text-slate-500">
                {splitInput(inputRaw).length > 0 && `共 ${splitInput(inputRaw).length} 个待抓取`}
                {loading && progress.total > 0 && ` · 抓取中 ${progress.done}/${progress.total}（${progress.current || '…'}）`}
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-slate-100 bg-slate-50/60 px-6 py-4">
              <button
                onClick={() => setInputOpen(false)}
                className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-500 transition hover:bg-slate-50"
              >
                取消
              </button>
              <button
                onClick={startImport}
                disabled={loading || splitInput(inputRaw).length === 0}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#234C3F] px-5 py-2 text-sm font-bold text-white shadow-sm transition hover:brightness-105 disabled:opacity-50"
              >
                {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
                完成输入
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 单元列表 */}
      {units.length === 0 ? (
        <div className="mt-8 rounded-2xl border border-dashed border-slate-300 bg-white/60 p-10 text-center">
          <BookMarked className="mx-auto mb-3 h-10 w-10 text-slate-300" />
          <p className="text-sm text-slate-400">还没有任何单元，点右上角「添加单词」开始整理吧</p>
        </div>
      ) : (
        <div className="mt-8 space-y-5">
          {units.map((u) => (
            <UnitCard
              key={u.id}
              unit={u}
              expanded={!!expanded[u.id]}
              onToggle={() => toggleExpand(u.id)}
              onDeleteUnit={() => deleteUnit(u.id)}
              onDeleteWord={(idx) => deleteWord(u.id, idx)}
              onCopy={() => copyUnit(u)}
              onPlay={(url, w, accent) => playAudio(url, w, accent)}
              onQuiz={(m) => openQuiz(u, m)}
              onSpell={() => openSpell(u)}
              cloze={u.source === 'cloze'}
            />
          ))}
        </div>
      )}

      {/* 抓取完成后 —— 确认弹窗（选择「新单元」还是「追加到上一单元」） */}
      {parsedBatch && parsedBatch.length > 0 && (
        <div className="fixed inset-0 z-[2147483647] flex items-center justify-center bg-slate-900/55 p-4 backdrop-blur-sm">
          <div className="w-full max-w-2xl rounded-3xl bg-white p-6 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="flex items-center gap-2 text-base font-bold text-slate-900">
                <Sparkles className="h-4 w-4 text-white" />
                抓到 {parsedBatch.length} 个单词，加入到哪里？
              </h3>
              <button onClick={() => { setParsedBatch(null); }} className="rounded-full p-1 text-slate-400 hover:bg-slate-100"><X className="h-5 w-5" /></button>
            </div>

            <div className="mt-4 max-h-48 overflow-auto rounded-xl border border-slate-200 p-3 text-xs">
              {parsedBatch.slice(0, 20).map((w, i) => (
                <div key={i} className="flex gap-2 border-b border-slate-100 py-1 last:border-b-0">
                  <span className="w-28 shrink-0 font-semibold text-slate-800">{w.word}</span>
                  <span className="text-slate-500">{w.meaning || '—（未释义）'}</span>
                </div>
              ))}
              {parsedBatch.length > 20 && <div className="mt-1 text-slate-400">… 还有 {parsedBatch.length - 20} 个</div>}
            </div>

            <div className="mt-4 space-y-2">
              <label className="text-xs font-semibold text-slate-600">保存方式</label>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <button
                  onClick={() => { setModeConfirm('new'); setShowConfirm(true); }}
                  className="rounded-xl border border-[#C7D5C0] bg-[#E8ECE3] p-3 text-left hover:bg-[#E0E8DF]"
                >
                  <div className="text-sm font-bold text-[#234C3F]">✦ 添加为新单元</div>
                  <div className="mt-1 text-[11px] text-white">单元名 = 手动文字 + 添加时间（月日）</div>
                </button>
                <button
                  onClick={() => { setModeConfirm('pick'); setTargetUnitId(''); setShowConfirm(true); }}
                  disabled={units.length === 0}
                  className="rounded-xl border border-slate-200 bg-white p-3 text-left hover:bg-slate-50 disabled:opacity-40"
                >
                  <div className="text-sm font-bold text-slate-700">📂 选择已有词表</div>
                  <div className="mt-1 text-[11px] text-slate-400">从现有单元中选一个追加进去</div>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 选择已有词表 —— 单元列表 */}
      {showConfirm && modeConfirm === 'pick' && (
        <div className="fixed inset-0 z-[2147483647] flex items-center justify-center bg-slate-900/55 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl bg-white p-5 shadow-2xl">
            <h4 className="text-sm font-bold text-slate-900">选择要追加到的单元</h4>
            <div className="mt-3 max-h-64 space-y-1 overflow-auto rounded-xl border border-slate-200 bg-slate-50 p-2">
              {units.map((u) => (
                <button
                  key={u.id}
                  onClick={() => setTargetUnitId(u.id)}
                  className={cn(
                    'flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-sm transition',
                    targetUnitId === u.id
                      ? 'bg-[#E8ECE3] text-[#234C3F] ring-1 ring-[#9CA961]'
                      : 'bg-white text-slate-700 hover:bg-slate-100',
                  )}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    {targetUnitId === u.id && <Check className="h-4 w-4 shrink-0 text-[#234C3F]" />}
                    <span className="truncate font-semibold">{u.name}</span>
                  </span>
                  <span className="ml-2 shrink-0 rounded-full bg-slate-100 px-2 py-0.5 text-[11px] text-slate-500">
                    {u.words.length} 词
                  </span>
                </button>
              ))}
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <button onClick={() => { setShowConfirm(false); setTargetUnitId(''); }} className="rounded-xl border border-slate-200 px-4 py-1.5 text-xs font-semibold text-slate-500 hover:bg-slate-50">取消</button>
              <button
                onClick={() => confirmImport()}
                disabled={!targetUnitId}
                className="rounded-xl bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white enabled:hover:brightness-95 disabled:opacity-40"
              >确认追加</button>
            </div>
          </div>
        </div>
      )}

      {/* 新单元命名 */}
      {showConfirm && modeConfirm === 'new' && (
        <div className="fixed inset-0 z-[2147483647] flex items-center justify-center bg-slate-900/55 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl bg-white p-5 shadow-2xl">
            <h4 className="text-sm font-bold text-slate-900">新单元命名</h4>
            <p className="mt-1 text-xs text-slate-500">
              命名规则：手动文字 + 添加时间（月日，自动追加）。<br />
              例如「真题2026 · 11-18」
            </p>
            <input
              value={nameHint}
              onChange={(e) => setNameHint(e.target.value)}
              placeholder="真题2026 / 或其他出处"
              className="mt-3 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm outline-none focus:border-[#5A6B60] focus:bg-white focus:ring-2 focus:ring-indigo-100"
            />
            <div className="mt-4 flex justify-end gap-2">
              <button onClick={() => setShowConfirm(false)} className="rounded-xl border border-slate-200 px-4 py-1.5 text-xs font-semibold text-slate-500 hover:bg-slate-50">取消</button>
              <button onClick={() => confirmImport()} className="rounded-xl bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-[#E8ECE3]0">确认添加</button>
            </div>
          </div>
        </div>
      )}

      {/* 上限提示 */}
      {limitPopup && (
        <div className="fixed inset-0 z-[2147483647] flex items-center justify-center bg-slate-900/55 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl">
            <div className="flex items-center gap-2 text-amber-600">
              <AlertTriangle className="h-5 w-5" />
              <h4 className="text-sm font-bold">
                {limitPopup.atLimit ? '单词上限已达到' : `单词数量达到 ${limitPopup.threshold}`}
              </h4>
            </div>
            <p className="mt-2 text-sm leading-relaxed text-slate-600">
              生词整理总共 <b>{COLLECTION_LIMIT}</b> 词上限。
              当前已使用 <b>{limitPopup.total}</b> 词
              {limitPopup.atLimit ? '，新单词将不再能继续加入。' : `，再加入 ${COLLECTION_LIMIT - limitPopup.total} 词即满。`}
            </p>
            <p className="mt-2 text-xs text-slate-500">
              建议：点页面顶部「一键复制全部单元」或「导出词表（xlsx）」把当前所有单元保存到本地，再回到首页清除生词整理。
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <button
                onClick={() => { copyAll(); setLimitPopup(null); }}
                className="rounded-xl border border-[#C7D5C0] bg-[#E8ECE3] px-4 py-1.5 text-xs font-semibold text-[#234C3F] hover:bg-[#E0E8DF]"
              >
                一键复制全部
              </button>
              <button
                onClick={() => { exportAll(); setLimitPopup(null); }}
                className="rounded-xl bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-[#E8ECE3]0"
              >
                导出词表
              </button>
              <button
                onClick={() => setLimitPopup(null)}
                className="rounded-xl border border-slate-200 px-4 py-1.5 text-xs font-semibold text-slate-500 hover:bg-slate-50"
              >
                我知道了
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 删除全部单元确认 */}
      {confirmClearAll && (
        <div className="fixed inset-0 z-[2147483647] flex items-center justify-center bg-slate-900/55 p-4 backdrop-blur-sm">
          <div className="w-full max-w-sm rounded-2xl bg-white p-5 shadow-2xl">
            <h4 className="flex items-center gap-2 text-sm font-bold text-slate-900">
              <AlertTriangle className="h-4 w-4 text-[#8B3A2E]" />
              删除全部单元？
            </h4>
            <p className="mt-2 text-xs leading-relaxed text-slate-500">
              将删除当前全部 {units.length} 个单元、共 {totalCount} 个单词，此操作不可恢复。
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <button onClick={() => setConfirmClearAll(false)} className="rounded-xl border border-slate-200 px-4 py-1.5 text-xs font-semibold text-slate-500 hover:bg-slate-50">取消</button>
              <button onClick={deleteAllUnits} className="rounded-xl bg-rose-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-[#E6B4A9]/400">确认删除</button>
            </div>
          </div>
        </div>
      )}

      {/* 计时秒数选择弹窗（与词表计时背诵一致） */}
      {quizPick && (
        <div className="fixed inset-0 z-[2147483647] flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-md">
          <div className="w-full max-w-md overflow-hidden rounded-3xl bg-white shadow-2xl">
            <div className="flex items-start gap-3 border-b border-[#C7D5C0] bg-[#E8ECE3] px-6 py-5">
              <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-[#234C3F] text-white shadow-lg shadow-[#C7D5C0]">
                <Timer className="h-6 w-6" />
              </div>
              <div className="min-w-0 flex-1 pt-0.5">
                <h3 className="text-lg font-extrabold leading-tight text-slate-900">计时背诵</h3>
                <p className="mt-1 truncate text-[11px] text-[#5A6B60]">{quizPick.title}</p>
              </div>
              <button
                onClick={() => setQuizPick(null)}
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-slate-400 transition hover:bg-white/70 hover:text-slate-600"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-3 px-6 py-5">
              {[
                { sec: 0, label: '无限制', sub: '手动操作' },
                { sec: 7, label: '7', sub: '秒 / 词' },
                { sec: 10, label: '10', sub: '秒 / 词' },
                { sec: 15, label: '15', sub: '秒 / 词' },
              ].map((opt) => (
                <button
                  key={opt.sec}
                  onClick={() => {
                    setQuiz({ unitId: quizPick.unitId, mode: quizPick.mode, seconds: opt.sec, title: quizPick.title });
                    setQuizPick(null);
                  }}
                  className="flex flex-col items-center gap-1 rounded-2xl border-2 border-[#C7D5C0] bg-white py-5 transition-all hover:border-[#234C3F] hover:bg-[#E8ECE3] active:translate-y-0.5"
                >
                  <span className="font-mono text-3xl font-semibold text-[#234C3F]">{opt.label}</span>
                  <span className="text-xs font-medium text-[#5A6B60]">{opt.sub}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* 释义拼写：整体拼写 / 随机抽测（与固定词表单词拼写一致） */}
      {spellPick && (() => {
        const unit = units.find((u) => u.id === spellPick.unitId);
        const total = unit?.words.length || 0;
        return (
          <div className="fixed inset-0 z-[2147483647] flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-md">
            <div className="w-full max-w-md overflow-hidden rounded-3xl bg-white shadow-2xl">
              <div className="flex items-start gap-3 border-b border-[#C7D5C0] bg-[#E8ECE3] px-6 py-5">
                <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-[#234C3F] text-white shadow-lg shadow-sky-200">
                  <SpellCheck className="h-6 w-6" />
                </div>
                <div className="min-w-0 flex-1 pt-0.5">
                  <h3 className="text-lg font-extrabold leading-tight text-slate-900">释义拼写</h3>
                  <p className="mt-1 truncate text-[11px] text-sky-500">{spellPick.title} · 共 {total} 词</p>
                </div>
                <button
                  onClick={() => setSpellPick(null)}
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-slate-400 transition hover:bg-white/70 hover:text-slate-600"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
              <div className="space-y-3 px-6 py-5">
                <button
                  onClick={() => goSpell('all')}
                  className="flex w-full items-center justify-between rounded-2xl border-2 border-slate-200 bg-white px-4 py-3 text-left transition hover:border-[#5A6B60] hover:bg-sky-50 active:translate-y-0.5"
                >
                  <span>
                    <span className="block text-sm font-bold text-slate-800">整体拼写</span>
                    <span className="block text-[11px] text-slate-500">全部 {total} 词，随机乱序检查</span>
                  </span>
                  <span className="text-xs font-semibold text-sky-600">开始</span>
                </button>
                <div className="rounded-2xl border-2 border-slate-200 bg-white px-4 py-3">
                  <div className="flex items-center justify-between">
                    <span>
                      <span className="block text-sm font-bold text-slate-800">随机抽测</span>
                      <span className="block text-[11px] text-slate-500">从全部单词中随机抽取（至少 5 个）</span>
                    </span>
                    <div className="flex items-center gap-2">
                      <input
                        value={spellCount}
                        onChange={(e) => { setSpellCount(e.target.value.replace(/[^\d]/g, '')); setSpellErr(''); }}
                        inputMode="numeric"
                        placeholder="数量"
                        className="w-16 rounded-lg border border-slate-200 px-2 py-1 text-center text-sm outline-none focus:border-sky-400"
                      />
                      <button
                        onClick={() => goSpell('random', Number(spellCount))}
                        className="rounded-full bg-[#234C3F] px-3 py-1.5 text-xs font-bold text-white shadow-sm transition hover:brightness-105 active:translate-y-0.5"
                      >
                        开始
                      </button>
                    </div>
                  </div>
                  {spellErr && <p className="mt-2 text-[11px] text-[#8B3A2E]">{spellErr}</p>}
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* 计时背诵弹窗 */}
      {quiz && (
        <ReciteQuiz
          words={quizWords}
          mode={quiz.mode}
          seconds={quiz.seconds}
          title={quiz.title}
          onClose={() => setQuiz(null)}
        />
      )}

      {/* Toast */}
      {toast && (
        <div className="fixed bottom-8 left-1/2 z-[2147483647] -translate-x-1/2 rounded-full bg-slate-900/90 px-4 py-2 text-xs text-white shadow-lg">
          {toast}
        </div>
      )}
    </div>
  );
}

// =============================
// 单元卡片（子组件）
// =============================

interface UnitCardProps {
  unit: CollectionUnit;
  expanded: boolean;
  onToggle: () => void;
  onDeleteUnit: () => void;
  onDeleteWord: (idx: number) => void;
  onCopy: () => void;
  onPlay: (url: string, word: string, accent?: 'us' | 'uk') => void;
  onQuiz: (mode: 'word-meaning' | 'meaning-word') => void;
  onSpell: () => void;
  cloze: boolean;
}

function UnitCard({ unit, expanded, onToggle, onDeleteUnit, onDeleteWord, onCopy, onPlay, onQuiz, onSpell, cloze }: UnitCardProps) {
  return (
    <div className="overflow-hidden rounded-2xl border border-[#E0E8DF] bg-white shadow-sm">
      {/* 单元头 */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#C7D5C0] bg-[#E8ECE3] px-4 py-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <BookOpen className="h-4 w-4 shrink-0 text-[#234C3F]" />
            <h3 className="truncate text-sm font-bold text-[#234C3F]">{unit.name}</h3>
          </div>
          <div className="mt-0.5 flex items-center gap-2 text-[11px] text-[#5A6B60]">
            <span>共 {unit.words.length} 词</span>
            <span>· {formatTimestamp(unit.createdAt)}</span>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => onQuiz('word-meaning')}
            className="inline-flex items-center gap-1.5 rounded-full bg-white px-4 py-1.5 text-[13px] font-bold text-[#234C3F] border border-[#C7D5C0] transition hover:bg-white/80 active:translate-y-0.5"
          >
            <BookOpen className="h-4 w-4" /> 看词释义
          </button>
          <button
            onClick={() => onQuiz('meaning-word')}
            className="inline-flex items-center gap-1.5 rounded-full bg-white px-4 py-1.5 text-[13px] font-bold text-[#234C3F] border border-[#C7D5C0] transition hover:bg-white/80 active:translate-y-0.5"
          >
            <Headphones className="h-4 w-4" /> 听音辨义
          </button>
          <button
            onClick={onSpell}
            className="inline-flex items-center gap-1.5 rounded-full bg-white px-4 py-1.5 text-[13px] font-bold text-[#234C3F] border border-[#C7D5C0] transition hover:bg-white/80 active:translate-y-0.5"
          >
            <SpellCheck className="h-4 w-4" /> 释义拼写
          </button>
          <button
            onClick={onCopy}
            className="inline-flex items-center gap-1.5 rounded-full border border-[#C7D5C0] bg-white px-4 py-1.5 text-[13px] font-bold text-[#234C3F] transition hover:bg-[#E8ECE3] active:translate-y-0.5"
          >
            <Copy className="h-4 w-4" /> 复制本单元
          </button>
          <button
            onClick={() => {
              if (confirm(`删除整个单元「${unit.name}」？`)) onDeleteUnit();
            }}
            className="flex h-9 w-9 items-center justify-center rounded-full border border-[#C7D5C0] bg-white text-[#8B3A2E] transition hover:bg-[#8B3A2E]/10"
            title="删除单元"
          >
            <Trash2 className="h-4 w-4" />
          </button>
          <button
            onClick={onToggle}
            className="flex h-9 w-9 items-center justify-center rounded-full border border-[#C7D5C0] bg-white text-[#234C3F] transition hover:bg-[#E8ECE3]"
            title={expanded ? '收起' : '展开'}
          >
            {expanded ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
          </button>
        </div>
      </div>

      {/* 列表 */}
      {expanded && (
        <div className="px-4 py-2">
          {unit.words.length === 0 ? (
            <div className="py-6 text-center text-xs text-slate-400">单元里还没有单词</div>
          ) : (
            <div className="divide-y divide-slate-100">
              {unit.words.map((w, i) => (
                <WordRow key={i} idx={i + 1} word={w} onPlay={onPlay} onDelete={() => onDeleteWord(i)} />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function WordRow({ idx, word, onPlay, onDelete }: { idx: number; word: WordEntry; onPlay: (url: string, word: string, accent?: 'us' | 'uk') => void; onDelete: () => void }) {
  return (
    <div className="grid grid-cols-[2rem_minmax(0,8rem)_auto_minmax(0,1fr)_28px] items-center gap-x-1.5 gap-y-1 py-2 text-sm text-left">
      <span className="text-center text-xs font-semibold text-[#234C3F] tabular-nums">{idx}</span>
      <span className="break-words whitespace-normal font-semibold leading-snug text-slate-800">{word.word}</span>
      <span className="inline-flex gap-1">
        {word.us && (
          <button
            onClick={() => onPlay(word.us, word.word, 'us')}
            title="美音"
            className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-1.5 py-0.5 text-[10px] text-slate-500 hover:border-[#5A6B60] hover:text-[#234C3F]"
          >
            <Volume2 className="h-2.5 w-2.5" /> 美
          </button>
        )}
        {word.uk && (
          <button
            onClick={() => onPlay(word.uk, word.word, 'uk')}
            title="英音"
            className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-1.5 py-0.5 text-[10px] text-slate-500 hover:border-[#5A6B60] hover:text-[#234C3F]"
          >
            <Volume2 className="h-2.5 w-2.5" /> 英
          </button>
        )}
        {!word.us && !word.uk && (
          <>
            <button onClick={() => onPlay('', word.word, 'us')} title="美音" className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-1.5 py-0.5 text-[10px] text-slate-500 hover:border-[#5A6B60] hover:text-[#234C3F]">
              <Volume2 className="h-2.5 w-2.5" /> 美
            </button>
            <button onClick={() => onPlay('', word.word, 'uk')} title="英音" className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-1.5 py-0.5 text-[10px] text-slate-500 hover:border-[#5A6B60] hover:text-[#234C3F]">
              <Volume2 className="h-2.5 w-2.5" /> 英
            </button>
          </>
        )}
      </span>
      <span className="text-xs leading-relaxed text-slate-500">
        {word.meaning}
      </span>
      <button onClick={onDelete} title="删除" className="flex h-6 w-6 items-center justify-center rounded-md text-slate-300 hover:bg-[#E6B4A9]/40 hover:text-[#8B3A2E]">
        <Trash2 className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
