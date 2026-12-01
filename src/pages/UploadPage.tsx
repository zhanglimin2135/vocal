/*
 * ============================================
 * 页面名称：UploadPage - 词表导入页（首页）
 * 页面用途：作为应用的入口页面，提供 Excel 词表文件的上传导入功能，
 *          同时展示用户已导入的所有词表列表，并支持进入学习模式选择页。
 * 整体结构：
 *   1. 顶部 header 区 - 应用介绍和标题
 *   2. 中间上传区 - 支持点击/拖拽上传 Excel 文件，显示上传状态（加载/成功/失败）
 *   3. 下方我的词表区 - 展示已导入词表列表（卡片式），每个卡片显示词表信息、
 *      删除按钮和进入选择按钮；无词表时显示空状态提示
 * ============================================
 */

// 从 React 导入需要的 Hook：状态管理、回调函数缓存、DOM 引用、副作用
import { useState, useCallback, useRef, useEffect, useMemo } from 'react';
// 从 react-router-dom 导入路由跳转 Hook
import { useNavigate } from 'react-router-dom';
// 从 lucide-react 导入 UI 图标组件
import {
  Upload,
  FileSpreadsheet,
  CheckCircle2,
  AlertCircle,
  CloudUpload,
  BookOpen,
  ChevronRight,
  Loader2,
  Trash2,
  Volume2,
  PenLine,
  Globe2,
  BookMarked,
  GraduationCap,
  School,
  Award,
  Hammer,
  Sparkles,
  Plus,
  Search,
  LayoutGrid,
} from 'lucide-react';
// 导入全局状态管理 Hook（Zustand）
import { useAppStore } from '@/store/appStore';
// Excel 解析工具改为按需动态加载（见 handleFile），避免 xlsx 打进首屏包
// 导入词表数据类型定义
import type { VocabularyBook } from '@/types';
// 导入 Tailwind 类名合并工具
import { cn } from '@/lib/utils';

// 上传状态的联合类型定义：空闲 / 加载中 / 成功 / 失败
type UploadStatus = 'idle' | 'loading' | 'success' | 'error';

// 默认导出的 React 函数组件：词表导入页
export default function UploadPage() {
  // useNavigate：路由跳转 Hook，用于跳转到词表选择学习模式页面
  const navigate = useNavigate();
  // useRef：引用隐藏的 input[type=file] 元素，用于触发文件选择对话框
  const inputRef = useRef<HTMLInputElement>(null);
  // useState：管理当前上传状态（空闲/加载中/成功/失败），控制 UI 显示
  const [status, setStatus] = useState<UploadStatus>('idle');
  // useState：存储上传失败时的错误提示消息
  const [errorMsg, setErrorMsg] = useState('');
  // useState：存储正在解析的文件名，用于加载状态展示
  const [progressName, setProgressName] = useState('');
  // useState：管理拖拽文件时的高亮状态（true=拖拽中，控制上传区样式）
  const [dragActive, setDragActive] = useState(false);
  const [bookSearch, setBookSearch] = useState('');

  // ===== 欢迎弹窗：30 分钟内只弹一次，5 秒后自动消失 =====
  // showWelcome：弹窗是否挂载在页面上
  //   初始值通过 localStorage 记录的上次弹出时间判断：
  //     - 无记录（首次访问）或距上次 ≥ 30 分钟 → 显示
  //     - 30 分钟内再次进入首页 → 不显示
  //   30 分钟 = 1800 秒 = 1800000 毫秒
  const [showWelcome, setShowWelcome] = useState(() => {
    try {
      const last = window.localStorage.getItem('welcome_last_show');
      if (!last) return true; // 首次访问，显示
      return Date.now() - Number(last) >= 1800000; // 超过 30 分钟才显示
    } catch {
      // 隐私模式等 localStorage 不可用时，默认显示
      return true;
    }
  });
  // welcomeClosing：是否进入淡出阶段（4.5 秒开始淡出，5 秒完全移除）
  const [welcomeClosing, setWelcomeClosing] = useState(false);
  useEffect(() => {
    // 不显示弹窗时直接跳过（30 分钟内已弹过）
    if (!showWelcome) return;
    // 记录本次弹出时间戳，作为下次判断的基准
    try {
      window.localStorage.setItem('welcome_last_show', String(Date.now()));
    } catch {
      // 忽略 localStorage 写入失败
    }
    // 4.5 秒：触发淡出过渡（0.5 秒）
    const fadeTimer = window.setTimeout(() => setWelcomeClosing(true), 4500);
    // 5 秒：动画结束后彻底移除弹窗，页面恢复正常使用
    const removeTimer = window.setTimeout(() => setShowWelcome(false), 5000);
    return () => {
      window.clearTimeout(fadeTimer);
      window.clearTimeout(removeTimer);
    };
  }, [showWelcome]);

  // useAppStore：从全局状态读取【词表列表】数组，展示用户已导入的所有词表
  const vocabularyBooks = useAppStore((s) => s.vocabularyBooks);
  // 平台内置词表（四级词汇、高中词汇、初中词汇、托福词汇，随应用下发）
  const builtInBooks = useAppStore((s) => s.builtInBooks);
  // 内置词表的懒加载方法：首屏渲染完再分批拉取，避免拖慢页面
  const loadBuiltInBooks = useAppStore((s) => s.loadBuiltInBooks);
  // 高中词汇内置词表条目（用于卡片统计展示）
  const seniorBook = builtInBooks.find((b) => b.id === 'built-in-senior');
  // 初中词汇内置词表条目（用于卡片统计展示）
  const juniorBook = builtInBooks.find((b) => b.id === 'built-in-junior');
  // 托福词汇内置词表条目（用于卡片统计展示）
  const toeflBook = builtInBooks.find((b) => b.id === 'built-in-toefl');
  // useAppStore：从全局状态读取【添加词表】方法，解析完 Excel 后将词表存入全局状态
  const addVocabularyBook = useAppStore((s) => s.addVocabularyBook);
  // useAppStore：从全局状态读取【删除词表】方法，点击卡片删除按钮时移除对应词表
  const removeVocabularyBook = useAppStore((s) => s.removeVocabularyBook);
  // useAppStore：从全局状态读取【设置当前选中词表】方法，进入学习前先选定词表
  const setCurrentBook = useAppStore((s) => s.setCurrentBook);

  // 首屏渲染完成后，在浏览器空闲时开始分批加载内置词表（四级 → 高中/初中 → 托福）
  useEffect(() => {
    const ric = (window as any).requestIdleCallback as
      | ((cb: () => void, opts?: { timeout: number }) => number)
      | undefined;
    if (ric) {
      const id = ric(() => { void loadBuiltInBooks(); }, { timeout: 2500 });
      return () => (window as any).cancelIdleCallback?.(id);
    }
    const timer = window.setTimeout(() => { void loadBuiltInBooks(); }, 300);
    return () => window.clearTimeout(timer);
  }, [loadBuiltInBooks]);

  // 进入内置词表：若数据还没加载完，先等它准备好再跳转，避免选择页空白
  const openBuiltInBook = useCallback(
    async (id: string) => {
      await loadBuiltInBooks();
      setCurrentBook(id);
      navigate('/select');
    },
    [loadBuiltInBooks, setCurrentBook, navigate],
  );

  // ============================================
  // handleFile：处理上传文件的核心逻辑
  // 参数 file：用户选择或拖拽得到的 File 对象
  // 处理流程：
  //   1. 校验文件后缀，必须是 .xlsx 或 .xls，否则报错
  //   2. 设置状态为加载中，记录文件名
  //   3. 调用 parseExcelFile 异步解析 Excel
  //   4. 解析成功后，将词表加入全局状态，显示成功提示
  //   5. 成功 1.5 秒后自动重置状态回空闲
  //   6. 任何错误捕获后，设置错误状态和错误信息
  // ============================================
  const handleFile = useCallback(
    async (file: File) => {
      // 将文件名转小写便于判断后缀
      const name = file.name.toLowerCase();
      // 文件类型校验：仅允许 Excel 格式
      if (!name.endsWith('.xlsx') && !name.endsWith('.xls')) {
        setStatus('error');
        setErrorMsg('请上传 .xlsx 或 .xls 格式的 Excel 文件');
        return;
      }
      try {
        // 进入加载状态，准备解析
        setStatus('loading');
        // 记录当前解析的文件名，用于展示
        setProgressName(file.name);
        // 清空上次可能残留的错误信息
        setErrorMsg('');
        // 调用工具函数解析 Excel，返回词表对象（xlsx 体积较大，用户选文件时才动态加载）
        const { parseExcelFile } = await import('@/utils/xlsxUtils');
        const book: VocabularyBook = await parseExcelFile(file);
        // 将解析后的词表添加到全局状态存储
        addVocabularyBook(book);
        // 设置上传成功状态
        setStatus('success');
        // 成功提示显示 1.5 秒后，自动重置为空闲状态并清空文件名
        setTimeout(() => {
          setStatus('idle');
          setProgressName('');
        }, 1500);
      } catch (e: any) {
        // 捕获解析异常，设置错误状态和错误消息
        setStatus('error');
        setErrorMsg(e?.message || '文件解析失败，请检查文件格式');
      }
    },
    // 依赖项：addVocabularyBook，用 useCallback 缓存函数避免重复渲染
    [addVocabularyBook]
  );

  // ============================================
  // onFileInputChange：隐藏 input 选择文件后的变更回调
  // 处理逻辑：
  //   1. 从 input 的 files 列表中取出第一个文件
  //   2. 如果取到文件，调用 handleFile 进行处理
  //   3. 将 input value 清空，确保下次选同一文件也会触发 change 事件
  // ============================================
  const onFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) handleFile(file);
    if (inputRef.current) inputRef.current.value = '';
  };

  // ============================================
  // onDrop：拖拽文件到上传区并松开鼠标时的回调
  // 处理逻辑：
  //   1. 阻止浏览器默认行为（防止直接打开文件）
  //   2. 关闭拖拽高亮状态
  //   3. 从拖拽数据中取出第一个文件
  //   4. 如果取到文件，调用 handleFile 进行处理
  // ============================================
  const onDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragActive(false);
    const file = e.dataTransfer.files?.[0];
    if (file) handleFile(file);
  };

  // ============================================
  // goSelect：点击"进入选择"按钮，跳转到学习模式选择页
  // 参数 bookId：要进入的词表 ID
  // 处理逻辑：
  //   1. 将该词表设为全局当前选中词表
  //   2. 跳转到 /select 路由（Sheet 选择与学习模式页面）
  // ============================================
  const goSelect = (bookId: string) => {
    setCurrentBook(bookId);
    navigate('/select');
  };

  // ============================================
  // formatDate：时间戳格式化工具函数
  // 参数 ts：毫秒级时间戳（词表上传时间）
  // 返回格式："月/日 时:分"，例如 "7/3 14:05"
  // ============================================
  const formatDate = (ts: number) => {
    const d = new Date(ts);
    return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  };

  // 搜索过滤：按文件名匹配
  const filteredBooks = useMemo(() => {
    const kw = bookSearch.trim().toLowerCase();
    if (!kw) return vocabularyBooks;
    return vocabularyBooks.filter((b) => b.fileName.toLowerCase().includes(kw));
  }, [vocabularyBooks, bookSearch]);

  // ============================================
  // Render：页面主体渲染部分
  // ============================================
  return (
    <div className="min-h-screen bg-slate-50">
      <div className="mx-auto flex max-w-[1400px] min-h-screen">

        {/* ======== 左侧侧边栏 ======== */}
        <aside className="sticky top-0 flex h-screen w-60 shrink-0 flex-col border-r border-slate-100 bg-white px-5 py-6">
          {/* Logo + 品牌名 */}
          <div className="mb-8 flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-500 to-blue-600 shadow-md">
              <BookOpen className="h-5 w-5 text-white" />
            </div>
            <div>
              <div className="text-sm font-bold text-slate-800 leading-tight">尚远国际</div>
              <div className="text-[10px] text-slate-400">Study · Listen · Practice</div>
            </div>
          </div>

          {/* 模块列表 */}
          <nav className="flex flex-col gap-1">
            {/* 单词板块 - 当前页高亮 */}
            <button className="group flex items-center gap-2.5 rounded-xl bg-indigo-50 px-3 py-2.5 text-left transition">
              <LayoutGrid className="h-4 w-4 text-indigo-500" />
              <span className="text-sm font-semibold text-indigo-700">单词板块</span>
            </button>
            <button
              onClick={() => navigate('/listening')}
              className="group flex items-center gap-2.5 rounded-xl px-3 py-2.5 text-left text-slate-500 hover:bg-slate-50 hover:text-slate-700 transition"
            >
              <Volume2 className="h-4 w-4" />
              <span className="text-sm">听力精听</span>
            </button>
            <button
              onClick={() => navigate('/cloze')}
              className="group flex items-center gap-2.5 rounded-xl px-3 py-2.5 text-left text-slate-500 hover:bg-slate-50 hover:text-slate-700 transition"
            >
              <PenLine className="h-4 w-4" />
              <span className="text-sm">阅读填空</span>
            </button>
            <a
              href="/background-handbook.html"
              target="_blank"
              rel="noreferrer"
              className="group flex items-center gap-2.5 rounded-xl px-3 py-2.5 text-left text-slate-500 hover:bg-slate-50 hover:text-slate-700 transition"
            >
              <Globe2 className="h-4 w-4" />
              <span className="text-sm">背景知识</span>
            </a>
            <a
              href="/reading-shelf.html"
              target="_blank"
              rel="noreferrer"
              className="group flex items-center gap-2.5 rounded-xl px-3 py-2.5 text-left text-slate-500 hover:bg-slate-50 hover:text-slate-700 transition"
            >
              <BookMarked className="h-4 w-4" />
              <span className="text-sm">阅读推荐</span>
            </a>
          </nav>
        </aside>

        {/* ======== 主内容区 ======== */}
        <main className="min-w-0 flex-1 px-10 py-10">

          {/* ======== Welcome 欢迎区 ======== */}
          <div className="mb-10">
            <h1 className="text-2xl font-bold text-slate-800">Hello! Everyone 👋</h1>
            <p className="mt-2 text-sm text-slate-500 leading-relaxed">
              盛年不重来，一日难再晨。及时当勉励，岁月不待人。
            </p>
          </div>

          {/* ======== 固定词表：彩色横排卡片 ======== */}
          <section className="mb-10">
            <div className="mb-4 flex items-baseline gap-3">
              <h3 className="text-base font-bold text-slate-800">固定词表</h3>
              <span className="text-xs text-slate-400">单词为背诵、检查时选择对应模式即可</span>
            </div>

            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
              {/* 初中词汇 —— 蓝色卡片 */}
              <div
                onClick={() => { void openBuiltInBook('built-in-junior'); }}
                className="group cursor-pointer overflow-hidden rounded-2xl bg-gradient-to-br from-indigo-500 to-indigo-600 p-4 shadow-md shadow-indigo-200/50 transition-all duration-200 hover:-translate-y-0.5 hover:shadow-lg"
              >
                <GraduationCap className="mb-3 h-5 w-5 text-white/90" />
                <div className="text-base font-bold text-white leading-tight">初中词汇</div>
                <div className="mt-1 text-[11px] text-white/75">
                  {juniorBook ? `${juniorBook.sheets.length}单元${juniorBook.sheets.reduce((s, sh) => s + sh.wordCount, 0)}词` : '加载中…'}
                </div>
              </div>

              {/* 高中词汇 —— 白色卡片（带边框） */}
              <div
                onClick={() => { void openBuiltInBook('built-in-senior'); }}
                className="group cursor-pointer overflow-hidden rounded-2xl border border-slate-200 bg-white p-4 shadow-sm transition-all duration-200 hover:-translate-y-0.5 hover:border-slate-300 hover:shadow-md"
              >
                <School className="mb-3 h-5 w-5 text-slate-500" />
                <div className="text-base font-bold text-slate-800 leading-tight">高中词汇</div>
                <div className="mt-1 text-[11px] text-slate-400">
                  {seniorBook ? `${seniorBook.sheets.length}单元${seniorBook.sheets.reduce((s, sh) => s + sh.wordCount, 0)}词` : '加载中…'}
                </div>
              </div>

              {/* 四级词汇 —— 白色卡片（带边框） */}
              <div
                onClick={() => { void openBuiltInBook('built-in-cet4'); }}
                className="group cursor-pointer overflow-hidden rounded-2xl border border-slate-200 bg-white p-4 shadow-sm transition-all duration-200 hover:-translate-y-0.5 hover:border-slate-300 hover:shadow-md"
              >
                <Award className="mb-3 h-5 w-5 text-slate-500" />
                <div className="text-base font-bold text-slate-800 leading-tight">四级词汇</div>
                <div className="mt-1 text-[11px] text-slate-400">
                  {builtInBooks[0] ? `${builtInBooks[0].sheets.length}单元${builtInBooks[0].sheets.reduce((s, sh) => s + sh.wordCount, 0)}词` : '加载中…'}
                </div>
              </div>

              {/* 托福词汇 —— 粉色卡片 */}
              <div
                onClick={() => { void openBuiltInBook('built-in-toefl'); }}
                className="group cursor-pointer overflow-hidden rounded-2xl bg-gradient-to-br from-rose-400 to-pink-500 p-4 shadow-md shadow-rose-200/50 transition-all duration-200 hover:-translate-y-0.5 hover:shadow-lg"
              >
                <BookOpen className="mb-3 h-5 w-5 text-white/90" />
                <div className="text-base font-bold text-white leading-tight">托福词汇</div>
                <div className="mt-1 text-[11px] text-white/75">
                  {toeflBook ? `${toeflBook.sheets.length}单元${toeflBook.sheets.reduce((s, sh) => s + sh.wordCount, 0)}词` : '加载中…'}
                </div>
              </div>

              {/* 自己整理词汇 —— 黄色卡片 */}
              <div
                onClick={() => { navigate('/collection'); }}
                className="group cursor-pointer overflow-hidden rounded-2xl bg-gradient-to-br from-amber-400 to-orange-500 p-4 shadow-md shadow-amber-200/50 transition-all duration-200 hover:-translate-y-0.5 hover:shadow-lg"
              >
                <Plus className="mb-3 h-5 w-5 text-white/90" />
                <div className="text-base font-bold text-white leading-tight">自己整理词汇</div>
                <div className="mt-1 text-[11px] text-white/75">自己的生词表</div>
              </div>
            </div>
          </section>

          {/* ======== 自由上传词表 ======== */}
          <section>
            {/* 列表标题栏：左侧标题 + 右侧搜索/添加按钮 */}
            <div className="mb-4 flex items-end justify-between gap-4 flex-wrap">
              <div>
                <h3 className="text-base font-bold text-slate-800">自由上传词表</h3>
                <p className="mt-0.5 text-xs text-slate-400">
                  共 {vocabularyBooks.length} 个词表，点击卡片进入选择 Sheet 与学习模式
                </p>
              </div>
              <div className="flex items-center gap-2">
                {/* 搜索框 */}
                <div className="relative">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    value={bookSearch}
                    onChange={(e) => setBookSearch(e.target.value)}
                    placeholder="搜索上传词表"
                    className="h-9 w-48 rounded-lg border border-slate-200 bg-white pl-9 pr-3 text-xs text-slate-700 placeholder:text-slate-400 outline-none transition focus:border-indigo-300 focus:ring-2 focus:ring-indigo-100"
                  />
                </div>
                {/* 添加词表按钮（触发上传） */}
                <button
                  type="button"
                  onClick={() => inputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-500 px-4 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-indigo-600"
                >
                  <Plus className="h-3.5 w-3.5" />
                  添加词表
                </button>
              </div>
            </div>

            {/* 上传状态提示条（loading/success/error） */}
            {(status !== 'idle') && (
              <div className={cn(
                'mb-4 flex items-center gap-2 rounded-lg px-4 py-2.5 text-xs font-medium',
                status === 'loading' && 'bg-blue-50 text-blue-600',
                status === 'success' && 'bg-emerald-50 text-emerald-600',
                status === 'error' && 'bg-red-50 text-red-600',
              )}>
                {status === 'loading' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {status === 'success' && <CheckCircle2 className="h-3.5 w-3.5" />}
                {status === 'error' && <AlertCircle className="h-3.5 w-3.5" />}
                {status === 'loading' && `正在解析 ${progressName} ...`}
                {status === 'success' && '词表导入成功！'}
                {status === 'error' && (errorMsg || '导入失败')}
              </div>
            )}

            {/* 隐藏的原生文件选择 input */}
            <input
              ref={inputRef}
              type="file"
              accept=".xlsx,.xls"
              className="hidden"
              onChange={onFileInputChange}
            />

            {/* 空状态：词表数量为 0 时显示提示 */}
            {vocabularyBooks.length === 0 ? (
              <div
                // 拖拽悬停高亮
                onDragOver={(e) => { e.preventDefault(); setDragActive(true); }}
                onDragLeave={() => setDragActive(false)}
                onDrop={onDrop}
                onClick={() => inputRef.current?.click()}
                className={cn(
                  'cursor-pointer rounded-2xl border-2 border-dashed px-8 py-12 text-center transition-all',
                  dragActive
                    ? 'border-indigo-400 bg-indigo-50/60'
                    : 'border-slate-200 bg-white hover:border-indigo-300',
                )}
              >
                <CloudUpload className="mx-auto mb-3 h-8 w-8 text-slate-300" />
                <p className="text-sm text-slate-500">点击或拖拽 Excel 文件到此处添加词表</p>
                <p className="mt-1 text-xs text-slate-400">支持 .xlsx / .xls 格式</p>
              </div>
            ) : filteredBooks.length === 0 ? (
              <div className="rounded-2xl border border-slate-100 bg-white px-8 py-10 text-center">
                <FileSpreadsheet className="mx-auto mb-3 h-8 w-8 text-slate-300" />
                <p className="text-sm text-slate-400">没有找到匹配的词表</p>
              </div>
            ) : (
              // 词表列表：简洁行卡片
              <div className="space-y-2.5">
                {filteredBooks.map((book) => {
                  const totalWords = book.sheets.reduce((s, sh) => s + sh.wordCount, 0);
                  return (
                    <div
                      key={book.id}
                      className="group relative flex items-center gap-4 rounded-xl border border-slate-100 bg-white px-5 py-3.5 shadow-sm transition-all hover:border-slate-200 hover:shadow-md"
                    >
                      {/* 左侧图标 */}
                      <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-slate-100">
                        <FileSpreadsheet className="h-5 w-5 text-slate-500" />
                      </div>
                      {/* 中间信息 */}
                      <div className="min-w-0 flex-1">
                        <h4 className="truncate text-sm font-semibold text-slate-800">{book.fileName}</h4>
                        <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-slate-400">
                          <span>{book.sheets.length} 个单元</span>
                          <span>·</span>
                          <span>{totalWords} 个单词</span>
                          <span>·</span>
                          <span>上传于 {formatDate(book.uploadedAt)}</span>
                        </div>
                      </div>
                      {/* 右侧进入选择按钮 */}
                      <button
                        onClick={() => goSelect(book.id)}
                        className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-indigo-500 px-4 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-indigo-600"
                      >
                        进入选择
                        <ChevronRight className="h-3.5 w-3.5" />
                      </button>
                      {/* 删除按钮（hover 显示） */}
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          removeVocabularyBook(book.id);
                        }}
                        className="ml-1 shrink-0 rounded-lg p-2 text-slate-300 opacity-0 transition-all hover:bg-red-50 hover:text-red-500 group-hover:opacity-100"
                        title="删除词表"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </main>
      </div>

      {/* ======== 欢迎弹窗：打开首页显示 5 秒后自动淡出消失 ======== */}
      {showWelcome && (
        <div
          className={cn(
            'fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 px-6 backdrop-blur-md transition-opacity duration-500',
            welcomeClosing ? 'opacity-0' : 'opacity-100'
          )}
          style={{ animation: welcomeClosing ? undefined : 'welcome-overlay-in 0.4s ease-out' }}
        >
          {/* 弹窗卡片：简洁大方，大标题 + 小字诗句；跟随遮罩一起淡出 */}
          <div
            className="w-full max-w-md rounded-3xl bg-white/95 px-10 py-12 text-center shadow-2xl"
            style={{ animation: welcomeClosing ? undefined : 'welcome-card-in 0.5s cubic-bezier(0.22, 1, 0.36, 1)' }}
          >
            {/* 顶部装饰图标 */}
            <div className="mx-auto mb-6 flex h-16 w-16 items-center justify-center rounded-2xl bg-gradient-to-br from-indigo-500 via-blue-500 to-sky-500 shadow-lg shadow-blue-200">
              <Sparkles className="h-8 w-8 text-white" />
            </div>
            {/* 欢迎大标题 */}
            <h2 className="bg-gradient-to-r from-indigo-700 via-blue-700 to-sky-600 bg-clip-text text-3xl font-extrabold tracking-tight text-transparent sm:text-4xl">
              尚远国际 · 背单词助手
            </h2>
            {/* 分隔细线 */}
            <div className="mx-auto mt-6 h-px w-24 bg-gradient-to-r from-transparent via-slate-300 to-transparent" />
            {/* 励志诗句（小字） */}
            <p className="mt-6 text-sm leading-relaxed tracking-wide text-slate-500">
              盛年不重来，一日难再晨。<br />
              及时当勉励，岁月不待人。
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
