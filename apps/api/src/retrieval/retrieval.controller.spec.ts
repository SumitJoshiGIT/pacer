import type { Response } from 'express';

// jwt-auth.guard.ts (imported by retrieval.controller.ts for JwtAuthGuard)
// imports better-auth.instance.ts, which imports the `better-auth` package —
// ESM-only, unparseable by Jest's default CJS transform. Same fix as
// permissions.guard.spec.ts and org-roles.guard.spec.ts.
jest.mock('../auth/better-auth.instance', () => ({
  jwksUrl: 'https://example.com/api/v1/auth/jwks'
}));

import { RetrievalController } from './retrieval.controller';
import { RetrievalService } from './retrieval.service';

function makeFakeResponse() {
  const writes: string[] = [];
  const headers: Record<string, string> = {};
  const res = {
    setHeader: jest.fn((key: string, value: string) => {
      headers[key] = value;
    }),
    flushHeaders: jest.fn(),
    write: jest.fn((chunk: string) => {
      writes.push(chunk);
      return true;
    }),
    end: jest.fn()
  } as unknown as Response;
  return { res, writes, headers };
}

function makeRequest(userId: string) {
  return { user: { sub: userId } } as never;
}

describe('RetrievalController', () => {
  const query = jest.fn();
  const dbQuery = jest.fn();
  const checkQuota = jest.fn();
  const recordUsage = jest.fn();
  let controller: RetrievalController;

  beforeEach(() => {
    query.mockReset();
    dbQuery.mockReset();
    checkQuota.mockReset();
    recordUsage.mockReset();
    recordUsage.mockResolvedValue(undefined);
    controller = new RetrievalController(
      { query } as unknown as RetrievalService,
      { query: dbQuery } as never,
      { checkQuota, recordUsage } as never
    );
  });

  it('sets SSE headers before writing any events', async () => {
    query.mockResolvedValue({ synthesized: false, context: '', citations: [] });
    const { res, headers } = makeFakeResponse();

    await controller.query('proj-1', { question: 'q' }, makeRequest('user-1'), res);

    expect(headers['Content-Type']).toBe('text/event-stream');
    expect(headers['Cache-Control']).toBe('no-cache');
    expect(res.flushHeaders).toHaveBeenCalled();
  });

  it('writes a single fallback event and ends the stream when synthesis failed (NFR-3.2)', async () => {
    query.mockResolvedValue({
      synthesized: false,
      context: 'raw context',
      citations: [{ id: 'emb-1', sourceType: 'comment' }]
    });
    const { res, writes } = makeFakeResponse();

    await controller.query('proj-1', { question: 'q' }, makeRequest('user-1'), res);

    expect(writes).toHaveLength(1);
    expect(writes[0]).toBe(
      `event: fallback\ndata: ${JSON.stringify({ context: 'raw context', citations: [{ id: 'emb-1', sourceType: 'comment' }] })}\n\n`
    );
    expect(res.end).toHaveBeenCalledTimes(1);
  });

  it('streams a token event per chunk, then one done event with citations', async () => {
    async function* fakeStream() {
      yield 'Hello';
      yield ' world';
    }
    query.mockResolvedValue({ synthesized: true, stream: fakeStream(), citations: [{ id: 'emb-1', sourceType: 'pr' }] });
    const { res, writes } = makeFakeResponse();

    await controller.query('proj-1', { question: 'q' }, makeRequest('user-1'), res);

    expect(writes).toEqual([
      `event: token\ndata: ${JSON.stringify({ text: 'Hello' })}\n\n`,
      `event: token\ndata: ${JSON.stringify({ text: ' world' })}\n\n`,
      `event: done\ndata: ${JSON.stringify({ citations: [{ id: 'emb-1', sourceType: 'pr' }] })}\n\n`
    ]);
    expect(res.end).toHaveBeenCalledTimes(1);
  });

  it('writes an error event and still ends the stream when the provider fails mid-stream', async () => {
    async function* failingStream(): AsyncGenerator<string> {
      yield 'partial';
      throw new Error('mid-stream provider failure');
    }
    query.mockResolvedValue({ synthesized: true, stream: failingStream(), citations: [] });
    const { res, writes } = makeFakeResponse();

    await controller.query('proj-1', { question: 'q' }, makeRequest('user-1'), res);

    expect(writes[0]).toBe(`event: token\ndata: ${JSON.stringify({ text: 'partial' })}\n\n`);
    expect(writes[1]).toBe(`event: error\ndata: ${JSON.stringify({ message: 'stream interrupted' })}\n\n`);
    expect(res.end).toHaveBeenCalledTimes(1);
  });

  it('passes the projectId and dto through to the service', async () => {
    query.mockResolvedValue({ synthesized: false, context: '', citations: [] });
    const { res } = makeFakeResponse();

    await controller.query('proj-42', { question: 'how does auth work?' }, makeRequest('user-1'), res);

    expect(query).toHaveBeenCalledWith({ question: 'how does auth work?' }, 'proj-42', 'user-1');
  });

  it('records token usage against the org once the stream is fully drained', async () => {
    async function* fakeStream() {
      yield 'Hello';
    }
    query.mockResolvedValue({
      synthesized: true,
      stream: fakeStream(),
      citations: [],
      usage: Promise.resolve({ inputTokens: 100, outputTokens: 20 }),
      provider: 'gemini'
    });
    const { res } = makeFakeResponse();

    await controller.query('proj-1', { question: 'q' }, makeRequest('user-1'), res);

    expect(recordUsage).toHaveBeenCalledWith(expect.anything(), {
      projectId: 'proj-1',
      provider: 'gemini',
      inputTokens: 100,
      outputTokens: 20
    });
  });

  it('never records usage for the NFR-3.2 fallback branch', async () => {
    query.mockResolvedValue({ synthesized: false, context: 'raw', citations: [] });
    const { res } = makeFakeResponse();

    await controller.query('proj-1', { question: 'q' }, makeRequest('user-1'), res);

    expect(recordUsage).not.toHaveBeenCalled();
  });

  it('does not hang forever when the usage promise never resolves (a mid-stream failure)', async () => {
    jest.useFakeTimers();
    try {
      async function* failingStream(): AsyncGenerator<string> {
        yield 'partial';
        throw new Error('mid-stream provider failure');
      }
      query.mockResolvedValue({
        synthesized: true,
        stream: failingStream(),
        citations: [],
        usage: new Promise(() => {}), // never resolves — matches what a real abandoned generator does
        provider: 'gemini'
      });
      const { res } = makeFakeResponse();

      const pending = controller.query('proj-1', { question: 'q' }, makeRequest('user-1'), res);
      await jest.advanceTimersByTimeAsync(5000);

      await expect(pending).resolves.toBeUndefined();
      expect(recordUsage).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });
});
