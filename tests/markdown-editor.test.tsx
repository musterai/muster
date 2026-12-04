// @vitest-environment jsdom
// The CodeMirror markdown editor: it mirrors an outside value without echoing
// it back as an edit, reports typing, runs toolbar commands and previews.
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EditorView } from '@codemirror/view';
import { EditorSelection } from '@codemirror/state';
import CodeMirrorEditor from '../src/web/components/markdown-editor/CodeMirrorEditor.js';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

function render(props: Partial<React.ComponentProps<typeof CodeMirrorEditor>> & { value: string; onChange: (v: string) => void }) {
  act(() => {
    root.render(<CodeMirrorEditor label="Description" {...props} />);
  });
}

const view = () => EditorView.findFromDOM(container.querySelector('.cm-editor') as HTMLElement)!;
const content = () => container.querySelector<HTMLElement>('.cm-content')!;
const tool = (name: string) => container.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('CodeMirrorEditor', () => {
  it('is a named, spell-checked, multi-line text box', () => {
    render({ value: '', onChange: vi.fn() });
    expect(content().getAttribute('role')).toBe('textbox');
    expect(content().getAttribute('aria-label')).toBe('Description');
    expect(content().getAttribute('aria-multiline')).toBe('true');
    expect(content().getAttribute('spellcheck')).toBe('true');
    expect(container.querySelector('[role="toolbar"]')?.getAttribute('aria-label')).toBe('Description formatting');
  });

  it('does not take focus when it appears, only when asked to', () => {
    render({ value: '', onChange: vi.fn() });
    expect(document.activeElement).not.toBe(content());
    act(() => root.unmount());
    root = createRoot(container);
    render({ value: '', onChange: vi.fn(), autoFocus: true });
    expect(document.activeElement).toBe(content());
  });

  it('mirrors a new value from outside without reporting it as an edit', () => {
    const onChange = vi.fn();
    render({ value: 'first', onChange });
    render({ value: 'second', onChange });
    expect(view().state.doc.toString()).toBe('second');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('reports edits', () => {
    const onChange = vi.fn();
    render({ value: 'hello', onChange });
    act(() => view().dispatch({ changes: { from: 5, insert: ' world' } }));
    expect(onChange).toHaveBeenLastCalledWith('hello world');
  });

  it('applies toolbar formatting to the selection', () => {
    const onChange = vi.fn();
    render({ value: 'make this bold', onChange });
    act(() => view().dispatch({ selection: EditorSelection.single(5, 9) }));
    act(() => tool('Bold').click());
    expect(onChange).toHaveBeenLastCalledWith('make **this** bold');

    act(() => tool('Checklist').click());
    expect(onChange).toHaveBeenLastCalledWith('- [ ] make **this** bold');
  });

  it('shows fewer tools when compact', () => {
    render({ value: '', onChange: vi.fn(), compact: true });
    expect(tool('Bold')).not.toBeNull();
    expect(tool('Heading')).toBeNull();
  });

  it('previews the rendered markdown and goes back to writing', () => {
    render({ value: '# Title\n\n**bold**', onChange: vi.fn() });
    const toggle = () => Array.from(container.querySelectorAll('button')).find((b) => b.getAttribute('aria-pressed') !== null)!;
    act(() => toggle().click());
    expect(container.querySelector('.muster-md-preview h1')?.textContent).toBe('Title');
    expect(container.querySelector('.muster-md-preview strong')?.textContent).toBe('bold');
    expect(toggle().getAttribute('aria-pressed')).toBe('true');
    act(() => toggle().click());
    expect(container.querySelector('.muster-md-preview')).toBeNull();
  });
});
