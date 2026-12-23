import type { KitsuneEngine } from '@kitsuneos/core';
import { createMcpHandlers } from '@kitsuneos/mcp';
import { v4 as uuidv4 } from 'uuid';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  createStandardFixture,
  type Fixture,
  getEngine,
  seedAccount,
  seedOpportunity,
} from './fixtures.js';

async function seedDeal(engine: KitsuneEngine, fixture: Fixture) {
  const accountId = await seedAccount(engine, fixture, { name: 'Acme' });
  return seedOpportunity(engine, fixture, {
    account_id: accountId,
    name: 'Deal',
    stage: 'prospecting',
  });
}

async function proposeStageChange(
  engine: KitsuneEngine,
  fixture: Fixture,
  authorId: string,
  recordId: string,
): Promise<{ changeSetId: string; operationIds: string[] }> {
  return engine.proposeChangeSet(fixture.workspaceId, authorId, {
    title: 'Move to negotiation',
    operations: [
      {
        collection: 'opportunities',
        recordId,
        op: 'update',
        fieldName: 'stage',
        newValue: 'negotiation',
      },
    ],
  });
}

async function opStatuses(
  engine: KitsuneEngine,
  changeSetId: string,
): Promise<string[]> {
  const rows = await engine.ownerPool.query<{ status: string }>(
    `SELECT status FROM kitsune.change_ops WHERE change_set_id = $1 ORDER BY seq`,
    [changeSetId],
  );
  return rows.rows.map((r) => r.status);
}

async function changeSetStatus(
  engine: KitsuneEngine,
  changeSetId: string,
): Promise<string | undefined> {
  const rows = await engine.ownerPool.query<{ status: string }>(
    `SELECT status FROM kitsune.change_sets WHERE id = $1`,
    [changeSetId],
  );
  return rows.rows[0]?.status;
}

async function addMembership(
  engine: KitsuneEngine,
  workspaceId: string,
  principalId: string,
  role: 'owner' | 'admin' | 'member',
): Promise<void> {
  await engine.ownerPool.query(
    `INSERT INTO kitsune.workspace_memberships
       (id, workspace_id, principal_id, user_id, email, role)
     VALUES ($1, $2, $3, NULL, $4, $5)`,
    [uuidv4(), workspaceId, principalId, `${uuidv4()}@example.test`, role],
  );
}

describe('Change set and schema authorization (B-1, B-2)', () => {
  let engine: KitsuneEngine;
  let fixture: Fixture;

  beforeAll(async () => {
    engine = await getEngine();
    fixture = await createStandardFixture(engine);
  });

  it('an agent cannot approve its own change set', async () => {
    const oppId = await seedDeal(engine, fixture);
    const cs = await proposeStageChange(
      engine,
      fixture,
      fixture.agentId,
      oppId,
    );

    await expect(
      engine.reviewChangeSet(
        fixture.workspaceId,
        fixture.agentId,
        cs.changeSetId,
        cs.operationIds.map((opId) => ({ opId, status: 'approved' as const })),
      ),
    ).rejects.toMatchObject({ code: 'forbidden' });

    expect(await opStatuses(engine, cs.changeSetId)).toEqual(['proposed']);
  });

  it('an agent cannot approve its own change set through MCP review_change_set', async () => {
    const oppId = await seedDeal(engine, fixture);
    const cs = await proposeStageChange(
      engine,
      fixture,
      fixture.agentId,
      oppId,
    );
    const handlers = createMcpHandlers(engine, () => ({
      workspaceId: fixture.workspaceId,
      principalId: fixture.agentId,
    }));

    await expect(
      handlers.review_change_set({
        changeSetId: cs.changeSetId,
        decisions: cs.operationIds.map((opId) => ({
          opId,
          status: 'approved' as const,
        })),
      }),
    ).rejects.toMatchObject({ code: 'forbidden' });
    expect(await opStatuses(engine, cs.changeSetId)).toEqual(['proposed']);
  });

  it('a propose-only principal cannot review or apply a change set', async () => {
    const oppId = await seedDeal(engine, fixture);
    const cs = await proposeStageChange(
      engine,
      fixture,
      fixture.agentId,
      oppId,
    );

    // Another propose-only principal (not the author) cannot approve.
    await expect(
      engine.reviewChangeSet(
        fixture.workspaceId,
        fixture.limitedAgentId,
        cs.changeSetId,
        cs.operationIds.map((opId) => ({ opId, status: 'approved' as const })),
      ),
    ).rejects.toMatchObject({ code: 'forbidden' });

    // A human with write approves legitimately.
    await engine.reviewChangeSet(
      fixture.workspaceId,
      fixture.reviewerId,
      cs.changeSetId,
      cs.operationIds.map((opId) => ({ opId, status: 'approved' as const })),
    );

    // Neither the propose-only author nor another propose-only principal can apply.
    for (const principalId of [fixture.agentId, fixture.limitedAgentId]) {
      await expect(
        engine.applyChangeSet(fixture.workspaceId, principalId, cs.changeSetId),
      ).rejects.toMatchObject({ code: 'forbidden' });
    }
    expect(await changeSetStatus(engine, cs.changeSetId)).toBe('open');

    const applied = await engine.applyChangeSet(
      fixture.workspaceId,
      fixture.reviewerId,
      cs.changeSetId,
    );
    expect(applied.status).toBe('applied');
  });

  it('a change set cannot be reviewed or applied from another workspace', async () => {
    const oppId = await seedDeal(engine, fixture);
    const cs = await proposeStageChange(
      engine,
      fixture,
      fixture.agentId,
      oppId,
    );
    const other = await createStandardFixture(engine);

    await expect(
      engine.reviewChangeSet(
        other.workspaceId,
        other.reviewerId,
        cs.changeSetId,
        cs.operationIds.map((opId) => ({ opId, status: 'approved' as const })),
      ),
    ).rejects.toMatchObject({ code: 'not_found' });
    expect(await opStatuses(engine, cs.changeSetId)).toEqual(['proposed']);

    await expect(
      engine.applyChangeSet(
        other.workspaceId,
        other.reviewerId,
        cs.changeSetId,
      ),
    ).rejects.toMatchObject({ code: 'not_found' });
    expect(await changeSetStatus(engine, cs.changeSetId)).toBe('open');
  });

  it('an applied change set cannot be reviewed again', async () => {
    const oppId = await seedDeal(engine, fixture);
    const cs = await proposeStageChange(
      engine,
      fixture,
      fixture.agentId,
      oppId,
    );
    const decisions = cs.operationIds.map((opId) => ({
      opId,
      status: 'approved' as const,
    }));
    await engine.reviewChangeSet(
      fixture.workspaceId,
      fixture.reviewerId,
      cs.changeSetId,
      decisions,
    );
    await engine.applyChangeSet(
      fixture.workspaceId,
      fixture.reviewerId,
      cs.changeSetId,
    );

    await expect(
      engine.reviewChangeSet(
        fixture.workspaceId,
        fixture.reviewerId,
        cs.changeSetId,
        cs.operationIds.map((opId) => ({ opId, status: 'rejected' as const })),
      ),
    ).rejects.toMatchObject({ code: 'blocked' });
    expect(await opStatuses(engine, cs.changeSetId)).toEqual(['approved']);
  });

  it('a principal that is not a workspace admin cannot define a collection through MCP', async () => {
    // fixture.adminId holds admin grants on every collection but has no
    // workspace membership: collection admin must not imply workspace admin.
    const member = await engine.createPrincipal(
      fixture.workspaceId,
      'human',
      'Member',
    );
    await addMembership(engine, fixture.workspaceId, member, 'member');

    for (const principalId of [fixture.agentId, fixture.adminId, member]) {
      const handlers = createMcpHandlers(engine, () => ({
        workspaceId: fixture.workspaceId,
        principalId,
      }));
      const name = `blocked_${uuidv4().slice(0, 8)}`;
      await expect(
        handlers.define_collection({
          name,
          fields: [{ name: 'title', type: 'text' }],
        }),
      ).rejects.toMatchObject({ code: 'forbidden' });

      const exists = await engine.ownerPool.query(
        `SELECT 1 FROM kitsune.collections WHERE workspace_id = $1 AND name = $2`,
        [fixture.workspaceId, name],
      );
      expect(exists.rows.length).toBe(0);
    }
  });

  it('a workspace admin can define a collection through MCP', async () => {
    const wsAdmin = await engine.createPrincipal(
      fixture.workspaceId,
      'human',
      'Workspace Admin',
    );
    await addMembership(engine, fixture.workspaceId, wsAdmin, 'admin');
    const handlers = createMcpHandlers(engine, () => ({
      workspaceId: fixture.workspaceId,
      principalId: wsAdmin,
    }));

    const result = await handlers.define_collection({
      name: `allowed_${uuidv4().slice(0, 8)}`,
      fields: [{ name: 'title', type: 'text' }],
    });
    expect(result.collectionId).toEqual(expect.any(String));
  });
});
