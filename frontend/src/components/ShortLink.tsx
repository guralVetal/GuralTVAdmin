import { Button, Popover, QRCode, Space, Tooltip, Typography } from 'antd';
import { Link2, QrCode } from 'lucide-react';
import { useAction } from '../hooks/queries';
import { api } from '../services/api';
import type { PlaylistOverview } from '../types';

type ShortLinkResult = { created: { id: string; shortUrl: string }[]; failed: { id: string; error: string }[] };

export const createShortLinks = (ids?: string[]) => api.post<ShortLinkResult>('/playlists/short-links', { ids }).then((r) => r.data);

export const shortLinkMessage = (r: ShortLinkResult) =>
  r.failed.length
    ? `Created ${r.created.length}, failed ${r.failed.length}: ${r.failed[0].error}`
    : `Created ${r.created.length} short link${r.created.length === 1 ? '' : 's'}; publish to add them to manifest.json`;

/** Short link with copy button and a QR code to scan with a phone IPTV app. */
export function ShortLink({ playlist, enabled }: { playlist: Pick<PlaylistOverview, 'id' | 'name' | 'shortUrl' | 'isNew'>; enabled: boolean }) {
  const create = useAction(() => createShortLinks([playlist.id]), shortLinkMessage);
  const url = playlist.shortUrl;
  if (!url) {
    return enabled ? (
      <Button size="small" type="link" icon={<Link2 size={13} />} loading={create.isPending} onClick={() => create.mutate(undefined)} style={{ paddingInline: 0 }}>
        Create
      </Button>
    ) : (
      <span className="muted">—</span>
    );
  }
  return (
    <Space size={4}>
      <Tooltip title={playlist.isNew ? 'Opens the playlist once it is published' : 'Redirects to the public URL; always serves the latest version'}>
        <Typography.Text className="mono small" copyable={{ text: url }}>{url.replace(/^https?:\/\//, '')}</Typography.Text>
      </Tooltip>
      <Popover
        trigger="click"
        title={playlist.name}
        content={
          <div style={{ textAlign: 'center' }}>
            <QRCode value={url} size={200} bordered={false} />
            <Typography.Text className="mono small" copyable={{ text: url }}>{url}</Typography.Text>
          </div>
        }
      >
        <Button type="text" size="small" aria-label="QR code" icon={<QrCode size={14} />} />
      </Popover>
    </Space>
  );
}
