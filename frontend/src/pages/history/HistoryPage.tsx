import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Button, Card, DatePicker, Input, Select, Space, Table, Tabs, Tag, Typography } from 'antd';
import type { Dayjs } from 'dayjs';
import { History } from 'lucide-react';
import { useState } from 'react';
import { PageHeader } from '../../components/PageHeader';
import { usePlaylists } from '../../hooks/queries';
import { api } from '../../services/api';
import type { AuditRecord, CommitInfo, Paged } from '../../types';
import { actionLabel, fmtDate, shortSha } from '../../utils/format';

const STATUS_COLOR: Record<string, string> = { pending: 'processing', published: 'success', discarded: 'default', failed: 'error', info: 'default' };

function Value({ v }: { v: unknown }) {
  if (v === undefined || v === null) return <span className="muted">—</span>;
  const text = typeof v === 'object' ? Object.entries(v as Record<string, unknown>).map(([k, x]) => `${k}: ${typeof x === 'object' ? JSON.stringify(x) : String(x)}`).join('\n') : String(v);
  return <pre className="value-pre">{text.length > 400 ? text.slice(0, 400) + '…' : text}</pre>;
}

function AuditLog() {
  const [page, setPage] = useState(1);
  const [range, setRange] = useState<[Dayjs | null, Dayjs | null] | null>(null);
  const [action, setAction] = useState<string>();
  const [status, setStatus] = useState<string>();
  const [playlistId, setPlaylistId] = useState<string>();
  const [search, setSearch] = useState('');
  const { data: playlists } = usePlaylists();
  const { data: actions } = useQuery({ queryKey: ['history', 'actions'], queryFn: async () => (await api.get<{ items: string[] }>('/history/actions')).data.items });
  const params = { page, pageSize: 50, action, status, playlistId, search: search || undefined, from: range?.[0]?.startOf('day').toISOString(), to: range?.[1]?.endOf('day').toISOString() };
  const { data, isFetching } = useQuery({
    queryKey: ['history', params],
    queryFn: async () => (await api.get<Paged<AuditRecord> & { repoUrl: string }>('/history', { params })).data,
    placeholderData: keepPreviousData,
  });
  return (
    <>
      <div className="toolbar">
        <DatePicker.RangePicker value={range} onChange={(v) => { setRange(v as [Dayjs | null, Dayjs | null] | null); setPage(1); }} />
        <Select allowClear placeholder="Action" style={{ width: 210 }} value={action} onChange={(v) => { setAction(v); setPage(1); }} options={(actions ?? []).map((a) => ({ value: a, label: actionLabel(a) }))} showSearch optionFilterProp="label" />
        <Select allowClear placeholder="Playlist" style={{ width: 170 }} value={playlistId} onChange={(v) => { setPlaylistId(v); setPage(1); }} options={(playlists ?? []).map((p) => ({ value: p.id, label: p.name }))} />
        <Select allowClear placeholder="Publication status" style={{ width: 160 }} value={status} onChange={(v) => { setStatus(v); setPage(1); }} options={['pending', 'published', 'discarded', 'failed', 'info'].map((s) => ({ value: s, label: s }))} />
        <Input.Search allowClear placeholder="Channel / target" style={{ width: 200 }} onSearch={(v) => { setSearch(v); setPage(1); }} />
      </div>
      <Table<AuditRecord>
        rowKey="id"
        size="small"
        loading={isFetching && !data}
        dataSource={data?.items}
        scroll={{ x: 1100 }}
        pagination={{ current: page, pageSize: 50, total: data?.total, onChange: setPage, showSizeChanger: false }}
        columns={[
          { title: 'Date', dataIndex: 'at', width: 140, render: fmtDate },
          { title: 'Admin', dataIndex: 'user', width: 100 },
          { title: 'Action', dataIndex: 'action', width: 190, render: (a) => actionLabel(a) },
          { title: 'Target', render: (_, r) => <span>{r.targetName ?? r.message ?? '—'}{r.playlistId && <div className="tiny muted">{r.playlistId}</div>}</span> },
          { title: 'Previous value', width: 220, render: (_, r) => <Value v={r.before} /> },
          { title: 'New value', width: 220, render: (_, r) => <Value v={r.after} /> },
          { title: 'Commit', width: 90, render: (_, r) => (r.commitUrl ? <a href={r.commitUrl} target="_blank" rel="noreferrer noopener" className="mono">{shortSha(r.commitSha)}</a> : <span className="muted">—</span>) },
          { title: 'Status', dataIndex: 'status', width: 100, render: (s) => <Tag color={STATUS_COLOR[s]}>{s}</Tag> },
        ]}
      />
    </>
  );
}

function CommitFiles({ sha }: { sha: string }) {
  const { data, isLoading } = useQuery({ queryKey: ['history', 'commit', sha], queryFn: async () => (await api.get<CommitInfo>(`/github/history/${sha}`)).data });
  if (isLoading) return <span className="muted">Loading…</span>;
  return (
    <Space direction="vertical" size={2}>
      <pre className="value-pre">{data?.message}</pre>
      {data?.files?.map((f) => (
        <span key={f.filename} className="mono small">
          <Tag bordered={false}>{f.status}</Tag>
          {f.filename} <span className="add-text">+{f.additions}</span> <span className="del-text">−{f.deletions}</span>
        </span>
      ))}
    </Space>
  );
}

function GitCommits() {
  const [page, setPage] = useState(1);
  const [path, setPath] = useState<string>();
  const { data: playlists } = usePlaylists();
  const { data, isFetching, error } = useQuery({
    queryKey: ['history', 'git', page, path],
    queryFn: async () => (await api.get<{ items: CommitInfo[]; repoUrl: string }>('/github/history', { params: { page, pageSize: 30, path } })).data,
    placeholderData: keepPreviousData,
  });
  return (
    <>
      <div className="toolbar">
        <Select allowClear placeholder="Filter by file" style={{ width: 260 }} value={path} onChange={(v) => { setPath(v); setPage(1); }} options={[{ value: 'manifest.json', label: 'manifest.json' }, ...(playlists ?? []).map((p) => ({ value: p.path, label: `${p.path} (${p.name})` }))]} />
        {data?.repoUrl && <a href={`${data.repoUrl}/commits`} target="_blank" rel="noreferrer noopener">Open on GitHub ↗</a>}
      </div>
      {error ? (
        <Typography.Text type="danger">Cannot read commit history from GitHub.</Typography.Text>
      ) : (
        <Table<CommitInfo>
          rowKey="sha"
          size="small"
          loading={isFetching}
          dataSource={data?.items}
          expandable={{ expandedRowRender: (c) => <CommitFiles sha={c.sha} /> }}
          pagination={false}
          columns={[
            { title: 'Commit', dataIndex: 'sha', width: 90, render: (s, c) => <a href={c.url} target="_blank" rel="noreferrer noopener" className="mono">{shortSha(s)}</a> },
            { title: 'Message', dataIndex: 'message', render: (m: string) => m.split('\n')[0] },
            { title: 'Author', dataIndex: 'author', width: 140 },
            { title: 'Date', dataIndex: 'date', width: 150, render: fmtDate },
          ]}
        />
      )}
      <Space style={{ marginTop: 12 }}>
        <Button disabled={page === 1} onClick={() => setPage(page - 1)}>Newer</Button>
        <Button disabled={(data?.items.length ?? 0) < 30} onClick={() => setPage(page + 1)}>Older</Button>
      </Space>
    </>
  );
}

export function HistoryPage() {
  return (
    <>
      <PageHeader icon={<History size={20} />} title="Change History" subtitle="Git commits are the record of published changes; the audit log adds who did what in the admin" />
      <Card size="small">
        <Tabs items={[{ key: 'git', label: 'Git commits', children: <GitCommits /> }, { key: 'audit', label: 'Admin audit log', children: <AuditLog /> }]} />
      </Card>
    </>
  );
}
