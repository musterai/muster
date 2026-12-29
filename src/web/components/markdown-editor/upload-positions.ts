// File: src/web/components/markdown-editor/upload-positions.ts
//
// Where in the text each running upload will put its link. The positions move
// along with edits, so typing on while a file uploads is safe.
import { StateEffect, StateField, type EditorState, type TransactionSpec } from '@codemirror/state';

export const startUpload = StateEffect.define<{ id: string; pos: number }>({
  map: (value, changes) => ({ ...value, pos: changes.mapPos(value.pos, 1) }),
});
export const endUpload = StateEffect.define<string>();

export const uploadPositions = StateField.define<ReadonlyMap<string, number>>({
  create: () => new Map(),
  update(positions, tr) {
    if (!tr.docChanged && !tr.effects.some((e) => e.is(startUpload) || e.is(endUpload))) return positions;
    const next = new Map([...positions].map(([id, pos]) => [id, tr.changes.mapPos(pos, 1)]));
    for (const effect of tr.effects) {
      if (effect.is(startUpload)) next.set(effect.value.id, effect.value.pos);
      if (effect.is(endUpload)) next.delete(effect.value);
    }
    return next;
  },
});

/** `![name](url)`, with the characters that would end the name early escaped. */
export function imageMarkdown(filename: string, url: string): string {
  const alt = filename.replace(/\.[^.]*$/, '').replace(/[\\[\]]/g, '\\$&').replace(/\s+/g, ' ').trim();
  return `![${alt || 'image'}](${url})`;
}

/** Puts a finished upload's link at its position. */
export function finishUpload(state: EditorState, id: string, markdown: string): TransactionSpec {
  const pos = state.field(uploadPositions).get(id) ?? state.doc.length;
  const glued = pos > 0 && /\S/.test(state.sliceDoc(pos - 1, pos));
  return { changes: { from: pos, insert: glued ? ` ${markdown}` : markdown }, effects: endUpload.of(id) };
}
