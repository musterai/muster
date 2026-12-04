# Knowledge quality layer — design

> **Status:** Approved (version 2, 2026-12-02). Built in three parts: MUS-91, MUS-99, MUS-100 (all built)
> **Date:** 2026-12-02
> **Card:** MUS-91, child of the Knowledge Base epic MUS-84

## Goal

Make knowledge in Muster trustworthy enough to act on. A person or agent
reading a fact should see where it came from, when it was last confirmed,
and whether something newer replaced it. Confirmed knowledge should come
first in answers. A knowledge base should report its own weak spots (facts
nobody can trace, duplicates, loose subjects) and offer the fix next to each
one.

The approved epic design, "Knowledge Base Explore, Context Graph & Agent
Retrieval", set the direction in section 8 and asked for a follow-up design
review before changing persisted taxonomy or lifecycle fields. This is that
review.

## What the knowledge looks like today

Measured on muster.eriky.com on 2026-12-02:

| | Python Land | Home (global) | Generic knowledge (global) |
| :-- | --: | --: | --: |
| Facts | 25 | 21 | 27 |
| Facts not attached to a subject | 0 | 2 | 25 |
| Facts with a recorded author | 0 | 0 | 0 |
| Last changed | July | July | August |
| Subjects (entities) | 16 | 16 | 2 |
| Distinct subject types | 9 | 9 | 2 |
| Distinct fact categories | 12 | 9 | 9 |

- 57 relations use 38 different labels. Near-synonyms sit side by side:
  `deployed_to` and `deployed_on`, `runs` and `runs_on`, `implements` and
  `implemented_in`, `pulls_images_from` and `pulls_from`.
- Subject types are free text: `software_component`, `runtime_component`,
  `service` and `system` all describe software parts; `custom` and `pet` mean
  "something else".
- Categories mix topics and kinds of knowledge (`architecture` next to
  `database migration gotcha`).
- The same website is two subjects in two knowledge bases: "Python Land"
  (`software_project`) and "python.land" (`website`), both with identifier
  `python.land`.
- Nothing records where a fact came from. The only "source" the API exposes
  is the principal that wrote it, and every fact predates write attribution,
  so it is empty everywhere.

The schema has no room for more: `kb_entity.type`, `kb_relation.relation_type`
and `kb_fact.category` are free text, and `kb_fact` has no provenance,
confirmation or lifecycle fields.

## Proposal

### 1. Subject kinds

Every subject gets a canonical `kind` next to its existing free-text type,
which stays as a `subtype` people and agents can write freely.

| Kind | Live types it covers |
| :-- | :-- |
| `person` | person |
| `organization` | — |
| `project` | software_project, project |
| `product` | product_area, product_surface, website |
| `component` | software_component, runtime_component, service, system, container_registry |
| `datastore` | datastore |
| `host` | server, device |
| `environment` | deployment_environment |
| `address` | ip_address (and domains, URLs) |
| `document` | governance_document |
| `other` | custom, pet, anything unmapped |

A write that names no kind gets one from the subtype through a mapping table
in code, so agents need not learn the list; an unmapped subtype becomes
`other`, and the health view lists those for a person to classify.

### 2. Relation families

Every relation gets a canonical `family`, and keeps its label as written.

| Family | Live labels it covers |
| :-- | :-- |
| `structure` | has_component, has_product_area, has_product_surface, has_runtime, implements, implemented_in |
| `dependency` | uses, uses_datastore, integrates, calls_via_relative_api, dispatches_execution_to, executes_python_with, pulls_images_from, pulls_from, authenticated_by, authorized_by, provides_interface_for, offers_remote_authoring_for, publishes_output_via |
| `deployment` | runs_on, runs, deployed_to, deployed_on, hosts |
| `data` | persists_to, stores_content_in, stores_assets_in, stores_media_in |
| `network` | connected_to, has_ip, source_at |
| `ownership` | owns, manages, has_pet |
| `governance` | governed_by |
| `monitoring` | monitors |
| `social` | spouse |
| `related` | complements, anything unmapped |

Filters, graph colours and agent retrieval use the family. The label stays
the human-readable wording. Labels that fall back to `related`, or that are
used only once in a family that already has a common label, show up in the
health view as fragmented vocabulary.

### 3. Provenance

A fact can cite any number of sources, in a new `kb_fact_source` table:

| Source kind | Reference |
| :-- | :-- |
| `card` | a card in the same workspace (stored by id, shown by key) |
| `document` | a document in the same workspace, optionally a version |
| `work_link` | a branch, pull request or pipeline URL |
| `commit` | a commit URL or SHA |
| `url` | any http(s) URL |
| `observation` | free text: "seen in the router admin page on 2026-07-14" |

Card and document references are checked against the caller's workspace, as
elsewhere. The existing `source_principal_id` stays and is shown as
"recorded by". The `has_source` filter changes meaning to "cites at least one
source", which is what its name says.

### 4. Confirmation, ranking and lifecycle

Facts can stay true for years, so age alone never marks a fact as a problem.
Confirmation is a trust signal instead: confirmed facts rank higher, and
recently confirmed ones higher still.

New fact fields:

- `observed_at`: when the fact was known to be true. Defaults to the moment
  it is recorded; existing facts get their `created_at`.
- `last_confirmed_at`: when someone last confirmed it is still true, and
  `confirmed_count`. Empty until the first confirmation.
- `status`: `active` or `superseded`, with `superseded_by` pointing at the
  fact that replaced it.

New actions, in the API, MCP and the web UI:

- **Confirm** a fact: sets `last_confirmed_at`, increments `confirmed_count`,
  optionally adds a source. An agent confirms what it has just checked (for
  example by reading the code or the config the fact describes); a person
  confirms with one click on the answer.
- **Supersede** a fact with a new or existing one. This is always a deliberate
  act, never automatic. The old fact stays, marked superseded and linked to
  its successor. Superseded facts are left out of answers and search by
  default and stay reachable through a status filter and from their
  successor. Nothing is deleted.

**Ranking.** Search keeps relevance first and multiplies it by a trust factor:

- a fact confirmed at least once gets a fixed boost over an otherwise equal
  unconfirmed one;
- a recent confirmation adds more, and that extra halves every year, so a
  fact confirmed two years ago still ranks above one never confirmed;
- citing at least one source adds a small boost.

The factor is capped at 1.5, so a confirmed but barely relevant fact never
outranks a clearly better match. The "All answers" table, which has no
question to rank by, sorts by the same trust factor and then by recency of
change. The weights live in one module and are tuned on real data once
confirmations come in; the expression is computed in SQL with the request's
time, so cursor paging stays stable.

Answers show "confirmed 3 months ago" or "never confirmed" next to their
source count. Agents get `last_confirmed_at`, `confirmed_count`,
`source_count` and the trust factor on every fact, so they can weigh facts
themselves.

### 5. Duplicates

- **Exact repeats are idempotent.** Adding a fact whose normalised title and
  content match an active fact in the same knowledge base returns the
  existing fact with `duplicate_of` instead of storing a second copy.
- **Near duplicates are reported, never merged.** Adding or upserting a
  subject returns `duplicate_candidates`: subjects with the same normalised
  name or identifier in any knowledge base the caller can read. Adding a fact
  returns candidates with a closely matching title in the same knowledge
  base.
- **People resolve them.** Within one knowledge base a person can merge two
  subjects (facts and relations move to the one kept). Across knowledge bases
  merging stays impossible, as the epic design requires: the pair can be
  marked "not a duplicate", stored in a small `kb_duplicate_dismissal` table,
  so the health view stops listing it.

### 6. Knowledge health

A new read, `get_knowledge_health` (MCP and REST, same scope rules as the
overview), returns counts and a bounded list for each problem, each item with
the action that fixes it:

| Problem | Fix offered |
| :-- | :-- |
| Fact attached to no subject | attach to a subject (with suggestions from the title) |
| Fact citing no source | add a source |
| Subject with kind `other` | choose a kind |
| Subject with no facts and no relations | add a fact, or remove it |
| Duplicate subject candidates | merge (same KB) or mark not a duplicate |
| Fragmented relation labels | rename to the family's common label |

Unconfirmed facts are not a problem and are not listed; the overview reports
how many facts are confirmed, and how recently, as information. The overview
gains the health counts, as the epic design anticipated. In the
web UI the Knowledge Home gets a third table next to Answers and Subjects,
"Health", listing these items with their fix actions inline. Answers show their
source count, when they were last confirmed, and a superseded marker where it
applies.

### 7. Agent writes

- `add_gained_knowledge` takes `sources`, `observed_at` and returns
  `duplicate_of` or `duplicate_candidates` when they apply, and a `next` hint
  when it cites no source (in the style of the MUS-98 guidance).
- `upsert_kb_entity` takes `kind` and returns `duplicate_candidates`.
- `add_kb_relation` takes an optional `family`; otherwise it is derived from
  the label.
- New tools: `confirm_knowledge`, `supersede_knowledge`, `add_knowledge_source`,
  `merge_kb_entities`, `dismiss_duplicate`, `get_knowledge_health`. Reads use
  `kb.read` and writes `kb.write`, the two KB permissions that exist today.
  Merging and dismissing duplicates stay with people: the tools refuse agent
  principals, as approving documents does for their authors.

## Migration

One portable migration (`015-kb-quality.sql`), runnable on SQLite and
Postgres:

- `kb_entity.kind` (not null, default `other`), backfilled from `type` with
  the mapping above; `type` keeps its value as the subtype.
- `kb_relation.family` (not null, default `related`), backfilled from
  `relation_type`.
- `kb_fact.observed_at` (backfilled from `created_at`), `last_confirmed_at`,
  `confirmed_count` (default 0), `status` (default `active`), `superseded_by`.
- New tables `kb_fact_source` and `kb_duplicate_dismissal`, with indexes for
  the health queries.

The mapping lives in one shared module (`src/shared/kb-taxonomy.ts`) used by
both the backfill and the write paths, so they cannot disagree. Nothing is
renamed or deleted, so older clients keep working.

### As built (part 1, MUS-91)

- `kb_entity.kind` and `kb_relation.family` are nullable rather than
  defaulted: NULL means "not classified yet", so the startup backfill can
  fill exactly those rows and never overwrite a kind someone chose. Every
  write sets them, and reads treat a missing value as `other` / `related`.
- The subject edit dialog offers "From the type" or an explicit kind.

### As built (part 2, MUS-99)

- The trust factor adds its parts instead of multiplying them: 1.0, plus 0.2
  once confirmed, plus up to 0.2 for a recent confirmation (halving per year,
  in steps at 1, 3 and 6 months and 1, 1.5, 2, 3 and 4 years), plus 0.05 for a
  cited source, capped at 1.5. That keeps it a portable SQL expression and is
  within a percent of the multiplied form. Weights live in
  `src/services/kb-trust.ts`.
- Ranked results multiply relevance by the factor in thousandths, so cursors
  stay integers. Browsing pages carry the first page's time in the cursor;
  `search_knowledge` ranks against the start of the current day.
- A fact can only be superseded by an active fact in the same knowledge base.
  Deleting the replacement makes the old fact active again.
- `recorded_by` is added to summaries; `source` keeps the same value for
  compatibility.
- The Answers table hides replaced answers unless "Show replaced" is ticked.

### As built (part 3, MUS-100)

- Migration `017-kb-duplicates.sql` adds normalised keys, computed in code
  (`src/services/kb-keys.ts`) by every write and by the startup backfill:
  `kb_entity.name_key` and `identifier_key`, and `kb_fact.content_key`, a
  hash of the normalised title and content. Keys are never returned.
- Normalising ignores case, accents, punctuation and spacing ("Web-1",
  "web 1" and "WEB_1" match). An exact repeat of an active fact in the same
  knowledge base returns that fact with `duplicate_of`, and adds any sources
  it did not cite yet. Similar fact titles share at least 60% of their
  words.
- Merging keeps the chosen subject's name and fields, takes the other's
  identifier and metadata only where it has none, drops relations between
  the two and exact repeats, and deletes the merged subject.
- Merge and "not a duplicate" refuse agents (`KB_PEOPLE_ONLY`). Over MCP
  they also refuse an anonymous open-mode caller, who cannot show they are
  a person.
- "Fragmented relation labels" are labels in one knowledge base and family
  that differ only in case, separators or camelCase ("runs_on", "Runs on",
  "RunsOn"). Words are never dropped, because a preposition can reverse a
  label ("runs" and "runs_on" stay apart). The fix renames them to the most
  used one:
  `rename_kb_relation_label` (MCP) and the Health view. Agents may do this.
- Health lists hold up to 10 items by default (at most 50) with a total
  count. The overview carries the same counts as `health`.
- The web Health tab shows each list in plain words with the fix inline.
  Agents get their own hints in each list's `fix.hint`.

## Out of scope

- Changing fact categories. They stay free text; families and kinds carry
  the structure. A category cleanup can follow once the health view shows how
  they are used.
- Automatic confirmation, or reminders to confirm (for example through
  `my_work`).
- Expiring facts by age.
- Merging subjects across knowledge bases.

## Decisions to make

1. **The two lists.** Proposal: the 11 kinds and 10 families above. Edit
   freely; the mapping is the only thing that depends on them.
2. **Trust weights.** Proposal: confirmed once ×1.2, a recent confirmation up
   to ×1.2 more halving yearly, a cited source ×1.05, capped at ×1.5. Tuned
   later on real data.
3. **Exact repeats.** Proposal: return the existing fact (idempotent) rather
   than store a copy with a warning.
4. **Superseded facts in answers.** Proposal: hidden by default, reachable
   through a filter and from their successor.
5. **How to deliver.** Proposal: split MUS-91 into three child cards of
   MUS-84, each shippable on its own: (a) kinds, families and the migration;
   (b) provenance, confirmation, ranking and lifecycle; (c) duplicates and the health
   view.
