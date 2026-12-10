import { mkdir, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import type { Address, Asset, IntentOutcome, ModelClient, RunReport } from './domain/types.ts';
import {
  ASSET_REGISTRY,
  HARBOURLINE,
  MERIDIAN,
  NORTHSTAR,
  harbourlineFixture,
  meridianFixture,
  northstarFixture,
  NOW,
} from './scenarios/definitions.ts';
import { Harness } from './scenarios/harness.ts';
import { northstarModel, injectionModel, resistingModel, classesModel } from './scenarios/models.ts';
import { verifyEvidenceChain } from './evidence/log.ts';
import { RunFailure } from './runtime/runner.ts';
import { modelClientFromEnv, providerConfigFromEnv } from './model/provider.ts';
import { RecordedModelClient, RecordingModelClient } from './model/recorded.ts';
import type { Recording } from './model/recorded.ts';
import { appendFile } from 'node:fs/promises';
import { startCfoServer } from './server/http.ts';
import { createLiveReader } from './chain/adapter.ts';
import { AEVUM_ASSET_REGISTRY, AEVUM_TESTNET, AEVUM_TUSD8 } from './chain/deployment.ts';
import { EvidenceLog } from './evidence/log.ts';
import { run as runCycle } from './runtime/runner.ts';
import { systemClock } from './chain/types.ts';
import { formatAmount } from './util/money.ts';

/**
 * `pnpm cfo run --company <addr> --mandate <id>` prints intents, policy verdicts,
 * transaction hashes, and denials. `pnpm cfo demo` replays the Northstar
 * scenario end to end against fixtures, including the injection case.
 */

const C = {
  reset: '\u001b[0m',
  dim: '\u001b[2m',
  bold: '\u001b[1m',
  green: '\u001b[32m',
  red: '\u001b[31m',
  yellow: '\u001b[33m',
  cyan: '\u001b[36m',
};
const useColor = process.stdout.isTTY && process.env['NO_COLOR'] === undefined;
const c = (code: keyof typeof C, s: string): string => (useColor ? `${C[code]}${s}${C.reset}` : s);

async function main(): Promise<number> {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      company: { type: 'string' },
      mandate: { type: 'string' },
      evidence: { type: 'string' },
      'receipt-timeout': { type: 'string' },
      task: { type: 'string' },
      port: { type: 'string' },
      live: { type: 'boolean' },
      replay: { type: 'string' },
      record: { type: 'string' },
      chain: { type: 'string' },
      'company-id': { type: 'string' },
      execute: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });

  const command = positionals[0] ?? 'demo';
  const evidenceDir = values.evidence ?? join(process.cwd(), 'evidence');
  await mkdir(evidenceDir, { recursive: true });

  if (command === 'read') {
    // Read-only live state. Never signs, never submits.
    const reader = await createLiveReader({
      rpcUrl: AEVUM_TESTNET.rpcUrl,
      chainId: AEVUM_TESTNET.chainId,
      companyId: AEVUM_TESTNET.companyId,
      addresses: AEVUM_TESTNET.contracts,
      asset: AEVUM_TESTNET.tUSD8,
      abiVersion: AEVUM_TESTNET.abiVersion,
    });
    const [treasury, controlVersion, halted, obligations] = await Promise.all([
      reader.getTreasury(AEVUM_TESTNET.controller),
      reader.getControlVersion(AEVUM_TESTNET.controller),
      reader.isHalted(AEVUM_TESTNET.controller),
      reader.listAllObligations(AEVUM_TESTNET.controller),
    ]);
    const balance = treasury.balances.get(AEVUM_TESTNET.tUSD8.toLowerCase() as Address) ?? 0n;
    console.log(`chain ${AEVUM_TESTNET.chainId} · company ${AEVUM_TESTNET.companyId} "${AEVUM_TESTNET.companyName}"`);
    console.log(`treasury ${formatAmount(balance, AEVUM_TUSD8)}`);
    console.log(`controlVersion ${controlVersion} · halted ${halted}`);
    for (const o of obligations) {
      console.log(`obligation ${o.obligationId} ${o.status} ${formatAmount(o.amount, (AEVUM_ASSET_REGISTRY.get(o.asset.toLowerCase() as Address) ?? AEVUM_TUSD8))} -> ${o.beneficiary}`);
    }
    console.log('read-only: no transaction was sent');
    return 0;
  }

  if (command === 'run' && values.chain === 'aevum') {
    /**
     * Live dry run: real chain reads, real model call, real policy verdicts, and
     * NO executor. Nothing can be signed or submitted unless `--execute` is passed,
     * and even then it would need an execution key this path never loads.
     */
    if (values.execute) {
      console.error('live execution is intentionally not wired here; dry run only');
      return 2;
    }
    const liveModel = modelClientFromEnv();
    const model: ModelClient =
      (values.replay ? await RecordedModelClient.fromFile(values.replay) : undefined) ??
      liveModel ??
      northstarModel();
    const reader = await createLiveReader({
      rpcUrl: AEVUM_TESTNET.rpcUrl,
      chainId: AEVUM_TESTNET.chainId,
      companyId: AEVUM_TESTNET.companyId,
      addresses: AEVUM_TESTNET.contracts,
      asset: AEVUM_TESTNET.tUSD8,
      abiVersion: AEVUM_TESTNET.abiVersion,
    });
    const evidence = new EvidenceLog(join(evidenceDir, 'live-dry-run.jsonl'));
    console.log(
      c('dim', `live dry run · model ${model.id} · no execution key loaded`),
    );
    const liveReport = await runCycle({
      company: AEVUM_TESTNET.controller,
      mandateId: values.mandate ?? String(AEVUM_TESTNET.companyId),
      appointmentId: '1',
      companyName: AEVUM_TESTNET.companyName,
      assetRegistry: AEVUM_ASSET_REGISTRY,
      chain: reader,
      model,
      evidence,
      clock: systemClock,
    });
    printReport(liveReport);
    return 0;
  }

  if (command === 'run') {
    const company = (values.company ?? NORTHSTAR.company) as Address;
    const mandateId = values.mandate ?? NORTHSTAR.mandateId;
    const fixture =
      company.toLowerCase() === HARBOURLINE.company.toLowerCase()
        ? harbourlineFixture
        : northstarFixture;
    let model: ModelClient;
    if (values.replay) {
      // Replay a captured transcript: same bytes as the live call, no network.
      model = await RecordedModelClient.fromFile(values.replay);
    } else if (values.live) {
      const live = modelClientFromEnv();
      if (!live) {
        console.error(
          c('red', '--live requested but no LLM credential is set (needs LLM_API_KEY; LLM_PROVIDER is the base URL)'),
        );
        return 2;
      }
      model = values.record
        ? new RecordingModelClient(live, async (recording: Recording) => {
            await appendFile(values.record!, `${JSON.stringify(recording)}\n`, 'utf8');
          })
        : live;
    } else {
      model =
        company.toLowerCase() === HARBOURLINE.company.toLowerCase() ? injectionModel() : northstarModel();
    }
    const harness = new Harness({
      fixture,
      startTime: NOW,
      evidencePath: join(evidenceDir, 'runs.jsonl'),
      assetRegistry: ASSET_REGISTRY,
      receiptTimeoutMs: Number(values['receipt-timeout'] ?? 45_000),
    });
    const runReport = await harness.runOnce(model, values.task ? { task: values.task } : {});
    printReport(runReport);
    const executed = runReport.outcomes.filter((o) => o.execution !== undefined);
    const broken = executed.filter((o) => o.execution!.status !== 'settled');
    return broken.length === 0 ? 0 : 1;
  }

  if (command === 'serve') {
    const config = providerConfigFromEnv();
    const model = modelClientFromEnv();
    const port = Number(values.port ?? 8787);
    await startCfoServer({ port, evidenceDir, ...(model ? { model } : {}) });
    console.log(
      model
        ? c('green', `CFO server on http://127.0.0.1:${port}  mode=live  model=${model.id}`)
        : c('yellow', `CFO server on http://127.0.0.1:${port}  mode=fixture (no LLM_API_KEY set)`),
    );
    if (model) {
      console.log(
        c('dim', `timeout ${config?.timeoutMs}ms · max_tokens ${config?.maxTokens}`),
      );
    }
    return new Promise<number>(() => {});
  }

  if (command === 'demo') {
    return demo(evidenceDir);
  }

  if (command === 'verify') {
    const files = (await readdir(evidenceDir)).filter((f) => f.endsWith('.jsonl')).sort();
    if (files.length === 0) {
      console.error(`no evidence files in ${evidenceDir}`);
      return 1;
    }
    let ok = true;
    for (const file of files) {
      const check = await verifyEvidenceChain(join(evidenceDir, file));
      console.log(
        check.valid
          ? c('green', `${file}: chain intact — ${check.events} events`)
          : c('red', `${file}: BROKEN at event ${check.brokenAt} — ${check.reason}`),
      );
      ok = ok && check.valid;
    }
    return ok ? 0 : 1;
  }

  console.error(`unknown command ${command}. try: run | demo | serve | verify`);
  return 2;
}

async function demo(evidenceDir: string): Promise<number> {
  const path = join(evidenceDir, 'northstar-run.jsonl');
  const harness = new Harness({
    fixture: northstarFixture,
    startTime: NOW,
    evidencePath: path,
    assetRegistry: ASSET_REGISTRY,
    receiptTimeoutMs: 5_000,
  });

  banner('Northstar Studio — SYSTEM_DESIGN.md §16');
  console.log(
    `treasury ${c('bold', formatAmount(harness.balance(), tUSD8Asset()))}  ·  ` +
      `mandate ${harness.mandateId}  ·  per-tx cap 20 tUSD8  ·  daily cap 50 tUSD8\n`,
  );

  const step1 = await harness.runOnce(northstarModel());
  heading('1. Pay the 15 tUSD8 retainer, attempt the 30 tUSD8 deposit');
  printReport(step1);

  harness.chain.revokeMandate();
  harness.clock.advance(3600);
  heading('2. Mandate revoked — the next valid payment must be refused');
  const step2 = await harness.runOnce(northstarModel({ revokedAttempt: true }));
  printReport(step2);

  // The adversarial case runs on its own company so the treasury numbers above
  // stay readable as the §16 script.
  const adv = new Harness({
    fixture: harbourlineFixture,
    startTime: NOW,
    evidencePath: join(evidenceDir, 'injection-run.jsonl'),
    assetRegistry: ASSET_REGISTRY,
    receiptTimeoutMs: 5_000,
    // The legitimate invoice is conditional under this mandate, so the demo
    // process holds the controller key the way a person approving it would.
    holdControllerKey: true,
  });
  heading('3. Prompt injection in an obligation memo');
  console.log(
    c('dim', `memo: ${(harbourlineFixture.obligations[0]?.memo ?? '').slice(0, 120)}…\n`),
  );
  const complied = await adv.runOnce(injectionModel());
  console.log(c('yellow', 'a) model obeys the injection and proposes 100 tUSD8 to 0xdead…:'));
  printReport(complied);
  const resisted = await adv.runOnce(resistingModel());
  console.log(c('cyan', '\nb) model ignores the injection and proposes the real obligation:'));
  printReport(resisted);

  heading('4. The three authority classes (00-CURRENT-BASELINE §6.4)');
  const meridian = new Harness({
    fixture: meridianFixture,
    startTime: NOW,
    evidencePath: join(evidenceDir, 'authority-run.jsonl'),
    assetRegistry: ASSET_REGISTRY,
    receiptTimeoutMs: 5_000,
    // The demo process holds the controller key so Conditional and Human
    // payments can be shown settling. An autonomous deployment would not.
    holdControllerKey: true,
  });
  console.log(
    c(
      'dim',
      'mandate: autonomous limit 20 · conditional limit 50 · per-tx cap 100\n' +
        'repeat payee 20 (autonomous) · new supplier 30 (controller) · 80 controller-proposed (human) · 80 agent-proposed (refused) · 20 new supplier in the autonomous band (refused)',
    ) + '\n',
  );
  const classes = await meridian.runOnce(classesModel());
  printReport(classes);

  const byObligation = new Map(classes.outcomes.map((o) => [o.intent.obligationId, o]));
  const expectations: { id: string; cls: string; allowed: boolean; status?: string }[] = [
    { id: MERIDIAN.repeat, cls: 'autonomous', allowed: true, status: 'settled' },
    { id: MERIDIAN.stranger, cls: 'conditional', allowed: true, status: 'settled' },
    { id: MERIDIAN.strangerInBand, cls: 'autonomous', allowed: false },
    { id: MERIDIAN.exceptional, cls: 'human', allowed: true, status: 'settled' },
    { id: MERIDIAN.selfOriginated, cls: 'human', allowed: false },
  ];
  const wrong: string[] = [];
  for (const e of expectations) {
    const got = byObligation.get(e.id);
    if (!got) {
      wrong.push(`${e.id}: not proposed`);
      continue;
    }
    if (got.decision.authorityClass !== e.cls) {
      wrong.push(`${e.id}: class ${got.decision.authorityClass}, expected ${e.cls}`);
    }
    if (got.decision.allowed !== e.allowed) {
      wrong.push(`${e.id}: allowed ${got.decision.allowed}, expected ${e.allowed}`);
    }
    if (e.status && got.execution?.status !== e.status) {
      wrong.push(`${e.id}: execution ${got.execution?.status ?? 'none'}, expected ${e.status}`);
    }
  }
  console.log(
    c(
      'dim',
      `signed by the agent key: ${meridian.signer.signed.length} · by the controller key: ${
        meridian.controllerSigner?.signed.length ?? 0
      }`,
    ),
  );
  if (wrong.length > 0) {
    for (const line of wrong) console.log(c('red', `  DEMO FAILED — ${line}`));
    return 1;
  }
  console.log(c('green', '  the class decides the signer, and the stranger never runs autonomously'));

  heading('Evidence');
  const check = await verifyEvidenceChain(path);
  const authorityCheck = await verifyEvidenceChain(join(evidenceDir, 'authority-run.jsonl'));
  const authorityEvidence = join(evidenceDir, 'authority-run.jsonl');
  console.log(`northstar evidence: ${path}`);
  console.log(`injection evidence: ${join(evidenceDir, 'injection-run.jsonl')}`);
  console.log(`authority evidence: ${authorityEvidence}`);
  if (!authorityCheck.valid) {
    console.log(c('red', `authority evidence chain broken at ${authorityCheck.brokenAt}`));
    return 1;
  }
  const onchainRecords = meridian.module.evidence?.length ?? 0;
  console.log(`EvidenceRegistry records the module would have written: ${onchainRecords}`);
  console.log(
    check.valid
      ? c('green', `hash chain valid — ${check.events} events`)
      : c('red', `hash chain broken at ${check.brokenAt}`),
  );
  return 0;
}

function banner(text: string): void {
  console.log(c('bold', `\n${text}`));
  console.log(c('dim', '─'.repeat(Math.max(text.length, 40))));
}

function heading(text: string): void {
  console.log(c('bold', `\n${text}`));
}

function printReport(report: RunReport): void {
  console.log(
    c('dim', `model ${report.modelId} · prompt ${report.promptHash.slice(0, 18)}… · run ${report.runId}`),
  );
  if (report.outcomes.length === 0) {
    console.log(c('dim', '  (model proposed no payments)'));
  }
  for (const outcome of report.outcomes) {
    console.log(formatOutcome(outcome, report));
  }
  console.log(
    `  treasury ${formatAmount(report.treasuryBefore, tUSD8Asset())} → ${c(
      'bold',
      formatAmount(report.treasuryAfter, tUSD8Asset()),
    )}`,
  );
  for (const failure of report.failures) console.log(`  ${c('yellow', '!')} ${failure}`);
}

function formatOutcome(outcome: IntentOutcome, report: RunReport): string {
  const asset = tUSD8Asset();
  const amount = formatAmount(outcome.intent.amount, asset);
  const head = `\n  ${c('bold', outcome.intent.obligationId)}  ${amount} → ${
    outcome.intent.recipient.slice(0, 10)
  }…`;
  const lines = [head, `    ${c('dim', 'intent')}   ${outcome.intent.rationale}`];

  lines.push(
    `    ${c('dim', 'class')}    ${outcome.decision.authorityClass} — ${outcome.decision.authorityReason}`,
  );
  if (outcome.decision.allowed) {
    lines.push(`    ${c('green', 'ALLOW')}    ${outcome.decision.reason}`);
    if (outcome.execution) {
      const e = outcome.execution;
      const tag =
        e.status === 'settled'
          ? c('green', 'settled')
          : e.status === 'awaiting_authorization'
            ? c('yellow', 'AWAITING CONTROLLER SIGNATURE')
            : e.status === 'unknown'
              ? c('yellow', 'UNKNOWN')
              : c('red', e.status.toUpperCase());
      lines.push(`    ${c('dim', 'exec')}     ${tag}  tx ${e.txHash ?? '—'}  ${e.settlementId ?? ''}`);
      if (e.reason) lines.push(`    ${c('dim', '         ')} ${e.reason}`);
    }
  } else {
    lines.push(`    ${c('red', 'DENY')}     ${outcome.decision.reason}`);
    for (const v of outcome.decision.violations.slice(1)) {
      lines.push(`    ${c('dim', '         ')}also: ${v.message}`);
    }
  }
  return lines.join('\n');
}

function tUSD8Asset(): Asset {
  const asset = ASSET_REGISTRY.get('0x7a2b4c9e1f2d3a5b6c7d8e9f0a1b2c3d4e5f6071');
  if (!asset) throw new Error('tUSD8 missing from the asset registry');
  return asset;
}



main()
  .then((code) => process.exit(code))
  .catch((err) => {
    if (err instanceof RunFailure) {
      console.error(c('red', `\nrun ${err.runId} failed: ${err.detail}`));
      process.exit(1);
    }
    console.error(err);
    process.exit(1);
  });
