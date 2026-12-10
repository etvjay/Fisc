#!/usr/bin/env bash
# Run the Northstar scenario against a live chain and emit a markdown transaction table.
#
#   CHAIN_PROFILE=aevm-testnet ./script/live-northstar.sh
#
# Requires CHAIN_PROFILE, the deployer key named in script/config/chain.json, and a funded deployer
# holding enough tUSD8 for the treasury. All chain values come from config; nothing is hardcoded.
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.foundry/bin:$PATH"

PROFILE="${CHAIN_PROFILE:?set CHAIN_PROFILE (e.g. aevm-testnet)}"
RPC=$(python3 -c "import json;print(json.load(open('script/config/chain.json'))['chains']['$PROFILE']['rpcUrl'])")
EXPLORER=$(python3 -c "import json;print(json.load(open('script/config/chain.json'))['chains']['$PROFILE']['explorerUrl'])")
TOKEN=$(python3 -c "import json;print(json.load(open('script/config/chain.json'))['chains']['$PROFILE']['tusd8'])")
KEY_ENV=$(python3 -c "import json;print(json.load(open('script/config/chain.json'))['chains']['$PROFILE']['deployerKeyEnv'])")
# Key precedence: the named env var, else a 0600 file at .secrets/deployer.key.
if [ -n "${!KEY_ENV:-}" ]; then
  KEY="${!KEY_ENV}"
elif [ -f .secrets/deployer.key ]; then
  KEY="$(cat .secrets/deployer.key)"
else
  echo "FATAL: set $KEY_ENV or create .secrets/deployer.key" >&2; exit 1
fi

DEPLOYER=$(cast wallet address --private-key "$KEY")
AGENT=$(cast wallet address --private-key "$(cast keccak 'aevm-demo-execution-key')")
CONTRACTOR=$(cast wallet address --private-key "$(cast keccak 'aevm-demo-contractor')")

echo "== profile=$PROFILE"
echo "== rpc=$RPC"
echo "== token=$TOKEN"
echo "== deployer=$DEPLOYER"
echo "== deployer tQDAY: $(cast balance "$DEPLOYER" --rpc-url "$RPC")"
echo "== deployer tUSD8: $(cast call "$TOKEN" 'balanceOf(address)(uint256)' "$DEPLOYER" --rpc-url "$RPC")"

if [ "$(cast balance "$DEPLOYER" --rpc-url "$RPC")" = "0" ]; then
  echo "FATAL: deployer has no gas." >&2; exit 1
fi

# Keep the tx table scoped to this run.
rm -rf broadcast/Deploy.s.sol broadcast/NorthstarLive.s.sol broadcast/Refusals.s.sol broadcast/Northstar.s.sol broadcast/LocalToken.s.sol
rm -f out/refusal-*.json /tmp/refusals.txt

# --- 1. deploy -------------------------------------------------------------------
echo "== deploying"
forge script script/Deploy.s.sol --rpc-url "$RPC" --broadcast --legacy > /tmp/deploy.log 2>&1 || {
  tail -20 /tmp/deploy.log; exit 1; }
FACTORY=$(grep -oE 'CompanyFactory +0x[0-9a-fA-F]{40}' /tmp/deploy.log | tail -1 | grep -oE '0x[0-9a-fA-F]{40}')
COMPANY=$(grep -oE 'companyId +[0-9]+' /tmp/deploy.log | tail -1 | grep -oE '[0-9]+')
[ -n "$FACTORY" ] && [ -n "$COMPANY" ] || { echo "FATAL: could not parse deploy output"; tail -20 /tmp/deploy.log; exit 1; }
export DEPLOY_FACTORY="$FACTORY" DEPLOY_COMPANY="$COMPANY"

REGISTRY=$(cast call "$FACTORY" 'registry()(address)' --rpc-url "$RPC")
TREASURY=$(cast call "$REGISTRY" 'treasuryOf(uint256)(address)' "$COMPANY" --rpc-url "$RPC")
MODULE=$(cast call "$REGISTRY" 'executionModuleOf(uint256)(address)' "$COMPANY" --rpc-url "$RPC")
echo "== factory=$FACTORY company=$COMPANY"
echo "== treasury=$TREASURY module=$MODULE"

# --- 2. fund agent gas --------------------------------------------------------------
cast send "$AGENT" --value 0.02ether --private-key "$KEY" --rpc-url "$RPC" --legacy >/dev/null 2>&1 \
  || echo "== note: could not pre-fund agent gas (agent may already be funded)"

# --- 3. success path + simulated refusals -------------------------------------------
echo "== running Northstar (success path broadcast, refusals simulated)"
forge script script/NorthstarLive.s.sol --rpc-url "$RPC" --broadcast --legacy > /tmp/northstar.log 2>&1 || {
  tail -25 /tmp/northstar.log; exit 1; }
grep -E "funded|settled|refused|treasury|contractor|decimals|UNEXPECTED" /tmp/northstar.log | sed 's/^/   /' || true

# --- 4. the two refusals as real status-0 transactions --------------------------------
# forge will not broadcast a call it knows reverts, so the script emits calldata and `cast send`
# submits it with an explicit gas limit. The tx is mined with status 0x0.
echo "== sending refusals as real transactions (expected status 0x0)"
MANDATES=$(cast call "$FACTORY" 'mandates()(address)' --rpc-url "$RPC")

# Sends one refusal with an explicit gas limit and records the revert reason as it is at that moment.
# The reason must be read BEFORE any later state change (a revoke would mask the cap refusal).
send_refusal() {
  local step="$1" f="out/refusal-$1.json"
  [ -f "$f" ] || { echo "   step $step: no calldata emitted"; return; }
  local to data res hash status reason
  to=$(python3 -c "import json;print(json.load(open('$f'))['to'])")
  data=$(python3 -c "import json;print(json.load(open('$f'))['data'])")
  # cast annotates numbers with their decimal value, e.g. "PerTxCapExceeded(30000000 [3e7], ...)",
  # so match the bare custom-error name rather than the whole argument list.
  reason=$(cast call "$to" --data "$data" --from "$AGENT" --rpc-url "$RPC" 2>&1 \
    | grep -oE 'reverted: [A-Za-z]+' | sed 's/reverted: //' | head -1 || true)
  res=$(cast send "$to" --data "$data" --private-key "$KEY" --rpc-url "$RPC" --legacy --gas-limit 900000 --json 2>&1 || true)
  hash=$(printf '%s' "$res" | python3 -c "import json,sys;print(json.load(sys.stdin).get('transactionHash',''))" 2>/dev/null || true)
  status=$(printf '%s' "$res" | python3 -c "import json,sys;print(json.load(sys.stdin).get('status',''))" 2>/dev/null || true)
  echo "   step $step -> status=$status hash=$hash reason=$reason"
  printf '%s|%s|%s|%s\n' "refusal-step-$step" "$status" "$hash" "$reason" >> /tmp/refusals.txt
}

# Step 1 while the mandate is live, so the refusal is specifically the per-tx cap.
STEP=1 forge script script/Refusals.s.sol --rpc-url "$RPC" --skip-simulation >/dev/null 2>&1 || true
send_refusal 1

# Revoke, then replay the payment that must now fail because authority is gone.
echo "== revoking the mandate"
cast send "$MANDATES" 'revoke(uint256)' "$COMPANY" --private-key "$KEY" --rpc-url "$RPC" --legacy >/dev/null 2>&1 \
  || echo "   note: revoke call failed"

STEP=2 forge script script/Refusals.s.sol --rpc-url "$RPC" --skip-simulation >/dev/null 2>&1 || true
send_refusal 2

# --- 5. balances read straight from chain -------------------------------------------
echo "== balances"
TB=$(cast call "$TOKEN" 'balanceOf(address)(uint256)' "$TREASURY" --rpc-url "$RPC" | awk '{print $1}')
CB=$(cast call "$TOKEN" 'balanceOf(address)(uint256)' "$CONTRACTOR" --rpc-url "$RPC" | awk '{print $1}')
DEC=$(cast call "$TOKEN" 'decimals()(uint8)' --rpc-url "$RPC" | awk '{print $1}')
echo "   treasury   $TB ($(python3 -c "print($TB/10**$DEC)"))"
echo "   contractor $CB ($(python3 -c "print($CB/10**$DEC)"))"

# --- 6. transaction table -----------------------------------------------------------
python3 - "$EXPLORER" "$TB" "$CB" "$DEC" "$FACTORY" "$TREASURY" "$MODULE" <<'PY'
import glob, json, os, sys
explorer, tb, cb, dec, factory, treasury, module = sys.argv[1:8]
rows, seen = [], set()
for path in sorted(glob.glob("broadcast/*/*/run-latest.json")):
    script = path.split("/")[1].split(".")[0]
    try:
        d = json.load(open(path))
    except Exception:
        continue
    for tx in d.get("transactions", []):
        h = tx.get("hash")
        if not h or h in seen:
            continue
        seen.add(h)
        fn = tx.get("function")
        name = fn.split("(")[0] if fn else (tx.get("contractName") or "create")
        rows.append((script, name, h))

lines = ["| # | step | tx |", "|---|---|---|"]
n = 0
for script, name, h in rows:
    n += 1
    link = f"[{h[:16]}…]({explorer}/tx/{h})" if explorer else h
    lines.append(f"| {n} | {script}::{name} | {link} |")

for line in (open("/tmp/refusals.txt").read().splitlines() if os.path.exists("/tmp/refusals.txt") else []):
    parts = line.split("|")
    if len(parts) < 3 or not parts[2]:
        continue
    n += 1
    label, status, h = parts[0], parts[1], parts[2]
    reason = parts[3] if len(parts) > 3 else ""
    link = f"[{h[:16]}…]({explorer}/tx/{h})" if explorer else h
    lines.append(
        f"| {n} | **{label} — refused onchain** | {link} status {status}"
        f"{', reason ' + reason if reason else ''} |"
    )

if n == 0:
    lines.append("| — | no transactions recorded | — |")

lines += [
    "",
    "## Deployed addresses",
    "",
    f"- CompanyFactory: `{factory}`",
    f"- CompanyTreasury: `{treasury}`",
    f"- ExecutionModule: `{module}`",
    "",
    "## Balances read from chain",
    "",
    f"- treasury: `{tb}` ({int(float(tb))/10**int(float(dec)):g} tUSD8)",
    f"- contractor: `{cb}` ({int(float(cb))/10**int(float(dec)):g} tUSD8)",
]

text = "\n".join(lines)
open("out/live-northstar.md", "w").write(text)
print(text)
PY
