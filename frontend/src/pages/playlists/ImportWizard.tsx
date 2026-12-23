import { Alert, Button, Checkbox, Form, Input, InputNumber, Modal, Radio, Result, Segmented, Select, Space, Steps, Table, Tag, Tooltip, Typography, Upload } from 'antd';
import { Activity, FileUp, Link2, Radio as RadioIcon, Square } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { StatusTag } from '../../components/StatusTag';
import { useAction, usePlaylists } from '../../hooks/queries';
import { PlayIcon, playLabel } from '../../player/PlayButton';
import { canPlayInBrowser, usePlayer } from '../../player/PlayerProvider';
import { api, errorMessage } from '../../services/api';
import type { ImportPreview, ImportPreviewEntry, PlaylistOverview, RadioBrowserOptions, StreamStatus } from '../../types';
import { initialSelection, isFresh, isRejected, isUrlUpdate, rememberChoices, type Choices } from '../../utils/importSelection';

const MAX_SIZE = 20 * 1024 * 1024;

type Source = 'file' | 'url' | 'radio-browser';

interface Loaded {
  name: string;
  content: string;
  size?: number;
  /** Set for content downloaded from a link. */
  sourceUrl?: string;
  /** Set for content built from Radio Browser: the options as the server applied them. */
  rb?: RadioBrowserOptions;
  stations?: number;
}

const EN_COUNTRIES = ['US', 'GB', 'CA', 'AU', 'IE', 'NZ', 'ZA', 'IN', 'SG', 'PH', 'JM', 'MT'];
const RB_DEFAULTS: Record<RadioBrowserOptions['preset'], RadioBrowserOptions> = {
  ua: { preset: 'ua', limit: 1000, countries: [] },
  en: { preset: 'en', limit: 200, countries: ['US', 'GB', 'CA', 'AU', 'IE'] },
};

/** Identifies where content came from, to match it with the playlist's remembered source. */
const loadedKey = (f: Loaded | null) => (f?.rb ? `rb:${f.rb.preset}` : (f?.sourceUrl ?? null));
const savedKey = (s: PlaylistOverview['source']) => (!s ? null : s.kind === 'radio-browser' && s.radioBrowser ? `rb:${s.radioBrowser.preset}` : s.url);
type Mode = 'merge' | 'replace-groups' | 'replace';

/** '' stands for entries without a category, both here and in the API. */
const catLabel = (key: string) => key || '(no category)';
/** Same channel, but the current entry came from another source link: not pre-selected; picking it moves it to this source. */
const isOtherSource = (e: ImportPreviewEntry) => e.valid && e.duplicateOf?.match === 'other-source' && e.duplicateInFile === null;
type ImportResult = { added: number; updated: number; skipped: number; removed: number; tagged?: number };

/** Result of a stream check of a channel offered by the import (not stored on the server). */
interface StreamCheck {
  status: StreamStatus;
  httpCode: number | null;
  responseTimeMs: number | null;
  contentType: string | null;
  error: string | null;
}
const FAILED: StreamStatus[] = ['offline', 'timeout', 'error'];
const CHECK_CONCURRENCY = 4;
/** What the server needs to open a stream of the source: URL and the headers the source gives for it. */
const streamOf = (e: ImportPreviewEntry) => ({ url: e.url, userAgent: e.userAgent, referrer: e.referrer, urlSuffix: e.urlSuffix });
const checkTip = (c: StreamCheck) =>
  [c.httpCode ? `HTTP ${c.httpCode}` : null, c.responseTimeMs !== null ? `${c.responseTimeMs} ms` : null, c.contentType, c.error].filter(Boolean).join(' · ') || null;

/** One of the source's own categories. */
interface CategoryRow {
  key: string;
  /** Catalog categories its entries go to. */
  targets: string[];
  total: number;
  fresh: number;
  rejected: number;
  updates: number;
  duplicates: number;
  invalid: number;
  isNew: boolean;
}

export function ImportWizard({
  open,
  playlistId: initialPlaylist,
  url: initialUrl,
  radioBrowser: initialRb,
  onClose,
}: {
  open: boolean;
  playlistId?: string;
  url?: string;
  /** Open with Radio Browser as the source. */
  radioBrowser?: boolean;
  onClose: () => void;
}) {
  const initialSource: Source = initialRb ? 'radio-browser' : initialUrl !== undefined ? 'url' : 'file';
  const { data: playlists } = usePlaylists();
  const [step, setStep] = useState(0);
  const [playlistId, setPlaylistId] = useState<string | undefined>(initialPlaylist);
  const [source, setSource] = useState<Source>(initialSource);
  const [url, setUrl] = useState(initialUrl ?? '');
  const [fetching, setFetching] = useState(false);
  const [file, setFile] = useState<Loaded | null>(null);
  const [rb, setRb] = useState<RadioBrowserOptions>(RB_DEFAULTS.ua);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [selected, setSelected] = useState<number[]>([]);
  /** Ticks made on the review step, so going back to the categories does not reset them. */
  const choices = useRef<Choices>(new Map());
  /** What the current preview was made from: parsing the same content again keeps the choices. */
  const analysed = useRef<{ file: Loaded; playlistId?: string } | null>(null);
  const [groups, setGroups] = useState<string[]>([]);
  const [catSearch, setCatSearch] = useState('');
  const [mode, setMode] = useState<Mode>('merge');
  const [confirmReplace, setConfirmReplace] = useState(false);
  const [group, setGroup] = useState('');
  const [parseError, setParseError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [checks, setChecks] = useState<Record<number, StreamCheck>>({});
  const [bulk, setBulk] = useState<{ done: number; total: number } | null>(null);
  const bulkCancel = useRef(false);
  /** Temporary player uids of source channels, per row. */
  const previewUids = useRef(new Map<number, string>());
  const [opening, setOpening] = useState<number | null>(null);
  const player = usePlayer();

  useEffect(() => {
    if (!open) return;
    setPlaylistId(initialPlaylist);
    setSource(initialSource);
    setUrl(initialUrl ?? '');
  }, [open, initialPlaylist, initialUrl, initialSource]);

  const target = playlists?.find((p) => p.id === playlistId);
  const savedSource = target?.source ?? null;
  const canRadio = !target || target.type !== 'TV';

  // Pre-fill the remembered link of the chosen playlist.
  useEffect(() => {
    const saved = savedSource?.kind === 'radio-browser' ? undefined : savedSource?.url;
    if (open && source === 'url' && !url && saved) setUrl(saved);
  }, [open, savedSource, source, url]);

  // Pre-fill the remembered Radio Browser settings of the chosen playlist.
  const savedRb = savedSource?.kind === 'radio-browser' ? savedSource.radioBrowser : undefined;
  const savedRbJson = JSON.stringify(savedRb ?? null);
  useEffect(() => {
    if (open) setRb(savedRb ?? RB_DEFAULTS.ua);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, playlistId, savedRbJson]);

  const urlValid = /^https?:\/\/\S+$/i.test(url.trim());

  // What was picked the last time this playlist was imported from the same link / Radio Browser preset.
  const remembered = savedSource && loadedKey(file) && savedKey(savedSource) === loadedKey(file) ? savedSource : null;
  const rbRequest: RadioBrowserOptions = rb.preset === 'ua' ? { preset: 'ua', limit: rb.limit } : { preset: 'en', limit: rb.limit, countries: rb.countries };
  const rbLoaded = !!file?.rb && JSON.stringify(file.rb) === JSON.stringify({ ...RB_DEFAULTS[rb.preset], ...rbRequest });

  const categories = useMemo<CategoryRow[]>(() => {
    if (!preview) return [];
    const map = new Map<string, CategoryRow>();
    for (const e of preview.entries) {
      const key = e.sourceGroup;
      const c = map.get(key) ?? { key, targets: [], total: 0, fresh: 0, rejected: 0, updates: 0, duplicates: 0, invalid: 0, isNew: !!remembered?.knownGroups && !remembered.knownGroups.includes(key) };
      c.total++;
      if (!c.targets.includes(e.group ?? '')) c.targets.push(e.group ?? '');
      if (!e.valid) c.invalid++;
      else if (isUrlUpdate(e)) c.updates++;
      else if (e.duplicateOf || e.duplicateInFile !== null) c.duplicates++;
      else if (isRejected(e)) c.rejected++;
      else c.fresh++;
      map.set(key, c);
    }
    return [...map.values()];
  }, [preview, remembered]);

  const missingRemembered = remembered?.groups?.filter((g) => !categories.some((c) => c.key === g)) ?? [];
  const allGroups = categories.length > 0 && groups.length === categories.length;
  const groupSet = useMemo(() => new Set(groups), [groups]);
  /** Only the channels of the chosen source categories are offered on the next step. */
  const shownEntries = useMemo(() => (preview?.entries ?? []).filter((e) => groupSet.has(e.sourceGroup)), [preview, groupSet]);
  const selectedUpdates = useMemo(() => {
    const sel = new Set(selected);
    return (preview?.entries ?? []).filter((e) => sel.has(e.index) && (isUrlUpdate(e) || isOtherSource(e))).length;
  }, [preview, selected]);
  const visibleCategories = categories.filter((c) => catLabel(c.key).toLowerCase().includes(catSearch.trim().toLowerCase()));

  /** Catalog categories a "replace selected categories" import clears: those the chosen source categories map to. */
  const replaceScope = useMemo(
    () => (group.trim() ? [group.trim()] : [...new Set(shownEntries.map((e) => e.group ?? ''))]),
    [group, shownEntries],
  );
  const replaceRemoves = useMemo(() => {
    if (!preview) return 0;
    const scope = new Set(replaceScope.map((g) => g.toLowerCase()));
    return Object.entries(preview.currentCategories ?? {}).reduce((n, [g, c]) => n + (scope.has(g.toLowerCase()) ? c : 0), 0);
  }, [preview, replaceScope]);

  /** The server downloads the link (with SSRF protection); the browser never fetches it directly. */
  const fetchUrl = async (): Promise<Loaded | null> => {
    setFetching(true);
    setParseError(null);
    try {
      const { data } = await api.post<{ content: string; filename: string; finalUrl: string; size: number }>('/playlists/import/fetch', { url: url.trim() });
      const f = { name: data.filename, content: data.content, sourceUrl: url.trim(), size: data.size };
      setFile(f);
      return f;
    } catch (e) {
      setParseError(errorMessage(e));
      return null;
    } finally {
      setFetching(false);
    }
  };

  /** The server queries Radio Browser and returns the stations as M3U. */
  const fetchRb = async (): Promise<Loaded | null> => {
    setFetching(true);
    setParseError(null);
    try {
      const { data } = await api.post<{ content: string; filename: string; size: number; stations: number; options: RadioBrowserOptions }>('/playlists/import/radio-browser', rbRequest);
      const f: Loaded = { name: data.filename, content: data.content, size: data.size, rb: data.options, stations: data.stations };
      setFile(f);
      return f;
    } catch (e) {
      setParseError(errorMessage(e));
      return null;
    } finally {
      setFetching(false);
    }
  };

  const apply = useAction(
    () =>
      api
        .post('/playlists/import', { playlistId, content: file!.content, filename: file!.name, mode, selected, groups, updateUrls: true, confirmReplace: mode === 'merge' ? undefined : confirmReplace, group: group || undefined, sourceUrl: file!.sourceUrl, radioBrowser: file!.rb })
        .then((r) => r.data as ImportResult),
  );

  /** Checks one source stream on the server (with the source's User-Agent / Referer). */
  const checkStream = async (e: ImportPreviewEntry) => {
    setChecks((c) => ({ ...c, [e.index]: { status: 'checking', httpCode: null, responseTimeMs: null, contentType: null, error: null } }));
    let r: StreamCheck;
    try {
      r = (await api.post<StreamCheck>('/monitoring/check-stream', streamOf(e))).data;
    } catch (err) {
      r = { status: 'error', httpCode: null, responseTimeMs: null, contentType: null, error: errorMessage(err) };
    }
    setChecks((c) => ({ ...c, [e.index]: r }));
    return r;
  };

  const checkMany = async (list: ImportPreviewEntry[]) => {
    bulkCancel.current = false;
    setBulk({ done: 0, total: list.length });
    const queue = [...list];
    const worker = async () => {
      for (let e = queue.shift(); e && !bulkCancel.current; e = queue.shift()) {
        await checkStream(e);
        setBulk((b) => (b ? { ...b, done: b.done + 1 } : b));
      }
    };
    await Promise.all(Array.from({ length: Math.min(CHECK_CONCURRENCY, list.length) }, worker));
    setBulk(null);
  };

  /** Watch / listen to a source channel before importing it. */
  const playEntry = async (e: ImportPreviewEntry) => {
    let uid = previewUids.current.get(e.index);
    if (!uid) {
      setOpening(e.index);
      try {
        uid = (await api.post<{ uid: string }>('/play/preview', { ...streamOf(e), name: e.name, type: e.type })).data.uid;
        previewUids.current.set(e.index, uid);
      } catch (err) {
        setChecks((c) => ({ ...c, [e.index]: { status: 'error', httpCode: null, responseTimeMs: null, contentType: null, error: errorMessage(err) } }));
        return;
      } finally {
        setOpening(null);
      }
    }
    player.play({ uid, name: e.name, type: e.type, url: e.url, logo: e.logo, playlistName: preview?.playlist.name, group: e.group });
  };

  /** Stops checks and the playback of source channels: they belong to this import only. */
  const clearStreams = () => {
    bulkCancel.current = true;
    setBulk(null);
    setChecks({});
    previewUids.current.clear();
    if (player.current?.uid.startsWith('preview-')) player.stop();
  };

  const reset = () => {
    clearStreams();
    setStep(0);
    setFile(null);
    setFetching(false);
    setPreview(null);
    setSelected([]);
    choices.current = new Map();
    analysed.current = null;
    setGroups([]);
    setCatSearch('');
    setMode('merge');
    setConfirmReplace(false);
    setGroup('');
    setResult(null);
    setParseError(null);
  };

  const close = () => {
    reset();
    onClose();
  };

  const analyse = async () => {
    // In link mode, (re)download unless the loaded content already belongs to this link.
    const f =
      source === 'url' ? (file?.sourceUrl === url.trim() ? file : await fetchUrl())
      : source === 'radio-browser' ? (rbLoaded ? file : await fetchRb())
      : file;
    if (!f) return;
    setLoading(true);
    setParseError(null);
    try {
      const { data } = await api.post<ImportPreview>('/playlists/import/preview', { playlistId, content: f.content, filename: f.name, sourceUrl: f.sourceUrl, radioBrowser: f.rb });
      clearStreams();
      setPreview(data);
      const unchanged = analysed.current?.file === f && analysed.current.playlistId === playlistId;
      analysed.current = { file: f, playlistId };
      if (unchanged) {
        setStep(1);
        return;
      }
      choices.current = new Map();
      // Pre-select what was picked last time from this link; otherwise every category.
      const keys = [...new Set(data.entries.map((e) => e.sourceGroup))];
      const saved = savedSource && savedKey(savedSource) === loadedKey(f) ? savedSource.groups : undefined;
      setGroups(saved ? keys.filter((k) => saved.includes(k)) : keys);
      setStep(1);
    } catch (e) {
      setParseError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  };

  const toReview = () => {
    setSelected(initialSelection(shownEntries, choices.current));
    setStep(2);
  };

  const backToCategories = () => {
    choices.current = rememberChoices(choices.current, shownEntries, selected);
    setStep(1);
  };

  const confirm = async () => {
    const r = await apply.mutateAsync(undefined);
    setResult(r);
    setStep(4);
  };

  const categoryColumns = [
    {
      title: 'Source category',
      dataIndex: 'key',
      render: (k: string, c: CategoryRow) => (
        <Space size={6}>
          <span className={k ? '' : 'muted'}>{catLabel(k)}</span>
          {c.isNew && <Tooltip title="Not in this source at the last import"><Tag color="processing">new</Tag></Tooltip>}
        </Space>
      ),
    },
    {
      title: 'Goes to',
      dataIndex: 'targets',
      width: 200,
      render: (t: string[]) => <span className="muted small">{t.map(catLabel).join(', ')}</span>,
    },
    { title: 'Entries', dataIndex: 'total', width: 90, align: 'right' as const },
    { title: 'To add', dataIndex: 'fresh', width: 90, align: 'right' as const, render: (v: number) => (v ? <b>{v}</b> : <span className="muted">0</span>) },
    { title: <Tooltip title="Deleted from this playlist or unticked at an earlier import from this source: not selected by default">Rejected</Tooltip>, dataIndex: 'rejected', width: 90, align: 'right' as const, render: (v: number) => (v ? v : <span className="muted">0</span>) },
    { title: 'URL updates', dataIndex: 'updates', width: 110, align: 'right' as const, render: (v: number) => (v ? <b>{v}</b> : <span className="muted">0</span>) },
    { title: 'Duplicates', dataIndex: 'duplicates', width: 100, align: 'right' as const, render: (v: number) => (v ? v : <span className="muted">0</span>) },
    { title: 'Invalid', dataIndex: 'invalid', width: 80, align: 'right' as const, render: (v: number) => (v ? <Typography.Text type="danger">{v}</Typography.Text> : <span className="muted">0</span>) },
  ];

  const columns = [
    { title: '#', dataIndex: 'index', width: 50, render: (i: number) => i + 1 },
    { title: 'Name', dataIndex: 'name', render: (v: string, e: ImportPreviewEntry) => <span className={e.disabled ? 'disabled-name' : ''}>{v}</span> },
    { title: 'Type', dataIndex: 'type', width: 70, render: (t: string) => <Tag bordered={false}>{t}</Tag> },
    {
      title: 'Category',
      dataIndex: 'group',
      width: 160,
      render: (g: string | null, e: ImportPreviewEntry) => (
        <>
          {g ?? <span className="muted">—</span>}
          {e.sourceGroup && e.sourceGroup !== g && <div className="muted small">from: {e.sourceGroup}</div>}
        </>
      ),
    },
    { title: 'URL', dataIndex: 'url', ellipsis: true, render: (u: string) => <span className="mono small">{u}</span> },
    {
      title: 'Checks',
      width: 170,
      render: (_: unknown, e: ImportPreviewEntry) => (
        <Space size={4} wrap>
          {!e.valid && <Tag color="error">invalid</Tag>}
          {e.duplicateOf && isUrlUpdate(e) && (
            <Tooltip title={<>Already in playlist as "{e.duplicateOf.name}" with another stream URL. If selected, its URL is updated, together with the User-Agent / Referer the source gives for it (category, logo and other manual edits stay).<br />Current: {e.duplicateOf.url}<br />New: {e.url}</>}>
              <Tag color="processing">URL changed</Tag>
            </Tooltip>
          )}
          {e.duplicateOf && isOtherSource(e) && (
            <Tooltip title={<>Already in playlist as "{e.duplicateOf.name}", imported from another source link: the daily update takes its URL from there. Not selected by default; if selected, its URL is updated and from then on it is updated from this source.<br />Current: {e.duplicateOf.url}<br />New: {e.url}</>}>
              <Tag color="purple">other source</Tag>
            </Tooltip>
          )}
          {e.duplicateOf && !isUrlUpdate(e) && !isOtherSource(e) && <Tooltip title={`Already in playlist as "${e.duplicateOf.name}" (${e.duplicateOf.reason})`}><Tag color="warning">duplicate</Tag></Tooltip>}
          {e.duplicateInFile !== null && <Tooltip title={`Same name and tag as row ${e.duplicateInFile + 1}`}><Tag color="warning">repeated</Tag></Tooltip>}
          {e.conflict?.match === 'identity' && (
            <Tooltip title={`New by name and tag, but "${e.conflict.name}" already has the same app identity (tvg-id or name). Publishing rejects two channels with one identity: fix the tag or name of one of them.`}>
              <Tag color="error">identity conflict</Tag>
            </Tooltip>
          )}
          {e.identityInFile !== null && (
            <Tooltip title={`New by name and tag, but row ${e.identityInFile + 1} has the same app identity (tvg-id or name). Publishing rejects two channels with one identity: import only one of them, or fix the tag in the source.`}>
              <Tag color="error">identity conflict</Tag>
            </Tooltip>
          )}
          {e.conflict?.match === 'url' && <Tooltip title={`New by name and tag, but "${e.conflict.name}" already uses this stream URL`}><Tag color="warning">same URL</Tag></Tooltip>}
          {e.issues.filter((i) => !i.startsWith('URL')).map((i) => <Tag key={i}>{i}</Tag>)}
          {isRejected(e) && (
            <Tooltip title={`${e.rejected === 'removed' ? 'You deleted this channel from the playlist' : 'You unticked this channel at an earlier import from this source'}. Not selected by default; select it to import it again.`}>
              <Tag>rejected earlier</Tag>
            </Tooltip>
          )}
          {isFresh(e) && !e.rejected && !e.conflict && e.identityInFile === null && !e.issues.length && <Tag color="success">new</Tag>}
        </Space>
      ),
    },
    {
      title: 'Stream',
      width: 160,
      render: (_: unknown, e: ImportPreviewEntry) => {
        const c = checks[e.index];
        const playable = canPlayInBrowser(e.url);
        const active = !!player.current && player.current.uid === previewUids.current.get(e.index);
        const stopRadio = active && e.type === 'RADIO';
        return (
          <Space size={2} onClick={(ev) => ev.stopPropagation()}>
            <Tooltip title={!playable ? `${e.url.split(':')[0].toUpperCase()} streams cannot be played in a browser` : stopRadio ? 'Stop' : playLabel(e)}>
              <Button
                type="text"
                size="small"
                disabled={!playable}
                loading={opening === e.index}
                className={active ? 'play-active' : undefined}
                icon={stopRadio ? <Square size={13} /> : <PlayIcon e={e} />}
                onClick={() => (stopRadio ? player.stop() : void playEntry(e))}
                aria-label={stopRadio ? 'Stop' : playLabel(e)}
              />
            </Tooltip>
            <Tooltip title="Check stream">
              <Button
                type="text"
                size="small"
                icon={<Activity size={14} />}
                disabled={c?.status === 'checking' || !!bulk}
                onClick={() => void checkStream(e)}
                aria-label="Check stream"
              />
            </Tooltip>
            {c && <StatusTag status={c.status} tip={checkTip(c)} />}
          </Space>
        );
      },
    },
  ];

  const selectedSet = new Set(selected);
  const selectedFailed = shownEntries.filter((e) => selectedSet.has(e.index) && checks[e.index] && FAILED.includes(checks[e.index].status));
  const checkedCount = shownEntries.filter((e) => checks[e.index] && checks[e.index].status !== 'checking').length;
  const onlineCount = shownEntries.filter((e) => checks[e.index]?.status === 'online').length;

  return (
    <Modal open={open} onCancel={close} title="Import M3U / M3U8" width={1120} footer={null} destroyOnHidden>
      <Steps size="small" current={step} style={{ marginBottom: 20 }} items={[{ title: 'Select source' }, { title: 'Categories' }, { title: 'Review entries' }, { title: 'Confirm' }, { title: 'Done' }]} />

      {step === 0 && (
        <Form layout="vertical">
          <Form.Item label="Target playlist" required>
            <Select value={playlistId} onChange={setPlaylistId} placeholder="Choose playlist" options={(playlists ?? []).map((p) => ({ value: p.id, label: `${p.name} (${p.type}, ${p.entries} entries)` }))} />
          </Form.Item>
          <Form.Item label="Source">
            <Segmented<Source>
              value={source}
              onChange={(v) => { setSource(v); setFile(null); setParseError(null); }}
              options={[
                { value: 'file', label: <Space size={6}><FileUp size={14} />File</Space> },
                { value: 'url', label: <Space size={6}><Link2 size={14} />Link (URL)</Space> },
                ...(canRadio || source === 'radio-browser' ? [{ value: 'radio-browser' as const, label: <Space size={6}><RadioIcon size={14} />Radio Browser</Space> }] : []),
              ]}
            />
          </Form.Item>
          {source === 'radio-browser' ? (
            <>
              {!canRadio && <Alert type="warning" showIcon style={{ marginBottom: 12 }} message="This is a TV-only playlist. Choose a radio or mixed playlist for Radio Browser stations." />}
              <Form.Item
                label="Stations"
                help="Taken from the Radio Browser directory (radio-browser.info): only stations that passed its last check, the most voted first. You choose categories and stations on the next steps."
              >
                <Radio.Group
                  value={rb.preset}
                  onChange={(e) => { const preset = e.target.value as RadioBrowserOptions['preset']; setRb(savedRb && savedRb.preset === preset ? savedRb : RB_DEFAULTS[preset]); }}
                >
                  <Space direction="vertical">
                    <Radio value="ua">Ukrainian: stations from Ukraine and in the Ukrainian language</Radio>
                    <Radio value="en">English-language: the most voted stations in English</Radio>
                  </Space>
                </Radio.Group>
              </Form.Item>
              <Space wrap align="start" size={16}>
                <Form.Item label="At most" style={{ marginBottom: 12 }}>
                  <InputNumber min={1} max={1000} value={rb.limit} onChange={(v) => setRb({ ...rb, limit: v ?? RB_DEFAULTS[rb.preset].limit })} addonAfter="stations" style={{ width: 170 }} />
                </Form.Item>
                {rb.preset === 'en' && (
                  <Form.Item label="Countries" help="Empty = any country" style={{ marginBottom: 12, minWidth: 360 }}>
                    <Select
                      mode="tags"
                      value={rb.countries}
                      onChange={(v: string[]) => setRb({ ...rb, countries: [...new Set(v.map((c) => c.trim().toUpperCase()).filter((c) => /^[A-Z]{2}$/.test(c)))] })}
                      options={EN_COUNTRIES.map((c) => ({ value: c, label: c }))}
                      placeholder="Any country"
                    />
                  </Form.Item>
                )}
              </Space>
              {rbLoaded && file?.stations !== undefined && <div className="muted small" style={{ marginBottom: 12 }}>Loaded {file.stations} stations</div>}
            </>
          ) : source === 'url' ? (
            <Form.Item
              label="Playlist link"
              required
              help="The admin server downloads the M3U/M3U8 (max 20 MB). Private and local network addresses are blocked. The link is remembered for this playlist so it can be updated later."
            >
              <Input
                value={url}
                onChange={(e) => { setUrl(e.target.value); if (file?.sourceUrl !== e.target.value.trim()) setFile(null); }}
                onPressEnter={() => urlValid && playlistId && void analyse()}
                placeholder="https://example.com/playlist.m3u"
                prefix={<Link2 size={14} className="muted" />}
                allowClear
                autoFocus
              />
              {file?.sourceUrl && file.sourceUrl === url.trim() && <div className="muted small" style={{ marginTop: 6 }}>Downloaded {file.name}{file.size ? ` · ${(file.size / 1024).toFixed(0)} KB` : ''}</div>}
            </Form.Item>
          ) : (
            <Form.Item label="M3U file" required>
              <Upload.Dragger
                accept=".m3u,.m3u8,audio/x-mpegurl,application/vnd.apple.mpegurl,text/plain"
                maxCount={1}
                showUploadList={false}
                beforeUpload={(f) => {
                  if (f.size > MAX_SIZE) {
                    setParseError('File is larger than 20 MB');
                    return Upload.LIST_IGNORE;
                  }
                  void f.text().then((content) => setFile({ name: f.name, content: content.replace(/^\uFEFF/, '') }));
                  return false;
                }}
              >
                <p><FileUp size={28} /></p>
                <p>{file ? <b>{file.name}</b> : 'Click or drop an .m3u / .m3u8 file'}</p>
                <p className="muted small">The file is parsed on the server; nothing is changed until you confirm.</p>
              </Upload.Dragger>
            </Form.Item>
          )}
          {parseError && <Alert type="error" showIcon message={parseError} style={{ marginBottom: 12 }} />}
          <Space style={{ justifyContent: 'flex-end', width: '100%' }}>
            <Button onClick={close}>Cancel</Button>
            <Button
              type="primary"
              disabled={!playlistId || (source === 'url' ? !urlValid : source === 'radio-browser' ? !canRadio : !file)}
              loading={loading || fetching}
              onClick={() => void analyse()}
            >
              {source === 'url' ? (fetching ? 'Downloading…' : 'Download & parse') : source === 'radio-browser' ? (fetching ? 'Loading stations…' : 'Load stations') : 'Parse file'}
            </Button>
          </Space>
        </Form>
      )}

      {step === 1 && preview && (
        <>
          <Space wrap style={{ marginBottom: 12, justifyContent: 'space-between', width: '100%' }}>
            <Space wrap>
              <Tag>{categories.length} categories</Tag>
              <Tag>{preview.summary.total} entries</Tag>
              {remembered?.groups && <Tooltip title="Selection remembered from the last import from this link"><Tag color="processing">remembered selection</Tag></Tooltip>}
            </Space>
            <Space>
              <Input size="small" value={catSearch} onChange={(e) => setCatSearch(e.target.value)} placeholder="Find category" allowClear style={{ width: 200 }} />
              <Button size="small" onClick={() => setGroups([...new Set([...groups, ...visibleCategories.map((c) => c.key)])])}>Select all</Button>
              <Button size="small" onClick={() => setGroups(groups.filter((g) => !visibleCategories.some((c) => c.key === g)))}>Select none</Button>
            </Space>
          </Space>
          {missingRemembered.length > 0 && (
            <Alert type="warning" showIcon style={{ marginBottom: 12 }} message={`No longer in the source: ${missingRemembered.map(catLabel).join(', ')}`} />
          )}
          {categories.some((c) => c.isNew) && (
            <Alert type="info" showIcon style={{ marginBottom: 12 }} message={`New in the source since the last import: ${categories.filter((c) => c.isNew).map((c) => catLabel(c.key)).join(', ')}`} />
          )}
          <Table
            rowKey="key"
            size="small"
            dataSource={visibleCategories}
            columns={categoryColumns}
            scroll={{ y: 380 }}
            pagination={false}
            rowSelection={{
              selectedRowKeys: groups,
              preserveSelectedRowKeys: true,
              onChange: (k) => setGroups(k as string[]),
            }}
          />
          <Space style={{ justifyContent: 'space-between', width: '100%', marginTop: 12 }}>
            <Button onClick={() => setStep(0)}>Back</Button>
            <Space>
              <span className="muted small">
                {groups.length} of {categories.length} categories · {shownEntries.length} entries
              </span>
              <Button type="primary" disabled={!groups.length} onClick={toReview}>Continue</Button>
            </Space>
          </Space>
        </>
      )}

      {step === 2 && preview && (
        <>
          <Space wrap style={{ marginBottom: 12 }}>
            <Tag>{shownEntries.length} entries{allGroups ? '' : ` in ${groups.length} categories`}</Tag>
            <Tag color="success">{shownEntries.filter((e) => e.valid).length} valid</Tag>
            {shownEntries.some(isUrlUpdate) && <Tag color="processing">{shownEntries.filter(isUrlUpdate).length} URL changes</Tag>}
            <Tag color="warning">{shownEntries.filter((e) => (e.duplicateOf || e.duplicateInFile !== null) && !isUrlUpdate(e)).length} duplicates</Tag>
            {shownEntries.some(isRejected) && <Tag>{shownEntries.filter(isRejected).length} rejected earlier</Tag>}
            <Tag color={preview.summary.errors ? 'error' : 'default'}>{preview.summary.errors} parse errors</Tag>
            {!preview.hasHeader && <Tag color="warning">no #EXTM3U header</Tag>}
          </Space>
          <Space wrap style={{ marginBottom: 12, justifyContent: 'space-between', width: '100%' }}>
            <Space wrap>
              {bulk ? (
                <>
                  <Button size="small" loading icon={<Activity size={14} />}>Checking {bulk.done} of {bulk.total}…</Button>
                  <Button size="small" onClick={() => { bulkCancel.current = true; }}>Stop</Button>
                </>
              ) : (
                <Tooltip title="Checks the selected streams from the admin server, with the User-Agent / Referer the source gives, so non-working channels are not imported">
                  <Button
                    size="small"
                    icon={<Activity size={14} />}
                    disabled={!selected.length}
                    onClick={() => void checkMany(shownEntries.filter((e) => selectedSet.has(e.index)))}
                  >
                    Check selected streams ({selected.length})
                  </Button>
                </Tooltip>
              )}
              {selectedFailed.length > 0 && !bulk && (
                <Button size="small" danger onClick={() => setSelected(selected.filter((i) => !selectedFailed.some((e) => e.index === i)))}>
                  Unselect {selectedFailed.length} not working
                </Button>
              )}
            </Space>
            {checkedCount > 0 && (
              <span className="muted small">
                Checked {checkedCount}: {onlineCount} working, {shownEntries.filter((e) => checks[e.index] && FAILED.includes(checks[e.index].status)).length} not working
              </span>
            )}
          </Space>
          {preview.parseErrors.length > 0 && (
            <Alert
              type="warning"
              showIcon
              style={{ marginBottom: 12 }}
              message={`${preview.parseErrors.length} line(s) could not be imported`}
              description={<ul className="issue-list">{preview.parseErrors.slice(0, 8).map((e) => <li key={e.line}>Line {e.line}: {e.message} — <code>{e.text.slice(0, 80)}</code></li>)}</ul>}
            />
          )}
          <Table
            rowKey="index"
            size="small"
            dataSource={shownEntries}
            columns={columns}
            scroll={{ y: 380 }}
            pagination={false}
            rowSelection={{ selectedRowKeys: selected, onChange: (k) => setSelected(k as number[]), getCheckboxProps: (e) => ({ disabled: !e.valid }) }}
          />
          <Space style={{ justifyContent: 'space-between', width: '100%', marginTop: 12 }}>
            <Button onClick={backToCategories}>Back</Button>
            <Space>
              <span className="muted small">{selected.length} selected</span>
              <Button type="primary" disabled={!selected.length} onClick={() => setStep(3)}>Continue</Button>
            </Space>
          </Space>
        </>
      )}

      {step === 3 && preview && (
        <Form layout="vertical">
          <Form.Item label="Import mode">
            <Radio.Group value={mode} onChange={(e) => setMode(e.target.value)}>
              <Space direction="vertical">
                <Radio value="merge">
                  Merge — append {selected.length - selectedUpdates} entries to “{preview.playlist.name}”{selectedUpdates ? ` and update the stream URL of ${selectedUpdates} existing ones` : ''} (duplicates are skipped)
                </Radio>
                <Radio value="replace-groups">
                  Replace selected categories — remove the {replaceRemoves} current entries in {replaceScope.length === 1 ? `“${catLabel(replaceScope[0])}”` : `${replaceScope.length} categories`}, then import; other categories stay as they are
                </Radio>
                <Radio value="replace">Replace everything — remove all {preview.summary.currentEntries} current entries and keep only the imported ones</Radio>
              </Space>
            </Radio.Group>
          </Form.Item>
          {mode !== 'merge' && (
            <Alert
              type="warning"
              showIcon
              style={{ marginBottom: 12 }}
              message={
                mode === 'replace'
                  ? 'Replacing removes the existing channels of this playlist from the working copy'
                  : `Replacing removes ${replaceRemoves} channel(s) of the chosen categories from the working copy, including manual edits to them`
              }
              description={<Checkbox checked={confirmReplace} onChange={(e) => setConfirmReplace(e.target.checked)}>I understand and want to replace the playlist content</Checkbox>}
            />
          )}
          <Form.Item
            label="Assign category (optional)"
            help={mode === 'replace-groups' ? 'Overrides group-title for all imported entries; then this category is the one replaced' : 'Overrides group-title for all imported entries'}
          >
            <Input value={group} onChange={(e) => setGroup(e.target.value)} placeholder="Automatic category" />
          </Form.Item>
          <Typography.Paragraph type="secondary">Changes go to the working copy. Publish them from “Publishing & Versions”.</Typography.Paragraph>
          <Space style={{ justifyContent: 'space-between', width: '100%' }}>
            <Button onClick={() => setStep(2)}>Back</Button>
            <Button type="primary" danger={mode !== 'merge'} disabled={mode !== 'merge' && !confirmReplace} loading={apply.isPending} onClick={() => void confirm()}>
              {mode === 'replace' ? 'Replace playlist content' : mode === 'replace-groups' ? `Replace categories (${selected.length} entries)` : `Import ${selected.length} entries`}
            </Button>
          </Space>
        </Form>
      )}

      {step === 4 && result && (
        <Result
          status="success"
          title="Import applied to the working copy"
          subTitle={`${result.added} added, ${result.updated ? `${result.updated} stream URLs updated, ` : ''}${result.skipped} skipped as duplicates${result.removed ? `, ${result.removed} removed` : ''}${result.tagged ? `, ${result.tagged} existing channels marked as coming from this source` : ''}.`}
          extra={<Button type="primary" onClick={close}>Close</Button>}
        />
      )}
    </Modal>
  );
}
