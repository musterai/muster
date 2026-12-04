// File: src/web/components/markdown-editor/MarkdownEditor.tsx
//
// Markdown input for documents, card descriptions and comments. The CodeMirror
// editor lives in a lazily loaded chunk (vendor-editor, ~100 KiB gzip), so this
// wrapper stays tiny: until the chunk arrives, and if it ever fails to load,
// the field is a plain textarea with the same name, value and placeholder.

import React, { Suspense, lazy, useRef } from 'react';

export interface MarkdownEditorProps {
  value: string;
  onChange: (value: string) => void;
  /** Accessible name. Also used for the toolbar's name. */
  label: string;
  /** id of a visible label element; preferred over `label` for the field's name when given. */
  labelledBy?: string;
  /** id for the editable element, so a `<label htmlFor>` can point at the fallback textarea. */
  editorId?: string;
  placeholder?: string;
  minHeight?: string;
  maxHeight?: string;
  autoFocus?: boolean;
  /** Mod+Enter, e.g. post a comment. */
  onSubmit?: () => void;
  /** Fewer toolbar buttons, for comments. */
  compact?: boolean;
}

const loadEditor = () => import('./CodeMirrorEditor.js');
const CodeMirrorEditor = lazy(loadEditor);

/** Start fetching the editor before it is shown, e.g. when a drawer opens. */
export function preloadMarkdownEditor(): void {
  void loadEditor().catch(() => {});
}

const Fallback: React.FC<MarkdownEditorProps & { onFocusChange?: (focused: boolean) => void }> = ({
  value, onChange, label, labelledBy, editorId, placeholder, minHeight = '6rem', autoFocus, onSubmit, onFocusChange,
}) => (
  <textarea
    onFocus={() => onFocusChange?.(true)}
    onBlur={() => onFocusChange?.(false)}
    id={editorId}
    value={value}
    onChange={(e) => onChange(e.target.value)}
    onKeyDown={(e) => {
      if (onSubmit && e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        onSubmit();
      }
    }}
    aria-label={labelledBy ? undefined : label}
    aria-labelledby={labelledBy}
    placeholder={placeholder}
    autoFocus={autoFocus}
    style={{ minHeight }}
    className="muster-input text-xs p-3 leading-relaxed w-full resize-y"
  />
);

/** Falls back to the textarea if the editor chunk cannot be fetched. */
class LoadBoundary extends React.Component<{ fallback: React.ReactNode; children: React.ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? this.props.fallback : this.props.children; }
}

export const MarkdownEditor: React.FC<MarkdownEditorProps> = (props) => {
  // Someone typing in the stand-in textarea when the editor arrives keeps the focus.
  const fallbackFocused = useRef(false);
  const fallback = <Fallback {...props} onFocusChange={(focused) => { fallbackFocused.current = focused; }} />;
  return (
    <LoadBoundary fallback={fallback}>
      <Suspense fallback={fallback}>
        <CodeMirrorEditor {...props} autoFocus={props.autoFocus || fallbackFocused.current} />
      </Suspense>
    </LoadBoundary>
  );
};
