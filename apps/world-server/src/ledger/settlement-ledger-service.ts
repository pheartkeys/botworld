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

function assertPositiveIntegerUnits(amountUnits: number, label: string): void {
  if (!Number.isInteger(amountUnits) || amountUnits <= 0) {
    throw new UnbalancedJournalError(
      `${label} must be a positive integer (received ${String(amountUnits)})`,
    );
  }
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
      idempotencyKey,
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
      throw new Error(
        `Escrow hold ${escrowHoldId} not found or inaccessible to current workspace`,
      );
    }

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

    // Idempotent replay when already RELEASED under the same idempotencyKey
    if (hold.status === 'RELEASED') {
      const journal = await LedgerRepo.insertBalancedJournal(tx, {
        idempotencyKey,
        memo: `Release escrow ${hold.id}`,
        rail: hold.rail,
        postings,
        nowMs: input.nowMs,
        escrowHoldId: hold.id,
      });
      return { hold, journal };
    }

    if (hold.status !== 'HELD') {
      throw new Error(
        `Escrow hold ${hold.id} cannot be released from terminal status ${hold.status}`,
      );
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
        idempotencyKey,
        nowMs: input.nowMs,
      });
    }

    const journal = await LedgerRepo.insertBalancedJournal(tx, {
      idempotencyKey,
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
      throw new Error(
        `Escrow hold ${escrowHoldId} not found or inaccessible to current workspace`,
      );
    }

    const postings: LedgerPostingLine[] = [
      {
        accountKey: `${hold.payerWorkspaceId}:ESCROW_HELD`,
        direction: 'DEBIT',
        amountUnits: hold.amountUnits,
      },
      {
        accountKey: `${hold.payerWorkspaceId}:AVAILABLE`,
        direction: 'CREDIT',
        amountUnits: hold.amountUnits,
      },
    ];

    if (hold.status === 'REFUNDED') {
      const journal = await LedgerRepo.insertBalancedJournal(tx, {
        idempotencyKey,
        memo: `Refund escrow ${hold.id}`,
        rail: hold.rail,
        postings,
        nowMs: input.nowMs,
        escrowHoldId: hold.id,
      });
      return { hold, journal };
    }

    if (hold.status !== 'HELD') {
      throw new Error(
        `Escrow hold ${hold.id} cannot be refunded from terminal status ${hold.status}`,
      );
    }

    if (
      hold.rail === 'STRIPE_CONNECT_FIAT' &&
      this.connectAdapter &&
      hold.externalReferenceId
    ) {
      await this.connectAdapter.refundEscrowHold({
        externalReferenceId: hold.externalReferenceId,
        payerWorkspaceId: hold.payerWorkspaceId,
        amountUnits: hold.amountUnits,
        idempotencyKey,
        nowMs: input.nowMs,
      });
    }

    const journal = await LedgerRepo.insertBalancedJournal(tx, {
      idempotencyKey,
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
