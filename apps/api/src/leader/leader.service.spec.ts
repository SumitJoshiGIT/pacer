import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { LeaderService } from './leader.service';
import { PG_POOL } from '../database/database.module';
import { SHARED_BILLING } from '../billing/shared-billing.provider';
import { RoleService } from '../role/role.service';
import { RetrievalService } from '../retrieval/retrieval.service';
import { NotificationService } from '../notification/notification.service';
import { SlackService } from '../slack/slack.service';
import { TaskService } from '../task/task.service';

const clarificationRow = {
  id: 'req-1',
  project_id: 'proj-1',
  leader_instance_id: 'leader-inst',
  target_instance_id: null,
  target_user_id: null,
  subject_task_id: null,
  question: 'What is the status of the auth flow?',
  status: 'pending',
  answer: null,
  created_at: '2026-09-02T00:00:00.000Z',
  answered_at: null
};

describe('LeaderService', () => {
  let service: LeaderService;
  const query = jest.fn();
  const recordUsage = jest.fn();
  const getEffectiveRoleIds = jest.fn();
  const synthesize = jest.fn();
  const create = jest.fn();
  const sendDirectMessage = jest.fn();
  const findOne = jest.fn();

  beforeEach(async () => {
    jest.resetAllMocks();
    sendDirectMessage.mockResolvedValue({ ok: true });

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        LeaderService,
        { provide: PG_POOL, useValue: { query } },
        { provide: SHARED_BILLING, useValue: { recordUsage } },
        { provide: RoleService, useValue: { getEffectiveRoleIds } },
        { provide: RetrievalService, useValue: { synthesize } },
        { provide: NotificationService, useValue: { create } },
        { provide: SlackService, useValue: { sendDirectMessage } },
        { provide: TaskService, useValue: { findOne } }
      ]
    }).compile();

    service = module.get<LeaderService>(LeaderService);
  });

  describe('setLeaderInstance', () => {
    it('404s when the project does not exist', async () => {
      query.mockResolvedValueOnce({ rows: [] }); // getOrgId
      await expect(service.setLeaderInstance('proj-1', 'inst-1')).rejects.toThrow(NotFoundException);
    });

    it('rejects an instance with no grant row for this project', async () => {
      query.mockResolvedValueOnce({ rows: [{ org_id: 'org-1' }] }); // getOrgId
      query.mockResolvedValueOnce({ rows: [] }); // grant lookup — none

      await expect(service.setLeaderInstance('proj-1', 'inst-1')).rejects.toThrow(BadRequestException);
    });

    it('sets the leader once a grant exists', async () => {
      query.mockResolvedValueOnce({ rows: [{ org_id: 'org-1' }] });
      query.mockResolvedValueOnce({ rows: [{ '?column?': 1 }] }); // grant exists
      query.mockResolvedValueOnce({ rows: [] }); // UPDATE

      const result = await service.setLeaderInstance('proj-1', 'inst-1');

      expect(query.mock.calls[2][0]).toContain('UPDATE projects');
      expect(query.mock.calls[2][1]).toEqual(['proj-1', 'inst-1']);
      expect(result).toEqual({ projectId: 'proj-1', leaderInstanceId: 'inst-1' });
    });

    it('clears the leader with null, skipping the grant check entirely', async () => {
      query.mockResolvedValueOnce({ rows: [{ org_id: 'org-1' }] });
      query.mockResolvedValueOnce({ rows: [] }); // UPDATE

      await service.setLeaderInstance('proj-1', null);

      expect(query).toHaveBeenCalledTimes(2);
    });
  });

  describe('getLeaderInstance', () => {
    it('404s when the project does not exist', async () => {
      query.mockResolvedValueOnce({ rows: [] });
      await expect(service.getLeaderInstance('proj-1')).rejects.toThrow(NotFoundException);
    });

    it('returns the current leader instance id', async () => {
      query.mockResolvedValueOnce({ rows: [{ leader_llm_instance_id: 'inst-1' }] });
      await expect(service.getLeaderInstance('proj-1')).resolves.toEqual({ projectId: 'proj-1', leaderInstanceId: 'inst-1' });
    });
  });

  describe('createClarificationRequest', () => {
    it('rejects when the project has no leader designated', async () => {
      query.mockResolvedValueOnce({ rows: [{ org_id: 'org-1' }] }); // getOrgId
      query.mockResolvedValueOnce({ rows: [{ leader_llm_instance_id: null }] });

      await expect(
        service.createClarificationRequest('proj-1', { targetUserId: 'u1', question: 'q' } as never, 'actor-1')
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects when neither target is given', async () => {
      query.mockResolvedValueOnce({ rows: [{ org_id: 'org-1' }] });
      query.mockResolvedValueOnce({ rows: [{ leader_llm_instance_id: 'leader-inst' }] });

      await expect(service.createClarificationRequest('proj-1', { question: 'q' } as never, 'actor-1')).rejects.toThrow(
        BadRequestException
      );
    });

    it('rejects when both targets are given', async () => {
      query.mockResolvedValueOnce({ rows: [{ org_id: 'org-1' }] });
      query.mockResolvedValueOnce({ rows: [{ leader_llm_instance_id: 'leader-inst' }] });

      await expect(
        service.createClarificationRequest(
          'proj-1',
          { targetInstanceId: 'inst-1', targetUserId: 'u1', question: 'q' } as never,
          'actor-1'
        )
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects a subjectTaskId that belongs to a different project', async () => {
      query.mockResolvedValueOnce({ rows: [{ org_id: 'org-1' }] });
      query.mockResolvedValueOnce({ rows: [{ leader_llm_instance_id: 'leader-inst' }] });
      findOne.mockResolvedValueOnce({ id: 'task-1', projectId: 'other-proj' });

      await expect(
        service.createClarificationRequest(
          'proj-1',
          { targetUserId: 'u1', subjectTaskId: 'task-1', question: 'q' } as never,
          'actor-1'
        )
      ).rejects.toThrow(BadRequestException);
    });

    describe('targeting a follower instance', () => {
      it('rejects an instance with no grant on this project (not a real follower)', async () => {
        query.mockResolvedValueOnce({ rows: [{ org_id: 'org-1' }] });
        query.mockResolvedValueOnce({ rows: [{ leader_llm_instance_id: 'leader-inst' }] });
        query.mockResolvedValueOnce({ rows: [] }); // grant lookup — none

        await expect(
          service.createClarificationRequest(
            'proj-1',
            { targetInstanceId: 'inst-follower', question: 'status?' } as never,
            'actor-1'
          )
        ).rejects.toThrow(BadRequestException);
      });

      it('creates, synthesizes via the follower instance, records usage, and marks answered', async () => {
        query.mockResolvedValueOnce({ rows: [{ org_id: 'org-1' }] });
        query.mockResolvedValueOnce({ rows: [{ leader_llm_instance_id: 'leader-inst' }] });
        query.mockResolvedValueOnce({ rows: [{ '?column?': 1 }] }); // grant exists
        query.mockResolvedValueOnce({ rows: [{ ...clarificationRow, target_instance_id: 'inst-follower' }] }); // INSERT
        async function* stream() {
          yield 'The auth flow is ';
          yield 'in progress.';
        }
        synthesize.mockResolvedValueOnce({
          synthesized: true,
          stream: stream(),
          citations: [],
          usage: Promise.resolve({ inputTokens: 10, outputTokens: 5 }),
          provider: 'claude'
        });
        query.mockResolvedValueOnce({
          rows: [{ ...clarificationRow, target_instance_id: 'inst-follower', status: 'answered', answer: 'The auth flow is in progress.' }]
        }); // UPDATE

        const result = await service.createClarificationRequest(
          'proj-1',
          { targetInstanceId: 'inst-follower', question: 'status?' } as never,
          'actor-1'
        );

        expect(synthesize).toHaveBeenCalledWith('status?', { text: expect.stringContaining('coordination question'), citations: [] }, 'proj-1', 'actor-1', 'inst-follower');
        expect(recordUsage).toHaveBeenCalledWith(expect.anything(), {
          projectId: 'proj-1',
          provider: 'claude',
          inputTokens: 10,
          outputTokens: 5
        });
        expect(result.status).toBe('answered');
        expect(result.answer).toBe('The auth flow is in progress.');
      });

      it('rejects when synthesis degrades (no provider reachable)', async () => {
        query.mockResolvedValueOnce({ rows: [{ org_id: 'org-1' }] });
        query.mockResolvedValueOnce({ rows: [{ leader_llm_instance_id: 'leader-inst' }] });
        query.mockResolvedValueOnce({ rows: [{ '?column?': 1 }] });
        query.mockResolvedValueOnce({ rows: [clarificationRow] }); // INSERT
        synthesize.mockResolvedValueOnce({ synthesized: false, context: '', citations: [] });
        query.mockResolvedValueOnce({ rows: [] }); // UPDATE ... 'expired'

        await expect(
          service.createClarificationRequest('proj-1', { targetInstanceId: 'inst-follower', question: 'status?' } as never, 'actor-1')
        ).rejects.toThrow(BadRequestException);
      });
    });

    describe('targeting a human', () => {
      it('rejects a user with no effective access to this project', async () => {
        query.mockResolvedValueOnce({ rows: [{ org_id: 'org-1' }] });
        query.mockResolvedValueOnce({ rows: [{ leader_llm_instance_id: 'leader-inst' }] });
        getEffectiveRoleIds.mockResolvedValueOnce(new Set());

        await expect(
          service.createClarificationRequest('proj-1', { targetUserId: 'u-outsider', question: 'status?' } as never, 'actor-1')
        ).rejects.toThrow(BadRequestException);
      });

      it('creates the request, sends an in-app notification, and attempts a Slack DM', async () => {
        query.mockResolvedValueOnce({ rows: [{ org_id: 'org-1' }] });
        query.mockResolvedValueOnce({ rows: [{ leader_llm_instance_id: 'leader-inst' }] });
        getEffectiveRoleIds.mockResolvedValueOnce(new Set(['role-1']));
        query.mockResolvedValueOnce({ rows: [{ ...clarificationRow, target_user_id: 'u1' }] }); // INSERT

        const result = await service.createClarificationRequest(
          'proj-1',
          { targetUserId: 'u1', question: 'status?' } as never,
          'actor-1'
        );

        expect(create).toHaveBeenCalledWith({
          orgId: 'org-1',
          userId: 'u1',
          type: 'leader_clarification',
          title: 'Leader clarification request',
          message: 'status?'
        });
        expect(sendDirectMessage).toHaveBeenCalledWith('org-1', 'u1', expect.stringContaining('status?'));
        expect(result.status).toBe('pending');
      });

      it('still succeeds when the Slack DM cannot be delivered (best-effort, not load-bearing)', async () => {
        query.mockResolvedValueOnce({ rows: [{ org_id: 'org-1' }] });
        query.mockResolvedValueOnce({ rows: [{ leader_llm_instance_id: 'leader-inst' }] });
        getEffectiveRoleIds.mockResolvedValueOnce(new Set(['role-1']));
        query.mockResolvedValueOnce({ rows: [{ ...clarificationRow, target_user_id: 'u1' }] });
        sendDirectMessage.mockResolvedValueOnce({ ok: false });

        await expect(
          service.createClarificationRequest('proj-1', { targetUserId: 'u1', question: 'status?' } as never, 'actor-1')
        ).resolves.toMatchObject({ status: 'pending' });
      });
    });
  });

  describe('answerClarificationRequest', () => {
    it('404s when the request does not exist', async () => {
      query.mockResolvedValueOnce({ rows: [] });
      await expect(service.answerClarificationRequest('req-1', 'answer', 'u1')).rejects.toThrow(NotFoundException);
    });

    it('rejects when the acting user is not the request target', async () => {
      query.mockResolvedValueOnce({ rows: [{ ...clarificationRow, target_user_id: 'u1' }] });
      await expect(service.answerClarificationRequest('req-1', 'answer', 'u-someone-else')).rejects.toThrow(ForbiddenException);
    });

    it('rejects a request that is not pending', async () => {
      query.mockResolvedValueOnce({ rows: [{ ...clarificationRow, target_user_id: 'u1', status: 'answered' }] });
      await expect(service.answerClarificationRequest('req-1', 'answer', 'u1')).rejects.toThrow(BadRequestException);
    });

    it('records the answer and marks the request answered', async () => {
      query.mockResolvedValueOnce({ rows: [{ ...clarificationRow, target_user_id: 'u1' }] });
      query.mockResolvedValueOnce({
        rows: [{ ...clarificationRow, target_user_id: 'u1', status: 'answered', answer: 'Done by Friday' }]
      });

      const result = await service.answerClarificationRequest('req-1', 'Done by Friday', 'u1');

      expect(query.mock.calls[1][1]).toEqual(['req-1', 'Done by Friday']);
      expect(result.status).toBe('answered');
      expect(result.answer).toBe('Done by Friday');
    });
  });
});
