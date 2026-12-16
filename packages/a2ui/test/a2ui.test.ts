import { DELIVERABLE_STAGES } from '@botworld/shared';
import { describe, expect, it } from 'vitest';
import {
  BOTWORLD_OPS_CATALOG_ID,
  BOTWORLD_OPS_CATALOG_V2,
  MAX_INLINE_PROSE_CHARS,
  buildApprovalGateSurface,
  buildDeliverablePassportSurface,
  buildFlowExperimentSurface,
  buildJointVentureVisaSurface,
  compileAgentOutputToA2ui,
  containsUnsafeMarkup,
  validateA2uiEnvelope,
  type ExperimentEvaluationReport,
} from '../src/index.js';

describe('A2UI v1.0 Wire Envelope & Zero-Wall-of-Text Compiler', () => {
  it('normalizes_over_280_char_prose_and_rejects_unknown_or_xss_components', () => {
    const longText =
      'Overnight findings: ' +
      'Ad Set B fatigued at $61 CPA while Operational SOP Variant B cut fulfillment time by 55%. '.repeat(5) +
      '<script>alert("xss")</script>';

    const envelopes = compileAgentOutputToA2ui({ surfaceId: 'surf-1', rawText: longText });
    expect(envelopes.map((e) => e.type)).toEqual(['surfaceUpdate', 'dataModelUpdate', 'beginRendering']);
    const json = JSON.stringify(envelopes);
    expect(json).not.toContain('<script>');
    expect(json).not.toContain('alert("xss")');
    expect(json).toContain('BriefingCard');

    const surfaceUpdate = envelopes[0];
    if (surfaceUpdate.type !== 'surfaceUpdate') {
      throw new Error('Expected surfaceUpdate envelope');
    }
    expect(surfaceUpdate.catalogId).toBe(BOTWORLD_OPS_CATALOG_ID);
    const rootProps = surfaceUpdate.components[0].props as {
      headline: string;
      bullets: string[];
      truncated: boolean;
      rawTranscriptCollapsed: boolean;
    };
    expect(rootProps.truncated).toBe(true);
    expect(rootProps.rawTranscriptCollapsed).toBe(true);
    const combinedSummaryLength = rootProps.headline.length + rootProps.bullets.join(' ').length;
    expect(combinedSummaryLength).toBeLessThanOrEqual(MAX_INLINE_PROSE_CHARS);

    const dataUpdate = envelopes[1];
    if (dataUpdate.type !== 'dataModelUpdate') {
      throw new Error('Expected dataModelUpdate envelope');
    }
    expect(typeof dataUpdate.dataModel.rawTranscript).toBe('string');
    expect(dataUpdate.dataModel.rawTranscriptCollapsed).toBe(true);
    expect(String(dataUpdate.dataModel.rawTranscript)).not.toContain('<script>');

    expect(() =>
      validateA2uiEnvelope({
        type: 'surfaceUpdate',
        surfaceId: 'surf-bad',
        components: [{ id: 'root', component: 'ArbitraryEvalWidget', props: {} }],
      }),
    ).toThrow();
  });

  it('builds an 8-stage DeliverablePassportCard A2UI stream from custody history', () => {
    const emptyHistoryStream = buildDeliverablePassportSurface(
      'surf-dlv-408',
      {
        id: 'id-1',
        workspaceId: 'ws-1',
        code: 'DLV-408',
        title: 'Client Fulfillment SOP',
        stage: 'DETERMINISTIC_QA_GATE',
        stageEnteredAtMs: 3500,
        createdAtMs: 1000,
      },
      [],
    );
    expect(emptyHistoryStream[0].type).toBe('surfaceUpdate');
    expect(JSON.stringify(emptyHistoryStream)).toContain('DeliverablePassportCard');

    const stream = buildDeliverablePassportSurface(
      'surf-408',
      {
        id: 'd1',
        workspaceId: 'ws-1',
        code: 'DLV-408',
        title: '24h Client Fulfillment & QA SOP — Variant B',
        stage: 'POLICY_OR_HUMAN_REVIEW',
        stageEnteredAtMs: 4000,
        createdAtMs: 1000,
      },
      [
        {
          id: 'ev1',
          deliverableId: 'd1',
          workspaceId: 'ws-1',
          occupantId: 'bot-1',
          fromStage: 'DETERMINISTIC_QA_GATE',
          toStage: 'POLICY_OR_HUMAN_REVIEW',
          activeCycleMs: 180_000,
          queueWaitMs: 660_000,
          utilityUnits: 3,
          createdAtMs: 4000,
        },
      ],
    );

    expect(stream.map((e) => e.type)).toEqual(['surfaceUpdate', 'dataModelUpdate', 'beginRendering']);
    const surface = stream[0];
    if (surface.type !== 'surfaceUpdate') {
      throw new Error('Expected surfaceUpdate');
    }
    const props = surface.components[0].props as {
      code: string;
      title: string;
      stage: string;
      stages: string[];
      stageSteps: Array<{ stage: string; status: string }>;
      isBottlenecked: boolean;
      totalActiveCycleMs: number;
      totalQueueWaitMs: number;
      totalUtilityUnits: number;
      custodyEvents: Array<{
        occupantId: string;
        workspaceId: string;
        activeCycleMs: number;
        queueWaitMs: number;
        utilityUnits: number;
      }>;
      actions: Array<{
        actionId: string;
        label: string;
        requiresHumanSession?: boolean;
      }>;
    };

    expect(props.code).toBe('DLV-408');
    expect(props.title).toBe('24h Client Fulfillment & QA SOP — Variant B');
    expect(props.stage).toBe('POLICY_OR_HUMAN_REVIEW');
    expect(props.stages).toEqual([...DELIVERABLE_STAGES]);
    expect(props.stageSteps).toHaveLength(8);
    expect(props.stageSteps[0]).toMatchObject({ stage: 'BRIEFED', status: 'COMPLETED' });
    expect(props.stageSteps[4]).toMatchObject({ stage: 'POLICY_OR_HUMAN_REVIEW', status: 'CURRENT' });
    expect(props.stageSteps[5]).toMatchObject({ stage: 'IN_TRANSIT_OR_LIVE', status: 'UPCOMING' });
    expect(props.isBottlenecked).toBe(true);
    expect(props.totalActiveCycleMs).toBe(180_000);
    expect(props.totalQueueWaitMs).toBe(660_000);
    expect(props.totalUtilityUnits).toBe(3);
    expect(props.custodyEvents[0]).toMatchObject({
      occupantId: 'bot-1',
      workspaceId: 'ws-1',
      activeCycleMs: 180_000,
      queueWaitMs: 660_000,
      utilityUnits: 3,
    });
    expect(props.actions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          actionId: 'approve_deliverable',
          label: 'Approve & Advance',
          requiresHumanSession: true,
        }),
      ]),
    );
  });

  it('rejects reserved Surface root override, inline event-handler XSS, and over-280-char unnormalized BriefingCard dumps in validateA2uiEnvelope', () => {
    expect(BOTWORLD_OPS_CATALOG_V2).toEqual([
      'DeliverablePassportCard',
      'FlowBlueprintExperimentCard',
      'ApprovalGateCard',
      'CivicUtilityHealthCard',
      'JointVentureVisaCard',
      'BriefingCard',
      'Column',
      'Row',
      'Text',
      'Button',
      'Badge',
      'Metric',
    ]);

    expect(() =>
      validateA2uiEnvelope({
        type: 'surfaceUpdate',
        surfaceId: 'surf-reserved',
        components: [{ id: 'root', component: 'Surface', props: {} }],
      }),
    ).toThrow();

    expect(() =>
      validateA2uiEnvelope({
        type: 'surfaceUpdate',
        surfaceId: 'surf-xss',
        components: [
          {
            id: 'root',
            component: 'Text',
            props: { text: '<img src=x onerror=alert(1)>' },
          },
        ],
      }),
    ).toThrow();

    expect(() =>
      validateA2uiEnvelope({
        type: 'dataModelUpdate',
        surfaceId: 'surf-xss-dm',
        dataModel: {
          rawTranscript: 'javascript:alert(1)',
        },
      }),
    ).toThrow();

    expect(() =>
      validateA2uiEnvelope({
        type: 'surfaceUpdate',
        surfaceId: 'surf-wall',
        components: [
          {
            id: 'root',
            component: 'BriefingCard',
            props: {
              headline: 'Raw dump',
              bullets: ['A'.repeat(300)],
            },
          },
        ],
      }),
    ).toThrow();

    const basicTree = validateA2uiEnvelope({
      type: 'surfaceUpdate',
      surfaceId: 'surf-primitives',
      components: [
        { id: 'root', component: 'Column', props: { gap: 12 }, children: ['row_1'] },
        { id: 'row_1', component: 'Row', props: { justify: 'between' }, children: ['txt_1', 'badge_1', 'metric_1', 'btn_1'] },
        { id: 'txt_1', component: 'Text', props: { text: 'Grid status nominal', variant: 'body' } },
        { id: 'badge_1', component: 'Badge', props: { label: 'NOMINAL', tone: 'success' } },
        { id: 'metric_1', component: 'Metric', props: { label: 'FPS', value: 60, trend: 'flat' } },
        { id: 'btn_1', component: 'Button', props: { label: 'Inspect', actionId: 'inspect_grid' } },
      ],
    });
    expect(basicTree.type).toBe('surfaceUpdate');

    const actionEnv = validateA2uiEnvelope({
      type: 'userAction',
      version: '1.0',
      surfaceId: 'surf-dlv-408',
      actionId: 'approve_deliverable',
      sourceComponentId: 'root',
      payload: { deliverableCode: 'DLV-408' },
    });
    expect(actionEnv.type).toBe('userAction');
  });

  it('compiles all botworld-ops@2.0 domain card payloads while preserving safe inequalities and stripping HTML', () => {
    const shortEnvelopes = compileAgentOutputToA2ui({
      surfaceId: 'surf-short',
      rawText: 'CPA < $61 and frame latency < 16ms across all 4 grids. <b>Nominal</b>',
    });
    const shortJson = JSON.stringify(shortEnvelopes);
    expect(shortJson).toContain('CPA < $61');
    expect(shortJson).not.toContain('<b>');

    const experimentEnvelopes = compileAgentOutputToA2ui({
      surfaceId: 'surf-exp-1',
      cardPayload: {
        component: 'FlowBlueprintExperimentCard',
        props: {
          blueprintId: 'bp-sop-24h',
          title: '24h Onboarding SOP <script>bad()</script>',
          domain: 'OPERATIONAL_PROCESS',
          variantALabel: 'Manual Triage',
          variantBLabel: 'Deterministic QA Gate',
          primaryMetricLabel: 'Cycle Time',
          variantAValue: '42m',
          variantBValue: '19m',
          winnerVariant: 'B',
        },
      },
    });
    expect(JSON.stringify(experimentEnvelopes)).toContain('FlowBlueprintExperimentCard');
    expect(JSON.stringify(experimentEnvelopes)).not.toContain('<script>');

    const approvalEnvelopes = compileAgentOutputToA2ui({
      surfaceId: 'surf-appr-1',
      cardPayload: {
        component: 'ApprovalGateCard',
        props: {
          approvalId: 'appr-1',
          title: 'Outbound Batch Release',
          summary: 'Release 150 verified outbound messages for DLV-419.',
          requestedByOccupantId: 'bot-outbound-1',
          workspaceId: 'ws-1',
          deliverableCode: 'DLV-419',
          riskLevel: 'MEDIUM',
        },
      },
    });
    expect(JSON.stringify(approvalEnvelopes)).toContain('ApprovalGateCard');

    const utilityEnvelopes = compileAgentOutputToA2ui({
      surfaceId: 'surf-util-1',
      cardPayload: {
        component: 'CivicUtilityHealthCard',
        props: {
          workspaceId: 'ws-1',
          weather: 'GOLDEN_TRADE_WINDS',
          grids: [
            {
              grid: 'COMPUTE_POWER',
              status: 'NOMINAL',
              usedUnits: 60,
              quotaCap: 100,
              activeSubstation: 'PRIMARY_RUNNER_SUBSCRIPTIONS',
            },
          ],
        },
      },
    });
    expect(JSON.stringify(utilityEnvelopes)).toContain('CivicUtilityHealthCard');

    const jvEnvelopes = compileAgentOutputToA2ui({
      surfaceId: 'surf-jv-1',
      cardPayload: {
        component: 'JointVentureVisaCard',
        props: {
          treatyId: 'treaty-1',
          embassyName: 'Acme x Northstar Embassy',
          hostWorkspaceId: 'ws-1',
          partnerWorkspaceId: 'ws-2',
          status: 'ACTIVE',
          sharedDeliverableCodes: ['DLV-101'],
        },
      },
    });
    expect(JSON.stringify(jvEnvelopes)).toContain('JointVentureVisaCard');
  });

  it('prevents markdown-stripping XSS re-assembly and strips edge-case HTML/event/URI payloads without crashing', () => {
    const trickyShort =
      "Test `<b`> and on**click**=1 and **java**script:alert(1) and < b>spaced< /b> and <img/src=x> and <p title='a<b'>kept</p> onclick=";
    const shortStream = compileAgentOutputToA2ui({
      surfaceId: 'surf-reassembly-short',
      rawText: trickyShort,
    });
    const shortSerialized = JSON.stringify(shortStream);
    expect(shortSerialized).not.toContain('<b>');
    expect(shortSerialized).not.toContain('< b>');
    expect(shortSerialized).not.toContain('<img');
    expect(shortSerialized).not.toContain('<p ');
    expect(shortSerialized).not.toContain('onclick=');
    expect(shortSerialized).not.toContain('javascript:');
    expect(shortSerialized).toContain('kept');

    const trickyLong = `${trickyShort} ${'Operational metric CPA < $61 remained stable across 4 grids. '.repeat(6)} data:image/svg+xml,<svg/onload=1>`;
    const longStream = compileAgentOutputToA2ui({
      surfaceId: 'surf-reassembly-long',
      rawText: trickyLong,
    });
    const longSerialized = JSON.stringify(longStream);
    expect(longSerialized).not.toContain('data:image/svg+xml');
    expect(longSerialized).not.toContain('onclick=');
    expect(longSerialized).not.toContain('<b>');
    expect(longSerialized).toContain('CPA < $61');
  });

  it('blocks slash-delimited tags, unlisted on* handlers, svg/xhtml data URIs, and unknown props like dangerouslySetInnerHTML', () => {
    const blockedPayloads = [
      '<details/open/onbeforetoggle=alert(1)>',
      '<dialog/open/oncancel=alert(1)>',
      '< b>spaced tag</b>',
      "<p title='a<b'>x</p>",
      'data:image/svg+xml;base64,PHN2Zy8+',
      'data:application/xhtml+xml,<html/>',
      'foo onbeforetoggle= bar',
    ];

    for (const badText of blockedPayloads) {
      expect(() =>
        validateA2uiEnvelope({
          type: 'surfaceUpdate',
          surfaceId: 'surf-blocked',
          components: [{ id: 'root', component: 'Text', props: { text: badText } }],
        }),
      ).toThrow();
    }

    // Unknown props like dangerouslySetInnerHTML must be rejected by .strict()
    expect(() =>
      validateA2uiEnvelope({
        type: 'surfaceUpdate',
        surfaceId: 'surf-unknown-prop',
        components: [
          {
            id: 'root',
            component: 'Text',
            props: {
              text: 'ok',
              dangerouslySetInnerHTML: { __html: 'x' },
            },
          },
        ],
      }),
    ).toThrow();

    expect(() =>
      validateA2uiEnvelope({
        type: 'surfaceUpdate',
        surfaceId: 'surf-unknown-card-prop',
        components: [
          {
            id: 'root',
            component: 'BriefingCard',
            props: {
              headline: 'Status',
              bullets: ['All nominal'],
              unexpectedArbitraryProp: true,
            },
          },
        ],
      }),
    ).toThrow();
  });

  it('re-sanitizes post-assembly line/bullet joins and autoOverflowTranscript before envelope validation', () => {
    const postAssemblyInputs = [
      'Headline.\n- <\n- b>',
      'Headline.\n- onclick\n- =1',
      'Headline.\n- javascript\n- :alert(1)',
    ];

    for (const rawText of postAssemblyInputs) {
      const stream = compileAgentOutputToA2ui({
        surfaceId: 'surf-post-assembly',
        rawText,
      });
      expect(stream.map((e) => e.type)).toEqual([
        'surfaceUpdate',
        'dataModelUpdate',
        'beginRendering',
      ]);
      const serialized = JSON.stringify(stream);
      expect(serialized).not.toContain('< b>');
      expect(serialized).not.toContain('onclick =1');
      expect(serialized).not.toContain('javascript :');
    }

    const overflowCardStream = compileAgentOutputToA2ui({
      surfaceId: 'surf-overflow-uri',
      cardPayload: {
        component: 'BriefingCard',
        props: {
          headline: 'javascript',
          bullets: ['x'.repeat(280)],
        },
      },
    });
    expect(JSON.stringify(overflowCardStream)).not.toContain('javascript:');
  });

  it('evaluates unclosed tag and markdown link inputs (up to 4000 repeats) in linear O(N) time (< 100ms)', () => {
    const adversarialInputs = [
      '<a ' + '"x"'.repeat(200),
      '</a ' + '"x"'.repeat(200),
      '< a' + '=1'.repeat(200),
      '[a](' + 'a'.repeat(200),
      '<a '.repeat(200) + '">',
      '< a=1'.repeat(4000) + ' !>',
      '< a="<b=" '.repeat(2000) + '!>',
    ];

    // Warm V8 JIT once before timing linear O(N) execution under concurrent load.
    containsUnsafeMarkup(adversarialInputs[0]);
    compileAgentOutputToA2ui({ surfaceId: 'surf-perf-warmup', rawText: adversarialInputs[0] });

    const start = performance.now();
    for (const sample of adversarialInputs) {
      containsUnsafeMarkup(sample);
      compileAgentOutputToA2ui({ surfaceId: 'surf-perf', rawText: sample });
    }
    const elapsedMs = performance.now() - start;
    expect(elapsedMs).toBeLessThan(100);
  });

  it('computes passport isBottlenecked from current stage dwell time, explicit overrides, and terminal stage rules', () => {
    const baseRecord = {
      id: 'd-dwell',
      workspaceId: 'ws-1',
      code: 'DLV-550',
      title: 'Dwell Threshold Passport',
      stage: 'IN_PRODUCTION' as const,
      stageEnteredAtMs: 1_000_000,
      createdAtMs: 100_000,
    };
    const historicalBottleneckEvents = [
      {
        id: 'ev-hist-1',
        deliverableId: 'd-dwell',
        workspaceId: 'ws-1',
        occupantId: 'bot-1',
        fromStage: 'BRIEFED' as const,
        toStage: 'IN_PRODUCTION' as const,
        activeCycleMs: 30_000,
        queueWaitMs: 900_000,
        utilityUnits: 2,
        createdAtMs: 1_000_000,
      },
    ];

    const getProps = (stream: ReturnType<typeof buildDeliverablePassportSurface>) => {
      const surface = stream[0];
      if (surface.type !== 'surfaceUpdate') {
        throw new Error('Expected surfaceUpdate');
      }
      return surface.components[0].props as { isBottlenecked: boolean };
    };

    // 1. Historical event queueWaitMs does NOT bottleneck a freshly entered stage when nowMs is supplied
    const freshStage = buildDeliverablePassportSurface(
      'surf-550-fresh',
      baseRecord,
      historicalBottleneckEvents,
      { nowMs: 1_600_000 }, // exact threshold boundary: 600_000 > 600_000 is false
    );
    expect(getProps(freshStage).isBottlenecked).toBe(false);

    // 2. Exceeding wait threshold in current stage marks isBottlenecked=true even with empty event history
    const stalledStage = buildDeliverablePassportSurface('surf-550-stalled', baseRecord, [], {
      nowMs: 1_600_001,
    });
    expect(getProps(stalledStage).isBottlenecked).toBe(true);

    // 3. Explicit isBottlenecked option overrides dwell calculation & historical events
    const clearedExplicit = buildDeliverablePassportSurface(
      'surf-550-clear',
      baseRecord,
      historicalBottleneckEvents,
      { nowMs: 2_500_000, isBottlenecked: false },
    );
    expect(getProps(clearedExplicit).isBottlenecked).toBe(false);

    // 4. ITERATED_OR_ARCHIVED is never bottlenecked regardless of options or history
    const archivedRecord = {
      ...baseRecord,
      stage: 'ITERATED_OR_ARCHIVED' as const,
    };
    const archivedPassport = buildDeliverablePassportSurface(
      'surf-550-archived',
      archivedRecord,
      historicalBottleneckEvents,
      { nowMs: 5_000_000, isBottlenecked: true },
    );
    expect(getProps(archivedPassport).isBottlenecked).toBe(false);
  });

  it('builds ApprovalGateCard A2UI stream with 403 prompt, human actions, and XSS/280-char guards', () => {
    const stream = buildApprovalGateSurface('surf-gate-1', {
      id: 'appr-99',
      workspaceId: 'ws-1',
      actorOccupantId: 'bot-2',
      actionKey: 'Blueprint.PublishPublic',
      deliverableCode: 'DLV-501',
      spendCredits: 120,
      summary: 'Publish 24h Client Fulfillment Showroom',
      status: 'PENDING',
      createdAtMs: 1000,
    });

    expect(stream.map((e) => e.type)).toEqual([
      'surfaceUpdate',
      'dataModelUpdate',
      'beginRendering',
    ]);
    for (const env of stream) {
      expect(() => validateA2uiEnvelope(env)).not.toThrow();
    }

    const surface = stream[0];
    if (surface.type !== 'surfaceUpdate') {
      throw new Error('Expected surfaceUpdate');
    }
    expect(surface.components[0].component).toBe('ApprovalGateCard');
    const props = surface.components[0].props as {
      approvalId: string;
      title: string;
      summary: string;
      requestedByOccupantId: string;
      workspaceId: string;
      deliverableCode?: string;
      actionKey?: string;
      status?: string;
      spendCredits?: number;
      actions?: Array<{
        actionId: string;
        label: string;
        requiresHumanSession?: boolean;
        disabled?: boolean;
      }>;
    };
    expect(props.approvalId).toBe('appr-99');
    expect(props.title).toMatch(/HTTP 403 • Human Approval Required/i);
    expect(props.summary).toBe('Publish 24h Client Fulfillment Showroom');
    expect(props.requestedByOccupantId).toBe('bot-2');
    expect(props.workspaceId).toBe('ws-1');
    expect(props.deliverableCode).toBe('DLV-501');
    expect(props.actionKey).toBe('Blueprint.PublishPublic');
    expect(props.status).toBe('PENDING');
    expect(props.spendCredits).toBe(120);
    expect(props.actions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          actionId: 'approve_gate_request',
          label: 'Approve Once',
          requiresHumanSession: true,
          disabled: false,
        }),
        expect.objectContaining({
          actionId: 'reject_gate_request',
          requiresHumanSession: true,
          disabled: false,
        }),
      ]),
    );

    const longXssSummary =
      'Verify CPA < $61 before releasing **outbound** batch ' +
      'with deterministic QA proof across all channels. '.repeat(7) +
      '<script>alert("xss")</script> javascript:alert(1) <img src=x onerror=alert(1)>';
    const sanitizedStream = buildApprovalGateSurface('surf-gate-xss', {
      id: 'appr-100',
      workspaceId: 'ws-1',
      actorOccupantId: 'bot-2',
      actionKey: 'Outbound.SendBatch',
      summary: longXssSummary,
      status: 'APPROVED',
      createdAtMs: 2000,
    });
    for (const env of sanitizedStream) {
      expect(() => validateA2uiEnvelope(env)).not.toThrow();
    }
    const serialized = JSON.stringify(sanitizedStream);
    expect(serialized).not.toContain('<script>');
    expect(serialized).not.toContain('onerror=');
    expect(serialized).not.toContain('javascript:');
    expect(serialized).toContain('CPA < $61');

    const sanitizedSurface = sanitizedStream[0];
    const sanitizedDataModel = sanitizedStream[1];
    if (
      sanitizedSurface.type !== 'surfaceUpdate' ||
      sanitizedDataModel.type !== 'dataModelUpdate'
    ) {
      throw new Error('Expected surfaceUpdate and dataModelUpdate');
    }
    const sanitizedProps = sanitizedSurface.components[0].props as {
      summary: string;
      actions?: Array<{ disabled?: boolean }>;
    };
    expect(sanitizedProps.summary.length).toBeLessThanOrEqual(MAX_INLINE_PROSE_CHARS);
    expect(sanitizedProps.actions?.every((a) => a.disabled === true)).toBe(true);
    const fullReq = sanitizedDataModel.dataModel.approvalRequest as { summary: string };
    expect(fullReq.summary.length).toBeGreaterThan(MAX_INLINE_PROSE_CHARS);
  });

  it('builds JointVentureVisaCard A2UI stream supporting optional treatyId, EXPIRED status, revoke action, and XSS/length sanitization', () => {
    const stream = buildJointVentureVisaSurface(
      'surf-visa-1',
      {
        id: 'visa-7',
        hostWorkspaceId: 'ws-host',
        homeWorkspaceId: 'ws-partner',
        botOccupantId: 'bot-envoy',
        allowedActions: ['deliverables.advance'],
        allowedDeliverableCodes: ['DLV-901'],
        status: 'ACTIVE',
        issuedAtMs: 1000,
        expiresAtMs: 90_000,
      },
      'Helios x Atlas Embassy',
    );

    expect(stream.map((e) => e.type)).toEqual([
      'surfaceUpdate',
      'dataModelUpdate',
      'beginRendering',
    ]);
    for (const env of stream) {
      expect(() => validateA2uiEnvelope(env)).not.toThrow();
    }

    const surface = stream[0];
    if (surface.type !== 'surfaceUpdate') {
      throw new Error('Expected surfaceUpdate');
    }
    expect(surface.components[0].component).toBe('JointVentureVisaCard');
    const props = surface.components[0].props as {
      treatyId: string;
      visaId?: string;
      embassyName: string;
      hostWorkspaceId: string;
      partnerWorkspaceId: string;
      status: string;
      sharedDeliverableCodes?: string[];
      visitingOccupantId?: string;
      expiresAtMs?: number;
      actions?: Array<{
        actionId: string;
        label: string;
        requiresHumanSession?: boolean;
        disabled?: boolean;
      }>;
    };
    expect(props.embassyName).toBe('Helios x Atlas Embassy');
    expect(props.treatyId).toBe('visa-7');
    expect(props.visaId).toBe('visa-7');
    expect(props.hostWorkspaceId).toBe('ws-host');
    expect(props.partnerWorkspaceId).toBe('ws-partner');
    expect(props.visitingOccupantId).toBe('bot-envoy');
    expect(props.sharedDeliverableCodes).toEqual(['DLV-901']);
    expect(props.status).toBe('ACTIVE');
    expect(props.actions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          actionId: 'revoke_work_visa',
          label: 'Revoke Work Visa',
          requiresHumanSession: true,
          disabled: false,
        }),
      ]),
    );

    const expiredXssStream = buildJointVentureVisaSurface(
      'surf-visa-expired',
      {
        id: 'visa-8',
        treatyId: 'treaty-8',
        hostWorkspaceId: 'ws-host',
        homeWorkspaceId: 'ws-partner',
        botOccupantId: 'bot-envoy-2',
        allowedActions: ['deliverables.advance <script>evil()</script>'],
        allowedDeliverableCodes: ['DLV-902'],
        status: 'EXPIRED',
        issuedAtMs: 1000,
        expiresAtMs: 2000,
      },
      `<b >Overlong Embassy</b> ${'Northstar Alliance '.repeat(20)} onerror=alert(1)`,
    );
    for (const env of expiredXssStream) {
      expect(() => validateA2uiEnvelope(env)).not.toThrow();
    }
    const expiredSerialized = JSON.stringify(expiredXssStream);
    expect(expiredSerialized).not.toContain('<script>');
    expect(expiredSerialized).not.toContain('onerror=');
    const expiredSurface = expiredXssStream[0];
    if (expiredSurface.type !== 'surfaceUpdate') {
      throw new Error('Expected surfaceUpdate');
    }
    const expiredProps = expiredSurface.components[0].props as {
      embassyName: string;
      status: string;
      actions?: Array<{ disabled?: boolean }>;
    };
    expect(expiredProps.status).toBe('EXPIRED');
    expect(expiredProps.embassyName.length).toBeLessThanOrEqual(140);
    expect(expiredProps.actions?.every((a) => a.disabled === true)).toBe(true);
  });

  it('builds FlowBlueprintExperimentCard A2UI streams for SALES_FUNNEL, OPERATIONAL_PROCESS, HYBRID_VALUE_STREAM, and XSS/length guards', () => {
    const sopReport: ExperimentEvaluationReport = {
      blueprintId: 'bp-sop-1',
      domain: 'OPERATIONAL_PROCESS',
      recommendation: 'WINNER_READY',
      winningVariantId: 'var-b',
      confidence01: 0.98,
      variants: [
        {
          variantId: 'var-a',
          name: 'Control A',
          sampleSize: 40,
          processMetrics: {
            meanCycleTimeMs: 9500,
            meanQueueWaitMs: 4000,
            reworkRate: 0.3,
            slaHitRate: 0.55,
          },
        },
        {
          variantId: 'var-b',
          name: 'Parallel QA B',
          sampleSize: 40,
          processMetrics: {
            meanCycleTimeMs: 3200,
            meanQueueWaitMs: 600,
            reworkRate: 0.02,
            slaHitRate: 0.97,
          },
        },
      ],
    };

    const sopStream = buildFlowExperimentSurface('surf-exp-sop', sopReport);
    expect(sopStream.map((e) => e.type)).toEqual([
      'surfaceUpdate',
      'dataModelUpdate',
      'beginRendering',
    ]);
    for (const env of sopStream) {
      expect(() => validateA2uiEnvelope(env)).not.toThrow();
    }
    const sopSurface = sopStream[0];
    if (sopSurface.type !== 'surfaceUpdate') {
      throw new Error('Expected surfaceUpdate');
    }
    expect(sopSurface.components[0].component).toBe('FlowBlueprintExperimentCard');
    const sopProps = sopSurface.components[0].props as {
      blueprintId: string;
      domain: string;
      variantALabel: string;
      variantBLabel: string;
      variantAValue: string;
      variantBValue: string;
      winnerVariant?: string;
      recommendation?: string;
      winningVariantId?: string;
      confidence01?: number;
      actions?: Array<{
        actionId: string;
        label: string;
        requiresHumanSession?: boolean;
        disabled?: boolean;
      }>;
    };
    expect(sopProps.variantALabel).toBe('Control A');
    expect(sopProps.variantBLabel).toBe('Parallel QA B');
    expect(sopProps.variantBValue).toContain('97% SLA');
    expect(sopProps.winnerVariant).toBe('B');
    expect(sopProps.recommendation).toBe('WINNER_READY');
    expect(sopProps.winningVariantId).toBe('var-b');
    expect(sopProps.confidence01).toBe(0.98);
    expect(sopProps.actions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          actionId: 'promote_winning_variant',
          label: 'Promote Winning Variant',
          requiresHumanSession: true,
          disabled: false,
        }),
      ]),
    );

    const funnelStream = buildFlowExperimentSurface('surf-exp-funnel', {
      blueprintId: 'bp-funnel-1',
      domain: 'SALES_FUNNEL',
      recommendation: 'COLLECTING_SAMPLE',
      confidence01: 0.42,
      variants: [
        {
          variantId: 'var-a',
          name: 'Hero A',
          sampleSize: 12,
          funnelMetrics: { cvr: 0.1, aovCents: 4900, conversions: 1, totalRevenueCents: 4900 },
        },
        {
          variantId: 'var-b',
          name: 'Hero B',
          sampleSize: 12,
          funnelMetrics: { cvr: 0.5, aovCents: 9900, conversions: 6, totalRevenueCents: 59400 },
        },
      ],
    });
    for (const env of funnelStream) {
      expect(() => validateA2uiEnvelope(env)).not.toThrow();
    }
    const funnelSurface = funnelStream[0];
    if (funnelSurface.type !== 'surfaceUpdate') {
      throw new Error('Expected surfaceUpdate');
    }
    const funnelProps = funnelSurface.components[0].props as {
      variantAValue: string;
      variantBValue: string;
      winnerVariant?: string;
      actions?: Array<{ actionId: string; disabled?: boolean }>;
    };
    expect(funnelProps.variantBValue).toContain('CVR');
    expect(funnelProps.variantBValue).toContain('AOV');
    expect(funnelProps.winnerVariant).toBeUndefined();
    expect(funnelProps.actions?.[0]?.disabled).toBe(true);

    const hybridXssStream = buildFlowExperimentSurface('surf-exp-hybrid', {
      blueprintId: 'bp-hybrid-1',
      domain: 'HYBRID_VALUE_STREAM',
      recommendation: 'INCONCLUSIVE',
      confidence01: 0.65,
      variants: [
        {
          variantId: 'var-a',
          name: `<script>bad()</script> **Hybrid** ${'LongVariantName '.repeat(20)}`,
          sampleSize: 35,
          funnelMetrics: { cvr: 0.25, aovCents: 15000 },
          processMetrics: {
            meanCycleTimeMs: 4200,
            meanQueueWaitMs: 800,
            reworkRate: 0.05,
            slaHitRate: 0.92,
          },
        },
        {
          variantId: 'var-b',
          name: 'Hybrid Challenger CPA < $61 javascript:alert(1)',
          sampleSize: 35,
          funnelMetrics: { cvr: 0.27, aovCents: 15500 },
          processMetrics: {
            meanCycleTimeMs: 4100,
            meanQueueWaitMs: 750,
            reworkRate: 0.04,
            slaHitRate: 0.94,
          },
        },
      ],
    });
    for (const env of hybridXssStream) {
      expect(() => validateA2uiEnvelope(env)).not.toThrow();
    }
    const hybridSerialized = JSON.stringify(hybridXssStream);
    expect(hybridSerialized).not.toContain('<script>');
    expect(hybridSerialized).not.toContain('javascript:');
    expect(hybridSerialized).toContain('CPA < $61');
    const hybridSurface = hybridXssStream[0];
    if (hybridSurface.type !== 'surfaceUpdate') {
      throw new Error('Expected surfaceUpdate');
    }
    const hybridProps = hybridSurface.components[0].props as {
      title: string;
      variantALabel: string;
      variantBLabel: string;
      winnerVariant?: string;
      actions?: Array<{ disabled?: boolean }>;
    };
    expect(hybridProps.title.length).toBeLessThanOrEqual(MAX_INLINE_PROSE_CHARS);
    expect(hybridProps.variantALabel.length).toBeLessThanOrEqual(120);
    expect(hybridProps.winnerVariant).toBe('INCONCLUSIVE');
    expect(hybridProps.actions?.[0]?.disabled).toBe(true);

    // Omitted embassyName fallback, 3-variant winner-B promotion, empty surfaceId rejection, and .strict() unknown prop rejection
    const defaultEmbassyStream = buildJointVentureVisaSurface('surf-visa-default', {
      id: 'visa-9',
      hostWorkspaceId: 'ws-alpha',
      homeWorkspaceId: 'ws-beta',
      botOccupantId: 'bot-envoy-3',
      allowedActions: [],
      allowedDeliverableCodes: [],
      status: 'REVOKED',
      issuedAtMs: 1000,
      expiresAtMs: 5000,
    });
    expect(
      (
        (defaultEmbassyStream[0] as Extract<typeof defaultEmbassyStream[number], { type: 'surfaceUpdate' }>)
          .components[0].props as { embassyName: string }
      ).embassyName,
    ).toBe('ws-alpha x ws-beta Embassy');

    const threeVariantWin = buildFlowExperimentSurface('surf-exp-3var', {
      blueprintId: 'bp-3var',
      domain: 'SALES_FUNNEL',
      recommendation: 'WINNER_READY',
      winningVariantId: 'var-c',
      confidence01: 0.99,
      variants: [
        { variantId: 'var-a', name: 'Control', sampleSize: 50, funnelMetrics: { cvr: 0.08, aovCents: 4900 } },
        { variantId: 'var-b', name: 'Challenger B', sampleSize: 50, funnelMetrics: { cvr: 0.1, aovCents: 4900 } },
        { variantId: 'var-c', name: 'Challenger C', sampleSize: 50, funnelMetrics: { cvr: 0.35, aovCents: 9900 } },
      ],
    });
    const threeVarProps = (
      threeVariantWin[0] as Extract<typeof threeVariantWin[number], { type: 'surfaceUpdate' }>
    ).components[0].props as { variantBLabel: string; winnerVariant?: string; variants?: unknown[] };
    expect(threeVarProps.variantBLabel).toBe('Challenger C');
    expect(threeVarProps.winnerVariant).toBe('B');
    expect(threeVarProps.variants).toHaveLength(3);

    expect(() =>
      buildApprovalGateSurface('   ', {
        id: 'appr-bad',
        workspaceId: 'ws-1',
        actorOccupantId: 'bot-1',
        actionKey: 'Test',
        summary: 'Test',
        status: 'PENDING',
        createdAtMs: 1,
      }),
    ).toThrow();
    expect(() =>
      validateA2uiEnvelope({
        type: 'surfaceUpdate',
        surfaceId: 'surf-strict-gate',
        components: [
          {
            id: 'root',
            component: 'ApprovalGateCard',
            props: {
              approvalId: 'a1',
              title: 'Gate',
              summary: 'Summary',
              requestedByOccupantId: 'bot-1',
              workspaceId: 'ws-1',
              dangerouslySetInnerHTML: { __html: 'x' },
            },
          },
        ],
      }),
    ).toThrow();
  });
});
