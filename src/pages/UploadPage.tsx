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
import { useState, useCallback, useRef, useEffect, useMemo, lazy, Suspense } from 'react';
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
  ChevronDown,
} from 'lucide-react';
// 懒加载听力精听目录组件（嵌入首页右侧面板时按需加载）
const ListeningPage = lazy(() => import('@/pages/ListeningPage'));
// 导入精听分类常量（二级菜单用）
import { LISTENING_CATEGORIES } from '@/constants/listening';
// cloze 分类共享 API（读写 localStorage + 云端同步 + 跨模块广播）
import {
  addCategory as clozeAddCategory,
  deleteCategory as clozeDeleteCategory,
  renameCategory as clozeRenameCategory,
  readLocal as clozeReadLocal,
  cloudLoad as clozeCloudLoad,
  onChange as clozeOnChange,
  setClozeView as notifyClozeView,
  type ClozeCategory,
} from '@/utils/clozeApi';
// ClozePage 嵌入首页右侧面板
const ClozePageEmbedded = lazy(() => import('@/pages/ClozePage'));
// 导入全局状态管理 Hook（Zustand）
import { useAppStore } from '@/store/appStore';
// Excel 解析工具改为按需动态加载（见 handleFile），避免 xlsx 打进首屏包
// 导入词表数据类型定义
import type { VocabularyBook } from '@/types';
// 导入 Tailwind 类名合并工具
import { cn } from '@/lib/utils';
import type { ListeningCategory } from '@/types';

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

  // ===== 右侧内容区 tab 切换：单词板块 / 听力精听 =====
  const [activeSection, setActiveSection] = useState<'words' | 'listening' | 'cloze' | 'background' | 'reading'>('words');
  // 听力精听二级菜单当前选中的分类（传给内嵌 ListeningPage 的 activeCategory）
  const [listeningCategory, setListeningCategory] = useState<ListeningCategory>('toefl-new');
  // 听力精听二级菜单是否展开（默认展开，让用户看到有分类可选）
  const [listeningExpanded, setListeningExpanded] = useState(false);
  // 阅读填空二级菜单展开状态 + 当前视图筛选
  const [clozeExpanded, setClozeExpanded] = useState(false);
  const [clozeView, setClozeView] = useState<'all' | 'done' | 'pending' | 'star'>('all');
  const [clozeCurrentCatId, setClozeCurrentCatId] = useState<string>('');
  // 背景知识 / 阅读推荐 二级菜单展开状态（默认收起）
  const [bgExpanded, setBgExpanded] = useState(false);
  const [readExpanded, setReadExpanded] = useState(false);
  // cloze 分类列表 + 每个分类下题目数（从 clozeApi 读，跨模块广播同步）
  const [clozeCategories, setClozeCategories] = useState<ClozeCategory[]>([]);
  const [clozeExCount, setClozeExCount] = useState<Record<string, number>>({});
  const [clozeRenameTarget, setClozeRenameTarget] = useState<ClozeCategory | null>(null);
  const [clozeRenameValue, setClozeRenameValue] = useState('');
  /* —— 密码弹窗全新状态机：mode 决定文案，category 携带目标分类 —— */
  type ClozePwMode = 'rename' | 'delete';
  const [clozePw, setClozePw] = useState<{ open: boolean; mode: ClozePwMode; category: ClozeCategory | null; value: string; err: string }>({
    open: false, mode: 'rename', category: null, value: '', err: ''
  });

  // 背景知识 iframe 高度自适应 + 学科分类数据
  const [bgIframeH, setBgIframeH] = useState(800);
  const [bgCategories, setBgCategories] = useState<{ id: string; name: string; nameEn: string; count: number }[]>([]);
  const bgIframeRef = useRef<HTMLIFrameElement | null>(null);
  // 当前选中的学科分类（点击侧边栏二级项时 iframe 内部会滚动到对应学科）
  const [bgActiveCat, setBgActiveCat] = useState<string>('all');

  // 阅读推荐 iframe 高度 + 书目分类数据 + iframe ref
  const [readIframeH, setReadIframeH] = useState(800);
  const [readFixed, setReadFixed] = useState<{ id: string; label: string }[]>([]);
  const [readGroups, setReadGroups] = useState<{ id: string; name: string; cats: { id: string; name: string }[]; count: number }[]>([]);
  const readIframeRef = useRef<HTMLIFrameElement | null>(null);
  const [readActiveCat, setReadActiveCat] = useState<string>('all');

  // 背景知识 iframe 发来的密码弹窗请求（React modal，屏幕正中间）
  const BG_ADMIN_PASS = '11111111111';
  const [bgPwOpen, setBgPwOpen] = useState(false);
  const [bgPwValue, setBgPwValue] = useState('');
  const [bgPwErr, setBgPwErr] = useState('');
  const [bgPwSource, setBgPwSource] = useState<'bg' | 'reading'>('bg'); // 区分密码弹窗来自哪个 iframe

  // 背景知识 - 添加文章表单（React 弹窗，层级最高）
  const [bgAddOpen, setBgAddOpen] = useState(false);
  const [bgAddCatSel, setBgAddCatSel] = useState<string>('0'); // __new__ 表示新学科
  const [bgAddNewCatName, setBgAddNewCatName] = useState('');
  const [bgAddNewCatEn, setBgAddNewCatEn] = useState('');
  const [bgAddTitle, setBgAddTitle] = useState('');
  const [bgAddTitleEn, setBgAddTitleEn] = useState('');
  const [bgAddBody, setBgAddBody] = useState('');
  const [readerImmersive, setReaderImmersive] = useState(false); // 阅读推荐沉浸式模式（隐藏侧边栏）

  // 全局 message listener：高度 + 密码弹窗请求
  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      // 密码弹窗请求（来自背景知识 / 阅读推荐 iframe 的 + 按钮）
      if (e.data?.type === 'vocal-bg-open-pw') {
        setBgPwValue('');
        setBgPwErr('');
        setBgPwSource(e.data?.source === 'reading' ? 'reading' : 'bg');
        setBgPwOpen(true);
        return;
      }
      // 保存成功 → 关闭 React 上传弹窗
      if (e.data?.type === 'vocal-bg-save-done') {
        setBgAddOpen(false);
        // 清空表单
        setBgAddTitle(''); setBgAddTitleEn(''); setBgAddBody('');
        setBgAddCatSel('0'); setBgAddNewCatName(''); setBgAddNewCatEn('');
        return;
      }
      // 阅读推荐 iframe 打开/关闭阅读器 → 切换沉浸式模式
      if (e.data?.type === 'vocal-reader-open') {
        setReaderImmersive(true);
        return;
      }
      if (e.data?.type === 'vocal-reader-close') {
        setReaderImmersive(false);
        return;
      }
      if (e.data?.type !== 'vocal-bg-height' || typeof e.data.height !== 'number') return;
      // 判断来源：比较 message origin 和 iframe src
      const bgSrc = bgIframeRef.current?.getAttribute('src') || '';
      const rdSrc = readIframeRef.current?.getAttribute('src') || '';
      const bgOrigin = new URL(bgSrc, location.origin).origin;
      const rdOrigin = new URL(rdSrc, location.origin).origin;
      if (e.origin === bgOrigin) setBgIframeH(Math.max(600, e.data.height));
      else if (e.origin === rdOrigin) setReadIframeH(Math.max(600, e.data.height));
      else {
        // fallback：谁当前可见就给谁
        if (activeSection === 'background') setBgIframeH(Math.max(600, e.data.height));
        else if (activeSection === 'reading') setReadIframeH(Math.max(600, e.data.height));
      }
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, [activeSection]);

  // 订阅 cloze 分类变化：本页 clozeApi 操作 + cloze.html postMessage + storage 事件都能触发
  useEffect(() => {
    const refresh = () => {
      const s = clozeReadLocal();
      setClozeCategories(s.categories);
      const count: Record<string, number> = {};
      s.exercises.forEach((ex) => {
        const k = (ex.catId || '').trim();
        count[k] = (count[k] ?? 0) + 1;
      });
      setClozeExCount(count);
    };
    refresh();
    void clozeCloudLoad(true).then(() => refresh());
    const unsub = clozeOnChange((state) => {
      setClozeCategories(state.categories);
      const count: Record<string, number> = {};
      state.exercises.forEach((ex) => {
        const k = (ex.catId || '').trim();
        count[k] = (count[k] ?? 0) + 1;
      });
      setClozeExCount(count);
    });
    return unsub;
  }, []);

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

  // 首页空闲 1.5 秒后预加载内置词表 —— 用户点击卡片时大概率已好
  // 用纯 setTimeout 避免 requestIdleCallback 的兼容性风险
  useEffect(() => {
    const t = window.setTimeout(() => {
      loadBuiltInBooks().catch(() => {});
    }, 1500);
    return () => { window.clearTimeout(t); };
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
    <div className="min-h-screen w-full bg-[#FAF8F2]">
      <div className={`mx-auto flex min-h-screen w-full ${readerImmersive ? 'max-w-none' : 'max-w-[1600px] lg:max-w-[1600px] xl:max-w-[1800px]'}`}>

        {/* ======== 左侧侧边栏 ======== */}
        <aside
          className={`sticky top-0 hidden h-screen shrink-0 flex-col bg-[#FAF8F2] border-r border-[#E0E8DF] sm:flex sm:w-[200px] md:w-[220px] lg:w-[240px] xl:w-[260px] max-sm:w-full ${readerImmersive ? '!hidden' : ''}`}
        >
          {/* Logo - 与右侧 Hello 大标题顶部平行 */}
          <div className="flex items-center justify-center pt-16 pb-6 shrink-0">
            <img src="/logo.png" alt="尚远国际" className="w-[140px]" />
          </div>

          {/* 模块列表 - 整体下移，第一个与右侧固定词表标题平行 */}
          <nav className="mt-10 flex flex-col gap-1 px-4 overflow-y-auto min-h-0 flex-1"
            style={{ scrollbarWidth: 'thin', scrollbarColor: '#C7D5C0 transparent' }}
          >
            {/* 单词板块 - state 驱动高亮 */}
            <button
              onClick={() => setActiveSection('words')}
              className={cn(
                'group flex items-center gap-3 rounded-xl px-4 py-3 text-left transition',
                activeSection === 'words'
                  ? 'bg-[#234C3F] text-white shadow-sm'
                  : 'text-[#5A6B60] hover:bg-[#E8E4D8] hover:text-[#234C3F]'
              )}
            >
              <LayoutGrid className={cn('h-[18px] w-[18px]', activeSection === 'words' && 'text-white')} />
              <span className="text-[15px] tracking-wide font-semibold">单词板块</span>
            </button>

            {/* 听力精听 - 点击一级菜单只展开/收起二级菜单 */}
            <div>
              <button
                onClick={() => setListeningExpanded((v) => !v)}
                className={cn(
                  'group flex w-full items-center gap-3 rounded-xl px-4 py-3 text-left transition',
                  listeningExpanded
                    ? 'bg-[#E8E4D8] text-[#234C3F]'
                    : 'text-[#5A6B60] hover:bg-[#E8E4D8] hover:text-[#234C3F]'
                )}
              >
                <Volume2 className={cn('h-[18px] w-[18px]', listeningExpanded && 'text-[#234C3F]')} />
                <span className="flex-1 text-[15px] tracking-wide">听力精听</span>
                <ChevronDown className={cn(
                  'h-4 w-4 transition-transform duration-200',
                  listeningExpanded && 'rotate-180'
                )} />
              </button>
              {/* 二级菜单：四个精听分类 */}
              {listeningExpanded && (
                <div className="mt-1 ml-4 flex flex-col gap-0.5 border-l-2 border-[#E0E8DF] pl-3">
                  {LISTENING_CATEGORIES.map((c) => {
                    const subActive = activeSection === 'listening' && listeningCategory === c.id;
                    return (
                      <button
                        key={c.id}
                        onClick={() => {
                          setActiveSection('listening');
                          setListeningCategory(c.id);
                        }}
                        className={cn(
                          'rounded-lg px-3 py-1.5 text-left text-[13px] transition',
                          subActive
                            ? 'bg-[#C7D5C0] font-semibold text-[#234C3F]'
                            : 'text-[#6B7B70] hover:bg-[#E8E4D8] hover:text-[#234C3F]'
                        )}
                      >
                        {c.label}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* 阅读填空 - 点击一级菜单只展开/收起二级菜单 */}
            <div>
              <button
                onClick={() => setClozeExpanded((v) => !v)}
                className={cn(
                  'group flex w-full items-center gap-3 rounded-xl px-4 py-3 text-left transition',
                  clozeExpanded
                    ? 'bg-[#E8E4D8] text-[#234C3F]'
                    : 'text-[#5A6B60] hover:bg-[#E8E4D8] hover:text-[#234C3F]'
                )}
              >
                <PenLine className={cn('h-[18px] w-[18px]', clozeExpanded && 'text-[#234C3F]')} />
                <span className="flex-1 text-[15px] tracking-wide">阅读填空</span>
                <ChevronDown className={cn(
                  'h-4 w-4 transition-transform duration-200',
                  clozeExpanded && 'rotate-180'
                )} />
              </button>
              {/* 二级菜单 */}
              {clozeExpanded && (
                <div className="mt-1 ml-4 flex flex-col gap-0.5 border-l-2 border-[#E0E8DF] pl-3">
                  {/* —— 视图筛选 —— */}
                  {[
                    { v: 'all', label: '全部题目' },
                    { v: 'pending', label: '未完成' },
                    { v: 'done', label: '已完成' },
                    { v: 'star', label: '标星 ★' },
                  ].map((item) => {
                    const current = activeSection === 'cloze' && !clozeCurrentCatId && clozeView === item.v;
                    return (
                      <button
                        key={item.v}
                        onClick={() => {
                          setClozeView(item.v as typeof clozeView);
                          setClozeCurrentCatId('');
                          setActiveSection('cloze');
                          notifyClozeView({ type: item.v });
                        }}
                        className={cn(
                          'rounded-lg px-3 py-1.5 text-left text-[13px] transition',
                          current
                            ? 'bg-[#C7D5C0] font-semibold text-[#234C3F]'
                            : 'text-[#6B7B70] hover:bg-[#E8E4D8] hover:text-[#234C3F]'
                        )}
                      >
                        {item.label}
                      </button>
                    );
                  })}

                  {/* —— 分隔线 —— */}
                  <div className="my-1 h-px bg-[#D5DDD2]" />

                  {/* —— 动态分类列表 —— */}
                  <div className="px-3 text-[11px] font-semibold tracking-[0.1em] text-[#9AA59E] mb-0.5">
                    分类
                  </div>
                  {clozeCategories.length === 0 ? (
                    <div className="px-3 py-1 text-[11.5px] text-[#AAA] italic">
                      还没有分类
                    </div>
                  ) : (
                    clozeCategories.map((cat) => {
                      const current = activeSection === 'cloze' && clozeCurrentCatId === cat.id;
                      return (
                      <div key={cat.id} className="group flex items-center gap-1 rounded-lg px-2 py-0.5">
                        {/* 分类名（点击切换到该分类视图） */}
                        <button
                          onClick={() => {
                            setActiveSection('cloze');
                            setClozeCurrentCatId(cat.id);
                            notifyClozeView({ type: 'cat', catId: cat.id });
                          }}
                          className={cn(
                            'flex-1 truncate text-left rounded-md px-1 py-1 text-[12.5px] transition',
                            current
                              ? 'bg-[#C7D5C0] font-semibold text-[#234C3F]'
                              : 'text-[#6B7B70] hover:bg-[#E8E4D8] hover:text-[#234C3F]'
                          )}
                          title={`查看「${cat.name}」下的题目`}
                        >
                          {cat.name}
                          <span className="ml-1 text-[10.5px]" style={{ color: current ? '#234C3F' : '#AAA' }}>
                            · {clozeExCount[cat.id] ?? 0}
                          </span>
                        </button>
                        {/* 重命名 */}
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            setClozePw({ open: true, mode: 'rename', category: cat, value: '', err: '' });
                          }}
                          className="shrink-0 rounded p-1 text-[#9AA59E] opacity-0 transition hover:bg-[#E8E4D8] hover:text-[#234C3F] group-hover:opacity-100"
                          title="重命名"
                        >
                          <PenLine className="h-3 w-3" />
                        </button>
                        {/* 删除 */}
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            setClozePw({ open: true, mode: 'delete', category: cat, value: '', err: '' });
                          }}
                          className="shrink-0 rounded p-1 text-[#C4C0B4] opacity-0 transition hover:bg-[#FBE8E4] hover:text-[#8B3A2E] group-hover:opacity-100"
                          title="删除分类"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                      );
                    })
                  )}
                </div>
              )}
            </div>

            {/* 背景知识 - 点击一级菜单只展开/收起二级菜单 */}
            <div>
              <button
                onClick={() => setBgExpanded((v) => !v)}
                className={cn(
                  'group flex w-full items-center gap-3 rounded-xl px-4 py-3 text-left transition',
                  bgExpanded
                    ? 'bg-[#E8E4D8] text-[#234C3F]'
                    : 'text-[#5A6B60] hover:bg-[#E8E4D8] hover:text-[#234C3F]'
                )}
              >
                <Globe2 className={cn('h-[18px] w-[18px]', bgExpanded && 'text-[#234C3F]')} />
                <span className="flex-1 text-[15px] tracking-wide">背景知识</span>
                <ChevronDown className={cn(
                  'h-4 w-4 transition-transform duration-200',
                  bgExpanded && 'rotate-180'
                )} />
              </button>
              {bgExpanded && (
                <div className="mt-1 ml-4 flex flex-col gap-0.5 border-l-2 border-[#E0E8DF] pl-3">
                  {/* 固定项：全部学科 + 收藏 + 已读 */}
                  {[
                    { id: 'all', label: '全部学科' },
                    { id: 'fav', label: '★ 收藏篇章' },
                    { id: 'read', label: '✓ 已读篇章' },
                  ].map((item) => (
                    <button
                      key={item.id}
                      onClick={() => {
                        setActiveSection('background');
                        setBgActiveCat(item.id);
                        bgIframeRef.current?.contentWindow?.postMessage({ type: 'vocal-bg-filter', filter: item.id }, '*');
                      }}
                      className={cn(
                        'rounded-lg px-3 py-1.5 text-left text-[13px] transition',
                        activeSection === 'background' && bgActiveCat === item.id
                          ? 'bg-[#C7D5C0] font-semibold text-[#234C3F]'
                          : 'text-[#6B7B70] hover:bg-[#E8E4D8] hover:text-[#234C3F]'
                      )}
                    >
                      {item.label}
                    </button>
                  ))}
                  {/* 学科分类（动态从 background-handbook.html 的 BG_CATEGORIES 读取） */}
                  {bgCategories.length > 0 && (
                    <div className="mt-1 pt-1 border-t border-[#E0E8DF]">
                      {bgCategories.map((cat) => (
                        <button
                          key={cat.id}
                          onClick={() => {
                            setActiveSection('background');
                            setBgActiveCat(cat.id);
                            bgIframeRef.current?.contentWindow?.postMessage({ type: 'vocal-bg-filter', filter: cat.id }, '*');
                          }}
                          className={cn(
                            'flex w-full items-center justify-between rounded-lg px-3 py-1.5 text-left text-[13px] transition',
                            activeSection === 'background' && bgActiveCat === cat.id
                              ? 'bg-[#C7D5C0] font-semibold text-[#234C3F]'
                              : 'text-[#6B7B70] hover:bg-[#E8E4D8] hover:text-[#234C3F]'
                          )}
                        >
                          <span className="truncate">{cat.name}</span>
                          <span className="ml-2 shrink-0 text-[11px] text-[#9AA59E]">{cat.count}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* 阅读推荐 - 点击一级菜单只展开/收起二级菜单 */}
            <div>
              <button
                onClick={() => setReadExpanded((v) => !v)}
                className={cn(
                  'group flex w-full items-center gap-3 rounded-xl px-4 py-3 text-left transition',
                  readExpanded
                    ? 'bg-[#E8E4D8] text-[#234C3F]'
                    : 'text-[#5A6B60] hover:bg-[#E8E4D8] hover:text-[#234C3F]'
                )}
              >
                <BookMarked className={cn('h-[18px] w-[18px]', readExpanded && 'text-[#234C3F]')} />
                <span className="flex-1 text-[15px] tracking-wide">阅读推荐</span>
                <ChevronDown className={cn(
                  'h-4 w-4 transition-transform duration-200',
                  readExpanded && 'rotate-180'
                )} />
              </button>
              {readExpanded && (
                <div className="mt-1 ml-4 flex flex-col gap-0.5 border-l-2 border-[#E0E8DF] pl-3">
                  {/* 固定视图项：全部书目 / 正在阅读 / 已读完 / 书架 / 笔记 */}
                  {readFixed.length > 0 ? readFixed.map((item) => (
                    <button
                      key={item.id}
                      onClick={() => {
                        setActiveSection('reading');
                        setReadActiveCat(item.id);
                        readIframeRef.current?.contentWindow?.postMessage({ type: 'vocal-bg-filter', filter: item.id }, '*');
                      }}
                      className={cn(
                        'rounded-lg px-3 py-1.5 text-left text-[13px] transition',
                        activeSection === 'reading' && readActiveCat === item.id
                          ? 'bg-[#C7D5C0] font-semibold text-[#234C3F]'
                          : 'text-[#6B7B70] hover:bg-[#E8E4D8] hover:text-[#234C3F]'
                      )}
                    >
                      {item.label}
                    </button>
                  )) : (
                    <button
                      onClick={() => setActiveSection('reading')}
                      className={cn(
                        'rounded-lg px-3 py-1.5 text-left text-[13px] transition',
                        activeSection === 'reading'
                          ? 'bg-[#C7D5C0] font-semibold text-[#234C3F]'
                          : 'text-[#6B7B70] hover:bg-[#E8E4D8] hover:text-[#234C3F]'
                      )}
                    >
                      精读书架
                    </button>
                  )}
                  {/* 书目分组（按大类），每个大类下有子分类 */}
                  {readGroups.length > 0 && (
                    <div className="mt-1 pt-1 border-t border-[#E0E8DF]">
                      {readGroups.map((group) => (
                        <div key={group.id} className="mb-1">
                          <div className="px-3 py-1 text-[11px] font-semibold tracking-wider text-[#9AA59E] uppercase">
                            {group.name} {group.count > 0 && <span className="ml-1 text-[10px] normal-case">· {group.count} 本</span>}
                          </div>
                          {(group.cats || []).map((cat) => (
                            <button
                              key={cat.id}
                              onClick={() => {
                                setActiveSection('reading');
                                setReadActiveCat(cat.id);
                                readIframeRef.current?.contentWindow?.postMessage({ type: 'vocal-bg-filter', filter: cat.id }, '*');
                              }}
                              className={cn(
                                'block w-full rounded-lg px-3 py-1 text-left text-[12.5px] transition',
                                activeSection === 'reading' && readActiveCat === cat.id
                                  ? 'bg-[#C7D5C0] font-semibold text-[#234C3F]'
                                  : 'text-[#6B7B70] hover:bg-[#E8E4D8] hover:text-[#234C3F]'
                              )}
                            >
                              · {cat.name}
                            </button>
                          ))}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          </nav>
        </aside>

        {/* ======== 主内容区 ======== */}
        <main className={`min-w-0 flex-1 ${readerImmersive ? 'p-0' : 'px-4 sm:px-6 md:px-10 lg:px-14 pt-8 sm:pt-12 md:pt-16 pb-16'} relative overflow-x-hidden`}>

          {/* ======== 单词板块内容（默认显示） ======== */}
          {activeSection === 'words' && (
            <>
          {/* ======== Welcome 欢迎区 ======== */}
          <div className="mb-14">
            <h1 className="font-bold text-[40px] leading-none text-[#234C3F]" style={{ fontFamily: '"Times New Roman", Georgia, serif' }}>
              Hello! Everyone
            </h1>
            <p className="mt-3 text-[14px] text-[#8A968E] tracking-wide">
              盛年不重来，一日难再晨。及时当勉励，岁月不待人。
            </p>
          </div>

          {/* ======== 固定词表 ======== */}
          <section className="mb-16">
            <div className="mb-6 flex items-baseline gap-3">
              <h3 className="text-[16px] font-semibold text-[#234C3F]">固定词表</h3>
              <span className="text-[12px] text-[#9AA59E]">单词为背诵、检查时选择对应模式即可</span>
            </div>

            <div className="flex gap-4 items-stretch">
              {/* 初中 —— 墨绿（唯一一张深色卡） */}
              <div
                onClick={() => { void openBuiltInBook('built-in-junior'); }}
                className="group flex-1 cursor-pointer overflow-hidden rounded-2xl bg-[#234C3F] px-5 py-4 shadow-sm transition-all duration-200 hover:-translate-y-0.5 hover:shadow-md"
              >
                <div className="flex items-baseline gap-2">
                  <span className="text-[20px] font-bold text-white leading-none tracking-[0.15em]">初中</span>
                  <span className="text-[13px] text-white/80 tracking-[0.08em]">词汇</span>
                </div>
                <div className="mt-3 text-[11px] text-white/60 tracking-wide">
                  {juniorBook ? `${juniorBook.sheets.length}单元${juniorBook.sheets.reduce((s, sh) => s + sh.wordCount, 0)}词` : '加载中…'}
                </div>
              </div>

              {/* 高中 —— 白底鼠尾草边框 */}
              <div
                onClick={() => { void openBuiltInBook('built-in-senior'); }}
                className="group flex-1 cursor-pointer overflow-hidden rounded-2xl border border-[#D5E0D0] bg-white px-5 py-4 shadow-sm transition-all duration-200 hover:-translate-y-0.5 hover:border-[#B8C9B0] hover:shadow-md"
              >
                <div className="flex items-baseline gap-2">
                  <span className="text-[20px] font-bold text-[#234C3F] leading-none tracking-[0.15em]">高中</span>
                  <span className="text-[13px] text-[#5A6B60] tracking-[0.08em]">词汇</span>
                </div>
                <div className="mt-3 text-[11px] text-[#9AA59E] tracking-wide">
                  {seniorBook ? `${seniorBook.sheets.length}单元${seniorBook.sheets.reduce((s, sh) => s + sh.wordCount, 0)}词` : '加载中…'}
                </div>
              </div>

              {/* 四级 —— 白底鼠尾草边框 */}
              <div
                onClick={() => { void openBuiltInBook('built-in-cet4'); }}
                className="group flex-1 cursor-pointer overflow-hidden rounded-2xl border border-[#D5E0D0] bg-white px-5 py-4 shadow-sm transition-all duration-200 hover:-translate-y-0.5 hover:border-[#B8C9B0] hover:shadow-md"
              >
                <div className="flex items-baseline gap-2">
                  <span className="text-[20px] font-bold text-[#234C3F] leading-none tracking-[0.15em]">四级</span>
                  <span className="text-[13px] text-[#5A6B60] tracking-[0.08em]">词汇</span>
                </div>
                <div className="mt-3 text-[11px] text-[#9AA59E] tracking-wide">
                  {builtInBooks[0] ? `${builtInBooks[0].sheets.length}单元${builtInBooks[0].sheets.reduce((s, sh) => s + sh.wordCount, 0)}词` : '加载中…'}
                </div>
              </div>

              {/* 托福 —— 鼠尾草绿 */}
              <div
                onClick={() => { void openBuiltInBook('built-in-toefl'); }}
                className="group flex-1 cursor-pointer overflow-hidden rounded-2xl bg-[#C7D5C0] px-5 py-4 shadow-sm transition-all duration-200 hover:-translate-y-0.5 hover:shadow-md"
              >
                <div className="flex items-baseline gap-2">
                  <span className="text-[20px] font-bold text-[#234C3F] leading-none tracking-[0.15em]">托福</span>
                  <span className="text-[13px] text-[#3D5A4C] tracking-[0.08em]">词汇</span>
                </div>
                <div className="mt-3 text-[11px] text-[#5A6B60] tracking-wide">
                  {toeflBook ? `${toeflBook.sheets.length}单元${toeflBook.sheets.reduce((s, sh) => s + sh.wordCount, 0)}词` : '加载中…'}
                </div>
              </div>

              {/* 自己整理 —— 墨绿宽卡（跟初中卡同色系，4卡里唯一深色 accent） */}
              <div className="w-6" />
              <div
                onClick={() => { navigate('/collection'); }}
                className="group flex-[1.4] cursor-pointer overflow-hidden rounded-2xl bg-[#234C3F] px-5 py-4 shadow-sm transition-all duration-200 hover:-translate-y-0.5 hover:shadow-md hover:brightness-95"
              >
                <div className="flex items-baseline gap-2">
                  <span className="text-[20px] font-bold text-white leading-none tracking-[0.12em]">自己整理</span>
                  <span className="text-[13px] text-[#C7D5C0] tracking-[0.08em]">词汇</span>
                </div>
                <div className="mt-3 text-[11px] text-[#C7D5C0] tracking-wide">自己的生词表</div>
              </div>
            </div>
          </section>

          {/* ======== 自由上传词表 ======== */}
          <section>
            <div className="mb-5 flex items-center justify-between gap-4 flex-wrap">
              <div>
                <h3 className="text-[16px] font-semibold text-[#234C3F]">自由上传词表</h3>
                <p className="mt-1 text-[12px] text-[#9AA59E]">
                  共 {vocabularyBooks.length} 个词表，点击卡片进入选择 Sheet 与学习模式
                </p>
              </div>
              <div className="flex items-center gap-3">
                {/* 搜索框 */}
                <div className="relative">
                  <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#9AA59E]" />
                  <input
                    type="text"
                    value={bookSearch}
                    onChange={(e) => setBookSearch(e.target.value)}
                    placeholder="搜索上传词表"
                    className="h-10 w-52 rounded-full border border-[#D5D0C4] bg-white pl-10 pr-4 text-[13px] text-[#3D4A44] placeholder:text-[#9AA59E] outline-none transition focus:border-[#234C3F] focus:ring-2 focus:ring-[#C7D5C0]/50"
                  />
                </div>
                {/* 添加词表按钮 */}
                <button
                  type="button"
                  onClick={() => inputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 rounded-full bg-[#234C3F] px-5 py-2.5 text-[13px] font-semibold text-white shadow-sm transition hover:bg-[#1B3D32]"
                >
                  <Plus className="h-4 w-4" />
                  添加词表
                </button>
              </div>
            </div>

            {/* 上传状态提示条 */}
            {(status !== 'idle') && (
              <div className={cn(
                'mb-5 flex items-center gap-2 rounded-xl px-5 py-3 text-[13px] font-medium',
                status === 'loading' && 'bg-[#E0E8DF] text-[#234C3F]',
                status === 'success' && 'bg-[#E0E8DF] text-[#234C3F]',
                status === 'error' && 'bg-[#FBE8E4] text-[#8B3A2E]',
              )}>
                {status === 'loading' && <Loader2 className="h-4 w-4 animate-spin" />}
                {status === 'success' && <CheckCircle2 className="h-4 w-4" />}
                {status === 'error' && <AlertCircle className="h-4 w-4" />}
                {status === 'loading' && `正在解析 ${progressName} ...`}
                {status === 'success' && '词表导入成功！'}
                {status === 'error' && (errorMsg || '导入失败')}
              </div>
            )}

            <input
              ref={inputRef}
              type="file"
              accept=".xlsx,.xls"
              className="hidden"
              onChange={onFileInputChange}
            />

            {vocabularyBooks.length === 0 ? (
              <div
                onDragOver={(e) => { e.preventDefault(); setDragActive(true); }}
                onDragLeave={() => setDragActive(false)}
                onDrop={onDrop}
                onClick={() => inputRef.current?.click()}
                className={cn(
                  'cursor-pointer rounded-2xl border-2 border-dashed px-8 py-14 text-center transition-all',
                  dragActive
                    ? 'border-[#234C3F] bg-[#E8ECE3]'
                    : 'border-[#C7D5C0] bg-white hover:border-[#234C3F]/50',
                )}
              >
                <CloudUpload className="mx-auto mb-3 h-10 w-10 text-[#C4C0B4]" />
                <p className="text-[14px] text-[#5A6B60]">点击或拖拽 Excel 文件到此处添加词表</p>
                <p className="mt-1.5 text-[12px] text-[#9AA59E]">支持 .xlsx / .xls 格式</p>
              </div>
            ) : filteredBooks.length === 0 ? (
              <div className="rounded-2xl border border-[#C7D5C0] bg-white px-8 py-12 text-center">
                <FileSpreadsheet className="mx-auto mb-3 h-10 w-10 text-[#C4C0B4]" />
                <p className="text-[14px] text-[#9AA59E]">没有找到匹配的词表</p>
              </div>
            ) : (
              <div className="space-y-3">
                {filteredBooks.map((book) => {
                  const totalWords = book.sheets.reduce((s, sh) => s + sh.wordCount, 0);
                  return (
                    <div
                      key={book.id}
                      className="group relative flex items-center gap-5 rounded-2xl border border-[#E0E8DF] bg-white px-6 py-4 transition-all hover:border-[#C7D5C0] hover:shadow-[0_4px_16px_rgba(35,76,63,0.06)]"
                    >
                      {/* 左侧图标 */}
                      <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#E8ECE3]">
                        <FileSpreadsheet className="h-[22px] w-[22px] text-[#234C3F]" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <h4 className="truncate text-[14px] font-semibold text-[#234C3F]">{book.fileName}</h4>
                        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[12px] text-[#8A968E]">
                          <span>{book.sheets.length} 个单元</span>
                          <span className="text-[#D5DDD2]">·</span>
                          <span>{totalWords} 个单词</span>
                          <span className="text-[#D5DDD2]">·</span>
                          <span>上传于 {formatDate(book.uploadedAt)}</span>
                        </div>
                      </div>
                      {/* 右侧：删除在前，进入选择在后 */}
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          removeVocabularyBook(book.id);
                        }}
                        className="shrink-0 rounded-full p-2 text-[#C4C0B4] opacity-0 transition-all hover:bg-red-50 hover:text-red-500 group-hover:opacity-100"
                        title="删除词表"
                      >
                        <Trash2 className="h-[18px] w-[18px]" />
                      </button>
                      <button
                        onClick={() => goSelect(book.id)}
                        className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[#234C3F] px-5 py-2.5 text-[13px] font-semibold text-white shadow-sm transition hover:bg-[#1B3D32]"
                      >
                        进入选择
                        <ChevronRight className="h-4 w-4" />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
            </>
          )}

          {/* ======== 听力精听内容（嵌入 ListeningPage） ======== */}
          {activeSection === 'listening' && (
            <Suspense fallback={
              <div className="flex items-center justify-center py-40">
                <div className="h-8 w-8 animate-spin rounded-full border-[3px] border-[#234C3F] border-t-transparent" />
                <span className="ml-3 text-sm text-[#5A6B60]">加载听力精听目录…</span>
              </div>
            }>
              <ListeningPage embedded initialCategory={listeningCategory} />
            </Suspense>
          )}

          {/* ======== 阅读填空内容（嵌入 ClozePage embedded 模式） ======== */}
          {activeSection === 'cloze' && (
            <Suspense fallback={
              <div className="flex items-center justify-center py-40">
                <div className="h-8 w-8 animate-spin rounded-full border-[3px] border-[#234C3F] border-t-transparent" />
                <span className="ml-3 text-sm text-[#5A6B60]">加载阅读填空…</span>
              </div>
            }>
              <ClozePageEmbedded
                embedded
                embeddedView={
                  clozeCurrentCatId
                    ? { type: 'cat', catId: clozeCurrentCatId }
                    : { type: clozeView }
                }
              />
            </Suspense>
          )}

          {/* ======== 背景知识（iframe 嵌入 TOEFL 学科背景手册，高度自适应内容） ======== */}
          {/* 始终渲染 iframe（CSS 隐藏不展示），让分类数据在首次 mount 时就加载好 */}
          <div className={'mx-auto flex w-full min-h-0 flex-col ' + (activeSection !== 'background' ? 'hidden' : '')}>
            <div className="flex w-full overflow-hidden rounded-3xl border border-slate-200/80 bg-white shadow-[0_10px_40px_-14px_rgba(79,70,229,.18)]">
              <iframe
                ref={bgIframeRef}
                src="/background-handbook.html?embedded=1"
                title="背景知识"
                className="block w-full shrink-0 border-0 bg-white"
                style={{ height: bgIframeH }}
                onLoad={() => {
                  // iframe 加载完后：请求高度 + 读取学科分类数据
                  // 注意：IIFE 可能在 DOMContentLoaded 后才挂 BG_CATEGORIES，用重试兜底
                  let tries = 0;
                  const tryRead = () => {
                    try {
                      const cats = bgIframeRef.current?.contentWindow && (bgIframeRef.current.contentWindow as any).BG_CATEGORIES;
                      if (Array.isArray(cats) && cats.length > 0) {
                        setBgCategories(cats);
                        return;
                      }
                    } catch {}
                    tries++;
                    if (tries < 15) setTimeout(tryRead, 100); // 最多重试 15 次 = 1.5s
                  };
                  setTimeout(tryRead, 100);
                  // 请求高度也一起发
                  try { bgIframeRef.current?.contentWindow?.postMessage({ type: 'vocal-bg-request-height' }, '*'); } catch {}
                }}
              />
            </div>
          </div>

          {/* ======== 阅读推荐（iframe 嵌入精读书架，高度自适应） ======== */}
          {/* 始终渲染 iframe（CSS 隐藏不展示），让分类数据在首次 mount 时就加载好 */}
          <div className={'mx-auto flex w-full min-h-0 flex-col ' + (activeSection !== 'reading' ? 'hidden' : '')}>
            <div className={`flex w-full overflow-hidden ${readerImmersive ? '' : 'rounded-3xl border border-slate-200/80 bg-white shadow-[0_10px_40px_-14px_rgba(79,70,229,.18)]'}`}>
              <iframe
                ref={readIframeRef}
                src="/reading-shelf.html?embedded=1"
                title="阅读推荐"
                className="block w-full shrink-0 border-0 bg-white"
                style={{ height: readerImmersive ? '100vh' : readIframeH }}
                onLoad={() => {
                  // 阅读推荐：固定视图项 + 分类分组（带重试兜底）
                  let tries = 0;
                  const tryRead = () => {
                    try {
                      const w = readIframeRef.current?.contentWindow as any;
                      const fixed = w?.SHELF_FIXED;
                      const groups = w?.SHELF_CATEGORIES;
                      let got = false;
                      if (Array.isArray(fixed) && fixed.length > 0) { setReadFixed(fixed); got = true; }
                      if (Array.isArray(groups) && groups.length > 0) { setReadGroups(groups); got = true; }
                      if (got) return; // 两个都拿到了就停
                    } catch {}
                    tries++;
                    if (tries < 15) setTimeout(tryRead, 100);
                  };
                  setTimeout(tryRead, 100);
                  try { readIframeRef.current?.contentWindow?.postMessage({ type: 'vocal-bg-request-height' }, '*'); } catch {}
                }}
              />
            </div>
          </div>
        </main>
      </div>

      {/* ======== 全局弹窗层（在 flex 容器外，不受 aside/main 的 overflow 限制，z-index 最高） ======== */}

      {/* 密码弹窗（分类重命名 / 删除） */}
      {clozePw.open && clozePw.category && (() => {
        const PASS = '11111111111';
        const actionLabel = clozePw.mode === 'rename' ? '重命名分类' : '删除分类';
        const targetName = clozePw.category.name;
        const onOk = () => {
          if (clozePw.value !== PASS) { setClozePw((s) => ({ ...s, err: '密码错误' })); return; }
          if (clozePw.mode === 'rename') {
            setClozePw((s) => ({ ...s, open: false }));
            setClozeRenameTarget(clozePw.category);
            setClozeRenameValue(clozePw.category.name);
          } else {
            if (confirm(`确定删除分类「${targetName}」？分类下的题目会变为「未分类」，题目本身不会删除。`)) {
              clozeDeleteCategory(clozePw.category.id);
            }
            setClozePw((s) => ({ ...s, open: false }));
          }
        };
        const onClose = () => setClozePw((s) => ({ ...s, open: false }));
        return (
          <div onClick={onClose} className="fixed inset-0 z-[9999] flex items-center justify-center bg-[rgba(23,31,54,.3)] backdrop-blur-[2px] p-4">
            <div onClick={(e) => e.stopPropagation()} className="relative w-[min(380px,100%)] rounded-2xl bg-white px-6 pb-5 pt-6 shadow-[0_24px_60px_-16px_rgba(30,40,60,.28)]">
              <button onClick={onClose} className="absolute right-3 top-3 flex h-7 w-7 items-center justify-center rounded-full border-none bg-transparent text-[#B8C2BC] cursor-pointer text-[14px] hover:bg-[#F0EEE6] hover:text-[#234C3F]">✕</button>
              <div className="flex items-center gap-2.5">
                <span className="grid h-8 w-8 place-items-center rounded-full bg-[#E8ECE3] text-[#234C3F] text-[15px]">🔒</span>
                <h3 className="m-0 text-[16px] font-semibold text-[#234C3F]">需要密码</h3>
              </div>
              <p className="mt-2.5 mb-0 text-[13px] leading-relaxed text-[#6B7B70]">
                正在操作<span className="font-medium text-[#234C3F]">「{targetName}」</span> — {actionLabel}，该操作受保护
              </p>
              <input autoFocus type="password" value={clozePw.value}
                onChange={(e) => { setClozePw((s) => ({ ...s, value: e.target.value, err: '' })); }}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); onOk(); } if (e.key === 'Escape') onClose(); }}
                placeholder="请输入密码"
                className="mt-4 w-full h-12 rounded-xl border border-[#C7D5C0] bg-white px-4 text-[14px] outline-none text-[#234C3F] box-border focus:border-[#234C3F] focus:shadow-[0_0_0_3px_rgba(199,213,192,.4)]" />
              <div className="mt-2 min-h-[18px] text-[12px] text-[#8B3A2E]">{clozePw.err}</div>
              <div className="mt-4 flex items-center justify-end gap-3">
                <button onClick={onClose} className="border-none bg-transparent text-[#6B7B70] text-[13px] font-medium px-4 py-2 rounded-lg cursor-pointer hover:bg-[#F0EEE6]">取消</button>
                <button onClick={onOk} className="border-none bg-[#234C3F] text-white text-[13px] font-semibold px-5 py-2 rounded-lg cursor-pointer inline-flex items-center gap-1.5 shadow-[0_1px_2px_rgba(35,76,63,.2)] hover:bg-[#1E3A30]">✓ 确定</button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* 背景知识 iframe 发来的密码弹窗（+ 按钮 → 新增文章） */}
      {bgPwOpen && (() => {
        const isReading = bgPwSource === 'reading';
        const onOk = () => {
          if (bgPwValue !== BG_ADMIN_PASS) { setBgPwErr('密码错误'); return; }
          // 密码对了：关闭密码弹窗 → 等 DOM 消失 → 根据来源决定后续
          setBgPwOpen(false);
          setBgPwValue('');
          setBgPwErr('');
          setTimeout(() => {
            if (isReading) {
              // 阅读推荐 → 让 reading iframe 自己打开内部添加书目弹窗
              try {
                readIframeRef.current?.contentWindow?.postMessage({
                  type: 'vocal-bg-pw-result', ok: true, source: 'reading',
                }, '*');
              } catch {}
            } else {
              // 背景知识 → 打开 UploadPage React 上传弹窗
              try { bgIframeRef.current?.contentWindow?.postMessage({ type: 'vocal-bg-pw-result', ok: true }, '*'); } catch {}
              setBgAddOpen(true);
            }
          }, 50); // 等密码弹窗 DOM 先消失
        };
        const onClose = () => {
          setBgPwOpen(false);
          setBgPwValue('');
          setBgPwErr('');
        };
        return (
          <div onClick={onClose} className="fixed inset-0 z-[9999] flex items-center justify-center bg-[rgba(23,31,54,.3)] backdrop-blur-[2px] p-4">
            <div onClick={(e) => e.stopPropagation()} className="relative w-[min(380px,100%)] rounded-2xl bg-white px-6 pb-5 pt-6 shadow-[0_24px_60px_-16px_rgba(30,40,60,.28)]">
              <button onClick={onClose} className="absolute right-3 top-3 flex h-7 w-7 items-center justify-center rounded-full border-none bg-transparent text-[#B8C2BC] cursor-pointer text-[14px] hover:bg-[#F0EEE6] hover:text-[#234C3F]">✕</button>
              <div className="flex items-center gap-2.5">
                <span className="grid h-8 w-8 place-items-center rounded-full bg-[#E8ECE3] text-[#234C3F] text-[15px]">🔒</span>
                <h3 className="m-0 text-[16px] font-semibold text-[#234C3F]">需要密码</h3>
              </div>
              <p className="mt-2.5 mb-0 text-[13px] leading-relaxed text-[#6B7B70]">
                正在添加新文章到「<span className="font-medium text-[#234C3F]">背景知识</span>」，该操作受保护
              </p>
              <input autoFocus type="password" value={bgPwValue}
                onChange={(e) => { setBgPwValue(e.target.value); setBgPwErr(''); }}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); onOk(); } if (e.key === 'Escape') onClose(); }}
                placeholder="请输入密码"
                className="mt-4 w-full h-12 rounded-xl border border-[#C7D5C0] bg-white px-4 text-[14px] outline-none text-[#234C3F] box-border focus:border-[#234C3F] focus:shadow-[0_0_0_3px_rgba(199,213,192,.4)]" />
              <div className="mt-2 min-h-[18px] text-[12px] text-[#8B3A2E]">{bgPwErr}</div>
              <div className="mt-4 flex items-center justify-end gap-3">
                <button onClick={onClose} className="border-none bg-transparent text-[#6B7B70] text-[13px] font-medium px-4 py-2 rounded-lg cursor-pointer hover:bg-[#F0EEE6]">取消</button>
                <button onClick={onOk} className="border-none bg-[#234C3F] text-white text-[13px] font-semibold px-5 py-2 rounded-lg cursor-pointer inline-flex items-center gap-1.5 shadow-[0_1px_2px_rgba(35,76,63,.2)] hover:bg-[#1E3A30]">✓ 确定</button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* 背景知识 - 添加文章 React 弹窗（绝对在最上层，不依赖 iframe 内部弹窗） */}
      {bgAddOpen && (() => {
        const isNewCat = bgAddCatSel === '__new__';
        const onSubmit = () => {
          // 简单前端校验，完整校验在 iframe 的 saveArticleFromParent 里
          if (!bgAddTitle.trim()) { alert('请填写标题'); return; }
          if (!bgAddBody.trim()) { alert('请填写主要内容'); return; }
          if (isNewCat && !bgAddNewCatName.trim()) { alert('请填写新学科名称'); return; }
          try {
            bgIframeRef.current?.contentWindow?.postMessage({
              type: 'vocal-bg-save-article',
              data: {
                title: bgAddTitle,
                titleEn: bgAddTitleEn,
                body: bgAddBody,
                catSel: bgAddCatSel,
                newCatName: bgAddNewCatName,
                newCatEn: bgAddNewCatEn,
              },
            }, '*');
          } catch (e) { alert('保存失败，请重试'); }
        };
        const onClose = () => {
          setBgAddOpen(false);
          setBgAddTitle(''); setBgAddTitleEn(''); setBgAddBody('');
          setBgAddCatSel('0'); setBgAddNewCatName(''); setBgAddNewCatEn('');
        };
        // 构建分类选项：从 bgCategories 取名字，value 用数字索引（匹配 iframe GROUPS）
        const catOptions = bgCategories.map((cat, i) => ({ value: String(i), label: cat.name }));
        return (
          <div onClick={onClose} className="fixed inset-0 z-[9999] flex items-center justify-center bg-[rgba(23,31,54,.3)] backdrop-blur-[2px] p-4">
            <div onClick={(e) => e.stopPropagation()} className="relative w-[min(560px,100%)] max-h-[90vh] overflow-y-auto rounded-2xl bg-white px-7 pb-6 pt-6 shadow-[0_24px_60px_-16px_rgba(30,40,60,.28)]">
              <button onClick={onClose} className="absolute right-3 top-3 flex h-7 w-7 items-center justify-center rounded-full border-none bg-transparent text-[#B8C2BC] cursor-pointer text-[14px] hover:bg-[#F0EEE6] hover:text-[#234C3F]">✕</button>
              <h3 className="m-0 text-[17px] font-semibold text-[#234C3F]">添加文章</h3>
              <p className="mt-1 mb-0 text-[12.5px] leading-relaxed text-[#9AA59E]">正文中的「中文（English）」会自动转为核心词标注；手册里已有的学术术语也会自动标注。</p>

              {/* 学科分类 */}
              <div className="mt-4">
                <label className="block mb-1 text-[13px] font-semibold text-[#3d4a63]">学科分类</label>
                <select
                  value={bgAddCatSel}
                  onChange={(e) => setBgAddCatSel(e.target.value)}
                  className="w-full rounded-xl border border-[#C7D5C0] bg-white px-3 py-2.5 text-[14px] text-[#234C3F] outline-none focus:border-[#234C3F] focus:shadow-[0_0_0_3px_rgba(199,213,192,.4)]"
                >
                  {catOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                  <option value="__new__">＋ 添加为新学科</option>
                </select>
              </div>

              {/* 新学科名称/英文名 */}
              {isNewCat && (
                <div className="mt-3 grid grid-cols-2 gap-3">
                  <div>
                    <label className="block mb-1 text-[13px] font-semibold text-[#3d4a63]">新学科名称</label>
                    <input value={bgAddNewCatName} onChange={(e) => setBgAddNewCatName(e.target.value)}
                      placeholder="如：艺术史"
                      className="w-full rounded-xl border border-[#C7D5C0] bg-white px-3 py-2.5 text-[14px] text-[#234C3F] outline-none focus:border-[#234C3F] focus:shadow-[0_0_0_3px_rgba(199,213,192,.4)]" />
                  </div>
                  <div>
                    <label className="block mb-1 text-[13px] font-semibold text-[#3d4a63]">英文名称（选填）</label>
                    <input value={bgAddNewCatEn} onChange={(e) => setBgAddNewCatEn(e.target.value)}
                      placeholder="Art History"
                      className="w-full rounded-xl border border-[#C7D5C0] bg-white px-3 py-2.5 text-[14px] text-[#234C3F] outline-none focus:border-[#234C3F] focus:shadow-[0_0_0_3px_rgba(199,213,192,.4)]" />
                  </div>
                </div>
              )}

              {/* 标题 */}
              <div className="mt-3">
                <label className="block mb-1 text-[13px] font-semibold text-[#3d4a63]">标题</label>
                <input autoFocus value={bgAddTitle} onChange={(e) => setBgAddTitle(e.target.value)}
                  placeholder="中文标题"
                  className="w-full rounded-xl border border-[#C7D5C0] bg-white px-3 py-2.5 text-[14px] text-[#234C3F] outline-none focus:border-[#234C3F] focus:shadow-[0_0_0_3px_rgba(199,213,192,.4)]" />
              </div>

              {/* 英文标题 */}
              <div className="mt-3">
                <label className="block mb-1 text-[13px] font-semibold text-[#3d4a63]">英文标题（选填）</label>
                <input value={bgAddTitleEn} onChange={(e) => setBgAddTitleEn(e.target.value)}
                  placeholder="English Title"
                  className="w-full rounded-xl border border-[#C7D5C0] bg-white px-3 py-2.5 text-[14px] text-[#234C3F] outline-none focus:border-[#234C3F] focus:shadow-[0_0_0_3px_rgba(199,213,192,.4)]" />
              </div>

              {/* 主要内容 */}
              <div className="mt-3">
                <label className="block mb-1 text-[13px] font-semibold text-[#3d4a63]">主要内容</label>
                <textarea value={bgAddBody} onChange={(e) => setBgAddBody(e.target.value)}
                  placeholder="粘贴或输入文章正文，可用换行分段…"
                  rows={8}
                  className="w-full rounded-xl border border-[#C7D5C0] bg-white px-3 py-2.5 text-[14px] text-[#234C3F] outline-none focus:border-[#234C3F] focus:shadow-[0_0_0_3px_rgba(199,213,192,.4)] resize-y"
                />
              </div>

              {/* 按钮 */}
              <div className="mt-5 flex items-center justify-end gap-3 border-t border-[#E0E8DF] pt-4">
                <button onClick={onClose} className="border-none bg-transparent text-[#6B7B70] text-[13px] font-medium px-4 py-2 rounded-lg cursor-pointer hover:bg-[#F0EEE6]">取消</button>
                <button onClick={onSubmit} className="border-none bg-[#234C3F] text-white text-[13px] font-semibold px-5 py-2 rounded-lg cursor-pointer inline-flex items-center gap-1.5 shadow-[0_1px_2px_rgba(35,76,63,.2)] hover:bg-[#1E3A30]">添加</button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* 分类重命名弹窗 */}
      {clozeRenameTarget && (
        <div onClick={() => setClozeRenameTarget(null)} className="fixed inset-0 z-[9998] flex items-center justify-center bg-slate-900/40 backdrop-blur-sm">
          <div onClick={(e) => e.stopPropagation()} className="w-[340px] rounded-2xl bg-white p-5 shadow-2xl">
            <h3 className="text-[15px] font-semibold text-[#234C3F] mb-1">重命名分类</h3>
            <p className="text-[12px] text-[#9AA59E] mb-4">只修改分类名称，分类下的题目不受影响。</p>
            <input autoFocus value={clozeRenameValue} onChange={(e) => setClozeRenameValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  if (!clozeRenameValue.trim()) return;
                  const ok = clozeRenameCategory(clozeRenameTarget.id, clozeRenameValue.trim());
                  if (!ok) alert('重命名失败');
                  setClozeRenameTarget(null);
                } else if (e.key === 'Escape') setClozeRenameTarget(null);
              }}
              className="w-full rounded-xl border border-[#C7D5C0] bg-[#FAF8F2] px-3 py-2 text-[13px] text-[#234C3F] outline-none transition focus:border-[#234C3F] focus:ring-2 focus:ring-[#C7D5C0]/50" />
            <div className="mt-4 flex justify-end gap-2">
              <button onClick={() => setClozeRenameTarget(null)} className="rounded-lg px-3 py-1.5 text-[12.5px] text-[#9AA59E] hover:bg-[#E8E4D8]">取消</button>
              <button onClick={() => {
                if (!clozeRenameValue.trim()) return;
                const ok = clozeRenameCategory(clozeRenameTarget.id, clozeRenameValue.trim());
                if (!ok) alert('重命名失败');
                setClozeRenameTarget(null);
              }} className="rounded-lg bg-[#234C3F] px-4 py-1.5 text-[12.5px] font-semibold text-white hover:bg-[#1E3A30]">保存</button>
            </div>
          </div>
        </div>
      )}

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
            <div className="mx-auto mb-6 flex h-16 w-16 items-center justify-center rounded-2xl bg-[#234C3F] shadow-lg shadow-[#C7D5C0]">
              <Sparkles className="h-8 w-8 text-white" />
            </div>
            {/* 欢迎大标题 */}
            <h2 className="text-[#234C3F] text-3xl font-extrabold tracking-tight sm:text-4xl">
              尚远国际 · 背单词助手
            </h2>
            {/* 分隔细线 */}
            <div className="mx-auto mt-6 h-px w-24 bg-[#234C3F]" />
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
