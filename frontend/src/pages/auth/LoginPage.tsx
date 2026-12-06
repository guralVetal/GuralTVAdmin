import { zodResolver } from '@hookform/resolvers/zod';
import { useQueryClient } from '@tanstack/react-query';
import { Alert, Button, Card, Form, Input, Typography } from 'antd';
import { Lock, User } from 'lucide-react';
import { useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { z } from 'zod';
import { api, errorMessage, setCsrfToken } from '../../services/api';

const schema = z.object({ username: z.string().min(1, 'Required'), password: z.string().min(1, 'Required') });

export function LoginPage() {
  const qc = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const { control, handleSubmit, formState } = useForm({ resolver: zodResolver(schema), defaultValues: { username: '', password: '' } });

  const submit = handleSubmit(async (v) => {
    setError(null);
    try {
      const { data } = await api.post('/auth/login', v);
      setCsrfToken(data.csrfToken);
      qc.setQueryData(['me'], data);
    } catch (e) {
      setError(errorMessage(e));
    }
  });

  return (
    <div className="login-page">
      <Card className="login-card">
        <div className="login-brand">
          <img src="/favicon.svg" alt="" width={44} height={44} />
          <div>
            <Typography.Title level={3} style={{ margin: 0 }}>GuralTV Admin</Typography.Title>
            <Typography.Text type="secondary">IPTV catalog management</Typography.Text>
          </div>
        </div>
        {error && <Alert type="error" showIcon message={error} style={{ marginBottom: 16 }} />}
        <Form layout="vertical" onFinish={() => void submit()}>
          <Controller control={control} name="username" render={({ field, fieldState }) => (
            <Form.Item label="Username" validateStatus={fieldState.error ? 'error' : undefined} help={fieldState.error?.message}>
              <Input {...field} size="large" prefix={<User size={16} />} autoComplete="username" autoFocus />
            </Form.Item>
          )} />
          <Controller control={control} name="password" render={({ field, fieldState }) => (
            <Form.Item label="Password" validateStatus={fieldState.error ? 'error' : undefined} help={fieldState.error?.message}>
              <Input.Password {...field} size="large" prefix={<Lock size={16} />} autoComplete="current-password" />
            </Form.Item>
          )} />
          <Button type="primary" htmlType="submit" size="large" block loading={formState.isSubmitting}>Sign in</Button>
        </Form>
      </Card>
    </div>
  );
}
