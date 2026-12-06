export interface DiffLine {
  kind: 'same' | 'add' | 'del';
  text: string;
  a?: number;
  b?: number;
}

/** Line diff (LCS after trimming the common prefix/suffix). Adequate for catalog-sized files. */
export function diffLines(before: string, after: string): DiffLine[] {
  const a = before.split('\n');
  const b = after.split('\n');
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length - 1;
  let endB = b.length - 1;
  while (endA >= start && endB >= start && a[endA] === b[endB]) {
    endA--;
    endB--;
  }
  const midA = a.slice(start, endA + 1);
  const midB = b.slice(start, endB + 1);
  const n = midA.length;
  const m = midB.length;
  const out: DiffLine[] = [];
  for (let i = 0; i < start; i++) out.push({ kind: 'same', text: a[i], a: i + 1, b: i + 1 });
  if (n * m > 25_000_000) {
    midA.forEach((t, i) => out.push({ kind: 'del', text: t, a: start + i + 1 }));
    midB.forEach((t, i) => out.push({ kind: 'add', text: t, b: start + i + 1 }));
  } else {
    const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = midA[i] === midB[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && midA[i] === midB[j]) {
        out.push({ kind: 'same', text: midA[i], a: start + i + 1, b: start + j + 1 });
        i++;
        j++;
      } else if (j < m && (i >= n || dp[i][j + 1] >= dp[i + 1][j])) {
        out.push({ kind: 'add', text: midB[j], b: start + j + 1 });
        j++;
      } else {
        out.push({ kind: 'del', text: midA[i], a: start + i + 1 });
        i++;
      }
    }
  }
  for (let k = endA + 1, l = endB + 1; k < a.length; k++, l++) out.push({ kind: 'same', text: a[k], a: k + 1, b: l + 1 });
  return out;
}

/** Keeps `context` unchanged lines around changes; marks skipped regions. */
export function withContext(lines: DiffLine[], context = 3): (DiffLine | { kind: 'skip'; count: number })[] {
  const keep = new Array(lines.length).fill(false);
  lines.forEach((l, i) => {
    if (l.kind !== 'same') for (let k = Math.max(0, i - context); k <= Math.min(lines.length - 1, i + context); k++) keep[k] = true;
  });
  const out: (DiffLine | { kind: 'skip'; count: number })[] = [];
  let skipped = 0;
  lines.forEach((l, i) => {
    if (keep[i]) {
      if (skipped) out.push({ kind: 'skip', count: skipped });
      skipped = 0;
      out.push(l);
    } else skipped++;
  });
  if (skipped) out.push({ kind: 'skip', count: skipped });
  return out;
}
