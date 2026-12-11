# Frontier Metadata

Public metadata for the Frontier protocol.

## Tags

Tags are used to tag sets of pools in the [Frontier API](https://github.com/frontier-fi/backend) and [frontend](https://github.com/frontier-fi/frontend).

### Adding new tags

To add a new tag, update the [tag json](https://github.com/frontier-fi/metadata/blob/main/pools/tags/index.json) with an object using the following schema:

```ts
type Tag = {
    id: string; // If it's a points tag, prepend id with `points_`, see existing tags for examples.
    name: string;
    description: string;
    value?: string; // Arbitrary value that may be used by the frontend to provide more context, e.g. points multiples for points tags.
    url?: string; // A link you want to associate with the tag.
    icon?: string; // Icon to be used in frontend to represent the tag. Should be a relative path, see existing tags for examples.
    pools: string[]; // A list of pool IDs that should receive the tag.
};
```

#### Adding a tag icon

To add an icon to be used for a tag, add a new file to the /icons directory with
the ID of the tag as its name, e.g. my_tag_id.svg. Then add the
`icon` property to the category object in `index.json`.

#### Creating a points tag

Tags are generic pool <> metadata associations that are ingested by the API. We use these tags for specific use cases like 3rd party point programs. To add a new point program tag there are a couple of things to pay attention to.

1. The `id` should include `points`, preferably as a prepend, e.g. `id: "points_protocol_name"`.
2. If the points program has a multiple, you can use the `value` attribute to specify that multiple. If the multiple is 5x then `value: "5"`.

## Pools

### Adding pool metadata

To add new pool metadata, update the [pools
json](https://github.com/frontier-fi/metadata/blob/main/pools/index.json) with a
object using the following schema:

```ts
type PoolMeta = {
    name?: string
    description?: string
    iconUrl?: string
}
```

## Aggregators

Aggregators are used to tag swaps in a pool's activity log in the frontend, including multi-hop meta-aggregation chains
(e.g. `LI.FI → 1inch` or `CoW Swap → KyberSwap`). A swap is attributed to each matching aggregator found along its
execution call path to the vault (`0xFF00009C1A83Ec25434522ef355b99e9a70000FF`), ordered from outermost router/settlement
contract to innermost executor. When a call trace is unavailable, attribution falls back to the transaction target
(`tx.to`) and token transfer senders into the vault.

List both the aggregator's router/settlement entrypoints and its vault-facing executor contracts per chain so direct
swaps and meta-aggregated routes are attributed accurately.

### Adding or updating an aggregator

Update the [aggregators json](aggregators/index.json) with an object using the following schema:

```ts
type Aggregator = {
    id: string; // Prefixed with `aggregator_`, e.g. `aggregator_1inch`.
    name: string;
    logo: string; // File name of the logo in aggregators/images, e.g. `1inch.png`. Shared across all chains.
    url?: string; // The aggregator's website.
    addresses: Record<string, string[]>; // Chain ID -> router, settlement, and vault-executor addresses on that chain.
};
```

Addresses can differ per chain, so list them under each chain ID, e.g.

```json
"addresses": {
    "1": ["0x1111111111111111111111111111111111111111"],
    "8453": ["0x2222222222222222222222222222222222222222"]
}
```

Add the logo to `aggregators/images` (square, at least 64x64).

## Token blocklist

Blocked token addresses are listed per chain ID in [tokens/blocklist.json](tokens/blocklist.json). Tokens in this list are excluded from SOR routing and marked disallowed (`isAllowed: false`) in the API and frontend.

```json
{
    "1": ["0x1111111111111111111111111111111111111111"]
}
```

## Token overrides

Sparse per-chain token metadata overrides live in [tokens/overrides.json](tokens/overrides.json), with custom icons in `tokens/images/`. Tokens used in pools are discovered on-chain and enriched automatically from CoinGecko by the backend, and ERC4626 wrappers render their icons programmatically in the frontend from their underlying asset icon and protocol badge (`erc4626/index.json`). Only add an entry here when a token needs a custom icon, a CoinGecko ID override (or explicit `null` exclusion), a display name/symbol override, or pre-creation before any pool uses it.

```json
{
    "1": {
        "0x1111111111111111111111111111111111111111": {
            "name": "Optional display name",
            "symbol": "Optional display symbol",
            "logo": "syzUSD.png",
            "coingeckoId": "optional-coingecko-id-or-null"
        }
    }
}
```

- `logo` can be a file name in `tokens/images/` or an `https://` URL.
- `coingeckoId` can be a CoinGecko coin ID string (e.g. for Sepolia or bridged tokens missing from CoinGecko's platform map) or `null` to exclude a non-ERC4626 token from CoinGecko pricing. ERC4626 vaults are excluded from CoinGecko automatically unless a string `coingeckoId` is set here.
- Listing an address (even with `{}`) pre-creates it in the backend via on-chain ERC20 metadata lookup.
