import { createHash } from "node:crypto";
import { embedTexts } from "@pacer/shared";
import { pool } from "./pool.js";

export type EmbeddingSourceType = "code" | "pr" | "issue" | "comment" | "review" | "chat";

export interface EmbeddingInput {
  embeddingId: string;
  /** The repository's resolved UUID (repositories.id), not its GitHub full
   * name/numeric id — every call site in processors/github.ts already
   * resolves this via RepositoryResolver before building an EmbeddingInput. */
  repoId: string;
  sourceType: EmbeddingSourceType;
  metadata: Record<string, unknown>;
  text?: string;
}

export interface ComputeEmbeddingIdParams {
  repoId: string;
  commitSha: string;
  filePath: string;
  nodeHash: string;
  sourceType: EmbeddingSourceType;
}

/**
 * `hash(repo_id + commit_sha + file_path + node_hash + source_type)`, per the
 * GitHub Integration doc's "Atomic updates" section. Pure and deterministic, so
 * re-processing the same entity always yields the same `embeddings.embedding_id`.
 */
export function computeEmbeddingId(params: ComputeEmbeddingIdParams): string {
  const { repoId, commitSha, filePath, nodeHash, sourceType } = params;
  return createHash("sha256").update(`${repoId}:${commitSha}:${filePath}:${nodeHash}:${sourceType}`).digest("hex");
}

/**
 * Identity for an embedded discussion item: `pr/12`, `issue/12`, `comment/991`.
 * Deliberately excludes anything delivery-specific, so a webhook and a backfill
 * of the same item, or two edits of it, converge on one row.
 */
export function computeEntityEmbeddingId(repoId: string, sourceType: EmbeddingSourceType, entityKey: string): string {
  return computeEmbeddingId({ repoId, commitSha: "entity", filePath: entityKey, nodeHash: "entity", sourceType });
}

export function discussionEmbeddingsConfigured(): boolean {
  return Boolean(process.env.VOYAGE_API_KEY) || process.env.MOCK_EMBEDDINGS === "true";
}

/** Turns discussion/code text into vectors and upserts them into pgvector. */
export class EmbeddingPipeline {
  async embed(texts: string[]): Promise<number[][]> {
    return embedTexts(texts, { inputType: "document" });
  }

  /**
   * Skips (and warns on) inputs missing `.text` rather than throwing —
   * defensive, not expected in practice today (every current call site
   * builds `text` from real extracted content), but a batch shouldn't fail
   * wholesale over one malformed input if that ever changes.
   */
  async delete(embeddingId: string): Promise<void> {
    await pool.query(`DELETE FROM embeddings WHERE embedding_id = $1`, [embeddingId]);
  }

  async upsert(inputs: EmbeddingInput[]): Promise<void> {
    const embeddable = inputs.filter((input): input is EmbeddingInput & { text: string } => {
      if (!input.text) {
        console.warn("[worker][embeddings] skipping input with no text", { embeddingId: input.embeddingId });
        return false;
      }
      return true;
    });

    if (embeddable.length === 0) {
      return;
    }

    const vectors = await this.embed(embeddable.map((input) => input.text));

    // Per-row upserts, not a single multi-row INSERT — this pass optimizes
    // for a readable boilerplate shape, not batch throughput.
    await Promise.all(
      embeddable.map((input, i) =>
        pool.query(
          `INSERT INTO embeddings (embedding_id, repo_id, source_type, metadata, text, vector)
           VALUES ($1, $2, $3, $4, $5, $6::vector)
           ON CONFLICT (embedding_id) DO UPDATE SET
             metadata = EXCLUDED.metadata,
             text = EXCLUDED.text,
             vector = EXCLUDED.vector`,
          [
            input.embeddingId,
            input.repoId,
            input.sourceType,
            JSON.stringify(input.metadata),
            input.text,
            // pg has no native pgvector type — a vector literal is just the
            // string `[v1,v2,...]` cast to ::vector server-side. No
            // `pgvector` npm dependency needed for this.
            `[${vectors[i].join(",")}]`
          ]
        )
      )
    );
  }
}
