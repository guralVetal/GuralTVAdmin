import { Radio, Tv } from 'lucide-react';
import { useState } from 'react';
import type { ContentType } from '../types';

/** Logos are loaded without referrer; broken images fall back to an icon. */
export function ChannelLogo({ src, type, size = 32 }: { src: string | null; type: ContentType; size?: number }) {
  const [broken, setBroken] = useState(false);
  if (!src || broken) {
    return <div className="logo-fallback" style={{ width: size, height: size }}>{type === 'RADIO' ? <Radio size={size * 0.5} /> : <Tv size={size * 0.5} />}</div>;
  }
  return <img className="channel-logo" src={src} alt="" width={size} height={size} loading="lazy" referrerPolicy="no-referrer" onError={() => setBroken(true)} />;
}
