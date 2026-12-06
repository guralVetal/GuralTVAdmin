import { Alert, Badge, Button, Card, Col, Empty, List, Progress, Row, Skeleton, Space, Table, Tag, Tooltip, Typography } from 'antd';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  CloudUpload,
  FolderTree,
  GitCommit,
  LayoutDashboard,
  ListMusic,
  Plus,
  Radio,
  RefreshCw,
  Tv,
  Upload,
  XCircle,
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { PageHeader } from '../../components/PageHeader';
import { StatCard } from '../../components/StatCard';
import { useAction, useDashboard } from '../../hooks/queries';
import { api, errorMessage } from '../../services/api';
import { actionLabel, fmtAgo, fmtDate, shortSha } from '../../utils/format';

const SEGMENTS = [
  { key: 'online', label: 'Online', color: '#22c55e' },
  { key: 'offline', label: 'Offline', color: '#ef4444' },
  { key: 'timeout', label: 'Timeout', color: '#f59e0b' },
  { key: 'error', label: 'Error', color: '#fb923c' },
  { key: 'unknown', label: 'Not checked', color: '#64748b' },
] as const;

export function DashboardPage() {
  const nav = useNavigate();
  const { data, isLoading, error } = useDashboard();
  const checkAll = useAction(() => api.post('/monitoring/check-all'), 'Stream check started in the background');
  const refresh = useAction(() => api.post('/github/refresh'), 'Synchronised with GitHub');
  const s = data?.streams;
  const checked = s ? s.total - s.unknown - s.checking : 0;

  if (error) return <Alert type="error" showIcon message="Dashboard unavailable" description={errorMessage(error)} />;

  return (
    <>
      <PageHeader
        icon={<LayoutDashboard size={20} />}
        title="Dashboard"
        subtitle="Overview of the GuralTV catalog published from GitHub"
        extra={
          <Space wrap>
            <Button icon={<RefreshCw size={15} />} loading={refresh.isPending} onClick={() => refresh.mutate(undefined)}>Sync from GitHub</Button>
            <Button type="primary" icon={<CloudUpload size={15} />} onClick={() => nav('/publishing')}>Publishing</Button>
          </Space>
        }
      />

      {data?.sync.behind && <Alert className="page-alert" type="warning" showIcon message="GitHub has newer commits than the working copy" description={data.sync.remoteMessage} action={<Button size="small" onClick={() => refresh.mutate(undefined)}>Refresh</Button>} />}

      <Row gutter={[16, 16]}>
        <Col xs={12} md={8} xl={6}><StatCard loading={isLoading} label="TV channels" value={data?.counts.tv} hint={data && `${data.counts.tvEnabled} enabled`} icon={<Tv size={22} />} accent="purple" onClick={() => nav('/channels')} /></Col>
        <Col xs={12} md={8} xl={6}><StatCard loading={isLoading} label="Radio stations" value={data?.counts.radio} hint={data && `${data.counts.radioEnabled} enabled`} icon={<Radio size={22} />} accent="cyan" onClick={() => nav('/radio')} /></Col>
        <Col xs={12} md={8} xl={6}><StatCard loading={isLoading} label="Playlists" value={data?.counts.playlists} hint={data && `${data.counts.playlistsEnabled} enabled in manifest`} icon={<ListMusic size={22} />} accent="slate" onClick={() => nav('/playlists')} /></Col>
        <Col xs={12} md={8} xl={6}><StatCard loading={isLoading} label="Categories" value={data?.counts.categories} hint={data && `${data.counts.categoriesTv} TV · ${data.counts.categoriesRadio} radio`} icon={<FolderTree size={22} />} accent="purple" onClick={() => nav('/categories')} /></Col>
        <Col xs={12} md={8} xl={6}><StatCard loading={isLoading} label="Working streams" value={s?.online} hint={s && `of ${s.total} unique enabled URLs`} icon={<CheckCircle2 size={22} />} accent="green" onClick={() => nav('/monitoring?status=online')} /></Col>
        <Col xs={12} md={8} xl={6}><StatCard loading={isLoading} label="Offline streams" value={s?.offline} hint="HTTP errors, refused, DNS" icon={<XCircle size={22} />} accent="red" onClick={() => nav('/monitoring?status=offline')} /></Col>
        <Col xs={12} md={8} xl={6}><StatCard loading={isLoading} label="Need attention" value={s?.attention} hint="timeouts and errors" icon={<AlertTriangle size={22} />} accent="amber" onClick={() => nav('/monitoring?status=timeout')} /></Col>
        <Col xs={12} md={8} xl={6}>
          <StatCard
            loading={isLoading}
            label="Last publication"
            value={data?.lastPublication ? fmtAgo(data.lastPublication.at) : 'never'}
            hint={data?.lastPublication ? `v${data.lastPublication.catalogVersion} · ${shortSha(data.lastPublication.commitSha)}` : `Catalog v${data?.catalog.version ?? '—'}`}
            icon={<GitCommit size={22} />}
            accent="cyan"
            onClick={() => nav('/publishing')}
          />
        </Col>
      </Row>

      <Row gutter={[16, 16]} style={{ marginTop: 16 }}>
        <Col xs={24} xl={16}>
          <Card title="Stream availability" size="small" extra={<Button size="small" icon={<Activity size={14} />} loading={checkAll.isPending} disabled={data?.job?.status === 'running'} onClick={() => checkAll.mutate(undefined)}>Check all</Button>}>
            {!s ? (
              <Skeleton active />
            ) : (
              <>
                <div className="segbar">
                  {SEGMENTS.map((seg) => {
                    const v = s[seg.key];
                    if (!v) return null;
                    return (
                      <Tooltip key={seg.key} title={`${seg.label}: ${v}`}>
                        <div style={{ width: `${(v / Math.max(1, s.total)) * 100}%`, background: seg.color }} />
                      </Tooltip>
                    );
                  })}
                </div>
                <div className="seg-legend">
                  {SEGMENTS.map((seg) => (
                    <span key={seg.key} onClick={() => nav(`/monitoring?status=${seg.key}`)}>
                      <i style={{ background: seg.color }} /> {seg.label} <b>{s[seg.key]}</b>
                    </span>
                  ))}
                </div>
                {data?.job?.status === 'running' ? (
                  <Progress percent={Math.round((data.job.done / Math.max(1, data.job.total)) * 100)} status="active" format={() => `${data.job!.done}/${data.job!.total}`} />
                ) : (
                  <Typography.Text type="secondary" className="small">
                    {checked ? `${checked} of ${s.total} streams have a check result.` : 'No checks yet — run a check to see availability.'} Checks are technical diagnostics, not playback guarantees.
                  </Typography.Text>
                )}
              </>
            )}
          </Card>

          <Card title="Playlist synchronization" size="small" style={{ marginTop: 16 }} extra={<Button size="small" type="link" onClick={() => nav('/playlists')}>Manage</Button>}>
            <Table
              size="small"
              rowKey="id"
              pagination={false}
              loading={isLoading}
              dataSource={data?.playlists}
              columns={[
                { title: 'Playlist', render: (_, p) => <a onClick={() => nav(`/playlists/${p.id}`)}>{p.name}</a> },
                { title: 'Type', dataIndex: 'type', width: 90, render: (t) => <Tag bordered={false}>{t}</Tag> },
                { title: 'Entries', dataIndex: 'entries', width: 80 },
                { title: 'Version', dataIndex: 'version', width: 80, render: (v) => `v${v}` },
                { title: 'Status', width: 120, render: (_, p) => (p.enabled ? <Badge status="success" text="Enabled" /> : <Badge status="default" text="Disabled" />) },
              ]}
            />
            {data && (
              <div className="sync-line small">
                <span>Working copy based on <code>{shortSha(data.catalog.baseSha)}</code> ({fmtDate(data.catalog.baseDate)})</span>
                {data.sync.pending.changed ? <Badge status="processing" text={`${data.sync.pending.count} unpublished change(s)`} /> : <Badge status="success" text="No pending changes" />}
              </div>
            )}
          </Card>
        </Col>

        <Col xs={24} xl={8}>
          <Card title="Quick actions" size="small">
            <div className="quick-actions">
              <Button icon={<Plus size={15} />} onClick={() => nav('/channels')}>Add TV channel</Button>
              <Button icon={<Plus size={15} />} onClick={() => nav('/radio')}>Add radio station</Button>
              <Button icon={<Upload size={15} />} onClick={() => nav('/playlists?import=1')}>Import M3U</Button>
              <Button icon={<Activity size={15} />} onClick={() => nav('/monitoring')}>Monitoring</Button>
              <Button type="primary" icon={<CloudUpload size={15} />} onClick={() => nav('/publishing')} className="span-2">Preview & publish</Button>
            </div>
          </Card>

          <Card title="Latest publication" size="small" style={{ marginTop: 16 }}>
            {data?.lastPublication ? (
              <Space direction="vertical" size={4}>
                <Typography.Text strong>{data.lastPublication.message}</Typography.Text>
                <span className="small muted">{fmtDate(data.lastPublication.at)} by {data.lastPublication.user}</span>
                <a href={data.lastPublication.commitUrl} target="_blank" rel="noreferrer noopener" className="mono small">{shortSha(data.lastPublication.commitSha)} ↗</a>
              </Space>
            ) : (
              <Typography.Text type="secondary">No publication from this admin yet. GitHub currently serves catalog v{data?.catalog.version} ({fmtDate(data?.catalog.updatedAt)}).</Typography.Text>
            )}
          </Card>

          <Card title="Recent changes" size="small" style={{ marginTop: 16 }} extra={<Button size="small" type="link" onClick={() => nav('/history')}>All</Button>}>
            {data?.recentChanges.length ? (
              <List
                size="small"
                dataSource={data.recentChanges}
                renderItem={(r) => (
                  <List.Item>
                    <List.Item.Meta
                      title={<span className="small">{actionLabel(r.action)}{r.targetName ? `: ${r.targetName}` : ''}</span>}
                      description={<span className="tiny muted">{fmtAgo(r.at)} · {r.user} · {r.status}</span>}
                    />
                  </List.Item>
                )}
              />
            ) : (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No changes yet" />
            )}
          </Card>

          <Card title="Recently added" size="small" style={{ marginTop: 16 }}>
            {data?.recentlyAdded.length ? (
              <List
                size="small"
                dataSource={data.recentlyAdded}
                renderItem={(r) => (
                  <List.Item onClick={() => r.targetId && nav(`/${r.action.startsWith('radio') ? 'radio' : 'channels'}?open=${r.targetId}`)} style={{ cursor: 'pointer' }}>
                    <Space>
                      {r.action.startsWith('radio') ? <Radio size={14} /> : <Tv size={14} />}
                      <span className="small">{r.targetName}</span>
                      <span className="tiny muted">{fmtAgo(r.at)}</span>
                    </Space>
                  </List.Item>
                )}
              />
            ) : (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Nothing added yet" />
            )}
          </Card>
        </Col>
      </Row>
    </>
  );
}
