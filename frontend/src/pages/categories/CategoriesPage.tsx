import { App, Button, Card, Form, Input, Modal, Radio as RadioGroup, Select, Space, Table, Tabs, Tag, Tooltip, Typography } from 'antd';
import { ArrowDown, ArrowUp, Bot, Eye, FolderTree, Pencil, Plus, Power, Trash2, UserPlus } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { PageHeader } from '../../components/PageHeader';
import { PendingBanner } from '../../components/PendingBanner';
import { useAction, useCategories, useEntries } from '../../hooks/queries';
import { api, errorCode, errorDetails } from '../../services/api';
import type { Category, ContentType } from '../../types';

function CategoryModal({ open, initial, kind, onClose }: { open: boolean; initial: Category | null; kind: ContentType; onClose: () => void }) {
  const [name, setName] = useState('');
  const [type, setType] = useState<ContentType>(kind);
  const save = useAction(
    (v: { name: string; type: ContentType }) => (initial ? api.put(`/categories/${initial.id}`, v) : api.post('/categories', v)),
    initial ? 'Category updated (renames are applied to every entry)' : 'Category created',
  );
  return (
    <Modal
      open={open}
      title={initial ? `Edit category "${initial.name}"` : 'New category'}
      onCancel={onClose}
      afterOpenChange={(o) => o && (setName(initial?.name ?? ''), setType(initial?.type ?? kind))}
      onOk={async () => {
        await save.mutateAsync({ name, type });
        onClose();
      }}
      okButtonProps={{ disabled: !name.trim() || /"/.test(name), loading: save.isPending }}
      destroyOnHidden
    >
      <Form layout="vertical">
        <Form.Item label="Name" help="Stored in the group-title attribute of each entry">
          <Input value={name} onChange={(e) => setName(e.target.value)} autoFocus maxLength={100} />
        </Form.Item>
        <Form.Item label="Type" help={initial && initial.count > 0 ? 'Only empty categories can change type' : undefined}>
          <RadioGroup.Group value={type} onChange={(e) => setType(e.target.value)} disabled={!!initial && initial.count > 0}>
            <RadioGroup.Button value="TV">TV</RadioGroup.Button>
            <RadioGroup.Button value="RADIO">Radio</RadioGroup.Button>
          </RadioGroup.Group>
        </Form.Item>
      </Form>
    </Modal>
  );
}

function AssignModal({ category, onClose }: { category: Category | null; onClose: () => void }) {
  const [uids, setUids] = useState<string[]>([]);
  const { data } = useEntries(category?.type ?? 'TV', { pageSize: 1000, page: 1 });
  const assign = useAction((ids: string[]) => api.post(`/categories/${category!.id}/assign`, { uids: ids }), 'Channels moved');
  const options = (data?.items ?? []).filter((e) => e.group !== category?.name).map((e) => ({ value: e.uid, label: `${e.name}${e.group ? ` — ${e.group}` : ''} (${e.playlistName})` }));
  return (
    <Modal
      open={!!category}
      title={`Assign to "${category?.name}"`}
      onCancel={() => { setUids([]); onClose(); }}
      onOk={async () => {
        await assign.mutateAsync(uids);
        setUids([]);
        onClose();
      }}
      okButtonProps={{ disabled: !uids.length, loading: assign.isPending }}
      destroyOnHidden
      width={620}
    >
      <Typography.Paragraph type="secondary">Selected entries are moved from their current category.</Typography.Paragraph>
      <Select mode="multiple" style={{ width: '100%' }} value={uids} onChange={setUids} options={options} optionFilterProp="label" placeholder="Choose channels" maxTagCount="responsive" />
    </Modal>
  );
}

function DeleteModal({ category, all, onClose }: { category: Category | null; all: Category[]; onClose: () => void }) {
  const [mode, setMode] = useState<'reassign' | 'clear'>('reassign');
  const [target, setTarget] = useState<string>();
  const del = useAction(
    () => api.delete(`/categories/${category!.id}`, { params: mode === 'reassign' ? { reassignTo: target } : { force: 'true' } }),
    'Category deleted',
  );
  const others = all.filter((c) => c.id !== category?.id && c.type === category?.type);
  return (
    <Modal
      open={!!category}
      title={`Delete category "${category?.name}"`}
      onCancel={onClose}
      okText="Delete"
      okButtonProps={{ danger: true, disabled: mode === 'reassign' && !target, loading: del.isPending }}
      onOk={async () => {
        await del.mutateAsync(undefined);
        onClose();
      }}
      destroyOnHidden
    >
      <Typography.Paragraph>
        This category contains <b>{category?.count}</b> {category?.type === 'RADIO' ? 'station(s)' : 'channel(s)'}. Choose what happens to them:
      </Typography.Paragraph>
      <RadioGroup.Group value={mode} onChange={(e) => setMode(e.target.value)} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <RadioGroup value="reassign">Move them to another category</RadioGroup>
        {mode === 'reassign' && <Select style={{ marginLeft: 24, width: 300 }} placeholder="Target category" value={target} onChange={setTarget} options={others.map((c) => ({ value: c.id, label: c.name }))} />}
        <RadioGroup value="clear">Leave them without a category (validation will warn)</RadioGroup>
      </RadioGroup.Group>
    </Modal>
  );
}

function CategoryTable({ kind }: { kind: ContentType }) {
  const { modal } = App.useApp();
  const nav = useNavigate();
  const { data, isLoading } = useCategories(kind);
  const [editing, setEditing] = useState<Category | null>(null);
  const [creating, setCreating] = useState(false);
  const [assigning, setAssigning] = useState<Category | null>(null);
  const [deleting, setDeleting] = useState<Category | null>(null);
  const reorder = useAction((ids: string[]) => api.post('/categories/reorder', { type: kind, ids }));
  const del = useAction((id: string) => api.delete(`/categories/${id}`), 'Category deleted');
  const fixUncategorized = useAction(
    () => api.post<{ changed: number; category: string }>('/categories/uncategorized/assign', { type: kind }).then((r) => r.data),
    (r) => `${r.changed} entries moved to "${r.category}"`,
  );
  const items = data?.items ?? [];

  const move = (i: number, d: -1 | 1) => {
    const ids = items.map((c) => c.id);
    [ids[i], ids[i + d]] = [ids[i + d], ids[i]];
    reorder.mutate(ids);
  };

  const remove = (c: Category) => {
    if (c.count > 0) return setDeleting(c);
    modal.confirm({
      title: `Delete empty category "${c.name}"?`,
      okButtonProps: { danger: true },
      okText: 'Delete',
      onOk: () =>
        del.mutateAsync(c.id).catch((e) => {
          if (errorCode(e) === 'CATEGORY_NOT_EMPTY') setDeleting({ ...c, count: errorDetails<{ count: number }>(e)?.count ?? c.count });
        }),
    });
  };

  return (
    <>
      <div className="toolbar">
        <Button type="primary" icon={<Plus size={15} />} onClick={() => setCreating(true)}>New category</Button>
        {data && data.uncategorized[kind] > 0 && (
          <Button type="link" onClick={() => nav(`/${kind === 'RADIO' ? 'radio' : 'channels'}?category=__none__`)}>
            {data.uncategorized[kind]} entries without category
          </Button>
        )}
        {data && data.uncategorized[kind] > 0 && (
          <Button
            loading={fixUncategorized.isPending}
            onClick={() =>
              modal.confirm({
                title: `Move ${data.uncategorized[kind]} entries without category to "Інше"?`,
                content: 'The change goes to the draft; it reaches the app with the next publication.',
                okText: 'Move',
                onOk: () => fixUncategorized.mutateAsync(undefined),
              })
            }
          >
            Move them to "Інше"
          </Button>
        )}
      </div>
      <Table<Category>
        rowKey="id"
        size="small"
        loading={isLoading}
        dataSource={items}
        pagination={false}
        columns={[
          {
            title: 'Order',
            width: 90,
            render: (_, _c, i) => (
              <Space size={0}>
                <Button size="small" type="text" icon={<ArrowUp size={13} />} disabled={i === 0} onClick={() => move(i, -1)} />
                <Button size="small" type="text" icon={<ArrowDown size={13} />} disabled={i === items.length - 1} onClick={() => move(i, 1)} />
              </Space>
            ),
          },
          { title: 'Name', dataIndex: 'name', render: (v) => <Typography.Text strong>{v}</Typography.Text> },
          { title: 'Entries', width: 110, render: (_, c) => <span>{c.count}{c.count !== c.enabledCount && <span className="muted small"> ({c.enabledCount} on)</span>}</span> },
          {
            title: 'Disabled',
            width: 190,
            render: (_, c) => {
              const off = c.count - c.enabledCount;
              if (!off) return <span className="muted">—</span>;
              const manual = off - c.autoDisabledCount;
              const list = (state: string) => nav(`/${kind === 'RADIO' ? 'radio' : 'channels'}?category=${encodeURIComponent(c.name)}&disabled=${state}`);
              return (
                <Space size={4} wrap>
                  {c.autoDisabledCount > 0 && (
                    <Tooltip title="Disabled by the daily stream check of the bot (the stream did not work). It enables them again when they work. Click to list them.">
                      <Tag color="volcano" bordered={false} className="status-tag tag-link" onClick={() => list('bot')}>
                        <Bot size={12} />
                        {c.autoDisabledCount} by bot
                      </Tag>
                    </Tooltip>
                  )}
                  {manual > 0 && (
                    <Tooltip title="Disabled by hand. The bot still checks them daily and enables those whose stream works. Click to list them.">
                      <Tag bordered={false} className="status-tag tag-link" onClick={() => list('manual')}>
                        <Power size={12} />
                        {manual} by hand
                      </Tag>
                    </Tooltip>
                  )}
                </Space>
              );
            },
          },
          { title: 'Playlists', render: (_, c) => c.playlists.map((p) => <Tag key={p} bordered={false}>{p}</Tag>) },
          {
            title: '',
            width: 160,
            render: (_, c) => (
              <Space size={0}>
                <Tooltip title="View entries"><Button type="text" size="small" icon={<Eye size={14} />} onClick={() => nav(`/${kind === 'RADIO' ? 'radio' : 'channels'}?category=${encodeURIComponent(c.name)}`)} /></Tooltip>
                <Tooltip title="Assign channels"><Button type="text" size="small" icon={<UserPlus size={14} />} onClick={() => setAssigning(c)} /></Tooltip>
                <Tooltip title="Rename / change type"><Button type="text" size="small" icon={<Pencil size={14} />} onClick={() => setEditing(c)} /></Tooltip>
                <Tooltip title="Delete"><Button type="text" size="small" danger icon={<Trash2 size={14} />} onClick={() => remove(c)} /></Tooltip>
              </Space>
            ),
          },
        ]}
      />
      <Typography.Paragraph type="secondary" className="small" style={{ marginTop: 12 }}>
        The order is used in the admin. The Android app lists groups alphabetically and channels in playlist order.
      </Typography.Paragraph>
      <CategoryModal open={creating || !!editing} initial={editing} kind={kind} onClose={() => { setCreating(false); setEditing(null); }} />
      <AssignModal category={assigning} onClose={() => setAssigning(null)} />
      <DeleteModal category={deleting} all={items} onClose={() => setDeleting(null)} />
    </>
  );
}

export function CategoriesPage() {
  return (
    <>
      <PageHeader icon={<FolderTree size={20} />} title="Categories" subtitle="Group titles used by TV channels and radio stations" />
      <PendingBanner />
      <Card size="small">
        <Tabs items={[{ key: 'TV', label: 'Television', children: <CategoryTable kind="TV" /> }, { key: 'RADIO', label: 'Radio', children: <CategoryTable kind="RADIO" /> }]} />
      </Card>
    </>
  );
}
