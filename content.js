/* ============================================================
 * 完成提醒（Dola · 豆包 · ChatGPT）—— 页面端检测脚本 v2.1
 *
 * 核心：统一"忙碌 → 停止"状态机
 *   忙碌信号（任一存在即忙碌）：
 *     1. [data-streaming="true"]            字节系(Dola/豆包)流式回复中
 *     2. [data-testid="stop-button"]        ChatGPT 生成中的停止按钮
 *     3. 图片网格 data-finished != "true"    Dola/豆包 图片生成中
 *   停止判定：忙碌信号全部消失 + 页面静默 settleMs
 *
 * v2.1 修复：
 *   - "已结束"通知延迟 stopConfirmMs 再发：Dola 文字流结束后图片才开始渲染，
 *     中间有空档，提前判定会先报"已结束"、再报"完成"（重复通知）。
 *   - 标题恢复改用 hasFocus 轮询 + window.focus：最小化窗口还原不会触发
 *     visibilitychange，之前标题会一直卡在"生成完成"。
 *   - 闪烁定时器先清理再启动，避免残留导致新通知不闪。
 *   - 真实标题独立跟踪，页面自己改标题也能正确还原。
 *   - 前台且有焦点时不打扰（可关）。
 *
 * 只读脚本：不修改页面内容、不触发任何生成请求、不上传数据。
 * ============================================================ */
(() => {
  'use strict';
  if (window.__dolaNotifyInjected) return;
  window.__dolaNotifyInjected = true;
  window.__dolaInstances = (window.__dolaInstances || 0) + 1;

  const CFG_VERSION = 21;

  const DEFAULTS = {
    enabled: true,
    sound: true,
    flashTitle: true,
    onlyWhenHidden: true,   // 前台有焦点时不打扰
    notifyTextDone: true,   // 纯文本回复结束也通知
    settleMs: 700,
    stopConfirmMs: 6000,    // "已结束"延迟确认窗口（Dola 调图像工具的空档可能好几秒）
    imgSettleMs: 1200,
    cooldownMs: 5000,
    minNaturalSize: 400,
    debug: false,
  };

  // ---- 锚点 ----
  const SEL_GRID = '[data-testid="message_image_content"]';
  const SEL_ASSISTANT =
    '[data-testid="receive_message"], [data-message-author-role="assistant"]';
  const SEL_STREAMING = '[data-streaming="true"]';
  const SEL_STOP = '[data-testid="stop-button"]';
  const GEN_IMG_MARKS = ['rc_gen_image'];

  // 通用"停止生成"按钮（Qwen 这类没有 data-testid 的站点靠它判断忙碌）
  const SEL_GENERIC_STOP = [
    'button[aria-label*="stop" i]',
    'button[aria-label*="停止"]',
    'button[title*="停止"]',
    'button[title*="Stop" i]',
    '[class*="stop-btn"]',
    '[class*="stopBtn"]',
    '[class*="stop-response"]',
    '[class*="stopResponse"]',
  ].join(',');

  // 内容仍在增长（文本长度变化）也视为忙碌，作为所有站点的通用兜底
  const GROWING_WINDOW_MS = 700;

  const ERROR_RE =
    /出了点问题|请稍后重试|生成失败|生成超时|出错了|无法生成|服务繁忙|稍后再试|请求失败|加载失败|Something went wrong|failed to generate|unable to generate|error generating/i;

  const MAX_BUSY_MS = 10 * 60 * 1000;


  // 常驻标题前缀（不闪烁，直接盖在真实标题前面，任务栏里一眼能看到）
  const TITLE_PREFIX = {
    done: '✅ 已完成 · ',
    error: '❌ 生成失败 · ',
    stopped: '⏹ 回复结束 · ',
  };

  // ---- 状态 ----
  const cfg = Object.assign({}, DEFAULTS);
  let debug = false;

  let busy = false;
  let busyStartAt = 0;
  let lastActivityAt = 0;
  let lastNotifyAt = 0;

  let batchImages = 0;
  let lastImgAt = 0;
  let errorText = null;
  let errorSeenAt = 0;

  let lastHref = location.href;
  const seenSrc = new Set();
  let forceFinish = false; // 图片网格刚标记完成，需要立刻判定

  // ---- 标题标记（常驻，不闪烁）----
  let realTitle = document.title;
  let titleMarked = false;

  const now = () => Date.now();
  const log = (...a) => { if (debug) console.log('%c[完成提醒]', 'color:#6366F1;font-weight:bold', ...a); };

  /* ---------------- 标题管理 ---------------- */

  const isMarkedTitle = (t) => Object.values(TITLE_PREFIX).some((p) => t.startsWith(p));

  function rememberRealTitle() {
    const t = document.title;
    if (isMarkedTitle(t)) return; // 带标记的标题不是真实标题
    realTitle = t;
  }

  // 页面自己改标题时同步真实标题（已标记期间不记录）
  function watchTitle() {
    const sync = () => {
      if (titleMarked) return;
      rememberRealTitle();
    };
    sync();
    const head = document.head || document.documentElement;
    new MutationObserver(sync).observe(head, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  }

  // 常驻标记：直接盖在真实标题前面，任务栏里稳定可见，不再来回闪
  function markTitle(kind) {
    if (!cfg.flashTitle) return;
    if (isActivelyWatched()) {
      log('页面已激活，不打标题标记');
      return;
    }
    if (titleMarked) {
      document.title = realTitle; // 先还原，保证基准干净
      titleMarked = false;
    }
    rememberRealTitle();
    document.title = (TITLE_PREFIX[kind] || TITLE_PREFIX.done) + realTitle;
    titleMarked = true;
  }

  function clearTitleMark() {
    if (!titleMarked) return;
    document.title = realTitle;
    titleMarked = false;
  }

  // 页面可见且有焦点 = 用户正在看，不需要提醒/标题标记
  function isActivelyWatched() {
    return document.visibilityState === 'visible' && document.hasFocus();
  }

  // 最小化窗口还原不会触发 visibilitychange，靠 focus + 轮询兜底
  window.addEventListener('focus', () => {
    clearTitleMark();
  });
  document.addEventListener('visibilitychange', () => {
    if (isActivelyWatched()) clearTitleMark();
  });

  // 标题守护：用户在看这个页面时，标题必须恢复成真实标题。
  // 即使有延迟到达的标记逻辑、或页面自身改标题，这里也会兜底纠正。
  setInterval(() => {
    if (!isActivelyWatched()) return;
    if (titleMarked) clearTitleMark();
    if (isMarkedTitle(document.title) && !isMarkedTitle(realTitle)) {
      document.title = realTitle;
      titleMarked = false;
    }
  }, 400);

  /* ---------------- 忙碌扫描 ---------------- */

  let lastTextLen = -1;
  let lastGrowthAt = 0;
  let hasAssistantAnchor = true;
  let lastAnchorCheckAt = 0;

  function isVisible(el) {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }

  function findGenericStopButton() {
    let els;
    try {
      els = document.querySelectorAll(SEL_GENERIC_STOP);
    } catch (e) {
      return null;
    }
    for (const el of els) {
      if (isVisible(el)) return el;
    }
    return null;
  }

  function scanBusy() {
    if (document.querySelector(SEL_STREAMING)) return 'streaming';
    if (document.querySelector(SEL_STOP)) return 'stop-button';
    if (findGenericStopButton()) return 'generic-stop';

    const grids = document.querySelectorAll(SEL_GRID);
    for (const g of grids) {
      if (g.getAttribute('data-finished') !== 'true') return 'image-grid';
    }

    // 弱信号：只在已经判定忙碌时才用来延长，
    // 否则用户自己在输入框打字（contenteditable 会改 textContent）也会被当成"还在生成"
    if (busy && lastGrowthAt && now() - lastGrowthAt < GROWING_WINDOW_MS) return 'content-growing';
    return null;
  }

  /* ---------------- 新图判定 ---------------- */

  function inAssistant(el) {
    return !!(el.closest && el.closest(SEL_ASSISTANT));
  }

  function isGenImage(img) {
    const src = img.currentSrc || img.src || '';
    if (!src || src.startsWith('data:image/svg')) return false;
    if (seenSrc.has(src)) return false;

    const r = img.getBoundingClientRect();
    const nw = img.naturalWidth || 0;
    if (r.bottom <= 0) return false; // 视口上方的历史图片

    if (GEN_IMG_MARKS.some((m) => src.includes(m))) {
      return nw >= cfg.minNaturalSize;
    }

    const bigEnough =
      nw >= 400 && r.width >= 180 && r.height >= 180 &&
      !/avatar|logo|icon|emoji|badge/i.test((img.className || '') + ' ' + (img.alt || ''));
    if (!bigEnough) return false;

    // 有 assistant 锚点的站点：必须出现在回复消息内；
    // 没有锚点的站点（Qwen 这类）：放宽为页面内的大图
    return hasAssistantAnchor ? inAssistant(img) : true;
  }

  function checkImage(img) {
    // 不等 complete：只要已经拿到真实尺寸就直接判定，能早几百毫秒
    if (!isGenImage(img)) {
      if (!img.complete) {
        img.addEventListener('load', () => checkImage(img), { once: true });
      }
      return;
    }
    seenSrc.add(img.currentSrc || img.src);
    batchImages += 1;
    lastImgAt = now();
    lastActivityAt = now();
    log('新生成图', `${img.naturalWidth}x${img.naturalHeight}`, '累计', batchImages);
  }

  function collectImagesFrom(node) {
    if (!node || node.nodeType !== 1) return;
    if (node.tagName === 'IMG') checkImage(node);
    if (node.querySelectorAll) node.querySelectorAll('img').forEach(checkImage);
  }

  /* ---------------- 错误捕获（仅 assistant 消息内） ---------------- */

  function checkErrorFrom(node) {
    const txt = (node.nodeValue || node.textContent || '').replace(/\s+/g, ' ').trim();
    if (!txt || txt.length > 100) return;
    if (!ERROR_RE.test(txt)) return;
    const el = node.nodeType === 1 ? node : node.parentElement;
    if (!el || !el.closest || !el.closest(SEL_ASSISTANT)) return;
    if (now() - errorSeenAt < 2000 && errorText) return;
    errorText = txt.slice(0, 80);
    errorSeenAt = now();
    log('捕获错误文本:', errorText);
  }

  /* ---------------- 通知调度 ---------------- */

  const RANK = { stopped: 0, done: 1, error: 2 };
  let pendingTimer = null;
  let pendingKind = null;
  let pendingCount = 0;
  let pendingExtra = '';

  // 刚发过"已结束"之后，本轮再冒出来的图片不再补发"完成"，避免一次生成弹两条
  let stoppedSentAt = 0;
  const STOP_SUPPRESS_MS = 15000;

  function sendNotify(kind, count, extra) {
    if (cfg.onlyWhenHidden && isActivelyWatched()) {
      log('页面在前台且有焦点，跳过提醒');
      return;
    }
    try {
      chrome.runtime.sendMessage(
        { type: 'dola:done', kind, count, extra, pageTitle: document.title, url: location.href },
        () => void chrome.runtime.lastError
      );
    } catch (e) {
      log('发送失败', e);
    }
    markTitle(kind);
  }

  function flushPending() {
    const kind = pendingKind;
    const count = pendingCount;
    const extra = pendingExtra;
    pendingTimer = null;
    pendingKind = null;
    if (!kind) return;
    lastNotifyAt = now();
    if (kind === 'stopped') stoppedSentAt = lastNotifyAt;
    sendNotify(kind, count, extra);
  }

  // 同一轮里 done / error 可以"升级"掉待发的 stopped，避免重复通知
  function schedule(kind, count, extra) {
    if (pendingTimer && RANK[kind] <= RANK[pendingKind]) {
      log('已有同级或更高优先级的待发通知，忽略', kind);
      return;
    }
    if (pendingTimer) {
      clearTimeout(pendingTimer);
      pendingTimer = null;
    }
    pendingKind = kind;
    pendingCount = count;
    pendingExtra = extra;
    const delay = kind === 'stopped' ? cfg.stopConfirmMs : 0;
    pendingTimer = setTimeout(flushPending, delay);
    log('安排通知', kind, `延迟 ${delay}ms`);
  }

  function tryNotify(forceKind) {
    const t = now();
    if (t - lastNotifyAt < cfg.cooldownMs) {
      log('冷却期内，跳过', `间隔=${t - lastNotifyAt}ms 冷却=${cfg.cooldownMs}ms`);
      batchImages = 0;
      errorText = null;
      return;
    }

    let kind = forceKind;
    const count = batchImages;
    const extra = errorText || '';

    if (!kind) {
      if (batchImages > 0) kind = 'done';
      else if (errorText) kind = 'error';
      else kind = 'stopped';
    }

    if (kind === 'stopped' && !cfg.notifyTextDone) {
      batchImages = 0;
      errorText = null;
      log('纯文本结束，按设置不提醒');
      return;
    }

    // 刚发过"已结束"，本轮后续才出现的图片不再补一条"完成"
    if (kind === 'done' && stoppedSentAt && t - stoppedSentAt < STOP_SUPPRESS_MS) {
      log('刚发过「已结束」，本轮不再补发「完成」', `间隔=${t - stoppedSentAt}ms`);
      batchImages = 0;
      errorText = null;
      return;
    }

    schedule(kind, count, extra);
    batchImages = 0;
    errorText = null;
  }

  /* ---------------- 状态机 ---------------- */

  function tick() {
    const t = now();

    // 通用活动检测：正文长度还在变，说明页面仍在输出内容
    const len = document.body.textContent.length;
    if (lastTextLen >= 0 && len !== lastTextLen) lastGrowthAt = t;
    lastTextLen = len;

    // 定期刷新锚点状态（新对话可能从"无 assistant 消息"变成"有"）
    if (t - lastAnchorCheckAt > 5000) {
      lastAnchorCheckAt = t;
      hasAssistantAnchor = !!document.querySelector(SEL_ASSISTANT);
    }

    // 图片网格刚完成：这是最精确的完成时刻，立即判定，不等静默
    if (forceFinish) {
      forceFinish = false;
      busy = false;
      log('网格完成 → 立即判定', batchImages, '张');
      tryNotify(batchImages > 0 ? 'done' : null);
      return;
    }

    const busyReason = scanBusy();

    if (!busy && busyReason) {
      busy = true;
      busyStartAt = t;
      stoppedSentAt = 0; // 新一轮任务开始，解除"不补发完成"的抑制
      log('进入忙碌:', busyReason);
      return;
    }

    if (busy) {
      if (t - busyStartAt > MAX_BUSY_MS) {
        log('忙碌超时，强制结束');
        tryNotify('stopped');
        busy = false;
        return;
      }
      if (!busyReason && t - lastActivityAt >= cfg.settleMs) {
        log('忙碌结束，分类通知');
        tryNotify(null);
        busy = false;
      }
      return;
    }

    // 非忙碌兜底
    if (errorText && t - errorSeenAt >= 600 && t - lastNotifyAt >= cfg.cooldownMs) {
      tryNotify('error');
      return;
    }
    if (batchImages > 0 && t - lastImgAt >= cfg.imgSettleMs) {
      tryNotify('done');
    }
  }

  /* ---------------- DOM 监听 ---------------- */

  function onMutations(muts) {
    for (const m of muts) {
      if (m.type === 'attributes') {
        lastActivityAt = now();
        const el = m.target;
        if (m.attributeName === 'src' && el.tagName === 'IMG') checkImage(el);
        // 图片网格 data-finished 变 true = 精确完成时刻，立刻收图并跳过静默等待
        if (
          m.attributeName === 'data-finished' &&
          el.matches && el.matches(SEL_GRID) &&
          el.getAttribute('data-finished') === 'true'
        ) {
          if (el.querySelectorAll) el.querySelectorAll('img').forEach(checkImage);
          forceFinish = true;
        }
        continue;
      }
      if (m.type === 'characterData') {
        lastActivityAt = now();
        if (m.target && m.target.parentElement) checkErrorFrom(m.target);
        continue;
      }
      if (m.addedNodes && m.addedNodes.length) {
        lastActivityAt = now();
        for (const n of m.addedNodes) {
          if (n.nodeType === 3) {
            checkErrorFrom(n);
          } else if (n.nodeType === 1) {
            collectImagesFrom(n);
            if (n.textContent && n.textContent.length < 120) checkErrorFrom(n);
          }
        }
      }
    }
  }

  /* ---------------- 会话切换 ---------------- */

  function resetSession(reason) {
    busy = false;
    batchImages = 0;
    errorText = null;
    clearTitleMark();
    log('重置会话:', reason);
    setTimeout(() => {
      document.querySelectorAll('img').forEach((im) => {
        const s = im.currentSrc || im.src;
        if (s) seenSrc.add(s);
      });
      hasAssistantAnchor = !!document.querySelector(SEL_ASSISTANT);
      lastTextLen = document.body.textContent.length;
      lastGrowthAt = 0;
    }, 1800);
  }

  function checkHref() {
    if (location.href === lastHref) return;
    lastHref = location.href;
    resetSession('URL 变化');
  }

  /* ---------------- 启动 ---------------- */

  async function init() {
    try {
      const stored = await chrome.storage.sync.get(DEFAULTS);
      Object.assign(cfg, stored);
      // 老版本升级：之前默认"前台也提醒"，改为新默认
      if (!stored.cfgVersion || stored.cfgVersion < CFG_VERSION) {
        cfg.onlyWhenHidden = true;
        await chrome.storage.sync.set({ onlyWhenHidden: true, cfgVersion: CFG_VERSION });
      }
    } catch (e) {
      console.warn('[完成提醒] 读取配置失败，使用默认值', e);
    }
    debug = Boolean(cfg.debug);

    if (!cfg.enabled) {
      console.log('[完成提醒] 插件已关闭');
      return;
    }

    setTimeout(() => {
      document.querySelectorAll('img').forEach((im) => {
        const s = im.currentSrc || im.src;
        if (s) seenSrc.add(s);
      });

      hasAssistantAnchor = !!document.querySelector(SEL_ASSISTANT);
      lastTextLen = document.body.textContent.length;
      log('assistant 锚点:', hasAssistantAnchor ? '有' : '无（走通用大图识别）');

      watchTitle();

      const observer = new MutationObserver(onMutations);
      observer.observe(document.body, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: ['data-finished', 'data-streaming', 'src'],
      });

      setInterval(tick, 250);
      setInterval(checkHref, 1000);

      chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== 'sync') return;
        for (const k of Object.keys(changes)) {
          if (k in cfg) cfg[k] = changes[k].newValue;
        }
        if (!cfg.enabled) clearTitleMark();
        log('配置更新', cfg);
      });

      log('监听已启动 @', location.host);
    }, 2200);
  }

  init();
})();
