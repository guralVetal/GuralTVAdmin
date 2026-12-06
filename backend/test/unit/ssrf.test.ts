import { describe, expect, it } from 'vitest';
import { BlockedUrlError, isBlockedIp, resolveSafe } from '../../src/lib/ssrf.js';

describe('SSRF protection', () => {
  it.each([
    '127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0',
    '224.0.0.1', '::1', '::', 'fe80::1', 'fc00::1', 'fd00:ec2::254', '::ffff:127.0.0.1', '::ffff:169.254.169.254', '64:ff9b::a9fe:a9fe', '2002:7f00:1::1',
  ])('blocks %s', (ip) => expect(isBlockedIp(ip)).toBe(true));

  it.each(['8.8.8.8', '1.1.1.1', '172.32.0.1', '2606:4700:4700::1111', '::ffff:8.8.8.8'])('allows %s', (ip) => expect(isBlockedIp(ip)).toBe(false));

  it('rejects non-http schemes, credentials, localhost and metadata hosts', async () => {
    await expect(resolveSafe('file:///etc/passwd')).rejects.toBeInstanceOf(BlockedUrlError);
    await expect(resolveSafe('rtmp://h/x')).rejects.toBeInstanceOf(BlockedUrlError);
    await expect(resolveSafe('http://user:pw@example.com/')).rejects.toBeInstanceOf(BlockedUrlError);
    await expect(resolveSafe('http://localhost:4000/')).rejects.toBeInstanceOf(BlockedUrlError);
    await expect(resolveSafe('http://metadata.google.internal/')).rejects.toBeInstanceOf(BlockedUrlError);
    await expect(resolveSafe('http://169.254.169.254/latest/meta-data')).rejects.toBeInstanceOf(BlockedUrlError);
    await expect(resolveSafe('http://[::1]:80/')).rejects.toBeInstanceOf(BlockedUrlError);
    await expect(resolveSafe('http://2130706433/')).rejects.toBeInstanceOf(BlockedUrlError); // 127.0.0.1 as integer
  });
});
