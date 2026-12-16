import dns from 'node:dns/promises';
import { domainToASCII } from 'node:url';
import {
  tryCanonicalizeDomain,
  tryCanonicalizeEmailAndDomain,
} from './dnc-normalizer.js';

export type LeadDiscoveryProvider = 'apollo' | 'hunter' | 'exa' | 'sandbox';

export interface LeadRecord {
  workspaceId: string;
  email: string;
  domain: string;
  name?: string;
  title?: string;
  company?: string;
  source: 'domain_crawl' | LeadDiscoveryProvider;
  confidence: number;
  sourceUrl?: string;
}

export interface DiscoverLeadsInput {
  workspaceId: string;
  targetDomains: string[];
  byokProviders: LeadDiscoveryProvider[];
  apiKeys?: Record<string, string>;
}

export interface ResolvedDnsRecord {
  address: string;
  family?: number;
}

export interface LeadDiscoveryServiceDeps {
  fetchHtml?: (url: string) => Promise<string>;
  fetchImpl?: typeof fetch;
  resolveDns?: (hostname: string) => Promise<ResolvedDnsRecord[]>;
  sandboxMode?: boolean;
}

export class UnsafeTargetUrlError extends Error {
  readonly statusCode = 400;
  readonly code = 'UNSAFE_TARGET_URL';

  constructor(message: string) {
    super(message);
    this.name = 'UnsafeTargetUrlError';
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

const RESERVED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata',
  'metadata.google.internal',
  'instance-data',
]);

const RESERVED_DOMAIN_SUFFIXES = [
  '.localhost',
  '.local',
  '.internal',
  '.localdomain',
  '.home.arpa',
  '.in-addr.arpa',
  '.ip6.arpa',
];

const MAX_HTML_BYTES = 2 * 1024 * 1024;
const MAX_REDIRECTS = 3;

function parseIpv4Octets(ip: string): number[] | null {
  const parts = ip.split('.');
  if (parts.length !== 4) {
    return null;
  }
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) {
      return null;
    }
    const num = Number(part);
    if (!Number.isInteger(num) || num < 0 || num > 255) {
      return null;
    }
    octets.push(num);
  }
  return octets;
}

function isPrivateOrReservedIpv4Octets(octets: number[]): boolean {
  const [a, b, c] = octets;
  if (a === 0) return true; // 0.0.0.0/8 unspecified
  if (a === 10) return true; // 10.0.0.0/8 RFC 1918
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 RFC 1918
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 TEST-NET-1
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 RFC 1918
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmarking
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 TEST-NET-3
  if (a >= 224) return true; // 224.0.0.0/4 multicast & 240.0.0.0/4 reserved/broadcast
  return false;
}

function parseIpv6Groups(rawIp: string): number[] | null {
  let ip = rawIp.toLowerCase();
  if (ip.includes('%')) {
    return null;
  }

  const lastColon = ip.lastIndexOf(':');
  const hasIpv4Tail = lastColon !== -1 && ip.slice(lastColon + 1).includes('.');
  let tailGroups: number[] = [];

  if (hasIpv4Tail) {
    const octets = parseIpv4Octets(ip.slice(lastColon + 1));
    if (!octets) {
      return null;
    }
    tailGroups = [
      (octets[0] << 8) | octets[1],
      (octets[2] << 8) | octets[3],
    ];
    ip = ip.slice(0, lastColon);
    if (ip.endsWith(':')) {
      ip = `${ip}:`;
    }
  }

  const doubleColonParts = ip.split('::');
  if (doubleColonParts.length > 2) {
    return null;
  }

  const parseSegment = (seg: string): number[] | null => {
    if (seg === '') return [];
    const tokens = seg.split(':');
    const out: number[] = [];
    for (const tok of tokens) {
      if (!/^[0-9a-f]{1,4}$/.test(tok)) {
        return null;
      }
      out.push(Number.parseInt(tok, 16));
    }
    return out;
  };

  if (doubleColonParts.length === 2) {
    const left = parseSegment(doubleColonParts[0]);
    const right = parseSegment(doubleColonParts[1]);
    if (!left || !right) {
      return null;
    }
    const missing = 8 - (left.length + right.length + tailGroups.length);
    if (missing < 0) {
      return null;
    }
    return [
      ...left,
      ...new Array<number>(missing).fill(0),
      ...right,
      ...tailGroups,
    ];
  }

  const groups = parseSegment(ip);
  if (!groups || groups.length + tailGroups.length !== 8) {
    return null;
  }
  return [...groups, ...tailGroups];
}

/**
 * Returns true if an IPv4 or IPv6 literal falls in loopback, private, link-local,
 * CGNAT, multicast, documentation, or unspecified/reserved ranges.
 */
export function isPrivateOrReservedIp(ipInput: string): boolean {
  const cleaned = ipInput.trim().replace(/^\[|\]$/g, '');
  if (!cleaned || cleaned.includes('%')) {
    return true;
  }

  const ipv4 = parseIpv4Octets(cleaned);
  if (ipv4) {
    return isPrivateOrReservedIpv4Octets(ipv4);
  }

  const ipv6 = parseIpv6Groups(cleaned);
  if (!ipv6) {
    return true;
  }

  // :: (unspecified) and ::1 (loopback)
  const allZeroPrefix =
    ipv6[0] === 0 &&
    ipv6[1] === 0 &&
    ipv6[2] === 0 &&
    ipv6[3] === 0 &&
    ipv6[4] === 0 &&
    ipv6[5] === 0;
  if (allZeroPrefix && ipv6[6] === 0 && (ipv6[7] === 0 || ipv6[7] === 1)) {
    return true;
  }

  // IPv4-compatible (::/96) or IPv4-mapped (::ffff:0:0/96)
  if (
    ipv6[0] === 0 &&
    ipv6[1] === 0 &&
    ipv6[2] === 0 &&
    ipv6[3] === 0 &&
    ipv6[4] === 0 &&
    (ipv6[5] === 0 || ipv6[5] === 0xffff)
  ) {
    const mappedOctets = [
      (ipv6[6] >> 8) & 0xff,
      ipv6[6] & 0xff,
      (ipv6[7] >> 8) & 0xff,
      ipv6[7] & 0xff,
    ];
    return isPrivateOrReservedIpv4Octets(mappedOctets);
  }

  // NAT64 local-use 64:ff9b:1::/48 & well-known 64:ff9b::/96
  if (ipv6[0] === 0x0064 && ipv6[1] === 0xff9b) {
    if (ipv6[2] === 1) return true;
    if (ipv6[2] === 0 && ipv6[3] === 0 && ipv6[4] === 0 && ipv6[5] === 0) {
      const natOctets = [
        (ipv6[6] >> 8) & 0xff,
        ipv6[6] & 0xff,
        (ipv6[7] >> 8) & 0xff,
        ipv6[7] & 0xff,
      ];
      return isPrivateOrReservedIpv4Octets(natOctets);
    }
  }

  // 100::/64 discard prefix
  if (ipv6[0] === 0x0100 && ipv6[1] === 0 && ipv6[2] === 0 && ipv6[3] === 0) {
    return true;
  }
  // 2001:db8::/32 documentation
  if (ipv6[0] === 0x2001 && ipv6[1] === 0x0db8) {
    return true;
  }
  // fc00::/7 Unique Local Addresses
  if ((ipv6[0] & 0xfe00) === 0xfc00) {
    return true;
  }
  // fe80::/10 Link-Local & fec0::/10 deprecated site-local
  if ((ipv6[0] & 0xffc0) === 0xfe80 || (ipv6[0] & 0xffc0) === 0xfec0) {
    return true;
  }
  // ff00::/8 Multicast
  if ((ipv6[0] & 0xff00) === 0xff00) {
    return true;
  }

  return false;
}

function isIpLiteral(hostname: string): boolean {
  const cleaned = hostname.replace(/^\[|\]$/g, '');
  return parseIpv4Octets(cleaned) !== null || cleaned.includes(':');
}

export interface ValidatedPublicTarget {
  url: URL;
  domainAscii: string;
}

function isNonTransientDnsNotFound(err: unknown): boolean {
  const code = (err as { code?: string } | null)?.code;
  return code === 'ENOTFOUND' || code === 'EAI_AGAIN' || code === 'ENOENT';
}

/**
 * Validates that a target domain or URL is strictly HTTP(S), carries no credentials,
 * is not a private/loopback/link-local/reserved host or IP literal, and resolves only
 * to public IP addresses via DNS before any outbound socket or fetch runs.
 */
export async function validateSafePublicTarget(
  rawTarget: string,
  options?: {
    resolveDns?: (hostname: string) => Promise<ResolvedDnsRecord[]>;
    allowUnresolvedInMock?: boolean;
  },
): Promise<ValidatedPublicTarget> {
  if (typeof rawTarget !== 'string') {
    throw new UnsafeTargetUrlError('Target domain or URL must be a string');
  }
  const trimmed = rawTarget.trim();
  if (!trimmed || /\s/.test(trimmed) || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    throw new UnsafeTargetUrlError(`Unsafe or malformed target "${rawTarget}"`);
  }

  let candidateUrl: string;
  if (trimmed.includes('://')) {
    if (!/^https?:\/\//i.test(trimmed)) {
      throw new UnsafeTargetUrlError(
        `Unsupported URI scheme in "${rawTarget}": only HTTP and HTTPS are permitted`,
      );
    }
    candidateUrl = trimmed;
  } else {
    if (/^(?:file|ftp|gopher|javascript|data|mailto|ws|wss):/i.test(trimmed)) {
      throw new UnsafeTargetUrlError(
        `Unsupported URI scheme in "${rawTarget}": only HTTP and HTTPS are permitted`,
      );
    }
    candidateUrl = `https://${trimmed}`;
  }

  let parsed: URL;
  try {
    parsed = new URL(candidateUrl);
  } catch {
    throw new UnsafeTargetUrlError(`Malformed target URL "${rawTarget}"`);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new UnsafeTargetUrlError(
      `Unsupported protocol "${parsed.protocol}" in "${rawTarget}"`,
    );
  }

  if (parsed.username !== '' || parsed.password !== '') {
    throw new UnsafeTargetUrlError(
      `Embedded credentials are forbidden in "${rawTarget}"`,
    );
  }

  const rawHost = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!rawHost || rawHost.includes('%')) {
    throw new UnsafeTargetUrlError(`Unsafe hostname in "${rawTarget}"`);
  }

  if (isIpLiteral(rawHost)) {
    if (isPrivateOrReservedIp(rawHost)) {
      throw new UnsafeTargetUrlError(
        `Blocked private, loopback, or link-local IP target "${rawHost}"`,
      );
    }
    throw new UnsafeTargetUrlError(
      `Direct IP target "${rawHost}" is not permitted for domain lead discovery`,
    );
  }

  const normalizedHost = rawHost.replace(/\.+$/, '');
  const domainAscii = domainToASCII(normalizedHost.normalize('NFKC')).toLowerCase();
  if (!domainAscii || !domainAscii.includes('.')) {
    if (RESERVED_HOSTNAMES.has(normalizedHost)) {
      throw new UnsafeTargetUrlError(
        `Blocked reserved internal hostname "${normalizedHost}"`,
      );
    }
    throw new UnsafeTargetUrlError(`Invalid public domain "${rawTarget}"`);
  }

  if (
    RESERVED_HOSTNAMES.has(domainAscii) ||
    RESERVED_DOMAIN_SUFFIXES.some((suffix) => domainAscii.endsWith(suffix))
  ) {
    throw new UnsafeTargetUrlError(
      `Blocked reserved internal domain "${domainAscii}"`,
    );
  }

  const canonicalCheck = tryCanonicalizeDomain(domainAscii);
  if (!canonicalCheck) {
    throw new UnsafeTargetUrlError(`Invalid public domain "${rawTarget}"`);
  }

  const hasCustomResolver = options?.resolveDns !== undefined;
  const resolver =
    options?.resolveDns ??
    (async (hostname: string) => dns.lookup(hostname, { all: true }));

  try {
    const resolved = await resolver(domainAscii);
    if (!Array.isArray(resolved) || resolved.length === 0) {
      throw new UnsafeTargetUrlError(
        `Domain "${domainAscii}" resolved to no public addresses`,
      );
    }
    for (const record of resolved) {
      if (!record?.address || isPrivateOrReservedIp(record.address)) {
        throw new UnsafeTargetUrlError(
          `Blocked DNS resolution for "${domainAscii}" pointing to non-public IP "${record?.address ?? 'unknown'}"`,
        );
      }
    }
  } catch (err) {
    if (err instanceof UnsafeTargetUrlError) {
      throw err;
    }
    if (
      !hasCustomResolver &&
      options?.allowUnresolvedInMock &&
      isNonTransientDnsNotFound(err)
    ) {
      return { url: parsed, domainAscii };
    }
    throw new UnsafeTargetUrlError(
      `Failed safe DNS resolution for "${domainAscii}"`,
    );
  }

  return { url: parsed, domainAscii };
}

function collectJsonLdLeads(
  node: unknown,
  workspaceId: string,
  domainAscii: string,
  sourceUrl: string,
  out: LeadRecord[],
): void {
  if (!node || typeof node !== 'object') {
    return;
  }
  if (Array.isArray(node)) {
    for (const item of node) {
      collectJsonLdLeads(item, workspaceId, domainAscii, sourceUrl, out);
    }
    return;
  }

  const obj = node as Record<string, unknown>;
  if (typeof obj.email === 'string') {
    const raw = obj.email.replace(/^mailto:/i, '').trim();
    const parts = tryCanonicalizeEmailAndDomain(raw);
    if (parts) {
      out.push({
        workspaceId,
        email: parts.email,
        domain: parts.domainAscii,
        ...(typeof obj.name === 'string' && obj.name.trim()
          ? { name: obj.name.trim() }
          : {}),
        ...(typeof obj.jobTitle === 'string' && obj.jobTitle.trim()
          ? { title: obj.jobTitle.trim() }
          : {}),
        source: 'domain_crawl',
        confidence: 0.9,
        sourceUrl,
      });
    }
  }

  for (const val of Object.values(obj)) {
    if (val && typeof val === 'object') {
      collectJsonLdLeads(val, workspaceId, domainAscii, sourceUrl, out);
    }
  }
}

export function extractLeadsFromHtml(
  html: string,
  workspaceId: string,
  domainAscii: string,
  sourceUrl: string,
): LeadRecord[] {
  const leads: LeadRecord[] = [];

  // 1. JSON-LD structured blocks
  const jsonLdRe =
    /<script[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  for (const match of html.matchAll(jsonLdRe)) {
    const rawJson = match[1]?.trim();
    if (!rawJson) continue;
    try {
      const parsed = JSON.parse(rawJson);
      collectJsonLdLeads(parsed, workspaceId, domainAscii, sourceUrl, leads);
    } catch {
      // Ignore malformed JSON-LD fragments
    }
  }

  // 2. mailto: links
  const mailtoRe = /mailto:([a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,})/gi;
  for (const match of html.matchAll(mailtoRe)) {
    const parts = tryCanonicalizeEmailAndDomain(match[1] ?? '');
    if (parts) {
      leads.push({
        workspaceId,
        email: parts.email,
        domain: parts.domainAscii,
        source: 'domain_crawl',
        confidence: 0.85,
        sourceUrl,
      });
    }
  }

  // 3. Domain-matching visible email tokens
  const emailRe = /\b([a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,63})\b/g;
  for (const match of html.matchAll(emailRe)) {
    const parts = tryCanonicalizeEmailAndDomain(match[1] ?? '');
    if (parts && parts.domainAscii === domainAscii) {
      leads.push({
        workspaceId,
        email: parts.email,
        domain: parts.domainAscii,
        source: 'domain_crawl',
        confidence: 0.75,
        sourceUrl,
      });
    }
  }

  return leads;
}

/**
 * Clean-room Lead Discovery Service pairing SSRF-guarded domain HTML extraction
 * with BYOK enrichment adapters (Apollo, Hunter, Exa) and a deterministic Sandbox.
 */
export class LeadDiscoveryService {
  private readonly customFetchHtml?: (url: string) => Promise<string>;
  private readonly fetchImpl: typeof fetch;
  private readonly resolveDns?: (hostname: string) => Promise<ResolvedDnsRecord[]>;
  private readonly sandboxMode: boolean;

  constructor(deps: LeadDiscoveryServiceDeps = {}) {
    this.customFetchHtml = deps.fetchHtml;
    this.fetchImpl = deps.fetchImpl ?? fetch;
    this.resolveDns = deps.resolveDns;
    this.sandboxMode = deps.sandboxMode ?? false;
  }

  private async safeFetchHtml(initialUrl: URL): Promise<string> {
    if (this.customFetchHtml) {
      return this.customFetchHtml(initialUrl.toString());
    }

    let currentUrl = initialUrl;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const response = await this.fetchImpl(currentUrl.toString(), {
        method: 'GET',
        redirect: 'manual',
        headers: {
          accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
          'user-agent': 'BotWorldLeadCrawler/1.0',
        },
        signal: AbortSignal.timeout(10_000),
      });

      if (
        response.status >= 300 &&
        response.status < 400 &&
        response.headers.get('location')
      ) {
        const nextRaw = new URL(
          response.headers.get('location')!,
          currentUrl,
        ).toString();
        const validated = await validateSafePublicTarget(nextRaw, {
          resolveDns: this.resolveDns,
        });
        currentUrl = validated.url;
        continue;
      }

      if (!response.ok) {
        return '';
      }

      const text = await response.text();
      return text.length > MAX_HTML_BYTES ? text.slice(0, MAX_HTML_BYTES) : text;
    }

    return '';
  }

  private async queryByokProvider(
    provider: LeadDiscoveryProvider,
    workspaceId: string,
    domainAscii: string,
    apiKeys?: Record<string, string>,
  ): Promise<LeadRecord[]> {
    if (provider === 'sandbox') {
      return [
        {
          workspaceId,
          email: `ops@${domainAscii}`,
          domain: domainAscii,
          name: 'Operations Lead',
          title: 'Head of Operations',
          company: domainAscii,
          source: 'sandbox',
          confidence: 0.9,
        },
      ];
    }

    const apiKey = apiKeys?.[provider]?.trim();
    if (!apiKey) {
      if (this.sandboxMode) {
        return [
          {
            workspaceId,
            email: `team@${domainAscii}`,
            domain: domainAscii,
            source: 'sandbox',
            confidence: 0.8,
          },
        ];
      }
      return [];
    }

    if (provider === 'hunter') {
      const url = `https://api.hunter.io/v2/domain-search?domain=${encodeURIComponent(domainAscii)}&api_key=${encodeURIComponent(apiKey)}`;
      const res = await this.fetchImpl(url, {
        method: 'GET',
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) return [];
      const data = (await res.json()) as {
        data?: {
          organization?: string;
          emails?: Array<{
            value?: string;
            first_name?: string;
            last_name?: string;
            position?: string;
            confidence?: number;
          }>;
        };
      };
      const out: LeadRecord[] = [];
      for (const item of data.data?.emails ?? []) {
        const parts = tryCanonicalizeEmailAndDomain(item.value ?? '');
        if (!parts) continue;
        const fullName = [item.first_name, item.last_name]
          .filter(Boolean)
          .join(' ')
          .trim();
        out.push({
          workspaceId,
          email: parts.email,
          domain: parts.domainAscii,
          ...(fullName ? { name: fullName } : {}),
          ...(item.position ? { title: item.position } : {}),
          ...(data.data?.organization
            ? { company: data.data.organization }
            : {}),
          source: 'hunter',
          confidence:
            typeof item.confidence === 'number'
              ? Math.max(0, Math.min(1, item.confidence / 100))
              : 0.8,
        });
      }
      return out;
    }

    if (provider === 'apollo') {
      const res = await this.fetchImpl(
        'https://api.apollo.io/v1/mixed_people/search',
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-api-key': apiKey,
          },
          body: JSON.stringify({
            q_organization_domains: domainAscii,
            page: 1,
            per_page: 25,
          }),
          signal: AbortSignal.timeout(10_000),
        },
      );
      if (!res.ok) return [];
      const data = (await res.json()) as {
        people?: Array<{
          email?: string;
          name?: string;
          title?: string;
          organization?: { name?: string };
        }>;
      };
      const out: LeadRecord[] = [];
      for (const person of data.people ?? []) {
        const parts = tryCanonicalizeEmailAndDomain(person.email ?? '');
        if (!parts) continue;
        out.push({
          workspaceId,
          email: parts.email,
          domain: parts.domainAscii,
          ...(person.name ? { name: person.name } : {}),
          ...(person.title ? { title: person.title } : {}),
          ...(person.organization?.name
            ? { company: person.organization.name }
            : {}),
          source: 'apollo',
          confidence: 0.85,
        });
      }
      return out;
    }

    // Exa clean-room search adapter
    const res = await this.fetchImpl('https://api.exa.ai/search', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': apiKey,
      },
      body: JSON.stringify({
        query: `site:${domainAscii} contact OR team email`,
        numResults: 5,
        contents: { text: true },
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return [];
    const data = (await res.json()) as {
      results?: Array<{ url?: string; text?: string }>;
    };
    const out: LeadRecord[] = [];
    for (const item of data.results ?? []) {
      if (typeof item.text === 'string') {
        for (const lead of extractLeadsFromHtml(
          item.text,
          workspaceId,
          domainAscii,
          item.url ?? `https://${domainAscii}`,
        )) {
          out.push({ ...lead, source: 'exa' });
        }
      }
    }
    return out;
  }

  async discoverForWorkspace(
    input: DiscoverLeadsInput,
  ): Promise<LeadRecord[]> {
    const cleanWs = input.workspaceId.trim();
    if (!cleanWs) {
      throw new UnsafeTargetUrlError('workspaceId must be non-empty');
    }

    const providers =
      input.byokProviders.length > 0 ? input.byokProviders : (['sandbox'] as const);
    const sandboxOnly =
      this.sandboxMode ||
      (providers.length === 1 && providers[0] === 'sandbox');
    const allowUnresolvedInMock =
      Boolean(this.customFetchHtml) || sandboxOnly;

    const deduped = new Map<string, LeadRecord>();

    for (const rawTarget of input.targetDomains) {
      const validated = await validateSafePublicTarget(rawTarget, {
        resolveDns: this.resolveDns,
        allowUnresolvedInMock,
      });

      const targetUrl = validated.url.toString().startsWith('http')
        ? validated.url
        : new URL(`https://${validated.domainAscii}`);

      // Run HTML extraction when custom fetcher is supplied or when not purely offline sandbox
      if (this.customFetchHtml || !sandboxOnly) {
        const html = await this.safeFetchHtml(targetUrl);
        if (html) {
          for (const lead of extractLeadsFromHtml(
            html,
            cleanWs,
            validated.domainAscii,
            targetUrl.toString(),
          )) {
            if (!deduped.has(lead.email)) {
              deduped.set(lead.email, lead);
            }
          }
        }
      }

      for (const provider of providers) {
        const providerLeads = await this.queryByokProvider(
          provider,
          cleanWs,
          validated.domainAscii,
          input.apiKeys,
        );
        for (const lead of providerLeads) {
          if (!deduped.has(lead.email)) {
            deduped.set(lead.email, lead);
          }
        }
      }
    }

    return Array.from(deduped.values());
  }
}
