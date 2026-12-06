import { theme as antdTheme, type ThemeConfig } from 'antd';
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';

export type Mode = 'dark' | 'light';

export const palette = {
  dark: { bg: '#0a0f1f', sider: '#0d1329', container: '#121a33', elevated: '#18213f', border: '#222c4e', text: '#e6e9f5', muted: '#8a93b2' },
  light: { bg: '#f3f5fb', sider: '#ffffff', container: '#ffffff', elevated: '#ffffff', border: '#e3e7f1', text: '#151a2d', muted: '#5f6782' },
  purple: '#8b5cf6',
  cyan: '#22d3ee',
  green: '#22c55e',
  red: '#ef4444',
  amber: '#f59e0b',
};

export function buildTheme(mode: Mode): ThemeConfig {
  const p = palette[mode];
  return {
    algorithm: mode === 'dark' ? antdTheme.darkAlgorithm : antdTheme.defaultAlgorithm,
    token: {
      colorPrimary: mode === 'dark' ? palette.purple : '#7c3aed',
      colorInfo: mode === 'dark' ? palette.cyan : '#0891b2',
      colorSuccess: palette.green,
      colorError: palette.red,
      colorWarning: palette.amber,
      colorBgLayout: p.bg,
      colorBgContainer: p.container,
      colorBgElevated: p.elevated,
      colorBorder: p.border,
      colorBorderSecondary: p.border,
      colorText: p.text,
      colorTextSecondary: p.muted,
      borderRadius: 10,
      borderRadiusSM: 6,
      fontFamily: "Inter, 'Segoe UI', Roboto, system-ui, -apple-system, sans-serif",
      fontSize: 14,
    },
    components: {
      Layout: { siderBg: p.sider, headerBg: p.container, bodyBg: p.bg, headerHeight: 60, headerPadding: '0 20px' },
      Menu: {
        itemBg: 'transparent',
        darkItemBg: 'transparent',
        itemBorderRadius: 8,
        itemHeight: 38,
        itemSelectedBg: mode === 'dark' ? 'rgba(139,92,246,0.16)' : 'rgba(124,58,237,0.10)',
        itemSelectedColor: mode === 'dark' ? '#c4b5fd' : '#6d28d9',
        groupTitleFontSize: 11,
      },
      Table: {
        cellPaddingBlockSM: 6,
        cellPaddingInlineSM: 8,
        headerBg: mode === 'dark' ? '#141c38' : '#f7f8fc',
        rowHoverBg: mode === 'dark' ? '#18213f' : '#f6f4ff',
        borderColor: p.border,
      },
      Card: { paddingLG: 18 },
    },
  };
}

const ThemeCtx = createContext<{ mode: Mode; toggle: () => void }>({ mode: 'dark', toggle: () => {} });

export function ThemeModeProvider({ children }: { children: (mode: Mode) => ReactNode }) {
  const [mode, setMode] = useState<Mode>(() => (localStorage.getItem('gtv-theme') as Mode) || 'dark');
  useEffect(() => {
    localStorage.setItem('gtv-theme', mode);
    document.documentElement.dataset.theme = mode;
  }, [mode]);
  const value = useMemo(() => ({ mode, toggle: () => setMode((m) => (m === 'dark' ? 'light' : 'dark')) }), [mode]);
  return <ThemeCtx.Provider value={value}>{children(mode)}</ThemeCtx.Provider>;
}

export const useThemeMode = () => useContext(ThemeCtx);
