import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { entryGroup, entryLogo, generateM3u, parseM3u, touch, DISABLED_PREFIX } from '../../src/lib/m3u.js';
import { sha256Hex } from '../../src/lib/manifest.js';

const fixture = (n: string) => readFileSync(new URL(`../fixtures/${n}`, import.meta.url), 'utf8');

describe('M3U parser', () => {
  it('parses the real catalog playlists', () => {
    const tv = parseM3u(fixture('tv.m3u'));
    expect(tv.entries).toHaveLength(5);
    expect(tv.issues).toHaveLength(0);
    expect(tv.entries[0]).toMatchObject({ name: 'Avers', url: 'https://avers.pp.ua/hls/efir.m3u8', duration: '-1' });
    expect(tv.entries[0].attributes['tvg-id']).toBe('Avers.ua');
    expect(entryGroup(tv.entries[0])).toBe('Регіональні');
    const radio = parseM3u(fixture('radio.m3u'));
    expect(radio.entries).toHaveLength(20);
    expect(radio.entries[0].attributes.radio).toBe('true');
  });

  it.each(['tv.m3u', 'radio.m3u', 'additional.m3u'])('round-trips %s byte-for-byte', (name) => {
    const text = fixture(name);
    expect(generateM3u(parseM3u(text))).toBe(text);
  });

  it('regenerates untouched-format entries identically even without raw lines', () => {
    for (const name of ['tv.m3u', 'radio.m3u', 'additional.m3u']) {
      const text = fixture(name);
      const doc = parseM3u(text);
      doc.entries = doc.entries.map(touch);
      const out = generateM3u(doc);
      expect(out).toBe(text);
      expect(sha256Hex(out)).toBe(sha256Hex(text));
    }
  });

  it('supports quoted commas, single quotes, unquoted values and Kodi headers', () => {
    const doc = parseM3u(
      '#EXTM3U url-tvg="http://e/g.xml"\n#EXTINF:-1 tvg-id=X.ua group-title="News, World" tvg-logo=\'http://l/x.png\',Name, with comma\n#EXTVLCOPT:http-user-agent=UA\nhttp://h/s.m3u8|User-Agent=Foo\n',
    );
    const e = doc.entries[0];
    expect(doc.headerAttributes['url-tvg']).toBe('http://e/g.xml');
    expect(e.name).toBe('Name, with comma');
    expect(e.attributes['tvg-id']).toBe('X.ua');
    expect(entryGroup(e)).toBe('News, World');
    expect(entryLogo(e)).toBe('http://l/x.png');
    expect(e.url).toBe('http://h/s.m3u8');
    expect(e.urlSuffix).toBe('User-Agent=Foo');
    expect(e.directives).toEqual(['#EXTVLCOPT:http-user-agent=UA']);
  });

  it('reports invalid URLs and dangling #EXTINF', () => {
    const doc = parseM3u('#EXTM3U\n#EXTINF:-1,A\nfile:///etc/passwd\n#EXTINF:-1,B\n#EXTINF:-1,C\nhttps://ok/x\n');
    expect(doc.entries.map((e) => e.name)).toEqual(['C']);
    expect(doc.issues).toHaveLength(2);
  });

  it('accepts plain URL lists and #EXTGRP', () => {
    const doc = parseM3u('#EXTGRP:Music\nhttp://a/b/stream.mp3\nhttps://c/d\n');
    expect(doc.header).toBeNull();
    expect(doc.entries).toHaveLength(2);
    expect(entryGroup(doc.entries[0])).toBe('Music');
    expect(doc.entries[0].name).toBe('stream.mp3');
  });

  it('writes disabled entries as comments that the app and CI ignore, and reads them back', () => {
    const doc = parseM3u(fixture('tv.m3u'));
    doc.entries[1] = { ...touch(doc.entries[1]), disabled: true };
    const out = generateM3u(doc);
    const lines = out.split('\n').filter((l) => l.startsWith(DISABLED_PREFIX));
    expect(lines).toHaveLength(2);
    expect(out.split('\n').filter((l) => l && !l.startsWith('#'))).toHaveLength(4);
    const back = parseM3u(out);
    expect(back.entries).toHaveLength(5);
    expect(back.entries[1].disabled).toBe(true);
    expect(back.entries[1].name).toBe('IRT');
    expect(generateM3u(back)).toBe(out);
  });

  it('strips characters that would break the format', () => {
    const doc = parseM3u('#EXTM3U\n');
    doc.entries.push({ duration: '-1', attributes: { 'tvg-name': 'a"b' }, name: 'X\nY', url: 'https://h/x', directives: [], disabled: false });
    expect(generateM3u(doc)).toBe('#EXTM3U\n#EXTINF:-1 tvg-name="ab",X Y\nhttps://h/x\n');
  });
});
