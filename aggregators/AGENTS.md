# Aggregators Metadata Guide

Rules and heuristics for maintaining `aggregators/index.json` and `aggregators/images/`.

---

## 1. How Frontier Consumes This Registry

Understanding how downstream consumers match addresses prevents false exclusions and silent attribution gaps:

- **`backend`** (`modules/content/lib/aggregators.ts`, `modules/sources/enrichers/swap-call-paths.ts`):
  - Fetches `aggregators/index.json` with a 5-minute TTL and builds a `${chainId}:${address}` lookup map.
  - Resolves aggregators **at query time** from each swap's `callPath` (an outer-to-inner stack of non-`DELEGATECALL`, non-`STATICCALL`, non-reverted `CALL` targets leading to the Vault `0xFF00009C1A83Ec25434522ef355b99e9a70000FF`).
  - Falls back to `tx.to` (and receipt `tokenSenders` on single-swap transactions) when `callPath` is absent.
  - Updating `aggregators/index.json` retroactively re-attributes historical swaps in the API/frontend once the cache refreshes.
- **`dashboard`** (`src/server/sync/registries.ts`, `src/server/sync/lvr.ts`, `src/server/sync/subgraph-sync.ts`):
  - Loads `aggregators/index.json` on startup and every 15 minutes (alongside live CoW Protocol solvers).
  - Resolves `aggregator_chain` **at ingestion time** from `tx_to` and `token_senders`, then persists it into Postgres (`swaps.aggregator_chain`).
  - Adding addresses to `aggregators/index.json` does **not** automatically backfill already-ingested `dashboard` Postgres rows.

---

## 2. Inclusion & Exclusion Rules

### Include
- **Outer routers, forwarders, and settlement contracts** (e.g. `1inch` AggregationRouter, `CoW Swap` `GPv2Settlement` / `FlashLoanRouter`, `MayanForwarder2`).
- **Factories with swap/zap entrypoints** invoked via `CALL` (e.g. `EnsoWalletV2Factory` `deployAndExecute`), even when tokens flow directly from `msg.sender` to the cloned wallet.
- **`CALL`-invoked spenders, adapters, and vault-facing executors** (e.g. MetaMask `Spender`, Morpho `GeneralAdapter1`, `RouteRacer`, `V3Utils`).
- **Both sides of cross-chain / intent flows**: source-side entrypoints *and* destination-side execution/fulfillment contracts (e.g. Mayan `MayanForwarder2` + `FulfillHelper`; deBridge `CrosschainForwarderProxy` + `DlnDestination` + `CallProxy`).

### Exclude
- **`DELEGATECALL`-only implementations and libraries** (e.g. `EnsoWalletV2` implementation, `PrivateVault`, `NftFarmStrategy`, `SwapLib`, `AggregatorConnector`, MetaMask `DELEGATECALL` adapters). `callTracer` never pushes `DELEGATECALL` targets onto `callPath`, and `DELEGATECALL` targets never appear as `tx.to` or `tokenSenders` in normal swaps.
- **Diamond facets** already covered by a listed diamond proxy (e.g. LI.FI facets behind `LiFiDiamond`).
- **Per-user smart wallets / vaults** (list the shared factory, router, or automator instead).
- **Generic smart-account / wallet infrastructure** not specific to a swap aggregator (e.g. MetaMask Delegation Framework `DelegationManager`, ERC-4337 `EntryPoint`).

---

## 3. Common Pitfalls & Anti-Patterns

1. **Do NOT filter candidates by ERC-20 token transfer history (`tokentx` / `erc20.Transfer`).**
   - Entrypoint routers, multicall dispatchers, and `deployAndExecute` factories often pull/forward tokens via `transferFrom` or `CALL` without ever holding or transferring ERC-20s themselves—yet they are the primary `tx.to` / `callPath` hop needed for attribution.
   - Conversely, stray spam/dust transfers to a contract on one chain create arbitrary per-chain asymmetry (e.g. keeping `EnsoWalletV2Factory` on Ethereum because of 1 stray dust transfer while stripping it from Base and Monad).
   - **Correct check:** Verify that the contract is invoked as `tx.to` or via a non-`DELEGATECALL` frame on `callPath` in real swap flows, or is a canonical entrypoint in the protocol's architecture.

2. **Do NOT blindly reject unverified contracts—and do NOT treat a verified proxy shell as verified logic.**
   - Some canonical routers are unverified on specific explorers (e.g. MetaMask `MetaSwap` on Base and Monad, Dirol's Monad proxy). Dropping them solely for lacking explorer source leaves real aggregator flow unattributed. Verify ownership via official protocol docs/SDKs/adapters, deployer address parity (`getcontractcreation`), and bytecode/function-selector checks (`cast` / 4byte).
   - Conversely, if an address is an `ERC1967Proxy` or `TransparentUpgradeableProxy`, Etherscan's `ContractName` only confirms the generic OpenZeppelin proxy wrapper. Always inspect the proxy's implementation address and deployer (`getcontractcreation`) as well.

3. **Do NOT treat a short trace window (e.g. 48h) as complete protocol coverage.**
   - When trace sampling surfaces a new protocol on one chain or one direction (source vs. destination), look up its canonical deployments across **all tracked chains** (`1` Ethereum, `143` Monad, `8453` Base) and both swap directions.
   - Confirm non-empty deployed bytecode (`eth_getCode != 0x`) on every `(chainId, address)` pair before adding it—never assume a vanity/CREATE2 address exists on every chain.

4. **Do NOT manually hardcode frequently rotating contracts that are synced by CI.**
   - **0x Settler** rotates ~every 2–3 weeks via its universal `Deployer` (`0x00000000000004533Fe15556B1E086BB1A72cEae`, identical on Ethereum `1`, Monad `143`, and Base `8453`), which deploys `TakerSubmitted` (`2`), `MetaTxn` (`3`), and `Intent` (`4`) Settlers deterministically via CREATE3.
   - Rotating 0x Settler instances (`ownerOf`, `prev`, `next` for features `2`, `3`, `4`) and `ERC2771 Forwarding MultiCall` (`0x00000000000000CF9E3c5A26621af382fA17f24f`) are synced automatically by [`.github/workflows/sync-0x-settlers.yml`](../.github/workflows/sync-0x-settlers.yml) (`scripts/sync-0x-settlers.mjs`) on a daily schedule and via `workflow_dispatch`. Do not add rotating 0x Settler addresses manually in feature PRs—trigger `Sync 0x Settlers` instead.

---

## 4. Pre-PR Verification Checklist

Before committing changes to `aggregators/`:

- [ ] **Bytecode check:** Every added `(chainId, address)` has non-empty code (`eth_getCode != 0x`) on that specific chain.
- [ ] **Attribution role check:** Each address is an outer entrypoint, factory, `CALL`-invoked adapter/spender, or vault executor (not a `DELEGATECALL`-only impl/library or covered diamond facet).
- [ ] **Multi-chain & two-sided completeness:** Checked Ethereum (`1`), Monad (`143`), and Base (`8453`) plus both source and destination contracts where applicable.
- [ ] **Ownership proof:** Verified explorer source (including proxy implementation where applicable), or documented official docs/SDK + deployer/selector verification for unverified canonical routers.
- [ ] **EIP-55 checksums & uniqueness:** Every address uses valid EIP-55 mixed-case checksum and no `(chainId, address)` pair is duplicated across any entry in `aggregators/index.json`.
- [ ] **Schema & formatting:** Valid against `schemas/aggregators.json` and formatted per `.prettierrc` (`tabWidth: 4`, `printWidth: 120`).
- [ ] **Logos:** Any new file in `aggregators/images/` matches the `logo` field, is square (`>= 64x64`, `256x256` PNG preferred), and has been visually inspected.
