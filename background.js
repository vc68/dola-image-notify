/* ============================================================
 * 生图完成提醒（Dola · 豆包 · ChatGPT）—— 后台 Service Worker
 * 职责：接收页面的"停止/完成/失败"事件 → 弹系统通知 → 点击回到页面
 * ============================================================ */

const ICON = 'icons/icon128.png';
const BADGE_COLOR = '#22C55E';

// 通知 id 里编码了 tabId / windowId，SW 重启后依然能定位标签页
function buildId(tabId, windowId) {
  return `dola|${tabId}|${windowId}|${Date.now()}`;
}

// 通知 id -> 页面 url（SW 内存级，丢失时走 dola.com 兜底）
const urlMap = new Map();

function parseId(id) {
  const parts = String(id).split('|');
  if (parts[0] !== 'dola') return null;
  return { tabId: Number(parts[1]), windowId: Number(parts[2]) };
}

async function showDoneNotification(msg, tab, isTest) {
  const cfg = await chrome.storage.sync.get({ sound: true });
  const n = Number(msg.count) || 0;
  const kind = isTest ? 'test' : msg.kind || 'done';

  const tabId = tab && typeof tab.id === 'number' ? tab.id : -1;
  const windowId = tab && typeof tab.windowId === 'number' ? tab.windowId : -1;
  const id = buildId(tabId, windowId);

  const view = {
    done: {
      title: '✅ 生成完成',
      message: n > 1 ? `${n} 张图片已生成完成，点击回到页面查看` : '图片已生成完成，点击回到页面查看',
    },
    error: {
      title: '❌ 生成失败 / 已中断',
      message: msg.extra ? `停止原因：${msg.extra}` : '本轮生成已停止（出错或中断），点击回到页面查看',
    },
    stopped: {
      title: '⏹ 回复已结束',
      message: '本轮回复已停止（完成或手动停止），点击回到页面查看',
    },
    test: {
      title: '通知测试成功',
      message: '如果你看到这条通知，说明提醒功能正常工作',
    },
  }[kind] || { title: '🔔 任务完成', message: '点击回到页面查看' };

  try {
    await chrome.notifications.create(id, {
      type: 'basic',
      iconUrl: chrome.runtime.getURL(ICON),
      title: view.title,
      message: view.message,
      contextMessage: hostLabel(msg.url),
      priority: 2,
      silent: !cfg.sound,
      requireInteraction: false,
      isClickable: true,
    });
  } catch (e) {
    console.error('[完成提醒] 创建通知失败', e);
  }
  urlMap.set(id, msg.url || 'https://www.dola.com/');
  if (urlMap.size > 50) {
    urlMap.delete(urlMap.keys().next().value);
  }

  if (tabId >= 0) {
    try {
      const color = kind === 'error' ? '#EF4444' : BADGE_COLOR;
      await chrome.action.setBadgeText({ tabId, text: kind === 'error' ? '!' : '✓' });
      await chrome.action.setBadgeBackgroundColor({ tabId, color });
    } catch (e) {
      /* 标签页可能已经关闭，忽略 */
    }
  }
}

function hostLabel(url) {
  try {
    return new URL(url).host.replace(/^www\./, '');
  } catch (e) {
    return '';
  }
}

async function focusTab(tabId, windowId) {
  if (tabId >= 0) {
    try {
      await chrome.tabs.update(tabId, { active: true });
      if (windowId >= 0) {
        await chrome.windows.update(windowId, { focused: true });
      }
      await chrome.action.setBadgeText({ tabId, text: '' });
      return;
    } catch (e) {
      /* 标签页已关闭，走下面的兜底 */
    }
  }
  try {
    await chrome.tabs.create({ url: urlMap.get(lastUrlKey()) || 'https://www.dola.com/' });
  } catch (e) {
    console.error('[完成提醒] 打开标签页失败', e);
  }
}

function lastUrlKey() {
  return [...urlMap.keys()].pop();
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg.type !== 'string') return false;

  if (msg.type === 'dola:done') {
    showDoneNotification(msg, sender.tab, false).catch((e) =>
      console.error('[完成提醒]', e)
    );
    sendResponse({ ok: true });
    return true;
  }

  if (msg.type === 'dola:test') {
    showDoneNotification({ count: 4, kind: 'test' }, sender.tab, true).catch((e) =>
      console.error('[完成提醒]', e)
    );
    sendResponse({ ok: true });
    return true;
  }

  return false;
});

chrome.notifications.onClicked.addListener((id) => {
  const meta = parseId(id);
  chrome.notifications.clear(id);
  if (!meta) return;
  focusTab(meta.tabId, meta.windowId);
});

// 用户点掉通知时顺手清掉角标
chrome.notifications.onClosed.addListener((id) => {
  const meta = parseId(id);
  if (!meta || meta.tabId < 0) return;
  chrome.action.setBadgeText({ tabId: meta.tabId, text: '' }).catch(() => {});
});
