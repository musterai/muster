// File: src/mcp/server.ts
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { getParseErrorMessage } from '@modelcontextprotocol/sdk/server/zod-compat.js';
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';
import { z as zod } from 'zod';
import { AuthContext, OPEN_AUTH_CONTEXT } from '../shared/auth-context.js';
import { mayEverUseTool, PermissionDeniedError, requirePermission, TOOL_PERMISSIONS } from '../shared/permission-enforcer.js';
import { AppError } from '../shared/errors.js';
import { MCP_TOOL_CATALOG, type McpToolCatalogEntry } from './tool-catalog.js';
import type { Services } from '../shared/services.js';
import { config } from '../config/index.js';
import { Request } from 'express';
import { registerCardTools } from './tools/card.tools.js';
import { registerWorkspaceTools } from './tools/workspace.tools.js';
import { registerAttachmentTools } from './tools/attachment.tools.js';
import { registerDocumentTools } from './tools/document.tools.js';
import { registerAgentTools } from './tools/agent.tools.js';
import { registerKnowledgeTools } from './tools/knowledge.tools.js';
import { registerRoleTools } from './tools/role.tools.js';
import { collaborationInstructions, collaborationProtocolPrompt } from './collaboration-protocol.js';
import { refreshAgentLiveness } from './agent-liveness.js';
import { assertOpenModeIdentity } from './agent-work.js';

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
 * makes an unknown parameter an error instead of a silently dropped field;
 * `redactUnknownKeyValidationErrors` keeps the key's name out of that error.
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

/** Refusal for an unknown input key. It never contains the caller's key names. */
const UNKNOWN_INPUT_KEY_MESSAGE = 'Invalid request input: unknown parameter';

type ValidateToolInput = (tool: { inputSchema?: unknown }, args: unknown, toolName: string) => Promise<unknown>;

/**
 * The SDK turns every Zod issue into `message at path` and sends it to the
 * caller, and a strict object's `unrecognized_keys` message is
 * `Unrecognized key: "<key>"`. Unknown key names are attacker-controlled
 * text, so they must not reach an agent's context. Wrap the SDK's input
 * validation: valid calls are untouched, and a refusal is rebuilt from the
 * same issues with each unknown-key message replaced by a fixed one. The
 * other messages (missing fields, bad values) and every path stay, so agents
 * can still fix their call, and the issue itself keeps its `keys` for
 * in-process callers.
 */
function redactUnknownKeyValidationErrors(server: McpServer): void {
  const internal = server as unknown as { validateToolInput?: ValidateToolInput };
  const validate = internal.validateToolInput?.bind(server);
  if (!validate) throw new Error('MCP SDK validateToolInput not found: cannot redact unknown input keys');
  internal.validateToolInput = async (tool, args, toolName) => {
    try {
      return await validate(tool, args, toolName);
    } catch (error) {
      if (!(error instanceof McpError) || error.code !== ErrorCode.InvalidParams || !isZodSchema(tool.inputSchema)) {
        throw error;
      }
      const result = await tool.inputSchema.safeParseAsync(args ?? {});
      if (result.success || !result.error.issues.some((issue) => issue.code === 'unrecognized_keys')) throw error;
      const issues = result.error.issues.map((issue) => (
        issue.code === 'unrecognized_keys' ? { ...issue, keys: [], message: UNKNOWN_INPUT_KEY_MESSAGE } : issue
      ));
      throw new McpError(
        ErrorCode.InvalidParams,
        `Input validation error: Invalid arguments for tool ${toolName}: ${getParseErrorMessage({ issues })}`,
      );
    }
  };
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
  /** Runs after input validation, before the permission check; must not throw. */
  beforeCall?: (toolName: string, args: Record<string, unknown>) => Promise<void>;
};

export interface McpPermissionBoundaryOptions {
  /**
   * Called once per tool call, after the input is valid and before the
   * permission check and handler. Awaited, so it never overlaps the
   * handler's transaction on a single-connection database. A throw refuses
   * the call like a handler error.
   */
  beforeToolCall?: (toolName: string, args: Record<string, unknown>) => Promise<void>;
}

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
      await binding.beforeCall?.(toolName, isPlainObject(parsed) ? parsed : {});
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
export function installMcpPermissionBoundary(
  server: McpServer,
  auth: AuthContext,
  options: McpPermissionBoundaryOptions = {},
): void {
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
  redactUnknownKeyValidationErrors(server);

  const rawRegisterTool = internal.registerTool.bind(server);
  const registerGuardedTool = (toolName: string, toolConfig: Record<string, unknown>, handler: unknown) => {
    assertMcpToolIsMapped(toolName);
    if (typeof handler !== 'function') {
      throw new Error(`MCP tool "${toolName}" must register a function handler through the permission boundary`);
    }
    const entry = catalogEntry(toolName);
    const inputSchema = strictMcpInputObject(toolName, toolConfig.inputSchema);
    const binding: McpToolGuardBinding = { toolName, inputSchema, beforeCall: options.beforeToolCall };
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
  const server = new McpServer({
    name: 'muster',
    version: '1.0.0',
  }, {
    instructions: collaborationInstructions(auth),
  });
  installMcpPermissionBoundary(server, auth, {
    beforeToolCall: async (toolName, args) => {
      await refreshAgentLiveness(services.agentService, auth);
      await assertOpenModeIdentity(services, auth, toolName, args);
    },
  });

  // Kept for clients that let a user load it; the short form above is what
  // models actually see.
  server.prompt('collaboration_protocol', {}, () => ({
    messages: [{ role: 'user', content: { type: 'text', text: collaborationProtocolPrompt(auth) } }],
  }));

  registerWorkspaceTools({ server, services, auth });
  registerCardTools({ server, services, auth });
  registerAttachmentTools({ server, services, auth });
  registerDocumentTools({ server, services, auth });
  registerAgentTools({ server, services, auth });
  registerKnowledgeTools({ server, services, auth });
  registerRoleTools({ server, services, auth });

  assertMcpToolPermissionInventory(server);
  hideToolsTheCallerCannotUse(server, auth);
  return server;
}

/**
 * Leave tools the caller's role can never use out of tools/list: every
 * connection pays for the list in tokens, and an agent should not plan
 * around a tool it will be refused. Only the listing is filtered; the tools
 * stay registered (the permission inventory is unchanged), and calling one
 * anyway still gets the structured permission refusal.
 */
function hideToolsTheCallerCannotUse(server: McpServer, auth: AuthContext): void {
  type ListHandler = (...args: unknown[]) => Promise<{ tools: Array<{ name: string }> }>;
  const handlers = (server.server as unknown as { _requestHandlers?: Map<string, ListHandler> })._requestHandlers;
  const list = handlers?.get('tools/list');
  if (!handlers || !list) throw new Error('MCP tools/list handler not found: cannot filter tools by role');
  handlers.set('tools/list', async (...args: unknown[]) => {
    const result = await list(...args);
    return { ...result, tools: result.tools.filter((tool) => mayEverUseTool(tool.name, auth)) };
  });
}
