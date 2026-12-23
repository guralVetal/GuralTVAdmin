import { describe, expect, it } from 'vitest';
import type { ImportPreviewEntry } from '../types';
import { initialSelection, rememberChoices } from './importSelection';

const row = (index: number, over: Partial<ImportPreviewEntry> = {}) =>
  ({ index, valid: true, duplicateOf: null, duplicateInFile: null, conflict: null, identityInFile: null, rejected: null, ...over }) as ImportPreviewEntry;

describe('import selection', () => {
  it('pre-selects new channels but not ones rejected earlier', () => {
    expect(initialSelection([row(0), row(1, { rejected: 'removed' }), row(2, { rejected: 'unselected' })], new Map())).toEqual([0]);
  });

  it('keeps the ticks after going back, also when other categories are shown in between', () => {
    const a = [row(0), row(1), row(2, { rejected: 'removed' })];
    const b = [row(3), row(4)];
    // Row 1 unticked, the rejected row 2 ticked.
    let choices = rememberChoices(new Map(), a, [0, 2]);
    expect(initialSelection([...a, ...b], choices)).toEqual([0, 2, 3, 4]);
    choices = rememberChoices(choices, b, [4]);
    expect(initialSelection([...a, ...b], choices)).toEqual([0, 2, 4]);
  });
});
