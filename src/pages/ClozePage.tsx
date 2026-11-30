/**
 * 阅读填空（Word Blanks）
 *   全屏内嵌本地化后的「单词填空练习」工具（public/cloze/index.html），
 *   工具本身的功能完全照搬参考站，这里只做本站外壳 + 生词导入弹窗。
 *
 *   工具里做题提交后点「加入词表」→ postMessage 把选中的单词发到这里，
 *   弹窗里查音标/释义，可「新建词表」或「合并到已有词表」，写入
 *   首页固定词表「生词整理」（localStorage: vocal_collection_v1），
 *   之后可在生词整理里用拼写模式检查。
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowLeft,
  BookOpen,
  Check,
  ExternalLink,
  Loader2,
  Volume2,
  X,
} from 'lucide-react';
import {
  COLLECTION_LIMIT,
  loadUnits,
  saveUnits,
  totalWordCount,
  type CollectionUnit,
  type WordEntry,
} from '@/utils/wordCollection';
import { lookupBatch, youdaoVoice, type LookupResult } from '@/utils/wordLookup';

const CLOZE_URL = '/cloze/index.html';

function toEntry(w: LookupResult): WordEntry {
  return {
    word: w.word,
    uk: w.uk,
    us: w.us,
    ukPhonetic: w.ukPhonetic,
    usPhonetic: w.usPhonetic,
    meaning: w.meaning,
    pos: w.pos,
  };
}

function play(url: string) {
  if (!url) return;
  const a = new Audio(url);
  a.play().catch(() => {});
}

export default function ClozePage() {
  const navigate = useNavigate();
  const iframeRef = useRef<HTMLIFrameElement>(null);

  /* ---------- 生词导入弹窗 ---------- */
  const [open, setOpen] = useState(false);
  const [words, setWords] = useState<string[]>([]);
  const [articleTitle, setArticleTitle] = useState('');
  const [results, setResults] = useState<LookupResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [progress, setProgress] = useState('');
  const [mode, setMode] = useState<'new' | 'merge'>('new');
  const [newName, setNewName] = useState('');
  const [mergeId, setMergeId] = useState('');
  const [units, setUnits] = useState<CollectionUnit[]>([]);
  const [saved, setSaved] = useState<{ added: number; name: string; overflow: boolean } | null>(null);

  const totalWords = useMemo(() => totalWordCount(units), [units]);

  useEffect(() => {
    const prev = document.title;
    document.title = '阅读填空 · 单词填空练习';
    return () => {
      document.title = prev;
    };
  }, []);

  /* 拆分工具所在的 iframe 发来的单词 */
  useEffect(() => {
    const onMessage = (ev: MessageEvent) => {
      if (ev.origin !== window.location.origin) return;
      const data = ev.data as { type?: string; words?: unknown; title?: unknown };
      if (!data || data.type !== 'vocal-cloze-words') return;
      const list = Array.isArray(data.words)
        ? Array.from(
            new Set(
              (data.words as unknown[])
                .map((w) => String(w || '').trim())
                .filter(Boolean),
            ),
          )
        : [];
      if (!list.length) return;
      startImport(list, String(data.title || '').trim());
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  const startImport = (list: string[], title = '') => {
    const next = list.slice(0, 200);
    setWords(next);
    setResults([]);
    setSaved(null);
    setProgress('');
    setMode('new');
    /* 新词表默认用「添加文章时命名的题目名称」 */
    setArticleTitle(title);
    setNewName(title);
    setMergeId('');
    const current = loadUnits();
    setUnits(current);
    setMergeId(current[0]?.id || '');
    setOpen(true);
    setLoading(true);
    void lookupBatch(next, (done, total, cur) => {
      setProgress(`${done}/${total} · ${cur}`);
    })
      .then((res) => {
        setResults(res);
        setLoading(false);
      })
      .catch(() => {
        setLoading(false);
        setProgress('查询失败，可稍后重试');
      });
  };

  const removeWord = (w: string) => {
    setWords((prev) => prev.filter((x) => x !== w));
    setResults((prev) => prev.filter((x) => x.word !== w));
  };

  const confirmImport = () => {
    const list = results.length
      ? results
      : words.map((w) => ({
          word: w,
          uk: youdaoVoice(w, 1),
          us: youdaoVoice(w, 2),
          ukPhonetic: '',
          usPhonetic: '',
          meaning: '',
          pos: '',
        }));
    if (!list.length) return;

    if (mode === 'new') {
      const name = newName.trim() || articleTitle.trim() || '阅读填空生词';
      const room = Math.max(0, COLLECTION_LIMIT - totalWordCount(units));
      const seen = new Set<string>();
      const fresh: WordEntry[] = [];
      for (const w of list) {
        if (fresh.length >= room) break;
        const key = w.word.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        fresh.push(toEntry(w));
      }
      const unit: CollectionUnit = {
        id: `u_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
        name,
        createdAt: Date.now(),
        words: fresh,
        source: 'cloze',
      };
      const next = [unit, ...units];
      saveUnits(next);
      setUnits(next);
      setSaved({ added: fresh.length, name, overflow: fresh.length < list.length });
      return;
    }

    const target = units.find((u) => u.id === mergeId) || units[0];
    if (!target) {
      setMode('new');
      return;
    }
    const seen = new Set(target.words.map((w) => w.word.toLowerCase()));
    const room = Math.max(0, COLLECTION_LIMIT - totalWordCount(units));
    const fresh: WordEntry[] = [];
    for (const w of list) {
      if (fresh.length >= room) break;
      const key = w.word.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      fresh.push(toEntry(w));
    }
    const next = units.map((u) =>
      u.id === target.id ? { ...u, words: [...u.words, ...fresh], source: 'cloze' as const } : u,
    );
    saveUnits(next);
    setUnits(next);
    setSaved({
      added: fresh.length,
      name: target.name,
      overflow: fresh.length < list.length,
    });
  };

  const reset = () => {
    setOpen(false);
    setSaved(null);
    setWords([]);
    setResults([]);
  };

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-gradient-to-br from-sky-50 via-white to-indigo-50">
      {/* 顶部栏：风格与听/阅读类页面一致 */}
      <div className="z-20 flex-none border-b border-slate-200/80 bg-white/80 backdrop-blur">
        <div className="mx-auto flex max-w-[1440px] items-center gap-3 px-4 py-3">
          <button
            onClick={() => navigate('/')}
            className="inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-sm text-slate-600 transition hover:bg-slate-100"
          >
            <ArrowLeft className="h-4 w-4" />
            返回首页
          </button>
          <span className="inline-flex items-center gap-1.5 rounded-full bg-gradient-to-r from-indigo-600 to-blue-600 px-3 py-1 text-xs font-semibold text-white shadow-sm">
            <BookOpen className="h-3.5 w-3.5" />
            阅读填空
          </span>
          <span className="hidden truncate text-xs text-slate-400 lg:block">
            粘贴文章 → 选字母挖空 → 逐字母填空 → 提交核对 → 加入生词表
          </span>
          <a
            href={CLOZE_URL}
            target="_blank"
            rel="noreferrer"
            className="ml-auto inline-flex shrink-0 items-center gap-1.5 rounded-full border border-indigo-200 bg-white px-3 py-1.5 text-xs font-medium text-indigo-700 shadow-sm transition hover:border-indigo-300 hover:bg-indigo-50"
          >
            <ExternalLink className="h-3.5 w-3.5" />
            在新标签打开
          </a>
        </div>
      </div>

      <div className="mx-auto flex min-h-0 w-full max-w-[1440px] flex-1 flex-col px-4 pb-4 pt-4">
        <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden rounded-3xl border border-slate-200/80 bg-white shadow-[0_10px_40px_-14px_rgba(79,70,229,.18)]">
          <iframe
            ref={iframeRef}
            src={CLOZE_URL}
            title="阅读填空 · 单词填空练习"
            className="block min-h-0 w-full flex-1 border-0"
            allow="autoplay; clipboard-read; clipboard-write"
            referrerPolicy="no-referrer-when-downgrade"
          />
        </div>
      </div>

      {/* ---------- 加入词表弹窗 ---------- */}
      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 px-4 py-6 backdrop-blur-sm">
          <div className="flex max-h-full w-full max-w-2xl flex-col overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-2xl">
            <div className="flex flex-none items-start justify-between gap-3 border-b border-slate-100 px-6 py-4">
              <div>
                <h3 className="flex items-center gap-2 text-base font-bold text-slate-800">
                  <BookOpen className="h-4 w-4 text-indigo-500" />
                  加入生词表
                </h3>
                <p className="mt-1 text-xs text-slate-400">
                  共 {words.length} 个单词 · 导入后可在「生词整理」用拼写模式检查
                </p>
              </div>
              <button
                onClick={reset}
                className="rounded-full p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-slate-600"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4">
              {saved ? (
                <div className="flex flex-col items-center gap-3 py-8 text-center">
                  <span className="inline-flex h-12 w-12 items-center justify-center rounded-full bg-emerald-50 text-emerald-600">
                    <Check className="h-6 w-6" />
                  </span>
                  <p className="text-sm font-semibold text-slate-800">
                    已写入「{saved.name}」，新增 {saved.added} 个单词
                  </p>
                  {saved.overflow && (
                    <p className="text-xs text-amber-600">
                      词表已达 {COLLECTION_LIMIT} 词上限，部分单词未写入
                    </p>
                  )}
                  <div className="mt-2 flex gap-2">
                    <button
                      onClick={() => navigate('/collection')}
                      className="rounded-full bg-gradient-to-r from-indigo-600 to-blue-600 px-4 py-2 text-sm font-semibold text-white shadow-sm transition hover:opacity-90"
                    >
                      去生词整理检查
                    </button>
                    <button
                      onClick={reset}
                      className="rounded-full border border-slate-200 px-4 py-2 text-sm text-slate-600 transition hover:bg-slate-50"
                    >
                      关闭
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  {loading && (
                    <div className="mb-3 flex items-center gap-2 rounded-xl bg-indigo-50/70 px-3 py-2 text-xs text-indigo-600">
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      正在获取音标与释义 {progress}
                    </div>
                  )}
                  <ul className="space-y-2">
                    {words.map((w) => {
                      const r = results.find((x) => x.word.toLowerCase() === w.toLowerCase());
                      return (
                        <li
                          key={w}
                          className="flex items-start gap-3 rounded-xl border border-slate-200/80 bg-slate-50/60 px-3 py-2"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                              <span className="text-sm font-semibold text-slate-800">{w}</span>
                              {r?.usPhonetic && (
                                <span className="text-[11px] text-slate-400">/{r.usPhonetic}/</span>
                              )}
                              {r?.us && (
                                <button
                                  onClick={() => play(r.us)}
                                  title="美音"
                                  className="rounded-full p-0.5 text-indigo-400 transition hover:bg-indigo-50 hover:text-indigo-600"
                                >
                                  <Volume2 className="h-3.5 w-3.5" />
                                </button>
                              )}
                            </div>
                            <p className="mt-0.5 text-xs leading-relaxed text-slate-500">
                              {r?.meaning || (loading ? '查询中…' : '暂无释义')}
                            </p>
                          </div>
                          <button
                            onClick={() => removeWord(w)}
                            className="mt-0.5 rounded-full p-1 text-slate-300 transition hover:bg-slate-200/70 hover:text-slate-500"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </>
              )}
            </div>

            {!saved && (
              <div className="flex-none border-t border-slate-100 bg-slate-50/60 px-6 py-4">
                <div className="flex flex-wrap items-center gap-4 text-sm">
                  <label className="inline-flex cursor-pointer items-center gap-1.5">
                    <input
                      type="radio"
                      checked={mode === 'new'}
                      onChange={() => setMode('new')}
                      className="accent-indigo-600"
                    />
                    新建词表
                  </label>
                  <label
                    className={`inline-flex items-center gap-1.5 ${
                      units.length ? 'cursor-pointer' : 'cursor-not-allowed opacity-50'
                    }`}
                  >
                    <input
                      type="radio"
                      checked={mode === 'merge'}
                      disabled={!units.length}
                      onChange={() => setMode('merge')}
                      className="accent-indigo-600"
                    />
                    合并到已有词表
                  </label>
                </div>

                <div className="mt-3">
                  {mode === 'new' ? (
                    <input
                      value={newName}
                      onChange={(e) => setNewName(e.target.value)}
                      placeholder="新词表名称（默认为文章标题）"
                      className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 outline-none transition focus:border-indigo-400"
                    />
                  ) : (
                    <select
                      value={mergeId}
                      onChange={(e) => setMergeId(e.target.value)}
                      className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 outline-none transition focus:border-indigo-400"
                    >
                      {units.map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.name}（{u.words.length} 词）
                        </option>
                      ))}
                    </select>
                  )}
                  <p className="mt-2 text-[11px] text-slate-400">
                    生词整理共 {totalWords} / {COLLECTION_LIMIT} 词
                  </p>
                </div>

                <div className="mt-4 flex justify-end gap-2">
                  <button
                    onClick={reset}
                    className="rounded-full border border-slate-200 bg-white px-4 py-2 text-sm text-slate-600 transition hover:bg-slate-50"
                  >
                    取消
                  </button>
                  <button
                    onClick={confirmImport}
                    disabled={loading || !words.length}
                    className="inline-flex items-center gap-1.5 rounded-full bg-gradient-to-r from-indigo-600 to-blue-600 px-5 py-2 text-sm font-semibold text-white shadow-sm transition hover:opacity-90 disabled:opacity-50"
                  >
                    <Check className="h-4 w-4" />
                    {mode === 'new' ? '导入为新词表' : '合并到该词表'}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
