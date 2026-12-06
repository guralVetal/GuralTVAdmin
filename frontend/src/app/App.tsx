import { Spin } from 'antd';
import { lazy, Suspense } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';
import { AppLayout } from '../layouts/AppLayout';
import { LoginPage } from '../pages/auth/LoginPage';

const DashboardPage = lazy(() => import('../pages/dashboard/DashboardPage').then((m) => ({ default: m.DashboardPage })));
const EntriesPage = lazy(() => import('../pages/channels/EntriesPage').then((m) => ({ default: m.EntriesPage })));
const CategoriesPage = lazy(() => import('../pages/categories/CategoriesPage').then((m) => ({ default: m.CategoriesPage })));
const PlaylistsPage = lazy(() => import('../pages/playlists/PlaylistsPage').then((m) => ({ default: m.PlaylistsPage })));
const PlaylistDetailPage = lazy(() => import('../pages/playlists/PlaylistDetailPage').then((m) => ({ default: m.PlaylistDetailPage })));
const MonitoringPage = lazy(() => import('../pages/monitoring/MonitoringPage').then((m) => ({ default: m.MonitoringPage })));
const PublishingPage = lazy(() => import('../pages/publishing/PublishingPage').then((m) => ({ default: m.PublishingPage })));
const HistoryPage = lazy(() => import('../pages/history/HistoryPage').then((m) => ({ default: m.HistoryPage })));
const SettingsPage = lazy(() => import('../pages/settings/SettingsPage').then((m) => ({ default: m.SettingsPage })));

const Loading = () => (
  <div className="center-fill">
    <Spin size="large" />
  </div>
);

export function App() {
  const { me, loading } = useAuth();
  if (loading) return <Loading />;
  if (!me) return <LoginPage />;
  return (
    <BrowserRouter>
      <Suspense fallback={<Loading />}>
        <Routes>
          <Route element={<AppLayout />}>
            <Route index element={<DashboardPage />} />
            <Route path="channels" element={<EntriesPage key="tv" kind="TV" />} />
            <Route path="radio" element={<EntriesPage key="radio" kind="RADIO" />} />
            <Route path="categories" element={<CategoriesPage />} />
            <Route path="playlists" element={<PlaylistsPage />} />
            <Route path="playlists/:id" element={<PlaylistDetailPage />} />
            <Route path="monitoring" element={<MonitoringPage />} />
            <Route path="publishing" element={<PublishingPage />} />
            <Route path="history" element={<HistoryPage />} />
            <Route path="settings" element={<SettingsPage />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Route>
        </Routes>
      </Suspense>
    </BrowserRouter>
  );
}
