import type { Caller, Role } from './keys.ts';

/**
 * Who may read which route, and which companies they may read.
 *
 * The brief names six roles. This matrix is the least each of them needs, not the most that
 * could be argued for:
 *
 * - `controller` runs the company, so everything.
 * - `auditor` needs the whole record including evidence payloads, because re-verifying a
 *   settlement means re-hashing the context.
 * - `ops` runs the deployment: agents, mandates, treasury, denials. Not the evidence payloads,
 *   which carry the commercial detail an auditor needs and an operator does not.
 * - `investor` sees the balance sheet shape — company identity, treasury, obligations — with
 *   the counterparties removed. They are exposed to the company, not to who it pays.
 * - `counterparty` and `worker` see only the records that pay them, matched against the
 *   participant account their key names.
 *
 * A route that is not in a role's list answers 403, never 404: the caller is authenticated and
 * the route exists, so pretending otherwise would be a lie the audit trail would have to carry.
 */

export const SECTIONS = [
  'companies',
  'company',
  'agents',
  'treasury',
  'obligations',
  'approvals',
  'participants',
  'denials',
  'acquisitions',
  'schedules',
  'governance',
  'activity',
  'evidence',
  'run',
] as const;

export type Section = (typeof SECTIONS)[number];

export const ACCESS: Record<Section, readonly Role[]> = {
  companies: ['worker', 'auditor', 'investor', 'counterparty', 'controller', 'ops'],
  company: ['worker', 'auditor', 'investor', 'counterparty', 'controller', 'ops'],
  agents: ['controller', 'ops', 'auditor'],
  treasury: ['controller', 'ops', 'auditor', 'investor'],
  obligations: ['controller', 'ops', 'auditor', 'investor', 'counterparty', 'worker'],
  approvals: ['controller', 'ops', 'auditor', 'counterparty', 'worker'],
  participants: ['controller', 'ops', 'auditor', 'counterparty', 'worker'],
  denials: ['controller', 'ops', 'auditor'],
  // A change of control is material to an investor but names a counterparty, so it stays with
  // the roles that already see counterparties rather than being redacted into half a deal.
  acquisitions: ['controller', 'ops', 'auditor'],
  // A schedule pays someone, so it follows obligations: every role that may read a payment may
  // read the series, redacted by scope.ts rather than refused here.
  schedules: ['controller', 'ops', 'auditor', 'investor', 'counterparty', 'worker'],
  // Which rule set a company is governed by is a governance fact, not a payment record. It is
  // material to an investor and to nobody outside the company.
  governance: ['controller', 'ops', 'auditor', 'investor'],
  activity: ['controller', 'ops', 'auditor'],
  evidence: ['controller', 'auditor'],
  run: ['controller', 'ops'],
};

export function permits(section: Section, role: Role): boolean {
  return ACCESS[section].includes(role);
}

export function inCompanyScope(caller: Caller, companyId: string): boolean {
  if (caller.companies === 'all') return true;
  return caller.companies.includes(String(companyId));
}

/** The companies a caller may see, intersected with the ones that exist. */
export function visibleCompanies(caller: Caller, existing: readonly string[]): readonly string[] {
  if (caller.companies === 'all') return existing;
  return existing.filter((id) => caller.companies.includes(id));
}
