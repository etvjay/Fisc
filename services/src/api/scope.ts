import type { Caller, Role } from '../auth/keys.ts';
import type {
  ApprovalView,
  CompanyView,
  ObligationView,
  ParticipantView,
  TreasuryView,
  ActivityView,
  DenialView,
  ScheduleView,
  GovernanceVersionView,
} from './readmodel.ts';

/**
 * Scoped read access, applied at the projection layer.
 *
 * Every function here takes what the read model produced and returns the slice the caller's
 * role may see, plus the list of fields it removed. Removal is by whitelist: a field that is
 * added to a view tomorrow is invisible to a role that was not given it today, which is the
 * direction a default has to point for a privacy control to mean anything.
 *
 * What this layer can and cannot do, plainly: it can decide which rows and which fields a
 * role receives. It cannot make a worker's address into an identity — that mapping exists only
 * where `ParticipantRegistry` recorded it, and `identityFor` says so in the response when it
 * does not.
 */

export interface AccessView {
  readonly authenticated: boolean;
  readonly keyId: string | null;
  readonly keyLabel: string | null;
  readonly role: Role;
  readonly companyScope: 'all' | readonly string[];
  readonly redacted: readonly string[];
}

export function access(caller: Caller, redacted: readonly string[] = []): AccessView {
  return {
    authenticated: caller.authenticated,
    keyId: caller.keyId,
    keyLabel: caller.label,
    role: caller.role,
    companyScope: caller.companies,
    redacted: [...redacted],
  };
}

export interface Scoped<T> {
  readonly value: T;
  readonly redacted: readonly string[];
}

export class ScopeError extends Error {
  readonly code: 'identity_required';
  constructor(code: 'identity_required', message: string) {
    super(message);
    this.name = 'ScopeError';
    this.code = code;
  }
}

const FULL_ACCESS: readonly Role[] = ['controller', 'auditor', 'ops'];

const COMPANY_SUMMARY_FIELDS = [
  'companyId',
  'tokenId',
  'name',
  'createdAt',
  'createdBlock',
  'provenance',
] as const;

const COMPANY_OPERATING_FIELDS = [
  ...COMPANY_SUMMARY_FIELDS,
  'controller',
  'governance',
  'treasury',
  'executionModule',
  'manifestVersion',
  'controlVersion',
  'governanceVersion',
  'createdTx',
] as const;

/**
 * A worker or a counterparty is told which company they are dealing with — id, name, and when
 * it was created — and not how it is governed, which treasury it holds, or which controller
 * signs for it. Nothing in a payment record needs those, and the key that reads a payment
 * record should not be able to enumerate a company's control surface.
 */
export function scopeCompany(caller: Caller, view: CompanyView): Scoped<CompanyView> {
  const personal = caller.role === 'worker' || caller.role === 'counterparty';
  return restrict(view, personal ? COMPANY_SUMMARY_FIELDS : COMPANY_OPERATING_FIELDS);
}

export function scopeTreasury(view: TreasuryView): Scoped<TreasuryView> {
  // Balances are the company's solvency, not anybody's identity. Every role that is permitted
  // the treasury route at all receives all of it.
  return { value: view, redacted: [] };
}

const OBLIGATION_INVESTOR_FIELDS = [
  'obligationId',
  'companyId',
  'asset',
  'amount',
  'requestId',
  'status',
  'category',
  'dueDate',
  'termsHash',
  'totalAmount',
  'settledAmount',
  'createdAt',
  'createdBlock',
  'settledAt',
  'settledBlock',
  'settledTx',
] as const;

export function scopeObligations(caller: Caller, rows: readonly ObligationView[]): Scoped<ObligationView[]> {
  if (caller.role === 'investor') {
    return restrictAll(rows, OBLIGATION_INVESTOR_FIELDS);
  }
  const own = ownRows(caller, rows, (row) => row.beneficiary);
  if (own === null) return { value: [...rows], redacted: [] };
  return { value: own, redacted: [] };
}

const SCHEDULE_INVESTOR_FIELDS = [
  'scheduleId',
  'companyId',
  'asset',
  'amount',
  'category',
  'intervalSeconds',
  'startAt',
  'endAt',
  'maxRuns',
  'runCount',
  'lastRanAt',
  'status',
  'createdAt',
  'createdBlock',
  'transactionHash',
  'updatedBlock',
  'runs',
] as const;

/**
 * A schedule pays a named beneficiary, so it is scoped exactly like an obligation: an investor
 * sees the series without who it pays, and a worker or counterparty sees only their own.
 */
export function scopeSchedules(caller: Caller, rows: readonly ScheduleView[]): Scoped<ScheduleView[]> {
  if (caller.role === 'investor') {
    return restrictAll(rows, SCHEDULE_INVESTOR_FIELDS);
  }
  const own = ownRows(caller, rows, (row) => row.beneficiary);
  if (own === null) return { value: [...rows], redacted: [] };
  return { value: own, redacted: [] };
}

/**
 * A governance version names the mutator that advanced it, which is a module address rather
 * than a person, so no role is given a partial record. The route's role gate is the control.
 */
export function scopeGovernanceVersions(
  caller: Caller,
  rows: readonly GovernanceVersionView[],
): Scoped<GovernanceVersionView[]> {
  return { value: [...rows], redacted: [] };
}

export function scopeApprovals(caller: Caller, rows: readonly ApprovalView[]): Scoped<ApprovalView[]> {
  const own = ownRows(caller, rows, (row) => row.beneficiary);
  return { value: own ?? [...rows], redacted: [] };
}

const PARTICIPANT_FIELDS = [
  'participantId',
  'companyId',
  'account',
  'role',
  'consentRef',
  'status',
  'createdAt',
  'terminatedAt',
  'createdBlock',
] as const;

export function scopeParticipants(caller: Caller, rows: readonly ParticipantView[]): Scoped<ParticipantView[]> {
  const own = ownRows(caller, rows, (row) => row.account);
  if (own === null) return restrictAll(rows, PARTICIPANT_FIELDS);
  return restrictAll(own, PARTICIPANT_FIELDS);
}

/**
 * Activity is a timeline of contract events. It is permitted only to the roles whose job is to
 * reconstruct what happened, so there is no field-level shaping here beyond dropping the raw
 * argument blob for anyone who is not already cleared for it.
 */
export function scopeActivity(caller: Caller, rows: readonly ActivityView[]): Scoped<ActivityView[]> {
  const fields = FULL_ACCESS.includes(caller.role)
    ? (['blockNumber', 'logIndex', 'transactionHash', 'event', 'contract', 'at', 'args'] as const)
    : (['blockNumber', 'logIndex', 'transactionHash', 'event', 'contract', 'at'] as const);
  return restrictAll(rows, fields);
}

/**
 * A denial carries the recorded selector plus the two fields the router derives from it
 * (`recordedReasonName`, and the replayed `innerReason` with its note). Those are part of the
 * record, not an annotation to be dropped: a denial whose gate name is redacted is a denial
 * nobody can act on.
 */
export function scopeDenials(caller: Caller, rows: readonly DenialView[]): Scoped<DenialView[]> {
  const fields = FULL_ACCESS.includes(caller.role)
    ? (['companyId', 'obligationId', 'requestId', 'authorityClass', 'recordedReason', 'recordedReasonName', 'innerReason', 'innerReasonNote', 'approvalDigest', 'transactionHash', 'blockNumber', 'at'] as const)
    : (['companyId', 'obligationId', 'approvalDigest', 'blockNumber', 'at'] as const);
  return restrictAll(rows, fields);
}

export interface IdentityView {
  readonly address: string;
  readonly participant: ParticipantView | null;
  readonly note: string | null;
}

/**
 * The participant a key's address belongs to.
 *
 * This is the honest limit of worker identity in this system: the chain holds an address on
 * an obligation and an address on a participant record, and where the two match we can name
 * the person's participant entry. Where they do not — a v2 deployment with no registry, or an
 * address never registered — there is nothing to match, and the response says exactly that
 * instead of inferring an identity from an address.
 */
export function identityFor(
  caller: Caller,
  participants: readonly ParticipantView[],
  hasRegistry: boolean,
): IdentityView | null {
  if (!['worker', 'counterparty'].includes(caller.role)) return null;
  const address = requireAddress(caller);
  const participant = participants.find((row) => row.account.toLowerCase() === address) ?? null;
  return {
    address,
    participant,
    note: participant
      ? null
      : hasRegistry
        ? 'no ParticipantRegistry entry maps this address to a participant of this company'
        : 'this deployment has no ParticipantRegistry, so an address cannot be resolved to a participant record',
  };
}

function requireAddress(caller: Caller): string {
  if (caller.address === null) {
    throw new ScopeError(
      'identity_required',
      `a ${caller.role} key must be issued with the participant account it acts for; this one has no address, so nothing can be scoped to it`,
    );
  }
  return caller.address.toLowerCase();
}

/**
 * `null` means "this caller sees every row": either the role is one whose view is not
 * personal, or the caller is not an identity role at all.
 */
function ownRows<T>(caller: Caller, rows: readonly T[], account: (row: T) => string): T[] | null {
  if (!['worker', 'counterparty'].includes(caller.role)) return null;
  const address = requireAddress(caller);
  return rows.filter((row) => account(row).toLowerCase() === address);
}

function restrict<T extends object>(value: T, fields: readonly string[]): Scoped<T> {
  const source = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const field of fields) {
    if (field in source) out[field] = source[field];
  }
  const redacted = Object.keys(source).filter((key) => !fields.includes(key));
  return { value: out as T, redacted };
}

function restrictAll<T extends object>(rows: readonly T[], fields: readonly string[]): Scoped<T[]> {
  const redacted = new Set<string>();
  const value = rows.map((row) => {
    const scoped = restrict(row, fields);
    for (const field of scoped.redacted) redacted.add(field);
    return scoped.value;
  });
  return { value, redacted: [...redacted] };
}
