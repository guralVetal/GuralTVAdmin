import { Card, Skeleton } from 'antd';
import type { ReactNode } from 'react';

export function StatCard({ label, value, icon, accent = 'purple', hint, loading, onClick }: { label: string; value: ReactNode; icon: ReactNode; accent?: 'purple' | 'cyan' | 'green' | 'red' | 'amber' | 'slate'; hint?: ReactNode; loading?: boolean; onClick?: () => void }) {
  return (
    <Card className={`stat-card accent-${accent}${onClick ? ' clickable' : ''}`} onClick={onClick} size="small">
      <div className="stat-card-body">
        <div>
          <div className="stat-label">{label}</div>
          {loading ? <Skeleton.Input active size="small" /> : <div className="stat-value">{value}</div>}
          {hint && <div className="stat-hint">{hint}</div>}
        </div>
        <div className="stat-icon">{icon}</div>
      </div>
    </Card>
  );
}
