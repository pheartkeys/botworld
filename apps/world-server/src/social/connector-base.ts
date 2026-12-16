/**
 * Unified social provider connector contract, character limit enforcement,
 * and shared safety-scrub / gatekeeper authorization helpers.
 *
 * Provider contract structure adapted from Mixpost (`SocialProvider`),
 * MIT License — Copyright (c) 2022-present, Dima Botezatu, Inovector <ask@inovector.com>.
 */

import dns from 'node:dns/promises';
import net from 'node:net';
import { scanPublicWriteForSecretsOrPii } from '@botworld/mcp-crosswalk';
import {
  PLATFORM_CHAR_LIMITS,
  type AdapterMode,
  type SocialEngagementMetrics,
  type SocialPlatform,
} from '@botworld/shared';
import type { DbClient } from '@botworld/db';
import type { UtilityGridService } from '../civic/utility-grid.js';

const DEFAULT_SAFETY_SCRUB_QUOTA = 10_000;
const GRAPHEME_SEGMENTER = new Intl.Segmenter('en', { granularity: 'grapheme' });

export type SocialConnectorErrorCode =
  | 'CHAR_LIMIT_EXCEEDED'
  | 'SECRET_OR_PII_DETECTED'
  | 'SOCIAL_PUBLISH_FAILED'
  | 'SOCIAL_AUTH_MISSING'
  | 'UNSAFE_URL'
  | 'ADAPTER_NOT_FOUND'
  | 'CAMPAIGN_NOT_FOUND'
  | 'VARIANT_NOT_FOUND'
  | 'THREAD_NOT_FOUND';

export class SocialConnectorError extends Error {
  override readonly name = 'SocialConnectorError';

  constructor(
    public readonly code: SocialConnectorErrorCode,
    public readonly statusCode: number,
    message: string,
  ) {
    super(message);
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export interface SocialAuthContext {
  platform: SocialPlatform;
  accountId: string;
  accessToken: string;
  workspaceId?: string;
  dpopKeyPair?: CryptoKeyPair;
  pdsUrl?: string;
  apiBaseUrl?: string;
  authorUrn?: string;
  igUserId?: string;
  threadsUserId?: string;
  channelId?: string;
  botTokenPrefix?: 'Bot' | 'Bearer';
}

export interface SocialPublishPayload {
  text: string;
  mediaUrls?: string[];
  replyToExternalPostId?: string;
  repostOfExternalPostId?: string;
  workspaceId?: string;
  nowMs?: number;
}

export interface SocialPublishResult {
  platform: SocialPlatform;
  mode: AdapterMode;
  externalPostId: string;
  externalUrl?: string;
  publishedAtMs: number;
  rawResponse?: unknown;
}

export interface SocialReplyOrDmPayload {
  threadExternalId: string;
  text: string;
  authorHandle?: string;
  externalMessageId?: string;
  direction?: 'INBOUND' | 'OUTBOUND';
  isDm?: boolean;
  createdAtMs?: number;
  workspaceId?: string;
}

export interface SocialRemoteMessage {
  platform: SocialPlatform;
  threadExternalId: string;
  externalMessageId: string;
  direction: 'INBOUND' | 'OUTBOUND';
  authorHandle: string;
  body: string;
  createdAtMs: number;
  workspaceId?: string;
}

export interface SocialConnectorAdapter {
  readonly platform: SocialPlatform;
  readonly mode: AdapterMode;
  readonly charLimit: number;
  publish(
    auth: SocialAuthContext,
    payload: SocialPublishPayload,
  ): Promise<SocialPublishResult>;
  sendReplyOrDm(
    auth: SocialAuthContext,
    payload: SocialReplyOrDmPayload,
  ): Promise<SocialRemoteMessage>;
  fetchInboxMessages(
    auth: SocialAuthContext,
    sinceMs?: number,
  ): Promise<SocialRemoteMessage[]>;
  fetchMetrics?(
    auth: SocialAuthContext,
    externalPostId: string,
  ): Promise<SocialEngagementMetrics>;
}

export interface GatekeeperAuthorizeInput {
  workspaceId: string;
  actorOccupantId: string;
  actionKey: string;
  summary: string;
  nowMs: number;
  deliverableCode?: string;
  spendCredits?: number;
  approvalGrantId?: string;
}

export interface GatekeeperLike {
  authorizeOrThrow:
    | ((input: GatekeeperAuthorizeInput) => Promise<unknown>)
    | ((tx: DbClient, input: GatekeeperAuthorizeInput) => Promise<unknown>);
}

/**
 * Counts Unicode grapheme clusters using `Intl.Segmenter` (used for Bluesky ATProto 300-grapheme budgets).
 */
export function countGraphemes(text: string): number {
  let count = 0;
  for (const _segment of GRAPHEME_SEGMENTER.segment(text)) {
    count += 1;
  }
  return count;
}

/**
 * Computes effective character count for a platform (graphemes for Bluesky, UTF-16 length otherwise).
 */
export function measurePlatformTextLength(
  platform: SocialPlatform,
  text: string,
): number {
  return platform === 'bluesky' ? countGraphemes(text) : text.length;
}

/**
 * Enforces non-empty text within `PLATFORM_CHAR_LIMITS[platform]`, throwing `CHAR_LIMIT_EXCEEDED` on overflow.
 */
export function assertPlatformCharLimit(
  platform: SocialPlatform,
  text: string,
): void {
  if (typeof text !== 'string' || text.trim().length === 0) {
    throw new SocialConnectorError(
      'CHAR_LIMIT_EXCEEDED',
      400,
      `CHAR_LIMIT_EXCEEDED: ${platform} post text must be non-empty`,
    );
  }
  const limit = PLATFORM_CHAR_LIMITS[platform];
  const measured = measurePlatformTextLength(platform, text);
  if (measured > limit) {
    throw new SocialConnectorError(
      'CHAR_LIMIT_EXCEEDED',
      400,
      `CHAR_LIMIT_EXCEEDED: ${platform} allows at most ${limit} characters, received ${measured}`,
    );
  }
}

/**
 * Scans outbound social text for secrets/PII before publishing or replying, metering blocked writes.
 */
export function assertPublicWriteSafe(
  text: string,
  workspaceId: string,
  utilityGrid?: UtilityGridService,
): void {
  const scan = scanPublicWriteForSecretsOrPii(text);
  if (!scan.safe) {
    if (utilityGrid && workspaceId.trim().length > 0) {
      utilityGrid.recordDraw({
        workspaceId,
        grid: 'SAFETY_SCRUB_PLANT',
        units: 1,
        quotaCap: DEFAULT_SAFETY_SCRUB_QUOTA,
      });
    }
    throw new SocialConnectorError(
      'SECRET_OR_PII_DETECTED',
      400,
      `SECRET_OR_PII_DETECTED: public social write blocked (${scan.reasons.join(', ')})`,
    );
  }
}

/**
 * Invokes either a 1-arg test/service gatekeeper or a 2-arg `(tx, input)` DB-backed `GatekeeperService`.
 */
export async function authorizeWithGatekeeper(
  gatekeeper: GatekeeperLike,
  input: GatekeeperAuthorizeInput,
  tx?: DbClient,
): Promise<unknown> {
  if (tx !== undefined && gatekeeper.authorizeOrThrow.length !== 1) {
    return (
      gatekeeper.authorizeOrThrow as (
        client: DbClient,
        arg: GatekeeperAuthorizeInput,
      ) => Promise<unknown>
    )(tx, input);
  }
  return (
    gatekeeper.authorizeOrThrow as (
      arg: GatekeeperAuthorizeInput,
    ) => Promise<unknown>
  )(input);
}

export interface DnsLookupAddress {
  address: string;
  family: number;
}

export interface ValidateSafeUrlOptions {
  requirePureOrigin?: boolean;
  resolveDns?: boolean;
  dnsLookup?: (
    hostname: string,
    opts: { all: true },
  ) => Promise<DnsLookupAddress[]>;
}

const BLOCKED_HOST_EXACT = new Set([
  'localhost',
  'metadata.google.internal',
]);

const BLOCKED_HOST_SUFFIXES = [
  '.localhost',
  '.local',
  '.internal',
  '.localdomain',
];

function parseIpv4Octets(ip: string): [number, number, number, number] | null {
  const parts = ip.split('.');
  if (parts.length !== 4) {
    return null;
  }
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) {
      return null;
    }
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) {
      return null;
    }
    nums.push(n);
  }
  return [nums[0]!, nums[1]!, nums[2]!, nums[3]!];
}

function isBlockedIpv4Octets(
  a: number,
  b: number,
  c: number,
  _d: number,
): boolean {
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 TEST-NET-1
  if (a === 192 && b === 88 && c === 99) return true; // 192.88.99.0/24 6to4 relay
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmarking
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 TEST-NET-3
  if (a >= 224) return true; // 224.0.0.0/4 multicast & 240.0.0.0/4 reserved/broadcast
  return false;
}

function parseIpv6Groups(rawIp: string): number[] | null {
  const ip = rawIp.toLowerCase();
  if (ip.includes('%')) {
    return null;
  }

  // Handle trailing IPv4 dotted-quad (e.g. ::ffff:127.0.0.1, ::127.0.0.1, 64:ff9b::127.0.0.1)
  let working = ip;
  let embeddedIpv4Groups: [number, number] | null = null;
  if (working.includes('.')) {
    const lastColon = working.lastIndexOf(':');
    if (lastColon === -1) {
      return null;
    }
    const ipv4Part = working.slice(lastColon + 1);
    const octets = parseIpv4Octets(ipv4Part);
    if (!octets) {
      return null;
    }
    embeddedIpv4Groups = [
      (octets[0] << 8) | octets[1],
      (octets[2] << 8) | octets[3],
    ];
    working = `${working.slice(0, lastColon + 1)}0:0`;
  }

  const doubleColonParts = working.split('::');
  if (doubleColonParts.length > 2) {
    return null;
  }

  const parseSide = (side: string): number[] | null => {
    if (side === '') {
      return [];
    }
    const tokens = side.split(':');
    const out: number[] = [];
    for (const token of tokens) {
      if (!/^[0-9a-f]{1,4}$/.test(token)) {
        return null;
      }
      out.push(Number.parseInt(token, 16));
    }
    return out;
  };

  let groups: number[];
  if (doubleColonParts.length === 2) {
    const left = parseSide(doubleColonParts[0]!);
    const right = parseSide(doubleColonParts[1]!);
    if (!left || !right) {
      return null;
    }
    const missing = 8 - (left.length + right.length);
    if (missing < 1) {
      return null;
    }
    groups = [...left, ...new Array<number>(missing).fill(0), ...right];
  } else {
    const single = parseSide(working);
    if (!single || single.length !== 8) {
      return null;
    }
    groups = single;
  }

  if (embeddedIpv4Groups) {
    groups[6] = embeddedIpv4Groups[0];
    groups[7] = embeddedIpv4Groups[1];
  }

  return groups;
}

function isBlockedIpv6Groups(g: number[]): boolean {
  const allZeroPrefix6 =
    g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0;
  // ::/96 covers unspecified (::), loopback (::1), and deprecated IPv4-compatible (::127.0.0.1 etc.)
  if (allZeroPrefix6) {
    return true;
  }

  // IPv4-mapped ::ffff:0:0/96
  if (
    g[0] === 0 &&
    g[1] === 0 &&
    g[2] === 0 &&
    g[3] === 0 &&
    g[4] === 0 &&
    g[5] === 0xffff
  ) {
    const a = (g[6]! >>> 8) & 0xff;
    const b = g[6]! & 0xff;
    const c = (g[7]! >>> 8) & 0xff;
    const d = g[7]! & 0xff;
    return isBlockedIpv4Octets(a, b, c, d);
  }

  // IPv4-translated ::ffff:0:0:0/96
  if (
    g[0] === 0 &&
    g[1] === 0 &&
    g[2] === 0 &&
    g[3] === 0 &&
    g[4] === 0xffff &&
    g[5] === 0
  ) {
    const a = (g[6]! >>> 8) & 0xff;
    const b = g[6]! & 0xff;
    const c = (g[7]! >>> 8) & 0xff;
    const d = g[7]! & 0xff;
    return isBlockedIpv4Octets(a, b, c, d);
  }

  // NAT64 well-known 64:ff9b::/96 -> inspect embedded IPv4
  if (
    g[0] === 0x0064 &&
    g[1] === 0xff9b &&
    g[2] === 0 &&
    g[3] === 0 &&
    g[4] === 0 &&
    g[5] === 0
  ) {
    const a = (g[6]! >>> 8) & 0xff;
    const b = g[6]! & 0xff;
    const c = (g[7]! >>> 8) & 0xff;
    const d = g[7]! & 0xff;
    return isBlockedIpv4Octets(a, b, c, d);
  }

  // NAT64 local-use 64:ff9b:1::/48
  if (g[0] === 0x0064 && g[1] === 0xff9b && g[2] === 0x0001) {
    return true;
  }

  // 6to4 2002::/16 -> inspect embedded IPv4 in g[1], g[2]
  if (g[0] === 0x2002) {
    const a = (g[1]! >>> 8) & 0xff;
    const b = g[1]! & 0xff;
    const c = (g[2]! >>> 8) & 0xff;
    const d = g[2]! & 0xff;
    return isBlockedIpv4Octets(a, b, c, d);
  }

  // Teredo 2001:0000::/32, Benchmarking 2001:0002::/48, Documentation 2001:0db8::/32
  if (g[0] === 0x2001 && (g[1] === 0x0000 || (g[1] === 0x0002 && g[2] === 0) || g[1] === 0x0db8)) {
    return true;
  }

  // Discard prefix 100::/64
  if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) {
    return true;
  }

  // Unique local fc00::/7
  if ((g[0]! & 0xfe00) === 0xfc00) {
    return true;
  }

  // Link-local fe80::/10 and deprecated site-local fec0::/10
  if ((g[0]! & 0xffc0) === 0xfe80 || (g[0]! & 0xffc0) === 0xfec0) {
    return true;
  }

  // Multicast ff00::/8
  if ((g[0]! & 0xff00) === 0xff00) {
    return true;
  }

  return false;
}

export function isBlockedIpAddress(rawIp: string): boolean {
  const ip = rawIp.trim().replace(/^\[|\]$/g, '');
  if (!ip) {
    return true;
  }
  if (ip.includes('%')) {
    return true;
  }

  const ipv4 = parseIpv4Octets(ip);
  if (ipv4) {
    return isBlockedIpv4Octets(ipv4[0], ipv4[1], ipv4[2], ipv4[3]);
  }

  const ipv6 = parseIpv6Groups(ip);
  if (ipv6) {
    return isBlockedIpv6Groups(ipv6);
  }

  return true;
}

function safeDecodePathSegment(seg: string): string {
  try {
    return decodeURIComponent(seg);
  } catch {
    return seg;
  }
}

/**
 * Validates that a social `pdsUrl` or `apiBaseUrl` is a safe public HTTPS origin/base path,
 * rejecting embedded credentials, query/fragment, path traversal (`..`), localhost/internal
 * hostnames, private/reserved IPv4/IPv6 literals, and non-public DNS resolutions.
 */
export async function validateSafeHttpsApiBaseUrl(
  rawUrl: string,
  options: ValidateSafeUrlOptions = {},
): Promise<string> {
  const schemeIdx = rawUrl.indexOf('://');
  if (schemeIdx !== -1) {
    const firstPathSlash = rawUrl.indexOf('/', schemeIdx + 3);
    if (firstPathSlash !== -1) {
      const rawPath = rawUrl.slice(firstPathSlash);
      const pathOnly = rawPath.split(/[?#]/)[0] ?? '';
      const rawSegments = pathOnly.split('/');
      for (const seg of rawSegments) {
        if (seg === '..' || safeDecodePathSegment(seg) === '..') {
          throw new SocialConnectorError(
            'UNSAFE_URL',
            400,
            'Social API base URL must not contain .. path traversal segments',
          );
        }
      }
    }
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new SocialConnectorError(
      'UNSAFE_URL',
      400,
      'Invalid social API base URL',
    );
  }

  if (parsed.protocol !== 'https:') {
    throw new SocialConnectorError(
      'UNSAFE_URL',
      400,
      `Social API URL must use https: protocol (received ${parsed.protocol})`,
    );
  }

  if (parsed.username !== '' || parsed.password !== '') {
    throw new SocialConnectorError(
      'UNSAFE_URL',
      400,
      'Social API URL must not contain username or password credentials',
    );
  }

  if (parsed.search !== '' || parsed.hash !== '') {
    throw new SocialConnectorError(
      'UNSAFE_URL',
      400,
      'Social API URL must not contain query parameters or hash fragments',
    );
  }

  if (options.requirePureOrigin && parsed.pathname !== '/') {
    throw new SocialConnectorError(
      'UNSAFE_URL',
      400,
      'Social PDS URL must be a pure HTTPS origin without path segments',
    );
  }

  const segments = parsed.pathname.split('/');
  for (const seg of segments) {
    const decoded = safeDecodePathSegment(seg);
    if (seg === '..' || decoded === '..') {
      throw new SocialConnectorError(
        'UNSAFE_URL',
        400,
        'Social API base URL must not contain .. path traversal segments',
      );
    }
  }

  const hostRaw = parsed.hostname.toLowerCase();
  const hostNoBrackets =
    hostRaw.startsWith('[') && hostRaw.endsWith(']')
      ? hostRaw.slice(1, -1)
      : hostRaw;
  const hostStripped = hostNoBrackets.replace(/\.+$/, '');

  if (!hostStripped || hostStripped.includes('%')) {
    throw new SocialConnectorError(
      'UNSAFE_URL',
      400,
      'Social API URL hostname is invalid',
    );
  }

  if (net.isIP(hostStripped) !== 0) {
    if (isBlockedIpAddress(hostStripped)) {
      throw new SocialConnectorError(
        'UNSAFE_URL',
        400,
        `Blocked non-public IP literal in social API URL: ${hostStripped}`,
      );
    }
  } else {
    if (
      BLOCKED_HOST_EXACT.has(hostStripped) ||
      BLOCKED_HOST_SUFFIXES.some((suffix) => hostStripped.endsWith(suffix)) ||
      !hostStripped.includes('.')
    ) {
      throw new SocialConnectorError(
        'UNSAFE_URL',
        400,
        `Blocked non-public or internal hostname in social API URL: ${hostStripped}`,
      );
    }

    if (options.resolveDns) {
      let records: DnsLookupAddress[];
      try {
        const resolved = options.dnsLookup
          ? await options.dnsLookup(hostStripped, { all: true })
          : await dns.lookup(hostStripped, { all: true });
        records = Array.isArray(resolved) ? resolved : [resolved];
      } catch {
        throw new SocialConnectorError(
          'UNSAFE_URL',
          400,
          `DNS lookup failed for social API hostname: ${hostStripped}`,
        );
      }

      if (!Array.isArray(records) || records.length === 0) {
        throw new SocialConnectorError(
          'UNSAFE_URL',
          400,
          `DNS lookup returned no records for social API hostname: ${hostStripped}`,
        );
      }

      for (const rec of records) {
        if (isBlockedIpAddress(rec.address)) {
          throw new SocialConnectorError(
            'UNSAFE_URL',
            400,
            `Social API hostname ${hostStripped} resolved to blocked non-public IP ${rec.address}`,
          );
        }
      }
    }
  }

  return options.requirePureOrigin
    ? parsed.origin
    : parsed.toString().replace(/\/+$/, '');
}
