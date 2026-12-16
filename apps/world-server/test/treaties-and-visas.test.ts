import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  CivicChunksRepo,
  createDbPool,
  runMigrations,
  TreatiesRepo,
  withTenantContext,
} from '@botworld/db';
import { UtilityGridService } from '../src/civic/utility-grid.js';
import {
  ApprovalRequired403Error,
  GatekeeperService,
} from '../src/gatekeeper/gatekeeper-service.js';
import {
  TreatyAuthorizationService,
  VisaAuthorizationError,
} from '../src/intercompany/treaty-authorization-service.js';

describe('Joint Venture Embassies & Host-Gated Visiting Bot Work Visas', () => {
  const pool = createDbPool('pglite://memory');
  const gatekeeper = new GatekeeperService(new UtilityGridService());
  const service = new TreatyAuthorizationService(gatekeeper);
  const wsHost = '99991111-1111-4111-8111-111111111111';
  const wsHome = '99992222-2222-4222-8222-222222222222';
  const visitingBotId = '99993333-3333-4333-8333-333333333333';

  beforeAll(async () => runMigrations(pool), 30_000);
  afterAll(async () => pool.end());

  it('allocates_JV_embassy_parcel_and_enforces_host_403_vault_block_and_revocation_on_visas', async () => {
    await withTenantContext(pool, { workspaceId: wsHost }, async (tx) => {
      const embassy = await service.establishJointVentureEmbassy(tx, {
        hostWorkspaceId: wsHost,
        partnerWorkspaceId: wsHome,
        embassyName: 'Helios x Atlas Joint Venture Embassy',
        parcelCoord: { chunkX: 2, chunkZ: -1, parcelCode: 'JV-PLOT-01' },
        nowMs: 1_000,
      });
      expect(embassy.zone).toBe('JOINT_VENTURE_DISTRICT');

      // Occupied non-FRONTIER_RESERVE chunk (e.g. CIVIC_TRANSIT_CORE or COMPANY_CAMPUS) cannot be overwritten
      await CivicChunksRepo.upsertChunk(tx, {
        chunkX: 0,
        chunkZ: 0,
        zone: 'CIVIC_TRANSIT_CORE',
        label: 'Grand Central Station',
        updatedAtMs: 1_050,
      });
      await expect(
        service.establishJointVentureEmbassy(tx, {
          hostWorkspaceId: wsHost,
          partnerWorkspaceId: wsHome,
          embassyName: 'Illegal Grand Central Overwrite',
          parcelCoord: { chunkX: 0, chunkZ: 0, parcelCode: 'JV-PLOT-ILLEGAL' },
          nowMs: 1_100,
        }),
      ).rejects.toMatchObject({
        name: 'VisaAuthorizationError',
        statusCode: 409,
        code: 'EMBASSY_CHUNK_OCCUPIED',
      });

      const visa = await service.issueVisitingBotWorkVisa(tx, {
        treatyId: embassy.treatyId,
        hostWorkspaceId: wsHost,
        homeWorkspaceId: wsHome,
        botOccupantId: visitingBotId,
        allowedActions: ['embassy.compile_deliverable'],
        allowedDeliverableCodes: ['DLV-901'],
        durationMs: 60_000,
        nowMs: 1_000,
      });

      // Hard block on host secret vault even while visa is active
      await expect(
        service.authorizeVisitingBotAction(tx, {
          visaId: visa.id,
          botOccupantId: visitingBotId,
          hostWorkspaceId: wsHost,
          actionKey: 'embassy.compile_deliverable',
          targetResourceKind: 'HOST_SECRET_VAULT',
          summary: 'Attempt secret read',
          nowMs: 2_000,
        }),
      ).rejects.toThrow(VisaAuthorizationError);

      // Hard block on unallowed actionKey or unallowed deliverableCode
      await expect(
        service.authorizeVisitingBotAction(tx, {
          visaId: visa.id,
          botOccupantId: visitingBotId,
          hostWorkspaceId: wsHost,
          actionKey: 'embassy.unauthorized_billing',
          targetResourceKind: 'EMBASSY_ROOM',
          summary: 'Out-of-scope action',
          nowMs: 2_100,
        }),
      ).rejects.toThrow(VisaAuthorizationError);

      await expect(
        service.assertVisaScopeOrThrow(tx, {
          visaId: visa.id,
          botOccupantId: visitingBotId,
          hostWorkspaceId: wsHost,
          scope: 'forbidden:billing_admin',
          nowMs: 2_150,
        }),
      ).rejects.toMatchObject({ statusCode: 403, code: 'VISA_SCOPE_DENIED' });

      await expect(
        service.authorizeVisitingBotAction(tx, {
          visaId: visa.id,
          botOccupantId: visitingBotId,
          hostWorkspaceId: wsHost,
          actionKey: 'embassy.compile_deliverable',
          targetResourceKind: 'DELIVERABLE',
          deliverableCode: 'DLV-999-UNSHARED',
          summary: 'Out-of-scope deliverable',
          nowMs: 2_200,
        }),
      ).rejects.toThrow(VisaAuthorizationError);

      // Scoped deliverable action still obeys host workspace TIER_1 403 Gatekeeper
      let gateErr: ApprovalRequired403Error | undefined;
      try {
        await service.authorizeVisitingBotAction(tx, {
          visaId: visa.id,
          botOccupantId: visitingBotId,
          hostWorkspaceId: wsHost,
          actionKey: 'embassy.compile_deliverable',
          targetResourceKind: 'DELIVERABLE',
          deliverableCode: 'DLV-901',
          summary: 'Advance shared JV deliverable DLV-901',
          nowMs: 2_500,
        });
      } catch (e) {
        gateErr = e as ApprovalRequired403Error;
      }
      expect(gateErr).toBeInstanceOf(ApprovalRequired403Error);

      const grant = await gatekeeper.decideHumanApproval(tx, {
        approvalRequestId: gateErr!.approvalRequestId,
        humanOccupantId: '99994444-4444-4444-8444-444444444444',
        sessionKind: 'HUMAN_USER',
        decision: 'APPROVE',
        nowMs: 3_000,
      });

      const ok = await service.authorizeVisitingBotAction(tx, {
        visaId: visa.id,
        botOccupantId: visitingBotId,
        hostWorkspaceId: wsHost,
        actionKey: 'embassy.compile_deliverable',
        targetResourceKind: 'DELIVERABLE',
        deliverableCode: 'DLV-901',
        summary: 'Advance shared JV deliverable DLV-901',
        approvalGrantId: grant.approvalGrantId,
        nowMs: 3_500,
      });
      expect(ok.collarIndicator).toBe('VISA_TEAL_GEM');

      // Expired or revoked visa immediately denies access
      await expect(
        service.authorizeVisitingBotAction(tx, {
          visaId: visa.id,
          botOccupantId: visitingBotId,
          hostWorkspaceId: wsHost,
          actionKey: 'embassy.compile_deliverable',
          targetResourceKind: 'EMBASSY_ROOM',
          summary: 'Late commute after expiry',
          nowMs: 70_000,
        }),
      ).rejects.toThrow(VisaAuthorizationError);

      await service.revokeWorkVisa(tx, { hostWorkspaceId: wsHost, visaId: visa.id, nowMs: 4_000 });
      await expect(
        service.authorizeVisitingBotAction(tx, {
          visaId: visa.id,
          botOccupantId: visitingBotId,
          hostWorkspaceId: wsHost,
          actionKey: 'embassy.compile_deliverable',
          targetResourceKind: 'EMBASSY_ROOM',
          summary: 'Post-revocation attempt',
          nowMs: 4_500,
        }),
      ).rejects.toThrow(VisaAuthorizationError);

      // Revoking underlying treaty also invalidates any active linked visa
      const visa2 = await service.issueVisitingBotWorkVisa(tx, {
        treatyId: embassy.treatyId,
        hostWorkspaceId: wsHost,
        homeWorkspaceId: wsHome,
        botOccupantId: visitingBotId,
        allowedActions: ['embassy.compile_deliverable'],
        allowedDeliverableCodes: ['DLV-901'],
        durationMs: 60_000,
        nowMs: 5_000,
      });
      await TreatiesRepo.revokeTreaty(tx, embassy.treatyId);
      await expect(
        service.authorizeVisitingBotAction(tx, {
          visaId: visa2.id,
          botOccupantId: visitingBotId,
          hostWorkspaceId: wsHost,
          actionKey: 'embassy.compile_deliverable',
          targetResourceKind: 'EMBASSY_ROOM',
          summary: 'Post-treaty-revocation attempt',
          nowMs: 5_500,
        }),
      ).rejects.toThrow(VisaAuthorizationError);
    });
  });
});
