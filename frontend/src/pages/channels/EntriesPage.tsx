import { App, Badge, Button, Card, Dropdown, Input, Select, Space, Switch, Table, Tag, Tooltip, Typography } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  Activity,
  ArrowDown,
  ArrowUp,
  Copy,
  Eye,
  ExternalLink,
  FolderInput,
  ListPlus,
  Lock,
  MoreHorizontal,
  Pencil,
  Plus,
  Power,
  Radio,
  Search,
  Trash2,
  Tv,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { PlayButton, PlayIcon, playLabel } from '../../player/PlayButton';
import { canPlayInBrowser, usePlayer } from '../../player/PlayerProvider';
import { ChannelLogo } from '../../components/ChannelLogo';
import { EntryDetailsDrawer } from '../../components/EntryDetailsDrawer';
import { EntryStateTag, STATE_OPTIONS } from '../../components/EntryStateTag';
import { EntryFormModal } from '../../components/EntryFormModal';
import { PageHeader } from '../../components/PageHeader';
import { PendingBanner } from '../../components/PendingBanner';
import { CategoryPickModal, CopyToPlaylistModal } from '../../components/PickModals';
import { STATUS_OPTIONS, StatusTag } from '../../components/StatusTag';
import { entryBase, useAction, useCategories, useEntries, useEntryActions, useInvalidateCatalog, useMonitoringJob, usePlaylists } from '../../hooks/queries';
import { errorMessage } from '../../services/api';
import { api } from '../../services/api';
import type { ContentType, Entry } from '../../types';
import { fmtAgo, truncate } from '../../utils/format';

export function EntriesPage({ kind }: { kind: ContentType }) {
  const { modal, message } = App.useApp();
  const [sp, setSp] = useSearchParams();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [search, setSearch] = useState(sp.get('search') ?? '');
  const [debounced, setDebounced] = useState(search);
  const playlistId = sp.get('playlist') ?? undefined;
  const category = sp.get('category') ?? undefined;
  const status = sp.get('status') ?? undefined;
  const disabled = sp.get('disabled') ?? undefined;
  const [selected, setSelected] = useState<string[]>([]);
  const [editing, setEditing] = useState<Entry | null>(null);
  const [creating, setCreating] = useState(false);
  const [details, setDetails] = useState<string | null>(sp.get('open'));
  const [copying, setCopying] = useState<Entry | null>(null);
  const [moving, setMoving] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => setDebounced(search), 300);
    return () => clearTimeout(t);
  }, [search]);
  useEffect(() => setPage(1), [debounced, playlistId, category, status, disabled]);
  useEffect(() => {
    const open = sp.get('open');
    if (open) setDetails(open);
  }, [sp]);

  const params = { page, pageSize, search: debounced || undefined, playlistId, category, status, disabled };
  const { data: jobData } = useMonitoringJob();
  const job = jobData?.job;
  const checking = job?.status === 'running';
  const { data, isFetching } = useEntries(kind, params, checking);
  const { data: playlists } = usePlaylists();
  const { data: cats } = useCategories(kind);
  const actions = useEntryActions(kind);
  const player = usePlayer();
  const invalidate = useInvalidateCatalog();
  const label = kind === 'RADIO' ? 'station' : 'channel';
  const labels = kind === 'RADIO' ? 'stations' : 'channels';
  const reorderable = !!playlistId && !debounced && !category && !status && !disabled;

  const setFilter = (key: string, value?: string) => {
    const next = new URLSearchParams(sp);
    if (value) next.set(key, value);
    else next.delete(key);
    next.delete('open');
    setSp(next, { replace: true });
  };

  const bulkCheck = useAction(() => api.post('/monitoring/check-selected', { ids: selected }), 'Check started in the background');

  // When a check finishes, load the final statuses (the last poll may have run just before).
  // A short job can also finish between two polls: a new finished job counts as well.
  const seen = useRef<{ id: string | null; checking: boolean } | null>(null);
  useEffect(() => {
    if (!jobData) return;
    const id = job?.id ?? null;
    const prev = seen.current;
    if (prev && !checking && (prev.checking || id !== prev.id)) invalidate();
    seen.current = { id, checking };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jobData, job?.id, checking]);
  const bulkAssign = useAction((categoryId: string) => api.post(`/categories/${categoryId}/assign`, { uids: selected }), 'Category updated');

  const confirmDelete = (e: Entry) =>
    modal.confirm({
      title: `Delete ${label} "${e.name}"?`,
      content: 'It is removed from the working copy. The public catalog changes only after publishing.',
      okText: 'Delete',
      okButtonProps: { danger: true },
      onOk: () => actions.remove.mutateAsync(e.uid),
    });

  const bulkDelete = () =>
    modal.confirm({
      title: `Delete ${selected.length} ${labels}?`,
      okText: 'Delete',
      okButtonProps: { danger: true },
      onOk: async () => {
        try {
          for (const uid of selected) await api.delete(`${entryBase(kind)}/${uid}`);
          void message.success('Deleted');
        } catch (e) {
          void message.error(errorMessage(e));
        }
        setSelected([]);
        invalidate();
      },
    });

  const bulkState = async (value: boolean) => {
    try {
      for (const uid of selected) await api.patch(`${entryBase(kind)}/${uid}/state`, { disabled: value });
      void message.success(value ? 'Disabled' : 'Enabled');
    } catch (e) {
      void message.error(errorMessage(e));
    }
    setSelected([]);
    invalidate();
  };

  const menu = (e: Entry) => ({
    items: [
      { key: 'view', icon: <Eye size={14} />, label: 'View details', onClick: () => setDetails(e.uid) },
      { key: 'play', icon: <PlayIcon e={e} />, label: playLabel(e), disabled: !canPlayInBrowser(e.url), onClick: () => player.play(e) },
      { key: 'edit', icon: <Pencil size={14} />, label: 'Edit', onClick: () => setEditing(e) },
      { key: 'test', icon: <Activity size={14} />, label: 'Test stream', onClick: () => actions.check.mutate(e.uid) },
      { key: 'open', icon: <ExternalLink size={14} />, label: <a href={e.url} target="_blank" rel="noreferrer noopener">Open stream URL</a> },
      { key: 'dup', icon: <Copy size={14} />, label: 'Duplicate', onClick: () => actions.duplicate.mutate(e.uid) },
      { key: 'copy', icon: <ListPlus size={14} />, label: 'Add to another playlist', onClick: () => setCopying(e) },
      { key: 'toggle', icon: <Power size={14} />, label: e.disabled ? 'Enable' : 'Disable', onClick: () => actions.setDisabled.mutate({ uid: e.uid, disabled: !e.disabled }) },
      ...(e.autoDisabled
        ? [{ key: 'keep', icon: <Lock size={14} />, label: 'Keep disabled (bot won’t enable it)', onClick: () => actions.setDisabled.mutate({ uid: e.uid, disabled: true }) }]
        : []),
      { type: 'divider' as const },
      { key: 'del', icon: <Trash2 size={14} />, label: 'Delete', danger: true, onClick: () => confirmDelete(e) },
    ],
  });

  const columns: ColumnsType<Entry> = useMemo(
    () => [
      ...(reorderable
        ? [
            {
              title: '#',
              width: 86,
              render: (_: unknown, e: Entry) => (
                <Space size={2}>
                  <span className="muted mono">{e.position + 1}</span>
                  <Button size="small" type="text" icon={<ArrowUp size={13} />} disabled={e.position === 0} onClick={() => actions.move.mutate({ uid: e.uid, toIndex: e.position - 1 })} />
                  <Button size="small" type="text" icon={<ArrowDown size={13} />} disabled={e.position >= (data?.total ?? 0) - 1} onClick={() => actions.move.mutate({ uid: e.uid, toIndex: e.position + 1 })} />
                </Space>
              ),
            },
          ]
        : []),
      { title: 'Logo', width: 56, render: (_, e) => <ChannelLogo src={e.logo} type={kind} /> },
      {
        title: kind === 'RADIO' ? 'Station' : 'Channel',
        render: (_, e) => (
          <div className="name-cell">
            <a onClick={() => setDetails(e.uid)} className={e.disabled ? 'disabled-name' : undefined}>
              {e.name}
            </a>
            <div className="sub">
              {e.change !== 'unchanged' && <Badge status={e.change === 'added' ? 'processing' : 'warning'} text={e.change === 'added' ? 'new' : 'edited'} />}
              <EntryStateTag entry={e} />
              <span className="muted">{e.playlistName}</span>
            </div>
          </div>
        ),
      },
      { title: kind === 'RADIO' ? 'Station ID' : 'TVG ID', dataIndex: 'tvgId', width: 150, responsive: ['lg'], render: (v) => (v ? <span className="mono small">{v}</span> : <span className="muted">—</span>) },
      { title: kind === 'RADIO' ? 'Genre' : 'Category', dataIndex: 'group', width: 160, render: (v) => (v ? <Tag bordered={false} color="purple">{v}</Tag> : <span className="muted">none</span>) },
      {
        title: 'Stream URL',
        dataIndex: 'url',
        responsive: ['md'],
        render: (v: string) => (
          <Tooltip title={v}>
            <Typography.Text className="mono small" copyable={{ text: v }}>
              {truncate(v.replace(/^https?:\/\//, ''), 42)}
            </Typography.Text>
          </Tooltip>
        ),
      },
      { title: 'Status', width: 110, render: (_, e) => <StatusTag status={e.monitoring.status} tip={e.monitoring.error ?? (e.monitoring.httpCode ? `HTTP ${e.monitoring.httpCode}` : undefined)} /> },
      { title: 'Last checked', width: 120, responsive: ['xl'], render: (_, e) => <span className="muted small">{fmtAgo(e.monitoring.checkedAt)}</span> },
      {
        title: '',
        width: 144,
        fixed: 'right',
        render: (_, e) => (
          <Space size={0}>
            <PlayButton entry={e} size="small" />
            <Tooltip title="Edit"><Button type="text" size="small" icon={<Pencil size={14} />} onClick={() => setEditing(e)} /></Tooltip>
            <Tooltip title="Test stream"><Button type="text" size="small" icon={<Activity size={14} />} onClick={() => actions.check.mutate(e.uid)} loading={actions.check.isPending && actions.check.variables === e.uid} /></Tooltip>
            <Dropdown menu={menu(e)} trigger={['click']}>
              <Button type="text" size="small" icon={<MoreHorizontal size={14} />} />
            </Dropdown>
          </Space>
        ),
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [kind, reorderable, data?.total, actions.check.isPending, actions.check.variables],
  );

  return (
    <>
      <PageHeader
        icon={kind === 'RADIO' ? <Radio size={20} /> : <Tv size={20} />}
        title={kind === 'RADIO' ? 'Radio Stations' : 'Television Channels'}
        subtitle={`${data?.total ?? '…'} ${labels} across all playlists (classified like the Android app)`}
        extra={<Button type="primary" icon={<Plus size={16} />} onClick={() => setCreating(true)}>Add {label}</Button>}
      />
      <PendingBanner />
      <Card size="small" className="table-card">
        <div className="toolbar">
          <Input allowClear prefix={<Search size={14} />} placeholder={`Search name, ID, URL…`} value={search} onChange={(e) => setSearch(e.target.value)} style={{ width: 260 }} />
          <Select allowClear placeholder="Playlist" style={{ width: 190 }} value={playlistId} onChange={(v) => setFilter('playlist', v)} options={(playlists ?? []).filter((p) => p.type === 'MIXED' || p.type === kind).map((p) => ({ value: p.id, label: p.name }))} />
          <Select allowClear showSearch placeholder={kind === 'RADIO' ? 'Genre' : 'Category'} style={{ width: 190 }} value={category} onChange={(v) => setFilter('category', v)} options={[{ value: '__none__', label: '— Uncategorized —' }, ...(cats?.items ?? []).map((c) => ({ value: c.name, label: `${c.name} (${c.count})` }))]} />
          <Select allowClear placeholder="Status" style={{ width: 130 }} value={status} onChange={(v) => setFilter('status', v)} options={STATUS_OPTIONS} />
          <Select allowClear placeholder="State" style={{ width: 160 }} value={disabled} onChange={(v) => setFilter('disabled', v)} options={STATE_OPTIONS} />
          {!playlistId && <Typography.Text type="secondary" className="small">Select a playlist to reorder</Typography.Text>}
          {checking && job && (
            <Tag color="processing" icon={<Activity size={12} style={{ marginRight: 4 }} />}>
              Checking streams {job.done}/{job.total}
            </Tag>
          )}
        </div>
        {selected.length > 0 && (
          <div className="bulk-bar">
            <span>{selected.length} selected</span>
            <Button size="small" icon={<Activity size={14} />} disabled={checking} loading={bulkCheck.isPending} onClick={() => bulkCheck.mutate(undefined)}>Check streams</Button>
            <Button size="small" icon={<FolderInput size={14} />} onClick={() => setMoving(true)}>Change category</Button>
            <Button size="small" onClick={() => void bulkState(false)}>Enable</Button>
            <Button size="small" onClick={() => void bulkState(true)}>Disable</Button>
            <Button size="small" danger icon={<Trash2 size={14} />} onClick={bulkDelete}>Delete</Button>
            <Button size="small" type="link" onClick={() => setSelected([])}>Clear</Button>
          </div>
        )}
        <Table<Entry>
          rowKey="uid"
          size="small"
          loading={isFetching && !data}
          dataSource={data?.items}
          columns={columns}
          scroll={{ x: 900 }}
          rowClassName={(e) => (e.disabled ? 'row-disabled' : '')}
          rowSelection={{ selectedRowKeys: selected, onChange: (k) => setSelected(k as string[]), preserveSelectedRowKeys: true }}
          pagination={{
            current: page,
            pageSize,
            total: data?.total,
            showSizeChanger: true,
            pageSizeOptions: [25, 50, 100, 250, 500],
            onChange: (p, s) => {
              setPage(p);
              setPageSize(s);
            },
            showTotal: (t) => `${t} ${labels}`,
          }}
        />
        <div className="legend small muted">
          <Switch size="small" checked disabled /> Enabled entries are published; disabled ones stay in the file as <code>#GURALTV-DISABLED</code> comments that the app ignores.
        </div>
      </Card>

      <EntryFormModal kind={kind} open={creating || !!editing} entry={editing} defaultPlaylistId={playlistId} onClose={() => { setCreating(false); setEditing(null); }} />
      <EntryDetailsDrawer kind={kind} uid={details} onClose={() => { setDetails(null); if (sp.get('open')) setFilter('open'); }} onEdit={(e) => { setDetails(null); setEditing(e); }} />
      <CopyToPlaylistModal entry={copying} onCancel={() => setCopying(null)} onOk={(pid) => { actions.copy.mutate({ uid: copying!.uid, playlistId: pid }); setCopying(null); }} />
      <CategoryPickModal open={moving} kind={kind} count={selected.length} onCancel={() => setMoving(false)} onOk={(cid) => { bulkAssign.mutate(cid); setMoving(false); setSelected([]); }} />
    </>
  );
}
