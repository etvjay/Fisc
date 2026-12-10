#!/usr/bin/env bash
# Rehearsal for the v3 deploy script, on a throwaway anvil. No keys, no network, no spend.
#
# Proves four things, in the order the live run would hit them:
#   1. A drained deployer is refused before anything is broadcast, and the refusal names the
#      balance, the requirement and the shortfall.
#   2. A funded deployer lands the whole set in one run.
#   3. Re-running a finished deployment writes nothing: the chain is asked, not the checkpoint.
#   4. With the checkpoint file deleted, the chain alone still anchors the set — so a resume works
#      even when the run that died left no artifact behind.
#
# Usage: ./script/rehearse-deploy-v3.sh   (needs anvil, forge, cast on PATH)

set -uo pipefail
cd "$(dirname "$0")/.." || exit 1
export PATH="$PATH:$HOME/.foundry/bin"

RPC=http://127.0.0.1:8551
KEY=0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80
DEPLOYER=0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266
CHECKPOINT="../deployments/v3-31337.json"
FAIL=0

pass() { printf '  ok    %s\n' "$1"; }
fail() { printf '  FAIL  %s\n' "$1"; FAIL=1; }

cleanup() { kill "${ANVIL_PID:-}" 2>/dev/null; wait "${ANVIL_PID:-}" 2>/dev/null; }
trap cleanup EXIT

rm -f "$CHECKPOINT"
if cast block-number --rpc-url "$RPC" > /dev/null 2>&1; then
  echo "port 8551 is already serving — the rehearsal will not run against someone else's chain" >&2
  exit 1
fi
anvil --chain-id 31337 --port 8551 --hardfork shanghai --silent > /tmp/rehearse-anvil-8551.log 2>&1 &
ANVIL_PID=$!
for _ in $(seq 1 40); do
  cast block-number --rpc-url "$RPC" > /dev/null 2>&1 && break
  sleep 0.25
done

export CHAIN_PROFILE=local-anvil ANVIL_PRIVATE_KEY="$KEY"

run_deploy() {
  forge script script/DeployV3.s.sol --rpc-url "$RPC" --broadcast --legacy 2>&1
}

echo "1. drained deployer is refused before it spends"
cast rpc anvil_setBalance "$DEPLOYER" 0x0 --rpc-url "$RPC" > /dev/null
OUT=$(run_deploy)
if grep -q "InsufficientDeployBudget" <<< "$OUT"; then
  pass "refused with InsufficientDeployBudget"
else
  fail "expected InsufficientDeployBudget, got: $(grep -a 'Error' <<< "$OUT" | head -2)"
fi
if [ "$(cast nonce "$DEPLOYER" --rpc-url "$RPC")" = "0" ]; then
  pass "nonce still 0 — nothing was broadcast"
else
  fail "nonce moved on a refused run"
fi
if grep -aq "create trace" <<< "$OUT"; then
  fail "a contract creation was broadcast on the refused run"
else
  pass "no contract creation on the refused run"
fi

echo "2. funded deployer lands the whole set"
cast rpc anvil_setBalance "$DEPLOYER" 0x21e19e0c9bab2400000 --rpc-url "$RPC" > /dev/null
OUT=$(run_deploy)
if grep -aq "ONCHAIN EXECUTION COMPLETE & SUCCESSFUL" <<< "$OUT"; then
  pass "run completed"
else
  fail "run did not complete: $(grep -a 'Error' <<< "$OUT" | head -2)"
fi
REGISTRY=$(python3 -c "import json;print(json.load(open('$CHECKPOINT'))['registry'])" 2>/dev/null)
FACTORY=$(python3 -c "import json;print(json.load(open('$CHECKPOINT'))['factory'])" 2>/dev/null)
if [ -n "$REGISTRY" ] && [ "$(cast codesize "$REGISTRY" --rpc-url "$RPC")" != "0" ]; then
  pass "registry has code at $REGISTRY"
else
  fail "registry has no code"
fi
if [ -n "$FACTORY" ]; then
  WIRED=$(cast call "$FACTORY" "registry()(address)" --rpc-url "$RPC" 2>/dev/null)
  if [ "${WIRED,,}" = "${REGISTRY,,}" ]; then
    pass "factory points at that registry"
  else
    fail "factory.registry() = $WIRED, expected $REGISTRY"
  fi
fi
COUNT=$(cast call "$FACTORY" "registry()(address)" --rpc-url "$RPC" > /dev/null 2>&1 && \
        cast call "$REGISTRY" "companyCount()(uint256)" --rpc-url "$RPC")
if [ "$COUNT" = "2" ]; then pass "two companies created"; else fail "companyCount = $COUNT, expected 2"; fi

echo "3. re-running a finished deployment writes nothing"
NONCE_BEFORE=$(cast nonce "$DEPLOYER" --rpc-url "$RPC")
OUT=$(run_deploy)
NONCE_AFTER=$(cast nonce "$DEPLOYER" --rpc-url "$RPC")
if [ "$NONCE_BEFORE" = "$NONCE_AFTER" ]; then
  pass "nonce unchanged at $NONCE_AFTER — no transactions sent"
else
  fail "nonce moved $NONCE_BEFORE -> $NONCE_AFTER on a finished set"
fi
if grep -aqE "on chain +12" <<< "$OUT"; then
  pass "found all 12 slots on chain"
else
  fail "did not find 12 slots on chain"
fi

echo "4. the chain alone anchors the set when the checkpoint is gone"
rm -f "$CHECKPOINT"
OUT=$(run_deploy)
if grep -aqE "on chain +12" <<< "$OUT"; then
  pass "recovered the anchor from the nonce scan"
else
  fail "could not recover the anchor without the checkpoint: $(grep -a 'anchor' <<< "$OUT")"
fi
NEW_REGISTRY=$(grep -a "CompanyRegistry" <<< "$OUT" | tail -1 | grep -oE '0x[0-9a-fA-F]{40}')
if [ "${NEW_REGISTRY,,}" = "${REGISTRY,,}" ]; then
  pass "recovered the same registry, not a second set"
else
  fail "recovered $NEW_REGISTRY, expected $REGISTRY"
fi
if [ "$(cast nonce "$DEPLOYER" --rpc-url "$RPC")" = "$NONCE_AFTER" ]; then
  pass "no second set was deployed"
else
  fail "nonce moved while recovering the anchor"
fi

echo "5. a run that died after seven modules is finished, not repeated"
cleanup; wait 2>/dev/null
rm -f "$CHECKPOINT"
anvil --chain-id 31337 --port 8551 --hardfork shanghai --silent > /tmp/rehearse-anvil-8551b.log 2>&1 &
ANVIL_PID=$!
for _ in $(seq 1 40); do
  cast block-number --rpc-url "$RPC" > /dev/null 2>&1 && break
  sleep 0.25
done

bytecode() { python3 -c "import json;print(json.load(open('out/$1.sol/$1.json'))['bytecode']['object'])"; }
send_create() { # $1 = contract, $2 = abi-encoded constructor args (hex, optional)
  local args="${2:-}"
  cast send --rpc-url "$RPC" --private-key "$KEY" --legacy --json \
    --create "$(bytecode "$1")$args" | python3 -c "import json,sys;print(json.load(sys.stdin)['contractAddress'])"
}

R1=$(send_create CompanyRegistry)
N1=$(send_create CompanyNFT)
G1=$(send_create FounderGovernance "$(cast abi-encode 'x(address)' "$R1" | cut -c3-)")
A1=$(send_create AgentIdentity)
P1=$(send_create AppointmentRegistry "$(cast abi-encode 'x(address,address)' "$R1" "$A1" | cut -c3-)")
M1=$(send_create MandateRegistry "$(cast abi-encode 'x(address)' "$R1" | cut -c3-)")
O1=$(send_create ObligationManager "$(cast abi-encode 'x(address,address)' "$R1" "$P1" | cut -c3-)")

PRE_NONCE=$(cast nonce "$DEPLOYER" --rpc-url "$RPC")
if [ "$PRE_NONCE" = "7" ]; then pass "seven modules on chain, factory missing"; else fail "expected nonce 7, got $PRE_NONCE"; fi

cast rpc anvil_setBalance "$DEPLOYER" 0x21e19e0c9bab2400000 --rpc-url "$RPC" > /dev/null
OUT=$(run_deploy)
if grep -aqE "on chain +7" <<< "$OUT"; then
  pass "found the seven that are already there"
else
  fail "did not report 7 on chain: $(grep -aE 'on chain|anchor' <<< "$OUT" | head -2)"
fi
if grep -aqE "remaining +5" <<< "$OUT"; then
  pass "planned to deploy only the five missing"
else
  fail "did not plan 5 remaining"
fi
FINAL_REGISTRY=$(grep -a "CompanyRegistry" <<< "$OUT" | tail -1 | grep -oE '0x[0-9a-fA-F]{40}')
if [ "${FINAL_REGISTRY,,}" = "${R1,,}" ]; then
  pass "registry reused at $R1"
else
  fail "registry is $FINAL_REGISTRY, expected reuse of $R1"
fi
FACTORY=$(python3 -c "import json;print(json.load(open('$CHECKPOINT'))['factory'])" 2>/dev/null)
if [ -n "$FACTORY" ] && [ "$(cast codesize "$FACTORY" --rpc-url "$RPC")" != "0" ]; then
  pass "factory deployed at $FACTORY"
else
  fail "factory missing"
fi
if [ "$(cast call "$FACTORY" 'registry()(address)' --rpc-url "$RPC" 2>/dev/null | tr 'A-Z' 'a-z')" = "${R1,,}" ]; then
  pass "factory wired to the pre-existing registry"
else
  fail "factory not wired to the pre-existing registry"
fi
if [ "$(cast call "$R1" 'companyCount()(uint256)' --rpc-url "$RPC")" = "2" ]; then
  pass "two companies created"
else
  fail "companyCount != 2"
fi
ACQ=$(python3 -c "import json;print(json.load(open('$CHECKPOINT')).get('acquisition',''))" 2>/dev/null)
if [ -n "$ACQ" ] && [ "$(cast codesize "$ACQ" --rpc-url "$RPC")" != "0" ]; then
  pass "acquisition manager deployed at $ACQ"
else
  fail "acquisition manager missing"
fi
if [ "$(cast call "$ACQ" 'registry()(address)' --rpc-url "$RPC" 2>/dev/null | tr 'A-Z' 'a-z')" = "${R1,,}" ]; then
  pass "acquisition manager wired to the pre-existing registry"
else
  fail "acquisition manager not wired to the registry"
fi

echo
if [ "$FAIL" = "0" ]; then echo "all rehearsal checks passed"; else echo "rehearsal FAILED"; fi
exit "$FAIL"
