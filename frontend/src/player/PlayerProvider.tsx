import { Alert, Button, Modal, Slider, Space, Spin, Tag, Tooltip, Typography, theme } from 'antd';
import { ExternalLink, Pause, Play, RotateCcw, Server, Volume2, VolumeX, X, Zap } from 'lucide-react';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ChannelLogo } from '../components/ChannelLogo';
import { api } from '../services/api';
import type { Entry } from '../types';
import { attachStream, guessKind, type MediaKind } from './engine';

export type PlayableEntry = Pick<Entry, 'uid' | 'name' | 'type' | 'url' | 'logo'> & Partial<Pick<Entry, 'playlistName' | 'group'>>;

interface PlayInfo {
  scheme: string | null;
  kind: MediaKind;
  playable: boolean;
  customHeaders: boolean;
  proxyEnabled: boolean;
  contentType: string | null;
  error: string | null;
}

type Phase = 'probing' | 'connecting' | 'playing' | 'paused' | 'gesture' | 'error';
type Mode = 'direct' | 'proxy';

interface PlayerApi {
  current: PlayableEntry | null;
  play: (e: PlayableEntry) => void;
  stop: () => void;
}

const Ctx = createContext<PlayerApi>({ current: null, play: () => {}, stop: () => {} });
export const usePlayer = () => useContext(Ctx);

export const BROWSER_SCHEMES = ['http', 'https'];
export const canPlayInBrowser = (url: string) => BROWSER_SCHEMES.includes((/^([a-z][a-z0-9+.-]*):/i.exec(url)?.[1] ?? '').toLowerCase());

const STARTUP_TIMEOUT_MS = 20_000;
const VOLUME_KEY = 'gtv-player-volume';

function useStreamSession(entry: PlayableEntry | null, el: HTMLMediaElement | null) {
  const [phase, setPhase] = useState<Phase | null>(null);
  const [mode, setMode] = useState<Mode>('direct');
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<PlayInfo | null>(null);
  const gen = useRef(0);
  const dispose = useRef<(() => void) | null>(null);

  const teardown = () => {
    dispose.current?.();
    dispose.current = null;
  };

  const start = useCallback(
    async (m: Mode, kind: MediaKind, why: string | null, probe: PlayInfo | null, allowFallback: boolean) => {
      if (!entry || !el) return;
      const my = ++gen.current;
      teardown();
      setMode(m);
      setNote(why);
      setError(null);
      setPhase('connecting');
      const src = m === 'direct' ? entry.url : `/api/play/${encodeURIComponent(entry.uid)}/stream`;
      let timer = 0;
      const fail = (msg: string) => {
        if (my !== gen.current) return;
        window.clearTimeout(timer);
        if (m === 'direct' && allowFallback && (probe?.proxyEnabled ?? true)) {
          void start('proxy', kind, `Direct playback failed (${msg}); playing through the admin server.`, probe, false);
          return;
        }
        teardown();
        setPhase('error');
        setError(m === 'proxy' && probe?.error && probe.error !== msg ? `${msg}. Server check: ${probe.error}` : msg);
      };
      timer = window.setTimeout(() => fail(`No video or audio received within ${STARTUP_TIMEOUT_MS / 1000} s`), STARTUP_TIMEOUT_MS);
      const d = await attachStream(el, src, kind, {
        onPlaying: () => {
          if (my !== gen.current) return;
          window.clearTimeout(timer);
          setPhase('playing');
        },
        onError: fail,
        onNeedsGesture: () => {
          if (my !== gen.current) return;
          window.clearTimeout(timer);
          setPhase('gesture');
        },
      });
      if (my !== gen.current) d();
      else dispose.current = () => {
        window.clearTimeout(timer);
        d();
      };
    },
    [entry, el],
  );

  const begin = useCallback(async () => {
    if (!entry || !el) return;
    const my = ++gen.current;
    teardown();
    setPhase('probing');
    setError(null);
    setNote(null);
    setInfo(null);
    if (!canPlayInBrowser(entry.url)) {
      setPhase('error');
      setError(`${entry.url.split(':')[0].toUpperCase()} streams cannot be played in a browser. Use the Android app or VLC.`);
      return;
    }
    const probe = await api
      .get<PlayInfo>(`/play/${encodeURIComponent(entry.uid)}/info`)
      .then((r) => r.data)
      .catch(() => null);
    if (my !== gen.current) return;
    setInfo(probe);
    const kind = probe && probe.kind !== 'unknown' ? probe.kind : guessKind(entry.url);
    if (kind === 'dash') {
      setPhase('error');
      setError('MPEG-DASH streams are not supported by the browser player.');
      return;
    }
    const reasons: string[] = [];
    if (window.location.protocol === 'https:' && entry.url.startsWith('http://')) reasons.push('the stream uses plain HTTP and this page is HTTPS');
    if (probe?.customHeaders) reasons.push('the stream needs its own User-Agent / Referer');
    const proxyOk = probe?.proxyEnabled ?? true;
    if (reasons.length && proxyOk) await start('proxy', kind, `Playing through the admin server: ${reasons.join(', ')}.`, probe, false);
    else await start('direct', kind, reasons.length ? `Direct playback may fail: ${reasons.join(', ')} (server playback is disabled).` : null, probe, true);
  }, [entry, el, start]);

  useEffect(() => {
    if (entry && el) void begin();
    return () => {
      gen.current++;
      teardown();
    };
  }, [entry, el, begin]);

  // Pause/resume from the element's own controls.
  useEffect(() => {
    if (!el) return;
    const onPause = () => setPhase((p) => (p === 'playing' ? 'paused' : p));
    const onPlay = () => setPhase((p) => (p === 'paused' || p === 'gesture' ? 'connecting' : p));
    const onPlaying = () => setPhase((p) => (p === 'error' ? p : 'playing'));
    el.addEventListener('pause', onPause);
    el.addEventListener('play', onPlay);
    el.addEventListener('playing', onPlaying);
    return () => {
      el.removeEventListener('pause', onPause);
      el.removeEventListener('play', onPlay);
      el.removeEventListener('playing', onPlaying);
    };
  }, [el]);

  const kind = info && info.kind !== 'unknown' ? info.kind : entry ? guessKind(entry.url) : 'unknown';
  return {
    phase,
    mode,
    note,
    error,
    info,
    retry: () => void begin(),
    switchMode: (m: Mode) => void start(m, kind, m === 'proxy' ? 'Playing through the admin server (selected manually).' : null, info, false),
  };
}

type Session = ReturnType<typeof useStreamSession>;

function StatusLine({ s, compact }: { s: Session; compact?: boolean }) {
  const label = s.phase === 'probing' ? 'Checking stream…' : s.phase === 'connecting' ? 'Connecting…' : s.phase === 'playing' ? 'Live' : s.phase === 'paused' ? 'Paused' : s.phase === 'gesture' ? 'Press play to start' : s.phase === 'error' ? 'Cannot play' : '';
  return (
    <Space size={6} wrap>
      {(s.phase === 'probing' || s.phase === 'connecting') && <Spin size="small" />}
      {s.phase === 'playing' && <span className="live-dot" />}
      <span className={s.phase === 'error' ? 'err-text small' : 'small'}>{label}</span>
      {s.phase && s.phase !== 'probing' && s.phase !== 'error' && (
        <Tooltip title={s.note ?? (s.mode === 'direct' ? 'The browser loads the stream directly from its server.' : 'The admin server relays the stream.')}>
          <Tag bordered={false} color={s.mode === 'direct' ? 'green' : 'purple'} icon={s.mode === 'direct' ? <Zap size={11} style={{ marginRight: 4 }} /> : <Server size={11} style={{ marginRight: 4 }} />}>
            {s.mode === 'direct' ? 'Direct' : 'Via server'}
          </Tag>
        </Tooltip>
      )}
      {!compact && s.info?.contentType && s.phase !== 'error' && <span className="muted tiny mono">{s.info.contentType}</span>}
    </Space>
  );
}

function ModeSwitch({ s }: { s: Session }) {
  if (!s.phase || s.phase === 'probing') return null;
  return s.mode === 'direct' ? (
    s.info?.proxyEnabled !== false ? <Button size="small" icon={<Server size={13} />} onClick={() => s.switchMode('proxy')}>Play via server</Button> : null
  ) : (
    <Button size="small" icon={<Zap size={13} />} onClick={() => s.switchMode('direct')}>Play directly</Button>
  );
}

function TvPlayer({ entry, onClose }: { entry: PlayableEntry; onClose: () => void }) {
  const [el, setEl] = useState<HTMLVideoElement | null>(null);
  const [size, setSize] = useState<string | null>(null);
  const [audioOnly, setAudioOnly] = useState(false);
  const s = useStreamSession(entry, el);
  // Some streams carry video the browser cannot decode (e.g. MPEG-2 in raw TS): only sound plays.
  useEffect(() => {
    setAudioOnly(false);
    if (!el || s.phase !== 'playing') return;
    const t = window.setTimeout(() => setAudioOnly(el.videoWidth === 0 && !el.paused), 5000);
    return () => window.clearTimeout(t);
  }, [el, s.phase, s.mode]);
  useEffect(() => {
    if (!el) return;
    const v = Number(localStorage.getItem(VOLUME_KEY) ?? '0.8');
    el.volume = Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0.8;
    const onMeta = () => setSize(el.videoWidth ? `${el.videoWidth}×${el.videoHeight}` : null);
    const onVol = () => localStorage.setItem(VOLUME_KEY, String(el.volume));
    el.addEventListener('loadedmetadata', onMeta);
    el.addEventListener('resize', onMeta);
    el.addEventListener('volumechange', onVol);
    return () => {
      el.removeEventListener('loadedmetadata', onMeta);
      el.removeEventListener('resize', onMeta);
      el.removeEventListener('volumechange', onVol);
    };
  }, [el]);

  return (
    <Modal
      open
      onCancel={onClose}
      footer={null}
      width={960}
      destroyOnHidden
      title={
        <Space size={10}>
          <ChannelLogo src={entry.logo} type="TV" size={28} />
          <div>
            <div>{entry.name}</div>
            <div className="muted tiny">{[entry.playlistName, entry.group].filter(Boolean).join(' · ')}</div>
          </div>
        </Space>
      }
    >
      <div className="player-stage">
        <video ref={setEl} controls playsInline className="player-video" />
        {(s.phase === 'probing' || s.phase === 'connecting') && (
          <div className="player-overlay"><Spin size="large" /></div>
        )}
        {audioOnly && s.phase === 'playing' && (
          <div className="player-overlay">
            <Alert
              type="warning"
              showIcon
              message="Sound only"
              description="The browser receives this stream but cannot decode its video (often MPEG-2 in a raw TS stream). The Android app may still show the picture."
              style={{ maxWidth: 560 }}
            />
          </div>
        )}
        {s.phase === 'error' && (
          <div className="player-overlay">
            <Alert
              type="error"
              showIcon
              message="This stream cannot be played here"
              description={s.error}
              action={
                <Space direction="vertical">
                  <Button size="small" icon={<RotateCcw size={13} />} onClick={s.retry}>Retry</Button>
                  <ModeSwitch s={s} />
                </Space>
              }
              style={{ maxWidth: 620 }}
            />
          </div>
        )}
      </div>
      <div className="player-footer">
        <StatusLine s={s} />
        <Space size={8} wrap>
          {size && <span className="muted tiny">{size}</span>}
          {s.phase !== 'error' && <ModeSwitch s={s} />}
          <a href={entry.url} target="_blank" rel="noreferrer noopener" className="small"><ExternalLink size={12} /> Stream URL</a>
        </Space>
      </div>
      {s.note && s.phase !== 'error' && <Typography.Paragraph type="secondary" className="tiny" style={{ margin: '6px 0 0' }}>{s.note}</Typography.Paragraph>}
      <Typography.Paragraph type="secondary" className="tiny" style={{ margin: '6px 0 0' }}>
        Playback here is a preview from your browser (or from the admin server). It does not guarantee playback on every Android device.
      </Typography.Paragraph>
    </Modal>
  );
}

function RadioBar({ entry, onClose, left }: { entry: PlayableEntry; onClose: () => void; left: number }) {
  const { token } = theme.useToken();
  const [el, setEl] = useState<HTMLAudioElement | null>(null);
  const [volume, setVolume] = useState(() => {
    const v = Number(localStorage.getItem(VOLUME_KEY) ?? '0.8');
    return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0.8;
  });
  const [muted, setMuted] = useState(false);
  const s = useStreamSession(entry, el);

  useEffect(() => {
    if (!el) return;
    el.volume = volume;
    el.muted = muted;
    localStorage.setItem(VOLUME_KEY, String(volume));
  }, [el, volume, muted]);

  const playing = s.phase === 'playing' || s.phase === 'connecting';
  const toggle = () => {
    if (!el) return;
    if (s.phase === 'error') return s.retry();
    if (playing) el.pause();
    else void el.play().catch(() => s.retry());
  };

  return (
    <div className="radio-bar" style={{ left, background: token.colorBgElevated, borderTop: `1px solid ${token.colorBorderSecondary}` }}>
      <audio ref={setEl} preload="none" />
      <Button shape="circle" type="primary" size="large" icon={playing ? <Pause size={18} /> : <Play size={18} />} onClick={toggle} aria-label={playing ? 'Pause' : 'Play'} />
      <ChannelLogo src={entry.logo} type="RADIO" size={36} />
      <div className="radio-bar-title">
        <div className="strong ellipsis">{entry.name}</div>
        <div className="ellipsis">{s.phase === 'error' ? <Tooltip title={s.error}><span className="err-text small">{s.error}</span></Tooltip> : <StatusLine s={s} compact />}</div>
      </div>
      <Space size={6} className="radio-bar-actions">
        {s.phase === 'error' && <Button size="small" icon={<RotateCcw size={13} />} onClick={s.retry}>Retry</Button>}
        <ModeSwitch s={s} />
        <Button type="text" size="small" icon={muted || volume === 0 ? <VolumeX size={16} /> : <Volume2 size={16} />} onClick={() => setMuted((m) => !m)} aria-label="Mute" />
        <Slider className="radio-bar-volume" min={0} max={1} step={0.01} value={muted ? 0 : volume} onChange={(v) => { setMuted(false); setVolume(v); }} tooltip={{ formatter: (v) => `${Math.round((v ?? 0) * 100)}%` }} />
        <Tooltip title="Stop">
          <Button type="text" size="small" icon={<X size={16} />} onClick={onClose} aria-label="Stop" />
        </Tooltip>
      </Space>
    </div>
  );
}

export function PlayerProvider({ children, sidebarWidth }: { children: ReactNode; sidebarWidth: number }) {
  const [current, setCurrent] = useState<PlayableEntry | null>(null);
  const stop = useCallback(() => setCurrent(null), []);
  const play = useCallback((e: PlayableEntry) => setCurrent((c) => (c?.uid === e.uid && c.type === 'RADIO' ? null : { ...e })), []);
  const value = useMemo(() => ({ current, play, stop }), [current, play, stop]);
  return (
    <Ctx.Provider value={value}>
      {children}
      {current?.type === 'RADIO' && <div style={{ height: 76 }} />}
      {current?.type === 'TV' && <TvPlayer key={current.uid} entry={current} onClose={stop} />}
      {current?.type === 'RADIO' && <RadioBar key={current.uid} entry={current} onClose={stop} left={sidebarWidth} />}
    </Ctx.Provider>
  );
}
