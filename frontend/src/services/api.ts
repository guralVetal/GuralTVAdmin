import axios, { AxiosError } from 'axios';

/** CSRF token lives only in memory (never localStorage); it is re-fetched from /auth/me. */
let csrfToken: string | null = null;
export const setCsrfToken = (t: string | null) => {
  csrfToken = t;
};

export const api = axios.create({ baseURL: '/api', withCredentials: true, timeout: 60_000 });

api.interceptors.request.use((config) => {
  if (csrfToken && config.method && !['get', 'head'].includes(config.method.toLowerCase())) {
    config.headers.set('X-CSRF-Token', csrfToken);
  }
  return config;
});

let onUnauthorized: (() => void) | null = null;
export const setUnauthorizedHandler = (fn: () => void) => {
  onUnauthorized = fn;
};

api.interceptors.response.use(
  (r) => r,
  (error: AxiosError) => {
    if (error.response?.status === 401 && !error.config?.url?.startsWith('/auth/')) onUnauthorized?.();
    return Promise.reject(error);
  },
);

export interface ApiErrorBody {
  error?: { code: string; message: string; details?: unknown };
}

export function errorMessage(e: unknown): string {
  const ax = e as AxiosError<ApiErrorBody>;
  const body = ax.response?.data?.error;
  if (body) {
    if (body.code === 'BAD_REQUEST' && Array.isArray(body.details) && body.details.length) {
      return `${body.message}: ${(body.details as { path: string; message: string }[]).map((d) => `${d.path || 'body'} — ${d.message}`).join('; ')}`;
    }
    return body.message;
  }
  if (ax.code === 'ECONNABORTED') return 'Request timed out';
  if (ax.message) return ax.message;
  return String(e);
}

export function errorCode(e: unknown): string | undefined {
  return (e as AxiosError<ApiErrorBody>).response?.data?.error?.code;
}

export function errorDetails<T = unknown>(e: unknown): T | undefined {
  return (e as AxiosError<ApiErrorBody>).response?.data?.error?.details as T | undefined;
}
