#!/usr/bin/env bash
# Run the v4 live scenario against a deployment and check every claim again from the chain.
#
#   CHAIN_PROFILE=v4-aevm \
#   V4_EXECUTION_PRIVATE_KEY=0x... V4_ACQUIRER_PRIVATE_KEY=0x... V4_ROTATION_PRIVATE_KEY=0x... \
#   DEPLOYER_PRIVATE_KEY=0x... \
#   ./script/live-v4.sh
#
# What this adds on top of `forge script V4Live`: after the script finishes, every transaction it
# marked EVIDENCE is read back from the node by hash, its receipt status checked, and the events the
# demonstration claims are checked for presence (and, for the acquisition handover, for the absence of
# the recovery marker). A final block of `cast call` reads is an independent audit of the end state:
# it does not use anything the Solidity script held in memory.
#
# Nothing here deploys on a live chain. Use ./script/rehearse-v4.sh for a throwaway anvil.
set -uo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.foundry/bin:$PATH"

PROFILE="${CHAIN_PROFILE:?set CHAIN_PROFILE (v4-aevm for Aevum, v4-anvil for the rehearsal)}"
RPC="${V4_RPC_URL:-$(python3 -c "import json;print(json.load(open('script/config/chain.json'))['chains']['$PROFILE']['rpcUrl'])")}"
KEY_ENV=$(python3 -c "import json;print(json.load(open('script/config/chain.json'))['chains']['$PROFILE']['deployerKeyEnv'])")

if [ -n "${!KEY_ENV:-}" ]; then
  KEY="${!KEY_ENV}"
elif [ -f .secrets/deployer.key ]; then
  KEY="$(cat .secrets/deployer.key)"
else
  echo "FATAL: set $KEY_ENV or create .secrets/deployer.key (the controller key)" >&2; exit 1
fi
export CHAIN_PROFILE="$PROFILE" V4_RPC_URL="$RPC" "$KEY_ENV=$KEY"

FAIL=0
pass() { printf '  ok    %s\n' "$1"; }
fail() { printf '  FAIL  %s\n' "$1"; FAIL=1; }

TOPIC_TRANSFERRED=$(cast keccak "FounderTransferred(uint256,address,address)")
TOPIC_OUTSIDE=$(cast keccak "ControlChangeOutsideAcquisition(uint256,address,address)")
TOPIC_COMPLETED=$(cast keccak "AcquisitionCompleted(uint256,uint256,address,address,uint256,uint256,bytes32)")

echo "== profile=$PROFILE"
echo "== rpc=$RPC"
echo "== chain id: $(cast chain-id --rpc-url "$RPC")"

LOG=$(mktemp)
echo "== running the scenario"
forge script script/V4Live.s.sol --rpc-url "$RPC" 2>&1 | tee "$LOG" | grep -vE '^ *(│|├|╰|╭)'
if ! grep -q "EVIDENCE tx rotation" "$LOG"; then
  echo
  echo "the scenario did not finish; last lines:" >&2
  grep -vE '^ *(│|├|╰|╭)' "$LOG" | tail -25 >&2
  exit 1
fi
if grep -q "Error:" "$LOG"; then
  echo "the script reported an error even though it printed the evidence lines" >&2
  grep -A3 "Error:" "$LOG" >&2
  exit 1
fi

evidence() { grep -oE "EVIDENCE tx $1 0x[0-9a-f]{64}" "$LOG" | awk '{print $NF}' | tail -1; }

echo
echo "== receipts and events, read back from the node"
receipt_status() { cast receipt "$1" --json --rpc-url "$RPC" | python3 -c "import json,sys;print(int(json.load(sys.stdin)['status'],16))"; }
has_topic() { cast receipt "$2" --json --rpc-url "$RPC" | python3 -c "
import json,sys
r=json.load(sys.stdin)
print('yes' if any(t.lower()=='$1'.lower() for l in r['logs'] for t in l['topics']) else 'no')"; }

REFUSED=$(evidence refused-nominee)
HANDOVER=$(evidence handover)
ROTATION=$(evidence rotation)
COMPLETED=$(evidence acquisition-completed)

for pair in "refused-nominee:$REFUSED" "handover:$HANDOVER" "rotation:$ROTATION" "acquisition-completed:$COMPLETED"; do
  label=${pair%%:*}; hash=${pair#*:}
  [ -n "$hash" ] || { fail "$label: no transaction hash was printed"; continue; }
  echo "  $label $hash"
  echo "    status $(receipt_status "$hash")"
done

[ "$(receipt_status "$REFUSED")" = "0" ] \
  && pass "acceptFounder from the nominee the approval does not name was mined and refused (status 0)" \
  || fail "the mismatched nominee's acceptFounder was not refused"

[ "$(has_topic "$TOPIC_TRANSFERRED" "$HANDOVER")" = "yes" ] \
  && pass "handover emitted FounderTransferred" || fail "handover did not emit FounderTransferred"
[ "$(has_topic "$TOPIC_OUTSIDE" "$HANDOVER")" = "no" ] \
  && pass "handover did not emit ControlChangeOutsideAcquisition (it went through the acquisition)" \
  || fail "handover was marked as a control change outside an acquisition"

[ "$(has_topic "$TOPIC_TRANSFERRED" "$ROTATION")" = "yes" ] \
  && pass "rotation emitted FounderTransferred" || fail "rotation did not emit FounderTransferred"
[ "$(has_topic "$TOPIC_OUTSIDE" "$ROTATION")" = "yes" ] \
  && pass "rotation emitted ControlChangeOutsideAcquisition beside it" || fail "rotation was not marked as outside an acquisition"

[ "$(has_topic "$TOPIC_COMPLETED" "$COMPLETED")" = "yes" ] \
  && pass "completion emitted AcquisitionCompleted" || fail "completion did not emit AcquisitionCompleted"

echo
echo "== end state, read with cast (independent of the script)"
DEPLOY_FILE="${V4_DEPLOYMENT_FILE:-../deployments/aevum-testnet-v4.json}"
if [ "$PROFILE" = "v4-anvil" ] || [ -n "${V4_ANVIL_DEPLOYMENT:-}" ]; then
  DEPLOY_FILE="../deployments/v4-$(cast chain-id --rpc-url "$RPC").json"
fi
read_json() { python3 -c "import json;d=json.load(open('$DEPLOY_FILE'));print(d$1)"; }
REGISTRY=$(read_json "['contracts']['CompanyRegistry']"); OBLIGATIONS=$(read_json "['contracts']['ObligationManager']")
MANDATES=$(read_json "['contracts']['MandateRegistry']"); ACQUISITION=$(read_json "['contracts']['AcquisitionManager']")
GOVERNANCE=$(read_json "['contracts']['FounderGovernance']"); TOKEN=$(read_json "['tusd8']")
TREASURY=$(python3 -c "import json;d=json.load(open('$DEPLOY_FILE'));print(d['companies']['1']['treasury'])")
TREASURY2=$(python3 -c "import json;d=json.load(open('$DEPLOY_FILE'));print(d['companies']['2']['treasury'])")

echo "  company 1 controller         $(cast call "$REGISTRY" 'controllerOf(uint256)(address)' 1 --rpc-url "$RPC")"
echo "  company 1 controlVersion     $(cast call "$REGISTRY" 'controlVersion(uint256)(uint256)' 1 --rpc-url "$RPC")"
OB=$(cast call "$OBLIGATIONS" 'obligationOf(uint256)((uint256,uint256,address,address,uint256,uint256,bytes32,bytes32,bytes32,address,uint64,uint8,uint64,uint64))' 1 --rpc-url "$RPC" | tr -d '\n' | tr -d '()')
echo "  obligation 1 total/settled   $(echo "$OB" | awk -F, '{gsub(/ /,""); print $5"/"$6}')   (settledAmount/status; 4 is Settled)"
echo "  obligation 1 remainingOf     $(cast call "$OBLIGATIONS" 'remainingOf(uint256)(uint256)' 1 --rpc-url "$RPC")"
echo "  company 1 treasury tUSD8     $(cast call "$TOKEN" 'balanceOf(address)(uint256)' "$TREASURY" --rpc-url "$RPC")"
echo "  company 2 controller         $(cast call "$REGISTRY" 'controllerOf(uint256)(address)' 2 --rpc-url "$RPC")"
echo "  company 2 treasury tUSD8     $(cast call "$TOKEN" 'balanceOf(address)(uint256)' "$TREASURY2" --rpc-url "$RPC")"
echo "  acquisition phase (company 1) $(cast call "$ACQUISITION" 'phaseOf(uint256)(uint8)' 1 --rpc-url "$RPC")"
echo "  approved acquirer (company 2) $(cast call "$ACQUISITION" 'approvedAcquirerOf(uint256)(address)' 2 --rpc-url "$RPC")"
echo "  rotation timelock (company 1) $(cast call "$GOVERNANCE" 'timelockOf(uint256)(uint64,uint64)' 1 --rpc-url "$RPC" | tr '\n' ' ')  <- shortened for this run, default is 2 days"

if [ -n "${V4_RECORD_PATH:-}" ] && [ -f "$V4_RECORD_PATH" ]; then
  {
    echo
    echo "### receipts and events, read back from the node by the driver"
    echo
    echo '```'
    for pair in "refused-nominee:$REFUSED" "handover:$HANDOVER" "rotation:$ROTATION" "acquisition-completed:$COMPLETED"; do
      label=${pair%%:*}; hash=${pair#*:}
      echo "$label $hash status $(receipt_status "$hash")"
      echo "  FounderTransferred:               $(has_topic "$TOPIC_TRANSFERRED" "$hash")"
      echo "  ControlChangeOutsideAcquisition:  $(has_topic "$TOPIC_OUTSIDE" "$hash")"
      echo "  AcquisitionCompleted:             $(has_topic "$TOPIC_COMPLETED" "$hash")"
    done
    echo '```'
  } >> "$V4_RECORD_PATH"
fi

echo
if [ "$FAIL" = "0" ]; then echo "v4 live scenario: every check passed"; else echo "v4 live scenario: FAILED"; fi
exit "$FAIL"
