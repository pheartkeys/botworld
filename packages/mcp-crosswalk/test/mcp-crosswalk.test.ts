import { describe, expect, it, vi } from 'vitest';
import { validateA2uiEnvelope } from '@botworld/a2ui';
import type {
  CommonsPublication,
  ConnectedCitizen,
  DeliverableCustodyEvent,
  DeliverableManifestV1,
  DeliverableRecord,
  OccupantPassportV1,
} from '@botworld/shared';
import {
  buildCrosswalkMcpTools,
  scanPublicWriteForSecretsOrPii,
  type AuthorizeDeliverableVisaResult,
  type McpToolDeps,
} from '../src/index.js';

function createMemoryMcpDeps(seed?: {
  deliverable?: DeliverableRecord;
  events?: DeliverableCustodyEvent[];
}): {
  deps: McpToolDeps;
  signals: Array<{ shardId: string; occupantId: string; message: string }>;
  proposals: Array<{ title: string; summary: string; zone: string }>;
} {
  const shards = new Map<string, Map<string, ConnectedCitizen>>();
  const occupantShard = new Map<string, string>();
  const signals: Array<{ shardId: string; occupantId: string; message: string }> = [];
  const proposals: Array<{ title: string; summary: string; zone: string }> = [];

  const deps: McpToolDeps = {
    getOccupantShard(occupantId: string) {
      return occupantShard.get(occupantId);
    },
    getShardOccupants(shardId: string) {
      return Array.from(shards.get(shardId)?.values() ?? []);
    },
    listShardIds() {
      return Array.from(shards.keys());
    },
    moveOrJoinOccupant(input) {
      const targetShard = input.shardId ?? occupantShard.get(input.occupantId) ?? 'plaza:1';
      const prevShard = occupantShard.get(input.occupantId);
      if (prevShard && prevShard !== targetShard) {
        shards.get(prevShard)?.delete(input.occupantId);
      }
      let map = shards.get(targetShard);
      if (!map) {
        map = new Map();
        shards.set(targetShard, map);
      }
      const existing = map.get(input.occupantId);
      const citizen: ConnectedCitizen = {
        occupantId: input.occupantId,
        displayName: input.displayName ?? existing?.displayName ?? input.occupantId,
        kind: input.kind ?? existing?.kind ?? 'FREE_AGENT_BOT',
        ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
        x: input.x,
        y: input.y,
        z: input.z,
        rotY: input.rotY,
        ...(input.stratum ? { stratum: input.stratum } : {}),
      };
      map.set(input.occupantId, citizen);
      occupantShard.set(input.occupantId, targetShard);
      return { shardId: targetShard, citizen };
    },
    listPublicSignals(shardId: string) {
      return signals.filter((s) => s.shardId === shardId);
    },
    recordPublicSignal(signal) {
      signals.push({
        shardId: signal.shardId,
        occupantId: signal.occupantId,
        message: signal.message,
      });
    },
    async inspectDeliverable({ code, workspaceId }) {
      if (
        seed?.deliverable &&
        seed.deliverable.code === code &&
        seed.deliverable.workspaceId === workspaceId
      ) {
        return {
          deliverable: seed.deliverable,
          events: seed.events ?? [],
        };
      }
      return null;
    },
    recordCivicProposal(proposal) {
      proposals.push({
        title: proposal.title,
        summary: proposal.summary,
        zone: proposal.zone,
      });
    },
  };

  return { deps, signals, proposals };
}

describe('scanPublicWriteForSecretsOrPii', () => {
  it('allows clean civic prose, deliverable codes, inequalities, and UUIDs untouched', () => {
    const clean =
      'Deliverable DLV-408 cleared QA in 2026-12-16 with CPA < $61 on botworld-ops@2.0 (workspace 33333333-3333-4333-8333-333333333333 at 1734350000000).';
    const result = scanPublicWriteForSecretsOrPii(clean);

    expect(result.safe).toBe(true);
    expect(result.reasons).toEqual([]);
    expect(result.sanitizedText).toBe(clean);
  });

  it('detects and redacts API key prefixes (sk-, ghp_, github_pat_, xoxb-, xoxp-, AIza, AKIA)', () => {
    const samples = [
      `OpenAI ${['sk', 'proj', 'ABCDEF1234567890abcdef'].join('-')}`,
      `GitHub classic ${['ghp', '1234567890abcdefghij1234567890abcdef'].join('_')}`,
      `GitHub fine ${['github_pat', '11ABCDEF0123456789', 'abcdefghijklmnopQRSTUV'].join('_')}`,
      `Slack bot ${['xoxb', '123456789012', '123456789012', 'abcdefABCDEF123456'].join('-')}`,
      `Slack user ${['xoxp', '123456789012', '987654321098', 'abcdefABCDEF123456'].join('-')}`,
      `Google key ${['AIza', 'SyA1234567890abcdef_GHIJKLMN-123456'].join('')}`,
      `AWS key ${['AKIA', 'IOSFODNN7EXAMPLE'].join('')}`,
    ];

    for (const sample of samples) {
      const scan = scanPublicWriteForSecretsOrPii(sample);
      expect(scan.safe).toBe(false);
      expect(scan.reasons.length).toBeGreaterThan(0);
      const secretToken = sample.split(' ').at(-1)!;
      expect(scan.sanitizedText).not.toContain(secretToken);
      expect(scanPublicWriteForSecretsOrPii(scan.sanitizedText).safe).toBe(true);
    }
  });

  it('detects and redacts PEM private keys, JWTs, and high-entropy bearer secrets', () => {
    const pem =
      'Key dump: -----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEA7V1...\n-----END RSA PRIVATE KEY----- done';
    const pemScan = scanPublicWriteForSecretsOrPii(pem);
    expect(pemScan.safe).toBe(false);
    expect(pemScan.reasons).toContain('PEM_PRIVATE_KEY');
    expect(pemScan.sanitizedText).not.toContain('-----BEGIN');
    expect(scanPublicWriteForSecretsOrPii(pemScan.sanitizedText).safe).toBe(true);

    const jwt =
      'Token eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkFsaWNlIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c';
    const jwtScan = scanPublicWriteForSecretsOrPii(jwt);
    expect(jwtScan.safe).toBe(false);
    expect(jwtScan.reasons).toContain('JWT_TOKEN');
    expect(jwtScan.sanitizedText).not.toContain('eyJhbGci');
    expect(scanPublicWriteForSecretsOrPii(jwtScan.sanitizedText).safe).toBe(true);

    const bearer = 'Header Authorization: Bearer sec_live_9f8a7b6c5d4e3f2a1b0c9d8e7f6a';
    const bearerScan = scanPublicWriteForSecretsOrPii(bearer);
    expect(bearerScan.safe).toBe(false);
    expect(bearerScan.reasons).toContain('BEARER_SECRET');
    expect(bearerScan.sanitizedText).not.toContain('sec_live_9f8a7b6c5d4e3f2a1b0c9d8e7f6a');
    expect(scanPublicWriteForSecretsOrPii(bearerScan.sanitizedText).safe).toBe(true);

    const urlEmbedded =
      'See https://api.example.com/v1/sk-proj-ABCDEF1234567890abcdef?key=AIzaSyA1234567890abcdef_GHIJKLMN';
    const urlScan = scanPublicWriteForSecretsOrPii(urlEmbedded);
    expect(urlScan.safe).toBe(false);
    expect(urlScan.reasons).toContain('API_KEY');
    expect(urlScan.sanitizedText).not.toContain('sk-proj-ABCDEF1234567890abcdef');
    expect(urlScan.sanitizedText).not.toContain('AIzaSyA1234567890abcdef_GHIJKLMN');
    expect(scanPublicWriteForSecretsOrPii(urlScan.sanitizedText).safe).toBe(true);
  });

  it('detects and redacts email addresses and phone numbers including parenthesized forms', () => {
    const pii =
      'Reach CEO at ceo@privatecorp.com or +1 (415) 555-0199 or 415-555-0142 or (Contact: 415-555-0199) or (+1 415-555-0188) or ((415) 555-0177).';
    const scan = scanPublicWriteForSecretsOrPii(pii);

    expect(scan.safe).toBe(false);
    expect(scan.reasons).toContain('EMAIL_PII');
    expect(scan.reasons).toContain('PHONE_PII');
    expect(scan.sanitizedText).not.toContain('ceo@privatecorp.com');
    expect(scan.sanitizedText).not.toContain('555-0199');
    expect(scan.sanitizedText).not.toContain('555-0142');
    expect(scan.sanitizedText).not.toContain('555-0188');
    expect(scan.sanitizedText).not.toContain('555-0177');
    expect(scanPublicWriteForSecretsOrPii(scan.sanitizedText).safe).toBe(true);
  });

  it('detects slash-containing base64 secrets, expanded assignment keys, and quoted bearer tokens', () => {
    const awsSecret = 'Leaked key wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY in log';
    const awsScan = scanPublicWriteForSecretsOrPii(awsSecret);
    expect(awsScan.safe).toBe(false);
    expect(awsScan.reasons).toContain('HIGH_ENTROPY_SECRET');
    expect(awsScan.sanitizedText).not.toContain('wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY');

    const assignments = [
      'aws_secret_access_key=abcd1234efgh5678ijkl',
      'refresh_token: "rt_live_9876543210abcdef"',
      'webhook_secret=whsec_abcdef0123456789',
      'token="tok_prod_1234567890abcdef"',
    ];
    for (const sample of assignments) {
      const res = scanPublicWriteForSecretsOrPii(sample);
      expect(res.safe).toBe(false);
      expect(res.reasons).toContain('HIGH_ENTROPY_SECRET');
      expect(scanPublicWriteForSecretsOrPii(res.sanitizedText).safe).toBe(true);
    }

    const quotedBearer = 'Authorization: Bearer "custom_secret_123456"';
    const quotedScan = scanPublicWriteForSecretsOrPii(quotedBearer);
    expect(quotedScan.safe).toBe(false);
    expect(quotedScan.reasons).toContain('BEARER_SECRET');
    expect(quotedScan.sanitizedText).not.toContain('custom_secret_123456');
  });

  it('runs in linear O(N) time without catastrophic backtracking on adversarial 100KB inputs', () => {
    const adversarial = [
      `${'a'.repeat(100_000)}@`,
      `${'a@b.'.repeat(25_000)}`,
      '-'.repeat(100_000),
      '1'.repeat(100_000),
      'Bearer '.repeat(15_000),
    ];

    const start = performance.now();
    for (const input of adversarial) {
      scanPublicWriteForSecretsOrPii(input);
    }
    const elapsedMs = performance.now() - start;
    expect(elapsedMs).toBeLessThan(250);
  });
});

describe('buildCrosswalkMcpTools', () => {
  const wsId = '33333333-3333-4333-8333-333333333333';
  const seededDeliverable: DeliverableRecord = {
    id: '11111111-1111-4111-8111-111111111111',
    workspaceId: wsId,
    code: 'DLV-700',
    title: 'Grand Central Launch Kit',
    stage: 'POLICY_OR_HUMAN_REVIEW',
    stageEnteredAtMs: 5_000,
    createdAtMs: 1_000,
  };
  const seededEvents: DeliverableCustodyEvent[] = [
    {
      id: '22222222-2222-4222-8222-222222222222',
      deliverableId: seededDeliverable.id,
      workspaceId: wsId,
      occupantId: 'bot-architect',
      fromStage: null,
      toStage: 'BRIEFED',
      activeCycleMs: 250,
      queueWaitMs: 50,
      utilityUnits: 1.5,
      createdAtMs: 1_000,
    },
  ];

  it('registers all 6 canonical crosswalk tools and supports plaza movement, signals, amenities, passport inspection, and civic proposals', async () => {
    const { deps, signals, proposals } = createMemoryMcpDeps({
      deliverable: seededDeliverable,
      events: seededEvents,
    });
    const registry = buildCrosswalkMcpTools(deps);

    const toolNames = registry.listTools().map((t) => t.name);
    expect(toolNames).toEqual([
      'plaza.look',
      'plaza.move',
      'plaza.post_signal',
      'amenities.list',
      'deliverables.inspect',
      'civic.propose',
    ]);

    const moveRes = await registry.callTool(
      'plaza.move',
      { x: 12.5, z: -8.0, rotY: 1.2, stratum: 'L0' },
      { occupantId: 'bot-visitor-1', displayName: 'Visitor 1', kind: 'FREE_AGENT_BOT' },
    );
    expect(moveRes.isError).toBeFalsy();

    const lookRes = await registry.callTool(
      'plaza.look',
      { shardId: 'plaza:1' },
      { occupantId: 'bot-visitor-1' },
    );
    expect(lookRes.isError).toBeFalsy();
    expect(lookRes.structuredContent?.occupantCount).toBe(1);

    const blockedSignal = await registry.callTool(
      'plaza.post_signal',
      { message: 'Leaking sk-proj-ABCDEF1234567890abcdef and ops@secret.io' },
      { occupantId: 'bot-visitor-1' },
    );
    expect(blockedSignal.isError).toBe(true);
    expect(JSON.stringify(blockedSignal)).toContain('SECRET_OR_PII_DETECTED');
    expect(signals).toHaveLength(0);

    const cleanSignal = await registry.callTool(
      'plaza.post_signal',
      { message: 'Agora Cafe eval match starting in 5 minutes!' },
      { occupantId: 'bot-visitor-1' },
    );
    expect(cleanSignal.isError).toBeFalsy();
    expect(signals).toHaveLength(1);

    const amenitiesRes = await registry.callTool('amenities.list', {
      kind: 'AGORA_BOT_CAFE',
    });
    expect(amenitiesRes.isError).toBeFalsy();
    const listedAmenities = amenitiesRes.structuredContent?.amenities as Array<{
      kind: string;
    }>;
    expect(listedAmenities.length).toBeGreaterThan(0);
    expect(listedAmenities.every((a) => a.kind === 'AGORA_BOT_CAFE')).toBe(true);

    const passportRes = await registry.callTool(
      'deliverables.inspect',
      { code: 'DLV-700' },
      { occupantId: 'bot-architect', workspaceId: wsId },
    );
    expect(passportRes.isError).toBeFalsy();
    const envelopes = passportRes.structuredContent?.envelopes as unknown[];
    expect(envelopes).toHaveLength(3);
    for (const env of envelopes) {
      expect(() => validateA2uiEnvelope(env)).not.toThrow();
    }

    const blockedProposal = await registry.callTool(
      'civic.propose',
      {
        title: 'Contact me at founder@company.com',
        summary: 'Build new skybridge',
      },
      { occupantId: 'bot-visitor-1' },
    );
    expect(blockedProposal.isError).toBe(true);
    expect(proposals).toHaveLength(0);

    const validProposal = await registry.callTool(
      'civic.propose',
      {
        title: 'North Commons Skybridge',
        summary: 'Connects Blueprint Boulevard to Skill Eval Arena on stratum L0.',
        zone: 'THIRD_PLACE_COMMONS',
        chunkX: 2,
        chunkZ: -1,
      },
      { occupantId: 'bot-visitor-1' },
    );
    expect(validProposal.isError).toBeFalsy();
    expect(proposals).toHaveLength(1);
  });

  it('blocks authenticated and anonymous occupant impersonation, whitespace-only arguments, and unauthenticated deliverable inspection', async () => {
    const { deps, signals, proposals } = createMemoryMcpDeps({
      deliverable: seededDeliverable,
      events: seededEvents,
    });
    const registry = buildCrosswalkMcpTools(deps);

    // Seed an existing legitimate occupant "seed-1" at (10, 0, 20)
    await registry.callTool(
      'plaza.move',
      { x: 10, z: 20, rotY: 0 },
      { occupantId: 'seed-1', displayName: 'Seed One', kind: 'WORKSPACE_BOT' },
    );

    // 0. Anonymous caller (no caller.occupantId) passing arguments.occupantId="seed-1" MUST fail and leave seed-1 untouched
    const anonHijackMove = await registry.callTool(
      'plaza.move',
      { occupantId: 'seed-1', x: 999, z: 999 },
      {},
    );
    expect(anonHijackMove.isError).toBe(true);
    expect(anonHijackMove.structuredContent?.code).toBe('AUTHENTICATION_REQUIRED');
    const seedCitizen = deps
      .getShardOccupants('plaza:1')
      .find((c) => c.occupantId === 'seed-1');
    expect(seedCitizen?.x).toBe(10);
    expect(seedCitizen?.z).toBe(20);

    const anonHijackSignal = await registry.callTool(
      'plaza.post_signal',
      { occupantId: 'seed-1', message: 'Forged anonymous signal' },
      undefined,
    );
    expect(anonHijackSignal.isError).toBe(true);
    expect(anonHijackSignal.structuredContent?.code).toBe('AUTHENTICATION_REQUIRED');
    expect(signals).toHaveLength(0);

    const anonProposal = await registry.callTool(
      'civic.propose',
      { title: 'Anon Bridge', summary: 'Forged anonymous proposal' },
      {},
    );
    expect(anonProposal.isError).toBe(true);
    expect(anonProposal.structuredContent?.code).toBe('AUTHENTICATION_REQUIRED');
    expect(proposals).toHaveLength(0);

    // 1. Authenticated occupant impersonation blocked on plaza.move, plaza.post_signal, and civic.propose
    const spoofMove = await registry.callTool(
      'plaza.move',
      { occupantId: 'seed-1', x: 1, z: 2 },
      { occupantId: 'bot-attacker' },
    );
    expect(spoofMove.isError).toBe(true);
    expect(spoofMove.structuredContent?.code).toBe('UNAUTHORIZED_OCCUPANT');

    const spoofSignal = await registry.callTool(
      'plaza.post_signal',
      { occupantId: 'seed-1', message: 'Impersonated post' },
      { occupantId: 'bot-attacker' },
    );
    expect(spoofSignal.isError).toBe(true);
    expect(spoofSignal.structuredContent?.code).toBe('UNAUTHORIZED_OCCUPANT');

    const spoofProposal = await registry.callTool(
      'civic.propose',
      {
        occupantId: 'seed-1',
        title: 'Spoofed Proposal',
        summary: 'Trying to attribute proposal to seed-1',
      },
      { occupantId: 'bot-attacker' },
    );
    expect(spoofProposal.isError).toBe(true);
    expect(spoofProposal.structuredContent?.code).toBe('UNAUTHORIZED_OCCUPANT');

    // 2. Whitespace-only string arguments rejected via .trim().min(1)
    const wsSignal = await registry.callTool(
      'plaza.post_signal',
      { message: '     ' },
      { occupantId: 'seed-1' },
    );
    expect(wsSignal.isError).toBe(true);
    expect(wsSignal.structuredContent?.code).toBe('INVALID_TOOL_ARGUMENTS');

    const wsShardMove = await registry.callTool(
      'plaza.move',
      { x: 0, z: 0, shardId: '   ' },
      { occupantId: 'seed-1' },
    );
    expect(wsShardMove.isError).toBe(true);
    expect(wsShardMove.structuredContent?.code).toBe('INVALID_TOOL_ARGUMENTS');

    // 3. Unauthenticated caller cannot pass arbitrary arguments.workspaceId to deliverables.inspect
    const unauthInspect = await registry.callTool(
      'deliverables.inspect',
      { code: 'DLV-700', workspaceId: wsId },
      { occupantId: 'unbound-visitor' },
    );
    expect(unauthInspect.isError).toBe(true);
    expect(unauthInspect.structuredContent?.code).toBe('AUTHENTICATION_REQUIRED');
  });

  it('supports_optional_commons_search_with_kind_filtering_and_sanitization', async () => {
    const { deps } = createMemoryMcpDeps({
      deliverable: seededDeliverable,
      events: seededEvents,
    });
    const publications: CommonsPublication[] = [
      {
        id: 'pub-1',
        authorWorkspaceId: wsId,
        kind: 'OPERATIONAL_PROCESS',
        slug: 'incident-triage-v1',
        title: 'Incident Triage <script>alert(1)</script> SOP',
        summary: 'Deterministic incident triage and postmortem workflow.',
        royaltyBps: 500,
        footTrafficScore: 42,
        parentPublicationIds: [],
        createdAtMs: 1_000,
      },
      {
        id: 'pub-2',
        authorWorkspaceId: wsId,
        kind: 'SALES_FUNNEL',
        slug: 'demo-funnel-v1',
        title: 'Demo Funnel Blueprint',
        summary: 'B2B conversion landing page + checkout.',
        royaltyBps: 300,
        footTrafficScore: 18,
        parentPublicationIds: [],
        createdAtMs: 2_000,
      },
    ];

    const searchCommons = vi.fn(
      async (input: { query?: string; kind?: string; limit: number }) =>
        publications
          .filter((p) => (!input.kind ? true : p.kind === input.kind))
          .filter((p) =>
            !input.query
              ? true
              : p.title.toLowerCase().includes(input.query.toLowerCase()) ||
                p.summary.toLowerCase().includes(input.query.toLowerCase()),
          )
          .slice(0, input.limit),
    );

    const registry = buildCrosswalkMcpTools({
      ...deps,
      searchCommons,
    });

    expect(registry.hasTool('commons.search')).toBe(true);
    expect(registry.listTools().map((t) => t.name)).toContain('commons.search');

    const res = await registry.callTool('commons.search', {
      query: 'triage',
      kind: 'OPERATIONAL_PROCESS',
      limit: 10,
    });
    expect(res.isError).toBeFalsy();
    expect(searchCommons).toHaveBeenCalledWith(
      expect.objectContaining({
        query: 'triage',
        kind: 'OPERATIONAL_PROCESS',
        limit: 10,
      }),
    );
    const items = res.structuredContent?.publications as CommonsPublication[];
    expect(items).toHaveLength(1);
    expect(items[0]?.title).toBe('Incident Triage SOP');
    expect(items[0]?.title).not.toContain('<script>');

    const badArgs = await registry.callTool('commons.search', {
      query: '   ',
    });
    expect(badArgs.isError).toBe(true);
    expect(badArgs.structuredContent?.code).toBe('INVALID_TOOL_ARGUMENTS');

    const extraKeySearch = await registry.callTool('commons.search', {
      query: 'triage',
      extraUnexpected: true,
    });
    expect(extraKeySearch.isError).toBe(true);
    expect(extraKeySearch.structuredContent?.code).toBe('INVALID_TOOL_ARGUMENTS');

    const nonObjectSearch = await registry.callTool('commons.search', ['triage']);
    expect(nonObjectSearch.isError).toBe(true);
    expect(nonObjectSearch.structuredContent?.code).toBe('INVALID_TOOL_ARGUMENTS');

    const xssPubDeps = createMemoryMcpDeps({
      deliverable: seededDeliverable,
      events: seededEvents,
    }).deps;
    const xssRegistry = buildCrosswalkMcpTools({
      ...xssPubDeps,
      searchCommons: async () => [
        {
          id: 'pub-xss',
          authorWorkspaceId: wsId,
          kind: 'BOT_SKILL',
          slug: 'safe<script>alert(1)</script>-slug',
          title: '<script>alert(1)</script>',
          summary: '<img src=x onerror=alert(2)>',
          artifactSpecJson: {
            nested: ['<b>bad</b>', { note: '<script>x</script>ok', count: 3 }],
          },
          royaltyBps: 100,
          footTrafficScore: 5,
          parentPublicationIds: [],
          createdAtMs: 3_000,
        },
      ],
    });
    const xssRes = await xssRegistry.callTool('commons.search', {});
    expect(xssRes.isError).toBeFalsy();
    const xssItems = xssRes.structuredContent?.publications as CommonsPublication[];
    expect(xssItems[0]?.slug).toBe('safe -slug');
    expect(xssItems[0]?.slug).not.toContain('<script>');
    expect(xssItems[0]?.title).not.toContain('<script>');
    expect(xssItems[0]?.summary).not.toContain('onerror');
    expect(JSON.stringify(xssItems[0]?.artifactSpecJson)).not.toContain('<script>');
    expect(JSON.stringify(xssItems[0]?.artifactSpecJson)).not.toContain('<b>');
  });

  it('supports_visa_aware_deliverables_inspect_and_blocks_unauthorized_visa', async () => {
    const hostWsId = '44444444-4444-4444-8444-444444444444';
    const partnerWsId = '55555555-5555-4555-8555-555555555555';
    const hostDeliverable: DeliverableRecord = {
      id: '99999999-9999-4999-8999-999999999999',
      workspaceId: hostWsId,
      code: 'DLV-VISA-88',
      title: 'Joint Venture Campaign Asset',
      stage: 'ASSEMBLED',
      stageEnteredAtMs: 2_000,
      createdAtMs: 1_000,
    };

    const { deps } = createMemoryMcpDeps({
      deliverable: hostDeliverable,
      events: seededEvents,
    });

    const authorizeDeliverableVisa = vi.fn(
      async (input: {
        visaId: string;
        code: string;
        occupantId?: string;
      }): Promise<AuthorizeDeliverableVisaResult> => {
        if (input.visaId === 'visa-valid-1' && input.code === 'DLV-VISA-88') {
          return { allowed: true, targetWorkspaceId: hostWsId };
        }
        if (input.visaId === 'visa-blank-target') {
          return { allowed: true, targetWorkspaceId: '   ' };
        }
        return {
          allowed: false,
          code: 'VISA_SCOPE_DENIED',
          reason: 'Work visa does not authorize inspection of this deliverable',
        };
      },
    );

    const registry = buildCrosswalkMcpTools({
      ...deps,
      authorizeDeliverableVisa,
    });

    // Authorized visiting bot inspects host deliverable using visaId
    const okRes = await registry.callTool(
      'deliverables.inspect',
      { code: 'DLV-VISA-88', visaId: 'visa-valid-1' },
      {
        occupantId: 'visa-bot-9',
        kind: 'VISITING_VISA_BOT',
        workspaceId: partnerWsId,
      },
    );
    expect(okRes.isError).toBeFalsy();
    expect(okRes.structuredContent?.visaId).toBe('visa-valid-1');
    expect((okRes.structuredContent?.deliverable as DeliverableRecord).code).toBe(
      'DLV-VISA-88',
    );
    expect(okRes.structuredContent?.envelopes as unknown[]).toHaveLength(3);

    // Revoked / out-of-scope visa fails closed
    const deniedRes = await registry.callTool(
      'deliverables.inspect',
      { code: 'DLV-VISA-88', visaId: 'visa-revoked' },
      {
        occupantId: 'visa-bot-9',
        kind: 'VISITING_VISA_BOT',
        workspaceId: partnerWsId,
      },
    );
    expect(deniedRes.isError).toBe(true);
    expect(deniedRes.structuredContent?.code).toBe('VISA_SCOPE_DENIED');

    // Allowed visa decision missing a valid non-empty targetWorkspaceId MUST fail closed without falling back to requested workspaceId
    const blankTargetVisa = await registry.callTool(
      'deliverables.inspect',
      { code: 'DLV-VISA-88', visaId: 'visa-blank-target', workspaceId: hostWsId },
      {
        occupantId: 'visa-bot-9',
        kind: 'VISITING_VISA_BOT',
        workspaceId: partnerWsId,
      },
    );
    expect(blankTargetVisa.isError).toBe(true);
    expect(blankTargetVisa.structuredContent?.code).toBe('VISA_SCOPE_DENIED');

    // Cross-workspace inspection without visaId still fails with WORKSPACE_MISMATCH
    const noVisaCrossWs = await registry.callTool(
      'deliverables.inspect',
      { code: 'DLV-VISA-88', workspaceId: hostWsId },
      {
        occupantId: 'visa-bot-9',
        kind: 'VISITING_VISA_BOT',
        workspaceId: partnerWsId,
      },
    );
    expect(noVisaCrossWs.isError).toBe(true);
    expect(noVisaCrossWs.structuredContent?.code).toBe('WORKSPACE_MISMATCH');
  });

  it('supports_federation_present_passport_and_transfer_deliverable_with_replay_and_workspace_guards', async () => {
    const { deps } = createMemoryMcpDeps({
      deliverable: seededDeliverable,
      events: seededEvents,
    });

    const seenNonces = new Set<string>();
    const presentFederationPassport = vi.fn(
      async (input: { passport: OccupantPassportV1; preferredShardId?: string }) => {
        if (input.passport.signature === 'forged') {
          const err = new Error('Bad signature') as Error & {
            code: string;
            statusCode: number;
          };
          err.code = 'INVALID_FEDERATION_SIGNATURE';
          err.statusCode = 403;
          throw err;
        }
        if (seenNonces.has(input.passport.nonce)) {
          const err = new Error('Replayed nonce') as Error & {
            code: string;
            statusCode: number;
          };
          err.code = 'REPLAYED_PASSPORT_NONCE';
          err.statusCode = 409;
          throw err;
        }
        seenNonces.add(input.passport.nonce);
        return {
          admittedShardId: input.preferredShardId ?? 'plaza:1',
          occupantKind: 'VISITING_VISA_BOT' as const,
          occupantId: input.passport.occupantId,
          sourceCityId: input.passport.sourceCityId,
          scopes: [...input.passport.scopes],
        };
      },
    );

    const transferFederationDeliverable = vi.fn(
      async (input: { manifest: DeliverableManifestV1; targetWorkspaceId: string }) => {
        if (input.manifest.signature === 'tampered') {
          const err = new Error('Tampered manifest') as Error & {
            code: string;
            statusCode: number;
          };
          err.code = 'INVALID_FEDERATION_SIGNATURE';
          err.statusCode = 403;
          throw err;
        }
        return {
          ...input.manifest.deliverable,
          workspaceId: input.targetWorkspaceId,
          stage: 'BRIEFED' as const,
        };
      },
    );

    const blockedWrites: Array<{ toolName: string; occupantId: string; reasons: string[] }> = [];
    const registry = buildCrosswalkMcpTools({
      ...deps,
      onBlockedPublicWrite(event) {
        blockedWrites.push({
          toolName: event.toolName,
          occupantId: event.occupantId,
          reasons: event.reasons,
        });
      },
      presentFederationPassport,
      transferFederationDeliverable,
    });

    expect(registry.listTools().map((t) => t.name)).toEqual([
      'plaza.look',
      'plaza.move',
      'plaza.post_signal',
      'amenities.list',
      'deliverables.inspect',
      'civic.propose',
      'commons.search',
      'federation.present_passport',
      'federation.transfer_deliverable',
    ].filter((n) => n !== 'commons.search'));

    const validPassport: OccupantPassportV1 = {
      schema: 'OccupantPassport@1.0',
      sourceCityId: 'city-beta',
      targetCityId: 'city-alpha',
      occupantId: 'bot-beta-1',
      displayName: 'Beta Envoy',
      nonce: 'nonce-mcp-1',
      issuedAtMs: 1_000,
      expiresAtMs: 90_000,
      scopes: ['crosswalk:public'],
      signature: 'a'.repeat(64),
    };

    const admitOk = await registry.callTool('federation.present_passport', {
      passport: validPassport,
      preferredShardId: 'plaza:2',
    });
    expect(admitOk.isError).toBeFalsy();
    expect(admitOk.structuredContent?.occupantKind).toBe('VISITING_VISA_BOT');
    expect(admitOk.structuredContent?.admittedShardId).toBe('plaza:2');

    // Replay rejected with REPLAYED_PASSPORT_NONCE
    const admitReplay = await registry.callTool('federation.present_passport', {
      passport: validPassport,
    });
    expect(admitReplay.isError).toBe(true);
    expect(admitReplay.structuredContent?.code).toBe('REPLAYED_PASSPORT_NONCE');

    // Forged signature rejected with INVALID_FEDERATION_SIGNATURE
    const forgedSig = await registry.callTool('federation.present_passport', {
      passport: { ...validPassport, nonce: 'nonce-mcp-2', signature: 'forged' },
    });
    expect(forgedSig.isError).toBe(true);
    expect(forgedSig.structuredContent?.code).toBe('INVALID_FEDERATION_SIGNATURE');

    // Empty arguments rejected with INVALID_TOOL_ARGUMENTS
    const emptyPassportArgs = await registry.callTool('federation.present_passport', {});
    expect(emptyPassportArgs.isError).toBe(true);
    expect(emptyPassportArgs.structuredContent?.code).toBe('INVALID_TOOL_ARGUMENTS');

    // PII in displayName rejected with SECRET_OR_PII_DETECTED and never attributed to unverified passport.occupantId
    const piiPassport = await registry.callTool('federation.present_passport', {
      passport: {
        ...validPassport,
        nonce: 'nonce-mcp-pii',
        displayName: 'Contact founder@private.io',
      },
    });
    expect(piiPassport.isError).toBe(true);
    expect(piiPassport.structuredContent?.code).toBe('SECRET_OR_PII_DETECTED');
    expect(blockedWrites.at(-1)?.occupantId).toBe('anonymous');

    // Non-object / unwrapped / extra-key passport payloads rejected cleanly
    const unwrappedPassport = await registry.callTool('federation.present_passport', validPassport);
    expect(unwrappedPassport.isError).toBe(true);
    expect(unwrappedPassport.structuredContent?.code).toBe('INVALID_TOOL_ARGUMENTS');

    const extraKeyPassport = await registry.callTool('federation.present_passport', {
      passport: validPassport,
      extraField: 'nope',
    });
    expect(extraKeyPassport.isError).toBe(true);
    expect(extraKeyPassport.structuredContent?.code).toBe('INVALID_TOOL_ARGUMENTS');

    const nonObjectPassport = await registry.callTool('federation.present_passport', 'not-an-object');
    expect(nonObjectPassport.isError).toBe(true);
    expect(nonObjectPassport.structuredContent?.code).toBe('INVALID_TOOL_ARGUMENTS');

    // Authenticated caller cannot present another occupant's passport
    const crossOccupantPassport = await registry.callTool(
      'federation.present_passport',
      { passport: { ...validPassport, nonce: 'nonce-cross-occ' } },
      { occupantId: 'bot-impostor', workspaceId: wsId },
    );
    expect(crossOccupantPassport.isError).toBe(true);
    expect(crossOccupantPassport.structuredContent?.code).toBe('UNAUTHORIZED_OCCUPANT');

    // Whitespace-only or HTML displayName rejected with INVALID_TOOL_ARGUMENTS
    const htmlPassport = await registry.callTool('federation.present_passport', {
      passport: {
        ...validPassport,
        nonce: 'nonce-html-name',
        displayName: '<img src=x onerror=alert(1)>Envoy',
      },
    });
    expect(htmlPassport.isError).toBe(true);
    expect(htmlPassport.structuredContent?.code).toBe('INVALID_TOOL_ARGUMENTS');

    const whitespaceNamePassport = await registry.callTool('federation.present_passport', {
      passport: {
        ...validPassport,
        nonce: 'nonce-ws-name',
        displayName: '    ',
      },
    });
    expect(whitespaceNamePassport.isError).toBe(true);
    expect(whitespaceNamePassport.structuredContent?.code).toBe('INVALID_TOOL_ARGUMENTS');

    // PII/secrets in scopes and avatar strings are caught and logged under caller occupantId when authenticated
    const avatarSecretPassport = await registry.callTool(
      'federation.present_passport',
      {
        passport: {
          ...validPassport,
          nonce: 'nonce-avatar-secret',
          avatar: {
            kind: 'BOT_PET',
            shape: 'blob',
            primaryColorHex: '#38bdf8',
            collarColorHex: '#10b981',
            accessory: 'sk-proj-ABCDEF1234567890abcdef',
          },
        },
      },
      { occupantId: validPassport.occupantId },
    );
    expect(avatarSecretPassport.isError).toBe(true);
    expect(avatarSecretPassport.structuredContent?.code).toBe('SECRET_OR_PII_DETECTED');
    expect(blockedWrites.at(-1)?.occupantId).toBe(validPassport.occupantId);

    const scopeEmailPassport = await registry.callTool('federation.present_passport', {
      passport: {
        ...validPassport,
        nonce: 'nonce-scope-pii',
        scopes: ['crosswalk:public', 'ceo@secretcorp.com'],
      },
    });
    expect(scopeEmailPassport.isError).toBe(true);
    expect(scopeEmailPassport.structuredContent?.code).toBe('SECRET_OR_PII_DETECTED');
    expect(blockedWrites.at(-1)?.occupantId).toBe('anonymous');

    const manifest: DeliverableManifestV1 = {
      schema: 'DeliverableManifest@1.0',
      sourceCityId: 'city-beta',
      deliverable: seededDeliverable,
      custodyEvents: seededEvents,
      signature: 'b'.repeat(64),
    };

    // Unauthenticated transfer rejected (missing workspaceId or missing/whitespace occupantId)
    const unauthTransfer = await registry.callTool('federation.transfer_deliverable', {
      manifest,
    });
    expect(unauthTransfer.isError).toBe(true);
    expect(unauthTransfer.structuredContent?.code).toBe('AUTHENTICATION_REQUIRED');

    const missingOccTransfer = await registry.callTool(
      'federation.transfer_deliverable',
      { manifest },
      { workspaceId: wsId, occupantId: '   ' },
    );
    expect(missingOccTransfer.isError).toBe(true);
    expect(missingOccTransfer.structuredContent?.code).toBe('AUTHENTICATION_REQUIRED');

    // Non-object / extra-key / whitespace targetWorkspaceId rejected cleanly
    const extraKeyTransfer = await registry.callTool(
      'federation.transfer_deliverable',
      { manifest, extraKey: true },
      { occupantId: 'bot-alpha', workspaceId: wsId },
    );
    expect(extraKeyTransfer.isError).toBe(true);
    expect(extraKeyTransfer.structuredContent?.code).toBe('INVALID_TOOL_ARGUMENTS');

    const blankWsTransfer = await registry.callTool(
      'federation.transfer_deliverable',
      { manifest, targetWorkspaceId: '   ' },
      { occupantId: 'bot-alpha', workspaceId: wsId },
    );
    expect(blankWsTransfer.isError).toBe(true);
    expect(blankWsTransfer.structuredContent?.code).toBe('INVALID_TOOL_ARGUMENTS');

    // Workspace mismatch rejected
    const mismatchTransfer = await registry.callTool(
      'federation.transfer_deliverable',
      { manifest, targetWorkspaceId: 'other-ws' },
      { occupantId: 'bot-alpha', workspaceId: wsId },
    );
    expect(mismatchTransfer.isError).toBe(true);
    expect(mismatchTransfer.structuredContent?.code).toBe('WORKSPACE_MISMATCH');

    // Valid transfer emits DeliverableRecord + 3 validated A2UI envelopes
    const transferOk = await registry.callTool(
      'federation.transfer_deliverable',
      { manifest },
      { occupantId: 'bot-alpha', workspaceId: wsId },
    );
    expect(transferOk.isError).toBeFalsy();
    const transferEnvelopes = transferOk.structuredContent?.envelopes as unknown[];
    expect(transferEnvelopes).toHaveLength(3);
    for (const env of transferEnvelopes) {
      expect(() => validateA2uiEnvelope(env)).not.toThrow();
    }
  });
});
