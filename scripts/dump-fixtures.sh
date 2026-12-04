#!/usr/bin/env bash
# Dumps the external programs the router's LiteSVM tests load (pm-AMM Predict and Metaplex
# token metadata, which pm-AMM's initialize_market calls) from devnet into tests/fixtures/.
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p tests/fixtures
solana program dump -u devnet GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y tests/fixtures/pm_amm.so
solana program dump -u devnet metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s tests/fixtures/mpl_token_metadata.so
