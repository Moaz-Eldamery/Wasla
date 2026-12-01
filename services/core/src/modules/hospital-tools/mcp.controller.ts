import { Body, Controller, Get, HttpCode, MethodNotAllowedException, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Roles } from '../../shared/roles.guard.js';
import { HospitalToolsService } from './hospital-tools.service.js';
import { inputSchema, toolsFor } from './tools.js';

/** MCP protocol versions this server speaks, newest first. */
const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const SERVER_INFO = { name: 'wasla-hospital-data', title: 'Wasla hospital data', version: '1.0.0' };
const INSTRUCTIONS =
  "Read-only live data from Wasla's hospital: departments and clinics, doctors on duty, doctors' schedules, free appointment times, doctors away and how many people are waiting. Days are Cairo days (YYYY-MM-DD) and times are Cairo time. Nothing about patients is available.";

interface JsonRpcRequest {
  jsonrpc?: unknown;
  id?: string | number | null;
  method?: unknown;
  params?: Record<string, unknown>;
}

const rpcError = (id: JsonRpcRequest['id'], code: number, message: string) => ({
  jsonrpc: '2.0',
  id: id ?? null,
  error: { code, message },
});

/**
 * The live hospital-data tools as an MCP server (Streamable HTTP, stateless,
 * JSON responses): `POST /mcp`, behind the gateway's login like every core
 * route, for admins only. MCP clients (Claude Desktop, agents) send the admin's
 * session token as `Authorization: Bearer …`. The same tools the chatbot uses
 * (tools.ts); read-only, no patient data.
 */
@Controller('mcp')
export class McpController {
  constructor(private readonly tools: HospitalToolsService) {}

  @Post()
  @HttpCode(200)
  @Roles('ADMIN')
  async handle(@Body() body: unknown, @Res({ passthrough: true }) res: Response) {
    if (Array.isArray(body)) {
      const replies = (await Promise.all(body.map((m) => this.message(m)))).filter((r) => r !== undefined);
      if (replies.length === 0) res.status(202);
      return replies.length > 0 ? replies : undefined;
    }
    const reply = await this.message(body);
    if (reply === undefined) res.status(202);
    return reply;
  }

  /** No server-to-client stream: everything is answered on the POST. */
  @Get()
  @Roles('ADMIN')
  stream(): never {
    throw new MethodNotAllowedException('This MCP server answers on POST only (no stream).');
  }

  private async message(raw: unknown) {
    if (typeof raw !== 'object' || raw === null) return rpcError(null, -32600, 'Invalid request');
    const { jsonrpc, id, method, params } = raw as JsonRpcRequest;
    if (jsonrpc !== '2.0' || typeof method !== 'string') return rpcError(id, -32600, 'Invalid request');
    // Notifications (no id) get no answer.
    if (id === undefined) return undefined;
    const ok = (result: unknown) => ({ jsonrpc: '2.0', id, result });

    switch (method) {
      case 'initialize': {
        const asked = typeof params?.protocolVersion === 'string' ? params.protocolVersion : '';
        return ok({
          protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: SERVER_INFO,
          instructions: INSTRUCTIONS,
        });
      }
      case 'ping':
        return ok({});
      case 'tools/list':
        return ok({
          tools: toolsFor('ADMIN').map((t) => ({
            name: t.name,
            title: t.title.en,
            description: t.description,
            inputSchema: inputSchema(t),
            annotations: { readOnlyHint: true, openWorldHint: false },
          })),
        });
      case 'tools/call': {
        const name = typeof params?.name === 'string' ? params.name : '';
        const args = params?.arguments;
        if (!toolsFor('ADMIN').some((t) => t.name === name)) return rpcError(id, -32602, `Unknown tool: ${name}`);
        if (args !== undefined && (typeof args !== 'object' || args === null || Array.isArray(args)))
          return rpcError(id, -32602, 'arguments must be an object');
        const result = await this.tools.run(name, (args as Record<string, unknown>) ?? {}, {
          audience: 'ADMIN',
          language: 'en',
        });
        return ok({
          content: [{ type: 'text', text: JSON.stringify(result) }],
          structuredContent: result,
          isError: 'error' in result,
        });
      }
      default:
        return rpcError(id, -32601, `Method not found: ${method}`);
    }
  }
}
