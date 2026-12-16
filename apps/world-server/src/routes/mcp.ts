import type { FastifyInstance, FastifyRequest } from 'fastify';
import type {
  CrosswalkMcpRegistry,
  McpCallerContext,
} from '@botworld/mcp-crosswalk';
import {
  authenticateRequest,
  readSingleHeader,
  type AuthenticatedPrincipal,
  type WorldAuthConfig,
} from './approvals.js';

export const MCP_PROTOCOL_VERSION = '2025-03-26' as const;
export const MCP_SERVER_NAME = 'botworld-grand-central-mcp' as const;
export const MCP_SERVER_VERSION = '0.1.0' as const;

interface JsonRpcRequestEnvelope {
  jsonrpc: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

interface JsonRpcResponseEnvelope {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

export interface RegisterMcpRoutesDeps {
  registry: CrosswalkMcpRegistry;
  authConfig: WorldAuthConfig;
}

function buildJsonRpcError(
  id: string | number | null,
  code: number,
  message: string,
  data?: unknown,
): JsonRpcResponseEnvelope {
  return {
    jsonrpc: '2.0',
    id,
    error: {
      code,
      message,
      ...(data !== undefined ? { data } : {}),
    },
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function extractMessageId(rawMsg: unknown): string | number | null {
  if (!isPlainObject(rawMsg)) {
    return null;
  }
  const id = rawMsg.id;
  return typeof id === 'string' || typeof id === 'number' || id === null
    ? id
    : null;
}

type McpRequestAuthOutcome =
  | {
      kind: 'ok';
      authenticated: boolean;
      principal: AuthenticatedPrincipal | null;
      caller: McpCallerContext;
    }
  | {
      kind: 'http_error';
      statusCode: 401 | 403;
      rpcCode: number;
      message: string;
    };

async function resolveMcpAuthContext(
  request: FastifyRequest,
  authConfig: WorldAuthConfig,
): Promise<McpRequestAuthOutcome> {
  const auth = await authenticateRequest(request, authConfig);

  if (auth.status === 'invalid_token') {
    return {
      kind: 'http_error',
      statusCode: 401,
      rpcCode: -32001,
      message: auth.reason,
    };
  }

  const headerWorkspaceId = readSingleHeader(request.headers['x-workspace-id']);
  const headerOccupantId = readSingleHeader(request.headers['x-occupant-id']);

  if (auth.status === 'authenticated') {
    const principal = auth.principal;

    if (
      headerWorkspaceId &&
      (!principal.workspaceId || headerWorkspaceId !== principal.workspaceId)
    ) {
      return {
        kind: 'http_error',
        statusCode: 403,
        rpcCode: -32003,
        message:
          'Header x-workspace-id does not match authenticated token workspace',
      };
    }

    if (headerOccupantId && headerOccupantId !== principal.occupantId) {
      return {
        kind: 'http_error',
        statusCode: 403,
        rpcCode: -32003,
        message:
          'Header x-occupant-id does not match authenticated token principal',
      };
    }

    return {
      kind: 'ok',
      authenticated: true,
      principal,
      caller: {
        occupantId: principal.occupantId,
        displayName: principal.displayName ?? principal.occupantId,
        kind: principal.kind,
        ...(principal.workspaceId ? { workspaceId: principal.workspaceId } : {}),
      },
    };
  }

  // Anonymous public plaza visitor: never trust raw x-workspace-id or x-occupant-id headers
  return {
    kind: 'ok',
    authenticated: false,
    principal: null,
    caller: {},
  };
}

const MUTATING_OCCUPANT_TOOLS = new Set([
  'plaza.move',
  'plaza.post_signal',
  'civic.propose',
]);

function checkTenantGatedToolHttpAuth(
  rawMsg: unknown,
  authenticated: boolean,
  principal: AuthenticatedPrincipal | null,
): { statusCode: 401 | 403; response: JsonRpcResponseEnvelope } | null {
  if (!isPlainObject(rawMsg) || rawMsg.method !== 'tools/call') {
    return null;
  }
  const params = isPlainObject(rawMsg.params) ? rawMsg.params : null;
  const toolName =
    params && typeof params.name === 'string' ? params.name.trim() : '';
  const id = extractMessageId(rawMsg);
  const rawArgs = isPlainObject(params?.arguments) ? params.arguments : {};

  if (MUTATING_OCCUPANT_TOOLS.has(toolName)) {
    if (!authenticated || !principal || !principal.occupantId.trim()) {
      return {
        statusCode: 401,
        response: buildJsonRpcError(
          id,
          -32001,
          `Authentication required for ${toolName}`,
          { code: 'AUTHENTICATION_REQUIRED' },
        ),
      };
    }

    const requestedOccupantId =
      typeof rawArgs.occupantId === 'string'
        ? rawArgs.occupantId.trim()
        : undefined;

    if (
      requestedOccupantId !== undefined &&
      requestedOccupantId.length > 0 &&
      requestedOccupantId !== principal.occupantId
    ) {
      return {
        statusCode: 403,
        response: buildJsonRpcError(
          id,
          -32003,
          `Authenticated principal "${principal.occupantId}" cannot impersonate occupant "${requestedOccupantId}"`,
          { code: 'UNAUTHORIZED_OCCUPANT' },
        ),
      };
    }

    return null;
  }

  if (toolName === 'federation.transfer_deliverable') {
    if (!authenticated || !principal || !principal.occupantId.trim()) {
      return {
        statusCode: 401,
        response: buildJsonRpcError(
          id,
          -32001,
          'Authentication required for federation.transfer_deliverable',
          { code: 'AUTHENTICATION_REQUIRED' },
        ),
      };
    }

    const requestedTargetWorkspaceId =
      typeof rawArgs.targetWorkspaceId === 'string'
        ? rawArgs.targetWorkspaceId.trim()
        : undefined;

    if (
      !principal.workspaceId ||
      (requestedTargetWorkspaceId &&
        requestedTargetWorkspaceId !== principal.workspaceId)
    ) {
      return {
        statusCode: 403,
        response: buildJsonRpcError(
          id,
          -32003,
          'Authenticated principal is not authorized for the requested workspace',
          { code: 'WORKSPACE_MISMATCH' },
        ),
      };
    }

    return null;
  }

  if (toolName !== 'deliverables.inspect') {
    return null;
  }

  if (!authenticated || !principal || !principal.occupantId.trim()) {
    return {
      statusCode: 401,
      response: buildJsonRpcError(
        id,
        -32001,
        'Authentication required for deliverables.inspect',
        { code: 'AUTHENTICATION_REQUIRED' },
      ),
    };
  }

  const requestedVisaId =
    typeof rawArgs.visaId === 'string' ? rawArgs.visaId.trim() : '';
  if (requestedVisaId.length > 0) {
    return null;
  }

  const requestedWorkspaceId =
    typeof rawArgs.workspaceId === 'string'
      ? rawArgs.workspaceId.trim()
      : undefined;

  if (
    !principal.workspaceId ||
    (requestedWorkspaceId && requestedWorkspaceId !== principal.workspaceId)
  ) {
    return {
      statusCode: 403,
      response: buildJsonRpcError(
        id,
        -32003,
        'Authenticated principal is not authorized for the requested workspace',
        { code: 'WORKSPACE_MISMATCH' },
      ),
    };
  }

  return null;
}

async function handleSingleJsonRpcMessage(
  rawMsg: unknown,
  registry: CrosswalkMcpRegistry,
  caller: McpCallerContext,
): Promise<JsonRpcResponseEnvelope | null> {
  if (!isPlainObject(rawMsg)) {
    return buildJsonRpcError(null, -32600, 'Invalid JSON-RPC 2.0 request object');
  }

  const msg = rawMsg as unknown as JsonRpcRequestEnvelope;
  const hasId = Object.prototype.hasOwnProperty.call(rawMsg, 'id');
  const id = extractMessageId(rawMsg);

  if (msg.jsonrpc !== '2.0' || typeof msg.method !== 'string' || msg.method.length === 0) {
    return buildJsonRpcError(id, -32600, 'Invalid Request: expected jsonrpc "2.0" and method');
  }

  // JSON-RPC notifications (no `id` property) produce no response object
  if (!hasId && msg.method.startsWith('notifications/')) {
    return null;
  }

  switch (msg.method) {
    case 'initialize':
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: {
            tools: {
              listChanged: false,
            },
          },
          serverInfo: {
            name: MCP_SERVER_NAME,
            version: MCP_SERVER_VERSION,
          },
        },
      };

    case 'notifications/initialized':
      return hasId ? { jsonrpc: '2.0', id, result: {} } : null;

    case 'ping':
      return {
        jsonrpc: '2.0',
        id,
        result: {},
      };

    case 'tools/list':
      return {
        jsonrpc: '2.0',
        id,
        result: {
          tools: registry.listTools(),
        },
      };

    case 'tools/call': {
      const params = isPlainObject(msg.params) ? msg.params : null;
      const toolName =
        params && typeof params.name === 'string' ? params.name.trim() : '';

      if (!toolName) {
        return buildJsonRpcError(
          id,
          -32602,
          'Invalid params: tools/call requires a non-empty string "name"',
        );
      }

      if (!registry.hasTool(toolName)) {
        return buildJsonRpcError(id, -32602, `Unknown MCP tool: ${toolName}`);
      }

      const rawArgs = params?.arguments ?? {};
      try {
        const toolResult = await registry.callTool(toolName, rawArgs, caller);
        return {
          jsonrpc: '2.0',
          id,
          result: toolResult,
        };
      } catch {
        return buildJsonRpcError(
          id,
          -32603,
          'Internal error during MCP tool execution',
        );
      }
    }

    default:
      if (!hasId) {
        return null;
      }
      return buildJsonRpcError(id, -32601, `Method not found: ${msg.method}`);
  }
}

/**
 * Registers the Grand Central `/mcp` Streamable HTTP JSON-RPC 2.0 gateway.
 *
 * - `GET /mcp`: returns `200` status for browser/JSON clients and `405` (`Allow: POST`)
 *   when `Accept: text/event-stream` is probed without an active stream session.
 * - `POST /mcp`: handles `initialize`, `tools/list`, `tools/call`, and `ping`, rejecting
 *   invalid `Authorization` headers (`401`) and unauthorized tenant inspections (`401`/`403`).
 */
export async function registerMcpRoutes(
  app: FastifyInstance,
  deps: RegisterMcpRoutesDeps,
): Promise<void> {
  app.get('/mcp', async (request, reply) => {
    const auth = await authenticateRequest(request, deps.authConfig);
    if (auth.status === 'invalid_token') {
      return reply.code(401).send({
        code: 'INVALID_AUTH_TOKEN',
        message: auth.reason,
      });
    }

    const accept = (readSingleHeader(request.headers.accept) ?? '').toLowerCase();

    if (accept.includes('text/event-stream') && !accept.includes('text/html')) {
      reply.header('Allow', 'POST');
      return reply.code(405).send({
        code: 'SSE_STREAM_SESSION_REQUIRED',
        message:
          'Inbound SSE stream probing without an active stream session is not enabled; send JSON-RPC 2.0 requests via POST /mcp.',
      });
    }

    const toolNames = deps.registry.listTools().map((t) => t.name);

    if (accept.includes('text/html') && !accept.includes('application/json')) {
      return reply
        .code(200)
        .type('text/html; charset=utf-8')
        .send(
          `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>BotWorld Grand Central /mcp</title></head><body><h1>BotWorld Grand Central /mcp Gateway</h1><p>Status: ok (Streamable HTTP JSON-RPC 2.0)</p><p>Tools: ${toolNames.join(', ')}</p></body></html>`,
        );
    }

    return reply.code(200).send({
      status: 'ok',
      name: MCP_SERVER_NAME,
      version: MCP_SERVER_VERSION,
      protocolVersion: MCP_PROTOCOL_VERSION,
      transport: 'streamable-http',
      tools: toolNames,
    });
  });

  app.post('/mcp', async (request, reply) => {
    const authOutcome = await resolveMcpAuthContext(request, deps.authConfig);
    const body = request.body;

    if (authOutcome.kind === 'http_error') {
      return reply
        .code(authOutcome.statusCode)
        .send(
          buildJsonRpcError(
            extractMessageId(body),
            authOutcome.rpcCode,
            authOutcome.message,
          ),
        );
    }

    const { authenticated, principal, caller } = authOutcome;

    if (Array.isArray(body)) {
      if (body.length === 0) {
        return reply
          .code(200)
          .send(buildJsonRpcError(null, -32600, 'Empty JSON-RPC batch'));
      }
      for (const item of body) {
        const authFailure = checkTenantGatedToolHttpAuth(
          item,
          authenticated,
          principal,
        );
        if (authFailure) {
          return reply
            .code(authFailure.statusCode)
            .send(authFailure.response);
        }
      }
      const responses: JsonRpcResponseEnvelope[] = [];
      for (const item of body) {
        const res = await handleSingleJsonRpcMessage(item, deps.registry, caller);
        if (res !== null) {
          responses.push(res);
        }
      }
      if (responses.length === 0) {
        return reply.code(202).send();
      }
      return reply.code(200).send(responses);
    }

    const authFailure = checkTenantGatedToolHttpAuth(
      body,
      authenticated,
      principal,
    );
    if (authFailure) {
      return reply.code(authFailure.statusCode).send(authFailure.response);
    }

    const response = await handleSingleJsonRpcMessage(body, deps.registry, caller);
    if (response === null) {
      return reply.code(202).send();
    }
    return reply.code(200).send(response);
  });
}
