import { createHash } from 'node:crypto';
import net from 'node:net';

export interface ConnectAccountOnboardingParams {
  workspaceId: string;
  returnUrl?: string;
  refreshUrl?: string;
  defaultCurrency?: string;
  nowMs?: number;
}

export interface ConnectAccountOnboardingReceipt {
  externalAccountId: string;
  onboardingUrl: string;
  onboardingStatus: 'PENDING' | 'ENABLED';
}

export interface ConnectEscrowHoldParams {
  payerWorkspaceId: string;
  payeeWorkspaceId: string;
  amountUnits: number;
  currency?: string;
  deliverableCode?: string;
  blueprintId?: string;
  idempotencyKey: string;
  nowMs: number;
}

export interface ConnectEscrowHoldReceipt {
  externalReferenceId: string;
  status: 'HELD';
  provider: string;
}

export interface ConnectEscrowReleaseParams {
  externalReferenceId: string;
  payeeWorkspaceId: string;
  payeeNetUnits: number;
  royaltySplits?: Array<{ beneficiaryWorkspaceId: string; amountUnits: number }>;
  currency?: string;
  idempotencyKey: string;
  nowMs: number;
}

export interface ConnectEscrowRefundParams {
  externalReferenceId: string;
  payerWorkspaceId: string;
  amountUnits: number;
  idempotencyKey: string;
  nowMs: number;
}

export interface ConnectPaymentAdapter {
  readonly providerName: string;
  createAccountOnboarding?(
    input: ConnectAccountOnboardingParams,
  ): Promise<ConnectAccountOnboardingReceipt>;
  createEscrowHold(input: ConnectEscrowHoldParams): Promise<ConnectEscrowHoldReceipt>;
  releaseEscrowHold(
    input: ConnectEscrowReleaseParams,
  ): Promise<{ externalTransferId: string }>;
  refundEscrowHold(
    input: ConnectEscrowRefundParams,
  ): Promise<{ externalRefundId: string }>;
}

interface SandboxHoldState {
  externalReferenceId: string;
  payerWorkspaceId: string;
  payeeWorkspaceId: string;
  amountUnits: number;
  status: 'HELD' | 'RELEASED' | 'REFUNDED';
}

function deterministicSandboxSuffix(seed: string): string {
  return createHash('sha256').update(seed).digest('hex').slice(0, 16);
}

/**
 * Deterministic in-memory Stripe Connect loopback adapter for tests and Phase-1 sandbox runs.
 */
export class SandboxLoopbackConnectAdapter implements ConnectPaymentAdapter {
  readonly providerName = 'sandbox_loopback';
  private readonly holdsByIdempotency = new Map<string, SandboxHoldState>();
  private readonly holdsByRef = new Map<string, SandboxHoldState>();
  private readonly transfersByIdempotency = new Map<string, string>();
  private readonly refundsByIdempotency = new Map<string, string>();

  async createAccountOnboarding(
    input: ConnectAccountOnboardingParams,
  ): Promise<ConnectAccountOnboardingReceipt> {
    const suffix = deterministicSandboxSuffix(`acct:${input.workspaceId}`);
    const externalAccountId = `acct_sandbox_${suffix}`;
    return {
      externalAccountId,
      onboardingUrl: `https://connect.sandbox.botworld.local/onboard/${externalAccountId}`,
      onboardingStatus: 'ENABLED',
    };
  }

  async createEscrowHold(
    input: ConnectEscrowHoldParams,
  ): Promise<ConnectEscrowHoldReceipt> {
    const key = `${input.payerWorkspaceId}:${input.idempotencyKey}`;
    const existing = this.holdsByIdempotency.get(key);
    if (existing) {
      return {
        externalReferenceId: existing.externalReferenceId,
        status: 'HELD',
        provider: this.providerName,
      };
    }

    const externalReferenceId = `pi_sandbox_${deterministicSandboxSuffix(key)}`;
    const state: SandboxHoldState = {
      externalReferenceId,
      payerWorkspaceId: input.payerWorkspaceId,
      payeeWorkspaceId: input.payeeWorkspaceId,
      amountUnits: input.amountUnits,
      status: 'HELD',
    };
    this.holdsByIdempotency.set(key, state);
    this.holdsByRef.set(externalReferenceId, state);

    return {
      externalReferenceId,
      status: 'HELD',
      provider: this.providerName,
    };
  }

  async releaseEscrowHold(
    input: ConnectEscrowReleaseParams,
  ): Promise<{ externalTransferId: string }> {
    const existingTransfer = this.transfersByIdempotency.get(input.idempotencyKey);
    if (existingTransfer) {
      return { externalTransferId: existingTransfer };
    }

    const hold = this.holdsByRef.get(input.externalReferenceId);
    if (hold && hold.status !== 'HELD') {
      throw new Error(
        `Sandbox Connect hold ${input.externalReferenceId} cannot be released from status ${hold.status}`,
      );
    }
    if (hold) {
      hold.status = 'RELEASED';
    }

    const externalTransferId = `tr_sandbox_${deterministicSandboxSuffix(
      `${input.externalReferenceId}:${input.idempotencyKey}`,
    )}`;
    this.transfersByIdempotency.set(input.idempotencyKey, externalTransferId);
    return { externalTransferId };
  }

  async refundEscrowHold(
    input: ConnectEscrowRefundParams,
  ): Promise<{ externalRefundId: string }> {
    const existingRefund = this.refundsByIdempotency.get(input.idempotencyKey);
    if (existingRefund) {
      return { externalRefundId: existingRefund };
    }

    const hold = this.holdsByRef.get(input.externalReferenceId);
    if (hold && hold.status !== 'HELD') {
      throw new Error(
        `Sandbox Connect hold ${input.externalReferenceId} cannot be refunded from status ${hold.status}`,
      );
    }
    if (hold) {
      hold.status = 'REFUNDED';
    }

    const externalRefundId = `re_sandbox_${deterministicSandboxSuffix(
      `${input.externalReferenceId}:${input.idempotencyKey}`,
    )}`;
    this.refundsByIdempotency.set(input.idempotencyKey, externalRefundId);
    return { externalRefundId };
  }
}

export interface StripeConnectFiatAdapterOptions {
  stripeSecretKey: string;
  apiBaseUrl?: string;
  defaultCurrency?: string;
  resolveConnectedAccountId?: (
    workspaceId: string,
  ) => Promise<string | null> | string | null;
  fetchImpl?: typeof fetch;
}

function isLoopbackOrPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map((p) => Number(p));
  if (
    parts.length !== 4 ||
    parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)
  ) {
    return true;
  }
  const [a, b] = parts as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a >= 224) return true;
  return false;
}

function isLoopbackOrPrivateHost(rawHostname: string): boolean {
  const host = rawHostname.replace(/^\[|\]$/g, '').trim().toLowerCase();
  if (!host) {
    return true;
  }
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return true;
  }

  const ipKind = net.isIP(host);
  if (ipKind === 4) {
    return isLoopbackOrPrivateIpv4(host);
  }
  if (ipKind === 6) {
    if (host === '::' || host === '::1') return true;
    if (host.startsWith('fe8') || host.startsWith('fe9') || host.startsWith('fea') || host.startsWith('feb')) {
      return true;
    }
    if (host.startsWith('fc') || host.startsWith('fd')) {
      return true;
    }
    const v4MappedPrefix = '::ffff:';
    if (host.startsWith(v4MappedPrefix)) {
      const suffix = host.slice(v4MappedPrefix.length);
      if (net.isIP(suffix) === 4) {
        return isLoopbackOrPrivateIpv4(suffix);
      }
      // Hex form e.g. ::ffff:7f00:1
      const hexGroups = suffix.split(':');
      if (hexGroups.length === 2) {
        const hi = Number.parseInt(hexGroups[0]!, 16);
        const lo = Number.parseInt(hexGroups[1]!, 16);
        if (Number.isFinite(hi) && Number.isFinite(lo)) {
          const dotted = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
          return isLoopbackOrPrivateIpv4(dotted);
        }
      }
      return true;
    }
  }
  return false;
}

function validateStripeApiBaseUrl(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('StripeConnectFiatAdapter apiBaseUrl must be a valid URL');
  }

  if (parsed.protocol !== 'https:') {
    throw new Error('StripeConnectFiatAdapter apiBaseUrl must use https:');
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new Error(
      'StripeConnectFiatAdapter apiBaseUrl must not contain userinfo credentials',
    );
  }
  if (parsed.search !== '' || parsed.hash !== '') {
    throw new Error(
      'StripeConnectFiatAdapter apiBaseUrl must not contain query parameters or hash fragments',
    );
  }
  if (isLoopbackOrPrivateHost(parsed.hostname)) {
    throw new Error(
      'StripeConnectFiatAdapter apiBaseUrl cannot target loopback, link-local, or private network hosts',
    );
  }

  return parsed.toString().replace(/\/+$/, '');
}

function validateHttpCallbackUrl(rawUrl: string, fieldName: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`StripeConnectFiatAdapter ${fieldName} must be a valid URL`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(
      `StripeConnectFiatAdapter ${fieldName} must use http: or https: scheme`,
    );
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new Error(
      `StripeConnectFiatAdapter ${fieldName} must not contain userinfo credentials`,
    );
  }
  return parsed.toString();
}

function scrubStripeSecrets(rawText: string, configuredSecretKey: string): string {
  let scrubbed = rawText;
  if (configuredSecretKey.length > 0 && scrubbed.includes(configuredSecretKey)) {
    scrubbed = scrubbed.split(configuredSecretKey).join('[REDACTED_STRIPE_KEY]');
  }
  scrubbed = scrubbed.replace(
    /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9_]+\b/g,
    '[REDACTED_STRIPE_KEY]',
  );
  scrubbed = scrubbed.replace(
    /\b(?:sk|rk)_[A-Za-z0-9_]{8,}\b/g,
    '[REDACTED_STRIPE_KEY]',
  );
  return scrubbed.slice(0, 500);
}

/**
 * Clean-room HTTP Stripe Connect v1 adapter supporting separate charges & transfers
 * (`transfer_group` escrow holds, multi-party royalty split transfers, and refunds).
 */
export class StripeConnectFiatAdapter implements ConnectPaymentAdapter {
  readonly providerName = 'stripe_connect';
  private readonly stripeSecretKey: string;
  private readonly apiBaseUrl: string;
  private readonly defaultCurrency: string;
  private readonly resolveConnectedAccountId?: (
    workspaceId: string,
  ) => Promise<string | null> | string | null;
  private readonly fetchImpl: typeof fetch;

  constructor(options: StripeConnectFiatAdapterOptions) {
    const trimmedKey = options.stripeSecretKey?.trim() ?? '';
    if (!trimmedKey) {
      throw new Error('StripeConnectFiatAdapter requires a non-empty stripeSecretKey');
    }
    this.stripeSecretKey = trimmedKey;
    this.apiBaseUrl = validateStripeApiBaseUrl(
      options.apiBaseUrl ?? 'https://api.stripe.com/v1',
    );
    this.defaultCurrency = (options.defaultCurrency ?? 'usd').toLowerCase();
    this.resolveConnectedAccountId = options.resolveConnectedAccountId;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  private async postStripeForm<T extends Record<string, unknown>>(
    path: string,
    params: Record<string, string>,
    idempotencyKey: string,
  ): Promise<T> {
    const body = new URLSearchParams(params);
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.apiBaseUrl}${path}`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${this.stripeSecretKey}`,
          'content-type': 'application/x-www-form-urlencoded',
          'idempotency-key': idempotencyKey,
        },
        body: body.toString(),
        signal: AbortSignal.timeout(10_000),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(
        `Stripe Connect API ${path} transport failure: ${scrubStripeSecrets(msg, this.stripeSecretKey)}`,
      );
    }

    if (!res.ok) {
      const errBody = await res.text();
      const safeErrBody = scrubStripeSecrets(errBody, this.stripeSecretKey);
      throw new Error(
        `Stripe Connect API ${path} failed (${res.status}): ${safeErrBody}`,
      );
    }
    return (await res.json()) as T;
  }

  async createAccountOnboarding(
    input: ConnectAccountOnboardingParams,
  ): Promise<ConnectAccountOnboardingReceipt> {
    const returnUrl = validateHttpCallbackUrl(
      input.returnUrl ?? 'https://app.botworld.local/connect/return',
      'returnUrl',
    );
    const refreshUrl = validateHttpCallbackUrl(
      input.refreshUrl ?? 'https://app.botworld.local/connect/refresh',
      'refreshUrl',
    );

    const account = await this.postStripeForm<{ id: string }>(
      '/accounts',
      {
        type: 'express',
        'metadata[workspace_id]': input.workspaceId,
      },
      `onboard-acct:${input.workspaceId}`,
    );

    const link = await this.postStripeForm<{ url: string }>(
      '/account_links',
      {
        account: account.id,
        type: 'account_onboarding',
        return_url: returnUrl,
        refresh_url: refreshUrl,
      },
      `onboard-link:${input.workspaceId}:${input.nowMs ?? Date.now()}`,
    );

    return {
      externalAccountId: account.id,
      onboardingUrl: link.url,
      onboardingStatus: 'PENDING',
    };
  }

  async createEscrowHold(
    input: ConnectEscrowHoldParams,
  ): Promise<ConnectEscrowHoldReceipt> {
    const currency = (input.currency ?? this.defaultCurrency).toLowerCase();
    const transferGroup = `bw_escrow_${input.idempotencyKey}`;

    const intent = await this.postStripeForm<{ id: string }>(
      '/payment_intents',
      {
        amount: String(input.amountUnits),
        currency,
        transfer_group: transferGroup,
        'metadata[payer_workspace_id]': input.payerWorkspaceId,
        'metadata[payee_workspace_id]': input.payeeWorkspaceId,
        ...(input.deliverableCode
          ? { 'metadata[deliverable_code]': input.deliverableCode }
          : {}),
        ...(input.blueprintId ? { 'metadata[blueprint_id]': input.blueprintId } : {}),
      },
      `hold:${input.payerWorkspaceId}:${input.idempotencyKey}`,
    );

    return {
      externalReferenceId: intent.id,
      status: 'HELD',
      provider: this.providerName,
    };
  }

  async releaseEscrowHold(
    input: ConnectEscrowReleaseParams,
  ): Promise<{ externalTransferId: string }> {
    const currency = (input.currency ?? this.defaultCurrency).toLowerCase();
    const payeeDestination =
      (await this.resolveConnectedAccountId?.(input.payeeWorkspaceId)) ??
      input.payeeWorkspaceId;

    const primaryTransfer = await this.postStripeForm<{ id: string }>(
      '/transfers',
      {
        amount: String(input.payeeNetUnits),
        currency,
        destination: payeeDestination,
        source_transaction: input.externalReferenceId,
      },
      `release-payee:${input.idempotencyKey}`,
    );

    for (const [idx, split] of (input.royaltySplits ?? []).entries()) {
      if (split.amountUnits <= 0) continue;
      const splitDest =
        (await this.resolveConnectedAccountId?.(split.beneficiaryWorkspaceId)) ??
        split.beneficiaryWorkspaceId;
      await this.postStripeForm<{ id: string }>(
        '/transfers',
        {
          amount: String(split.amountUnits),
          currency,
          destination: splitDest,
          source_transaction: input.externalReferenceId,
        },
        `release-royalty:${input.idempotencyKey}:${idx}:${split.beneficiaryWorkspaceId}`,
      );
    }

    return { externalTransferId: primaryTransfer.id };
  }

  async refundEscrowHold(
    input: ConnectEscrowRefundParams,
  ): Promise<{ externalRefundId: string }> {
    const refund = await this.postStripeForm<{ id: string }>(
      '/refunds',
      {
        payment_intent: input.externalReferenceId,
        amount: String(input.amountUnits),
      },
      `refund:${input.idempotencyKey}`,
    );

    return { externalRefundId: refund.id };
  }
}
