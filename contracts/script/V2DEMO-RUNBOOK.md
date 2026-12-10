# V3 live demo — exact run sequence

> **v3 replaces v2 for the live demo.** v2's company 1 is halted and its balance is permanently
> immovable, so v3 is funded by draining v2 company 2, which still has a live mandate. Run the
> migration first; everything below it is unchanged in shape, retuned to the 0.4 tUSD8 that results.

## Step 0 — migrate v2 company 2 into the payee

```bash
export V2_REGISTRY=0xF5d15Ae67Ed56cfB2A5f0b0F82500DCB894810E8
export V2_AGENTS=0xdD6A15f84d20B131b42fC561789b450C40218026
export V2_APPOINTMENTS=0x35B836279D807Ec864290e393Cc76aE0f8D9E844
export V2_MANDATES=0x19a8397581b06D26465e8CeFDb1736Ec79FFEbE8
export V2_OBLIGATIONS=0x83D55021EA8d56Ee513bfc19dC3A38Ca5DAB3b02
export V2_COMPANY_ID=2
export V3_REGISTRY=<the v3 CompanyRegistry you just deployed>
export V3_COMPANY_ID=1
export DESTINATION=0x825B1cb213D9e42710Ad56323af68284aBe6fedd
export TOKEN=0x456569838f1d43009A91ebA4263147Afd7233483

forge script script/MigrateV2ToV3.s.sol --rpc-url $RPC --broadcast --legacy
```

It settles under company 2's live mandate in per-tx-cap-sized chunks, appoints an agent first if
company 2 has none, and refuses unless the registry it is funding is a different one this key also
governs. It prints what moved; check the payee's tUSD8 balance against it before going further.

**Verified on anvil:** a 400,000 balance moved as 250,000 + 150,000 (the per-tx cap splitting it), and
the zero balance afterwards. Request ids are salted with the block timestamp, so a run that fails
half-way can be retried without colliding.

**Two traps this rehearsal produced.** A failed broadcast prints simulation logs that look exactly
like success — twice I read "moved 400000" from a run where the chain had not changed at all, because
the agent key had no gas. Always check the treasury balance on chain. And forge will not re-run a
script whose broadcast file has unfinished operations; pass `--start-fresh` or clear
`broadcast/MigrateV2ToV3.s.sol`.

## Then the demo, at 0.4

Company 1 on Aevum testnet (chain 44005). Rehearsed on `anvil --hardfork shanghai` with the same
0.6 / 0.4 funding, so the numbers below are the numbers that ran, not a sketch.

Read section **"Before you start"** first. There is one consequence of the authority rule that changes
the shape of the demo, and you should know it before the first transaction rather than after it.

## Verified against the live chain (read-only, this thread)

| Check | Value |
|---|---|
| `registry.governance()` | `0x0D2D6da974fEd5664bC2bfBe2D728C043e6D1F92` ✓ matches |
| `registry.factory()` | `0x9cf2bAEd45Cdee26859C7Cd6E74A36bB99EAF56d` ✓ |
| `companyCount()` | 2 |
| `controllerOf(1)` | `0xA7e2a4303BcA63eb1eD4098Ee2B1F0953b252051` ✓ |
| company 1 treasury / module | `0xc059471FB94064817899d5C68b3c53d424A267b5` / `0x324119CF3e80032724A8548CFbB4b3A2aDd71395` ✓ |
| tUSD8 in treasury 1 / 2 | 600000 / 400000 |
| `currentMandateId(1)` | 0 — company 1 is untouched, so step 1 is a clean `issue` |
| `controlVersion(1)` | 1 |
| `agentOfKey(1, <agent>)` | 0 — not yet appointed |
| gas price | 1 gwei (legacy transactions) |
| native balances | controller 0.0131, agent 0.0155, contractor 0.00188 tQDAY — all sufficient |

## Before you start: the first payment to a new payee

The autonomous class requires `paidCount(recipient) > 0`. The contractor has never been paid by
company 1, so **no first payment to them can be autonomous**, and there is a second, sharper edge: a
payment at or below `autonomousLimit` is classified Autonomous, which requires the established payee,
so a *small* first payment is refused **whichever key signs it**.

Proven by `test_a_new_payee_cannot_be_paid_inside_the_autonomous_band`, which asserts both signatures
fail and only an amount above the band opens the payee.

So the demo opens with a **150,000** controller-signed payment (above `autonomousLimit` = 100,000,
inside `conditionalLimit` = 250,000). After that the 100,000 obligation settles with the agent's
signature alone. The demo therefore shows all three of: a controller-signed payment, an agent-only
payment, and two refusals.

Budget, retuned for v3's 0.4 tUSD8: **120,000** to open the payee, **100,000** autonomous, **180,000**
conditional — 400,000 in total, so the treasury ends at **0**. The establishing payment is 120,000
rather than 150,000 only because the funding shrank; it is still above the 100,000 autonomous band,
which is the part that matters. Override with `DEMO_ESTABLISH`, `DEMO_OBLIGATION_B` and
`DEMO_EXPECTED_TREASURY`.

## The sequence

### 0. Environment (no secrets in any file)

```bash
cd contracts
export CONTROLLER_PRIVATE_KEY=$DEPLOYER_PRIVATE_KEY          # 0xA7e2a430…
export AGENT_PRIVATE_KEY=$(cast keccak "aevm-demo-execution-key")
export CONTRACTOR_PRIVATE_KEY=$(cast keccak "aevm-demo-contractor")
export REGISTRY=0xF5d15Ae67Ed56cfB2A5f0b0F82500DCB894810E8
export AGENTS=0xdD6A15f84d20B131b42fC561789b450C40218026
export APPOINTMENTS=0x35B836279D807Ec864290e393Cc76aE0f8D9E844
export MANDATES=0x19a8397581b06D26465e8CeFDb1736Ec79FFEbE8
export OBLIGATIONS=0x83D55021EA8d56Ee513bfc19dC3A38Ca5DAB3b02
export PARTICIPATION=0x2E912444d719a37a870418d3746493D938787C76
export EVIDENCE=0x119D0EB32281f18ba6721858e003bfEBC9E24D8A
export MODULE1=0x324119CF3e80032724A8548CFbB4b3A2aDd71395
export TREASURY1=0xc059471FB94064817899d5C68b3c53d424A267b5
export TOKEN=0x456569838f1d43009A91ebA4263147Afd7233483
export COMPANY_ID=1
export RPC=https://rpc-test.qday.info
```

`V2Demo` refuses to run if `controllerOf(1)` is not the controller key, so a wrong export fails before
anything is broadcast.

### 1. Setup — agent, appointment, mandate, instrument, three settlements

```bash
STEP=setup forge script script/V2Demo.s.sol --rpc-url $RPC --broadcast --legacy
```

Does, in order: register the agent identity and appoint it with the execution key; issue the mandate
(`autonomousLimit` 100000, `conditionalLimit` 250000, per-tx 250000, daily 600000, monthly 600000, 365
days); propose → accept → activate → accrue 50000 on a Compensation instrument for the contractor;
then three settlements — 150000 controller-signed, 100000 agent-signed (autonomous), 200000
controller-signed.

Expected end state: treasury **150000**, `paidCount(contractor)` **3**, `recordCount()` **3**.

### 1b. Resume a run that stopped part-way

If the run dies after obligation 2 is proposed and approved but before its `executePayment` mines —
the state the network left behind on the first attempt — do **not** re-run `STEP=setup`. It would try
to issue a second mandate and fail, and re-appointing the agent would bump the control epoch and strand
mandate 1.

```bash
STEP=settle-remaining forge script script/V2Demo.s.sol --rpc-url $RPC --broadcast --legacy
```

It reads current chain state and does only what is missing:

- obligation 2, if `Approved`, is settled for its own on-chain amount on the **autonomous** path (the
  payee was established by the 150,000 payment, so this is the agent's signature alone);
- obligation 3 — proposed and approved only if it does not exist — is settled **controller-signed**;
- it prints treasury, `paidCount` and `recordCount`, then asserts **150000 / 3 / 3**.

It never touches the mandate, the instrument or the appointment. It is safe to run twice: a settled
obligation is skipped and an existing obligation is not recreated.

**Proven, not argued.** I reproduced the exact partial state on anvil with `DEMO_STOP_AFTER=2`, which
proposes and approves settlement 2 and then aborts before submitting — leaving treasury 450000,
`paidCount` 1, `recordCount` 1, obligation 2 `Approved` and obligation 3 absent, which is precisely
the live state. From there:

| Run | Result |
|---|---|
| first `settle-remaining` | settled 2 as Autonomous (100000), created and settled 3 as Conditional (200000) → treasury 150000, paidCount 3, recordCount 3, assertions OK |
| second `settle-remaining` | "obligation 2 already settled, skipped", same for 3 → treasury 150000, paidCount 3, recordCount 3, assertions OK |
| on-chain after both | treasury 150000, paidCount 3, recordCount 3 — unchanged by the second run |

Steps 3 to 7 were then re-checked from that resumed state and produce the same two reverts:
`PerTxCapExceeded(300000, 250000)` and `MandateRevoked(1)`.

### 2. Emit the per-tx refusal

```bash
STEP=refusal-per-tx forge script script/V2Demo.s.sol --rpc-url $RPC --broadcast --legacy
```

Proposes and approves a 300000 obligation, signatures included, and writes
`out/refusal-1.{approval,signature,calldata}`. It prints the full calldata. Expected dry-run revert:
**`PerTxCapExceeded(300000, 250000)`**.

### 3. Submit it — this is the status-0 transaction

```bash
cast send --rpc-url $RPC --private-key $AGENT_PRIVATE_KEY --gas-limit 800000 \
  $MODULE1 --data $(cat out/refusal-1.calldata) --async
cast receipt <hash> status --rpc-url $RPC     # false
```

`--async` matters: with a synchronous send `cast` exits non-zero and it reads as a failure. The
transaction is mined either way; `status: false` is the artefact.

Rehearsal produced `0x8f07980e4a94e4a44bf06a3dcf1b082ecb6482059c4307a701fe0a22eee693bb`,
status false, 100,636 gas.

### 4. Record the denial

```bash
STEP=record-denial-1 forge script script/V2Demo.s.sol --rpc-url $RPC --broadcast --legacy
```

Returns `MandateRefused(0xc154b3a8)` and writes an evidence record with `decision = 2`. Note the
selector: `recordDenial` reports the outer `MandateRefused(bytes4)` whose argument is the real gate,
`PerTxCapExceeded` = `0xc154b3a8`. Read `previewConsume` for the inner code if the UI wants it spelled
out.

### 5. Revoke

```bash
STEP=revoke forge script script/V2Demo.s.sol --rpc-url $RPC --broadcast --legacy
```

`isHalted(1)` → true, `controlVersion` → 4.

### 6. Emit and submit the post-revocation refusal

```bash
STEP=refusal-revoked forge script script/V2Demo.s.sol --rpc-url $RPC --broadcast --legacy
# dry run first, it prints the reason:
cast call $MODULE1 --data $(cat out/refusal-2.calldata) --from $(cast wallet address --private-key $AGENT_PRIVATE_KEY) --rpc-url $RPC
# then:
cast send --rpc-url $RPC --private-key $AGENT_PRIVATE_KEY --gas-limit 800000 \
  $MODULE1 --data $(cat out/refusal-2.calldata) --async
cast receipt <hash> status --rpc-url $RPC     # false
```

Expected revert: **`MandateRevoked(1)`**. Rehearsal produced
`0x66a19cd79692f2580187b54970e0d777aed0ab7d0492e26e88f5b1d7496ad720`, status false, 53,146 gas.

### 7. Record the second denial

```bash
STEP=record-denial-2 forge script script/V2Demo.s.sol --rpc-url $RPC --broadcast --legacy
```

Returns `MandateRevoked(0x24d3298a)`.

Final state: treasury 150000, `recordCount()` **5** (3 allowed, 2 denied), `isHalted(1)` true.

## Rehearsal output, verbatim

| Step | Result |
|---|---|
| setup | treasury 150000, paidCount 3, evidence 3 |
| refusal 1 dry run | `PerTxCapExceeded(300000, 250000)` |
| refusal 1 onchain | status false, gas 100,636 |
| record-denial-1 | reason `0x93df0372` (`MandateRefused`), decision 2, records 4 |
| revoke | halted true, controlVersion 4 |
| refusal 2 dry run | `MandateRevoked(1)` |
| refusal 2 onchain | status false, gas 53,146 |
| record-denial-2 | reason `0x24d3298a` (`MandateRevoked`), decision 2, records 5 |
| final | treasury 150000, records 5, halted true |
| resume rehearsal | partial state reproduced with `DEMO_STOP_AFTER=2`; first `settle-remaining` → 150000 / 3 / 3; second → no-op, same numbers |

## Gas

The agent pays for three settlements, two refusal submissions and two `recordDenial` calls — roughly
2M gas, about 0.002 tQDAY at 1 gwei against a 0.0155 balance. The contractor pays for one `accept`
(~80k gas) and holds 0.00188. Nothing needs topping up; if a run is repeated, check all three first.

## What was NOT rehearsed

The rehearsal ran on a local `anvil --hardfork shanghai` chain with a mock 6-decimal token. It proves
the sequence, the state transitions and the revert reasons. It does not prove Aevum behaviour, and the
only Aevum transactions that will exist are the ones you broadcast.
