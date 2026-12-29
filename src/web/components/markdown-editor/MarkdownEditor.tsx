// File: src/web/components/markdown-editor/MarkdownEditor.tsx
//
// Markdown input for documents, card descriptions and comments: the CodeMirror
// editor in CodeMirrorEditor.tsx. It is bundled with the app rather than loaded
// when a form opens, so the field never starts as a plain textarea and then
// jumps when the editor replaces it.

import type React from 'react';
import CodeMirrorEditor from './CodeMirrorEditor.js';

export interface MarkdownEditorProps {
  value: string;
  onChange: (value: string) => void;
  /** Accessible name. Also used for the toolbar's name. */
  label: string;
  /** id of a visible label element; preferred over `label` for the field's name when given. */
  labelledBy?: string;
  /** id for the editable element, so a `<label htmlFor>` can point at it. */
  editorId?: string;
  placeholder?: string;
  minHeight?: string;
  maxHeight?: string;
  autoFocus?: boolean;
  /** Mod+Enter, e.g. post a comment. */
  onSubmit?: () => void;
  /** Fewer toolbar buttons, for comments. */
  compact?: boolean;
  /** Files are uploading. A form around the editor already waits; other save buttons should too. */
  onUploadingChange?: (uploading: boolean) => void;
}

export const MarkdownEditor: React.FC<MarkdownEditorProps> = CodeMirrorEditor;
