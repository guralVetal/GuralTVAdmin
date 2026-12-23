import { useQueryClient } from '@tanstack/react-query';
import { Alert, App, Button, Card, Input, Progress, Select, Space, Table, Tag, Tooltip, Typography } from 'antd';
import { Activity, AlertTriangle, Bot, CheckCircle2, CircleHelp, Clock, Copy, CopyCheck, ExternalLink, Power, PowerOff, RotateCcw, Settings2, Square, Trash2, XCircle } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { PageHeader } from '../../components/PageHeader';
import { StatCard } from '../../components/StatCard';
import { EntryStateTag } from '../../components/EntryStateTag';
import { STATUS_OPTIONS, StatusTag } from '../../components/StatusTag';
import { entryBase, useAction, useCategories, useInvalidateCatalog, useMonitoringJob, useMonitoringResults, usePlaylists } from '../../hooks/queries';
import { api, errorMessage } from '../../services/api';
import { PlayButton } from '../../player/PlayButton';
import type { Entry } from '../../types';
import { fmtAgo, fmtCheckedBy, fmtDate, truncate } from '../../utils/format';

const STAT_ICONS = { online: CheckCircle2, offline: XCircle, timeout: Clock, error: AlertTriangle, unknown: CircleHelp } as const;

/** Which entries the table lists (the `state` parameter of /monitoring/results). */
const MONITOR_STATE_OPTIONS = [
  { value: 'all', label: 'All states' },
  { value: 'enabled', label: 'Enabled' },
  { value: 'disabled', label: 'Disabled (all)' },
  { value: 'bot', label: 'Disabled by bot' },
  { value: 'manual', label: 'Disabled by hand' },
];

/** The duplicates filter (the `duplicates` parameter of /monitoring/results). */
const DUPLICATE_OPTIONS = [
  { value: 'playlist', label: 'Duplicates in a playlist' },
  { value: 'catalog', label: 'Duplicates in the catalog' },
];

/** The copy of a group to keep: enabled before disabled, then working before not, then catalog order. */
function keeperRank(e: Entry): number {
  return (e.disabled ? 2 : 0) + (e.monitoring.status === 'online' ? 0 : 1);
}

export function MonitoringPage() {
  const nav = useNavigate();
  const qc = useQueryClient();
  const [sp, setSp] = useSearchParams();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  // uid → type of every selected row (selection survives paging, so the current page alone is not enough)
  const [selectedTypes, setSelectedTypes] = useState<Record<string, Entry['type']>>({});
  const { modal, message } = App.useApp();
  const invalidate = useInvalidateCatalog();
  const status = sp.get('status') ?? undefined;
  const type = sp.get('type') ?? undefined;
  const category = sp.get('category') ?? undefined;
  const playlistId = sp.get('playlist') ?? undefined;
  // All states by default, so the entries the stream-check bot disabled are visible next to the working ones.
  const state = sp.get('state') ?? 'all';
  const duplicates = sp.get('duplicates') ?? undefined;
  const { data: jobData } = useMonitoringJob();
  const job = jobData?.job;
  const running = job?.status === 'running';
  const { data, isFetching } = useMonitoringResults({ page, pageSize, status, type, category, playlistId, state, duplicates, search: search || undefined }, running);
  const { data: cats } = useCategories(type as 'TV' | 'RADIO' | undefined);
  const { data: playlists } = usePlaylists();

  useEffect(() => setPage(1), [status, type, category, playlistId, state, duplicates, search]);
  useEffect(() => {
    if (job && job.status !== 'running') void qc.invalidateQueries({ queryKey: ['monitoring', 'results'] });
  }, [job?.status, qc, job]);

  const setFilter = (k: string, v?: string) => {
    const next = new URLSearchParams(sp);
    if (v) next.set(k, v);
    else next.delete(k);
    setSp(next, { replace: true });
  };

  const checkAll = useAction(() => api.post('/monitoring/check-all', type ? { type } : {}), 'Check of all streams started');
  const retry = useAction(() => api.post('/monitoring/retry-failed'), 'Retrying failed streams');
  const checkSelected = useAction(() => api.post('/monitoring/check-selected', { ids: selected }), 'Checking selected streams');
  const cancel = useAction(() => api.post('/monitoring/cancel'), 'Cancelling…');
  const checkOne = useAction((uid: string) => api.post(`/monitoring/check/${uid}`).then((r) => r.data as { status: string; httpCode: number | null }), (r) => `Result: ${r.status}${r.httpCode ? ` (HTTP ${r.httpCode})` : ''}`);
  const s = data?.stats;

  const clearSelection = () => {
    setSelected([]);
    setSelectedTypes({});
  };

  const onSelectionChange = (keys: React.Key[], rows: (Entry | undefined)[]) => {
    const uids = keys as string[];
    setSelected(uids);
    setSelectedTypes((prev) => {
      const next: Record<string, Entry['type']> = {};
      for (const uid of uids) if (prev[uid]) next[uid] = prev[uid];
      for (const r of rows) if (r) next[r.uid] = r.type;
      return next;
    });
  };

  const [stateBusy, setStateBusy] = useState(false);
  const bulkState = async (disabled: boolean) => {
    setStateBusy(true);
    try {
      const r = (await api.post<{ changed: number; total: number }>('/monitoring/state', { ids: selected, disabled })).data;
      void message.success(`${disabled ? 'Disabled' : 'Enabled'} ${r.changed} of ${r.total}${r.changed < r.total ? ' (the rest already were)' : ''}`);
      clearSelection();
    } catch (err) {
      void message.error(errorMessage(err));
    }
    setStateBusy(false);
    invalidate();
  };

  // Alternating shade per group of copies, so where one channel ends and the next begins is visible.
  const groupShade = useMemo(() => {
    const m = new Map<string, boolean>();
    let shade = false;
    let last: string | undefined;
    for (const e of data?.items ?? []) {
      const g = e.duplicates?.group;
      if (g && g !== last) shade = !shade;
      last = g;
      if (g) m.set(e.uid, shade);
    }
    return m;
  }, [data?.items]);

  /** On the current page: select every copy except the one to keep in each group. */
  const selectExtraCopies = () => {
    const groups = new Map<string, Entry[]>();
    for (const e of data?.items ?? []) {
      if (!e.duplicates) continue;
      const g = groups.get(e.duplicates.group) ?? [];
      g.push(e);
      groups.set(e.duplicates.group, g);
    }
    const extra: Entry[] = [];
    for (const g of groups.values()) {
      const keep = g.reduce((best, e) => (keeperRank(e) < keeperRank(best) ? e : best), g[0]);
      extra.push(...g.filter((e) => e !== keep && !e.disabled));
    }
    onSelectionChange([...new Set([...selected, ...extra.map((e) => e.uid)])], extra);
    void message.info(extra.length ? `Selected ${extra.length} extra enabled ${extra.length === 1 ? 'copy' : 'copies'} on this page` : 'No extra enabled copies on this page');
  };

  const confirmDelete = (e: Entry) =>
    modal.confirm({
      title: `Delete ${e.type === 'RADIO' ? 'radio station' : 'channel'} "${e.name}"?`,
      content: 'It is removed from the working copy. The public catalog changes only after publishing.',
      okText: 'Delete',
      okButtonProps: { danger: true },
      onOk: async () => {
        try {
          await api.delete(`${entryBase(e.type)}/${e.uid}`);
          void message.success('Removed from working copy');
          if (selected.includes(e.uid)) onSelectionChange(selected.filter((u) => u !== e.uid), []);
        } catch (err) {
          void message.error(errorMessage(err));
        }
        invalidate();
      },
    });

  const bulkDelete = () =>
    modal.confirm({
      title: `Delete ${selected.length} selected ${selected.length === 1 ? 'entry' : 'entries'}?`,
      content: 'They are removed from the working copy. The public catalog changes only after publishing.',
      okText: 'Delete',
      okButtonProps: { danger: true },
      onOk: async () => {
        let ok = 0;
        const failed: string[] = [];
        for (const uid of selected) {
          try {
            await api.delete(`${entryBase(selectedTypes[uid] ?? 'TV')}/${uid}`);
            ok++;
          } catch (err) {
            failed.push(errorMessage(err));
          }
        }
        if (ok) void message.success(`Deleted ${ok} ${ok === 1 ? 'entry' : 'entries'}`);
        if (failed.length) void message.error(`${failed.length} failed: ${failed[0]}`, 6);
        clearSelection();
        invalidate();
      },
    });

  return (
    <>
      <PageHeader
        icon={<Activity size={20} />}
        title="Stream Monitoring"
        subtitle="Technical availability checks of TV and radio stream URLs"
        extra={
          <Space wrap>
            <Button icon={<Settings2 size={15} />} onClick={() => nav('/settings')}>Schedule</Button>
            <Button icon={<RotateCcw size={15} />} disabled={running} loading={retry.isPending} onClick={() => retry.mutate(undefined)}>Retry failed</Button>
            {running ? (
              <Button danger icon={<Square size={14} />} onClick={() => cancel.mutate(undefined)}>Stop</Button>
            ) : (
              <Button type="primary" icon={<Activity size={15} />} loading={checkAll.isPending} onClick={() => checkAll.mutate(undefined)}>Check all{type ? ` ${type}` : ''}</Button>
            )}
          </Space>
        }
      />

      <div className="stat-grid">
        {(['online', 'offline', 'timeout', 'error', 'unknown'] as const).map((k) => {
          const Icon = STAT_ICONS[k];
          return (
            <StatCard
              key={k}
              label={k === 'unknown' ? 'Unknown' : k[0].toUpperCase() + k.slice(1)}
              value={s?.[k] ?? '—'}
              icon={<Icon size={22} />}
              accent={k === 'online' ? 'green' : k === 'offline' ? 'red' : k === 'unknown' ? 'slate' : 'amber'}
              onClick={() => setFilter('status', status === k ? undefined : k)}
            />
          );
        })}
        <StatCard
          label="Off by bot"
          value={data?.autoDisabled ?? '—'}
          icon={<Bot size={22} />}
          accent="red"
          hint="Disabled by the daily stream check; re-enabled when they work"
          onClick={() => setFilter('state', state === 'bot' ? undefined : 'bot')}
        />
      </div>

      {running && job && (
        <Alert
          className="page-alert"
          type="info"
          message={`Checking ${job.total} streams in the background (${job.kind})`}
          description={<Progress percent={Math.round((job.done / Math.max(1, job.total)) * 100)} status="active" format={() => `${job.done}/${job.total}`} />}
        />
      )}
      {!running && job && (
        <Typography.Paragraph type="secondary" className="small">
          Last job: {job.kind}, {job.status} {fmtAgo(job.finishedAt)} — {job.counts.online ?? 0} online, {(job.counts.offline ?? 0) + (job.counts.timeout ?? 0) + (job.counts.error ?? 0)} with problems.
          {jobData?.settings.enabled ? ` Automatic checks every ${jobData.settings.intervalMinutes} min.` : ' Automatic checks are off.'}
        </Typography.Paragraph>
      )}

      {jobData?.bot && (jobData.bot.checkedAt || jobData.bot.error) && (
        <Typography.Paragraph type="secondary" className="small">
          {jobData.bot.checkedAt && <Tooltip title={fmtDate(jobData.bot.checkedAt)}><span>Last bot check: {fmtAgo(jobData.bot.checkedAt)}. </span></Tooltip>}
          {jobData.bot.error && <Typography.Text type="warning">Could not read the latest bot results: {jobData.bot.error}</Typography.Text>}
        </Typography.Paragraph>
      )}

      <Card size="small">
        <div className="toolbar">
          <Input.Search allowClear placeholder="Search" style={{ width: 220 }} onSearch={setSearch} />
          <Select allowClear placeholder="Type" style={{ width: 110 }} value={type} onChange={(v) => setFilter('type', v)} options={[{ value: 'TV', label: 'TV' }, { value: 'RADIO', label: 'Radio' }]} />
          <Select allowClear placeholder="Status" style={{ width: 130 }} value={status} onChange={(v) => setFilter('status', v)} options={STATUS_OPTIONS} />
          <Select style={{ width: 160 }} value={state} onChange={(v) => setFilter('state', v === 'all' ? undefined : v)} options={MONITOR_STATE_OPTIONS} />
          <Select allowClear showSearch placeholder="Category" style={{ width: 180 }} value={category} onChange={(v) => setFilter('category', v)} options={(cats?.items ?? []).map((c) => ({ value: c.name, label: `${c.name}${type ? '' : ` (${c.type})`}` }))} />
          <Select allowClear placeholder="Playlist" style={{ width: 170 }} value={playlistId} onChange={(v) => setFilter('playlist', v)} options={(playlists ?? []).map((p) => ({ value: p.id, label: p.name }))} />
          <Select allowClear placeholder={<Space size={4}><Copy size={13} />Duplicates</Space>} style={{ width: 200 }} value={duplicates} onChange={(v) => setFilter('duplicates', v)} options={DUPLICATE_OPTIONS} />
          {duplicates && (
            <>
              <Tooltip title="In each group of copies on this page, keeps one (enabled and working first) and selects the other enabled copies, e.g. to disable them.">
                <Button icon={<CopyCheck size={14} />} onClick={selectExtraCopies}>Select extra copies</Button>
              </Tooltip>
              {data?.duplicateGroups !== undefined && <Typography.Text type="secondary" className="small">{data.duplicateGroups} {data.duplicateGroups === 1 ? 'channel' : 'channels'} with copies</Typography.Text>}
            </>
          )}
        </div>
        {selected.length > 0 && (
          <div className="bulk-bar">
            <span>{selected.length} selected</span>
            <Button size="small" icon={<Activity size={14} />} disabled={running} onClick={() => { checkSelected.mutate(undefined); clearSelection(); }}>Check streams</Button>
            <Button size="small" icon={<Power size={14} />} loading={stateBusy} onClick={() => void bulkState(false)}>Enable</Button>
            <Button size="small" icon={<PowerOff size={14} />} loading={stateBusy} onClick={() => void bulkState(true)}>Disable</Button>
            <Button size="small" danger icon={<Trash2 size={14} />} onClick={bulkDelete}>Delete</Button>
            <Button size="small" type="link" onClick={clearSelection}>Clear</Button>
          </div>
        )}
        <Table<Entry>
          rowKey="uid"
          size="small"
          loading={isFetching && !data}
          dataSource={data?.items}
          scroll={{ x: duplicates ? 1440 : 1250 }}
          rowSelection={{ selectedRowKeys: selected, onChange: onSelectionChange, preserveSelectedRowKeys: true }}
          rowClassName={(e) => (groupShade.get(e.uid) ? 'dup-shade' : '')}
          pagination={{ current: page, pageSize, total: data?.total, showSizeChanger: true, onChange: (p, sz) => { setPage(p); setPageSize(sz); }, showTotal: (t) => `${t} streams` }}
          columns={[
            { title: 'Channel', render: (_, e) => <a className={e.disabled ? 'disabled-name' : undefined} onClick={() => nav(`/${e.type === 'RADIO' ? 'radio' : 'channels'}?open=${e.uid}`)}>{e.name}</a> },
            { title: 'State', width: 150, render: (_, e) => <EntryStateTag entry={e} showEnabled /> },
            ...(duplicates
              ? [
                  {
                    title: 'Copies',
                    width: 190,
                    render: (_: unknown, e: Entry) =>
                      e.duplicates ? (
                        <Tooltip
                          title={
                            <div>
                              {e.duplicates.others.map((o) => (
                                <div key={o.uid}>
                                  {o.name} · {o.playlistName}
                                  {o.disabled ? ' · disabled' : ''} · {o.sameUrl ? 'same URL' : 'same tvg-id / name'}
                                </div>
                              ))}
                              {e.duplicates.count - 1 > e.duplicates.others.length && <div>…</div>}
                            </div>
                          }
                        >
                          <Tag bordered={false} color="gold" className="status-tag">
                            <Copy size={12} />
                            {e.duplicates.count} copies{duplicates === 'catalog' ? ` · ${truncate(e.playlistName, 16)}` : ''}
                          </Tag>
                        </Tooltip>
                      ) : null,
                  },
                ]
              : []),
            {
              title: 'Stream URL',
              dataIndex: 'url',
              render: (v: string) => (
                <Space size={4}>
                  <Tooltip title={v}><span className="mono small">{truncate(v.replace(/^https?:\/\//, ''), 44)}</span></Tooltip>
                  <a href={v} target="_blank" rel="noreferrer noopener"><ExternalLink size={12} /></a>
                </Space>
              ),
            },
            { title: 'Type', dataIndex: 'type', width: 74, render: (t) => <Tag bordered={false}>{t}</Tag> },
            { title: 'Status', width: 110, render: (_, e) => <StatusTag status={e.monitoring.status} tip={e.monitoring.error} /> },
            { title: 'HTTP', width: 64, render: (_, e) => e.monitoring.httpCode ?? <span className="muted">—</span> },
            {
              title: 'Response',
              width: 96,
              render: (_, e) => (e.monitoring.responseTimeMs != null ? <span className={e.monitoring.responseTimeMs > 3000 ? 'warn-text' : ''}>{e.monitoring.responseTimeMs} ms</span> : <span className="muted">—</span>),
            },
            { title: 'Last checked', width: 140, render: (_, e) => <Tooltip title={fmtDate(e.monitoring.checkedAt)}><span className="small">{fmtAgo(e.monitoring.checkedAt)}{e.monitoring.checkedAt && <div className="muted">{fmtCheckedBy(e.monitoring.checkedBy)}</div>}</span></Tooltip> },
            { title: 'Last success', width: 140, render: (_, e) => <Tooltip title={fmtDate(e.monitoring.lastOnlineAt)}><span className="small">{fmtAgo(e.monitoring.lastOnlineAt)}</span></Tooltip> },
            {
              title: '',
              width: 112,
              render: (_, e) => (
                <Space size={0}>
                  <PlayButton entry={e} size="small" />
                  <Tooltip title="Check now">
                    <Button type="text" size="small" icon={<Activity size={14} />} loading={checkOne.isPending && checkOne.variables === e.uid} onClick={() => checkOne.mutate(e.uid)} />
                  </Tooltip>
                  <Tooltip title="Delete">
                    <Button type="text" size="small" danger icon={<Trash2 size={14} />} onClick={() => confirmDelete(e)} />
                  </Tooltip>
                </Space>
              ),
            },
          ]}
        />
        <Typography.Paragraph type="secondary" className="small" style={{ marginTop: 12 }}>
          HEAD is tried first; when a server does not support it, a GET for the first few kilobytes is used. A failed HEAD alone never marks a stream offline. Results describe reachability from this server only — they do not guarantee playback on every Android device. Disabled entries and disabled playlists are not checked here: their status is the last one recorded. Entries marked <b>off by bot</b> were disabled by the daily stream check of the Telegram bot (08:05); entries without the mark were disabled by hand. The bot checks both kinds every day, updates their links and enables any entry whose stream works, so to hide a working duplicate for good, delete it. <b>Duplicates</b> are entries with the same stream URL or the same tvg-id / name (what the app uses for favorites), in one playlist or across the catalog.
        </Typography.Paragraph>
      </Card>
    </>
  );
}
