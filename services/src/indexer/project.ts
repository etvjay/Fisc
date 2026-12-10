import type { Db } from '../db/database.ts';
import { one } from '../db/database.ts';
import type { Address } from '../domain/types.ts';
import type { DecodedLog } from './decode.ts';

/**
 * Folding one decoded event into the projections.
 *
 * Every handler is written so that replaying the same log twice is harmless: apply is
 * delete-then-insert for state rows, and idempotent inserts for event rows. That is what
 * makes "re-read the window on a hash mismatch" safe — a reorg rewind and a replay after
 * a crash are the same operation.
 */

export interface ProjectContext {
  readonly db: Db;
  /** Lowercased treasury address -> company id, learned from CompanyCreated/ManifestAttached. */
  readonly treasuryToCompany: Map<string, string>;
}

export function applyEvent(context: ProjectContext, event: DecodedLog, blockTimestamp = 0): void {
  const { db } = context;
  const block = event.blockNumber;
  const tx = event.transactionHash;
  const hash = event.blockHash;

  switch (event.name) {
    case 'CompanyCreated':
    case 'CompanyRegistered': {
      const companyId = text(event, 'companyId');
      const tokenId = optionalText(event, 'tokenId');
      const controller = text(event, 'controller');
      const treasury = optionalText(event, 'treasury');
      const executionModule = optionalText(event, 'executionModule');
      const name = optionalText(event, 'name');
      db.prepare(
        `INSERT INTO companies(company_id, token_id, name, controller, treasury, execution_module,
                               manifest_version, created_block, created_tx, block_hash)
         VALUES(?,?,?,?,?,?,1,?,?,?)
         ON CONFLICT(company_id) DO UPDATE SET
           token_id = COALESCE(excluded.token_id, companies.token_id),
           name = COALESCE(excluded.name, companies.name),
           controller = excluded.controller,
           treasury = COALESCE(excluded.treasury, companies.treasury),
           execution_module = COALESCE(excluded.execution_module, companies.execution_module),
           manifest_version = companies.manifest_version + (companies.block_hash <> excluded.block_hash)`,
      ).run(companyId, tokenId, name, controller, treasury, executionModule, block, tx, hash);
      if (treasury) context.treasuryToCompany.set(treasury.toLowerCase(), companyId);
      break;
    }

    case 'ManifestAttached': {
      const companyId = text(event, 'companyId');
      const treasury = optionalText(event, 'treasury');
      const module = optionalText(event, 'executionModule');
      db.prepare(
        `UPDATE companies SET treasury = COALESCE(?, treasury),
                              execution_module = COALESCE(?, execution_module),
                              manifest_version = manifest_version + 1
         WHERE company_id = ?`,
      ).run(treasury, module, companyId);
      if (treasury) context.treasuryToCompany.set(treasury.toLowerCase(), companyId);
      break;
    }

    case 'ControlVersionBumped': {
      const companyId = text(event, 'companyId');
      const version = text(event, 'newVersion');
      db.prepare(
        `INSERT INTO control_versions(company_id, version, by, block_number, tx_hash, block_hash)
         VALUES(?,?,?,?,?,?) ON CONFLICT(company_id, version) DO NOTHING`,
      ).run(companyId, version, optionalText(event, 'by'), block, tx, hash);
      break;
    }

    case 'ControlMutatorSet':
      // Registry configuration, not company state. Kept in chain_events for the audit trail.
      break;

    case 'AgentRegistered': {
      const agentId = text(event, 'agentId');
      db.prepare(
        `INSERT INTO agent_identities(agent_id, operator, block_number, tx_hash, block_hash)
         VALUES(?,?,?,?,?)
         ON CONFLICT(agent_id) DO UPDATE SET operator = excluded.operator,
           block_number = excluded.block_number, tx_hash = excluded.tx_hash, block_hash = excluded.block_hash`,
      ).run(agentId, text(event, 'operator'), block, tx, hash);
      break;
    }

    case 'OperatorRotated': {
      const agentId = text(event, 'agentId');
      db.prepare('UPDATE agent_identities SET operator = ?, block_number = ?, tx_hash = ?, block_hash = ? WHERE agent_id = ?').run(
        text(event, 'newOperator'),
        block,
        tx,
        hash,
        agentId,
      );
      break;
    }

    case 'AgentAppointed': {
      const companyId = text(event, 'companyId');
      const agentId = text(event, 'agentId');
      db.prepare(
        `INSERT INTO appointments(company_id, agent_id, execution_key, status, control_version,
                                  block_number, tx_hash, block_hash, revoked_block, revoked_tx)
         VALUES(?,?,?,'active',?,?,?,?,NULL,NULL)
         ON CONFLICT(company_id, agent_id) DO UPDATE SET
           execution_key = excluded.execution_key, status = 'active',
           control_version = excluded.control_version, block_number = excluded.block_number,
           tx_hash = excluded.tx_hash, block_hash = excluded.block_hash,
           revoked_block = NULL, revoked_tx = NULL`,
      ).run(companyId, agentId, text(event, 'executionKey'), optionalText(event, 'controlVersion'), block, tx, hash);
      break;
    }

    case 'AppointmentRevoked': {
      db.prepare(
        `UPDATE appointments SET status = 'revoked', revoked_block = ?, revoked_tx = ?, block_hash = ?
         WHERE company_id = ? AND agent_id = ?`,
      ).run(block, tx, hash, text(event, 'companyId'), text(event, 'agentId'));
      break;
    }

    case 'MandateIssued': {
      db.prepare(
        `INSERT INTO mandates(mandate_id, company_id, version, asset, per_tx_cap, daily_cap, monthly_cap,
                              valid_from, valid_until, status, issued_control_version,
                              block_number, tx_hash, block_hash)
         VALUES(?,?,?,?,?,?,?,?,?,'active',?,?,?,?)
         ON CONFLICT(mandate_id) DO UPDATE SET
           version = excluded.version, asset = excluded.asset, per_tx_cap = excluded.per_tx_cap,
           daily_cap = excluded.daily_cap, monthly_cap = excluded.monthly_cap,
           valid_from = excluded.valid_from, valid_until = excluded.valid_until, status = 'active',
           issued_control_version = excluded.issued_control_version,
           block_number = excluded.block_number, tx_hash = excluded.tx_hash, block_hash = excluded.block_hash`,
      ).run(
        text(event, 'mandateId'),
        text(event, 'companyId'),
        text(event, 'version'),
        text(event, 'asset'),
        text(event, 'perTxCap'),
        text(event, 'dailyCap'),
        text(event, 'monthlyCap'),
        text(event, 'validFrom'),
        text(event, 'validUntil'),
        optionalText(event, 'controlVersion'),
        block,
        tx,
        hash,
      );
      break;
    }

    case 'MandateRevised': {
      const superseded = optionalText(event, 'supersededMandateId');
      if (superseded) {
        db.prepare(`UPDATE mandates SET status = 'superseded', superseded_by = ? WHERE mandate_id = ?`).run(
          text(event, 'mandateId'),
          superseded,
        );
      }
      db.prepare(
        `UPDATE mandates SET version = ?, status = 'active', block_number = ?, tx_hash = ?, block_hash = ?
         WHERE mandate_id = ?`,
      ).run(text(event, 'version'), block, tx, hash, text(event, 'mandateId'));
      break;
    }

    case 'MandatePaused':
      db.prepare(`UPDATE mandates SET status = 'suspended', block_number = ?, tx_hash = ?, block_hash = ? WHERE mandate_id = ?`).run(
        block,
        tx,
        hash,
        text(event, 'mandateId'),
      );
      break;

    case 'MandateResumedEvent':
      db.prepare(`UPDATE mandates SET status = 'active', block_number = ?, tx_hash = ?, block_hash = ? WHERE mandate_id = ?`).run(
        block,
        tx,
        hash,
        text(event, 'mandateId'),
      );
      break;

    case 'MandateRevokedEvent':
      db.prepare(`UPDATE mandates SET status = 'revoked', block_number = ?, tx_hash = ?, block_hash = ? WHERE mandate_id = ?`).run(
        block,
        tx,
        hash,
        text(event, 'mandateId'),
      );
      break;

    case 'SpendConsumed': {
      db.prepare(
        `INSERT INTO spend_counters(company_id, asset, day_spent, month_spent, amount, block_number, tx_hash, block_hash)
         VALUES(?,?,?,?,?,?,?,?)
         ON CONFLICT(company_id, asset, block_number, tx_hash) DO UPDATE SET
           day_spent = excluded.day_spent, month_spent = excluded.month_spent, amount = excluded.amount`,
      ).run(
        text(event, 'companyId'),
        text(event, 'asset'),
        text(event, 'daySpent'),
        text(event, 'monthSpent'),
        text(event, 'amount'),
        block,
        tx,
        hash,
      );
      break;
    }

    case 'ObligationProposed': {
      db.prepare(
        `INSERT INTO obligations(obligation_id, company_id, recipient, asset, amount, request_id,
                                 status, created_by, category, created_block, created_tx, block_hash)
         VALUES(?,?,?,?,?,?,'proposed',?,?,?,?,?)
         ON CONFLICT(obligation_id) DO UPDATE SET
           recipient = excluded.recipient, asset = excluded.asset, amount = excluded.amount,
           request_id = excluded.request_id, status = 'proposed',
           created_by = COALESCE(excluded.created_by, obligations.created_by),
           category = COALESCE(excluded.category, obligations.category),
           created_block = excluded.created_block, created_tx = excluded.created_tx,
           block_hash = excluded.block_hash, settled_block = NULL, settled_tx = NULL`,
      ).run(
        text(event, 'obligationId'),
        text(event, 'companyId'),
        text(event, 'recipient'),
        text(event, 'asset'),
        text(event, 'amount'),
        text(event, 'requestId'),
        optionalText(event, 'createdBy'),
        optionalText(event, 'category'),
        block,
        tx,
        hash,
      );
      break;
    }

    case 'ObligationApproved':
      db.prepare(`UPDATE obligations SET status = 'approved', block_hash = ? WHERE obligation_id = ?`).run(
        hash,
        text(event, 'obligationId'),
      );
      break;

    case 'ObligationCancelled':
      db.prepare(`UPDATE obligations SET status = 'cancelled', block_hash = ? WHERE obligation_id = ?`).run(
        hash,
        text(event, 'obligationId'),
      );
      break;

    case 'ObligationSettled':
      db.prepare(
        `UPDATE obligations SET status = 'settled', settled_block = ?, settled_tx = ?, block_hash = ?
         WHERE obligation_id = ?`,
      ).run(block, tx, hash, text(event, 'obligationId'));
      break;

    case 'PaymentExecuted':
      // Treasury outflow. The treasury has no company id in its event, so the company
      // comes from the address map built from CompanyCreated — never from log position.
      break;

    case 'PaymentSettled': {
      const digest = text(event, 'approvalDigest');
      db.prepare(
        `INSERT INTO settlements(settlement_digest, company_id, obligation_id, request_id, mandate_id,
                                 mandate_version, agent_id, recipient, asset, amount, control_version,
                                 nonce, authority_class, category, block_number, tx_hash, block_hash,
                                 log_index, timestamp)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(settlement_digest) DO UPDATE SET
           block_number = excluded.block_number, tx_hash = excluded.tx_hash,
           block_hash = excluded.block_hash, log_index = excluded.log_index,
           timestamp = excluded.timestamp`,
      ).run(
        digest,
        text(event, 'companyId'),
        text(event, 'obligationId'),
        text(event, 'requestId'),
        text(event, 'mandateId'),
        text(event, 'mandateVersion'),
        text(event, 'agentId'),
        text(event, 'recipient'),
        text(event, 'asset'),
        text(event, 'amount'),
        text(event, 'controlVersion'),
        text(event, 'nonce'),
        optionalText(event, 'authorityClass') ?? 'human',
        optionalText(event, 'category'),
        block,
        tx,
        hash,
        event.logIndex,
        blockTimestamp,
      );
      break;
    }

    case 'FounderTransferProposed':
      // Recorded for the activity timeline. Nothing moves until the pending founder accepts.
      break;

    case 'FounderTransferred': {
      // v2 governance: the controller is now the accepting founder. The epoch bump that
      // makes old approvals stale arrives separately as ControlVersionBumped, which is the
      // event the design rests on — this one only updates who the controller is.
      db.prepare('UPDATE companies SET controller = ?, governance = ?, block_hash = ? WHERE company_id = ?').run(
        text(event, 'to'),
        text(event, 'to'),
        hash,
        text(event, 'companyId'),
      );
      break;
    }


    default:
      break;
  }
}

/**
 * Delete every projected row derived from blocks at or above `fromBlock`. Used by the
 * reorg rewind: a row whose block hash is no longer canonical must not survive.
 */
export function rewind(db: Db, fromBlock: number): void {
  const statements = [
    'DELETE FROM companies WHERE created_block >= ?',
    'DELETE FROM control_versions WHERE block_number >= ?',
    'DELETE FROM agent_identities WHERE block_number >= ?',
    'DELETE FROM appointments WHERE block_number >= ?',
    'DELETE FROM mandates WHERE block_number >= ?',
    'DELETE FROM obligations WHERE created_block >= ?',
    'DELETE FROM settlements WHERE block_number >= ?',
    'DELETE FROM spend_counters WHERE block_number >= ?',
    'DELETE FROM chain_events WHERE block_number >= ?',
    'DELETE FROM indexed_blocks WHERE number >= ?',
  ];
  for (const sql of statements) db.prepare(sql).run(fromBlock);
}

function text(event: DecodedLog, field: string): string {
  const value = event.args[field];
  if (value === undefined || value === null) {
    throw new Error(`${event.name} at block ${event.blockNumber}: missing field ${field}`);
  }
  return String(value);
}

function optionalText(event: DecodedLog, field: string): string | null {
  const value = event.args[field];
  return value === undefined || value === null ? null : String(value);
}

/** Company id for an event whose own payload carries none (`PaymentExecuted`). */
export function companyForEvent(context: ProjectContext, event: DecodedLog): string | null {
  if (event.companyId) return event.companyId;
  const mapped = context.treasuryToCompany.get(event.address.toLowerCase());
  if (mapped) return mapped;
  const row = one<{ company_id: string }>(
    context.db,
    'SELECT company_id FROM companies WHERE lower(treasury) = ?',
    event.address.toLowerCase(),
  );
  return row?.company_id ?? null;
}
