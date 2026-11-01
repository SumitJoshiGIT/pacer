import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { LlmConfigService } from './llm-config.service';
import { PG_POOL } from '../database/database.module';
import { RoleService } from '../role/role.service';
import { SHARED_CRYPTO } from '../common/shared-crypto.provider';
import { SHARED_LLM_CATALOG } from './shared-llm-catalog.provider';

const assertSafeBaseUrl = jest.fn();

const SUPPORTED_PROVIDERS = [
  { id: 'claude', label: 'Claude (Anthropic)', requiresApiKey: true, requiresBaseUrl: false },
  { id: 'gemini', label: 'Gemini (Google)', requiresApiKey: true, requiresBaseUrl: false },
  { id: 'openai', label: 'OpenAI', requiresApiKey: true, requiresBaseUrl: false },
  { id: 'deepseek', label: 'DeepSeek', requiresApiKey: true, requiresBaseUrl: false },
  { id: 'ollama', label: 'Ollama (self-hosted)', requiresApiKey: false, requiresBaseUrl: true }
];

const instanceRow = {
  id: 'inst-1',
  org_id: 'org-1',
  label: 'Team key',
  provider: 'claude',
  model: 'claude-opus-5',
  api_key_encrypted: 'encrypted(sk-real)',
  base_url: null
};

describe('LlmConfigService', () => {
  let service: LlmConfigService;
  const query = jest.fn();
  const connect = jest.fn();
  const clientQuery = jest.fn();
  const encrypt = jest.fn((v: string) => `encrypted(${v})`);
  const decrypt = jest.fn((v: string) => v.replace(/^encrypted\(|\)$/g, ''));
  const getEffectiveRoleIds = jest.fn();

  beforeEach(async () => {
    jest.resetAllMocks();
    encrypt.mockImplementation((v: string) => `encrypted(${v})`);
    decrypt.mockImplementation((v: string) => v.replace(/^encrypted\(|\)$/g, ''));
    connect.mockResolvedValue({ query: clientQuery, release: jest.fn() });

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        LlmConfigService,
        { provide: PG_POOL, useValue: { query, connect } },
        { provide: SHARED_CRYPTO, useValue: { encrypt, decrypt } },
        { provide: SHARED_LLM_CATALOG, useValue: { supportedProviders: SUPPORTED_PROVIDERS, assertSafeBaseUrl: async (url: string) => assertSafeBaseUrl(url) } },
        { provide: RoleService, useValue: { getEffectiveRoleIds } }
      ]
    }).compile();

    service = module.get<LlmConfigService>(LlmConfigService);
  });

  describe('listForOrg', () => {
    it('maps every instance row, never surfacing the decrypted key', async () => {
      query.mockResolvedValueOnce({ rows: [instanceRow] });

      const result = await service.listForOrg('org-1');

      expect(result).toEqual([
        { id: 'inst-1', label: 'Team key', provider: 'claude', model: 'claude-opus-5', baseUrl: null, hasApiKey: true }
      ]);
      expect(decrypt).not.toHaveBeenCalled();
    });
  });

  describe('create', () => {
    it('rejects an unsupported provider', async () => {
      await expect(service.create('org-1', { label: 'x', provider: 'unknown' } as never)).rejects.toThrow(BadRequestException);
    });

    it('requires an API key for a provider that needs one', async () => {
      await expect(service.create('org-1', { label: 'x', provider: 'claude' } as never)).rejects.toThrow(BadRequestException);
    });

    it('requires a base URL for ollama', async () => {
      await expect(service.create('org-1', { label: 'x', provider: 'ollama' } as never)).rejects.toThrow(BadRequestException);
    });

    it('encrypts and stores a fresh instance', async () => {
      query.mockResolvedValueOnce({ rows: [instanceRow] });

      const result = await service.create('org-1', { label: 'Team key', provider: 'claude', apiKey: 'sk-real' } as never);

      expect(encrypt).toHaveBeenCalledWith('sk-real');
      expect(query.mock.calls[0][0]).toContain('INSERT INTO llm_provider_configs');
      expect(query.mock.calls[0][1]).toEqual(['org-1', 'Team key', 'claude', null, 'encrypted(sk-real)', null]);
      expect(result).toEqual({ id: 'inst-1', label: 'Team key', provider: 'claude', model: 'claude-opus-5', baseUrl: null, hasApiKey: true });
    });

    it('allows ollama with no API key when a base URL is supplied', async () => {
      query.mockResolvedValueOnce({ rows: [{ ...instanceRow, provider: 'ollama', api_key_encrypted: null, base_url: 'http://localhost:11434' }] });

      const result = await service.create('org-1', { label: 'Local', provider: 'ollama', baseUrl: 'http://localhost:11434' } as never);

      expect(encrypt).not.toHaveBeenCalled();
      expect(result.hasApiKey).toBe(false);
    });
  });

  describe('base URL safety', () => {
    it('refuses an internal address on create, with the reason', async () => {
      assertSafeBaseUrl.mockRejectedValueOnce(new Error('Base URL must point to a public address'));
      await expect(service.create('org-1', { label: 'x', provider: 'ollama', baseUrl: 'https://169.254.169.254' } as never)).rejects.toThrow('public address');
      expect(query).not.toHaveBeenCalled();
    });

    it('refuses to repoint a stored key at a new URL unless the key is re-entered', async () => {
      query.mockResolvedValueOnce({ rows: [{ ...instanceRow, provider: 'ollama', api_key_encrypted: 'enc', base_url: 'https://a.example.com' }] });
      await expect(service.update('org-1', 'inst-1', { baseUrl: 'https://evil.example.com' })).rejects.toThrow('Re-enter the API key');
    });

    it('allows the URL change when the key comes with it', async () => {
      const row = { ...instanceRow, provider: 'ollama', api_key_encrypted: 'enc', base_url: 'https://a.example.com' };
      query.mockResolvedValueOnce({ rows: [row] }).mockResolvedValueOnce({ rows: [{ ...row, base_url: 'https://b.example.com' }] });
      await expect(service.update('org-1', 'inst-1', { baseUrl: 'https://b.example.com', apiKey: 'new' })).resolves.toBeDefined();
    });
  });

  describe('update', () => {
    it('404s when the instance does not belong to this org', async () => {
      query.mockResolvedValueOnce({ rows: [{ ...instanceRow, org_id: 'org-2' }] });
      await expect(service.update('org-1', 'inst-1', { label: 'New' } as never)).rejects.toThrow(NotFoundException);
    });

    it('leaves the stored key untouched when apiKey is omitted', async () => {
      query.mockResolvedValueOnce({ rows: [instanceRow] }); // requireOwnedRow
      query.mockResolvedValueOnce({ rows: [instanceRow] }); // UPDATE ... RETURNING

      await service.update('org-1', 'inst-1', { label: 'New label' } as never);

      expect(encrypt).not.toHaveBeenCalled();
      expect(query.mock.calls[1][1]).toEqual(['inst-1', 'New label', 'claude-opus-5', 'encrypted(sk-real)', null]);
    });

    it('re-encrypts when a new apiKey is supplied', async () => {
      query.mockResolvedValueOnce({ rows: [instanceRow] });
      query.mockResolvedValueOnce({ rows: [instanceRow] });

      await service.update('org-1', 'inst-1', { apiKey: 'sk-new' } as never);

      expect(encrypt).toHaveBeenCalledWith('sk-new');
      expect(query.mock.calls[1][1]).toEqual(['inst-1', 'Team key', 'claude-opus-5', 'encrypted(sk-new)', null]);
    });

    it('rejects clearing the base URL for an ollama instance', async () => {
      query.mockResolvedValueOnce({ rows: [{ ...instanceRow, provider: 'ollama', base_url: 'http://localhost:11434' }] });
      await expect(service.update('org-1', 'inst-1', { baseUrl: '' } as never)).rejects.toThrow(BadRequestException);
    });
  });

  describe('remove', () => {
    it('404s when the instance does not belong to this org', async () => {
      query.mockResolvedValueOnce({ rows: [] });
      await expect(service.remove('org-1', 'inst-1')).rejects.toThrow(NotFoundException);
    });

    it('deletes the instance row', async () => {
      query.mockResolvedValueOnce({ rows: [instanceRow] }); // requireOwnedRow
      query.mockResolvedValueOnce({ rows: [] }); // DELETE

      await service.remove('org-1', 'inst-1');

      expect(query.mock.calls[1][0]).toContain('DELETE FROM llm_provider_configs');
      expect(query.mock.calls[1][1]).toEqual(['inst-1']);
    });
  });

  describe('listGrants', () => {
    it('groups grant rows by project', async () => {
      query.mockResolvedValueOnce({ rows: [instanceRow] }); // requireOwnedRow
      query.mockResolvedValueOnce({
        rows: [
          { project_id: 'proj-1', role_id: 'role-1' },
          { project_id: 'proj-1', role_id: 'role-2' },
          { project_id: 'proj-2', role_id: 'role-3' }
        ]
      });

      const result = await service.listGrants('org-1', 'inst-1');

      expect(result).toEqual([
        { projectId: 'proj-1', roleIds: ['role-1', 'role-2'] },
        { projectId: 'proj-2', roleIds: ['role-3'] }
      ]);
    });
  });

  describe('setGrants', () => {
    it('404s when the project does not belong to this org', async () => {
      query.mockResolvedValueOnce({ rows: [instanceRow] }); // requireOwnedRow
      query.mockResolvedValueOnce({ rows: [{ org_id: 'org-2' }] }); // requireOwnedProject
      await expect(service.setGrants('org-1', 'inst-1', 'proj-1', ['role-1'])).rejects.toThrow(NotFoundException);
    });

    it('rejects a role that does not belong to this org', async () => {
      query.mockResolvedValueOnce({ rows: [instanceRow] });
      query.mockResolvedValueOnce({ rows: [{ org_id: 'org-1' }] });
      query.mockResolvedValueOnce({ rows: [] }); // roles lookup finds nothing

      await expect(service.setGrants('org-1', 'inst-1', 'proj-1', ['role-1'])).rejects.toThrow(BadRequestException);
    });

    it('replaces the grant set inside a transaction', async () => {
      query.mockResolvedValueOnce({ rows: [instanceRow] });
      query.mockResolvedValueOnce({ rows: [{ org_id: 'org-1' }] });
      query.mockResolvedValueOnce({ rows: [{ id: 'role-1' }, { id: 'role-2' }] }); // roles lookup
      clientQuery.mockResolvedValue({ rows: [] });

      await service.setGrants('org-1', 'inst-1', 'proj-1', ['role-1', 'role-2']);

      expect(clientQuery).toHaveBeenCalledWith('BEGIN');
      expect(clientQuery).toHaveBeenCalledWith(expect.stringContaining('DELETE FROM llm_instance_grants'), ['inst-1', 'proj-1']);
      expect(clientQuery).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO llm_instance_grants'), ['inst-1', 'proj-1', 'role-1', 'inst-1', 'proj-1', 'role-2']);
      expect(clientQuery).toHaveBeenCalledWith('COMMIT');
    });

    it('an empty roleIds array just revokes, with no INSERT and no roles lookup', async () => {
      query.mockResolvedValueOnce({ rows: [instanceRow] });
      query.mockResolvedValueOnce({ rows: [{ org_id: 'org-1' }] });
      clientQuery.mockResolvedValue({ rows: [] });

      await service.setGrants('org-1', 'inst-1', 'proj-1', []);

      expect(query).toHaveBeenCalledTimes(2); // no roles-lookup query
      expect(clientQuery).not.toHaveBeenCalledWith(expect.stringContaining('INSERT'), expect.anything());
    });
  });

  describe('setProjectDefault', () => {
    it('404s when the project does not belong to this org', async () => {
      query.mockResolvedValueOnce({ rows: [{ org_id: 'org-2' }] });
      await expect(service.setProjectDefault('org-1', 'proj-1', 'inst-1')).rejects.toThrow(NotFoundException);
    });

    it('rejects an instance with no grant row for this project', async () => {
      query.mockResolvedValueOnce({ rows: [{ org_id: 'org-1' }] }); // requireOwnedProject
      query.mockResolvedValueOnce({ rows: [instanceRow] }); // requireOwnedRow
      query.mockResolvedValueOnce({ rows: [] }); // grant lookup — none

      await expect(service.setProjectDefault('org-1', 'proj-1', 'inst-1')).rejects.toThrow(BadRequestException);
    });

    it('sets the default once a grant exists', async () => {
      query.mockResolvedValueOnce({ rows: [{ org_id: 'org-1' }] });
      query.mockResolvedValueOnce({ rows: [instanceRow] });
      query.mockResolvedValueOnce({ rows: [{ '?column?': 1 }] }); // grant exists
      query.mockResolvedValueOnce({ rows: [] }); // UPDATE projects

      await service.setProjectDefault('org-1', 'proj-1', 'inst-1');

      expect(query.mock.calls[3][0]).toContain('UPDATE projects');
      expect(query.mock.calls[3][1]).toEqual(['proj-1', 'inst-1']);
    });

    it('clears the default with null, skipping the grant check entirely', async () => {
      query.mockResolvedValueOnce({ rows: [{ org_id: 'org-1' }] });
      query.mockResolvedValueOnce({ rows: [] }); // UPDATE projects

      await service.setProjectDefault('org-1', 'proj-1', null);

      expect(query).toHaveBeenCalledTimes(2);
      expect(query.mock.calls[1][1]).toEqual(['proj-1', null]);
    });
  });

  describe('resolveAccessibleInstances', () => {
    it('returns empty when the project does not exist', async () => {
      query.mockResolvedValueOnce({ rows: [] });
      await expect(service.resolveAccessibleInstances('u1', 'proj-1')).resolves.toEqual({ instances: [], defaultInstanceId: null });
      expect(getEffectiveRoleIds).not.toHaveBeenCalled();
    });

    it('returns empty when the user holds no roles at all in this project', async () => {
      query.mockResolvedValueOnce({ rows: [{ org_id: 'org-1', default_llm_instance_id: null }] });
      getEffectiveRoleIds.mockResolvedValue(new Set());

      await expect(service.resolveAccessibleInstances('u1', 'proj-1')).resolves.toEqual({ instances: [], defaultInstanceId: null });
    });

    it('returns granted instances and the default when it is among them', async () => {
      query.mockResolvedValueOnce({ rows: [{ org_id: 'org-1', default_llm_instance_id: 'inst-1' }] });
      getEffectiveRoleIds.mockResolvedValue(new Set(['role-1']));
      query.mockResolvedValueOnce({ rows: [instanceRow] });

      const result = await service.resolveAccessibleInstances('u1', 'proj-1');

      expect(getEffectiveRoleIds).toHaveBeenCalledWith('u1', { orgId: 'org-1', projectId: 'proj-1' });
      expect(result.instances).toEqual([{ id: 'inst-1', label: 'Team key', provider: 'claude', model: 'claude-opus-5', baseUrl: null, hasApiKey: true }]);
      expect(result.defaultInstanceId).toBe('inst-1');
    });

    it('nulls out the default when it is not among the accessible instances (grant revoked since it was set)', async () => {
      query.mockResolvedValueOnce({ rows: [{ org_id: 'org-1', default_llm_instance_id: 'inst-stale' }] });
      getEffectiveRoleIds.mockResolvedValue(new Set(['role-1']));
      query.mockResolvedValueOnce({ rows: [instanceRow] }); // only inst-1 is actually granted

      const result = await service.resolveAccessibleInstances('u1', 'proj-1');

      expect(result.defaultInstanceId).toBeNull();
    });
  });

  describe('resolveForProject', () => {
    it('returns undefined when there is no accessible default and no explicit instanceId', async () => {
      query.mockResolvedValueOnce({ rows: [{ org_id: 'org-1', default_llm_instance_id: null }] });
      getEffectiveRoleIds.mockResolvedValue(new Set());

      await expect(service.resolveForProject('proj-1', 'u1')).resolves.toBeUndefined();
    });

    it('throws Forbidden when an explicit instanceId is not among the accessible instances', async () => {
      query.mockResolvedValueOnce({ rows: [{ org_id: 'org-1', default_llm_instance_id: null }] });
      getEffectiveRoleIds.mockResolvedValue(new Set(['role-1']));
      query.mockResolvedValueOnce({ rows: [] }); // no grants at all

      await expect(service.resolveForProject('proj-1', 'u1', 'inst-not-granted')).rejects.toThrow(ForbiddenException);
    });

    it('resolves and decrypts an explicitly-picked, accessible instance', async () => {
      query.mockResolvedValueOnce({ rows: [{ org_id: 'org-1', default_llm_instance_id: null }] });
      getEffectiveRoleIds.mockResolvedValue(new Set(['role-1']));
      query.mockResolvedValueOnce({ rows: [instanceRow] }); // resolveAccessibleInstances' join
      query.mockResolvedValueOnce({ rows: [instanceRow] }); // getRowById

      const config = await service.resolveForProject('proj-1', 'u1', 'inst-1');

      expect(decrypt).toHaveBeenCalledWith('encrypted(sk-real)');
      expect(config).toEqual({ provider: 'claude', model: 'claude-opus-5', baseUrl: undefined, apiKey: 'sk-real' });
    });

    it('falls back to the project default when no instanceId is given', async () => {
      query.mockResolvedValueOnce({ rows: [{ org_id: 'org-1', default_llm_instance_id: 'inst-1' }] });
      getEffectiveRoleIds.mockResolvedValue(new Set(['role-1']));
      query.mockResolvedValueOnce({ rows: [instanceRow] }); // join includes inst-1
      query.mockResolvedValueOnce({ rows: [instanceRow] }); // getRowById

      const config = await service.resolveForProject('proj-1', 'u1');

      expect(config?.provider).toBe('claude');
    });
  });
});
