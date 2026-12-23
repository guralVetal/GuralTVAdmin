import dayjs from 'dayjs';
import relativeTime from 'dayjs/plugin/relativeTime';

dayjs.extend(relativeTime);

export const fmtDate = (v?: string | null) => (v ? dayjs(v).format('YYYY-MM-DD HH:mm') : '—');
/** Human description of where a playlist was last imported from. */
export function fmtSource(s: { kind?: string; url: string; radioBrowser?: { preset: string; limit: number; countries?: string[] } }): string {
  if (s.kind !== 'radio-browser' || !s.radioBrowser) return s.url;
  const r = s.radioBrowser;
  if (r.preset === 'ua') return `Radio Browser · Ukrainian stations (up to ${r.limit})`;
  return `Radio Browser · top ${r.limit} English-language${r.countries?.length ? ` (${r.countries.join(', ')})` : ''}`;
}

export const fmtAgo = (v?: string | null) => (v ? dayjs(v).fromNow() : 'never');
/** Who made a stream check, for "Last checked" columns. */
export const fmtCheckedBy = (v?: 'admin' | 'bot' | null) => (v === 'bot' ? 'by the bot' : v === 'admin' ? 'by the admin panel' : '');
export const shortSha = (v?: string | null) => (v ? v.slice(0, 7) : '—');
export const truncate = (v: string, n = 48) => (v.length > n ? v.slice(0, n - 1) + '…' : v);

export function actionLabel(action: string): string {
  const map: Record<string, string> = {
    'channel.created': 'Channel added',
    'channel.updated': 'Channel edited',
    'channel.deleted': 'Channel removed',
    'channel.url_changed': 'Stream URL changed',
    'channel.category_changed': 'Category changed',
    'channel.enabled': 'Channel enabled',
    'channel.disabled': 'Channel disabled',
    'channel.duplicated': 'Channel duplicated',
    'channel.copied': 'Added to playlist',
    'channel.reordered': 'Channel moved',
    'radio.created': 'Radio station added',
    'radio.updated': 'Radio station edited',
    'radio.deleted': 'Radio station removed',
    'radio.url_changed': 'Stream URL changed',
    'radio.category_changed': 'Genre changed',
    'radio.enabled': 'Station enabled',
    'radio.disabled': 'Station disabled',
    'radio.duplicated': 'Station duplicated',
    'radio.copied': 'Added to playlist',
    'radio.reordered': 'Station moved',
    'category.created': 'Category created',
    'category.renamed': 'Category renamed',
    'category.deleted': 'Category deleted',
    'category.reordered': 'Categories reordered',
    'category.assigned': 'Channels assigned',
    'playlist.created': 'Playlist created',
    'playlist.updated': 'Playlist edited',
    'playlist.enabled': 'Playlist enabled',
    'playlist.disabled': 'Playlist disabled',
    'playlist.deleted': 'Playlist deleted',
    'playlist.imported': 'M3U imported (merge)',
    'playlist.replaced': 'Playlist replaced by import',
    'playlist.replaced-groups': 'Categories replaced by import',
    'playlist.reordered': 'Playlist reordered',
    'catalog.published': 'Catalog published',
    'catalog.publish_failed': 'Publication failed',
    'catalog.discarded': 'Changes discarded',
    'catalog.refreshed': 'Synced from GitHub',
    'catalog.rebased': 'Re-applied on latest GitHub state',
    'settings.updated': 'Settings changed',
    'auth.login': 'Signed in',
    'auth.login_failed': 'Failed sign-in',
  };
  return map[action] ?? action;
}
