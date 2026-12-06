import { Button, Tooltip } from 'antd';
import type { ButtonProps } from 'antd';
import { Headphones, MonitorPlay, Square } from 'lucide-react';
import { canPlayInBrowser, usePlayer, type PlayableEntry } from './PlayerProvider';

export const playLabel = (e: Pick<PlayableEntry, 'type'>) => (e.type === 'RADIO' ? 'Listen' : 'Watch with sound');
export const PlayIcon = ({ e, size = 14 }: { e: Pick<PlayableEntry, 'type'>; size?: number }) => (e.type === 'RADIO' ? <Headphones size={size} /> : <MonitorPlay size={size} />);

/** Watch (TV) / listen (radio) button. For a radio station that is playing it becomes "Stop". */
export function PlayButton({ entry, text, ...props }: { entry: PlayableEntry; text?: boolean } & Omit<ButtonProps, 'onClick' | 'icon'>) {
  const { current, play } = usePlayer();
  const active = current?.uid === entry.uid;
  const playable = canPlayInBrowser(entry.url);
  const label = !playable ? `${entry.url.split(':')[0].toUpperCase()} streams cannot be played in a browser` : active && entry.type === 'RADIO' ? 'Stop' : playLabel(entry);
  const btn = (
    <Button
      {...props}
      type={text ? props.type : (props.type ?? 'text')}
      disabled={!playable || props.disabled}
      className={active ? `${props.className ?? ''} play-active` : props.className}
      icon={active && entry.type === 'RADIO' ? <Square size={13} /> : <PlayIcon e={entry} />}
      onClick={(ev) => {
        ev.stopPropagation();
        play(entry);
      }}
      aria-label={label}
    >
      {text ? (active && entry.type === 'RADIO' ? 'Stop' : entry.type === 'RADIO' ? 'Listen' : 'Watch') : null}
    </Button>
  );
  return text ? btn : <Tooltip title={label}>{btn}</Tooltip>;
}
