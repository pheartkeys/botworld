import { DELIVERABLE_STAGES } from '@botworld/shared';
import { describe, expect, it } from 'vitest';
import {
  BOTWORLD_OPS_CATALOG_ID,
  BOTWORLD_OPS_CATALOG_V2,
  MAX_INLINE_PROSE_CHARS,
  buildDeliverablePassportSurface,
  compileAgentOutputToA2ui,
  containsUnsafeMarkup,
  validateA2uiEnvelope,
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

  it('evaluates unclosed tag and markdown link inputs (up to 4000 repeats) in linear O(N) time (< 25ms)', () => {
    const adversarialInputs = [
      '<a ' + '"x"'.repeat(200),
      '</a ' + '"x"'.repeat(200),
      '< a' + '=1'.repeat(200),
      '[a](' + 'a'.repeat(200),
      '<a '.repeat(200) + '">',
      '< a=1'.repeat(4000) + ' !>',
      '< a="<b=" '.repeat(2000) + '!>',
    ];

    const start = performance.now();
    for (const sample of adversarialInputs) {
      containsUnsafeMarkup(sample);
      compileAgentOutputToA2ui({ surfaceId: 'surf-perf', rawText: sample });
    }
    const elapsedMs = performance.now() - start;
    expect(elapsedMs).toBeLessThan(25);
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
});
