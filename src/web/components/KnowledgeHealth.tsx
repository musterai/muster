// File: src/web/components/KnowledgeHealth.tsx
//
// The Health table of the Knowledge Home (docs/design/kb-quality-layer.md
// section 6): each weak spot in scope with the fix next to it. Merging
// subjects and marking them "not a duplicate" are people's decisions, so
// they live here rather than with agents.

import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, CircleAlert, GitMerge, Link2, Tag, Trash2 } from 'lucide-react';
import { knowledgeApi } from '../knowledge-api.js';
import { KB_ENTITY_KINDS, kindLabel, type KbEntityKind } from '../../shared/kb-taxonomy.js';
import type { KBHealthEntityRef, KBKnowledgeHealth, KBReadScopeInput } from '../types.js';

import { rememberedCache } from '../remembered.js';

export const HEALTH_LIST_LIMIT = 10;

/** Shown at once the next time this scope's Health opens, while a fresh copy loads. */
const rememberedHealth = rememberedCache<KBKnowledgeHealth>();

export interface KnowledgeHealthProps {
  scope: KBReadScopeInput | null;
  /** Changes when the overview's health counts change elsewhere (an answer edited in its panel); reloads the lists. */
  reloadKey?: string;
  /** Show which knowledge base each item is in (a project scope spans several). */
  showKnowledgeBase: boolean;
  onOpenFact: (factId: string) => void;
  onOpenEntity: (entity: KBHealthEntityRef) => void;
  /** Something changed: counts and tables elsewhere need a refresh. */
  onChanged: () => void;
}

/** Total weak spots, for the tab label. */
export function healthProblemCount(totals: KBKnowledgeHealth['totals'] | undefined): number | null {
  if (!totals) return null;
  return Object.values(totals).reduce((sum, value) => sum + Number(value || 0), 0);
}

function Section({ id, title, explanation, count, shown, children }: {
  id: string; title: string; explanation: string; count: number; shown: number; children: React.ReactNode;
}) {
  if (count === 0) return null;
  return (
    <section className="muster-panel p-3 sm:p-4" aria-labelledby={id}>
      <h3 id={id} className="text-sm font-semibold muster-text-primary">{title} <span className="muster-text-muted">({count})</span></h3>
      <p className="mt-1 text-xs muster-text-muted">{explanation}</p>
      <ul className="mt-3 divide-y divide-muster-border">{children}</ul>
      {count > shown && <p className="mt-2 text-xs muster-text-muted">Showing {shown} of {count}. Fix these and the next ones appear.</p>}
    </section>
  );
}

function KbTag({ show, name }: { show: boolean; name: string }) {
  return show ? <span className="muster-chip ml-2 align-middle">{name}</span> : null;
}

export function KnowledgeHealth({ scope, reloadKey, showKnowledgeBase, onOpenFact, onOpenEntity, onChanged }: KnowledgeHealthProps) {
  const scopeKey = scope ? `${scope.kb_id ?? ''}:${scope.project_id ?? ''}` : '';
  const [health, setHealth] = useState<KBKnowledgeHealth | null>(() => rememberedHealth.get(scopeKey) ?? null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [kinds, setKinds] = useState<Record<string, KbEntityKind | ''>>({});

  const load = useCallback(async (signal?: AbortSignal) => {
    if (!scope) return;
    setLoading(true);
    setError(null);
    try {
      const fresh = await knowledgeApi.getKnowledgeHealth(scope, { limit: HEALTH_LIST_LIMIT }, signal);
      setHealth(fresh);
      rememberedHealth.set(scopeKey, fresh);
    } catch (err) {
      if (signal?.aborted) return;
      setError(err instanceof Error ? err.message : 'Health could not be loaded.');
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scopeKey]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load, reloadKey]);

  const act = async (key: string, action: () => Promise<unknown>) => {
    setBusy(key);
    setActionError(null);
    try {
      await action();
      setConfirming(null);
      await load();
      onChanged();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'That did not work.');
    } finally {
      setBusy(null);
    }
  };

  if (!scope) return null;
  if (error && !health) {
    return (
      <div role="alert" className="muster-panel py-10 text-center text-sm muster-text-danger">
        {error}
        <button type="button" onClick={() => void load()} className="muster-btn muster-btn-secondary mt-3 text-xs">Retry</button>
      </div>
    );
  }
  if (!health) return <div className="py-12 text-center text-sm muster-text-muted" role="status">Checking the knowledge…</div>;

  const total = healthProblemCount(health.totals) ?? 0;
  const entityName = (entity: KBHealthEntityRef) => (
    <button type="button" className="font-semibold muster-text-primary hover:underline" onClick={() => onOpenEntity(entity)}>{entity.name}</button>
  );

  return (
    <div className="space-y-3" aria-busy={loading}>
      {actionError && <p role="alert" className="flex items-center gap-1.5 text-xs muster-text-danger"><CircleAlert className="h-3.5 w-3.5" />{actionError}</p>}
      {total === 0 && (
        <div className="muster-panel flex flex-col items-center py-10 text-center">
          <CheckCircle2 className="h-8 w-8 muster-text-success" aria-hidden="true" />
          <p className="mt-2 text-sm font-medium muster-text-primary">Nothing to fix</p>
          <p className="mt-1 text-xs muster-text-muted">Every answer has a subject and a source, every subject has a kind and is used, and no duplicates were found.</p>
        </div>
      )}

      <Section id="health-duplicates" title="Possible duplicate subjects" count={health.duplicate_entities.count} shown={health.duplicate_entities.items.length}
        explanation="These subjects have the same name or identifier. Merge them if they are the same thing: answers and connections move to the one you keep.">
        {health.duplicate_entities.items.map(({ entities: [a, b], match, mergeable }) => {
          const key = `dup:${a.id}:${b.id}`;
          return (
            <li key={key} className="flex flex-col gap-2 py-2 text-xs sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                {entityName(a)}<KbTag show={showKnowledgeBase || !mergeable} name={a.knowledge_base.name} />
                <span className="muster-text-muted"> and </span>
                {entityName(b)}<KbTag show={showKnowledgeBase || !mergeable} name={b.knowledge_base.name} />
                <span className="muster-text-muted"> · same {match}{mergeable ? '' : ' · different knowledge bases, so they cannot be merged'}</span>
              </div>
              <div className="flex shrink-0 flex-wrap gap-2">
                {mergeable && !confirming?.startsWith(key) && (
                  <>
                    <button type="button" className="muster-btn muster-btn-secondary text-xs" aria-label={`Keep ${a.name} and merge ${b.name} into it`} disabled={busy !== null} onClick={() => setConfirming(`${key}:a`)}><GitMerge className="h-3.5 w-3.5" />Keep {a.name}</button>
                    <button type="button" className="muster-btn muster-btn-secondary text-xs" aria-label={`Keep ${b.name} and merge ${a.name} into it`} disabled={busy !== null} onClick={() => setConfirming(`${key}:b`)}><GitMerge className="h-3.5 w-3.5" />Keep {b.name}</button>
                  </>
                )}
                {(confirming === `${key}:a` || confirming === `${key}:b`) && (() => {
                  const [keep, merge] = confirming === `${key}:a` ? [a, b] : [b, a];
                  return (
                    <span role="group" aria-label="Confirm merge" className="flex flex-wrap items-center gap-2">
                      <span className="muster-text-secondary">Merge {merge.name} into {keep.name}? This cannot be undone.</span>
                      <button type="button" className="muster-btn muster-btn-primary text-xs" disabled={busy !== null} onClick={() => void act(key, () => knowledgeApi.mergeEntities(keep.id, merge.id))}>Merge</button>
                      <button type="button" className="muster-btn muster-btn-secondary text-xs" onClick={() => setConfirming(null)}>Cancel</button>
                    </span>
                  );
                })()}
                {!confirming?.startsWith(key) && <button type="button" className="muster-btn muster-btn-ghost text-xs" aria-label={`${a.name} and ${b.name} are not a duplicate`} disabled={busy !== null} onClick={() => void act(key, () => knowledgeApi.dismissDuplicate(a.id, b.id))}>Not a duplicate</button>}
              </div>
            </li>
          );
        })}
      </Section>

      <Section id="health-unattached" title="Answers not about any subject" count={health.unattached_facts.count} shown={health.unattached_facts.items.length}
        explanation="Attach each answer to what it is about, so it shows up with that subject.">
        {health.unattached_facts.items.map(({ fact, suggestions }) => (
          <li key={fact.id} className="flex flex-col gap-2 py-2 text-xs sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0"><button type="button" className="font-semibold muster-text-primary hover:underline" onClick={() => onOpenFact(fact.id)}>{fact.title}</button><KbTag show={showKnowledgeBase} name={fact.knowledge_base.name} /></div>
            <div className="flex shrink-0 flex-wrap gap-2">
              {suggestions.map((entity) => (
                <button key={entity.id} type="button" className="muster-btn muster-btn-secondary text-xs" disabled={busy !== null} onClick={() => void act(`attach:${fact.id}`, () => knowledgeApi.updateFact(fact.id, { entity_id: entity.id }))}>
                  <Link2 className="h-3.5 w-3.5" />Attach to {entity.name}
                </button>
              ))}
              {suggestions.length === 0 && <button type="button" className="muster-btn muster-btn-ghost text-xs" onClick={() => onOpenFact(fact.id)}>Open to choose a subject</button>}
            </div>
          </li>
        ))}
      </Section>

      <Section id="health-unsourced" title="Answers that cite no source" count={health.unsourced_facts.count} shown={health.unsourced_facts.items.length}
        explanation="Add what each answer is based on (a card, document, commit, web page or what someone saw), so people can check it.">
        {health.unsourced_facts.items.map(({ fact }) => (
          <li key={fact.id} className="flex items-center justify-between gap-2 py-2 text-xs">
            <div className="min-w-0"><button type="button" className="font-semibold muster-text-primary hover:underline" onClick={() => onOpenFact(fact.id)}>{fact.title}</button><KbTag show={showKnowledgeBase} name={fact.knowledge_base.name} /></div>
            <button type="button" className="muster-btn muster-btn-secondary shrink-0 text-xs" aria-label={`Add a source to ${fact.title}`} onClick={() => onOpenFact(fact.id)}><Link2 className="h-3.5 w-3.5" />Add a source</button>
          </li>
        ))}
      </Section>

      <Section id="health-unclassified" title="Subjects with no kind" count={health.unclassified_entities.count} shown={health.unclassified_entities.items.length}
        explanation="Choose what kind of thing each subject is, so it can be filtered and grouped.">
        {health.unclassified_entities.items.map(({ entity }) => {
          const chosen = kinds[entity.id] ?? '';
          return (
            <li key={entity.id} className="flex flex-col gap-2 py-2 text-xs sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">{entityName(entity)}<KbTag show={showKnowledgeBase} name={entity.knowledge_base.name} />{entity.type && <span className="muster-text-muted"> · {entity.type}</span>}</div>
              <div className="flex shrink-0 items-center gap-2">
                <label htmlFor={`health-kind-${entity.id}`} className="sr-only">Kind for {entity.name}</label>
                <select id={`health-kind-${entity.id}`} className="muster-input text-xs" value={chosen} onChange={(e) => setKinds((current) => ({ ...current, [entity.id]: e.target.value as KbEntityKind | '' }))}>
                  <option value="">Choose a kind</option>
                  {KB_ENTITY_KINDS.filter((kind) => kind !== 'other').map((kind) => <option key={kind} value={kind}>{kindLabel(kind)}</option>)}
                </select>
                <button type="button" className="muster-btn muster-btn-secondary text-xs" aria-label={`Save the kind of ${entity.name}`} disabled={!chosen || busy !== null} onClick={() => void act(`kind:${entity.id}`, () => knowledgeApi.updateEntity(entity.id, { kind: chosen }))}><Tag className="h-3.5 w-3.5" />Save</button>
              </div>
            </li>
          );
        })}
      </Section>

      <Section id="health-orphans" title="Unused subjects" count={health.orphan_entities.count} shown={health.orphan_entities.items.length}
        explanation="No answers are about these subjects and nothing connects to them. Add an answer about one, or remove it.">
        {health.orphan_entities.items.map(({ entity }) => {
          const key = `remove:${entity.id}`;
          return (
            <li key={entity.id} className="flex flex-col gap-2 py-2 text-xs sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">{entityName(entity)}<KbTag show={showKnowledgeBase} name={entity.knowledge_base.name} /><span className="muster-text-muted"> · {kindLabel(entity.kind)}</span></div>
              {confirming === key ? (
                <span role="group" aria-label="Confirm removal" className="flex flex-wrap items-center gap-2">
                  <span className="muster-text-secondary">Remove {entity.name}?</span>
                  <button type="button" className="muster-btn muster-btn-danger-soft text-xs" disabled={busy !== null} onClick={() => void act(key, () => knowledgeApi.deleteEntity(entity.id))}>Remove</button>
                  <button type="button" className="muster-btn muster-btn-secondary text-xs" onClick={() => setConfirming(null)}>Cancel</button>
                </span>
              ) : (
                <div className="flex shrink-0 gap-2">
                  <button type="button" className="muster-btn muster-btn-ghost text-xs" aria-label={`Open ${entity.name}`} onClick={() => onOpenEntity(entity)}>Open</button>
                  <button type="button" className="muster-btn muster-btn-secondary text-xs" aria-label={`Remove ${entity.name}`} disabled={busy !== null} onClick={() => setConfirming(key)}><Trash2 className="h-3.5 w-3.5" />Remove</button>
                </div>
              )}
            </li>
          );
        })}
      </Section>

      <Section id="health-labels" title="Connection labels that say the same thing" count={health.fragmented_relation_labels.count} shown={health.fragmented_relation_labels.items.length}
        explanation="Use one label for one meaning, so connections group together. The most used label is suggested.">
        {health.fragmented_relation_labels.items.map((group) => (
          <li key={`${group.knowledge_base.id}:${group.suggested_label}`} className="py-2 text-xs">
            <p className="muster-text-secondary">
              {group.labels.map((item) => `“${item.label}” (${item.count})`).join(', ')}
              <KbTag show={showKnowledgeBase} name={group.knowledge_base.name} />
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              {group.labels.filter((item) => item.label !== group.suggested_label).map((item) => {
                const key = `label:${group.knowledge_base.id}:${item.label}`;
                return confirming === key ? (
                  <span key={item.label} role="group" aria-label="Confirm rename" className="flex flex-wrap items-center gap-2">
                    <span className="muster-text-secondary">Rename {item.count === 1 ? 'the connection' : `all ${item.count} connections`} labelled “{item.label}” to “{group.suggested_label}”? This cannot be undone.</span>
                    <button type="button" className="muster-btn muster-btn-primary text-xs" disabled={busy !== null} onClick={() => void act(key, () => knowledgeApi.renameRelationLabel(group.knowledge_base.id, item.label, group.suggested_label))}>Rename</button>
                    <button type="button" className="muster-btn muster-btn-secondary text-xs" onClick={() => setConfirming(null)}>Cancel</button>
                  </span>
                ) : (
                  <button key={item.label} type="button" className="muster-btn muster-btn-secondary text-xs" disabled={busy !== null} onClick={() => setConfirming(key)}>
                    <Tag className="h-3.5 w-3.5" />Rename “{item.label}” to “{group.suggested_label}”
                  </button>
                );
              })}
            </div>
          </li>
        ))}
      </Section>
    </div>
  );
}
