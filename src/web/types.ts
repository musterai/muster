// File: src/web/types.ts

// Types whose shape is identical on server and client come from the shared
// definitions so they cannot drift. Everything below is either web-only or
// a client view that intentionally differs from the server row type.
import type { UserPreferences } from '../shared/theme-preference.js';
import type {
  Card, CardAssignee, Label, DocumentSummary, CardWorkLink, LinkedCardSummary, KBFact, KBRelation, KBGraphNode, KBReadScopeSummary, KBFactBrowseSummary, KBEntityCandidate, KBEntityContextNode,
} from '../shared/types.js';

export type {
  Card, CardSummary, Column, CardAssignee, Label, DocumentSummary, CardWorkLinkKind, CardWorkLinkProvider, CardWorkLink, CreateCardWorkLink, StoredCardLinkType, CardLinkRelationType, LinkedCardSummary, Document, KnowledgeBase, KBFact, KBFactSummary, KBRelation, KBGraphNode, KBReadScopeInput, KBReadScopeSummary, KBIdentitySummary, KBEntityIdentitySummary, KBSourceSummary, KBFactBrowseSummary, KBFacetBucket, KBBoundedFacet, KBKnowledgeOverview, KBEntityListFilters, KBEntityReference, KBEntityContextOptions, KBEntitySummary, KBEntityCandidate, KBEntityContextNode, ApiToken, CreatedApiToken, KBFactSource, AddKBFactSource, KBFactSourceKind, KBFactStatus, KBKnowledgeHealth, KBHealthEntityRef, KBHealthFactRef, KBHealthFix, KBEntityMergeResult,
} from '../shared/types.js';

/** Outcome of a card move; a refusal carries the server's reason. */
export type MoveCardResult = { ok: true } | { ok: false; message: string };

export interface Project {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  key_prefix: string;
  card_seq: number;
  created_at: string;
  updated_at: string;
}

export interface Board {
  id: string;
  project_id: string;
  name: string;
  slug: string;
  created_at: string;
  updated_at: string;
  workflow_config_state?: 'configured' | 'needs_review';
  unclassified_column_ids?: string[];
}

export type ColumnWorkflowRole = 'backlog' | 'ready' | 'active' | 'review' | 'terminal';


export interface Agent {
  id: string;
  name: string;
  capabilities: string[];
  status: 'active' | 'idle' | 'offline';
  last_seen_at: string;
  created_at: string;
  operator_user_id?: string | null;
  role_id?: string | null;
  workspace_id?: string | null;
  /** Set when the agent was removed: kept so history still shows its name. */
  removed_at?: string | null;
}

/** A human workspace member — see the Agent/User split in DESIGN_LANGUAGE.md and design doc §4.1. */
export interface User {
  id: string;
  email: string | null;
  display_name: string;
  avatar_url: string | null;
  role_id: string;
  role_name: string;
  joined_at: string;
}

/** Places that genuinely accept either kind — assignees, comment authors, event actors. */
export type Principal = (User & { kind: 'user' }) | (Agent & { kind: 'agent' });

export interface PageInfo {
  limit: number;
  has_more: boolean;
  next_cursor: string | null;
}

export interface Page<T> {
  items: T[];
  page: PageInfo;
}

export interface CardDetails extends Card {
  assignees: CardAssignee[];
  labels: Label[];
  linked_documents: DocumentSummary[];
  linked_cards: LinkedCardSummary[];
  work_links: CardWorkLink[];
  epic_progress: { total: number; done: number } | null;
  next_active_lane?: {
    id: string;
    board_id: string;
    name: string;
    position: string;
    workflow_role: 'active';
  } | null;
  comments: {
    id: string;
    card_id: string;
    author_id: string;
    author_name?: string;
    author_kind?: 'user' | 'agent';
    content: string;
    created_at: string;
  }[];
}

export interface DocumentVersion {
  id: string;
  document_id: string;
  version: number;
  title: string;
  content: string;
  author_id: string | null;
  author_name?: string | null;
  change_summary: string | null;
  created_at: string;
}

export type DocumentVersionSummary = Omit<DocumentVersion, 'content'>;

export interface Event {
  id: string;
  project_id: string;
  entity_type: 'card' | 'column' | 'board' | 'document' | 'agent' | 'project' | 'knowledge_base';
  entity_id: string;

  action: string;
  actor_id: string | null;
  actor_name?: string | null;
  actor_kind?: 'user' | 'agent' | null;
  payload: any;
  created_at: string;
}

export interface ProjectSummary {
  project_id: string;
  name: string;
  description: string | null;
  board_count: number;
  card_count: number;
  not_done_card_count?: number;
  agent_count: number;
  active_agent_count: number;
  document_count: number;
}

export interface KBEntity {
  id: string;
  kb_id: string;
  name: string;
  type: string;
  /** Canonical kind; see src/shared/kb-taxonomy.ts. */
  kind?: string | null;
  identifier: string | null;
  metadata: any;
  created_at: string;
  updated_at: string;
}

export interface EntityKnowledgeResult {
  entity: KBEntity;
  facts: KBFact[];
  outgoing_relations: KBRelation[];
  incoming_relations: KBRelation[];
  page: Page<unknown>['page'];
}

export interface KBGraphLink {
  id: string;
  source: string;
  target: string;
  relation_type: string;
  description?: string | null;
}

/**
 * Limits and continuation hints returned by the bounded graph/context reads.
 *
 * The web client deliberately keeps this metadata alongside the graph rows so
 * a renderer cannot accidentally present a partial neighborhood as the whole
 * knowledge base.
 */
export interface KBGraphTruncation {
  truncated: boolean;
  node_limit: number;
  edge_limit: number;
  nodes_returned: number;
  edges_returned: number;
  expandable_entity_ids: string[];
}

export interface KBGraphFilters {
  kb_ids?: string[];
  entity_types?: string[];
  relation_types?: string[];
}

export interface KBGraphTree {
  nodes: KBGraphNode[];
  links: KBGraphLink[];
  page: Page<unknown>['page'];
  /** Context roots are optional for compatibility with the legacy graph read. */
  root_id?: string | null;
  /** Effective graph depth. A selected subject defaults to one hop. */
  depth?: number;
  /** API totals describe the scope, not only the rendered neighborhood. */
  total_nodes?: number;
  total_links?: number;
  truncation?: KBGraphTruncation;
  /** MUS-87 may call these rows edges; links remains the legacy UI name. */
  edges?: KBGraphLink[];
}

export interface KBBrowseFilters {
  /** Search terms; the REST parameter is `q`. */
  q?: string;
  query?: string;
  category?: string;
  entity_id?: string;
  entity_type?: string;
  attached?: boolean;
  has_source?: boolean;
}

export interface KBEntityContextEdge extends KBGraphLink {
  kb_id: string;
  created_at: string;
}

export interface KBEntityContext {
  scope: KBReadScopeSummary;
  root: KBEntityCandidate;
  facts: Page<KBFactBrowseSummary>;
  nodes: KBEntityContextNode[];
  edges: KBEntityContextEdge[];
  depth: number;
  truncation: KBGraphTruncation;
}

/** Response shape of GET /auth/me — the signed-in state of the current browser session. */
export interface AuthMe {
  authenticated: boolean;
  admitted: boolean;
  user: { id: string; email: string | null; display_name: string; avatar_url: string | null; status: string } | null;
  role: string | null;
  workspace: { id: string; name: string } | null;
  auth_mode: 'open' | 'enforced';
  /** Saved UI preferences; absent from anonymous responses. */
  preferences?: UserPreferences;
}

export interface Role {
  id: string;
  workspace_id: string;
  key: string;
  name: string;
  description: string | null;
  permissions: string[];
  is_system: number;
  rank: number;
}

export interface Invitation {
  id: string;
  workspace_id: string;
  email: string;
  role_id: string;
  expires_at: string;
  accepted_at: string | null;
  created_by: string | null;
  created_at: string;
}

export interface CreatedInvitation extends Invitation {
  token: string;
}

/** What the `muster login` device-approval screen shows before the user approves. */
export interface DeviceGrantInfo {
  user_code: string;
  workspace_name: string | null;
  principal_display_name: string | null;
  role_name: string | null;
}

/** What the MCP-native OAuth consent screen shows before the user picks an agent identity + role. */
export interface McpAuthorizeDetails {
  client_name: string;
  resource: string;
  agents: { id: string; name: string; role_id: string | null }[];
  roles: Pick<Role, 'id' | 'key' | 'name' | 'description' | 'permissions'>[];
  page: Page<unknown>['page'];
}

/** A privileged-action audit record (MUS-30) — security trail, never client-writable. */
export interface AuditRecord {
  id: string;
  workspace_id: string | null;
  actor_id: string | null;
  actor_kind: 'user' | 'agent' | null;
  action: string;
  target_type: string | null;
  target_id: string | null;
  payload: Record<string, unknown> | null;
  ip: string | null;
  created_at: string;
}

