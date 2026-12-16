import dns from 'node:dns/promises';
import net from 'node:net';

const DEFAULT_CDP_ENDPOINT = 'http://127.0.0.1:9222';
const DEFAULT_CDP_TIMEOUT_MS = 10_000;

export interface LocalCdpRelayOptions {
  enableLocalCdp: boolean;
  cdpEndpoint?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  dnsLookup?: (hostname: string) => Promise<Array<{ address: string }>>;
  cdpEvaluate?: (cdpEndpoint: string, targetUrl: string) => Promise<string>;
}

export function parseRunnerCliFlags(argv: readonly string[]): {
  enableLocalCdp: boolean;
} {
  return {
    enableLocalCdp: argv.includes('--enable-local-cdp'),
  };
}

function stripIpv6Brackets(hostname: string): string {
  if (hostname.startsWith('[') && hostname.endsWith(']')) {
    return hostname.slice(1, -1);
  }
  return hostname;
}

function isPrivateOrBlockedIpv4(ip: string): boolean {
  const parts = ip.split('.').map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0) return true; // 0.0.0.0/8 unspecified
  if (a === 10) return true; // 10.0.0.0/8 private
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 private
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 private
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a >= 224) return true; // multicast & reserved
  return false;
}

function extractMappedIpv4FromIpv6(ipLower: string): string | null {
  // Dotted-quad mapped form e.g. ::ffff:127.0.0.1
  const dottedMatch = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(ipLower);
  if (dottedMatch) {
    return dottedMatch[1];
  }
  // URL-normalized hex mapped form e.g. ::ffff:7f00:1
  const hexMatch = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(ipLower);
  if (hexMatch) {
    const hi = parseInt(hexMatch[1], 16);
    const lo = parseInt(hexMatch[2], 16);
    return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
  }
  return null;
}

function isPrivateOrBlockedIpv6(ip: string): boolean {
  const normalized = ip.toLowerCase().split('%')[0];
  if (normalized === '::' || normalized === '::1' || normalized === '0:0:0:0:0:0:0:1' || normalized === '0:0:0:0:0:0:0:0') {
    return true;
  }
  const mappedV4 = extractMappedIpv4FromIpv6(normalized);
  if (mappedV4 !== null) {
    return isPrivateOrBlockedIpv4(mappedV4);
  }
  // fc00::/7 unique local addresses (fc* / fd*)
  if (normalized.startsWith('fc') || normalized.startsWith('fd')) {
    return true;
  }
  // fe80::/10 link-local (fe8*, fe9*, fea*, feb*)
  if (/^fe[89ab]/.test(normalized)) {
    return true;
  }
  // ff00::/8 multicast
  if (normalized.startsWith('ff')) {
    return true;
  }
  return false;
}

function isBlockedHostnameOrIp(rawHostname: string): boolean {
  const host = stripIpv6Brackets(rawHostname).trim().toLowerCase();
  if (!host) {
    return true;
  }
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host === 'ip6-localhost' ||
    host === 'ip6-loopback' ||
    host === 'metadata.google.internal'
  ) {
    return true;
  }

  const mappedV4 = extractMappedIpv4FromIpv6(host);
  if (mappedV4 !== null) {
    return isPrivateOrBlockedIpv4(mappedV4);
  }

  const ipVersion = net.isIP(host);
  if (ipVersion === 4) {
    return isPrivateOrBlockedIpv4(host);
  }
  if (ipVersion === 6) {
    return isPrivateOrBlockedIpv6(host);
  }
  return false;
}

function isStrictLoopbackHost(rawHostname: string): boolean {
  const host = stripIpv6Brackets(rawHostname).trim().toLowerCase();
  return host === '127.0.0.1' || host === 'localhost' || host === '::1';
}

function validateLocalCdpEndpoint(endpoint: string): string {
  let parsed: URL;
  try {
    parsed = new URL(endpoint);
  } catch {
    throw new Error(`LOCAL_CDP_ENDPOINT_INVALID: "${endpoint}" is not a valid URL`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'ws:') {
    throw new Error(
      `LOCAL_CDP_ENDPOINT_MUST_BE_LOOPBACK: unsupported protocol "${parsed.protocol}"`,
    );
  }
  if (!isStrictLoopbackHost(parsed.hostname)) {
    throw new Error(
      `LOCAL_CDP_ENDPOINT_MUST_BE_LOOPBACK: CDP debugger host "${parsed.hostname}" must be loopback`,
    );
  }
  return parsed.origin;
}

/**
 * Opt-in local Chrome DevTools Protocol relay for `@botworld/runner`.
 * Hard-disabled by default (`enableLocalCdp: false` -> throws `LOCAL_CDP_DISABLED`).
 * Even when explicitly enabled, blocks `file:`, `javascript:`, and private/loopback/link-local SSRF targets.
 */
export class LocalCdpRelay {
  private readonly enableLocalCdp: boolean;
  private readonly cdpEndpoint: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly dnsLookup?: (hostname: string) => Promise<Array<{ address: string }>>;
  private readonly cdpEvaluate?: (cdpEndpoint: string, targetUrl: string) => Promise<string>;

  constructor(opts: LocalCdpRelayOptions = { enableLocalCdp: false }) {
    this.enableLocalCdp = Boolean(opts.enableLocalCdp);
    this.cdpEndpoint = validateLocalCdpEndpoint(opts.cdpEndpoint ?? DEFAULT_CDP_ENDPOINT);
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_CDP_TIMEOUT_MS;
    this.fetchImpl = opts.fetchImpl ?? globalThis.fetch;
    this.dnsLookup = opts.dnsLookup;
    this.cdpEvaluate = opts.cdpEvaluate;
  }

  private async assertSafeTargetUrl(rawUrl: string): Promise<URL> {
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      throw new Error(`LOCAL_CDP_INVALID_URL: "${rawUrl}" is not a valid URL`);
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error(
        `LOCAL_CDP_PROTOCOL_BLOCKED: protocol "${parsed.protocol}" is forbidden`,
      );
    }

    if (isBlockedHostnameOrIp(parsed.hostname)) {
      throw new Error(
        `LOCAL_CDP_SSRF_BLOCKED: target host "${parsed.hostname}" resolves to a private, loopback, or link-local address`,
      );
    }

    const hostWithoutBrackets = stripIpv6Brackets(parsed.hostname);
    if (net.isIP(hostWithoutBrackets) === 0) {
      const lookupFn =
        this.dnsLookup ??
        (this.cdpEvaluate
          ? undefined
          : (hostname: string) => dns.lookup(hostname, { all: true }));
      if (lookupFn) {
        const records = await lookupFn(hostWithoutBrackets);
        if (records.length === 0) {
          throw new Error(`LOCAL_CDP_DNS_FAILED: could not resolve "${hostWithoutBrackets}"`);
        }
        for (const rec of records) {
          if (isBlockedHostnameOrIp(rec.address)) {
            throw new Error(
              `LOCAL_CDP_SSRF_BLOCKED: "${hostWithoutBrackets}" resolved to blocked address "${rec.address}"`,
            );
          }
        }
      }
    }

    return parsed;
  }

  async fetchRenderedText(url: string): Promise<{ text: string }> {
    if (!this.enableLocalCdp) {
      throw new Error('LOCAL_CDP_DISABLED: Local CDP relay is disabled unless --enable-local-cdp is explicitly set');
    }

    const safeUrl = await this.assertSafeTargetUrl(url);

    if (this.cdpEvaluate) {
      const text = await this.cdpEvaluate(this.cdpEndpoint, safeUrl.toString());
      return { text };
    }

    return { text: await this.evaluateViaLocalCdp(safeUrl.toString()) };
  }

  private async evaluateViaLocalCdp(targetUrl: string): Promise<string> {
    const httpBase = this.cdpEndpoint.replace(/^ws:/, 'http:');
    const newTabRes = await this.fetchImpl(
      `${httpBase}/json/new?${encodeURIComponent(targetUrl)}`,
      {
        method: 'PUT',
        signal: AbortSignal.timeout(this.timeoutMs),
      },
    );
    if (!newTabRes.ok) {
      throw new Error(`LOCAL_CDP_HTTP_${newTabRes.status}: failed to open CDP target`);
    }

    const targetInfo = (await newTabRes.json()) as {
      id?: string;
      webSocketDebuggerUrl?: string;
    };
    const wsDebuggerUrl = targetInfo.webSocketDebuggerUrl;
    if (!wsDebuggerUrl) {
      throw new Error('LOCAL_CDP_MISSING_WS_URL: target did not expose webSocketDebuggerUrl');
    }

    const parsedWs = new URL(wsDebuggerUrl);
    if (parsedWs.protocol !== 'ws:' || !isStrictLoopbackHost(parsedWs.hostname)) {
      throw new Error('LOCAL_CDP_ENDPOINT_MUST_BE_LOOPBACK: target debugger URL is not loopback');
    }

    try {
      const text = await new Promise<string>((resolve, reject) => {
        const ws = new WebSocket(wsDebuggerUrl);
        const timer = setTimeout(() => {
          ws.close();
          reject(new Error(`LOCAL_CDP_TIMEOUT: timed out after ${this.timeoutMs}ms`));
        }, this.timeoutMs);
        timer.unref?.();

        ws.addEventListener(
          'open',
          () => {
            ws.send(
              JSON.stringify({
                id: 1,
                method: 'Runtime.evaluate',
                params: {
                  expression:
                    'document.body ? document.body.innerText : (document.documentElement ? document.documentElement.innerText : "")',
                  returnByValue: true,
                },
              }),
            );
          },
          { once: true },
        );

        ws.addEventListener('message', (event) => {
          try {
            const frame = JSON.parse(String(event.data)) as {
              id?: number;
              result?: { result?: { value?: unknown } };
            };
            if (frame.id === 1) {
              clearTimeout(timer);
              const val = frame.result?.result?.value;
              ws.close();
              resolve(typeof val === 'string' ? val : '');
            }
          } catch (err) {
            clearTimeout(timer);
            ws.close();
            reject(err);
          }
        });

        ws.addEventListener(
          'error',
          () => {
            clearTimeout(timer);
            reject(new Error('LOCAL_CDP_WS_ERROR: failed communicating with local CDP socket'));
          },
          { once: true },
        );
      });

      return text;
    } finally {
      if (targetInfo.id) {
        await this.fetchImpl(`${httpBase}/json/close/${encodeURIComponent(targetInfo.id)}`, {
          signal: AbortSignal.timeout(2_000),
        }).catch(() => undefined);
      }
    }
  }
}
