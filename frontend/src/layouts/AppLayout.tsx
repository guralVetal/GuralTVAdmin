import { PlayerProvider } from '../player/PlayerProvider';
import { AutoComplete, Avatar, Badge, Button, Drawer, Dropdown, Empty, Grid, Input, Layout, List, Menu, Popover, Space, Tag, Tooltip, Typography } from 'antd';
import {
  Activity,
  Bell,
  FolderTree,
  GitBranch,
  History,
  LayoutDashboard,
  ListMusic,
  LogOut,
  Menu as MenuIcon,
  Moon,
  Radio,
  Search,
  Settings,
  Sun,
  Tv,
  User,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useThemeMode } from '../app/theme';
import { useAuth } from '../hooks/useAuth';
import { useGithubStatus, useNotifications } from '../hooks/queries';
import { api } from '../services/api';
import { fmtAgo } from '../utils/format';

const { Sider, Header, Content } = Layout;

const NAV = [
  { type: 'group' as const, label: 'CORE', children: [
    { key: '/', icon: <LayoutDashboard size={17} />, label: 'Dashboard' },
    { key: '/channels', icon: <Tv size={17} />, label: 'Television Channels' },
    { key: '/radio', icon: <Radio size={17} />, label: 'Radio Stations' },
    { key: '/categories', icon: <FolderTree size={17} />, label: 'Categories' },
  ] },
  { type: 'group' as const, label: 'MANAGEMENT', children: [
    { key: '/playlists', icon: <ListMusic size={17} />, label: 'Playlists' },
    { key: '/monitoring', icon: <Activity size={17} />, label: 'Stream Monitoring' },
    { key: '/publishing', icon: <GitBranch size={17} />, label: 'Publishing & Versions' },
    { key: '/history', icon: <History size={17} />, label: 'Change History' },
  ] },
  { type: 'group' as const, label: 'SYSTEM', children: [{ key: '/settings', icon: <Settings size={17} />, label: 'Settings' }] },
];

interface SearchResult {
  channels: { uid: string; name: string; type: 'TV' | 'RADIO'; group: string | null; playlistId: string }[];
  playlists: { id: string; name: string }[];
  categories: { id: string; name: string; type: 'TV' | 'RADIO' }[];
}

function GlobalSearch() {
  const nav = useNavigate();
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setDebounced(q.trim()), 250);
    return () => clearTimeout(t);
  }, [q]);
  const { data } = useQuery({
    queryKey: ['search', debounced],
    enabled: debounced.length >= 2,
    queryFn: async () => (await api.get<SearchResult>('/search', { params: { q: debounced } })).data,
  });
  const options = data
    ? [
        ...(data.channels.length ? [{ label: 'Channels & stations', options: data.channels.map((c) => ({ value: `ch:${c.type}:${c.uid}`, label: <Space>{c.type === 'RADIO' ? <Radio size={13} /> : <Tv size={13} />}{c.name}<span className="muted small">{c.group}</span></Space> })) }] : []),
        ...(data.playlists.length ? [{ label: 'Playlists', options: data.playlists.map((p) => ({ value: `pl:${p.id}`, label: <Space><ListMusic size={13} />{p.name}</Space> })) }] : []),
        ...(data.categories.length ? [{ label: 'Categories', options: data.categories.map((c) => ({ value: `cat:${c.type}:${c.name}`, label: <Space><FolderTree size={13} />{c.name}<Tag bordered={false}>{c.type}</Tag></Space> })) }] : []),
      ]
    : [];
  return (
    <AutoComplete
      value={q}
      onChange={setQ}
      options={options}
      className="global-search"
      popupMatchSelectWidth={380}
      notFoundContent={debounced.length >= 2 && data ? 'Nothing found' : null}
      onSelect={(v: string) => {
        const [kind, a, b] = v.split(':');
        if (kind === 'ch') nav(`/${a === 'RADIO' ? 'radio' : 'channels'}?open=${b}`);
        else if (kind === 'pl') nav(`/playlists/${a}`);
        else nav(`/${a === 'RADIO' ? 'radio' : 'channels'}?category=${encodeURIComponent(v.split(':').slice(2).join(':'))}`);
        setQ('');
      }}
    >
      <Input prefix={<Search size={15} />} placeholder="Search channels, stations, playlists…" allowClear />
    </AutoComplete>
  );
}

function NotificationsBell() {
  const { data } = useNotifications();
  const qc = useQueryClient();
  const nav = useNavigate();
  const content = (
    <div className="notif-list">
      <div className="notif-head">
        <Typography.Text strong>Notifications</Typography.Text>
        <Button size="small" type="link" onClick={async () => { await api.post('/notifications/read-all'); void qc.invalidateQueries({ queryKey: ['notifications'] }); }}>Mark all read</Button>
      </div>
      {data?.items.length ? (
        <List
          size="small"
          dataSource={data.items.slice(0, 15)}
          renderItem={(n) => (
            <List.Item className={n.read ? '' : 'unread'} onClick={() => n.link && (n.link.startsWith('http') ? window.open(n.link, '_blank', 'noopener') : nav(n.link))} style={{ cursor: n.link ? 'pointer' : undefined }}>
              <List.Item.Meta
                avatar={<Badge status={n.level === 'error' ? 'error' : n.level === 'warning' ? 'warning' : n.level === 'success' ? 'success' : 'processing'} />}
                title={<span className="small">{n.title}</span>}
                description={<span className="small muted">{n.message ? `${n.message} · ` : ''}{fmtAgo(n.at)}</span>}
              />
            </List.Item>
          )}
        />
      ) : (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No notifications" />
      )}
    </div>
  );
  return (
    <Popover content={content} trigger="click" placement="bottomRight" arrow={false}>
      <Badge count={data?.unread ?? 0} size="small" offset={[-4, 4]}>
        <Button type="text" shape="circle" icon={<Bell size={18} />} />
      </Badge>
    </Popover>
  );
}

export function AppLayout() {
  const { mode, toggle } = useThemeMode();
  const { me, logout } = useAuth();
  const nav = useNavigate();
  const loc = useLocation();
  const screens = Grid.useBreakpoint();
  const mobile = !screens.lg;
  const [drawer, setDrawer] = useState(false);
  const { data: gh } = useGithubStatus();
  const selected = '/' + (loc.pathname.split('/')[1] ?? '');

  const menu = (
    <>
      <div className="brand" onClick={() => nav('/')}>
        <img src="/favicon.svg" alt="" width={30} height={30} />
        <div>
          <div className="brand-name">GuralTV</div>
          <div className="brand-sub">Admin Console</div>
        </div>
      </div>
      <Menu
        mode="inline"
        selectedKeys={[selected]}
        items={NAV}
        onClick={({ key }) => {
          nav(key);
          setDrawer(false);
        }}
        className="side-menu"
      />
      {gh?.loaded && (
        <div className="sider-footer">
          <div className="small muted">Catalog v{gh.catalogVersion} · {gh.branch}</div>
          <div className="small">
            {gh.pending?.changed ? <Badge status="processing" text={`${gh.pending.count} unpublished`} /> : <Badge status="success" text="In sync" />}
          </div>
        </div>
      )}
    </>
  );

  return (
    <Layout className="app-shell">
      {!mobile && (
        <Sider width={248} className="app-sider">
          {menu}
        </Sider>
      )}
      {mobile && (
        <Drawer open={drawer} onClose={() => setDrawer(false)} placement="left" width={260} styles={{ body: { padding: 0 } }} closable={false}>
          <div className="app-sider drawer-sider">{menu}</div>
        </Drawer>
      )}
      <Layout>
        <Header className="app-header">
          {mobile && <Button type="text" icon={<MenuIcon size={20} />} onClick={() => setDrawer(true)} />}
          <GlobalSearch />
          <div className="header-actions">
            <NotificationsBell />
            <Tooltip title={mode === 'dark' ? 'Light theme' : 'Dark theme'}>
              <Button type="text" shape="circle" icon={mode === 'dark' ? <Sun size={18} /> : <Moon size={18} />} onClick={toggle} />
            </Tooltip>
            <Dropdown
              trigger={['click']}
              menu={{
                items: [
                  { key: 'who', label: <span className="muted small">Signed in as {me?.username}</span>, disabled: true },
                  { key: 'settings', icon: <Settings size={14} />, label: 'Settings', onClick: () => nav('/settings') },
                  { type: 'divider' },
                  { key: 'logout', icon: <LogOut size={14} />, label: 'Log out', onClick: () => void logout() },
                ],
              }}
            >
              <Space className="profile" size={8}>
                <Avatar size={30} icon={<User size={16} />} className="avatar" />
                {!mobile && (
                  <div className="profile-text">
                    <div className="small strong">{me?.username}</div>
                    <div className="tiny muted">Administrator</div>
                  </div>
                )}
              </Space>
            </Dropdown>
            <Tooltip title="Log out">
              <Button type="text" shape="circle" icon={<LogOut size={17} />} onClick={() => void logout()} />
            </Tooltip>
          </div>
        </Header>
        <Content className="app-content">
          <PlayerProvider sidebarWidth={mobile ? 0 : 248}>
            <Outlet />
          </PlayerProvider>
        </Content>
      </Layout>
    </Layout>
  );
}
