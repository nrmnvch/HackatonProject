// Server-side access to the SAME translation files the browser uses
// (public/i18n/*.json) — for CSV headers and printable reports.
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';

export const LANGUAGES = ['en', 'ru', 'kz'];
const cache = new Map();

function dict(lang) {
  if (!cache.has(lang)) {
    cache.set(lang, JSON.parse(fs.readFileSync(path.join(config.publicDir, 'i18n', `${lang}.json`), 'utf8')));
  }
  return cache.get(lang);
}

export const normalizeLang = (lang) => (LANGUAGES.includes(lang) ? lang : 'en');

/** t('en', 'status.RESERVED', { n: 1 }) — falls back to English, then to the key. */
export function t(lang, key, params = {}) {
  const lookup = (l) => key.split('.').reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), dict(l));
  let s = lookup(normalizeLang(lang));
  if (typeof s !== 'string') s = lookup('en');
  if (typeof s !== 'string') return key;
  return s.replace(/\{(\w+)\}/g, (_, k) => (params[k] ?? `{${k}}`));
}

/** Localised, plain-text descriptions of experiment data (CSV / print). */
export const describe = {
  steps: (lang, steps = []) =>
    steps
      .map(
        (s) =>
          `${t(lang, `lab.op.${s.op}`)}${s.lines ? ` ${s.lines.map((l) => `${l.quantity}×${l.sku}`).join(' + ')}` : ''}${s.orderRef ? ` ${s.orderRef}` : ''}${s.lostResponse ? ` [${t(lang, 'lab.lostTag')}]` : ''}${s.retryOf !== undefined ? ` [${t(lang, 'lab.retryTag')}]` : ''}`,
      )
      .join('; '),
  outcomes: (lang, outcomes = {}) =>
    Object.entries(outcomes)
      .map(([id, o]) => `${id} ${t(lang, `lab.outcome.${o.outcome}`)}${o.sameAsOriginal === undefined ? '' : ` (${t(lang, o.sameAsOriginal ? 'lab.sameOrder' : 'lab.newOrder')})`}`)
      .join(', '),
  stock: (lang, stock = {}) =>
    Object.entries(stock)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([sku, s]) => `${sku} ${t(lang, 'lab.availShort')} ${s.physical - s.reserved}`)
      .join(' · '),
  inventory: (rows = []) => rows.map((i) => `${i.sku} ${i.physical}/${i.reserved}/${i.available}`).join('; '),
};
