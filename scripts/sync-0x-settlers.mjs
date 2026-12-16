#!/usr/bin/env node

/**
 * Queries 0x Settler's universal Deployer contract across Ethereum (1), Monad (143),
 * and Base (8453), and appends any newly discovered active, previous, or next Settler
 * addresses (plus ERC2771 Forwarding MultiCall) to `aggregator_0x` in aggregators/index.json.
 *
 * Zero external dependencies — runs on Node.js >= 20.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const DEFAULT_INDEX_PATH = path.join(REPO_ROOT, 'aggregators', 'index.json');

const DEPLOYER = '0x00000000000004533Fe15556B1E086BB1A72cEae';
const FORWARDING_MULTICALL = '0x00000000000000CF9E3c5A26621af382fA17f24f';
const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';

const FEATURES = [
    { id: 2, label: 'TakerSubmitted' },
    { id: 3, label: 'MetaTxn' },
    { id: 4, label: 'Intent' },
];

const SELECTORS = {
    ownerOf: '0x6352211e', // ownerOf(uint256)
    prev: '0xe2603dc2', // prev(uint128)
    next: '0x74bcde51', // next(uint128)
};

const DRPC_API_KEY = process.env.DRPC_API_KEY || process.env.DRPC_KEY || '';

function buildRpcs(slug, fallbacks) {
    return [DRPC_API_KEY ? `https://lb.drpc.live/${slug}/${DRPC_API_KEY}` : null, ...fallbacks].filter(Boolean);
}

const CHAINS = [
    {
        id: '1',
        name: 'Ethereum',
        rpcs: buildRpcs('ethereum', [
            'https://ethereum-rpc.publicnode.com',
            'https://eth.llamarpc.com',
            'https://1rpc.io/eth',
        ]),
    },
    {
        id: '143',
        name: 'Monad',
        rpcs: buildRpcs('monad', ['https://rpc.monad.xyz', 'https://rpc1.monad.xyz']),
    },
    {
        id: '8453',
        name: 'Base',
        rpcs: buildRpcs('base', [
            'https://base-rpc.publicnode.com',
            'https://mainnet.base.org',
            'https://1rpc.io/base',
        ]),
    },
];

// ---------------------------------------------------------------------------
// Pure-JS Keccak-256 (0x01 padding) & EIP-55 Checksum
// ---------------------------------------------------------------------------

const MASK64 = (1n << 64n) - 1n;

const KECCAK_RC = [
    0x0000000000000001n,
    0x0000000000008082n,
    0x800000000000808an,
    0x8000000080008000n,
    0x000000000000808bn,
    0x0000000080000001n,
    0x8000000080008081n,
    0x8000000000008009n,
    0x000000000000008an,
    0x0000000000000088n,
    0x0000000080008009n,
    0x000000008000000an,
    0x000000008000808bn,
    0x800000000000008bn,
    0x8000000000008089n,
    0x8000000000008003n,
    0x8000000000008002n,
    0x8000000000000080n,
    0x000000000000800an,
    0x800000008000000an,
    0x8000000080008081n,
    0x8000000000008080n,
    0x0000000080000001n,
    0x8000000080008008n,
];

// Rotation offsets indexed as [x + 5 * y]
const KECCAK_ROT = [
    0, 1, 62, 28, 27,
    36, 44, 6, 55, 20,
    3, 10, 43, 25, 39,
    41, 45, 15, 21, 8,
    18, 2, 61, 56, 14,
];

function rotl64(x, n) {
    if (n === 0) return x;
    const shift = BigInt(n);
    return ((x << shift) | (x >> (64n - shift))) & MASK64;
}

function keccakF1600(state) {
    const c = new Array(5);
    const d = new Array(5);
    const b = new Array(25);

    for (let round = 0; round < 24; round++) {
        // Theta
        for (let x = 0; x < 5; x++) {
            c[x] = state[x] ^ state[x + 5] ^ state[x + 10] ^ state[x + 15] ^ state[x + 20];
        }
        for (let x = 0; x < 5; x++) {
            d[x] = c[(x + 4) % 5] ^ rotl64(c[(x + 1) % 5], 1);
        }
        for (let i = 0; i < 25; i++) {
            state[i] ^= d[i % 5];
        }

        // Rho & Pi
        for (let x = 0; x < 5; x++) {
            for (let y = 0; y < 5; y++) {
                const newX = y;
                const newY = (2 * x + 3 * y) % 5;
                b[newX + 5 * newY] = rotl64(state[x + 5 * y], KECCAK_ROT[x + 5 * y]);
            }
        }

        // Chi
        for (let y = 0; y < 5; y++) {
            const row = y * 5;
            for (let x = 0; x < 5; x++) {
                state[row + x] = b[row + x] ^ (~b[row + ((x + 1) % 5)] & MASK64 & b[row + ((x + 2) % 5)]);
            }
        }

        // Iota
        state[0] ^= KECCAK_RC[round];
    }
}

function keccak256Hex(inputBytes) {
    const rate = 136; // 1088 bits
    const paddedLen = Math.ceil((inputBytes.length + 1) / rate) * rate;
    const padded = new Uint8Array(paddedLen);
    padded.set(inputBytes);
    padded[inputBytes.length] ^= 0x01;
    padded[paddedLen - 1] ^= 0x80;

    const state = new Array(25).fill(0n);

    for (let offset = 0; offset < padded.length; offset += rate) {
        for (let i = 0; i < rate / 8; i++) {
            let lane = 0n;
            for (let b = 0; b < 8; b++) {
                lane |= BigInt(padded[offset + i * 8 + b]) << BigInt(8 * b);
            }
            state[i] ^= lane;
        }
        keccakF1600(state);
    }

    let out = '';
    for (let i = 0; i < 4; i++) {
        const lane = state[i];
        for (let b = 0; b < 8; b++) {
            const byte = Number((lane >> BigInt(8 * b)) & 0xffn);
            out += byte.toString(16).padStart(2, '0');
        }
    }
    return out;
}

function toChecksumAddress(address) {
    if (!/^0x[a-fA-F0-9]{40}$/.test(address)) {
        throw new Error(`Invalid address format: ${address}`);
    }
    const lower = address.slice(2).toLowerCase();
    const hash = keccak256Hex(Buffer.from(lower, 'utf8'));
    let checksummed = '0x';
    for (let i = 0; i < 40; i++) {
        const nibble = Number.parseInt(hash[i], 16);
        checksummed += nibble >= 8 ? lower[i].toUpperCase() : lower[i];
    }
    return checksummed;
}

// ---------------------------------------------------------------------------
// JSON-RPC Helpers
// ---------------------------------------------------------------------------

function redactUrl(url) {
    return DRPC_API_KEY ? url.split(DRPC_API_KEY).join('[REDACTED]') : url;
}

function isEvmRevertError(errObj) {
    const msg = String(errObj?.message ?? '').toLowerCase();
    const data = typeof errObj?.data === 'string' ? errObj.data : '';
    return msg.includes('revert') || data.startsWith('0x');
}

async function rpcCall(url, method, params) {
    const res = await fetch(url, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'User-Agent': 'frontier-metadata-sync/1.0',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        signal: AbortSignal.timeout(15_000),
    });

    if (!res.ok) {
        throw new Error(`HTTP ${res.status} ${res.statusText}`);
    }

    const payload = await res.json();
    if (payload.error) {
        if (isEvmRevertError(payload.error)) {
            return { reverted: true, reason: payload.error.message ?? 'execution reverted' };
        }
        throw new Error(`RPC error (${payload.error.code}): ${payload.error.message}`);
    }

    return { reverted: false, result: payload.result };
}

async function rpcCallWithFallback(urls, method, params) {
    const errors = [];
    for (const url of urls) {
        try {
            const response = await rpcCall(url, method, params);
            return { ...response, url };
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            errors.push(`${redactUrl(url)}: ${DRPC_API_KEY ? msg.split(DRPC_API_KEY).join('[REDACTED]') : msg}`);
        }
    }
    throw new Error(`All RPC endpoints failed for ${method}: ${errors.join(' | ')}`);
}

function encodeUintArg(n) {
    return BigInt(n).toString(16).padStart(64, '0');
}

function decodeAddressResult(raw) {
    if (typeof raw !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(raw)) {
        return null;
    }
    const addr = `0x${raw.slice(-40)}`;
    if (addr.toLowerCase() === ZERO_ADDRESS) {
        return null;
    }
    return toChecksumAddress(addr);
}

async function discoverChainAddresses(chain) {
    const discovered = [];

    const codeRes = await rpcCallWithFallback(chain.rpcs, 'eth_getCode', [FORWARDING_MULTICALL, 'latest']);
    if (!codeRes.reverted && typeof codeRes.result === 'string' && codeRes.result !== '0x' && codeRes.result.length > 2) {
        discovered.push({
            address: toChecksumAddress(FORWARDING_MULTICALL),
            role: 'ForwardingMultiCall',
        });
    }

    for (const feature of FEATURES) {
        const argHex = encodeUintArg(feature.id);

        const [ownerRes, prevRes, nextRes] = await Promise.all([
            rpcCallWithFallback(chain.rpcs, 'eth_call', [{ to: DEPLOYER, data: `${SELECTORS.ownerOf}${argHex}` }, 'latest']),
            rpcCallWithFallback(chain.rpcs, 'eth_call', [{ to: DEPLOYER, data: `${SELECTORS.prev}${argHex}` }, 'latest']),
            rpcCallWithFallback(chain.rpcs, 'eth_call', [{ to: DEPLOYER, data: `${SELECTORS.next}${argHex}` }, 'latest']),
        ]);

        // Sanity guard: `next(featureId)` should succeed whenever a feature is initialized on-chain.
        if (nextRes.reverted) {
            throw new Error(`Deployer.next(${feature.id}) reverted on ${chain.name} (${chain.id}): ${nextRes.reason}`);
        }
        const nextAddr = decodeAddressResult(nextRes.result);
        if (!nextAddr) {
            throw new Error(`Deployer.next(${feature.id}) returned invalid result on ${chain.name} (${chain.id}): ${nextRes.result}`);
        }

        if (!ownerRes.reverted) {
            const ownerAddr = decodeAddressResult(ownerRes.result);
            if (ownerAddr) {
                discovered.push({ address: ownerAddr, role: `${feature.label} (active)` });
            }
        }

        if (!prevRes.reverted) {
            const prevAddr = decodeAddressResult(prevRes.result);
            if (prevAddr) {
                discovered.push({ address: prevAddr, role: `${feature.label} (prev)` });
            }
        }

        discovered.push({ address: nextAddr, role: `${feature.label} (next)` });
    }

    return discovered;
}

// ---------------------------------------------------------------------------
// JSON Formatting (matching .prettierrc: tabWidth 4, printWidth 120)
// ---------------------------------------------------------------------------

function formatJsonLikePrettier(value, indentLevel = 0) {
    const indent = '    '.repeat(indentLevel);
    const childIndent = '    '.repeat(indentLevel + 1);

    if (Array.isArray(value)) {
        if (value.length === 0) return '[]';
        const isPrimitiveArray = value.every((v) => typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean');
        if (isPrimitiveArray) {
            const inline = `[${value.map((v) => JSON.stringify(v)).join(', ')}]`;
            if (indent.length + inline.length <= 120) {
                return inline;
            }
        }
        const items = value.map((item) => `${childIndent}${formatJsonLikePrettier(item, indentLevel + 1)}`);
        return `[\n${items.join(',\n')}\n${indent}]`;
    }

    if (value && typeof value === 'object') {
        const entries = Object.entries(value);
        if (entries.length === 0) return '{}';
        const lines = entries.map(([key, val]) => {
            const keyPrefix = `${childIndent}${JSON.stringify(key)}: `;
            if (Array.isArray(val) && val.every((v) => typeof v === 'string')) {
                const inline = `[${val.map((v) => JSON.stringify(v)).join(', ')}]`;
                if (keyPrefix.length + inline.length <= 120) {
                    return `${keyPrefix}${inline}`;
                }
            }
            return `${keyPrefix}${formatJsonLikePrettier(val, indentLevel + 1)}`;
        });
        return `{\n${lines.join(',\n')}\n${indent}}`;
    }

    return JSON.stringify(value);
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function parseArgs(argv) {
    const opts = {
        dryRun: false,
        file: DEFAULT_INDEX_PATH,
        summaryFile: null,
    };
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg === '--dry-run') {
            opts.dryRun = true;
        } else if (arg === '--file') {
            opts.file = path.resolve(argv[++i]);
        } else if (arg === '--summary-file') {
            opts.summaryFile = path.resolve(argv[++i]);
        } else {
            throw new Error(`Unknown argument: ${arg}`);
        }
    }
    return opts;
}

async function main() {
    const opts = parseArgs(process.argv.slice(2));
    const raw = fs.readFileSync(opts.file, 'utf8');
    const hadTrailingNewline = raw.endsWith('\n');
    const aggregators = JSON.parse(raw);

    if (!Array.isArray(aggregators)) {
        throw new Error(`${opts.file} is not a JSON array`);
    }

    const zeroEx = aggregators.find((entry) => entry?.id === 'aggregator_0x');
    if (!zeroEx || typeof zeroEx.addresses !== 'object' || zeroEx.addresses === null) {
        throw new Error('Could not find aggregator_0x entry in aggregators/index.json');
    }

    // Track all existing (chainId, address) across every aggregator to guard against duplicates.
    const globalSeen = new Map();
    for (const entry of aggregators) {
        for (const [chainId, addrs] of Object.entries(entry.addresses ?? {})) {
            for (const addr of addrs) {
                globalSeen.set(`${chainId}:${addr.toLowerCase()}`, entry.id);
            }
        }
    }

    const additions = [];
    for (const chain of CHAINS) {
        const chainList = zeroEx.addresses[chain.id] ?? [];
        const existingLower = new Set(chainList.map((a) => a.toLowerCase()));
        const discovered = await discoverChainAddresses(chain);

        for (const item of discovered) {
            const key = `${chain.id}:${item.address.toLowerCase()}`;
            const ownerAgg = globalSeen.get(key);
            if (ownerAgg && ownerAgg !== 'aggregator_0x') {
                throw new Error(`Address collision on chain ${chain.id}: ${item.address} already belongs to ${ownerAgg}`);
            }
            if (!existingLower.has(item.address.toLowerCase())) {
                existingLower.add(item.address.toLowerCase());
                globalSeen.set(key, 'aggregator_0x');
                chainList.push(item.address);
                additions.push({
                    chainId: chain.id,
                    chainName: chain.name,
                    role: item.role,
                    address: item.address,
                });
            }
        }

        if (chainList.length > 0) {
            zeroEx.addresses[chain.id] = chainList;
        }
    }

    if (additions.length === 0) {
        console.log('No new 0x Settler deployments found.');
        return;
    }

    const lines = [
        '## Synced 0x Settler Deployments',
        '',
        `Discovered **${additions.length}** new address(es) from 0x \`Deployer\` (\`${DEPLOYER}\`) and \`ERC2771 Forwarding MultiCall\`:`,
        '',
        '| Chain | Role | Address |',
        '|---|---|---|',
        ...additions.map((a) => `| ${a.chainName} (\`${a.chainId}\`) | ${a.role} | \`${a.address}\` |`),
        '',
    ];
    const summaryMd = lines.join('\n');
    console.log(summaryMd);

    if (opts.summaryFile) {
        fs.writeFileSync(opts.summaryFile, summaryMd, 'utf8');
    }

    if (opts.dryRun) {
        console.log('Dry-run mode: aggregators/index.json was not modified.');
        return;
    }

    const formatted = formatJsonLikePrettier(aggregators) + (hadTrailingNewline ? '\n' : '');
    fs.writeFileSync(opts.file, formatted, 'utf8');
    console.log(`Updated ${opts.file} with ${additions.length} new address(es).`);
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
