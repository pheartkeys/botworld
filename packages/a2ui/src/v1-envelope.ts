/**
 * Wire-compatible A2UI v1.0 Envelope Schemas & Validator.
 *
 * Message lifecycle semantics (`surfaceUpdate`, `dataModelUpdate`, `beginRendering`,
 * `deleteSurface`, `userAction`), flat adjacency component lists, `@catalogId` /
 * `@accessibility` envelope mixins, and reserved `"Surface"` rules follow the
 * A2UI Protocol v1.0 Specification (Apache License 2.0).
 */

import { z } from 'zod';
import {
  A2UI_PROTOCOL_VERSION,
  A2uiComponentNameSchema,
  BOTWORLD_OPS_CATALOG_ID,
  COMPONENT_PROPS_SCHEMAS,
  SUPPORTED_CATALOG_IDS,
  findUnsafeMarkupPath,
} from './catalog.js';

export const SafeJsonRecordSchema = z
  .record(z.string(), z.unknown())
  .superRefine((record, ctx) => {
    const unsafePath = findUnsafeMarkupPath(record);
    if (unsafePath !== null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Unsafe HTML or executable script markup rejected at ${unsafePath}`,
      });
    }
  });

export const A2uiAccessibilitySchema = z
  .object({
    label: z.string().max(280).optional(),
    description: z.string().max(280).optional(),
    live: z.enum(['off', 'polite', 'assertive']).optional(),
    hidden: z.boolean().optional(),
  })
  .strict();

export type A2uiAccessibility = z.infer<typeof A2uiAccessibilitySchema>;

export const A2uiComponentNodeSchema = z
  .object({
    id: z.string().min(1),
    component: A2uiComponentNameSchema,
    props: z.record(z.string(), z.unknown()).default({}),
    children: z.array(z.string().min(1)).optional(),
    '@catalogId': z.enum(SUPPORTED_CATALOG_IDS).optional(),
    '@accessibility': A2uiAccessibilitySchema.optional(),
    '@metadata': SafeJsonRecordSchema.optional(),
  })
  .strict()
  .superRefine((node, ctx) => {
    const unsafePropsPath = findUnsafeMarkupPath(node.props);
    if (unsafePropsPath !== null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Unsafe HTML or script markup rejected in ${node.component}.props at ${unsafePropsPath}`,
        path: ['props'],
      });
    }

    const unsafeA11yPath = findUnsafeMarkupPath(node['@accessibility']);
    if (unsafeA11yPath !== null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Unsafe HTML or script markup rejected in ${node.component}.@accessibility`,
        path: ['@accessibility'],
      });
    }

    const propSchema = COMPONENT_PROPS_SCHEMAS[node.component];
    const parsedProps = propSchema.safeParse(node.props);
    if (!parsedProps.success) {
      for (const issue of parsedProps.error.issues) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `${node.component}.props: ${issue.message}`,
          path: ['props', ...issue.path],
        });
      }
    }
  });

export type A2uiComponentNode = z.infer<typeof A2uiComponentNodeSchema>;

export const A2uiSurfaceUpdateEnvelopeSchema = z
  .object({
    type: z.literal('surfaceUpdate'),
    version: z.literal(A2UI_PROTOCOL_VERSION).default(A2UI_PROTOCOL_VERSION),
    surfaceId: z.string().min(1),
    catalogId: z.enum(SUPPORTED_CATALOG_IDS).default(BOTWORLD_OPS_CATALOG_ID),
    components: z.array(A2uiComponentNodeSchema).min(1),
  })
  .strict();

export type A2uiSurfaceUpdateEnvelope = z.infer<
  typeof A2uiSurfaceUpdateEnvelopeSchema
>;

export const A2uiDataModelUpdateEnvelopeSchema = z
  .object({
    type: z.literal('dataModelUpdate'),
    version: z.literal(A2UI_PROTOCOL_VERSION).default(A2UI_PROTOCOL_VERSION),
    surfaceId: z.string().min(1),
    path: z.string().min(1).default('/'),
    dataModel: SafeJsonRecordSchema,
  })
  .strict();

export type A2uiDataModelUpdateEnvelope = z.infer<
  typeof A2uiDataModelUpdateEnvelopeSchema
>;

export const A2uiBeginRenderingEnvelopeSchema = z
  .object({
    type: z.literal('beginRendering'),
    version: z.literal(A2UI_PROTOCOL_VERSION).default(A2UI_PROTOCOL_VERSION),
    surfaceId: z.string().min(1),
    catalogId: z.enum(SUPPORTED_CATALOG_IDS).default(BOTWORLD_OPS_CATALOG_ID),
    rootComponentId: z.string().min(1).default('root'),
  })
  .strict();

export type A2uiBeginRenderingEnvelope = z.infer<
  typeof A2uiBeginRenderingEnvelopeSchema
>;

export const A2uiDeleteSurfaceEnvelopeSchema = z
  .object({
    type: z.literal('deleteSurface'),
    version: z.literal(A2UI_PROTOCOL_VERSION).default(A2UI_PROTOCOL_VERSION),
    surfaceId: z.string().min(1),
  })
  .strict();

export type A2uiDeleteSurfaceEnvelope = z.infer<
  typeof A2uiDeleteSurfaceEnvelopeSchema
>;

export const A2uiUserActionEnvelopeSchema = z
  .object({
    type: z.literal('userAction'),
    version: z.literal(A2UI_PROTOCOL_VERSION).default(A2UI_PROTOCOL_VERSION),
    surfaceId: z.string().min(1),
    actionId: z.string().min(1),
    sourceComponentId: z.string().min(1).optional(),
    timestamp: z.string().min(1).optional(),
    payload: SafeJsonRecordSchema.optional(),
  })
  .strict();

export type A2uiUserActionEnvelope = z.infer<typeof A2uiUserActionEnvelopeSchema>;

export const A2uiEnvelopeSchema = z.discriminatedUnion('type', [
  A2uiSurfaceUpdateEnvelopeSchema,
  A2uiDataModelUpdateEnvelopeSchema,
  A2uiBeginRenderingEnvelopeSchema,
  A2uiDeleteSurfaceEnvelopeSchema,
  A2uiUserActionEnvelopeSchema,
]);

export type A2uiEnvelope = z.infer<typeof A2uiEnvelopeSchema>;

/**
 * Validates and normalizes an incoming A2UI v1.0 wire envelope against the
 * `botworld-ops@2.0` component whitelist, XSS guards, and Zero-Wall-of-Text budgets.
 */
export function validateA2uiEnvelope(msg: unknown): A2uiEnvelope {
  return A2uiEnvelopeSchema.parse(msg);
}
