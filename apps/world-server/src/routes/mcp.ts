import type { FastifyInstance, FastifyRequest } from 'fastify';
import type {
  CrosswalkMcpRegistry,
  McpCallerContext,
} from '@botworld/mcp-crosswalk';
import {
  readSingleHeader,
  resolveRequestPrincipal,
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

async function resolveMcpCallerContext(
  request: FastifyRequest,
  authConfig: WorldAuthConfig,
): Promise<{ caller: McpCallerContext; workspaceMismatch: boolean }> {
  const principal = await resolveRequestPrincipal(request, authConfig);
  const headerWorkspaceId = readSingleHeader(request.headers['x-workspace-id']);
  const headerOccupantId = readSingleHeader(request.headers['x-occupant-id']);
  const headerDisplayName = readSingleHeader(request.headers['x-display-name']);

  if (
    principal?.workspaceId &&
    headerWorkspaceId &&
    headerWorkspaceId !== principal.workspaceId
  ) {
    return { caller: {}, workspaceMismatch: true };
  }

  return {
    workspaceMismatch: false,
    caller: {
      occupantId: principal?.occupantId ?? headerOccupantId ?? 'mcp-agent-visitor',
      displayName:
        principal?.displayName ??
        headerDisplayName ??
        principal?.occupantId ??
        headerOccupantId ??
        'MCP Visitor',
      kind: principal?.kind ?? 'FREE_AGENT_BOT',
      workspaceId: principal?.workspaceId ?? headerWorkspaceId,
    },
  };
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
  const id =
    typeof msg.id === 'string' || typeof msg.id === 'number' || msg.id === null
      ? msg.id
      : null;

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
      const toolResult = await registry.callTool(toolName, rawArgs, caller);
      return {
        jsonrpc: '2.0',
        id,
        result: toolResult,
      };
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
 * - `POST /mcp`: handles `initialize`, `tools/list`, `tools/call`, and `ping`.
 */
export async function registerMcpRoutes(
  app: FastifyInstance,
  deps: RegisterMcpRoutesDeps,
): Promise<void> {
  app.get('/mcp', async (request, reply) => {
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
    const { caller, workspaceMismatch } = await resolveMcpCallerContext(
      request,
      deps.authConfig,
    );

    if (workspaceMismatch) {
      return reply.code(403).send(
        buildJsonRpcError(
          null,
          -32003,
          'Header x-workspace-id does not match authenticated token workspace',
        ),
      );
    }

    const body = request.body;

    if (Array.isArray(body)) {
      if (body.length === 0) {
        return reply
          .code(200)
          .send(buildJsonRpcError(null, -32600, 'Empty JSON-RPC batch'));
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

    const response = await handleSingleJsonRpcMessage(body, deps.registry, caller);
    if (response === null) {
      return reply.code(202).send();
    }
    return reply.code(200).send(response);
  });
}
