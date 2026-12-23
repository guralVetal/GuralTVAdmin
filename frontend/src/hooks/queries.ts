import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { App } from 'antd';
import { api, errorMessage } from '../services/api';
import type {
  Category,
  ContentType,
  DashboardStats,
  Entry,
  EntryDetails,
  EntryInput,
  GithubStatus,
  Job,
  MonitoringSettings,
  Notification,
  Paged,
  PlaylistOverview,
  StreamStats,
} from '../types';

export const entryBase = (kind: ContentType) => (kind === 'RADIO' ? '/radio' : '/channels');

/** Invalidates everything derived from the working catalog. */
export function useInvalidateCatalog() {
  const qc = useQueryClient();
  return () => {
    for (const k of ['entries', 'entry', 'categories', 'playlists', 'playlist', 'github-status', 'dashboard', 'monitoring', 'history', 'notifications', 'preview']) {
      void qc.invalidateQueries({ queryKey: [k] });
    }
  };
}

/** `live`: refetch every 2 s (while a stream check runs, so statuses update as they come in). */
export function useEntries(kind: ContentType, params: Record<string, unknown>, live = false) {
  return useQuery({
    queryKey: ['entries', kind, params],
    queryFn: async () => (await api.get<Paged<Entry>>(entryBase(kind), { params })).data,
    placeholderData: keepPreviousData,
    refetchInterval: live ? 2000 : 60_000, // otherwise only to pick up new results of the bot
  });
}

export function useEntry(kind: ContentType, uid: string | null) {
  return useQuery({
    queryKey: ['entry', uid],
    enabled: !!uid,
    queryFn: async () => (await api.get<EntryDetails>(`${entryBase(kind)}/${uid}`)).data,
  });
}

export function useCategories(type?: ContentType) {
  return useQuery({
    queryKey: ['categories', type ?? 'all'],
    queryFn: async () => (await api.get<{ items: Category[]; uncategorized: Record<ContentType, number> }>('/categories', { params: { type } })).data,
  });
}

type PlaylistList = { items: PlaylistOverview[]; shortLinks: { enabled: boolean; provider: string | null } };
const fetchPlaylists = async () => (await api.get<PlaylistList>('/playlists')).data;

export function usePlaylists() {
  return useQuery({ queryKey: ['playlists'], queryFn: fetchPlaylists, select: (d) => d.items });
}

/** Whether the server creates short links (SHORTLINK_PROVIDER), from the same request as usePlaylists. */
export function useShortLinkSettings() {
  return useQuery({ queryKey: ['playlists'], queryFn: fetchPlaylists, select: (d) => d.shortLinks });
}

export function useGithubStatus() {
  return useQuery({
    queryKey: ['github-status'],
    queryFn: async () => (await api.get<GithubStatus>('/github/status')).data,
    refetchInterval: 60_000,
  });
}

export function useDashboard() {
  return useQuery({
    queryKey: ['dashboard'],
    queryFn: async () => (await api.get<DashboardStats>('/dashboard/stats')).data,
    refetchInterval: 30_000,
  });
}

export function useMonitoringJob() {
  return useQuery({
    queryKey: ['monitoring', 'job'],
    queryFn: async () => (await api.get<{ job: Job | null; nextRunAt: string | null; settings: MonitoringSettings; bot: { checkedAt: string | null; error: string | null } }>('/monitoring/job')).data,
    refetchInterval: (q) => (q.state.data?.job?.status === 'running' ? 1500 : 15_000),
  });
}

export function useMonitoringResults(params: Record<string, unknown>, running: boolean) {
  return useQuery({
    queryKey: ['monitoring', 'results', params],
    queryFn: async () => (await api.get<Paged<Entry> & { stats: StreamStats; autoDisabled: number; duplicateGroups?: number; job: Job | null }>('/monitoring/results', { params })).data,
    placeholderData: keepPreviousData,
    refetchInterval: running ? 2000 : 60_000,
  });
}

export function useNotifications() {
  return useQuery({
    queryKey: ['notifications'],
    queryFn: async () => (await api.get<{ items: Notification[]; unread: number }>('/notifications')).data,
    refetchInterval: 30_000,
  });
}

/** Mutation helper: shows success/error toasts and refreshes catalog queries. */
export function useAction<TVars, TResult = unknown>(fn: (v: TVars) => Promise<TResult>, success?: string | ((r: TResult) => string)) {
  const { message } = App.useApp();
  const invalidate = useInvalidateCatalog();
  return useMutation({
    mutationFn: fn,
    onSuccess: (r) => {
      if (success) void message.success(typeof success === 'function' ? success(r) : success);
      invalidate();
    },
    onError: (e) => void message.error(errorMessage(e), 6),
  });
}

export function useEntryActions(kind: ContentType) {
  const base = entryBase(kind);
  return {
    create: useAction((v: EntryInput) => api.post<Entry>(base, v).then((r) => r.data), 'Saved to working copy'),
    update: useAction(({ uid, ...v }: EntryInput & { uid: string }) => api.put<Entry>(`${base}/${uid}`, v).then((r) => r.data), 'Saved to working copy'),
    remove: useAction((uid: string) => api.delete(`${base}/${uid}`), 'Removed from working copy'),
    setDisabled: useAction(({ uid, disabled }: { uid: string; disabled: boolean }) => api.patch(`${base}/${uid}/state`, { disabled }), 'State updated'),
    duplicate: useAction((uid: string) => api.post<Entry>(`${base}/${uid}/duplicate`).then((r) => r.data), 'Duplicated (disabled until edited)'),
    copy: useAction(({ uid, playlistId }: { uid: string; playlistId: string }) => api.post(`${base}/${uid}/copy`, { playlistId }), 'Added to playlist'),
    move: useAction(({ uid, toIndex }: { uid: string; toIndex: number }) => api.post(`${base}/${uid}/move`, { toIndex })),
    check: useAction((uid: string) => api.post<{ status: string; httpCode: number | null; error: string | null }>(`/monitoring/check/${uid}`).then((r) => r.data), (r) => `Stream ${r.status}${r.httpCode ? ` (HTTP ${r.httpCode})` : ''}${r.error ? ` — ${r.error}` : ''}`),
  };
}
