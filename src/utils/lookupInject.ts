/**
 * 精听播放页「划词查义」注入脚本
 *
 * 背景：点击目录里的「本地网页」条目时，我们是用 Blob URL 打开「下载网页」生成的
 * 独立 HTML（内含音频与完整版文本）。那份文件是外部工具产出的，无法直接改它的源码，
 * 所以在打开前把下面这段脚本插到 </body> 之前，给它加上：
 *
 *   - 在完整版文本里选中单词 / 短语 / 句子 → 自动弹出释义卡片（无需额外点击）
 *   - 释义优先「有道词典」，其次「百度翻译」，最后 MyMemory 兜底
 *   - 单词附带英/美两套音标与发音（发音走有道发音接口，失败时用开放词典音频兜底）
 *   - 卡片样式贴近有道词典：单词标题、英 / 美 音标、喇叭按钮、词性释义、来源
 *   - 查词后点「＋ 加入词表」可把单词存入生词本（仅当前页面，关闭或切换页面即清空）
 *   - 生词本固定在页面最下面：序号 / 单词 / 英·美发音 / 释义
 *   - 生词本「检查」→ 选 5/7/10/15 秒限时 → 乱序辨音弹窗（听音回忆，倒计时结束揭晓）
 *
 * 说明：脚本运行在独立页面的 Shadow DOM 里，样式与播放页互不影响。
 */

const LOOKUP_SCRIPT = String.raw`
(function () {
  if (window.__vocalLookupInstalled) return;
  window.__vocalLookupInstalled = true;

  /* ===== 兜底：某些播放页导出工具漏定义的函数，空实现防报错 ===== */
  try {
    if (typeof window.focusRowIfPinned !== 'function') {
      window.focusRowIfPinned = function () {};
    }
    /* 未来还可能有别的函数漏定义，都在这补空实现 */
  } catch (e) { /* ignore */ }

  var host = document.createElement('div');
  host.id = '__vocal_lookup_root';
  host.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;z-index:2147483647;';
  var root = host.attachShadow ? host.attachShadow({ mode: 'open' }) : host;
  (document.body || document.documentElement).appendChild(host);

  /* ============================================================
   * 播放页整体风格向本站看齐 + 每句「复制」按钮
   *   只动页面背景、字体和句子卡片，不改变播放页原有功能
   * ============================================================ */
  (function () {
    var pageCss = document.createElement('style');
    pageCss.id = '__vocal_page_style';
    pageCss.textContent = [
      'body{background:linear-gradient(160deg,#f0f7ff 0%,#ffffff 45%,#f4f2ff 100%) !important;',
      'color:#252b3d !important;',
      'font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Hiragino Sans GB","Microsoft YaHei","Segoe UI",Roboto,sans-serif !important;}',
      /* 句子之间拉开距离：每句一张卡片 */
      '#list .row{position:relative !important;background:#fff !important;border:1px solid #eef1f6 !important;',
      'border-radius:14px !important;box-shadow:0 2px 12px rgba(32,40,76,.05) !important;margin:0 0 12px !important;}',
      /* 正在播放的那一句：明显高亮 */
      '#list .row.playing{background:#fff6f7 !important;border-color:#f9a8b8 !important;',
      'box-shadow:0 0 0 3px rgba(244,63,94,.12),0 4px 16px rgba(244,63,94,.10) !important;}',
      '#list .row.waiting{background:#fffdf3 !important;border-color:#fbd88a !important;}',
      /* 右下角有「有道翻译」来源标签时，进度条右侧留出位置，避免压住标签 */
      '#list .row.vocal-has-src .m2{padding-right:92px !important;}',
      /* 句子字号略增 */
      '#list .txt{font-size:17px !important;line-height:1.7 !important;color:#252b3d !important;}',
      /* 播放 / 复制按钮：圆角胶囊 */
      '#list .row button{border-radius:999px !important;}',
      '.vocal-copy{cursor:pointer;transition:color .15s,border-color .15s,background .15s;}',
      '.vocal-copy:hover{border-color:#c7bdf7 !important;color:#6556d9 !important;}',
      '.vocal-copy.done{background:#ecfdf5 !important;border-color:#a7f3d0 !important;color:#047857 !important;}',
      '.vocal-copy svg{width:13px;height:13px;display:block;}'
    ].join('');
    (document.head || document.documentElement).appendChild(pageCss);

    /* 复制到剪贴板（Clipboard API 不可用时退回 execCommand） */
    function copyText(text) {
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text).catch(function () { legacyCopy(text); });
          return;
        }
      } catch (e) { /* ignore */ }
      legacyCopy(text);
    }
    function legacyCopy(text) {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;left:-9999px;top:0;';
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); } catch (e) { /* ignore */ }
      document.body.removeChild(ta);
    }

    /* 取这一句的释义：先按常见类名找，找不到就把句子/时间以外的文字当释义 */
    function rowTranslation(row, sentEl) {
      /* 第一优先级：精准匹配纯译文容器，排除标签和来源 */
      var tx = row.querySelector('.tx');
      if (tx) {
        var tt = String(tx.textContent || '').trim();
        if (tt) return tt;
      }
      /* 第二优先级：匹配 .tr 容器但要排除里面的 .tag（释义）和 .src（有道翻译/Google翻译等来源标签） */
      var tr = row.querySelector('.tr');
      if (tr) {
        var clone = tr.cloneNode(true);
        var toRemove = clone.querySelectorAll('.src, .tag, .source, .from, .srcTag');
        for (var k = 0; k < toRemove.length; k++) toRemove[k].remove();
        var ct = String(clone.textContent || '').trim();
        if (ct) return ct;
      }
      /* 第三优先级：其他常见译文选择器 */
      var sels = ['.zh', '.cn', '.trans', '.translation', '.m1', '.m3', '.mean', '.def', '.cnText'];
      for (var i = 0; i < sels.length; i++) {
        var el = row.querySelector(sels[i]);
        if (el) {
          var t = String(el.textContent || '').trim();
          if (t) return t;
        }
      }
      /* 兜底：找 row 里除 m2/idx/src/tag/句子 之外最长的文本 */
      var cand = '';
      var nodes = row.querySelectorAll('div,span,p');
      for (var j = 0; j < nodes.length; j++) {
        var n = nodes[j];
        if (sentEl && (n === sentEl || n.contains(sentEl) || sentEl.contains(n))) continue;
        if (n.classList && (n.classList.contains('m2') || n.classList.contains('idx') ||
            n.classList.contains('src') || n.classList.contains('tag') ||
            n.classList.contains('source') || n.classList.contains('txt'))) continue;
        if (n.querySelector && n.querySelector('.txt')) continue;
        var t2 = String(n.textContent || '').trim();
        if (t2 && t2.length <= 400 && t2.length > cand.length) cand = t2;
      }
      return cand;
    }

    /* 「有道翻译」这类来源标签：固定到卡片右下角，正好在复制按钮下面靠右 */
    function placeSource(row) {
      if (row.dataset.vocalSrcPlaced === '1') return; // guard: 不重复处理
      var el = row.querySelector('.src, .from, .source, .srcTag');
      if (!el) {
        var cands = row.querySelectorAll('span,small,em,i');
        for (var i = 0; i < cands.length; i++) {
          var t = String(cands[i].textContent || '').trim();
          // 更严格：不仅要匹配，还要排除可能是句子文本/注释的长 span
          if (t && t.length <= 10 && t.length >= 3 && /(有道|百度|谷歌|腾讯|机器|DeepL).{0,2}翻译|网易|讯飞/.test(t)) { el = cands[i]; break; }
        }
      }
      if (!el) { row.dataset.vocalSrcPlaced = '1'; return; }
      row.classList.add('vocal-has-src');
      el.style.position = 'absolute';
      el.style.right = '16px';
      el.style.bottom = '12px';
      el.style.float = 'none';
      el.style.margin = '0';
      row.dataset.vocalSrcPlaced = '1';
    }

    function addCopyButtons() {
      var rows = document.querySelectorAll('#list .row');
      for (var i = 0; i < rows.length; i++) {
        var row = rows[i];
        placeSource(row);
        if (row.querySelector('.vocal-copy')) continue;
        /* 先找到本句的播放按钮：复制按钮克隆它的样式，保证大小、外形一致 */
        var playBtn = null;
        var btns = row.querySelectorAll('button');
        for (var b = 0; b < btns.length; b++) {
          if (!btns[b].classList.contains('vocal-copy')) { playBtn = btns[b]; break; }
        }
        var btn = playBtn
          ? playBtn.cloneNode(true)
          : document.createElement('button');
        btn.classList.add('vocal-copy');
        btn.classList.remove('playing', 'on', 'active');
        btn.removeAttribute('id');
        btn.removeAttribute('disabled');
        btn.removeAttribute('aria-label');
        var innerIds = btn.querySelectorAll('[id]');
        for (var k = 0; k < innerIds.length; k++) innerIds[k].removeAttribute('id');
        btn.type = 'button';
        btn.title = '复制句子与释义';
        btn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
          'stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="12" height="12" rx="2"></rect>' +
          '<path d="M5 15V5a2 2 0 0 1 2-2h10"></path></svg><span style="margin-left:4px">复制</span>';
        btn.style.display = 'inline-flex';
        btn.style.alignItems = 'center';
        btn.style.justifyContent = 'center';
        btn.style.marginLeft = '8px';
        if (playBtn && playBtn.offsetWidth > 0) {
          /* 与播放按钮完全同宽同高 */
          var pw = playBtn.offsetWidth;
          btn.style.boxSizing = 'border-box';
          btn.style.width = pw + 'px';
          btn.style.minWidth = pw + 'px';
          btn.style.paddingLeft = '0';
          btn.style.paddingRight = '0';
          btn.style.overflow = 'hidden';
        } else {
          btn.style.padding = '4px 10px';
          btn.style.border = '1px solid #e2e8f0';
          btn.style.borderRadius = '8px';
          btn.style.background = '#fff';
          btn.style.color = '#475569';
          btn.style.fontSize = '13px';
        }
        btn.addEventListener('click', function (e) {
          e.preventDefault();
          e.stopPropagation();
          var self = this;
          var owner = self.parentNode;
          while (owner && !(owner.classList && owner.classList.contains('row'))) owner = owner.parentNode;
          if (!owner) return;
          var sEl = owner.querySelector('.txt');
          var sent = sEl ? String(sEl.textContent || '').trim() : '';
          var tr = rowTranslation(owner, sEl);
          copyText(sent + (tr ? '\n' + tr : ''));
          /* 立即给出「已复制」反馈 */
          var label = self.querySelector('span');
          var old = label ? label.textContent : '';
          self.classList.add('done');
          if (label) label.textContent = '已复制';
          setTimeout(function () {
            self.classList.remove('done');
            if (label) label.textContent = old || '复制';
          }, 1200);
        });
        /* 紧跟在播放按钮后面：播放按钮因此往前让出位置，两个按钮左右并排 */
        var anchor = playBtn || row.querySelector('.txt') || row.lastChild;
        if (anchor && anchor.parentNode) anchor.parentNode.insertBefore(btn, anchor.nextSibling);
        else row.appendChild(btn);
        /* 父容器可能自带 flex gap，这里按实测间距把两按钮压到 4px */
        if (playBtn) {
          var gapNow = btn.getBoundingClientRect().left - playBtn.getBoundingClientRect().right;
          if (Math.abs(gapNow - 4) > 1) {
            var curMl = parseFloat(btn.style.marginLeft) || 0;
            btn.style.marginLeft = (curMl - (gapNow - 4)) + 'px';
          }
        }
      }
    }

    addCopyButtons();
    /* === 诊断开关：localStorage.setItem('vocal-dbg','1') 后刷新播放页 === */
    (function () {
      try {
        if (typeof localStorage === 'undefined' || localStorage.getItem('vocal-dbg') !== '1') return;
        setTimeout(function () {
          try {
            var rows = document.querySelectorAll('#list .row');
            var info = [];
            for (var i = 0; i < rows.length; i++) {
              var r = rows[i];
              var btns = r.querySelectorAll('button').length;
              var m2 = r.querySelector('.m2');
              var txt = r.querySelector('.txt');
              var copy = r.querySelector('.vocal-copy');
              var srcTag = r.querySelector('.src,.from,.source,.srcTag');
              var text = (txt ? txt.textContent : (r.textContent || '')).trim();
              var tm = m2 ? (m2.textContent || '').trim() : 'NO-m2';
              info.push((i+1) + '|btns=' + btns + '|copy=' + (copy?'Y':'N') + '|srcTag=' + (srcTag?'Y':'N') + '|m2=' + tm + '|text=' + text.substring(0,40));
            }
            console.log('=== vocal-dbg total=' + rows.length + ' ===');
            for (var j = 0; j < info.length; j++) console.log(info[j]);
          } catch (inner) {
            console.log('vocal-dbg inner error:', inner && inner.message);
          }
        }, 1000);
      } catch (outer) {
        /* 诊断代码报错不应影响主流程 */
      }
    })();
    var timer = null;
    var mo = new MutationObserver(function () {
      if (timer) clearTimeout(timer);
      timer = setTimeout(addCopyButtons, 120);
    });
    (function observe() {
      var list = document.getElementById('list');
      if (list) {
        mo.observe(list, { childList: true, subtree: true });
        addCopyButtons();
      } else {
        setTimeout(observe, 400);
      }
    })();
  })();

  var style = document.createElement('style');
  style.textContent = [
    '.card{position:absolute;box-sizing:border-box;background:#fff;border-radius:16px;',
    'box-shadow:0 12px 40px rgba(15,23,42,.18),0 2px 8px rgba(15,23,42,.08);',
    'border:1px solid #edf0f5;padding:16px 18px 12px;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",',
    '"PingFang SC","Microsoft YaHei",sans-serif;color:#1f2937;display:none;}',
    '.head{display:flex;align-items:flex-start;justify-content:space-between;gap:10px;}',
    '.title{flex:1;min-width:0;font-size:22px;font-weight:700;line-height:1.25;word-break:break-word;letter-spacing:-.2px;}',
    '.close{border:0;background:transparent;color:#b6bdc8;font-size:22px;line-height:1;cursor:pointer;',
    'padding:0 2px;margin-top:-3px;transition:color .15s;}',
    '.close:hover{color:#6b7280;}',
    '.pron{display:flex;flex-wrap:wrap;gap:16px;margin-top:8px;}',
    '.pronItem{display:inline-flex;align-items:center;gap:6px;}',
    '.pronLabel{font-size:13px;color:#9aa4b2;}',
    '.ipa{font-size:13.5px;color:#4b5563;font-family:Georgia,"Times New Roman",serif;}',
    '.spk{border:0;background:transparent;padding:0;cursor:pointer;display:inline-flex;align-items:center;',
    'color:#7c8696;transition:color .15s;}',
    '.spk:hover{color:#4f46e5;}',
    '.spk svg{width:17px;height:17px;display:block;}',
    '.divider{height:1px;background:#eef1f6;margin:11px 0 9px;}',
    '.def{font-size:14.5px;line-height:1.75;color:#374151;margin:0 0 5px;word-break:break-word;}',
    '.related{font-size:12px;line-height:1.6;color:#8b93a1;margin-top:7px;word-break:break-word;}',
    '.related span{color:#6b7280;}',
    '.foot{margin-top:10px;display:flex;align-items:center;justify-content:space-between;gap:8px;}',
    '.src{font-size:11px;color:#a3aab6;}',
    '.hint{font-size:12px;color:#9aa4b2;}',
    '.dot{display:inline-block;width:6px;height:6px;border-radius:50%;background:#6366f1;margin-right:6px;',
    'vertical-align:middle;animation:pulse 1s ease-in-out infinite;}',
    '@keyframes pulse{0%,100%{opacity:.35}50%{opacity:1}}',
    /* ---- 加入词表按钮（卡片右上角，× 左侧） ---- */
    '.hright{display:flex;align-items:center;gap:8px;flex:0 0 auto;}',
    '.addbtn{border:1px solid #ddd6fe;background:#f5f3ff;color:#5b21b6;font-size:12px;font-weight:600;',
    'padding:5px 10px;border-radius:8px;cursor:pointer;white-space:nowrap;transition:background .15s,color .15s;}',
    '.addbtn:hover{background:#ede9fe;}',
    '.addbtn.done{background:#ecfdf5;border-color:#a7f3d0;color:#047857;}',
    /* ---- 生词本面板（参考导出错词卡片） ---- */
    '.book{position:relative;margin:26px auto 44px;width:calc(100% - 32px);max-width:1080px;background:#fff;',
    'border-radius:22px;box-shadow:0 8px 30px rgba(15,23,42,.10);border:1px solid #eef1f6;',
    'display:none;flex-direction:column;overflow:hidden;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",',
    '"PingFang SC","Microsoft YaHei",sans-serif;color:#1f2937;}',
    '.book.show{display:flex;}',
    '.bookHead{display:flex;align-items:center;gap:12px;padding:14px 20px;border-bottom:1px solid #f1f5f9;}',
    '.bookIcon{flex:0 0 auto;width:44px;height:44px;border-radius:14px;background:linear-gradient(135deg,#8b5cf6,#a855f7);',
    'color:#fff;display:flex;align-items:center;justify-content:center;box-shadow:0 8px 20px rgba(139,92,246,.35);}',
    '.bookIcon svg{width:22px;height:22px;}',
    '.bookTitles{flex:1;min-width:0;}',
    '.bookTitle{font-size:15px;font-weight:800;color:#0f172a;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
    '.bookSub{margin-top:3px;font-size:12px;color:#64748b;}',
    '.bookSub b{color:#7c3aed;font-weight:800;}',
    '.bookActions{display:flex;align-items:center;gap:8px;}',
    '.chk{display:inline-flex;align-items:center;gap:5px;border:0;background:linear-gradient(135deg,#8b5cf6,#7c3aed);',
    'color:#fff;font-size:13px;font-weight:700;padding:8px 16px;border-radius:12px;cursor:pointer;',
    'box-shadow:0 8px 18px rgba(124,58,237,.28);}',
    '.chk:hover{filter:brightness(1.07);}',
    '.chk svg{width:14px;height:14px;}',
    '.bookList{padding:4px 20px 8px;}',
    '.row{display:grid;grid-template-columns:2.6rem minmax(0,10rem) 4.4rem minmax(0,1fr) 2.2rem;align-items:center;',
    'gap:18px;padding:11px 0;border-bottom:1px solid #f4f6fa;font-size:14px;}',
    '.row:last-child{border-bottom:0;}',
    '.del{display:inline-flex;align-items:center;justify-content:center;width:26px;height:26px;border:0;',
    'border-radius:8px;background:transparent;color:#cbd5e1;cursor:pointer;transition:background .15s,color .15s;}',
    '.del svg{width:15px;height:15px;display:block;}',
    '.del:hover{background:#fff1f2;color:#e11d48;}',
    '.idx{color:#94a3b8;font-size:13px;font-weight:600;text-align:center;font-variant-numeric:tabular-nums;}',
    '.wd{font-weight:700;color:#0f172a;font-size:15px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
    '.pronMini{display:flex;gap:5px;align-items:center;}',
    '.pmini{border:1px solid #e5e7eb;background:#fff;color:#64748b;font-size:11px;line-height:1;',
    'padding:4px 7px;border-radius:7px;cursor:pointer;}',
    '.pmini:hover{border-color:#c4b5fd;color:#7c3aed;background:#f5f3ff;}',
    '.mn{color:#475569;font-size:13.5px;line-height:1.55;word-break:break-word;}',
    '.bookFoot{display:flex;gap:10px;padding:12px 20px 14px;border-top:1px solid #f1f5f9;background:#fbfcfe;}',
    '.copy{flex:1;display:inline-flex;align-items:center;justify-content:center;gap:7px;border:0;',
    'background:linear-gradient(135deg,#8b5cf6,#7c3aed);color:#fff;font-size:13.5px;font-weight:700;padding:11px 0;',
    'border-radius:14px;cursor:pointer;box-shadow:0 10px 22px rgba(124,58,237,.3);}',
    '.copy:hover{filter:brightness(1.06);}',
    '.copy svg{width:16px;height:16px;}',
    '.fold{border:1px solid #e2e8f0;background:#fff;color:#475569;font-size:13px;font-weight:600;padding:11px 22px;',
    'border-radius:14px;cursor:pointer;}',
    '.fold:hover{border-color:#c4b5fd;color:#7c3aed;}',
    '.imp{display:inline-flex;align-items:center;justify-content:center;gap:6px;border:1px solid #c7d2fe;',
    'background:#eef2ff;color:#4f46e5;font-size:13px;font-weight:600;padding:11px 18px;border-radius:14px;cursor:pointer;}',
    '.imp:hover{background:#e0e7ff;border-color:#a5b4fc;}',
    '.imp svg{width:15px;height:15px;}',
    /* ---- 提示条 ---- */
    '.toast{position:fixed;left:50%;bottom:72px;transform:translateX(-50%);background:rgba(17,24,39,.9);color:#fff;',
    'font-size:12.5px;padding:8px 16px;border-radius:999px;opacity:0;transition:opacity .2s;pointer-events:none;',
    'font-family:-apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;}',
    '.toast.on{opacity:1;}',
    /* ---- 限时选择弹窗 ---- */
    '.pick{position:fixed;inset:0;background:rgba(15,23,42,.55);backdrop-filter:blur(4px);display:none;',
    'align-items:center;justify-content:center;padding:0 20px;z-index:2147483647;',
    'font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;}',
    '.pick.show{display:flex;}',
    '.pickCard{position:relative;width:min(460px,calc(100vw - 40px));background:#fff;border-radius:24px;padding:24px;',
    'box-shadow:0 24px 64px rgba(15,23,42,.32);}',
    '.pickTop{display:flex;align-items:center;gap:12px;margin-bottom:18px;padding-right:28px;}',
    '.pickIcon{flex:0 0 auto;width:48px;height:48px;border-radius:16px;background:linear-gradient(135deg,#8b5cf6,#a855f7);',
    'color:#fff;display:flex;align-items:center;justify-content:center;box-shadow:0 10px 22px rgba(139,92,246,.35);}',
    '.pickIcon svg{width:24px;height:24px;}',
    '.pickTitle{font-size:18px;font-weight:800;color:#0f172a;}',
    '.pickDesc{margin-top:4px;font-size:12px;color:#64748b;}',
    '.px{position:absolute;right:14px;top:14px;width:32px;height:32px;border:0;border-radius:50%;background:transparent;',
    'color:#94a3b8;font-size:20px;line-height:1;cursor:pointer;}',
    '.px:hover{background:#f1f5f9;color:#475569;}',
    '.pickGrid{display:grid;grid-template-columns:1fr 1fr;gap:12px;}',
    '.pickBtn{display:flex;flex-direction:column;align-items:center;gap:4px;padding:18px 0 14px;border:2px solid #e2e8f0;',
    'border-radius:18px;background:#fff;cursor:pointer;transition:.15s;}',
    '.pickBtn:hover{border-color:#a78bfa;background:#f5f3ff;}',
    '.pickBtn b{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:30px;font-weight:900;',
    'color:#7c3aed;line-height:1;}',
    '.pickBtn span{font-size:12px;color:#64748b;}',
    /* ---- 辨音计时弹窗（听音辨义计时模式） ---- */
    '.recite{position:fixed;inset:0;background:rgba(15,23,42,.62);backdrop-filter:blur(6px);display:none;',
    'align-items:center;justify-content:center;padding:20px 10px;overflow:auto;z-index:2147483647;',
    'font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;}',
    '.recite.show{display:flex;}',
    '.rwrap{display:flex;align-items:center;gap:14px;width:100%;max-width:660px;margin:auto;}',
    '.nav{flex:0 0 auto;display:flex;align-items:center;justify-content:center;width:42px;height:42px;border:0;',
    'border-radius:50%;background:#fff;color:#475569;font-size:20px;line-height:1;cursor:pointer;',
    'box-shadow:0 8px 20px rgba(15,23,42,.2);transition:.15s;}',
    '.nav:hover:not(:disabled){background:#f5f3ff;color:#7c3aed;}',
    '.nav:disabled{background:rgba(226,232,240,.85);color:#cbd5e1;cursor:not-allowed;}',
    '.rbox{flex:1;min-width:0;background:#fff;border-radius:24px;overflow:hidden;user-select:none;',
    'box-shadow:0 24px 64px rgba(15,23,42,.35);}',
    '.rhead{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:13px 22px;',
    'background:linear-gradient(90deg,#f5f3ff,#faf5ff);border-bottom:1px solid #f1f5f9;}',
    '.rstat{display:flex;align-items:center;gap:5px;font-size:13px;font-weight:700;color:#334155;flex-wrap:wrap;}',
    '.rstat svg{width:14px;height:14px;color:#7c3aed;}',
    '.rstat .dot2{width:4px;height:4px;border-radius:50%;background:#cbd5e1;margin:0 2px;}',
    '.rstat .cur{color:#7c3aed;}',
    '.rstat .star{color:#d97706;}',
    '.rstat .acc{color:#059669;font-weight:800;}',
    '.rstat .acc.bad{color:#e11d48;}',
    '.rx{flex:0 0 auto;border:0;background:transparent;color:#94a3b8;font-size:22px;line-height:1;cursor:pointer;',
    'padding:0 2px;}',
    '.rx:hover{color:#475569;}',
    '.rbar{height:6px;background:#f1f5f9;}',
    '.rbarIn{height:100%;border-radius:999px;background:linear-gradient(90deg,#8b5cf6,#a855f7);',
    'transition:width .6s ease-out;}',
    '.rbody{padding:24px 24px 20px;text-align:center;}',
    '.ring{position:relative;width:80px;height:80px;margin:0 auto 16px;}',
    '.ring svg{width:80px;height:80px;transform:rotate(-90deg);display:block;}',
    '.ringNum{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-size:24px;',
    'font-weight:900;color:#7c3aed;font-variant-numeric:tabular-nums;}',
    '.starTag{display:flex;align-items:center;justify-content:center;gap:4px;margin-top:6px;font-size:12px;',
    'font-weight:600;color:#d97706;}',
    '.starTag svg{width:12px;height:12px;}',
    '.bigspk{width:96px;height:96px;border:0;border-radius:50%;background:linear-gradient(135deg,#8b5cf6,#a855f7);',
    'color:#fff;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;',
    'box-shadow:0 14px 30px rgba(139,92,246,.42);transition:transform .15s;}',
    '.bigspk:hover{transform:scale(1.05);}',
    '.bigspk svg{width:44px;height:44px;}',
    '.rhint{margin-top:16px;font-size:13px;font-weight:500;color:#64748b;}',
    '.rshow{margin-top:16px;min-height:2.5rem;}',
    '.rshowBtn{border:0;background:transparent;font-family:inherit;cursor:pointer;padding:0;width:100%;}',
    '.rshowBtn p{margin:0;}',
    '.rplaceholder{font-size:26px;font-weight:900;color:#94a3b8;opacity:.45;letter-spacing:-.2px;}',
    '.rword{font-size:34px;font-weight:900;color:#0f172a;letter-spacing:-.5px;line-height:1.2;word-break:break-word;}',
    '.rdiv{width:64px;height:1px;background:#ddd6fe;margin:14px auto;}',
    '.rmean{font-size:18px;line-height:1.65;color:#0f172a;word-break:break-word;}',
    '.rfoot{border-top:1px solid #f1f5f9;background:#fafbfe;padding:15px 22px 17px;}',
    '.rbtns{display:flex;gap:10px;}',
    '.rbtn{flex:1;display:inline-flex;align-items:center;justify-content:center;gap:7px;border:0;padding:13px 0;',
    'border-radius:16px;font-size:15px;font-weight:700;color:#fff;cursor:pointer;transition:.15s;}',
    '.rbtn svg{width:18px;height:18px;}',
    '.rbtn.ok{background:linear-gradient(90deg,#10b981,#14b8a6);box-shadow:0 10px 22px rgba(16,185,129,.3);}',
    '.rbtn.mark{background:linear-gradient(90deg,#fbbf24,#f97316);box-shadow:0 10px 22px rgba(249,115,22,.3);}',
    '.rbtn.ghost{background:#fff;border:1px solid #e2e8f0;color:#475569;box-shadow:none;}',
    '.rbtn:hover{filter:brightness(1.05);}',
    '.rbtn:active{transform:translateY(1px);}',
    '.rkeys{margin-top:10px;text-align:center;font-size:11px;color:#94a3b8;}',
    '.rdone{text-align:left;padding:22px 22px 24px;}',
    '.rdone h4{margin:0 0 6px;font-size:17px;font-weight:800;color:#0f172a;line-height:1.4;word-break:break-word;}',
    '.rdone p{margin:0 0 16px;font-size:13px;color:#64748b;}',
    '.rdone .rbtns{justify-content:center;}',
    '.rdone .rbtn{flex:0 0 auto;padding:11px 26px;font-size:14px;}',
    '.rdone .dlabel{display:flex;align-items:center;justify-content:space-between;margin:0 0 6px;font-size:12px;',
    'font-weight:700;color:#94a3b8;}',
    '.rdone .dlist{max-height:46vh;overflow:auto;text-align:left;margin:0 0 16px;border-top:1px solid #f1f5f9;}',
    '.rdone .drow{display:grid;grid-template-columns:2.6rem minmax(0,10rem) minmax(0,1fr);gap:18px;align-items:center;',
    'padding:11px 0;border-bottom:1px solid #f4f6fa;font-size:14px;}',
    '.rdone .didx{color:#94a3b8;font-size:13px;font-weight:600;text-align:center;',
    'font-variant-numeric:tabular-nums;}',
    '.rdone .dwd{font-weight:700;color:#0f172a;font-size:15px;word-break:break-word;}',
    '.rdone .dmn{color:#475569;line-height:1.5;word-break:break-word;}',
    '.rdone .dempty{padding:10px 0 16px;font-size:13px;color:#94a3b8;}',
    '@keyframes deplete{from{stroke-dashoffset:0}to{stroke-dashoffset:100}}',
    '@keyframes tone{0%{stroke:#8b5cf6}60%{stroke:#f59e0b}100%{stroke:#ef4444}}',
    '@keyframes toneText{0%{color:#7c3aed}60%{color:#d97706}100%{color:#e11d48}}'
  ].join('');
  root.appendChild(style);

  var card = document.createElement('div');
  card.className = 'card';
  root.appendChild(card);

  var currentToken = 0;
  var cache = {};

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  function hide() {
    card.style.display = 'none';
  }

  function speakerButton(onClick) {
    var btn = document.createElement('button');
    btn.className = 'spk';
    btn.type = 'button';
    btn.title = '播放发音';
    btn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
      'stroke-linecap="round" stroke-linejoin="round"><path d="M11 5 6 9H2v6h4l5 4V5z"></path>' +
      '<path d="M15.5 8.5a5 5 0 0 1 0 7"></path><path d="M18.5 5.5a9 9 0 0 1 0 13"></path></svg>';
    btn.onclick = function (e) {
      e.stopPropagation();
      onClick();
    };
    return btn;
  }

  // ---------- 生词本（仅当前页面内存，关闭页面即清空） ----------

  var WB_KEY = 'vocal_listening_wordbook_v1';
  var bookCollapsed = false;
  var quizTimer = null;
  var quizState = null;
  var quizPaintShow = null;

  /** 播放页标题（目录标题），由 injectLookup 注入时写入 */
  function resolvePageTitle() {
    var t = '';
    try { t = String(window.__vocalPageTitle || ''); } catch (e) { t = ''; }
    if (!t) t = String(document.title || '').replace(/·\s*逐句听练.*$/, '').trim();
    return t || '精听生词本';
  }
  var PAGE_TITLE = resolvePageTitle();

  /** 常用图标（线性风格，颜色跟随 currentColor） */
  var ICON = {
    timer: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"></circle><path d="M12 7v5l3 2"></path></svg>',
    copy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="12" height="12" rx="2"></rect><path d="M5 15V5a2 2 0 0 1 2-2h10"></path></svg>',
    download: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg>',
    check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"></path></svg>',
    star: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1-5.4-2.9-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z"></path></svg>',
    speaker: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5 6 9H2v6h4l5 4V5z"></path><path d="M15.5 8.5a5 5 0 0 1 0 7"></path><path d="M18.5 5.5a9 9 0 0 1 0 13"></path></svg>',
    book: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"></path><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"></path></svg>'
  };

  // 生词本挂到页面内容末尾（文档流内）：永远在「全文」下方，逐条向下排，不遮挡原文
  var bookHost = document.createElement('div');
  bookHost.id = '__vocal_book_root';
  bookHost.style.cssText = 'display:block;width:100%;box-sizing:border-box;';
  (document.body || document.documentElement).appendChild(bookHost);
  var bookRoot = bookHost.attachShadow ? bookHost.attachShadow({ mode: 'open' }) : bookHost;
  if (bookRoot !== bookHost) bookRoot.appendChild(style.cloneNode(true));

  var bookEl = document.createElement('div');
  bookEl.className = 'book';
  bookRoot.appendChild(bookEl);

  var pickEl = document.createElement('div');
  pickEl.className = 'pick';
  root.appendChild(pickEl);

  var reciteEl = document.createElement('div');
  reciteEl.className = 'recite';
  root.appendChild(reciteEl);

  var toastEl = document.createElement('div');
  toastEl.className = 'toast';
  root.appendChild(toastEl);
  var toastTimer = null;

  function toast(msg) {
    toastEl.textContent = msg;
    toastEl.className = 'toast on';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.className = 'toast'; }, 1500);
  }

  // 生词本只保存在当前页面内存中：关闭标签页或打开其他目录条目后自动清空，
  // 不同精听页面之间不共享词表。
  var bookStore = [];

  // 清理旧版本遗留在本机的跨页面生词本数据
  try { localStorage.removeItem(WB_KEY); } catch (e) {}

  function loadBook() {
    return bookStore;
  }

  function saveBook(arr) {
    bookStore = arr;
  }

  function findInBook(word) {
    var list = loadBook();
    var lower = String(word).toLowerCase();
    for (var i = 0; i < list.length; i++) {
      if (String(list[i].word).toLowerCase() === lower) return true;
    }
    return false;
  }

  /** 把当前查询结果加入生词本（单词 + 音标 + 释义） */
  function addToBook(data) {
    var word = String((data && data.title) || '').trim();
    if (!word) return;
    var list = loadBook();
    if (findInBook(word)) { toast('已在生词本中'); return; }
    var wasEmpty = list.length === 0;
    list.push({
      word: word,
      uk: data.uk || '',
      us: data.us || '',
      meaning: (data.defs || []).join('；')
    });
    saveBook(list);
    toast('已加入生词本');
    renderBook();
    // 首次加入时把生词本滚动到可视区（它位于全文下方）
    if (wasEmpty) {
      try { bookEl.scrollIntoView({ behavior: 'smooth', block: 'end' }); } catch (e) {}
    }
  }

  /** 一键复制文本：第 1 行播放页标题，之后每行「序号\t单词\t释义」 */
  function buildCopyText() {
    var list = loadBook();
    var lines = [PAGE_TITLE];
    for (var i = 0; i < list.length; i++) {
      lines.push((i + 1) + '\t' + list[i].word + '\t' + (list[i].meaning || ''));
    }
    return lines.join('\n');
  }

  function fallbackCopy(text) {
    try {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;';
      (document.body || document.documentElement).appendChild(ta);
      ta.select();
      var ok = document.execCommand('copy');
      if (ta.parentNode) ta.parentNode.removeChild(ta);
      return !!ok;
    } catch (e) { return false; }
  }

  /** 复制任意文本（Clipboard API，失败走 execCommand 兜底），并给出提示 */
  function copyToClipboard(text) {
    function done(ok) { toast(ok ? '已复制到剪贴板' : '复制失败，请手动选择'); }
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(function () { done(true); }, function () {
          done(fallbackCopy(text));
        });
        return;
      }
    } catch (e) { /* 继续走兜底 */ }
    done(fallbackCopy(text));
  }

  function copyBook() {
    copyToClipboard(buildCopyText());
  }

  // ---------- 导入到首页「生词整理」（localStorage: vocal_collection_v1） ----------

  var COLLECTION_KEY = 'vocal_collection_v1';
  var COLLECTION_LIMIT = 500;

  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function fmtStamp(ts) {
    var d = new Date(ts);
    return pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  /** 弹出保存方式选择（新建单元 / 选择已有词表） */
  var savePickOverlay = null;
  function openSavePick() {
    var list = loadBook();
    if (!list.length) { toast('生词本还是空的'); return; }

    var units = [];
    try {
      var raw = localStorage.getItem(COLLECTION_KEY);
      var arr = raw ? JSON.parse(raw) : [];
      units = Array.isArray(arr) ? arr : [];
    } catch (e) { units = []; }

    // 遮罩
    var overlay = el('div', 'vocalSavePick');
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,.55);backdrop-filter:blur(3px);z-index:2147483647;display:flex;align-items:center;justify-content:center;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;';

    var card = el('div', 'vocalSavePickCard');
    card.style.cssText = 'background:#fff;border-radius:16px;padding:22px;width:92%;max-width:420px;box-shadow:0 20px 60px rgba(0,0,0,.2);';

    var title = el('div', 'vocalSavePickTitle');
    title.style.cssText = 'font-size:15px;font-weight:700;color:#0f172a;margin-bottom:6px;';
    title.textContent = '保存 ' + list.length + ' 个生词到生词整理';

    var sub = el('div', 'vocalSavePickSub');
    sub.style.cssText = 'font-size:12px;color:#64748b;margin-bottom:16px;';
    sub.textContent = '选择保存方式';

    // 方式一：新建单元
    var btnNew = el('button', 'vocalSaveOpt');
    btnNew.style.cssText = 'display:block;width:100%;text-align:left;background:#E8ECE3;border:1px solid #C7D5C0;border-radius:10px;padding:12px 14px;margin-bottom:8px;cursor:pointer;transition:all .15s;';
    btnNew.innerHTML = '<div style="font-size:13px;font-weight:700;color:#234C3F;">✦ 添加为新单元</div><div style="font-size:11px;color:#5A6B60;margin-top:3px;">作为最上面的一个新单元</div>';
    btnNew.onmouseover = function () { btnNew.style.background = '#E0E8DF'; };
    btnNew.onmouseout = function () { btnNew.style.background = '#E8ECE3'; };
    btnNew.onclick = function () { closeSavePick(); doImportToCollection('new', null); };
    card.appendChild(title);
    card.appendChild(sub);
    card.appendChild(btnNew);

    // 方式二：选择已有词表（仅当 units.length > 0 时显示）
    if (units.length > 0) {
      var btnPick = el('button', 'vocalSaveOpt');
      btnPick.style.cssText = 'display:block;width:100%;text-align:left;background:#fff;border:1px solid #e2e8f0;border-radius:10px;padding:12px 14px;cursor:pointer;transition:all .15s;';
      btnPick.innerHTML = '<div style="font-size:13px;font-weight:700;color:#334155;">📂 选择已有词表</div><div style="font-size:11px;color:#94a3b8;margin-top:3px;">从现有单元中选一个追加进去</div>';
      btnPick.onmouseover = function () { btnPick.style.background = '#f8fafc'; btnPick.style.borderColor = '#cbd5e1'; };
      btnPick.onmouseout = function () { btnPick.style.background = '#fff'; btnPick.style.borderColor = '#e2e8f0'; };
      btnPick.onclick = function () { showUnitList(units); };
      card.appendChild(btnPick);
    } else {
      var hint = el('div', 'vocalSaveHint');
      hint.style.cssText = 'font-size:11px;color:#94a3b8;margin-top:4px;padding:8px 12px;background:#f8fafc;border-radius:8px;';
      hint.textContent = '（还没有任何单元，添加为新单元即可）';
      card.appendChild(hint);
    }

    // 取消
    var foot = el('div', 'vocalSaveFoot');
    foot.style.cssText = 'display:flex;justify-content:flex-end;margin-top:16px;';
    var cancelBtn = el('button', 'vocalSaveCancel', '取消');
    cancelBtn.style.cssText = 'padding:6px 16px;font-size:12px;font-weight:600;color:#64748b;background:#fff;border:1px solid #e2e8f0;border-radius:8px;cursor:pointer;transition:all .15s;';
    cancelBtn.onmouseover = function () { cancelBtn.style.background = '#f8fafc'; };
    cancelBtn.onmouseout = function () { cancelBtn.style.background = '#fff'; };
    cancelBtn.onclick = closeSavePick;
    foot.appendChild(cancelBtn);
    card.appendChild(foot);

    overlay.appendChild(card);
    overlay.onclick = function (e) { if (e.target === overlay) closeSavePick(); };
    document.body.appendChild(overlay);
    savePickOverlay = overlay;
  }

  function closeSavePick() {
    if (savePickOverlay) {
      savePickOverlay.remove();
      savePickOverlay = null;
    }
  }

  /** 显示单元列表供选择 */
  function showUnitList(units) {
    if (!savePickOverlay) return;
    var card = savePickOverlay.querySelector('.vocalSavePickCard') || savePickOverlay.firstChild;
    card.innerHTML = '';

    var title = el('div');
    title.style.cssText = 'font-size:15px;font-weight:700;color:#0f172a;margin-bottom:4px;';
    title.textContent = '选择要追加到的单元';

    var listWrap = el('div');
    listWrap.style.cssText = 'max-height:300px;overflow:auto;border:1px solid #e2e8f0;background:#f8fafc;border-radius:10px;padding:6px;margin:10px 0;';

    var pickedId = null;
    units.forEach(function (u) {
      var row = el('button');
      row.type = 'button';
      row.style.cssText = 'display:flex;width:100%;align-items:center;justify-content:space-between;padding:10px 12px;background:#fff;border:none;border-radius:8px;cursor:pointer;margin-bottom:2px;text-align:left;transition:all .15s;';
      var nameSpan = el('span');
      nameSpan.style.cssText = 'font-size:13px;font-weight:600;color:#334155;flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
      nameSpan.textContent = u.name || '（未命名）';
      var countSpan = el('span');
      countSpan.style.cssText = 'font-size:11px;color:#64748b;background:#f1f5f9;padding:2px 8px;border-radius:10px;flex-shrink:0;margin-left:8px;';
      countSpan.textContent = (u.words ? u.words.length : 0) + ' 词';
      row.appendChild(nameSpan);
      row.appendChild(countSpan);
      row.onclick = function () {
        pickedId = u.id;
        // 视觉高亮
        Array.prototype.forEach.call(listWrap.children, function (c) {
          c.style.background = '#fff'; c.style.borderLeft = '3px solid transparent';
        });
        row.style.background = '#E8ECE3'; row.style.borderLeft = '3px solid #9CA961';
      };
      listWrap.appendChild(row);
    });

    var foot = el('div');
    foot.style.cssText = 'display:flex;justify-content:flex-end;gap:8px;';
    var backBtn = el('button');
    backBtn.type = 'button';
    backBtn.textContent = '← 返回';
    backBtn.style.cssText = 'padding:6px 14px;font-size:12px;font-weight:600;color:#64748b;background:#fff;border:1px solid #e2e8f0;border-radius:8px;cursor:pointer;';
    backBtn.onclick = function () { closeSavePick(); openSavePick(); };
    var okBtn = el('button');
    okBtn.type = 'button';
    okBtn.textContent = '确认追加';
    okBtn.style.cssText = 'padding:6px 14px;font-size:12px;font-weight:600;color:#fff;background:#234C3F;border:none;border-radius:8px;cursor:pointer;opacity:.5;';
    okBtn.disabled = true;
    var checkPicked = setInterval(function () {
      if (pickedId) { okBtn.style.opacity = '1'; okBtn.disabled = false; clearInterval(checkPicked); }
    }, 100);
    okBtn.onclick = function () {
      if (!pickedId) return;
      clearInterval(checkPicked);
      closeSavePick();
      doImportToCollection('pick', pickedId);
    };
    foot.appendChild(backBtn);
    foot.appendChild(okBtn);

    card.appendChild(title);
    card.appendChild(listWrap);
    card.appendChild(foot);
  }

  /** 实际执行导入：mode='new' 或 mode='pick'（追加到 targetUnitId） */
  function doImportToCollection(mode, targetUnitId) {
    var list = loadBook();
    if (!list.length) { toast('生词本还是空的'); return; }

    var units = [];
    try {
      var raw = localStorage.getItem(COLLECTION_KEY);
      var arr = raw ? JSON.parse(raw) : [];
      units = Array.isArray(arr) ? arr : [];
    } catch (e) { units = []; }

    var total = 0;
    for (var u = 0; u < units.length; u++) {
      total += (units[u].words || []).length;
    }
    var room = COLLECTION_LIMIT - total;
    if (room <= 0) {
      toast('生词整理已达 ' + COLLECTION_LIMIT + ' 词上限，请先导出或清理');
      return;
    }

    // 构造导入的单词数组（去重 + 上限）
    var seen = {};
    var words = [];
    for (var i = 0; i < list.length && words.length < room; i++) {
      var key = String(list[i].word || '').toLowerCase();
      if (!key || seen[key]) continue;
      seen[key] = true;
      words.push({
        word: list[i].word,
        uk: list[i].uk || '',
        us: list[i].us || '',
        ukPhonetic: '',
        usPhonetic: '',
        meaning: list[i].meaning || '',
        pos: ''
      });
    }
    if (!words.length) { toast('没有可导入的单词'); return; }

    if (mode === 'pick' && targetUnitId) {
      // 追加到指定单元
      for (var idx = 0; idx < units.length; idx++) {
        if (units[idx].id === targetUnitId) {
          var existing = units[idx].words || [];
          var existingKeys = {};
          for (var k = 0; k < existing.length; k++) existingKeys[String(existing[k].word).toLowerCase()] = true;
          var fresh = words.filter(function (w) { return !existingKeys[w.word.toLowerCase()]; });
          units[idx] = Object.assign({}, units[idx], { words: existing.concat(fresh) });
          break;
        }
      }
    } else {
      // 新建单元（默认）
      var unit = {
        id: 'u_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7),
        name: (PAGE_TITLE || '精听生词') + ' · ' + fmtStamp(Date.now()),
        createdAt: Date.now(),
        words: words
      };
      units.unshift(unit);
    }

    try {
      localStorage.setItem(COLLECTION_KEY, JSON.stringify(units));
      toast(words.length < list.length
        ? '已导入 ' + words.length + ' 词（达到上限，部分未导入）'
        : '已导入生词整理，回首页即可查看');
    } catch (e) {
      toast('导入失败：浏览器本地存储不可用');
    }
  }

  /** 把当前生词本整体导入首页固定词表「生词整理」 */
  function importToCollection() {
    openSavePick();
  }

  /** 生词本面板：标题 + 数量 + 检查 + 列表 + 一键复制（参考导出错词卡片） */
  function renderBook() {
    var list = loadBook();
    bookEl.innerHTML = '';
    if (!list.length) {
      bookEl.className = 'book';
      return;
    }
    bookEl.className = 'book show';

    var head = el('div', 'bookHead');
    var icon = el('div', 'bookIcon');
    icon.innerHTML = ICON.book;
    head.appendChild(icon);

    var titles = el('div', 'bookTitles');
    titles.appendChild(el('div', 'bookTitle', PAGE_TITLE));
    var sub = el('div', 'bookSub');
    sub.appendChild(document.createTextNode('生词本 · 共 '));
    sub.appendChild(el('b', null, String(list.length)));
    sub.appendChild(document.createTextNode(' 词'));
    titles.appendChild(sub);
    head.appendChild(titles);

    var actions = el('div', 'bookActions');
    var checkBtn = document.createElement('button');
    checkBtn.className = 'chk';
    checkBtn.type = 'button';
    checkBtn.innerHTML = ICON.timer + '<span>检查</span>';
    checkBtn.onclick = openPicker;
    actions.appendChild(checkBtn);
    head.appendChild(actions);
    bookEl.appendChild(head);

    if (!bookCollapsed) {
      var listEl = el('div', 'bookList');
      for (var i = 0; i < list.length; i++) {
        var w = list[i];
        var row = el('div', 'row');
        row.appendChild(el('span', 'idx', String(i + 1)));
        row.appendChild(el('span', 'wd', String(w.word)));

        var pron = el('span', 'pronMini');
        (function (word) {
          var uk = el('button', 'pmini', '英');
          uk.type = 'button';
          uk.title = '英式发音';
          uk.onclick = function () { playPronunciation(word, 'uk'); };
          var us = el('button', 'pmini', '美');
          us.type = 'button';
          us.title = '美式发音';
          us.onclick = function () { playPronunciation(word, 'us'); };
          pron.appendChild(uk);
          pron.appendChild(us);
        })(w.word);
        row.appendChild(pron);

        row.appendChild(el('span', 'mn', w.meaning || '—'));

        // 行尾删除：点击后从生词本移除当前单词
        var del = el('button', 'del');
        del.type = 'button';
        del.title = '删除这个单词';
        del.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
          'stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"></path>' +
          '<path d="M8 6V4h8v2"></path><path d="M19 6l-1 14H6L5 6"></path>' +
          '<path d="M10 11v6"></path><path d="M14 11v6"></path></svg>';
        del.onclick = (function (word) {
          return function () {
            var arr = loadBook();
            var next = [];
            for (var k = 0; k < arr.length; k++) {
              if (arr[k].word !== word) next.push(arr[k]);
            }
            saveBook(next);
            toast('已删除 ' + word);
            renderBook();
          };
        })(w.word);
        row.appendChild(del);

        listEl.appendChild(row);
      }
      bookEl.appendChild(listEl);
    }

    var foot = el('div', 'bookFoot');
    var copyBtn = document.createElement('button');
    copyBtn.className = 'copy';
    copyBtn.type = 'button';
    copyBtn.innerHTML = ICON.copy + '<span>一键复制</span>';
    copyBtn.onclick = copyBook;
    foot.appendChild(copyBtn);

    var impBtn = document.createElement('button');
    impBtn.className = 'imp';
    impBtn.type = 'button';
    impBtn.title = '导入到首页「生词整理」';
    impBtn.innerHTML = ICON.download + '<span>导入生词表</span>';
    impBtn.onclick = importToCollection;
    foot.appendChild(impBtn);

    var fold = el('button', 'fold', bookCollapsed ? '展开' : '收起');
    fold.type = 'button';
    fold.onclick = function () {
      bookCollapsed = !bookCollapsed;
      renderBook();
    };
    foot.appendChild(fold);
    bookEl.appendChild(foot);
  }

  // ---------- 辨音限时检查弹窗 ----------

  function shuffle(arr) {
    for (var i = arr.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var t = arr[i];
      arr[i] = arr[j];
      arr[j] = t;
    }
    return arr;
  }

  // ---------- 限时选择弹窗（图二：计时背诵） ----------

  function openPicker() {
    if (reciteEl.className.indexOf('show') >= 0) return;
    if (!loadBook().length) { toast('生词本还是空的'); return; }
    pickEl.className = 'pick show';
    pickEl.innerHTML = '';

    var pickCard = el('div', 'pickCard');
    var x = el('button', 'px', '×');
    x.type = 'button';
    x.title = '关闭';
    x.onclick = closePicker;
    pickCard.appendChild(x);

    var top = el('div', 'pickTop');
    var icon = el('div', 'pickIcon');
    icon.innerHTML = ICON.timer;
    top.appendChild(icon);
    var tt = el('div', null);
    tt.appendChild(el('div', 'pickTitle', '计时背诵'));
    tt.appendChild(el('div', 'pickDesc', '选择每个单词的倒计时秒数，超时未操作将自动标星'));
    top.appendChild(tt);
    pickCard.appendChild(top);

    var grid = el('div', 'pickGrid');
    var secs = [
      { sec: 0, label: '无限制', sub: '手动操作' },
      { sec: 7, label: '7', sub: '秒 / 词' },
      { sec: 10, label: '10', sub: '秒 / 词' },
      { sec: 15, label: '15', sub: '秒 / 词' },
    ];
    for (var i = 0; i < secs.length; i++) {
      (function (opt) {
        var b = el('button', 'pickBtn');
        b.type = 'button';
        b.appendChild(el('b', null, opt.label));
        b.appendChild(el('span', null, opt.sub));
        b.onclick = function () { closePicker(); startQuiz(opt.sec); };
        grid.appendChild(b);
      })(secs[i]);
    }
    pickCard.appendChild(grid);
    pickEl.appendChild(pickCard);
    pickEl.onclick = function (e) { if (e.target === pickEl) closePicker(); };
  }

  function closePicker() {
    pickEl.className = 'pick';
    pickEl.innerHTML = '';
    pickEl.onclick = null;
  }

  // ---------- 辨音计时检查（与「听音辨义 · 计时背诵」一致） ----------

  function stopTimer() {
    if (quizTimer) { clearInterval(quizTimer); quizTimer = null; }
  }

  function closeQuiz() {
    stopTimer();
    quizState = null;
    quizPaintShow = null;
    reciteEl.className = 'recite';
    reciteEl.innerHTML = '';
  }

  function startQuiz(seconds) {
    stopTimer();
    var list = shuffle(loadBook().slice());
    if (!list.length) { toast('生词本还是空的'); return; }
    quizState = {
      list: list,
      seconds: seconds,
      index: 0,
      remaining: seconds,
      revealed: false,
      starred: {}
    };
    reciteEl.className = 'recite show';
    renderQuiz();
  }

  /** 当前已标星数量 */
  function quizStarCount() {
    if (!quizState) return 0;
    var n = 0;
    for (var k in quizState.starred) { if (quizState.starred[k]) n++; }
    return n;
  }

  /** 切换到指定下标（倒计时与释义展示状态重置） */
  function quizGo(index) {
    var game = quizState;
    if (!game) return;
    game.index = index < 0 ? 0 : index;
    game.remaining = game.seconds;
    game.revealed = false;
    renderQuiz();
  }

  /** mark=true 标星并下一词；mark=false 记住（取消标星）并下一词 */
  function quizStep(mark) {
    var game = quizState;
    if (!game) return;
    var cur = game.list[game.index];
    if (cur) {
      if (mark) game.starred[cur.word] = true;
      else delete game.starred[cur.word];
    }
    quizGo(game.index + 1);
  }

  /** 每词独立倒计时：归零 = 自动标星并进入下一词。无限制模式（seconds=0）不启动 */
  function startTimer() {
    stopTimer();
    var game = quizState;
    if (!game || game.seconds <= 0) return;
    quizTimer = setInterval(function () {
      var game = quizState;
      if (!game) { stopTimer(); return; }
      game.remaining--;
      var numEl = reciteEl.querySelector('.ringNum');
      if (game.remaining > 0) {
        if (numEl) numEl.textContent = String(game.remaining);
        return;
      }
      stopTimer();
      if (numEl) numEl.textContent = '0';
      quizStep(true);
    }, 1000);
  }

  function renderQuiz() {
    var game = quizState;
    if (!game) return;
    stopTimer();
    reciteEl.innerHTML = '';
    if (game.index >= game.list.length) { renderQuizDone(); return; }

    var cur = game.list[game.index];
    var total = game.list.length;
    var starredCount = quizStarCount();
    var acc = total > 0 ? Math.round(((total - starredCount) / total) * 100) : 100;

    var wrap = el('div', 'rwrap');

    var prev = el('button', 'nav', '‹');
    prev.type = 'button';
    prev.title = '上一词（←）';
    prev.disabled = game.index <= 0;
    prev.onclick = function () { quizGo(game.index - 1); };
    wrap.appendChild(prev);

    var box = el('div', 'rbox');

    // 顶部统计：第 N / 总数 个 · 标星 X 个 · 准确率 Y%
    var head = el('div', 'rhead');
    var stat = el('div', 'rstat');
    var clock = el('span', null);
    clock.innerHTML = ICON.timer;
    stat.appendChild(clock);
    stat.appendChild(document.createTextNode('第 '));
    stat.appendChild(el('span', 'cur', String(game.index + 1)));
    stat.appendChild(document.createTextNode(' / ' + total + ' 个'));
    stat.appendChild(el('span', 'dot2'));
    stat.appendChild(el('span', 'star', '标星 ' + starredCount + ' 个'));
    stat.appendChild(el('span', 'dot2'));
    stat.appendChild(el('span', 'acc' + (acc < 90 ? ' bad' : ''), '准确率 ' + acc + '%'));
    head.appendChild(stat);
    var xx = el('button', 'rx', '×');
    xx.type = 'button';
    xx.title = '退出检查';
    xx.onclick = closeQuiz;
    head.appendChild(xx);
    box.appendChild(head);

    // 进度条
    var bar = el('div', 'rbar');
    var barIn = el('div', 'rbarIn');
    barIn.style.width = ((game.index / total) * 100) + '%';
    bar.appendChild(barIn);
    box.appendChild(bar);

    var body = el('div', 'rbody');

    // 圆形倒计时（环随秒数递减并变色）——无限制模式不渲染
    if (game.seconds > 0) {
      var ring = el('div', 'ring');
      ring.innerHTML = '<svg viewBox="0 0 36 36">' +
        '<circle cx="18" cy="18" r="15.9155" fill="none" stroke="#e2e8f0" stroke-width="3" stroke-linecap="round"></circle>' +
        '<circle cx="18" cy="18" r="15.9155" fill="none" stroke-width="3" stroke-linecap="round" stroke-dasharray="100" ' +
        'style="animation:deplete ' + game.seconds + 's linear forwards,tone ' + game.seconds + 's linear forwards"></circle>' +
        '</svg>';
      var num = el('div', 'ringNum', String(game.remaining));
      num.style.animation = 'toneText ' + game.seconds + 's linear forwards';
      ring.appendChild(num);
      body.appendChild(ring);
    }

    if (game.starred[cur.word]) {
      var tag = el('div', 'starTag');
      tag.innerHTML = ICON.star + '<span>已标星</span>';
      body.appendChild(tag);
    }

    // 听音辨义：只给发音，单词与释义默认隐藏
    var spk = document.createElement('button');
    spk.className = 'bigspk';
    spk.type = 'button';
    spk.title = '点击播放发音（Shift / B）';
    spk.innerHTML = ICON.speaker;
    spk.onclick = function () { playPronunciation(cur.word, 'us'); };
    body.appendChild(spk);

    body.appendChild(el('p', 'rhint', '点击喇叭播放发音，尝试回想单词和释义'));

    var show = el('div', 'rshow');
    function paintShow() {
      show.innerHTML = '';
      var b = document.createElement('button');
      b.className = 'rshowBtn';
      b.type = 'button';
      if (game.revealed) {
        b.title = '点击收起（↑）';
        b.appendChild(el('p', 'rword', cur.word));
        b.appendChild(el('div', 'rdiv'));
        b.appendChild(el('p', 'rmean', cur.meaning || '—'));
      } else {
        b.title = '点击显示（↑ / 空格）';
        b.appendChild(el('span', 'rplaceholder', '显示单词和释义'));
      }
      b.onclick = function () {
        game.revealed = !game.revealed;
        paintShow();
      };
      show.appendChild(b);
    }
    quizPaintShow = paintShow;
    paintShow();
    body.appendChild(show);

    box.appendChild(body);

    // 底部：记住 / 标星 + 快捷键
    var foot = el('div', 'rfoot');
    var btns = el('div', 'rbtns');
    var ok = document.createElement('button');
    ok.className = 'rbtn ok';
    ok.type = 'button';
    ok.innerHTML = ICON.check + '<span>记住</span>';
    ok.onclick = function () { quizStep(false); };
    var mark = document.createElement('button');
    mark.className = 'rbtn mark';
    mark.type = 'button';
    mark.innerHTML = ICON.star + '<span>标星</span>';
    mark.onclick = function () { quizStep(true); };
    btns.appendChild(ok);
    btns.appendChild(mark);
    foot.appendChild(btns);
    foot.appendChild(el('div', 'rkeys', '快捷键：← 上一词 · → 下一词 · ↑/空格 显示/收起释义 · ↓/M 标星 · N 记住 · Shift/B 播放发音'));
    box.appendChild(foot);

    wrap.appendChild(box);

    var next = el('button', 'nav', '›');
    next.type = 'button';
    next.title = '下一词（→）';
    next.disabled = game.index >= total - 1;
    next.onclick = function () { quizGo(game.index + 1); };
    wrap.appendChild(next);

    reciteEl.appendChild(wrap);

    // 与听音辨义计时模式一致：进入新单词自动播放美音
    playPronunciation(cur.word, 'us');
    startTimer();
  }

  /** 检查完成页 */
  function renderQuizDone() {
    var game = quizState;
    if (!game) return;
    var total = game.list.length;
    var starredCount = quizStarCount();
    var acc = total > 0 ? Math.round(((total - starredCount) / total) * 100) : 100;

    reciteEl.innerHTML = '';
    var box = el('div', 'rbox');
    // 与生词本面板同宽
    box.style.width = 'calc(100% - 32px)';
    box.style.maxWidth = '1080px';
    box.style.margin = 'auto';

    var head = el('div', 'rhead');
    var stat = el('div', 'rstat');
    stat.appendChild(el('span', 'cur', '检查完成'));
    head.appendChild(stat);
    var xx = el('button', 'rx', '×');
    xx.type = 'button';
    xx.title = '关闭';
    xx.onclick = closeQuiz;
    head.appendChild(xx);
    box.appendChild(head);

    var done = el('div', 'rdone');
    done.appendChild(el('h4', null, PAGE_TITLE + ' 错词'));
    var rightCount = total - starredCount;
    done.appendChild(el('p', null, '共 ' + total + ' 词 · 错 ' + starredCount + ' · 对 ' + rightCount + '，准确率 ' + acc + '%'));

    // 标星错词（与导出标星错词一致：序号 / 单词 / 释义）
    var wrong = [];
    for (var i = 0; i < game.list.length; i++) {
      if (game.starred[game.list[i].word]) wrong.push(game.list[i]);
    }
    var label = el('div', 'dlabel');
    label.appendChild(el('span', null, '标星错词'));
    label.appendChild(el('span', null, '共 ' + wrong.length + ' 个'));
    done.appendChild(label);
    if (!wrong.length) {
      done.appendChild(el('div', 'dempty', '本轮没有标星的错词'));
    } else {
      var dlist = el('div', 'dlist');
      for (var j = 0; j < wrong.length; j++) {
        var r = el('div', 'drow');
        r.appendChild(el('span', 'didx', String(j + 1)));
        r.appendChild(el('span', 'dwd', String(wrong[j].word)));
        r.appendChild(el('span', 'dmn', wrong[j].meaning || '—'));
        dlist.appendChild(r);
      }
      done.appendChild(dlist);
    }

    var btns = el('div', 'rbtns');
    var copyBtn = el('button', 'rbtn ghost');
    copyBtn.type = 'button';
    copyBtn.innerHTML = ICON.copy + '<span>一键复制</span>';
    copyBtn.onclick = function () {
      // 格式同导出标星：第 1 行「标题 错词」，第 2 行统计，之后每行「序号、单词\t释义」
      var cleanTitle = String(PAGE_TITLE || '').replace(/\s*·\s*\d{1,2}-\d{1,2}\s*$/, '').trim() || PAGE_TITLE;
      var lines = [
        cleanTitle + ' 错词',
        '共 ' + total + ' 词 · 错 ' + starredCount + ' · 对 ' + rightCount + '，准确率 ' + acc + '%'
      ];
      for (var k = 0; k < wrong.length; k++) {
        lines.push((k + 1) + '、' + wrong[k].word + '\t' + (wrong[k].meaning || ''));
      }
      copyToClipboard(lines.join('\n'));
    };
    btns.appendChild(copyBtn);
    var again = el('button', 'rbtn ok', '再来一轮');
    again.type = 'button';
    again.onclick = function () { startQuiz(game.seconds); };
    var quit = el('button', 'rbtn ghost', '关闭');
    quit.type = 'button';
    quit.onclick = closeQuiz;
    btns.appendChild(again);
    btns.appendChild(quit);
    done.appendChild(btns);
    box.appendChild(done);
    reciteEl.appendChild(box);
  }

  function render(data) {
    card.innerHTML = '';
    var head = el('div', 'head');
    head.appendChild(el('div', 'title', data.title));

    // 右上角：加入词表 + 关闭（单词查询完成后才提供，释义 / 音标取当前查询结果）
    var hright = el('div', 'hright');
    if (data.isWord && !data.loading) {
      var added = findInBook(data.title);
      var addBtn = el('button', 'addbtn' + (added ? ' done' : ''), added ? '✓ 已在词表' : '＋ 加入词表');
      addBtn.type = 'button';
      addBtn.title = '加入生词本';
      addBtn.onclick = function (e) {
        e.stopPropagation();
        addToBook(data);
        addBtn.className = 'addbtn done';
        addBtn.textContent = '✓ 已在词表';
      };
      hright.appendChild(addBtn);
    }

    var close = el('button', 'close', '×');
    close.title = '关闭';
    close.onclick = hide;
    hright.appendChild(close);
    head.appendChild(hright);
    card.appendChild(head);

    // 音标行：单词始终显示 英 / 美 两个喇叭；有 IPA 时顺带显示音标
    if (data.isWord) {
      var pron = el('div', 'pron');
      var uk = el('span', 'pronItem');
      uk.appendChild(el('span', 'pronLabel', '英'));
      if (data.uk) uk.appendChild(el('span', 'ipa', data.uk));
      uk.appendChild(speakerButton(function () { playPronunciation(data.title, 'uk'); }));
      pron.appendChild(uk);
      var us = el('span', 'pronItem');
      us.appendChild(el('span', 'pronLabel', '美'));
      if (data.us) us.appendChild(el('span', 'ipa', data.us));
      us.appendChild(speakerButton(function () { playPronunciation(data.title, 'us'); }));
      pron.appendChild(us);
      card.appendChild(pron);
    }

    card.appendChild(el('div', 'divider'));

    if (data.loading) {
      var row = el('div', 'def');
      row.appendChild(el('span', 'dot'));
      row.appendChild(document.createTextNode('正在查询释义…'));
      card.appendChild(row);
    } else if (data.defs && data.defs.length) {
      for (var i = 0; i < data.defs.length; i++) card.appendChild(el('p', 'def', data.defs[i]));
    } else {
      card.appendChild(el('p', 'def', '暂未找到释义，可换个词试试'));
    }

    if (data.related && data.related.length) {
      var rel = el('div', 'related');
      rel.appendChild(el('span', null, '相关：'));
      rel.appendChild(document.createTextNode(data.related.join(' / ')));
      card.appendChild(rel);
    }

    var foot = el('div', 'foot');
    foot.appendChild(el('span', 'src', data.source || ''));
    foot.appendChild(el('span', 'hint', '选中文字即可查询'));
    card.appendChild(foot);
  }

  var lastRect = { left: 0, top: 0, bottom: 0, right: 0 };

  function place() {
    if (card.style.display === 'none') return;
    var w = Math.min(360, window.innerWidth - 24);
    card.style.width = w + 'px';
    var h = card.offsetHeight || 130;
    var left = Math.min(Math.max(12, lastRect.left), window.innerWidth - w - 12);
    var top = lastRect.bottom + 10;
    if (top + h > window.innerHeight - 12) top = Math.max(12, lastRect.top - h - 10);
    card.style.left = left + 'px';
    card.style.top = top + 'px';
  }

  function show(data, rect) {
    lastRect = rect;
    render(data);
    card.style.display = 'block';
    place();
    // 内容异步补全后高度会变化，再校正一次位置
    setTimeout(place, 60);
  }

  // ---------- 发音（有道优先，失败按原形/小写/词根重试，最后百度） ----------

  /** 生成可能的词形：原形、小写、去复数/过去式/进行时等后缀的词根 */
  function wordForms(w) {
    var lower = w.toLowerCase();
    var forms = [w, lower];
    var push = function (s) {
      if (s && s.length > 2 && forms.indexOf(s) < 0) forms.push(s);
    };
    if (/ies$/.test(lower)) push(lower.slice(0, -3) + 'y');
    if (/es$/.test(lower)) push(lower.slice(0, -2));
    if (/s$/.test(lower) && !/ss$/.test(lower)) push(lower.slice(0, -1));
    if (/ed$/.test(lower)) {
      push(lower.slice(0, -2));
      push(lower.slice(0, -1)); // created -> create, lived -> live
    }
    if (/ing$/.test(lower)) {
      push(lower.slice(0, -3));
      push(lower.slice(0, -3) + 'e'); // running -> runne? 由前面去掉
      // 双写辅音还原：running -> run
      var stem = lower.slice(0, -3);
      if (stem.length > 2 && stem.slice(-1) === stem.slice(-2, -1)) {
        push(stem.slice(0, -1));
      }
    }
    return forms;
  }

  /** 优先所选口音；美音不可用时自动补英音，最后百度 TTS 兜底 */
  function audioUrls(word, accent) {
    var forms = wordForms(word);
    var accents = accent === 'us' ? ['us', 'uk'] : ['uk', 'us'];
    var urls = [];
    for (var a = 0; a < accents.length; a++) {
      var youdaoType = accents[a] === 'uk' ? 1 : 2;
      for (var i = 0; i < forms.length; i++) {
        var url = 'https://dict.youdao.com/dictvoice?audio=' + encodeURIComponent(forms[i]) + '&type=' + youdaoType;
        if (urls.indexOf(url) < 0) urls.push(url);
      }
    }
    for (var b = 0; b < accents.length; b++) {
      var baiduLan = accents[b] === 'uk' ? 'uk' : 'en';
      urls.push('https://fanyi.baidu.com/gettts?lan=' + baiduLan + '&text=' + encodeURIComponent(word) + '&spd=3&source=web');
    }
    return urls;
  }

  /** 依次尝试音源；每次调用先停掉上一次音频避免串音，全部失败后静默 */
  var _currentAudio = null;
  function playChain(urls) {
    try { if (_currentAudio) { _currentAudio.pause(); _currentAudio = null; } } catch (e) { /* ignore */ }
    if (window.speechSynthesis) { try { window.speechSynthesis.cancel(); } catch (e) { /* ignore */ } }
    var i = 0;
    function next() {
      if (i >= urls.length) return;
      var audio;
      var done = false;
      var timer = null;
      function finish(ok) {
        if (done) return;
        done = true;
        if (timer) clearTimeout(timer);
        if (audio) audio.onerror = null;
        if (!ok) {
          try { if (audio) audio.pause(); } catch (e) { /* ignore */ }
          next();
        } else {
          _currentAudio = audio;
        }
      }
      try {
        audio = new Audio(urls[i++]);
        audio.onerror = function () { finish(false); };
        timer = setTimeout(function () { finish(false); }, 4500);
        var p = audio.play();
        if (p && p.then) p.then(function () { finish(true); }, function () { finish(false); });
        else finish(true);
      } catch (e) { finish(false); }
    }
    next();
  }

  function playPronunciation(word, accent) {
    playChain(audioUrls(word, accent));
  }

  // ---------- 数据源 ----------

  function jsonp(url, paramName, namePrefix, cb, timeout) {
    var name = namePrefix + Date.now() + '_' + Math.floor(Math.random() * 1e6);
    var script = document.createElement('script');
    var done = false;
    var timer = setTimeout(function () { finish(null); }, timeout || 7000);

    function finish(payload) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { delete window[name]; } catch (e) { window[name] = undefined; }
      if (script.parentNode) script.parentNode.removeChild(script);
      cb(payload);
    }

    window[name] = finish;
    script.onerror = function () { finish(null); };
    script.src = url + '&' + paramName + '=' + name;
    (document.head || document.documentElement).appendChild(script);
  }

  /** 有道词典建议接口（JSONP 参数名 callback）：返回词性 + 中文释义 */
  function youdaoSuggest(text, cb) {
    jsonp(
      'https://dict.youdao.com/suggest?num=5&ver=3.0&doctype=json&cache=false&le=en&q=' +
        encodeURIComponent(text),
      'callback',
      '__yd_cb_',
      function (res) {
        var entries = res && res.data && res.data.entries;
        cb(Array.isArray(entries) ? entries : null);
      },
      4000
    );
  }

  /** 百度翻译词典建议接口（JSONP 参数名 cb）：k=词, v=中文释义 */
  function baiduSuggest(text, cb) {
    jsonp(
      'https://fanyi.baidu.com/sug?kw=' + encodeURIComponent(text),
      'cb',
      '__bd_cb_',
      function (res) {
        var list = res && res.data;
        cb(Array.isArray(list) ? list : null);
      },
      3500
    );
  }

  /** 带超时的 JSON 抓取：超时直接放弃，避免个别接口卡住整个查询 */
  function fetchJsonTimed(url, ms, cb) {
    var settled = false;
    var ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
    var timer = setTimeout(function () {
      if (settled) return;
      settled = true;
      try { if (ctrl) ctrl.abort(); } catch (e) { /* ignore */ }
      cb(null);
    }, ms);

    function done(v) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cb(v);
    }

    try {
      fetch(url, ctrl ? { signal: ctrl.signal } : undefined)
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (json) { done(json); })
        .catch(function () { done(null); });
    } catch (e) { done(null); }
  }

  /** 英/美音标：依次尝试原形、小写、去词缀词根（复数/过去式/进行时等） */
  function fetchPhonetics(word, cb) {
    var empty = { uk: '', us: '', ukAudio: '', usAudio: '' };
    var forms = wordForms(word).slice(0, 3);

    function tryAt(idx, acc) {
      if (idx >= forms.length) { cb(acc || empty); return; }
      fetchJsonTimed('https://api.dictionaryapi.dev/api/v2/entries/en/' + encodeURIComponent(forms[idx]), 2000, function (arr) {
        var found = null;
        if (Array.isArray(arr) && arr.length) {
          found = { uk: '', us: '', ukAudio: '', usAudio: '' };
          for (var i = 0; i < arr.length; i++) {
            var phs = (arr[i] && arr[i].phonetics) || [];
            for (var j = 0; j < phs.length; j++) {
              var p = phs[j] || {};
              var audio = String(p.audio || '');
              var text = String(p.text || '');
              if (!found.us && /[-_]us\./i.test(audio)) { found.us = text; found.usAudio = audio; }
              if (!found.uk && /[-_]uk\./i.test(audio)) { found.uk = text; found.ukAudio = audio; }
            }
          }
          if (!found.uk && !found.us) {
            var single = (arr[0] && arr[0].phonetic) || '';
            if (!single && arr[0] && arr[0].phonetics && arr[0].phonetics[0]) {
              single = arr[0].phonetics[0].text || '';
            }
            found.uk = single;
          }
          if (!found.uk && !found.us) found = null;
        }
        if (found) cb(found); else tryAt(idx + 1, acc);
      });
    }

    tryAt(0, empty);
  }

  /** MyMemory 开源翻译（最后兜底） */
  function translateMemory(text, cb) {
    fetchJsonTimed('https://api.mymemory.translated.net/get?q=' + encodeURIComponent(text) + '&langpair=en|zh-CN', 3500, function (json) {
      var got = json && json.responseData && json.responseData.translatedText;
      cb(typeof got === 'string' ? got : '');
    });
  }

  function lookup(text, isWord, rect) {
    var token = ++currentToken;
    var key = text.toLowerCase();
    if (cache[key]) { show(cache[key], rect); return; }

    show({ title: text, loading: true, defs: [], related: [], source: '', isWord: isWord }, rect);

    function finishData(data) {
      cache[key] = data;
      if (token !== currentToken) return; // 用户已经选了别的内容
      show(data, rect);
    }

    // 释义先展示，音标异步补上（音标慢/超时都不影响看释义）
    function withPhonetics(data) {
      data.isWord = isWord;
      finishData(data);
      if (!isWord) return;
      fetchPhonetics(text, function (ph) {
        data.uk = ph.uk;
        data.us = ph.us;
        data.ukAudio = ph.ukAudio;
        data.usAudio = ph.usAudio;
        cache[key] = data;
        if (token !== currentToken) return;
        show(data, rect);
      });
    }

    function memoryFallback() {
      translateMemory(text, function (zh) {
        withPhonetics({
          title: text, loading: false, defs: zh ? [zh] : [], related: [],
          source: zh ? 'MyMemory 翻译' : '',
        });
      });
    }

    // 1) 有道词典
    youdaoSuggest(text, function (entries) {
      if (entries && entries.length) {
        var defs = [];
        var related = [];
        for (var i = 0; i < entries.length; i++) {
          var item = entries[i];
          if (!item || !item.explain) continue;
          if (i === 0) defs.push(item.explain);
          else if (related.length < 3) related.push(item.explain);
        }
        if (defs.length) {
          withPhonetics({ title: text, loading: false, defs: defs, related: related, source: '有道翻译' });
          return;
        }
      }

      // 2) 百度翻译
      baiduSuggest(text, function (list) {
        if (list && list.length) {
          var defs2 = [];
          var related2 = [];
          var lower = text.toLowerCase();
          for (var k = 0; k < list.length; k++) {
            var it = list[k];
            if (!it || !it.v) continue;
            var same = String(it.k || '').toLowerCase() === lower;
            if (same && defs2.length === 0) defs2.push(it.v);
            else if (related2.length < 3) related2.push(it.k + '：' + it.v);
          }
          if (!defs2.length && list[0] && list[0].v) defs2.push(list[0].v);
          if (defs2.length) {
            withPhonetics({ title: text, loading: false, defs: defs2, related: related2, source: '百度翻译' });
            return;
          }
        }

        // 3) MyMemory 兜底
        memoryFallback();
      });
    });
  }

  // ---------- 交互 ----------

  function readSelection() {
    var sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) { hide(); return; }
    var text = String(sel.toString()).replace(/\s+/g, ' ').trim();
    if (!text || text.length > 300) { hide(); return; }

    var range = sel.getRangeAt(0);
    var rect = range.getBoundingClientRect();
    if (!rect || (rect.width === 0 && rect.height === 0)) { hide(); return; }

    // 单个词 / 最多三个单词的短语 → 按词典查；更长按句子翻译
    var isWord = /^[A-Za-z][A-Za-z'’\-]*(?:\s+[A-Za-z][A-Za-z'’\-]*){0,2}$/.test(text) && text.length <= 40;
    lookup(text, isWord, rect);
  }

  document.addEventListener('mouseup', function (e) {
    if (host.contains(e.target)) return;
    setTimeout(readSelection, 10);
  }, true);

  document.addEventListener('touchend', function (e) {
    if (host.contains(e.target)) return;
    setTimeout(readSelection, 60);
  }, true);

  document.addEventListener('mousedown', function (e) {
    if (!host.contains(e.target) && card.style.display !== 'none') hide();
  }, true);

  /** 是否有弹窗处于打开状态（限时选择 / 辨音检查） */
  function modalOpen() {
    return reciteEl.className.indexOf('show') >= 0 || pickEl.className.indexOf('show') >= 0;
  }

  /**
   * 弹窗打开期间独占键盘：
   *   在 window 捕获阶段拦截，事件不再传给播放页，
   *   避免空格键既切换释义、又触发下方句子的播放/暂停。
   */
  function captureKey(e) {
    if (!modalOpen()) return;
    e.stopPropagation();
    e.stopImmediatePropagation();

    if (e.type !== 'keydown') return;

    // 限时选择弹窗：只响应 Esc，其余按键一律不传到页面
    if (pickEl.className.indexOf('show') >= 0) {
      if (e.key === 'Escape') { e.preventDefault(); closePicker(); }
      return;
    }

    var game = quizState;
    if (!game) return;
    var key = e.key;
    if (key === 'Escape') { e.preventDefault(); closeQuiz(); return; }
    if (game.index >= game.list.length) return;
    if (key === 'Tab') return; // 保留焦点切换
    if (key === 'ArrowLeft') { e.preventDefault(); quizGo(game.index - 1); return; }
    if (key === 'ArrowRight') { e.preventDefault(); quizGo(game.index + 1); return; }
    if (key === 'ArrowUp' || key === ' ' || key === 'Spacebar') {
      e.preventDefault();
      game.revealed = !game.revealed;
      if (quizPaintShow) quizPaintShow();
      return;
    }
    if (key === 'ArrowDown' || key === 'm' || key === 'M') {
      e.preventDefault();
      quizStep(true);
      return;
    }
    if (key === 'n' || key === 'N') {
      e.preventDefault();
      quizStep(false);
      return;
    }
    if (key === 'Shift' || key === 'b' || key === 'B') {
      e.preventDefault();
      if (e.repeat) return;
      var cur = game.list[game.index];
      if (cur) playPronunciation(cur.word, 'us');
      return;
    }
    // 空格等按键的默认行为也不落到页面/按钮上
    if (key === ' ' || key === 'Spacebar' || key === 'Enter') e.preventDefault();
  }

  window.addEventListener('keydown', captureKey, true);
  window.addEventListener('keyup', captureKey, true);
  window.addEventListener('keypress', captureKey, true);

  document.addEventListener('keydown', function (e) {
    if (modalOpen()) return; // 弹窗期间由 captureKey 独占处理
    if (e.key === 'Escape') hide();
  });

  window.addEventListener('scroll', hide, true);

  // 首次渲染生词本（当前页面已有单词时显示在页面最下面）
  renderBook();

  /* ================= 逐句听写 =================
     入口：底部「播放完整音频 / 停止」后面的「逐句听写」按钮
     流程：选区间 → 逐句只听音频 + 输入 → 全部提交后统一批改
     批改：听错的词红色，漏下的词黄色（词级 LCS 对齐）
  */
  (function initDictation() {
    var fbStop = document.getElementById('fbStop');
    var audioEl = document.getElementById('au');
    if (!fbStop || !fbStop.parentNode || !audioEl) return;
    if (document.getElementById('vdMask')) return;

    /* ---------- 样式（挂在 document.head，vd- 前缀避免和播放页冲突） ---------- */
    var css = [
      '#vdMask{position:fixed;inset:0;background:rgba(15,23,42,.58);backdrop-filter:blur(4px);' +
      'display:none;align-items:flex-start;justify-content:center;padding:16px;overflow:auto;z-index:2147483646;' +
      'font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;color:#1f2937;}',
      '#vdMask.show{display:flex;}',
      '#vdMask *{box-sizing:border-box;}',
      '.vd-card{width:min(1280px,96vw);max-height:none;display:flex;flex-direction:column;background:#fff;' +
      'border-radius:20px;box-shadow:0 24px 64px rgba(15,23,42,.32);overflow:hidden;margin:auto;}',
      '.vd-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;padding:18px 22px 14px;',
      'border-bottom:1px solid #f1f5f9;}',
      '.vd-title{font-size:18px;font-weight:800;color:#0f172a;}',
      '.vd-sub{margin-top:4px;font-size:12.5px;color:#64748b;}',
      '.vd-x{border:0;background:transparent;color:#94a3b8;font-size:24px;line-height:1;cursor:pointer;padding:0 4px;}',
      '.vd-x:hover{color:#475569;}',
      '.vd-body{padding:18px 22px 20px;overflow:auto;}',
      '.vd-tip{margin:0 0 12px;font-size:12.5px;line-height:1.7;color:#64748b;}',
      '.vd-range{display:flex;flex-wrap:wrap;align-items:center;gap:8px;font-size:14px;color:#334155;}',
      '.vd-num{width:76px;border:1px solid #dfe3ec;border-radius:9px;padding:8px 10px;font-size:14px;',
      'font-family:inherit;color:#0f172a;outline:none;background:#fff;}',
      '.vd-num:focus{border-color:#8b8be6;box-shadow:0 0 0 3px rgba(91,91,214,.12);}',
      '.vd-chip{border:1px solid #ddd6fe;background:#f5f3ff;color:#5b21b6;font-size:12.5px;font-weight:600;',
      'padding:7px 14px;border-radius:999px;cursor:pointer;font-family:inherit;}',
      '.vd-chip:hover{background:#ede9fe;}',
      '.vd-err{font-size:12px;color:#dc2626;}',
      '.vd-actions{display:flex;justify-content:flex-end;gap:10px;margin-top:16px;}',
      '.vd-primary{border:0;background:linear-gradient(135deg,#8b5cf6,#7c3aed);color:#fff;font-size:14px;',
      'font-weight:700;padding:10px 22px;border-radius:11px;cursor:pointer;font-family:inherit;',
      'box-shadow:0 8px 18px rgba(124,58,237,.28);}',
      '.vd-primary:hover{filter:brightness(1.06);}',
      '.vd-ghost{border:1px solid #e2e8f0;background:#fff;color:#475569;font-size:14px;font-weight:600;',
      'padding:10px 18px;border-radius:11px;cursor:pointer;font-family:inherit;}',
      '.vd-ghost:hover{border-color:#c4b5fd;color:#7c3aed;}',
      '.vd-prog{display:flex;flex-direction:column;gap:8px;margin-bottom:14px;}',
      '.vd-step{font-size:13px;font-weight:700;color:#5b21b6;}',
      '.vd-track{height:6px;border-radius:999px;background:#f1f5f9;overflow:hidden;}',
      '.vd-fill{display:block;height:100%;background:linear-gradient(90deg,#a78bfa,#7c3aed);width:0%;',
      'transition:width .25s;}',
      '.vd-play{display:inline-flex;align-items:center;gap:5px;border:1px solid #e2e8f0;background:#f8fafc;',
      'color:#475569;font-size:12.5px;font-weight:600;padding:6px 13px;border-radius:999px;cursor:pointer;',
      'font-family:inherit;transition:background .15s,border-color .15s,color .15s;}',
      '.vd-play:hover{background:#eef2ff;border-color:#c7d2fe;color:#4338ca;}',
      '.vd-play svg{width:13px;height:13px;display:block;flex:0 0 auto;}',
      /* 文案在「播放本句 / 暂停 / 继续播放」之间切换时保持按钮宽度不变 */
      '.vd-play #vdPlayLabel{display:inline-block;min-width:4em;text-align:center;}',
      '.vd-toolbar{display:flex;flex-wrap:wrap;align-items:center;gap:10px;}',
      '.vd-speeds{display:flex;flex-wrap:wrap;align-items:center;gap:6px;}',
      '.vd-speed-label{font-size:12px;color:#94a3b8;margin-right:2px;}',
      '.vd-speed{border:1px solid #e5e9f2;background:#fff;color:#64748b;font-size:12px;font-weight:600;',
      'padding:5px 11px;border-radius:999px;cursor:pointer;font-family:inherit;transition:.15s;}',
      '.vd-speed:hover{border-color:#c7d2fe;color:#4338ca;}',
      '.vd-speed.on{border-color:#a5b4fc;background:#eef2ff;color:#4338ca;}',
      '.vd-input{width:100%;min-height:96px;margin-top:12px;border:1px solid #dfe3ec;border-radius:12px;',
      'padding:12px 14px;font-size:15px;line-height:1.7;resize:vertical;outline:none;font-family:inherit;',
      'color:#0f172a;ime-mode:disabled;}',
      '.vd-input:focus{border-color:#8b8be6;box-shadow:0 0 0 3px rgba(91,91,214,.12);}',
      '.vd-summary{display:flex;flex-wrap:wrap;align-items:center;gap:14px;font-size:13.5px;color:#334155;',
      'padding:12px 14px;background:#f8fafc;border-radius:12px;margin-bottom:12px;}',
      '.vd-legend{font-size:12px;color:#64748b;}',
      '.vd-bad{color:#dc2626;text-decoration:underline;text-underline-offset:3px;}',
      '.vd-fix{color:#059669;font-weight:600;}',
      '.vd-del{color:#dc2626;text-decoration:line-through;}',
      '.vd-miss{background:#fef3c7;color:#92400e;border-radius:4px;padding:0 3px;}',
      '.vd-results{max-height:none;overflow:visible;padding-right:4px;}',
      '.vd-full{font-size:15px;line-height:2;color:#334155;word-break:break-word;}',
      '.vd-none{color:#94a3b8;}'
    ].join('');
    var styleEl = document.createElement('style');
    styleEl.textContent = css;
    document.head.appendChild(styleEl);

    /* ---------- 入口按钮 ---------- */
    var entry = document.createElement('button');
    entry.type = 'button';
    entry.textContent = '✎ 逐句听写';
    entry.style.cssText = 'border:1px solid #ddd6fe;background:#f5f3ff;color:#5b21b6;font-size:13px;' +
      'font-weight:600;padding:7px 14px;border-radius:9px;cursor:pointer;font-family:inherit;';
    entry.addEventListener('click', openMask);
    fbStop.parentNode.insertBefore(entry, fbStop.nextSibling);

    /* ---------- 读取句子（优先精确时间戳，兜底读 DOM） ---------- */
    function readLines() {
      var scripts = document.getElementsByTagName('script');
      for (var i = 0; i < scripts.length; i++) {
        var txt = scripts[i].textContent || '';
        if (txt.indexOf('var D =') < 0) continue;
        var m = txt.match(/var\s+D\s*=\s*(\{[\s\S]*?\})\s*;\s*var\s+au/);
        if (!m) continue;
        try {
          var d = JSON.parse(m[1]);
          if (d && d.lines && d.lines.length) {
            var arr = [];
            for (var k = 0; k < d.lines.length; k++) {
              var L = d.lines[k];
              var t = String(L.t || '').trim();
              if (!t) continue;
              arr.push({ i: k, t: t, s: Number(L.s) || 0, e: Number(L.e) || 0 });
            }
            if (arr.length) return arr;
          }
        } catch (e) { /* 落到 DOM 兜底 */ }
      }
      var rows = document.querySelectorAll('#list .row');
      var out = [];
      for (var r = 0; r < rows.length; r++) {
        var tEl = rows[r].querySelector('.txt');
        var tmEl = rows[r].querySelector('.m2 span');
        var t2 = tEl ? String(tEl.textContent || '').trim() : '';
        if (!t2) continue;
        var g = tmEl ? String(tmEl.textContent || '').match(/(\d+):(\d+(?:\.\d+)?)\s*→\s*(\d+):(\d+(?:\.\d+)?)/) : null;
        out.push({
          i: r, t: t2,
          s: g ? Number(g[1]) * 60 + Number(g[2]) : 0,
          e: g ? Number(g[3]) * 60 + Number(g[4]) : 0
        });
      }
      return out;
    }

    var lines = readLines();
    var total = lines.length;

    /* ---------- DOM ---------- */
    var host = document.createElement('div');
    host.id = '__vocal_dictation_root';
    host.innerHTML = '<div id="vdMask">' +
      '<div class="vd-card">' +
        '<div class="vd-head">' +
          '<div><div class="vd-title" id="vdTitle">逐句听写</div><div class="vd-sub" id="vdSub"></div></div>' +
          '<button type="button" class="vd-x" id="vdClose" title="关闭">×</button>' +
        '</div>' +
        '<div class="vd-body">' +
          '<div id="vdSetup">' +
            '<p class="vd-tip">选择要听写的句子区间。听写时只播放音频、不显示英文，写完一句自动进入下一句。</p>' +
            '<div class="vd-range">第 <input type="number" min="1" step="1" class="vd-num" id="vdFrom"> 到 ' +
              '<input type="number" min="1" step="1" class="vd-num" id="vdTo"> 句 ' +
              '<button type="button" class="vd-chip" id="vdAll">全选</button>' +
              '<span class="vd-err" id="vdErr"></span>' +
            '</div>' +
            '<div class="vd-actions"><button type="button" class="vd-primary" id="vdStart">开始听写</button></div>' +
          '</div>' +
          '<div id="vdWork" style="display:none">' +
            '<div class="vd-prog"><span class="vd-step" id="vdStep"></span>' +
              '<span class="vd-track"><i class="vd-fill" id="vdFill"></i></span></div>' +
            '<div class="vd-toolbar">' +
              '<button type="button" class="vd-play" id="vdPlay">' +
                '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
                'stroke-linecap="round" stroke-linejoin="round"><path d="M11 5 6 9H3v6h3l5 4V5z"></path>' +
                '<path d="M15.5 8.5a5 5 0 0 1 0 7"></path><path d="M18.5 5.5a9 9 0 0 1 0 13"></path></svg>' +
                '<span id="vdPlayLabel">播放本句</span></button>' +
              '<div class="vd-speeds" id="vdSpeeds"><span class="vd-speed-label">语速</span>' +
                '<button type="button" class="vd-speed" data-rate="0.75">0.75×</button>' +
                '<button type="button" class="vd-speed on" data-rate="1">1×</button>' +
                '<button type="button" class="vd-speed" data-rate="1.2">1.2×</button>' +
                '<button type="button" class="vd-speed" data-rate="1.5">1.5×</button>' +
                '<button type="button" class="vd-speed" data-rate="2">2×</button>' +
              '</div>' +
            '</div>' +
            '<textarea class="vd-input" id="vdInput" placeholder="写下你听到的句子…" ' +
              'inputmode="latin" lang="en" autocapitalize="off" autocomplete="off" ' +
              'autocorrect="off" spellcheck="false"></textarea>' +
            '<div class="vd-actions">' +
              '<button type="button" class="vd-ghost" id="vdSkip">跳过本句</button>' +
              '<button type="button" class="vd-primary" id="vdNext">提交并下一句</button>' +
            '</div>' +
            '<p class="vd-tip">按 Enter 提交并进入下一句；空格键暂停 / 继续播放（输入框已有内容时空格用于分词）；' +
              '只支持英文输入，禁止粘贴/复制。写的过程中不批改，全部提交后统一批改。</p>' +
          '</div>' +
          '<div id="vdResult" style="display:none">' +
            '<div class="vd-summary" id="vdSummary"></div>' +
            '<div class="vd-results" id="vdResults"></div>' +
            '<div class="vd-actions">' +
              '<button type="button" class="vd-ghost" id="vdAgain">再来一轮</button>' +
              '<button type="button" class="vd-primary" id="vdDone">完成</button>' +
            '</div>' +
          '</div>' +
        '</div>' +
      '</div>' +
    '</div>';
    document.body.appendChild(host);

    var mask = document.getElementById('vdMask');
    var titleEl = document.getElementById('vdTitle');
    var subEl = document.getElementById('vdSub');
    var fromEl = document.getElementById('vdFrom');
    var toEl = document.getElementById('vdTo');
    var errEl = document.getElementById('vdErr');
    var setupEl = document.getElementById('vdSetup');
    var workEl = document.getElementById('vdWork');
    var resEl = document.getElementById('vdResult');
    var stepEl = document.getElementById('vdStep');
    var fillEl = document.getElementById('vdFill');
    var inputEl = document.getElementById('vdInput');
    var summaryEl = document.getElementById('vdSummary');
    var resultsEl = document.getElementById('vdResults');
    var speedsEl = document.getElementById('vdSpeeds');

    var state = { queue: [], answers: [], idx: 0, from: 1, to: 1, curLine: null };
    var playTimer = null;
    var pausedAt = null;
    var rate = 1;
    var origRate = 1;

    /* 播放按钮文案：播放本句 / 暂停 / 继续播放 */
    function setPlayLabel(kind) {
      var el = document.getElementById('vdPlayLabel');
      if (el) el.textContent = kind === 'pause' ? '暂停' : (kind === 'resume' ? '继续播放' : '播放本句');
    }

    /* ---------- 语速选择（默认 1 倍） ---------- */
    function setRate(v) {
      rate = Number(v) || 1;
      try { audioEl.playbackRate = rate; } catch (err) { /* ignore */ }
      var btns = speedsEl.getElementsByTagName('button');
      for (var i = 0; i < btns.length; i++) {
        btns[i].className = 'vd-speed' + (Number(btns[i].getAttribute('data-rate')) === rate ? ' on' : '');
      }
    }
    speedsEl.addEventListener('click', function (e) {
      var t = e.target || e.srcElement;
      var v = t && t.getAttribute ? t.getAttribute('data-rate') : null;
      if (v) setRate(v);
    });

    /* ---------- 音频控制（复用播放页的 <audio>） ---------- */
    function stopAll() {
      var ids = ['stop', 'fbStop'];
      for (var i = 0; i < ids.length; i++) {
        var b = document.getElementById(ids[i]);
        if (b && !b.disabled) { try { b.click(); } catch (e) { /* ignore */ } }
      }
      try { audioEl.pause(); } catch (e) { /* ignore */ }
      if (playTimer) { clearTimeout(playTimer); playTimer = null; }
      pausedAt = null;
      setPlayLabel('play');
    }
    function playLine(line) {
      if (!line) return;
      stopAll();
      state.curLine = line;
      try {
        audioEl.currentTime = Math.max(0, line.s || 0);
        audioEl.playbackRate = rate;
      } catch (e) { /* ignore */ }
      var p = audioEl.play();
      if (p && p.catch) p.catch(function () { /* 自动播放被拦截时忽略 */ });
      setPlayLabel('pause');
      var ms = Math.max(400, ((line.e || 0) - (line.s || 0)) * 1000 / rate + 120);
      playTimer = setTimeout(function () {
        try { audioEl.pause(); audioEl.currentTime = Math.max(0, line.s || 0); } catch (e) { /* ignore */ }
        pausedAt = null;
        setPlayLabel('play');
      }, ms);
    }
    /* 暂停当前句，记住停在哪里 */
    function pauseLine() {
      if (!audioEl || audioEl.paused) return;
      pausedAt = audioEl.currentTime;
      try { audioEl.pause(); } catch (e) { /* ignore */ }
      if (playTimer) { clearTimeout(playTimer); playTimer = null; }
      setPlayLabel('resume');
    }
    /* 从暂停处继续，播完本句自动停 */
    function resumeLine() {
      var line = state.curLine;
      if (!line) return;
      var from = pausedAt == null ? Math.max(0, line.s || 0) : pausedAt;
      try {
        audioEl.currentTime = from;
        audioEl.playbackRate = rate;
      } catch (e) { /* ignore */ }
      var p = audioEl.play();
      if (p && p.catch) p.catch(function () { /* ignore */ });
      setPlayLabel('pause');
      var ms = Math.max(300, ((line.e || 0) - from) * 1000 / rate + 120);
      if (playTimer) clearTimeout(playTimer);
      playTimer = setTimeout(function () {
        try { audioEl.pause(); audioEl.currentTime = Math.max(0, line.s || 0); } catch (e) { /* ignore */ }
        pausedAt = null;
        setPlayLabel('play');
      }, ms);
    }
    /* 空格 / 按钮：播放 ↔ 暂停 ↔ 继续 */
    function togglePause() {
      if (!audioEl) return;
      if (!audioEl.paused && pausedAt == null) pauseLine();
      else if (audioEl.paused && pausedAt != null) resumeLine();
      else playLine(state.curLine || state.queue[state.idx]);
    }

    /* ---------- 打开 / 关闭 ---------- */
    function openMask() {
      stopAll();
      origRate = audioEl.playbackRate || 1;
      setRate(1);
      lines = readLines();
      total = lines.length;
      if (!total) { alert('这个播放页里没有可听写的句子'); return; }
      subEl.textContent = '共 ' + total + ' 句 · 只听音频 · 不显示英文';
      titleEl.textContent = '逐句听写';
      fromEl.value = 1;
      toEl.value = total;
      errEl.textContent = '';
      setupEl.style.display = '';
      workEl.style.display = 'none';
      resEl.style.display = 'none';
      inputEl.value = '';
      mask.classList.add('show');
    }
    function closeMask() {
      stopAll();
      try { audioEl.playbackRate = origRate; } catch (e) { /* ignore */ }
      mask.classList.remove('show');
    }

    document.getElementById('vdClose').addEventListener('click', closeMask);
    document.getElementById('vdDone').addEventListener('click', closeMask);

    /* ---------- 区间选择 ---------- */
    document.getElementById('vdAll').addEventListener('click', function () {
      fromEl.value = 1;
      toEl.value = total;
    });
    document.getElementById('vdStart').addEventListener('click', function () {
      var a = parseInt(fromEl.value, 10);
      var b = parseInt(toEl.value, 10);
      if (isNaN(a) || isNaN(b)) { errEl.textContent = '请输入句子序号'; return; }
      a = Math.max(1, Math.min(total, a));
      b = Math.max(1, Math.min(total, b));
      if (a > b) { var t = a; a = b; b = t; }
      errEl.textContent = '';
      state.from = a; state.to = b;
      startRange(a, b);
    });

    function startRange(a, b) {
      state.queue = lines.slice(a - 1, b);
      state.answers = [];
      state.idx = 0;
      titleEl.textContent = '逐句听写';
      setupEl.style.display = 'none';
      resEl.style.display = 'none';
      workEl.style.display = '';
      paintWork();
    }

    function paintWork() {
      var cur = state.queue[state.idx];
      stepEl.textContent = '第 ' + (state.idx + 1) + ' / ' + state.queue.length + ' 句';
      fillEl.style.width = (state.idx / state.queue.length * 100) + '%';
      inputEl.value = '';
      inputEl.focus();
      playLine(cur);
    }

    /* ---------- 逐句提交 ---------- */
    function submitCurrent() {
      state.answers[state.idx] = inputEl.value;
      state.idx++;
      if (state.idx < state.queue.length) paintWork();
      else finish();
    }
    document.getElementById('vdNext').addEventListener('click', submitCurrent);
    document.getElementById('vdSkip').addEventListener('click', function () {
      inputEl.value = '';
      submitCurrent();
    });
    document.getElementById('vdPlay').addEventListener('click', function () {
      togglePause();
    });
    /* 文本框只接受英文半角字符，禁止粘贴 / 复制 */
    function sanitizeInput() {
      var v = inputEl.value;
      var clean = v.replace(/[^\x20-\x7E]/g, '');
      if (clean === v) return;
      var pos = inputEl.selectionStart || 0;
      var head = v.slice(0, pos);
      var removed = head.length - head.replace(/[^\x20-\x7E]/g, '').length;
      inputEl.value = clean;
      var p = Math.max(0, pos - removed);
      try { inputEl.setSelectionRange(p, p); } catch (err) { /* ignore */ }
    }
    inputEl.addEventListener('beforeinput', function (e) {
      if (e.data && /[^\x20-\x7E]/.test(e.data)) e.preventDefault();
    });
    inputEl.addEventListener('compositionend', sanitizeInput);
    inputEl.addEventListener('input', sanitizeInput);
    inputEl.addEventListener('paste', function (e) { e.preventDefault(); });
    inputEl.addEventListener('copy', function (e) { e.preventDefault(); });
    inputEl.addEventListener('cut', function (e) { e.preventDefault(); });
    inputEl.addEventListener('drop', function (e) { e.preventDefault(); });
    inputEl.addEventListener('contextmenu', function (e) { e.preventDefault(); });
    inputEl.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        if (e.isComposing || e.keyCode === 229) return;
        submitCurrent();
      }
    });
    /* 输入框里按空格照常输入空格，但不让播放页的空格快捷键跟着触发 */
    inputEl.addEventListener('keydown', function (e) {
      if (e.key === ' ' || e.key === 'Spacebar' || e.keyCode === 32) e.stopPropagation();
    });

    /* ---------- 空格键：听写中暂停 / 继续 ---------- */
    window.addEventListener('keydown', function (e) {
      if (!mask.classList.contains('show')) return;
      if (workEl.style.display === 'none') return;
      if (e.key !== ' ' && e.key !== 'Spacebar' && e.keyCode !== 32) return;
      var t = e.target || {};
      var tag = (t.tagName || '').toLowerCase();
      /* 已经在输入答案时，空格用于分词，不抢 */
      if ((tag === 'textarea' || tag === 'input') && String(t.value || '').trim()) return;
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      if (e.repeat) return;
      togglePause();
    }, true);

    /* ---------- 批改（词级 LCS 对齐） ---------- */
    function wordsOf(s) {
      return String(s || '').trim().split(/\s+/).filter(Boolean);
    }
    function normKey(w) {
      return String(w).toLowerCase().replace(/[^a-z0-9]/g, '');
    }
    /* 只保留有字母/数字的词：大小写、标点、空格都不参与核对 */
    function normWords(s) {
      var arr = wordsOf(s), out = [];
      for (var i = 0; i < arr.length; i++) {
        var k = normKey(arr[i]);
        if (k) out.push({ raw: arr[i], k: k });
      }
      return out;
    }
    function isPerfect(std, ans) {
      var A = normWords(ans);
      var B = normWords(std);
      if (!B.length) return true;
      if (A.length !== B.length) return false;
      for (var i = 0; i < A.length; i++) {
        if (A[i].k !== B[i].k) return false;
      }
      return true;
    }
    function sameWord(a, b) {
      return a.k === b.k;
    }
    /**
     * 逐词对齐，产出：eq 相同 / sub 写错（附正确形式） / ins 漏下 / del 多写
     */
    function diffOps(std, ans) {
      var A = normWords(ans);
      var B = normWords(std);
      var n = A.length, m = B.length, i, j;
      var dp = [];
      for (i = 0; i <= n; i++) { dp.push([]); for (j = 0; j <= m; j++) dp[i].push(0); }
      for (i = n - 1; i >= 0; i--) {
        for (j = m - 1; j >= 0; j--) {
          dp[i][j] = sameWord(A[i], B[j])
            ? dp[i + 1][j + 1] + 1
            : Math.max(dp[i + 1][j], dp[i][j + 1]);
        }
      }
      var ops = [], del = [], ins = [];
      function flush() {
        var k = 0;
        while (k < del.length && k < ins.length) {
          ops.push({ type: 'sub', a: del[k], b: ins[k] });
          k++;
        }
        for (; k < del.length; k++) ops.push({ type: 'del', w: del[k] });
        for (; k < ins.length; k++) ops.push({ type: 'ins', w: ins[k] });
        del = []; ins = [];
      }
      i = 0; j = 0;
      while (i < n && j < m) {
        if (sameWord(A[i], B[j])) {
          flush();
          ops.push({ type: 'eq', w: A[i].raw });
          i++; j++;
        } else if (dp[i + 1][j] >= dp[i][j + 1]) {
          del.push(A[i].raw); i++;
        } else {
          ins.push(B[j].raw); j++;
        }
      }
      while (i < n) { del.push(A[i].raw); i++; }
      while (j < m) { ins.push(B[j].raw); j++; }
      flush();
      return ops;
    }
    function escHtml(s) {
      return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    }

    function finish() {
      stopAll();
      workEl.style.display = 'none';
      resEl.style.display = '';
      var ok = 0, ops = [];
      for (var i = 0; i < state.queue.length; i++) {
        var std = String(state.queue[i].t || '').trim();
        var ans = String(state.answers[i] || '').trim();
        if (isPerfect(std, ans)) ok++;
        if (std) ops = ops.concat(diffOps(std, ans));
      }
      summaryEl.innerHTML = '共 <b>' + state.queue.length + '</b> 句 · 全对 <b style="color:#047857">' + ok +
        '</b> 句 · 有错 <b style="color:#b91c1c">' + (state.queue.length - ok) + '</b> 句' +
        '<span class="vd-legend"><span style="color:#dc2626">红色</span>=写错或多写（删除线）　' +
        '<span style="color:#059669">绿色</span>=正确形式　<span style="color:#92400e">黄色</span>=漏下</span>';
      var pageTitle = String(window.__vocalPageTitle || '').trim();
      var rangeText = '第 ' + state.from + '–' + state.to + ' 句';
      titleEl.textContent = (pageTitle ? pageTitle + ' · ' : '') + rangeText + ' · 听写结果';
      var html = '';
      for (var k = 0; k < ops.length; k++) {
        var op = ops[k];
        if (k) html += ' ';
        if (op.type === 'eq') html += escHtml(op.w);
        else if (op.type === 'sub') {
          html += '<span class="vd-bad">' + escHtml(op.a) + '</span> ' +
            '<span class="vd-fix">【' + escHtml(op.b) + '】</span>';
        } else if (op.type === 'del') {
          html += '<span class="vd-del">' + escHtml(op.w) + '</span>';
        } else {
          html += '<span class="vd-miss">' + escHtml(op.w) + '</span>';
        }
      }
      resultsEl.innerHTML = '<div class="vd-full">' +
        (html || '<span class="vd-none">（未作答）</span>') + '</div>';
      resultsEl.scrollTop = 0;
    }

    document.getElementById('vdAgain').addEventListener('click', function () {
      startRange(state.from, state.to);
    });
  })();
})();
`;

/**
 * 把划词查义 + 生词本脚本注入到精听播放页 HTML 中
 * @param html 播放页 HTML
 * @param pageTitle 目录里的标题（生词本标题与一键复制首行使用）
 * 优先插入到 </body> 前，没有 body 时追加到末尾
 */
export function injectLookup(html: string, pageTitle?: string): string {
  const titleJson = JSON.stringify(pageTitle || '').replace(/</g, '\\u003c');
  const tag = `<script>window.__vocalPageTitle=${titleJson};</script><script>${LOOKUP_SCRIPT}</script>`;
  const idx = html.search(/<\/body>/i);
  if (idx >= 0) return html.slice(0, idx) + tag + html.slice(idx);
  return html + tag;
}
