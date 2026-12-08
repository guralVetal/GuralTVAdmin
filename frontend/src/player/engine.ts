/**
 * Attaches a stream to an <audio>/<video> element. HLS goes through hls.js (MSE) or native HLS
 * (Safari), raw MPEG-TS through mpegts.js, everything else is given to the element directly.
 * The libraries are loaded on first use only.
 */
export type MediaKind = 'hls' | 'audio' | 'video' | 'ts' | 'dash' | 'unknown';

export interface EngineEvents {
  onPlaying: () => void;
  onError: (message: string) => void;
  /** The browser refused to start playback with sound until the user presses play. */
  onNeedsGesture: () => void;
}

function mediaErrorText(err: MediaError | null): string {
  switch (err?.code) {
    case MediaError.MEDIA_ERR_NETWORK:
      return 'Network error while loading the stream';
    case MediaError.MEDIA_ERR_DECODE:
      return 'The browser cannot decode this stream';
    case MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED:
      return 'The stream could not be loaded or its format is not supported by the browser';
    default:
      return 'Playback failed';
  }
}

/** Why an HTTP status stops playback (from the stream server, or relayed by the admin proxy). */
const HTTP_HINTS: Record<number, string> = {
  401: 'the stream requires authorization',
  403: 'access denied by the provider: expired token, too many connections for the subscription, or an IP/region block',
  404: 'the stream does not exist (any more) on the server',
  410: 'the stream was removed from the server',
  429: 'too many requests or streams',
  451: 'unavailable in this region',
  502: 'the stream server could not be reached or returned an invalid answer',
  503: 'the stream server is overloaded or down',
  504: 'the stream server did not answer in time',
};

export function httpErrorText(code: number, what: string): string {
  const hint = HTTP_HINTS[code] ?? (code >= 500 ? 'the stream server has a problem' : null);
  return `HTTP ${code} while loading ${what}${hint ? `: ${hint}` : ''}`;
}

export function guessKind(url: string): MediaKind {
  if (/\.m3u8?(\?|$)/i.test(url)) return 'hls';
  if (/\.mpd(\?|$)/i.test(url)) return 'dash';
  if (/\.(mp3|aac|ogg|opus|m4a)(\?|$)/i.test(url)) return 'audio';
  if (/\.(mp4|webm)(\?|$)/i.test(url)) return 'video';
  if (/\.ts(\?|$)/i.test(url)) return 'ts';
  return 'unknown';
}

export async function attachStream(el: HTMLMediaElement, src: string, kind: MediaKind, ev: EngineEvents): Promise<() => void> {
  let disposed = false;
  const cleanups: Array<() => void> = [];
  const on = <K extends keyof HTMLMediaElementEventMap>(type: K, fn: (e: HTMLMediaElementEventMap[K]) => void) => {
    el.addEventListener(type, fn);
    cleanups.push(() => el.removeEventListener(type, fn));
  };
  const tryPlay = () => {
    if (disposed) return;
    el.play().catch((e: DOMException) => {
      if (disposed) return;
      if (e.name === 'NotAllowedError') ev.onNeedsGesture();
      // AbortError: a newer load() interrupted play(); other failures surface as 'error' events.
    });
  };
  on('playing', () => !disposed && ev.onPlaying());

  const dispose = () => {
    disposed = true;
    for (const c of cleanups.reverse()) {
      try {
        c();
      } catch {
        /* ignore */
      }
    }
    el.pause();
    el.removeAttribute('src');
    el.load();
  };

  if (kind === 'hls') {
    const { default: Hls } = await import('hls.js');
    if (disposed) return dispose;
    if (Hls.isSupported()) {
      const hls = new Hls({ enableWorker: true, backBufferLength: 30, manifestLoadingMaxRetry: 1, levelLoadingMaxRetry: 2, fragLoadingMaxRetry: 2 });
      cleanups.push(() => hls.destroy());
      hls.on(Hls.Events.ERROR, (_e, d) => {
        if (!d.fatal || disposed) return;
        const code = d.response?.code;
        if (d.type === Hls.ErrorTypes.MEDIA_ERROR && d.details !== Hls.ErrorDetails.MANIFEST_INCOMPATIBLE_CODECS_ERROR) {
          hls.recoverMediaError(); // one transparent recovery for decoder hiccups
          return;
        }
        ev.onError(
          code
            ? httpErrorText(code, d.details.includes('manifest') || d.details.includes('level') ? 'the playlist' : 'a segment')
            : d.type === Hls.ErrorTypes.NETWORK_ERROR
              ? 'The stream server refused the request from the browser (network or CORS error)'
              : `Playback error (${d.details})`,
        );
      });
      hls.on(Hls.Events.MANIFEST_PARSED, tryPlay);
      hls.loadSource(src);
      hls.attachMedia(el);
      return dispose;
    }
    if (el.canPlayType('application/vnd.apple.mpegurl')) {
      on('error', () => !disposed && ev.onError(mediaErrorText(el.error)));
      el.src = src;
      tryPlay();
      return dispose;
    }
    ev.onError('This browser cannot play HLS streams');
    return dispose;
  }

  if (kind === 'ts') {
    const { default: mpegts } = await import('mpegts.js');
    if (disposed) return dispose;
    if (!mpegts.getFeatureList().mseLivePlayback) {
      ev.onError('This browser cannot play MPEG-TS streams');
      return dispose;
    }
    const player = mpegts.createPlayer({ type: 'mpegts', isLive: true, url: src }, { enableStashBuffer: false, liveBufferLatencyChasing: true });
    cleanups.push(() => {
      player.unload();
      player.detachMediaElement();
      player.destroy();
    });
    player.on(mpegts.Events.ERROR, (type: string, detail: string) => !disposed && ev.onError(`${type === mpegts.ErrorTypes.NETWORK_ERROR ? 'Network or CORS error' : 'Playback error'} (${detail})`));
    player.attachMediaElement(el);
    player.load();
    tryPlay();
    return dispose;
  }

  if (kind === 'dash') {
    ev.onError('MPEG-DASH streams are not supported by the browser player');
    return dispose;
  }

  on('error', () => !disposed && ev.onError(mediaErrorText(el.error)));
  el.src = src;
  tryPlay();
  return dispose;
}
