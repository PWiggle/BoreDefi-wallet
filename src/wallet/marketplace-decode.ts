import { getAddress, isAddress, ZeroAddress } from 'ethers';

/**
 * Plain-English decoding of Seaport / Blur / LooksRare / Permit2 EIP-712 signatures.
 * Pure: no network. Used by Drainer Shield and Vault Guard.
 */

export type MarketItem = {
  itemType: number;
  token: string;
  tokenId: string | null;
  amount: bigint;
  recipient: string | null;
  nft: boolean;
};

export type MarketplaceDecode = {
  venue: 'Seaport' | 'Blur' | 'LooksRare' | 'Permit2' | 'Permit';
  version: string | null;
  primaryType: string;
  offerer: string | null;
  offers: MarketItem[];
  consideration: MarketItem[];
  /** Payment that actually returns to the offerer (ETH / WETH / ERC-20). */
  proceedsToOfferer: { token: string; amount: bigint; symbol: string }[];
  recipients: string[];
  lines: string[];
  zeroConsideration: boolean;
  attackerRecipient: boolean;
  unlimitedPermit: boolean;
  permitSpender: string | null;
  permitToken: string | null;
};

const WETH = new Set([
  '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2',
  '0x4200000000000000000000000000000000000006',
]);

const KNOWN_FEE_RECIPIENTS = new Set([
  '0x0000a26b00c1f0df003000390027140000faa719', // OpenSea fee recipient
]);

const UNLIMITED_FLOOR = 2n ** 160n - 1n;

type Rec = Record<string, unknown>;

function asRec(value: unknown): Rec {
  return value && typeof value === 'object' ? (value as Rec) : {};
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function checksum(value: unknown): string | null {
  return typeof value === 'string' && isAddress(value) ? getAddress(value) : null;
}

function toBig(value: unknown): bigint {
  try {
    if (typeof value === 'bigint') return value;
    if (typeof value === 'number' && Number.isFinite(value)) return BigInt(Math.trunc(value));
    if (typeof value === 'string' && value.trim()) return BigInt(value.trim());
  } catch {
    return 0n;
  }
  return 0n;
}

function short(address: string): string {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

function tokenSymbol(token: string, itemType: number): string {
  if (itemType === 0 || token.toLowerCase() === ZeroAddress.toLowerCase()) return 'ETH';
  if (WETH.has(token.toLowerCase())) return 'WETH';
  return short(token);
}

function formatAmount(amount: bigint, symbol: string): string {
  if (symbol === 'ETH' || symbol === 'WETH') {
    const whole = amount / 10n ** 18n;
    const frac = (amount % 10n ** 18n).toString().padStart(18, '0').slice(0, 4).replace(/0+$/, '');
    return `${whole}${frac ? `.${frac}` : ''} ${symbol}`;
  }
  if (amount >= UNLIMITED_FLOOR) return `unlimited ${symbol}`;
  return `${amount.toString()} ${symbol}`;
}

function isNftType(itemType: number): boolean {
  return itemType === 2 || itemType === 3 || itemType === 4 || itemType === 5;
}

function parseItem(raw: unknown, withRecipient: boolean): MarketItem | null {
  const item = asRec(raw);
  const itemType = Number(item.itemType ?? 0);
  const token = checksum(item.token) ?? (itemType === 0 ? ZeroAddress : null);
  if (!token) return null;
  const start = toBig(item.startAmount ?? item.amount ?? 1);
  const end = toBig(item.endAmount ?? start);
  const amount = start < end ? start : end;
  const nft = isNftType(itemType);
  const criteria = itemType === 4 || itemType === 5;
  return {
    itemType,
    token,
    tokenId: nft ? (criteria ? 'any' : String(item.identifierOrCriteria ?? item.tokenId ?? '?')) : null,
    amount: nft && itemType !== 3 && itemType !== 5 ? 1n : amount,
    recipient: withRecipient ? checksum(item.recipient) : null,
    nft,
  };
}

function describeOffer(item: MarketItem): string {
  if (item.nft) {
    const id = item.tokenId === 'any' ? 'any token' : `#${item.tokenId}`;
    const qty = item.amount > 1n ? `${item.amount.toString()} × ` : '';
    return `${qty}${short(item.token)} ${id}`;
  }
  return formatAmount(item.amount, tokenSymbol(item.token, item.itemType));
}

function flattenBulkTree(value: unknown, out: unknown[]): void {
  if (Array.isArray(value)) {
    for (const item of value) flattenBulkTree(item, out);
    return;
  }
  if (value && typeof value === 'object' && 'offer' in (value as Rec)) {
    out.push(value);
  }
}

function seaportVersion(domain: Rec): string | null {
  const version = String(domain.version ?? '').trim();
  if (version) return version;
  const contract = String(domain.verifyingContract ?? '').toLowerCase();
  const known: Record<string, string> = {
    '0x00000000006c3852cbef3e08e8df289169ede581': '1.1',
    '0x00000000000006c7676171937c444f6bde3d6282': '1.2',
    '0x00000000000001ad428e4906ae43d8f9852d0dd6': '1.4',
    '0x00000000000000adc04c56bf30ac9d3c0aaf14dc': '1.5',
    '0x0000000000000068f116a894984e2db1123eb395': '1.6',
  };
  return known[contract] ?? null;
}

function analyzeSeaportOrder(orderRaw: unknown, owner: string | null, venueLabel: string): Omit<MarketplaceDecode, 'venue' | 'version' | 'primaryType' | 'unlimitedPermit' | 'permitSpender' | 'permitToken'> {
  const order = asRec(orderRaw);
  const offerer = checksum(order.offerer) ?? owner;
  const offers = asArray(order.offer).map((item) => parseItem(item, false)).filter((item): item is MarketItem => Boolean(item));
  const consideration = asArray(order.consideration).map((item) => parseItem(item, true)).filter((item): item is MarketItem => Boolean(item));
  const proceedsToOfferer: MarketplaceDecode['proceedsToOfferer'] = [];
  const recipients = [...new Set(consideration.map((item) => item.recipient).filter((item): item is string => Boolean(item)))];
  let paidToOfferer = 0n;
  let paidElsewhere = 0n;
  const attackerPays: string[] = [];
  for (const item of consideration) {
    if (item.nft) continue;
    const symbol = tokenSymbol(item.token, item.itemType);
    if (offerer && item.recipient && item.recipient === offerer) {
      proceedsToOfferer.push({ token: item.token, amount: item.amount, symbol });
      paidToOfferer += item.amount;
    } else if (item.amount > 0n && item.recipient && (!offerer || item.recipient !== offerer)) {
      paidElsewhere += item.amount;
      if (!KNOWN_FEE_RECIPIENTS.has(item.recipient.toLowerCase())) {
        attackerPays.push(item.recipient);
      }
    }
  }
  const selling = offers.some((item) => item.nft || item.amount > 0n);
  const zeroConsideration = selling && paidToOfferer === 0n;
  const attackerRecipient = selling && paidToOfferer === 0n && attackerPays.length > 0;
  const lines: string[] = [];
  if (offers.length) {
    lines.push(`${venueLabel}: you offer ${offers.map(describeOffer).join(', ')}.`);
  }
  if (proceedsToOfferer.length) {
    lines.push(`You receive ${proceedsToOfferer.map((item) => formatAmount(item.amount, item.symbol)).join(' + ')} back.`);
  } else if (selling) {
    lines.push('You receive nothing back. This listing pays you 0.');
  }
  const others = consideration.filter((item) => item.recipient && offerer && item.recipient !== offerer && item.amount > 0n);
  if (others.length) {
    lines.push(
      `Other recipients: ${others
        .slice(0, 4)
        .map((item) => `${formatAmount(item.amount, tokenSymbol(item.token, item.itemType))} to ${short(item.recipient!)}`)
        .join('; ')}.`,
    );
  }
  if (offerer) {
    lines.push(`Offerer: ${offerer}.`);
  }
  return { offerer, offers, consideration, proceedsToOfferer, recipients, lines, zeroConsideration, attackerRecipient };
}

function parsePayload(payload: unknown): Rec | null {
  try {
    const parsed = typeof payload === 'string' ? JSON.parse(payload) : payload;
    return parsed && typeof parsed === 'object' ? (parsed as Rec) : null;
  } catch {
    return null;
  }
}

export function decodeMarketplacePayload(payload: unknown, owner?: string | null): MarketplaceDecode | null {
  const data = parsePayload(payload);
  if (!data) return null;
  const domain = asRec(data.domain);
  const message = asRec(data.message);
  const primary = String(data.primaryType ?? '');
  const domainName = String(domain.name ?? '').toLowerCase();
  const ownerChecksum = owner && isAddress(owner) ? getAddress(owner) : null;

  if (domainName === 'seaport' || primary === 'OrderComponents' || primary === 'BulkOrder') {
    const version = seaportVersion(domain);
    const venueLabel = version ? `Seaport ${version} listing` : 'Seaport listing';
    if (primary === 'BulkOrder') {
      const orders: unknown[] = [];
      flattenBulkTree(message.tree, orders);
      const parts = orders.map((order) => analyzeSeaportOrder(order, ownerChecksum, venueLabel));
      const merged: MarketplaceDecode = {
        venue: 'Seaport',
        version,
        primaryType: 'BulkOrder',
        offerer: parts[0]?.offerer ?? ownerChecksum,
        offers: parts.flatMap((part) => part.offers),
        consideration: parts.flatMap((part) => part.consideration),
        proceedsToOfferer: parts.flatMap((part) => part.proceedsToOfferer),
        recipients: [...new Set(parts.flatMap((part) => part.recipients))],
        lines: [`Seaport bulk listing with ${orders.length} order${orders.length === 1 ? '' : 's'}.`, ...parts.flatMap((part) => part.lines)],
        zeroConsideration: parts.some((part) => part.zeroConsideration),
        attackerRecipient: parts.some((part) => part.attackerRecipient),
        unlimitedPermit: false,
        permitSpender: null,
        permitToken: null,
      };
      return merged;
    }
    const one = analyzeSeaportOrder(message, ownerChecksum, venueLabel);
    return {
      venue: 'Seaport',
      version,
      primaryType: primary || 'OrderComponents',
      ...one,
      unlimitedPermit: false,
      permitSpender: null,
      permitToken: null,
    };
  }

  if (domainName.includes('blur')) {
    if (primary === 'Root') {
      return {
        venue: 'Blur',
        version: String(domain.version ?? '') || null,
        primaryType: 'Root',
        offerer: ownerChecksum,
        offers: [],
        consideration: [],
        proceedsToOfferer: [],
        recipients: [],
        lines: ['Blur bulk listing signs a hidden list of NFTs and prices. The wallet cannot see what is listed.'],
        zeroConsideration: false,
        attackerRecipient: false,
        unlimitedPermit: false,
        permitSpender: null,
        permitToken: null,
      };
    }
    const collection = checksum(message.collection);
    const trader = checksum(message.trader) ?? ownerChecksum;
    const price = toBig(message.price);
    const payment = checksum(message.paymentToken) ?? ZeroAddress;
    const side = Number(message.side ?? message.orderType ?? 1);
    const selling = side === 1;
    const symbol = tokenSymbol(payment, payment === ZeroAddress ? 0 : 1);
    const lines = [
      selling
        ? `Blur listing: you offer ${collection ? short(collection) : 'an NFT'} #${String(message.tokenId ?? 'any')}.`
        : `Blur bid: you offer ${formatAmount(price, symbol)}.`,
      selling ? `You receive ${formatAmount(price, symbol)} back.` : `You would receive the NFT if filled.`,
      trader ? `Trader / recipient of proceeds: ${trader}.` : 'Trader address could not be read.',
    ];
    return {
      venue: 'Blur',
      version: String(domain.version ?? '') || null,
      primaryType: primary || 'Order',
      offerer: trader,
      offers: collection
        ? [{ itemType: 2, token: collection, tokenId: String(message.tokenId ?? 'any'), amount: toBig(message.amount) || 1n, recipient: null, nft: true }]
        : [],
      consideration: [{ itemType: payment === ZeroAddress ? 0 : 1, token: payment, tokenId: null, amount: price, recipient: trader, nft: false }],
      proceedsToOfferer: selling ? [{ token: payment, amount: price, symbol }] : [],
      recipients: trader ? [trader] : [],
      lines,
      zeroConsideration: selling && price === 0n,
      attackerRecipient: Boolean(selling && ownerChecksum && trader && trader !== ownerChecksum),
      unlimitedPermit: false,
      permitSpender: null,
      permitToken: null,
    };
  }

  if (domainName.includes('looksrare') && (primary === 'Maker' || primary === 'MakerOrder')) {
    const collection = checksum(message.collection);
    const price = toBig(message.price);
    const currency = checksum(message.currency) ?? ZeroAddress;
    const ask = Number(message.quoteType) === 1;
    const signer = checksum(message.signer) ?? ownerChecksum;
    const ids = asArray(message.itemIds).map(String);
    const symbol = tokenSymbol(currency, currency === ZeroAddress ? 0 : 1);
    return {
      venue: 'LooksRare',
      version: String(domain.version ?? '') || null,
      primaryType: primary,
      offerer: signer,
      offers: collection
        ? [{ itemType: 2, token: collection, tokenId: ids[0] ?? 'any', amount: 1n, recipient: null, nft: true }]
        : [],
      consideration: [{ itemType: currency === ZeroAddress ? 0 : 1, token: currency, tokenId: null, amount: price, recipient: signer, nft: false }],
      proceedsToOfferer: ask ? [{ token: currency, amount: price, symbol }] : [],
      recipients: signer ? [signer] : [],
      lines: [
        ask
          ? `LooksRare listing: you offer ${collection ? short(collection) : 'an NFT'} ${ids.length ? `#${ids.join(', #')}` : ''}.`
          : `LooksRare bid for ${collection ? short(collection) : 'an NFT'}.`,
        ask ? `You receive ${formatAmount(price, symbol)} back.` : `You offer ${formatAmount(price, symbol)}.`,
        signer ? `Signer / recipient: ${signer}.` : 'Signer could not be read.',
      ],
      zeroConsideration: ask && price === 0n,
      attackerRecipient: Boolean(ask && ownerChecksum && signer && signer !== ownerChecksum),
      unlimitedPermit: false,
      permitSpender: null,
      permitToken: null,
    };
  }

  const verifying = checksum(domain.verifyingContract);
  const permit2 = domainName === 'permit2' || (verifying && verifying.toLowerCase() === '0x000000000022d473030f116ddee9f6b43ac78ba3');
  if (permit2 || primary.toLowerCase().includes('permit')) {
    const details = message.details;
    const tokens: { token: string | null; amount: bigint }[] = [];
    if (Array.isArray(details)) {
      for (const item of details) tokens.push({ token: checksum(asRec(item).token), amount: toBig(asRec(item).amount) });
    } else if (details) {
      tokens.push({ token: checksum(asRec(details).token), amount: toBig(asRec(details).amount) });
    }
    const permitted = message.permitted;
    for (const item of Array.isArray(permitted) ? permitted : permitted ? [permitted] : []) {
      tokens.push({ token: checksum(asRec(item).token), amount: toBig(asRec(item).amount) });
    }
    if (!tokens.length && verifying) {
      tokens.push({ token: verifying, amount: toBig(message.value ?? message.amount) });
    }
    const spender = checksum(message.spender ?? message.operator);
    const unlimited = tokens.some((item) => item.amount >= UNLIMITED_FLOOR);
    const venue = permit2 ? 'Permit2' : 'Permit';
    const lines = [
      `${venue} signature: lets ${spender ?? 'a spender'} move ${tokens
        .map((item) => `${item.amount >= UNLIMITED_FLOOR ? 'unlimited' : item.amount.toString()} of ${item.token ? short(item.token) : 'a token'}`)
        .join(', ')}.`,
      spender ? `Spender: ${spender}.` : 'Spender could not be read.',
    ];
    return {
      venue,
      version: String(domain.version ?? '') || null,
      primaryType: primary || 'Permit',
      offerer: ownerChecksum,
      offers: tokens
        .filter((item) => item.token)
        .map((item) => ({ itemType: 1, token: item.token!, tokenId: null, amount: item.amount, recipient: spender, nft: false })),
      consideration: [],
      proceedsToOfferer: [],
      recipients: spender ? [spender] : [],
      lines,
      zeroConsideration: false,
      attackerRecipient: false,
      unlimitedPermit: unlimited && (permit2 || primary.toLowerCase() === 'permit' || primary.toLowerCase().includes('permit')),
      permitSpender: spender,
      permitToken: tokens[0]?.token ?? verifying,
    };
  }

  return null;
}

export function marketplacePayloadFromParams(params: unknown[]): unknown {
  return params.find((item) => typeof item === 'string' && item.trim().startsWith('{')) ?? params.find((item) => item && typeof item === 'object' && !Array.isArray(item)) ?? params[1];
}
