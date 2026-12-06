import { Modal, Select, Typography } from 'antd';
import { useState } from 'react';
import { useCategories, usePlaylists } from '../hooks/queries';
import type { ContentType, Entry } from '../types';

export function CopyToPlaylistModal({ entry, onCancel, onOk }: { entry: Entry | null; onCancel: () => void; onOk: (playlistId: string) => void }) {
  const { data } = usePlaylists();
  const [value, setValue] = useState<string>();
  const options = (data ?? []).filter((p) => entry && p.id !== entry.playlistId && (p.type === 'MIXED' || p.type === entry.type));
  return (
    <Modal open={!!entry} title={`Add "${entry?.name}" to another playlist`} onCancel={onCancel} onOk={() => value && onOk(value)} okButtonProps={{ disabled: !value }} destroyOnHidden>
      <Typography.Paragraph type="secondary">A copy is added to the end of the selected playlist.</Typography.Paragraph>
      <Select style={{ width: '100%' }} placeholder="Playlist" value={value} onChange={setValue} options={options.map((p) => ({ value: p.id, label: `${p.name} (${p.type})` }))} />
    </Modal>
  );
}

export function CategoryPickModal({ open, kind, count, onCancel, onOk }: { open: boolean; kind: ContentType; count: number; onCancel: () => void; onOk: (categoryId: string) => void }) {
  const { data } = useCategories(kind);
  const [value, setValue] = useState<string>();
  return (
    <Modal open={open} title={`Move ${count} ${kind === 'RADIO' ? 'station(s)' : 'channel(s)'} to category`} onCancel={onCancel} onOk={() => value && onOk(value)} okButtonProps={{ disabled: !value }} destroyOnHidden>
      <Select showSearch optionFilterProp="label" style={{ width: '100%' }} placeholder="Category" value={value} onChange={setValue} options={(data?.items ?? []).map((c) => ({ value: c.id, label: `${c.name} (${c.count})` }))} />
    </Modal>
  );
}
