import { Typography } from 'antd';
import type { ReactNode } from 'react';

export function PageHeader({ title, subtitle, extra, icon }: { title: string; subtitle?: ReactNode; extra?: ReactNode; icon?: ReactNode }) {
  return (
    <div className="page-header">
      <div className="page-header-title">
        {icon && <span className="page-header-icon">{icon}</span>}
        <div>
          <Typography.Title level={4} style={{ margin: 0 }}>
            {title}
          </Typography.Title>
          {subtitle && <Typography.Text type="secondary">{subtitle}</Typography.Text>}
        </div>
      </div>
      {extra && <div className="page-header-extra">{extra}</div>}
    </div>
  );
}
