const DEFAULTS = {
  enabled: true,
  sound: true,
  flashTitle: true,
  onlyWhenHidden: true,
  notifyTextDone: true,
  settleMs: 700,
  stopConfirmMs: 6000,
  imgSettleMs: 1200,
  cooldownMs: 5000,
  minNaturalSize: 400,
  debug: false,
};

const BOOLS = ['enabled', 'sound', 'flashTitle', 'onlyWhenHidden', 'notifyTextDone', 'debug'];

const NUMS = {
  settleMs: { min: 300, max: 15000 },
  stopConfirmMs: { min: 0, max: 20000 },
  imgSettleMs: { min: 500, max: 20000 },
  cooldownMs: { min: 1000, max: 60000 },
  minNaturalSize: { min: 200, max: 4000 },
};

const savedEl = document.getElementById('saved');
let savedTimer = null;

function flashSaved() {
  savedEl.classList.add('show');
  clearTimeout(savedTimer);
  savedTimer = setTimeout(() => savedEl.classList.remove('show'), 1400);
}

function clamp(key, value) {
  const rule = NUMS[key];
  if (!rule) return value;
  const n = Number(value);
  if (!Number.isFinite(n)) return DEFAULTS[key];
  return Math.min(rule.max, Math.max(rule.min, Math.round(n)));
}

async function load() {
  const stored = await chrome.storage.sync.get(DEFAULTS);
  for (const key of BOOLS) {
    const el = document.getElementById(key);
    if (el) el.checked = Boolean(stored[key]);
  }
  for (const key of Object.keys(NUMS)) {
    const el = document.getElementById(key);
    if (el) el.value = stored[key];
  }
}

function bind() {
  for (const key of BOOLS) {
    const el = document.getElementById(key);
    if (!el) continue;
    el.addEventListener('change', () => {
      chrome.storage.sync.set({ [key]: el.checked });
      flashSaved();
    });
  }

  for (const key of Object.keys(NUMS)) {
    const el = document.getElementById(key);
    if (!el) continue;
    el.addEventListener('change', () => {
      const v = clamp(key, el.value);
      el.value = v;
      chrome.storage.sync.set({ [key]: v });
      flashSaved();
    });
    el.addEventListener('blur', () => {
      el.value = clamp(key, el.value);
    });
  }

  document.getElementById('reset').addEventListener('click', async () => {
    await chrome.storage.sync.set(DEFAULTS);
    await load();
    flashSaved();
  });
}

load();
bind();
