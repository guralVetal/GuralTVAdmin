import { Tag, Tooltip } from 'antd';
import { Bot, Power } from 'lucide-react';
import type { Entry } from '../types';

type StateFields = Pick<Entry, 'disabled' | 'autoDisabled' | 'autoDisabledAt'>;

/** Entries disabled by hand are still checked by the bot. */
export const MANUAL_TIP = 'Disabled by hand. The stream-check bot still updates its link and checks it daily, and enables it when the stream works; delete the entry to remove it for good.';

/** Tooltip for an entry the stream-check bot disabled. */
export function autoDisabledTip(e: StateFields): string {
  return `Disabled by the stream-check bot${e.autoDisabledAt ? ` on ${e.autoDisabledAt}` : ''}: the stream did not work. The bot enables it again when the stream works.`;
}

/**
 * State of an entry: disabled by the stream-check bot (attribute guraltv-auto-off) or by hand.
 * Enabled entries show nothing unless `showEnabled`.
 */
export function EntryStateTag({ entry, showEnabled = false }: { entry: StateFields; showEnabled?: boolean }) {
  if (!entry.disabled) return showEnabled ? <Tag color="green" bordered={false}>enabled</Tag> : null;
  if (entry.autoDisabled) {
    return (
      <Tooltip title={autoDisabledTip(entry)}>
        <Tag color="volcano" bordered={false} className="status-tag">
          <Bot size={12} />
          off by bot{entry.autoDisabledAt ? ` · ${entry.autoDisabledAt}` : ''}
        </Tag>
      </Tooltip>
    );
  }
  return (
    <Tooltip title={MANUAL_TIP}>
      <Tag bordered={false} className="status-tag">
        <Power size={12} />
        disabled
      </Tag>
    </Tooltip>
  );
}

/** Options of the "State" filter (the `disabled` / `state` list parameter). */
export const STATE_OPTIONS = [
  { value: 'false', label: 'Enabled' },
  { value: 'true', label: 'Disabled (all)' },
  { value: 'bot', label: 'Disabled by bot' },
  { value: 'manual', label: 'Disabled by hand' },
];
