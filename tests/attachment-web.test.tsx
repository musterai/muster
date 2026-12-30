// @vitest-environment jsdom
// Attachments in the web UI below a real browser: where a finished upload's
// link lands, the editor's upload states, and how links render. Pasting,
// loading and the viewer are covered in scripts/browser-ui-test.ts.
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UploadOptions } from '../src/web/attachment-upload.js';
import CodeMirrorEditor from '../src/web/components/markdown-editor/CodeMirrorEditor.js';
import { AttachmentProjectContext } from '../src/web/components/markdown-editor/AttachmentUploadContext.js';
import { attachmentMarkdown } from '../src/shared/attachments.js';
import { finishUpload, startUpload, uploadPositions } from '../src/web/components/markdown-editor/upload-positions.js';
import { renderMarkdown } from '../src/web/markdown.js';
import type { UploadedAttachment } from '../src/shared/attachments.js';

const URL_A = '/api/v1/attachments/01MB1XA98FAK3W5HNAYRA50ANQ/a.png';
const saved: UploadedAttachment = { id: '01MB1XA98FAK3W5HNAYRA50ANQ', filename: 'a.png', mime_type: 'image/png', size_bytes: 1, url: URL_A };

type Pending = { options: UploadOptions; resolve: (value: UploadedAttachment) => void; reject: (error: Error) => void };
const pending: Pending[] = [];
vi.mock('../src/web/attachment-upload.js', () => ({
  uploadAttachment: (_project: string, _file: File, options: UploadOptions) => new Promise((resolve, reject) => {
    pending.push({ options, resolve, reject });
    options.signal.addEventListener('abort', () => reject(new DOMException('cancelled', 'AbortError')));
  }),
}));

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

describe('upload positions', () => {
  const at = (doc: string, pos: number) => {
    const state = EditorState.create({ doc, extensions: [uploadPositions] });
    return state.update({ effects: startUpload.of({ id: 'u', pos }) }).state;
  };

  it('moves with text typed before it and after it', () => {
    let state = at('one two', 4);
    state = state.update({ changes: { from: 0, insert: 'zero ' } }).state;
    state = state.update({ changes: { from: state.doc.length, insert: ' three' } }).state;
    expect(state.update(finishUpload(state, 'u', '![a](x)')).state.doc.toString()).toBe('zero one ![a](x)two three');
  });

  it('keeps two images at one place apart, and survives the text being replaced', () => {
    let state = at('', 0);
    state = state.update({ effects: startUpload.of({ id: 'v', pos: 0 }) }).state;
    state = state.update(finishUpload(state, 'u', '![a](x)')).state;
    expect(state.update(finishUpload(state, 'v', '![b](y)')).state.doc.toString()).toBe('![a](x) ![b](y)');
    state = at('long text', 9);
    state = state.update({ changes: { from: 0, to: 9, insert: 'x' } }).state;
    expect(state.update(finishUpload(state, 'u', '![a](x)')).state.doc.toString()).toBe('x ![a](x)');
  });

  it('writes names that cannot break out of the link', () => {
    expect(attachmentMarkdown('a](javascript:x) [b.png', URL_A)).toBe(`![a\\](javascript:x) \\[b](${URL_A})`);
    const host = document.createElement('div');
    host.innerHTML = renderMarkdown(attachmentMarkdown('a](javascript:x) [b.png', URL_A));
    expect(host.querySelector('a')).toBeNull();
    expect(host.querySelector('img')?.getAttribute('src')).toBe(URL_A);
  });
});

describe('rendering attachment links', () => {
  const img = (markdown: string) => {
    const host = document.createElement('div');
    host.innerHTML = renderMarkdown(markdown);
    return host.querySelector('img')!;
  };

  it('makes an uploaded image a labelled button', () => {
    const element = img(`![Login page](${URL_A})`);
    expect(element.className).toBe('muster-attachment');
    expect(element.getAttribute('role')).toBe('button');
    expect(element.getAttribute('tabindex')).toBe('0');
    expect(element.getAttribute('aria-label')).toBe('View image: Login page');
  });

  it('leaves linked and other images alone', () => {
    expect(img(`[![x](${URL_A})](https://example.com)`).hasAttribute('role')).toBe(false);
    expect(img('![x](/logo.png)').className).toBe('');
  });
});

describe('uploading in the editor', () => {
  let container: HTMLDivElement;
  let root: Root;
  const onChange = vi.fn();
  const onSubmit = vi.fn((event: React.FormEvent) => event.preventDefault());
  const onUploadingChange = vi.fn();

  const render = (project: string | null = 'p') => act(() => root.render(
    <AttachmentProjectContext.Provider value={project}>
      <form onSubmit={onSubmit}>
        <CodeMirrorEditor label="Comment" value="" onChange={onChange} onUploadingChange={onUploadingChange} />
      </form>
    </AttachmentProjectContext.Provider>,
  ));
  const pick = (...names: string[]) => act(() => {
    const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input, 'files', { configurable: true, value: names.map((name) => new File(['x'], name)) });
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  const submit = () => act(() => { container.querySelector('form')!.requestSubmit(); });
  const text = () => EditorView.findFromDOM(container.querySelector('.cm-editor') as HTMLElement)!.state.doc.toString();

  beforeEach(() => {
    pending.length = 0;
    vi.clearAllMocks();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('holds the form until the link is in the text', async () => {
    render();
    pick('a.png');
    expect(onUploadingChange).toHaveBeenLastCalledWith(true);
    act(() => pending[0].options.onProgress(0.4));
    expect(container.querySelector('progress')?.value).toBe(40);
    submit();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(container.textContent).toContain('Wait until the upload is finished');

    await act(async () => pending[0].resolve(saved));
    expect(text()).toBe(`![a](${URL_A})`);
    expect(onChange).toHaveBeenLastCalledWith(`![a](${URL_A})`);
    expect(onUploadingChange).toHaveBeenLastCalledWith(false);
    submit();
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('shows why an upload failed, without holding the form', async () => {
    render();
    pick('a.png');
    await act(async () => pending[0].reject(new Error('Images can be at most 20 MB.')));
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('at most 20 MB');
    submit();
    expect(onSubmit).toHaveBeenCalledTimes(1);
    act(() => container.querySelector<HTMLButtonElement>('button[aria-label="Dismiss message about a.png"]')!.click());
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it('cancels one upload and keeps the other', async () => {
    render();
    pick('a.png', 'b.png');
    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Cancel upload of a.png"]')!.click());
    await act(async () => pending[1].resolve(saved));
    expect(text()).toBe(`![b](${URL_A})`);
  });

  it('stops uploading when the editor closes', () => {
    render();
    pick('a.png');
    act(() => root.render(null));
    expect(pending[0].options.signal.aborted).toBe(true);
    expect(onUploadingChange).toHaveBeenLastCalledWith(false);
  });

  it('offers no upload outside a project', () => {
    render(null);
    expect(container.querySelector('button[aria-label="Add image"]')).toBeNull();
  });
});
