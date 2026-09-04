// Canonical shapes now live in packages/shared (retrieveContext's own return
// type) since apps/worker's Slack-query processor needs them too — type-only
// import, erased by TS, so it never hits the ERR_REQUIRE_ESM issue a real
// value import of @aetherintel/shared has from this CJS app (see
// shared-llm.provider.ts).
export type { RetrievalCitation, RetrievedContext, TokenUsage } from '@aetherintel/shared';
import type { RetrievalCitation, TokenUsage } from '@aetherintel/shared';

/**
 * NFR-3.2 made concrete at the API boundary: a synthesized answer, or the
 * raw retrieved context on LLM failure. `usage`/`provider` on the
 * synthesized branch are what the controller records against the org's
 * billing (see billing/shared-billing.provider.ts's recordUsage) once the
 * stream is fully drained — never populated on the fallback branch, since
 * nothing was actually billed for a call that never reached a provider.
 */
export type SynthesizeOutcome =
  | { synthesized: true; stream: AsyncIterable<string>; citations: RetrievalCitation[]; usage: Promise<TokenUsage>; provider: string }
  | { synthesized: false; context: string; citations: RetrievalCitation[] };
