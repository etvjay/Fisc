#!/usr/bin/env bash
# Rehearse the v4 live scenario from nothing: a throwaway anvil, a fresh v4 deploy, then the run.
#
#   ./script/rehearse-v4.sh
#
# Needs anvil, forge and cast on PATH. No keys, no network, no spend. The tUSD8 supply is 0.25, the
# same as the live controller holds, so a scenario that only fits a generous local mint fails here.
set -uo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.foundry/bin:$PATH"

RPC=http://127.0.0.1:8546
KEY=0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80
DEPLOYMENTS="../deployments"

# Waits for this run's anvil to release the port, so two rehearsals back to back do not collide
# with each other's teardown.
cleanup() {
  kill "${ANVIL_PID:-}" 2>/dev/null
  wait "${ANVIL_PID:-}" 2>/dev/null
  for _ in $(seq 1 40); do
    cast block-number --rpc-url "$RPC" > /dev/null 2>&1 || return 0
    sleep 0.25
  done
}
trap cleanup EXIT

# A previous rehearsal's anvil may still be tearing down; give it a moment before refusing.
for _ in $(seq 1 40); do
  cast block-number --rpc-url "$RPC" > /dev/null 2>&1 || break
  sleep 0.25
done
if cast block-number --rpc-url "$RPC" > /dev/null 2>&1; then
  echo "port 8546 is already serving; the rehearsal will not run against someone else's chain" >&2
  exit 1
fi

rm -f "$DEPLOYMENTS/v4-31337.json"
anvil --chain-id 31337 --port 8546 --hardfork shanghai --silent > /tmp/rehearse-v4-anvil.log 2>&1 &
ANVIL_PID=$!
for _ in $(seq 1 40); do
  cast block-number --rpc-url "$RPC" > /dev/null 2>&1 && break
  sleep 0.25
done
echo "== anvil --hardfork shanghai on $RPC (pid $ANVIL_PID)"

export CHAIN_PROFILE=v4-anvil ANVIL_PRIVATE_KEY="$KEY" V4_RPC_URL="$RPC"
export V4_WRITE_RECORD=1 V4_RECORD_PATH="./out/v4-live-record-31337.md"
export V4_ANVIL_DEPLOYMENT=1

echo
echo "== provisioning a fresh v4 set"
forge script script/V4Provision.s.sol --rpc-url "$RPC" --broadcast --legacy 2>&1 \
  | grep -E "wrote|ONCHAIN|controller tUSD8|companyCount" | sed 's/^/   /'

echo
# Not `exec`: replacing this shell would skip the EXIT trap and strand the anvil on the port.
./script/live-v4.sh
exit $?
