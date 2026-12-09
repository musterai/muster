// File: src/web/components/KnowledgeFactTrust.tsx
//
// Confirmation, sources and supersession for one answer
// (docs/design/kb-quality-layer.md sections 3 and 4). Facts never expire by
// age: confirming one is a ranking signal, and replacing one is a deliberate
// act that keeps the old fact but leaves it out of answers.

import React, { useState } from 'react';
import { BadgeCheck, CircleAlert, ExternalLink, Link2, Plus, Replace, X } from 'lucide-react';
import { knowledgeApi } from '../knowledge-api.js';
import type { AddKBFactSource, KBFact, KBFactBrowseSummary, KBFactSource, KBFactSourceKind } from '../types.js';

const SOURCE_KINDS: Array<{ value: KBFactSourceKind; label: string; placeholder: string }> = [
  { value: 'url', label: 'Web page', placeholder: 'https://…' },
  { value: 'card', label: 'Card', placeholder: 'Card key, e.g. MUS-12' },
  { value: 'document', label: 'Document', placeholder: 'Document id' },
  { value: 'commit', label: 'Commit', placeholder: 'Commit SHA or URL' },
  { value: 'work_link', label: 'Branch or pull request', placeholder: 'https://…' },
  { value: 'observation', label: 'Observation', placeholder: 'What you saw, where and when' },
];

const KIND_LABEL = Object.fromEntries(SOURCE_KINDS.map((kind) => [kind.value, kind.label])) as Record<KBFactSourceKind, string>;

/** "today", "3 days ago", "4 months ago", "2 years ago". */
export function confirmedAgo(iso: string, now: Date = new Date()): string {
  const days = Math.max(0, Math.floor((now.getTime() - Date.parse(iso)) / 86_400_000));
  if (days === 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 31) return `${days} days ago`;
  const months = Math.floor(days / 30.44);
  if (months < 12) return months === 1 ? 'a month ago' : `${months} months ago`;
  const years = Math.floor(days / 365.25);
  return years === 1 ? 'a year ago' : `${years} years ago`;
}

function sourceHref(source: KBFactSource, projectSlug?: string | null): string | null {
  if (source.kind === 'url' || source.kind === 'work_link') return source.ref;
  if (source.kind === 'commit') return /^https?:\/\//.test(source.ref) ? source.ref : null;
  if (source.kind === 'card') return `/cards/${encodeURIComponent(source.label || source.ref)}`;
  if (source.kind === 'document' && projectSlug) return `/projects/${encodeURIComponent(projectSlug)}/docs/${encodeURIComponent(source.ref)}`;
  return null;
}

export interface KnowledgeFactTrustProps {
  /** The fact's detail, with its sources; null while it loads. */
  fact: KBFact | null;
  summary: KBFactBrowseSummary;
  /** Other active answers in the same knowledge base that could replace this one. */
  replacements: Array<{ id: string; title: string }>;
  projectSlug?: string | null;
  onChanged: (fact: KBFact) => void;
  onOpenFact: (id: string) => void;
}

export function KnowledgeFactTrust({ fact, summary, replacements, projectSlug, onChanged, onOpenFact }: KnowledgeFactTrustProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [addingSource, setAddingSource] = useState(false);
  const [sourceKind, setSourceKind] = useState<KBFactSourceKind>('url');
  const [sourceRef, setSourceRef] = useState('');
  const [sourceNote, setSourceNote] = useState('');
  const [replacementId, setReplacementId] = useState('');

  const lastConfirmed = fact?.last_confirmed_at ?? summary.last_confirmed_at;
  const confirmedCount = Number(fact?.confirmed_count ?? summary.confirmed_count ?? 0);
  const superseded = (fact?.status ?? summary.status) === 'superseded';
  const supersededBy = fact?.superseded_by ?? summary.superseded_by;
  const sources = fact?.sources ?? [];
  const kindInfo = SOURCE_KINDS.find((kind) => kind.value === sourceKind)!;

  const run = async (action: () => Promise<KBFact>) => {
    setBusy(true);
    setError(null);
    try {
      onChanged(await action());
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That did not work.');
      return false;
    } finally {
      setBusy(false);
    }
  };

  const handleAddSource = async (event: React.FormEvent) => {
    event.preventDefault();
    const source: AddKBFactSource = { kind: sourceKind, ref: sourceRef.trim(), ...(sourceNote.trim() ? { note: sourceNote.trim() } : {}) };
    if (!source.ref) return;
    if (await run(() => knowledgeApi.addKBFactSources(summary.id, [source]))) {
      setSourceRef('');
      setSourceNote('');
      setAddingSource(false);
    }
  };

  return (
    <section aria-label="Trust" className="space-y-3 border-t border-muster-border pt-3">
      {superseded ? (
        <div role="status" className="flex items-start gap-2 rounded-md border border-muster-border p-2 text-xs muster-text-warning">
          <Replace className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <div className="min-w-0">
            <p>Replaced by a newer answer, and left out of answers.</p>
            {supersededBy && <button type="button" className="muster-btn muster-btn-ghost mt-1 px-0 text-xs" onClick={() => onOpenFact(supersededBy)}>Open the newer answer</button>}
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className={`flex items-center gap-1.5 text-xs ${lastConfirmed ? 'muster-text-success' : 'muster-text-muted'}`}>
            <BadgeCheck className="h-3.5 w-3.5" />
            {lastConfirmed
              ? `Confirmed ${confirmedAgo(lastConfirmed)}${confirmedCount > 1 ? ` · ${confirmedCount} times` : ''}`
              : 'Never confirmed'}
          </p>
          <button type="button" className="muster-btn muster-btn-secondary text-xs" disabled={busy} onClick={() => void run(() => knowledgeApi.confirmKBFact(summary.id))}>
            <BadgeCheck className="h-3.5 w-3.5" />Confirm still true
          </button>
        </div>
      )}

      <div>
        <h4 className="text-xs font-semibold muster-text-primary">Sources ({sources.length})</h4>
        {sources.length === 0 ? (
          <p className="mt-1 text-xs muster-text-muted">No sources yet. Add what this is based on, so people can check it.</p>
        ) : (
          <ul className="mt-1 space-y-1.5">
            {sources.map((source) => {
              const href = sourceHref(source, projectSlug);
              const text = source.label || source.ref;
              return (
                <li key={source.id} className="flex items-start justify-between gap-2 text-xs">
                  <div className="min-w-0">
                    <span className="muster-text-muted">{KIND_LABEL[source.kind]}: </span>
                    {href
                      ? <a href={href} target={/^https?:/.test(href) ? '_blank' : undefined} rel="noreferrer" className="break-words muster-accent hover:underline">{text}{/^https?:/.test(href) && <ExternalLink className="ml-1 inline h-3 w-3" />}</a>
                      : <span className="break-words muster-text-secondary">{text}</span>}
                    {source.note && <p className="muster-text-muted">{source.note}</p>}
                  </div>
                  <button type="button" className="muster-btn muster-btn-icon muster-btn-ghost shrink-0" aria-label={`Remove source ${text}`} disabled={busy} onClick={() => void run(() => knowledgeApi.removeKBFactSource(summary.id, source.id))}>
                    <X className="h-3.5 w-3.5" />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {addingSource ? (
          <form onSubmit={handleAddSource} className="mt-2 space-y-2" aria-label="Add a source">
            <div>
              <label htmlFor="fact-source-kind" className="muster-label">Kind</label>
              <select id="fact-source-kind" className="muster-input text-xs" value={sourceKind} onChange={(e) => setSourceKind(e.target.value as KBFactSourceKind)}>
                {SOURCE_KINDS.map((kind) => <option key={kind.value} value={kind.value}>{kind.label}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="fact-source-ref" className="muster-label">{sourceKind === 'observation' ? 'Observation' : 'Reference'}</label>
              <input id="fact-source-ref" className="muster-input text-xs" value={sourceRef} placeholder={kindInfo.placeholder} onChange={(e) => setSourceRef(e.target.value)} required />
            </div>
            <div>
              <label htmlFor="fact-source-note" className="muster-label">Note (optional)</label>
              <input id="fact-source-note" className="muster-input text-xs" value={sourceNote} onChange={(e) => setSourceNote(e.target.value)} />
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" className="muster-btn muster-btn-secondary text-xs" onClick={() => setAddingSource(false)}>Cancel</button>
              <button type="submit" className="muster-btn muster-btn-primary text-xs" disabled={busy || !sourceRef.trim()}>Add source</button>
            </div>
          </form>
        ) : (
          <button type="button" className="muster-btn muster-btn-secondary mt-2 text-xs" onClick={() => setAddingSource(true)} disabled={!fact}>
            <Link2 className="h-3.5 w-3.5" />Add source
          </button>
        )}
      </div>

      {!superseded && replacements.length > 0 && (
        <details className="text-xs">
          <summary className="cursor-pointer muster-text-secondary">This is no longer true…</summary>
          <div className="mt-2 space-y-2">
            <label htmlFor="fact-replacement" className="muster-label">Replaced by</label>
            <select id="fact-replacement" className="muster-input text-xs" value={replacementId} onChange={(e) => setReplacementId(e.target.value)}>
              <option value="">Choose the answer that replaces it</option>
              {replacements.map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}
            </select>
            <p className="muster-text-muted">The old answer is kept, but left out of answers. Add the new answer first if it does not exist yet.</p>
            <button type="button" className="muster-btn muster-btn-secondary text-xs" disabled={busy || !replacementId} onClick={() => void run(() => knowledgeApi.supersedeKBFact(summary.id, replacementId))}>
              <Plus className="h-3.5 w-3.5" />Mark as replaced
            </button>
          </div>
        </details>
      )}

      {error && <p role="alert" className="flex items-center gap-1.5 text-xs muster-text-danger"><CircleAlert className="h-3.5 w-3.5" />{error}</p>}
    </section>
  );
}
