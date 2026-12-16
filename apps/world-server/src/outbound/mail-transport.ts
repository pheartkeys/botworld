import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import {
  DncRegistryService,
  InvalidEmailError,
  canonicalizeEmailAndDomain,
  tryCanonicalizeEmailAndDomain,
} from './dnc-normalizer.js';

export const MAIL_PROVIDERS = [
  'gmail_oauth',
  'imap_smtp',
  'resend',
  'postmark',
  'sandbox',
] as const;

export type MailProvider = (typeof MAIL_PROVIDERS)[number];

export const ALLOWED_SMTP_PORTS = new Set([465, 587]);

export interface MailProviderCredentials {
  accessToken?: string;
  apiKey?: string;
  serverToken?: string;
  smtpHost?: string;
  smtpPort?: number;
  smtpUser?: string;
  smtpPass?: string;
  imapHost?: string;
  imapPort?: number;
}

export interface MailSendInput {
  workspaceId: string;
  from: string;
  to: string;
  subject: string;
  body: string;
  htmlBody?: string;
  replyTo?: string;
  inReplyTo?: string;
  threadId?: string;
  sandbox?: boolean;
  credentials?: MailProviderCredentials;
}

export interface MailSendReceipt {
  provider: MailProvider;
  mode: 'LIVE' | 'SANDBOX';
  status: 'SENT';
  messageId: string;
  canonicalTo: string;
  sentAtMs: number;
}

export interface InboundMailReply {
  provider: MailProvider;
  workspaceId: string;
  externalMessageId: string;
  threadId?: string;
  inReplyTo?: string;
  fromEmail: string;
  toEmail: string;
  subject: string;
  body: string;
  receivedAtMs: number;
}

export interface MailWebhookInput {
  provider: MailProvider;
  rawBody: string;
  signatureHex?: string;
  signatureHeader?: string;
  svixId?: string;
  webhookTimestamp?: string;
  secret?: string;
}

export interface MailWebhookResult {
  provider: MailProvider;
  eventType: string;
  suppressedEmail?: string;
  ingestedReplyId?: string;
}

export interface SmtpAdapterSeam {
  sendMail(params: {
    host: string;
    port: number;
    secure: boolean;
    auth: { user: string; pass: string };
    from: string;
    to: string;
    subject: string;
    text: string;
    html?: string;
    inReplyTo?: string;
  }): Promise<{ messageId: string }>;
}

export interface ImapAdapterSeam {
  fetchReplies(params: {
    host: string;
    port: number;
    auth: { user: string; pass: string };
    workspaceId: string;
  }): Promise<InboundMailReply[]>;
}

export interface MailTransportAdapter {
  readonly provider: MailProvider;
  send(msg: MailSendInput): Promise<MailSendReceipt>;
  syncReplies(
    workspaceId: string,
    credentials?: MailProviderCredentials,
  ): Promise<InboundMailReply[]>;
}

export class MailTransportError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = 'MailTransportError';
    this.statusCode = statusCode;
    this.code = code;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class InvalidWebhookSignatureError extends MailTransportError {
  constructor(message = 'Invalid webhook HMAC signature') {
    super(401, 'INVALID_WEBHOOK_SIGNATURE', message);
    this.name = 'InvalidWebhookSignatureError';
  }
}

function extractWebhookEmailAddress(rawValue: string): string {
  const trimmed = rawValue.trim();
  const ltIdx = trimmed.lastIndexOf('<');
  const gtIdx = ltIdx !== -1 ? trimmed.indexOf('>', ltIdx + 1) : -1;
  const candidate =
    ltIdx !== -1 && gtIdx > ltIdx ? trimmed.slice(ltIdx + 1, gtIdx) : trimmed;

  try {
    return canonicalizeEmailAndDomain(candidate).email;
  } catch (err) {
    if (err instanceof InvalidEmailError) {
      throw new MailTransportError(
        400,
        'INVALID_WEBHOOK_EMAIL',
        `Bounce/complaint webhook recipient must be a valid email address: ${err.message}`,
      );
    }
    throw err;
  }
}

function normalizeRecipient(rawTo: string): string {
  const parts = tryCanonicalizeEmailAndDomain(rawTo);
  if (!parts) {
    throw new MailTransportError(
      400,
      'INVALID_RECIPIENT_EMAIL',
      `Invalid recipient email "${rawTo}"`,
    );
  }
  return parts.email;
}

function buildRfc2822Base64Url(msg: MailSendInput, canonicalTo: string): string {
  const cleanSubject = msg.subject.replace(/[\r\n]+/g, ' ').trim();
  const cleanFrom = msg.from.replace(/[\r\n]+/g, '').trim();
  const lines = [
    `From: ${cleanFrom}`,
    `To: ${canonicalTo}`,
    `Subject: ${cleanSubject}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
  ];
  if (msg.inReplyTo) {
    lines.push(`In-Reply-To: ${msg.inReplyTo.replace(/[\r\n]+/g, '')}`);
  }
  lines.push('', msg.body);
  return Buffer.from(lines.join('\r\n'), 'utf8').toString('base64url');
}

export class SandboxMailTransport implements MailTransportAdapter {
  readonly provider: MailProvider;
  private readonly sentMessages = new Map<string, MailSendReceipt[]>();
  private readonly inboundQueue = new Map<string, InboundMailReply[]>();
  private readonly nowMs: () => number;

  constructor(
    provider: MailProvider = 'sandbox',
    nowMs: () => number = Date.now,
  ) {
    this.provider = provider;
    this.nowMs = nowMs;
  }

  async send(msg: MailSendInput): Promise<MailSendReceipt> {
    const canonicalTo = normalizeRecipient(msg.to);
    const receipt: MailSendReceipt = {
      provider: this.provider,
      mode: 'SANDBOX',
      status: 'SENT',
      messageId: `${this.provider}-sbx-${randomUUID()}`,
      canonicalTo,
      sentAtMs: this.nowMs(),
    };
    const bucket = this.sentMessages.get(msg.workspaceId) ?? [];
    bucket.push(receipt);
    this.sentMessages.set(msg.workspaceId, bucket);
    return receipt;
  }

  injectInboundReply(reply: InboundMailReply): void {
    const bucket = this.inboundQueue.get(reply.workspaceId) ?? [];
    bucket.push(reply);
    this.inboundQueue.set(reply.workspaceId, bucket);
  }

  async syncReplies(workspaceId: string): Promise<InboundMailReply[]> {
    const bucket = this.inboundQueue.get(workspaceId) ?? [];
    this.inboundQueue.set(workspaceId, []);
    return bucket;
  }

  listSent(workspaceId: string): MailSendReceipt[] {
    return [...(this.sentMessages.get(workspaceId) ?? [])];
  }
}

export class GmailOAuthTransport implements MailTransportAdapter {
  readonly provider = 'gmail_oauth' as const;
  private readonly fetchImpl: typeof fetch;
  private readonly sandboxFallback: SandboxMailTransport;
  private readonly nowMs: () => number;

  constructor(deps: { fetchImpl?: typeof fetch; nowMs?: () => number } = {}) {
    this.fetchImpl = deps.fetchImpl ?? fetch;
    this.nowMs = deps.nowMs ?? Date.now;
    this.sandboxFallback = new SandboxMailTransport('gmail_oauth', this.nowMs);
  }

  async send(msg: MailSendInput): Promise<MailSendReceipt> {
    if (msg.sandbox) {
      return this.sandboxFallback.send(msg);
    }
    const token = msg.credentials?.accessToken?.trim();
    if (!token) {
      throw new MailTransportError(
        401,
        'GMAIL_OAUTH_TOKEN_REQUIRED',
        'Gmail OAuth accessToken is required for live send',
      );
    }

    const canonicalTo = normalizeRecipient(msg.to);
    const raw = buildRfc2822Base64Url(msg, canonicalTo);
    const res = await this.fetchImpl(
      'https://gmail.googleapis.com/gmail/v1/users/me/messages/send',
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          raw,
          ...(msg.threadId ? { threadId: msg.threadId } : {}),
        }),
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (!res.ok) {
      throw new MailTransportError(
        502,
        'GMAIL_SEND_FAILED',
        `Gmail API send failed with HTTP ${res.status}`,
      );
    }
    const data = (await res.json()) as { id?: string };
    return {
      provider: this.provider,
      mode: 'LIVE',
      status: 'SENT',
      messageId: data.id ?? `gmail-${randomUUID()}`,
      canonicalTo,
      sentAtMs: this.nowMs(),
    };
  }

  async syncReplies(
    workspaceId: string,
    credentials?: MailProviderCredentials,
  ): Promise<InboundMailReply[]> {
    const token = credentials?.accessToken?.trim();
    if (!token) {
      return this.sandboxFallback.syncReplies(workspaceId);
    }
    const res = await this.fetchImpl(
      'https://gmail.googleapis.com/gmail/v1/users/me/messages?q=in%3Ainbox&maxResults=20',
      {
        method: 'GET',
        headers: { authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (!res.ok) {
      throw new MailTransportError(
        502,
        'GMAIL_SYNC_FAILED',
        `Gmail API sync failed with HTTP ${res.status}`,
      );
    }
    const listData = (await res.json()) as {
      messages?: Array<{ id: string; threadId?: string }>;
    };
    const replies: InboundMailReply[] = [];
    for (const item of listData.messages ?? []) {
      const msgRes = await this.fetchImpl(
        `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(item.id)}?format=metadata`,
        {
          method: 'GET',
          headers: { authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(10_000),
        },
      );
      if (!msgRes.ok) continue;
      const msgJson = (await msgRes.json()) as {
        id: string;
        threadId?: string;
        snippet?: string;
        payload?: { headers?: Array<{ name: string; value: string }> };
      };
      const hdrs = new Map<string, string>();
      for (const h of msgJson.payload?.headers ?? []) {
        hdrs.set(h.name.toLowerCase(), h.value);
      }
      replies.push({
        provider: this.provider,
        workspaceId,
        externalMessageId: msgJson.id,
        threadId: msgJson.threadId,
        inReplyTo: hdrs.get('in-reply-to'),
        fromEmail: hdrs.get('from') ?? '',
        toEmail: hdrs.get('to') ?? '',
        subject: hdrs.get('subject') ?? '',
        body: msgJson.snippet ?? '',
        receivedAtMs: this.nowMs(),
      });
    }
    return replies;
  }
}

/**
 * Authenticated IMAP/SMTP transport seam restricting outbound submission
 * strictly to authenticated ports 587 (STARTTLS) and 465 (SMTPS).
 */
export class ImapSmtpTransport implements MailTransportAdapter {
  readonly provider = 'imap_smtp' as const;
  private readonly smtpSeam?: SmtpAdapterSeam;
  private readonly imapSeam?: ImapAdapterSeam;
  private readonly sandboxFallback: SandboxMailTransport;
  private readonly nowMs: () => number;

  constructor(
    deps: {
      smtpSeam?: SmtpAdapterSeam;
      imapSeam?: ImapAdapterSeam;
      nowMs?: () => number;
    } = {},
  ) {
    this.smtpSeam = deps.smtpSeam;
    this.imapSeam = deps.imapSeam;
    this.nowMs = deps.nowMs ?? Date.now;
    this.sandboxFallback = new SandboxMailTransport('imap_smtp', this.nowMs);
  }

  async send(msg: MailSendInput): Promise<MailSendReceipt> {
    if (msg.sandbox) {
      return this.sandboxFallback.send(msg);
    }

    const creds = msg.credentials;
    const port = creds?.smtpPort ?? 587;
    if (!ALLOWED_SMTP_PORTS.has(port)) {
      throw new MailTransportError(
        400,
        'INVALID_SMTP_PORT',
        `SMTP port ${port} is forbidden; only authenticated TLS/STARTTLS ports 465 and 587 are allowed`,
      );
    }

    if (
      !creds?.smtpHost?.trim() ||
      !creds.smtpUser?.trim() ||
      !creds.smtpPass?.trim()
    ) {
      throw new MailTransportError(
        401,
        'SMTP_CREDENTIALS_REQUIRED',
        'Authenticated SMTP host, user, and password are required',
      );
    }

    if (!this.smtpSeam) {
      throw new MailTransportError(
        501,
        'SMTP_ADAPTER_NOT_CONFIGURED',
        'Live SMTP adapter seam is not wired',
      );
    }

    const canonicalTo = normalizeRecipient(msg.to);
    const result = await this.smtpSeam.sendMail({
      host: creds.smtpHost.trim(),
      port,
      secure: port === 465,
      auth: { user: creds.smtpUser.trim(), pass: creds.smtpPass },
      from: msg.from,
      to: canonicalTo,
      subject: msg.subject,
      text: msg.body,
      ...(msg.htmlBody ? { html: msg.htmlBody } : {}),
      ...(msg.inReplyTo ? { inReplyTo: msg.inReplyTo } : {}),
    });

    return {
      provider: this.provider,
      mode: 'LIVE',
      status: 'SENT',
      messageId: result.messageId,
      canonicalTo,
      sentAtMs: this.nowMs(),
    };
  }

  async syncReplies(
    workspaceId: string,
    credentials?: MailProviderCredentials,
  ): Promise<InboundMailReply[]> {
    if (!this.imapSeam || !credentials?.imapHost || !credentials.smtpUser || !credentials.smtpPass) {
      return this.sandboxFallback.syncReplies(workspaceId);
    }
    return this.imapSeam.fetchReplies({
      host: credentials.imapHost.trim(),
      port: credentials.imapPort ?? 993,
      auth: { user: credentials.smtpUser.trim(), pass: credentials.smtpPass },
      workspaceId,
    });
  }
}

export class ResendTransport implements MailTransportAdapter {
  readonly provider = 'resend' as const;
  private readonly fetchImpl: typeof fetch;
  private readonly sandboxFallback: SandboxMailTransport;
  private readonly nowMs: () => number;

  constructor(deps: { fetchImpl?: typeof fetch; nowMs?: () => number } = {}) {
    this.fetchImpl = deps.fetchImpl ?? fetch;
    this.nowMs = deps.nowMs ?? Date.now;
    this.sandboxFallback = new SandboxMailTransport('resend', this.nowMs);
  }

  async send(msg: MailSendInput): Promise<MailSendReceipt> {
    if (msg.sandbox) {
      return this.sandboxFallback.send(msg);
    }
    const apiKey = msg.credentials?.apiKey?.trim();
    if (!apiKey) {
      throw new MailTransportError(
        401,
        'RESEND_API_KEY_REQUIRED',
        'Resend API key is required for live send',
      );
    }

    const canonicalTo = normalizeRecipient(msg.to);
    const res = await this.fetchImpl('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${apiKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        from: msg.from,
        to: [canonicalTo],
        subject: msg.subject,
        text: msg.body,
        ...(msg.htmlBody ? { html: msg.htmlBody } : {}),
        ...(msg.replyTo ? { reply_to: msg.replyTo } : {}),
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      throw new MailTransportError(
        502,
        'RESEND_SEND_FAILED',
        `Resend API failed with HTTP ${res.status}`,
      );
    }
    const data = (await res.json()) as { id?: string };
    return {
      provider: this.provider,
      mode: 'LIVE',
      status: 'SENT',
      messageId: data.id ?? `resend-${randomUUID()}`,
      canonicalTo,
      sentAtMs: this.nowMs(),
    };
  }

  async syncReplies(workspaceId: string): Promise<InboundMailReply[]> {
    return this.sandboxFallback.syncReplies(workspaceId);
  }
}

export class PostmarkTransport implements MailTransportAdapter {
  readonly provider = 'postmark' as const;
  private readonly fetchImpl: typeof fetch;
  private readonly sandboxFallback: SandboxMailTransport;
  private readonly nowMs: () => number;

  constructor(deps: { fetchImpl?: typeof fetch; nowMs?: () => number } = {}) {
    this.fetchImpl = deps.fetchImpl ?? fetch;
    this.nowMs = deps.nowMs ?? Date.now;
    this.sandboxFallback = new SandboxMailTransport('postmark', this.nowMs);
  }

  async send(msg: MailSendInput): Promise<MailSendReceipt> {
    if (msg.sandbox) {
      return this.sandboxFallback.send(msg);
    }
    const serverToken =
      msg.credentials?.serverToken?.trim() ?? msg.credentials?.apiKey?.trim();
    if (!serverToken) {
      throw new MailTransportError(
        401,
        'POSTMARK_TOKEN_REQUIRED',
        'Postmark Server Token is required for live send',
      );
    }

    const canonicalTo = normalizeRecipient(msg.to);
    const res = await this.fetchImpl('https://api.postmarkapp.com/email', {
      method: 'POST',
      headers: {
        'x-postmark-server-token': serverToken,
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify({
        From: msg.from,
        To: canonicalTo,
        Subject: msg.subject,
        TextBody: msg.body,
        ...(msg.htmlBody ? { HtmlBody: msg.htmlBody } : {}),
        ...(msg.replyTo ? { ReplyTo: msg.replyTo } : {}),
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      throw new MailTransportError(
        502,
        'POSTMARK_SEND_FAILED',
        `Postmark API failed with HTTP ${res.status}`,
      );
    }
    const data = (await res.json()) as { MessageID?: string };
    return {
      provider: this.provider,
      mode: 'LIVE',
      status: 'SENT',
      messageId: data.MessageID ?? `postmark-${randomUUID()}`,
      canonicalTo,
      sentAtMs: this.nowMs(),
    };
  }

  async syncReplies(workspaceId: string): Promise<InboundMailReply[]> {
    return this.sandboxFallback.syncReplies(workspaceId);
  }
}

export interface MailTransportRegistryDeps {
  dnc: DncRegistryService;
  inbox?: {
    ingestMailReply(msg: InboundMailReply): Promise<void>;
  };
  webhookSecret?: string;
  nowMs?: () => number;
}

function timingSafeHexDigestMatch(
  providedHex: string,
  expectedDigest: Buffer,
): boolean {
  const cleanHex = providedHex.replace(/^sha256=/i, '').trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(cleanHex)) {
    return false;
  }
  const providedBuf = Buffer.from(cleanHex, 'hex');
  if (providedBuf.length !== expectedDigest.length) {
    return false;
  }
  return timingSafeEqual(providedBuf, expectedDigest);
}

function verifySvixSignature(
  rawBody: string,
  signatureHeader: string,
  svixId: string,
  timestamp: string,
  secret: string,
): boolean {
  const rawKey = secret.startsWith('whsec_') ? secret.slice(6) : secret;
  const keyBytes = secret.startsWith('whsec_')
    ? Buffer.from(rawKey, 'base64')
    : Buffer.from(rawKey, 'utf8');
  const signedPayload = `${svixId}.${timestamp}.${rawBody}`;
  const expectedBase64 = createHmac('sha256', keyBytes)
    .update(signedPayload)
    .digest('base64');
  const expectedBuf = Buffer.from(expectedBase64, 'utf8');

  for (const part of signatureHeader.split(/\s+/)) {
    const [version, sig] = part.split(',');
    if (version !== 'v1' || !sig) continue;
    const providedBuf = Buffer.from(sig, 'utf8');
    if (
      providedBuf.length === expectedBuf.length &&
      timingSafeEqual(providedBuf, expectedBuf)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Registry of all 5 multi-provider mail transports plus HMAC-SHA256 verified
 * bounce/complaint-to-DNC and inbound reply webhook ingestion.
 */
export class MailTransportRegistry {
  private readonly adapters = new Map<MailProvider, MailTransportAdapter>();
  private readonly dnc: DncRegistryService;
  private readonly inbox?: {
    ingestMailReply(msg: InboundMailReply): Promise<void>;
  };
  private readonly webhookSecret?: string;
  private readonly nowMs: () => number;

  constructor(deps: MailTransportRegistryDeps) {
    this.dnc = deps.dnc;
    this.inbox = deps.inbox;
    this.webhookSecret = deps.webhookSecret;
    this.nowMs = deps.nowMs ?? Date.now;
  }

  register(adapter: MailTransportAdapter): void {
    this.adapters.set(adapter.provider, adapter);
  }

  get(provider: MailProvider): MailTransportAdapter {
    const adapter = this.adapters.get(provider);
    if (!adapter) {
      throw new MailTransportError(
        400,
        'UNKNOWN_MAIL_PROVIDER',
        `Mail provider "${provider}" is not registered`,
      );
    }
    return adapter;
  }

  listProviders(): MailProvider[] {
    return Array.from(this.adapters.keys());
  }

  async send(
    provider: MailProvider,
    msg: MailSendInput,
  ): Promise<MailSendReceipt> {
    if (this.dnc.isSuppressed(msg.workspaceId, msg.to).suppressed) {
      throw new MailTransportError(
        422,
        'DNC_MATCH',
        'Recipient is suppressed on workspace DNC registry',
      );
    }
    return this.get(provider).send(msg);
  }

  async syncReplies(
    provider: MailProvider,
    workspaceId: string,
    credentials?: MailProviderCredentials,
  ): Promise<InboundMailReply[]> {
    const replies = await this.get(provider).syncReplies(
      workspaceId,
      credentials,
    );
    if (this.inbox) {
      for (const reply of replies) {
        await this.inbox.ingestMailReply(reply);
      }
    }
    return replies;
  }

  async handleWebhook(input: MailWebhookInput): Promise<MailWebhookResult> {
    const secret = input.secret ?? this.webhookSecret;
    if (!secret) {
      throw new InvalidWebhookSignatureError(
        'Webhook signing secret is not configured',
      );
    }
    const expectedDigest = createHmac('sha256', secret)
      .update(input.rawBody)
      .digest();

    const hexCandidate = input.signatureHex ?? input.signatureHeader ?? '';
    const hexOk = hexCandidate
      ? timingSafeHexDigestMatch(hexCandidate, expectedDigest)
      : false;
    const svixOk =
      !hexOk &&
      Boolean(input.signatureHeader && input.svixId && input.webhookTimestamp)
        ? verifySvixSignature(
            input.rawBody,
            input.signatureHeader!,
            input.svixId!,
            input.webhookTimestamp!,
            secret,
          )
        : false;

    if (!hexOk && !svixOk) {
      throw new InvalidWebhookSignatureError(
        'Webhook HMAC signature verification failed',
      );
    }

    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(input.rawBody) as Record<string, unknown>;
    } catch {
      throw new MailTransportError(
        400,
        'INVALID_WEBHOOK_PAYLOAD',
        'Webhook body must be valid JSON',
      );
    }

    const dataObj =
      payload.data && typeof payload.data === 'object'
        ? (payload.data as Record<string, unknown>)
        : undefined;
    const metadataObj =
      payload.Metadata && typeof payload.Metadata === 'object'
        ? (payload.Metadata as Record<string, unknown>)
        : undefined;

    const rawWorkspaceId =
      payload.workspaceId ??
      dataObj?.workspaceId ??
      metadataObj?.workspaceId;
    const workspaceId =
      typeof rawWorkspaceId === 'string' && rawWorkspaceId.trim().length > 0
        ? rawWorkspaceId.trim()
        : typeof rawWorkspaceId === 'number'
          ? String(rawWorkspaceId)
          : 'default';

    const eventType = String(
      payload.type ?? payload.RecordType ?? 'unknown',
    ).trim();

    // Bounce / Spam complaint -> NFKC+IDNA DNC suppression
    const rawBounceType = String(
      payload.bounceType ??
        payload.bounce_type ??
        payload.Type ??
        (dataObj?.bounce as { type?: string } | undefined)?.type ??
        dataObj?.bounceType ??
        '',
    )
      .trim()
      .toLowerCase();

    const rawTargetEmail =
      (typeof payload.email === 'string' && payload.email) ||
      (typeof payload.Email === 'string' && payload.Email) ||
      (typeof dataObj?.email === 'string' && dataObj.email) ||
      (Array.isArray(dataObj?.to) && typeof dataObj.to[0] === 'string'
        ? dataObj.to[0]
        : '');

    const isComplaint =
      eventType === 'email.complained' || eventType === 'SpamComplaint';
    const isHardBounce =
      (eventType === 'email.bounced' &&
        (rawBounceType === '' ||
          rawBounceType === 'hard' ||
          rawBounceType === 'permanent')) ||
      (eventType === 'Bounce' &&
        (rawBounceType === '' ||
          rawBounceType === 'hardbounce' ||
          rawBounceType === 'hard' ||
          rawBounceType === 'permanent'));

    if (isComplaint || isHardBounce) {
      if (!rawTargetEmail.trim()) {
        throw new MailTransportError(
          400,
          'INVALID_WEBHOOK_EMAIL',
          'Bounce/complaint webhook payload is missing recipient email address',
        );
      }
      const validatedEmail = extractWebhookEmailAddress(rawTargetEmail);
      const suppression = this.dnc.addSuppression({
        workspaceId,
        emailOrDomain: validatedEmail,
        reason: isComplaint ? 'SPAM_COMPLAINT' : 'HARD_BOUNCE',
        nowMs: this.nowMs(),
      });
      return {
        provider: input.provider,
        eventType,
        suppressedEmail: suppression.canonicalValue,
      };
    }

    if (
      (eventType === 'email.replied' || eventType === 'Inbound') &&
      this.inbox
    ) {
      const externalMessageId = String(
        payload.messageId ?? payload.MessageID ?? randomUUID(),
      );
      await this.inbox.ingestMailReply({
        provider: input.provider,
        workspaceId,
        externalMessageId,
        threadId:
          typeof payload.threadId === 'string' ? payload.threadId : undefined,
        inReplyTo:
          typeof payload.inReplyTo === 'string' ? payload.inReplyTo : undefined,
        fromEmail: String(payload.from ?? payload.From ?? rawTargetEmail ?? ''),
        toEmail: String(payload.to ?? payload.To ?? ''),
        subject: String(payload.subject ?? payload.Subject ?? ''),
        body: String(payload.body ?? payload.TextBody ?? ''),
        receivedAtMs: this.nowMs(),
      });
      return {
        provider: input.provider,
        eventType,
        ingestedReplyId: externalMessageId,
      };
    }

    return {
      provider: input.provider,
      eventType,
    };
  }

  async handleBounceOrComplaintWebhook(
    input: MailWebhookInput,
  ): Promise<MailWebhookResult> {
    return this.handleWebhook(input);
  }
}

export function createDefaultMailRegistry(deps: {
  dnc: DncRegistryService;
  inbox?: { ingestMailReply(msg: InboundMailReply): Promise<void> };
  webhookSecret?: string;
  fetchImpl?: typeof fetch;
  smtpSeam?: SmtpAdapterSeam;
  imapSeam?: ImapAdapterSeam;
  nowMs?: () => number;
}): MailTransportRegistry {
  const registry = new MailTransportRegistry({
    dnc: deps.dnc,
    inbox: deps.inbox,
    webhookSecret: deps.webhookSecret,
    nowMs: deps.nowMs,
  });
  registry.register(
    new GmailOAuthTransport({ fetchImpl: deps.fetchImpl, nowMs: deps.nowMs }),
  );
  registry.register(
    new ImapSmtpTransport({
      smtpSeam: deps.smtpSeam,
      imapSeam: deps.imapSeam,
      nowMs: deps.nowMs,
    }),
  );
  registry.register(
    new ResendTransport({ fetchImpl: deps.fetchImpl, nowMs: deps.nowMs }),
  );
  registry.register(
    new PostmarkTransport({ fetchImpl: deps.fetchImpl, nowMs: deps.nowMs }),
  );
  registry.register(new SandboxMailTransport('sandbox', deps.nowMs));
  return registry;
}
