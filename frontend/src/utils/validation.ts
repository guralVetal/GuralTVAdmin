import { z } from 'zod';

const noQuotes = (v: string) => !/["\r\n]/.test(v);
const STREAM_SCHEMES = ['http:', 'https:', 'rtsp:', 'rtmp:'];

export const isStreamUrl = (v: string) => {
  if (/\s/.test(v)) return false;
  try {
    const u = new URL(v);
    return STREAM_SCHEMES.includes(u.protocol) && !!u.hostname;
  } catch {
    return false;
  }
};

export const isHttpUrl = (v: string) => {
  try {
    const u = new URL(v);
    return (u.protocol === 'http:' || u.protocol === 'https:') && !!u.hostname;
  } catch {
    return false;
  }
};

const opt = (max: number) => z.string().trim().max(max).refine(noQuotes, 'Quotes and line breaks are not allowed').optional().or(z.literal(''));

export const entrySchema = z.object({
  playlistId: z.string().min(1, 'Choose a playlist'),
  name: z.string().trim().min(1, 'Name is required').max(200).refine((v) => !/[\r\n]/.test(v), 'One line only'),
  url: z.string().trim().min(1, 'Stream URL is required').max(2000).refine(isStreamUrl, 'Enter a valid http(s), rtsp or rtmp URL'),
  group: z.string().trim().min(1, 'Category is required').max(100).refine(noQuotes, 'Quotes are not allowed'),
  tvgId: opt(200),
  tvgName: opt(200),
  logo: z.string().trim().max(2000).refine((v) => !v || isHttpUrl(v), 'Logo must be an http(s) URL').optional().or(z.literal('')),
  language: opt(100),
  country: opt(50),
  description: opt(500),
  userAgent: opt(300),
  referrer: opt(500),
  extra: z
    .array(z.object({ key: z.string().trim().regex(/^[A-Za-z0-9_\-:.]+$/, 'Invalid name'), value: z.string().max(500).refine(noQuotes, 'No quotes') }))
    .optional(),
});

export type EntryFormValues = z.infer<typeof entrySchema>;
