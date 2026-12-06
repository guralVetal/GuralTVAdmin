import { describe, expect, it } from 'vitest';
import { classify, normalizeName, radioScore, stableKey, suggestTvgId } from '../../src/lib/classify.js';
import type { M3uEntry } from '../../src/lib/m3u.js';

const e = (p: Partial<M3uEntry>): M3uEntry => ({ duration: '-1', attributes: {}, name: 'X', url: 'https://h/x.m3u8', directives: [], disabled: false, ...p });

describe('ContentClassifier port', () => {
  it('respects the declared playlist type', () => {
    expect(classify(e({ name: 'Radio Roks' }), 'TV')).toBe('TV');
    expect(classify(e({}), 'RADIO')).toBe('RADIO');
  });
  it('uses explicit attributes in MIXED playlists', () => {
    expect(classify(e({ attributes: { radio: 'true' } }), 'MIXED')).toBe('RADIO');
    expect(classify(e({ attributes: { 'tvg-type': 'tv' }, name: 'Radio FM', url: 'https://h/a.mp3' }), 'MIXED')).toBe('TV');
  });
  it('scores heuristics like the app', () => {
    expect(classify(e({ name: 'Хіт FM', url: 'https://online.hitfm.ua/HitFM' }), 'MIXED')).toBe('TV'); // score 2 < 3
    expect(classify(e({ attributes: { 'group-title': 'Радіо' }, url: 'http://onair.lviv.fm:8000/lviv.fm' }), 'MIXED')).toBe('RADIO');
    expect(radioScore(e({ url: 'https://h/stream.mp3' }))).toBe(3);
    expect(radioScore(e({ attributes: { 'tvg-id': 'A.ua' } }))).toBe(-2);
  });
});

describe('StableKey port', () => {
  it('prefers tvg-id, then normalised name, then url', () => {
    expect(stableKey(e({ attributes: { 'tvg-id': ' Avers.UA ' } }), 'TV')).toBe('tv:id:avers.ua');
    expect(stableKey(e({ name: 'Хіт FM — Українські хіти!' }), 'RADIO')).toBe('radio:name:хітfmукраїнськіхіти');
    expect(stableKey(e({ name: 'A', attributes: { 'tvg-name': 'Kiss FM Deep' } }), 'RADIO')).toBe('radio:name:kissfmdeep');
    expect(stableKey(e({ name: '!!!', url: 'HTTPS://H/X' }), 'TV')).toBe('tv:url:https://h/x');
  });
  it('normalises with NFKC', () => {
    expect(normalizeName('Ｔｅｓｔ ＴＶ')).toBe('testtv');
  });
  it('suggests iptv-org style ids', () => {
    expect(suggestTvgId('Телеканал Рай', 'UA')).toBe('TelekanalRai.ua');
    expect(suggestTvgId('my tv')).toBe('MyTv.ua');
  });
});
