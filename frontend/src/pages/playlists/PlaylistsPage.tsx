import { Alert, App, Badge, Button, Card, Dropdown, Form, Input, Modal, Select, Space, Switch, Table, Tag, Tooltip, Typography } from 'antd';
import { CheckCircle2, Download, ExternalLink, Link2, ListMusic, MoreHorizontal, Pencil, Plus, QrCode, Radio as RadioIcon, RefreshCw, Trash2, Upload } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { IssueList } from '../../components/IssueList';
import { PageHeader } from '../../components/PageHeader';
import { PendingBanner } from '../../components/PendingBanner';
import { createShortLinks, ShortLink, shortLinkMessage } from '../../components/ShortLink';
import { useAction, usePlaylists, useShortLinkSettings } from '../../hooks/queries';
import { api } from '../../services/api';
import type { PlaylistOverview, ValidationResult } from '../../types';
import { fmtAgo, fmtSource, shortSha } from '../../utils/format';
import { ImportWizard } from './ImportWizard';

const EMPTY = { id: '', name: '', description: '', type: 'TV', epgUrl: '', sourceUrl: '' };

export function PlaylistMetaModal({
  playlist,
  creating,
  onClose,
  onCreated,
}: {
  playlist: PlaylistOverview | null;
  creating: boolean;
  onClose: () => void;
  /** Called after creation when a link was entered, to continue with the import. */
  onCreated?: (id: string, sourceUrl: string) => void;
}) {
  const [v, setV] = useState(EMPTY);
  useEffect(() => {
    if (playlist) setV({ ...EMPTY, id: playlist.id, name: playlist.name, description: playlist.description ?? '', type: playlist.type, epgUrl: playlist.epgUrl ?? '' });
    else setV(EMPTY);
  }, [playlist, creating]);
  const sourceOk = !v.sourceUrl.trim() || /^https?:\/\/\S+$/i.test(v.sourceUrl.trim());
  const save = useAction(
    (): Promise<unknown> =>
      creating
        ? api.post('/playlists', { id: v.id, name: v.name, description: v.description || undefined, type: v.type })
        : api.put(`/playlists/${playlist!.id}`, { name: v.name, description: v.description || null, epgUrl: v.epgUrl || null }),
    creating ? 'Playlist created in the working copy' : 'Playlist updated',
  );
  return (
    <Modal open={creating || !!playlist} title={creating ? 'New playlist' : `Edit ${playlist?.name}`} onCancel={onClose} okButtonProps={{ loading: save.isPending, disabled: !v.name || (creating && !v.id) || !sourceOk }} okText={creating && v.sourceUrl.trim() ? 'Create & import' : undefined} onOk={async () => { await save.mutateAsync(undefined); onClose(); if (creating && v.sourceUrl.trim()) onCreated?.(v.id, v.sourceUrl.trim()); }} destroyOnHidden>
      <Form layout="vertical">
        {creating && (
          <>
            <Alert type="info" showIcon style={{ marginBottom: 12 }} message="Ids are permanent: they are never reused for different content. The file is created as playlists/<id>.m3u." />
            <Form.Item label="Id" required help="Lowercase letters, digits and dashes, e.g. default-kids">
              <Input value={v.id} onChange={(e) => setV({ ...v, id: e.target.value.toLowerCase() })} />
            </Form.Item>
            <Form.Item label="Type">
              <Select value={v.type} onChange={(t) => setV({ ...v, type: t })} options={[{ value: 'TV' }, { value: 'RADIO' }, { value: 'MIXED' }]} />
            </Form.Item>
          </>
        )}
        <Form.Item label="Name" required>
          <Input value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} />
        </Form.Item>
        <Form.Item label="Description">
          <Input.TextArea rows={2} value={v.description} onChange={(e) => setV({ ...v, description: e.target.value })} />
        </Form.Item>
        {creating && (
          <Form.Item
            label="Import channels from a link (optional)"
            validateStatus={sourceOk ? undefined : 'error'}
            help={sourceOk ? 'An M3U/M3U8 link. After the playlist is created, its channels are downloaded and shown for review before anything is added.' : 'Use an http:// or https:// link'}
          >
            <Input value={v.sourceUrl} onChange={(e) => setV({ ...v, sourceUrl: e.target.value })} placeholder="https://example.com/playlist.m3u" prefix={<Link2 size={14} className="muted" />} allowClear />
          </Form.Item>
        )}
        {!creating && (
          <Form.Item
            label="EPG URL (optional, HTTPS)"
            validateStatus={/\.m3u8?(\?|#|$)/i.test(v.epgUrl.trim()) ? 'warning' : undefined}
            help={
              /\.m3u8?(\?|#|$)/i.test(v.epgUrl.trim())
                ? 'This looks like an M3U playlist, not a TV guide. To add channels from a link, use "Import from link".'
                : 'XMLTV programme guide (.xml or .xml.gz) for channel schedules. Not a playlist link.'
            }
          >
            <Input value={v.epgUrl} onChange={(e) => setV({ ...v, epgUrl: e.target.value })} placeholder="https://…/guide.xml" />
          </Form.Item>
        )}
      </Form>
    </Modal>
  );
}

/**
 * Opens the delete confirmation for a playlist: the admin types its id. The deletion is a working-copy change;
 * a published playlist leaves manifest.json and the repository at the next publication.
 */
export function useDeletePlaylist(onDeleted?: () => void) {
  const { modal } = App.useApp();
  const del = useAction(
    (p: PlaylistOverview) => api.delete<{ published: boolean }>(`/playlists/${p.id}`, { data: { confirm: p.id } }).then((r) => r.data),
    (r) => (r.published ? 'Playlist deleted in the working copy; publish to remove it from the catalog' : 'Playlist deleted'),
  );
  return (p: PlaylistOverview) => {
    const inst = modal.confirm({
      title: `Delete playlist "${p.name}"?`,
      width: 520,
      okText: 'Delete',
      okButtonProps: { danger: true, disabled: true },
      content: (
        <Space direction="vertical" style={{ width: '100%' }}>
          <Typography.Paragraph style={{ marginBottom: 0 }}>
            {p.entries} entries and the remembered import source are removed.{' '}
            {p.isNew
              ? 'The playlist was never published, so nothing else changes.'
              : `After publishing, ${p.path} is deleted from the repository, the playlist leaves manifest.json and the Android app removes it from devices. Its id stays reserved and is never reused.`}
          </Typography.Paragraph>
          <Typography.Text type="secondary">Until you publish, "Discard changes" on the Publishing page brings it back.</Typography.Text>
          <Typography.Text>Type <b className="mono">{p.id}</b> to confirm:</Typography.Text>
          <Input autoFocus onChange={(e) => inst.update({ okButtonProps: { danger: true, disabled: e.target.value.trim() !== p.id } })} />
        </Space>
      ),
      onOk: async () => {
        await del.mutateAsync(p);
        onDeleted?.();
      },
    });
  };
}

export const validatePlaylist = (id: string) => api.post<ValidationResult>(`/playlists/${id}/validate`).then((r) => r.data);

export function showValidation(modal: ReturnType<typeof App.useApp>['modal'], v: ValidationResult, name: string) {
  modal[v.valid ? (v.warnings.length ? 'warning' : 'success') : 'error']({
    title: v.valid ? `${name}: validation passed` : `${name}: validation failed`,
    width: 640,
    content: <IssueList v={v} empty="No issues. The catalog CI rules (update_manifest.py) are satisfied." />,
  });
}

export function PlaylistsPage() {
  const { modal } = App.useApp();
  const nav = useNavigate();
  const [sp, setSp] = useSearchParams();
  const { data, isLoading } = usePlaylists();
  const shortLinksEnabled = useShortLinkSettings().data?.enabled ?? false;
  const missingShortLinks = (data ?? []).filter((p) => !p.shortUrl).length;
  const createMissing = useAction(() => createShortLinks(), shortLinkMessage);
  const [editing, setEditing] = useState<PlaylistOverview | null>(null);
  const [creating, setCreating] = useState(false);
  const [importing, setImporting] = useState<{ id?: string; url?: string; rb?: boolean } | null>(sp.get('import') ? {} : null);
  const toggle = useAction(({ id, enabled }: { id: string; enabled: boolean }) => api.put(`/playlists/${id}`, { enabled }), 'Playlist state updated');
  const confirmDelete = useDeletePlaylist();

  const confirmToggle = (p: PlaylistOverview) =>
    modal.confirm({
      title: p.enabled ? `Disable "${p.name}"?` : `Enable "${p.name}"?`,
      content: p.enabled ? 'After publishing, the Android app removes this playlist from devices (enabled: false). The entry and its file stay in the catalog, so it can be enabled again; to remove it for good, delete it.' : 'After publishing, apps download the playlist again.',
      onOk: () => toggle.mutateAsync({ id: p.id, enabled: !p.enabled }),
    });

  return (
    <>
      <PageHeader
        icon={<ListMusic size={20} />}
        title="Playlists"
        subtitle="Playlists listed in manifest.json of the catalog repository"
        extra={
          <Space wrap>
            {shortLinksEnabled && missingShortLinks > 0 && (
              <Tooltip title="Short links for typing the playlist on TVs and other players; added to manifest.json at the next publication">
                <Button icon={<QrCode size={15} />} loading={createMissing.isPending} onClick={() => createMissing.mutate(undefined)}>Create short links ({missingShortLinks})</Button>
              </Tooltip>
            )}
            <Button icon={<Upload size={15} />} onClick={() => setImporting({})}>Import M3U</Button>
            <Button icon={<Link2 size={15} />} onClick={() => setImporting({ url: '' })}>Import from link</Button>
            <Button type="primary" icon={<Plus size={15} />} onClick={() => setCreating(true)}>New playlist</Button>
          </Space>
        }
      />
      <PendingBanner />
      <Card size="small">
        <Table<PlaylistOverview>
          rowKey="id"
          size="small"
          loading={isLoading}
          dataSource={data}
          pagination={false}
          scroll={{ x: 1200 }}
          columns={[
            {
              title: 'Playlist',
              render: (_, p) => (
                <div className="name-cell">
                  <a onClick={() => nav(`/playlists/${p.id}`)}>{p.name}</a>
                  <div className="sub">
                    <span className="mono muted">{p.id}</span>
                    {p.pending && <Badge status="processing" text={p.isNew ? 'new' : 'unpublished changes'} />}
                    {p.source && (
                      <Tooltip title={`Imported from ${fmtSource(p.source)} · ${fmtAgo(p.source.lastImportAt)}`}>
                        {p.source.kind === 'radio-browser' ? <RadioIcon size={12} className="muted" /> : <Link2 size={12} className="muted" />}
                      </Tooltip>
                    )}
                  </div>
                </div>
              ),
            },
            { title: 'Short link', width: 210, render: (_, p) => <ShortLink playlist={p} enabled={shortLinksEnabled} /> },
            { title: 'Type', dataIndex: 'type', width: 90, render: (t) => <Tag bordered={false} color={t === 'TV' ? 'purple' : t === 'RADIO' ? 'cyan' : 'geekblue'}>{t}</Tag> },
            { title: 'Entries', width: 130, render: (_, p) => <span>{p.entries}<span className="muted small"> ({p.tv} TV · {p.radio} radio{p.disabledEntries ? ` · ${p.disabledEntries} off` : ''})</span></span> },
            { title: 'Version', width: 110, render: (_, p) => <span>v{p.version}{p.nextVersion !== p.version && <span className="accent"> → v{p.nextVersion}</span>}</span> },
            {
              title: 'Enabled',
              width: 90,
              render: (_, p) => <Switch size="small" checked={p.enabled} onChange={() => confirmToggle(p)} />,
            },
            { title: 'Last modification', width: 170, render: (_, p) => (p.lastModified ? <Tooltip title={p.lastModified.message}><a href={p.lastModified.url} target="_blank" rel="noreferrer noopener" className="small">{fmtAgo(p.lastModified.date)} · {shortSha(p.lastModified.sha)}</a></Tooltip> : <span className="muted">—</span>) },
            { title: 'Last publication', width: 150, render: (_, p) => (p.lastPublication ? <span className="small">{fmtAgo(p.lastPublication.at)}</span> : <span className="muted small">not from admin</span>) },
            {
              title: '',
              width: 60,
              render: (_, p) => (
                <Dropdown
                  trigger={['click']}
                  menu={{
                    items: [
                      { key: 'open', icon: <ListMusic size={14} />, label: 'Open / edit contents', onClick: () => nav(`/playlists/${p.id}`) },
                      { key: 'meta', icon: <Pencil size={14} />, label: 'Edit details', onClick: () => setEditing(p) },
                      { key: 'import', icon: <Upload size={14} />, label: 'Import M3U', onClick: () => setImporting({ id: p.id }) },
                      ...(p.source && p.source.kind !== 'radio-browser'
                        ? [{ key: 'refresh-src', icon: <RefreshCw size={14} />, label: 'Update from link', onClick: () => setImporting({ id: p.id, url: p.source!.url }) }]
                        : [{ key: 'import-url', icon: <Link2 size={14} />, label: 'Import from link', onClick: () => setImporting({ id: p.id, url: '' }) }]),
                      ...(p.type === 'TV'
                        ? []
                        : [{ key: 'radio-browser', icon: p.source?.kind === 'radio-browser' ? <RefreshCw size={14} /> : <RadioIcon size={14} />, label: p.source?.kind === 'radio-browser' ? 'Update from Radio Browser' : 'Add from Radio Browser', onClick: () => setImporting({ id: p.id, rb: true }) }]),
                      { key: 'export', icon: <Download size={14} />, label: <a href={`/api/playlists/${p.id}/export`}>Export working copy</a> },
                      ...(p.isNew ? [] : [{ key: 'export-pub', icon: <Download size={14} />, label: <a href={`/api/playlists/${p.id}/export?source=published`}>Export published</a> }]),
                      { key: 'raw', icon: <ExternalLink size={14} />, label: <a href={p.url} target="_blank" rel="noreferrer noopener">Open public URL</a> },
                      { key: 'validate', icon: <CheckCircle2 size={14} />, label: 'Validate', onClick: async () => showValidation(modal, await validatePlaylist(p.id), p.name) },
                      { key: 'toggle', label: p.enabled ? 'Disable' : 'Enable', onClick: () => confirmToggle(p) },
                      { key: 'publish', label: 'Publish changes…', onClick: () => nav('/publishing') },
                      { type: 'divider' as const },
                      { key: 'delete', icon: <Trash2 size={14} />, danger: true, label: 'Delete playlist…', onClick: () => confirmDelete(p) },
                    ],
                  }}
                >
                  <Button type="text" size="small" icon={<MoreHorizontal size={15} />} />
                </Dropdown>
              ),
            },
          ]}
        />
        <Typography.Paragraph type="secondary" className="small" style={{ marginTop: 12 }}>
          Playlist versions and SHA-256 checksums are recalculated automatically at publication, following tools/update_manifest.py.
        </Typography.Paragraph>
      </Card>
      <PlaylistMetaModal playlist={editing} creating={creating} onClose={() => { setEditing(null); setCreating(false); }} onCreated={(id, url) => setImporting({ id, url })} />
      <ImportWizard open={!!importing} playlistId={importing?.id} url={importing?.url} radioBrowser={importing?.rb} onClose={() => { setImporting(null); if (sp.get('import')) setSp({}, { replace: true }); }} />
    </>
  );
}
