import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { applyVersioning, nowIso, parseManifest, serializeManifest, sha256Hex, validateCatalogM3u, validateManifest } from '../../src/lib/manifest.js';

const fixture = (n: string) => readFileSync(new URL(`../fixtures/${n}`, import.meta.url), 'utf8');
const RAW = 'https://raw.githubusercontent.com/guralVetal/iptv-playlists/main/';

describe('manifest', () => {
  it('parses and re-serialises the real manifest byte-for-byte (Python json.dumps format)', () => {
    const text = fixture('manifest.json');
    expect(serializeManifest(parseManifest(text))).toBe(text);
  });

  it('rejects unsupported schema versions', () => {
    expect(() => parseManifest('{"schemaVersion":2,"playlists":[]}')).toThrow(/schemaVersion/);
    expect(() => parseManifest('nope')).toThrow(/JSON/);
  });

  it('matches the published checksums', () => {
    const m = parseManifest(fixture('manifest.json'));
    expect(m.playlists[0].sha256).toBe(sha256Hex(fixture('tv.m3u')));
    expect(m.playlists[1].sha256).toBe(sha256Hex(fixture('radio.m3u')));
    expect(m.playlists[2].sha256).toBe(sha256Hex(fixture('additional.m3u')));
  });

  it('formats updatedAt like the Python helper', () => {
    expect(nowIso(new Date('2026-12-06T11:12:20.123Z'))).toBe('2026-12-06T11:12:20Z');
  });

  it('bumps only changed playlists and the catalog version', () => {
    const base = parseManifest(fixture('manifest.json'));
    const files = [
      { id: 'default-tv', content: fixture('tv.m3u') + '#EXTINF:-1,X\nhttps://x/y\n' },
      { id: 'default-radio', content: fixture('radio.m3u') },
      { id: 'default-additional', content: fixture('additional.m3u') },
    ];
    const now = new Date('2027-01-01T00:00:00Z');
    const r = applyVersioning(base, base, files, now);
    expect(r.changedPlaylists).toEqual(['default-tv']);
    expect(r.manifest.playlists.map((p) => p.version)).toEqual([2, 2, 1]);
    expect(r.manifest.playlists[0].sha256).toBe(sha256Hex(files[0].content));
    expect(r.manifest.version).toBe(3);
    expect(r.manifest.updatedAt).toBe('2027-01-01T00:00:00Z');
    expect(r.manifest.schemaVersion).toBe(1);
  });

  it('does not touch versions when nothing changed', () => {
    const base = parseManifest(fixture('manifest.json'));
    const files = [
      { id: 'default-tv', content: fixture('tv.m3u') },
      { id: 'default-radio', content: fixture('radio.m3u') },
      { id: 'default-additional', content: fixture('additional.m3u') },
    ];
    const r = applyVersioning(base, base, files);
    expect(r.changed).toBe(false);
    expect(serializeManifest(r.manifest)).toBe(fixture('manifest.json'));
  });

  it('bumps the catalog version for metadata-only changes', () => {
    const base = parseManifest(fixture('manifest.json'));
    const next = structuredClone(base);
    next.playlists[2].enabled = false;
    const r = applyVersioning(base, next, []);
    expect(r.changed).toBe(true);
    expect(r.changedPlaylists).toEqual([]);
    expect(r.manifest.version).toBe(3);
    expect(r.manifest.playlists[2].version).toBe(1);
  });

  it('gives a new playlist version 1', () => {
    const base = parseManifest(fixture('manifest.json'));
    const next = structuredClone(base);
    next.playlists.push({ id: 'kids', name: 'Kids', type: 'TV', url: `${RAW}playlists/kids.m3u`, version: 0, enabled: true, sha256: '' });
    const r = applyVersioning(base, next, [{ id: 'kids', content: '#EXTM3U\n#EXTINF:-1,K\nhttps://k/x\n' }]);
    expect(r.manifest.playlists[3].version).toBe(1);
  });

  it('ports the CI playlist validation', () => {
    expect(validateCatalogM3u('a', fixture('tv.m3u'))).toBe(5);
    expect(() => validateCatalogM3u('a', '#EXTINF:-1,x\nhttps://x\n')).toThrow(/header/);
    expect(() => validateCatalogM3u('a', '#EXTM3U\n#GURALTV-DISABLED https://x\n')).toThrow(/no streams/);
    expect(() => validateCatalogM3u('a', '#EXTM3U\nrtmps://x/y\n')).toThrow(/unsupported/);
  });

  it('validates manifest entries like the Android parser', () => {
    const m = parseManifest(fixture('manifest.json'));
    expect(validateManifest(m, RAW)).toEqual([]);
    m.playlists[1].id = 'default-tv';
    m.playlists[2].url = 'http://example.com/x.m3u';
    m.playlists[0].sha256 = 'xyz';
    const issues = validateManifest(m, RAW).map((i) => i.message);
    expect(issues.join('\n')).toMatch(/Duplicate/);
    expect(issues.join('\n')).toMatch(/HTTPS/);
    expect(issues.join('\n')).toMatch(/sha256/);
  });
});

import { loadConfig } from '../../src/config/env.js';
describe('configuration', () => {
  it('treats empty variables as unset', () => {
    const c = loadConfig({ CATALOG_RAW_PREFIX: '', GITHUB_TOKEN: '', GITHUB_OWNER: 'guralVetal' });
    expect(c.github.rawPrefix).toBe(RAW);
    expect(c.github.token).toBeUndefined();
  });
  it('rejects an invalid raw prefix', () => {
    expect(() => loadConfig({ CATALOG_RAW_PREFIX: 'http://x/y' })).toThrow(/CATALOG_RAW_PREFIX/);
  });
});
