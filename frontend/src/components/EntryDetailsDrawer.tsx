import { Button, Descriptions, Drawer, Space, Spin, Tag, Typography } from 'antd';
import { ExternalLink, Pencil, Activity } from 'lucide-react';
import { PlayButton } from '../player/PlayButton';
import { useEntry, useEntryActions } from '../hooks/queries';
import type { ContentType, Entry } from '../types';
import { fmtAgo, fmtCheckedBy, fmtDate } from '../utils/format';
import { ChannelLogo } from './ChannelLogo';
import { EntryStateTag } from './EntryStateTag';
import { StatusTag } from './StatusTag';

export function EntryDetailsDrawer({ kind, uid, onClose, onEdit }: { kind: ContentType; uid: string | null; onClose: () => void; onEdit: (e: Entry) => void }) {
  const { data, isLoading } = useEntry(kind, uid);
  const actions = useEntryActions(kind);
  const m = data?.monitoringDetails;
  return (
    <Drawer open={!!uid} onClose={onClose} width={620} title={data ? <Space><ChannelLogo src={data.logo} type={kind} size={28} />{data.name}</Space> : 'Details'}
      extra={data && (
        <Space>
          <PlayButton entry={data} text type="default" />
          <Button icon={<Activity size={14} />} loading={actions.check.isPending} onClick={() => actions.check.mutate(data.uid)}>Test</Button>
          <Button type="primary" icon={<Pencil size={14} />} onClick={() => onEdit(data)}>Edit</Button>
        </Space>
      )}
    >
      {isLoading || !data ? (
        <Spin />
      ) : (
        <Space direction="vertical" size="large" style={{ width: '100%' }}>
          <Descriptions column={1} size="small" bordered styles={{ label: { width: 170 } }}>
            <Descriptions.Item label="State">
              <Space wrap>
                <EntryStateTag entry={data} showEnabled />
                {data.change !== 'unchanged' && <Tag color={data.change === 'added' ? 'cyan' : 'purple'}>{data.change === 'added' ? 'New (unpublished)' : 'Modified (unpublished)'}</Tag>}
                <Tag>{data.type}</Tag>
              </Space>
            </Descriptions.Item>
            <Descriptions.Item label="Playlist">{data.playlistName} · #{data.position + 1}</Descriptions.Item>
            <Descriptions.Item label="Category">{data.group ?? <Typography.Text type="secondary">none</Typography.Text>}</Descriptions.Item>
            <Descriptions.Item label="Stream URL">
              <Typography.Text copyable className="mono break">{data.url}</Typography.Text>{' '}
              <a href={data.url} target="_blank" rel="noreferrer noopener"><ExternalLink size={13} /></a>
            </Descriptions.Item>
            <Descriptions.Item label="TVG ID">{data.tvgId ?? '—'}</Descriptions.Item>
            <Descriptions.Item label="TVG name">{data.tvgName ?? '—'}</Descriptions.Item>
            <Descriptions.Item label="App identity">
              <Typography.Text code copyable>{data.stableKey}</Typography.Text>
            </Descriptions.Item>
            <Descriptions.Item label="Logo">{data.logo ? <Typography.Text copyable className="mono break">{data.logo}</Typography.Text> : '—'}</Descriptions.Item>
            <Descriptions.Item label="Language / country">{[data.language, data.country].filter(Boolean).join(' · ') || '—'}</Descriptions.Item>
            {data.description && <Descriptions.Item label="Description">{data.description}</Descriptions.Item>}
            {data.userAgent && <Descriptions.Item label="User-Agent">{data.userAgent}</Descriptions.Item>}
            {data.referrer && <Descriptions.Item label="Referrer">{data.referrer}</Descriptions.Item>}
          </Descriptions>

          <div>
            <Typography.Title level={5}>Stream check</Typography.Title>
            <Descriptions column={2} size="small" bordered>
              <Descriptions.Item label="Status"><StatusTag status={data.monitoring.status} /></Descriptions.Item>
              <Descriptions.Item label="HTTP">{m?.httpCode ?? '—'}</Descriptions.Item>
              <Descriptions.Item label="Response">{m?.responseTimeMs != null ? `${m.responseTimeMs} ms` : '—'}</Descriptions.Item>
              <Descriptions.Item label="Method">{m?.method ?? '—'}</Descriptions.Item>
              <Descriptions.Item label="Last checked">{fmtDate(m?.checkedAt)} {m?.checkedAt && <span className="muted small">{fmtCheckedBy(m.checkedBy)}</span>}</Descriptions.Item>
              <Descriptions.Item label="Last online">{fmtAgo(m?.lastOnlineAt)}</Descriptions.Item>
              {m?.contentType && <Descriptions.Item label="Content type" span={2}>{m.contentType}</Descriptions.Item>}
              {m?.error && <Descriptions.Item label="Error" span={2}>{m.error}</Descriptions.Item>}
            </Descriptions>
            <Typography.Paragraph type="secondary" style={{ marginTop: 8, fontSize: 12 }}>
              A technical availability check, not a guarantee that every Android device can decode the stream.
            </Typography.Paragraph>
          </div>

          <div>
            <Typography.Title level={5}>Raw M3U attributes</Typography.Title>
            <pre className="code-block">{Object.entries(data.attributes).map(([k, v]) => `${k}="${v}"`).join('\n') || '(none)'}{data.directives.length ? '\n' + data.directives.join('\n') : ''}</pre>
          </div>
        </Space>
      )}
    </Drawer>
  );
}
