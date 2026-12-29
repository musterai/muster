// File: src/web/components/markdown-editor/AttachmentUploadContext.tsx
//
// The project that files added in any Markdown editor belong to. A context, so
// editors deep inside dialogs need no extra prop. Without one, an editor only
// takes text.
import { createContext } from 'react';

export const AttachmentProjectContext = createContext<string | null>(null);
