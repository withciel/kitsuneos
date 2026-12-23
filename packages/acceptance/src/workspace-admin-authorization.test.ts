import type { KitsuneEngine } from '@kitsuneos/core';
import { createMcpHandlers } from '@kitsuneos/mcp';
import { v4 as uuidv4 } from 'uuid';
import { beforeAll, describe, expect, it } from 'vitest';
import { createStandardFixture, type Fixture, getEngine } from './fixtures.js';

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

const notFound = { code: 'not_found' };

// A collection admin grant must not imply workspace admin. The collection-only
// admin holds admin on a single collection and has no workspace membership
// role; the workspace admin holds the 'admin' membership role and no grants.
describe('Workspace-level operations require a workspace admin role', () => {
  let engine: KitsuneEngine;
  let fixture: Fixture;
  let collectionAdmin: string;
  let wsAdmin: string;

  beforeAll(async () => {
    engine = await getEngine();
    fixture = await createStandardFixture(engine);
    collectionAdmin = await engine.createPrincipal(
      fixture.workspaceId,
      'human',
      'Collection Admin',
    );
    await engine.createGrant(
      fixture.workspaceId,
      collectionAdmin,
      fixture.collections.accounts,
      'admin',
      null,
      null,
      { actorId: fixture.adminId },
    );
    wsAdmin = await engine.createPrincipal(
      fixture.workspaceId,
      'human',
      'Workspace Admin',
    );
    await addMembership(engine, fixture.workspaceId, wsAdmin, 'admin');
  });

  it('webhooks: collection admin is refused, workspace admin succeeds', async () => {
    const ws = fixture.workspaceId;
    await expect(
      engine.createWebhookEndpoint(ws, collectionAdmin, {
        url: 'https://example.test/hook',
      }),
    ).rejects.toMatchObject(notFound);
    await expect(
      engine.listWebhookEndpoints(ws, collectionAdmin),
    ).rejects.toMatchObject(notFound);

    const created = await engine.createWebhookEndpoint(ws, wsAdmin, {
      url: 'https://example.test/hook',
    });
    expect(created.id).toEqual(expect.any(String));

    await expect(
      engine.listWebhookDeliveries(ws, collectionAdmin, created.id),
    ).rejects.toMatchObject(notFound);
    await expect(
      engine.deleteWebhookEndpoint(ws, collectionAdmin, created.id),
    ).rejects.toMatchObject(notFound);

    const listed = await engine.listWebhookEndpoints(ws, wsAdmin);
    expect(listed.map((e) => e.id)).toContain(created.id);
    await expect(
      engine.listWebhookDeliveries(ws, wsAdmin, created.id),
    ).resolves.toEqual(expect.any(Array));
    await engine.deleteWebhookEndpoint(ws, wsAdmin, created.id);
  });

  it('webhooks through MCP: collection admin key is refused', async () => {
    const handlers = createMcpHandlers(engine, () => ({
      workspaceId: fixture.workspaceId,
      principalId: collectionAdmin,
    }));
    await expect(
      handlers.create_webhook_endpoint({ url: 'https://example.test/mcp' }),
    ).rejects.toMatchObject(notFound);
    await expect(handlers.list_webhook_endpoints()).rejects.toMatchObject(
      notFound,
    );
  });

  it('branches: collection admin is refused, workspace admin succeeds', async () => {
    const ws = fixture.workspaceId;
    await expect(
      engine.createBranch(ws, collectionAdmin, { name: 'nope' }),
    ).rejects.toMatchObject(notFound);
    await expect(
      engine.listBranches(ws, collectionAdmin),
    ).rejects.toMatchObject(notFound);

    const branch = await engine.createBranch(ws, wsAdmin, {
      name: `ok-${uuidv4().slice(0, 6)}`,
    });
    const branches = await engine.listBranches(ws, wsAdmin);
    expect(branches.map((b) => b.workspaceId)).toContain(branch.workspaceId);
  });

  it('identity linking: collection admin is refused, workspace admin succeeds', async () => {
    const ws = fixture.workspaceId;
    const input = {
      principalId: fixture.agentId,
      externalIssuer: 'https://issuer.example.test',
      externalSubject: `sub-${uuidv4()}`,
    };
    await expect(
      engine.linkPrincipalIdentity(ws, collectionAdmin, input),
    ).rejects.toMatchObject(notFound);
    await engine.linkPrincipalIdentity(ws, wsAdmin, input);
  });

  it('audit: collection admin is refused, workspace admin succeeds', async () => {
    const ws = fixture.workspaceId;
    await expect(
      engine.queryAudit(ws, collectionAdmin, {}),
    ).rejects.toMatchObject(notFound);
    await expect(engine.queryAudit(ws, wsAdmin, {})).resolves.toEqual(
      expect.any(Array),
    );
  });

  it('grants: collection admin sees only its own grants, workspace admin sees all', async () => {
    const ws = fixture.workspaceId;
    const own = await engine.listGrants(ws, collectionAdmin);
    expect(own.length).toBeGreaterThan(0);
    expect(own.every((g) => g.principalId === collectionAdmin)).toBe(true);

    const all = await engine.listGrants(ws, wsAdmin);
    const principals = new Set(all.map((g) => g.principalId));
    expect(principals.has(collectionAdmin)).toBe(true);
    expect(principals.has(fixture.agentId)).toBe(true);
  });

  it('teams: collection admin is refused, workspace admin succeeds', async () => {
    const ws = fixture.workspaceId;
    await expect(
      engine.createTeam(ws, collectionAdmin, `Team ${uuidv4().slice(0, 6)}`),
    ).rejects.toMatchObject(notFound);

    const team = await engine.createTeam(
      ws,
      wsAdmin,
      `Team ${uuidv4().slice(0, 6)}`,
    );
    const member = { teamId: team.id, principalId: fixture.readerId };
    await expect(
      engine.addPersonToTeam(ws, collectionAdmin, member),
    ).rejects.toMatchObject(notFound);
    await engine.addPersonToTeam(ws, wsAdmin, member);
    await expect(
      engine.removePersonFromTeam(ws, collectionAdmin, member),
    ).rejects.toMatchObject(notFound);
    await engine.removePersonFromTeam(ws, wsAdmin, member);
  });

  it('automation policies: collection admin is refused, workspace admin succeeds', async () => {
    const ws = fixture.workspaceId;
    const policy = {
      name: `policy-${uuidv4().slice(0, 6)}`,
      kind: 'min_approvals' as const,
      config: { collections: ['accounts'], minApprovals: 2 },
    };
    await expect(
      engine.upsertAutomationPolicy(ws, collectionAdmin, policy),
    ).rejects.toMatchObject(notFound);
    await expect(
      engine.listAutomationPolicies(ws, collectionAdmin),
    ).rejects.toMatchObject(notFound);

    await engine.upsertAutomationPolicy(ws, wsAdmin, policy);
    const listed = await engine.listAutomationPolicies(ws, wsAdmin);
    expect(listed.map((p) => p.name)).toContain(policy.name);
    await expect(
      engine.deleteAutomationPolicy(ws, collectionAdmin, policy.name),
    ).rejects.toMatchObject(notFound);
    await engine.deleteAutomationPolicy(ws, wsAdmin, policy.name);
  });

  it('revisions: collection admin cannot sweep or read another author, workspace admin can', async () => {
    const ws = fixture.workspaceId;
    await expect(
      engine.sweepRevisions(ws, collectionAdmin),
    ).rejects.toMatchObject(notFound);
    await expect(
      engine.listRevisionsByPrincipal(ws, collectionAdmin, {
        authorId: fixture.agentId,
        limit: 10,
      }),
    ).rejects.toMatchObject(notFound);

    await expect(engine.sweepRevisions(ws, wsAdmin)).resolves.toBeDefined();
    await expect(
      engine.listRevisionsByPrincipal(ws, wsAdmin, {
        authorId: fixture.agentId,
        limit: 10,
      }),
    ).resolves.toEqual(expect.any(Array));
  });
});
