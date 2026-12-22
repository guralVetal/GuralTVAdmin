import { useQuery } from '@tanstack/react-query';
import { Alert, App, Badge, Button, Card, Checkbox, Col, Collapse, Descriptions, Empty, Input, List, Modal, Result, Row, Space, Table, Tabs, Tag, Tooltip, Typography } from 'antd';
import { CheckCircle2, CloudUpload, Eye, GitBranch, GitCommit, RefreshCw, ShieldCheck, Undo2 } from 'lucide-react';
import { useState } from 'react';
import { DiffView } from '../../components/DiffView';
import { IssueList, warningCount } from '../../components/IssueList';
import { PageHeader } from '../../components/PageHeader';
import { useGithubStatus, useInvalidateCatalog } from '../../hooks/queries';
import { api, errorCode, errorDetails, errorMessage } from '../../services/api';
import type { CommitInfo, PlaylistDiff, Preview, Publication, RebaseReport, ValidationResult } from '../../types';
import { fmtAgo, fmtDate, shortSha } from '../../utils/format';

function ValidationPanel({ v }: { v: ValidationResult }) {
  return (
    <Alert
      type={v.valid ? (v.warnings.length ? 'warning' : 'success') : 'error'}
      showIcon
      message={v.valid ? `Validation passed${v.warnings.length ? ` with ${warningCount(v)} warning(s) in the changed entries` : ''}` : `Validation failed: ${v.errors.length} error(s)`}
      description={
        v.errors.length || v.warnings.length ? (
          <IssueList v={v} maxWarnings={50} />
        ) : (
          'manifest.json, playlist headers, stream URL schemes, checksums and versions satisfy the catalog CI (tools/update_manifest.py) and the Android manifest parser.'
        )
      }
    />
  );
}

const show = (v: unknown) => (v === undefined || v === null || v === '' ? <span className="muted">—</span> : typeof v === 'object' ? JSON.stringify(v) : String(v));

function PlaylistChanges({ p }: { p: PlaylistDiff }) {
  return (
    <Space direction="vertical" style={{ width: '100%' }} size="middle">
      <Descriptions size="small" column={{ xs: 1, md: 3 }} bordered>
        <Descriptions.Item label="Version">{p.versionBefore ?? 'new'} → <b>{p.versionAfter}</b></Descriptions.Item>
        <Descriptions.Item label="SHA-256 before"><span className="mono small">{p.shaBefore ? p.shaBefore.slice(0, 16) + '…' : '—'}</span></Descriptions.Item>
        <Descriptions.Item label="SHA-256 after"><span className="mono small">{p.shaAfter ? p.shaAfter.slice(0, 16) + '…' : '—'}</span></Descriptions.Item>
      </Descriptions>
      {p.metaChanges.length > 0 && (
        <Table size="small" pagination={false} rowKey="field" dataSource={p.metaChanges} columns={[{ title: 'Manifest field', dataIndex: 'field' }, { title: 'Before', render: (_, c) => show(c.before) }, { title: 'After', render: (_, c) => show(c.after) }]} />
      )}
      {p.added.length > 0 && (
        <div>
          <Typography.Text strong className="add-text">Added ({p.added.length})</Typography.Text>
          <List size="small" dataSource={p.added} renderItem={(e) => <List.Item><Space wrap><b>{e.name}</b><Tag bordered={false}>{e.type}</Tag>{e.group && <Tag bordered={false} color="purple">{e.group}</Tag>}{e.disabled && <Tag>disabled</Tag>}<span className="mono small muted">{e.url}</span></Space></List.Item>} />
        </div>
      )}
      {p.removed.length > 0 && (
        <div>
          <Typography.Text strong className="del-text">Removed ({p.removed.length})</Typography.Text>
          <List size="small" dataSource={p.removed} renderItem={(e) => <List.Item><Space wrap><b>{e.name}</b><Tag bordered={false}>{e.type}</Tag><span className="mono small muted">{e.stableKey}</span></Space></List.Item>} />
        </div>
      )}
      {p.modified.length > 0 && (
        <div>
          <Typography.Text strong className="mod-text">Modified ({p.modified.length})</Typography.Text>
          <Table
            size="small"
            pagination={false}
            rowKey={(r) => r.uid + r.field}
            dataSource={p.modified.flatMap((m) => m.changes.map((c) => ({ uid: m.uid, name: m.name, stableKeyChanged: m.stableKeyChanged, ...c })))}
            columns={[
              { title: 'Entry', dataIndex: 'name', render: (n, r) => <Space>{n}{r.stableKeyChanged && <Tooltip title="Favorites keyed by the old identity will be lost"><Tag color="warning">identity</Tag></Tooltip>}</Space> },
              { title: 'Field', dataIndex: 'field', width: 120, render: (f) => <Tag bordered={false}>{f === 'group' ? 'category' : f}</Tag> },
              { title: 'Before', render: (_, r) => <span className="mono small break del-text">{show(r.before)}</span> },
              { title: 'After', render: (_, r) => <span className="mono small break add-text">{show(r.after)}</span> },
            ]}
          />
        </div>
      )}
      {p.reordered && <Alert type="info" showIcon message="Entries were reordered" />}
    </Space>
  );
}

function PreviewPanel({ preview }: { preview: Preview }) {
  const changed = preview.playlists.filter((p) => p.contentChanged || p.metaChanges.length || p.added.length || p.removed.length || p.modified.length || p.reordered);
  const totals = changed.reduce((t, p) => ({ added: t.added + p.added.length, removed: t.removed + p.removed.length, modified: t.modified + p.modified.length, urls: t.urls + p.changedUrls, cats: t.cats + p.changedCategories, logos: t.logos + p.changedLogos }), { added: 0, removed: 0, modified: 0, urls: 0, cats: 0, logos: 0 });
  return (
    <Tabs
      items={[
        {
          key: 'summary',
          label: 'Changes',
          children: (
            <>
              <Space wrap style={{ marginBottom: 12 }}>
                <Tag color="green">+{totals.added} added</Tag>
                <Tag color="red">−{totals.removed} removed</Tag>
                <Tag color="purple">{totals.modified} modified</Tag>
                <Tag>{totals.urls} URL changes</Tag>
                <Tag>{totals.cats} category changes</Tag>
                <Tag>{totals.logos} logo updates</Tag>
                <Tag color="cyan">catalog v{preview.catalogVersionBefore} → v{preview.catalogVersionAfter}</Tag>
                {preview.deletedPlaylists.length > 0 && <Tag color="red">{preview.deletedPlaylists.length} playlist(s) deleted</Tag>}
              </Space>
              {preview.deletedPlaylists.length > 0 && (
                <Alert
                  type="warning"
                  showIcon
                  style={{ marginBottom: 12 }}
                  message="Playlists to delete"
                  description={
                    <ul style={{ margin: 0, paddingLeft: 18 }}>
                      {preview.deletedPlaylists.map((d) => (
                        <li key={d.id}>
                          <b>{d.name}</b> <span className="mono muted small">{d.id} · {d.path}</span> — {d.entries} entries. The file is deleted, the playlist leaves manifest.json and the app removes it from devices; the id stays reserved.
                        </li>
                      ))}
                    </ul>
                  }
                />
              )}
              {changed.length ? (
                <Collapse defaultActiveKey={changed.map((p) => p.id)} items={changed.map((p) => ({ key: p.id, label: <Space>{p.name}<span className="mono muted small">{p.path}</span>{p.isNew && <Tag color="cyan">new</Tag>}{p.contentChanged && <Tag color="purple">v{p.versionBefore ?? 0} → v{p.versionAfter}</Tag>}</Space>, children: <PlaylistChanges p={p} /> }))} />
              ) : preview.deletedPlaylists.length ? null : (
                <Empty description="No changes compared to the published catalog" />
              )}
            </>
          ),
        },
        ...preview.files.map((f) => ({
          key: f.path,
          label: <span className={f.deleted ? 'mono del-text' : 'mono'}>{f.path}{f.deleted ? ' (deleted)' : ''}</span>,
          children: f.deleted ? <Alert type="warning" showIcon message={`${f.path} is deleted from the repository at publication.`} /> : <DiffView before={f.before} after={f.after} />,
        })),
      ]}
    />
  );
}

export function PublishingPage() {
  const { modal, message } = App.useApp();
  const invalidate = useInvalidateCatalog();
  const { data: status, refetch: refetchStatus } = useGithubStatus();
  const [preview, setPreview] = useState<Preview | null>(null);
  const [validation, setValidation] = useState<ValidationResult | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [reviewed, setReviewed] = useState(false);
  const [commitMessage, setCommitMessage] = useState('');
  const [result, setResult] = useState<{ commit: CommitInfo; publication: Publication } | null>(null);
  const [conflict, setConflict] = useState<{ message: string; changedFiles?: string[]; remoteMessage?: string } | null>(null);
  const [report, setReport] = useState<RebaseReport | null>(null);
  const { data: pubs } = useQuery({ queryKey: ['history', 'publications'], queryFn: async () => (await api.get<{ items: Publication[] }>('/github/publications')).data.items });

  const run = async <T,>(key: string, fn: () => Promise<T>): Promise<T | undefined> => {
    setBusy(key);
    try {
      return await fn();
    } catch (e) {
      void message.error(errorMessage(e), 6);
      return undefined;
    } finally {
      setBusy(null);
    }
  };

  const doValidate = () => run('validate', async () => setValidation((await api.post<ValidationResult>('/github/validate')).data));
  const doPreview = () => run('preview', async () => {
    const { data } = await api.post<Preview>('/github/preview');
    setPreview(data);
    setValidation(data.validation);
    return data;
  });

  const doRefresh = () =>
    run('refresh', async () => {
      const { data } = await api.post<{ changed: boolean; report?: RebaseReport }>('/github/refresh');
      setConflict(null);
      invalidate();
      void refetchStatus();
      if (data.report) setReport(data.report);
      else void message.success(data.changed ? 'Loaded the latest catalog from GitHub' : 'Already up to date');
      setPreview(null);
    });

  const openConfirm = async () => {
    const p = await doPreview();
    if (!p) return;
    if (!p.changed) return void message.info('There is nothing to publish');
    if (!p.validation.valid) return void message.error('Fix the validation errors first');
    setReviewed(false);
    setCommitMessage('');
    setConfirmOpen(true);
  };

  const doPublish = async () => {
    setBusy('publish');
    try {
      const { data } = await api.post('/github/publish', { confirm: true, message: commitMessage || undefined });
      setResult(data);
      setConfirmOpen(false);
      setPreview(null);
      setValidation(null);
      invalidate();
    } catch (e) {
      setConfirmOpen(false);
      if (errorCode(e) === 'STALE_BASE') {
        const d = errorDetails<{ changedFiles?: string[]; remoteMessage?: string }>(e);
        setConflict({ message: errorMessage(e), changedFiles: d?.changedFiles, remoteMessage: d?.remoteMessage });
      } else if (errorCode(e) === 'VALIDATION_FAILED') {
        setValidation(errorDetails<ValidationResult>(e) ?? null);
      } else {
        modal.error({ title: 'Publication failed', content: `${errorMessage(e)} Your changes are kept; you can retry.` });
      }
      invalidate();
    } finally {
      setBusy(null);
    }
  };

  const doDiscard = () =>
    modal.confirm({
      title: 'Discard all unpublished changes?',
      content: 'The working copy is reset to the commit it is based on. GitHub is not changed.',
      okText: 'Discard',
      okButtonProps: { danger: true },
      onOk: async () => {
        await api.post('/github/discard', { confirm: true });
        setPreview(null);
        setValidation(null);
        invalidate();
        void message.success('Changes discarded');
      },
    });

  const pending = status?.pending;

  return (
    <>
      <PageHeader
        icon={<GitBranch size={20} />}
        title="Publishing & Versions"
        subtitle={status?.repoUrl ? <a href={status.repoUrl} target="_blank" rel="noreferrer noopener">{status.repoUrl.replace('https://github.com/', '')}</a> : undefined}
        extra={
          <Space wrap>
            <Button icon={<RefreshCw size={15} />} loading={busy === 'refresh'} onClick={() => void doRefresh()}>Refresh from GitHub</Button>
            <Button icon={<ShieldCheck size={15} />} loading={busy === 'validate'} onClick={() => void doValidate()}>Validate Changes</Button>
            <Button icon={<Eye size={15} />} loading={busy === 'preview'} onClick={() => void doPreview()}>Preview Changes</Button>
            <Button type="primary" icon={<CloudUpload size={15} />} disabled={!pending?.changed || !status?.configured} loading={busy === 'publish'} onClick={() => void openConfirm()}>Publish to GitHub</Button>
            <Button danger icon={<Undo2 size={15} />} disabled={!pending?.changed} onClick={doDiscard}>Discard Changes</Button>
          </Space>
        }
      />

      {status && !status.configured && <Alert className="page-alert" type="warning" showIcon message="GITHUB_TOKEN is not configured on the server" description="The catalog can be read and edited, but publishing is disabled until a token with Contents: read & write permission is set in the backend environment." />}
      {status?.behind && !conflict && (
        <Alert className="page-alert" type="warning" showIcon message="The branch has new commits that are not in the working copy" description={`Remote head ${shortSha(status.remote?.sha)}: ${status.remote?.message ?? ''}`} action={<Button onClick={() => void doRefresh()}>Refresh & reconcile</Button>} />
      )}
      {conflict && (
        <Alert
          className="page-alert"
          type="error"
          showIcon
          message="Publication blocked: someone else changed the catalog repository"
          description={
            <>
              <div>{conflict.message}. Nothing was overwritten and your changes are kept.</div>
              {conflict.remoteMessage && <div>Latest remote commit: “{conflict.remoteMessage}”</div>}
              {conflict.changedFiles?.length ? <div>Changed remotely: {conflict.changedFiles.map((f) => <Tag key={f} className="mono">{f}</Tag>)}</div> : null}
              <div style={{ marginTop: 8 }}>Refresh to load the remote changes; your edits are re-applied on top, then review the preview and publish again.</div>
            </>
          }
          action={<Button type="primary" loading={busy === 'refresh'} onClick={() => void doRefresh()}>Refresh & reconcile</Button>}
        />
      )}
      {result && (
        <Card style={{ marginBottom: 16 }}>
          <Result
            status="success"
            title={`Catalog v${result.publication.catalogVersion} published`}
            subTitle={
              <>
                Commit <a href={result.commit.url} target="_blank" rel="noreferrer noopener" className="mono">{shortSha(result.commit.sha)}</a> on {status?.branch}.{' '}
                {result.publication.playlists.map((p) => `${p.id}: v${p.versionBefore} → v${p.versionAfter}`).join(', ') || 'Manifest metadata only.'} Apps pick it up on next launch, background check or “Update Playlists”.
              </>
            }
            extra={<Button onClick={() => setResult(null)}>Close</Button>}
          />
        </Card>
      )}

      <Row gutter={[16, 16]}>
        <Col xs={24} lg={10}>
          <Card title="Repository state" size="small">
            {!status?.loaded ? (
              <Alert type="error" message={status?.loadError ?? 'Catalog not loaded'} />
            ) : (
              <Descriptions size="small" column={1} styles={{ label: { width: 150 } }}>
                <Descriptions.Item label="Branch"><Tag icon={<GitBranch size={11} />} bordered={false}>{status.branch}</Tag></Descriptions.Item>
                <Descriptions.Item label="Catalog version">v{status.catalogVersion}{status.nextCatalogVersion !== status.catalogVersion && <span className="accent"> → v{status.nextCatalogVersion}</span>} <span className="muted small">(schema {status.schemaVersion})</span></Descriptions.Item>
                <Descriptions.Item label="Updated at">{fmtDate(status.updatedAt)}</Descriptions.Item>
                <Descriptions.Item label="Last commit">
                  {status.remote ? <a href={status.remote.url} target="_blank" rel="noreferrer noopener"><GitCommit size={12} /> {shortSha(status.remote.sha)}</a> : status.remoteError} {status.remote && <span className="muted small">{status.remote.message.split('\n')[0]} · {fmtAgo(status.remote.date)}</span>}
                </Descriptions.Item>
                <Descriptions.Item label="Working copy base"><span className="mono">{shortSha(status.baseSha)}</span> {status.behind ? <Badge status="warning" text="behind" /> : <Badge status="success" text="current" />}</Descriptions.Item>
                <Descriptions.Item label="Pending changes">{pending?.changed ? <><Badge status="processing" text={`${pending.count} change(s)`} /> <span className="muted small">{pending.files.join(', ')}</span></> : <Badge status="default" text="none" />}</Descriptions.Item>
                <Descriptions.Item label="GitHub token">{status.configured ? <Badge status="success" text="configured on server" /> : <Badge status="error" text="missing" />}</Descriptions.Item>
              </Descriptions>
            )}
          </Card>
        </Col>
        <Col xs={24} lg={14}>
          <Card title="Playlist versions" size="small">
            <Table
              size="small"
              rowKey="id"
              pagination={false}
              dataSource={status?.playlists}
              columns={[
                { title: 'Id', dataIndex: 'id', render: (v) => <span className="mono">{v}</span> },
                { title: 'Name', dataIndex: 'name' },
                { title: 'Version', dataIndex: 'version', width: 80, render: (v) => `v${v}` },
                { title: 'SHA-256', dataIndex: 'sha256', render: (v: string) => <Tooltip title={v}><span className="mono small">{v.slice(0, 12)}…</span></Tooltip> },
                { title: 'Enabled', dataIndex: 'enabled', width: 80, render: (v) => (v ? <CheckCircle2 size={15} className="ok-icon" /> : <span className="muted">off</span>) },
              ]}
            />
          </Card>
        </Col>
      </Row>

      {validation && <div style={{ marginTop: 16 }}><ValidationPanel v={validation} /></div>}
      {preview && (
        <Card title="Preview: published catalog → proposed catalog" size="small" style={{ marginTop: 16 }} extra={<Button size="small" onClick={() => setPreview(null)}>Close preview</Button>}>
          <PreviewPanel preview={preview} />
        </Card>
      )}

      <Card title="Publication log" size="small" style={{ marginTop: 16 }}>
        <Table<Publication>
          size="small"
          rowKey="id"
          dataSource={pubs}
          pagination={{ pageSize: 10, hideOnSinglePage: true }}
          columns={[
            { title: 'Date', dataIndex: 'at', width: 150, render: fmtDate },
            { title: 'Admin', dataIndex: 'user', width: 100 },
            { title: 'Status', dataIndex: 'status', width: 100, render: (s) => <Tag color={s === 'success' ? 'success' : s === 'conflict' ? 'warning' : 'error'}>{s}</Tag> },
            { title: 'Message', render: (_, p) => <span>{p.message}{p.error && <div className="small del-text">{p.error}</div>}</span> },
            { title: 'Versions', render: (_, p) => p.playlists.map((x) => <Tag key={x.id} bordered={false}>{x.id} v{x.versionAfter}</Tag>) },
            { title: 'Commit', width: 90, render: (_, p) => (p.commitUrl ? <a href={p.commitUrl} target="_blank" rel="noreferrer noopener" className="mono">{shortSha(p.commitSha)}</a> : '—') },
          ]}
        />
      </Card>

      <Modal
        open={confirmOpen}
        title="Publish to GitHub"
        width={720}
        onCancel={() => setConfirmOpen(false)}
        okText="Publish"
        okButtonProps={{ disabled: !reviewed, loading: busy === 'publish' }}
        onOk={() => void doPublish()}
      >
        {preview && (
          <Space direction="vertical" style={{ width: '100%' }}>
            <Typography.Paragraph>
              One commit will be created on <b>{status?.branch}</b> of <span className="mono">{status?.repoUrl?.replace('https://github.com/', '')}</span>, changing:
            </Typography.Paragraph>
            <ul>
              {preview.files.map((f) => <li key={f.path} className="mono">{f.path}{f.deleted && <Tag color="red" style={{ marginLeft: 8 }}>delete</Tag>}</li>)}
            </ul>
            <Typography.Paragraph>
              Catalog version v{preview.catalogVersionBefore} → <b>v{preview.catalogVersionAfter}</b>.{' '}
              {preview.playlists.filter((p) => p.contentChanged).map((p) => `${p.id} v${p.versionBefore ?? 0} → v${p.versionAfter}`).join(', ')}
            </Typography.Paragraph>
            {preview.validation.warnings.length > 0 && <Alert type="warning" showIcon message={`${warningCount(preview.validation)} validation warning(s) in the changed entries`} description="Review them in the preview before publishing." />}
            <Input.TextArea rows={3} placeholder="Commit message (optional, generated if empty)" value={commitMessage} onChange={(e) => setCommitMessage(e.target.value)} maxLength={2000} />
            <Checkbox checked={reviewed} onChange={(e) => setReviewed(e.target.checked)}>I reviewed the changes; publish them to all GuralTV users</Checkbox>
          </Space>
        )}
      </Modal>

      <Modal open={!!report} title="Working copy updated from GitHub" onCancel={() => setReport(null)} footer={<Button type="primary" onClick={() => { setReport(null); void doPreview(); }}>Review preview</Button>}>
        {report && (
          <Space direction="vertical" style={{ width: '100%' }}>
            <span>Base moved {shortSha(report.previousBase)} → {shortSha(report.newBase)}. Your unpublished edits were re-applied.</span>
            {report.remoteChangedFiles.length > 0 && <div>Remote changes: {report.remoteChangedFiles.map((f) => <Tag key={f} className="mono">{f}</Tag>)}</div>}
            {report.merged.length > 0 && <div>Merged entry by entry: {report.merged.join(', ')}</div>}
            {report.tookRemote.length > 0 && <div>Taken from GitHub: {report.tookRemote.join(', ')}</div>}
            {report.conflicts.length ? (
              <Alert type="warning" showIcon message={`${report.conflicts.length} conflict(s) resolved automatically`} description={<ul className="issue-list">{report.conflicts.map((c) => <li key={c.uid}>{c.playlistId}: “{c.name}” — {c.resolution}</li>)}</ul>} />
            ) : (
              <Alert type="success" showIcon message="No conflicting edits" />
            )}
          </Space>
        )}
      </Modal>
    </>
  );
}
