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
    <div className="min-h-screen bg-[#F7F8FA]">
      <div className="mx-auto flex max-w-[1440px] min-h-screen">

        {/* ======== 左侧侧边栏 ======== */}
        <aside className="sticky top-0 flex h-screen w-[260px] shrink-0 flex-col bg-[#FAFBFD] border-r border-[#ECEEF2]">
          {/* Logo 图片 */}
          <div className="px-6 pt-8 pb-6">
            <img src="/logo.png" alt="尚远国际" className="w-full max-w-[180px]" />
          </div>

          {/* 模块列表 - 整体下移 */}
          <nav className="mt-8 flex flex-col gap-1 px-4">
            {/* 单词板块 - 当前页高亮 */}
            <button className="group flex items-center gap-3 rounded-xl bg-[#4F6EF7] px-4 py-3 text-left shadow-sm transition">
              <LayoutGrid className="h-[18px] w-[18px] text-white" />
              <span className="text-[15px] font-semibold tracking-wide text-white">单词板块</span>
            </button>
            <button
              onClick={() => navigate('/listening')}
              className="group flex items-center gap-3 rounded-xl px-4 py-3 text-left text-[#5A6377] hover:bg-[#EEF0F5] hover:text-[#2D3748] transition"
            >
              <Volume2 className="h-[18px] w-[18px]" />
              <span className="text-[15px] tracking-wide">听力精听</span>
            </button>
            <button
              onClick={() => navigate('/cloze')}
              className="group flex items-center gap-3 rounded-xl px-4 py-3 text-left text-[#5A6377] hover:bg-[#EEF0F5] hover:text-[#2D3748] transition"
            >
              <PenLine className="h-[18px] w-[18px]" />
              <span className="text-[15px] tracking-wide">阅读填空</span>
            </button>
            <a
              href="/background-handbook.html"
              target="_blank"
              rel="noreferrer"
              className="group flex items-center gap-3 rounded-xl px-4 py-3 text-left text-[#5A6377] hover:bg-[#EEF0F5] hover:text-[#2D3748] transition"
            >
              <Globe2 className="h-[18px] w-[18px]" />
              <span className="text-[15px] tracking-wide">背景知识</span>
            </a>
            <a
              href="/reading-shelf.html"
              target="_blank"
              rel="noreferrer"
              className="group flex items-center gap-3 rounded-xl px-4 py-3 text-left text-[#5A6377] hover:bg-[#EEF0F5] hover:text-[#2D3748] transition"
            >
              <BookMarked className="h-[18px] w-[18px]" />
              <span className="text-[15px] tracking-wide">阅读推荐</span>
            </a>
          </nav>
        </aside>

        {/* ======== 主内容区 ======== */}
        <main className="min-w-0 flex-1 px-12 pt-16 pb-16">

          {/* ======== Welcome 欢迎区 ======== */}
          <div className="mb-12 pt-4">
            <h1 className="font-bold text-[40px] leading-none text-[#1A202C]" style={{ fontFamily: '"Times New Roman", Georgia, serif' }}>
              Hello! Everyone
            </h1>
            <p className="mt-3 text-[14px] text-[#8B95A7] tracking-wide">
              盛年不重来，一日难再晨。及时当勉励，岁月不待人。
            </p>
          </div>

          {/* ======== 固定词表：彩色横排卡片 ======== */}
          <section className="mb-16">
            <div className="mb-6 flex items-baseline gap-3">
              <h3 className="text-[16px] font-semibold text-[#1A202C]">固定词表</h3>
              <span className="text-[12px] text-[#A0A8B8]">单词为背诵、检查时选择对应模式即可</span>
            </div>

            {/* 前 4 个等宽等距 + 第 5 个更宽且与第 4 个间距更大 */}
            <div className="flex gap-4 items-stretch">
              {/* 初中词汇 —— 蓝色窄卡 */}
              <div
                onClick={() => { void openBuiltInBook('built-in-junior'); }}
                className="group flex-1 cursor-pointer overflow-hidden rounded-xl bg-gradient-to-br from-[#4F6EF7] to-[#3B5BDB] px-5 py-5 shadow-md shadow-indigo-200/40 transition-all duration-200 hover:-translate-y-0.5 hover:shadow-lg hover:shadow-indigo-300/50"
              >
                <div className="text-[17px] font-bold text-white leading-tight">初中词汇</div>
                <div className="mt-1 text-[11px] text-white/70">
                  {juniorBook ? `${juniorBook.sheets.length}单元${juniorBook.sheets.reduce((s, sh) => s + sh.wordCount, 0)}词` : '加载中…'}
                </div>
                <div className="mt-4 flex justify-center">
                  <GraduationCap className="h-[22px] w-[22px] text-white/90" />
                </div>
              </div>

              {/* 高中词汇 —— 白色窄卡 */}
              <div
                onClick={() => { void openBuiltInBook('built-in-senior'); }}
                className="group flex-1 cursor-pointer overflow-hidden rounded-xl border border-[#E8EAEE] bg-white px-5 py-5 shadow-sm transition-all duration-200 hover:-translate-y-0.5 hover:border-[#D0D4DC] hover:shadow-md"
              >
                <div className="text-[17px] font-bold text-[#1A202C] leading-tight">高中词汇</div>
                <div className="mt-1 text-[11px] text-[#A0A8B8]">
                  {seniorBook ? `${seniorBook.sheets.length}单元${seniorBook.sheets.reduce((s, sh) => s + sh.wordCount, 0)}词` : '加载中…'}
                </div>
                <div className="mt-4 flex justify-center">
                  <School className="h-[22px] w-[22px] text-[#8B95A7]" />
                </div>
              </div>

              {/* 四级词汇 —— 白色窄卡 */}
              <div
                onClick={() => { void openBuiltInBook('built-in-cet4'); }}
                className="group flex-1 cursor-pointer overflow-hidden rounded-xl border border-[#E8EAEE] bg-white px-5 py-5 shadow-sm transition-all duration-200 hover:-translate-y-0.5 hover:border-[#D0D4DC] hover:shadow-md"
              >
                <div className="text-[17px] font-bold text-[#1A202C] leading-tight">四级词汇</div>
                <div className="mt-1 text-[11px] text-[#A0A8B8]">
                  {builtInBooks[0] ? `${builtInBooks[0].sheets.length}单元${builtInBooks[0].sheets.reduce((s, sh) => s + sh.wordCount, 0)}词` : '加载中…'}
                </div>
                <div className="mt-4 flex justify-center">
                  <Award className="h-[22px] w-[22px] text-[#8B95A7]" />
                </div>
              </div>

              {/* 托福词汇 —— 粉色窄卡 */}
              <div
                onClick={() => { void openBuiltInBook('built-in-toefl'); }}
                className="group flex-1 cursor-pointer overflow-hidden rounded-xl bg-gradient-to-br from-[#E879B4] to-[#D6336C] px-5 py-5 shadow-md shadow-pink-200/40 transition-all duration-200 hover:-translate-y-0.5 hover:shadow-lg hover:shadow-pink-300/50"
              >
                <div className="text-[17px] font-bold text-white leading-tight">托福词汇</div>
                <div className="mt-1 text-[11px] text-white/70">
                  {toeflBook ? `${toeflBook.sheets.length}单元${toeflBook.sheets.reduce((s, sh) => s + sh.wordCount, 0)}词` : '加载中…'}
                </div>
                <div className="mt-4 flex justify-center">
                  <BookOpen className="h-[22px] w-[22px] text-white/90" />
                </div>
              </div>

              {/* 自己整理词汇 —— 宽卡 + 更大间距 */}
              <div className="w-6" />
              <div
                onClick={() => { navigate('/collection'); }}
                className="group flex-[1.4] cursor-pointer overflow-hidden rounded-xl bg-gradient-to-br from-[#F5A623] to-[#E67E22] px-5 py-5 shadow-md shadow-amber-200/40 transition-all duration-200 hover:-translate-y-0.5 hover:shadow-lg hover:shadow-amber-300/50"
              >
                <div className="text-[17px] font-bold text-white leading-tight">自己整理词汇</div>
                <div className="mt-1 text-[11px] text-white/70">自己的生词表</div>
                <div className="mt-4 flex justify-center">
                  <Plus className="h-[22px] w-[22px] text-white/90" />
                </div>
              </div>
            </div>
          </section>

          {/* ======== 自由上传词表 ======== */}
          <section>
            {/* 列表标题栏：左侧标题 + 右侧搜索/添加按钮 */}
            <div className="mb-5 flex items-center justify-between gap-4 flex-wrap">
              <div>
                <h3 className="text-[16px] font-semibold text-[#1A202C]">自由上传词表</h3>
                <p className="mt-1 text-[12px] text-[#A0A8B8]">
                  共 {vocabularyBooks.length} 个词表，点击卡片进入选择 Sheet 与学习模式
                </p>
              </div>
              <div className="flex items-center gap-3">
                {/* 搜索框 */}
                <div className="relative">
                  <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#A0A8B8]" />
                  <input
                    type="text"
                    value={bookSearch}
                    onChange={(e) => setBookSearch(e.target.value)}
                    placeholder="搜索上传词表"
                    className="h-10 w-52 rounded-full border border-[#E0E4EC] bg-white pl-10 pr-4 text-[13px] text-[#2D3748] placeholder:text-[#A0A8B8] outline-none transition focus:border-[#4F6EF7] focus:ring-2 focus:ring-indigo-100"
                  />
                </div>
                {/* 添加词表按钮 */}
                <button
                  type="button"
                  onClick={() => inputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 rounded-full bg-[#4F6EF7] px-5 py-2.5 text-[13px] font-semibold text-white shadow-sm transition hover:bg-[#3B5BDB]"
                >
                  <Plus className="h-4 w-4" />
                  添加词表
                </button>
              </div>
            </div>

            {/* 上传状态提示条（loading/success/error） */}
            {(status !== 'idle') && (
              <div className={cn(
                'mb-5 flex items-center gap-2 rounded-xl px-5 py-3 text-[13px] font-medium',
                status === 'loading' && 'bg-blue-50 text-blue-600',
                status === 'success' && 'bg-emerald-50 text-emerald-600',
                status === 'error' && 'bg-red-50 text-red-600',
              )}>
                {status === 'loading' && <Loader2 className="h-4 w-4 animate-spin" />}
                {status === 'success' && <CheckCircle2 className="h-4 w-4" />}
                {status === 'error' && <AlertCircle className="h-4 w-4" />}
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
                onDragOver={(e) => { e.preventDefault(); setDragActive(true); }}
                onDragLeave={() => setDragActive(false)}
                onDrop={onDrop}
                onClick={() => inputRef.current?.click()}
                className={cn(
                  'cursor-pointer rounded-2xl border-2 border-dashed px-8 py-14 text-center transition-all',
                  dragActive
                    ? 'border-[#4F6EF7] bg-indigo-50/40'
                    : 'border-[#E0E4EC] bg-white hover:border-[#4F6EF7]/50',
                )}
              >
                <CloudUpload className="mx-auto mb-3 h-10 w-10 text-[#C8CCD4]" />
                <p className="text-[14px] text-[#5A6377]">点击或拖拽 Excel 文件到此处添加词表</p>
                <p className="mt-1.5 text-[12px] text-[#A0A8B8]">支持 .xlsx / .xls 格式</p>
              </div>
            ) : filteredBooks.length === 0 ? (
              <div className="rounded-2xl border border-[#ECEEF2] bg-white px-8 py-12 text-center">
                <FileSpreadsheet className="mx-auto mb-3 h-10 w-10 text-[#C8CCD4]" />
                <p className="text-[14px] text-[#A0A8B8]">没有找到匹配的词表</p>
              </div>
            ) : (
              // 词表列表：区分度更强的卡片
              <div className="space-y-3">
                {filteredBooks.map((book) => {
                  const totalWords = book.sheets.reduce((s, sh) => s + sh.wordCount, 0);
                  return (
                    <div
                      key={book.id}
                      className="group relative flex items-center gap-5 rounded-2xl border border-[#ECEEF2] bg-white px-6 py-4 shadow-[0_1px_2px_rgba(26,32,44,0.04)] transition-all hover:border-[#D0D4DC] hover:shadow-[0_4px_16px_rgba(26,32,44,0.06)]"
                    >
                      {/* 左侧图标 */}
                      <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#F1F3F7]">
                        <FileSpreadsheet className="h-[22px] w-[22px] text-[#4F6EF7]" />
                      </div>
                      {/* 中间信息 */}
                      <div className="min-w-0 flex-1">
                        <h4 className="truncate text-[14px] font-semibold text-[#1A202C]">{book.fileName}</h4>
                        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[12px] text-[#8B95A7]">
                          <span>{book.sheets.length} 个单元</span>
                          <span className="text-[#D0D4DC]">·</span>
                          <span>{totalWords} 个单词</span>
                          <span className="text-[#D0D4DC]">·</span>
                          <span>上传于 {formatDate(book.uploadedAt)}</span>
                        </div>
                      </div>
                      {/* 右侧进入选择按钮 - 圆角 */}
                      <button
                        onClick={() => goSelect(book.id)}
                        className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[#4F6EF7] px-5 py-2.5 text-[13px] font-semibold text-white shadow-sm transition hover:bg-[#3B5BDB]"
                      >
                        进入选择
                        <ChevronRight className="h-4 w-4" />
                      </button>
                      {/* 删除按钮 */}
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          removeVocabularyBook(book.id);
                        }}
                        className="ml-1 shrink-0 rounded-full p-2 text-[#C8CCD4] opacity-0 transition-all hover:bg-red-50 hover:text-red-500 group-hover:opacity-100"
                        title="删除词表"
                      >
                        <Trash2 className="h-[18px] w-[18px]" />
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
