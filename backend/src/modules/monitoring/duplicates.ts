import type { EntryView } from '../catalog/model.js';

/**
 * 'playlist': copies inside one playlist (what a user of that playlist sees twice).
 * 'catalog': copies anywhere in the catalog, also the same channel in several playlists.
 */
export type DuplicateScope = 'playlist' | 'catalog';

export interface DuplicateInfo {
  /** Group id, the same for every copy of one channel. */
  group: string;
  /** Size of the group, this entry included. */
  count: number;
  /** The other copies (at most 20). */
  others: { uid: string; name: string; playlistId: string; playlistName: string; disabled: boolean; url: string; sameUrl: boolean }[];
}

const normUrl = (url: string) => url.trim().toLowerCase();

/**
 * Entries that are copies of one another: the same stream URL, or the same identity the app uses for favorites
 * (tvg-id, otherwise the normalised name, i.e. EntryView.stableKey). Both relations chain: A and B share a URL,
 * B and C share a tvg-id → one group of three. Only entries with at least one copy are in the result.
 */
export function findDuplicates(entries: EntryView[], scope: DuplicateScope): Map<string, DuplicateInfo> {
  const parent = entries.map((_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  };
  const firstByKey = new Map<string, number>();
  entries.forEach((e, i) => {
    const prefix = scope === 'playlist' ? `${e.playlistId}\u0000` : '';
    const keys = [`u:${normUrl(e.url)}`];
    if (e.stableKey) keys.push(`k:${e.stableKey}`);
    for (const k of keys) {
      const j = firstByKey.get(prefix + k);
      if (j === undefined) firstByKey.set(prefix + k, i);
      else parent[find(i)] = find(j);
    }
  });
  const groups = new Map<number, number[]>();
  entries.forEach((_, i) => {
    const root = find(i);
    const g = groups.get(root);
    if (g) g.push(i);
    else groups.set(root, [i]);
  });
  const out = new Map<string, DuplicateInfo>();
  for (const members of groups.values()) {
    if (members.length < 2) continue;
    const group = entries[members[0]].uid;
    for (const i of members) {
      const e = entries[i];
      out.set(e.uid, {
        group,
        count: members.length,
        others: members
          .filter((j) => j !== i)
          .slice(0, 20)
          .map((j) => {
            const o = entries[j];
            return { uid: o.uid, name: o.name, playlistId: o.playlistId, playlistName: o.playlistName, disabled: o.disabled, url: o.url, sameUrl: normUrl(o.url) === normUrl(e.url) };
          }),
      });
    }
  }
  return out;
}
