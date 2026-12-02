import { defineConfig, loadEnv, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tsconfigPaths from "vite-tsconfig-paths";
import { traeBadgePlugin } from 'vite-plugin-trae-solo-badge';
import hanyuHandler from "./api/hanyu";
import booksHandler from "./api/books";
import pingHandler from "./api/ping";
import lookupHandler from "./api/lookup";
import translateHandler from "./api/translate";
import voiceHandler from "./api/voice";
import clozeHandler from "./api/cloze";

/** 本地开发时把 /api/* 交给和 Vercel 相同的处理函数 */
function localApiPlugin(): Plugin {
  return {
    name: "local-api",
    configureServer(server) {
      const env = loadEnv(server.config.mode, process.cwd(), "");
      ["SUPABASE_URL", "SUPABASE_ANON_KEY", "VITE_SUPABASE_URL", "VITE_SUPABASE_ANON_KEY"].forEach((k) => {
        if (!process.env[k] && env[k]) process.env[k] = env[k];
      });
      server.middlewares.use("/api/hanyu", (req, res) => {
        void hanyuHandler(req as never, res as never);
      });
      server.middlewares.use("/api/books", (req, res) => {
        void booksHandler(req as never, res as never);
      });
      server.middlewares.use("/api/ping", (req, res) => {
        void pingHandler(req as never, res as never);
      });
      server.middlewares.use("/api/lookup", (req, res) => {
        void lookupHandler(req as never, res as never);
      });
      server.middlewares.use("/api/translate", (req, res) => {
        void translateHandler(req as never, res as never);
      });
      server.middlewares.use("/api/voice", (req, res) => {
        void voiceHandler(req as never, res as never);
      });
      server.middlewares.use("/api/cloze", (req, res) => {
        void clozeHandler(req as never, res as never);
      });
    },
  };
}

// https://vite.dev/config/
export default defineConfig({
  build: {
    sourcemap: 'hidden',
    chunkSizeWarningLimit: 600,
    rollupOptions: {
      output: {
        manualChunks(id) {
          // React/ReactDOM：公共依赖，单独 chunk 便于缓存
          if (id.includes('node_modules/react-dom') || id.includes('node_modules/react/')) {
            return 'react-vendor';
          }
          // zustand + zustand-persist：全局状态
          if (id.includes('node_modules/zustand')) {
            return 'zustand-vendor';
          }
          // lucide-react：图标库，大但全站用
          if (id.includes('node_modules/lucide-react')) {
            return 'lucide-vendor';
          }
          // xlsx：Excel 解析库，很大但只有上传页/Collection 页用
          if (id.includes('node_modules/xlsx')) {
            return 'xlsx-vendor';
          }
          // 内置词表数据文件（超大，确保独立 chunk 且仅按需加载）
          if (id.includes('/data/') && id.includes('Embedded')) {
            return 'embedded-books';
          }
          // react-router-dom
          if (id.includes('node_modules/react-router')) {
            return 'router-vendor';
          }
        },
      },
    },
  },
  plugins: [
    react({
      babel: {
        plugins: [
          'react-dev-locator',
        ],
      },
    }),
    traeBadgePlugin({
      variant: 'dark',
      position: 'bottom-right',
      prodOnly: true,
      clickable: true,
      clickUrl: 'https://www.trae.ai/solo?showJoin=1',
      autoTheme: true,
      autoThemeTarget: '#root'
    }), 
    tsconfigPaths(),
    localApiPlugin()
  ],
})
