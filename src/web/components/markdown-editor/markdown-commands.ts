// File: src/web/components/markdown-editor/markdown-commands.ts
//
// Markdown formatting as pure functions over an EditorState: each returns the
// transaction to dispatch, or null when it does not apply. No DOM, so they are
// tested directly (tests/markdown-commands.test.ts) and shared by the toolbar
// and the keyboard shortcuts.

import { EditorSelection, type EditorState, type SelectionRange, type TransactionSpec } from '@codemirror/state';

/** Bold `**`, italic `_`, inline code `` ` ``, strikethrough `~~`. */
export function toggleInline(state: EditorState, marker: string): TransactionSpec {
  const size = marker.length;
  return state.changeByRange((original) => {
    const range = skipBlockPrefix(state, original);
    const before = state.sliceDoc(range.from - size, range.from);
    const after = state.sliceDoc(range.to, range.to + size);
    // Already wrapped just outside the selection: unwrap.
    if (before === marker && after === marker) {
      return {
        changes: [
          { from: range.from - size, to: range.from, insert: '' },
          { from: range.to, to: range.to + size, insert: '' },
        ],
        range: EditorSelection.range(range.from - size, range.to - size),
      };
    }
    // The selection includes the markers: unwrap.
    const text = state.sliceDoc(range.from, range.to);
    if (text.length >= size * 2 && text.startsWith(marker) && text.endsWith(marker)) {
      return {
        changes: { from: range.from, to: range.to, insert: text.slice(size, -size) },
        range: EditorSelection.range(range.from, range.to - size * 2),
      };
    }
    return {
      changes: [
        { from: range.from, insert: marker },
        { from: range.to, insert: marker },
      ],
      range: EditorSelection.range(range.from + size, range.to + size),
    };
  });
}

/**
 * A selection that starts at the beginning of a list item, quote or heading
 * starts after its marker instead: `**- item**` would stop being a list item.
 */
function skipBlockPrefix(state: EditorState, range: SelectionRange): SelectionRange {
  if (range.empty) return range;
  const line = state.doc.lineAt(range.from);
  const prefix = BLOCK_PREFIX.exec(line.text)![0];
  const prefixEnd = line.from + prefix.length;
  if (prefix.trim() === '' || range.from >= prefixEnd || range.to <= prefixEnd) return range;
  return EditorSelection.range(prefixEnd, range.to);
}

export type LineFormat = 'heading' | 'bullet' | 'ordered' | 'task' | 'quote';

const BLOCK_PREFIX = /^(\s*)(#{1,6}\s+|>\s?|[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|\d+[.)]\s+)?/;

const PREFIX_TEST: Record<LineFormat, RegExp> = {
  heading: /^\s*#{1,6}\s+/,
  bullet: /^\s*[-*+]\s+(?!\[[ xX]\]\s)/,
  ordered: /^\s*\d+[.)]\s+/,
  task: /^\s*[-*+]\s+\[[ xX]\]\s+/,
  quote: /^\s*>\s?/,
};

function prefixFor(format: LineFormat, index: number): string {
  switch (format) {
    case 'heading': return '## ';
    case 'bullet': return '- ';
    case 'ordered': return `${index + 1}. `;
    case 'task': return '- [ ] ';
    case 'quote': return '> ';
  }
}

/**
 * Turns every line the selection touches into a heading, list item, task or
 * quote, replacing any other block prefix. If every non-blank line already has
 * that format, removes it instead.
 */
export function toggleLineFormat(state: EditorState, format: LineFormat): TransactionSpec {
  const lines = new Map<number, { from: number; text: string }>();
  for (const range of state.selection.ranges) {
    const first = state.doc.lineAt(range.from).number;
    const last = state.doc.lineAt(range.to).number;
    for (let n = first; n <= last; n += 1) {
      const line = state.doc.line(n);
      lines.set(n, { from: line.from, text: line.text });
    }
  }
  const ordered = [...lines.entries()].sort(([a], [b]) => a - b).map(([, line]) => line);
  const content = ordered.filter((line) => line.text.trim() !== '');
  const target = content.length > 0 ? content : ordered;
  const removing = target.every((line) => PREFIX_TEST[format].test(line.text));

  let index = 0;
  const changes = target.map((line) => {
    const match = BLOCK_PREFIX.exec(line.text)!;
    const indent = match[1];
    const existing = match[2] ?? '';
    const insert = removing ? '' : prefixFor(format, index++);
    return { from: line.from + indent.length, to: line.from + indent.length + existing.length, insert };
  });
  return { changes, scrollIntoView: true };
}

/** `[selected text](https://)` with the URL selected, or `[](https://)` with the cursor in the brackets. */
export function insertLink(state: EditorState): TransactionSpec {
  return state.changeByRange((range) => {
    const text = state.sliceDoc(range.from, range.to);
    const url = 'https://';
    const insert = `[${text}](${url})`;
    const selection = text
      ? EditorSelection.range(range.from + text.length + 3, range.from + text.length + 3 + url.length)
      : EditorSelection.cursor(range.from + 1);
    return { changes: { from: range.from, to: range.to, insert }, range: selection };
  });
}

const LIST_ITEM = /^(\s*)([-*+]|(\d+)([.)]))(\s+)(\[[ xX]\]\s+)?(.*)$/;
const QUOTE_LINE = /^(\s*>\s?)(.*)$/;

/**
 * Enter inside a list item or quote: continue it on the next line (the next
 * number for ordered lists, an unchecked box for tasks). Enter on an empty
 * item ends the list instead. Null when the cursor is not at the end of such a
 * line, so the normal newline applies.
 */
export function continueMarkup(state: EditorState): TransactionSpec | null {
  if (state.selection.ranges.length !== 1 || !state.selection.main.empty) return null;
  const pos = state.selection.main.head;
  const line = state.doc.lineAt(pos);
  if (pos !== line.to) return null;

  const item = LIST_ITEM.exec(line.text);
  if (item) {
    const [, indent, bullet, number, delimiter, gap, task, rest] = item;
    if (rest.trim() === '') {
      return { changes: { from: line.from, to: line.to, insert: '' }, selection: EditorSelection.cursor(line.from) };
    }
    const marker = number !== undefined ? `${Number(number) + 1}${delimiter}` : bullet;
    const insert = `\n${indent}${marker}${gap}${task ? '[ ] ' : ''}`;
    return { changes: { from: pos, insert }, selection: EditorSelection.cursor(pos + insert.length), scrollIntoView: true };
  }

  const quote = QUOTE_LINE.exec(line.text);
  if (quote) {
    const [, marker, rest] = quote;
    if (rest.trim() === '') {
      return { changes: { from: line.from, to: line.to, insert: '' }, selection: EditorSelection.cursor(line.from) };
    }
    const insert = `\n${marker}`;
    return { changes: { from: pos, insert }, selection: EditorSelection.cursor(pos + insert.length), scrollIntoView: true };
  }
  return null;
}
