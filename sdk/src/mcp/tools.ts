/**
 * The tool surface an external agent is given.
 *
 * Four reads and one write. The write records an obligation — a request. There is no tool
 * that settles, approves, revokes or signs, because an agent that could settle would be an
 * agent with authority, and the product's claim is that it has none: *the model proposes,
 * the contract decides*.
 *
 * `test/mcp.test.ts` pins the list: exactly five tools, exactly one of them a write, and no
 * string in the serialized surface names a settlement entry point.
 */
import { z } from 'zod';
import type { WalletClient } from 'viem';

import { formatAmount, parseAmount, requestIdFor } from '../client.ts';
import type { FiscClient } from '../client.ts';
import type { Hex, ObligationStatus } from '../types.ts';

export type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

/** Bigints become decimal strings; nothing is rounded and nothing becomes a float. */
export function toJson(value: unknown): Json {
  if (typeof value === 'bigint') return value.toString();
  if (Array.isArray(value)) return value.map(toJson);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, toJson(v)]));
  }
  return value as Json;
}

export interface ToolText {
  readonly content: { readonly type: 'text'; readonly text: string }[];
  readonly isError?: boolean;
}

export interface ToolContext {
  readonly client: FiscClient;
  /** Present only when an execution key was configured. Without it the write tool prepares. */
  readonly wallet?: WalletClient;
}

const companyId = z.string().regex(/^\d+$/, 'companyId is a decimal id, as a string');

const money = (client: FiscClient, amount: bigint) => ({
  symbol: client.asset.symbol,
  decimals: client.asset.decimals,
  baseUnits: amount.toString(),
  decimal: formatAmount(amount, client.asset.decimals),
});

const json = (value: unknown): ToolText => ({
  content: [{ type: 'text', text: JSON.stringify(toJson(value), null, 2) }],
});

export const TOOL_NAMES = ['company_overview', 'treasury', 'obligations', 'evidence_lookup', 'propose_obligation'] as const;
export const WRITE_TOOLS = ['propose_obligation'] as const;

export function buildToolSurface(context: ToolContext) {
  const { client, wallet } = context;

  return {
    company_overview: {
      title: 'Company overview',
      description:
        'Identity, controller, company status and module manifest for one company, read from the registry and the Company NFT. Read-only.',
      inputSchema: { companyId },
      handler: async (args: { companyId: string }) => {
        const company = await client.company(BigInt(args.companyId));
        return json({
          companyId: company.companyId,
          name: company.name,
          tokenId: company.tokenId,
          controller: company.controller,
          status: company.status,
          paused: company.paused,
          controlVersion: company.controlVersion,
          manifest: company.manifest,
          settlementAsset: company.asset,
        });
      },
    },

    treasury: {
      title: 'Treasury and mandate',
      description:
        'The company treasury balance, the current mandate’s limits, the UTC spend counters, and the remaining daily and monthly headroom. Read-only; the contract re-checks all of it at settlement.',
      inputSchema: { companyId },
      handler: async (args: { companyId: string }) => {
        const snapshot = await client.treasury(BigInt(args.companyId));
        return json({
          companyId: snapshot.companyId,
          treasury: snapshot.treasury,
          balance: money(client, snapshot.balance),
          mandateId: snapshot.mandateId,
          halted: snapshot.halted,
          mandate: snapshot.mandate
            ? {
                status: snapshot.mandate.status,
                version: snapshot.mandate.version,
                perTxCap: money(client, snapshot.mandate.perTxCap),
                dailyCap: money(client, snapshot.mandate.dailyCap),
                monthlyCap: money(client, snapshot.mandate.monthlyCap),
                autonomousLimit: money(client, snapshot.mandate.autonomousLimit),
                conditionalLimit: money(client, snapshot.mandate.conditionalLimit),
                validFrom: snapshot.mandate.validFrom,
                validUntil: snapshot.mandate.validUntil,
                issuedAtControlVersion: snapshot.mandate.issuedAtControlVersion,
              }
            : null,
          spend: snapshot.spend
            ? {
                daySpent: money(client, snapshot.spend.daySpent),
                monthSpent: money(client, snapshot.spend.monthSpent),
                dayIndex: snapshot.spend.dayIndex,
                monthIndex: snapshot.spend.monthIndex,
              }
            : null,
          headroom: {
            daily: money(client, snapshot.dailyHeadroom),
            monthly: money(client, snapshot.monthlyHeadroom),
          },
        });
      },
    },

    obligations: {
      title: 'Obligations',
      description:
        'What the company owes: every obligation proposed for it, with beneficiary, amount, status, category and the request id. Optionally filtered by status. Read-only.',
      inputSchema: {
        companyId,
        status: z
          .enum(['Proposed', 'Approved', 'Funded', 'Settled', 'Cancelled'])
          .optional()
          .describe('Only return obligations in this state'),
      },
      handler: async (args: { companyId: string; status?: ObligationStatus }) => {
        const list = await client.obligations(BigInt(args.companyId), args.status ? { status: args.status } : {});
        return json({
          companyId: args.companyId,
          count: list.length,
          obligations: list.map((obligation) => ({
            obligationId: obligation.obligationId,
            beneficiary: obligation.beneficiary,
            amount: money(client, obligation.totalAmount),
            settledAmount: money(client, obligation.settledAmount),
            status: obligation.status,
            category: obligation.category,
            requestId: obligation.requestId,
            createdBy: obligation.createdBy,
            dueDate: obligation.dueDate,
            createdAt: obligation.createdAt,
          })),
        });
      },
    },

    evidence_lookup: {
      title: 'Evidence',
      description:
        'Evidence records for a company (one per settlement or recorded denial), or one record by its settlement digest: actor, decision, authority class, context hash and policy version. Read-only.',
      inputSchema: {
        companyId: companyId.optional(),
        settlementDigest: z.string().regex(/^0x[0-9a-fA-F]{64}$/).optional(),
      },
      handler: async (args: { companyId?: string; settlementDigest?: string }) => {
        if (!args.companyId && !args.settlementDigest) {
          return { ...json({ error: 'give companyId or settlementDigest' }), isError: true };
        }
        if (args.settlementDigest) {
          const record = await client.evidenceOf(args.settlementDigest as Hex);
          return json({ evidence: record });
        }
        const records = await client.evidence(BigInt(args.companyId!));
        return json({ companyId: args.companyId, count: records.length, evidence: records });
      },
    },

    propose_obligation: {
      title: 'Propose an obligation',
      description:
        'Submit a typed request that the company owes `amount` to `beneficiary`. This records what is owed and nothing else: it moves no money, grants no authority, and the contract decides whether any later payment is permitted. The request id is derived from companyId and reference, so a retry is refused rather than duplicated.',
      inputSchema: {
        companyId,
        beneficiary: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
        amount: z
          .string()
          .regex(/^\d+(\.\d+)?$/)
          .describe(`Decimal amount of ${'the settlement asset'}, at most ${client.asset.decimals} decimals`),
        reference: z.string().min(1).max(120).describe('Unique per company; becomes the obligation request id'),
        category: z.string().regex(/^0x[0-9a-fA-F]{64}$/).optional().describe('bytes32 budget category'),
        dueDate: z.string().regex(/^\d+$/).optional().describe('Unix seconds, as a decimal string'),
      },
      handler: async (args: {
        companyId: string;
        beneficiary: string;
        amount: string;
        reference: string;
        category?: string;
        dueDate?: string;
      }) => {
        const id = BigInt(args.companyId);
        const prepared = client.prepareProposeObligation({
          companyId: id,
          beneficiary: args.beneficiary as Hex,
          amount: parseAmount(args.amount, client.asset.decimals),
          reference: args.reference,
          ...(args.category ? { category: args.category as Hex } : {}),
          ...(args.dueDate ? { dueDate: BigInt(args.dueDate) } : {}),
        });

        const base = {
          companyId: args.companyId,
          requestId: requestIdFor(id, args.reference),
          amount: money(client, parseAmount(args.amount, client.asset.decimals)),
          prepared: {
            to: prepared.to,
            data: prepared.data,
            value: prepared.value.toString(),
            chainId: prepared.chainId,
            description: prepared.description,
          },
        };

        if (!wallet) {
          return json({
            ...base,
            submitted: null,
            note: 'No execution key is configured, so this tool prepared the transaction and stopped. Sign and send it from a key that acts for the company; proposing an obligation confers no spending authority.',
          });
        }

        const hash = await client.send(wallet, prepared);
        return json({
          ...base,
          submitted: hash,
          note: 'The obligation is proposed. A controller must approve it before any payment can be authorised, and the mandate still decides whether the payment is permitted.',
        });
      },
    },
  } as const;
}
