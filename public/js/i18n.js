// Centralised i18n. Translation files live in /i18n/{en,ru,kz}.json and share
// one key set (enforced by tests/i18n.test.js). Language changes only affect
// the interface — never business data.

export const LANGUAGES = {
  en: { label: 'EN', name: 'English', locale: 'en-GB', htmlLang: 'en' },
  ru: { label: 'RU', name: 'Русский', locale: 'ru-RU', htmlLang: 'ru' },
  kz: { label: 'KZ', name: 'Қазақша', locale: 'kk-KZ', htmlLang: 'kk' },
};
const STORAGE_KEY = 'bt.lang';
const dicts = {};
let current = 'en';
const listeners = new Set();

async function load(lang) {
  if (!dicts[lang]) {
    const res = await fetch(`/i18n/${lang}.json`, { cache: 'no-cache' });
    if (!res.ok) throw new Error(`Cannot load language ${lang}`);
    dicts[lang] = await res.json();
  }
  return dicts[lang];
}

export async function initI18n() {
  await load('en'); // fallback dictionary
  let saved = null;
  try {
    saved = localStorage.getItem(STORAGE_KEY);
  } catch {
    /* storage disabled */
  }
  await setLang(LANGUAGES[saved] ? saved : 'en', { silent: true });
}

export async function setLang(lang, { silent = false } = {}) {
  if (!LANGUAGES[lang]) lang = 'en';
  try {
    await load(lang);
  } catch {
    lang = 'en';
  }
  current = lang;
  try {
    localStorage.setItem(STORAGE_KEY, lang);
  } catch {
    /* ignore */
  }
  document.documentElement.lang = LANGUAGES[lang].htmlLang;
  applyStatic();
  if (!silent) listeners.forEach((fn) => fn(lang));
}

export const getLang = () => current;
export const locale = () => LANGUAGES[current].locale;
export const onLangChange = (fn) => listeners.add(fn);

function lookup(dict, key) {
  return key.split('.').reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), dict);
}

/** t('orders.title'), t('result.reserved', { id }) — falls back to English, then the key. */
export function t(key, params = {}) {
  let s = lookup(dicts[current], key);
  if (typeof s !== 'string') s = lookup(dicts.en, key);
  if (typeof s !== 'string') {
    console.warn(`[i18n] missing key: ${key}`);
    return key;
  }
  return s.replace(/\{(\w+)\}/g, (_, k) => (params[k] !== undefined && params[k] !== null ? params[k] : `{${k}}`));
}
export const has = (key) => typeof lookup(dicts[current], key) === 'string' || typeof lookup(dicts.en, key) === 'string';

/** Translates static markup: data-i18n, data-i18n-title, data-i18n-placeholder, data-i18n-aria. */
export function applyStatic(root = document) {
  root.querySelectorAll('[data-i18n]').forEach((el) => (el.textContent = t(el.dataset.i18n)));
  root.querySelectorAll('[data-i18n-title]').forEach((el) => (el.title = t(el.dataset.i18nTitle)));
  root.querySelectorAll('[data-i18n-placeholder]').forEach((el) => (el.placeholder = t(el.dataset.i18nPlaceholder)));
  root.querySelectorAll('[data-i18n-aria]').forEach((el) => el.setAttribute('aria-label', t(el.dataset.i18nAria)));
  if (root === document) document.title = `${t('app.subtitle')} | ${t('app.title')}`;
}
