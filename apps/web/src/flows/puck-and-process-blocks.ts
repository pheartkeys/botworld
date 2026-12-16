import {
  FLOW_NODE_KINDS,
  type FlowEdge,
  type FlowNode,
  type FlowNodeKind,
} from '@botworld/shared';

export interface PuckBlockFieldSpec {
  readonly key: string;
  readonly label: string;
  readonly type: 'text' | 'number' | 'select';
  readonly options?: ReadonlyArray<string>;
}

export interface FlowBlockDescriptor {
  readonly kind: FlowNodeKind;
  readonly blockType: string;
  readonly category: 'FUNNEL' | 'OPERATIONAL';
  readonly title: string;
  readonly defaultLabel: string;
  readonly addButtonLabel: string;
  readonly description: string;
  readonly fields: ReadonlyArray<PuckBlockFieldSpec>;
  readonly defaultProps: Record<string, unknown>;
}

/**
 * Unified Puck-compatible `@semver` block catalog covering both Sales Funnel
 * blocks (`HeroBlock@1.0.0`, `OfferCheckoutBlock@1.0.0`, `UpsellStepBlock@1.0.0`)
 * and Operational Process SOP stages (`SopIntakeBlock@1.0.0` .. `DeliverableHandoffBlock@1.0.0`).
 */
export const FLOW_BUILDER_BLOCK_CATALOG: Record<FlowNodeKind, FlowBlockDescriptor> = {
  LANDING_HERO: {
    kind: 'LANDING_HERO',
    blockType: 'HeroBlock@1.0.0',
    category: 'FUNNEL',
    title: 'Landing Hero',
    defaultLabel: 'Landing Hero',
    addButtonLabel: '+ Add Hero Block',
    description: 'Puck storefront hero banner with value proposition and primary CTA.',
    fields: [
      { key: 'headline', label: 'Hero Headline', type: 'text' },
      { key: 'ctaLabel', label: 'Primary CTA', type: 'text' },
    ],
    defaultProps: {
      headline: 'Deploy Verified Bot Squads in 24 Hours',
      ctaLabel: 'Start Fulfillment',
    },
  },
  OFFER_CHECKOUT: {
    kind: 'OFFER_CHECKOUT',
    blockType: 'OfferCheckoutBlock@1.0.0',
    category: 'FUNNEL',
    title: 'Offer Checkout',
    defaultLabel: 'Offer Checkout',
    addButtonLabel: '+ Add Offer Checkout Block',
    description: 'Server-priced checkout block with integer-cent offer, bumps, and coupons.',
    fields: [
      { key: 'offerTitle', label: 'Offer Title', type: 'text' },
      { key: 'priceCents', label: 'Price (cents)', type: 'number' },
      { key: 'currency', label: 'Currency', type: 'select', options: ['USD', 'EUR', 'GBP'] },
    ],
    defaultProps: {
      offerTitle: '24h Client Fulfillment Sprint',
      priceCents: 49900,
      currency: 'USD',
    },
  },
  UPSELL_STEP: {
    kind: 'UPSELL_STEP',
    blockType: 'UpsellStepBlock@1.0.0',
    category: 'FUNNEL',
    title: 'Upsell Step',
    defaultLabel: 'One-Click Upsell',
    addButtonLabel: '+ Add Upsell Step Block',
    description: 'Post-checkout expansion offer or retainer bump.',
    fields: [
      { key: 'bumpTitle', label: 'Upsell Title', type: 'text' },
      { key: 'priceCents', label: 'Add-On Price (cents)', type: 'number' },
    ],
    defaultProps: {
      bumpTitle: 'Priority Deterministic QA Guardrail',
      priceCents: 14900,
    },
  },
  SOP_INTAKE_FORM: {
    kind: 'SOP_INTAKE_FORM',
    blockType: 'SopIntakeBlock@1.0.0',
    category: 'OPERATIONAL',
    title: 'SOP Intake Form',
    defaultLabel: 'Brief Intake',
    addButtonLabel: '+ Add SOP Intake Block',
    description: 'Structured intake payload spawning a tracked DLV-* deliverable capsule.',
    fields: [
      { key: 'requiredSchema', label: 'Intake Schema', type: 'text' },
      { key: 'autoSpawnDeliverable', label: 'Spawn DLV Mode', type: 'select', options: ['AUTO', 'MANUAL'] },
    ],
    defaultProps: {
      requiredSchema: 'ClientBriefV1',
      autoSpawnDeliverable: 'AUTO',
    },
  },
  BOT_EXECUTION_STEP: {
    kind: 'BOT_EXECUTION_STEP',
    blockType: 'BotExecutionBlock@1.0.0',
    category: 'OPERATIONAL',
    title: 'Bot Execution Step',
    defaultLabel: 'Bot Production',
    addButtonLabel: '+ Add Bot Execution Step',
    description: 'Autonomous workspace or visa bot execution stage inside the pneumatic loop.',
    fields: [
      { key: 'agentRole', label: 'Assigned Bot Role', type: 'text' },
      { key: 'maxConcurrency', label: 'Max Parallel Runs', type: 'number' },
    ],
    defaultProps: {
      agentRole: 'FulfillmentSteward',
      maxConcurrency: 3,
    },
  },
  DETERMINISTIC_QA_STEP: {
    kind: 'DETERMINISTIC_QA_STEP',
    blockType: 'QaGateBlock@1.0.0',
    category: 'OPERATIONAL',
    title: 'Deterministic QA Gate',
    defaultLabel: 'Deterministic QA Gate',
    addButtonLabel: '+ Add Deterministic QA Gate',
    description: 'Zero-LLM verifiable check (tests, schema, or lint receipt) prior to delivery.',
    fields: [
      { key: 'qaRule', label: 'QA Verification Rule', type: 'text' },
      { key: 'onFailAction', label: 'Failure Route', type: 'select', options: ['REWORK', 'HUMAN_ESCALATION'] },
    ],
    defaultProps: {
      qaRule: 'assert_zero_regression_and_schema_valid',
      onFailAction: 'REWORK',
    },
  },
  SLA_TIMER_GATE: {
    kind: 'SLA_TIMER_GATE',
    blockType: 'SlaTimerGateBlock@1.0.0',
    category: 'OPERATIONAL',
    title: 'SLA Timer Gate',
    defaultLabel: 'SLA Timer Gate',
    addButtonLabel: '+ Add SLA Timer Gate',
    description: 'Escalates queue wait stalls to amber bottleneck alerts before SLA breach.',
    fields: [
      { key: 'warnThresholdMs', label: 'Warn Wait (ms)', type: 'number' },
      { key: 'breachThresholdMs', label: 'Breach Limit (ms)', type: 'number' },
    ],
    defaultProps: {
      warnThresholdMs: 600_000,
      breachThresholdMs: 3_600_000,
    },
  },
  DELIVERABLE_HANDOFF: {
    kind: 'DELIVERABLE_HANDOFF',
    blockType: 'DeliverableHandoffBlock@1.0.0',
    category: 'OPERATIONAL',
    title: 'Deliverable Handoff',
    defaultLabel: 'Deliverable Handoff',
    addButtonLabel: '+ Add Deliverable Handoff',
    description: 'Transfers verified capsule custody into client delivery and CRM fulfillment.',
    fields: [
      { key: 'handoffTarget', label: 'Handoff Target', type: 'select', options: ['CLIENT_PORTAL', 'CRM_FULFILLMENT', 'JV_EMBASSY'] },
      { key: 'requireHumanSignoff', label: '403 Sign-off', type: 'select', options: ['REQUIRED', 'AUTOPILOT_TIER_2'] },
    ],
    defaultProps: {
      handoffTarget: 'CRM_FULFILLMENT',
      requireHumanSignoff: 'REQUIRED',
    },
  },
};

export const ORDERED_FLOW_BLOCK_DESCRIPTORS: ReadonlyArray<FlowBlockDescriptor> =
  FLOW_NODE_KINDS.map((kind) => FLOW_BUILDER_BLOCK_CATALOG[kind]);

/**
 * Returns true if adding `fromNodeId -> toNodeId` would introduce a self-loop or directed cycle.
 */
export function wouldCreateCycle(
  nodes: ReadonlyArray<FlowNode>,
  edges: ReadonlyArray<FlowEdge>,
  fromNodeId: string,
  toNodeId: string,
): boolean {
  if (!fromNodeId || !toNodeId || fromNodeId === toNodeId) {
    return true;
  }
  const nodeIds = new Set(nodes.map((n) => n.id));
  if (!nodeIds.has(fromNodeId) || !nodeIds.has(toNodeId)) {
    return true;
  }

  const adj = new Map<string, string[]>();
  for (const edge of edges) {
    const list = adj.get(edge.fromNodeId);
    if (list) {
      list.push(edge.toNodeId);
    } else {
      adj.set(edge.fromNodeId, [edge.toNodeId]);
    }
  }

  // If fromNodeId is reachable from toNodeId, adding fromNodeId -> toNodeId forms a cycle.
  const visited = new Set<string>();
  const queue: string[] = [toNodeId];
  while (queue.length > 0) {
    const current = queue.shift()!;
    if (current === fromNodeId) {
      return true;
    }
    if (visited.has(current)) {
      continue;
    }
    visited.add(current);
    for (const next of adj.get(current) ?? []) {
      if (!visited.has(next)) {
        queue.push(next);
      }
    }
  }

  return false;
}

export function allocateNextFlowNodeId(nodes: ReadonlyArray<FlowNode>): string {
  const existing = new Set(nodes.map((n) => n.id));
  let idx = nodes.length + 1;
  while (existing.has(`n${idx}`)) {
    idx += 1;
  }
  return `n${idx}`;
}

export function createFlowNodeForKind(
  kind: FlowNodeKind,
  existingNodes: ReadonlyArray<FlowNode>,
): FlowNode {
  const descriptor = FLOW_BUILDER_BLOCK_CATALOG[kind];
  return {
    id: allocateNextFlowNodeId(existingNodes),
    kind: descriptor.kind,
    blockType: descriptor.blockType,
    label: descriptor.defaultLabel,
    props: { ...descriptor.defaultProps },
  };
}
