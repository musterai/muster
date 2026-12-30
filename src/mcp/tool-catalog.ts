// File: src/mcp/tool-catalog.ts
//
// What MCP clients see in tools/list: a one-line description per tool plus
// behaviour hints. Agents choose tools from this text alone, so say what the
// tool does, what it returns and how it relates to its neighbours, in as few
// words as that takes: the whole list is sent on every connection. The
// permission boundary refuses to register a tool that has no entry here.
//
// The tool tables in README.md and AGENTS.md are generated from this file
// (npx tsx scripts/generate-tool-docs.ts); tests/tool-docs.test.ts fails
// when they drift.

export interface McpToolCatalogEntry {
  description: string;
  /** Only reads state. */
  readOnly?: boolean;
  /** Removes data or identities that cannot be restored through the API. */
  destructive?: boolean;
}

export interface McpToolSection {
  title: string;
  tools: Record<string, McpToolCatalogEntry>;
}

const read = (description: string): McpToolCatalogEntry => ({ description, readOnly: true });
const write = (description: string): McpToolCatalogEntry => ({ description });
const destroy = (description: string): McpToolCatalogEntry => ({ description, destructive: true });

export const MCP_TOOL_SECTIONS: readonly McpToolSection[] = [
  {
    title: 'Projects',
    tools: {
      list_projects: read('List the projects you can see. Start here to find a project_id.'),
      create_project: write('Create a project. Its key prefix appears in card keys such as MUS-12.'),
      get_project_summary: read('Get a project with its board, card and open-card counts.'),
      update_project: write('Rename a project or change its description.'),
      delete_project: destroy('Permanently delete a project with all its boards, cards and documents.'),
    },
  },
  {
    title: 'Boards and columns',
    tools: {
      list_boards: read('List the boards in a project.'),
      create_board: write('Create a board from template "simple" or "standard", or from your own columns with workflow roles.'),
      update_board: write('Rename a board, or turn its agent lane rules (design gate, review evidence, no self-review) on or off.'),
      delete_board: destroy('Permanently delete a board with its columns and cards.'),
      get_board: read('Get a board with its columns (id, name, workflow_role, wip_limit) and a page of its cards (card_page has the cursor for more).'),
      create_column: write('Add a column to a board. workflow_role: backlog, ready, active, review or terminal.'),
      update_column: write('Change a column\'s name, WIP limit, position or workflow role. Changing the role of a column with cards needs confirm_impact: true.'),
      move_column: write('Move a column to another position on its board.'),
      delete_column: destroy('Delete a column. Refused while it holds active cards; its archived cards are deleted.'),
    },
  },
  {
    title: 'Cards, labels and comments',
    tools: {
      list_cards: read('List cards by board, project, column, assignee or label, each with column_name and column_role. Paged.'),
      search_cards: read('Find cards in a project by title substring (case-insensitive).'),
      create_card: write('Create a card in a column. Returns it with its key (e.g. MUS-12) and web_url.'),
      get_card: read('Get a card by key or id with its column_name/column_role, assignees, labels, links, work links and newest comments (comment_count; page older ones with comments_cursor). Write tools return the card without comments.'),
      update_card: write('Change a card\'s title, description, priority, due date or epic flag. Use move_card to change its column.'),
      move_card: write('Move a card to another column and/or position. Moving it into an active lane claims it; review, ready and backlog end the claim. WIP limits, blockers, claims and the agent lane rules are enforced.'),
      claim_card: write('Claim a card: assigns the agent and starts a work lease (default 10 minutes, renewed by heartbeat). Then move_card it to next_active_lane.'),
      release_claim: write('End your claim on a card without moving it (moving it to review, ready or backlog already does). Assignees stay.'),
      assign_card: write('Add an agent or user as assignee.'),
      unassign_card: write('Remove an assignee.'),
      add_comment: write('Comment on a card: progress, decisions, blockers, test results.'),
      update_comment: write('Edit one of your comments.'),
      delete_comment: destroy('Delete one of your comments.'),
      add_label: write('Attach a label (label_id from list_labels) to a card.'),
      remove_label: write('Remove a label from a card.'),
      archive_card: write('Archive a card. Hidden from the board; list_cards archived: true still finds it.'),
      delete_card: destroy('Permanently delete a card with its comments and links.'),
      link_document_to_card: write('Link a document to a card. Until the document is approved, agents cannot start or finish the card.'),
      unlink_document_from_card: write('Unlink a document from a card.'),
      link_card: write('Relate two cards: blocks, blocked_by, relates_to, duplicates, parent_of or child_of. Open blockers keep a card out of active lanes.'),
      unlink_card: write('Remove a card relation (link_id from get_card).'),
      add_work_link: write('Attach a branch, pull request, commit or pipeline URL to a card. Do this before moving it to review. For a branch or commit that is not pushed anywhere, use provider "local" with its name in external_ref and no url.'),
      remove_work_link: write('Remove a work link from a card.'),
      list_work_links: read('List the work links (branches, PRs, commits, pipelines) on a card.'),
      create_label: write('Create a label on a board.'),
      list_labels: read('List the labels on a board.'),
    },
  },
  {
    title: 'Images',
    tools: {
      create_attachment_upload: write('Add an image, such as a screenshot of your work, to a comment, card or document. Returns a curl command that uploads the file (once, within 10 minutes) and the Markdown to put in the text.'),
      get_attachment: read('Look at an image linked in a card, comment or document (/api/v1/attachments/...). Images too large to show, and AVIF, come back as a 10-minute download_url.'),
      delete_attachment: destroy('Delete an image you uploaded, everywhere it is shown. Use it at once when an image shows a secret.'),
    },
  },
  {
    title: 'Documents',
    tools: {
      list_documents: read('List a project\'s documents, optionally by status or parent.'),
      create_document: write('Create a Markdown document (spec, design, notes) as a draft. Pass card_id to link it to the card it designs.'),
      get_document: read('Get a document\'s content: the latest or a given version.'),
      update_document: write('Save a new version of a document. Pass expected_version to refuse overwriting someone else\'s newer edit; change_summary helps reviewers.'),
      set_document_status: write('Move a document to in_review or approved. Pass the version you reviewed as expected_version.'),
      get_document_history: read('List a document\'s versions with their change summaries.'),
      delete_document: destroy('Permanently delete a document and its versions.'),
    },
  },
  {
    title: 'Agents',
    tools: {
      register_agent: write('Register this agent, or re-activate an existing one by passing its agent_id. Returns the id to use as agent_id.'),
      update_agent: write('Change an agent\'s name, capabilities or status.'),
      unregister_agent: destroy('Remove an agent identity.'),
      heartbeat: write('Mark an agent active and renew its card claims. Call every few minutes while working or holding a claim.'),
      my_work: read('What you owe: cards you hold and what each lacks, cards with a new comment for you, cards waiting for a design approval, your documents not yet approved. Call at session start and after each card.'),
      list_agents: read('List agents with status and last activity. Look for your existing identity here before registering.'),
    },
  },
  {
    title: 'Activity',
    tools: {
      get_activity: read('Get a project\'s activity log, optionally for one entity.'),
    },
  },
  {
    title: 'Knowledge base',
    tools: {
      list_knowledge_bases: read('List knowledge bases, optionally those linked to a project.'),
      get_knowledge_overview: read('Summarise the knowledge in scope: fact counts, health counts, top categories and entities. A good first call.'),
      get_knowledge_health: read('List the weak spots in scope (facts with no subject or no source, unclassified or unused subjects, duplicate subjects, labels that say the same thing), each with the action that fixes it.'),
      list_knowledge: read('Browse facts by text, category, entity or kind; confirmed, sourced facts rank first and superseded ones are left out unless asked for.'),
      list_kb_entities: read('List the entities in a knowledge base, each with a canonical kind (person, project, component, host, ...) and its free-text type.'),
      get_entity_context: read('Get an entity with its facts and its knowledge-graph neighbourhood.'),
      list_kb_relations: read('List the relations around an entity.'),
      create_knowledge_base: write('Create a knowledge base, global or linked to projects.'),
      link_knowledge_base: write('Link a knowledge base to a project.'),
      search_knowledge: read('Search facts and entities by terms or a question. Use before planning work.'),
      get_entity_knowledge: read('Get the facts about one entity, by id, identifier (host, IP, email) or name.'),
      get_gained_knowledge: read('Get the full content of one fact (fact_id from a list or search).'),
      add_gained_knowledge: write('Record a fact you learned (constraint, gotcha, decision), optionally about an entity. Cite its sources so people can check it. An exact repeat returns the existing fact as duplicate_of; similar titles come back as duplicate_candidates.'),
      upsert_kb_entity: write('Create an entity, or update the one with the same identifier or name. Its kind is derived from type unless given. Subjects that may be the same thing come back as duplicate_candidates.'),
      update_gained_knowledge: write('Edit a fact.'),
      confirm_knowledge: write('Confirm a fact is still true, optionally citing what you checked. Confirmed facts, recent ones most, rank higher; facts never expire by age.'),
      supersede_knowledge: write('Mark a fact as replaced by a newer one in the same knowledge base. The old fact is kept but left out of answers.'),
      delete_gained_knowledge: destroy('Permanently delete a fact with its sources. For a fact that was replaced, use supersede_knowledge instead, which keeps it.'),
      add_knowledge_source: write('Cite what a fact is based on: a card, document, work link, commit, URL or a written observation.'),
      remove_knowledge_source: write('Remove a cited source from a fact.'),
      update_kb_entity: write('Edit an entity.'),
      add_kb_relation: write('Relate two entities with a label such as "runs_on"; its family (deployment, dependency, ...) is derived unless given.'),
      rename_kb_relation_label: write('Rename every relation in a knowledge base from one label to another, for labels that say the same thing.'),
      merge_kb_entities: write('For people: merge a duplicate subject into another in the same knowledge base. Agents are refused; report duplicates instead.'),
      dismiss_duplicate: write('For people: mark two subjects as not a duplicate. Agents are refused.'),
    },
  },
  {
    title: 'Roles (workspace administration)',
    tools: {
      list_roles: read('Admin: list a workspace\'s roles and their permissions.'),
      get_role: read('Admin: get a role and its permissions.'),
      create_role: write('Admin: create a role. You can only grant permissions you hold.'),
      update_role: write('Admin: change a role. You can only grant permissions you hold.'),
      delete_role: destroy('Admin: delete a custom role.'),
      clone_role: write('Admin: copy a role under a new key.'),
    },
  },
];

export const MCP_TOOL_CATALOG: Record<string, McpToolCatalogEntry> = Object.fromEntries(
  MCP_TOOL_SECTIONS.flatMap((section) => Object.entries(section.tools)),
);
