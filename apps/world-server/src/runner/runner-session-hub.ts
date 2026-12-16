import { createPublicKey, randomBytes, verify, type KeyObject } from 'node:crypto';
import {
  RunnerProviderSchema,
  type RunnerJobRequest,
  type RunnerJobResult,
  type RunnerProvider,
} from '@botworld/shared';

const DEFAULT_CHALLENGE_TTL_MS = 60_000;
const DEFAULT_MAX_PENDING_CHALLENGES = 4_096;
const ED25519_SIGNATURE_BYTE_LENGTH = 64;

export interface RegisterRunnerPublicKeyInput {
  runnerId: string;
  workspaceId: string;
  publicKeyPem: string;
}

export interface AuthenticateRunnerHandshakeInput {
  runnerId: string;
  workspaceId: string;
  nonce: string;
  signatureBase64: string;
  capabilities: RunnerProvider[];
  sendJob: (req: RunnerJobRequest) => Promise<RunnerJobResult>;
  onEvict?: (reason: string) => void;
}

export interface ActiveRunnerSession {
  readonly runnerId: string;
  readonly workspaceId: string;
  readonly capabilities: readonly RunnerProvider[];
  readonly connectedAtMs: number;
  readonly sendJob: (req: RunnerJobRequest) => Promise<RunnerJobResult>;
  readonly onEvict?: (reason: string) => void;
}

interface RegisteredRunnerKey {
  readonly runnerId: string;
  readonly workspaceId: string;
  readonly publicKeyPem: string;
  readonly publicKey: KeyObject;
}

interface PendingChallengeRecord {
  readonly runnerId: string;
  readonly nonce: string;
  readonly issuedAtMs: number;
}

export interface RunnerSessionHubOptions {
  nowMs?: () => number;
  challengeTtlMs?: number;
  maxPendingChallenges?: number;
}

function assertNonEmptyTrimmed(value: string, fieldName: string): string {
  const trimmed = value.trim();
  if (!trimmed) {
    throw new Error(`${fieldName} must be a non-empty string`);
  }
  if (trimmed.includes('\0')) {
    throw new Error(`${fieldName} must not contain null bytes`);
  }
  return trimmed;
}

function makeChallengeKey(runnerId: string, nonce: string): string {
  return `${runnerId}\0${nonce}`;
}

/**
 * Manages Ed25519 public-key registration, single-use challenge nonces, and active
 * tenant-scoped WebSocket sessions for paired `@botworld/runner` daemons.
 */
export class RunnerSessionHub {
  private readonly registeredKeys = new Map<string, RegisteredRunnerKey>();
  private readonly pendingChallenges = new Map<string, PendingChallengeRecord>();
  private readonly activeSessions = new Map<string, ActiveRunnerSession>();
  private readonly nowMs: () => number;
  private readonly challengeTtlMs: number;
  private readonly maxPendingChallenges: number;

  constructor(options: RunnerSessionHubOptions = {}) {
    this.nowMs = options.nowMs ?? Date.now;
    this.challengeTtlMs = options.challengeTtlMs ?? DEFAULT_CHALLENGE_TTL_MS;
    this.maxPendingChallenges = options.maxPendingChallenges ?? DEFAULT_MAX_PENDING_CHALLENGES;
  }

  registerRunnerPublicKey(input: RegisterRunnerPublicKeyInput): void {
    const runnerId = assertNonEmptyTrimmed(input.runnerId, 'runnerId');
    const workspaceId = assertNonEmptyTrimmed(input.workspaceId, 'workspaceId');
    const publicKeyPem = input.publicKeyPem.trim();
    if (!publicKeyPem) {
      throw new Error('publicKeyPem must be a non-empty string');
    }

    const publicKey = createPublicKey(publicKeyPem);
    if (publicKey.asymmetricKeyType !== 'ed25519') {
      throw new Error(
        `Runner "${runnerId}" publicKeyPem must be an Ed25519 key (received ${String(publicKey.asymmetricKeyType)})`,
      );
    }

    const previous = this.registeredKeys.get(runnerId);
    const registrationChanged =
      previous !== undefined &&
      (previous.publicKeyPem !== publicKeyPem || previous.workspaceId !== workspaceId);

    if (registrationChanged) {
      for (const [challengeKey, record] of this.pendingChallenges.entries()) {
        if (record.runnerId === runnerId) {
          this.pendingChallenges.delete(challengeKey);
        }
      }
      const evictionReason =
        previous.workspaceId !== workspaceId
          ? 'RUNNER_WORKSPACE_REASSIGNED'
          : 'RUNNER_KEY_ROTATED';
      this.evictActiveSession(runnerId, evictionReason);
    }

    this.registeredKeys.set(runnerId, {
      runnerId,
      workspaceId,
      publicKeyPem,
      publicKey,
    });
  }

  issueChallenge(runnerId: string): string {
    const trimmedRunnerId = assertNonEmptyTrimmed(runnerId, 'runnerId');
    const now = this.nowMs();
    this.pruneChallenges(now);

    const nonce = randomBytes(32).toString('base64url');
    const challengeKey = makeChallengeKey(trimmedRunnerId, nonce);
    this.pendingChallenges.set(challengeKey, {
      runnerId: trimmedRunnerId,
      nonce,
      issuedAtMs: now,
    });
    return nonce;
  }

  authenticateHandshake(input: AuthenticateRunnerHandshakeInput): boolean {
    const runnerId = input.runnerId?.trim() ?? '';
    const workspaceId = input.workspaceId?.trim() ?? '';
    const nonce = input.nonce?.trim() ?? '';
    const signatureBase64 = input.signatureBase64?.trim() ?? '';

    if (
      !runnerId ||
      !workspaceId ||
      !nonce ||
      !signatureBase64 ||
      runnerId.includes('\0') ||
      workspaceId.includes('\0') ||
      nonce.includes('\0')
    ) {
      return false;
    }

    // Atomically consume single-use challenge nonce first to guarantee replay immunity
    const challengeKey = makeChallengeKey(runnerId, nonce);
    const challenge = this.pendingChallenges.get(challengeKey);
    this.pendingChallenges.delete(challengeKey);

    if (!challenge) {
      return false;
    }

    const now = this.nowMs();
    if (now - challenge.issuedAtMs > this.challengeTtlMs) {
      return false;
    }

    const registered = this.registeredKeys.get(runnerId);
    if (!registered) {
      return false;
    }

    if (registered.workspaceId !== workspaceId) {
      return false;
    }

    const parsedCapabilities: RunnerProvider[] = [];
    for (const cap of input.capabilities) {
      const parsed = RunnerProviderSchema.safeParse(cap);
      if (!parsed.success) {
        return false;
      }
      if (!parsedCapabilities.includes(parsed.data)) {
        parsedCapabilities.push(parsed.data);
      }
    }

    try {
      const signatureBuf = Buffer.from(signatureBase64, 'base64');
      if (signatureBuf.byteLength !== ED25519_SIGNATURE_BYTE_LENGTH) {
        return false;
      }
      const verified = verify(
        null,
        Buffer.from(nonce, 'utf8'),
        registered.publicKey,
        signatureBuf,
      );
      if (!verified) {
        return false;
      }
    } catch {
      return false;
    }

    const existing = this.activeSessions.get(runnerId);
    this.activeSessions.set(runnerId, {
      runnerId,
      workspaceId,
      capabilities: parsedCapabilities,
      connectedAtMs: now,
      sendJob: input.sendJob,
      onEvict: input.onEvict,
    });

    if (existing?.onEvict && existing.onEvict !== input.onEvict) {
      try {
        existing.onEvict('RUNNER_SESSION_SUPERSEDED');
      } catch {
        // Ignore stale session teardown errors
      }
    }

    return true;
  }

  disconnectRunner(runnerId: string): void {
    const trimmed = runnerId.trim();
    if (!trimmed) {
      return;
    }
    this.activeSessions.delete(trimmed);
  }

  isRunnerConnected(runnerId: string): boolean {
    return this.activeSessions.has(runnerId.trim());
  }

  isRegisteredRunner(runnerId: string): boolean {
    return this.registeredKeys.has(runnerId.trim());
  }

  getActiveRunnersForWorkspace(
    workspaceId: string,
    provider?: RunnerProvider,
  ): ActiveRunnerSession[] {
    const trimmedWorkspaceId = workspaceId.trim();
    if (!trimmedWorkspaceId) {
      return [];
    }

    const matches: ActiveRunnerSession[] = [];
    for (const session of this.activeSessions.values()) {
      if (session.workspaceId !== trimmedWorkspaceId) {
        continue;
      }
      if (provider && !session.capabilities.includes(provider)) {
        continue;
      }
      matches.push(session);
    }
    return matches;
  }

  private evictActiveSession(runnerId: string, reason: string): void {
    const existing = this.activeSessions.get(runnerId);
    if (!existing) {
      return;
    }
    this.activeSessions.delete(runnerId);
    try {
      existing.onEvict?.(reason);
    } catch {
      // Ignore socket close callback errors
    }
  }

  private pruneChallenges(nowMs: number): void {
    for (const [key, record] of this.pendingChallenges.entries()) {
      if (nowMs - record.issuedAtMs > this.challengeTtlMs) {
        this.pendingChallenges.delete(key);
      }
    }
    while (this.pendingChallenges.size >= this.maxPendingChallenges) {
      const oldestKey = this.pendingChallenges.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      this.pendingChallenges.delete(oldestKey);
    }
  }
}
