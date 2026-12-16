import {
  InsufficientCreditsError,
  LedgerRepo,
  UnbalancedJournalError,
  type DbClient,
} from '@botworld/db';
import type {
  EscrowHoldRecord,
  LedgerJournalReceipt,
  LedgerPostingLine,
  PaymentRail,
} from '@botworld/shared';
import type { ConnectPaymentAdapter } from './connect-adapters.js';

export { InsufficientCreditsError, UnbalancedJournalError };

export class StripeConnectDisabledError extends Error {
  override readonly name = 'StripeConnectDisabledError';
  readonly statusCode = 403 as const;
  readonly code = 'STRIPE_CONNECT_ESCROW_DISABLED' as const;

  constructor(
    message = 'STRIPE_CONNECT_FIAT escrow rail is disabled (ENABLE_STRIPE_CONNECT_ESCROW is false).',
  ) {
    super(message);
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class InvalidWebhookSignatureError extends Error {
  override readonly name = 'InvalidWebhookSignatureError';
  readonly statusCode = 400 as const;
  readonly code = 'INVALID_WEBHOOK_SIGNATURE' as const;

  constructor(message: string) {
    super(message);
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class EscrowStateError extends Error {
  override readonly name = 'EscrowStateError';
  readonly statusCode: 404 | 409;
  readonly code: 'ESCROW_HOLD_NOT_FOUND' | 'ESCROW_HOLD_CONFLICT';

  constructor(
    statusCode: 404 | 409,
    code: 'ESCROW_HOLD_NOT_FOUND' | 'ESCROW_HOLD_CONFLICT',
    message: string,
  ) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export interface SettlementLedgerServiceOptions {
  enableStripeConnectEscrow?: boolean;
  connectAdapter?: ConnectPaymentAdapter;
}

export interface MintWorkspaceCreditsInput {
  workspaceId: string;
  amountUnits: number;
  idempotencyKey: string;
  memo: string;
  nowMs: number;
}

export interface HoldEscrowInput {
  payerWorkspaceId: string;
  payeeWorkspaceId: string;
  rail: PaymentRail;
  amountUnits: number;
  deliverableCode?: string;
  blueprintId?: string;
  idempotencyKey: string;
  nowMs: number;
}

export interface RoyaltySplitInput {
  beneficiaryWorkspaceId: string;
  amountUnits: number;
}

export interface ReleaseEscrowInput {
  escrowHoldId: string;
  royaltySplits?: RoyaltySplitInput[];
  idempotencyKey: string;
  nowMs: number;
}

export interface RefundEscrowInput {
  escrowHoldId: string;
  idempotencyKey: string;
  nowMs: number;
}

interface SettledJournalRow {
  settled_journal_id: string | null;
  journal_id: string | null;
  idempotency_key: string | null;
  memo: string | null;
  total_units: number | string | null;
  postings_json: LedgerPostingLine[] | null;
  created_at_ms: number | string | null;
}

function assertPositiveIntegerUnits(amountUnits: number, label: string): void {
  if (!Number.isInteger(amountUnits) || amountUnits <= 0) {
    throw new UnbalancedJournalError(
      `${label} must be a positive integer (received ${String(amountUnits)})`,
    );
  }
}

async function lookupMatchingSettledJournal(
  tx: DbClient,
  holdId: string,
  namespacedIdempotencyKey: string,
): Promise<LedgerJournalReceipt | null> {
  const res = await tx.query<SettledJournalRow>(
    `
      SELECT
        eh.settled_journal_id,
        j.id AS journal_id,
        j.idempotency_key,
        j.memo,
        j.total_units,
        j.postings_json,
        j.created_at_ms
      FROM escrow_holds eh
      LEFT JOIN ledger_journals j
        ON j.id = eh.settled_journal_id
       AND j.idempotency_key = $2
      WHERE eh.id = $1::uuid
      LIMIT 1
    `,
    [holdId, namespacedIdempotencyKey],
  );

  const row = res.rows[0];
  if (
    !row ||
    !row.settled_journal_id ||
    !row.journal_id ||
    row.journal_id !== row.settled_journal_id ||
    row.idempotency_key !== namespacedIdempotencyKey ||
    !row.memo ||
    row.total_units === null ||
    !Array.isArray(row.postings_json) ||
    row.created_at_ms === null
  ) {
    return null;
  }

  return {
    id: row.journal_id,
    idempotencyKey: row.idempotency_key,
    memo: row.memo,
    totalUnits: Number(row.total_units),
    postings: row.postings_json,
    createdAtMs: Number(row.created_at_ms),
  };
}

/**
 * Integer-only double-entry settlement ledger supporting Phase-1 `WORKSPACE_CREDITS`
 * escrow holds, upstream Commons remix royalty splits, refunds, and feature-gated
 * Day-1 `STRIPE_CONNECT_FIAT` Connect infrastructure.
 */
export class SettlementLedgerService {
  private readonly enableStripeConnectEscrow: boolean;
  private readonly connectAdapter?: ConnectPaymentAdapter;

  constructor(options: SettlementLedgerServiceOptions = {}) {
    this.enableStripeConnectEscrow =
      options.enableStripeConnectEscrow ??
      process.env.ENABLE_STRIPE_CONNECT_ESCROW === 'true';
    this.connectAdapter = options.connectAdapter;
  }

  async mintWorkspaceCredits(
    tx: DbClient,
    input: MintWorkspaceCreditsInput,
  ): Promise<LedgerJournalReceipt> {
    assertPositiveIntegerUnits(input.amountUnits, 'mintWorkspaceCredits amountUnits');
    const workspaceId = input.workspaceId.trim();
    const idempotencyKey = input.idempotencyKey.trim();
    const memo = input.memo.trim() || 'Workspace credits issuance';
    if (!workspaceId || !idempotencyKey) {
      throw new Error(
        'mintWorkspaceCredits requires non-empty workspaceId and idempotencyKey',
      );
    }

    return LedgerRepo.insertBalancedJournal(tx, {
      idempotencyKey: `mint:${idempotencyKey}`,
      memo,
      rail: 'WORKSPACE_CREDITS',
      postings: [
        {
          accountKey: 'SYSTEM:SYSTEM_ISSUANCE',
          direction: 'DEBIT',
          amountUnits: input.amountUnits,
        },
        {
          accountKey: `${workspaceId}:AVAILABLE`,
          direction: 'CREDIT',
          amountUnits: input.amountUnits,
        },
      ],
      nowMs: input.nowMs,
    });
  }

  async getWorkspaceBalance(
    tx: DbClient,
    workspaceId: string,
  ): Promise<{ availableUnits: number; heldEscrowUnits: number }> {
    const cleanWs = workspaceId.trim();
    if (!cleanWs) {
      throw new Error('getWorkspaceBalance requires a non-empty workspaceId');
    }
    const [availableUnits, heldEscrowUnits] = await Promise.all([
      LedgerRepo.getAccountBalanceUnits(tx, cleanWs, 'AVAILABLE'),
      LedgerRepo.getAccountBalanceUnits(tx, cleanWs, 'ESCROW_HELD'),
    ]);
    return { availableUnits, heldEscrowUnits };
  }

  async holdEscrow(tx: DbClient, input: HoldEscrowInput): Promise<EscrowHoldRecord> {
    assertPositiveIntegerUnits(input.amountUnits, 'holdEscrow amountUnits');

    const payerWorkspaceId = input.payerWorkspaceId.trim();
    const payeeWorkspaceId = input.payeeWorkspaceId.trim();
    const idempotencyKey = input.idempotencyKey.trim();
    if (!payerWorkspaceId || !payeeWorkspaceId || !idempotencyKey) {
      throw new Error(
        'holdEscrow requires non-empty payerWorkspaceId, payeeWorkspaceId, and idempotencyKey',
      );
    }

    if (input.rail === 'STRIPE_CONNECT_FIAT') {
      if (!this.enableStripeConnectEscrow) {
        throw new StripeConnectDisabledError();
      }
      if (!this.connectAdapter) {
        throw new StripeConnectDisabledError(
          'STRIPE_CONNECT_FIAT requires a configured ConnectPaymentAdapter.',
        );
      }
    }

    // Check idempotent hold before debiting or calling external payment adapters
    const existingHold = await LedgerRepo.getEscrowHoldByIdempotencyKey(
      tx,
      idempotencyKey,
      payerWorkspaceId,
    );
    if (existingHold) {
      return existingHold;
    }

    let externalReferenceId: string | undefined;

    if (input.rail === 'STRIPE_CONNECT_FIAT') {
      const connectReceipt = await this.connectAdapter!.createEscrowHold({
        payerWorkspaceId,
        payeeWorkspaceId,
        amountUnits: input.amountUnits,
        ...(input.deliverableCode ? { deliverableCode: input.deliverableCode } : {}),
        ...(input.blueprintId ? { blueprintId: input.blueprintId } : {}),
        idempotencyKey,
        nowMs: input.nowMs,
      });
      externalReferenceId = connectReceipt.externalReferenceId;

      // Record captured external fiat inflow into payer AVAILABLE then lock in ESCROW_HELD
      await LedgerRepo.insertBalancedJournal(tx, {
        idempotencyKey: `fiat-inflow:${idempotencyKey}`,
        memo: `Stripe Connect fiat escrow inflow (${externalReferenceId})`,
        rail: 'STRIPE_CONNECT_FIAT',
        postings: [
          {
            accountKey: 'SYSTEM:SYSTEM_ISSUANCE',
            direction: 'DEBIT',
            amountUnits: input.amountUnits,
          },
          {
            accountKey: `${payerWorkspaceId}:AVAILABLE`,
            direction: 'CREDIT',
            amountUnits: input.amountUnits,
          },
        ],
        nowMs: input.nowMs,
      });
    }

    await LedgerRepo.insertBalancedJournal(tx, {
      idempotencyKey: `escrow-hold:${idempotencyKey}`,
      memo: `Escrow hold for ${input.deliverableCode ?? input.blueprintId ?? payeeWorkspaceId}`,
      rail: input.rail,
      postings: [
        {
          accountKey: `${payerWorkspaceId}:AVAILABLE`,
          direction: 'DEBIT',
          amountUnits: input.amountUnits,
        },
        {
          accountKey: `${payerWorkspaceId}:ESCROW_HELD`,
          direction: 'CREDIT',
          amountUnits: input.amountUnits,
        },
      ],
      nowMs: input.nowMs,
    });

    return LedgerRepo.insertEscrowHold(tx, {
      payerWorkspaceId,
      payeeWorkspaceId,
      rail: input.rail,
      amountUnits: input.amountUnits,
      status: 'HELD',
      ...(input.deliverableCode ? { deliverableCode: input.deliverableCode } : {}),
      ...(input.blueprintId ? { blueprintId: input.blueprintId } : {}),
      ...(externalReferenceId ? { externalReferenceId } : {}),
      idempotencyKey,
      createdAtMs: input.nowMs,
    });
  }

  async releaseEscrow(
    tx: DbClient,
    input: ReleaseEscrowInput,
  ): Promise<{ hold: EscrowHoldRecord; journal: LedgerJournalReceipt }> {
    const escrowHoldId = input.escrowHoldId.trim();
    const idempotencyKey = input.idempotencyKey.trim();
    if (!escrowHoldId || !idempotencyKey) {
      throw new Error(
        'releaseEscrow requires non-empty escrowHoldId and idempotencyKey',
      );
    }

    const hold = await LedgerRepo.getEscrowHoldById(tx, escrowHoldId);
    if (!hold) {
      throw new EscrowStateError(
        404,
        'ESCROW_HOLD_NOT_FOUND',
        `Escrow hold ${escrowHoldId} not found or inaccessible to current workspace`,
      );
    }

    const namespacedJournalKey = `escrow-release:${hold.id}:${idempotencyKey}`;

    const rawSplits = input.royaltySplits ?? [];
    let totalRoyaltyUnits = 0;
    const nonZeroSplits: RoyaltySplitInput[] = [];

    for (const split of rawSplits) {
      const beneficiary = split.beneficiaryWorkspaceId?.trim();
      if (!beneficiary) {
        throw new UnbalancedJournalError(
          'Royalty split requires a non-empty beneficiaryWorkspaceId',
        );
      }
      if (!Number.isInteger(split.amountUnits) || split.amountUnits < 0) {
        throw new UnbalancedJournalError(
          `Royalty split amountUnits must be a non-negative integer (received ${String(split.amountUnits)})`,
        );
      }
      if (split.amountUnits > 0) {
        totalRoyaltyUnits += split.amountUnits;
        nonZeroSplits.push({
          beneficiaryWorkspaceId: beneficiary,
          amountUnits: split.amountUnits,
        });
      }
    }

    if (totalRoyaltyUnits > hold.amountUnits) {
      throw new UnbalancedJournalError(
        `Royalty splits (${totalRoyaltyUnits}) exceed escrow hold amount (${hold.amountUnits})`,
      );
    }

    if (hold.status !== 'HELD') {
      if (hold.status === 'RELEASED') {
        const existingJournal = await lookupMatchingSettledJournal(
          tx,
          hold.id,
          namespacedJournalKey,
        );
        if (existingJournal) {
          return { hold, journal: existingJournal };
        }
      }
      throw new EscrowStateError(
        409,
        'ESCROW_HOLD_CONFLICT',
        `Escrow hold ${hold.id} is already ${hold.status} and cannot be released under idempotencyKey "${idempotencyKey}"`,
      );
    }

    const payeeNetUnits = hold.amountUnits - totalRoyaltyUnits;
    const postings: LedgerPostingLine[] = [
      {
        accountKey: `${hold.payerWorkspaceId}:ESCROW_HELD`,
        direction: 'DEBIT',
        amountUnits: hold.amountUnits,
      },
    ];

    if (payeeNetUnits > 0) {
      postings.push({
        accountKey: `${hold.payeeWorkspaceId}:AVAILABLE`,
        direction: 'CREDIT',
        amountUnits: payeeNetUnits,
      });
    }

    for (const split of nonZeroSplits) {
      postings.push({
        accountKey: `${split.beneficiaryWorkspaceId}:AVAILABLE`,
        direction: 'CREDIT',
        amountUnits: split.amountUnits,
      });
    }

    if (
      hold.rail === 'STRIPE_CONNECT_FIAT' &&
      this.connectAdapter &&
      hold.externalReferenceId
    ) {
      await this.connectAdapter.releaseEscrowHold({
        externalReferenceId: hold.externalReferenceId,
        payeeWorkspaceId: hold.payeeWorkspaceId,
        payeeNetUnits,
        royaltySplits: nonZeroSplits,
        idempotencyKey: namespacedJournalKey,
        nowMs: input.nowMs,
      });
    }

    const journal = await LedgerRepo.insertBalancedJournal(tx, {
      idempotencyKey: namespacedJournalKey,
      memo: `Release escrow ${hold.id}`,
      rail: hold.rail,
      postings,
      nowMs: input.nowMs,
      escrowHoldId: hold.id,
    });

    const updatedHold = await LedgerRepo.updateEscrowHoldStatus(tx, {
      id: hold.id,
      status: 'RELEASED',
      updatedAtMs: input.nowMs,
    });

    return { hold: updatedHold, journal };
  }

  async refundEscrow(
    tx: DbClient,
    input: RefundEscrowInput,
  ): Promise<{ hold: EscrowHoldRecord; journal: LedgerJournalReceipt }> {
    const escrowHoldId = input.escrowHoldId.trim();
    const idempotencyKey = input.idempotencyKey.trim();
    if (!escrowHoldId || !idempotencyKey) {
      throw new Error(
        'refundEscrow requires non-empty escrowHoldId and idempotencyKey',
      );
    }

    const hold = await LedgerRepo.getEscrowHoldById(tx, escrowHoldId);
    if (!hold) {
      throw new EscrowStateError(
        404,
        'ESCROW_HOLD_NOT_FOUND',
        `Escrow hold ${escrowHoldId} not found or inaccessible to current workspace`,
      );
    }

    const namespacedJournalKey = `escrow-refund:${hold.id}:${idempotencyKey}`;

    if (hold.status !== 'HELD') {
      if (hold.status === 'REFUNDED') {
        const existingJournal = await lookupMatchingSettledJournal(
          tx,
          hold.id,
          namespacedJournalKey,
        );
        if (existingJournal) {
          return { hold, journal: existingJournal };
        }
      }
      throw new EscrowStateError(
        409,
        'ESCROW_HOLD_CONFLICT',
        `Escrow hold ${hold.id} is already ${hold.status} and cannot be refunded under idempotencyKey "${idempotencyKey}"`,
      );
    }

    // For STRIPE_CONNECT_FIAT, burn refunded fiat inflow back to SYSTEM:SYSTEM_ISSUANCE
    // so refunded external payments never leave unbacked free credits in payer:AVAILABLE.
    const refundCreditAccountKey =
      hold.rail === 'STRIPE_CONNECT_FIAT'
        ? 'SYSTEM:SYSTEM_ISSUANCE'
        : `${hold.payerWorkspaceId}:AVAILABLE`;

    const postings: LedgerPostingLine[] = [
      {
        accountKey: `${hold.payerWorkspaceId}:ESCROW_HELD`,
        direction: 'DEBIT',
        amountUnits: hold.amountUnits,
      },
      {
        accountKey: refundCreditAccountKey,
        direction: 'CREDIT',
        amountUnits: hold.amountUnits,
      },
    ];

    if (
      hold.rail === 'STRIPE_CONNECT_FIAT' &&
      this.connectAdapter &&
      hold.externalReferenceId
    ) {
      await this.connectAdapter.refundEscrowHold({
        externalReferenceId: hold.externalReferenceId,
        payerWorkspaceId: hold.payerWorkspaceId,
        amountUnits: hold.amountUnits,
        idempotencyKey: namespacedJournalKey,
        nowMs: input.nowMs,
      });
    }

    const journal = await LedgerRepo.insertBalancedJournal(tx, {
      idempotencyKey: namespacedJournalKey,
      memo: `Refund escrow ${hold.id}`,
      rail: hold.rail,
      postings,
      nowMs: input.nowMs,
      escrowHoldId: hold.id,
    });

    const updatedHold = await LedgerRepo.updateEscrowHoldStatus(tx, {
      id: hold.id,
      status: 'REFUNDED',
      updatedAtMs: input.nowMs,
    });

    return { hold: updatedHold, journal };
  }

  /**
   * Convenience settlement helper used by closed-loop BML inter-company orchestrators.
   */
  async settleRoyaltyAndEscrow(
    tx: DbClient,
    input: ReleaseEscrowInput,
  ): Promise<{
    ledgerTxId: string;
    settledCredits: number;
    hold: EscrowHoldRecord;
    journal: LedgerJournalReceipt;
  }> {
    const { hold, journal } = await this.releaseEscrow(tx, input);
    return {
      ledgerTxId: journal.id,
      settledCredits: hold.amountUnits,
      hold,
      journal,
    };
  }
}
