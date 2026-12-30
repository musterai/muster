// File: src/web/components/markdown-editor/UploadStatus.tsx
import type React from 'react';
import { AlertCircle, X } from 'lucide-react';
import type { UploadItem } from './useAttachmentUploads.js';

interface UploadStatusProps {
  items: UploadItem[];
  submitHeld: boolean;
  onDismiss: (id: string) => void;
}

/** The running and failed uploads of one editor, under its toolbar. */
export const UploadStatus: React.FC<UploadStatusProps> = ({ items, submitHeld, onDismiss }) => {
  if (items.length === 0) return null;
  return (
    <div className="muster-md-uploads">
      {submitHeld && <p role="status">Wait until the upload is finished, then submit again.</p>}
      <ul>
        {items.map(({ id, name, progress, error }) => (
          <li key={id} data-failed={error ? 'true' : undefined}>
            {error ? (
              <span role="alert" className="muster-md-upload-text">
                <AlertCircle className="w-3.5 h-3.5" aria-hidden="true" /> {name}: {error}
              </span>
            ) : (
              <>
                <span className="muster-md-upload-text">Uploading {name}</span>
                <progress aria-label={`Uploading ${name}`} max={100} value={Math.round(progress * 100)} />
              </>
            )}
            <button
              type="button"
              className="muster-md-tool"
              aria-label={error ? `Dismiss message about ${name}` : `Cancel upload of ${name}`}
              onClick={() => onDismiss(id)}
            >
              <X className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
};
