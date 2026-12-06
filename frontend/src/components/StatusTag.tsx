import { Tag, Tooltip } from 'antd';
import { AlertTriangle, CheckCircle2, CircleHelp, Clock, Loader2, XCircle } from 'lucide-react';
import type { StreamStatus } from '../types';

const META: Record<StreamStatus, { color: string; label: string; Icon: typeof CheckCircle2 }> = {
  online: { color: 'success', label: 'Online', Icon: CheckCircle2 },
  offline: { color: 'error', label: 'Offline', Icon: XCircle },
  timeout: { color: 'warning', label: 'Timeout', Icon: Clock },
  error: { color: 'warning', label: 'Error', Icon: AlertTriangle },
  unknown: { color: 'default', label: 'Unknown', Icon: CircleHelp },
  checking: { color: 'processing', label: 'Checking', Icon: Loader2 },
};

export function StatusTag({ status, tip }: { status: StreamStatus; tip?: string | null }) {
  const m = META[status] ?? META.unknown;
  const tag = (
    <Tag color={m.color} className="status-tag" bordered={false}>
      <m.Icon size={12} className={status === 'checking' ? 'spin' : undefined} />
      {m.label}
    </Tag>
  );
  return tip ? <Tooltip title={tip}>{tag}</Tooltip> : tag;
}

export const STATUS_OPTIONS = (Object.keys(META) as StreamStatus[]).map((s) => ({ value: s, label: META[s].label }));
