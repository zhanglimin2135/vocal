/**
 * 应用入口 / 路由页面
 * 这是整个 React 应用的"总调度"：
 *   1. 页面一打开时调用 useAppStore().hydrate() 从 localStorage 填回之前保存过的词表
 *   2. 用 React Router 把 URL 路径和页面绑定起来
 *   3. 首页（背单词）同步加载，优先保证首屏；其它页面全部按路由拆包懒加载
 *   4. 首屏渲染完成后，在浏览器空闲时按批次预取听力精听 / 生词整理 / 背景知识
 */

import { BrowserRouter as Router, Routes, Route, Navigate } from 'react-router-dom';
import { lazy, Suspense, useEffect } from 'react';
// 背单词首页：保持同步加载，优先显示单词页内容
import UploadPage from '@/pages/UploadPage';
// 其余页面：路由级懒加载，点击对应入口时再下载各自的代码
const SelectPage = lazy(() => import('@/pages/SelectPage'));
const StudyPage = lazy(() => import('@/pages/StudyPage'));
const ListeningPage = lazy(() => import('@/pages/ListeningPage'));
const AudioSplitterPage = lazy(() => import('@/pages/AudioSplitterPage'));
const CET4Page = lazy(() => import('@/pages/CET4Page'));
const CollectionPage = lazy(() => import('@/pages/CollectionPage'));
const ClozePage = lazy(() => import('@/pages/ClozePage'));
// 全局 store
import { useAppStore } from '@/store/appStore';

/** 懒加载页面的过渡占位：一个轻量的居中转圈 */
function PageFallback() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-white">
      <div className="h-8 w-8 animate-spin rounded-full border-[3px] border-[#234C3F] border-t-transparent" />
    </div>
  );
}

function AppShell() {
  const hydrate = useAppStore((s) => s.hydrate);

  useEffect(() => {
    hydrate();
  }, [hydrate]);

  // 不再激进预取所有页面 —— 用户点击哪个再加载哪个，利用浏览器 HTTP 缓存 + Vite 产物文件名哈希天然缓存命中
  // 这样首页初始 idle 阶段的网络带宽不会被 500KB+ 的懒页面占用，首屏交互更流畅

  return (
    <Suspense fallback={<PageFallback />}>
      <Routes>
        <Route path="/" element={<UploadPage />} />
        <Route path="/select" element={<SelectPage />} />
        <Route path="/study" element={<StudyPage />} />
        <Route path="/listening" element={<ListeningPage />} />
        <Route path="/listening/splitter" element={<AudioSplitterPage />} />
        <Route path="/cloze" element={<ClozePage />} />
        <Route path="/cet4" element={<CET4Page />} />
        <Route path="/collection" element={<CollectionPage />} />
        {/* 旧路由重定向到新的听力精听页面，保证收藏链接不失效 */}
        <Route path="/reading-upload" element={<Navigate to="/listening" replace />} />
        <Route path="/reading" element={<Navigate to="/listening" replace />} />
        <Route path="*" element={<UploadPage />} />
      </Routes>
    </Suspense>
  );
}

export default function App() {
  return (
    <Router>
      <AppShell />
    </Router>
  );
}
