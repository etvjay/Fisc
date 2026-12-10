#!/usr/bin/env bash
# Contracts, then the SDK's ABI check against the build they just produced.
#
# `forge test` writes `contracts/out`; the SDK's ABI JSON is generated from it and `abi:check`
# compares the two. Run as two separate commands the check can skip on a tree where nobody
# built, which is the one case it exists to catch. This script runs them in the order that
# makes the check meaningful, and sets FISC_ABI_REQUIRE_BUILD=1 so a missing build fails
# instead of skipping.
#
#   ./contracts/script/test.sh                         everything
#   ./contracts/script/test.sh --match-test CapFuzz    extra args go to forge test
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
contracts_dir="$(dirname "$script_dir")"
root_dir="$(dirname "$contracts_dir")"

# Foundry installs here; a shell that has not sourced its profile will not have it on PATH.
PATH="$HOME/.foundry/bin:$PATH"
export PATH

if ! command -v forge >/dev/null 2>&1; then
  echo "test.sh: forge not found — install Foundry (https://getfoundry.sh) or put ~/.foundry/bin on PATH" >&2
  exit 127
fi
if ! command -v node >/dev/null 2>&1; then
  echo "test.sh: node not found — the SDK ABI check needs node >= 22.18" >&2
  exit 127
fi

echo "== forge test   $contracts_dir"
(cd "$contracts_dir" && forge test "$@")

echo "== abi:check    $root_dir/sdk (against the build forge test just wrote)"
(cd "$root_dir/sdk" && FISC_ABI_REQUIRE_BUILD=1 node scripts/sync-abi.mjs --check)

echo "== ok — contracts pass and the SDK ABIs match the build"
