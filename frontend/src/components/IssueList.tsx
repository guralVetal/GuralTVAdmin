import type { ValidationIssue, ValidationResult } from '../types';

/** Number of entries the warnings stand for (a grouped warning counts all its entries). */
export const warningCount = (v: ValidationResult) => v.warnings.reduce((n, w) => n + (w.count ?? 1), 0);

function Issue({ issue, cls }: { issue: ValidationIssue; cls: string }) {
  if (!issue.items?.length) return <li className={cls}>{issue.message}</li>;
  const more = (issue.count ?? issue.items.length) - issue.items.length;
  return (
    <li className={cls}>
      <details>
        <summary style={{ cursor: 'pointer' }}>{issue.message}</summary>
        <ul className="tiny" style={{ maxHeight: 220, overflow: 'auto', margin: '4px 0' }}>
          {issue.items.map((item, i) => <li key={i}>{item}</li>)}
          {more > 0 && <li className="muted">… and {more} more</li>}
        </ul>
      </details>
    </li>
  );
}

/** Errors and warnings of a validation; grouped warnings expand to the entries they cover. */
export function IssueList({ v, empty, maxWarnings }: { v: ValidationResult; empty?: string; maxWarnings?: number }) {
  const shown = maxWarnings ? v.warnings.slice(0, maxWarnings) : v.warnings;
  return (
    <ul className="issue-list">
      {v.errors.map((e, i) => <Issue key={`e${i}`} issue={e} cls="err" />)}
      {shown.map((w, i) => <Issue key={`w${i}`} issue={w} cls="warn" />)}
      {v.warnings.length > shown.length && <li>… {v.warnings.length - shown.length} more warnings</li>}
      {empty && !v.errors.length && !v.warnings.length && <li>{empty}</li>}
    </ul>
  );
}
