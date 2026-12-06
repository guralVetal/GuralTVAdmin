import { useMemo } from 'react';
import { diffLines, withContext } from '../utils/diff';

export function DiffView({ before, after }: { before: string | null; after: string }) {
  const rows = useMemo(() => withContext(diffLines(before ?? '', after), 3), [before, after]);
  return (
    <div className="diff">
      {rows.map((r, i) =>
        r.kind === 'skip' ? (
          <div key={i} className="diff-skip">… {r.count} unchanged line(s) …</div>
        ) : (
          <div key={i} className={`diff-line ${r.kind}`}>
            <span className="ln">{r.a ?? ''}</span>
            <span className="ln">{r.b ?? ''}</span>
            <span className="sign">{r.kind === 'add' ? '+' : r.kind === 'del' ? '−' : ' '}</span>
            <span className="txt">{r.text || ' '}</span>
          </div>
        ),
      )}
    </div>
  );
}
