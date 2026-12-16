// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import React from 'react';
import {
  ClientWorldFrameSchema,
  type ConnectedCitizen,
  type DeliverableRecord,
} from '@botworld/shared';
import {
  buildDeliverablePassportSurface,
  compileAgentOutputToA2ui,
  type A2uiEnvelope,
} from '@botworld/a2ui';
import { A2uiSurfaceRenderer } from '../src/a2ui/A2uiSurfaceRenderer.js';
import { WorkstationSplitView } from '../src/components/WorkstationSplitView.js';
import { App } from '../src/App.js';
import { CivicWorldController } from '../src/world/civic-scene.js';
import * as petsGeometry from '../src/world/pets-geometry.js';
import * as webglSupport from '../src/world/webgl-support.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  webglSupport.resetWebGLProbeCache();
  cleanup();
});

describe('A2UI v1.0 Native Renderer & Tab Workstation Split View', () => {
  it('renders an 8-stage DeliverablePassportCard natively and dispatches userAction callbacks', () => {
    const onAction = vi.fn();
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
        {
          id: 'ev2',
          deliverableId: 'd1',
          workspaceId: 'ws-partner-northstar',
          occupantId: 'visa-bot-9',
          fromStage: 'ASSEMBLED',
          toStage: 'DETERMINISTIC_QA_GATE',
          activeCycleMs: 120_000,
          queueWaitMs: 30_000,
          utilityUnits: 2,
          createdAtMs: 2500,
        },
      ],
    );

    render(<A2uiSurfaceRenderer envelopes={stream} onAction={onAction} />);
    expect(screen.getByText(/DLV-408/i)).toBeDefined();
    expect(screen.getByText(/24h Client Fulfillment & QA SOP/i)).toBeDefined();

    // 8-stage Lifecycle Metro Map + multi-company custody chain + activeCycleMs vs queueWaitMs metrics
    expect(screen.getByTestId('passport-metro-surf-408')).toBeDefined();
    expect(screen.getAllByTestId(/^passport-stage-surf-408-/)).toHaveLength(8);
    expect(screen.getByText(/ws-partner-northstar/i)).toBeDefined();
    expect(screen.getByText(/visa-bot-9/i)).toBeDefined();
    expect(screen.getByText(/Active Cycle/i)).toBeDefined();
    expect(screen.getByText(/Queue Wait/i)).toBeDefined();
    expect(screen.getByText(/Bottleneck/i)).toBeDefined();

    fireEvent.click(screen.getByRole('button', { name: /Approve & Advance/i }));
    expect(onAction).toHaveBeenCalledWith(
      expect.objectContaining({
        surfaceId: 'surf-408',
        actionId: 'approve_deliverable',
        payload: expect.objectContaining({
          deliverableCode: 'DLV-408',
          workspaceId: 'ws-1',
        }),
      }),
    );
  });

  it('renders all BOTWORLD_OPS_CATALOG_V2 cards, basic primitives, collapsible rawTranscript, and deleteSurface lifecycle', () => {
    const onAction = vi.fn();
    const longBriefingText =
      'Overnight findings: ' +
      'CPA < $61 held steady while SOP Variant B cut fulfillment time by 55%. '.repeat(6);

    const envelopes: A2uiEnvelope[] = [
      ...compileAgentOutputToA2ui({
        surfaceId: 'surf-exp',
        cardPayload: {
          component: 'FlowBlueprintExperimentCard',
          props: {
            blueprintId: 'bp-sop-24h',
            title: '24h Onboarding SOP Experiment',
            domain: 'OPERATIONAL_PROCESS',
            variantALabel: 'Manual Triage',
            variantBLabel: 'Deterministic QA Gate',
            primaryMetricLabel: 'Cycle Time',
            variantAValue: '42m',
            variantBValue: '19m',
            winnerVariant: 'B',
          },
        },
      }),
      ...compileAgentOutputToA2ui({
        surfaceId: 'surf-approval',
        cardPayload: {
          component: 'ApprovalGateCard',
          props: {
            approvalId: 'appr-419',
            title: 'Outbound Batch Release Gate',
            summary: 'Release 150 verified outbound leads for DLV-419.',
            requestedByOccupantId: 'bot-outbound-1',
            workspaceId: 'ws-1',
            deliverableCode: 'DLV-419',
            riskLevel: 'MEDIUM',
            actions: [
              {
                actionId: 'approve_gate',
                label: 'Approve Release',
                variant: 'primary',
                requiresHumanSession: true,
                payload: { approvalId: 'appr-419' },
              },
            ],
          },
        },
      }),
      ...compileAgentOutputToA2ui({
        surfaceId: 'surf-utility',
        cardPayload: {
          component: 'CivicUtilityHealthCard',
          props: {
            workspaceId: 'ws-1',
            weather: 'GOLDEN_TRADE_WINDS',
            grids: [
              {
                grid: 'COMPUTE_POWER',
                status: 'BROWNOUT_FAILOVER',
                usedUnits: 100,
                quotaCap: 100,
                activeSubstation: 'OLLAMA_OR_BYOK_BACKUP',
              },
            ],
          },
        },
      }),
      ...compileAgentOutputToA2ui({
        surfaceId: 'surf-visa',
        cardPayload: {
          component: 'JointVentureVisaCard',
          props: {
            treatyId: 'treaty-jv-1',
            embassyName: 'Acme x Northstar Embassy',
            hostWorkspaceId: 'ws-1',
            partnerWorkspaceId: 'ws-2',
            status: 'ACTIVE',
            sharedDeliverableCodes: ['DLV-408'],
            visitingOccupantId: 'visa-bot-9',
          },
        },
      }),
      ...compileAgentOutputToA2ui({
        surfaceId: 'surf-briefing',
        rawText: longBriefingText,
      }),
      {
        type: 'surfaceUpdate',
        version: '1.0',
        surfaceId: 'surf-basic',
        catalogId: 'a2ui.org:basic@1.0',
        components: [
          { id: 'root', component: 'Column', props: { gap: 10 }, children: ['row_1'] },
          {
            id: 'row_1',
            component: 'Row',
            props: { justify: 'between', align: 'center' },
            children: ['txt_1', 'badge_1', 'metric_1', 'btn_1'],
          },
          { id: 'txt_1', component: 'Text', props: { text: 'CPA < $61 invariant', variant: 'heading' } },
          { id: 'badge_1', component: 'Badge', props: { label: 'LIVE', tone: 'success' } },
          { id: 'metric_1', component: 'Metric', props: { label: 'FPS', value: 60, delta: '+2', trend: 'up' } },
          { id: 'btn_1', component: 'Button', props: { label: 'Inspect Telemetry', actionId: 'inspect_telemetry', payload: { grid: 'ALL' } } },
        ],
      },
      {
        type: 'beginRendering',
        version: '1.0',
        surfaceId: 'surf-basic',
        catalogId: 'a2ui.org:basic@1.0',
        rootComponentId: 'root',
      },
      {
        type: 'surfaceUpdate',
        version: '1.0',
        surfaceId: 'surf-deleted',
        catalogId: 'botworld-ops@2.0',
        components: [{ id: 'root', component: 'Text', props: { text: 'Should disappear' } }],
      },
      {
        type: 'beginRendering',
        version: '1.0',
        surfaceId: 'surf-deleted',
        catalogId: 'botworld-ops@2.0',
        rootComponentId: 'root',
      },
      {
        type: 'deleteSurface',
        version: '1.0',
        surfaceId: 'surf-deleted',
      },
    ];

    render(<A2uiSurfaceRenderer envelopes={envelopes} onAction={onAction} />);

    // Experiment card
    expect(screen.getByText(/24h Onboarding SOP Experiment/i)).toBeDefined();
    expect(screen.getByText(/Deterministic QA Gate/i)).toBeDefined();

    // Approval gate card & button callback
    expect(screen.getByText(/Outbound Batch Release Gate/i)).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: /Approve Release/i }));
    expect(onAction).toHaveBeenCalledWith(
      expect.objectContaining({
        surfaceId: 'surf-approval',
        actionId: 'approve_gate',
        payload: { approvalId: 'appr-419' },
      }),
    );

    // Utility card
    expect(screen.getByText(/OLLAMA_OR_BYOK_BACKUP/i)).toBeDefined();
    expect(screen.getByText(/BROWNOUT_FAILOVER/i)).toBeDefined();

    // Joint Venture Visa card
    expect(screen.getByText(/Acme x Northstar Embassy/i)).toBeDefined();

    // BriefingCard collapsible rawTranscript disclosure
    const toggleBtn = screen.getByRole('button', { name: /Raw Transcript/i });
    expect(toggleBtn.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByTestId('briefing-transcript-surf-briefing')).toBeNull();
    fireEvent.click(toggleBtn);
    expect(toggleBtn.getAttribute('aria-expanded')).toBe('true');
    const transcriptEl = screen.getByTestId('briefing-transcript-surf-briefing');
    expect(transcriptEl.textContent).toContain('CPA < $61');

    // Basic primitives & safe inequality preservation
    expect(screen.getByText(/CPA < \$61 invariant/i)).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: /Inspect Telemetry/i }));
    expect(onAction).toHaveBeenCalledWith(
      expect.objectContaining({
        surfaceId: 'surf-basic',
        actionId: 'inspect_telemetry',
        payload: { grid: 'ALL' },
      }),
    );

    // Deleted surface is omitted
    expect(screen.queryByText(/Should disappear/i)).toBeNull();
  });

  it('rejects unvalidated/unsafe envelopes passed directly to A2uiSurfaceRenderer', () => {
    const unsafeEnvelopes = [
      {
        type: 'surfaceUpdate',
        version: '1.0',
        surfaceId: 'surf-evil',
        catalogId: 'botworld-ops@2.0',
        components: [
          {
            id: 'root',
            component: 'Text',
            props: { text: '<img src=x onerror=alert(1)>' },
          },
        ],
      },
      {
        type: 'beginRendering',
        version: '1.0',
        surfaceId: 'surf-evil',
        catalogId: 'botworld-ops@2.0',
        rootComponentId: 'root',
      },
    ] as unknown as A2uiEnvelope[];

    const { container } = render(
      <A2uiSurfaceRenderer envelopes={unsafeEnvelopes} onAction={vi.fn()} />,
    );
    expect(container.innerHTML).not.toContain('onerror');
    expect(container.innerHTML).not.toContain('<img');
  });

  it('renders WorkstationSplitView with 30% desk viewport/roster and 70% 8-stage Metro + A2UI card stream', () => {
    const deliverables: DeliverableRecord[] = [
      {
        id: 'd1',
        workspaceId: 'ws-1',
        code: 'DLV-408',
        title: '24h Client Fulfillment & QA SOP',
        stage: 'POLICY_OR_HUMAN_REVIEW',
        stageEnteredAtMs: 4000,
        createdAtMs: 1000,
      },
      {
        id: 'd2',
        workspaceId: 'ws-1',
        code: 'DLV-512',
        title: 'Outbound Q4 Sequence',
        stage: 'IN_PRODUCTION',
        stageEnteredAtMs: 2000,
        createdAtMs: 1000,
      },
    ];
    const envelopes = buildDeliverablePassportSurface('surf-408', deliverables[0], []);
    const onAction = vi.fn();

    render(
      <WorkstationSplitView
        deliverables={deliverables}
        envelopes={envelopes}
        onAction={onAction}
      />,
    );

    expect(screen.getByText(/Workstation Mode/i)).toBeDefined();
    expect(screen.getByTestId('workstation-left-pane')).toBeDefined();
    expect(screen.getByTestId('workstation-right-pane')).toBeDefined();
    expect(screen.getByTestId('workstation-metro-bar')).toBeDefined();
    expect(screen.getByTestId('citizen-desk-viewport')).toBeDefined();
    expect(screen.getByText(/Outbound Q4 Sequence/i)).toBeDefined();

    fireEvent.click(screen.getByRole('button', { name: /Approve & Advance/i }));
    expect(onAction).toHaveBeenCalledWith(
      expect.objectContaining({ surfaceId: 'surf-408', actionId: 'approve_deliverable' }),
    );
  });

  it('toggles between 3D Civic World and Split Workstation Mode on Tab key', () => {
    render(<App />);
    expect(screen.getByText(/Supply-Chain X-Ray/i)).toBeDefined();
    fireEvent.keyDown(window, { key: 'Tab' });
    expect(screen.getByText(/Workstation Mode/i)).toBeDefined();
  });

  it('supports HUD lens/camera/utility meters, Cmd+K TransitPassPalette, Tab input guard, and live Approve & Advance', () => {
    render(<App />);

    // Verify 4 Utility Grid meters, Transit Headway, Weather badge, and Camera toggle
    expect(screen.getByText(/Compute Power/i)).toBeDefined();
    expect(screen.getByText(/Context Fiber/i)).toBeDefined();
    expect(screen.getByText(/Memory Waterworks/i)).toBeDefined();
    expect(screen.getByText(/Safety Scrub/i)).toBeDefined();
    expect(screen.getByText(/Headway/i)).toBeDefined();
    expect(screen.getByTestId('weather-badge')).toBeDefined();

    // Camera mode toggle
    const cameraBtn = screen.getByTestId('camera-toggle-btn');
    expect(cameraBtn.textContent).toMatch(/Isometric/i);
    fireEvent.click(cameraBtn);
    expect(cameraBtn.textContent).toMatch(/Street/i);

    // X-Ray Lens toggle
    fireEvent.click(screen.getByText(/Supply-Chain X-Ray/i));
    expect(screen.getByTestId('scene-lens-status').textContent).toContain('DELIVERABLE_XRAY');

    // Cmd+K toggles TransitPassPalette; Tab inside input MUST NOT toggle Workstation Mode
    fireEvent.keyDown(window, { key: 'k', metaKey: true });
    const paletteDialog = screen.getByRole('dialog', { name: /Transit Pass Fast-Travel/i });
    expect(paletteDialog).toBeDefined();

    const searchInput = within(paletteDialog).getByPlaceholderText(/Jump to zone, citizen, or DLV/i);
    fireEvent.keyDown(searchInput, { key: 'Tab' });
    expect(screen.queryByText(/Workstation Mode/i)).toBeNull();

    // Fast-travel to a deliverable and close palette
    fireEvent.change(searchInput, { target: { value: 'DLV-408' } });
    fireEvent.keyDown(searchInput, { key: 'Enter' });
    expect(screen.queryByRole('dialog')).toBeNull();

    // Tab on window enters Workstation Mode and Approve & Advance advances stage in-place
    fireEvent.keyDown(window, { key: 'Tab' });
    expect(screen.getByText(/Workstation Mode/i)).toBeDefined();
    expect(screen.getAllByTestId('deliverable-passport-surf-dlv-408')).toHaveLength(1);
    expect(
      within(screen.getByTestId('deliverable-passport-surf-dlv-408')).getByText('BOTTLENECK'),
    ).toBeDefined();

    const approveButtons = screen.getAllByRole('button', { name: /Approve & Advance/i });
    fireEvent.click(approveButtons[0]);
    expect(screen.getByTestId('workstation-metro-bar').textContent).toMatch(/IN_TRANSIT_OR_LIVE/i);
    expect(screen.getAllByTestId('deliverable-passport-surf-dlv-408')).toHaveLength(1);
    expect(
      within(screen.getByTestId('deliverable-passport-surf-dlv-408')).getAllByText(
        /In Transit \/ Live/i,
      ).length,
    ).toBeGreaterThan(0);
    expect(
      within(screen.getByTestId('deliverable-passport-surf-dlv-408')).queryByText('BOTTLENECK'),
    ).toBeNull();
    expect(within(screen.getByTestId('workstation-left-pane')).queryByText('BOTTLENECK')).toBeNull();

    // Ctrl+K opens TransitPassPalette and Escape closes it
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    expect(screen.getByRole('dialog', { name: /Transit Pass Fast-Travel/i })).toBeDefined();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();

    // Tab toggles cleanly back to 3D Civic World
    fireEvent.keyDown(window, { key: 'Tab' });
    expect(screen.queryByText(/Workstation Mode/i)).toBeNull();
    expect(screen.getByText(/Supply-Chain X-Ray/i)).toBeDefined();
  });

  it('mounts cleanly under React.StrictMode and preserves Tab / Cmd+K workflows', () => {
    render(
      <React.StrictMode>
        <App />
      </React.StrictMode>,
    );

    expect(screen.getByText(/Supply-Chain X-Ray/i)).toBeDefined();
    fireEvent.keyDown(window, { key: 'k', metaKey: true });
    const dialog = screen.getByRole('dialog', { name: /Transit Pass Fast-Travel/i });
    const input = within(dialog).getByPlaceholderText(/Jump to zone, citizen, or DLV/i);
    fireEvent.change(input, { target: { value: 'DLV-408' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.keyDown(window, { key: 'Tab' });
    expect(screen.getByText(/Workstation Mode/i)).toBeDefined();
  });

  it('probes WebGL on a detached canvas without pre-locking live canvas and swaps desk avatars without recreating renderer', () => {
    const liveCanvas = document.createElement('canvas');
    const liveGetContextSpy = vi.spyOn(liveCanvas, 'getContext');
    const loseContextSpy = vi.fn();

    const probeCanvas = document.createElement('canvas');
    vi.spyOn(probeCanvas, 'getContext').mockImplementation((contextId: string) => {
      if (contextId === 'webgl2') {
        return {
          getExtension: (ext: string) =>
            ext === 'WEBGL_lose_context' ? { loseContext: loseContextSpy } : null,
        } as unknown as WebGL2RenderingContext;
      }
      return null;
    });

    const origCreateElement = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation(((tagName: string) => {
      if (tagName.toLowerCase() === 'canvas') {
        return probeCanvas;
      }
      return origCreateElement(tagName);
    }) as typeof document.createElement);

    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 Chrome/130.0');
    vi.stubGlobal('WebGLRenderingContext', function MockWebGLRenderingContext() {});
    webglSupport.resetWebGLProbeCache();

    expect(webglSupport.canInitializeWebGL()).toBe(true);
    expect(liveGetContextSpy).not.toHaveBeenCalled();
    expect(loseContextSpy).toHaveBeenCalledTimes(1);

    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    webglSupport.resetWebGLProbeCache();

    // Verify CitizenDeskMiniViewport mounts viewport once and swaps only avatar meshes across roster clicks
    const webglProbeSpy = vi.spyOn(webglSupport, 'canInitializeWebGL');
    const avatarBuilderSpy = vi.spyOn(petsGeometry, 'buildCitizenAvatarGroup');
    const citizens: ConnectedCitizen[] = [
      {
        occupantId: 'bot-a',
        displayName: 'Alpha Desk Bot',
        kind: 'WORKSPACE_BOT',
        x: 0,
        y: 0,
        z: 0,
        rotY: 0,
        stratum: 'L0',
      },
      {
        occupantId: 'bot-b',
        displayName: 'Beta Desk Bot',
        kind: 'VISITING_VISA_BOT',
        x: 2,
        y: 0,
        z: 1,
        rotY: 0,
        stratum: 'L+1',
      },
    ];

    render(
      <WorkstationSplitView
        deliverables={[]}
        envelopes={[]}
        citizens={citizens}
        onAction={vi.fn()}
      />,
    );

    expect(webglProbeSpy).toHaveBeenCalledTimes(1);
    expect(avatarBuilderSpy).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: /Beta Desk Bot/i }));
    expect(webglProbeSpy).toHaveBeenCalledTimes(1);
    expect(avatarBuilderSpy).toHaveBeenCalledTimes(2);
  });

  it('sends join_shard on WebSocket open and applies civic_tick without clobbering live capsule state', () => {
    const sockets: Array<{
      url: string;
      sent: string[];
      open: () => void;
      emitMessage: (payload: unknown) => void;
    }> = [];

    class MockWebSocket {
      private listeners = new Map<string, Set<(event: unknown) => void>>();
      readonly sent: string[] = [];

      constructor(public readonly url: string) {
        sockets.push({
          url,
          sent: this.sent,
          open: () => this.dispatch('open', {}),
          emitMessage: (payload: unknown) =>
            this.dispatch('message', { data: JSON.stringify(payload) }),
        });
      }

      addEventListener(type: string, cb: (event: unknown) => void): void {
        let set = this.listeners.get(type);
        if (!set) {
          set = new Set();
          this.listeners.set(type, set);
        }
        set.add(cb);
      }

      removeEventListener(type: string, cb: (event: unknown) => void): void {
        this.listeners.get(type)?.delete(cb);
      }

      send(data: string): void {
        this.sent.push(data);
      }

      close(): void {
        this.listeners.clear();
      }

      private dispatch(type: string, event: unknown): void {
        for (const cb of this.listeners.get(type) ?? []) {
          cb(event);
        }
      }
    }

    vi.stubGlobal('WebSocket', MockWebSocket);

    const syncDeliverablesSpy = vi.spyOn(CivicWorldController.prototype, 'syncDeliverables');
    const syncCitizensSpy = vi.spyOn(CivicWorldController.prototype, 'syncCitizens');
    const applyCivicTickSpy = vi.spyOn(CivicWorldController.prototype, 'applyCivicTick');

    render(<App wsUrl="ws://localhost:3001/ws/world" />);

    expect(sockets).toHaveLength(1);
    expect(sockets[0].url).toBe('ws://localhost:3001/ws/world');

    // Open triggers valid join_shard ClientWorldFrame
    act(() => {
      sockets[0].open();
    });
    expect(sockets[0].sent).toHaveLength(1);
    const sentFrame = ClientWorldFrameSchema.parse(JSON.parse(sockets[0].sent[0]));
    expect(sentFrame).toMatchObject({
      type: 'join_shard',
      occupantId: 'human-founder-1',
      displayName: 'Founder Operator',
      kind: 'HUMAN_USER',
    });

    // Clear post-mount sync counts before live civic_tick arrives
    syncDeliverablesSpy.mockClear();
    syncCitizensSpy.mockClear();

    act(() => {
      sockets[0].emitMessage({
        type: 'civic_tick',
        serverTimeMs: 9_000,
        weather: 'RATE_LIMIT_STORM',
        metroTrams: [
          { tramId: 'metro-tram-1', lineName: 'Civic Loop', stratum: 'L+1', progress01: 0.42 },
        ],
        capsules: [
          {
            deliverableCode: 'DLV-408',
            stage: 'IN_TRANSIT_OR_LIVE',
            stratum: 'L+1',
            progress01: 0.77,
            isBottlenecked: false,
          },
        ],
        bottlenecks: [
          {
            deliverableCode: 'DLV-419',
            stage: 'DETERMINISTIC_QA_GATE',
            queueWaitMs: 660_000,
          },
        ],
      });
    });

    expect(applyCivicTickSpy).toHaveBeenCalledTimes(1);
    // Neither syncDeliverables nor syncCitizens re-runs on civic_tick, preserving live tick capsule positions
    expect(syncDeliverablesSpy).not.toHaveBeenCalled();
    expect(syncCitizensSpy).not.toHaveBeenCalled();

    expect(screen.getByTestId('weather-badge').textContent).toMatch(/Rate-Limit Storm/i);
    expect(screen.getByRole('button', { name: 'DLV-419' })).toBeDefined();
    expect(screen.queryByRole('button', { name: 'DLV-408' })).toBeNull();
  });
});
