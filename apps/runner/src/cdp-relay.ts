import dns from 'node:dns/promises';
import net from 'node:net';

const DEFAULT_CDP_ENDPOINT = 'http://127.0.0.1:9222';
const DEFAULT_CDP_TIMEOUT_MS = 10_000;
const MAX_REDIRECT_HOPS = 5;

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

function normalizeHostname(rawHostname: string): string {
  return stripIpv6Brackets(rawHostname).trim().toLowerCase().replace(/\.+$/, '');
}

function isPrivateOrBlockedIpv4(ip: string): boolean {
  const parts = ip.split('.').map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0) return true; // 0.0.0.0/8 unspecified
  if (a === 10) return true; // 10.0.0.0/8 private RFC1918
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 private RFC1918
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 private RFC1918
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmarking
  if (a >= 224) return true; // multicast & reserved
  return false;
}

function groupsToIpv4(hi: number, lo: number): string {
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
}

/**
 * Expands any valid IPv6 literal (including `::` compression and trailing dotted-quad
 * IPv4 notation) into 8 big-endian 16-bit integer groups.
 */
function parseIpv6ToGroups(rawIp: string): number[] | null {
  const clean = rawIp.toLowerCase().split('%')[0];
  if (net.isIP(clean) !== 6) {
    return null;
  }

  let normalized = clean;
  const lastColon = normalized.lastIndexOf(':');
  if (lastColon !== -1 && normalized.includes('.', lastColon)) {
    const ipv4Tail = normalized.slice(lastColon + 1);
    const octets = ipv4Tail.split('.').map((p) => Number(p));
    if (
      octets.length !== 4 ||
      octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)
    ) {
      return null;
    }
    const hiHex = ((octets[0] << 8) | octets[1]).toString(16);
    const loHex = ((octets[2] << 8) | octets[3]).toString(16);
    normalized = `${normalized.slice(0, lastColon + 1)}${hiHex}:${loHex}`;
  }

  const doubleColonParts = normalized.split('::');
  if (doubleColonParts.length > 2) {
    return null;
  }

  let hexGroups: string[];
  if (doubleColonParts.length === 2) {
    const left = doubleColonParts[0] ? doubleColonParts[0].split(':') : [];
    const right = doubleColonParts[1] ? doubleColonParts[1].split(':') : [];
    const zeroFill = 8 - left.length - right.length;
    if (zeroFill < 1) {
      return null;
    }
    hexGroups = [...left, ...Array<string>(zeroFill).fill('0'), ...right];
  } else {
    hexGroups = normalized.split(':');
  }

  if (hexGroups.length !== 8) {
    return null;
  }

  const groups: number[] = [];
  for (const g of hexGroups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) {
      return null;
    }
    groups.push(parseInt(g, 16));
  }
  return groups;
}

function isPrivateOrBlockedIpv6(ip: string): boolean {
  const groups = parseIpv6ToGroups(ip);
  if (!groups) {
    return true;
  }
  const [g0, g1, g2, g3, g4, g5, g6, g7] = groups;

  // :: unspecified or ::1 loopback, plus IPv4-compatible IPv6 ::/96 ([::127.0.0.1] / [::7f00:1])
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
    if (g6 === 0 && (g7 === 0 || g7 === 1)) {
      return true;
    }
    return isPrivateOrBlockedIpv4(groupsToIpv4(g6, g7));
  }

  // IPv4-mapped IPv6 ::ffff:0:0/96 ([::ffff:127.0.0.1] / [::ffff:7f00:1])
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) {
    return isPrivateOrBlockedIpv4(groupsToIpv4(g6, g7));
  }

  // IPv4-translated IPv6 ::ffff:0:0:0/96 (RFC 2765 SIIT: ::ffff:0:127.0.0.1)
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0xffff && g5 === 0) {
    return isPrivateOrBlockedIpv4(groupsToIpv4(g6, g7));
  }

  // NAT64 well-known prefix 64:ff9b::/96 (RFC 6052)
  if (g0 === 0x0064 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
    return isPrivateOrBlockedIpv4(groupsToIpv4(g6, g7));
  }

  // NAT64 local-use prefix 64:ff9b:1::/48 (RFC 8215 — private translation domain)
  if (g0 === 0x0064 && g1 === 0xff9b && g2 === 0x0001) {
    return true;
  }

  // 6to4 2002::/16 (embeds IPv4 in g1:g2)
  if (g0 === 0x2002 && isPrivateOrBlockedIpv4(groupsToIpv4(g1, g2))) {
    return true;
  }

  // Discard-only 100::/64 (RFC 6666)
  if (g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0) {
    return true;
  }

  // Unique Local fc00::/7
  if ((g0 & 0xfe00) === 0xfc00) {
    return true;
  }

  // Link-Local fe80::/10 & Site-Local fec0::/10
  if ((g0 & 0xffc0) === 0xfe80 || (g0 & 0xffc0) === 0xfec0) {
    return true;
  }

  // Multicast ff00::/8
  if ((g0 & 0xff00) === 0xff00) {
    return true;
  }

  return false;
}

function isBlockedHostnameOrIp(rawHostname: string): boolean {
  const host = normalizeHostname(rawHostname);
  if (!host) {
    return true;
  }
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host === 'ip6-localhost' ||
    host === 'ip6-loopback' ||
    host === 'metadata.google.internal' ||
    host === 'metadata'
  ) {
    return true;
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
  const host = normalizeHostname(rawHostname);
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
 * Even when explicitly enabled, blocks `file:`, `javascript:`, trailing-dot FQDNs,
 * IPv4/IPv6-embedded private/loopback/link-local/NAT64 SSRF targets, DNS rebinding,
 * and `3xx` redirect / subresource SSRF chains.
 */
export class LocalCdpRelay {
  private readonly enableLocalCdp: boolean;
  private readonly cdpEndpoint: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly dnsLookup: (hostname: string) => Promise<Array<{ address: string }>>;
  private readonly cdpEvaluate?: (cdpEndpoint: string, targetUrl: string) => Promise<string>;

  constructor(opts: LocalCdpRelayOptions = { enableLocalCdp: false }) {
    this.enableLocalCdp = Boolean(opts.enableLocalCdp);
    this.cdpEndpoint = validateLocalCdpEndpoint(opts.cdpEndpoint ?? DEFAULT_CDP_ENDPOINT);
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_CDP_TIMEOUT_MS;
    this.fetchImpl = opts.fetchImpl ?? globalThis.fetch;
    this.dnsLookup =
      opts.dnsLookup ?? ((hostname: string) => dns.lookup(hostname, { all: true }));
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

    const hostNormalized = normalizeHostname(parsed.hostname);
    if (net.isIP(hostNormalized) === 0) {
      const records = await this.dnsLookup(hostNormalized);
      if (records.length === 0) {
        throw new Error(`LOCAL_CDP_DNS_FAILED: could not resolve "${hostNormalized}"`);
      }
      for (const rec of records) {
        if (isBlockedHostnameOrIp(rec.address)) {
          throw new Error(
            `LOCAL_CDP_SSRF_BLOCKED: "${hostNormalized}" resolved to blocked address "${rec.address}"`,
          );
        }
      }
    }

    return parsed;
  }

  /**
   * Walks up to `MAX_REDIRECT_HOPS` with `redirect: 'manual'` and validates every hop
   * through `assertSafeTargetUrl` before handing the final URL to CDP or `cdpEvaluate`.
   */
  private async preflightValidateRedirects(initialRawUrl: string): Promise<string> {
    let currentUrl = (await this.assertSafeTargetUrl(initialRawUrl)).toString();

    for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
      const res = await this.fetchImpl(currentUrl, {
        method: 'GET',
        redirect: 'manual',
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      void res.body?.cancel().catch(() => undefined);

      if (res.status >= 300 && res.status < 400) {
        if (hop === MAX_REDIRECT_HOPS) {
          throw new Error(
            `LOCAL_CDP_TOO_MANY_REDIRECTS: exceeded ${MAX_REDIRECT_HOPS} redirect hops`,
          );
        }
        const location = res.headers.get('location');
        if (!location) {
          throw new Error(
            `LOCAL_CDP_REDIRECT_INVALID: HTTP ${res.status} missing Location header`,
          );
        }
        let resolvedRedirectUrl: string;
        try {
          resolvedRedirectUrl = new URL(location, currentUrl).toString();
        } catch {
          throw new Error(`LOCAL_CDP_INVALID_URL: invalid redirect Location "${location}"`);
        }
        currentUrl = (await this.assertSafeTargetUrl(resolvedRedirectUrl)).toString();
        continue;
      }

      return currentUrl;
    }

    return currentUrl;
  }

  async fetchRenderedText(url: string): Promise<{ text: string }> {
    if (!this.enableLocalCdp) {
      throw new Error(
        'LOCAL_CDP_DISABLED: Local CDP relay is disabled unless --enable-local-cdp is explicitly set',
      );
    }

    const validatedFinalUrl = await this.preflightValidateRedirects(url);

    if (this.cdpEvaluate) {
      const text = await this.cdpEvaluate(this.cdpEndpoint, validatedFinalUrl);
      return { text };
    }

    return { text: await this.evaluateViaLocalCdp(validatedFinalUrl) };
  }

  private async evaluateViaLocalCdp(targetUrl: string): Promise<string> {
    const httpBase = this.cdpEndpoint.replace(/^ws:/, 'http:');
    // Always open about:blank first so Fetch.enable intercepts every navigation & subresource request
    const newTabRes = await this.fetchImpl(`${httpBase}/json/new?about:blank`, {
      method: 'PUT',
      signal: AbortSignal.timeout(this.timeoutMs),
    });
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
        let settled = false;
        let nextCommandId = 10;
        let pageEnabled = false;
        let fetchEnabled = false;
        let navigationStarted = false;
        let evaluateCommandId: number | null = null;
        const pendingFailRequests = new Map<number, Error>();

        const timer = setTimeout(() => {
          fail(new Error(`LOCAL_CDP_TIMEOUT: timed out after ${this.timeoutMs}ms`));
        }, this.timeoutMs);
        timer.unref?.();

        const sendCdp = (method: string, params: Record<string, unknown> = {}, explicitId?: number): number => {
          const id = explicitId ?? ++nextCommandId;
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ id, method, params }));
          }
          return id;
        };

        const succeed = (val: string): void => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          ws.close();
          resolve(val);
        };

        const fail = (err: Error): void => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          try {
            ws.close();
          } catch {
            // Ignore close errors
          }
          reject(err);
        };

        const maybeNavigate = (): void => {
          if (pageEnabled && fetchEnabled && !navigationStarted) {
            navigationStarted = true;
            sendCdp('Page.navigate', { url: targetUrl }, 3);
          }
        };

        ws.addEventListener(
          'open',
          () => {
            sendCdp('Page.enable', {}, 1);
            sendCdp(
              'Fetch.enable',
              { patterns: [{ urlPattern: '*', requestStage: 'Request' }] },
              2,
            );
          },
          { once: true },
        );

        ws.addEventListener('message', (event) => {
          let frame: {
            id?: number;
            method?: string;
            params?: Record<string, unknown>;
            result?: Record<string, unknown>;
            error?: { message?: string };
          };
          try {
            frame = JSON.parse(String(event.data)) as typeof frame;
          } catch (err) {
            fail(err instanceof Error ? err : new Error(String(err)));
            return;
          }

          if (frame.id !== undefined && pendingFailRequests.has(frame.id)) {
            const blockErr = pendingFailRequests.get(frame.id)!;
            pendingFailRequests.delete(frame.id);
            fail(blockErr);
            return;
          }

          if (frame.error && frame.id !== undefined) {
            fail(
              new Error(
                `LOCAL_CDP_PROTOCOL_ERROR: ${frame.error.message ?? 'unknown CDP command error'}`,
              ),
            );
            return;
          }

          if (frame.id === 1) {
            pageEnabled = true;
            maybeNavigate();
            return;
          }

          if (frame.id === 2) {
            fetchEnabled = true;
            maybeNavigate();
            return;
          }

          if (frame.id === 3) {
            const errorText = frame.result?.errorText;
            if (typeof errorText === 'string' && errorText.length > 0 && errorText !== 'net::ERR_BLOCKED_BY_CLIENT') {
              fail(new Error(`LOCAL_CDP_NAVIGATE_FAILED: ${errorText}`));
            }
            return;
          }

          if (evaluateCommandId !== null && frame.id === evaluateCommandId) {
            const innerResult = frame.result?.result as { value?: unknown } | undefined;
            succeed(typeof innerResult?.value === 'string' ? innerResult.value : '');
            return;
          }

          if (frame.method === 'Fetch.requestPaused') {
            const requestId = String(frame.params?.requestId ?? '');
            const requestObj = frame.params?.request as { url?: unknown } | undefined;
            const interceptedUrl = String(requestObj?.url ?? '');

            void (async () => {
              try {
                await this.assertSafeTargetUrl(interceptedUrl);
                sendCdp('Fetch.continueRequest', { requestId });
              } catch (err) {
                const blockErr = err instanceof Error ? err : new Error(String(err));
                const failCmdId = sendCdp('Fetch.failRequest', {
                  requestId,
                  errorReason: 'BlockedByClient',
                });
                pendingFailRequests.set(failCmdId, blockErr);
                const failAckFallback = setTimeout(() => {
                  if (pendingFailRequests.delete(failCmdId)) {
                    fail(blockErr);
                  }
                }, 200);
                failAckFallback.unref?.();
              }
            })();
            return;
          }

          if (frame.method === 'Page.loadEventFired' && navigationStarted && evaluateCommandId === null) {
            evaluateCommandId = sendCdp('Runtime.evaluate', {
              expression:
                'document.body ? document.body.innerText : (document.documentElement ? document.documentElement.innerText : "")',
              returnByValue: true,
            });
          }
        });

        ws.addEventListener(
          'error',
          () => {
            fail(new Error('LOCAL_CDP_WS_ERROR: failed communicating with local CDP socket'));
          },
          { once: true },
        );

        ws.addEventListener(
          'close',
          () => {
            fail(new Error('LOCAL_CDP_WS_CLOSED: local CDP socket closed before evaluation completed'));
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
