/**
 * Prints an ADMIN_PASSWORD_HASH value.
 *   npm run hash-password -- 'my password'
 *   echo -n 'my password' | npm run hash-password
 */
import { hashPassword } from '../modules/auth/password.js';

async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) return '';
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString('utf8').replace(/\r?\n$/, '');
}

const password = process.argv[2] ?? (await readStdin());
if (!password || password.length < 10) {
  console.error('Usage: npm run hash-password -- "<password of at least 10 characters>"');
  process.exit(1);
}
console.log(await hashPassword(password));
