import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, useContext, useEffect, type ReactNode } from 'react';
import { api, setCsrfToken, setUnauthorizedHandler } from '../services/api';

interface Me {
  username: string;
  csrfToken: string;
  expiresAt: string;
}

const AuthCtx = createContext<{ me: Me | null; loading: boolean; logout: () => Promise<void>; refresh: () => void }>({
  me: null,
  loading: true,
  logout: async () => {},
  refresh: () => {},
});

export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['me'],
    queryFn: async () => {
      try {
        const { data } = await api.get<Me>('/auth/me');
        setCsrfToken(data.csrfToken);
        return data;
      } catch {
        setCsrfToken(null);
        return null;
      }
    },
    staleTime: 5 * 60_000,
    retry: false,
  });

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setCsrfToken(null);
      qc.setQueryData(['me'], null);
    });
  }, [qc]);

  const logout = async () => {
    try {
      await api.post('/auth/logout');
    } finally {
      setCsrfToken(null);
      qc.clear();
      qc.setQueryData(['me'], null);
    }
  };

  return (
    <AuthCtx.Provider value={{ me: q.data ?? null, loading: q.isLoading, logout, refresh: () => void q.refetch() }}>
      {children}
    </AuthCtx.Provider>
  );
}

export const useAuth = () => useContext(AuthCtx);
