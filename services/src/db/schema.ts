/**
 * The projection schema.
 *
 * Two separate things live here and the difference matters:
 *
 * - `chain_events` is a faithful copy of what the chain said: one row per log, keyed by
 *   `(block_number, log_index)`, carrying the block hash so a reorg can be spotted rather
 *   than smoothed over. Nothing here is derived.
 * - The `company_*` / `agent_*` / `mandate_*` / `obligation_*` / `settlement_*` tables are
 *   projections: a fold over `chain_events`. They are a cache. `/health` and every API
 *   response label them as such, because 00-CURRENT-BASELINE invariant 15 says indexer
 *   state must never be able to create false settlement finality.
 *
 * Every projected row keeps `block_number`/`block_hash`/`tx_hash` so a reorg can delete
 * exactly the rows it invalidated and no others.
 */

export const SCHEMA_VERSION = 8;

export const DDL = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- One row per processed block, kept for the reorg window. A reorg is detected by
-- comparing a stored hash against the chain's hash for the same height.
CREATE TABLE IF NOT EXISTS indexed_blocks (
  number      INTEGER PRIMARY KEY,
  hash        TEXT NOT NULL,
  parent_hash TEXT NOT NULL,
  timestamp   INTEGER NOT NULL,
  processed_at TEXT NOT NULL
);

-- Raw logs. event_name is NULL when the topic0 matched nothing in the ABI table;
-- those rows are kept so an unknown event is visible rather than silently dropped.
CREATE TABLE IF NOT EXISTS chain_events (
  block_number INTEGER NOT NULL,
  log_index    INTEGER NOT NULL,
  block_hash   TEXT NOT NULL,
  tx_hash      TEXT NOT NULL,
  tx_index     INTEGER NOT NULL,
  address      TEXT NOT NULL,
  contract     TEXT,
  topic0       TEXT NOT NULL,
  event_name   TEXT,
  company_id   TEXT,
  args         TEXT,
  removed      INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (block_number, log_index)
);
CREATE INDEX IF NOT EXISTS chain_events_topic  ON chain_events(topic0);
CREATE INDEX IF NOT EXISTS chain_events_company ON chain_events(company_id, block_number);

CREATE TABLE IF NOT EXISTS companies (
  company_id       TEXT PRIMARY KEY,
  paused           INTEGER NOT NULL DEFAULT 0,
  status           TEXT,
  token_id         TEXT,
  name             TEXT,
  controller       TEXT NOT NULL,
  governance       TEXT,
  treasury         TEXT,
  execution_module TEXT,
  manifest_version INTEGER NOT NULL DEFAULT 1,
  created_block    INTEGER NOT NULL,
  created_tx       TEXT NOT NULL,
  block_hash       TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS companies_controller ON companies(controller);

-- One row per control-version change. controlVersion is an epoch, not a counter to quote:
-- it moves on every appointment, mandate issue, revocation and founder rotation.
CREATE TABLE IF NOT EXISTS control_versions (
  company_id   TEXT NOT NULL,
  version      TEXT NOT NULL,
  by           TEXT,
  block_number INTEGER NOT NULL,
  tx_hash      TEXT NOT NULL,
  block_hash   TEXT NOT NULL,
  PRIMARY KEY (company_id, version)
);

CREATE TABLE IF NOT EXISTS agent_identities (
  agent_id     TEXT PRIMARY KEY,
  operator     TEXT NOT NULL,
  block_number INTEGER NOT NULL,
  tx_hash      TEXT NOT NULL,
  block_hash   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS appointments (
  company_id     TEXT NOT NULL,
  agent_id       TEXT NOT NULL,
  execution_key  TEXT NOT NULL,
  status         TEXT NOT NULL,
  control_version TEXT,
  block_number   INTEGER NOT NULL,
  tx_hash        TEXT NOT NULL,
  block_hash     TEXT NOT NULL,
  revoked_block  INTEGER,
  revoked_tx     TEXT,
  appointment_id TEXT,
  expires_at     INTEGER,
  mandate_id     TEXT,
  mandate_version TEXT,
  PRIMARY KEY (company_id, agent_id)
);
CREATE INDEX IF NOT EXISTS appointments_key ON appointments(execution_key);

CREATE TABLE IF NOT EXISTS mandates (
  mandate_id       TEXT PRIMARY KEY,
  company_id       TEXT NOT NULL,
  version          TEXT NOT NULL,
  asset            TEXT NOT NULL,
  per_tx_cap       TEXT NOT NULL,
  daily_cap        TEXT NOT NULL,
  monthly_cap      TEXT NOT NULL,
  valid_from       TEXT NOT NULL,
  valid_until      TEXT NOT NULL,
  status           TEXT NOT NULL,
  authority_class  TEXT NOT NULL DEFAULT 'none',
  autonomous_limit TEXT,
  conditional_limit TEXT,
  issued_control_version TEXT,
  superseded_by    TEXT,
  revoked_block    INTEGER,
  suspended_block  INTEGER,
  issued_block     INTEGER NOT NULL,
  block_number     INTEGER NOT NULL,
  tx_hash          TEXT NOT NULL,
  block_hash       TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS mandates_company ON mandates(company_id, block_number);

CREATE TABLE IF NOT EXISTS obligations (
  obligation_id TEXT PRIMARY KEY,
  company_id    TEXT NOT NULL,
  recipient     TEXT NOT NULL,
  asset         TEXT NOT NULL,
  amount        TEXT NOT NULL,
  request_id    TEXT NOT NULL,
  status        TEXT NOT NULL,
  created_by    TEXT,
  category      TEXT,
  due_date      INTEGER,
  terms_hash    TEXT,
  total_amount  TEXT,
  settled_amount TEXT,
  created_block INTEGER NOT NULL,
  created_tx    TEXT NOT NULL,
  block_hash    TEXT NOT NULL,
  settled_block INTEGER,
  settled_tx    TEXT
);
CREATE INDEX IF NOT EXISTS obligations_company ON obligations(company_id, created_block);
CREATE INDEX IF NOT EXISTS obligations_request ON obligations(company_id, request_id);

-- One row per PaymentSettled. settlement_digest is the EIP-712 digest the module
-- verified — the key the evidence service is keyed by.
CREATE TABLE IF NOT EXISTS settlements (
  settlement_digest TEXT PRIMARY KEY,
  company_id        TEXT NOT NULL,
  obligation_id     TEXT NOT NULL,
  request_id        TEXT NOT NULL,
  mandate_id        TEXT NOT NULL,
  mandate_version   TEXT NOT NULL,
  agent_id          TEXT NOT NULL,
  recipient         TEXT NOT NULL,
  asset             TEXT NOT NULL,
  amount            TEXT NOT NULL,
  control_version   TEXT NOT NULL,
  nonce             TEXT NOT NULL,
  authority_class   TEXT NOT NULL DEFAULT 'human',
  category          TEXT,
  block_number      INTEGER NOT NULL,
  tx_hash           TEXT NOT NULL,
  block_hash        TEXT NOT NULL,
  log_index         INTEGER NOT NULL,
  timestamp         INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS settlements_company ON settlements(company_id, block_number);

-- Spend counters, mirrored from SpendConsumed so the API can show headroom. The contract
-- remains the only thing that decides whether a payment fits; this is display state.
CREATE TABLE IF NOT EXISTS spend_counters (
  company_id   TEXT NOT NULL,
  asset        TEXT NOT NULL,
  day_spent    TEXT NOT NULL,
  month_spent  TEXT NOT NULL,
  amount       TEXT NOT NULL,
  block_number INTEGER NOT NULL,
  tx_hash      TEXT NOT NULL,
  block_hash   TEXT NOT NULL,
  PRIMARY KEY (company_id, asset, block_number, tx_hash)
);

-- A refusal the module recorded with a reason. Distinct from a status-0 transaction:
-- v1's refusals reverted inside the module and left no log, which is why they had to be
-- reconstructed from receipts. v2 emits this event, so a denial is a first-class record.
CREATE TABLE IF NOT EXISTS denials (
  company_id      TEXT NOT NULL,
  obligation_id   TEXT NOT NULL,
  request_id      TEXT NOT NULL,
  authority_class TEXT NOT NULL,
  reason          TEXT NOT NULL,
  approval_digest TEXT NOT NULL,
  block_number    INTEGER NOT NULL,
  tx_hash         TEXT NOT NULL,
  block_hash      TEXT NOT NULL,
  log_index       INTEGER NOT NULL,
  timestamp       INTEGER NOT NULL,
  PRIMARY KEY (tx_hash, log_index)
);

-- The onchain Evidence record's ids and outcome. contextHash, policyVersion and
-- recordedAt are NOT in the event; they are read with evidenceOf(digest) on demand.
CREATE TABLE IF NOT EXISTS evidence_records (
  settlement_digest TEXT PRIMARY KEY,
  company_id        TEXT NOT NULL,
  obligation_id     TEXT NOT NULL,
  decision          TEXT NOT NULL,
  authority_class   TEXT NOT NULL,
  actor             TEXT,
  storage_ref       TEXT,
  control_version   TEXT,
  block_number      INTEGER NOT NULL,
  tx_hash           TEXT NOT NULL,
  block_hash        TEXT NOT NULL,
  log_index         INTEGER NOT NULL
);

-- v2 participation instruments. accrued_amount is preserved on termination: the brief
-- says terminating an instrument must not delete accrued entitlements.
CREATE TABLE IF NOT EXISTS instruments (
  instrument_id   TEXT PRIMARY KEY,
  company_id      TEXT NOT NULL,
  participant     TEXT NOT NULL,
  kind            TEXT NOT NULL,
  terms_hash      TEXT NOT NULL,
  status          TEXT NOT NULL,
  accrued_amount  TEXT NOT NULL DEFAULT '0',
  block_number    INTEGER NOT NULL,
  tx_hash         TEXT NOT NULL,
  block_hash      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS instruments_company ON instruments(company_id);

-- v3: the company's relationship register. Private identity documents stay offchain; the chain
-- holds the minimum commitment, and the indexer copies only what the chain holds.
CREATE TABLE IF NOT EXISTS participants (
  participant_id  TEXT PRIMARY KEY,
  company_id      TEXT NOT NULL,
  account         TEXT NOT NULL,
  role            TEXT,
  consent_ref     TEXT,
  status          TEXT NOT NULL,
  created_at      TEXT,
  terminated_at   TEXT,
  block_number    INTEGER NOT NULL,
  tx_hash         TEXT NOT NULL,
  block_hash      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS participants_company ON participants(company_id);

-- v3: mandate recipient allowlists. A mandate with any row here may pay only those recipients;
-- an empty set means the caps govern alone. Read from isRecipientAllowed where available and
-- from the set events where the deployment publishes them.
CREATE TABLE IF NOT EXISTS mandate_recipients (
  mandate_id   TEXT NOT NULL,
  recipient    TEXT NOT NULL,
  allowed      INTEGER NOT NULL,
  block_number INTEGER NOT NULL,
  tx_hash      TEXT NOT NULL,
  block_hash   TEXT NOT NULL,
  PRIMARY KEY (mandate_id, recipient)
);

-- v4 change-of-control. One row per proposal from AcquisitionManager, folded from its events.
-- phase is the manager's own lifecycle, in the order the contract allows:
-- proposed -> approved -> consideration -> reconciled -> frozen -> completed, with rejected,
-- cancelled and expired terminal anywhere before completion. terminal is stored rather than
-- derived so a reader does not have to know that list to answer "is a deal live".
CREATE TABLE IF NOT EXISTS acquisitions (
  proposal_id          TEXT PRIMARY KEY,
  company_id           TEXT NOT NULL,
  phase                TEXT NOT NULL,
  terminal             INTEGER NOT NULL DEFAULT 0,
  proposer             TEXT,
  acquirer             TEXT,
  consideration_asset  TEXT,
  consideration_amount TEXT,
  terms_hash           TEXT,
  expires_at           INTEGER,
  approver             TEXT,
  approval_epoch       TEXT,
  previous_controller  TEXT,
  transfer_epoch       TEXT,
  reconciliation_hash  TEXT,
  open_obligations     TEXT,
  inherited_mandate_id TEXT,
  inherited_agent_count TEXT,
  agent_count          TEXT,
  rotation_hash        TEXT,
  consideration_escrowed INTEGER,
  consideration_hash   TEXT,
  block_number         INTEGER NOT NULL,
  tx_hash              TEXT NOT NULL,
  block_hash           TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS acquisitions_company ON acquisitions(company_id, block_number);

-- Due-diligence access granted inside a proposal. scope is a bytes32 commitment, returned as
-- hex like every other commitment the chain holds.
CREATE TABLE IF NOT EXISTS acquisition_grants (
  proposal_id  TEXT NOT NULL,
  company_id   TEXT NOT NULL,
  grantee      TEXT NOT NULL,
  scope        TEXT NOT NULL,
  expires_at   INTEGER,
  status       TEXT NOT NULL,
  block_number INTEGER NOT NULL,
  tx_hash      TEXT NOT NULL,
  block_hash   TEXT NOT NULL,
  PRIMARY KEY (proposal_id, grantee, scope)
);
CREATE INDEX IF NOT EXISTS acquisition_grants_company ON acquisition_grants(company_id, proposal_id);

-- v4 standing payment instructions. One row per ScheduleCreated; run history is separate
-- because a schedule is a series and each run is its own record. created_by is NOT in the
-- ScheduleCreated log: createSchedule is controller-only on chain, so the creator is the
-- company's controller at this block, which the projection already holds. It is null when
-- that row is not in the window, rather than guessed.
CREATE TABLE IF NOT EXISTS schedules (
  schedule_id      TEXT PRIMARY KEY,
  company_id       TEXT NOT NULL,
  beneficiary      TEXT NOT NULL,
  asset            TEXT NOT NULL,
  amount           TEXT NOT NULL,
  category         TEXT,
  interval_seconds TEXT NOT NULL,
  start_at         INTEGER NOT NULL,
  end_at           INTEGER NOT NULL,
  max_runs         INTEGER NOT NULL,
  status           TEXT NOT NULL DEFAULT 'active',
  status_block     INTEGER,
  created_by       TEXT,
  created_block    INTEGER NOT NULL,
  created_tx       TEXT NOT NULL,
  block_hash       TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS schedules_company ON schedules(company_id, created_block);

-- One row per ScheduleRan: the run index the contract assigned and the obligation it
-- materialised. The run count a reader sees is COUNT(*) here, not a stored counter, so a
-- rewind that deletes runs cannot leave a count claiming runs that no longer exist.
CREATE TABLE IF NOT EXISTS schedule_runs (
  schedule_id   TEXT NOT NULL,
  run_index     INTEGER NOT NULL,
  company_id    TEXT NOT NULL,
  obligation_id TEXT NOT NULL,
  block_number  INTEGER NOT NULL,
  tx_hash       TEXT NOT NULL,
  block_hash    TEXT NOT NULL,
  log_index     INTEGER NOT NULL,
  ran_at        INTEGER,
  PRIMARY KEY (schedule_id, run_index)
);
CREATE INDEX IF NOT EXISTS schedule_runs_company ON schedule_runs(company_id, block_number);

-- One row per GovernanceVersionBumped. A version is a rule-set epoch, not a counter to
-- quote: it moves when the rotation timelock or controller topology changes, and by is the
-- control mutator that advanced it, which is the governance module rather than the EOA.
CREATE TABLE IF NOT EXISTS governance_versions (
  company_id   TEXT NOT NULL,
  version      TEXT NOT NULL,
  by           TEXT,
  block_number INTEGER NOT NULL,
  tx_hash      TEXT NOT NULL,
  block_hash   TEXT NOT NULL,
  PRIMARY KEY (company_id, version)
);

-- Offchain evidence context, stored by the evidence service and keyed by settlement digest.
-- The onchain Evidence record is the authority for the commitment; this is the document
-- that must hash to it, and the service refuses to serve a mismatch.
--
-- The document is sealed with AES-256-GCM: ciphertext/iv/tag are base64, and key_id names
-- the key that sealed it so a rotation can re-key one record at a time. context_hash is the
-- hash of the PLAINTEXT, computed before encryption, because that is the value the chain
-- committed to. context holds plaintext only for rows written before schema 6; the
-- reencrypt command seals them and clears it.
CREATE TABLE IF NOT EXISTS evidence_contexts (
  settlement_digest TEXT PRIMARY KEY,
  context_hash      TEXT NOT NULL,
  context           TEXT,
  ciphertext        TEXT,
  iv                TEXT,
  tag               TEXT,
  key_id            TEXT,
  policy_version    TEXT,
  source            TEXT NOT NULL,
  stored_at         TEXT NOT NULL
);

-- Bearer-token API keys. The token itself is never stored: token_hash is the SHA-256 of a
-- 256-bit random token, which is enough because there is nothing to brute-force.
CREATE TABLE IF NOT EXISTS api_keys (
  key_id     TEXT PRIMARY KEY,
  label      TEXT,
  role       TEXT NOT NULL,
  companies  TEXT NOT NULL,
  address    TEXT,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  revoked_at TEXT
);
`;

export const STATEMENTS = {
  getMeta: 'SELECT value FROM meta WHERE key = ?',
  setMeta: 'INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
} as const;
