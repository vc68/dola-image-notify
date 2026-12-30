const SITE_NAMES = {
  'dola.com': 'Dola',
  'doubao.com': '豆包',
  'chatgpt.com': 'ChatGPT',
  'qwen.ai': 'Qwen',
};

function siteOf(url) {
  const m = /([^/]*\.)?(dola\.com|doubao\.com|chatgpt\.com|qwen\.ai)/i.exec(url || '');
  return m ? SITE_NAMES[m[2].toLowerCase()] : null;
}

const DEFAULTS = {
  enabled: true,
  sound: true,
  flashTitle: true,
  onlyWhenHidden: true,
  settleMs: 700,
  stopConfirmMs: 6000,
  cooldownMs: 5000,
  minNaturalSize: 400,
};

const FIELDS = ['enabled', 'sound', 'flashTitle', 'onlyWhenHidden'];

const statusEl = document.getElementById('status');
const statusTextEl = document.getElementById('statusText');

function setStatus(text, kind) {
  statusTextEl.textContent = text;
  statusEl.className = 'status' + (kind ? ' ' + kind : '');
}

async function loadSettings() {
  const stored = await chrome.storage.sync.get(DEFAULTS);
  for (const key of FIELDS) {
    const el = document.getElementById(key);
    if (el) el.checked = Boolean(stored[key]);
  }
}

function bindFields() {
  for (const key of FIELDS) {
    const el = document.getElementById(key);
    if (!el) continue;
    el.addEventListener('change', () => {
      chrome.storage.sync.set({ [key]: el.checked });
    });
  }
}

async function detectPage() {
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tab = tabs && tabs[0];
    const url = tab && tab.url ? tab.url : '';
    const site = siteOf(url);

    if (site) {
      setStatus(`当前页面：${site} —— 已在监听，停止或完成都会通知你`, 'ok');
      return;
    }

    if (!url) {
      // 没有 url 说明当前页不在授权范围内
      setStatus('当前不是受支持的站点，打开 Dola / 豆包 / ChatGPT / Qwen 后自动生效', 'warn');
      return;
    }

    setStatus('当前不是受支持的站点，打开 Dola / 豆包 / ChatGPT 后自动生效', 'warn');
  } catch (e) {
    setStatus('无法读取当前标签页', 'warn');
  }
}

document.getElementById('test').addEventListener('click', async () => {
  const btn = document.getElementById('test');
  const original = btn.textContent;
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tab = tabs && tabs[0];
    await chrome.runtime.sendMessage({ type: 'dola:test', tabId: tab ? tab.id : -1 });
    btn.textContent = '已发送 ✓';
  } catch (e) {
    btn.textContent = '发送失败';
  }
  setTimeout(() => {
    btn.textContent = original;
  }, 1600);
});

document.getElementById('options').addEventListener('click', () => {
  chrome.runtime.openOptionsPage();
});

loadSettings();
bindFields();
detectPage();
