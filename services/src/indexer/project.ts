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
      // v2 carries the manifest version explicitly; v1 does not, so it bumps by one.
      const explicitVersion = optionalText(event, 'manifestVersion');
      db.prepare(
        `UPDATE companies SET treasury = COALESCE(?, treasury),
                              execution_module = COALESCE(?, execution_module),
                              manifest_version = COALESCE(?, manifest_version + 1)
         WHERE company_id = ?`,
      ).run(treasury, module, explicitVersion === null ? null : Number(explicitVersion), companyId);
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
      // v3 adds appointmentId and expiresAt; v2 logs carry neither and write NULL. The
      // mandate link arrives separately as AppointmentMandateUpdated.
      db.prepare(
        `INSERT INTO appointments(company_id, agent_id, execution_key, status, control_version,
                                  block_number, tx_hash, block_hash, revoked_block, revoked_tx,
                                  appointment_id, expires_at)
         VALUES(?,?,?,'active',?,?,?,?,NULL,NULL,?,?)
         ON CONFLICT(company_id, agent_id) DO UPDATE SET
           execution_key = excluded.execution_key, status = 'active',
           control_version = excluded.control_version, block_number = excluded.block_number,
           tx_hash = excluded.tx_hash, block_hash = excluded.block_hash,
           revoked_block = NULL, revoked_tx = NULL,
           appointment_id = COALESCE(excluded.appointment_id, appointments.appointment_id),
           expires_at = COALESCE(excluded.expires_at, appointments.expires_at)`,
      ).run(
        companyId,
        agentId,
        text(event, 'executionKey'),
        optionalText(event, 'controlVersion'),
        block,
        tx,
        hash,
        optionalText(event, 'appointmentId'),
        optionalText(event, 'expiresAt'),
      );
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
      // v2 adds autonomousLimit and conditionalLimit; their presence is what distinguishes a
      // mandate that permits autonomous spending from a v1 one that permits none.
      const autonomous = optionalText(event, 'autonomousLimit');
      const conditional = optionalText(event, 'conditionalLimit');
      const authorityClass =
        autonomous === null ? 'none' : autonomous === '0' ? 'human' : 'conditional';
      db.prepare(
        `INSERT INTO mandates(mandate_id, company_id, version, asset, per_tx_cap, daily_cap, monthly_cap,
                              valid_from, valid_until, status, issued_control_version,
                              authority_class, autonomous_limit, conditional_limit,
                              issued_block, block_number, tx_hash, block_hash)
         VALUES(?,?,?,?,?,?,?,?,?,'active',?,?,?,?,?,?,?,?)
         ON CONFLICT(mandate_id) DO UPDATE SET
           version = excluded.version, asset = excluded.asset, per_tx_cap = excluded.per_tx_cap,
           daily_cap = excluded.daily_cap, monthly_cap = excluded.monthly_cap,
           valid_from = excluded.valid_from, valid_until = excluded.valid_until, status = 'active',
           issued_control_version = excluded.issued_control_version,
           authority_class = excluded.authority_class,
           autonomous_limit = excluded.autonomous_limit,
           conditional_limit = excluded.conditional_limit,
           issued_block = excluded.issued_block,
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
        authorityClass,
        autonomous,
        conditional,
        block,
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
      db.prepare(
        `UPDATE mandates SET status = 'suspended', suspended_block = ?, block_number = ?, tx_hash = ?, block_hash = ?
         WHERE mandate_id = ?`,
      ).run(block, block, tx, hash, text(event, 'mandateId'));
      break;

    case 'MandateResumedEvent':
      db.prepare(
        `UPDATE mandates SET status = 'active', suspended_block = NULL, block_number = ?, tx_hash = ?, block_hash = ?
         WHERE mandate_id = ?`,
      ).run(block, tx, hash, text(event, 'mandateId'));
      break;

    case 'MandateRevokedEvent':
      // `revoked_block` is what lets a denial be explained by the mandate that refused it,
      // rather than by whichever mandate happens to be active when someone reads the API.
      db.prepare(
        `UPDATE mandates SET status = 'revoked', revoked_block = ?, block_number = ?, tx_hash = ?, block_hash = ?
         WHERE mandate_id = ?`,
      ).run(block, block, tx, hash, text(event, 'mandateId'));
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
        `INSERT INTO obligations(obligation_id, company_id, recipient, asset, amount, total_amount,
                                 request_id, status, created_by, category, created_block, created_tx, block_hash)
         VALUES(?,?,?,?,?,?,?,'proposed',?,?,?,?,?)
         ON CONFLICT(obligation_id) DO UPDATE SET
           recipient = excluded.recipient, asset = excluded.asset, amount = excluded.amount,
           total_amount = excluded.total_amount,
           request_id = excluded.request_id, status = 'proposed',
           created_by = COALESCE(excluded.created_by, obligations.created_by),
           category = COALESCE(excluded.category, obligations.category),
           created_block = excluded.created_block, created_tx = excluded.created_tx,
           block_hash = excluded.block_hash, settled_block = NULL, settled_tx = NULL`,
      ).run(
        text(event, 'obligationId'),
        text(event, 'companyId'),
        // v3 renames `recipient` to `beneficiary` and `amount` to `totalAmount`, with the same
        // types, so both versions share a topic0 and are told apart by which fields exist.
        optionalText(event, 'beneficiary') ?? text(event, 'recipient'),
        text(event, 'asset'),
        // `amount` is written for every version so a v2 client keeps reading the same column;
        // `total_amount` is the v3 name for the same number. Both are filled from whichever
        // name the decoded log carries: v1 and v3 share a topic0, so the decoder may have
        // matched the v1 definition and named the field `amount`.
        optionalText(event, 'totalAmount') ?? optionalText(event, 'amount') ?? text(event, 'totalAmount'),
        optionalText(event, 'totalAmount') ?? optionalText(event, 'amount'),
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

    case 'ObligationSettled': {
      // v3 carries settledAmount explicitly. v2 does not, so the fallback is the obligation's
      // own total, read from the row rather than assumed.
      const settledAmount = optionalText(event, 'settledAmount');
      db.prepare(
        `UPDATE obligations SET status = 'settled', settled_block = ?, settled_tx = ?, block_hash = ?,
                                settled_amount = COALESCE(?, total_amount, amount)
         WHERE obligation_id = ?`,
      ).run(block, tx, hash, settledAmount, text(event, 'obligationId'));
      break;
    }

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
    case 'FounderTransferCancelled':
      // Recorded for the activity timeline. Nothing moves until the pending founder accepts.
      break;

    case 'GovernanceSet':
      // Registry-wide pointer to the governance module, not per-company state.
      break;

    case 'CompanyPauseSet': {
      const paused = event.args['paused'] === true ? 1 : 0;
      db.prepare('UPDATE companies SET paused = ?, block_hash = ? WHERE company_id = ?').run(
        paused,
        hash,
        text(event, 'companyId'),
      );
      break;
    }

    case 'PolicyVersionSet':
      // Which policy ruleset was in force. Kept in chain_events; the evidence record carries
      // the same commitment per settlement, which is the one an auditor correlates.
      break;

    case 'PaymentDenied': {
      db.prepare(
        `INSERT INTO denials(company_id, obligation_id, request_id, authority_class, reason,
                             approval_digest, block_number, tx_hash, block_hash, log_index, timestamp)
         VALUES(?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(tx_hash, log_index) DO UPDATE SET
           authority_class = excluded.authority_class, reason = excluded.reason,
           approval_digest = excluded.approval_digest, block_hash = excluded.block_hash`,
      ).run(
        text(event, 'companyId'),
        text(event, 'obligationId'),
        text(event, 'requestId'),
        optionalText(event, 'authorityClass') ?? 'none',
        text(event, 'reason'),
        text(event, 'approvalDigest'),
        block,
        tx,
        hash,
        event.logIndex,
        blockTimestamp,
      );
      break;
    }

    case 'EvidenceRecorded': {
      db.prepare(
        `INSERT INTO evidence_records(settlement_digest, company_id, obligation_id, decision,
                                      authority_class, actor, block_number, tx_hash, block_hash, log_index)
         VALUES(?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(settlement_digest) DO UPDATE SET
           decision = excluded.decision, authority_class = excluded.authority_class,
           actor = COALESCE(excluded.actor, evidence_records.actor),
           block_number = excluded.block_number, tx_hash = excluded.tx_hash,
           block_hash = excluded.block_hash, log_index = excluded.log_index`,
      ).run(
        text(event, 'settlementDigest'),
        text(event, 'companyId'),
        text(event, 'obligationId'),
        optionalText(event, 'decision') ?? '',
        optionalText(event, 'authorityClass') ?? 'none',
        optionalText(event, 'actor'),
        block,
        tx,
        hash,
        event.logIndex,
      );
      break;
    }

    case 'InstrumentProposed': {
      db.prepare(
        `INSERT INTO instruments(instrument_id, company_id, participant, kind, terms_hash, status,
                                 accrued_amount, block_number, tx_hash, block_hash)
         VALUES(?,?,?,?,?,'proposed','0',?,?,?)
         ON CONFLICT(instrument_id) DO UPDATE SET
           participant = excluded.participant, kind = excluded.kind,
           terms_hash = excluded.terms_hash, status = 'proposed',
           block_number = excluded.block_number, tx_hash = excluded.tx_hash,
           block_hash = excluded.block_hash`,
      ).run(
        text(event, 'instrumentId'),
        text(event, 'companyId'),
        text(event, 'participant'),
        instrumentKindName(optionalText(event, 'kind')),
        text(event, 'termsHash'),
        block,
        tx,
        hash,
      );
      break;
    }

    case 'InstrumentAccepted':
    case 'InstrumentActivated':
    case 'InstrumentSuspended':
    case 'InstrumentResumed': {
      const status =
        event.name === 'InstrumentAccepted'
          ? 'accepted'
          : event.name === 'InstrumentActivated'
            ? 'active'
            : event.name === 'InstrumentSuspended'
              ? 'suspended'
              : 'active';
      db.prepare('UPDATE instruments SET status = ?, block_hash = ? WHERE instrument_id = ?').run(
        status,
        hash,
        text(event, 'instrumentId'),
      );
      break;
    }

    case 'InstrumentTerminated': {
      // Status changes; `accrued_amount` is deliberately untouched, because terminating an
      // instrument must not delete the entitlement it has already accrued.
      db.prepare(
        `UPDATE instruments SET status = 'terminated',
                                accrued_amount = COALESCE(?, accrued_amount), block_hash = ?
         WHERE instrument_id = ?`,
      ).run(optionalText(event, 'accruedAmount'), hash, text(event, 'instrumentId'));
      break;
    }

    case 'InstrumentAccrued': {
      db.prepare('UPDATE instruments SET accrued_amount = ?, block_hash = ? WHERE instrument_id = ?').run(
        text(event, 'accruedAmount'),
        hash,
        text(event, 'instrumentId'),
      );
      break;
    }

    case 'ParticipantRegistered': {
      db.prepare(
        `INSERT INTO participants(participant_id, company_id, account, role, consent_ref, status,
                                  created_at, terminated_at, block_number, tx_hash, block_hash)
         VALUES(?,?,?,?,?,'proposed',?,NULL,?,?,?)
         ON CONFLICT(participant_id) DO UPDATE SET
           account = excluded.account, role = excluded.role,
           status = 'proposed', created_at = excluded.created_at,
           terminated_at = NULL, block_number = excluded.block_number,
           tx_hash = excluded.tx_hash, block_hash = excluded.block_hash`,
      ).run(
        text(event, 'participantId'),
        text(event, 'companyId'),
        text(event, 'account'),
        optionalText(event, 'role'),
        optionalText(event, 'consentRef'),
        blockTimestamp === 0 ? null : blockTimestamp,
        block,
        tx,
        hash,
      );
      break;
    }

    case 'ParticipantStatusChanged': {
      // `terminatedAt` is written once, when the participant reaches Terminated. Terminated is
      // terminal, so a later event cannot walk it back; the status string is what changes.
      const status = participantStatusName(optionalText(event, 'status'));
      db.prepare(
        `UPDATE participants SET status = ?,
                                terminated_at = CASE WHEN ? = 'terminated' THEN ? ELSE terminated_at END,
                                block_hash = ?
         WHERE participant_id = ?`,
      ).run(status, status, blockTimestamp === 0 ? null : blockTimestamp, hash, text(event, 'participantId'));
      break;
    }

    case 'ParticipantConsentSet':
      db.prepare('UPDATE participants SET consent_ref = ?, block_hash = ? WHERE participant_id = ?').run(
        optionalText(event, 'consentRef'),
        hash,
        text(event, 'participantId'),
      );
      break;

    case 'ObligationFunded': {
      // An attestation, not a gate: `available` is the treasury balance the controller saw.
      // Both approved and funded are settleable, so this cannot be treated as a precondition.
      db.prepare(
        `UPDATE obligations SET status = 'funded', block_hash = ?
         WHERE obligation_id = ? AND status = 'approved'`,
      ).run(hash, text(event, 'obligationId'));
      break;
    }

    case 'CompanyStatusChanged':
      db.prepare('UPDATE companies SET status = ?, block_hash = ? WHERE company_id = ?').run(
        companyStatusName(optionalText(event, 'status')),
        hash,
        text(event, 'companyId'),
      );
      break;

    case 'RecipientAllowedSet': {
      const allowed = event.args['allowed'] === true ? 1 : 0;
      db.prepare(
        `INSERT INTO mandate_recipients(mandate_id, recipient, allowed, block_number, tx_hash, block_hash)
         VALUES(?,?,?,?,?,?)
         ON CONFLICT(mandate_id, recipient) DO UPDATE SET
           allowed = excluded.allowed, block_number = excluded.block_number,
           tx_hash = excluded.tx_hash, block_hash = excluded.block_hash`,
      ).run(text(event, 'mandateId'), text(event, 'recipient'), allowed, block, tx, hash);
      break;
    }

    case 'AppointmentSuspended':
    case 'AppointmentResumed':
      db.prepare('UPDATE appointments SET status = ?, block_hash = ? WHERE company_id = ? AND agent_id = ?').run(
        event.name === 'AppointmentSuspended' ? 'suspended' : 'active',
        hash,
        text(event, 'companyId'),
        text(event, 'agentId'),
      );
      break;

    case 'AppointmentMandateUpdated':
      db.prepare(
        `UPDATE appointments SET mandate_id = ?, mandate_version = ?, block_hash = ?
         WHERE appointment_id = ?`,
      ).run(
        text(event, 'mandateId'),
        text(event, 'mandateVersion'),
        hash,
        text(event, 'appointmentId'),
      );
      break;

    case 'RecipientCapSet':
    case 'CategoryCapSet':
    case 'AssetCapSet':
      // Optional caps beyond the mandate's three. Recorded in chain_events; the contract
      // enforces them at settlement and that is the check that counts.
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


    // v4 change of control. Each transition upserts the proposal row the `AcquisitionProposed`
    // event created. A range that starts mid-lifecycle still records the phase it saw, with the
    // fields it does not know left null rather than guessed.
    case 'AcquisitionProposed':
      upsertAcquisition(db, event, 'proposed', false, {
        proposer: optionalText(event, 'proposer'),
        acquirer: optionalText(event, 'acquirer'),
        consideration_asset: optionalText(event, 'considerationAsset'),
        consideration_amount: optionalText(event, 'considerationAmount'),
        terms_hash: optionalText(event, 'termsHash'),
        expires_at: optionalNumber(event, 'expiresAt'),
      });
      break;

    case 'AcquisitionApproved':
      upsertAcquisition(db, event, 'approved', false, {
        approver: optionalText(event, 'approver'),
        approval_epoch: optionalText(event, 'approvalEpoch'),
      });
      break;

    case 'ConsiderationRecorded':
      upsertAcquisition(db, event, 'consideration', false, {
        consideration_asset: optionalText(event, 'asset'),
        consideration_amount: optionalText(event, 'amount'),
        consideration_escrowed: event.args['escrowed'] === true ? 1 : 0,
        consideration_hash: optionalText(event, 'considerationHash'),
      });
      break;

    case 'ObligationReconciled':
      upsertAcquisition(db, event, 'reconciled', false, {
        reconciliation_hash: optionalText(event, 'reconciliationHash'),
        open_obligations: optionalText(event, 'openObligations'),
        inherited_mandate_id: optionalText(event, 'inheritedMandateId'),
        inherited_agent_count: optionalText(event, 'inheritedAgentCount'),
      });
      break;

    case 'AuthoritiesFrozen':
      upsertAcquisition(db, event, 'frozen', false, {
        agent_count: optionalText(event, 'agentCount'),
        rotation_hash: optionalText(event, 'rotationHash'),
      });
      break;

    case 'AcquisitionCompleted':
      upsertAcquisition(db, event, 'completed', true, {
        previous_controller: optionalText(event, 'previousController'),
        acquirer: optionalText(event, 'acquirer'),
        approval_epoch: optionalText(event, 'approvalEpoch'),
        transfer_epoch: optionalText(event, 'transferEpoch'),
        reconciliation_hash: optionalText(event, 'reconciliationHash'),
      });
      break;

    case 'AcquisitionRejected':
    case 'AcquisitionCancelled':
    case 'AcquisitionExpired':
      upsertAcquisition(db, event, event.name === 'AcquisitionRejected'
        ? 'rejected'
        : event.name === 'AcquisitionCancelled' ? 'cancelled' : 'expired', true, {});
      break;

    case 'DueDiligenceGranted':
    case 'DueDiligenceRevoked': {
      const proposalId = text(event, 'proposalId');
      const grantee = text(event, 'grantee');
      const scope = text(event, 'scope');
      const status = event.name === 'DueDiligenceGranted' ? 'granted' : 'revoked';
      db.prepare(
        `INSERT INTO acquisition_grants(proposal_id, company_id, grantee, scope, expires_at, status,
                                        block_number, tx_hash, block_hash)
         VALUES(?,?,?,?,?,?,?,?,?)
         ON CONFLICT(proposal_id, grantee, scope) DO UPDATE SET
           expires_at = COALESCE(excluded.expires_at, acquisition_grants.expires_at),
           status = excluded.status, block_number = excluded.block_number,
           tx_hash = excluded.tx_hash, block_hash = excluded.block_hash`,
      ).run(
        proposalId,
        text(event, 'companyId'),
        grantee,
        scope,
        optionalNumber(event, 'expiresAt'),
        status,
        block,
        tx,
        hash,
      );
      break;
    }

    // v4 standing payment instructions and the governance rule-set version. A schedule is a
    // series: the creation row holds the instruction, and each run is its own row naming the
    // obligation the contract materialised for it.
    case 'ScheduleCreated': {
      const companyId = text(event, 'companyId');
      // The creator is not in the log. `createSchedule` requires msg.sender to be the company's
      // controller, so the controller row the projection holds for this company is the creator —
      // and when the company is outside the window the honest answer is null.
      const controller = one<{ controller: string }>(
        db,
        'SELECT controller FROM companies WHERE company_id = ?',
        companyId,
      );
      db.prepare(
        `INSERT INTO schedules(schedule_id, company_id, beneficiary, asset, amount, category,
                               interval_seconds, start_at, end_at, max_runs, status,
                               created_by, created_block, created_tx, block_hash)
         VALUES(?,?,?,?,?,?,?,?,?,?,'active',?,?,?,?)
         ON CONFLICT(schedule_id) DO UPDATE SET
           company_id = excluded.company_id, beneficiary = excluded.beneficiary,
           asset = excluded.asset, amount = excluded.amount,
           category = COALESCE(excluded.category, schedules.category),
           interval_seconds = excluded.interval_seconds, start_at = excluded.start_at,
           end_at = excluded.end_at, max_runs = excluded.max_runs, status = 'active',
           status_block = NULL,
           created_by = COALESCE(excluded.created_by, schedules.created_by),
           created_block = excluded.created_block, created_tx = excluded.created_tx,
           block_hash = excluded.block_hash`,
      ).run(
        text(event, 'scheduleId'),
        companyId,
        text(event, 'beneficiary'),
        text(event, 'asset'),
        text(event, 'amount'),
        optionalText(event, 'category'),
        text(event, 'interval'),
        Number(text(event, 'start')),
        Number(text(event, 'end')),
        Number(text(event, 'maxRuns')),
        controller?.controller ?? null,
        block,
        tx,
        hash,
      );
      break;
    }

    case 'ScheduleRan': {
      const scheduleId = text(event, 'scheduleId');
      const companyId = text(event, 'companyId');
      const obligationId = text(event, 'obligationId');
      const runIndex = Number(text(event, 'runIndex'));
      db.prepare(
        `INSERT INTO schedule_runs(schedule_id, run_index, company_id, obligation_id,
                                   block_number, tx_hash, block_hash, log_index, ran_at)
         VALUES(?,?,?,?,?,?,?,?,?)
         ON CONFLICT(schedule_id, run_index) DO UPDATE SET
           obligation_id = excluded.obligation_id, block_number = excluded.block_number,
           tx_hash = excluded.tx_hash, block_hash = excluded.block_hash,
           log_index = excluded.log_index, ran_at = excluded.ran_at`,
      ).run(scheduleId, runIndex, companyId, obligationId, block, tx, hash, event.logIndex,
        blockTimestamp === 0 ? null : blockTimestamp);
      // `runSchedule` writes the run obligation with the schedule's own category and creator,
      // and emits `ObligationProposed` for it, so those columns are null on the obligation row.
      // Filling them from the schedule records what the contract did, and COALESCE keeps any
      // value the obligation already carries.
      db.prepare(
        `UPDATE obligations SET
           category = COALESCE(category, (SELECT category FROM schedules WHERE schedule_id = ?)),
           created_by = COALESCE(created_by, (SELECT created_by FROM schedules WHERE schedule_id = ?))
         WHERE obligation_id = ?`,
      ).run(scheduleId, scheduleId, obligationId);
      break;
    }

    case 'ScheduleCancelled':
    case 'ScheduleCompleted': {
      const status = event.name === 'ScheduleCancelled' ? 'cancelled' : 'completed';
      db.prepare(
        `UPDATE schedules SET status = ?, status_block = ?, block_hash = ? WHERE schedule_id = ?`,
      ).run(status, block, hash, text(event, 'scheduleId'));
      break;
    }

    case 'GovernanceVersionBumped': {
      db.prepare(
        `INSERT INTO governance_versions(company_id, version, by, block_number, tx_hash, block_hash)
         VALUES(?,?,?,?,?,?) ON CONFLICT(company_id, version) DO UPDATE SET
           by = COALESCE(excluded.by, governance_versions.by),
           block_number = excluded.block_number, tx_hash = excluded.tx_hash,
           block_hash = excluded.block_hash`,
      ).run(
        text(event, 'companyId'),
        text(event, 'version'),
        optionalText(event, 'by'),
        block,
        tx,
        hash,
      );
      break;
    }

    default:
      break;
  }
}

/**
 * Write one transition of an acquisition. The row is created if a range started after the
 * proposal, so the phase is never dropped just because the earlier event is outside the window;
 * every column the row already holds is left alone unless this event carries that field.
 */
function upsertAcquisition(
  db: Db,
  event: DecodedLog,
  phase: string,
  terminal: boolean,
  columns: Record<string, string | number | null>,
): void {
  const proposalId = text(event, 'proposalId');
  db.prepare(
    `INSERT INTO acquisitions(proposal_id, company_id, phase, terminal, block_number, tx_hash, block_hash)
     VALUES(?,?,?,?,?,?,?)
     ON CONFLICT(proposal_id) DO NOTHING`,
  ).run(proposalId, text(event, 'companyId'), phase, terminal ? 1 : 0,
    event.blockNumber, event.transactionHash, event.blockHash);

  const names = Object.keys(columns);
  const assignments = ['phase = ?', 'terminal = ?', 'block_number = ?', 'tx_hash = ?', 'block_hash = ?',
    ...names.map((name) => `${name} = ?`)];
  db.prepare(`UPDATE acquisitions SET ${assignments.join(', ')} WHERE proposal_id = ?`).run(
    phase,
    terminal ? 1 : 0,
    event.blockNumber,
    event.transactionHash,
    event.blockHash,
    ...names.map((name) => columns[name] ?? null),
    proposalId,
  );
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
    'DELETE FROM acquisitions WHERE block_number >= ?',
    'DELETE FROM acquisition_grants WHERE block_number >= ?',
    // A schedule survives a rewind above its creation: only the runs in the rewound window go,
    // and a terminal status set there falls back to active because that is the only state it
    // could have come from. A stored run counter would have stayed too high here, which is why
    // the run count is read from `schedule_runs` rather than stored.
    'DELETE FROM schedules WHERE created_block >= ?',
    "UPDATE schedules SET status = 'active', status_block = NULL WHERE status_block IS NOT NULL AND status_block >= ?",
    'DELETE FROM schedule_runs WHERE block_number >= ?',
    'DELETE FROM governance_versions WHERE block_number >= ?',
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

function optionalNumber(event: DecodedLog, field: string): number | null {
  const value = event.args[field];
  return value === undefined || value === null ? null : Number(String(value));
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

const INSTRUMENT_KINDS = [
  'none',
  'compensation',
  'equity-reference',
  'profit-participation',
  'revenue-participation',
] as const;

function instrumentKindName(value: string | null): string {
  if (value === null) return 'none';
  return INSTRUMENT_KINDS[Number(value)] ?? 'none';
}

const PARTICIPANT_STATUS = ['none', 'proposed', 'active', 'suspended', 'terminated'] as const;

function participantStatusName(value: string | null): string {
  if (value === null) return 'none';
  return PARTICIPANT_STATUS[Number(value)] ?? 'none';
}

const COMPANY_STATUS = ['none', 'created', 'active', 'suspended', 'closed'] as const;

function companyStatusName(value: string | null): string {
  if (value === null) return 'none';
  return COMPANY_STATUS[Number(value)] ?? 'none';
}
