import { describe, expect, it } from 'vitest';
import { EditorSelection, EditorState, type TransactionSpec } from '@codemirror/state';
import {
  continueMarkup,
  insertLink,
  toggleInline,
  toggleLineFormat,
} from '../src/web/components/markdown-editor/markdown-commands.js';

/** `|` marks the cursor, `«` `»` a selection. */
function stateOf(marked: string): EditorState {
  const anchor = marked.includes('«') ? marked.indexOf('«') : marked.indexOf('|');
  const head = marked.includes('»') ? marked.indexOf('»') - 1 : anchor;
  const doc = marked.replace(/[|«»]/g, '');
  return EditorState.create({ doc, selection: EditorSelection.single(anchor, head) });
}

function render(state: EditorState): string {
  const { from, to } = state.selection.main;
  const doc = state.doc.toString();
  return from === to ? `${doc.slice(0, from)}|${doc.slice(from)}` : `${doc.slice(0, from)}«${doc.slice(from, to)}»${doc.slice(to)}`;
}

function apply(marked: string, command: (state: EditorState) => TransactionSpec | null): string | null {
  const state = stateOf(marked);
  const spec = command(state);
  return spec ? render(state.update(spec).state) : null;
}

describe('toggleInline', () => {
  it('wraps a selection and keeps it selected', () => {
    expect(apply('make «this» bold', (s) => toggleInline(s, '**'))).toBe('make **«this»** bold');
  });

  it('unwraps when the markers are just outside the selection', () => {
    expect(apply('make **«this»** bold', (s) => toggleInline(s, '**'))).toBe('make «this» bold');
  });

  it('unwraps when the selection includes the markers', () => {
    expect(apply('make «_this_» italic', (s) => toggleInline(s, '_'))).toBe('make «this» italic');
  });

  it('leaves a list or heading marker outside the markers', () => {
    expect(apply('«- buy milk»', (s) => toggleInline(s, '**'))).toBe('- **«buy milk»**');
    expect(apply('  «1. first»', (s) => toggleInline(s, '_'))).toBe('  1. _«first»_');
    expect(apply('«## Title»', (s) => toggleInline(s, '`'))).toBe('## `«Title»`');
  });

  it('puts the cursor between new markers when nothing is selected', () => {
    expect(apply('run |now', (s) => toggleInline(s, '`'))).toBe('run `|`now');
  });
});

describe('toggleLineFormat', () => {
  it('turns every selected line into a list item, numbering ordered lists', () => {
    expect(apply('«one\ntwo»', (s) => toggleLineFormat(s, 'ordered'))).toBe('1. «one\n2. two»');
    expect(apply('«one\n\ntwo»', (s) => toggleLineFormat(s, 'bullet'))).toBe('- «one\n\n- two»');
  });

  it('removes the format when every line already has it', () => {
    expect(apply('«- one\n- two»', (s) => toggleLineFormat(s, 'bullet'))).toBe('«one\ntwo»');
  });

  it('replaces another block prefix instead of stacking them', () => {
    expect(apply('- [ ] buy |milk', (s) => toggleLineFormat(s, 'bullet'))).toBe('- buy |milk');
    expect(apply('- buy |milk', (s) => toggleLineFormat(s, 'task'))).toBe('- [ ] buy |milk');
    expect(apply('# |Title', (s) => toggleLineFormat(s, 'heading'))).toBe('|Title');
    expect(apply('  - |nested', (s) => toggleLineFormat(s, 'quote'))).toBe('  > |nested');
  });
});

describe('insertLink', () => {
  it('links the selection and selects the URL to type over', () => {
    expect(apply('see «the docs»', insertLink)).toBe('see [the docs](«https://»)');
  });

  it('puts the cursor in the label when nothing is selected', () => {
    expect(apply('see |', insertLink)).toBe('see [|](https://)');
  });
});

describe('continueMarkup', () => {
  it('continues bullets, numbers and tasks', () => {
    expect(apply('- one|', continueMarkup)).toBe('- one\n- |');
    expect(apply('9. nine|', continueMarkup)).toBe('9. nine\n10. |');
    expect(apply('  * [x] done|', continueMarkup)).toBe('  * [x] done\n  * [ ] |');
    expect(apply('> quoted|', continueMarkup)).toBe('> quoted\n> |');
  });

  it('ends the list on an empty item', () => {
    expect(apply('- one\n- |', continueMarkup)).toBe('- one\n|');
    expect(apply('- [ ] |', continueMarkup)).toBe('|');
  });

  it('leaves plain lines and mid-line cursors to the normal newline', () => {
    expect(apply('plain|', continueMarkup)).toBeNull();
    expect(apply('- on|e', continueMarkup)).toBeNull();
  });
});
