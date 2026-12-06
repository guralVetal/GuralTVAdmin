import { describe, expect, it } from 'vitest';
import { diffLines, withContext } from './diff';

describe('diffLines', () => {
  it('finds added, removed and unchanged lines', () => {
    const d = diffLines('a\nb\nc\n', 'a\nB\nc\nd\n');
    expect(d.filter((l) => l.kind === 'del').map((l) => l.text)).toEqual(['b']);
    expect(d.filter((l) => l.kind === 'add').map((l) => l.text)).toEqual(['B', 'd']);
  });
  it('collapses unchanged regions', () => {
    const before = Array.from({ length: 50 }, (_, i) => `l${i}`).join('\n');
    const after = before.replace('l25', 'X');
    const c = withContext(diffLines(before, after), 2);
    expect(c[0]).toEqual({ kind: 'skip', count: 23 });
    expect(c.filter((l) => l.kind !== 'skip')).toHaveLength(6);
  });
});
