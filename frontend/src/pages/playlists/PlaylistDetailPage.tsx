import { useQuery } from '@tanstack/react-query';
import { Alert, App, Badge, Button, Card, Descriptions, Input, Space, Switch, Table, Tag, Tooltip, Typography } from 'antd';
import { ArrowDown, ArrowLeft, ArrowUp, CheckCircle2, ChevronsDown, ChevronsUp, Download, Link2, ListMusic, Pencil, Plus, Radio as RadioIcon, RefreshCw, Trash2, Upload } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ChannelLogo } from '../../components/ChannelLogo';
import { EntryFormModal } from '../../components/EntryFormModal';
import { PageHeader } from '../../components/PageHeader';
import { PendingBanner } from '../../components/PendingBanner';
import { ShortLink } from '../../components/ShortLink';
import { StatusTag } from '../../components/StatusTag';
import { entryBase, useAction, useInvalidateCatalog, useShortLinkSettings } from '../../hooks/queries';
import { api, errorMessage } from '../../services/api';
import type { ContentType, Entry, PlaylistOverview } from '../../types';
import { fmtAgo, fmtDate, fmtSource, shortSha } from '../../utils/format';
import { ImportWizard } from './ImportWizard';
import { PlayButton } from '../../player/PlayButton';
import { PlaylistMetaModal, showValidation, useDeletePlaylist, validatePlaylist } from './PlaylistsPage';

type Detail = PlaylistOverview & { items: Entry[] };

export function PlaylistDetailPage() {
  const { id = '' } = useParams();
  const nav = useNavigate();
  const { modal, message } = App.useApp();
  const invalidate = useInvalidateCatalog();
  const { data, isLoading, error } = useQuery({ queryKey: ['playlist', id], queryFn: async () => (await api.get<Detail>(`/playlists/${id}`)).data });
  const shortLinksEnabled = useShortLinkSettings().data?.enabled ?? false;
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<Entry | null>(null);
  const [adding, setAdding] = useState<ContentType | null>(null);
  const [meta, setMeta] = useState(false);
  const [importing, setImporting] = useState<{ url?: string; rb?: boolean } | null>(null);

  const move = useAction(({ e, to }: { e: Entry; to: number }) => api.post(`${entryBase(e.type)}/${e.uid}/move`, { toIndex: to }));
  const toggle = useAction(({ e }: { e: Entry }) => api.patch(`${entryBase(e.type)}/${e.uid}/state`, { disabled: !e.disabled }));
  const setEnabled = useAction((enabled: boolean) => api.put(`/playlists/${id}`, { enabled }), 'Playlist state updated');
  const confirmDelete = useDeletePlaylist(() => nav('/playlists'));

  const items = useMemo(() => {
    const q = search.toLowerCase();
    return (data?.items ?? []).filter((e) => !q || [e.name, e.tvgId, e.url, e.group].some((x) => x?.toLowerCase().includes(q)));
  }, [data, search]);

  if (error) return <Alert type="error" showIcon message={errorMessage(error)} />;

  const remove = (e: Entry) =>
    modal.confirm({
      title: `Remove "${e.name}" from ${data?.name}?`,
      okText: 'Remove',
      okButtonProps: { danger: true },
      onOk: async () => {
        try {
          await api.delete(`${entryBase(e.type)}/${e.uid}`);
          invalidate();
        } catch (err) {
          void message.error(errorMessage(err));
        }
      },
    });

  const total = data?.items.length ?? 0;
  const canAddTv = data && data.type !== 'RADIO';
  const canAddRadio = data && data.type !== 'TV';

  return (
    <>
      <PageHeader
        icon={<ListMusic size={20} />}
        title={data?.name ?? id}
        subtitle={<span className="mono">{data?.path}</span>}
        extra={
          <Space wrap>
            <Button icon={<ArrowLeft size={15} />} onClick={() => nav('/playlists')}>Back</Button>
            <Button icon={<Pencil size={15} />} onClick={() => setMeta(true)}>Details</Button>
            <Button icon={<Upload size={15} />} onClick={() => setImporting({})}>Import</Button>
            {data?.source && data.source.kind !== 'radio-browser' ? (
              <Tooltip title={`Download ${data.source.url} again and review the changes`}>
                <Button icon={<RefreshCw size={15} />} onClick={() => setImporting({ url: data.source!.url })}>Update from link</Button>
              </Tooltip>
            ) : (
              <Button icon={<Link2 size={15} />} onClick={() => setImporting({ url: '' })}>Import from link</Button>
            )}
            {canAddRadio &&
              (data?.source?.kind === 'radio-browser' ? (
                <Tooltip title={`${fmtSource(data.source)}: load again and review the changes`}>
                  <Button icon={<RefreshCw size={15} />} onClick={() => setImporting({ rb: true })}>Update from Radio Browser</Button>
                </Tooltip>
              ) : (
                <Tooltip title="Add stations from the Radio Browser directory (Ukrainian or English-language)">
                  <Button icon={<RadioIcon size={15} />} onClick={() => setImporting({ rb: true })}>Radio Browser</Button>
                </Tooltip>
              ))}
            <Button icon={<Download size={15} />} href={`/api/playlists/${id}/export`}>Export</Button>
            <Button icon={<CheckCircle2 size={15} />} onClick={async () => data && showValidation(modal, await validatePlaylist(id), data.name)}>Validate</Button>
            <Button danger icon={<Trash2 size={15} />} disabled={!data} onClick={() => data && confirmDelete(data)}>Delete</Button>
            {canAddTv && <Button type="primary" icon={<Plus size={15} />} onClick={() => setAdding('TV')}>TV channel</Button>}
            {canAddRadio && <Button type="primary" icon={<Plus size={15} />} onClick={() => setAdding('RADIO')}>Radio station</Button>}
          </Space>
        }
      />
      <PendingBanner />
      {data && (
        <Card size="small" style={{ marginBottom: 16 }}>
          <Descriptions size="small" column={{ xs: 1, md: 2, xl: 4 }}>
            <Descriptions.Item label="Id"><span className="mono">{data.id}</span></Descriptions.Item>
            <Descriptions.Item label="Type"><Tag bordered={false}>{data.type}</Tag></Descriptions.Item>
            <Descriptions.Item label="Version">v{data.version}{data.nextVersion !== data.version && <span className="accent"> → v{data.nextVersion} on publish</span>}</Descriptions.Item>
            <Descriptions.Item label="Enabled"><Switch size="small" checked={data.enabled} onChange={(v) => setEnabled.mutate(v)} /></Descriptions.Item>
            <Descriptions.Item label="Entries">{data.entries} ({data.tv} TV · {data.radio} radio · {data.disabledEntries} disabled)</Descriptions.Item>
            <Descriptions.Item label="SHA-256"><Typography.Text className="mono small" copyable={!!data.sha256}>{data.sha256 ? data.sha256.slice(0, 16) + '…' : '—'}</Typography.Text></Descriptions.Item>
            <Descriptions.Item label="Last commit">{data.lastModified ? <a href={data.lastModified.url} target="_blank" rel="noreferrer noopener">{shortSha(data.lastModified.sha)} · {fmtDate(data.lastModified.date)}</a> : '—'}</Descriptions.Item>
            <Descriptions.Item label="Public URL"><a href={data.url} target="_blank" rel="noreferrer noopener" className="small">raw.githubusercontent.com ↗</a></Descriptions.Item>
            <Descriptions.Item label="Short link"><ShortLink playlist={data} enabled={shortLinksEnabled} /></Descriptions.Item>
            {data.source && (
              <Descriptions.Item label={data.source.kind === 'radio-browser' ? 'Source' : 'Source link'} span={4}>
                {data.source.kind === 'radio-browser' ? (
                  <span className="small">{fmtSource(data.source)}</span>
                ) : (
                  <Typography.Text className="mono small" copyable={{ text: data.source.url }}>{data.source.url}</Typography.Text>
                )}
                <span className="muted small"> · last import {fmtAgo(data.source.lastImportAt)} by {data.source.user}</span>
              </Descriptions.Item>
            )}
            {data.description && <Descriptions.Item label="Description" span={4}>{data.description}</Descriptions.Item>}
          </Descriptions>
        </Card>
      )}
      <Card size="small">
        <div className="toolbar">
          <Input.Search allowClear placeholder="Filter entries" value={search} onChange={(e) => setSearch(e.target.value)} style={{ width: 260 }} />
          <Typography.Text type="secondary" className="small">Order here is the order in the M3U file and in the app.{search && ' Clear the filter to reorder.'}</Typography.Text>
        </div>
        <Table<Entry>
          rowKey="uid"
          size="small"
          loading={isLoading}
          dataSource={items}
          pagination={{ pageSize: 100, hideOnSinglePage: true }}
          scroll={{ x: 900 }}
          rowClassName={(e) => (e.disabled ? 'row-disabled' : '')}
          columns={[
            {
              title: '#',
              width: 150,
              render: (_, e) => (
                <Space size={0}>
                  <span className="muted mono" style={{ width: 28, display: 'inline-block' }}>{e.position + 1}</span>
                  <Tooltip title="Top"><Button size="small" type="text" icon={<ChevronsUp size={13} />} disabled={!!search || e.position === 0} onClick={() => move.mutate({ e, to: 0 })} /></Tooltip>
                  <Button size="small" type="text" icon={<ArrowUp size={13} />} disabled={!!search || e.position === 0} onClick={() => move.mutate({ e, to: e.position - 1 })} />
                  <Button size="small" type="text" icon={<ArrowDown size={13} />} disabled={!!search || e.position === total - 1} onClick={() => move.mutate({ e, to: e.position + 1 })} />
                  <Tooltip title="Bottom"><Button size="small" type="text" icon={<ChevronsDown size={13} />} disabled={!!search || e.position === total - 1} onClick={() => move.mutate({ e, to: total - 1 })} /></Tooltip>
                </Space>
              ),
            },
            { title: '', width: 44, render: (_, e) => <ChannelLogo src={e.logo} type={e.type} size={28} /> },
            {
              title: 'Name',
              render: (_, e) => (
                <div className="name-cell">
                  <a className={e.disabled ? 'disabled-name' : ''} onClick={() => nav(`/${e.type === 'RADIO' ? 'radio' : 'channels'}?open=${e.uid}`)}>{e.name}</a>
                  <div className="sub">
                    <Tag bordered={false}>{e.type}</Tag>
                    {e.change !== 'unchanged' && <Badge status={e.change === 'added' ? 'processing' : 'warning'} text={e.change === 'added' ? 'new' : 'edited'} />}
                  </div>
                </div>
              ),
            },
            { title: 'Category', dataIndex: 'group', width: 160, render: (v) => v ?? <span className="muted">—</span> },
            { title: 'URL', dataIndex: 'url', ellipsis: true, render: (v) => <span className="mono small">{v}</span> },
            { title: 'Status', width: 110, render: (_, e) => <StatusTag status={e.monitoring.status} tip={e.monitoring.error} /> },
            { title: 'On', width: 60, render: (_, e) => <Switch size="small" checked={!e.disabled} onChange={() => toggle.mutate({ e })} /> },
            {
              title: '',
              width: 80,
              render: (_, e) => (
                <Space size={0}>
                  <PlayButton entry={e} size="small" />
                  <Button type="text" size="small" icon={<Pencil size={14} />} onClick={() => setEditing(e)} />
                  <Button type="text" size="small" danger icon={<Trash2 size={14} />} onClick={() => remove(e)} />
                </Space>
              ),
            },
          ]}
        />
      </Card>
      {(editing || adding) && (
        <EntryFormModal kind={editing?.type ?? adding!} open entry={editing} defaultPlaylistId={id} onClose={() => { setEditing(null); setAdding(null); }} />
      )}
      <PlaylistMetaModal playlist={meta ? (data ?? null) : null} creating={false} onClose={() => setMeta(false)} />
      <ImportWizard open={!!importing} playlistId={id} url={importing?.url} radioBrowser={importing?.rb} onClose={() => setImporting(null)} />
    </>
  );
}
