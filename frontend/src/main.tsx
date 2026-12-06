import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { App as AntApp, ConfigProvider } from 'antd';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './app/App';
import { buildTheme, ThemeModeProvider } from './app/theme';
import { AuthProvider } from './hooks/useAuth';
import './styles.css';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { staleTime: 10_000, refetchOnWindowFocus: false, retry: (count, err) => count < 1 && (err as { response?: { status?: number } }).response?.status !== 401 },
  },
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ThemeModeProvider>
      {(mode) => (
        <ConfigProvider theme={buildTheme(mode)}>
          <AntApp>
            <QueryClientProvider client={queryClient}>
              <AuthProvider>
                <App />
              </AuthProvider>
            </QueryClientProvider>
          </AntApp>
        </ConfigProvider>
      )}
    </ThemeModeProvider>
  </StrictMode>,
);
