import { zodResolver } from '@hookform/resolvers/zod';
import { useQuery } from '@tanstack/react-query';
import { Alert, Button, Card, Col, Descriptions, Form, InputNumber, Row, Switch, Tag, Typography } from 'antd';
import { Settings } from 'lucide-react';
import { useEffect } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { z } from 'zod';
import { useThemeMode } from '../../app/theme';
import { PageHeader } from '../../components/PageHeader';
import { useAction } from '../../hooks/queries';
import { api } from '../../services/api';
import type { MonitoringSettings } from '../../types';

interface SettingsResponse {
  monitoring: MonitoringSettings;
  github: { owner: string; repo: string; branch: string; rawPrefix: string; tokenConfigured: boolean; repoUrl: string };
  admin: { username: string };
  monitorPrivateNetworks: boolean;
}

const schema = z.object({
  enabled: z.boolean(),
  intervalMinutes: z.number().int().min(5).max(10080),
  concurrency: z.number().int().min(1).max(20),
  timeoutMs: z.number().int().min(2000).max(60000),
  retries: z.number().int().min(0).max(3),
  perHostDelayMs: z.number().int().min(0).max(10000),
});

export function SettingsPage() {
  const { mode, toggle } = useThemeMode();
  const { data } = useQuery({ queryKey: ['settings'], queryFn: async () => (await api.get<SettingsResponse>('/settings')).data });
  const save = useAction((v: MonitoringSettings) => api.put('/settings/monitoring', v), 'Monitoring settings saved');
  const { control, handleSubmit, reset, formState } = useForm<MonitoringSettings>({ resolver: zodResolver(schema) });
  useEffect(() => {
    if (data) reset(data.monitoring);
  }, [data, reset]);

  const num = (name: keyof MonitoringSettings, label: string, help: string, props: { min: number; max: number; step?: number; addonAfter?: string }) => (
    <Controller
      control={control}
      name={name}
      render={({ field, fieldState }) => (
        <Form.Item label={label} help={fieldState.error?.message ?? help} validateStatus={fieldState.error ? 'error' : undefined}>
          <InputNumber {...props} value={field.value as number} onChange={(v) => field.onChange(v ?? props.min)} style={{ width: '100%' }} />
        </Form.Item>
      )}
    />
  );

  return (
    <>
      <PageHeader icon={<Settings size={20} />} title="Settings" />
      <Row gutter={[16, 16]}>
        <Col xs={24} xl={12}>
          <Card title="Stream monitoring" size="small">
            <Form layout="vertical" onFinish={() => void handleSubmit((v) => save.mutate(v))()}>
              <Controller control={control} name="enabled" render={({ field }) => (
                <Form.Item label="Automatic periodic checks" help="Runs in the background on the server">
                  <Switch checked={!!field.value} onChange={field.onChange} />
                </Form.Item>
              )} />
              <Row gutter={12}>
                <Col span={12}>{num('intervalMinutes', 'Interval', 'Between automatic runs', { min: 5, max: 10080, addonAfter: 'min' })}</Col>
                <Col span={12}>{num('concurrency', 'Max concurrent requests', 'Worker pool size', { min: 1, max: 20 })}</Col>
                <Col span={12}>{num('timeoutMs', 'Request timeout', 'Per check (HEAD uses part of it)', { min: 2000, max: 60000, step: 1000, addonAfter: 'ms' })}</Col>
                <Col span={12}>{num('retries', 'Retry count', 'Extra attempts for failed checks', { min: 0, max: 3 })}</Col>
                <Col span={12}>{num('perHostDelayMs', 'Delay per host', 'Minimum gap between requests to one server', { min: 0, max: 10000, step: 100, addonAfter: 'ms' })}</Col>
              </Row>
              <Button type="primary" htmlType="submit" loading={save.isPending} disabled={!formState.isDirty}>Save</Button>
            </Form>
          </Card>
        </Col>
        <Col xs={24} xl={12}>
          <Card title="GitHub catalog repository" size="small">
            {data && (
              <Descriptions column={1} size="small" styles={{ label: { width: 160 } }}>
                <Descriptions.Item label="Repository"><a href={data.github.repoUrl} target="_blank" rel="noreferrer noopener">{data.github.owner}/{data.github.repo}</a></Descriptions.Item>
                <Descriptions.Item label="Branch">{data.github.branch}</Descriptions.Item>
                <Descriptions.Item label="Playlist URL prefix"><span className="mono small break">{data.github.rawPrefix}</span></Descriptions.Item>
                <Descriptions.Item label="Token">{data.github.tokenConfigured ? <Tag color="success">configured on the server</Tag> : <Tag color="error">not configured</Tag>}</Descriptions.Item>
              </Descriptions>
            )}
            <Typography.Paragraph type="secondary" className="small">
              These values come from the backend environment (GITHUB_OWNER, GITHUB_REPOSITORY, GITHUB_BRANCH, GITHUB_TOKEN / GITHUB_TOKEN_FILE). The token is never sent to the browser.
            </Typography.Paragraph>
          </Card>
          <Card title="Administrator & appearance" size="small" style={{ marginTop: 16 }}>
            <Descriptions column={1} size="small" styles={{ label: { width: 160 } }}>
              <Descriptions.Item label="Username">{data?.admin.username}</Descriptions.Item>
              <Descriptions.Item label="Password">Change ADMIN_PASSWORD_HASH (npm run hash-password) and restart the backend</Descriptions.Item>
              <Descriptions.Item label="Dark theme"><Switch checked={mode === 'dark'} onChange={toggle} /></Descriptions.Item>
            </Descriptions>
            {data?.monitorPrivateNetworks && <Alert type="warning" showIcon style={{ marginTop: 12 }} message="MONITOR_ALLOW_PRIVATE_NETWORKS is enabled: SSRF protection for private addresses is off." />}
          </Card>
        </Col>
      </Row>
    </>
  );
}
