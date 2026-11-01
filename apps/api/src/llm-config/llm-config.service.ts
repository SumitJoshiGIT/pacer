import { BadRequestException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Pool } from 'pg';
import type { ProviderConfig } from '@pacer/shared';
import { PG_POOL } from '../database/database.module';
import { RoleService } from '../role/role.service';
import { SHARED_CRYPTO, type SharedCryptoGateway } from '../common/shared-crypto.provider';
import { SHARED_LLM_CATALOG, type SharedLlmCatalogGateway } from './shared-llm-catalog.provider';
import { CreateLlmInstanceDto } from './dto/create-llm-instance.dto';
import { UpdateLlmInstanceDto } from './dto/update-llm-instance.dto';
import { AccessibleInstances, InstanceGrant, LlmInstanceSummary, SupportedProvider } from './interfaces/llm-config.interface';

interface LlmInstanceRow {
  id: string;
  org_id: string;
  label: string;
  provider: string;
  model: string | null;
  api_key_encrypted: string | null;
  base_url: string | null;
}

function toSummary(row: LlmInstanceRow): LlmInstanceSummary {
  return {
    id: row.id,
    label: row.label,
    provider: row.provider as LlmInstanceSummary['provider'],
    model: row.model,
    baseUrl: row.base_url,
    hasApiKey: row.api_key_encrypted !== null
  };
}

/**
 * Org-owned library of named BYOM instances (packages/shared/src/llm) —
 * multiple per org, each independently grantable to specific projects by
 * role via llm_instance_grants. Replaces the earlier one-config-per-org
 * design: an org with zero instances still gets exactly the operator's
 * env-based default behavior everywhere (resolveForProject returns
 * undefined), same contract as before this feature existed — only "which
 * instance, if any, applies to a given project+user" got richer.
 */
@Injectable()
export class LlmConfigService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(SHARED_CRYPTO) private readonly crypto: SharedCryptoGateway,
    @Inject(SHARED_LLM_CATALOG) private readonly catalog: SharedLlmCatalogGateway,
    private readonly roleService: RoleService
  ) {}

  listSupportedProviders(): SupportedProvider[] {
    return [...this.catalog.supportedProviders];
  }

  private requireProviderMeta(providerId: string): SupportedProvider {
    const meta = this.catalog.supportedProviders.find((p) => p.id === providerId);
    if (!meta) {
      throw new BadRequestException(`Unsupported provider: ${providerId}`);
    }
    return meta;
  }

  private async getRowById(instanceId: string): Promise<LlmInstanceRow | undefined> {
    const result = await this.pool.query<LlmInstanceRow>(
      `SELECT id, org_id, label, provider, model, api_key_encrypted, base_url FROM llm_provider_configs WHERE id = $1`,
      [instanceId]
    );
    return result.rows[0];
  }

  /** Scopes a raw fetch-by-id to the calling org — the same 404-not-500 IDOR guard every other org-scoped resource in this codebase uses. */
  private async requireOwnedRow(orgId: string, instanceId: string): Promise<LlmInstanceRow> {
    const row = await this.getRowById(instanceId);
    if (!row || row.org_id !== orgId) {
      throw new NotFoundException('AI model instance not found');
    }
    return row;
  }

  private toProviderConfig(row: LlmInstanceRow): ProviderConfig {
    return {
      provider: row.provider as ProviderConfig['provider'],
      model: row.model ?? undefined,
      baseUrl: row.base_url ?? undefined,
      apiKey: row.api_key_encrypted ? this.crypto.decrypt(row.api_key_encrypted) : undefined
    };
  }

  private async requireOwnedProject(orgId: string, projectId: string): Promise<void> {
    const result = await this.pool.query<{ org_id: string }>(`SELECT org_id FROM projects WHERE id = $1`, [projectId]);
    if (result.rows[0]?.org_id !== orgId) {
      throw new NotFoundException('Project not found in this organization');
    }
  }

  async listForOrg(orgId: string): Promise<LlmInstanceSummary[]> {
    const result = await this.pool.query<LlmInstanceRow>(
      `SELECT id, org_id, label, provider, model, api_key_encrypted, base_url
         FROM llm_provider_configs WHERE org_id = $1 ORDER BY created_at`,
      [orgId]
    );
    return result.rows.map(toSummary);
  }

  async create(orgId: string, dto: CreateLlmInstanceDto): Promise<LlmInstanceSummary> {
    const meta = this.requireProviderMeta(dto.provider);
    if (meta.requiresApiKey && !dto.apiKey) {
      throw new BadRequestException(`${meta.label} requires an API key`);
    }
    if (meta.requiresBaseUrl && !dto.baseUrl) {
      throw new BadRequestException(`${meta.label} requires a base URL`);
    }
    if (dto.baseUrl) await this.assertUsableBaseUrl(dto.baseUrl);

    const apiKeyEncrypted = dto.apiKey ? this.crypto.encrypt(dto.apiKey) : null;
    const result = await this.pool.query<LlmInstanceRow>(
      `INSERT INTO llm_provider_configs (org_id, label, provider, model, api_key_encrypted, base_url)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, org_id, label, provider, model, api_key_encrypted, base_url`,
      [orgId, dto.label, dto.provider, dto.model ?? null, apiKeyEncrypted, dto.baseUrl ?? null]
    );
    return toSummary(result.rows[0]);
  }

  async update(orgId: string, instanceId: string, dto: UpdateLlmInstanceDto): Promise<LlmInstanceSummary> {
    const existing = await this.requireOwnedRow(orgId, instanceId);
    const meta = this.requireProviderMeta(existing.provider);

    const label = dto.label !== undefined ? dto.label : existing.label;
    const model = dto.model !== undefined ? dto.model : existing.model;
    const baseUrl = dto.baseUrl !== undefined ? dto.baseUrl : existing.base_url;
    const apiKeyEncrypted = dto.apiKey !== undefined ? this.crypto.encrypt(dto.apiKey) : existing.api_key_encrypted;

    if (meta.requiresBaseUrl && !baseUrl) {
      throw new BadRequestException(`${meta.label} requires a base URL`);
    }
    if (baseUrl !== existing.base_url) {
      if (baseUrl) await this.assertUsableBaseUrl(baseUrl);
      // The stored key is sent to this URL on every call. Whoever repoints it
      // must already know the key, or they could read it off their own server.
      if (existing.api_key_encrypted && dto.apiKey === undefined) {
        throw new BadRequestException('Re-enter the API key to change the base URL');
      }
    }

    const result = await this.pool.query<LlmInstanceRow>(
      `UPDATE llm_provider_configs SET label = $2, model = $3, api_key_encrypted = $4, base_url = $5, updated_at = now()
        WHERE id = $1
        RETURNING id, org_id, label, provider, model, api_key_encrypted, base_url`,
      [instanceId, label, model ?? null, apiKeyEncrypted, baseUrl ?? null]
    );
    return toSummary(result.rows[0]);
  }

  private async assertUsableBaseUrl(baseUrl: string): Promise<void> {
    await this.catalog.assertSafeBaseUrl(baseUrl).catch((err: Error) => {
      throw new BadRequestException(err.message);
    });
  }

  /** Grants (llm_instance_grants) cascade via FK; any project defaulting to this instance reverts to NULL (FK ON DELETE SET NULL) — the platform default, same as never having configured BYOM. */
  async remove(orgId: string, instanceId: string): Promise<void> {
    await this.requireOwnedRow(orgId, instanceId);
    await this.pool.query(`DELETE FROM llm_provider_configs WHERE id = $1`, [instanceId]);
  }

  async listGrants(orgId: string, instanceId: string): Promise<InstanceGrant[]> {
    await this.requireOwnedRow(orgId, instanceId);
    const result = await this.pool.query<{ project_id: string; role_id: string }>(
      `SELECT project_id, role_id FROM llm_instance_grants WHERE instance_id = $1`,
      [instanceId]
    );
    const byProject = new Map<string, string[]>();
    for (const row of result.rows) {
      const roleIds = byProject.get(row.project_id) ?? [];
      roleIds.push(row.role_id);
      byProject.set(row.project_id, roleIds);
    }
    return [...byProject.entries()].map(([projectId, roleIds]) => ({ projectId, roleIds }));
  }

  /** Replace-all for one (instance, project) pair. roleIds must belong to this org's role catalog — same defense-in-depth validation setRolePermissions applies to permission keys. */
  async setGrants(orgId: string, instanceId: string, projectId: string, roleIds: string[]): Promise<void> {
    await this.requireOwnedRow(orgId, instanceId);
    await this.requireOwnedProject(orgId, projectId);

    if (roleIds.length > 0) {
      const uniqueIds = [...new Set(roleIds)];
      const rolesResult = await this.pool.query<{ id: string }>(`SELECT id FROM roles WHERE org_id = $1 AND id = ANY($2::uuid[])`, [
        orgId,
        uniqueIds
      ]);
      if (rolesResult.rows.length !== uniqueIds.length) {
        throw new BadRequestException('One or more roles do not belong to this organization');
      }
    }

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`DELETE FROM llm_instance_grants WHERE instance_id = $1 AND project_id = $2`, [instanceId, projectId]);
      if (roleIds.length > 0) {
        const values: unknown[] = [];
        const rows = roleIds
          .map((roleId, i) => {
            values.push(instanceId, projectId, roleId);
            return `($${i * 3 + 1}, $${i * 3 + 2}, $${i * 3 + 3})`;
          })
          .join(', ');
        await client.query(`INSERT INTO llm_instance_grants (instance_id, project_id, role_id) VALUES ${rows}`, values);
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /** Refuses to default to an instance with no grant row for this project — a project can never default to something nobody in it can actually use. Pass null to clear the default. */
  async setProjectDefault(orgId: string, projectId: string, instanceId: string | null): Promise<void> {
    await this.requireOwnedProject(orgId, projectId);

    if (instanceId) {
      await this.requireOwnedRow(orgId, instanceId);
      const grantResult = await this.pool.query(`SELECT 1 FROM llm_instance_grants WHERE instance_id = $1 AND project_id = $2 LIMIT 1`, [
        instanceId,
        projectId
      ]);
      if (grantResult.rows.length === 0) {
        throw new BadRequestException('Grant this instance to at least one role in this project before making it the default');
      }
    }

    await this.pool.query(`UPDATE projects SET default_llm_instance_id = $2, updated_at = now() WHERE id = $1`, [projectId, instanceId]);
  }

  /**
   * Self-serve resolver: what can THIS user pick from in THIS project's
   * chat, and which one (if any, and if still accessible) is the
   * project's default. Access is role-based, not permission-based —
   * RoleService.getEffectiveRoleIds is the same org-role/direct-project-
   * role/team-granted-role union PermissionsGuard already computes for
   * ordinary permission checks, just stopped one step short of the
   * permission-key flatten.
   */
  async resolveAccessibleInstances(userId: string, projectId: string): Promise<AccessibleInstances> {
    const projectResult = await this.pool.query<{ org_id: string; default_llm_instance_id: string | null }>(
      `SELECT org_id, default_llm_instance_id FROM projects WHERE id = $1`,
      [projectId]
    );
    const project = projectResult.rows[0];
    if (!project) {
      return { instances: [], defaultInstanceId: null };
    }

    const roleIds = await this.roleService.getEffectiveRoleIds(userId, { orgId: project.org_id, projectId });
    if (roleIds.size === 0) {
      return { instances: [], defaultInstanceId: null };
    }

    const result = await this.pool.query<LlmInstanceRow>(
      `SELECT DISTINCT c.id, c.org_id, c.label, c.provider, c.model, c.api_key_encrypted, c.base_url
         FROM llm_instance_grants g
         JOIN llm_provider_configs c ON c.id = g.instance_id
        WHERE g.project_id = $1 AND g.role_id = ANY($2::uuid[])`,
      [projectId, [...roleIds]]
    );

    const instances = result.rows.map(toSummary);
    const defaultAccessible = instances.some((i) => i.id === project.default_llm_instance_id);
    return { instances, defaultInstanceId: defaultAccessible ? project.default_llm_instance_id : null };
  }

  /**
   * The runtime path RetrievalService consults per-query. `instanceId`
   * given means the caller explicitly picked one in the chat UI — must be
   * among what resolveAccessibleInstances returns them, else
   * ForbiddenException. Omitted means "use the project's default" — still
   * re-checked against the caller's current access (a grant revoked after
   * a default was set shouldn't silently keep working), and undefined
   * (not thrown) when there's no usable default, same as an org that
   * never configured BYOM at all.
   */
  async resolveForProject(projectId: string, userId: string, instanceId?: string): Promise<ProviderConfig | undefined> {
    const { instances, defaultInstanceId } = await this.resolveAccessibleInstances(userId, projectId);

    if (instanceId && !instances.some((i) => i.id === instanceId)) {
      throw new ForbiddenException('You do not have access to this AI model instance in this project');
    }

    const resolvedId = instanceId ?? defaultInstanceId ?? undefined;
    if (!resolvedId) {
      return undefined;
    }

    const row = await this.getRowById(resolvedId);
    return row ? this.toProviderConfig(row) : undefined;
  }
}
