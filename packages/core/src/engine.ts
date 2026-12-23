import type { Pool, PoolClient } from 'pg';
import { v4 as uuidv4 } from 'uuid';
import {
  type BlobStore,
  createDefaultBlobStore,
  sha256Hex,
} from './attachments/blob-store.js';
import type {
  AttachmentMeta,
  PutAttachmentInput,
} from './attachments/types.js';
import { writeAudit, writeAuditInTxn } from './audit/log.js';
import type { ResolvedApiKey } from './auth/api-keys.js';
import {
  createApiKey as createApiKeyRow,
  resolveApiKey as resolveApiKeyRow,
  revokeApiKey as revokeApiKeyRow,
  revokeApiKeysForPrincipal as revokeApiKeysForPrincipalRow,
} from './auth/api-keys.js';
import {
  type AutoApplyPolicyConfig,
  assertAutoApplyConfig,
  assertMinApprovalsConfig,
  listEnabledPolicies,
  type MinApprovalsPolicyConfig,
  matchesAutoApply,
  matchesMinApprovalsScope,
} from './automation/policies.js';
import { assertWriteEntitlement } from './billing/entitlement.js';
import {
  assertPlanLimit,
  loadPlanUsage,
  type PlanLimitDimension,
  type PlanUsageSnapshot,
} from './billing/plan-limits.js';
import {
  findWorkspaceByDodoCustomer,
  type ProcessSubscriptionWebhookInput,
  processSubscriptionWebhook,
  recordBillingEvent,
  recordUsageEvent,
  type SubscriptionWebhookResult,
  upsertSubscription,
} from './billing/store.js';
import {
  type BranchFieldMeta,
  copyRelationTable,
  orderCollectionsForBranch,
  sanitizeBranchName,
} from './branching/copy.js';
import {
  type ChangeSetListScope,
  type ChangeSetSummary,
  changeSetHasProposedOps,
  listChangeSetOpIds,
  listChangeSetSummaries,
} from './changeset/summaries.js';
import { compilePageAccessPredicate } from './compiler/page-access-sql.js';
import { compilePredicate } from './compiler/predicate-sql.js';
import {
  type CollectionMeta,
  compileQuery,
  compileReadRecord,
  getCollectionMeta,
} from './compiler/query.js';
import {
  createPools,
  queryOne,
  queryRows,
  setSessionContext,
  withOwner,
} from './db/pool.js';
import {
  generateAddFieldDdl,
  generateCollectionDdl,
  generateDropFieldDdl,
  generateEmbeddingDdl,
  generateSetIndexedDdl,
  generateWorkspaceSchemaDdl,
} from './ddl/generator.js';
import { assertFieldAllowed, loadResolvedGrant } from './grants/resolve.js';
import type { IngestRequest, IngestResult } from './ingest/types.js';
import {
  type BacklinksResult,
  listBacklinks,
  listVisibleWikiLinkEdges,
  syncPageWikiLinks,
} from './links/wiki-links.js';
import {
  claimNextMergeQueueEntry,
  completeMergeQueueEntry,
  insertMergeQueueEntry,
  listMergeQueueEntries,
  type MergeQueueEntry,
  type MergeQueueStatus,
} from './merge/queue.js';
import {
  addTeamMember,
  claimInvitesForUser as claimInvitesForUserRow,
  createTeamRow,
  ensureOwnerMembership as ensureOwnerMembershipRow,
  inviteWorkspaceMember,
  listMembershipsForUser,
  listMembershipsForWorkspace,
  listTeams as listTeamRows,
  removeTeamMember,
  switchActiveWorkspace as switchActiveWorkspaceRow,
} from './org/memberships.js';
import type { OAuthAppSummary, OAuthScope } from './org/oauth-apps.js';
import {
  createOAuthApp as createOAuthAppRow,
  issueOAuthClientCredentialsToken as issueOAuthClientCredentialsTokenRow,
  listOAuthApps as listOAuthAppsRow,
  resolveOAuthAccessToken as resolveOAuthAccessTokenRow,
  revokeOAuthApp as revokeOAuthAppRow,
} from './org/oauth-apps.js';
import type {
  PageAccessState,
  PageShareCapability,
  PageVisibility,
} from './org/page-access.js';
import {
  getPageAccess as getPageAccessRow,
  sharePageWithPrincipal as sharePageWithPrincipalRow,
  unsharePage as unsharePageRow,
  upsertPageVisibility as upsertPageVisibilityRow,
} from './org/page-access.js';
import {
  type SweepRevisionsResult,
  sweepExpiredRevisions,
} from './revisions/sweep.js';
import {
  getChangedFieldsSince,
  getRevisionAtTime,
  getRevisionSnapshot,
  writeRevision,
} from './revisions/write.js';
import {
  assertRollupDefinition,
  loadRollupBindingsForSource,
  loadRollupFieldNames,
  markParent,
  readSourceForeignKeys,
  recomputeRollupParents,
} from './rollups/recompute.js';
import {
  validateCollectionDefinition,
  validateFieldDefinition,
} from './schema/validate-definition.js';
import type { Embedder } from './search/embedder.js';
import { createDefaultEmbedder } from './search/openai-embedder.js';
import { listRelatedRecords, type RelatedResult } from './search/related.js';
import {
  type SearchRequest,
  type SearchResult,
  searchCollections,
  upsertRecordEmbeddings,
} from './search/search.js';
import type {
  AgentMembership,
  AuditQuery,
  AuditRow,
  Capability,
  ChangeOpInput,
  CollectionDefinition,
  CollectionScope,
  CollectionView,
  CollectionViewConfig,
  CollectionViewType,
  DbConfig,
  FieldType,
  JsonValue,
  Predicate,
  ProposeChangeSetInput,
  QueryRequest,
  ResolvedGrant,
  ReviewDecision,
  RevisionSummary,
  RollupDefinition,
  SchemaChangeInput,
  TeamSummary,
  WorkspaceMembership,
  WorkspaceRole,
} from './types.js';
import {
  CAPABILITY_ORDER,
  KitsuneError,
  quoteIdent,
  schemaNameForWorkspace,
} from './types.js';
import {
  fieldFileName,
  parseVfsPath,
  serializeField,
  type VfsListEntry,
  type VfsListResult,
  type VfsReadResult,
} from './vfs/paths.js';
import {
  createCollectionView,
  deleteCollectionView,
  ensureDefaultTableView,
  listCollectionViews,
  readCollectionViews,
  updateCollectionView,
} from './views/collection-views.js';
import {
  deleteWebhookEndpoint,
  dispatchChangeSetApplied,
  generateWebhookSecret,
  insertWebhookEndpoint,
  listWebhookDeliveries,
  listWebhookEndpoints,
} from './webhooks/dispatch.js';

export interface ApplyFaultInjection {
  afterOpIndex?: number;
}

/**
 * Internal escape hatches for reviewChangeSet / applyChangeSet. Never expose
 * these to MCP, REST or GraphQL callers: a reviewer normally may not be the
 * change set's author and must hold write or admin on every touched collection.
 */
export interface ChangeSetReviewOptions {
  /**
   * Set only by maybeAutoApplyChangeSet after an enabled auto_apply policy
   * (configured by an admin) matched the change set. Skips the self-review
   * and reviewer-capability checks, because the policy is the approval.
   */
  automationAutoApply?: boolean;
  /**
   * Set only by internal write-capable edit paths (ingest upsert, console
   * field edit) that propose and approve their own update. Skips only the
   * self-review check; the reviewer must still hold write on every collection.
   */
  allowSelfApproval?: boolean;
}

export interface EngineOptions {
  config?: DbConfig;
  applyFaultInjection?: ApplyFaultInjection | null;
  appPoolMax?: number;
  ownerPoolMax?: number;
  /**
   * Defaults to createDefaultEmbedder(): DeterministicEmbedder unless
   * KITSUNE_EMBEDDING_PROVIDER=openai (+ OPENAI_API_KEY).
   */
  embedder?: Embedder;
  /** When true (default), reindex prose embeddings in-process after writes. */
  embedSync?: boolean;
  /** Content-addressed blob store for attachments (local dir by default). */
  blobStore?: BlobStore;
}

interface ApplyOp {
  id: string;
  collection_id: string;
  record_id: string | null;
  op: string;
  field_name: string | null;
  base_revision: number | null;
  new_value: JsonValue;
  status: string;
  seq: number;
  collection_name: string;
  table_name: string;
}

const DEFAULT_CONFIG: DbConfig = {
  ownerUrl:
    process.env.KITSUNE_OWNER_URL ??
    'postgresql://kitsune_owner:kitsune_owner@localhost:5432/kitsune',
  appUrl:
    process.env.KITSUNE_APP_URL ??
    'postgresql://kitsune_app:kitsune_app@localhost:5432/kitsune',
};

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const APPLY_LOCK_TIMEOUT_MS = Number(
  process.env.KITSUNE_APPLY_LOCK_TIMEOUT_MS ?? 5000,
);
const APPLY_LOCK_RETRIES = 1;
/** Postgres raises this when lock_timeout expires. */
const LOCK_NOT_AVAILABLE = '55P03';

function applyLockTimeoutLiteral(): string {
  const ms = Number(APPLY_LOCK_TIMEOUT_MS);
  if (!Number.isFinite(ms) || ms < 0) {
    return '5000ms';
  }
  return `${Math.floor(ms)}ms`;
}

export class KitsuneEngine {
  /**
   * @internal Acceptance tests and core scripts may use this pool directly.
   * Production code outside packages/core must use engine methods instead.
   */
  readonly ownerPool: Pool;
  readonly appPool: Pool;
  applyFaultInjection: ApplyFaultInjection | null = null;
  readonly embedder: Embedder;
  readonly embedSync: boolean;
  readonly blobStore: BlobStore;

  constructor(options: EngineOptions = {}) {
    const config = options.config ?? DEFAULT_CONFIG;
    const pools = createPools(config, {
      appMax: options.appPoolMax,
      ownerMax: options.ownerPoolMax,
    });
    this.ownerPool = pools.ownerPool;
    this.appPool = pools.appPool;
    this.applyFaultInjection = options.applyFaultInjection ?? null;
    this.embedder = options.embedder ?? createDefaultEmbedder();
    this.embedSync = options.embedSync ?? true;
    this.blobStore = options.blobStore ?? createDefaultBlobStore();
  }

  async close(): Promise<void> {
    await this.ownerPool.end();
    await this.appPool.end();
  }

  async createWorkspace(
    slug: string,
    options?: { workspaceId?: string },
  ): Promise<{ workspaceId: string; schemaName: string }> {
    const workspaceId = options?.workspaceId ?? uuidv4();
    const schemaName = schemaNameForWorkspace(workspaceId);
    await withOwner(this.ownerPool, async (client) => {
      for (const stmt of generateWorkspaceSchemaDdl(schemaName)) {
        await client.query(stmt);
      }
      await client.query(
        `INSERT INTO kitsune.workspaces (id, slug, schema_name) VALUES ($1, $2, $3)`,
        [workspaceId, slug, schemaName],
      );
    });
    return { workspaceId, schemaName };
  }

  /**
   * Fork a workspace into a new schema-backed workspace (R15).
   * Copies collections, fields, grants, principals, and data-plane rows.
   * Open change sets are not copied.
   */
  async createBranch(
    sourceWorkspaceId: string,
    actorId: string,
    input: { name: string },
  ): Promise<{
    workspaceId: string;
    schemaName: string;
    parentWorkspaceId: string;
    branchName: string;
  }> {
    const admin = await this.hasAdminOnAnyCollection(
      sourceWorkspaceId,
      actorId,
    );
    if (!admin) {
      throw new KitsuneError('Not found', 'not_found');
    }

    let branchName: string;
    try {
      branchName = sanitizeBranchName(input.name);
    } catch {
      throw new KitsuneError(
        'Branch name must contain letters or digits',
        'validation',
      );
    }

    const source = await withOwner(this.ownerPool, async (client) =>
      queryOne<{ slug: string; schema_name: string }>(
        client,
        `SELECT slug, schema_name FROM kitsune.workspaces WHERE id = $1`,
        [sourceWorkspaceId],
      ),
    );
    if (!source) {
      throw new KitsuneError('Not found', 'not_found');
    }

    const branchSlug = `${source.slug}--${branchName}`.slice(0, 100);
    const created = await this.createWorkspace(branchSlug);
    const branchWorkspaceId = created.workspaceId;
    const branchSchema = created.schemaName;

    await withOwner(this.ownerPool, async (client) => {
      await client.query(
        `UPDATE kitsune.workspaces
            SET parent_workspace_id = $1,
                branch_name = $2,
                branched_at = now()
          WHERE id = $3`,
        [sourceWorkspaceId, branchName, branchWorkspaceId],
      );
    });

    const prepared = await withOwner(this.ownerPool, async (client) => {
      const sourceCollections = await queryRows<{
        id: string;
        name: string;
        table_name: string;
      }>(
        client,
        `SELECT id, name, table_name FROM kitsune.collections
          WHERE workspace_id = $1 ORDER BY name`,
        [sourceWorkspaceId],
      );
      const fieldsByCollectionId = new Map<string, BranchFieldMeta[]>();
      for (const collection of sourceCollections) {
        const fieldRows = await queryRows<{
          name: string;
          type: string;
          nullable: boolean;
          enum_values: string[] | null;
          indexed: boolean;
          rollup: unknown | null;
          relation_target_name: string | null;
        }>(
          client,
          `SELECT f.name, f.type, f.nullable, f.enum_values, f.indexed, f.rollup,
                  t.name AS relation_target_name
             FROM kitsune.fields f
             LEFT JOIN kitsune.collections t ON t.id = f.relation_target
            WHERE f.collection_id = $1
            ORDER BY f.name`,
          [collection.id],
        );
        fieldsByCollectionId.set(
          collection.id,
          fieldRows.map((f) => ({
            name: f.name,
            type: f.type,
            nullable: f.nullable,
            relationTargetName: f.relation_target_name,
            enumValues: f.enum_values,
            indexed: f.indexed,
            rollup: f.rollup,
          })),
        );
      }
      const ordered = orderCollectionsForBranch(
        sourceCollections.map((c) => ({
          id: c.id,
          name: c.name,
          tableName: c.table_name,
        })),
        fieldsByCollectionId,
      );
      return ordered.map((c) => ({
        sourceId: c.id,
        tableName: c.tableName,
        definition: {
          name: c.name,
          fields: (fieldsByCollectionId.get(c.id) ?? []).map((f) => ({
            name: f.name,
            type: f.type as FieldType,
            nullable: f.nullable,
            relationTarget: f.relationTargetName ?? undefined,
            enumValues: f.enumValues ?? undefined,
            indexed: f.indexed,
            rollup: (f.rollup as RollupDefinition | null) ?? undefined,
          })),
        } satisfies CollectionDefinition,
      }));
    });

    const collectionIdMap = new Map<string, string>();
    for (const item of prepared) {
      const newId = await this.defineCollection(
        branchWorkspaceId,
        item.definition,
      );
      collectionIdMap.set(item.sourceId, newId);
    }

    await withOwner(this.ownerPool, async (client) => {
      const principalIdMap = new Map<string, string>();
      const principals = await queryRows<{
        id: string;
        kind: 'human' | 'agent' | 'service';
        display_name: string;
        external_issuer: string | null;
        external_subject: string | null;
      }>(
        client,
        `SELECT id, kind, display_name, external_issuer, external_subject
           FROM kitsune.principals
          WHERE workspace_id = $1 AND disabled_at IS NULL`,
        [sourceWorkspaceId],
      );
      for (const principal of principals) {
        const newId = uuidv4();
        await client.query(
          `INSERT INTO kitsune.principals
             (id, workspace_id, kind, display_name, external_issuer, external_subject)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [
            newId,
            branchWorkspaceId,
            principal.kind,
            principal.display_name,
            principal.external_issuer,
            principal.external_subject,
          ],
        );
        principalIdMap.set(principal.id, newId);
      }

      const grants = await queryRows<{
        principal_id: string;
        collection_id: string;
        capability: Capability;
        field_mask: string[] | null;
        row_predicate: unknown | null;
      }>(
        client,
        `SELECT principal_id, collection_id, capability, field_mask, row_predicate
           FROM kitsune.grants
          WHERE workspace_id = $1 AND revoked_at IS NULL`,
        [sourceWorkspaceId],
      );
      for (const grant of grants) {
        const newPrincipalId = principalIdMap.get(grant.principal_id);
        const newCollectionId = collectionIdMap.get(grant.collection_id);
        if (!newPrincipalId || !newCollectionId) continue;
        await client.query(
          `INSERT INTO kitsune.grants
             (id, workspace_id, principal_id, collection_id, capability, field_mask, row_predicate)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [
            uuidv4(),
            branchWorkspaceId,
            newPrincipalId,
            newCollectionId,
            grant.capability,
            grant.field_mask,
            grant.row_predicate ? JSON.stringify(grant.row_predicate) : null,
          ],
        );
      }

      for (const item of prepared) {
        await copyRelationTable(
          client,
          source.schema_name,
          branchSchema,
          item.tableName,
        );
        await copyRelationTable(
          client,
          source.schema_name,
          branchSchema,
          `${item.tableName}__rev`,
        );
        const embExists = await queryOne<{ exists: boolean }>(
          client,
          `SELECT EXISTS (
             SELECT 1 FROM information_schema.tables
              WHERE table_schema = $1 AND table_name = $2
           ) AS exists`,
          [source.schema_name, `${item.tableName}__emb`],
        );
        if (embExists?.exists) {
          await copyRelationTable(
            client,
            source.schema_name,
            branchSchema,
            `${item.tableName}__emb`,
          );
        }
      }
    });

    await writeAudit(this.ownerPool, {
      workspaceId: sourceWorkspaceId,
      principalId: actorId,
      action: 'workspace.branch_create',
      outcome: 'allowed',
      detail: {
        branchWorkspaceId,
        branchName,
        parentWorkspaceId: sourceWorkspaceId,
      },
    });

    return {
      workspaceId: branchWorkspaceId,
      schemaName: branchSchema,
      parentWorkspaceId: sourceWorkspaceId,
      branchName,
    };
  }

  async listBranches(
    workspaceId: string,
    principalId: string,
  ): Promise<
    Array<{
      workspaceId: string;
      branchName: string;
      schemaName: string;
      branchedAt: string;
    }>
  > {
    const admin = await this.hasAdminOnAnyCollection(workspaceId, principalId);
    if (!admin) {
      throw new KitsuneError('Not found', 'not_found');
    }
    return withOwner(this.ownerPool, async (client) => {
      const rows = await queryRows<{
        id: string;
        branch_name: string;
        schema_name: string;
        branched_at: Date;
      }>(
        client,
        `SELECT id, branch_name, schema_name, branched_at
           FROM kitsune.workspaces
          WHERE parent_workspace_id = $1
            AND branch_name IS NOT NULL
          ORDER BY branched_at ASC`,
        [workspaceId],
      );
      return rows.map((row) => ({
        workspaceId: row.id,
        branchName: row.branch_name,
        schemaName: row.schema_name,
        branchedAt: row.branched_at.toISOString(),
      }));
    });
  }

  async createPrincipal(
    workspaceId: string,
    kind: 'human' | 'agent' | 'service' | 'team',
    displayName: string,
    options?: {
      principalId?: string;
      externalIssuer?: string;
      externalSubject?: string;
      agentMembership?: AgentMembership;
      agentTeamId?: string;
      agentOwnerPrincipalId?: string;
    },
  ): Promise<string> {
    const id = options?.principalId ?? uuidv4();
    const externalIssuer = options?.externalIssuer?.trim() || null;
    const externalSubject = options?.externalSubject?.trim() || null;
    if ((externalIssuer == null) !== (externalSubject == null)) {
      throw new KitsuneError(
        'externalIssuer and externalSubject must be set together',
        'validation',
      );
    }
    if (kind === 'agent') {
      await assertPlanLimit(this.ownerPool, {
        workspaceId,
        dimension: 'agentsPerWorkspace',
      });
    }
    const agentMembership =
      kind === 'agent' ? (options?.agentMembership ?? 'workspace') : null;
    const rawAgentTeamId =
      agentMembership === 'team' ? (options?.agentTeamId ?? null) : null;
    const agentOwnerPrincipalId =
      agentMembership === 'personal'
        ? (options?.agentOwnerPrincipalId ?? null)
        : null;
    if (kind === 'agent' && agentMembership === 'team' && !rawAgentTeamId) {
      throw new KitsuneError(
        'agentTeamId is required for team agents',
        'validation',
      );
    }
    if (
      kind === 'agent' &&
      agentMembership === 'personal' &&
      !agentOwnerPrincipalId
    ) {
      throw new KitsuneError(
        'agentOwnerPrincipalId is required for personal agents',
        'validation',
      );
    }
    // agent_team_id FK is kitsune.teams(id). Callers (console) often pass the
    // team's principal_id from share-targets; accept either and store teams.id.
    let agentTeamId: string | null = null;
    if (rawAgentTeamId) {
      const team = await withOwner(this.ownerPool, async (client) =>
        queryOne<{ id: string }>(
          client,
          `SELECT id FROM kitsune.teams
            WHERE workspace_id = $1
              AND (id = $2 OR principal_id = $2)`,
          [workspaceId, rawAgentTeamId],
        ),
      );
      if (!team) {
        throw new KitsuneError('Team not found', 'not_found');
      }
      agentTeamId = team.id;
    }
    await withOwner(this.ownerPool, async (client) => {
      await client.query(
        `INSERT INTO kitsune.principals
           (id, workspace_id, kind, display_name, external_issuer, external_subject,
            agent_membership, agent_team_id, agent_owner_principal_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          id,
          workspaceId,
          kind,
          displayName,
          externalIssuer,
          externalSubject,
          agentMembership,
          agentTeamId,
          agentOwnerPrincipalId,
        ],
      );
    });
    return id;
  }

  /**
   * Link a principal to a stable external subject (R16).
   * The same (issuer, subject) may appear in many workspaces; within one
   * workspace it must remain unique among active principals.
   */
  async linkPrincipalIdentity(
    workspaceId: string,
    actorId: string,
    input: {
      principalId: string;
      externalIssuer: string;
      externalSubject: string;
    },
  ): Promise<void> {
    const admin = await this.hasAdminOnAnyCollection(workspaceId, actorId);
    if (!admin) {
      throw new KitsuneError('Not found', 'not_found');
    }
    const issuer = input.externalIssuer.trim();
    const subject = input.externalSubject.trim();
    if (!issuer || !subject) {
      throw new KitsuneError(
        'externalIssuer and externalSubject are required',
        'validation',
      );
    }

    await withOwner(this.ownerPool, async (client) => {
      const principal = await queryOne<{ id: string }>(
        client,
        `SELECT id FROM kitsune.principals
          WHERE id = $1 AND workspace_id = $2 AND disabled_at IS NULL`,
        [input.principalId, workspaceId],
      );
      if (!principal) {
        throw new KitsuneError('Not found', 'not_found');
      }
      try {
        await client.query(
          `UPDATE kitsune.principals
              SET external_issuer = $1,
                  external_subject = $2
            WHERE id = $3 AND workspace_id = $4`,
          [issuer, subject, input.principalId, workspaceId],
        );
      } catch (error) {
        const code =
          error && typeof error === 'object' && 'code' in error
            ? String((error as { code: unknown }).code)
            : '';
        if (code === '23505') {
          throw new KitsuneError(
            'External identity already linked in this workspace',
            'conflict',
          );
        }
        throw error;
      }
    });

    await writeAudit(this.ownerPool, {
      workspaceId,
      principalId: actorId,
      action: 'principal.identity_link',
      outcome: 'allowed',
      detail: {
        principalId: input.principalId,
        externalIssuer: issuer,
        externalSubject: subject,
      },
    });
  }

  /**
   * Resolve an external subject to workspace-local principals (R16).
   * Control-plane identity lookup only — does not federate data-plane reads.
   */
  async resolvePrincipalsByExternalSubject(
    externalIssuer: string,
    externalSubject: string,
  ): Promise<
    Array<{
      principalId: string;
      workspaceId: string;
      kind: 'human' | 'agent' | 'service';
      displayName: string;
    }>
  > {
    const issuer = externalIssuer.trim();
    const subject = externalSubject.trim();
    if (!issuer || !subject) {
      throw new KitsuneError(
        'externalIssuer and externalSubject are required',
        'validation',
      );
    }
    return withOwner(this.ownerPool, async (client) => {
      const rows = await queryRows<{
        id: string;
        workspace_id: string;
        kind: 'human' | 'agent' | 'service';
        display_name: string;
      }>(
        client,
        `SELECT id, workspace_id, kind, display_name
           FROM kitsune.principals
          WHERE external_issuer = $1
            AND external_subject = $2
            AND disabled_at IS NULL
          ORDER BY workspace_id ASC, display_name ASC`,
        [issuer, subject],
      );
      return rows.map((row) => ({
        principalId: row.id,
        workspaceId: row.workspace_id,
        kind: row.kind,
        displayName: row.display_name,
      }));
    });
  }

  /**
   * Create a collection. Pass options.actorId whenever a principal (MCP key,
   * REST/console session) asks for it: the actor must be a workspace owner or
   * admin in kitsune.workspace_memberships. Omit it only for trusted system
   * paths (provisioning, branch cloning, operator CLI with owner DB access).
   */
  async defineCollection(
    workspaceId: string,
    definition: CollectionDefinition,
    options?: { actorId?: string },
  ): Promise<string> {
    if (options?.actorId !== undefined) {
      await this.requireWorkspaceAdminRole(workspaceId, options.actorId);
    }
    await assertWriteEntitlement(this.ownerPool, workspaceId);
    await assertPlanLimit(this.ownerPool, {
      workspaceId,
      dimension: 'collectionsPerWorkspace',
    });
    validateCollectionDefinition(definition);
    if (definition.scope === 'personal' && !definition.ownerPrincipalId) {
      throw new KitsuneError(
        'ownerPrincipalId is required for personal collections',
        'validation',
      );
    }
    if (definition.scope === 'personal' && definition.ownerPrincipalId) {
      const owner = await this.ownerPool.query<{ id: string }>(
        `SELECT id FROM kitsune.principals
          WHERE id = $1 AND workspace_id = $2 AND disabled_at IS NULL`,
        [definition.ownerPrincipalId, workspaceId],
      );
      if (!owner.rows[0]) {
        throw new KitsuneError(
          'ownerPrincipalId must be an active principal in this workspace',
          'validation',
        );
      }
    }
    const schemaName = schemaNameForWorkspace(workspaceId);
    const collectionId = uuidv4();
    const tableName = definition.name;

    await withOwner(this.ownerPool, async (client) => {
      const existingCollections = await queryRows<{
        id: string;
        name: string;
        table_name: string;
      }>(
        client,
        `SELECT id, name, table_name FROM kitsune.collections WHERE workspace_id = $1`,
        [workspaceId],
      );

      const relationTargets = new Map<
        string,
        { schemaName: string; tableName: string }
      >();
      for (const field of definition.fields) {
        if (field.type === 'relation' && field.relationTarget) {
          const target = existingCollections.find(
            (c) => c.name === field.relationTarget,
          );
          if (!target) {
            throw new KitsuneError(
              `Relation target not found: ${field.relationTarget}`,
              'validation',
            );
          }
          relationTargets.set(field.name, {
            schemaName,
            tableName: target.table_name,
          });
        }
      }

      await client.query(
        `INSERT INTO kitsune.collections
           (id, workspace_id, name, table_name, scope, owner_principal_id)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          collectionId,
          workspaceId,
          definition.name,
          tableName,
          definition.scope ?? 'workspace',
          definition.scope === 'personal'
            ? (definition.ownerPrincipalId ?? null)
            : null,
        ],
      );

      for (const field of definition.fields) {
        let relationTargetId: string | null = null;
        if (field.type === 'relation' && field.relationTarget) {
          const target = existingCollections.find(
            (c) => c.name === field.relationTarget,
          );
          relationTargetId = target?.id ?? null;
        }
        await client.query(
          `INSERT INTO kitsune.fields
            (id, collection_id, name, type, nullable, relation_target, relation_kind, enum_values, indexed)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          [
            uuidv4(),
            collectionId,
            field.name,
            field.type,
            field.nullable ?? true,
            relationTargetId,
            field.type === 'relation' ? 'many_to_one' : null,
            field.enumValues ?? null,
            field.indexed ?? false,
          ],
        );
      }

      for (const stmt of generateCollectionDdl(
        schemaName,
        tableName,
        definition.fields,
        relationTargets,
      )) {
        await client.query(stmt);
      }

      await ensureDefaultTableView(client, collectionId);
    });

    return collectionId;
  }

  async createGrant(
    workspaceId: string,
    principalId: string,
    collectionId: string,
    capability: Capability,
    fieldMask: string[] | null,
    rowPredicate: Predicate | null,
    options?: { actorId?: string },
  ): Promise<string> {
    const grantId = uuidv4();
    let principalKind: string | undefined;
    await withOwner(this.ownerPool, async (client) => {
      const principal = await queryOne<{ kind: string }>(
        client,
        `SELECT kind FROM kitsune.principals WHERE id = $1`,
        [principalId],
      );
      if (!principal) {
        throw new KitsuneError('Principal not found', 'not_found');
      }
      principalKind = principal.kind;

      await client.query(
        `INSERT INTO kitsune.grants
          (id, workspace_id, principal_id, collection_id, capability, field_mask, row_predicate)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          grantId,
          workspaceId,
          principalId,
          collectionId,
          capability,
          fieldMask,
          rowPredicate ? JSON.stringify(rowPredicate) : null,
        ],
      );
    });

    if (options?.actorId) {
      if (
        principalKind === 'agent' &&
        CAPABILITY_ORDER.indexOf(capability) >=
          CAPABILITY_ORDER.indexOf('write')
      ) {
        await writeAudit(this.appPool, {
          workspaceId,
          principalId: options.actorId,
          action: 'grant.agent_write',
          collectionId,
          outcome: 'allowed',
          detail: { targetPrincipalId: principalId, capability },
        });
      }
      await writeAudit(this.appPool, {
        workspaceId,
        principalId: options.actorId,
        action: 'grant.create',
        collectionId,
        outcome: 'allowed',
        detail: { grantId, targetPrincipalId: principalId, capability },
      });
    }

    return grantId;
  }

  async revokeGrant(
    grantId: string,
    actorId: string,
    workspaceId: string,
  ): Promise<void> {
    const result = await withOwner(this.ownerPool, async (client) => {
      return client.query(
        `UPDATE kitsune.grants SET revoked_at = now()
          WHERE id = $1 AND workspace_id = $2 AND revoked_at IS NULL`,
        [grantId, workspaceId],
      );
    });
    if (result.rowCount === 0) {
      throw new KitsuneError('Not found', 'not_found');
    }
    await writeAudit(this.appPool, {
      workspaceId,
      principalId: actorId,
      action: 'grant.revoke',
      outcome: 'allowed',
      detail: { grantId },
    });
  }

  async describeSchema(workspaceId: string, principalId: string) {
    const schemaName = schemaNameForWorkspace(workspaceId);
    const client = await this.appPool.connect();
    try {
      await client.query('BEGIN');
      await setSessionContext(client, { schemaName, principalId });
      const collections = await queryRows<{
        id: string;
        name: string;
        scope: string;
        owner_principal_id: string | null;
      }>(
        client,
        `SELECT id, name,
                COALESCE(scope, 'workspace') AS scope,
                owner_principal_id
           FROM kitsune.collections
          WHERE workspace_id = $1
          ORDER BY name`,
        [workspaceId],
      );
      const result = [];
      for (const collection of collections) {
        const grant = await loadResolvedGrant(
          client,
          principalId,
          collection.id,
        );
        if (!grant || grant.capability === 'none') {
          continue;
        }
        // Personal collections stay visible to any principal holding a grant;
        // the grant check above is the only gate.
        const fields = await queryRows<{
          name: string;
          type: string;
          relation_target: string | null;
          enum_values: string[] | null;
        }>(
          client,
          `SELECT f.name, f.type, target.name AS relation_target, f.enum_values
             FROM kitsune.fields f
             LEFT JOIN kitsune.collections target ON target.id = f.relation_target
            WHERE f.collection_id = $1
            ORDER BY f.name`,
          [collection.id],
        );
        const visibleFields = fields.filter(
          (f) => grant.fieldMask === null || grant.fieldMask.includes(f.name),
        );
        if (visibleFields.length === 0) {
          continue;
        }
        // Default views are created by defineCollection and migration backfill;
        // do not INSERT from this read path.
        const views = await readCollectionViews(client, collection.id);
        result.push({
          id: collection.id,
          name: collection.name,
          scope: collection.scope as CollectionScope,
          ownerPrincipalId: collection.owner_principal_id,
          capability: grant.capability,
          views,
          fields: visibleFields.map((f) => {
            const inMask =
              grant.fieldMask === null || grant.fieldMask.includes(f.name);
            const capabilityRank = CAPABILITY_ORDER.indexOf(grant.capability);
            const proposeRank = CAPABILITY_ORDER.indexOf('propose');
            const writeRank = CAPABILITY_ORDER.indexOf('write');
            return {
              name: f.name,
              type: f.type,
              relationTarget: f.relation_target,
              enumValues: f.enum_values ?? undefined,
              readable: true,
              // Console direct edit requires write/admin.
              writable: inMask && capabilityRank >= writeRank,
              // Propose-only agents may change these fields via change sets.
              proposable:
                inMask &&
                capabilityRank >= proposeRank &&
                capabilityRank < writeRank,
            };
          }),
        });
      }

      await client.query('COMMIT');
      return { collections: result };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async listViews(
    workspaceId: string,
    principalId: string,
    collectionName: string,
  ): Promise<CollectionView[]> {
    return withOwner(this.ownerPool, async (client) => {
      const collection = await queryOne<{ id: string }>(
        client,
        `SELECT id FROM kitsune.collections
          WHERE workspace_id = $1 AND name = $2`,
        [workspaceId, collectionName],
      );
      if (!collection) throw new KitsuneError('Not found', 'not_found');
      const grant = await loadResolvedGrant(client, principalId, collection.id);
      if (!grant || grant.capability === 'none') {
        throw new KitsuneError('Not found', 'not_found');
      }
      return listCollectionViews(client, collection.id);
    });
  }

  async createView(
    workspaceId: string,
    principalId: string,
    collectionName: string,
    input: {
      name: string;
      type: CollectionViewType;
      config?: CollectionViewConfig;
    },
  ): Promise<CollectionView> {
    if (input.type === 'table' && !input.name.trim()) {
      throw new KitsuneError('View name is required', 'validation');
    }
    return withOwner(this.ownerPool, async (client) => {
      const collection = await queryOne<{ id: string }>(
        client,
        `SELECT id FROM kitsune.collections
          WHERE workspace_id = $1 AND name = $2`,
        [workspaceId, collectionName],
      );
      if (!collection) throw new KitsuneError('Not found', 'not_found');
      const grant = await loadResolvedGrant(client, principalId, collection.id);
      if (
        !grant ||
        CAPABILITY_ORDER.indexOf(grant.capability) <
          CAPABILITY_ORDER.indexOf('write')
      ) {
        throw new KitsuneError('Forbidden', 'forbidden');
      }
      await ensureDefaultTableView(client, collection.id);
      return createCollectionView(client, collection.id, input);
    });
  }

  async updateView(
    workspaceId: string,
    principalId: string,
    viewId: string,
    input: {
      name?: string;
      config?: CollectionViewConfig;
      position?: number;
    },
  ): Promise<CollectionView> {
    return withOwner(this.ownerPool, async (client) => {
      const view = await queryOne<{ collection_id: string }>(
        client,
        `SELECT v.collection_id
           FROM kitsune.collection_views v
           JOIN kitsune.collections c ON c.id = v.collection_id
          WHERE v.id = $1 AND c.workspace_id = $2`,
        [viewId, workspaceId],
      );
      if (!view) throw new KitsuneError('Not found', 'not_found');
      const grant = await loadResolvedGrant(
        client,
        principalId,
        view.collection_id,
      );
      if (
        !grant ||
        CAPABILITY_ORDER.indexOf(grant.capability) <
          CAPABILITY_ORDER.indexOf('write')
      ) {
        throw new KitsuneError('Forbidden', 'forbidden');
      }
      return updateCollectionView(client, viewId, input);
    });
  }

  async deleteView(
    workspaceId: string,
    principalId: string,
    viewId: string,
  ): Promise<void> {
    await withOwner(this.ownerPool, async (client) => {
      const view = await queryOne<{ collection_id: string }>(
        client,
        `SELECT v.collection_id
           FROM kitsune.collection_views v
           JOIN kitsune.collections c ON c.id = v.collection_id
          WHERE v.id = $1 AND c.workspace_id = $2`,
        [viewId, workspaceId],
      );
      if (!view) throw new KitsuneError('Not found', 'not_found');
      const grant = await loadResolvedGrant(
        client,
        principalId,
        view.collection_id,
      );
      if (
        !grant ||
        CAPABILITY_ORDER.indexOf(grant.capability) <
          CAPABILITY_ORDER.indexOf('write')
      ) {
        throw new KitsuneError('Forbidden', 'forbidden');
      }
      await deleteCollectionView(client, viewId);
    });
  }

  async listChangeSetComments(
    workspaceId: string,
    principalId: string,
    changeSetId: string,
  ): Promise<
    Array<{
      id: string;
      authorId: string;
      authorName: string;
      body: string;
      createdAt: string;
    }>
  > {
    return withOwner(this.ownerPool, async (client) => {
      await this.assertChangeSetCommentAccess(
        client,
        workspaceId,
        principalId,
        changeSetId,
      );
      const rows = await queryRows<{
        id: string;
        author_id: string;
        display_name: string;
        body: string;
        created_at: Date;
      }>(
        client,
        `SELECT c.id, c.author_id, p.display_name, c.body, c.created_at
           FROM kitsune.change_set_comments c
           JOIN kitsune.principals p ON p.id = c.author_id
          WHERE c.change_set_id = $1
          ORDER BY c.created_at ASC`,
        [changeSetId],
      );
      return rows.map((row) => ({
        id: row.id,
        authorId: row.author_id,
        authorName: row.display_name,
        body: row.body,
        createdAt: row.created_at.toISOString(),
      }));
    });
  }

  async addChangeSetComment(
    workspaceId: string,
    principalId: string,
    changeSetId: string,
    body: string,
  ): Promise<{ id: string }> {
    const trimmed = body.trim();
    if (!trimmed) {
      throw new KitsuneError('Comment body is required', 'validation');
    }
    return withOwner(this.ownerPool, async (client) => {
      await this.assertChangeSetCommentAccess(
        client,
        workspaceId,
        principalId,
        changeSetId,
      );
      const id = uuidv4();
      await client.query(
        `INSERT INTO kitsune.change_set_comments
           (id, change_set_id, author_id, body)
         VALUES ($1, $2, $3, $4)`,
        [id, changeSetId, principalId, trimmed],
      );
      return { id };
    });
  }

  /**
   * Author may always comment; other principals need at least read on one of
   * the change set's collections (same visibility bar as reviewing ops).
   */
  private async assertChangeSetCommentAccess(
    client: PoolClient,
    workspaceId: string,
    principalId: string,
    changeSetId: string,
  ): Promise<void> {
    const changeSet = await queryOne<{ author_id: string }>(
      client,
      `SELECT author_id FROM kitsune.change_sets
        WHERE id = $1 AND workspace_id = $2`,
      [changeSetId, workspaceId],
    );
    if (!changeSet) throw new KitsuneError('Not found', 'not_found');
    if (changeSet.author_id === principalId) return;

    const collections = await queryRows<{ collection_id: string }>(
      client,
      `SELECT DISTINCT collection_id FROM kitsune.change_ops
        WHERE change_set_id = $1`,
      [changeSetId],
    );
    for (const row of collections) {
      const grant = await loadResolvedGrant(
        client,
        principalId,
        row.collection_id,
      );
      if (
        grant &&
        CAPABILITY_ORDER.indexOf(grant.capability) >=
          CAPABILITY_ORDER.indexOf('read')
      ) {
        return;
      }
    }
    throw new KitsuneError('Not found', 'not_found');
  }

  async query(
    workspaceId: string,
    principalId: string,
    request: QueryRequest,
  ): Promise<Record<string, JsonValue>[]> {
    const schemaName = schemaNameForWorkspace(workspaceId);
    const client = await this.appPool.connect();
    let released = false;
    try {
      await client.query('BEGIN');
      await setSessionContext(client, { schemaName, principalId });
      const compiled = await compileQuery(
        client,
        workspaceId,
        principalId,
        schemaName,
        request,
      );
      const rows = await queryRows<Record<string, JsonValue>>(
        client,
        compiled.sql,
        compiled.params,
      );
      await writeAuditInTxn(client, {
        workspaceId,
        principalId,
        action: 'query',
        outcome: 'allowed',
        detail: { collection: request.collection },
      });
      await client.query('COMMIT');
      return rows;
    } catch (error) {
      await client.query('ROLLBACK');
      if (error instanceof KitsuneError && error.code === 'forbidden') {
        client.release();
        released = true;
        await writeAudit(this.appPool, {
          workspaceId,
          principalId,
          action: 'query',
          outcome: 'denied',
          reason: error.message,
          detail: { collection: request.collection },
        });
      }
      throw error;
    } finally {
      if (!released) client.release();
    }
  }

  async readRecord(
    workspaceId: string,
    principalId: string,
    collection: string,
    recordId: string,
    fields?: string[],
  ): Promise<Record<string, JsonValue> | null> {
    const schemaName = schemaNameForWorkspace(workspaceId);
    const client = await this.appPool.connect();
    let released = false;
    try {
      await client.query('BEGIN');
      await setSessionContext(client, { schemaName, principalId });
      const compiled = await compileReadRecord(
        client,
        workspaceId,
        principalId,
        schemaName,
        collection,
        recordId,
        fields,
      );
      const row = await queryOne<Record<string, JsonValue>>(
        client,
        compiled.sql,
        compiled.params,
      );
      await writeAuditInTxn(client, {
        workspaceId,
        principalId,
        action: 'read_record',
        recordIds: [recordId],
        outcome: row ? 'allowed' : 'denied',
      });
      await client.query('COMMIT');
      // page_access is compiled into compileReadRecord / compileQuery — no
      // separate canViewPage post-filter (single authorization path).
      return row;
    } catch (error) {
      await client.query('ROLLBACK');
      if (error instanceof KitsuneError) {
        client.release();
        released = true;
        await writeAudit(this.appPool, {
          workspaceId,
          principalId,
          action: 'read_record',
          recordIds: [recordId],
          outcome: 'denied',
          reason: error.message,
        });
        if (error.code === 'forbidden' || error.code === 'not_found') {
          return null;
        }
      }
      throw error;
    } finally {
      if (!released) client.release();
    }
  }

  async search(
    workspaceId: string,
    principalId: string,
    request: SearchRequest,
  ): Promise<SearchResult> {
    const schemaName = schemaNameForWorkspace(workspaceId);
    const client = await this.appPool.connect();
    try {
      await client.query('BEGIN');
      await setSessionContext(client, { schemaName, principalId });
      const result = await searchCollections(
        client,
        workspaceId,
        principalId,
        schemaName,
        this.embedder,
        request,
      );
      await writeAuditInTxn(client, {
        workspaceId,
        principalId,
        action: 'search',
        outcome: 'allowed',
        detail: {
          collections: request.collections ?? null,
          hitCount: result.hits.length,
        },
      });
      await client.query('COMMIT');
      // page_access is compiled directly into searchCollections' SQL (see
      // compilePageAccessPredicate in search/search.ts), so private rows are
      // never selected and no post-filter is needed here.
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async listRelated(
    workspaceId: string,
    principalId: string,
    collection: string,
    recordId: string,
  ): Promise<RelatedResult> {
    const schemaName = schemaNameForWorkspace(workspaceId);
    const client = await this.appPool.connect();
    try {
      await client.query('BEGIN');
      await setSessionContext(client, { schemaName, principalId });
      const result = await listRelatedRecords(
        client,
        workspaceId,
        principalId,
        schemaName,
        collection,
        recordId,
      );
      await writeAuditInTxn(client, {
        workspaceId,
        principalId,
        action: 'list_related',
        recordIds: [recordId],
        outcome: 'allowed',
        detail: { collection },
      });
      await client.query('COMMIT');
      // page_access is compiled into listRelatedRecords for the root record
      // and every neighbor row (see search/related.ts), so private pages are
      // never selected and no post-filter is needed here.
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Read-only virtual filesystem projection of grant-visible records.
   * Paths: `/`, `/<collection>`, `/<collection>/<recordId>`,
   * `/<collection>/<recordId>/<field>.md|json`. Writes still go through
   * propose/directWrite — never raw file overwrite.
   */
  async vfsList(
    workspaceId: string,
    principalId: string,
    path: string,
  ): Promise<VfsListResult> {
    const parsed = parseVfsPath(path);

    if (parsed.kind === 'field') {
      throw new KitsuneError(
        'Cannot list a file path; use vfsRead',
        'validation',
      );
    }

    if (parsed.kind === 'root') {
      const schema = await this.describeSchema(workspaceId, principalId);
      return {
        path: '/',
        entries: schema.collections.map((c) => ({
          name: c.name,
          type: 'dir' as const,
          path: `/${c.name}`,
        })),
      };
    }

    if (parsed.kind === 'collection') {
      const rows = await this.query(workspaceId, principalId, {
        collection: parsed.collection,
        fields: [],
        limit: 100,
      });
      return {
        path: `/${parsed.collection}`,
        entries: rows
          .filter((row): row is { id: string } => typeof row.id === 'string')
          .map((row) => ({
            name: row.id,
            type: 'dir' as const,
            path: `/${parsed.collection}/${row.id}`,
          })),
      };
    }

    // record
    const schema = await this.describeSchema(workspaceId, principalId);
    const collectionMeta = schema.collections.find(
      (c) => c.name === parsed.collection,
    );
    if (!collectionMeta) {
      throw new KitsuneError('Not found', 'not_found');
    }
    const record = await this.readRecord(
      workspaceId,
      principalId,
      parsed.collection,
      parsed.recordId,
    );
    if (!record) {
      throw new KitsuneError('Not found', 'not_found');
    }
    const entries: VfsListEntry[] = collectionMeta.fields.map((f) => {
      const name = fieldFileName(f.name, f.type);
      return {
        name,
        type: 'file' as const,
        path: `/${parsed.collection}/${parsed.recordId}/${name}`,
      };
    });
    return {
      path: `/${parsed.collection}/${parsed.recordId}`,
      entries,
    };
  }

  async vfsRead(
    workspaceId: string,
    principalId: string,
    path: string,
  ): Promise<VfsReadResult> {
    const parsed = parseVfsPath(path);
    if (parsed.kind !== 'field') {
      throw new KitsuneError(
        'vfsRead requires a field file path',
        'validation',
      );
    }

    const schema = await this.describeSchema(workspaceId, principalId);
    const collectionMeta = schema.collections.find(
      (c) => c.name === parsed.collection,
    );
    if (!collectionMeta) {
      throw new KitsuneError('Not found', 'not_found');
    }
    const fieldMeta = collectionMeta.fields.find(
      (f) => f.name === parsed.field,
    );
    if (!fieldMeta) {
      throw new KitsuneError('Not found', 'not_found');
    }
    if (parsed.format === 'md' && fieldMeta.type !== 'prose') {
      throw new KitsuneError(
        `Field ${parsed.field} is not prose; use .json`,
        'validation',
      );
    }
    if (parsed.format === 'json' && fieldMeta.type === 'prose') {
      throw new KitsuneError(
        `Field ${parsed.field} is prose; use .md`,
        'validation',
      );
    }

    const record = await this.readRecord(
      workspaceId,
      principalId,
      parsed.collection,
      parsed.recordId,
      [parsed.field],
    );
    if (!record) {
      throw new KitsuneError('Not found', 'not_found');
    }

    return {
      path: `/${parsed.collection}/${parsed.recordId}/${fieldFileName(parsed.field, fieldMeta.type)}`,
      content: serializeField(record[parsed.field], parsed.format),
      contentType:
        parsed.format === 'md' ? 'text/markdown' : 'application/json',
    };
  }

  /**
   * Upsert records into a collection. Agents (propose) get change sets;
   * write/admin principals direct-write. No vendor SDKs — callers parse
   * CMS/CRM/KB/ticket payloads into records first.
   */
  async ingest(
    workspaceId: string,
    principalId: string,
    request: IngestRequest,
  ): Promise<IngestResult> {
    if (!request.collection) {
      throw new KitsuneError('collection is required', 'validation');
    }
    if (!request.records?.length) {
      throw new KitsuneError('records are required', 'validation');
    }

    const schema = await this.describeSchema(workspaceId, principalId);
    const collectionMeta = schema.collections.find(
      (c) => c.name === request.collection,
    );
    if (!collectionMeta) {
      throw new KitsuneError('Not found', 'not_found');
    }

    const capability = collectionMeta.capability;
    const mode = request.mode ?? 'auto';
    let useDirect = false;
    if (mode === 'direct') {
      useDirect =
        CAPABILITY_ORDER.indexOf(capability) >=
        CAPABILITY_ORDER.indexOf('write');
      if (!useDirect) {
        throw new KitsuneError('Write capability required', 'forbidden');
      }
    } else if (mode === 'propose') {
      useDirect = false;
      if (
        CAPABILITY_ORDER.indexOf(capability) <
        CAPABILITY_ORDER.indexOf('propose')
      ) {
        throw new KitsuneError('Propose capability required', 'forbidden');
      }
    } else {
      useDirect =
        CAPABILITY_ORDER.indexOf(capability) >=
        CAPABILITY_ORDER.indexOf('write');
      if (
        !useDirect &&
        CAPABILITY_ORDER.indexOf(capability) <
          CAPABILITY_ORDER.indexOf('propose')
      ) {
        throw new KitsuneError('Not found', 'not_found');
      }
    }

    const result: IngestResult = {
      written: [],
      changeSetIds: [],
      errors: [],
    };

    for (let index = 0; index < request.records.length; index++) {
      const record = request.records[index]!;
      try {
        const fieldNames = Object.keys(record.fields);
        if (fieldNames.length === 0) {
          throw new KitsuneError('Record has no fields', 'validation');
        }

        if (useDirect) {
          if (record.id) {
            const existing = await this.readRecord(
              workspaceId,
              principalId,
              request.collection,
              record.id,
            );
            if (existing) {
              // Patch via propose+apply is heavy; use propose for updates when
              // we lack a direct update API. Prefer change set for updates.
              const ops: ChangeOpInput[] = fieldNames.map((fieldName) => ({
                collection: request.collection,
                recordId: record.id,
                op: 'update' as const,
                fieldName,
                newValue: record.fields[fieldName]!,
              }));
              // Humans with write: propose then self-approve/apply (no directUpdate API).
              const proposed = await this.proposeChangeSet(
                workspaceId,
                principalId,
                {
                  title: `Ingest update ${request.collection}`,
                  rationale: 'ingest upsert',
                  operations: ops,
                },
              );
              if (
                CAPABILITY_ORDER.indexOf(capability) >=
                CAPABILITY_ORDER.indexOf('write')
              ) {
                await this.reviewChangeSet(
                  workspaceId,
                  principalId,
                  proposed.changeSetId,
                  proposed.operationIds.map((opId) => ({
                    opId,
                    status: 'approved' as const,
                  })),
                  { allowSelfApproval: true },
                );
                await this.applyChangeSet(
                  workspaceId,
                  principalId,
                  proposed.changeSetId,
                  { allowSelfApproval: true },
                );
                result.written.push(record.id);
              } else {
                result.changeSetIds.push(proposed.changeSetId);
              }
            } else {
              const id = await this.directWrite(
                workspaceId,
                principalId,
                request.collection,
                record.fields,
                { recordId: record.id },
              );
              result.written.push(id);
            }
          } else {
            const id = await this.directWrite(
              workspaceId,
              principalId,
              request.collection,
              record.fields,
            );
            result.written.push(id);
          }
        } else {
          const recordId = record.id ?? uuidv4();
          const existing = record.id
            ? await this.readRecord(
                workspaceId,
                principalId,
                request.collection,
                record.id,
              )
            : null;
          const ops: ChangeOpInput[] = fieldNames.map((fieldName) => ({
            collection: request.collection,
            recordId,
            op: existing ? ('update' as const) : ('insert' as const),
            fieldName,
            newValue: record.fields[fieldName]!,
          }));
          const proposed = await this.proposeChangeSet(
            workspaceId,
            principalId,
            {
              title: `Ingest ${request.collection}`,
              rationale: 'ingest via propose',
              operations: ops,
            },
          );
          result.changeSetIds.push(proposed.changeSetId);
        }
      } catch (error) {
        result.errors.push({
          index,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    return result;
  }

  /**
   * Store a binary blob in object storage and attach metadata to a record field.
   * Records stay in Postgres; blobs are content-addressed. Requires write/admin
   * and a field mask that includes `fieldName`.
   */
  async putAttachment(
    workspaceId: string,
    principalId: string,
    input: PutAttachmentInput,
  ): Promise<AttachmentMeta> {
    if (!input.collection || !input.recordId || !input.fieldName) {
      throw new KitsuneError(
        'collection, recordId, and fieldName are required',
        'validation',
      );
    }
    if (!UUID_PATTERN.test(input.recordId)) {
      throw new KitsuneError('recordId must be a UUID', 'validation');
    }
    if (!input.contentBase64) {
      throw new KitsuneError('contentBase64 is required', 'validation');
    }
    const b64 = input.contentBase64.replace(/\s+/g, '');
    if (!/^[A-Za-z0-9+/_-]*={0,2}$/.test(b64) || b64.length > 70_000_000) {
      throw new KitsuneError('contentBase64 is invalid', 'validation');
    }
    const bytes = Buffer.from(b64, 'base64');
    if (bytes.length === 0) {
      throw new KitsuneError(
        'attachment content must be non-empty',
        'validation',
      );
    }
    await assertPlanLimit(this.ownerPool, {
      workspaceId,
      dimension: 'storageBytesPerWorkspace',
      delta: bytes.length,
    });
    const contentType = input.contentType?.trim() || 'application/octet-stream';
    const contentHash = sha256Hex(bytes);

    const visible = await this.readRecord(
      workspaceId,
      principalId,
      input.collection,
      input.recordId,
    );
    if (!visible) {
      throw new KitsuneError('Not found', 'not_found');
    }

    const schemaName = schemaNameForWorkspace(workspaceId);
    const client = await this.appPool.connect();
    try {
      await client.query('BEGIN');
      await setSessionContext(client, { schemaName, principalId });
      const meta = await getCollectionMeta(
        client,
        workspaceId,
        input.collection,
      );
      if (!meta.fields.includes(input.fieldName)) {
        throw new KitsuneError(
          `Unknown field: ${input.fieldName}`,
          'validation',
        );
      }
      const grant = await loadResolvedGrant(client, principalId, meta.id);
      if (
        !grant ||
        CAPABILITY_ORDER.indexOf(grant.capability) <
          CAPABILITY_ORDER.indexOf('write')
      ) {
        throw new KitsuneError('Not found', 'not_found');
      }
      assertFieldAllowed(grant, input.fieldName, 'write');

      // Write blob before metadata so a failed insert never points at missing bytes.
      await this.blobStore.put(contentHash, bytes);

      const attachmentId = uuidv4();
      const inserted = await client.query<{
        id: string;
        collection_id: string;
        record_id: string;
        field_name: string;
        content_hash: string;
        content_type: string;
        byte_size: string;
        file_name: string | null;
        created_at: Date;
      }>(
        `INSERT INTO kitsune.attachments (
           id, workspace_id, collection_id, record_id, field_name,
           content_hash, content_type, byte_size, file_name, created_by
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         ON CONFLICT (workspace_id, collection_id, record_id, field_name, content_hash)
         DO NOTHING
         RETURNING id, collection_id, record_id, field_name, content_hash,
                   content_type, byte_size::text, file_name, created_at`,
        [
          attachmentId,
          workspaceId,
          meta.id,
          input.recordId,
          input.fieldName,
          contentHash,
          contentType,
          bytes.length,
          input.fileName ?? null,
          principalId,
        ],
      );

      let row = inserted.rows[0];
      if (!row) {
        const existing = await client.query<{
          id: string;
          collection_id: string;
          record_id: string;
          field_name: string;
          content_hash: string;
          content_type: string;
          byte_size: string;
          file_name: string | null;
          created_at: Date;
        }>(
          `SELECT id, collection_id, record_id, field_name, content_hash,
                  content_type, byte_size::text, file_name, created_at
           FROM kitsune.attachments
           WHERE workspace_id = $1 AND collection_id = $2 AND record_id = $3
             AND field_name = $4 AND content_hash = $5`,
          [workspaceId, meta.id, input.recordId, input.fieldName, contentHash],
        );
        row = existing.rows[0];
      }
      if (!row) {
        throw new KitsuneError('Attachment insert failed', 'internal');
      }

      await writeAuditInTxn(client, {
        workspaceId,
        principalId,
        action: 'put_attachment',
        collectionId: meta.id,
        recordIds: [input.recordId],
        fieldNames: [input.fieldName],
        outcome: 'allowed',
        detail: { attachmentId: row.id, contentHash },
      });
      await client.query('COMMIT');
      return {
        id: row.id,
        collection: input.collection,
        recordId: row.record_id,
        fieldName: row.field_name,
        contentHash: row.content_hash,
        contentType: row.content_type,
        byteSize: Number(row.byte_size),
        fileName: row.file_name,
        createdAt: row.created_at.toISOString(),
      };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async listAttachments(
    workspaceId: string,
    principalId: string,
    input: { collection: string; recordId: string; fieldName?: string },
  ): Promise<AttachmentMeta[]> {
    if (!UUID_PATTERN.test(input.recordId)) {
      throw new KitsuneError('recordId must be a UUID', 'validation');
    }

    const visible = await this.readRecord(
      workspaceId,
      principalId,
      input.collection,
      input.recordId,
    );
    if (!visible) {
      return [];
    }

    const schemaName = schemaNameForWorkspace(workspaceId);
    const client = await this.appPool.connect();
    try {
      await client.query('BEGIN');
      await setSessionContext(client, { schemaName, principalId });
      const meta = await getCollectionMeta(
        client,
        workspaceId,
        input.collection,
      );
      const grant = await loadResolvedGrant(client, principalId, meta.id);
      if (
        !grant ||
        CAPABILITY_ORDER.indexOf(grant.capability) <
          CAPABILITY_ORDER.indexOf('read')
      ) {
        await client.query('ROLLBACK');
        return [];
      }

      const result = await client.query<{
        id: string;
        record_id: string;
        field_name: string;
        content_hash: string;
        content_type: string;
        byte_size: string;
        file_name: string | null;
        created_at: Date;
      }>(
        `SELECT id, record_id, field_name, content_hash, content_type,
                byte_size::text, file_name, created_at
         FROM kitsune.attachments
         WHERE workspace_id = $1 AND collection_id = $2 AND record_id = $3
         ORDER BY created_at ASC`,
        [workspaceId, meta.id, input.recordId],
      );
      await client.query('COMMIT');

      return result.rows
        .filter((row) => {
          if (input.fieldName && row.field_name !== input.fieldName) {
            return false;
          }
          try {
            assertFieldAllowed(grant, row.field_name, 'read');
            return true;
          } catch {
            return false;
          }
        })
        .map((row) => ({
          id: row.id,
          collection: input.collection,
          recordId: row.record_id,
          fieldName: row.field_name,
          contentHash: row.content_hash,
          contentType: row.content_type,
          byteSize: Number(row.byte_size),
          fileName: row.file_name,
          createdAt: row.created_at.toISOString(),
        }));
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Fetch attachment metadata + bytes. Returns null when the attachment is
   * missing or the caller cannot read the parent record/field (indistinguishable).
   * Download access is grant-gated here — no unsigned public blob URLs.
   */
  async getAttachment(
    workspaceId: string,
    principalId: string,
    attachmentId: string,
  ): Promise<{ meta: AttachmentMeta; contentBase64: string } | null> {
    if (!UUID_PATTERN.test(attachmentId)) {
      throw new KitsuneError('attachmentId must be a UUID', 'validation');
    }

    const schemaName = schemaNameForWorkspace(workspaceId);
    const client = await this.appPool.connect();
    let metaRow: {
      id: string;
      collection_id: string;
      record_id: string;
      field_name: string;
      content_hash: string;
      content_type: string;
      byte_size: string;
      file_name: string | null;
      created_at: Date;
      collection_name: string;
    } | null = null;
    try {
      await client.query('BEGIN');
      await setSessionContext(client, { schemaName, principalId });
      const result = await client.query<{
        id: string;
        collection_id: string;
        record_id: string;
        field_name: string;
        content_hash: string;
        content_type: string;
        byte_size: string;
        file_name: string | null;
        created_at: Date;
        collection_name: string;
      }>(
        `SELECT a.id, a.collection_id, a.record_id, a.field_name, a.content_hash,
                a.content_type, a.byte_size::text, a.file_name, a.created_at,
                c.name AS collection_name
         FROM kitsune.attachments a
         JOIN kitsune.collections c ON c.id = a.collection_id
         WHERE a.id = $1 AND a.workspace_id = $2`,
        [attachmentId, workspaceId],
      );
      metaRow = result.rows[0] ?? null;
      if (!metaRow) {
        await client.query('COMMIT');
        return null;
      }

      const grant = await loadResolvedGrant(
        client,
        principalId,
        metaRow.collection_id,
      );
      if (
        !grant ||
        CAPABILITY_ORDER.indexOf(grant.capability) <
          CAPABILITY_ORDER.indexOf('read')
      ) {
        await client.query('COMMIT');
        return null;
      }
      try {
        assertFieldAllowed(grant, metaRow.field_name, 'read');
      } catch {
        await client.query('COMMIT');
        return null;
      }
      await writeAuditInTxn(client, {
        workspaceId,
        principalId,
        action: 'get_attachment',
        collectionId: metaRow.collection_id,
        recordIds: [metaRow.record_id],
        fieldNames: [metaRow.field_name],
        outcome: 'allowed',
        detail: { attachmentId },
      });
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }

    if (!metaRow) return null;

    const visible = await this.readRecord(
      workspaceId,
      principalId,
      metaRow.collection_name,
      metaRow.record_id,
    );
    if (!visible) return null;

    const bytes = await this.blobStore.get(metaRow.content_hash);
    return {
      meta: {
        id: metaRow.id,
        collection: metaRow.collection_name,
        recordId: metaRow.record_id,
        fieldName: metaRow.field_name,
        contentHash: metaRow.content_hash,
        contentType: metaRow.content_type,
        byteSize: Number(metaRow.byte_size),
        fileName: metaRow.file_name,
        createdAt: metaRow.created_at.toISOString(),
      },
      contentBase64: bytes.toString('base64'),
    };
  }

  /** Reindex prose embeddings for one record. Safe to call on collections created before R9. */
  async reindexRecord(
    workspaceId: string,
    collection: string,
    recordId: string,
  ): Promise<void> {
    const schemaName = schemaNameForWorkspace(workspaceId);
    await withOwner(this.ownerPool, async (owner) => {
      const meta = await getCollectionMeta(owner, workspaceId, collection);
      for (const stmt of generateEmbeddingDdl(schemaName, meta.tableName)) {
        await owner.query(stmt);
      }
      const proseNames = meta.fieldMeta
        .filter((f) => f.type === 'prose')
        .map((f) => f.name);
      if (proseNames.length === 0) {
        await upsertRecordEmbeddings(
          owner,
          schemaName,
          meta.tableName,
          recordId,
          [],
          this.embedder,
        );
        return;
      }
      const cols = proseNames.map((n) => quoteIdent(n)).join(', ');
      const row = await queryOne<Record<string, unknown>>(
        owner,
        `SELECT ${cols} FROM ${quoteIdent(schemaName)}.${quoteIdent(meta.tableName)}
         WHERE id = $1 AND _deleted_at IS NULL`,
        [recordId],
      );
      const fields: Array<{ name: string; content: string }> = [];
      if (row) {
        for (const name of proseNames) {
          const value = row[name];
          if (typeof value === 'string' && value.trim()) {
            fields.push({ name, content: value });
          }
        }
      }
      await upsertRecordEmbeddings(
        owner,
        schemaName,
        meta.tableName,
        recordId,
        fields,
        this.embedder,
      );
    });
  }

  private async maybeReindexAfterWrite(
    workspaceId: string,
    collection: string,
    recordId: string,
  ): Promise<void> {
    if (!this.embedSync) return;
    const client = await this.appPool.connect();
    try {
      const meta = await getCollectionMeta(client, workspaceId, collection);
      if (!meta.fieldMeta.some((f) => f.type === 'prose')) return;
    } finally {
      client.release();
    }
    await this.reindexRecord(workspaceId, collection, recordId);
  }

  /** Extract and store [[wiki-links]] from prose after a successful write. */
  private async maybeSyncWikiLinksAfterWrite(
    workspaceId: string,
    principalId: string,
    collection: string,
    recordId: string,
  ): Promise<void> {
    const schemaName = schemaNameForWorkspace(workspaceId);
    const client = await this.appPool.connect();
    try {
      await client.query('BEGIN');
      await setSessionContext(client, { schemaName, principalId });
      const meta = await getCollectionMeta(client, workspaceId, collection);
      if (!meta.fieldMeta.some((f) => f.type === 'prose')) {
        await client.query('ROLLBACK');
        return;
      }
      await syncPageWikiLinks(
        client,
        this.ownerPool,
        workspaceId,
        principalId,
        schemaName,
        collection,
        recordId,
      );
      await client.query('COMMIT');
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // ignore
      }
      throw error;
    } finally {
      client.release();
    }
  }

  /** Public re-sync for smoke / repair. */
  async syncWikiLinks(
    workspaceId: string,
    principalId: string,
    collection: string,
    recordId: string,
  ): Promise<void> {
    await this.maybeSyncWikiLinksAfterWrite(
      workspaceId,
      principalId,
      collection,
      recordId,
    );
  }

  async listBacklinks(
    workspaceId: string,
    principalId: string,
    collection: string,
    recordId: string,
  ): Promise<BacklinksResult> {
    const schemaName = schemaNameForWorkspace(workspaceId);
    const client = await this.appPool.connect();
    try {
      await client.query('BEGIN');
      await setSessionContext(client, { schemaName, principalId });
      const result = await listBacklinks(
        client,
        this.ownerPool,
        workspaceId,
        principalId,
        schemaName,
        collection,
        recordId,
      );
      await writeAuditInTxn(client, {
        workspaceId,
        principalId,
        action: 'list_backlinks',
        recordIds: [recordId],
        outcome: 'allowed',
        detail: { collection },
      });
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async listWikiLinkEdges(
    workspaceId: string,
    principalId: string,
  ): Promise<
    Array<{
      fromCollection: string;
      fromRecordId: string;
      toCollection: string;
      toRecordId: string;
      rawTarget: string;
    }>
  > {
    const schemaName = schemaNameForWorkspace(workspaceId);
    const client = await this.appPool.connect();
    try {
      await client.query('BEGIN');
      await setSessionContext(client, { schemaName, principalId });
      const edges = await listVisibleWikiLinkEdges(
        client,
        this.ownerPool,
        workspaceId,
        principalId,
      );
      await client.query('COMMIT');
      return edges;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * A relation value points at a row the author may not be allowed to see. Left to the
   * foreign key, the deferred constraint answers "does this row exist?" at COMMIT, which
   * distinguishes a hidden record from an absent one. Resolving the target through the
   * author's own grant collapses both cases to the same not-found error.
   */
  private async assertRelationTargetAccessible(
    client: PoolClient,
    workspaceId: string,
    authorId: string,
    schemaName: string,
    meta: CollectionMeta,
    op: NormalizedOp,
    pendingRecordIds: Set<string>,
  ): Promise<void> {
    if (op.op === 'delete' || !op.fieldName) {
      return;
    }
    const field = meta.fieldMeta.find((f) => f.name === op.fieldName);
    if (!field || field.type !== 'relation' || !field.relationTarget) {
      return;
    }
    if (op.newValue === null || op.newValue === undefined) {
      return;
    }

    const targetId = String(op.newValue);
    if (pendingRecordIds.has(`${field.relationTarget}:${targetId}`)) {
      return;
    }
    if (!UUID_PATTERN.test(targetId)) {
      throw new KitsuneError('Not found', 'not_found');
    }

    const targetMeta = await getCollectionMeta(
      client,
      workspaceId,
      field.relationTarget,
    );
    const targetGrant = await loadResolvedGrant(
      client,
      authorId,
      targetMeta.id,
    );
    if (!targetGrant) {
      throw new KitsuneError('Not found', 'not_found');
    }
    await assertRowAccessible(
      client,
      workspaceId,
      authorId,
      schemaName,
      targetMeta,
      targetGrant,
      targetId,
    );
  }

  async proposeChangeSet(
    workspaceId: string,
    authorId: string,
    input: ProposeChangeSetInput,
  ): Promise<{ changeSetId: string; operationIds: string[] }> {
    await assertWriteEntitlement(this.ownerPool, workspaceId);
    if (
      input.confidence !== undefined &&
      (typeof input.confidence !== 'number' ||
        input.confidence < 0 ||
        input.confidence > 1)
    ) {
      throw new KitsuneError(
        'confidence must be between 0 and 1',
        'validation',
      );
    }
    const schemaName = schemaNameForWorkspace(workspaceId);
    const changeSetId = uuidv4();
    const operationIds: string[] = [];

    const client = await this.appPool.connect();
    try {
      await client.query('BEGIN');
      await setSessionContext(client, {
        schemaName,
        principalId: authorId,
        includeDeleted: true,
      });

      const normalizedOps = normalizeOperations(input.operations);

      // Records created by this same change set are legitimate relation targets even
      // though they do not exist yet, so collect them before validating relations.
      const pendingRecordIds = new Set(
        normalizedOps
          .filter((op) => op.op === 'insert' && op.recordId)
          .map((op) => `${op.collection}:${op.recordId}`),
      );

      for (const op of normalizedOps) {
        const meta = await getCollectionMeta(
          client,
          workspaceId,
          op.collection,
        );
        const grant = await loadResolvedGrant(client, authorId, meta.id);
        if (!grant) {
          throw new KitsuneError('Not found', 'not_found');
        }

        if (op.op === 'delete') {
          if (
            CAPABILITY_ORDER.indexOf(grant.capability) <
            CAPABILITY_ORDER.indexOf('propose')
          ) {
            throw new KitsuneError('Not found', 'not_found');
          }
        } else if (op.fieldName) {
          const rollupFields = await loadRollupFieldNames(
            client,
            workspaceId,
            op.collection,
          );
          if (rollupFields.has(op.fieldName)) {
            throw new KitsuneError(
              `Field ${op.fieldName} is a rollup and cannot be proposed`,
              'validation',
            );
          }
          assertFieldAllowed(grant, op.fieldName, 'propose');
        }

        if (op.op !== 'insert' && op.recordId) {
          await assertRowAccessible(
            client,
            workspaceId,
            authorId,
            schemaName,
            meta,
            grant,
            op.recordId,
            { includeDeleted: true },
          );
        }

        await this.assertRelationTargetAccessible(
          client,
          workspaceId,
          authorId,
          schemaName,
          meta,
          op,
          pendingRecordIds,
        );
      }

      await client.query(
        `INSERT INTO kitsune.change_sets
          (id, workspace_id, author_id, status, title, rationale, confidence)
         VALUES ($1, $2, $3, 'open', $4, $5, $6)`,
        [
          changeSetId,
          workspaceId,
          authorId,
          input.title ?? null,
          input.rationale ?? null,
          input.confidence ?? null,
        ],
      );

      let seq = 0;
      for (const op of normalizedOps) {
        const meta = await getCollectionMeta(
          client,
          workspaceId,
          op.collection,
        );
        const opId = uuidv4();
        operationIds.push(opId);

        let baseRevision: number | null = null;
        if (op.op !== 'insert' && op.recordId) {
          const table = `${quoteIdent(schemaName)}.${quoteIdent(meta.tableName)}`;
          const current = await queryOne<{
            _revision: number;
            _deleted_at: string | null;
          }>(
            client,
            `SELECT _revision, _deleted_at FROM ${table} WHERE id = $1`,
            [op.recordId],
          );
          if (!current) {
            throw new KitsuneError('Not found', 'not_found');
          }
          baseRevision = current._revision;
        }

        await client.query(
          `INSERT INTO kitsune.change_ops
            (id, change_set_id, collection_id, record_id, op, field_name, base_revision, new_value, seq)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          [
            opId,
            changeSetId,
            meta.id,
            op.recordId ?? null,
            op.op,
            op.fieldName ?? null,
            baseRevision,
            op.newValue !== undefined ? JSON.stringify(op.newValue) : null,
            seq++,
          ],
        );
      }

      await writeAuditInTxn(client, {
        workspaceId,
        principalId: authorId,
        action: 'propose_change_set',
        outcome: 'allowed',
        detail: { changeSetId },
      });

      await client.query('COMMIT');
      client.release();
      try {
        await this.maybeAutoApplyChangeSet(
          workspaceId,
          authorId,
          changeSetId,
          operationIds,
          input.confidence ?? null,
        );
      } catch (autoApplyError) {
        // Proposal already committed; auto-apply failures must not hide success.
        console.error('maybeAutoApplyChangeSet failed', autoApplyError);
      }
      return { changeSetId, operationIds };
    } catch (error) {
      await client.query('ROLLBACK');
      client.release();
      if (error instanceof KitsuneError && error.code === 'forbidden') {
        await writeAudit(this.appPool, {
          workspaceId,
          principalId: authorId,
          action: 'propose_change_set',
          outcome: 'denied',
          reason: error.message,
          detail: error.details,
        });
      }
      throw error;
    }
  }

  async reviewChangeSet(
    workspaceId: string,
    reviewerId: string,
    changeSetId: string,
    decisions: ReviewDecision[],
    options?: ChangeSetReviewOptions,
  ): Promise<void> {
    const schemaName = schemaNameForWorkspace(workspaceId);
    const client = await this.appPool.connect();
    try {
      await client.query('BEGIN');
      await setSessionContext(client, { schemaName, principalId: reviewerId });
      const changeSet = await queryOne<{
        author_id: string;
        status: string;
        expires_at: Date;
      }>(
        client,
        `SELECT author_id, status, expires_at FROM kitsune.change_sets
          WHERE id = $1 AND workspace_id = $2
          FOR UPDATE`,
        [changeSetId, workspaceId],
      );
      if (!changeSet) {
        throw new KitsuneError('Not found', 'not_found');
      }
      await this.assertChangeSetReviewer(
        client,
        workspaceId,
        reviewerId,
        changeSetId,
        changeSet.author_id,
        options,
      );
      if (
        changeSet.status === 'expired' ||
        new Date(changeSet.expires_at) < new Date()
      ) {
        throw new KitsuneError('Change set expired', 'expired');
      }
      if (changeSet.status !== 'open' && changeSet.status !== 'blocked') {
        throw new KitsuneError(
          `Change set status is ${changeSet.status}`,
          'blocked',
        );
      }
      for (const decision of decisions) {
        await client.query(
          `UPDATE kitsune.change_ops
           SET status = $1, review_comment = $2
           WHERE id = $3 AND change_set_id = $4
             AND change_set_id IN (
               SELECT id FROM kitsune.change_sets WHERE workspace_id = $5
             )`,
          [
            decision.status,
            decision.comment ?? null,
            decision.opId,
            changeSetId,
            workspaceId,
          ],
        );
      }
      await client.query(
        `UPDATE kitsune.change_sets SET decided_by = $1
          WHERE id = $2 AND workspace_id = $3`,
        [reviewerId, changeSetId, workspaceId],
      );
      const allApproved = decisions.every((d) => d.status === 'approved');
      if (allApproved && decisions.length > 0) {
        await client.query(
          `UPDATE kitsune.change_sets
              SET approval_principal_ids = (
                SELECT ARRAY(
                  SELECT DISTINCT x
                    FROM unnest(
                      coalesce(approval_principal_ids, '{}'::uuid[]) || $1::uuid
                    ) AS x
                )
              )
            WHERE id = $2 AND workspace_id = $3`,
          [reviewerId, changeSetId, workspaceId],
        );
      }
      await writeAuditInTxn(client, {
        workspaceId,
        principalId: reviewerId,
        action: 'review_change_set',
        outcome: 'allowed',
        detail: { changeSetId },
      });
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async listChangeSetSummaries(
    workspaceId: string,
    principalId: string,
    options?: {
      scope?: ChangeSetListScope;
      authorId?: string | null;
      changeSetId?: string | null;
      includeReviewComments?: boolean;
      includeBefore?: boolean;
    },
  ): Promise<ChangeSetSummary[]> {
    const includeBefore = options?.includeBefore !== false;
    return listChangeSetSummaries(this.ownerPool, {
      workspaceId,
      scope: options?.scope,
      authorId: options?.authorId,
      changeSetId: options?.changeSetId,
      includeReviewComments: options?.includeReviewComments,
      readBefore: includeBefore
        ? async (collection, recordId, fieldName) => {
            const record = await this.readRecord(
              workspaceId,
              principalId,
              collection,
              recordId,
              [fieldName],
            );
            return record?.[fieldName] ?? null;
          }
        : undefined,
    });
  }

  async listChangeSetOpIds(
    workspaceId: string,
    changeSetId: string,
  ): Promise<string[]> {
    return listChangeSetOpIds(this.ownerPool, workspaceId, changeSetId);
  }

  async changeSetHasProposedOps(
    workspaceId: string,
    changeSetId: string,
  ): Promise<boolean> {
    return changeSetHasProposedOps(this.ownerPool, workspaceId, changeSetId);
  }

  async applyChangeSet(
    workspaceId: string,
    reviewerId: string,
    changeSetId: string,
    options?: ChangeSetReviewOptions,
  ): Promise<{ status: string; conflicts?: string[] }> {
    await assertWriteEntitlement(this.ownerPool, workspaceId);
    const schemaName = schemaNameForWorkspace(workspaceId);

    const metaClient = await this.appPool.connect();
    let changeSet: {
      author_id: string;
      status: string;
      expires_at: Date;
    };
    let ops: ApplyOp[];
    try {
      changeSet = (await queryOne(
        metaClient,
        `SELECT author_id, status, expires_at FROM kitsune.change_sets WHERE id = $1 AND workspace_id = $2`,
        [changeSetId, workspaceId],
      )) as typeof changeSet;
      if (!changeSet) {
        throw new KitsuneError('Not found', 'not_found');
      }
      await this.assertChangeSetReviewer(
        metaClient,
        workspaceId,
        reviewerId,
        changeSetId,
        changeSet.author_id,
        options,
      );
      if (
        changeSet.status === 'expired' ||
        new Date(changeSet.expires_at) < new Date()
      ) {
        await metaClient.query(
          `UPDATE kitsune.change_sets SET status = 'expired'
            WHERE id = $1 AND workspace_id = $2`,
          [changeSetId, workspaceId],
        );
        throw new KitsuneError('Change set expired', 'expired');
      }
      if (changeSet.status !== 'open' && changeSet.status !== 'blocked') {
        throw new KitsuneError(
          `Change set status is ${changeSet.status}`,
          'blocked',
        );
      }

      ops = await queryRows<ApplyOp>(
        metaClient,
        `SELECT o.*, c.name AS collection_name, c.table_name
         FROM kitsune.change_ops o
         JOIN kitsune.collections c ON c.id = o.collection_id
         JOIN kitsune.change_sets cs ON cs.id = o.change_set_id
         WHERE o.change_set_id = $1 AND cs.workspace_id = $2
         ORDER BY o.seq`,
        [changeSetId, workspaceId],
      );

      const undecided = ops.filter((o) => o.status === 'proposed');
      if (undecided.length > 0) {
        throw new KitsuneError(
          'All operations must be approved or rejected before apply',
          'validation',
        );
      }

      await this.assertMinApprovalsSatisfied(
        metaClient,
        workspaceId,
        changeSetId,
        ops.map((o) => ({
          collectionName: o.collection_name,
          fieldName: o.field_name,
          op: o.op,
        })),
      );
    } finally {
      metaClient.release();
    }

    const approvedOps = ops.filter((o) => o.status === 'approved');
    if (approvedOps.length === 0) {
      await this.markChangeSetStatus(
        workspaceId,
        reviewerId,
        changeSetId,
        'rejected',
      );
      return { status: 'rejected' };
    }

    const client = await this.appPool.connect();
    const conflicts: string[] = [];
    let clientReleased = false;
    const releaseApplyClient = () => {
      if (clientReleased) return;
      client.release();
      clientReleased = true;
    };
    try {
      await client.query('BEGIN');
      await setSessionContext(client, {
        schemaName,
        principalId: reviewerId,
        includeDeleted: true,
      });

      const lockTargets = [
        ...new Map(
          approvedOps
            .filter((o) => o.record_id)
            .map((o) => [`${o.collection_id}:${o.record_id}`, o]),
        ).values(),
      ].sort((a, b) => {
        const ca = a.collection_id.localeCompare(b.collection_id);
        return ca !== 0
          ? ca
          : (a.record_id ?? '').localeCompare(b.record_id ?? '');
      });

      // Locks are taken row by row in sorted order, so applies cannot deadlock against
      // each other. They can still queue behind an unrelated long transaction, and
      // without a timeout that wait is unbounded. Bound it, and retry the batch once
      // in case the blocker was transient.
      // sql-safe: applyLockTimeoutLiteral returns a coerced non-negative integer
      await client.query(
        `SET LOCAL lock_timeout = '${applyLockTimeoutLiteral()}'`,
      );
      await this.acquireApplyLocks(client, schemaName, reviewerId, lockTargets);

      const rollupParentIds = new Map<string, Set<string>>();
      const rollupBindingsBySource = new Map<
        string,
        Awaited<ReturnType<typeof loadRollupBindingsForSource>>
      >();
      for (const op of approvedOps) {
        if (!op.record_id || !op.collection_name) continue;
        let bindings = rollupBindingsBySource.get(op.collection_name);
        if (!bindings) {
          bindings = await loadRollupBindingsForSource(
            client,
            workspaceId,
            op.collection_name,
          );
          rollupBindingsBySource.set(op.collection_name, bindings);
        }
        if (bindings.length === 0) continue;
        const fkFields = [...new Set(bindings.map((b) => b.foreignKeyField))];
        const fks = await readSourceForeignKeys(
          client,
          schemaName,
          op.table_name,
          op.record_id,
          fkFields,
        );
        for (const binding of bindings) {
          markParent(
            rollupParentIds,
            binding.parentCollection,
            fks[binding.foreignKeyField],
          );
        }
      }

      for (const op of approvedOps) {
        const grant = await loadResolvedGrant(
          client,
          changeSet.author_id,
          op.collection_id,
        );
        if (!grant) {
          await client.query('ROLLBACK');
          await this.markChangeSetStatus(
            workspaceId,
            reviewerId,
            changeSetId,
            'blocked',
          );
          // Release before writeAudit — it acquires another appPool client.
          releaseApplyClient();
          await writeAudit(this.appPool, {
            workspaceId,
            principalId: reviewerId,
            action: 'apply_change_set',
            outcome: 'denied',
            reason: 'Author grant revoked',
            detail: { changeSetId },
          });
          throw new KitsuneError('Author grant revoked', 'blocked');
        }
        if (op.op === 'delete') {
          if (
            CAPABILITY_ORDER.indexOf(grant.capability) <
            CAPABILITY_ORDER.indexOf('propose')
          ) {
            await client.query('ROLLBACK');
            await this.markChangeSetStatus(
              workspaceId,
              reviewerId,
              changeSetId,
              'blocked',
            );
            throw new KitsuneError('Author grant revoked', 'blocked');
          }
        } else if (op.field_name) {
          assertFieldAllowed(grant, op.field_name, 'propose');
        }
      }

      for (const op of approvedOps) {
        if (op.op === 'insert') {
          continue;
        }
        if (!op.record_id) {
          continue;
        }
        const table = `${quoteIdent(schemaName)}.${quoteIdent(op.table_name)}`;
        const current = await queryOne<{
          _revision: number;
          _deleted_at: string | null;
        }>(
          client,
          `SELECT _revision, _deleted_at FROM ${table} WHERE id = $1`,
          [op.record_id],
        );
        if (!current || current._deleted_at) {
          await client.query('ROLLBACK');
          await this.markChangeSetStatus(
            workspaceId,
            reviewerId,
            changeSetId,
            'blocked',
          );
          throw new KitsuneError('Record deleted', 'blocked');
        }

        if (op.base_revision === current._revision) {
          continue;
        }

        const touched = await getChangedFieldsSince(
          client,
          schemaName,
          op.table_name,
          op.record_id,
          op.base_revision ?? 0,
        );
        if (op.field_name && touched.includes(op.field_name)) {
          conflicts.push(op.field_name);
        }
      }

      if (conflicts.length > 0) {
        await client.query('ROLLBACK');
        await this.persistBlockedChangeSet(
          workspaceId,
          changeSetId,
          conflicts,
          approvedOps,
        );
        // Release before writeAudit — nested appPool.connect while holding the
        // apply client deadlocks when concurrent applies fill the pool (max 20).
        releaseApplyClient();
        await writeAudit(this.appPool, {
          workspaceId,
          principalId: reviewerId,
          action: 'apply_change_set',
          outcome: 'denied',
          reason: 'Field conflict',
          detail: { changeSetId, conflicts },
        });
        return { status: 'blocked', conflicts: [...new Set(conflicts)] };
      }

      const insertGroups = groupInsertOps(
        approvedOps.filter((o) => o.op === 'insert'),
      );
      const updateDeleteOps = approvedOps.filter((o) => o.op !== 'insert');

      let opIndex = 0;
      for (const [, groupOps] of insertGroups) {
        const sample = groupOps[0]!;
        const table = `${quoteIdent(schemaName)}.${quoteIdent(sample.table_name)}`;
        const recordId = sample.record_id ?? uuidv4();
        const row: Record<string, unknown> = {
          id: recordId,
          _revision: 1,
          _updated_by: changeSet.author_id,
        };
        const changedFields: string[] = [];
        for (const op of groupOps) {
          if (op.field_name) {
            row[op.field_name] = op.new_value;
            changedFields.push(op.field_name);
          }
          opIndex++;
          if (this.applyFaultInjection?.afterOpIndex === opIndex) {
            throw new Error('Fault injection: simulated apply failure');
          }
        }
        const cols = Object.keys(row);
        const vals = cols.map((_, i) => `$${i + 1}`);
        await client.query(
          `INSERT INTO ${table} (${cols.map((c) => quoteIdent(c)).join(', ')})
           VALUES (${vals.join(', ')})`,
          cols.map((c) => row[c]),
        );
        await writeRevision(
          client,
          schemaName,
          sample.table_name,
          recordId,
          1,
          row,
          changedFields,
          changeSet.author_id,
          changeSetId,
        );
      }

      const recordGroups = groupRecordOps(updateDeleteOps);
      for (const [, groupOps] of recordGroups) {
        const sample = groupOps[0]!;
        const table = `${quoteIdent(schemaName)}.${quoteIdent(sample.table_name)}`;
        const recordId = sample.record_id!;
        const meta = await getCollectionMeta(
          client,
          workspaceId,
          sample.collection_name,
        );
        const readCols = [
          'id',
          '_revision',
          '_updated_at',
          '_updated_by',
          '_deleted_at',
          ...meta.fields,
        ]
          .map((c) => quoteIdent(c))
          .join(', ');
        const current = await queryOne<Record<string, unknown>>(
          client,
          `SELECT ${readCols} FROM ${table} WHERE id = $1`,
          [recordId],
        );
        if (!current) {
          throw new KitsuneError('Record not found during apply', 'blocked');
        }

        const isDelete = groupOps.some((o) => o.op === 'delete');
        const changedFields: string[] = [];
        const nextRevision = Number(current._revision) + 1;

        if (isDelete) {
          await client.query(
            `UPDATE ${table} SET _deleted_at = now(), _revision = $2, _updated_at = now(), _updated_by = $3
             WHERE id = $1`,
            [recordId, nextRevision, changeSet.author_id],
          );
          changedFields.push('_deleted_at');
        } else {
          const sets: string[] = [];
          const params: unknown[] = [];
          let idx = 1;
          for (const op of groupOps) {
            if (op.field_name) {
              sets.push(`${quoteIdent(op.field_name)} = $${idx++}`);
              params.push(op.new_value);
              changedFields.push(op.field_name);
            }
            opIndex++;
            if (this.applyFaultInjection?.afterOpIndex === opIndex) {
              throw new Error('Fault injection: simulated apply failure');
            }
          }
          params.push(nextRevision, changeSet.author_id, recordId);
          await client.query(
            `UPDATE ${table}
             SET ${sets.join(', ')}, _revision = $${idx++}, _updated_at = now(), _updated_by = $${idx++}
             WHERE id = $${idx}`,
            params,
          );
        }

        const updated = await queryOne<Record<string, unknown>>(
          client,
          `SELECT ${readCols} FROM ${table} WHERE id = $1`,
          [recordId],
        );
        await writeRevision(
          client,
          schemaName,
          sample.table_name,
          recordId,
          nextRevision,
          updated ?? {},
          changedFields,
          changeSet.author_id,
          changeSetId,
        );
      }

      await client.query(
        `UPDATE kitsune.change_sets SET status = 'applied', decided_at = now(), decided_by = $1 WHERE id = $2 AND workspace_id = $3`,
        [reviewerId, changeSetId, workspaceId],
      );
      await writeAuditInTxn(client, {
        workspaceId,
        principalId: reviewerId,
        action: 'apply_change_set',
        outcome: 'allowed',
        detail: { changeSetId },
      });
      const reindexTargets = new Map<string, string>();
      for (const op of approvedOps) {
        if (op.record_id && op.collection_name) {
          reindexTargets.set(
            `${op.collection_name}:${op.record_id}`,
            op.collection_name,
          );
        }
      }

      for (const op of approvedOps) {
        if (!op.record_id || !op.collection_name) continue;
        const bindings = rollupBindingsBySource.get(op.collection_name) ?? [];
        if (bindings.length === 0) continue;
        const fkFields = [...new Set(bindings.map((b) => b.foreignKeyField))];
        const fks = await readSourceForeignKeys(
          client,
          schemaName,
          op.table_name,
          op.record_id,
          fkFields,
        );
        for (const binding of bindings) {
          markParent(
            rollupParentIds,
            binding.parentCollection,
            fks[binding.foreignKeyField],
          );
        }
      }
      const allBindings = [...rollupBindingsBySource.values()].flat();
      if (allBindings.length > 0 && rollupParentIds.size > 0) {
        await recomputeRollupParents(
          client,
          schemaName,
          reviewerId,
          changeSetId,
          allBindings,
          rollupParentIds,
        );
      }

      await client.query('COMMIT');
      // Release before post-commit side effects that acquire appPool clients
      // (reindex / wiki-link sync). Holding the apply client across those calls
      // deadlocks under concurrent apply when the pool is saturated.
      releaseApplyClient();
      for (const [key, collectionName] of reindexTargets) {
        const recordId = key.slice(collectionName.length + 1);
        try {
          await this.maybeReindexAfterWrite(
            workspaceId,
            collectionName,
            recordId,
          );
        } catch (reindexError) {
          console.error(
            'Embedding reindex failed after applyChangeSet',
            reindexError,
          );
        }
        try {
          await this.maybeSyncWikiLinksAfterWrite(
            workspaceId,
            changeSet.author_id,
            collectionName,
            recordId,
          );
        } catch (linkError) {
          console.error(
            'Wiki-link sync failed after applyChangeSet',
            linkError,
          );
        }
      }
      try {
        await dispatchChangeSetApplied(this.ownerPool, {
          workspaceId,
          changeSetId,
          authorId: changeSet.author_id,
          appliedBy: reviewerId,
          operations: approvedOps.map((o) => ({
            collection: o.collection_name,
            recordId: o.record_id,
            op: o.op,
            fieldName: o.field_name,
          })),
        });
      } catch (webhookError) {
        console.error(
          'Webhook dispatch failed after applyChangeSet',
          webhookError,
        );
      }
      return { status: 'applied' };
    } catch (error) {
      if (!clientReleased) {
        try {
          await client.query('ROLLBACK');
        } catch {
          // ignore — connection may already be aborted
        }
      }
      if (
        error instanceof Error &&
        error.message.startsWith('Fault injection')
      ) {
        throw error;
      }
      throw error;
    } finally {
      releaseApplyClient();
    }
  }

  async readChangeSetFeedback(
    workspaceId: string,
    principalId: string,
    changeSetId: string,
  ) {
    const client = await this.appPool.connect();
    try {
      const changeSet = await queryOne<{ author_id: string }>(
        client,
        `SELECT author_id FROM kitsune.change_sets WHERE id = $1 AND workspace_id = $2`,
        [changeSetId, workspaceId],
      );
      if (!changeSet || changeSet.author_id !== principalId) {
        throw new KitsuneError('Not found', 'not_found');
      }
      const ops = await queryRows<{
        id: string;
        field_name: string | null;
        status: string;
        review_comment: string | null;
      }>(
        client,
        `SELECT id, field_name, status, review_comment FROM kitsune.change_ops
         WHERE change_set_id = $1 ORDER BY seq`,
        [changeSetId],
      );
      return {
        changeSetId,
        operations: ops.map((o) => ({
          opId: o.id,
          fieldName: o.field_name,
          status: o.status,
          comment: o.review_comment,
        })),
      };
    } finally {
      client.release();
    }
  }

  async directWrite(
    workspaceId: string,
    principalId: string,
    collection: string,
    record: Record<string, JsonValue>,
    options?: { recordId?: string },
  ): Promise<string> {
    await assertWriteEntitlement(this.ownerPool, workspaceId);
    const schemaName = schemaNameForWorkspace(workspaceId);
    const client = await this.appPool.connect();
    try {
      await client.query('BEGIN');
      await setSessionContext(client, { schemaName, principalId });
      const meta = await getCollectionMeta(client, workspaceId, collection);
      const grant = await loadResolvedGrant(client, principalId, meta.id);
      if (
        !grant ||
        CAPABILITY_ORDER.indexOf(grant.capability) <
          CAPABILITY_ORDER.indexOf('write')
      ) {
        throw new KitsuneError('Not found', 'not_found');
      }
      const rollupFields = await loadRollupFieldNames(
        client,
        workspaceId,
        collection,
      );
      for (const field of Object.keys(record)) {
        if (rollupFields.has(field)) {
          throw new KitsuneError(
            `Field ${field} is a rollup and cannot be written`,
            'validation',
          );
        }
        assertFieldAllowed(grant, field, 'write');
      }
      const recordId = options?.recordId ?? uuidv4();
      const table = `${quoteIdent(schemaName)}.${quoteIdent(meta.tableName)}`;
      const row = {
        id: recordId,
        ...record,
        _revision: 1,
        _updated_by: principalId,
      };
      const cols = Object.keys(row);
      await client.query(
        `INSERT INTO ${table} (${cols.map((c) => quoteIdent(c)).join(', ')})
         VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')})`,
        cols.map((c) => row[c as keyof typeof row]),
      );
      await writeRevision(
        client,
        schemaName,
        meta.tableName,
        recordId,
        1,
        row,
        Object.keys(record),
        principalId,
        null,
      );
      await writeAuditInTxn(client, {
        workspaceId,
        principalId,
        action: 'write',
        collectionId: meta.id,
        recordIds: [recordId],
        fieldNames: Object.keys(record),
        outcome: 'allowed',
      });
      await this.refreshRollupsAfterSourceChange(
        client,
        workspaceId,
        schemaName,
        principalId,
        null,
        collection,
        [recordId],
      );
      await client.query('COMMIT');
      const recordIdOut = recordId;
      client.release();
      try {
        await this.maybeReindexAfterWrite(workspaceId, collection, recordIdOut);
      } catch (reindexError) {
        console.error(
          'Embedding reindex failed after directWrite',
          reindexError,
        );
      }
      try {
        await this.maybeSyncWikiLinksAfterWrite(
          workspaceId,
          principalId,
          collection,
          recordIdOut,
        );
      } catch (linkError) {
        console.error('Wiki-link sync failed after directWrite', linkError);
      }
      return recordIdOut;
    } catch (error) {
      await client.query('ROLLBACK');
      client.release();
      throw error;
    }
  }

  async expireChangeSet(changeSetId: string): Promise<void> {
    await this.ownerPool.query(
      `UPDATE kitsune.change_sets SET status = 'expired', expires_at = now() - interval '1 day' WHERE id = $1`,
      [changeSetId],
    );
  }

  async previewSchemaChange(
    workspaceId: string,
    actorId: string,
    input: SchemaChangeInput,
  ): Promise<{
    incompatibleChangeSetIds: string[];
    reasons: Record<string, string>;
  }> {
    await this.requireCollectionAdmin(workspaceId, actorId, input.collection);
    return this.findIncompatibleChangeSets(workspaceId, input);
  }

  async applySchemaChange(
    workspaceId: string,
    actorId: string,
    input: SchemaChangeInput & { confirmStaleIds: string[] },
  ): Promise<{ schemaVersion: number; staleChangeSetIds: string[] }> {
    await assertWriteEntitlement(this.ownerPool, workspaceId);
    await this.requireCollectionAdmin(workspaceId, actorId, input.collection);
    const preview = await this.findIncompatibleChangeSets(workspaceId, input);
    const expected = [...preview.incompatibleChangeSetIds].sort();
    const confirmed = [...input.confirmStaleIds].sort();
    if (expected.join(',') !== confirmed.join(',')) {
      throw new KitsuneError(
        'confirmStaleIds does not match incompatible change sets',
        'validation',
        { incompatibleChangeSetIds: preview.incompatibleChangeSetIds },
      );
    }

    const schemaName = schemaNameForWorkspace(workspaceId);
    const { ddlUp, ddlDown, payload, fieldRow } =
      await this.buildSchemaChangeDdl(workspaceId, schemaName, input);

    const schemaVersion = await withOwner(this.ownerPool, async (client) => {
      await client.query('BEGIN');
      try {
        await client.query(`SET LOCAL lock_timeout = '5000ms'`);
        const meta = await getCollectionMeta(
          client,
          workspaceId,
          input.collection,
        );
        await client.query(
          `LOCK TABLE ${quoteIdent(schemaName)}.${quoteIdent(meta.tableName)} IN ACCESS EXCLUSIVE MODE`,
        );

        for (const id of expected) {
          await client.query(
            `UPDATE kitsune.change_sets
                SET status = 'stale'
              WHERE id = $1 AND workspace_id = $2`,
            [id, workspaceId],
          );
        }

        for (const stmt of ddlUp) {
          await client.query(stmt);
        }

        if (input.op === 'addField' && input.field) {
          await client.query(
            `INSERT INTO kitsune.fields
              (id, collection_id, name, type, nullable, relation_target, relation_kind, enum_values, indexed)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
            [
              uuidv4(),
              meta.id,
              input.field.name,
              input.field.type,
              input.field.nullable ?? true,
              fieldRow?.relationTargetId ?? null,
              input.field.type === 'relation' ? 'many_to_one' : null,
              input.field.enumValues ?? null,
              input.field.indexed ?? false,
            ],
          );
        } else if (input.op === 'dropField' && input.fieldName) {
          await client.query(
            `DELETE FROM kitsune.fields WHERE collection_id = $1 AND name = $2`,
            [meta.id, input.fieldName],
          );
        } else if (input.op === 'setIndexed' && input.fieldName) {
          await client.query(
            `UPDATE kitsune.fields SET indexed = $1 WHERE collection_id = $2 AND name = $3`,
            [input.indexed === true, meta.id, input.fieldName],
          );
        }

        const versioned = await queryOne<{ schema_version: number }>(
          client,
          `UPDATE kitsune.collections
              SET schema_version = schema_version + 1
            WHERE id = $1
            RETURNING schema_version`,
          [meta.id],
        );
        const nextVersion = versioned?.schema_version ?? 1;
        await client.query(
          `INSERT INTO kitsune.schema_revisions
            (id, collection_id, version, op, payload, ddl_up, ddl_down)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [
            uuidv4(),
            meta.id,
            nextVersion,
            input.op,
            JSON.stringify(payload),
            ddlUp.join('\n'),
            ddlDown.join('\n'),
          ],
        );
        await client.query('COMMIT');
        return nextVersion;
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
    });

    await writeAudit(this.appPool, {
      workspaceId,
      principalId: actorId,
      action: 'schema.change',
      outcome: 'allowed',
      detail: {
        collection: input.collection,
        op: input.op,
        schemaVersion,
      },
    });

    return {
      schemaVersion,
      staleChangeSetIds: expected,
    };
  }

  async revertSchemaChange(
    workspaceId: string,
    actorId: string,
    collection: string,
    toVersion: number,
  ): Promise<{ schemaVersion: number }> {
    await assertWriteEntitlement(this.ownerPool, workspaceId);
    await this.requireCollectionAdmin(workspaceId, actorId, collection);
    if (!Number.isSafeInteger(toVersion) || toVersion < 1) {
      throw new KitsuneError('Invalid target schema version', 'validation');
    }

    const schemaName = schemaNameForWorkspace(workspaceId);
    const schemaVersion = await withOwner(this.ownerPool, async (client) => {
      await client.query('BEGIN');
      try {
        const meta = await getCollectionMeta(client, workspaceId, collection);
        const current = await queryOne<{ schema_version: number }>(
          client,
          `SELECT schema_version FROM kitsune.collections WHERE id = $1`,
          [meta.id],
        );
        const currentVersion = current?.schema_version ?? 1;
        if (toVersion >= currentVersion) {
          throw new KitsuneError(
            'Target version must be lower than current',
            'validation',
          );
        }

        const revisions = await queryRows<{
          version: number;
          op: string;
          payload: SchemaChangeInput & { field?: { name: string } };
          ddl_down: string;
        }>(
          client,
          `SELECT version, op, payload, ddl_down
             FROM kitsune.schema_revisions
            WHERE collection_id = $1 AND version > $2 AND reverted_at IS NULL
            ORDER BY version DESC`,
          [meta.id, toVersion],
        );

        await client.query(`SET LOCAL lock_timeout = '5000ms'`);
        await client.query(
          `LOCK TABLE ${quoteIdent(schemaName)}.${quoteIdent(meta.tableName)} IN ACCESS EXCLUSIVE MODE`,
        );

        for (const rev of revisions) {
          const payload = rev.payload;
          const fieldName =
            payload.fieldName ?? payload.field?.name ?? undefined;
          if (rev.op === 'addField' && fieldName) {
            const stale = await this.findOpsForField(
              client,
              workspaceId,
              meta.id,
              fieldName,
            );
            for (const id of stale) {
              await client.query(
                `UPDATE kitsune.change_sets SET status = 'stale' WHERE id = $1`,
                [id],
              );
            }
          }
          for (const stmt of rev.ddl_down.split('\n').filter(Boolean)) {
            await client.query(stmt);
          }
          if (rev.op === 'addField' && fieldName) {
            await client.query(
              `DELETE FROM kitsune.fields WHERE collection_id = $1 AND name = $2`,
              [meta.id, fieldName],
            );
          } else if (rev.op === 'dropField' && fieldName && payload.field) {
            const field = payload.field;
            await client.query(
              `INSERT INTO kitsune.fields
                (id, collection_id, name, type, nullable, relation_target, relation_kind, enum_values, indexed)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
              [
                uuidv4(),
                meta.id,
                field.name,
                field.type,
                field.nullable ?? true,
                null,
                field.type === 'relation' ? 'many_to_one' : null,
                field.enumValues ?? null,
                field.indexed ?? false,
              ],
            );
          } else if (rev.op === 'setIndexed' && fieldName) {
            await client.query(
              `UPDATE kitsune.fields SET indexed = $1 WHERE collection_id = $2 AND name = $3`,
              [payload.indexed === false, meta.id, fieldName],
            );
          }
          await client.query(
            `UPDATE kitsune.schema_revisions SET reverted_at = now() WHERE collection_id = $1 AND version = $2`,
            [meta.id, rev.version],
          );
        }

        await client.query(
          `UPDATE kitsune.collections SET schema_version = $1 WHERE id = $2`,
          [toVersion, meta.id],
        );
        await client.query('COMMIT');
        return toVersion;
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
    });

    await writeAudit(this.appPool, {
      workspaceId,
      principalId: actorId,
      action: 'schema.revert',
      outcome: 'allowed',
      detail: { collection, schemaVersion },
    });
    return { schemaVersion };
  }

  async readRecordAt(
    workspaceId: string,
    principalId: string,
    collection: string,
    recordId: string,
    sel: { revision?: number; at?: string },
  ): Promise<Record<string, JsonValue> | null> {
    if (sel.revision === undefined && !sel.at) {
      throw new KitsuneError('revision or at is required', 'validation');
    }
    const schemaName = schemaNameForWorkspace(workspaceId);
    const client = await this.appPool.connect();
    try {
      await client.query('BEGIN');
      await setSessionContext(client, {
        schemaName,
        principalId,
        includeDeleted: true,
      });
      const meta = await getCollectionMeta(client, workspaceId, collection);
      const grant = await loadResolvedGrant(client, principalId, meta.id);
      if (!grant || grant.capability === 'none') {
        throw new KitsuneError('Not found', 'not_found');
      }
      await assertRowAccessible(
        client,
        workspaceId,
        principalId,
        schemaName,
        meta,
        grant,
        recordId,
        { includeDeleted: true },
      );
      const snapshot =
        sel.revision !== undefined
          ? await getRevisionSnapshot(
              client,
              schemaName,
              meta.tableName,
              recordId,
              sel.revision,
            )
          : ((
              await getRevisionAtTime(
                client,
                schemaName,
                meta.tableName,
                recordId,
                sel.at as string,
              )
            )?.snapshot ?? null);
      await client.query('COMMIT');
      if (!snapshot) {
        return null;
      }
      const allowed =
        grant.fieldMask === null
          ? meta.fields
          : grant.fieldMask.filter((f) => meta.fields.includes(f));
      const row: Record<string, JsonValue> = {
        id: recordId,
      };
      for (const field of allowed) {
        row[field] = (snapshot[field] as JsonValue) ?? null;
      }
      return row;
    } catch (error) {
      await client.query('ROLLBACK');
      if (error instanceof KitsuneError && error.code === 'not_found') {
        return null;
      }
      throw error;
    } finally {
      client.release();
    }
  }

  async listRecordRevisions(
    workspaceId: string,
    principalId: string,
    collection: string,
    recordId: string,
    opts: { limit: number; beforeRevision?: number },
  ): Promise<{ revisions: RevisionSummary[]; hasMore: boolean }> {
    const limit = Math.min(Math.max(opts.limit, 1), 100);
    const schemaName = schemaNameForWorkspace(workspaceId);
    const client = await this.appPool.connect();
    try {
      await client.query('BEGIN');
      await setSessionContext(client, {
        schemaName,
        principalId,
        includeDeleted: true,
      });
      const meta = await getCollectionMeta(client, workspaceId, collection);
      const grant = await loadResolvedGrant(client, principalId, meta.id);
      if (!grant || grant.capability === 'none') {
        throw new KitsuneError('Not found', 'not_found');
      }
      await assertRowAccessible(
        client,
        workspaceId,
        principalId,
        schemaName,
        meta,
        grant,
        recordId,
        { includeDeleted: true },
      );
      const revTable = `${quoteIdent(schemaName)}.${quoteIdent(`${meta.tableName}__rev`)}`;
      const params: unknown[] = [recordId];
      let where = 'record_id = $1';
      if (opts.beforeRevision !== undefined) {
        params.push(opts.beforeRevision);
        where += ` AND revision < $2`;
      }
      params.push(limit + 1);
      const rows = await queryRows<{
        revision: string;
        changed_fields: string[];
        principal_id: string;
        change_set_id: string | null;
        valid_from: Date;
      }>(
        client,
        `SELECT revision, changed_fields, principal_id, change_set_id, valid_from
           FROM ${revTable}
          WHERE ${where}
          ORDER BY revision DESC
          LIMIT $${params.length}`,
        params,
      );
      await client.query('COMMIT');
      const hasMore = rows.length > limit;
      const page = hasMore ? rows.slice(0, limit) : rows;
      return {
        hasMore,
        revisions: page.map((r) => ({
          collection,
          recordId,
          revision: Number(r.revision),
          changedFields: r.changed_fields,
          principalId: r.principal_id,
          changeSetId: r.change_set_id,
          validFrom: r.valid_from.toISOString(),
        })),
      };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Set per-collection revision retention. `null` keeps history forever.
   * Admin-only (same gate as audit).
   */
  async setRevisionRetentionDays(
    workspaceId: string,
    principalId: string,
    collection: string,
    days: number | null,
  ): Promise<void> {
    if (days !== null && (!Number.isInteger(days) || days < 1)) {
      throw new KitsuneError(
        'revision_retention_days must be a positive integer or null',
        'validation',
      );
    }
    await this.requireCollectionAdmin(workspaceId, principalId, collection);
    const updated = await this.ownerPool.query(
      `UPDATE kitsune.collections
          SET revision_retention_days = $1
        WHERE workspace_id = $2 AND name = $3`,
      [days, workspaceId, collection],
    );
    if ((updated.rowCount ?? 0) === 0) {
      throw new KitsuneError('Not found', 'not_found');
    }
    await writeAudit(this.ownerPool, {
      workspaceId,
      principalId,
      action: 'schema.revision_retention',
      fieldNames: [collection],
      outcome: 'allowed',
      reason: days === null ? 'retention=forever' : `retention_days=${days}`,
    });
  }

  /**
   * Delete expired `__rev` rows per collection retention. Admin-only.
   */
  async sweepRevisions(
    workspaceId: string,
    principalId: string,
  ): Promise<SweepRevisionsResult> {
    const admin = await this.hasAdminOnAnyCollection(workspaceId, principalId);
    if (!admin) {
      throw new KitsuneError('Not found', 'not_found');
    }
    const schemaName = schemaNameForWorkspace(workspaceId);
    const result = await withOwner(this.ownerPool, async (client) =>
      sweepExpiredRevisions(client, workspaceId, schemaName),
    );
    await writeAudit(this.ownerPool, {
      workspaceId,
      principalId,
      action: 'revisions.sweep',
      fieldNames: result.collections.map((c) => c.collection),
      outcome: 'allowed',
      reason: `deleted=${result.deleted}`,
    });
    return result;
  }

  async listRevisionsByPrincipal(
    workspaceId: string,
    callerId: string,
    opts: { authorId: string; from?: string; to?: string; limit: number },
  ): Promise<RevisionSummary[]> {
    const limit = Math.min(Math.max(opts.limit, 1), 200);
    if (opts.authorId !== callerId) {
      const admin = await this.hasAdminOnAnyCollection(workspaceId, callerId);
      if (!admin) {
        throw new KitsuneError('Not found', 'not_found');
      }
    }
    const schemaName = schemaNameForWorkspace(workspaceId);
    const collections = await this.ownerPool.query<{
      name: string;
      table_name: string;
    }>(
      `SELECT name, table_name FROM kitsune.collections WHERE workspace_id = $1`,
      [workspaceId],
    );
    const results: RevisionSummary[] = [];
    const client = await this.appPool.connect();
    try {
      await client.query('BEGIN');
      await setSessionContext(client, {
        schemaName,
        principalId: callerId,
        includeDeleted: true,
      });
      for (const collection of collections.rows) {
        const revTable = `${quoteIdent(schemaName)}.${quoteIdent(`${collection.table_name}__rev`)}`;
        const params: unknown[] = [opts.authorId];
        const where = ['principal_id = $1'];
        if (opts.from) {
          params.push(opts.from);
          where.push(`valid_from >= $${params.length}::timestamptz`);
        }
        if (opts.to) {
          params.push(opts.to);
          where.push(`valid_from <= $${params.length}::timestamptz`);
        }
        params.push(limit);
        const rows = await queryRows<{
          record_id: string;
          revision: string;
          changed_fields: string[];
          change_set_id: string | null;
          valid_from: Date;
        }>(
          client,
          `SELECT record_id, revision, changed_fields, change_set_id, valid_from
             FROM ${revTable}
            WHERE ${where.join(' AND ')}
            ORDER BY valid_from DESC
            LIMIT $${params.length}`,
          params,
        );
        for (const row of rows) {
          results.push({
            collection: collection.name,
            recordId: row.record_id,
            revision: Number(row.revision),
            changedFields: row.changed_fields,
            principalId: opts.authorId,
            changeSetId: row.change_set_id,
            validFrom: row.valid_from.toISOString(),
          });
        }
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    results.sort((a, b) => b.validFrom.localeCompare(a.validFrom));
    return results.slice(0, limit);
  }

  async queryAudit(
    workspaceId: string,
    principalId: string,
    opts: AuditQuery,
  ): Promise<AuditRow[]> {
    const admin = await this.hasAdminOnAnyCollection(workspaceId, principalId);
    if (!admin) {
      throw new KitsuneError('Not found', 'not_found');
    }
    const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
    const params: unknown[] = [workspaceId];
    const where = ['workspace_id = $1'];
    if (opts.actorId) {
      params.push(opts.actorId);
      where.push(`principal_id = $${params.length}`);
    }
    if (opts.collectionId) {
      params.push(opts.collectionId);
      where.push(`collection_id = $${params.length}`);
    }
    if (opts.from) {
      params.push(opts.from);
      where.push(`at >= $${params.length}::timestamptz`);
    }
    if (opts.to) {
      params.push(opts.to);
      where.push(`at <= $${params.length}::timestamptz`);
    }
    if (opts.action) {
      params.push(opts.action);
      where.push(`action = $${params.length}`);
    }
    if (opts.outcome) {
      params.push(opts.outcome);
      where.push(`outcome = $${params.length}`);
    }
    params.push(limit);
    const rows = await this.appPool.query<{
      id: string;
      principal_id: string;
      action: string;
      collection_id: string | null;
      record_ids: string[] | null;
      field_names: string[] | null;
      outcome: 'allowed' | 'denied';
      reason: string | null;
      at: Date;
    }>(
      `SELECT id, principal_id, action, collection_id, record_ids, field_names, outcome, reason, at
         FROM kitsune.audit_log
        WHERE ${where.join(' AND ')}
        ORDER BY at DESC
        LIMIT $${params.length}`,
      params,
    );
    return rows.rows.map((r) => ({
      id: r.id,
      principalId: r.principal_id,
      action: r.action,
      collectionId: r.collection_id,
      recordIds: r.record_ids,
      fieldNames: r.field_names,
      outcome: r.outcome,
      reason: r.reason,
      at: r.at.toISOString(),
    }));
  }

  async listGrants(
    workspaceId: string,
    callerId: string,
  ): Promise<
    Array<{
      id: string;
      principalId: string;
      collection: string;
      capability: Capability;
      fieldMask: string[] | null;
      rowPredicate: Predicate | null;
      revokedAt: string | null;
    }>
  > {
    const admin = await this.hasAdminOnAnyCollection(workspaceId, callerId);
    const params: unknown[] = [workspaceId];
    let principalFilter = '';
    if (!admin) {
      params.push(callerId);
      principalFilter = `AND g.principal_id = $${params.length}`;
    }
    const rows = await this.ownerPool.query<{
      id: string;
      principal_id: string;
      collection: string;
      capability: Capability;
      field_mask: string[] | null;
      row_predicate: Predicate | null;
      revoked_at: Date | null;
    }>(
      `SELECT g.id, g.principal_id, c.name AS collection, g.capability,
              g.field_mask, g.row_predicate, g.revoked_at
         FROM kitsune.grants g
         JOIN kitsune.collections c ON c.id = g.collection_id
        WHERE g.workspace_id = $1 ${principalFilter}
        ORDER BY c.name, g.created_at`,
      params,
    );
    return rows.rows.map((r) => ({
      id: r.id,
      principalId: r.principal_id,
      collection: r.collection,
      capability: r.capability,
      fieldMask: r.field_mask,
      rowPredicate: r.row_predicate,
      revokedAt: r.revoked_at ? r.revoked_at.toISOString() : null,
    }));
  }

  /**
   * List active and revoked grants for one principal. Not filtered by caller
   * privileges — for trusted provisioning/reconciliation only.
   */
  async listGrantsForPrincipal(
    workspaceId: string,
    principalId: string,
  ): Promise<
    Array<{
      id: string;
      principalId: string;
      collection: string;
      capability: Capability;
      fieldMask: string[] | null;
      rowPredicate: Predicate | null;
      revokedAt: string | null;
    }>
  > {
    const rows = await this.ownerPool.query<{
      id: string;
      principal_id: string;
      collection: string;
      capability: Capability;
      field_mask: string[] | null;
      row_predicate: Predicate | null;
      revoked_at: Date | null;
    }>(
      `SELECT g.id, g.principal_id, c.name AS collection, g.capability,
              g.field_mask, g.row_predicate, g.revoked_at
         FROM kitsune.grants g
         JOIN kitsune.collections c ON c.id = g.collection_id
        WHERE g.workspace_id = $1 AND g.principal_id = $2
        ORDER BY c.name, g.created_at`,
      [workspaceId, principalId],
    );
    return rows.rows.map((r) => ({
      id: r.id,
      principalId: r.principal_id,
      collection: r.collection,
      capability: r.capability,
      fieldMask: r.field_mask,
      rowPredicate: r.row_predicate,
      revokedAt: r.revoked_at ? r.revoked_at.toISOString() : null,
    }));
  }

  private async hasAdminOnAnyCollection(
    workspaceId: string,
    principalId: string,
  ): Promise<boolean> {
    const row = await this.ownerPool.query(
      `SELECT 1 FROM kitsune.grants
        WHERE workspace_id = $1 AND principal_id = $2
          AND revoked_at IS NULL AND capability = 'admin'
        LIMIT 1`,
      [workspaceId, principalId],
    );
    return row.rows.length > 0;
  }

  /**
   * Workspace owner/admin, from kitsune.workspace_memberships.role. Collection
   * admin grants do not count: anyone could otherwise mint one by defining a
   * collection.
   */
  private async requireWorkspaceAdminRole(
    workspaceId: string,
    principalId: string,
  ): Promise<void> {
    const row = await this.ownerPool.query<{ role: WorkspaceRole }>(
      `SELECT m.role
         FROM kitsune.workspace_memberships m
         JOIN kitsune.principals p ON p.id = m.principal_id
        WHERE m.workspace_id = $1 AND m.principal_id = $2
          AND p.workspace_id = $1 AND p.disabled_at IS NULL`,
      [workspaceId, principalId],
    );
    const role = row.rows[0]?.role;
    if (role !== 'owner' && role !== 'admin') {
      throw new KitsuneError(
        'Defining a collection requires a workspace owner or admin',
        'forbidden',
      );
    }
  }

  /**
   * B-1: the reviewer of a change set may not be its author and must hold
   * write or admin on every collection its operations touch. Runs on the
   * caller's transaction client after the change set row was loaded with a
   * workspace_id predicate.
   */
  private async assertChangeSetReviewer(
    client: PoolClient,
    workspaceId: string,
    reviewerId: string,
    changeSetId: string,
    authorId: string,
    options?: ChangeSetReviewOptions,
  ): Promise<void> {
    if (options?.automationAutoApply === true) {
      return;
    }
    if (reviewerId === authorId && options?.allowSelfApproval !== true) {
      throw new KitsuneError(
        'A change set cannot be reviewed or applied by its author',
        'forbidden',
      );
    }
    const collections = await queryRows<{ collection_id: string }>(
      client,
      `SELECT DISTINCT o.collection_id
         FROM kitsune.change_ops o
         JOIN kitsune.change_sets cs ON cs.id = o.change_set_id
        WHERE o.change_set_id = $1 AND cs.workspace_id = $2`,
      [changeSetId, workspaceId],
    );
    for (const { collection_id } of collections) {
      const grant = await loadResolvedGrant(client, reviewerId, collection_id);
      if (
        !grant ||
        CAPABILITY_ORDER.indexOf(grant.capability) <
          CAPABILITY_ORDER.indexOf('write')
      ) {
        throw new KitsuneError(
          'Reviewing a change set requires write on every collection it touches',
          'forbidden',
        );
      }
    }
  }

  /**
   * Configure or clear a rollup on an existing number field. Admin-only.
   * Rollup fields are platform-maintained and reject direct/proposed writes.
   */
  async setFieldRollup(
    workspaceId: string,
    principalId: string,
    collection: string,
    field: string,
    rollup: RollupDefinition | null,
  ): Promise<void> {
    await this.requireCollectionAdmin(workspaceId, principalId, collection);
    if (rollup) {
      assertRollupDefinition(rollup);
    }

    const schemaName = schemaNameForWorkspace(workspaceId);
    await withOwner(this.ownerPool, async (client) => {
      const parent = await getCollectionMeta(client, workspaceId, collection);
      const fieldMeta = parent.fieldMeta.find((f) => f.name === field);
      if (!fieldMeta) {
        throw new KitsuneError('Not found', 'not_found');
      }
      if (fieldMeta.type !== 'number') {
        throw new KitsuneError(
          'Rollup fields must have type number',
          'validation',
        );
      }

      if (rollup) {
        const source = await getCollectionMeta(
          client,
          workspaceId,
          rollup.sourceCollection,
        );
        if (!source.fields.includes(rollup.foreignKeyField)) {
          throw new KitsuneError(
            `Source field ${rollup.foreignKeyField} not found`,
            'validation',
          );
        }
        if (
          rollup.aggregate !== 'count' &&
          rollup.valueField &&
          !source.fields.includes(rollup.valueField)
        ) {
          throw new KitsuneError(
            `Source value field ${rollup.valueField} not found`,
            'validation',
          );
        }
      }

      const updated = await client.query(
        `UPDATE kitsune.fields
            SET rollup = $1::jsonb
          WHERE collection_id = $2 AND name = $3`,
        [rollup ? JSON.stringify(rollup) : null, parent.id, field],
      );
      if ((updated.rowCount ?? 0) === 0) {
        throw new KitsuneError('Not found', 'not_found');
      }

      await writeAuditInTxn(client, {
        workspaceId,
        principalId,
        action: 'schema.field_rollup',
        collectionId: parent.id,
        fieldNames: [field],
        outcome: 'allowed',
        reason: rollup
          ? `rollup=${rollup.aggregate}:${rollup.sourceCollection}`
          : 'rollup=cleared',
      });

      if (rollup) {
        const parents = await client.query<{ id: string }>(
          `SELECT id FROM ${quoteIdent(schemaName)}.${quoteIdent(parent.tableName)}
            WHERE _deleted_at IS NULL`,
        );
        const parentIds = new Map<string, Set<string>>([
          [collection, new Set(parents.rows.map((r) => r.id))],
        ]);
        const bindings = await loadRollupBindingsForSource(
          client,
          workspaceId,
          rollup.sourceCollection,
        );
        const mine = bindings.filter(
          (b) => b.parentCollection === collection && b.parentField === field,
        );
        if (mine.length > 0 && parents.rows.length > 0) {
          await recomputeRollupParents(
            client,
            schemaName,
            principalId,
            null,
            mine,
            parentIds,
          );
        }
      }
    });
  }

  private async refreshRollupsAfterSourceChange(
    client: import('pg').PoolClient,
    workspaceId: string,
    schemaName: string,
    principalId: string,
    changeSetId: string | null,
    sourceCollection: string,
    recordIds: string[],
  ): Promise<void> {
    const bindings = await loadRollupBindingsForSource(
      client,
      workspaceId,
      sourceCollection,
    );
    if (bindings.length === 0 || recordIds.length === 0) {
      return;
    }

    const source = await getCollectionMeta(
      client,
      workspaceId,
      sourceCollection,
    );
    const fkFields = [...new Set(bindings.map((b) => b.foreignKeyField))];
    const parentIds = new Map<string, Set<string>>();
    for (const recordId of recordIds) {
      const fks = await readSourceForeignKeys(
        client,
        schemaName,
        source.tableName,
        recordId,
        fkFields,
      );
      for (const binding of bindings) {
        markParent(
          parentIds,
          binding.parentCollection,
          fks[binding.foreignKeyField],
        );
      }
    }
    await recomputeRollupParents(
      client,
      schemaName,
      principalId,
      changeSetId,
      bindings,
      parentIds,
    );
  }

  async upsertAutomationPolicy(
    workspaceId: string,
    principalId: string,
    input: {
      name: string;
      kind: 'auto_apply' | 'min_approvals';
      config: AutoApplyPolicyConfig | MinApprovalsPolicyConfig;
      enabled?: boolean;
    },
  ): Promise<string> {
    const admin = await this.hasAdminOnAnyCollection(workspaceId, principalId);
    if (!admin) {
      throw new KitsuneError('Not found', 'not_found');
    }
    if (input.kind === 'auto_apply') {
      assertAutoApplyConfig(input.config as AutoApplyPolicyConfig);
    } else {
      assertMinApprovalsConfig(input.config as MinApprovalsPolicyConfig);
    }
    const id = uuidv4();
    await this.ownerPool.query(
      `INSERT INTO kitsune.automation_policies
         (id, workspace_id, name, enabled, kind, config)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb)
       ON CONFLICT (workspace_id, name) DO UPDATE
         SET enabled = EXCLUDED.enabled,
             kind = EXCLUDED.kind,
             config = EXCLUDED.config
       RETURNING id`,
      [
        id,
        workspaceId,
        input.name,
        input.enabled !== false,
        input.kind,
        JSON.stringify(input.config),
      ],
    );
    const row = await this.ownerPool.query<{ id: string }>(
      `SELECT id FROM kitsune.automation_policies
        WHERE workspace_id = $1 AND name = $2`,
      [workspaceId, input.name],
    );
    await writeAudit(this.ownerPool, {
      workspaceId,
      principalId,
      action: 'automation.policy_upsert',
      outcome: 'allowed',
      detail: { name: input.name, kind: input.kind },
    });
    const policyId = row.rows[0]?.id;
    if (!policyId) {
      throw new KitsuneError('Not found', 'not_found');
    }
    return policyId;
  }

  async listAutomationPolicies(
    workspaceId: string,
    principalId: string,
  ): Promise<
    Array<{
      id: string;
      name: string;
      enabled: boolean;
      kind: 'auto_apply' | 'min_approvals';
      config: AutoApplyPolicyConfig | MinApprovalsPolicyConfig;
    }>
  > {
    const admin = await this.hasAdminOnAnyCollection(workspaceId, principalId);
    if (!admin) {
      throw new KitsuneError('Not found', 'not_found');
    }
    const result = await this.ownerPool.query<{
      id: string;
      name: string;
      enabled: boolean;
      kind: 'auto_apply' | 'min_approvals';
      config: AutoApplyPolicyConfig | MinApprovalsPolicyConfig;
    }>(
      `SELECT id, name, enabled, kind, config
         FROM kitsune.automation_policies
        WHERE workspace_id = $1
        ORDER BY name`,
      [workspaceId],
    );
    return result.rows;
  }

  async deleteAutomationPolicy(
    workspaceId: string,
    principalId: string,
    name: string,
  ): Promise<void> {
    const admin = await this.hasAdminOnAnyCollection(workspaceId, principalId);
    if (!admin) {
      throw new KitsuneError('Not found', 'not_found');
    }
    const deleted = await this.ownerPool.query(
      `DELETE FROM kitsune.automation_policies
        WHERE workspace_id = $1 AND name = $2`,
      [workspaceId, name],
    );
    if ((deleted.rowCount ?? 0) === 0) {
      throw new KitsuneError('Not found', 'not_found');
    }
    await writeAudit(this.ownerPool, {
      workspaceId,
      principalId,
      action: 'automation.policy_delete',
      outcome: 'allowed',
      detail: { name },
    });
  }

  private async maybeAutoApplyChangeSet(
    workspaceId: string,
    authorId: string,
    changeSetId: string,
    operationIds: string[],
    confidence: number | null,
  ): Promise<void> {
    const client = await this.ownerPool.connect();
    try {
      const policies = await listEnabledPolicies(client, workspaceId);
      const autoPolicies = policies.filter((p) => p.kind === 'auto_apply');
      if (autoPolicies.length === 0) return;

      const ops = await client.query<{
        collection_name: string;
        field_name: string | null;
        op: string;
      }>(
        `SELECT c.name AS collection_name, o.field_name, o.op
           FROM kitsune.change_ops o
           JOIN kitsune.collections c ON c.id = o.collection_id
          WHERE o.change_set_id = $1
          ORDER BY o.seq`,
        [changeSetId],
      );
      const summary = ops.rows.map((o) => ({
        collectionName: o.collection_name,
        fieldName: o.field_name,
        op: o.op,
      }));
      const matched = autoPolicies.some((p) =>
        matchesAutoApply(
          p.config as AutoApplyPolicyConfig,
          summary,
          confidence,
        ),
      );
      if (!matched) return;
    } finally {
      client.release();
    }

    try {
      await this.reviewChangeSet(
        workspaceId,
        authorId,
        changeSetId,
        operationIds.map((opId) => ({
          opId,
          status: 'approved' as const,
        })),
        { automationAutoApply: true },
      );
      await this.applyChangeSet(workspaceId, authorId, changeSetId, {
        automationAutoApply: true,
      });
    } catch (error) {
      console.error('Auto-apply failed for change set', changeSetId, error);
    }
  }

  private async assertMinApprovalsSatisfied(
    client: import('pg').PoolClient,
    workspaceId: string,
    changeSetId: string,
    ops: Array<{
      collectionName: string;
      fieldName: string | null;
      op: string;
    }>,
  ): Promise<void> {
    const policies = await listEnabledPolicies(client, workspaceId);
    const minPolicies = policies.filter((p) => p.kind === 'min_approvals');
    if (minPolicies.length === 0) return;

    const applicable = minPolicies.filter((p) =>
      matchesMinApprovalsScope(p.config as MinApprovalsPolicyConfig, ops),
    );
    if (applicable.length === 0) return;

    const required = Math.max(
      ...applicable.map(
        (p) => (p.config as MinApprovalsPolicyConfig).minApprovals,
      ),
    );
    const row = await client.query<{
      approval_principal_ids: string[] | null;
    }>(
      `SELECT approval_principal_ids FROM kitsune.change_sets
        WHERE id = $1 AND workspace_id = $2`,
      [changeSetId, workspaceId],
    );
    const approvals = row.rows[0]?.approval_principal_ids ?? [];
    if (approvals.length < required) {
      throw new KitsuneError(
        `Change set requires ${required} approvals; has ${approvals.length}`,
        'validation',
      );
    }
  }

  async createWebhookEndpoint(
    workspaceId: string,
    principalId: string,
    input: { url: string; events?: string[] },
  ): Promise<{ id: string; secret: string }> {
    const admin = await this.hasAdminOnAnyCollection(workspaceId, principalId);
    if (!admin) {
      throw new KitsuneError('Not found', 'not_found');
    }
    const id = uuidv4();
    const secret = generateWebhookSecret();
    const events = input.events ?? ['change_set.applied'];
    await withOwner(this.ownerPool, async (client) => {
      await insertWebhookEndpoint(client, {
        id,
        workspaceId,
        url: input.url,
        secret,
        events,
      });
    });
    await writeAudit(this.ownerPool, {
      workspaceId,
      principalId,
      action: 'webhooks.endpoint_create',
      outcome: 'allowed',
      detail: { endpointId: id, url: input.url },
    });
    return { id, secret };
  }

  async listWebhookEndpoints(
    workspaceId: string,
    principalId: string,
  ): Promise<
    Array<{
      id: string;
      url: string;
      events: string[];
      enabled: boolean;
      createdAt: string;
    }>
  > {
    const admin = await this.hasAdminOnAnyCollection(workspaceId, principalId);
    if (!admin) {
      throw new KitsuneError('Not found', 'not_found');
    }
    return withOwner(this.ownerPool, async (client) => {
      const rows = await listWebhookEndpoints(client, workspaceId);
      return rows.map((row) => ({
        id: row.id,
        url: row.url,
        events: row.events,
        enabled: row.enabled,
        createdAt: row.createdAt,
      }));
    });
  }

  async deleteWebhookEndpoint(
    workspaceId: string,
    principalId: string,
    endpointId: string,
  ): Promise<void> {
    const admin = await this.hasAdminOnAnyCollection(workspaceId, principalId);
    if (!admin) {
      throw new KitsuneError('Not found', 'not_found');
    }
    const deleted = await withOwner(this.ownerPool, async (client) =>
      deleteWebhookEndpoint(client, workspaceId, endpointId),
    );
    if (!deleted) {
      throw new KitsuneError('Not found', 'not_found');
    }
    await writeAudit(this.ownerPool, {
      workspaceId,
      principalId,
      action: 'webhooks.endpoint_delete',
      outcome: 'allowed',
      detail: { endpointId },
    });
  }

  async listWebhookDeliveries(
    workspaceId: string,
    principalId: string,
    endpointId: string,
    limit = 50,
  ): Promise<
    Array<{
      id: string;
      endpointId: string;
      eventType: string;
      status: 'pending' | 'delivered' | 'failed';
      attemptCount: number;
      lastError: string | null;
      createdAt?: string;
    }>
  > {
    const admin = await this.hasAdminOnAnyCollection(workspaceId, principalId);
    if (!admin) {
      throw new KitsuneError('Not found', 'not_found');
    }
    return withOwner(this.ownerPool, async (client) =>
      listWebhookDeliveries(client, workspaceId, endpointId, limit),
    );
  }

  /**
   * Enqueue a fully reviewed change set for ordered apply (R14).
   * Disjoint field sets apply automatically as the queue drains; overlapping
   * fields leave the set blocked and the queue continues.
   */
  async enqueueMerge(
    workspaceId: string,
    principalId: string,
    changeSetId: string,
  ): Promise<{ queueId: string }> {
    await assertWriteEntitlement(this.ownerPool, workspaceId);

    const metaClient = await this.appPool.connect();
    let ops: Array<{
      status: string;
      collection_name: string;
      field_name: string | null;
      op: string;
    }>;
    try {
      const changeSet = await queryOne<{
        status: string;
        expires_at: Date;
      }>(
        metaClient,
        `SELECT status, expires_at FROM kitsune.change_sets
          WHERE id = $1 AND workspace_id = $2`,
        [changeSetId, workspaceId],
      );
      if (!changeSet) {
        throw new KitsuneError('Not found', 'not_found');
      }
      if (
        changeSet.status === 'expired' ||
        new Date(changeSet.expires_at) < new Date()
      ) {
        throw new KitsuneError('Change set expired', 'expired');
      }
      if (changeSet.status === 'applied' || changeSet.status === 'rejected') {
        throw new KitsuneError(
          `Change set status is ${changeSet.status}`,
          'validation',
        );
      }
      if (changeSet.status !== 'open' && changeSet.status !== 'blocked') {
        throw new KitsuneError(
          `Change set status is ${changeSet.status}`,
          'validation',
        );
      }

      ops = await queryRows<{
        status: string;
        collection_name: string;
        field_name: string | null;
        op: string;
      }>(
        metaClient,
        `SELECT o.status, c.name AS collection_name, o.field_name, o.op
           FROM kitsune.change_ops o
           JOIN kitsune.collections c ON c.id = o.collection_id
          WHERE o.change_set_id = $1`,
        [changeSetId],
      );
      if (ops.length === 0) {
        throw new KitsuneError('Change set has no operations', 'validation');
      }
      if (ops.some((o) => o.status === 'proposed')) {
        throw new KitsuneError(
          'All operations must be approved or rejected before enqueue',
          'validation',
        );
      }
      if (!ops.some((o) => o.status === 'approved')) {
        throw new KitsuneError(
          'Change set has no approved operations',
          'validation',
        );
      }

      await this.assertMinApprovalsSatisfied(
        metaClient,
        workspaceId,
        changeSetId,
        ops.map((o) => ({
          collectionName: o.collection_name,
          fieldName: o.field_name,
          op: o.op,
        })),
      );
    } finally {
      metaClient.release();
    }

    const queueId = uuidv4();
    await withOwner(this.ownerPool, async (client) => {
      await insertMergeQueueEntry(client, {
        id: queueId,
        workspaceId,
        changeSetId,
        enqueuedBy: principalId,
      });
    });
    await writeAudit(this.ownerPool, {
      workspaceId,
      principalId,
      action: 'merge.enqueue',
      outcome: 'allowed',
      detail: { queueId, changeSetId },
    });
    return { queueId };
  }

  async listMergeQueue(
    workspaceId: string,
    principalId: string,
    options?: { statuses?: MergeQueueStatus[] },
  ): Promise<MergeQueueEntry[]> {
    await assertWriteEntitlement(this.ownerPool, workspaceId);
    // Any entitled principal may inspect the queue (reviewers need visibility).
    void principalId;
    return withOwner(this.ownerPool, async (client) =>
      listMergeQueueEntries(client, workspaceId, options?.statuses),
    );
  }

  /**
   * Drain pending merge-queue entries in enqueue order. Blocked change sets
   * (field conflicts) are marked blocked on the queue entry and skipped so
   * later disjoint sets still apply.
   */
  async processMergeQueue(
    workspaceId: string,
    principalId: string,
    options?: { limit?: number },
  ): Promise<
    Array<{
      queueId: string;
      changeSetId: string;
      status: 'applied' | 'blocked';
      conflicts?: string[];
    }>
  > {
    await assertWriteEntitlement(this.ownerPool, workspaceId);
    const limit = Math.min(Math.max(options?.limit ?? 10, 1), 100);
    const results: Array<{
      queueId: string;
      changeSetId: string;
      status: 'applied' | 'blocked';
      conflicts?: string[];
    }> = [];

    for (let i = 0; i < limit; i++) {
      const claimed = await withOwner(this.ownerPool, async (client) =>
        claimNextMergeQueueEntry(client, workspaceId),
      );
      if (!claimed) {
        break;
      }

      try {
        const applied = await this.applyChangeSet(
          workspaceId,
          principalId,
          claimed.changeSetId,
        );
        if (applied.status === 'applied') {
          await withOwner(this.ownerPool, async (client) => {
            await completeMergeQueueEntry(client, claimed.id, 'applied');
          });
          results.push({
            queueId: claimed.id,
            changeSetId: claimed.changeSetId,
            status: 'applied',
          });
        } else {
          await withOwner(this.ownerPool, async (client) => {
            await completeMergeQueueEntry(
              client,
              claimed.id,
              'blocked',
              applied.conflicts?.join(',') ?? 'blocked',
            );
          });
          results.push({
            queueId: claimed.id,
            changeSetId: claimed.changeSetId,
            status: 'blocked',
            conflicts: applied.conflicts,
          });
        }
      } catch (error) {
        const message =
          error instanceof Error ? error.message : 'merge processing failed';
        const code = error instanceof KitsuneError ? error.code : 'internal';
        await withOwner(this.ownerPool, async (client) => {
          await completeMergeQueueEntry(
            client,
            claimed.id,
            code === 'blocked' || code === 'validation' || code === 'expired'
              ? 'blocked'
              : 'blocked',
            message,
          );
        });
        results.push({
          queueId: claimed.id,
          changeSetId: claimed.changeSetId,
          status: 'blocked',
          conflicts: [message],
        });
      }
    }

    await writeAudit(this.ownerPool, {
      workspaceId,
      principalId,
      action: 'merge.process',
      outcome: 'allowed',
      detail: {
        processed: results.length,
        applied: results.filter((r) => r.status === 'applied').length,
        blocked: results.filter((r) => r.status === 'blocked').length,
      },
    });
    return results;
  }

  private async requireCollectionAdmin(
    workspaceId: string,
    actorId: string,
    collection: string,
  ): Promise<void> {
    const meta = await this.ownerPool.query<{ id: string }>(
      `SELECT id FROM kitsune.collections WHERE workspace_id = $1 AND name = $2`,
      [workspaceId, collection],
    );
    const collectionId = meta.rows[0]?.id;
    if (!collectionId) {
      throw new KitsuneError('Not found', 'not_found');
    }
    const grant = await withOwner(this.ownerPool, async (client) =>
      loadResolvedGrant(client, actorId, collectionId),
    );
    if (
      !grant ||
      CAPABILITY_ORDER.indexOf(grant.capability) <
        CAPABILITY_ORDER.indexOf('admin')
    ) {
      throw new KitsuneError('Not found', 'not_found');
    }
  }

  private async findOpsForField(
    client: {
      query: (
        sql: string,
        params?: unknown[],
      ) => Promise<{ rows: Array<{ id: string }> }>;
    },
    workspaceId: string,
    collectionId: string,
    fieldName: string,
  ): Promise<string[]> {
    const result = await client.query(
      `SELECT DISTINCT cs.id
         FROM kitsune.change_sets cs
         JOIN kitsune.change_ops o ON o.change_set_id = cs.id
        WHERE cs.workspace_id = $1
          AND cs.status IN ('open','blocked')
          AND o.collection_id = $2
          AND o.field_name = $3`,
      [workspaceId, collectionId, fieldName],
    );
    return result.rows.map((r) => r.id);
  }

  private async findIncompatibleChangeSets(
    workspaceId: string,
    input: SchemaChangeInput,
  ): Promise<{
    incompatibleChangeSetIds: string[];
    reasons: Record<string, string>;
  }> {
    if (input.op !== 'dropField' || !input.fieldName) {
      return { incompatibleChangeSetIds: [], reasons: {} };
    }
    const meta = await this.ownerPool.query<{ id: string }>(
      `SELECT id FROM kitsune.collections WHERE workspace_id = $1 AND name = $2`,
      [workspaceId, input.collection],
    );
    const collectionId = meta.rows[0]?.id;
    if (!collectionId) {
      throw new KitsuneError('Not found', 'not_found');
    }
    const ids = await this.findOpsForField(
      this.ownerPool,
      workspaceId,
      collectionId,
      input.fieldName,
    );
    const reasons: Record<string, string> = {};
    for (const id of ids) {
      reasons[id] = `Open operation references field ${input.fieldName}`;
    }
    return { incompatibleChangeSetIds: ids, reasons };
  }

  private async buildSchemaChangeDdl(
    workspaceId: string,
    schemaName: string,
    input: SchemaChangeInput,
  ): Promise<{
    ddlUp: string[];
    ddlDown: string[];
    payload: Record<string, JsonValue>;
    fieldRow?: { relationTargetId: string | null };
  }> {
    const meta = await withOwner(this.ownerPool, async (client) =>
      getCollectionMeta(client, workspaceId, input.collection),
    );
    if (input.op === 'addField') {
      if (!input.field) {
        throw new KitsuneError('field is required for addField', 'validation');
      }
      validateFieldDefinition(input.field);
      if (meta.fields.includes(input.field.name)) {
        throw new KitsuneError(
          `Field already exists: ${input.field.name}`,
          'validation',
        );
      }
      let relationTarget: { schemaName: string; tableName: string } | undefined;
      let relationTargetId: string | null = null;
      if (input.field.type === 'relation' && input.field.relationTarget) {
        const target = await this.ownerPool.query<{
          id: string;
          table_name: string;
        }>(
          `SELECT id, table_name FROM kitsune.collections
            WHERE workspace_id = $1 AND name = $2`,
          [workspaceId, input.field.relationTarget],
        );
        if (!target.rows[0]) {
          throw new KitsuneError(
            `Relation target not found: ${input.field.relationTarget}`,
            'validation',
          );
        }
        relationTargetId = target.rows[0].id;
        relationTarget = {
          schemaName,
          tableName: target.rows[0].table_name,
        };
      }
      const ddlUp = generateAddFieldDdl(
        schemaName,
        meta.tableName,
        input.field,
        relationTarget,
      );
      const ddlDown = generateDropFieldDdl(
        schemaName,
        meta.tableName,
        input.field.name,
      );
      return {
        ddlUp,
        ddlDown,
        payload: {
          collection: input.collection,
          op: input.op,
          field: input.field as unknown as JsonValue,
        },
        fieldRow: { relationTargetId },
      };
    }
    if (input.op === 'dropField') {
      if (!input.fieldName) {
        throw new KitsuneError(
          'fieldName is required for dropField',
          'validation',
        );
      }
      const existing = await this.ownerPool.query<{
        name: string;
        type: string;
        nullable: boolean;
        enum_values: string[] | null;
        indexed: boolean;
      }>(
        `SELECT f.name, f.type, f.nullable, f.enum_values, f.indexed
           FROM kitsune.fields f
          WHERE f.collection_id = $1 AND f.name = $2`,
        [meta.id, input.fieldName],
      );
      const field = existing.rows[0];
      if (!field) {
        throw new KitsuneError(
          `Field not found: ${input.fieldName}`,
          'validation',
        );
      }
      const definition = {
        name: field.name,
        type: field.type as CollectionDefinition['fields'][0]['type'],
        nullable: field.nullable,
        enumValues: field.enum_values ?? undefined,
        indexed: field.indexed,
      };
      return {
        ddlUp: generateDropFieldDdl(
          schemaName,
          meta.tableName,
          input.fieldName,
        ),
        ddlDown: generateAddFieldDdl(schemaName, meta.tableName, definition),
        payload: {
          collection: input.collection,
          op: input.op,
          fieldName: input.fieldName,
          field: definition as unknown as JsonValue,
        },
      };
    }
    if (input.op === 'setIndexed') {
      if (!input.fieldName || input.indexed === undefined) {
        throw new KitsuneError(
          'fieldName and indexed are required for setIndexed',
          'validation',
        );
      }
      return {
        ddlUp: generateSetIndexedDdl(
          schemaName,
          meta.tableName,
          input.fieldName,
          input.indexed,
        ),
        ddlDown: generateSetIndexedDdl(
          schemaName,
          meta.tableName,
          input.fieldName,
          !input.indexed,
        ),
        payload: {
          collection: input.collection,
          op: input.op,
          fieldName: input.fieldName,
          indexed: input.indexed,
        },
      };
    }
    throw new KitsuneError(`Unsupported schema op: ${input.op}`, 'validation');
  }

  private async acquireApplyLocks(
    client: PoolClient,
    schemaName: string,
    principalId: string,
    targets: Array<{ table_name: string; record_id: string | null }>,
  ): Promise<void> {
    for (let attempt = 0; attempt <= APPLY_LOCK_RETRIES; attempt++) {
      try {
        for (const target of targets) {
          const table = `${quoteIdent(schemaName)}.${quoteIdent(target.table_name)}`;
          await client.query(
            `SELECT id FROM ${table} WHERE id = $1 FOR UPDATE`,
            [target.record_id],
          );
        }
        return;
      } catch (error) {
        const isLockTimeout =
          typeof error === 'object' &&
          error !== null &&
          (error as { code?: string }).code === LOCK_NOT_AVAILABLE;
        if (!isLockTimeout || attempt === APPLY_LOCK_RETRIES) {
          if (isLockTimeout) {
            throw new KitsuneError(
              'Timed out waiting for a lock on a record in this change set',
              'blocked',
            );
          }
          throw error;
        }
        // Rolling back releases whatever this attempt did acquire, so the retry never
        // waits while holding a lock. It also discards SET LOCAL, so the session
        // context has to be re-established.
        await client.query('ROLLBACK');
        await client.query('BEGIN');
        await setSessionContext(client, {
          schemaName,
          principalId,
          includeDeleted: true,
        });
        // sql-safe: applyLockTimeoutLiteral returns a coerced non-negative integer
        await client.query(
          `SET LOCAL lock_timeout = '${applyLockTimeoutLiteral()}'`,
        );
      }
    }
  }

  private async markChangeSetStatus(
    workspaceId: string,
    reviewerId: string,
    changeSetId: string,
    status: string,
  ): Promise<void> {
    await this.ownerPool.query(
      `UPDATE kitsune.change_sets SET status = $1, decided_at = now(), decided_by = $2 WHERE id = $3 AND workspace_id = $4`,
      [status, reviewerId, changeSetId, workspaceId],
    );
  }

  private async persistBlockedChangeSet(
    workspaceId: string,
    changeSetId: string,
    conflicts: string[],
    ops: Array<{ id: string; field_name: string | null }>,
  ): Promise<void> {
    const distinctConflicts = [...new Set(conflicts)];
    await withOwner(this.ownerPool, async (client) => {
      await client.query(
        `UPDATE kitsune.change_sets
            SET status = 'blocked',
                conflict_count = conflict_count + $2,
                conflicted_fields = (
                  SELECT COALESCE(array_agg(DISTINCT f), '{}')
                    FROM unnest(conflicted_fields || $3::text[]) AS f
                )
          WHERE id = $1 AND workspace_id = $4`,
        [changeSetId, distinctConflicts.length, distinctConflicts, workspaceId],
      );
      for (const op of ops) {
        if (op.field_name && conflicts.includes(op.field_name)) {
          await client.query(
            `UPDATE kitsune.change_ops SET status = 'conflicted'
              WHERE id = $1
                AND change_set_id IN (
                  SELECT id FROM kitsune.change_sets
                   WHERE id = $2 AND workspace_id = $3
                )`,
            [op.id, changeSetId, workspaceId],
          );
        }
      }
    });
  }

  async listWorkspaceMemberships(
    workspaceId: string,
  ): Promise<WorkspaceMembership[]> {
    return listMembershipsForWorkspace(this.ownerPool, workspaceId);
  }

  async listUserMemberships(userId: string): Promise<WorkspaceMembership[]> {
    return listMembershipsForUser(this.ownerPool, userId);
  }

  async invitePerson(
    workspaceId: string,
    actorUserId: string,
    input: { email: string; role: WorkspaceRole; displayName?: string },
  ): Promise<{ membershipId: string; principalId: string }> {
    await assertPlanLimit(this.ownerPool, {
      workspaceId,
      dimension: 'membersPerWorkspace',
    });
    const principalId = await this.createPrincipal(
      workspaceId,
      'human',
      input.displayName?.trim() || input.email.trim(),
    );
    try {
      return await inviteWorkspaceMember(this.ownerPool, {
        workspaceId,
        email: input.email,
        role: input.role,
        principalId,
        actorUserId,
      });
    } catch (error) {
      await this.ownerPool.query(
        `UPDATE kitsune.principals SET disabled_at = now() WHERE id = $1`,
        [principalId],
      );
      throw error;
    }
  }

  async createTeam(
    workspaceId: string,
    actorPrincipalId: string,
    name: string,
  ): Promise<TeamSummary> {
    const admin = await this.hasAdminOnAnyCollection(
      workspaceId,
      actorPrincipalId,
    );
    if (!admin) {
      throw new KitsuneError('Not found', 'not_found');
    }
    const principalId = await this.createPrincipal(
      workspaceId,
      'team',
      name.trim(),
    );
    try {
      return await createTeamRow(this.ownerPool, {
        workspaceId,
        name,
        principalId,
      });
    } catch (error) {
      await this.ownerPool.query(
        `UPDATE kitsune.principals SET disabled_at = now() WHERE id = $1`,
        [principalId],
      );
      throw error;
    }
  }

  async listTeams(workspaceId: string): Promise<TeamSummary[]> {
    return listTeamRows(this.ownerPool, workspaceId);
  }

  async addPersonToTeam(
    workspaceId: string,
    actorPrincipalId: string,
    input: { teamId: string; principalId: string },
  ): Promise<void> {
    const admin = await this.hasAdminOnAnyCollection(
      workspaceId,
      actorPrincipalId,
    );
    if (!admin) {
      throw new KitsuneError('Not found', 'not_found');
    }
    await addTeamMember(this.ownerPool, {
      workspaceId,
      teamId: input.teamId,
      principalId: input.principalId,
    });
  }

  async removePersonFromTeam(
    workspaceId: string,
    actorPrincipalId: string,
    input: { teamId: string; principalId: string },
  ): Promise<void> {
    const admin = await this.hasAdminOnAnyCollection(
      workspaceId,
      actorPrincipalId,
    );
    if (!admin) {
      throw new KitsuneError('Not found', 'not_found');
    }
    await removeTeamMember(this.ownerPool, {
      workspaceId,
      teamId: input.teamId,
      principalId: input.principalId,
    });
  }

  // ---------------------------------------------------------------------------
  // Control-plane wrappers (seal ownerPool from production adapters)
  // ---------------------------------------------------------------------------

  async resolveApiKey(bearer: string): Promise<ResolvedApiKey> {
    return resolveApiKeyRow(this.ownerPool, bearer);
  }

  async createApiKey(
    principalId: string,
    mode: 'live' | 'test' = 'live',
  ): Promise<{ keyId: string; plaintext: string; prefix: string }> {
    return createApiKeyRow(this.ownerPool, principalId, mode);
  }

  async revokeApiKey(keyId: string): Promise<void> {
    await revokeApiKeyRow(this.ownerPool, keyId);
  }

  async revokeApiKeysForPrincipal(principalId: string): Promise<number> {
    return revokeApiKeysForPrincipalRow(this.ownerPool, principalId);
  }

  async resolveOAuthAccessToken(token: string): Promise<{
    workspaceId: string;
    principalId: string;
    scopes: string[];
    appId: string;
  } | null> {
    return resolveOAuthAccessTokenRow(this.ownerPool, token);
  }

  async recordAuthFailure(reason: string, keyPrefix: string): Promise<void> {
    await this.ownerPool.query(
      `INSERT INTO kitsune.audit_log
        (id, workspace_id, principal_id, action, outcome, reason, detail)
       VALUES (
         gen_random_uuid(),
         '00000000-0000-0000-0000-000000000001',
         '00000000-0000-0000-0000-000000000002',
         'auth_failed',
         'denied',
         $1,
         $2::jsonb
       )`,
      [reason, JSON.stringify({ keyPrefix })],
    );
  }

  async assertPlanLimit(input: {
    workspaceId?: string;
    dimension: PlanLimitDimension;
    delta?: number;
    userId?: string;
    upgradePath?: string;
  }): Promise<void> {
    await assertPlanLimit(this.ownerPool, input);
  }

  async recordUsageEvent(
    workspaceId: string,
    kind: string,
    count = 1,
  ): Promise<void> {
    await recordUsageEvent(this.ownerPool, workspaceId, kind, count);
  }

  async loadPlanUsage(
    workspaceId: string,
    userId?: string,
  ): Promise<PlanUsageSnapshot> {
    return loadPlanUsage(this.ownerPool, workspaceId, userId);
  }

  async recordBillingEvent(
    eventId: string,
    payload: unknown,
  ): Promise<boolean> {
    return recordBillingEvent(this.ownerPool, eventId, payload);
  }

  async findWorkspaceByDodoCustomer(
    customerId: string,
  ): Promise<string | null> {
    return findWorkspaceByDodoCustomer(this.ownerPool, customerId);
  }

  async processSubscriptionWebhook(
    input: ProcessSubscriptionWebhookInput,
  ): Promise<SubscriptionWebhookResult> {
    return processSubscriptionWebhook(this.ownerPool, input);
  }

  async upsertSubscription(input: {
    workspaceId: string;
    dodoSubscriptionId: string;
    dodoCustomerId?: string | null;
    status: string;
    lastWebhookAt?: Date | null;
  }): Promise<void> {
    await upsertSubscription(this.ownerPool, input);
  }

  async listSubscriptions(): Promise<
    Array<{
      workspaceId: string;
      dodoSubscriptionId: string;
      status: string;
    }>
  > {
    const result = await this.ownerPool.query<{
      workspace_id: string;
      dodo_subscription_id: string;
      status: string;
    }>(
      `SELECT workspace_id, dodo_subscription_id, status FROM kitsune.subscriptions`,
    );
    return result.rows.map((row) => ({
      workspaceId: row.workspace_id,
      dodoSubscriptionId: row.dodo_subscription_id,
      status: row.status,
    }));
  }

  async getWorkspaceDodoCustomerId(
    workspaceId: string,
  ): Promise<string | null> {
    const result = await this.ownerPool.query<{
      dodo_customer_id: string | null;
    }>(
      `SELECT dodo_customer_id FROM kitsune.subscriptions
        WHERE workspace_id = $1 AND dodo_customer_id IS NOT NULL
        ORDER BY created_at DESC LIMIT 1`,
      [workspaceId],
    );
    return result.rows[0]?.dodo_customer_id ?? null;
  }

  async claimInvitesForUser(input: {
    userId: string;
    email: string;
  }): Promise<number> {
    return claimInvitesForUserRow(this.ownerPool, input);
  }

  async ensureOwnerMembership(input: {
    userId: string;
    workspaceId: string;
    principalId: string;
    email: string;
  }): Promise<void> {
    await ensureOwnerMembershipRow(this.ownerPool, input);
  }

  async switchActiveWorkspace(input: {
    userId: string;
    workspaceId: string;
  }): Promise<WorkspaceMembership> {
    return switchActiveWorkspaceRow(this.ownerPool, input);
  }

  /**
   * Hold a Postgres advisory lock for the duration of `fn`.
   * Used by provisioning to serialize first-login workspace creation.
   */
  async withAdvisoryLock<T>(lockKey: string, fn: () => Promise<T>): Promise<T> {
    const client = await this.ownerPool.connect();
    try {
      await client.query(`SELECT pg_advisory_lock(hashtext($1))`, [lockKey]);
      try {
        return await fn();
      } finally {
        await client.query(`SELECT pg_advisory_unlock(hashtext($1))`, [
          lockKey,
        ]);
      }
    } finally {
      client.release();
    }
  }

  async findUserByWorkosId(workosId: string): Promise<{
    userId: string;
    email: string;
    workspaceId: string | null;
    principalId: string | null;
    schemaName: string | null;
  } | null> {
    const row = await this.ownerPool.query<{
      id: string;
      email: string;
      workspace_id: string | null;
      principal_id: string | null;
      schema_name: string | null;
    }>(
      `SELECT u.id, u.email, u.workspace_id, u.principal_id, w.schema_name
         FROM kitsune.users u
         LEFT JOIN kitsune.workspaces w ON w.id = u.workspace_id
        WHERE u.workos_id = $1`,
      [workosId],
    );
    if (!row.rows[0]) return null;
    return {
      userId: row.rows[0].id,
      email: row.rows[0].email,
      workspaceId: row.rows[0].workspace_id,
      principalId: row.rows[0].principal_id,
      schemaName: row.rows[0].schema_name,
    };
  }

  async insertUser(input: {
    userId: string;
    workosId: string;
    email: string;
    workspaceId: string;
    principalId: string;
    pendingApiKey?: string | null;
  }): Promise<void> {
    await this.ownerPool.query(
      `INSERT INTO kitsune.users
         (id, workos_id, email, workspace_id, principal_id, pending_api_key)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        input.userId,
        input.workosId,
        input.email,
        input.workspaceId,
        input.principalId,
        input.pendingApiKey ?? null,
      ],
    );
  }

  async setUserActiveMembership(input: {
    userId: string;
    workspaceId: string;
    principalId: string;
    clearPendingApiKey?: boolean;
  }): Promise<void> {
    if (input.clearPendingApiKey) {
      await this.ownerPool.query(
        `UPDATE kitsune.users
            SET workspace_id = $2, principal_id = $3, pending_api_key = NULL
          WHERE id = $1`,
        [input.userId, input.workspaceId, input.principalId],
      );
      return;
    }
    await this.ownerPool.query(
      `UPDATE kitsune.users
          SET workspace_id = $2, principal_id = $3
        WHERE id = $1`,
      [input.userId, input.workspaceId, input.principalId],
    );
  }

  async setWorkspaceName(workspaceId: string, name: string): Promise<void> {
    await this.ownerPool.query(
      `UPDATE kitsune.workspaces SET name = $2 WHERE id = $1`,
      [workspaceId, name],
    );
  }

  async setWorkspaceWorkosOrganizationId(
    workspaceId: string,
    workosOrganizationId: string,
  ): Promise<void> {
    await this.ownerPool.query(
      `UPDATE kitsune.workspaces
          SET workos_organization_id = $2
        WHERE id = $1`,
      [workspaceId, workosOrganizationId],
    );
  }

  async getWorkspaceWorkosOrganizationId(
    workspaceId: string,
  ): Promise<string | null> {
    const result = await this.ownerPool.query<{
      workos_organization_id: string | null;
    }>(`SELECT workos_organization_id FROM kitsune.workspaces WHERE id = $1`, [
      workspaceId,
    ]);
    return result.rows[0]?.workos_organization_id ?? null;
  }

  async setPrincipalWorkosAgentInstanceId(
    principalId: string,
    agentInstanceId: string,
  ): Promise<void> {
    await this.ownerPool.query(
      `UPDATE kitsune.principals
          SET workos_agent_instance_id = $2
        WHERE id = $1`,
      [principalId, agentInstanceId],
    );
  }

  async getUserWorkosId(userId: string): Promise<string | null> {
    const result = await this.ownerPool.query<{ workos_id: string }>(
      `SELECT workos_id FROM kitsune.users WHERE id = $1`,
      [userId],
    );
    return result.rows[0]?.workos_id ?? null;
  }

  async getUserEmail(userId: string): Promise<string | null> {
    const result = await this.ownerPool.query<{ email: string }>(
      `SELECT email FROM kitsune.users WHERE id = $1`,
      [userId],
    );
    return result.rows[0]?.email ?? null;
  }

  async consumePendingApiKey(userId: string): Promise<string | null> {
    const result = await this.ownerPool.query<{
      pending_api_key: string | null;
    }>(`SELECT pending_api_key FROM kitsune.users WHERE id = $1`, [userId]);
    const pending = result.rows[0]?.pending_api_key ?? null;
    if (!pending) return null;
    await this.ownerPool.query(
      `UPDATE kitsune.users SET pending_api_key = NULL WHERE id = $1`,
      [userId],
    );
    return pending;
  }

  async clearPendingApiKey(userId: string): Promise<void> {
    await this.ownerPool.query(
      `UPDATE kitsune.users SET pending_api_key = NULL WHERE id = $1`,
      [userId],
    );
  }

  async findCollectionId(
    workspaceId: string,
    name: string,
  ): Promise<string | null> {
    const result = await this.ownerPool.query<{ id: string }>(
      `SELECT id FROM kitsune.collections
        WHERE workspace_id = $1 AND name = $2`,
      [workspaceId, name],
    );
    return result.rows[0]?.id ?? null;
  }

  async listCollectionIds(workspaceId: string): Promise<string[]> {
    const result = await this.ownerPool.query<{ id: string }>(
      `SELECT id FROM kitsune.collections WHERE workspace_id = $1`,
      [workspaceId],
    );
    return result.rows.map((row) => row.id);
  }

  async listWorkspacePrincipals(
    workspaceId: string,
  ): Promise<Array<{ id: string; display_name: string; kind: string }>> {
    const result = await this.ownerPool.query<{
      id: string;
      display_name: string;
      kind: string;
    }>(
      `SELECT id, display_name, kind FROM kitsune.principals
        WHERE workspace_id = $1 ORDER BY display_name`,
      [workspaceId],
    );
    return result.rows;
  }

  async listWorkspaceCollectionNames(
    workspaceId: string,
  ): Promise<Array<{ id: string; name: string }>> {
    const result = await this.ownerPool.query<{ id: string; name: string }>(
      `SELECT id, name FROM kitsune.collections
        WHERE workspace_id = $1 ORDER BY name`,
      [workspaceId],
    );
    return result.rows;
  }

  async hasActiveGrant(input: {
    workspaceId: string;
    principalId: string;
    collectionId: string;
  }): Promise<boolean> {
    const result = await this.ownerPool.query<{ id: string }>(
      `SELECT id FROM kitsune.grants
        WHERE workspace_id = $1
          AND principal_id = $2
          AND collection_id = $3
          AND revoked_at IS NULL
        LIMIT 1`,
      [input.workspaceId, input.principalId, input.collectionId],
    );
    return Boolean(result.rows[0]);
  }

  async listAgents(workspaceId: string): Promise<
    Array<{
      id: string;
      displayName: string;
      createdAt: string;
      keyCount: number;
      hasUsedKey: boolean;
      membership: string | null;
      teamPrincipalId: string | null;
      ownerPrincipalId: string | null;
      workosAgentInstanceId: string | null;
    }>
  > {
    const result = await this.ownerPool.query<{
      id: string;
      display_name: string;
      created_at: string;
      key_count: string;
      has_used_key: boolean;
      agent_membership: string | null;
      agent_team_principal_id: string | null;
      agent_owner_principal_id: string | null;
      workos_agent_instance_id: string | null;
    }>(
      `SELECT p.id, p.display_name, p.created_at::text AS created_at,
              count(k.id) FILTER (WHERE k.revoked_at IS NULL)::text AS key_count,
              bool_or(k.last_used_at IS NOT NULL AND k.revoked_at IS NULL) AS has_used_key,
              p.agent_membership,
              t.principal_id AS agent_team_principal_id,
              p.agent_owner_principal_id,
              p.workos_agent_instance_id
         FROM kitsune.principals p
         LEFT JOIN kitsune.api_keys k ON k.principal_id = p.id
         LEFT JOIN kitsune.teams t ON t.id = p.agent_team_id
        WHERE p.workspace_id = $1
          AND p.kind = 'agent'
          AND p.disabled_at IS NULL
        GROUP BY p.id, t.principal_id
        ORDER BY p.created_at ASC`,
      [workspaceId],
    );
    return result.rows.map((row) => ({
      id: row.id,
      displayName: row.display_name,
      createdAt: row.created_at,
      keyCount: Number(row.key_count),
      hasUsedKey: row.has_used_key,
      membership: row.agent_membership,
      teamPrincipalId: row.agent_team_principal_id,
      ownerPrincipalId: row.agent_owner_principal_id,
      workosAgentInstanceId: row.workos_agent_instance_id,
    }));
  }

  async hasMcpStreamableUsage(workspaceId: string): Promise<boolean> {
    const result = await this.ownerPool.query<{ used: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM kitsune.usage_events
          WHERE workspace_id = $1 AND kind = 'mcp_streamable'
       ) AS used`,
      [workspaceId],
    );
    return result.rows[0]?.used ?? false;
  }

  async getAgent(
    workspaceId: string,
    agentId: string,
  ): Promise<{
    id: string;
    displayName: string;
    createdAt: string;
    keyCount: number;
    membership: string | null;
    teamPrincipalId: string | null;
    ownerPrincipalId: string | null;
  } | null> {
    const result = await this.ownerPool.query<{
      id: string;
      display_name: string;
      created_at: string;
      key_count: string;
      agent_membership: string | null;
      agent_team_principal_id: string | null;
      agent_owner_principal_id: string | null;
    }>(
      `SELECT p.id, p.display_name, p.created_at::text AS created_at,
              count(k.id) FILTER (WHERE k.revoked_at IS NULL)::text AS key_count,
              p.agent_membership,
              t.principal_id AS agent_team_principal_id,
              p.agent_owner_principal_id
         FROM kitsune.principals p
         LEFT JOIN kitsune.api_keys k ON k.principal_id = p.id
         LEFT JOIN kitsune.teams t ON t.id = p.agent_team_id
        WHERE p.id = $1
          AND p.workspace_id = $2
          AND p.kind = 'agent'
          AND p.disabled_at IS NULL
        GROUP BY p.id, t.principal_id`,
      [agentId, workspaceId],
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      id: row.id,
      displayName: row.display_name,
      createdAt: row.created_at,
      keyCount: Number(row.key_count),
      membership: row.agent_membership,
      teamPrincipalId: row.agent_team_principal_id,
      ownerPrincipalId: row.agent_owner_principal_id,
    };
  }

  async listPrincipalGrants(
    workspaceId: string,
    principalId: string,
  ): Promise<
    Array<{
      id: string;
      collection: string;
      capability: string;
      fieldMask: string[] | null;
    }>
  > {
    const result = await this.ownerPool.query<{
      id: string;
      collection: string;
      capability: string;
      field_mask: string[] | null;
      revoked_at: string | null;
    }>(
      `SELECT g.id, c.name AS collection, g.capability, g.field_mask,
              g.revoked_at::text AS revoked_at
         FROM kitsune.grants g
         JOIN kitsune.collections c ON c.id = g.collection_id
        WHERE g.workspace_id = $1 AND g.principal_id = $2
        ORDER BY c.name`,
      [workspaceId, principalId],
    );
    return result.rows
      .filter((grant) => !grant.revoked_at)
      .map((grant) => ({
        id: grant.id,
        collection: grant.collection,
        capability: grant.capability,
        fieldMask: grant.field_mask,
      }));
  }

  async findAssistantPrincipalId(workspaceId: string): Promise<string | null> {
    const result = await this.ownerPool.query<{ id: string }>(
      `SELECT id FROM kitsune.principals
        WHERE workspace_id = $1
          AND kind = 'agent'
          AND display_name = 'assistant'
          AND disabled_at IS NULL
        ORDER BY created_at ASC
        LIMIT 1`,
      [workspaceId],
    );
    return result.rows[0]?.id ?? null;
  }

  async countActiveAssistantKeys(workspaceId: string): Promise<number> {
    const result = await this.ownerPool.query<{ count: string }>(
      `SELECT count(*)::text AS count
         FROM kitsune.api_keys k
         JOIN kitsune.principals p ON p.id = k.principal_id
        WHERE p.workspace_id = $1
          AND p.kind = 'agent'
          AND p.display_name = 'assistant'
          AND p.disabled_at IS NULL
          AND k.revoked_at IS NULL`,
      [workspaceId],
    );
    return Number(result.rows[0]?.count ?? '0');
  }

  async listShareTargets(
    workspaceId: string,
    viewerPrincipalId: string,
    includePersonalAgents: boolean,
  ): Promise<{
    people: Array<{
      principalId: string;
      email: string;
      displayName: string;
    }>;
    teams: Array<{ principalId: string; name: string }>;
    agents: Array<{
      id: string;
      displayName: string;
      membership: string | null;
      ownerPrincipalId: string | null;
    }>;
  }> {
    const [people, teams, agents] = await Promise.all([
      this.ownerPool.query<{
        principal_id: string;
        email: string;
        display_name: string;
      }>(
        `SELECT m.principal_id, m.email, p.display_name
           FROM kitsune.workspace_memberships m
           JOIN kitsune.principals p ON p.id = m.principal_id
          WHERE m.workspace_id = $1
            AND p.disabled_at IS NULL
          ORDER BY m.email ASC`,
        [workspaceId],
      ),
      this.ownerPool.query<{
        principal_id: string;
        name: string;
      }>(
        `SELECT t.principal_id, t.name
           FROM kitsune.teams t
          WHERE t.workspace_id = $1
          ORDER BY t.name ASC`,
        [workspaceId],
      ),
      this.ownerPool.query<{
        id: string;
        display_name: string;
        agent_membership: string | null;
        agent_owner_principal_id: string | null;
      }>(
        `SELECT id, display_name, agent_membership, agent_owner_principal_id
           FROM kitsune.principals
          WHERE workspace_id = $1
            AND kind = 'agent'
            AND disabled_at IS NULL
            AND (
              COALESCE(agent_membership, 'workspace') <> 'personal'
              OR agent_owner_principal_id = $2
              OR $3::boolean
            )
          ORDER BY display_name ASC`,
        [workspaceId, viewerPrincipalId, includePersonalAgents],
      ),
    ]);
    return {
      people: people.rows.map((row) => ({
        principalId: row.principal_id,
        email: row.email,
        displayName: row.display_name,
      })),
      teams: teams.rows.map((row) => ({
        principalId: row.principal_id,
        name: row.name,
      })),
      agents: agents.rows.map((row) => ({
        id: row.id,
        displayName: row.display_name,
        membership: row.agent_membership,
        ownerPrincipalId: row.agent_owner_principal_id,
      })),
    };
  }

  async getPageAccessState(input: {
    workspaceId: string;
    collectionId: string;
    recordId: string;
  }): Promise<PageAccessState | null> {
    return getPageAccessRow(this.ownerPool, input);
  }

  async upsertPageVisibility(input: {
    workspaceId: string;
    collectionId: string;
    recordId: string;
    visibility: PageVisibility;
    ownerPrincipalId: string;
    actorPrincipalId: string;
  }): Promise<void> {
    await upsertPageVisibilityRow(this.ownerPool, input);
  }

  async sharePageWithPrincipal(input: {
    workspaceId: string;
    collectionId: string;
    recordId: string;
    granteePrincipalId: string;
    capability: PageShareCapability;
    actorPrincipalId: string;
  }): Promise<void> {
    await sharePageWithPrincipalRow(this.ownerPool, input);
  }

  async unsharePage(input: {
    workspaceId: string;
    collectionId: string;
    recordId: string;
    granteePrincipalId: string;
    actorPrincipalId: string;
  }): Promise<void> {
    await unsharePageRow(this.ownerPool, input);
  }

  async listOAuthApps(workspaceId: string): Promise<OAuthAppSummary[]> {
    return listOAuthAppsRow(this.ownerPool, workspaceId);
  }

  async createOAuthApp(input: {
    workspaceId: string;
    name: string;
    redirectUris?: string[];
    scopes?: OAuthScope[];
    principalId: string;
    createdBy: string;
  }): Promise<{ app: OAuthAppSummary; clientSecret: string }> {
    return createOAuthAppRow(this.ownerPool, input);
  }

  async revokeOAuthApp(input: {
    workspaceId: string;
    appId: string;
  }): Promise<void> {
    await revokeOAuthAppRow(this.ownerPool, input);
  }

  async issueOAuthClientCredentialsToken(input: {
    clientId: string;
    clientSecret: string;
  }): Promise<{
    accessToken: string;
    tokenType: 'Bearer';
    expiresIn: number;
    scope: string;
    workspaceId: string;
    principalId: string;
  }> {
    return issueOAuthClientCredentialsTokenRow(this.ownerPool, input);
  }

  async hasWorkspace(workspaceId: string): Promise<boolean> {
    const result = await this.ownerPool.query(
      `SELECT 1 FROM kitsune.workspaces WHERE id = $1`,
      [workspaceId],
    );
    return result.rows.length > 0;
  }

  async hasPrincipal(principalId: string): Promise<boolean> {
    const result = await this.ownerPool.query(
      `SELECT 1 FROM kitsune.principals WHERE id = $1`,
      [principalId],
    );
    return result.rows.length > 0;
  }

  async hasActiveGrantByCollectionName(
    principalId: string,
    collectionName: string,
  ): Promise<boolean> {
    const result = await this.ownerPool.query(
      `SELECT 1 FROM kitsune.grants g
         JOIN kitsune.collections c ON c.id = g.collection_id
        WHERE g.principal_id = $1 AND c.name = $2 AND g.revoked_at IS NULL`,
      [principalId, collectionName],
    );
    return result.rows.length > 0;
  }

  async hasRecordInWorkspaceTable(
    workspaceId: string,
    tableName: string,
    recordId: string,
  ): Promise<boolean> {
    const schemaName = schemaNameForWorkspace(workspaceId);
    const result = await this.ownerPool.query(
      `SELECT 1 FROM ${quoteIdent(schemaName)}.${quoteIdent(tableName)} WHERE id = $1`,
      [recordId],
    );
    return result.rows.length > 0;
  }
}

interface NormalizedOp {
  collection: string;
  recordId?: string;
  op: 'insert' | 'update' | 'delete';
  fieldName?: string;
  newValue?: JsonValue;
}

function normalizeOperations(operations: ChangeOpInput[]): NormalizedOp[] {
  return operations.map((op) => ({
    collection: op.collection,
    recordId: op.recordId,
    op: op.op,
    fieldName: op.fieldName,
    newValue: op.newValue,
  }));
}

async function assertRowAccessible(
  client: PoolClient,
  workspaceId: string,
  principalId: string,
  schemaName: string,
  meta: { id: string; tableName: string; fields: string[] },
  grant: ResolvedGrant,
  recordId: string,
  options?: { includeDeleted?: boolean },
): Promise<void> {
  const table = `${quoteIdent(schemaName)}.${quoteIdent(meta.tableName)}`;
  const whereParts = [`t.${quoteIdent('id')} = $1`];
  const params: unknown[] = [recordId];
  let paramIdx = 2;
  if (grant.rowPredicate) {
    const compiled = compilePredicate(grant.rowPredicate, 't', paramIdx);
    whereParts.push(compiled.sql);
    params.push(...compiled.params);
    paramIdx += compiled.params.length;
  }
  if (!options?.includeDeleted) {
    whereParts.push('t._deleted_at IS NULL');
  }
  const pageAcl = await compilePageAccessPredicate(client, {
    workspaceId,
    collectionId: meta.id,
    principalId,
    rootAlias: 't',
    paramStart: paramIdx,
  });
  whereParts.push(pageAcl.sql);
  params.push(...pageAcl.params);
  const sql = `SELECT id FROM ${table} t WHERE ${whereParts.join(' AND ')}`;
  const row = await queryOne(client, sql, params);
  if (!row) {
    throw new KitsuneError('Not found', 'not_found');
  }
}

function groupInsertOps(ops: ApplyOp[]): Map<string, ApplyOp[]> {
  const groups = new Map<string, ApplyOp[]>();
  for (const op of ops) {
    const key = `${op.collection_id}:${op.record_id ?? 'new'}`;
    const list = groups.get(key) ?? [];
    list.push(op);
    groups.set(key, list);
  }
  return groups;
}

function groupRecordOps(ops: ApplyOp[]): Map<string, ApplyOp[]> {
  const groups = new Map<string, ApplyOp[]>();
  for (const op of ops) {
    const key = `${op.collection_id}:${op.record_id}`;
    const list = groups.get(key) ?? [];
    list.push(op);
    groups.set(key, list);
  }
  return groups;
}

export { DEFAULT_CONFIG };
