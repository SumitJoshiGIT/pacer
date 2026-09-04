// jwt-auth.guard.ts (imported for JwtAuthGuard) pulls in better-auth.instance.ts,
// which imports the `better-auth` package — ESM-only, unparseable by Jest's
// default CJS transform. Same fix as llm-config.controller.spec.ts.
jest.mock('../auth/better-auth.instance', () => ({
  jwksUrl: 'https://example.com/api/v1/auth/jwks'
}));

import { LeaderController } from './leader.controller';
import { LeaderService } from './leader.service';

function makeRequest(userId: string) {
  return { user: { sub: userId } } as never;
}

describe('LeaderController', () => {
  const setLeaderInstance = jest.fn();
  const getLeaderInstance = jest.fn();
  const createClarificationRequest = jest.fn();
  const listClarificationRequests = jest.fn();
  const answerClarificationRequest = jest.fn();
  let controller: LeaderController;

  beforeEach(() => {
    jest.resetAllMocks();
    controller = new LeaderController({
      setLeaderInstance,
      getLeaderInstance,
      createClarificationRequest,
      listClarificationRequests,
      answerClarificationRequest
    } as unknown as LeaderService);
  });

  it('setLeaderInstance delegates to the service', async () => {
    setLeaderInstance.mockResolvedValue({ projectId: 'proj-1', leaderInstanceId: 'inst-1' });

    const result = await controller.setLeaderInstance('proj-1', { instanceId: 'inst-1' } as never);

    expect(setLeaderInstance).toHaveBeenCalledWith('proj-1', 'inst-1');
    expect(result).toEqual({ projectId: 'proj-1', leaderInstanceId: 'inst-1' });
  });

  it('getLeaderInstance delegates to the service', async () => {
    getLeaderInstance.mockResolvedValue({ projectId: 'proj-1', leaderInstanceId: null });

    await expect(controller.getLeaderInstance('proj-1')).resolves.toEqual({ projectId: 'proj-1', leaderInstanceId: null });
  });

  it('createClarificationRequest passes the authenticated caller as actingUserId', async () => {
    createClarificationRequest.mockResolvedValue({ id: 'req-1', status: 'pending' });
    const dto = { targetUserId: 'u1', question: 'status?' } as never;

    const result = await controller.createClarificationRequest('proj-1', dto, makeRequest('actor-1'));

    expect(createClarificationRequest).toHaveBeenCalledWith('proj-1', dto, 'actor-1');
    expect(result).toEqual({ id: 'req-1', status: 'pending' });
  });

  it('listClarificationRequests forwards the optional status filter', async () => {
    listClarificationRequests.mockResolvedValue([{ id: 'req-1', status: 'answered' }]);

    const result = await controller.listClarificationRequests('proj-1', 'answered');

    expect(listClarificationRequests).toHaveBeenCalledWith('proj-1', 'answered');
    expect(result).toEqual([{ id: 'req-1', status: 'answered' }]);
  });

  it('answerClarificationRequest passes the authenticated caller as actingUserId', async () => {
    answerClarificationRequest.mockResolvedValue({ id: 'req-1', status: 'answered', answer: 'Done by Friday' });
    const dto = { answer: 'Done by Friday' } as never;

    const result = await controller.answerClarificationRequest('req-1', dto, makeRequest('u1'));

    expect(answerClarificationRequest).toHaveBeenCalledWith('req-1', 'Done by Friday', 'u1');
    expect(result).toEqual({ id: 'req-1', status: 'answered', answer: 'Done by Friday' });
  });
});
