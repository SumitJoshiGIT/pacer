// jwt-auth.guard.ts (imported for JwtAuthGuard) pulls in better-auth.instance.ts,
// which imports the `better-auth` package — ESM-only, unparseable by Jest's
// default CJS transform. Same fix as retrieval.controller.spec.ts.
jest.mock('../auth/better-auth.instance', () => ({
  jwksUrl: 'https://example.com/api/v1/auth/jwks'
}));

import { LlmConfigController } from './llm-config.controller';
import { LlmConfigService } from './llm-config.service';

describe('LlmConfigController', () => {
  const listForOrg = jest.fn();
  const listSupportedProviders = jest.fn();
  const create = jest.fn();
  const update = jest.fn();
  const remove = jest.fn();
  const listGrants = jest.fn();
  const setGrants = jest.fn();
  let controller: LlmConfigController;

  beforeEach(() => {
    jest.resetAllMocks();
    controller = new LlmConfigController({
      listForOrg,
      listSupportedProviders,
      create,
      update,
      remove,
      listGrants,
      setGrants
    } as unknown as LlmConfigService);
  });

  it('list returns the org instances alongside the supported-provider catalog', async () => {
    listForOrg.mockResolvedValue([{ id: 'inst-1', label: 'Team key', provider: 'claude', model: null, baseUrl: null, hasApiKey: true }]);
    listSupportedProviders.mockReturnValue([{ id: 'claude', label: 'Claude (Anthropic)', requiresApiKey: true, requiresBaseUrl: false }]);

    const result = await controller.list('org-1');

    expect(listForOrg).toHaveBeenCalledWith('org-1');
    expect(result).toEqual({
      instances: [{ id: 'inst-1', label: 'Team key', provider: 'claude', model: null, baseUrl: null, hasApiKey: true }],
      supportedProviders: [{ id: 'claude', label: 'Claude (Anthropic)', requiresApiKey: true, requiresBaseUrl: false }]
    });
  });

  it('create delegates to the service', async () => {
    create.mockResolvedValue({ id: 'inst-1', label: 'Team key', provider: 'ollama', model: null, baseUrl: 'http://localhost:11434', hasApiKey: false });

    const result = await controller.create('org-1', { label: 'Team key', provider: 'ollama', baseUrl: 'http://localhost:11434' } as never);

    expect(create).toHaveBeenCalledWith('org-1', { label: 'Team key', provider: 'ollama', baseUrl: 'http://localhost:11434' });
    expect(result).toEqual({ id: 'inst-1', label: 'Team key', provider: 'ollama', model: null, baseUrl: 'http://localhost:11434', hasApiKey: false });
  });

  it('update delegates to the service', async () => {
    update.mockResolvedValue({ id: 'inst-1', label: 'New label', provider: 'ollama', model: null, baseUrl: 'http://localhost:11434', hasApiKey: false });

    const result = await controller.update('org-1', 'inst-1', { label: 'New label' } as never);

    expect(update).toHaveBeenCalledWith('org-1', 'inst-1', { label: 'New label' });
    expect(result).toEqual({ id: 'inst-1', label: 'New label', provider: 'ollama', model: null, baseUrl: 'http://localhost:11434', hasApiKey: false });
  });

  it('remove deletes the instance and reports success', async () => {
    remove.mockResolvedValue(undefined);

    await expect(controller.remove('org-1', 'inst-1')).resolves.toEqual({ removed: true });
    expect(remove).toHaveBeenCalledWith('org-1', 'inst-1');
  });

  it('listGrants delegates to the service', async () => {
    listGrants.mockResolvedValue([{ projectId: 'proj-1', roleIds: ['role-1'] }]);

    const result = await controller.listGrants('org-1', 'inst-1');

    expect(listGrants).toHaveBeenCalledWith('org-1', 'inst-1');
    expect(result).toEqual([{ projectId: 'proj-1', roleIds: ['role-1'] }]);
  });

  it('setGrants delegates to the service and echoes the roleIds', async () => {
    setGrants.mockResolvedValue(undefined);

    const result = await controller.setGrants('org-1', 'inst-1', 'proj-1', { roleIds: ['role-1', 'role-2'] });

    expect(setGrants).toHaveBeenCalledWith('org-1', 'inst-1', 'proj-1', ['role-1', 'role-2']);
    expect(result).toEqual({ roleIds: ['role-1', 'role-2'] });
  });
});
