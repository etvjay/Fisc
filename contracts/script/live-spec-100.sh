#!/usr/bin/env bash
# The spec-scale Northstar run: 100 funded, a 20 per-transaction mandate, 15 paid, 30 refused by the
# per-tx cap, revoke, 15 refused again, ending at 85 — on a token this project can mint.
#
#   CONTROLLER_PRIVATE_KEY=0x... ./script/live-spec-100.sh                    # deploy a token, then run
#   CONTROLLER_PRIVATE_KEY=0x... SPEC_TOKEN=0x... ./script/live-spec-100.sh    # reuse a token
#   SPEC_RPC_URL=http://127.0.0.1:8546 SPEC_FACTORY=0x... SPEC_CHAIN_ID=31337 ...   # rehearse on anvil
#
# Why this exists. tUSD8 on Aevum has a fixed minter this project does not hold, so every earlier live
# run was scaled to whatever one wallet happened to hold (0.20 tUSD8 in the v4 run). `FiscToken` is a
# 6-decimal ERC-20 with an owner-only `mint`, deployed by the controller, which is exactly the funding
# path a self-serve company needs: the owner can put money into their own company. The scenario, the
# refusals and the arithmetic are the design documents' own numbers.
#
# How to read what it prints.
#   * every amount, balance, status and obligation field at the end is a `cast call` answered by the
#     node, not this script's memory of what it sent;
#   * each refusal appears twice, and the two are different evidence:
#       "refused tx"   — a real transaction mined with status 0. It proves the payment did not happen.
#                        It does NOT say which cap fired: a reverted receipt carries no reason.
#       "replayed gate" — `MandateRegistry.previewConsume` for the same spend, which returns the
#                        selector `consume` would have raised. That is the reason the receipt cannot
#                        carry.
#   * companies 1-6 and `deployments/aevum-testnet-v4.json` are not touched. The company this creates
#     is new, and it is created by the controller key, not the deployer's.
set -uo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.foundry/bin:$PATH"

RPC="${SPEC_RPC_URL:-https://rpc-test.qday.info}"
FACTORY="${SPEC_FACTORY:-0x7C625782C3e722594CFE22Aade17DEbD94273Da8}"
CHAIN_ID_EXPECTED="${SPEC_CHAIN_ID:-44005}"
COMPANY_NAME="${SPEC_COMPANY_NAME:-Northstar Spec 100}"
GAS_PRICE="${SPEC_GAS_PRICE:-1000000000}"

PK="${CONTROLLER_PRIVATE_KEY:?set CONTROLLER_PRIVATE_KEY (the controller wallet; never committed)}"
CTRL=$(cast wallet address --private-key "$PK")

# The agent's execution key: derived and publicly reproducible on purpose, holding testnet gas and no
# authority of its own — it can submit a settlement, it cannot authorise one. Same shape as
# script/NorthstarLive.s.sol.
EXEC_KEY=$(cast keccak "fisc-spec-100-execution-key")
EXEC=$(cast wallet address --private-key "$EXEC_KEY")
CONTRACTOR=$(cast wallet address --private-key "$(cast keccak "fisc-spec-100-contractor")")

FUND=100000000      # 100.000000
PER_TX=20000000     # 20.000000
DAILY=50000000      # 50.000000
MONTHLY=100000000   # 100.000000
PAY=15000000        # 15.000000
BLOCK=30000000      # 30.000000
ZERO32=0x0000000000000000000000000000000000000000000000000000000000000000

FUNDED_TX=""; TOKEN_TX=""; TRANSFER_TX=""; CREATE_TX=""; REG_TX=""; APPOINT_TX=""; ISSUE_TX=""
PAY_TX=""; BLOCKED_TX=""; REVOKE_TX=""; AFTER_REVOKE_TX=""; MINT_TX=""
SETTLED_OBLIGATION=""; REFUSE30_OBLIGATION=""; REFUSEAFTER_OBLIGATION=""; REFUSED_OBLIGATION=""

fail() { echo "FATAL: $*" >&2; exit 1; }

# Aevum's node sits behind a load balancer that drops connections occasionally, and the run must not
# treat "I could not reach the node" as "the step succeeded". Each send is attempted up to five times;
# a send whose outcome is *ambiguous* — the request failed but the sender's nonce still advanced, so a
# transaction may have landed — aborts the run instead of retrying, because resending over a maybe-landed
# transaction is how a scenario silently spends twice.
MAX_SEND_ATTEMPTS=5

send_as() {
  local k=$1; shift
  local from attempt=0 nonce_before out hash
  from=$(cast wallet address --private-key "$k")
  while :; do
    nonce_before=$(cast nonce "$from" --rpc-url "$RPC")
    out=$(cast send "$@" --rpc-url "$RPC" --private-key "$k" --legacy --gas-price "$GAS_PRICE" --json 2>&1)
    hash=$(echo "$out" | txn 2>/dev/null)
    if [ -n "$hash" ]; then echo "$out"; return 0; fi
    attempt=$((attempt + 1))
    if [ "$(cast nonce "$from" --rpc-url "$RPC")" != "$nonce_before" ]; then
      echo "FATAL: the send errored but $from nonce moved $nonce_before -> $(cast nonce "$from" --rpc-url "$RPC"), so a transaction may have landed. Refusing to resend. Node said: $out" >&2
      exit 1
    fi
    if [ "$attempt" -ge "$MAX_SEND_ATTEMPTS" ]; then
      echo "FATAL: send failed $attempt times with no nonce movement. Node said: $out" >&2
      exit 1
    fi
    echo "    (send failed, attempt $attempt/$MAX_SEND_ATTEMPTS, retrying in 3s: $(echo "$out" | tr -d '\n' | cut -c1-120))" >&2
    sleep 3
  done
}
send() { send_as "$PK" "$@"; }
call() { cast call "$@" --rpc-url "$RPC"; }
# cast 1.10 wraps --json results in {"data": ...}; older builds do not. Unwrap both.
unwrap() { python3 -c '
import json,sys
d=json.load(sys.stdin)
if isinstance(d,dict) and "data" in d and isinstance(d["data"],dict): d=d["data"]
print(d["'"$1"'"])
'; }
# cast 1.10 emits {"success":false,"errors":[...]} on a failed send; surface the node's reason
# instead of dying with a KeyError, because that message is what the operator needs next.
txn() {
  python3 -c '
import json,sys
d=json.load(sys.stdin)
if isinstance(d,dict) and "data" in d and isinstance(d["data"],dict): d=d["data"]
if isinstance(d,dict) and d.get("success") is False:
    sys.stderr.write("  node refused the send: " + "; ".join(e.get("message","") for e in d.get("errors",[])) + "\n")
    print("")
    raise SystemExit(0)
print(d["transactionHash"])
'
}
status_of() { cast receipt "$1" --rpc-url "$RPC" --json | python3 -c '
import json,sys
d=json.load(sys.stdin)
if isinstance(d,dict) and "data" in d and isinstance(d["data"],dict): d=d["data"]
print(int(d["status"],16))
'; }
now_ts() { cast block latest --rpc-url "$RPC" --json | python3 -c '
import json,sys
d=json.load(sys.stdin)
if isinstance(d,dict) and "data" in d and isinstance(d["data"],dict): d=d["data"]
print(int(d["timestamp"],16))
'; }

echo "== spec-scale Northstar ==============================================="
echo "  rpc            $RPC"
echo "  chain          $(cast chain-id --rpc-url "$RPC")"
echo "  controller     $CTRL"
echo "  execution key  $EXEC"
echo "  contractor     $CONTRACTOR"
[ "$(cast chain-id --rpc-url "$RPC")" = "$CHAIN_ID_EXPECTED" ] || fail "wrong chain for this profile"

# ---------------------------------------------------------------- 1. the token
echo
echo "== 1. FiscToken: 6 decimals, owner-only mint =========================="
if [ -n "${SPEC_TOKEN:-}" ]; then
  TOKEN="$SPEC_TOKEN"
  echo "  token          $TOKEN (reused)"
else
  # `--constructor-args` is variadic and swallows every flag after it, so the network flags go first.
  OUT=$(forge create src/test/FiscToken.sol:FiscToken \
    --rpc-url "$RPC" --private-key "$PK" --legacy --gas-price "$GAS_PRICE" --broadcast --json \
    --constructor-args "Fisc Test Dollar" "tFISC" 6 2>&1) \
    || fail "token deploy failed: $OUT"
  TOKEN=$(echo "$OUT" | python3 -c 'import json,sys;print(json.load(sys.stdin)["deployedTo"])')
  TOKEN_TX=$(echo "$OUT" | python3 -c 'import json,sys;print(json.load(sys.stdin)["transactionHash"])')
  echo "  token          $TOKEN"
  echo "  deploy tx      $TOKEN_TX  status $(status_of "$TOKEN_TX")"
fi
echo "  decimals       $(call "$TOKEN" 'decimals()(uint8)')"
echo "  owner          $(call "$TOKEN" 'owner()(address)')"

# ---------------------------------------------------------------- 2. a new company
echo
echo "== 2. a new company on the live factory ==============================="
REGISTRY=$(call "$FACTORY" 'registry()(address)')
BEFORE=$(call "$REGISTRY" 'companyCount()(uint256)')
CREATE_TX=$(send "$FACTORY" 'createCompany(string,address)' "$COMPANY_NAME" "$CTRL" | txn)
COMPANY=$(call "$REGISTRY" 'companyCount()(uint256)')
[ "$COMPANY" -gt "$BEFORE" ] || fail "no company was created"
TREASURY=$(call "$REGISTRY" 'treasuryOf(uint256)(address)' "$COMPANY")
MODULE=$(call "$REGISTRY" 'executionModuleOf(uint256)(address)' "$COMPANY")
echo "  registry       $REGISTRY"
echo "  company        $COMPANY (companyCount was $BEFORE)"
echo "  create tx      $CREATE_TX  status $(status_of "$CREATE_TX")"
echo "  treasury       $TREASURY"
echo "  module         $MODULE"
echo "  controllerOf   $(call "$REGISTRY" 'controllerOf(uint256)(address)' "$COMPANY")"

# ---------------------------------------------------------------- 3. fund 100 from the owner
echo
echo "== 3. fund the treasury with 100 tFISC, owner to treasury ============"
MINT_TX=$(send "$TOKEN" 'mint(address,uint256)' "$CTRL" "$FUND" | txn)
echo "  mint tx        $MINT_TX  status $(status_of "$MINT_TX")  (mints to the owner, $CTRL)"
echo "  owner holds    $(call "$TOKEN" 'balanceOf(address)(uint256)' "$CTRL")"
TRANSFER_TX=$(send "$TOKEN" 'transfer(address,uint256)' "$TREASURY" "$FUND" | txn)
echo "  transfer tx    $TRANSFER_TX  status $(status_of "$TRANSFER_TX")"
echo "  treasury holds $(call "$TOKEN" 'balanceOf(address)(uint256)' "$TREASURY")"
[ "$(call "$TOKEN" 'balanceOf(address)(uint256)' "$TREASURY" | awk '{print $1}')" = "$FUND" ] \
  || fail "the treasury does not hold 100 after the transfer"

# ---------------------------------------------------------------- 4. appoint and charter
echo
echo "== 4. appoint the agent, issue the 20 per-tx mandate ================="
AGENTS=$(call "$FACTORY" 'agents()(address)')
APPOINTMENTS=$(call "$FACTORY" 'appointments()(address)')
MANDATES=$(call "$FACTORY" 'mandates()(address)')
OBLIGATIONS=$(call "$FACTORY" 'obligations()(address)')

COUNT_BEFORE=$(call "$AGENTS" 'agentCount()(uint256)')
REG_TX=$(send "$AGENTS" 'register(address)' "$CTRL" | txn)
AGENT_ID=$(call "$AGENTS" 'agentCount()(uint256)')
[ "$AGENT_ID" -gt "$COUNT_BEFORE" ] || fail "the agent was not registered"
APPOINT_TX=$(send "$APPOINTMENTS" 'appoint(uint256,uint256,address)' "$COMPANY" "$AGENT_ID" "$EXEC" | txn)
echo "  agent id       $AGENT_ID   register tx $REG_TX  status $(status_of "$REG_TX")"
echo "  appoint tx     $APPOINT_TX  status $(status_of "$APPOINT_TX")"

NOW=$(now_ts); UNTIL=$((NOW + 30 * 86400))
ISSUE_TX=$(send "$MANDATES" 'issue(uint256,address,uint256,uint256,uint256,uint64,uint64)' \
  "$COMPANY" "$TOKEN" "$PER_TX" "$DAILY" "$MONTHLY" "$NOW" "$UNTIL" | txn)
MANDATE_ID=$(call "$MANDATES" 'currentMandateId(uint256)(uint256)' "$COMPANY")
MANDATE_FIELDS=$(call "$MANDATES" 'mandateOf(uint256)((uint256,uint256,uint256,address,uint256,uint256,uint256,uint256,uint256,uint64,uint64,uint8,uint256,uint64))' "$MANDATE_ID" | tr -d '() ')
MANDATE_VERSION=$(echo "$MANDATE_FIELDS" | cut -d, -f3)
echo "  mandate id     $MANDATE_ID  version $MANDATE_VERSION   issue tx $ISSUE_TX  status $(status_of "$ISSUE_TX")"
echo "  per-tx cap     $(echo "$MANDATE_FIELDS" | cut -d, -f5)"
echo "  daily cap      $(echo "$MANDATE_FIELDS" | cut -d, -f6)"
echo "  monthly cap    $(echo "$MANDATE_FIELDS" | cut -d, -f7)"

# ---------------------------------------------------------------- 5. one payment path
# Propose (controller) -> approve (controller) -> the controller signs the module's own EIP-712
# digest -> the agent submits. The amount, nonce and control version are the caller's, because the
# scenario is choosing them; everything the signature is over is read back from the chain.
approval_tuple() { # amount nonce controlVersion deadline
  echo "($COMPANY,$TREASURY,$1,$2,$CONTRACTOR,$TOKEN,$3,$ZERO32,$MANDATE_ID,$MANDATE_VERSION,$4,$5,$6)"
}

run_payment() { # amount nonce mode(send|attempt)
  local amount=$1 nonce=$2 mode=$3
  local request_id obligation_id control_version deadline digest sig out tuple

  request_id=$(cast keccak "northstar-spec/$nonce")
  local propose_tx approve_tx
  propose_tx=$(send "$OBLIGATIONS" 'propose(uint256,bytes32,address,address,uint256)' \
    "$COMPANY" "$request_id" "$CONTRACTOR" "$TOKEN" "$amount" | txn)
  obligation_id=$(call "$OBLIGATIONS" 'obligationIdOfRequest(uint256,bytes32)(uint256)' "$COMPANY" "$request_id")
  approve_tx=$(send "$OBLIGATIONS" 'approve(uint256)' "$obligation_id" | txn)
  control_version=$(call "$REGISTRY" 'controlVersion(uint256)(uint256)' "$COMPANY")
  deadline=$(( $(now_ts) + 3600 ))

  tuple=$(approval_tuple "$obligation_id" "$request_id" "$amount" "$control_version" "$nonce" "$deadline")
  digest=$(call "$MODULE" \
    'approvalDigest((uint256,address,uint256,bytes32,address,address,uint256,bytes32,uint256,uint256,uint256,uint256,uint256))(bytes32)' \
    "$tuple")
  sig=$(cast wallet sign --no-hash "$digest" --private-key "$PK")

  # The allowed payment lets the node estimate, so a settlement that grows past a guessed limit is a
  # failure rather than a silent status 0. A refusal cannot be estimated (the node simulates the
  # revert), so it carries an explicit limit — and that limit is deliberately generous, because a
  # limit that is too small turns a refund into an out-of-gas and the receipt would not say which.
  if [ "$mode" = "send" ]; then
    out=$(send_as "$EXEC_KEY" "$MODULE" \
      'executePayment((uint256,address,uint256,bytes32,address,address,uint256,bytes32,uint256,uint256,uint256,uint256,uint256),bytes)' \
      "$tuple" "$sig" 2>/dev/null)
  else
    out=$(send_as "$EXEC_KEY" "$MODULE" \
      'executePayment((uint256,address,uint256,bytes32,address,address,uint256,bytes32,uint256,uint256,uint256,uint256,uint256),bytes)' \
      "$tuple" "$sig" --gas-limit 900000 2>/dev/null)
  fi

  PAY_REQUEST=$request_id PAY_OBLIGATION=$obligation_id PAY_CV=$control_version PAY_NONCE=$nonce
  PAY_DEADLINE=$deadline PAY_DIGEST=$digest PAY_SIG=$sig PAY_TUPLE=$tuple
  echo "    propose      $propose_tx  status $(status_of "$propose_tx")"
  echo "    approve      $approve_tx  status $(status_of "$approve_tx")"
  if [ "$mode" = "send" ]; then
    PAY_TX=$(echo "$out" | txn)
    SETTLED_OBLIGATION=$obligation_id
    local st
    st=$(status_of "$PAY_TX")
    echo "    settle       $PAY_TX  status $st"
    # This is the payment the whole scenario turns on. If it did not settle, stop here: continuing
    # would revoke the mandate of a company whose demonstration never ran, and a revoked mandate is
    # permanent (the halt latch), so the company could never be used for the run it was made for.
    [ "$st" = "1" ] || fail "the 15 payment did not settle (status $st). Stopping before the revocation."
  else
    BLOCKED_TX=$(echo "$out" | txn)
    local st
    st=$(status_of "$BLOCKED_TX")
    echo "    refused tx   $BLOCKED_TX  status $st"
    [ "$st" = "0" ] || fail "a payment that should have been refused has status $st"
  fi
}

# The reason a status-0 receipt cannot carry: replay the same spend through the mandate's read-only
# twin. Passed `previewConsume` the spend itself, so no signature or appointment gate is involved.
replay_gate() { # amount controlVersion
  local amount=$1 cv=$2
  call "$MANDATES" 'previewConsume((uint256,uint256,uint256,address,uint256,address,bytes32,uint256))' \
    "($COMPANY,$MANDATE_ID,$MANDATE_VERSION,$TOKEN,$amount,$CONTRACTOR,$ZERO32,$(now_ts))"
}

# The agent pays gas for its own settlements; the controller funds that, and nothing else. Sized to
# what the three calls below cost with margin, so this does not quietly become a funded agent.
echo
echo "== 4b. give the execution key its own gas, from the controller ======="
GAS_TOPUP=$(cast to-wei 0.002 ether)
if [ "$(cast balance "$EXEC" --rpc-url "$RPC")" -lt "$GAS_TOPUP" ]; then
  GAS_TX=$(send "$EXEC" --value "$GAS_TOPUP" | txn)
  echo "  gas top-up     $GAS_TX  status $(status_of "$GAS_TX")  $(cast to-unit "$GAS_TOPUP" ether) tQDAY"
else
  echo "  already funded $(cast balance "$EXEC" --rpc-url "$RPC")"
fi

echo
echo "== 5. pay 15 against a 20 per-tx cap (this is the allowed one) ========"
run_payment "$PAY" 1 send
echo "  treasury       $(call "$TOKEN" 'balanceOf(address)(uint256)' "$TREASURY")"
echo "  contractor     $(call "$TOKEN" 'balanceOf(address)(uint256)' "$CONTRACTOR")"
echo "  obligation 1   remaining $(call "$OBLIGATIONS" 'remainingOf(uint256)(uint256)' "$PAY_OBLIGATION")"

echo
echo "== 6. pay 30 against a 20 per-tx cap ================================="
run_payment "$BLOCK" 2 attempt
echo "  replayed gate  $(replay_gate "$BLOCK" "$PAY_CV")"
echo "    the pair above is (wouldSettle, reasonSelector). PerTxCapExceeded() is $(cast sig 'PerTxCapExceeded(uint256,uint256)')."
echo "  treasury       $(call "$TOKEN" 'balanceOf(address)(uint256)' "$TREASURY")  (unchanged: nothing moved)"

REFUSE_30_TX=$BLOCKED_TX
REFUSE30_OBLIGATION=$PAY_OBLIGATION

echo
echo "== 7. revoke the mandate, then pay 15 again =========================="
REVOKE_TX=$(send "$MANDATES" 'revoke(uint256)' "$COMPANY" | txn)
echo "  revoke tx      $REVOKE_TX  status $(status_of "$REVOKE_TX")"
echo "  mandate status $(call "$MANDATES" 'mandateOf(uint256)((uint256,uint256,uint256,address,uint256,uint256,uint256,uint256,uint256,uint64,uint64,uint8,uint256,uint64))' "$MANDATE_ID" | tr -d '() ' | cut -d, -f12)  (3 = Revoked)"
run_payment "$PAY" 3 attempt
AFTER_REVOKE_TX=$BLOCKED_TX
REFUSEAFTER_OBLIGATION=$PAY_OBLIGATION
CV2=$(call "$REGISTRY" 'controlVersion(uint256)(uint256)' "$COMPANY")
echo "  replayed gate  $(replay_gate "$PAY" "$CV2")"
echo "    MandateRevoked(uint256) is $(cast sig 'MandateRevoked(uint256)')."
echo "  treasury       $(call "$TOKEN" 'balanceOf(address)(uint256)' "$TREASURY")  (unchanged: nothing moved)"

# ---------------------------------------------------------------- 8. end state
echo
echo "== 8. end state, every figure a chain read ==========================="
echo "  treasury        $(call "$TOKEN" 'balanceOf(address)(uint256)' "$TREASURY")"
echo "  contractor      $(call "$TOKEN" 'balanceOf(address)(uint256)' "$CONTRACTOR")"
OB_STRUCT='obligationOf(uint256)((uint256,uint256,address,address,uint256,uint256,bytes32,bytes32,bytes32,address,uint64,uint8,uint64,uint64))'
MANDATE_STRUCT='mandateOf(uint256)((uint256,uint256,uint256,address,uint256,uint256,uint256,uint256,uint256,uint64,uint64,uint8,uint256,uint64))'
describe_obligation() { # id label
  local f
  f=$(call "$OBLIGATIONS" "$OB_STRUCT" "$1" | tr -d '() ')
  printf '  %-16s id %-4s total %-10s settled %-10s remaining %-10s status %s\n' \
    "$2" "$1" "$(echo "$f" | cut -d, -f5)" "$(echo "$f" | cut -d, -f6)" \
    "$(call "$OBLIGATIONS" 'remainingOf(uint256)(uint256)' "$1" | awk '{print $1}')" \
    "$(echo "$f" | cut -d, -f12)"
}
describe_obligation "$SETTLED_OBLIGATION" "settled"
describe_obligation "$REFUSE30_OBLIGATION" "refused-30"
describe_obligation "$REFUSEAFTER_OBLIGATION" "refused-after"
echo "  status legend   1 Proposed, 2 Approved, 4 Settled"
echo "  mandate status  $(call "$MANDATES" "$MANDATE_STRUCT" "$MANDATE_ID" | tr -d '() ' | cut -d, -f12)  (3 = Revoked)"

# ---------------------------------------------------------------- 9. the table
echo
echo "== 9. transactions, with the status read from each receipt ============"
for pair in \
  "token-deploy:$TOKEN_TX" "company-create:$CREATE_TX" "mint-100:$MINT_TX" \
  "transfer-100-to-treasury:$TRANSFER_TX" "agent-register:$REG_TX" "agent-appoint:$APPOINT_TX" \
  "mandate-issue:$ISSUE_TX" "settle-15:$PAY_TX" "refuse-30:$REFUSE_30_TX" \
  "mandate-revoke:$REVOKE_TX" "refuse-after-revoke-15:$AFTER_REVOKE_TX"; do
  label=${pair%%:*}; hash=${pair#*:}
  [ -n "$hash" ] || { echo "  $label  (none)"; continue; }
  printf '  %-28s %s  status %s\n' "$label" "$hash" "$(status_of "$hash")"
done
