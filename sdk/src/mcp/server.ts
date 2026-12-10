/**
 * The Fisc MCP server: five tools over stdio, one of them a write.
 *
 * Configuration is environment only, and no value is ever logged:
 *   FISC_RPC_URL           JSON-RPC endpoint. Defaults to the Aevum testnet endpoint.
 *   FISC_DEPLOYMENT        Path to a deployment file. Defaults to deployments/aevum-testnet-v4.json.
 *   FISC_FROM_BLOCK        First block to scan for obligation and settlement events.
 *   FISC_EXECUTION_KEY     Optional. A company-scoped key that may propose obligations.
 *                          Without it, `propose_obligation` returns the unsigned transaction
 *                          for the caller to submit, and the server needs no key at all.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { WalletClient } from 'viem';

import { FiscClient, walletFor, type FiscOptions } from '../client.ts';
import type { Hex } from '../types.ts';
import { TOOL_NAMES, buildToolSurface, type ToolContext } from './tools.ts';

export const SERVER_INFO = {
  name: 'fisc',
  version: '0.1.0',
  title: 'Fisc company surface',
} as const;

export interface ServerOptions extends ToolContext {
  readonly version?: string;
}

export function createFiscMcpServer(options: ServerOptions): McpServer {
  const server = new McpServer({ ...SERVER_INFO, ...(options.version ? { version: options.version } : {}) });
  const surface = buildToolSurface(options);

  for (const name of TOOL_NAMES) {
    const tool = surface[name];
    // The cast is because the five handlers have five different argument shapes;
    // the schema is the contract and the handler is written against it.
    server.registerTool(
      name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.inputSchema as never,
      },
      tool.handler as never,
    );
  }

  return server;
}

export interface StartOptions extends FiscOptions {
  readonly env?: NodeJS.ProcessEnv;
  readonly transport?: StdioServerTransport;
}

export async function startFiscMcpServer(options: StartOptions = {}): Promise<McpServer> {
  const env = options.env ?? process.env;
  const deploymentPath = options.deploymentPath ?? env['FISC_DEPLOYMENT'];
  const rpcUrl = options.rpcUrl ?? env['FISC_RPC_URL'];
  const fromBlock = env['FISC_FROM_BLOCK'] ? BigInt(env['FISC_FROM_BLOCK']) : undefined;

  const client = new FiscClient({
    ...(deploymentPath ? { deploymentPath } : {}),
    ...(rpcUrl ? { rpcUrl } : {}),
    ...(fromBlock === undefined ? {} : { fromBlock }),
  });

  const key = env['FISC_EXECUTION_KEY'];
  const wallet: WalletClient | undefined =
    key && /^0x[0-9a-fA-F]{64}$/.test(key) ? (walletFor(key as Hex, client.deployment) as WalletClient) : undefined;

  const server = createFiscMcpServer({ client, ...(wallet ? { wallet } : {}) });
  await server.connect(options.transport ?? new StdioServerTransport());
  return server;
}
