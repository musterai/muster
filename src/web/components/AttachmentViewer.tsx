// File: src/web/components/AttachmentViewer.tsx
//
// Opens an uploaded image at full size, wherever rendered Markdown shows it,
// and replaces images that no longer exist with a note. Mounted once: rendered
// Markdown is an HTML string without components of its own, so this listens on
// the document.
import React, { useEffect, useState } from 'react';
import { ExternalLink, Trash2, X } from 'lucide-react';
import { ATTACHMENT_PATH, attachmentIdOf } from '../../shared/attachments.js';
import { ApiError, api, getLocalProxyToken } from '../api.js';
import { AccessibleDialog } from './AccessibleDialog.js';

interface OpenImage { id: string; url: string; alt: string }

function attachmentImage(target: EventTarget | null): OpenImage | null {
  if (!(target instanceof HTMLImageElement) || !target.closest('.markdown-render')) return null;
  const url = target.getAttribute('src') ?? '';
  const id = attachmentIdOf(url);
  return id ? { id, url, alt: target.alt } : null;
}

function replaceWithNote(img: Element, text: string): void {
  const note = document.createElement('span');
  note.className = 'muster-attachment-missing';
  note.textContent = text;
  img.replaceWith(note);
}

export const AttachmentViewer: React.FC = () => {
  const [open, setOpen] = useState<OpenImage | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const show = (event: Event) => {
      const image = attachmentImage(event.target);
      // An image inside a link keeps doing what the link says.
      if (!image || (event.target as Element).closest('a')) return;
      event.preventDefault();
      setConfirming(false);
      setError(null);
      setOpen(image);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Enter' || event.key === ' ') show(event);
    };
    const onLoadError = (event: Event) => {
      const image = attachmentImage(event.target);
      if (!image) return;
      const img = event.target as HTMLImageElement;
      const localToken = getLocalProxyToken();
      fetch(image.url, { headers: localToken ? { Authorization: `Bearer ${localToken}` } : {} })
        .then((res) => replaceWithNote(img, res.status === 404 ? 'File removed' : 'Image could not be loaded'))
        .catch(() => replaceWithNote(img, 'Image could not be loaded'));
    };
    document.addEventListener('click', show);
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('error', onLoadError, true); // Load errors do not bubble.
    return () => {
      document.removeEventListener('click', show);
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('error', onLoadError, true);
    };
  }, []);

  if (!open) return null;

  const deleteFile = async () => {
    try {
      await api.deleteAttachment(open.id);
      document.querySelectorAll(`.markdown-render img[src^="${ATTACHMENT_PATH}/${open.id}"]`)
        .forEach((img) => replaceWithNote(img, 'File removed'));
      setOpen(null);
    } catch (err) {
      setConfirming(false);
      setError(err instanceof ApiError && err.status === 403
        ? 'Only the person who added this image, or a workspace admin, can delete it.'
        : 'The image could not be deleted. Try again.');
    }
  };

  return (
    <AccessibleDialog onClose={() => setOpen(null)} titleId="attachment-viewer-title" className="w-auto max-w-[min(95vw,72rem)] max-h-[95vh] overflow-y-auto mx-2 p-3 space-y-3 font-sans">
      <div className="flex items-center justify-between gap-3">
        <h2 id="attachment-viewer-title" className="text-sm font-bold muster-text-primary min-w-0 truncate">{open.alt || 'Image'}</h2>
        <button type="button" onClick={() => setOpen(null)} className="muster-btn muster-btn-icon muster-btn-ghost muster-touch-target" aria-label="Close image">
          <X className="w-4 h-4" aria-hidden="true" />
        </button>
      </div>
      <img src={open.url} alt={open.alt} className="max-w-full max-h-[75vh] mx-auto rounded" />
      {error && <p role="alert" className="text-xs text-danger-300">{error}</p>}
      <div className="flex flex-wrap items-center justify-end gap-2 text-xs">
        {confirming ? (
          <>
            <span className="muster-text-secondary">Delete this file everywhere it is used? This cannot be undone.</span>
            <button type="button" className="muster-btn muster-btn-secondary" onClick={() => setConfirming(false)}>Keep</button>
            <button type="button" className="muster-btn muster-btn-danger" onClick={deleteFile}>Delete file</button>
          </>
        ) : (
          <>
            <a href={open.url} target="_blank" rel="noopener noreferrer" className="muster-btn muster-btn-secondary">
              <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" /> Open original
            </a>
            <button type="button" className="muster-btn muster-btn-secondary" onClick={() => setConfirming(true)}>
              <Trash2 className="w-3.5 h-3.5" aria-hidden="true" /> Delete
            </button>
          </>
        )}
      </div>
    </AccessibleDialog>
  );
};
