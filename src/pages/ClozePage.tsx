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
import { useNavigate, useSearchParams } from 'react-router-dom';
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
import { registerIframe } from '@/utils/clozeApi';
import { cn } from '@/lib/utils';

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

export default function ClozePage({
  embedded = false,
  invisible = false,
  /** embedded 模式下父组件直接传入当前视图（绕过 clozeApi 间接链路） */
  embeddedView,
}: {
  embedded?: boolean;
  invisible?: boolean;
  embeddedView?: { type: string; catId?: string };
}) {
  const navigate = useNavigate();
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [searchParams] = useSearchParams();

  /* clozeView：embedded 模式完全由父组件 props 驱动；独立路由模式从 URL 读 */
  const clozeView: { type: string; catId?: string } = embedded && embeddedView
    ? embeddedView
    : (() => {
        const v = searchParams.get('view');
        const cid = searchParams.get('catId');
        if (cid) return { type: 'cat', catId: cid };
        if (['all', 'done', 'pending', 'star'].includes(v || '')) return { type: v! };
        return { type: 'all' };
      })();

  /* iframe src：embedded 模式用 clozeView 拼参数；独立路由模式用 URL query */
  const iframeSrc = useMemo(() => {
    const sp = new URLSearchParams();
    if (clozeView.catId) sp.set('catId', clozeView.catId);
    else sp.set('view', clozeView.type);
    const qs = sp.toString();
    return CLOZE_URL + (qs ? '?' + qs : '');
  }, [clozeView]);

  /* cloze.html 改分类后通知父页面；UploadPage 首页改 view/catId 后也需要同步到这里 */
  useEffect(() => {
    const handler = (ev: MessageEvent) => {
      if (ev.origin !== window.location.origin) return;
      const data = ev.data as { type?: string; view?: string; catId?: string } | undefined;
      if (!data) return;
      if (data.type === 'vocal-cloze-view-change' && !embedded) {
        // embedded 模式下视图由 props 驱动，不再响应 postMessage
        // （避免和父组件 prop 竞争导致闪烁/延迟）
        setLocalClozeView({
          type: data.catId ? 'cat' : (data.view || 'all'),
          catId: data.catId,
        });
      }
    };
    window.addEventListener('message', handler);
    return () => window.removeEventListener('message', handler);
  }, [embedded]);

  /* ---------- clozeView state（仅独立路由模式用；embedded 模式下完全由 props 驱动） ---------- */
  const [localClozeView, setLocalClozeView] = useState<{ type: string; catId?: string }>(() => {
    const v = searchParams.get('view');
    const cid = searchParams.get('catId');
    if (cid) return { type: 'cat', catId: cid };
    if (['all', 'done', 'pending', 'star'].includes(v || '')) return { type: v! };
    return { type: 'all' };
  });

  /* embedded 模式：clozeView（computed from props）变化时立即 postMessage 给 iframe 切换视图，
     同时 iframe src 也会跟着变（作为 fallback，刷新页面时 URL 参数能记住状态）。
     这样 cloze.html 收到消息 → renderDirectory 切分类，不用等 iframe reload。 */
  useEffect(() => {
    if (!embedded) return;
    const iframe = iframeRef.current;
    if (!iframe?.contentWindow) return;
    try {
      iframe.contentWindow.postMessage(
        { type: 'vocal-cloze-view-change', view: clozeView.catId ? 'cat' : clozeView.type, catId: clozeView.catId || '' },
        window.location.origin
      );
    } catch { /* 忽略 */ }
  }, [embedded, clozeView.type, clozeView.catId]);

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
  const [toast, setToast] = useState('');

  const totalWords = useMemo(() => totalWordCount(units), [units]);

  useEffect(() => {
    const prev = document.title;
    document.title = '阅读填空 · 单词填空练习';
    return () => {
      document.title = prev;
    };
  }, []);

  /* iframe 就绪后向 clozeApi 注册，并立即同步当前 clozeView */
  useEffect(() => {
    const iframe = iframeRef.current;
    if (!iframe) return;
    const syncView = () => {
      // iframe load 完立即同步 clozeView（防止用户在 iframe load 期间就点了分类）
      if (!embedded) return;
      try {
        iframe.contentWindow?.postMessage(
          { type: 'vocal-cloze-view-change', view: clozeView.catId ? 'cat' : clozeView.type, catId: clozeView.catId || '' },
          window.location.origin
        );
      } catch { /* 忽略 */ }
    };
    const onLoad = () => {
      if (!iframe.contentWindow) return;
      const unsub = registerIframe(iframe.contentWindow);
      iframe.dataset._clozeUnsub = String(unsub);
      syncView(); // ← iframe 注册后立即同步一次
    };
    if (iframe.contentWindow) {
      onLoad();
    } else {
      iframe.addEventListener('load', onLoad, { once: true });
    }
    return () => {
      const raw = iframe.dataset._clozeUnsub;
      if (raw) {
        try {
          (window as unknown as Record<string, () => void>)[raw]?.();
        } catch {
          /* 忽略 */
        }
      }
    };
  }, []);

  /* ClozePage embedded：cloze.html renderDirectory/save 后 postMessage vocal-cloze-height
     ClozePage 监听 message → 测量 cloze.html body.scrollHeight → 设 iframe 高度
     没有 ResizeObserver！之前 RO 会无限循环（改 iframe 高度 → 触发 body 变化 → 再改） */
  useEffect(() => {
    if (!embedded) return;
    const iframe = iframeRef.current;
    if (!iframe) return;

    let lastH = 0;
    const setHeight = () => {
      try {
        const doc = iframe.contentDocument;
        if (!doc) return;
        /* body.scrollHeight 在 cloze.html 内切换 view/cat 时能实时反映正确内容高度；
           documentElement.scrollHeight 可能保留上一次渲染的旧值，取较小那个更准确 */
        const bodyH = doc.body.scrollHeight;
        const docElH = doc.documentElement.scrollHeight;
        const contentH = Math.min(bodyH, docElH);
        /* 容器最小一屏高：不够一屏也显示一屏（和 ListeningPage 一致） */
        const iframeTopInView = iframe.getBoundingClientRect().top;
        const oneScreenH = Math.max(600, window.innerHeight - iframeTopInView);
        const h = Math.max(contentH, oneScreenH);
        if (h !== lastH) {
          lastH = h;
          iframe.style.height = h + 'px';
        }
      } catch { /* 跨域忽略 */ }
    };

    const msgHandler = (ev: MessageEvent) => {
      if (ev.origin !== window.location.origin) return;
      const data = ev.data;
      const t = data?.type;
      if (t === 'vocal-cloze-height' || t === 'vocal-cloze-refresh' || t === 'vocal-cloze-sync') {
        setTimeout(setHeight, 50);
        setTimeout(setHeight, 200);
        setTimeout(setHeight, 500);
      } else if (t === 'vocal-cloze-modal-open') {
        /* cloze.html 里的 modal 是 position:fixed（相对于 iframe 视口定位），
           但 iframe 元素可能很长（如 11000+px），modal 会定位到 iframe 中间。
           - 普通 modal（sortModal 等）CSS top:80px，在 iframe 顶部附近 → targetScroll 很小，滚一下就行
           - 密码弹窗 pwOverlay flex center 到 iframe 视口中心 → iframeTop 很大，
             这时候不滚页面（保持用户当前位置），而是 postMessage 让 cloze.html 把密码面板
             定位到对应当前浏览器视口中心的 iframe 内 Y 值 */
        const iframeTop = Number(data.iframeTop || 0);
        const modalH = Number(data.modalH || 500);
        setTimeout(() => {
          try {
            const iframe = iframeRef.current;
            if (!iframe) return;
            const iframeTopInView = iframe.getBoundingClientRect().top;
            const iframeDocY = window.scrollY + iframeTopInView;
            const modalDocY = iframeDocY + iframeTop;
            const targetScroll = Math.max(0, modalDocY - window.innerHeight / 2 + modalH / 2);

            if (targetScroll < window.innerHeight / 2 && modalH < 300 && iframeTop < 100) {
              // 密码弹窗（pwOverlay）：不滚页面，让 cloze.html 自己定位 pwPanel
              // 识别特征：modalH 在 200-300px（密码面板高度）+ iframeTop 很小（pwPanel 在 pwOverlay 顶部）
              const viewportCenterY = window.innerHeight / 2;
              const pwPanelCenterInIframe = viewportCenterY - iframeTopInView;
              const pwPanelTopInIframe = pwPanelCenterInIframe - modalH / 2;
              try {
                iframe.contentWindow?.postMessage(
                  { type: 'vocal-cloze-pw-position', targetTop: pwPanelTopInIframe },
                  window.location.origin
                );
              } catch { /* 跨域忽略 */ }
            } else if (targetScroll < window.innerHeight / 2) {
              // 普通 modal：滚到 targetScroll（值很小，页面几乎不动）
              window.scrollTo({ top: targetScroll, behavior: 'auto' });
              setTimeout(() => window.scrollTo({ top: targetScroll, behavior: 'auto' }), 150);
            } else {
              // 其他大 modal（pwOverlay flex center 到 iframe 中间）也发 pw-position
              const viewportCenterY = window.innerHeight / 2;
              const pwPanelCenterInIframe = viewportCenterY - iframeTopInView;
              const pwPanelTopInIframe = pwPanelCenterInIframe - modalH / 2;
              try {
                iframe.contentWindow?.postMessage(
                  { type: 'vocal-cloze-pw-position', targetTop: pwPanelTopInIframe },
                  window.location.origin
                );
              } catch { /* 跨域忽略 */ }
            }
          } catch { /* 忽略 */ }
        }, 120);
      } else if (t === 'vocal-cloze-modal-close') {
        // 关闭密码弹窗时重置它的定位样式
        setTimeout(() => {
          try {
            const iframe = iframeRef.current;
            iframe?.contentWindow?.postMessage({ type: 'vocal-cloze-pw-reset' }, window.location.origin);
          } catch { /* 忽略 */ }
        }, 0);
      }
    };

    const setup = () => {
      // 立即测一次（如果 cloze.html 已经渲染完）
      setHeight();
      // 兜底：多次延迟测量，确保抓到最终高度
      setTimeout(setHeight, 100);
      setTimeout(setHeight, 300);
      setTimeout(setHeight, 700);
      window.addEventListener('message', msgHandler);
    };

    // 注册 message listener 要尽量早，防止错过 cloze.html 的 postMessage
    window.addEventListener('message', msgHandler);

    if (iframe.contentDocument?.body && iframe.contentDocument.readyState !== 'loading') {
      setup();
    } else {
      iframe.addEventListener('load', setup, { once: true });
    }

    return () => {
      window.removeEventListener('message', msgHandler);
    };
  }, [embedded]);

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
      finishImport(`已写入「${name}」，新增 ${fresh.length} 个单词`);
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
    finishImport(`已并入「${target.name}」，新增 ${fresh.length} 个单词`);
  };

  /** 导入完成：直接关闭弹窗，仅用底部提示告知结果 */
  const finishImport = (msg: string) => {
    setOpen(false);
    setWords([]);
    setResults([]);
    setProgress('');
    setToast(msg);
    window.setTimeout(() => setToast(''), 2200);
  };

  const reset = () => {
    setOpen(false);
    setWords([]);
    setResults([]);
  };

  return (
    <div className={cn(
      'flex flex-col',
      embedded ? 'w-full' : 'min-h-screen bg-[#FAF8F2]'
    )}>
      {/* 独立路由模式才显示顶部栏（embedded 模式下 UploadPage 已有返回栏） */}
      {!embedded && (
        <div className="z-20 flex-none border-b border-slate-200/80 bg-white/80 backdrop-blur">
          <div className="mx-auto flex max-w-[1440px] items-center gap-3 px-4 py-3">
            <button
              onClick={() => navigate('/')}
              className="inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-sm text-slate-600 transition hover:bg-slate-100"
            >
              <ArrowLeft className="h-4 w-4" />
              返回首页
            </button>
            <span className="inline-flex items-center gap-1.5 rounded-full bg-[#234C3F] px-3 py-1 text-xs font-semibold text-white shadow-sm">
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
              className="ml-auto inline-flex shrink-0 items-center gap-1.5 rounded-full border border-[#C7D5C0] bg-white px-3 py-1.5 text-xs font-medium text-[#234C3F] shadow-sm transition hover:border-[#5A6B60] hover:bg-[#E8ECE3]"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              在新标签打开
            </a>
          </div>
        </div>
      )}

      <div className={cn(
        'mx-auto flex min-h-0 w-full flex-col overflow-hidden',
        embedded ? '' : 'max-w-[1440px] flex-1 px-4 pb-4 pt-4'
      )}>
        {/* iframe 容器：ListeningPage 风格白卡
            embedded 模式：高度完全跟随 iframe（cloze.html body.scrollHeight 动态测量），无固定 min-h
            独立路由才给固定 calc 高度 */}
        <div className={cn(
          'flex w-full overflow-hidden rounded-3xl border border-slate-200/80 bg-white shadow-[0_10px_40px_-14px_rgba(79,70,229,.18)]',
          embedded
            ? ''
            : 'min-h-[calc(100vh-7rem)] lg:h-[calc(100vh-7rem)] lg:min-h-0'
        )}>
          <iframe
            ref={iframeRef}
            src={iframeSrc}
            title="阅读填空 · 单词填空练习"
            className="block w-full shrink-0 border-0 bg-white"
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
                  <BookOpen className="h-4 w-4 text-white" />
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
              {loading && (
                <div className="mb-3 flex items-center gap-2 rounded-xl bg-[#E8ECE3]/70 px-3 py-2 text-xs text-[#234C3F]">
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
                              className="rounded-full p-0.5 text-indigo-400 transition hover:bg-[#E8ECE3] hover:text-[#234C3F]"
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
            </div>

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
                    className="inline-flex items-center gap-1.5 rounded-full bg-[#234C3F] px-5 py-2 text-sm font-semibold text-white shadow-sm transition hover:opacity-90 disabled:opacity-50"
                  >
                    <Check className="h-4 w-4" />
                    {mode === 'new' ? '导入为新词表' : '合并到该词表'}
                  </button>
                </div>
              </div>
          </div>
        </div>
      )}

      {/* 底部轻提示 */}
      {toast && (
        <div className="fixed bottom-8 left-1/2 z-[60] -translate-x-1/2 rounded-full bg-slate-900/90 px-4 py-2 text-xs text-white shadow-lg">
          {toast}
        </div>
      )}
    </div>
  );
}
