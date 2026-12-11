# Demo recording script

Target length **4:30**. Hard ceiling 5:00 — the challenge asks for 3–5 minutes and a video that runs
long gets its last minute skipped.

This is a shot list, not an outline. Every beat names what is on screen, what the narrator says, and the
command that produces the screen. Every command below was run against the live v4 set; if one of them
does not produce the output printed here, stop and fix the tree rather than recording around it.

---

## What you need

| Surface | Needed | Exists today |
|---|---|---|
| Contracts | `contracts/` from this repo, Foundry installed | **Yes** |
| Console | `web/console.html`, served by any static server (`web/index.html` is the landing page) | **Yes** — reads the live chain in the browser |
| Company API | `services/` — the console's acquisition panel reads it | **Yes** |
| Live chain | `https://rpc-test.qday.info`, chain `44005`, the v4 set | **Yes** |
| Keys | none for this script. Nothing below signs. | — |

### Before you record: the four checks

```bash
export PATH="$HOME/.foundry/bin:$PATH"
R=https://rpc-test.qday.info

./contracts/script/test.sh                                    # 308 tests, 32 suites, abi:check ok
cast call 0x9217a8d8bfeB9f9Cc6959BA9CDce28366B1e4f0f "remainingOf(uint256)(uint256)" 1 --rpc-url $R
cast call 0x00f84DBC83D072f1E2B9BBe5d46A0Cadb2bbB177 "controllerOf(uint256)(address)" 1 --rpc-url $R
cast call 0x736314CbbfDfaE89869Fdf8837992835fb4b7B75 "phaseOf(uint256)(uint8)" 1 --rpc-url $R
```

Expected, from a run on 2026-12-11:

```
0                                                                    ← obligation 1 is fully settled
0x4b46d748E456110f52c3DaE2E96CC5a7244F650F                           ← the acquirer holds company 1
6                                                                    ← the acquisition is Completed
```

Three numbers, and each one is a claim this video makes: a payment finished, a company changed hands,
and the chain says so rather than the narrator. They match `scenario.endState` in the deployment record,
which was read at block 5370649.

### Stage the console

```bash
cd services && pnpm install
FISC_DB=.data/fisc.sqlite pnpm index                  # folds the chain up to head; ~a minute first time
FISC_DB=.data/fisc.sqlite FISC_AUTH=development pnpm serve   # :8788
python3 -m http.server 8080 --directory web           # :8080
```

Open `http://localhost:8080/console.html?deployment=v4`. With the API running, company 1's overview
carries the acquisition record; without it, that panel says the API is not configured — do not record
that state. The landing page at `http://localhost:8080/` is a separate shot, and it is worth ten
seconds: three figures and a decoded refusal, each naming the read that produced it.

### Set the stage

- Terminal 16–18pt, dark theme, 100 columns, `clear` between beats.
- Close anything with a token in it. This script needs no keys at all, so nothing should be in view.
- Record at 1080p; the numbers are the content.

---

## Beat 1 — Cold open (0:00–0:22)

**On screen.** Black, then the one-line diagram from the README.

```
  the model proposes  ──▶  policy engine  ──▶  contract  ──▶  treasury
                                │                 │
                           deterministic     signature + caps
```

**Narration.**

> A company that spends money through software has two problems: the software can be wrong, and the
> record of what it did is written by the same process that did it.
>
> Fisc is the layer in between. An agent proposes. A contract decides. And the refusal is a
> transaction, not a log line.

---

## Beat 2 — Two gates (0:22–0:55)

**On screen.** `contracts/src/ExecutionModule.sol`, `executePayment`, scrolled to the numbered checks.

**Narration.**

> Every payment crosses two gates. The first is deterministic: the policy engine re-derives the
> recipient, the amount and the asset from chain state and refuses anything that disagrees.
>
> The second is onchain. This module re-checks the caller, the deadline, the control epoch, the
> controller's signature, the nonce, the mandate's caps and the obligation — in that order — and only
> then moves the token.
>
> The model holds no key that can reach the treasury. It can be as confused as it likes.

---

## Beat 3 — A payment that had to be split (0:55–1:50)

**On screen.** Terminal. Four `cast receipt`s, one per line, cut fast.

```bash
R=https://rpc-test.qday.info
for h in 0x020af6ef6765dc6e0e39e491aef03d23d9ba7f228521926de9822de322ac00cb \
         0x38488b6eb203f9248291833f73953c23733703243c0f5a228770aebed073a23a \
         0x45349f4ec5507b17620e75d64e3df6e1c7ca12fcae7289dca1aec6b2f834e7ac \
         0xa373969d306830ba46a1d1d870f79bdaf89264d0b8d22b44904ae6c017e10665; do
  cast receipt $h --rpc-url $R | grep -E "^(status|blockNumber)"
done
```

**Narration.**

> Company 1 owes a contractor twenty cents — `0.20 tUSD8`. Its mandate caps any single payment at
> five cents. So the obligation settles the only way it can: four slices of five, each one a separate
> payment, each one inside the cap.
>
> Four transactions, all status one. And the obligation closes once — not four times.

**On screen.** Then the reads that prove it:

```bash
cast call 0x9217a8d8bfeB9f9Cc6959BA9CDce28366B1e4f0f \
  "obligationOf(uint256)((uint256,uint256,address,address,uint256,uint256,bytes32,bytes32,bytes32,address,uint64,uint8,uint64,uint64))" \
  1 --rpc-url $R
cast call 0x9217a8d8bfeB9f9Cc6959BA9CDce28366B1e4f0f "remainingOf(uint256)(uint256)" 1 --rpc-url $R
```

```bash
cast call 0xD0f2719f40cc516Da692606B2A3f46f4fC8E5963 \
  "spendOf(uint256,address)((uint256,uint256,uint256,uint256))" \
  1 0x456569838f1d43009A91ebA4263147Afd7233483 --rpc-url $R
```

**Narration.**

> `settledAmount` equals `totalAmount` — two hundred thousand base units of two hundred thousand.
> `remainingOf` is zero. And the company's monthly counter reads exactly two hundred thousand: four
> slices were charged, one each, and the settle-once rule held across all four.

**If you want the console here.** Overview → Treasury shows the same obligation; the treasury reads
zero because every unit of it was paid out.

---

## Beat 4 — Two refusals, two shapes (1:50–2:50)

**On screen.** Terminal, first the evidence read.

```bash
R=https://rpc-test.qday.info
cast call 0xfdC89d7ACA4dAc179520Af951016D6986CAe6CC9 \
  "evidenceOf(bytes32)((bytes32,uint256,uint256,uint256,bytes32,address,bytes32,bytes32,bytes32,uint8,uint64))" \
  0x84758e9a175a6ec8d67f9d81f668d96a90a8a14df10b2e6e5f85b6516b17f396 --rpc-url $R
```

**On screen.** The last field of the tuple is `2` — denied.

**Narration.**

> Company 1 tried to pay the whole twenty cents at once. The per-transaction cap is five, so the
> contract refused it — `PerTxCapExceeded` — and the company wrote the refusal down as evidence. This
> digest is that denial, and the decision field reads two: denied.
>
> Notice what is not in it: a transaction hash. The evidence record cannot carry one, because it is
> written by a transaction that has not mined yet. So the durable handle for a denial is its digest,
> which a resumed run can reproduce.

**On screen.** Then the second refusal, which *does* have a hash.

```bash
TX=0x67e8703c9b4474354c36976956475ca89061a09ea17c79a0b0860733405991f4
cast receipt $TX --rpc-url $R | grep -E "^(status|blockNumber|gasUsed)"
cast call 0x2AeBf540dC88cb348840910fc3CEeE34CE08F3dD \
  "0xfce3514a0000000000000000000000000000000000000000000000000000000000000001" \
  --from 0x8F30901f64249d3D754451Da1D3A0627A318844e --block 5370518 --rpc-url $R
```

**On screen.**

```
blockNumber          5370519
gasUsed              43415
status               0 (failed)
Error: ... execution reverted, data: "0x12a9cdd6
  0000000000000000000000000000000000000000000000000000000000000001
  0000000000000000000000008f30901f64249d3d754451da1d3a0627a318844e
  0000000000000000000000004b46d748e456110f52c3dae2e96cc5a7244f650f"
```

**Narration.**

> This one is a *handover* attempt, and it has a hash — a mined refusal, status zero, 43,415 gas paid,
> control unchanged.
>
> Replay its calldata from its own sender against the block before it and the contract names the
> reason: `AcquisitionNomineeMismatch` — company one, this nominee, and the only address that may
> accept. `cast sig` gives that selector, and the three arguments decode in order.
>
> Two refusals, two shapes. A denial has a digest; a rejected transaction has a hash. Both are
> evidence, and neither is a log line.

---

## Beat 5 — The acquisition, end to end (2:40–3:45)

**On screen.** Console, company 1 overview, acquisition panel. Then two receipts.

```bash
cast receipt 0x365c7ac9ef1bc33acae34ff5041b427c39a44cc6324c9afc9cd50d912c483e77 --rpc-url $R | grep -E "^status"
cast receipt 0xc981ae3fa7194e304e22d5a2e5ae177b496b225bc790befe4d10bbc669f307d5 --rpc-url $R | grep -E "^status"
cast call 0x00f84DBC83D072f1E2B9BBe5d46A0Cadb2bbB177 "controllerOf(uint256)(address)" 1 --rpc-url $R
```

**Narration.**

> The same deal, done properly. Propose, approve, due diligence, consideration, obligation
> reconciliation, authorities frozen — then the founder hands control over, and only the acquirer the
> approval names can accept.
>
> Two transactions: the handover, and `complete()`. Both status one. And the registry now says the
> acquirer is the controller — `0x4b46…650F` — which is the same address the refusal above named as
> the only acceptable one.
>
> The company NFT did not move. It cannot; it is soulbound. What changed is the authority over the
> treasury, and the record of why.

**Say this plainly, on camera.**

> The rotation timelock on these two companies is shortened to sixty seconds with a one-hour window
> for the demonstration. The default is two days and a seven-day window. It is one founder
> transaction per company, `setRotationTimelock`, and it bumped the governance version — so the
> shortcut is visible on chain rather than hidden.

---

## Beat 6 — Recovery is allowed, and marked (3:45–4:00)

```bash
cast call 0x00f84DBC83D072f1E2B9BBe5d46A0Cadb2bbB177 "controllerOf(uint256)(address)" 2 --rpc-url $R
cast receipt 0x09f4f6bcfd8bdf188d1019ee84a8aea031772b073a17517ce9977ba7a9536485 --rpc-url $R | grep -E "^status"
```

**Narration.**

> Company 2 rotated its controller with no acquisition at all — a recovery, because a founder who
> loses a key must not lose the company. The contract allows it and marks it:
> `ControlChangeOutsideAcquisition`. Every control change is therefore classifiable as a sale or a
> recovery, years later.

---

## Beat 7 — What is not here (4:00–4:30)

**On screen.** `docs/ROADMAP.md`, the "next three" list.

**Narration.**

> Three things to be honest about. Self-serve onboarding is here — connect a wallet and the console
> creates the company — but a new company's treasury cannot be funded by its owner, because `tUSD8`
> has a fixed minter and no public mint. The three Kestrel Works companies on this chain were created
> through that form and their treasuries hold nothing.
>
> The indexer folds settlements, acquisitions, schedules and governance-version bumps; a clean index
> of the recorded v4 run is 97 events with zero unrecognised.
>
> And there has been no audit. Tests and an internal review are not an audit.

**Close.**

> The model proposes. The contract decides. And the refusal has a receipt.

---

## Notes for the operator

- Do not show `.env`, `.secrets/`, or any key — this script needs none.
- If a take fails, re-run the read and say which block you are reading. Never narrate a number you
  have not just seen.
- The console's acquisition panel needs the Company API. If it is not running, skip that shot rather
  than recording the "not configured" state as if it were the product.
- Screen sizes: the console is responsive; 1440 wide is the intended shot, and `?company=2` shows
  Orbit Metals. The console's light design is measured for contrast by `web/tools/render-check.mjs`,
  which fails below 4.5:1 — if you change a colour before recording, run it.
