import { Test, TestingModule } from '@nestjs/testing';
import { NotFoundException } from '@nestjs/common';
import { RetrievalService } from './retrieval.service';
import { PG_POOL } from '../database/database.module';
import { SHARED_LLM } from './shared-llm.provider';
import { SHARED_BILLING } from '../billing/shared-billing.provider';
import { LlmConfigService } from '../llm-config/llm-config.service';
import { PaymentRequiredException } from '../common/payment-required.exception';

// RetrievalService gets embedTexts/synthesizeAnswer/retrieveContext via the
// SHARED_LLM DI token rather than importing @aetherintel/shared directly —
// see shared-llm.provider.ts's own comment for why (apps/api is CommonJS,
// @aetherintel/shared is pure ESM; Jest can't execute the real dynamic
// import() that bridges them without --experimental-vm-modules). Supplying
// a fake gateway below means the real factory never runs under Jest at all.
// The actual pgvector/graph-traversal/merge-rank logic now lives in
// packages/shared/src/retrieval/__tests__/retrieve-context.test.ts — this
// file only tests RetrievalService's own thin-wrapper concerns (resolving
// projectId -> repositoryId, delegating, the NFR-3.2 synthesize() contract).
const embedTexts = jest.fn();
const synthesizeAnswer = jest.fn();
const retrieveContextMock = jest.fn();
const resolveForProject = jest.fn();
const checkQuota = jest.fn();
const recordUsage = jest.fn();

describe('RetrievalService', () => {
  let service: RetrievalService;
  const query = jest.fn();

  beforeEach(async () => {
    query.mockReset();
    embedTexts.mockReset();
    synthesizeAnswer.mockReset();
    retrieveContextMock.mockReset();
    resolveForProject.mockReset();
    resolveForProject.mockResolvedValue(undefined);
    checkQuota.mockReset();
    checkQuota.mockResolvedValue({ allowed: true });
    recordUsage.mockReset();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        RetrievalService,
        { provide: PG_POOL, useValue: { query } },
        { provide: SHARED_LLM, useValue: { embedTexts, synthesizeAnswer, retrieveContext: retrieveContextMock } },
        { provide: SHARED_BILLING, useValue: { checkQuota, recordUsage } },
        { provide: LlmConfigService, useValue: { resolveForProject } }
      ]
    }).compile();

    service = module.get<RetrievalService>(RetrievalService);
  });

  describe('retrieveContext', () => {
    it('throws NotFoundException when the project has no connected repository', async () => {
      query.mockResolvedValueOnce({ rows: [] }); // repositories lookup

      await expect(service.retrieveContext('how does auth work?', 'proj-1')).rejects.toThrow(NotFoundException);
      expect(retrieveContextMock).not.toHaveBeenCalled();
    });

    it('resolves projectId -> repositoryId, then delegates to the shared retrieveContext', async () => {
      query.mockResolvedValueOnce({ rows: [{ id: 'repo-1' }] }); // repositories
      retrieveContextMock.mockResolvedValue({ text: 'some context', citations: [{ id: 'e1', sourceType: 'comment' }] });

      const result = await service.retrieveContext('how does auth work?', 'proj-1');

      expect(retrieveContextMock).toHaveBeenCalledWith(expect.objectContaining({ query }), 'how does auth work?', 'repo-1', undefined);
      expect(result).toEqual({ text: 'some context', citations: [{ id: 'e1', sourceType: 'comment' }] });
    });

    it('forwards pinnedCitationIds through to the shared retrieveContext', async () => {
      query.mockResolvedValueOnce({ rows: [{ id: 'repo-1' }] });
      retrieveContextMock.mockResolvedValue({ text: '', citations: [] });

      await service.retrieveContext('how does auth work?', 'proj-1', ['emb-pinned']);

      expect(retrieveContextMock).toHaveBeenCalledWith(expect.objectContaining({ query }), 'how does auth work?', 'repo-1', [
        'emb-pinned'
      ]);
    });
  });

  describe('synthesize', () => {
    it('throws PaymentRequiredException before calling the LLM when the quota check disallows it', async () => {
      checkQuota.mockResolvedValue({ allowed: false, reason: 'exhausted' });

      await expect(service.synthesize('q', { text: 'ctx', citations: [] }, 'proj-1', 'user-1')).rejects.toThrow(PaymentRequiredException);
      expect(synthesizeAnswer).not.toHaveBeenCalled();
    });

    it('checks quota against the calling project', async () => {
      async function* fakeStream() {
        yield 'hi';
      }
      synthesizeAnswer.mockResolvedValue({ ok: true, stream: fakeStream(), usage: Promise.resolve({ inputTokens: 1, outputTokens: 1 }) });

      await service.synthesize('q', { text: 'ctx', citations: [] }, 'proj-1', 'user-1');

      expect(checkQuota).toHaveBeenCalledWith(expect.anything(), 'proj-1');
    });

    it('returns the raw context unsynthesized on LLM failure (NFR-3.2)', async () => {
      synthesizeAnswer.mockResolvedValue({ ok: false, reason: 'llm_unavailable' });

      const result = await service.synthesize(
        'q',
        { text: 'raw context', citations: [{ id: 'e1', sourceType: 'comment' }] },
        'proj-1',
        'user-1'
      );

      expect(result).toEqual({ synthesized: false, context: 'raw context', citations: [{ id: 'e1', sourceType: 'comment' }] });
    });

    it('returns the stream, citations, usage, and the default provider label on success', async () => {
      async function* fakeStream() {
        yield 'hello';
      }
      synthesizeAnswer.mockResolvedValue({ ok: true, stream: fakeStream(), usage: Promise.resolve({ inputTokens: 5, outputTokens: 2 }) });

      const result = await service.synthesize('q', { text: 'ctx', citations: [] }, 'proj-1', 'user-1');

      expect(result.synthesized).toBe(true);
      expect(synthesizeAnswer).toHaveBeenCalledWith({ question: 'q', context: 'ctx' }, undefined);
      if (result.synthesized) {
        expect(result.provider).toBe('gemini'); // no BYOM config resolved -> mirrors provider.ts's own env-var default
        await expect(result.usage).resolves.toEqual({ inputTokens: 5, outputTokens: 2 });
      }
    });

    it("resolves the calling project's org BYOM config and passes it to the provider dispatcher", async () => {
      async function* fakeStream() {
        yield 'hi';
      }
      const config = { provider: 'ollama' as const, baseUrl: 'http://localhost:11434' };
      resolveForProject.mockResolvedValue(config);
      synthesizeAnswer.mockResolvedValue({ ok: true, stream: fakeStream(), usage: Promise.resolve({ inputTokens: 0, outputTokens: 0 }) });

      const result = await service.synthesize('q', { text: 'ctx', citations: [] }, 'proj-1', 'user-1');

      expect(resolveForProject).toHaveBeenCalledWith('proj-1', 'user-1', undefined);
      expect(synthesizeAnswer).toHaveBeenCalledWith({ question: 'q', context: 'ctx' }, config);
      if (result.synthesized) {
        expect(result.provider).toBe('ollama');
      }
    });

    it('threads an explicit instanceId through to resolveForProject', async () => {
      async function* fakeStream() {
        yield 'hi';
      }
      const config = { provider: 'claude' as const };
      resolveForProject.mockResolvedValue(config);
      synthesizeAnswer.mockResolvedValue({ ok: true, stream: fakeStream(), usage: Promise.resolve({ inputTokens: 0, outputTokens: 0 }) });

      await service.synthesize('q', { text: 'ctx', citations: [] }, 'proj-1', 'user-1', 'inst-1');

      expect(resolveForProject).toHaveBeenCalledWith('proj-1', 'user-1', 'inst-1');
    });
  });

  describe('query', () => {
    it('threads userId and dto.instanceId through to synthesize', async () => {
      query.mockResolvedValueOnce({ rows: [{ id: 'repo-1' }] }); // repositories
      retrieveContextMock.mockResolvedValue({ text: 'ctx', citations: [] });
      synthesizeAnswer.mockResolvedValue({ ok: false, reason: 'llm_unavailable' });

      await service.query({ question: 'q', instanceId: 'inst-1' }, 'proj-1', 'user-1');

      expect(resolveForProject).toHaveBeenCalledWith('proj-1', 'user-1', 'inst-1');
    });
  });
});
