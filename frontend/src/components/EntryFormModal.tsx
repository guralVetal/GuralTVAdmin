import { zodResolver } from '@hookform/resolvers/zod';
import { Alert, AutoComplete, Button, Col, Collapse, Form, Input, Modal, Row, Select, Space, Typography } from 'antd';
import { Plus, Trash2, Wand2 } from 'lucide-react';
import { useEffect, useMemo } from 'react';
import { Controller, useFieldArray, useForm } from 'react-hook-form';
import { entryBase, useCategories, useEntryActions, usePlaylists } from '../hooks/queries';
import { api } from '../services/api';
import type { ContentType, Entry } from '../types';
import { entrySchema, type EntryFormValues } from '../utils/validation';
import { ChannelLogo } from './ChannelLogo';

interface Props {
  kind: ContentType;
  open: boolean;
  entry?: Entry | null;
  defaultPlaylistId?: string;
  onClose: () => void;
}

const LANGUAGES = ['Ukrainian', 'English', 'Polish', 'Crimean Tatar', 'Russian', 'German'];

export function EntryFormModal({ kind, open, entry, defaultPlaylistId, onClose }: Props) {
  const editing = !!entry;
  const { data: playlists } = usePlaylists();
  const { data: cats } = useCategories(kind);
  const actions = useEntryActions(kind);
  const label = kind === 'RADIO' ? 'station' : 'channel';

  const compatible = useMemo(() => (playlists ?? []).filter((p) => p.type === 'MIXED' || p.type === kind), [playlists, kind]);

  const defaults = (e?: Entry | null): EntryFormValues => ({
    playlistId: e?.playlistId ?? defaultPlaylistId ?? compatible.find((p) => p.type === kind)?.id ?? compatible[0]?.id ?? '',
    name: e?.name ?? '',
    url: e?.url ?? '',
    group: e?.group ?? '',
    tvgId: e?.tvgId ?? '',
    tvgName: e?.tvgName ?? '',
    logo: e?.logo ?? '',
    language: e?.language ?? (e ? '' : 'Ukrainian'),
    country: e?.country ?? (e ? '' : 'UA'),
    description: e?.description ?? '',
    userAgent: e?.userAgent ?? '',
    referrer: e?.referrer ?? '',
    extra: Object.entries(e?.extraAttributes ?? {}).map(([key, value]) => ({ key, value })),
  });

  const { control, handleSubmit, reset, watch, setValue, formState } = useForm<EntryFormValues>({
    resolver: zodResolver(entrySchema),
    defaultValues: defaults(entry),
  });
  const extra = useFieldArray({ control, name: 'extra' });

  useEffect(() => {
    if (open) reset(defaults(entry));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, entry?.uid, compatible.length]);

  const tvgId = watch('tvgId');
  const name = watch('name');
  const logo = watch('logo');
  const identityChanged = editing && entry && ((entry.tvgId ?? '') !== (tvgId ?? '') || (!entry.tvgId && !tvgId && entry.name !== name));

  const suggest = async () => {
    const { data } = await api.get<{ tvgId: string }>(`${entryBase(kind)}/suggest-id`, { params: { name, country: watch('country') || 'ua' } });
    setValue('tvgId', data.tvgId, { shouldDirty: true });
  };

  const submit = handleSubmit(async (v) => {
    const payload = {
      name: v.name,
      url: v.url,
      group: v.group,
      tvgId: v.tvgId || null,
      tvgName: v.tvgName || null,
      logo: v.logo || null,
      language: v.language || null,
      country: v.country || null,
      description: v.description || null,
      userAgent: v.userAgent || null,
      referrer: v.referrer || null,
      extraAttributes: Object.fromEntries((v.extra ?? []).filter((x) => x.key).map((x) => [x.key.toLowerCase(), x.value])),
    };
    if (editing) await actions.update.mutateAsync({ uid: entry!.uid, ...payload });
    else await actions.create.mutateAsync({ ...payload, playlistId: v.playlistId });
    onClose();
  });

  const field = (n: keyof EntryFormValues, lbl: string, render: (f: { value: string; onChange: (v: unknown) => void }) => JSX.Element, extraProps: { required?: boolean; help?: string } = {}) => (
    <Controller
      control={control}
      name={n}
      render={({ field: f, fieldState }) => (
        <Form.Item label={lbl} required={extraProps.required} validateStatus={fieldState.error ? 'error' : undefined} help={fieldState.error?.message ?? extraProps.help}>
          {render({ value: (f.value as string) ?? '', onChange: f.onChange })}
        </Form.Item>
      )}
    />
  );

  return (
    <Modal
      open={open}
      title={editing ? `Edit ${label}: ${entry?.name}` : `Add ${label}`}
      onCancel={onClose}
      width={760}
      destroyOnHidden
      footer={
        <Space>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="primary" loading={formState.isSubmitting} onClick={() => void submit()}>
            {editing ? 'Save changes' : `Add ${label}`}
          </Button>
        </Space>
      }
    >
      <Form layout="vertical" requiredMark onFinish={() => void submit()} className="entry-form">
        <Row gutter={12}>
          <Col xs={24} md={editing ? 24 : 12}>
            {!editing &&
              field('playlistId', 'Playlist', (f) => (
                <Select value={f.value} onChange={f.onChange} options={compatible.map((p) => ({ value: p.id, label: `${p.name} (${p.type})` }))} />
              ), { required: true })}
            {editing && <Typography.Text type="secondary">Playlist: {entry?.playlistName} · position {entry!.position + 1}</Typography.Text>}
          </Col>
        </Row>
        <Row gutter={12}>
          <Col xs={24} md={12}>{field('name', kind === 'RADIO' ? 'Station name' : 'Channel name', (f) => <Input value={f.value} onChange={(e) => f.onChange(e.target.value)} autoFocus />, { required: true })}</Col>
          <Col xs={24} md={12}>
            {field('group', kind === 'RADIO' ? 'Category / genre' : 'Category', (f) => (
              <AutoComplete value={f.value} onChange={f.onChange} options={(cats?.items ?? []).map((c) => ({ value: c.name }))} filterOption={(i, o) => String(o?.value).toLowerCase().includes(i.toLowerCase())} placeholder="Select or type a new category" />
            ), { required: true, help: 'Written to group-title' })}
          </Col>
        </Row>
        {field('url', 'Stream URL', (f) => <Input value={f.value} onChange={(e) => f.onChange(e.target.value)} placeholder="https://…/stream.m3u8" />, { required: true })}
        <Row gutter={12}>
          <Col xs={24} md={12}>
            {field('tvgId', kind === 'RADIO' ? 'Station identifier (tvg-id)' : 'TVG ID', (f) => (
              <Space.Compact style={{ width: '100%' }}>
                <Input value={f.value} onChange={(e) => f.onChange(e.target.value)} placeholder="Channel.ua" />
                {!entry?.tvgId && <Button icon={<Wand2 size={14} />} onClick={() => void suggest()} disabled={!name} title="Generate a stable id" />}
              </Space.Compact>
            ), { help: 'Favorites in the app are keyed by it. Keep it stable.' })}
          </Col>
          <Col xs={24} md={12}>{field('tvgName', 'TVG name', (f) => <Input value={f.value} onChange={(e) => f.onChange(e.target.value)} placeholder={name || 'Defaults to the name'} />)}</Col>
        </Row>
        {identityChanged && (
          <Alert type="warning" showIcon style={{ marginBottom: 12 }} message="This changes the identity the Android app uses for favorites and history. Users will lose this channel from their favorites." />
        )}
        <Row gutter={12} align="bottom">
          <Col flex="auto">{field('logo', 'Logo URL', (f) => <Input value={f.value} onChange={(e) => f.onChange(e.target.value)} placeholder="https://…/logo.png" />)}</Col>
          <Col flex="56px" style={{ paddingBottom: 26 }}><ChannelLogo src={logo || null} type={kind} size={40} /></Col>
        </Row>
        <Row gutter={12}>
          <Col xs={24} md={12}>{field('language', 'Language', (f) => <AutoComplete value={f.value} onChange={f.onChange} options={LANGUAGES.map((l) => ({ value: l }))} />)}</Col>
          <Col xs={24} md={12}>{field('country', 'Country', (f) => <Input value={f.value} onChange={(e) => f.onChange(e.target.value)} placeholder="UA" />)}</Col>
        </Row>
        {field('description', 'Description', (f) => <Input.TextArea value={f.value} onChange={(e) => f.onChange(e.target.value)} rows={2} />)}
        <Collapse
          size="small"
          ghost
          items={[
            {
              key: 'adv',
              label: 'Advanced M3U attributes',
              children: (
                <>
                  <Row gutter={12}>
                    <Col xs={24} md={12}>{field('userAgent', 'HTTP User-Agent (#EXTVLCOPT)', (f) => <Input value={f.value} onChange={(e) => f.onChange(e.target.value)} />)}</Col>
                    <Col xs={24} md={12}>{field('referrer', 'HTTP Referrer (#EXTVLCOPT)', (f) => <Input value={f.value} onChange={(e) => f.onChange(e.target.value)} />)}</Col>
                  </Row>
                  <Typography.Text type="secondary">Other attributes are preserved and written as key="value".</Typography.Text>
                  {extra.fields.map((x, i) => (
                    <Row gutter={8} key={x.id} style={{ marginTop: 8 }}>
                      <Col span={9}>
                        <Controller control={control} name={`extra.${i}.key`} render={({ field: f, fieldState }) => <Input {...f} status={fieldState.error ? 'error' : undefined} placeholder="attribute" />} />
                      </Col>
                      <Col span={13}>
                        <Controller control={control} name={`extra.${i}.value`} render={({ field: f, fieldState }) => <Input {...f} status={fieldState.error ? 'error' : undefined} placeholder="value" />} />
                      </Col>
                      <Col span={2}>
                        <Button type="text" danger icon={<Trash2 size={14} />} onClick={() => extra.remove(i)} />
                      </Col>
                    </Row>
                  ))}
                  <Button size="small" icon={<Plus size={14} />} style={{ marginTop: 8 }} onClick={() => extra.append({ key: '', value: '' })}>
                    Add attribute
                  </Button>
                </>
              ),
            },
          ]}
        />
      </Form>
    </Modal>
  );
}
