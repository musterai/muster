// File: src/web/components/markdown-editor/CodeMirrorEditor.tsx
//
// The CodeMirror 6 editor behind MarkdownEditor. Markdown stays plain text:
// the editor only highlights it, so what agents write over MCP and what people
// type round-trip byte for byte.

import React, { useEffect, useRef, useState } from 'react';
import { Annotation, EditorState, type TransactionSpec } from '@codemirror/state';
import { EditorView, keymap, placeholder as placeholderExtension } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { Language, defineLanguageFacet, syntaxHighlighting } from '@codemirror/language';
import { GFM, parser as markdownParser } from '@lezer/markdown';
import { tagHighlighter, tags } from '@lezer/highlight';
import {
  Bold, Code, Eye, Heading2, ImagePlus, Italic, Link2, List, ListChecks, ListOrdered, Pencil, Quote, Strikethrough,
} from 'lucide-react';
import { IMAGE_EXTENSIONS } from '../../../shared/attachments.js';
import { renderMarkdown } from '../../markdown.js';
import { continueMarkup, insertLink, toggleInline, toggleLineFormat, type LineFormat } from './markdown-commands.js';
import type { MarkdownEditorProps } from './MarkdownEditor.js';
import { UploadStatus } from './UploadStatus.js';
import { uploadPositions } from './upload-positions.js';
import { useAttachmentUploads } from './useAttachmentUploads.js';
import './markdown-editor.css';

/** CommonMark plus GitHub tables, task lists, strikethrough and autolinks. */
const markdownLanguage = new Language(defineLanguageFacet(), markdownParser.configure(GFM), [], 'markdown');

/** Token classes styled in markdown-editor.css from the theme's own variables. */
const markdownHighlighter = tagHighlighter([
  { tag: tags.heading, class: 'md-heading' },
  { tag: tags.strong, class: 'md-strong' },
  { tag: tags.emphasis, class: 'md-emphasis' },
  { tag: tags.strikethrough, class: 'md-strike' },
  { tag: tags.link, class: 'md-link' },
  { tag: tags.url, class: 'md-url' },
  { tag: tags.monospace, class: 'md-code' },
  { tag: tags.quote, class: 'md-quote' },
  { tag: tags.processingInstruction, class: 'md-mark' },
  { tag: tags.atom, class: 'md-mark' },
  { tag: tags.labelName, class: 'md-label' },
  { tag: tags.contentSeparator, class: 'md-mark' },
  { tag: tags.comment, class: 'md-comment' },
]);

/** Marks a dispatch that only mirrors the `value` prop, so it is not echoed back as an edit. */
const External = Annotation.define<boolean>();

type Command = (state: EditorState) => TransactionSpec | null;

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
const mod = isMac ? '⌘' : 'Ctrl+';

const INLINE_TOOLS: Array<{ label: string; shortcut?: string; Icon: React.ElementType; run: Command; compact?: boolean }> = [
  { label: 'Bold', shortcut: `${mod}B`, Icon: Bold, run: (s) => toggleInline(s, '**'), compact: true },
  { label: 'Italic', shortcut: `${mod}I`, Icon: Italic, run: (s) => toggleInline(s, '_'), compact: true },
  { label: 'Strikethrough', Icon: Strikethrough, run: (s) => toggleInline(s, '~~') },
  { label: 'Inline code', shortcut: `${mod}E`, Icon: Code, run: (s) => toggleInline(s, '`'), compact: true },
  { label: 'Link', shortcut: `${mod}K`, Icon: Link2, run: insertLink, compact: true },
];

const BLOCK_TOOLS: Array<{ label: string; Icon: React.ElementType; format: LineFormat; compact?: boolean }> = [
  { label: 'Heading', Icon: Heading2, format: 'heading' },
  { label: 'Bulleted list', Icon: List, format: 'bullet', compact: true },
  { label: 'Numbered list', Icon: ListOrdered, format: 'ordered' },
  { label: 'Checklist', Icon: ListChecks, format: 'task', compact: true },
  { label: 'Quote', Icon: Quote, format: 'quote' },
];

export default function CodeMirrorEditor({
  value,
  onChange,
  label,
  labelledBy,
  placeholder,
  minHeight = '6rem',
  maxHeight = '24rem',
  autoFocus = false,
  onSubmit,
  compact = false,
  editorId,
  onUploadingChange,
}: MarkdownEditorProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  const onSubmitRef = useRef(onSubmit);
  onChangeRef.current = onChange;
  onSubmitRef.current = onSubmit;
  const [mode, setMode] = useState<'write' | 'preview'>('write');
  const uploads = useAttachmentUploads(viewRef, rootRef, onUploadingChange);
  const uploadsRef = useRef(uploads);
  uploadsRef.current = uploads;

  // Create the view once; props that change later reach it through refs or the sync effect below.
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const runInView = (command: Command) => (view: EditorView) => {
      const spec = command(view.state);
      if (!spec) return false;
      view.dispatch(view.state.update(spec, { userEvent: 'input' }));
      return true;
    };
    const view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc: value,
        extensions: [
          history(),
          keymap.of([
            { key: 'Enter', run: runInView(continueMarkup) },
            { key: 'Mod-b', run: runInView((s) => toggleInline(s, '**')) },
            { key: 'Mod-i', run: runInView((s) => toggleInline(s, '_')) },
            { key: 'Mod-e', run: runInView((s) => toggleInline(s, '`')) },
            { key: 'Mod-k', run: runInView(insertLink) },
            {
              key: 'Mod-Enter',
              run: () => {
                if (!onSubmitRef.current) return false;
                onSubmitRef.current();
                return true;
              },
            },
            ...defaultKeymap,
            ...historyKeymap,
          ]),
          markdownLanguage,
          syntaxHighlighting(markdownHighlighter),
          EditorView.lineWrapping,
          uploadPositions,
          EditorView.domEventHandlers({
            paste: (event) => {
              const data = event.clipboardData;
              // Spreadsheets and word processors add a picture of the copied text: keep the text.
              if (!uploadsRef.current.enabled || !data?.files.length || data.getData('text/plain')) return false;
              uploadsRef.current.addFiles(data.files);
              return true;
            },
            drop: (event, target) => {
              if (!uploadsRef.current.enabled || !event.dataTransfer?.files.length) return false;
              uploadsRef.current.addFiles(event.dataTransfer.files, target.posAtCoords({ x: event.clientX, y: event.clientY }) ?? undefined);
              return true;
            },
          }),
          placeholderExtension(placeholder ?? ''),
          EditorView.contentAttributes.of({
            ...(labelledBy ? { 'aria-labelledby': labelledBy } : { 'aria-label': label }),
            'aria-multiline': 'true',
            ...(editorId ? { id: editorId } : {}),
            spellcheck: 'true',
            autocorrect: 'on',
            autocapitalize: 'sentences',
          }),
          EditorView.updateListener.of((update) => {
            if (!update.docChanged) return;
            if (update.transactions.some((tr) => tr.annotation(External))) return;
            onChangeRef.current(update.state.doc.toString());
          }),
        ],
      }),
    });
    viewRef.current = view;
    if (autoFocus) view.focus();
    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- built once per mount by design
  }, []);

  // Mirror a value set from outside (reset after submit, another document) without echoing it back.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (current === value) return;
    view.dispatch({
      changes: { from: 0, to: current.length, insert: value },
      annotations: External.of(true),
    });
  }, [value]);

  // Back to writing from the preview: put the caret back where it was. Not on
  // mount, where focusing would pop up the keyboard on phones whenever a form
  // with an editor opens.
  const previousMode = useRef(mode);
  useEffect(() => {
    if (previousMode.current === mode) return;
    previousMode.current = mode;
    if (mode === 'write') viewRef.current?.focus();
  }, [mode]);

  const run = (command: Command) => {
    const view = viewRef.current;
    if (!view) return;
    const spec = command(view.state);
    if (spec) view.dispatch(view.state.update(spec, { userEvent: 'input' }));
    view.focus();
  };

  const inline = compact ? INLINE_TOOLS.filter((tool) => tool.compact) : INLINE_TOOLS;
  const blocks = compact ? BLOCK_TOOLS.filter((tool) => tool.compact) : BLOCK_TOOLS;

  return (
    <div ref={rootRef} className={`muster-md-editor${compact ? ' muster-md-editor-compact' : ''}`} data-mode={mode}>
      <div className="muster-md-toolbar" role="toolbar" aria-label={`${label} formatting`}>
        <div className="muster-md-tools" hidden={mode === 'preview'}>
          {inline.map(({ label: toolLabel, shortcut, Icon, run: command }) => (
            <button
              key={toolLabel}
              type="button"
              className="muster-md-tool"
              aria-label={toolLabel}
              title={shortcut ? `${toolLabel} (${shortcut})` : toolLabel}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => run(command)}
            >
              <Icon className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          ))}
          <span className="muster-md-divider" aria-hidden="true" />
          {blocks.map(({ label: toolLabel, Icon, format }) => (
            <button
              key={toolLabel}
              type="button"
              className="muster-md-tool"
              aria-label={toolLabel}
              title={toolLabel}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => run((s) => toggleLineFormat(s, format))}
            >
              <Icon className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          ))}
          {uploads.enabled && (
            <button
              type="button"
              className="muster-md-tool"
              aria-label="Add image"
              title="Add image (or paste or drop one)"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => fileInputRef.current?.click()}
            >
              <ImagePlus className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          )}
        </div>
        <button
          type="button"
          className="muster-md-mode"
          aria-pressed={mode === 'preview'}
          onClick={() => setMode(mode === 'write' ? 'preview' : 'write')}
        >
          {mode === 'write'
            ? <><Eye className="w-3.5 h-3.5" aria-hidden="true" /> Preview</>
            : <><Pencil className="w-3.5 h-3.5" aria-hidden="true" /> Write</>}
        </button>
      </div>
      <input
        ref={fileInputRef}
        type="file"
        hidden
        multiple
        accept={Object.keys(IMAGE_EXTENSIONS).join(',')}
        aria-label={`Images for ${label}`}
        onChange={(e) => {
          uploads.addFiles([...(e.target.files ?? [])]);
          e.target.value = ''; // So the same file can be picked again.
        }}
      />
      <UploadStatus items={uploads.items} submitHeld={uploads.submitHeld} onDismiss={uploads.dismiss} />
      <div
        ref={hostRef}
        className="muster-md-surface"
        hidden={mode === 'preview'}
        style={{ '--md-min-height': minHeight, '--md-max-height': maxHeight } as React.CSSProperties}
      />
      {mode === 'preview' && (
        <div
          className="muster-md-preview markdown-render text-xs muster-text-secondary leading-relaxed"
          style={{ minHeight, maxHeight }}
          dangerouslySetInnerHTML={{ __html: renderMarkdown(value, 'Nothing to preview.') }}
        />
      )}
    </div>
  );
}
