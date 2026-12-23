import type { ImportPreviewEntry } from '../types';

/** No current channel with the same name and tag (tvg-id): imported as a new channel. */
export const isFresh = (e: ImportPreviewEntry) => e.valid && !e.duplicateOf && e.duplicateInFile === null;
/** Same channel (name + tag) as a current entry but with another stream URL: importing it updates that URL. */
export const isUrlUpdate = (e: ImportPreviewEntry) => e.valid && e.duplicateOf?.match === 'identity' && e.duplicateInFile === null;
/** Turned down before for this source (deleted or unticked): offered, but not pre-selected. */
export const isRejected = (e: ImportPreviewEntry) => isFresh(e) && e.rejected !== null;

/**
 * New entries and URL updates of channels already in the playlist are pre-selected; real duplicates are not,
 * nor rejected ones, nor new entries that would take the app identity of another channel (publishing would reject them).
 */
export const isPreselected = (e: ImportPreviewEntry) =>
  (isFresh(e) && !e.rejected && e.conflict?.match !== 'identity' && e.identityInFile === null) || isUrlUpdate(e);

/** Row index → whether it was ticked when the admin left the review step. */
export type Choices = ReadonlyMap<number, boolean>;

/** Choices after leaving the review step; those of categories not shown now are kept. */
export function rememberChoices(choices: Choices, shown: ImportPreviewEntry[], selected: number[]): Choices {
  const sel = new Set(selected);
  return new Map([...choices, ...shown.map((e) => [e.index, sel.has(e.index)] as const)]);
}

/** Selection on entering the review step: what the admin chose before, the default for rows not reviewed yet. */
export const initialSelection = (shown: ImportPreviewEntry[], choices: Choices): number[] =>
  shown.filter((e) => choices.get(e.index) ?? isPreselected(e)).map((e) => e.index);
