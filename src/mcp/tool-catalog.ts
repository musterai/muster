// File: src/mcp/tool-catalog.ts
//
// What MCP clients see in tools/list: a one-line description per tool plus
// behaviour hints. Agents choose tools from this text alone, so say what the
// tool does, what it returns and how it relates to its neighbours. The
// permission boundary refuses to register a tool that has no entry here.

export interface McpToolCatalogEntry {
  description: string;
  /** Only reads state. */
  readOnly?: boolean;
  /** Removes data or identities that cannot be restored through the API. */
  destructive?: boolean;
}

const read = (description: string): McpToolCatalogEntry => ({ description, readOnly: true });
const write = (description: string): McpToolCatalogEntry => ({ description });
const destroy = (description: string): McpToolCatalogEntry => ({ description, destructive: true });

export const MCP_TOOL_CATALOG: Record<string, McpToolCatalogEntry> = {
  // ── Projects ──
  list_projects: read('List the projects you can see. Start here to find a project_id.'),
  create_project: write('Create a project. A project gets a key prefix used in card keys such as MUS-12.'),
  get_project_summary: read('Get one project with its number of boards, cards and cards not yet done.'),
  update_project: write('Rename a project or change its description.'),
  delete_project: destroy('Permanently delete a project with all its boards, cards and documents.'),

  // ── Boards and columns ──
  list_boards: read('List the boards in a project.'),
  create_board: write('Create a board. Use template "simple" or "standard", or pass your own columns with workflow roles.'),
  update_board: write('Rename a board.'),
  delete_board: destroy('Permanently delete a board with its columns and cards.'),
  get_board: read('Get a board with its columns (id, name, workflow_role, wip_limit) and up to 50 of its cards. Use the column ids with move_card.'),
  create_column: write('Add a column to a board. workflow_role is one of backlog, ready, active, review, terminal.'),
  update_column: write('Change a column: name, WIP limit, position or workflow role. Changing the role of a column with cards needs confirm_impact: true.'),
  move_column: write('Move a column to another position on its board.'),
  delete_column: destroy('Delete a column. Refused while it holds active cards; archived cards in it are deleted with it.'),

  // ── Cards ──
  list_cards: read('List cards, filtered by board, project, column, assignee or label. Paged: pass the returned cursor for the next page.'),
  search_cards: read('Find cards in a project whose title contains the query (case-insensitive).'),
  create_card: write('Create a card in a column. Returns the card with its key (e.g. MUS-12) and web URL.'),
  get_card: read('Get one card by key (e.g. MUS-12) or id, with comments, assignees, labels, links and work links.'),
  update_card: write('Change a card\'s title, description, priority, due date or epic flag. To change its column use move_card.'),
  move_card: write('Move a card to another column (target_column_id) and/or position. The server enforces WIP limits and open blockers.'),
  claim_card: write('Claim a card for an agent: assigns it and starts a work lease (default 10 minutes, renewed by heartbeat). Then call move_card to start work.'),
  assign_card: write('Add an agent or user as assignee of a card.'),
  unassign_card: write('Remove an assignee from a card.'),
  add_comment: write('Add a comment to a card. Use it to log progress, decisions, blockers and test results.'),
  update_comment: write('Edit the text of one of your comments.'),
  delete_comment: destroy('Delete one of your comments.'),
  add_label: write('Attach an existing label (label_id from list_labels) to a card.'),
  remove_label: write('Remove a label from a card.'),
  archive_card: write('Archive a card. It disappears from the board but stays retrievable with list_cards archived: true.'),
  delete_card: destroy('Permanently delete a card with its comments and links.'),
  link_document_to_card: write('Link a document to a card.'),
  unlink_document_from_card: write('Remove the link between a document and a card.'),
  link_card: write('Relate two cards: blocks, blocked_by, relates_to, duplicates, parent_of or child_of. Open blockers stop a card from entering an active lane.'),
  unlink_card: write('Remove a relation between two cards (link_id from get_card).'),
  add_work_link: write('Attach a branch, pull request, commit or pipeline URL to a card. Do this before moving a card to review.'),
  remove_work_link: write('Remove a work link from a card.'),
  list_work_links: read('List the branches, pull requests, commits and pipelines attached to a card.'),
  create_label: write('Create a label on a board.'),
  list_labels: read('List the labels defined on a board.'),

  // ── Documents ──
  list_documents: read('List the documents in a project, optionally by status or parent document.'),
  create_document: write('Create a Markdown document (spec, design, notes) in a project. It starts as a draft.'),
  get_document: read('Get a document\'s content, the latest version or a specific version.'),
  update_document: write('Save a new version of a document. Add a change_summary so reviewers see what changed.'),
  set_document_status: write('Move a document to in_review or approved. Pass the version you reviewed as expected_version.'),
  get_document_history: read('List the versions of a document with their change summaries.'),
  delete_document: destroy('Permanently delete a document and its version history.'),

  // ── Agents ──
  register_agent: write('Register this agent, or re-activate an existing one by passing its agent_id. Returns the id to use as agent_id in later calls.'),
  update_agent: write('Change an agent\'s name, capabilities or status.'),
  unregister_agent: destroy('Remove an agent identity.'),
  heartbeat: write('Mark an agent as active and renew its card claims. Call it every few minutes while working.'),
  list_agents: read('List the registered agents with their status and last activity. Check here for your existing identity before registering.'),

  // ── Activity and knowledge ──
  get_activity: read('Get the activity log of a project, optionally for one entity.'),
  list_knowledge_bases: read('List knowledge bases, optionally only those linked to a project.'),
  get_knowledge_overview: read('Summarise the knowledge in scope: fact counts and the most common categories and entities. A good first call before searching.'),
  list_knowledge: read('Browse facts in a knowledge base, filtered by text, category or entity.'),
  list_kb_entities: read('List the entities (services, hosts, people, concepts) in a knowledge base.'),
  get_entity_context: read('Get an entity with its facts and its neighbourhood in the knowledge graph.'),
  list_kb_relations: read('List the relations around an entity in the knowledge graph.'),
  create_knowledge_base: write('Create a knowledge base, global or linked to projects.'),
  link_knowledge_base: write('Link a knowledge base to a project.'),
  search_knowledge: read('Search facts and entities by meaningful terms or a question. Use this before planning work.'),
  get_entity_knowledge: read('Get the facts about one entity, found by id, identifier (host, IP, email) or name.'),
  get_gained_knowledge: read('Get the full content of one fact (fact_id from a list or search result).'),
  add_gained_knowledge: write('Record a fact you learned (a constraint, gotcha or decision), optionally about an entity.'),
  upsert_kb_entity: write('Create an entity, or update the one with the same identifier or name.'),
  update_gained_knowledge: write('Edit a fact.'),
  update_kb_entity: write('Edit an entity.'),
  add_kb_relation: write('Relate two entities in the knowledge graph, for example "depends_on".'),

  // ── Roles (workspace administration) ──
  list_roles: read('List the roles of a workspace with their permissions.'),
  get_role: read('Get one role with its permissions.'),
  create_role: write('Create a role. You can only grant permissions you hold yourself.'),
  update_role: write('Change a role. You can only grant permissions you hold yourself.'),
  delete_role: destroy('Delete a custom role.'),
  clone_role: write('Copy a role under a new key.'),
};
