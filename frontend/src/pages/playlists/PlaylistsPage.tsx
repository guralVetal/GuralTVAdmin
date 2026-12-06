import { Alert, App, Badge, Button, Card, Dropdown, Form, Input, Modal, Select, Space, Switch, Table, Tag, Tooltip, Typography } from 'antd';
import { CheckCircle2, Download, ExternalLink, ListMusic, MoreHorizontal, Pencil, Plus, Upload } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { PageHeader } from '../../components/PageHeader';
import { PendingBanner } from '../../components/PendingBanner';
import { useAction, usePlaylists } from '../../hooks/queries';
import { api } from '../../services/api';
import type { PlaylistOverview, ValidationResult } from '../../types';
import { fmtAgo, shortSha } from '../../utils/format';
import { ImportWizard } from './ImportWizard';

export function PlaylistMetaModal({ playlist, creating, onClose }: { playlist: PlaylistOverview | null; creating: boolean; onClose: () => void }) {
  const [v, setV] = useState({ id: '', name: '', description: '', type: 'TV', epgUrl: '' });
  useEffect(() => {
    if (playlist) setV({ id: playlist.id, name: playlist.name, description: playlist.description ?? '', type: playlist.type, epgUrl: playlist.epgUrl ?? '' });
    else setV({ id: '', name: '', description: '', type: 'TV', epgUrl: '' });
  }, [playlist, creating]);
  const save = useAction(
    (): Promise<unknown> =>
      creating
        ? api.post('/playlists', { id: v.id, name: v.name, description: v.description || undefined, type: v.type })
        : api.put(`/playlists/${playlist!.id}`, { name: v.name, description: v.description || null, epgUrl: v.epgUrl || null }),
    creating ? 'Playlist created in the working copy' : 'Playlist updated',
  );
  return (
    <Modal open={creating || !!playlist} title={creating ? 'New playlist' : `Edit ${playlist?.name}`} onCancel={onClose} okButtonProps={{ loading: save.isPending, disabled: !v.name || (creating && !v.id) }} onOk={async () => { await save.mutateAsync(undefined); onClose(); }} destroyOnHidden>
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
        {!creating && (
          <Form.Item label="EPG URL (optional, HTTPS)">
            <Input value={v.epgUrl} onChange={(e) => setV({ ...v, epgUrl: e.target.value })} placeholder="https://…/guide.xml" />
          </Form.Item>
        )}
      </Form>
    </Modal>
  );
}

export const validatePlaylist = (id: string) => api.post<ValidationResult>(`/playlists/${id}/validate`).then((r) => r.data);

export function showValidation(modal: ReturnType<typeof App.useApp>['modal'], v: ValidationResult, name: string) {
  modal[v.valid ? (v.warnings.length ? 'warning' : 'success') : 'error']({
    title: v.valid ? `${name}: validation passed` : `${name}: validation failed`,
    width: 640,
    content: (
      <ul className="issue-list">
        {v.errors.map((e, i) => <li key={`e${i}`} className="err">{e.message}</li>)}
        {v.warnings.map((e, i) => <li key={`w${i}`} className="warn">{e.message}</li>)}
        {!v.errors.length && !v.warnings.length && <li>No issues. The catalog CI rules (update_manifest.py) are satisfied.</li>}
      </ul>
    ),
  });
}

export function PlaylistsPage() {
  const { modal } = App.useApp();
  const nav = useNavigate();
  const [sp, setSp] = useSearchParams();
  const { data, isLoading } = usePlaylists();
  const [editing, setEditing] = useState<PlaylistOverview | null>(null);
  const [creating, setCreating] = useState(false);
  const [importing, setImporting] = useState<{ id?: string } | null>(sp.get('import') ? {} : null);
  const toggle = useAction(({ id, enabled }: { id: string; enabled: boolean }) => api.put(`/playlists/${id}`, { enabled }), 'Playlist state updated');

  const confirmToggle = (p: PlaylistOverview) =>
    modal.confirm({
      title: p.enabled ? `Disable "${p.name}"?` : `Enable "${p.name}"?`,
      content: p.enabled ? 'After publishing, the Android app removes this playlist from devices (enabled: false). The entry stays in manifest.json and its id is never reused.' : 'After publishing, apps download the playlist again.',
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
            <Button icon={<Upload size={15} />} onClick={() => setImporting({})}>Import M3U</Button>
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
          scroll={{ x: 1000 }}
          columns={[
            {
              title: 'Playlist',
              render: (_, p) => (
                <div className="name-cell">
                  <a onClick={() => nav(`/playlists/${p.id}`)}>{p.name}</a>
                  <div className="sub">
                    <span className="mono muted">{p.id}</span>
                    {p.pending && <Badge status="processing" text={p.isNew ? 'new' : 'unpublished changes'} />}
                  </div>
                </div>
              ),
            },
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
                      { key: 'export', icon: <Download size={14} />, label: <a href={`/api/playlists/${p.id}/export`}>Export working copy</a> },
                      ...(p.isNew ? [] : [{ key: 'export-pub', icon: <Download size={14} />, label: <a href={`/api/playlists/${p.id}/export?source=published`}>Export published</a> }]),
                      { key: 'raw', icon: <ExternalLink size={14} />, label: <a href={p.url} target="_blank" rel="noreferrer noopener">Open public URL</a> },
                      { key: 'validate', icon: <CheckCircle2 size={14} />, label: 'Validate', onClick: async () => showValidation(modal, await validatePlaylist(p.id), p.name) },
                      { key: 'toggle', label: p.enabled ? 'Disable' : 'Enable', onClick: () => confirmToggle(p) },
                      { key: 'publish', label: 'Publish changes…', onClick: () => nav('/publishing') },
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
      <PlaylistMetaModal playlist={editing} creating={creating} onClose={() => { setEditing(null); setCreating(false); }} />
      <ImportWizard open={!!importing} playlistId={importing?.id} onClose={() => { setImporting(null); if (sp.get('import')) setSp({}, { replace: true }); }} />
    </>
  );
}
