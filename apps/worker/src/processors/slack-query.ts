import {
  checkQuota,
  decrypt,
  getPathOwners,
  recordUsage,
  resolveDefaultProjectInstance,
  retrieveContext,
  synthesizeAnswer,
  type ProviderConfig,
  type RetrievalCitation,
  type SlackQueryJob,
  type TokenUsage
} from "@pacer/shared";
import { pool } from "../pipeline/pool.js";
import { raceWithTimeout } from "../lib/race-with-timeout.js";

const SLACK_API_BASE = "https://slack.com/api";
const SLACK_TIMEOUT_MS = 15_000;

// Mirrors apps/api/src/retrieval/retrieval.service.ts's own
// DEFAULT_RETRIEVAL_PROVIDER constant — packages/shared/src/llm/provider.ts
// doesn't export its env-var resolver, and this is only used for the
// token_usage_events.provider label (analytics/display), not the actual
// dispatch decision, which is already handled correctly inside
// synthesizeAnswer() regardless of this constant.
const DEFAULT_RETRIEVAL_PROVIDER = "gemini";

interface ChannelBinding {
  projectId: string;
  slackInstallationId: string;
}

interface Installation {
  orgId: string;
  botToken: string;
}

// Matched on the event's workspace too: a binding only counts for the
// installation it was made through, so another org can't capture this channel.
async function resolveChannelBinding(teamId: string, channelId: string): Promise<ChannelBinding | null> {
  const result = await pool.query<{ project_id: string; slack_installation_id: string }>(
    `SELECT scp.project_id, scp.slack_installation_id
       FROM slack_channel_projects scp
       JOIN slack_installations si ON si.id = scp.slack_installation_id
      WHERE si.team_id = $1 AND scp.channel_id = $2
      ORDER BY scp.created_at DESC
      LIMIT 1`,
    [teamId, channelId]
  );
  const row = result.rows[0];
  return row ? { projectId: row.project_id, slackInstallationId: row.slack_installation_id } : null;
}

async function resolveRepositoryId(projectId: string): Promise<string | null> {
  const result = await pool.query<{ id: string }>(`SELECT id FROM repositories WHERE project_id = $1`, [projectId]);
  return result.rows[0]?.id ?? null;
}

async function resolveInstallation(slackInstallationId: string): Promise<Installation | null> {
  const result = await pool.query<{ org_id: string; bot_access_token_encrypted: string }>(
    `SELECT org_id, bot_access_token_encrypted FROM slack_installations WHERE id = $1`,
    [slackInstallationId]
  );
  const row = result.rows[0];
  return row ? { orgId: row.org_id, botToken: decrypt(row.bot_access_token_encrypted) } : null;
}

async function postMessage(botToken: string, channel: string, threadTs: string, text: string): Promise<void> {
  const response = await fetch(`${SLACK_API_BASE}/chat.postMessage`, {
    method: "POST",
    headers: { Authorization: `Bearer ${botToken}`, "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify({ channel, thread_ts: threadTs, text }),
    signal: AbortSignal.timeout(SLACK_TIMEOUT_MS)
  });
  const data = (await response.json()) as { ok: boolean; error?: string };
  if (!data.ok) {
    console.error("[worker][slack] chat.postMessage failed", { channel, error: data.error });
    // Thrown so the job retries, then dead-letters: otherwise the person
    // asking gets silence and the event still reads as handled.
    throw new Error(`Slack chat.postMessage failed: ${data.error ?? "unknown"}`);
  }
}

/**
 * Slack treats <...> as control syntax: <!channel> pings everyone and
 * <https://evil|Click here> disguises a link. Answers and raw context both
 * carry text that repository commenters wrote, so neither may reach Slack
 * unescaped. These three entities are exactly what Slack asks to be escaped.
 */
export function escapeSlack(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function formatCitations(citations: RetrievalCitation[]): string {
  if (citations.length === 0) {
    return "";
  }
  const lines = citations.map((citation) => `• (${citation.sourceType}) ${citation.id}`);
  return `\n\n*Sources:*\n${lines.join("\n")}`;
}

/**
 * Delegation: only fires when the answer actually cited a graph-derived
 * structural (source_type: 'code') result — a pure discussion-history
 * answer has no single file to attribute ownership of. Resolves the
 * citation's node_hash back to a path, folds ownership for just that path
 * (getPathOwners, packages/shared/src/ownership), then checks
 * slack_identity_links for a real Slack @mention — falling back to naming
 * the owner in plain text when no identity link exists (see the Slack bot
 * plan's Context section for why most PR/review-only contributors can't be
 * auto-linked).
 */
async function resolveDelegationLine(orgId: string, repositoryId: string, citations: RetrievalCitation[]): Promise<string | null> {
  const codeCitation = citations.find((citation) => citation.sourceType === "code");
  if (!codeCitation) {
    return null;
  }

  const pathResult = await pool.query<{ path: string | null }>(
    `SELECT tn.path FROM tree_nodes tn JOIN commit_trees ct ON ct.id = tn.commit_tree_id
      WHERE tn.node_hash = $1 AND ct.repository_id = $2 LIMIT 1`,
    [codeCitation.id, repositoryId]
  );
  const path = pathResult.rows[0]?.path;
  if (!path) {
    return null;
  }

  const [topOwner] = await getPathOwners(pool, repositoryId, path);
  if (!topOwner) {
    return null;
  }

  let mention = topOwner.authorName ?? topOwner.authorEmail ?? "an unknown author";
  if (topOwner.authorEmail) {
    const linkResult = await pool.query<{ slack_user_id: string }>(
      `SELECT slack_user_id FROM slack_identity_links WHERE org_id = $1 AND git_author_email = $2`,
      [orgId, topOwner.authorEmail]
    );
    const slackUserId = linkResult.rows[0]?.slack_user_id;
    if (slackUserId) {
      mention = `<@${slackUserId}>`;
    }
  }

  const sharePct = Math.round(topOwner.share * 100);
  return `\n\n_Likely owner of \`${path}\`: ${mention} (${sharePct}% of recent changes)_`;
}

/**
 * Answers a Slack question end to end: resolve which project the channel is
 * bound to, retrieve + synthesize (packages/shared, same logic apps/api's
 * RetrievalService uses), append citations + a delegation line, post one
 * final message back to Slack (buffered, not streamed — Slack has no
 * token-streaming UI primitive worth building against).
 */
export async function processSlackQueryEvent(job: SlackQueryJob): Promise<void> {
  const binding = await resolveChannelBinding(job.teamId, job.channelId);
  if (!binding) {
    console.log("[worker][slack] channel not bound to a project — skipping", { channelId: job.channelId });
    return;
  }

  const [repositoryId, installation] = await Promise.all([
    resolveRepositoryId(binding.projectId),
    resolveInstallation(binding.slackInstallationId)
  ]);
  if (!repositoryId || !installation) {
    console.log("[worker][slack] no repository or Slack installation resolved — skipping", {
      channelId: job.channelId,
      projectId: binding.projectId
    });
    return;
  }

  const quota = await checkQuota(pool, binding.projectId);
  if (!quota.allowed) {
    // Distinct from the NFR-3.2 "AI synthesis unavailable" degrade below —
    // an exhausted quota is a billing state the org can act on (add
    // credits, wait for the next cycle), not a provider outage, so it gets
    // its own clear message rather than silently falling back to raw
    // context and leaving the org to wonder why answers got worse.
    await postMessage(
      installation.botToken,
      job.channelId,
      job.threadTs,
      "This project's AI token quota is exhausted for this billing period — an org admin can add pay-as-you-go credits or wait for the next billing cycle."
    );
    return;
  }

  // A retrieval outage (Voyage or the vector index) still gets a reply: NFR-3.2.
  const context = await retrieveContext(pool, job.question, repositoryId).catch((err: unknown) => {
    console.error("[worker][slack] retrieval failed; degrading", err);
    return { text: "", citations: [] as RetrievalCitation[] };
  });
  const config = await resolveDefaultProjectInstance(pool, binding.projectId);
  const synthesis = await synthesizeForSlack(job.question, context.text, config);
  const citations = synthesis.usage ? context.citations.filter((citation) => synthesis.text.includes(citation.id)) : context.citations;
  const delegationLine = await resolveDelegationLine(installation.orgId, repositoryId, citations);
  const message = `${escapeSlack(synthesis.text)}${formatCitations(citations)}${delegationLine ?? ""}`;

  await postMessage(installation.botToken, job.channelId, job.threadTs, message);

  if (synthesis.usage) {
    try {
      const usage = await raceWithTimeout(synthesis.usage, 5000);
      if (usage) {
        await recordUsage(pool, {
          projectId: binding.projectId,
          provider: synthesis.provider ?? DEFAULT_RETRIEVAL_PROVIDER,
          inputTokens: usage.inputTokens,
          outputTokens: usage.outputTokens
        });
      }
    } catch (err) {
      console.warn("[worker][slack] failed to record token usage", err);
    }
  }
}

interface SlackSynthesisResult {
  text: string;
  /** Only set when a real (not degraded/fallback) synthesis happened — nothing to meter otherwise. */
  usage?: Promise<TokenUsage>;
  provider?: string;
}

async function synthesizeForSlack(question: string, contextText: string, config: ProviderConfig | undefined): Promise<SlackSynthesisResult> {
  try {
    const result = await synthesizeAnswer({ question, context: contextText }, config);
    if (result.ok) {
      let buffered = "";
      for await (const chunk of result.stream) {
        buffered += chunk;
      }
      return { text: buffered || "_(no answer generated)_", usage: result.usage, provider: config?.provider ?? DEFAULT_RETRIEVAL_PROVIDER };
    }
    return { text: degradedAnswer(contextText) };
  } catch (err) {
    // Known gap (.dev/errors-retrieval-llm-fallback-gap.md): a
    // missing-provider-key config error throws instead of the graceful
    // {ok:false} fallback runWithFallback is supposed to produce. Caught
    // here so a BullMQ job never fails/retry-loops over this — degrade to
    // raw context instead, same as the {ok:false} branch above.
    console.error("[worker][slack] synthesizeAnswer threw unexpectedly", err);
    return { text: degradedAnswer(contextText) };
  }
}

function degradedAnswer(contextText: string): string {
  return contextText
    ? `${contextText}\n\n_(AI synthesis isn't available right now — showing raw retrieved context.)_`
    : "I couldn't find anything relevant, and AI synthesis isn't available right now.";
}
