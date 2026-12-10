#!/usr/bin/env node
/**
 * stdio entry point. Wire it into an MCP client as:
 *   { "command": "node", "args": ["--experimental-strip-types", "sdk/bin/fisc-mcp.mjs"] }
 *
 * Reads: FISC_RPC_URL, FISC_DEPLOYMENT, FISC_FROM_BLOCK, FISC_EXECUTION_KEY.
 */
import { startFiscMcpServer } from '../src/mcp/server.ts';

await startFiscMcpServer();
process.stderr.write('fisc-mcp ready on stdio\n');
