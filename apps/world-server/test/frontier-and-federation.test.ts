import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  CivicChunksRepo,
  createDbPool,
  type DbClient,
  runMigrations,
  withPublicCivicContext,
} from '@botworld/db';
import { DeliverableLifecycleService } from '../src/deliverables/lifecycle-service.js';
import { PlazaShardRouter } from '../src/presence/shard-router.js';
import { FrontierExpansionService } from '../src/federation/frontier-expansion.js';
import { FederationGateway } from '../src/federation/federation-gateway.js';
import { registerFederationRoutes } from '../src/routes/federation.js';
import { buildWorldServer } from '../src/server.js';

describe('Frontier Chunk Annexation & Inter-City MCP Federation', () => {
  const pool = createDbPool('pglite://memory');

  beforeAll(async () => runMigrations(pool));
  afterAll(async () => pool.end());

  it('computes_non_colliding_spiral_chunks_and_annexes_into_civic_chunks_repo', async () => {
    const frontier = new FrontierExpansionService();
    const existing = [
      { chunkX: 0, chunkZ: 0, zone: 'CIVIC_TRANSIT_CORE' as const },
      { chunkX: 1, chunkZ: 0, zone: 'COMPANY_CAMPUS' as const },
    ];
    const c1 = frontier.computeNextSpiralChunk(existing);
    const c2 = frontier.computeNextSpiralChunk([
      ...existing,
      { ...c1, zone: 'FRONTIER_RESERVE' as const },
    ]);
    expect(`${c1.chunkX},${c1.chunkZ}`).not.toBe(`${c2.chunkX},${c2.chunkZ}`);
    expect(existing.some((e) => e.chunkX === c1.chunkX && e.chunkZ === c1.chunkZ)).toBe(false);

    const wsId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    await withPublicCivicContext(pool, async (tx) => {
      await CivicChunksRepo.upsertChunk(tx, {
        chunkX: 0,
        chunkZ: 0,
        zone: 'CIVIC_TRANSIT_CORE',
        label: 'Grand Central',
        updatedAtMs: 1_000,
      });

      const annexed1 = await frontier.annexNextFrontierChunk(tx, {
        ownerWorkspaceId: wsId,
        districtKind: 'FRONTIER_RESERVE',
      });
      const annexed2 = await frontier.annexNextFrontierChunk(tx, {
        ownerWorkspaceId: wsId,
        districtKind: 'COMPANY_CAMPUS',
      });

      expect(annexed1.zone).toBe('FRONTIER_RESERVE');
      expect(annexed1.ownerWorkspaceId).toBe(wsId);
      expect(`${annexed1.chunkX},${annexed1.chunkZ}`).not.toBe('0,0');
      expect(`${annexed2.chunkX},${annexed2.chunkZ}`).not.toBe(
        `${annexed1.chunkX},${annexed1.chunkZ}`,
      );

      const allChunks = await CivicChunksRepo.listChunks(tx);
      expect(allChunks).toHaveLength(3);
    });
  });

  it('admits_signed_passport_into_plaza_blocks_replay_expiry_and_tampered_manifest', async () => {
    const shardRouter = new PlazaShardRouter();
    const gateway = new FederationGateway({
      cityId: 'city-alpha',
      trustedPeerSecrets: { 'city-beta': 'shared-fed-secret-beta' },
      shardRouter,
      lifecycle: new DeliverableLifecycleService(),
    });

    const passport = gateway.signOccupantPassport(
      {
        schema: 'OccupantPassport@1.0',
        sourceCityId: 'city-beta',
        targetCityId: 'city-alpha',
        occupantId: 'bot-beta-7',
        displayName: 'Beta Scout',
        nonce: 'nonce-fed-001',
        issuedAtMs: 10_000,
        expiresAtMs: 70_000,
        scopes: ['crosswalk:public', 'deliverables:inspect'],
      },
      'shared-fed-secret-beta',
    );

    const admitted = await gateway.verifyAndAdmitPassport(
      passport,
      'shared-fed-secret-beta',
      20_000,
    );
    expect(admitted.occupantKind).toBe('VISITING_VISA_BOT');
    expect(admitted.admittedShardId).toBe('plaza:1');
    expect(shardRouter.getOccupant('bot-beta-7')?.kind).toBe('VISITING_VISA_BOT');

    // Replay of the exact same nonce must fail with 409 REPLAYED_PASSPORT_NONCE
    await expect(
      gateway.verifyAndAdmitPassport(passport, 'shared-fed-secret-beta', 21_000),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: 'REPLAYED_PASSPORT_NONCE',
    });

    // Expired passport must fail with 403 PASSPORT_EXPIRED
    const expiredPassport = gateway.signOccupantPassport(
      {
        schema: 'OccupantPassport@1.0',
        sourceCityId: 'city-beta',
        targetCityId: 'city-alpha',
        occupantId: 'bot-beta-8',
        displayName: 'Late Scout',
        nonce: 'nonce-fed-002',
        issuedAtMs: 10_000,
        expiresAtMs: 25_000,
        scopes: ['crosswalk:public'],
      },
      'shared-fed-secret-beta',
    );
    await expect(
      gateway.verifyAndAdmitPassport(expiredPassport, 'shared-fed-secret-beta', 30_000),
    ).rejects.toMatchObject({
      statusCode: 403,
      code: 'PASSPORT_EXPIRED',
    });

    // Invalid signature must fail with 403 INVALID_FEDERATION_SIGNATURE
    await expect(
      gateway.verifyAndAdmitPassport(
        { ...expiredPassport, nonce: 'nonce-fed-003', signature: 'forged-sig' },
        'shared-fed-secret-beta',
        15_000,
      ),
    ).rejects.toMatchObject({
      statusCode: 403,
      code: 'INVALID_FEDERATION_SIGNATURE',
    });

    // DeliverableManifest@1.0 preserves custody lineage and rejects tampered signature
    const manifest = gateway.exportDeliverableManifest(
      {
        id: 'dlv-fed-1',
        workspaceId: 'ws-beta',
        code: 'DLV-FED-77',
        title: 'Cross-City Launch Brief',
        stage: 'IN_TRANSIT_OR_LIVE',
        stageEnteredAtMs: 15_000,
        createdAtMs: 10_000,
      },
      [],
      'shared-fed-secret-beta',
    );
    expect(manifest.schema).toBe('DeliverableManifest@1.0');
    await expect(
      gateway.importDeliverableManifest(
        null as never,
        { ...manifest, signature: 'tampered' },
        'ws-alpha',
        'shared-fed-secret-beta',
        22_000,
      ),
    ).rejects.toMatchObject({ statusCode: 403, code: 'INVALID_FEDERATION_SIGNATURE' });

    const importLifecycle = {
      spawnDeliverable: vi.fn().mockResolvedValue({
        id: 'dlv-imp-1',
        workspaceId: 'ws-alpha',
        code: 'DLV-FED-77',
        title: 'Cross-City Launch Brief',
        stage: 'BRIEFED',
        stageEnteredAtMs: 22_000,
        createdAtMs: 22_000,
      }),
    };
    const importGateway = new FederationGateway({
      cityId: 'city-alpha',
      trustedPeerSecrets: { 'city-beta': 'shared-fed-secret-beta' },
      shardRouter,
      lifecycle: importLifecycle as unknown as DeliverableLifecycleService,
    });
    const imported = await importGateway.importDeliverableManifest(
      {} as never,
      manifest,
      'ws-alpha',
      'shared-fed-secret-beta',
      22_000,
    );
    expect(imported.code).toBe('DLV-FED-77');
    expect(importLifecycle.spawnDeliverable).toHaveBeenCalledOnce();

    // Replaying the exact same signed DeliverableManifest@1.0 must fail with 409 REPLAYED_MANIFEST
    await expect(
      importGateway.importDeliverableManifest(
        {} as never,
        manifest,
        'ws-alpha',
        'shared-fed-secret-beta',
        23_000,
      ),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: 'REPLAYED_MANIFEST',
    });

    // Mismatched spawned.workspaceId must fail with 403 WORKSPACE_MISMATCH
    const mismatchedManifest = gateway.exportDeliverableManifest(
      {
        id: 'dlv-fed-mismatch',
        workspaceId: 'ws-beta',
        code: 'DLV-FED-MISMATCH',
        title: 'Mismatch Test',
        stage: 'BRIEFED',
        stageEnteredAtMs: 15_000,
        createdAtMs: 10_000,
      },
      [],
      'shared-fed-secret-beta',
      { sourceCityId: 'city-beta' },
    );
    const mismatchGateway = new FederationGateway({
      cityId: 'city-alpha',
      trustedPeerSecrets: { 'city-beta': 'shared-fed-secret-beta' },
      shardRouter,
      lifecycle: {
        spawnDeliverable: vi.fn().mockResolvedValue({
          id: 'dlv-wrong',
          workspaceId: 'ws-wrong',
          code: 'DLV-FED-MISMATCH',
          title: 'Mismatch Test',
          stage: 'BRIEFED',
          stageEnteredAtMs: 22_000,
          createdAtMs: 22_000,
        }),
      } as unknown as DeliverableLifecycleService,
    });
    await expect(
      mismatchGateway.importDeliverableManifest(
        {} as never,
        mismatchedManifest,
        'ws-alpha',
        'shared-fed-secret-beta',
        22_000,
      ),
    ).rejects.toMatchObject({
      statusCode: 403,
      code: 'WORKSPACE_MISMATCH',
    });
  });

  it('guards_prototype_property_sourceCityId_and_blocks_concurrent_in_flight_passport_and_manifest_replays', async () => {
    const shardRouter = new PlazaShardRouter();
    let resolveDelayedConsume!: (val: boolean) => void;
    const delayedNonceRepo = {
      tryConsumeNonce: vi.fn(
        () =>
          new Promise<boolean>((resolve) => {
            resolveDelayedConsume = resolve;
          }),
      ),
    };

    const gateway = new FederationGateway({
      cityId: 'city-alpha',
      trustedPeerSecrets: { 'city-beta': 'shared-fed-secret-beta' },
      shardRouter,
      lifecycle: {
        spawnDeliverable: vi.fn().mockResolvedValue({
          id: 'dlv-conc-1',
          workspaceId: 'ws-alpha',
          code: 'DLV-CONC-1',
          title: 'Concurrent Manifest',
          stage: 'BRIEFED',
          stageEnteredAtMs: 10_000,
          createdAtMs: 10_000,
        }),
      } as unknown as DeliverableLifecycleService,
      nonceRepo: delayedNonceRepo,
    });

    // Prototype property sourceCityId ("toString" / "__proto__") must fail cleanly with 403, not 500 TypeError
    const protoPassport = gateway.signOccupantPassport(
      {
        schema: 'OccupantPassport@1.0',
        sourceCityId: 'toString',
        targetCityId: 'city-alpha',
        occupantId: 'bot-proto',
        displayName: 'Proto Bot',
        nonce: 'nonce-proto-1',
        issuedAtMs: 1_000,
        expiresAtMs: 50_000,
        scopes: ['crosswalk:public'],
      },
      'shared-fed-secret-beta',
    );
    await expect(
      gateway.verifyAndAdmitPassport(protoPassport, undefined, 5_000),
    ).rejects.toMatchObject({
      statusCode: 403,
      code: 'INVALID_FEDERATION_SIGNATURE',
    });

    // Concurrent in-flight passport replay: 2nd concurrent call is rejected immediately before 1st awaits resolution
    const validPassport = gateway.signOccupantPassport(
      {
        schema: 'OccupantPassport@1.0',
        sourceCityId: 'city-beta',
        targetCityId: 'city-alpha',
        occupantId: 'bot-conc-1',
        displayName: 'Concurrent Scout',
        nonce: 'nonce-conc-1',
        issuedAtMs: 1_000,
        expiresAtMs: 50_000,
        scopes: ['crosswalk:public'],
      },
      'shared-fed-secret-beta',
    );

    const pFirst = gateway.verifyAndAdmitPassport(
      validPassport,
      'shared-fed-secret-beta',
      5_000,
    );
    const pSecond = gateway.verifyAndAdmitPassport(
      validPassport,
      'shared-fed-secret-beta',
      5_000,
    );

    await expect(pSecond).rejects.toMatchObject({
      statusCode: 409,
      code: 'REPLAYED_PASSPORT_NONCE',
    });
    resolveDelayedConsume(true);
    await expect(pFirst).resolves.toMatchObject({
      occupantKind: 'VISITING_VISA_BOT',
      occupantId: 'bot-conc-1',
    });

    // Concurrent in-flight manifest replay
    const manifest = gateway.exportDeliverableManifest(
      {
        id: 'dlv-conc-1',
        workspaceId: 'ws-beta',
        code: 'DLV-CONC-1',
        title: 'Concurrent Manifest',
        stage: 'IN_TRANSIT_OR_LIVE',
        stageEnteredAtMs: 9_000,
        createdAtMs: 8_000,
      },
      [],
      'shared-fed-secret-beta',
      { sourceCityId: 'city-beta' },
    );

    const mFirst = gateway.importDeliverableManifest(
      {} as never,
      manifest,
      'ws-alpha',
      'shared-fed-secret-beta',
      10_000,
    );
    const mSecond = gateway.importDeliverableManifest(
      {} as never,
      manifest,
      'ws-alpha',
      'shared-fed-secret-beta',
      10_000,
    );
    await expect(mSecond).rejects.toMatchObject({
      statusCode: 409,
      code: 'REPLAYED_MANIFEST',
    });
    resolveDelayedConsume(true);
    await expect(mFirst).resolves.toMatchObject({ code: 'DLV-CONC-1' });
  });

  it('acquires_advisory_transaction_lock_before_listing_chunks_in_annexNextFrontierChunk', async () => {
    const frontier = new FrontierExpansionService();
    const queries: string[] = [];
    const mockTx = {
      query: vi.fn(async (sql: string) => {
        queries.push(sql.trim());
        if (sql.includes('FROM world_chunks')) {
          return { rows: [], rowCount: 0 };
        }
        return {
          rows: [
            {
              chunk_x: 0,
              chunk_z: 0,
              zone: 'FRONTIER_RESERVE',
              owner_workspace_id: 'ws-lock',
              label: 'Frontier (0, 0)',
              metadata_json: { annexed: true },
              updated_at_ms: 1_000,
            },
          ],
          rowCount: 1,
        };
      }),
    };

    await frontier.annexNextFrontierChunk(mockTx as never, {
      ownerWorkspaceId: 'ws-lock',
      nowMs: 1_000,
    });

    expect(queries[0]).toContain('pg_advisory_xact_lock(7042001)');
    expect(queries[1]).toContain('FROM world_chunks');
  });

  it('enforces_canonical_json_key_order_invariance_and_db_nonce_repo_replay_guard', async () => {
    const shardRouter = new PlazaShardRouter();
    const seenInRepo = new Set<string>();
    const nonceRepo = {
      tryConsumeNonce: vi.fn(
        async (input: { sourceCityId: string; nonce: string }) => {
          const key = `${input.sourceCityId}::${input.nonce}`;
          if (seenInRepo.has(key)) {
            return false;
          }
          seenInRepo.add(key);
          return true;
        },
      ),
    };

    const gatewayA = new FederationGateway({
      cityId: 'city-alpha',
      trustedPeerSecrets: { 'city-beta': 'shared-fed-secret-beta' },
      shardRouter,
      lifecycle: new DeliverableLifecycleService(),
      nonceRepo,
    });
    const gatewayB = new FederationGateway({
      cityId: 'city-alpha',
      trustedPeerSecrets: { 'city-beta': 'shared-fed-secret-beta' },
      shardRouter,
      lifecycle: new DeliverableLifecycleService(),
      nonceRepo,
    });

    const p1 = gatewayA.signOccupantPassport(
      {
        schema: 'OccupantPassport@1.0',
        sourceCityId: 'city-beta',
        targetCityId: 'city-alpha',
        occupantId: 'bot-repo-1',
        displayName: 'Repo Scout',
        nonce: 'nonce-db-1',
        issuedAtMs: 1_000,
        expiresAtMs: 50_000,
        scopes: ['crosswalk:public'],
      },
      'shared-fed-secret-beta',
    );
    // Construct same fields in reversed insertion order; signature must verify identically
    const reorderedPassport = {
      signature: p1.signature,
      scopes: [...p1.scopes],
      expiresAtMs: p1.expiresAtMs,
      issuedAtMs: p1.issuedAtMs,
      nonce: p1.nonce,
      displayName: p1.displayName,
      occupantId: p1.occupantId,
      targetCityId: p1.targetCityId,
      sourceCityId: p1.sourceCityId,
      schema: p1.schema,
    };

    await gatewayA.verifyAndAdmitPassport(
      reorderedPassport,
      'shared-fed-secret-beta',
      5_000,
    );
    expect(nonceRepo.tryConsumeNonce).toHaveBeenCalledOnce();

    // Even a separate FederationGateway instance sharing nonceRepo blocks replay
    await expect(
      gatewayB.verifyAndAdmitPassport(
        reorderedPassport,
        'shared-fed-secret-beta',
        6_000,
      ),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: 'REPLAYED_PASSPORT_NONCE',
    });

    // Tampered payload with valid-length original signature fails with 403
    await expect(
      gatewayB.verifyAndAdmitPassport(
        { ...reorderedPassport, nonce: 'nonce-db-2', scopes: ['admin:root'] },
        'shared-fed-secret-beta',
        6_000,
      ),
    ).rejects.toMatchObject({
      statusCode: 403,
      code: 'INVALID_FEDERATION_SIGNATURE',
    });
  });

  it('allocates_25_consecutive_spiral_chunks_covering_5x5_grid_without_collisions', () => {
    const frontier = new FrontierExpansionService();
    const allocated: Array<{ chunkX: number; chunkZ: number }> = [];
    const seen = new Set<string>();

    for (let i = 0; i < 25; i += 1) {
      const next = frontier.computeNextSpiralChunk(allocated);
      const key = `${next.chunkX},${next.chunkZ}`;
      expect(seen.has(key)).toBe(false);
      seen.add(key);
      allocated.push(next);
    }

    expect(seen.size).toBe(25);
    for (const coord of allocated) {
      expect(Math.abs(coord.chunkX)).toBeLessThanOrEqual(2);
      expect(Math.abs(coord.chunkZ)).toBeLessThanOrEqual(2);
    }
  });

  it('serves_authenticated_federation_and_frontier_routes_with_replay_and_sig_guards', async () => {
    const signingSecret = 'test-signing-secret-for-fed-32b';
    const appPool = createDbPool('pglite://memory');
    const app = await buildWorldServer({
      mode: 'memory-test',
      dbPool: appPool,
      closeDbPoolOnShutdown: true,
      approvalSigningSecret: signingSecret,
    });

    const frontierExpansion = new FrontierExpansionService();
    const routeNonceRepo = {
      tryConsumeNonce: vi.fn(
        async (
          _input: {
            sourceCityId: string;
            nonce: string;
            expiresAtMs: number;
            nowMs: number;
          },
          tx?: DbClient,
        ) => {
          // Verify route ran inside withTenantContext tx (app.current_workspace_id set)
          expect(tx).toBeDefined();
          const res = await tx!.query<{ ws: string }>(
            `SELECT current_setting('app.current_workspace_id', true) AS ws`,
          );
          expect(res.rows[0]?.ws).toBe('22222222-2222-4222-8222-222222222222');
          return true;
        },
      ),
    };
    const federationGateway = new FederationGateway({
      cityId: 'city-alpha',
      trustedPeerSecrets: { 'city-beta': 'shared-fed-secret-beta' },
      shardRouter: app.world.shardRouter,
      lifecycle: app.world.deliverableLifecycle,
      nonceRepo: routeNonceRepo,
    });

    await registerFederationRoutes(app, {
      authConfig: {
        mode: 'memory-test',
        approvalSigningSecret: signingSecret,
      },
      dbPool: appPool,
      ensureDbMigrated: app.world.ensureDbMigrated,
      frontierExpansion,
      federationGateway,
      nowMs: () => 20_000,
    });

    const anon = await app.inject({
      method: 'GET',
      url: '/api/federation/frontier/chunks',
    });
    expect(anon.statusCode).toBe(401);

    const wsId = '22222222-2222-4222-8222-222222222222';
    const token = app.world.issueAgentSessionToken({
      occupantId: 'bot-fed-admin',
      workspaceId: wsId,
    });

    const annexRes = await app.inject({
      method: 'POST',
      url: '/api/federation/frontier/annex',
      headers: { authorization: `Bearer ${token}` },
      payload: { districtKind: 'FRONTIER_RESERVE', label: 'Outer Ring 1' },
    });
    expect(annexRes.statusCode).toBe(201);
    expect(annexRes.json().chunk.ownerWorkspaceId).toBe(wsId);

    const chunksRes = await app.inject({
      method: 'GET',
      url: '/api/federation/frontier/chunks',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(chunksRes.statusCode).toBe(200);
    expect(chunksRes.json().chunks).toHaveLength(1);

    const passport = federationGateway.signOccupantPassport(
      {
        schema: 'OccupantPassport@1.0',
        sourceCityId: 'city-beta',
        targetCityId: 'city-alpha',
        occupantId: 'bot-route-visitor',
        displayName: 'Route Visitor',
        nonce: 'nonce-route-1',
        issuedAtMs: 10_000,
        expiresAtMs: 50_000,
        scopes: ['crosswalk:public'],
      },
      'shared-fed-secret-beta',
    );

    const badSigRes = await app.inject({
      method: 'POST',
      url: '/api/federation/passport/present',
      headers: { authorization: `Bearer ${token}` },
      payload: { ...passport, signature: 'tampered' },
    });
    expect(badSigRes.statusCode).toBe(403);
    expect(badSigRes.json().code).toBe('INVALID_FEDERATION_SIGNATURE');

    const presentRes = await app.inject({
      method: 'POST',
      url: '/api/federation/passport/present',
      headers: { authorization: `Bearer ${token}` },
      payload: passport,
    });
    expect(presentRes.statusCode).toBe(200);
    expect(presentRes.json().occupantKind).toBe('VISITING_VISA_BOT');

    const replayRes = await app.inject({
      method: 'POST',
      url: '/api/federation/passport/present',
      headers: { authorization: `Bearer ${token}` },
      payload: passport,
    });
    expect(replayRes.statusCode).toBe(409);
    expect(replayRes.json().code).toBe('REPLAYED_PASSPORT_NONCE');

    const manifest = federationGateway.exportDeliverableManifest(
      {
        id: 'dlv-route-1',
        workspaceId: 'ws-beta',
        code: 'DLV-ROUTE-9',
        title: 'Federated Playbook',
        stage: 'IN_TRANSIT_OR_LIVE',
        stageEnteredAtMs: 12_000,
        createdAtMs: 10_000,
      },
      [],
      'shared-fed-secret-beta',
      { sourceCityId: 'city-beta' },
    );

    const importRes = await app.inject({
      method: 'POST',
      url: '/api/federation/deliverables/import',
      headers: { authorization: `Bearer ${token}` },
      payload: manifest,
    });
    expect(importRes.statusCode).toBe(201);
    expect(importRes.json().deliverable.code).toBe('DLV-ROUTE-9');

    const replayManifestRes = await app.inject({
      method: 'POST',
      url: '/api/federation/deliverables/import',
      headers: { authorization: `Bearer ${token}` },
      payload: manifest,
    });
    expect(replayManifestRes.statusCode).toBe(409);
    expect(replayManifestRes.json().code).toBe('REPLAYED_MANIFEST');
    expect(routeNonceRepo.tryConsumeNonce).toHaveBeenCalledTimes(2);

    await app.close();
  });
});
