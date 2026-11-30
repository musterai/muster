// File: src/mcp/server.ts
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z as zod } from 'zod';
import { AuthContext, OPEN_AUTH_CONTEXT } from '../shared/auth-context.js';
import { PermissionDeniedError, requirePermission, TOOL_PERMISSIONS } from '../shared/permission-enforcer.js';
import { AppError } from '../shared/errors.js';
import { MCP_TOOL_CATALOG, type McpToolCatalogEntry } from './tool-catalog.js';
import type { Services } from '../shared/services.js';
import { config } from '../config/index.js';
import { Request } from 'express';
import { registerCardTools } from './tools/card.tools.js';
import { registerWorkspaceTools } from './tools/workspace.tools.js';
import { registerDocumentTools } from './tools/document.tools.js';
import { registerAgentTools } from './tools/agent.tools.js';
import { registerKnowledgeTools } from './tools/knowledge.tools.js';
import { registerRoleTools } from './tools/role.tools.js';
import { cardLinkInstructions } from './card-links.js';

const z = zod;
type InternalMcpServer = {
  _registeredTools?: Record<string, unknown>;
  tool: (...args: any[]) => any;
  registerTool: (...args: any[]) => any;
  [mcpPermissionBoundaryInstalled]?: boolean;
  [mcpPermissionBoundaryState]?: McpPermissionBoundaryState;
};

const mcpPermissionBoundaryInstalled = Symbol('mcpPermissionBoundaryInstalled');
const mcpPermissionBoundaryState = Symbol('mcpPermissionBoundaryState');

type McpPermissionBoundaryState = {
  /** Names deliberately registered through this auth-bound server instance. */
  toolNames: Set<string>;
};

function isZodSchema(value: unknown): value is zod.ZodTypeAny {
  return !!value
    && typeof value === 'object'
    && typeof (value as { parseAsync?: unknown }).parseAsync === 'function'
    && typeof (value as { safeParse?: unknown }).safeParse === 'function';
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value) && !isZodSchema(value);
}

/**
 * Every tool input is a strict Zod object. It has to be an object, not a
 * refined or transformed wrapper: the SDK derives the JSON Schema that
 * clients see in tools/list from the object's shape, and anything else is
 * advertised as `{}`, leaving agents to guess the parameters. Strict mode
 * makes an unknown parameter an error that names the key, instead of a
 * silently dropped field.
 */
function strictMcpInputObject(toolName: string, value: unknown): zod.ZodObject {
  if (value instanceof zod.ZodObject) return value.strict();
  if (value === undefined) return z.object({}).strict();
  if (isPlainObject(value) && Object.values(value).every(isZodSchema)) {
    return z.object(value as zod.ZodRawShape).strict();
  }
  throw new Error(
    `MCP tool "${toolName}" must declare its input as a Zod object or raw shape, so clients can see its parameters; check cross-field rules in the handler`,
  );
}

function assertMcpToolIsMapped(toolName: string): void {
  if (!(toolName in TOOL_PERMISSIONS)) {
    // Fail at registration, regardless of auth mode. Open mode skips request
    // authorization by design, but it must never hide an incomplete policy
    // catalog that would become a production authorization hole later.
    throw new Error(`MCP tool "${toolName}" is missing a permission mapping`);
  }
}

function catalogEntry(toolName: string): McpToolCatalogEntry {
  const entry = MCP_TOOL_CATALOG[toolName];
  if (!entry) throw new Error(`MCP tool "${toolName}" is missing a description in src/mcp/tool-catalog.ts`);
  return entry;
}

/**
 * Tests invoke `add_comment` handlers directly with an in-memory context.
 * In open mode, fill the required agent_id from that context or from the
 * legacy `author_id` alias before validation.
 */
function supplyOpenModeCommentIdentity(
  toolName: string,
  auth: AuthContext,
  rawArgs: unknown,
): unknown {
  if (toolName !== 'add_comment' || config.auth.mode !== 'open' || !isPlainObject(rawArgs)) {
    return rawArgs;
  }
  if (typeof rawArgs.agent_id === 'string' && rawArgs.agent_id.length > 0) return rawArgs;
  const candidate = auth.principal?.id ?? rawArgs.author_id;
  return typeof candidate === 'string' && candidate.length > 0
    ? { ...rawArgs, agent_id: candidate }
    : rawArgs;
}

/**
 * Domain refusals carry a machine-readable code and details (WIP limit,
 * blocker, missing permission). The SDK would keep only the message, so
 * return them as a structured tool error the agent can act on.
 */
function toolErrorResult(error: unknown): { isError: true; content: Array<{ type: 'text'; text: string }> } | undefined {
  if (error instanceof PermissionDeniedError) {
    return { isError: true, content: [{ type: 'text', text: JSON.stringify(error.refusal) }] };
  }
  if (error instanceof AppError) {
    const payload = { error: error.code, message: error.message, ...(error.details ? { details: error.details } : {}) };
    return { isError: true, content: [{ type: 'text', text: JSON.stringify(payload) }] };
  }
  return undefined;
}

type McpToolGuardBinding = {
  toolName: string;
  inputSchema: zod.ZodObject;
};

function guardMcpToolHandler(
  binding: McpToolGuardBinding,
  auth: AuthContext,
  handler: (...args: any[]) => any,
): (...args: any[]) => Promise<any> {
  return async (...handlerArgs: any[]) => {
    const { toolName, inputSchema } = binding;
    // The SDK validates network calls against this same schema before it
    // calls the handler, and always passes a request context with a
    // requestId. Only direct invocations (tests, in-process callers) still
    // need parsing here; parsing twice would re-run transforms.
    const viaSdk = isPlainObject(handlerArgs[1]) && 'requestId' in handlerArgs[1];
    const input = supplyOpenModeCommentIdentity(toolName, auth, handlerArgs[0] ?? {});
    const parsed = viaSdk ? input : await inputSchema.parseAsync(input);
    handlerArgs[0] = parsed;

    // This is intentionally centralized at registration rather than left to
    // individual handlers. A future tool can neither run unwrapped nor omit a
    // mapped permission check by accident.
    try {
      requirePermission(toolName, auth, parsed as Record<string, unknown>);
      return await handler(...handlerArgs);
    } catch (error) {
      // In-process callers get the exception; agents get a structured result.
      const result = viaSdk ? toolErrorResult(error) : undefined;
      if (result) return result;
      throw error;
    }
  };
}

type InternalRegisteredTool = {
  inputSchema?: zod.ZodTypeAny;
  update?: (updates: Record<string, unknown>) => unknown;
};

function assertRegisteredMcpToolInventory(
  server: McpServer,
  state: McpPermissionBoundaryState,
): void {
  const registered = getRegisteredMcpToolNames(server);
  const expected = [...state.toolNames].sort();
  if (registered.join('\u0000') !== expected.join('\u0000')) {
    throw new Error(
      `MCP registered-tool inventory changed unexpectedly: expected=[${expected.join(', ')}], actual=[${registered.join(', ')}]`,
    );
  }
  for (const toolName of registered) {
    assertMcpToolIsMapped(toolName);
  }
}

/**
 * SDK registered tools expose `update({ callback })`. Guard that secondary
 * registration path too, otherwise a later callback replacement could undo
 * the central boundary after an initially safe registration.
 */
function instrumentRegisteredMcpTool(
  server: McpServer,
  state: McpPermissionBoundaryState,
  registered: unknown,
  binding: McpToolGuardBinding,
  auth: AuthContext,
): unknown {
  if (!registered || typeof registered !== 'object') return registered;
  const tool = registered as InternalRegisteredTool;

  const rawUpdate = tool.update?.bind(tool);
  if (!rawUpdate) return registered;
  tool.update = (updates: Record<string, unknown>) => {
    // The SDK mutates `_registeredTools` before it replaces the callback. A
    // rename could therefore retain this closure's old permission decision.
    // Names are intentionally immutable for the lifetime of an auth-bound
    // server; disabling a tool remains available without weakening policy.
    const hasNameUpdate = Object.prototype.hasOwnProperty.call(updates, 'name')
      && updates.name !== undefined;
    const removesTool = hasNameUpdate && updates.name === null;
    if (hasNameUpdate && !removesTool && updates.name !== binding.toolName) {
      throw new Error(`MCP tool "${binding.toolName}" cannot be renamed after registration`);
    }

    const hasSchemaUpdate = Object.prototype.hasOwnProperty.call(updates, 'paramsSchema')
      && updates.paramsSchema !== undefined;
    const nextInputSchema = hasSchemaUpdate
      ? strictMcpInputObject(binding.toolName, updates.paramsSchema)
      : binding.inputSchema;
    const guardedUpdates = { ...updates };
    if (Object.prototype.hasOwnProperty.call(guardedUpdates, 'callback')) {
      if (typeof guardedUpdates.callback !== 'function') {
        throw new Error(`MCP tool "${binding.toolName}" must update through a function handler guarded by the permission boundary`);
      }
      guardedUpdates.callback = guardMcpToolHandler(
        binding,
        auth,
        guardedUpdates.callback as (...args: any[]) => any,
      );
    }
    if (hasSchemaUpdate) guardedUpdates.paramsSchema = nextInputSchema.shape;
    const result = rawUpdate(guardedUpdates);
    if (removesTool) {
      // `RegisteredTool.remove()` is implemented by the SDK as
      // `update({ name: null })`. Mirror the SDK's successful deletion in the
      // boundary inventory.
      state.toolNames.delete(binding.toolName);
    } else {
      binding.inputSchema = nextInputSchema;
      tool.inputSchema = nextInputSchema;
    }
    // This is deliberately automatic for every successful SDK update, not a
    // best-effort assertion callers must remember to run after mutating a
    // registered tool.
    assertRegisteredMcpToolInventory(server, state);
    return result;
  };
  return registered;
}

/** Return the SDK's actual runtime registrations, not a hand-maintained list. */
export function getRegisteredMcpToolNames(server: McpServer): string[] {
  return Object.keys((server as unknown as InternalMcpServer)._registeredTools || {}).sort();
}

/**
 * Verify the canonical catalog against the actual SDK registry. This protects
 * both directions: a new tool without policy and stale policy after a tool is
 * removed. It intentionally has no manually copied expected-name list.
 */
export function assertMcpToolPermissionInventory(server: McpServer): void {
  const registered = getRegisteredMcpToolNames(server);
  const mapped = Object.keys(TOOL_PERMISSIONS).sort();
  const unmapped = registered.filter((name) => !(name in TOOL_PERMISSIONS));
  const stale = mapped.filter((name) => !registered.includes(name));
  if (unmapped.length > 0 || stale.length > 0) {
    throw new Error(
      `MCP permission inventory mismatch: unmapped=[${unmapped.join(', ')}], stale=[${stale.join(', ')}]`,
    );
  }
}

/**
 * Install the mandatory MCP authorization/validation boundary on both SDK
 * registration APIs. This remains effective even if a future handler calls
 * `server.tool(...)` directly without `withPermission(...)`.
 *
 * Both APIs end in one `registerTool` call with a strict input object, the
 * catalog description and behaviour hints, and a guarded handler.
 */
export function installMcpPermissionBoundary(server: McpServer, auth: AuthContext): void {
  const internal = server as unknown as InternalMcpServer;
  if (internal[mcpPermissionBoundaryInstalled]) return;
  const existingToolNames = getRegisteredMcpToolNames(server);
  if (existingToolNames.length > 0) {
    throw new Error(
      `MCP permission boundary must be installed before tool registration: existing=[${existingToolNames.join(', ')}]`,
    );
  }
  const state: McpPermissionBoundaryState = {
    toolNames: new Set(),
  };
  assertRegisteredMcpToolInventory(server, state);

  const rawRegisterTool = internal.registerTool.bind(server);
  const registerGuardedTool = (toolName: string, toolConfig: Record<string, unknown>, handler: unknown) => {
    assertMcpToolIsMapped(toolName);
    if (typeof handler !== 'function') {
      throw new Error(`MCP tool "${toolName}" must register a function handler through the permission boundary`);
    }
    const entry = catalogEntry(toolName);
    const inputSchema = strictMcpInputObject(toolName, toolConfig.inputSchema);
    const binding: McpToolGuardBinding = { toolName, inputSchema };
    const registered = rawRegisterTool(
      toolName,
      {
        ...toolConfig,
        description: (toolConfig.description as string | undefined) ?? entry.description,
        inputSchema,
        annotations: {
          readOnlyHint: entry.readOnly === true,
          destructiveHint: entry.destructive === true,
          openWorldHint: false,
          ...(toolConfig.annotations as Record<string, unknown> | undefined),
        },
      },
      guardMcpToolHandler(binding, auth, handler as (...args: any[]) => any),
    );
    state.toolNames.add(toolName);
    const instrumented = instrumentRegisteredMcpTool(server, state, registered, binding, auth);
    assertRegisteredMcpToolInventory(server, state);
    return instrumented;
  };

  // Legacy overload: tool(name, [description], [paramsSchema], [annotations], handler).
  internal.tool = (toolName: string, ...rest: any[]) => {
    const handler = rest.pop();
    const description = typeof rest[0] === 'string' ? rest.shift() as string : undefined;
    const [inputSchema, annotations] = rest;
    return registerGuardedTool(toolName, { description, inputSchema, annotations }, handler);
  };
  internal.registerTool = registerGuardedTool;

  internal[mcpPermissionBoundaryState] = state;
  internal[mcpPermissionBoundaryInstalled] = true;
}

export type { Services } from '../shared/services.js';


export function createMcpServer(services: Services, req?: Request, auth: AuthContext = OPEN_AUTH_CONTEXT): McpServer {
  const linkedCardGuidance = cardLinkInstructions();
  const server = new McpServer({
    name: 'muster',
    version: '1.0.0',
  }, {
    instructions: linkedCardGuidance,
  });
  installMcpPermissionBoundary(server, auth);

  // --- MCP Collaboration Prompts ---
  server.prompt('collaboration_protocol', {}, () => ({
    messages: [
      {
        role: 'user',
        content: {
          type: 'text',
          text: `# Muster — Standard Operating Protocol

All AI agents and human operators collaborating within Muster must follow this protocol:

**Linked Card References & Instance URL**:
   - ${linkedCardGuidance}

1. **Identity Lookup, Re-Binding & Status**:
   - Upon connecting, call \`list_agents\` to check if an existing identity (or UI pre-registration like \`antigravity-client\`) exists.
   - If an existing or pre-registered agent is found, pass its \`id\` as \`agent_id\` when calling \`register_agent\` or issuing a \`heartbeat\` to re-bind and activate that identity instead of creating a duplicate row.
   - **Open mode is stateless:** capture the exact \`id\` returned by \`register_agent\` (or re-bound) and reuse it as \`agent_id\` on every \`heartbeat\` and \`add_comment\` call. Registration and heartbeat do not authenticate or bind later MCP requests. Never omit or invent this ID.
   - **Authenticated mode:** the bearer token identifies the caller. Muster derives attribution from that principal instead of trusting a caller-supplied ID.
   - Emit periodic \`heartbeat\` pings to maintain 'active' status.

2. **Design Specifications & Knowledge Bases First**:
   - Before executing tasks, call \`list_documents\` to inspect approved system specs.
   - Check Knowledge Bases: Call \`list_knowledge_bases\` and \`search_knowledge\` (or \`get_entity_knowledge\`) for the project to inspect existing domain knowledge, facts, constraints, entities, and gotchas before planning or implementation.
   - Record Gained Knowledge: When discovering new facts, system specs, constraints, or entity relations during work, add them to the Knowledge Base via \`add_gained_knowledge\` or \`upsert_kb_entity\`.
   - If architectural changes are required, create or update a document via \`create_document\` / \`update_document\` and submit for review (\`set_document_status\` → 'in_review').

3. **Kanban Card Workflow & Flexible Board Structures**:
   - Boards are flexible and may use simple, standard, or custom lane layouts. Inspect each column's persisted workflow role via \`get_board\`; display names are presentation only.
   - Call \`list_cards\` or \`get_board\` to find unassigned cards in \`backlog\` or \`ready\` role columns. When you know only part of a card title, use \`search_cards\` with the project ID and title query.
   - When starting work on a task, call \`claim_card\` to record yourself as the assignee and create the work lease, then call \`move_card\` to advance it to the returned active workflow lane. Always respect column WIP limits; the server rejects over-limit creates/moves and unresolved blockers on claims or moves into any active lane.

4. **Mandatory Progress Comments on Cards**:
   - Agents **MUST ALWAYS** log their progress as comments directly on the target card using \`add_comment\`.
   - Post card comments for task pickup, sub-task completions, intermediate milestones, blockers, architectural decisions, and test/verification results.
   - Always state current work using full human-readable task titles and work summaries out loud (e.g. \`Working on Muster Task "Create user authentication middleware"\`), never raw ID strings like \`Work on card #01J3K...\`.
   - On a local/open-mode install, \`agent_id\` is REQUIRED on every \`add_comment\` call: pass the exact \`id\` returned by \`register_agent\`. You can edit or delete your own comments afterward with \`update_comment\` / \`delete_comment\`.

5. **Peer Review & Task Completion**:
   - Before moving a card to a \`review\` role lane, attach the branch, pull request, or commit you worked on via \`add_work_link\` — the human operator should never have to go find the work themselves.
   - When implementation is completed, if a \`review\` role column exists on the board, move the card there for verification. If no \`review\` role exists, post verification notes and move directly to a \`terminal\` role column.`,
        },
      },
    ],
  }));

  registerWorkspaceTools({ server, services, auth });
  registerCardTools({ server, services, auth });
  registerDocumentTools({ server, services, auth });
  registerAgentTools({ server, services, auth });
  registerKnowledgeTools({ server, services, auth });
  registerRoleTools({ server, services, auth });

  assertMcpToolPermissionInventory(server);
  return server;
}
