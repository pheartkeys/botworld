import type {
  EscrowHoldRecord,
  EscrowHoldStatus,
  LedgerAccountBucket,
  LedgerJournalReceipt,
  LedgerPostingInput,
  LedgerPostingLine,
  PaymentRail,
} from '@botworld/shared';
import type { DbClient } from '../client.js';

export class UnbalancedJournalError extends Error {
  readonly code = 'UNBALANCED_JOURNAL' as const;

  constructor(message: string) {
    super(message);
    this.name = 'UnbalancedJournalError';
  }
}

export class InsufficientCreditsError extends Error {
  readonly code = 'INSUFFICIENT_CREDITS' as const;

  constructor(message: string) {
    super(message);
    this.name = 'InsufficientCreditsError';
  }
}

export type ConnectedOnboardingStatus = 'PENDING' | 'ENABLED' | 'RESTRICTED' | 'DISABLED';

export interface ConnectedPaymentAccountRecord {
  id: string;
  workspaceId: string;
  provider: string;
  externalAccountId: string;
  onboardingStatus: ConnectedOnboardingStatus;
  payoutsEnabled: boolean;
  chargesEnabled: boolean;
  defaultCurrency: string;
  metadataJson: Record<string, unknown>;
  createdAtMs: number;
  updatedAtMs: number;
}

export type InsertBalancedJournalInput = LedgerPostingInput & {
  escrowHoldId?: string;
};

export interface UpsertConnectedPaymentAccountInput {
  workspaceId?: string;
  provider?: string;
  externalAccountId: string;
  onboardingStatus?: ConnectedOnboardingStatus;
  payoutsEnabled?: boolean;
  chargesEnabled?: boolean;
  defaultCurrency?: string;
  metadataJson?: Record<string, unknown>;
  nowMs?: number;
}

export interface InsertEscrowHoldInput {
  payerWorkspaceId: string;
  payeeWorkspaceId: string;
  rail: PaymentRail;
  amountUnits: number;
  status?: EscrowHoldStatus;
  deliverableCode?: string;
  blueprintId?: string;
  externalReferenceId?: string;
  idempotencyKey: string;
  createdAtMs?: number;
  nowMs?: number;
}

export interface UpdateEscrowHoldStatusInput {
  id: string;
  status: EscrowHoldStatus;
  externalReferenceId?: string;
  updatedAtMs?: number;
  nowMs?: number;
}

export interface RecordProcessedWebhookEventInput {
  eventId: string;
  provider?: string;
  eventType?: string;
  workspaceId?: string | null;
  payloadJson?: Record<string, unknown>;
  receivedAtMs?: number;
  nowMs?: number;
}

interface JournalFnRow {
  journal_id: string | null;
  idempotency_key: string;
  memo: string;
  total_units: number | string;
  postings_json: LedgerPostingLine[];
  created_at_ms: number | string;
  error_message: string | null;
}

interface ConnectedPaymentAccountRow {
  id: string;
  workspace_id: string;
  provider: string;
  external_account_id: string;
  onboarding_status: ConnectedOnboardingStatus;
  payouts_enabled: boolean;
  charges_enabled: boolean;
  default_currency: string;
  metadata_json: Record<string, unknown> | null;
  created_at_ms: number | string;
  updated_at_ms: number | string;
}

interface EscrowHoldRow {
  id: string;
  payer_workspace_id: string;
  payee_workspace_id: string;
  rail: PaymentRail;
  amount_units: number | string;
  status: EscrowHoldStatus;
  deliverable_code: string | null;
  blueprint_id: string | null;
  external_reference_id: string | null;
  idempotency_key: string;
  created_at_ms: number | string;
  updated_at_ms: number | string;
}

function mapConnectedAccountRow(row: ConnectedPaymentAccountRow): ConnectedPaymentAccountRecord {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    provider: row.provider,
    externalAccountId: row.external_account_id,
    onboardingStatus: row.onboarding_status,
    payoutsEnabled: Boolean(row.payouts_enabled),
    chargesEnabled: Boolean(row.charges_enabled),
    defaultCurrency: row.default_currency,
    metadataJson: row.metadata_json ?? {},
    createdAtMs: Number(row.created_at_ms),
    updatedAtMs: Number(row.updated_at_ms),
  };
}

function mapEscrowHoldRow(row: EscrowHoldRow): EscrowHoldRecord {
  const rec: EscrowHoldRecord = {
    id: row.id,
    payerWorkspaceId: row.payer_workspace_id,
    payeeWorkspaceId: row.payee_workspace_id,
    rail: row.rail,
    amountUnits: Number(row.amount_units),
    status: row.status,
    idempotencyKey: row.idempotency_key,
    createdAtMs: Number(row.created_at_ms),
    updatedAtMs: Number(row.updated_at_ms),
  };
  if (row.deliverable_code !== null && row.deliverable_code !== undefined) {
    rec.deliverableCode = row.deliverable_code;
  }
  if (row.blueprint_id !== null && row.blueprint_id !== undefined) {
    rec.blueprintId = row.blueprint_id;
  }
  if (row.external_reference_id !== null && row.external_reference_id !== undefined) {
    rec.externalReferenceId = row.external_reference_id;
  }
  return rec;
}

function validatePostingsOrThrow(postings: LedgerPostingLine[]): number {
  if (!Array.isArray(postings) || postings.length < 2) {
    throw new UnbalancedJournalError('Journal entry requires at least 2 posting lines');
  }
  let debits = 0;
  let credits = 0;
  for (const line of postings) {
    if (!Number.isInteger(line.amountUnits) || line.amountUnits <= 0) {
      throw new UnbalancedJournalError(
        `Ledger posting amountUnits must be a positive integer (received ${line.amountUnits})`,
      );
    }
    if (line.direction === 'DEBIT') {
      debits += line.amountUnits;
    } else if (line.direction === 'CREDIT') {
      credits += line.amountUnits;
    } else {
      throw new UnbalancedJournalError(`Invalid ledger posting direction: ${String(line.direction)}`);
    }
  }
  if (debits !== credits || debits <= 0) {
    throw new UnbalancedJournalError(
      `Unbalanced double-entry journal: totalDebits (${debits}) !== totalCredits (${credits})`,
    );
  }
  return debits;
}

export const LedgerRepo = {
  async ensureSystemAndWorkspaceAccounts(
    tx: DbClient,
    workspaceId?: string,
    nowMs: number = Date.now(),
  ): Promise<void> {
    await tx.query(
      `SELECT ledger_ensure_accounts(COALESCE($1::uuid, NULLIF(current_setting('app.current_workspace_id', true), '')::uuid), $2)`,
      [workspaceId ?? null, nowMs],
    );
  },

  /**
   * Atomically validates `SUM(debits) === SUM(credits)` with positive integer `amountUnits`,
   * enforces cross-workspace debit authorization + non-negative `AVAILABLE`/`ESCROW_HELD`
   * balances (throwing `InsufficientCreditsError` on overdraft), and commits the double-entry
   * journal idempotently under `idempotencyKey`.
   */
  async insertBalancedJournal(
    tx: DbClient,
    input: InsertBalancedJournalInput,
  ): Promise<LedgerJournalReceipt> {
    validatePostingsOrThrow(input.postings);
    const nowMs = input.nowMs ?? Date.now();
    const rail = input.rail ?? 'WORKSPACE_CREDITS';

    try {
      const res = await tx.query<JournalFnRow>(
        `SELECT * FROM ledger_post_balanced_journal($1, $2, $3, $4::jsonb, $5, $6::uuid)`,
        [
          input.idempotencyKey,
          input.memo,
          rail,
          JSON.stringify(input.postings),
          nowMs,
          input.escrowHoldId ?? null,
        ],
      );
      const row = res.rows[0];
      if (!row) {
        throw new Error(`Failed to commit journal ${input.idempotencyKey}`);
      }
      if (row.error_message) {
        throw new Error(row.error_message);
      }
      if (!row.journal_id) {
        throw new Error(`Failed to commit journal ${input.idempotencyKey}`);
      }
      return {
        id: row.journal_id,
        idempotencyKey: row.idempotency_key,
        memo: row.memo,
        totalUnits: Number(row.total_units),
        postings: row.postings_json,
        createdAtMs: Number(row.created_at_ms),
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('UNBALANCED_JOURNAL')) {
        throw new UnbalancedJournalError(msg);
      }
      if (msg.includes('INSUFFICIENT_CREDITS')) {
        throw new InsufficientCreditsError(msg);
      }
      throw err;
    }
  },

  /**
   * Reads a workspace bucket balance subject to PostgreSQL `FORCE ROW LEVEL SECURITY`
   * (`0` when queried by a different workspace or unset civic context).
   */
  async getAccountBalanceUnits(
    tx: DbClient,
    workspaceId: string,
    bucket: LedgerAccountBucket,
  ): Promise<number> {
    const res = await tx.query<{ balance_units: number | string }>(
      `
        SELECT balance_units
        FROM ledger_accounts
        WHERE workspace_id = $1::uuid
          AND bucket = $2
        LIMIT 1
      `,
      [workspaceId, bucket],
    );
    const row = res.rows[0];
    return row ? Number(row.balance_units) : 0;
  },

  async upsertConnectedPaymentAccount(
    tx: DbClient,
    input: UpsertConnectedPaymentAccountInput,
  ): Promise<ConnectedPaymentAccountRecord> {
    const nowMs = input.nowMs ?? Date.now();
    const res = await tx.query<ConnectedPaymentAccountRow>(
      `
        INSERT INTO connected_payment_accounts (
          workspace_id,
          provider,
          external_account_id,
          onboarding_status,
          payouts_enabled,
          charges_enabled,
          default_currency,
          metadata_json,
          created_at_ms,
          updated_at_ms
        )
        VALUES (
          COALESCE($1::uuid, NULLIF(current_setting('app.current_workspace_id', true), '')::uuid),
          $2,
          $3,
          $4,
          $5,
          $6,
          $7,
          $8::jsonb,
          $9,
          $9
        )
        ON CONFLICT (workspace_id)
        DO UPDATE SET
          provider = EXCLUDED.provider,
          external_account_id = EXCLUDED.external_account_id,
          onboarding_status = EXCLUDED.onboarding_status,
          payouts_enabled = EXCLUDED.payouts_enabled,
          charges_enabled = EXCLUDED.charges_enabled,
          default_currency = EXCLUDED.default_currency,
          metadata_json = EXCLUDED.metadata_json,
          updated_at_ms = EXCLUDED.updated_at_ms
        RETURNING
          id,
          workspace_id,
          provider,
          external_account_id,
          onboarding_status,
          payouts_enabled,
          charges_enabled,
          default_currency,
          metadata_json,
          created_at_ms,
          updated_at_ms
      `,
      [
        input.workspaceId ?? null,
        input.provider ?? 'stripe_connect',
        input.externalAccountId,
        input.onboardingStatus ?? 'PENDING',
        input.payoutsEnabled ?? false,
        input.chargesEnabled ?? false,
        input.defaultCurrency ?? 'USD',
        JSON.stringify(input.metadataJson ?? {}),
        nowMs,
      ],
    );

    const row = res.rows[0];
    if (!row) {
      throw new Error('Failed to upsert connected payment account');
    }
    return mapConnectedAccountRow(row);
  },

  async getConnectedPaymentAccount(
    tx: DbClient,
    workspaceId?: string,
  ): Promise<ConnectedPaymentAccountRecord | null> {
    const res = await tx.query<ConnectedPaymentAccountRow>(
      `
        SELECT
          id,
          workspace_id,
          provider,
          external_account_id,
          onboarding_status,
          payouts_enabled,
          charges_enabled,
          default_currency,
          metadata_json,
          created_at_ms,
          updated_at_ms
        FROM connected_payment_accounts
        WHERE workspace_id = COALESCE($1::uuid, NULLIF(current_setting('app.current_workspace_id', true), '')::uuid)
        LIMIT 1
      `,
      [workspaceId ?? null],
    );
    const row = res.rows[0];
    return row ? mapConnectedAccountRow(row) : null;
  },

  async insertEscrowHold(
    tx: DbClient,
    input: InsertEscrowHoldInput,
  ): Promise<EscrowHoldRecord> {
    if (!Number.isInteger(input.amountUnits) || input.amountUnits <= 0) {
      throw new UnbalancedJournalError('Escrow hold amountUnits must be a positive integer');
    }
    const createdAtMs = input.createdAtMs ?? input.nowMs ?? Date.now();
    const status = input.status ?? 'HELD';

    const insertRes = await tx.query<EscrowHoldRow>(
      `
        INSERT INTO escrow_holds (
          payer_workspace_id,
          payee_workspace_id,
          rail,
          amount_units,
          status,
          deliverable_code,
          blueprint_id,
          external_reference_id,
          idempotency_key,
          created_at_ms,
          updated_at_ms
        )
        VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, $7, $8, $9, $10, $10)
        ON CONFLICT (payer_workspace_id, idempotency_key) DO NOTHING
        RETURNING
          id,
          payer_workspace_id,
          payee_workspace_id,
          rail,
          amount_units,
          status,
          deliverable_code,
          blueprint_id,
          external_reference_id,
          idempotency_key,
          created_at_ms,
          updated_at_ms
      `,
      [
        input.payerWorkspaceId,
        input.payeeWorkspaceId,
        input.rail,
        input.amountUnits,
        status,
        input.deliverableCode ?? null,
        input.blueprintId ?? null,
        input.externalReferenceId ?? null,
        input.idempotencyKey,
        createdAtMs,
      ],
    );

    const inserted = insertRes.rows[0];
    if (inserted) {
      return mapEscrowHoldRow(inserted);
    }

    const existing = await this.getEscrowHoldByIdempotencyKey(
      tx,
      input.idempotencyKey,
      input.payerWorkspaceId,
    );
    if (!existing) {
      throw new Error(`Escrow hold idempotency conflict for ${input.idempotencyKey}`);
    }
    return existing;
  },

  async getEscrowHoldById(tx: DbClient, id: string): Promise<EscrowHoldRecord | null> {
    const res = await tx.query<EscrowHoldRow>(
      `
        SELECT
          id,
          payer_workspace_id,
          payee_workspace_id,
          rail,
          amount_units,
          status,
          deliverable_code,
          blueprint_id,
          external_reference_id,
          idempotency_key,
          created_at_ms,
          updated_at_ms
        FROM escrow_holds
        WHERE id = $1::uuid
        LIMIT 1
      `,
      [id],
    );
    const row = res.rows[0];
    return row ? mapEscrowHoldRow(row) : null;
  },

  async getEscrowHoldByIdempotencyKey(
    tx: DbClient,
    idempotencyKey: string,
    payerWorkspaceId?: string,
  ): Promise<EscrowHoldRecord | null> {
    const res = await tx.query<EscrowHoldRow>(
      `
        SELECT
          id,
          payer_workspace_id,
          payee_workspace_id,
          rail,
          amount_units,
          status,
          deliverable_code,
          blueprint_id,
          external_reference_id,
          idempotency_key,
          created_at_ms,
          updated_at_ms
        FROM escrow_holds
        WHERE idempotency_key = $1
          AND ($2::uuid IS NULL OR payer_workspace_id = $2::uuid)
        ORDER BY created_at_ms DESC
        LIMIT 1
      `,
      [idempotencyKey, payerWorkspaceId ?? null],
    );
    const row = res.rows[0];
    return row ? mapEscrowHoldRow(row) : null;
  },

  async updateEscrowHoldStatus(
    tx: DbClient,
    input: UpdateEscrowHoldStatusInput,
  ): Promise<EscrowHoldRecord> {
    const updatedAtMs = input.updatedAtMs ?? input.nowMs ?? Date.now();
    const res = await tx.query<EscrowHoldRow>(
      `
        UPDATE escrow_holds
        SET
          status = $2,
          external_reference_id = COALESCE($3, external_reference_id),
          updated_at_ms = $4
        WHERE id = $1::uuid
          AND status = 'HELD'
        RETURNING
          id,
          payer_workspace_id,
          payee_workspace_id,
          rail,
          amount_units,
          status,
          deliverable_code,
          blueprint_id,
          external_reference_id,
          idempotency_key,
          created_at_ms,
          updated_at_ms
      `,
      [input.id, input.status, input.externalReferenceId ?? null, updatedAtMs],
    );

    const row = res.rows[0];
    if (!row) {
      throw new Error(`Escrow hold ${input.id} not found or inaccessible to current workspace`);
    }
    return mapEscrowHoldRow(row);
  },

  async listEscrowHolds(tx: DbClient): Promise<EscrowHoldRecord[]> {
    const res = await tx.query<EscrowHoldRow>(
      `
        SELECT
          id,
          payer_workspace_id,
          payee_workspace_id,
          rail,
          amount_units,
          status,
          deliverable_code,
          blueprint_id,
          external_reference_id,
          idempotency_key,
          created_at_ms,
          updated_at_ms
        FROM escrow_holds
        ORDER BY created_at_ms DESC, id ASC
      `,
    );
    return res.rows.map(mapEscrowHoldRow);
  },

  async recordProcessedWebhookEvent(
    tx: DbClient,
    input: string | RecordProcessedWebhookEventInput,
  ): Promise<{ processed: boolean; inserted: boolean; eventId: string }> {
    const normalized: RecordProcessedWebhookEventInput =
      typeof input === 'string' ? { eventId: input } : input;
    const provider = normalized.provider ?? 'stripe_connect';
    const receivedAtMs = normalized.receivedAtMs ?? normalized.nowMs ?? Date.now();

    const res = await tx.query<{ inserted: boolean }>(
      `
        SELECT record_processed_webhook_event($1, $2, $3::uuid, $4::jsonb, $5) AS inserted
      `,
      [
        provider,
        normalized.eventId,
        normalized.workspaceId ?? null,
        JSON.stringify(normalized.payloadJson ?? {}),
        receivedAtMs,
      ],
    );

    const inserted = Boolean(res.rows[0]?.inserted);
    return {
      processed: inserted,
      inserted,
      eventId: normalized.eventId,
    };
  },
};
