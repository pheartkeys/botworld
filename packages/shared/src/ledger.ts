import { z } from 'zod';

/**
 * Supported double-entry settlement rails (`WORKSPACE_CREDITS` live in Phase 1;
 * `STRIPE_CONNECT_FIAT` gated by `ENABLE_STRIPE_CONNECT_ESCROW`).
 */
export const PAYMENT_RAILS = [
  'WORKSPACE_CREDITS',
  'STRIPE_CONNECT_FIAT',
] as const;

export const PaymentRailSchema = z.enum(PAYMENT_RAILS);
export type PaymentRail = z.infer<typeof PaymentRailSchema>;

export const ESCROW_HOLD_STATUSES = [
  'HELD',
  'RELEASED',
  'REFUNDED',
  'CANCELLED',
] as const;

export const EscrowHoldStatusSchema = z.enum(ESCROW_HOLD_STATUSES);
export type EscrowHoldStatus = z.infer<typeof EscrowHoldStatusSchema>;

export const LEDGER_DIRECTIONS = ['DEBIT', 'CREDIT'] as const;
export const LedgerDirectionSchema = z.enum(LEDGER_DIRECTIONS);
export type LedgerDirection = z.infer<typeof LedgerDirectionSchema>;

export const LEDGER_ACCOUNT_BUCKETS = [
  'AVAILABLE',
  'ESCROW_HELD',
  'SYSTEM_ISSUANCE',
  'PLATFORM_FEES',
] as const;

export const LedgerAccountBucketSchema = z.enum(LEDGER_ACCOUNT_BUCKETS);
export type LedgerAccountBucket = z.infer<typeof LedgerAccountBucketSchema>;

/**
 * Single posting line inside a double-entry ledger journal entry.
 */
export const LedgerPostingLineSchema = z.object({
  accountKey: z.string().min(1),
  direction: LedgerDirectionSchema,
  amountUnits: z.number().int().positive(),
});

export type LedgerPostingLine = z.infer<typeof LedgerPostingLineSchema>;

/**
 * Balanced double-entry journal input (`SUM(debits) === SUM(credits)`).
 */
export const LedgerPostingInputSchema = z
  .object({
    idempotencyKey: z.string().min(1),
    memo: z.string().min(1),
    postings: z.array(LedgerPostingLineSchema).min(2),
    workspaceId: z.string().min(1).optional(),
    rail: PaymentRailSchema.optional(),
    nowMs: z.number().nonnegative().optional(),
  })
  .superRefine((val, ctx) => {
    let debits = 0;
    let credits = 0;
    for (const line of val.postings) {
      if (line.direction === 'DEBIT') {
        debits += line.amountUnits;
      } else {
        credits += line.amountUnits;
      }
    }
    if (debits !== credits) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Unbalanced ledger posting: debits (${debits}) !== credits (${credits})`,
        path: ['postings'],
      });
    }
  });

export type LedgerPostingInput = z.infer<typeof LedgerPostingInputSchema>;

/**
 * Escrow hold spanning payer and payee workspaces.
 */
export const EscrowHoldRecordSchema = z.object({
  id: z.string().min(1),
  payerWorkspaceId: z.string().min(1),
  payeeWorkspaceId: z.string().min(1),
  rail: PaymentRailSchema,
  amountUnits: z.number().int().positive(),
  status: EscrowHoldStatusSchema,
  deliverableCode: z
    .string()
    .regex(/^DLV-[A-Za-z0-9_-]+$/, 'Deliverable code must start with DLV-')
    .optional(),
  blueprintId: z.string().min(1).optional(),
  externalReferenceId: z.string().min(1).optional(),
  idempotencyKey: z.string().min(1),
  createdAtMs: z.number().nonnegative(),
  updatedAtMs: z.number().nonnegative().optional(),
});

export type EscrowHoldRecord = z.infer<typeof EscrowHoldRecordSchema>;

/**
 * Committed double-entry journal receipt returned after ledger settlement.
 */
export const LedgerJournalReceiptSchema = z.object({
  id: z.string().min(1),
  idempotencyKey: z.string().min(1),
  memo: z.string().min(1),
  totalUnits: z.number().int().positive(),
  postings: z.array(LedgerPostingLineSchema).min(2),
  createdAtMs: z.number().nonnegative(),
});

export type LedgerJournalReceipt = z.infer<typeof LedgerJournalReceiptSchema>;
