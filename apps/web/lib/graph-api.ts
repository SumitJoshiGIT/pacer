import { apiFetch, throwIfNotOk } from "./api-client";

export interface FileTreeEntry {
  path: string;
  nodeType: string;
  nodeHash: string;
  metrics: Record<string, unknown> | null;
  discussionCount: number;
}

export interface DiscussionEntry {
  id: string;
  source: string;
  externalId: string;
  hunkStartLine: number | null;
  hunkEndLine: number | null;
  authorName: string | null;
  authorEmail: string | null;
  createdAt: string;
  commitSha: string;
}

export interface FileTree {
  commitSha: string;
  authorName: string | null;
  authorEmail: string | null;
  authoredAt: string | null;
  files: FileTreeEntry[];
}

export interface FileHistoryEntry {
  commitSha: string;
  authorName: string | null;
  authorEmail: string | null;
  authoredAt: string | null;
  nodeHash: string;
  metrics: Record<string, unknown> | null;
}

export interface OwnershipOwner {
  authorName: string | null;
  authorEmail: string | null;
  share: number;
}

export interface OwnershipEntry {
  path: string;
  owners: OwnershipOwner[];
  isKnowledgeIsland: boolean;
}

export interface DirectoryOwnershipEntry {
  path: string; // "root" = files with no directory; "." = the whole project
  fileCount: number;
  knowledgeIslandCount: number;
  busFactor: number;
  owners: OwnershipOwner[];
}

export interface Ownership {
  files: OwnershipEntry[];
  directories: DirectoryOwnershipEntry[];
  project: DirectoryOwnershipEntry;
  knowledgeIslandCount: number;
}

export interface ImpactComponents {
  churnAdjustedDiffSize: number;
  hotspotProximity: number;
  reviewEngagement: number | null;
}

export interface ImpactEntry {
  authorName: string | null;
  authorEmail: string | null;
  pathPrefix: string;
  score: number;
  components: ImpactComponents;
}

export const IMPACT_WINDOWS = ["30d", "90d", "365d", "all"] as const;
export type ImpactWindow = (typeof IMPACT_WINDOWS)[number];

export interface Impact {
  window: ImpactWindow;
  since: string | null;
  entries: ImpactEntry[];
}

export interface DebtHeatmapEntry {
  path: string;
  churn: number;
  changes: number;
  authorCount: number;
  lastChangedAt: string | null;
  discussionCount: number;
}

export interface DebtHeatmap {
  files: DebtHeatmapEntry[];
}

export interface BlastRadiusDependent {
  path: string;
  depth: number;
  via: string;
}

export interface BlastRadius {
  path: string;
  dependencies: string[];
  dependents: BlastRadiusDependent[];
  truncated: boolean;
}

/** The Graph tab with this file selected — where every Insights entry links to (FR-5.4). */
export function graphPathHref(projectId: string, path: string): string {
  return `/dashboard/projects/${projectId}/graph?path=${encodeURIComponent(path)}`;
}

export interface GraphEdge {
  fromPath: string;
  toPath: string;
  edgeType: string;
  // Only set for a symbol-level 'uses' edge — an 'imports' edge connects
  // two whole files and leaves these undefined.
  fromSymbol?: string;
  toSymbol?: string;
  label?: string;
}

export interface GraphSymbol {
  path: string;
  symbolName: string;
  kind: string | null;
  startLine: number | null;
  endLine: number | null;
}

export interface ProjectGraph {
  nodes: FileTreeEntry[];
  symbols: GraphSymbol[];
  edges: GraphEdge[];
}

export const graphKeys = {
  tree: (projectId: string) => ["projects", projectId, "graph", "tree"] as const,
  fileHistory: (projectId: string, path: string) => ["projects", projectId, "graph", "files", "history", path] as const,
  ownership: (projectId: string) => ["projects", projectId, "graph", "ownership"] as const,
  impact: (projectId: string, window: ImpactWindow = "all") => ["projects", projectId, "graph", "impact", window] as const,
  discussions: (projectId: string, path: string) => ["projects", projectId, "graph", "discussions", path] as const,
  canvas: (projectId: string) => ["projects", projectId, "graph", "canvas"] as const,
  debtHeatmap: (projectId: string) => ["projects", projectId, "graph", "debt-heatmap"] as const,
  blastRadius: (projectId: string, path: string) => ["projects", projectId, "graph", "blast-radius", path] as const,
};

// Nullable, not thrown — "no commits ingested yet" is a normal state for a
// freshly connected repo, same convention as getRepository in github-api.ts.
export async function getFileTree(projectId: string): Promise<FileTree | null> {
  const res = await apiFetch(`/api/v1/projects/${projectId}/graph/tree`);
  await throwIfNotOk(res);
  const body = (await res.json()) as { data: FileTree | null };
  return body.data;
}

export async function getFileHistory(projectId: string, path: string): Promise<FileHistoryEntry[]> {
  const res = await apiFetch(`/api/v1/projects/${projectId}/graph/files/history?path=${encodeURIComponent(path)}`);
  await throwIfNotOk(res);
  const body = (await res.json()) as { data: FileHistoryEntry[] };
  return body.data;
}

// Nullable, not thrown — same "no commits ingested yet" convention as getFileTree.
export async function getOwnership(projectId: string): Promise<Ownership | null> {
  const res = await apiFetch(`/api/v1/projects/${projectId}/graph/ownership`);
  await throwIfNotOk(res);
  const body = (await res.json()) as { data: Ownership | null };
  return body.data;
}

// Nullable, not thrown — same "no commits ingested yet" convention as getFileTree.
export async function getImpact(projectId: string, window: ImpactWindow = "all"): Promise<Impact | null> {
  const res = await apiFetch(`/api/v1/projects/${projectId}/graph/impact?window=${window}`);
  await throwIfNotOk(res);
  const body = (await res.json()) as { data: Impact | null };
  return body.data;
}

// Nullable, not thrown — same "no commits ingested yet" convention as getFileTree.
export async function getDebtHeatmap(projectId: string): Promise<DebtHeatmap | null> {
  const res = await apiFetch(`/api/v1/projects/${projectId}/graph/debt-heatmap`);
  await throwIfNotOk(res);
  const body = (await res.json()) as { data: DebtHeatmap | null };
  return body.data;
}

export async function getBlastRadius(projectId: string, path: string): Promise<BlastRadius> {
  const res = await apiFetch(`/api/v1/projects/${projectId}/graph/blast-radius?path=${encodeURIComponent(path)}`);
  await throwIfNotOk(res);
  const body = (await res.json()) as { data: BlastRadius };
  return body.data;
}

export async function getDiscussions(projectId: string, path: string): Promise<DiscussionEntry[]> {
  const res = await apiFetch(`/api/v1/projects/${projectId}/graph/discussions?path=${encodeURIComponent(path)}`);
  await throwIfNotOk(res);
  const body = (await res.json()) as { data: DiscussionEntry[] };
  return body.data;
}

// Nullable, not thrown — same "no commits ingested yet" convention as getFileTree.
export async function getGraph(projectId: string): Promise<ProjectGraph | null> {
  const res = await apiFetch(`/api/v1/projects/${projectId}/graph/canvas`);
  await throwIfNotOk(res);
  const body = (await res.json()) as { data: ProjectGraph | null };
  return body.data;
}
