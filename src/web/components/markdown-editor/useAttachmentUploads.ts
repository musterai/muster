// File: src/web/components/markdown-editor/useAttachmentUploads.ts
import { useContext, useEffect, useRef, useState, type RefObject } from 'react';
import type { EditorView } from '@codemirror/view';
import { attachmentMarkdown } from '../../../shared/attachments.js';
import { uploadAttachment } from '../../attachment-upload.js';
import { AttachmentProjectContext } from './AttachmentUploadContext.js';
import { endUpload, finishUpload, startUpload } from './upload-positions.js';

export interface UploadItem {
  id: string;
  name: string;
  /** 0 to 1. */
  progress: number;
  error: string | null;
}

let nextUploadId = 0;

/**
 * Uploads files for one editor and writes their links into its text. While an
 * upload runs, the form around the editor does not submit: the text would go
 * out without its image.
 */
export function useAttachmentUploads(
  viewRef: RefObject<EditorView | null>,
  rootRef: RefObject<HTMLElement | null>,
  onUploadingChange?: (uploading: boolean) => void,
) {
  const projectId = useContext(AttachmentProjectContext);
  const [items, setItems] = useState<UploadItem[]>([]);
  const [submitHeld, setSubmitHeld] = useState(false);
  const controllers = useRef(new Map<string, AbortController>());
  const uploading = items.some((item) => item.error === null);

  const patch = (id: string, change: Partial<UploadItem>) =>
    setItems((current) => current.map((item) => (item.id === id ? { ...item, ...change } : item)));
  const remove = (id: string) => setItems((current) => current.filter((item) => item.id !== id));

  const addFiles = (files: Iterable<File>, at?: number) => {
    const view = viewRef.current;
    if (!view || !projectId) return;
    for (const file of files) {
      const id = `upload-${nextUploadId += 1}`;
      const controller = new AbortController();
      controllers.current.set(id, controller);
      view.dispatch({ effects: startUpload.of({ id, pos: at ?? view.state.selection.main.to }) });
      setItems((current) => [...current, { id, name: file.name || 'image', progress: 0, error: null }]);
      uploadAttachment(projectId, file, { signal: controller.signal, onProgress: (progress) => patch(id, { progress }) })
        .then((saved) => {
          // The editor may be gone by now; the unused file is cleaned up later.
          if (viewRef.current !== view) return;
          view.dispatch(view.state.update(finishUpload(view.state, id, attachmentMarkdown(file.name, saved.url)), { userEvent: 'input' }));
          remove(id);
        })
        .catch((error: Error) => {
          if (viewRef.current !== view) return;
          view.dispatch({ effects: endUpload.of(id) });
          if (error.name === 'AbortError') remove(id);
          else patch(id, { error: error.message });
        })
        .finally(() => controllers.current.delete(id));
    }
  };

  /** Stops a running upload, or clears the message of a failed one. */
  const dismiss = (id: string) => {
    const running = controllers.current.get(id);
    if (running) running.abort();
    else remove(id);
  };

  useEffect(() => {
    const running = controllers.current;
    return () => running.forEach((controller) => controller.abort());
  }, []);

  // The cleanup also covers an editor closed halfway through an upload.
  useEffect(() => {
    if (!uploading) return;
    onUploadingChange?.(true);
    return () => onUploadingChange?.(false);
  }, [uploading, onUploadingChange]);

  useEffect(() => {
    if (!uploading) {
      setSubmitHeld(false);
      return;
    }
    const form = rootRef.current?.closest('form');
    if (!form) return;
    const hold = (event: Event) => {
      event.preventDefault();
      event.stopImmediatePropagation();
      setSubmitHeld(true);
    };
    form.addEventListener('submit', hold, true);
    return () => form.removeEventListener('submit', hold, true);
  }, [uploading, rootRef]);

  return { enabled: projectId !== null, items, uploading, submitHeld, addFiles, dismiss };
}
