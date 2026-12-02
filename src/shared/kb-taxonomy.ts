// File: src/shared/kb-taxonomy.ts
//
// Canonical subject kinds and relation families for the knowledge base
// (docs/design/kb-quality-layer.md, sections 1 and 2). People and agents keep
// writing free-text types and relation labels; every subject also gets one of
// a small set of kinds, and every relation one of a small set of families, so
// filters, graph colours, health checks and agent retrieval have a stable
// vocabulary. This module is the only place the mapping lives: the startup
// backfill and every write path call it, so they cannot disagree.

export const KB_ENTITY_KINDS = [
  'person',
  'organization',
  'project',
  'product',
  'component',
  'datastore',
  'host',
  'environment',
  'address',
  'document',
  'other',
] as const;
export type KbEntityKind = typeof KB_ENTITY_KINDS[number];

export const KB_RELATION_FAMILIES = [
  'structure',
  'dependency',
  'deployment',
  'data',
  'network',
  'ownership',
  'governance',
  'monitoring',
  'social',
  'related',
] as const;
export type KbRelationFamily = typeof KB_RELATION_FAMILIES[number];

export function isKbEntityKind(value: unknown): value is KbEntityKind {
  return typeof value === 'string' && (KB_ENTITY_KINDS as readonly string[]).includes(value);
}

export function isKbRelationFamily(value: unknown): value is KbRelationFamily {
  return typeof value === 'string' && (KB_RELATION_FAMILIES as readonly string[]).includes(value);
}

/** "Container Registry", "container-registry" and "container_registry" are one word. */
export function normalizeVocabulary(value: string | null | undefined): string {
  return (value ?? '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
}

function tokens(value: string): string[] {
  return normalizeVocabulary(value).split('_').filter(Boolean);
}

// Exact free-text types seen in real knowledge bases, then whole-word cues
// for the rest. Checked in order: the first kind with a matching word wins.
const KIND_BY_TYPE: Record<string, KbEntityKind> = {
  person: 'person',
  software_project: 'project',
  project: 'project',
  product_area: 'product',
  product_surface: 'product',
  website: 'product',
  software_component: 'component',
  runtime_component: 'component',
  service: 'component',
  system: 'component',
  container_registry: 'component',
  datastore: 'datastore',
  database: 'datastore',
  server: 'host',
  device: 'host',
  deployment_environment: 'environment',
  ip_address: 'address',
  email: 'address',
  governance_document: 'document',
  custom: 'other',
  pet: 'other',
};

const KIND_WORDS: Array<[KbEntityKind, string[]]> = [
  ['address', ['ip', 'ipv4', 'ipv6', 'address', 'domain', 'hostname', 'url', 'email', 'dns', 'subnet']],
  ['datastore', ['datastore', 'database', 'db', 'store', 'storage', 'bucket', 'cache', 'redis', 'postgres', 'postgresql', 'mysql', 'sqlite', 'volume', 'table']],
  ['host', ['server', 'host', 'device', 'machine', 'vm', 'node', 'router', 'nas', 'laptop', 'desktop', 'computer', 'appliance']],
  ['environment', ['environment', 'env', 'cluster', 'stage', 'staging', 'production', 'region']],
  ['document', ['document', 'doc', 'policy', 'spec', 'specification', 'guide', 'runbook', 'adr', 'manual', 'contract']],
  ['person', ['person', 'user', 'contact', 'engineer', 'developer', 'human', 'customer']],
  ['organization', ['organization', 'organisation', 'org', 'company', 'team', 'vendor', 'supplier', 'client']],
  ['project', ['project', 'repo', 'repository', 'initiative', 'programme', 'program']],
  ['product', ['product', 'website', 'site', 'feature', 'area', 'surface', 'course', 'app']],
  ['component', ['component', 'service', 'system', 'api', 'module', 'library', 'registry', 'queue', 'worker', 'runtime', 'daemon', 'container', 'function', 'job', 'tool']],
];

/** The canonical kind for a free-text subject type; `other` when nothing fits. */
export function kindForType(type: string | null | undefined): KbEntityKind {
  const normalized = normalizeVocabulary(type);
  if (!normalized) return 'other';
  if (KIND_BY_TYPE[normalized]) return KIND_BY_TYPE[normalized];
  const words = tokens(normalized);
  for (const [kind, cues] of KIND_WORDS) {
    if (words.some((word) => cues.includes(word))) return kind;
  }
  return 'other';
}

const FAMILY_BY_LABEL: Record<string, KbRelationFamily> = {
  has_component: 'structure',
  has_product_area: 'structure',
  has_product_surface: 'structure',
  has_runtime: 'structure',
  implements: 'structure',
  implemented_in: 'structure',
  uses: 'dependency',
  uses_datastore: 'dependency',
  integrates: 'dependency',
  calls_via_relative_api: 'dependency',
  dispatches_execution_to: 'dependency',
  executes_python_with: 'dependency',
  pulls_images_from: 'dependency',
  pulls_from: 'dependency',
  authenticated_by: 'dependency',
  authorized_by: 'dependency',
  provides_interface_for: 'dependency',
  offers_remote_authoring_for: 'dependency',
  publishes_output_via: 'dependency',
  depends_on: 'dependency',
  runs_on: 'deployment',
  runs: 'deployment',
  deployed_to: 'deployment',
  deployed_on: 'deployment',
  hosts: 'deployment',
  persists_to: 'data',
  stores_content_in: 'data',
  stores_assets_in: 'data',
  stores_media_in: 'data',
  connected_to: 'network',
  has_ip: 'network',
  source_at: 'network',
  owns: 'ownership',
  owned_by: 'ownership',
  manages: 'ownership',
  has_pet: 'ownership',
  governed_by: 'governance',
  monitors: 'monitoring',
  spouse: 'social',
  complements: 'related',
  relates_to: 'related',
};

const FAMILY_WORDS: Array<[KbRelationFamily, string[]]> = [
  ['network', ['ip', 'connected', 'connects', 'routes', 'resolves', 'listens', 'network', 'dns', 'port', 'address']],
  ['ownership', ['owns', 'owned', 'owner', 'manages', 'managed', 'maintains', 'maintained', 'responsible', 'pet']],
  ['social', ['spouse', 'partner', 'friend', 'parent', 'child', 'sibling', 'colleague', 'reports', 'married']],
  ['governance', ['governed', 'governs', 'complies', 'policy', 'approved', 'regulated', 'licensed']],
  ['monitoring', ['monitors', 'monitored', 'alerts', 'observes', 'watches', 'checks']],
  ['deployment', ['runs', 'run', 'deployed', 'deploys', 'hosts', 'hosted', 'installed', 'scheduled']],
  ['data', ['stores', 'stored', 'persists', 'persisted', 'writes', 'reads', 'backs', 'backup', 'archives', 'syncs', 'replicates']],
  ['structure', ['has', 'contains', 'includes', 'part', 'implements', 'implemented', 'component', 'member']],
  ['dependency', ['uses', 'depends', 'calls', 'integrates', 'pulls', 'pushes', 'authenticated', 'authorized', 'requires', 'dispatches', 'executes', 'provides', 'publishes', 'consumes', 'sends', 'via', 'offers']],
];

/** The canonical family for a free-text relation label; `related` when nothing fits. */
export function familyForLabel(label: string | null | undefined): KbRelationFamily {
  const normalized = normalizeVocabulary(label);
  if (!normalized) return 'related';
  if (FAMILY_BY_LABEL[normalized]) return FAMILY_BY_LABEL[normalized];
  const words = tokens(normalized);
  for (const [family, cues] of FAMILY_WORDS) {
    if (words.some((word) => cues.includes(word))) return family;
  }
  return 'related';
}

/** "datastore" becomes "Datastore": a kind as people read and filter on it. */
export function kindLabel(kind: string | null | undefined): string {
  const value = kind || 'other';
  return value.charAt(0).toUpperCase() + value.slice(1);
}
