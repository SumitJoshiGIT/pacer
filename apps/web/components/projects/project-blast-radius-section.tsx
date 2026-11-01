"use client";

import { QueryError } from "../query-error";
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { Radar } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { StatusChip } from "@/components/status-chip";
import { getBlastRadius, getFileTree, graphKeys, graphPathHref, type BlastRadiusDependent } from "@/lib/graph-api";

function groupByDepth(dependents: BlastRadiusDependent[]): [number, BlastRadiusDependent[]][] {
  const groups = new Map<number, BlastRadiusDependent[]>();
  for (const dependent of dependents) {
    groups.set(dependent.depth, [...(groups.get(dependent.depth) ?? []), dependent]);
  }
  return [...groups.entries()].sort((a, b) => a[0] - b[0]);
}

function PathLink({ projectId, path }: { projectId: string; path: string }) {
  return (
    <Link href={graphPathHref(projectId, path)} className="truncate text-sm hover:underline">
      {path}
    </Link>
  );
}

/**
 * FR-3.3 — pick a file, see everything that imports it, directly or through
 * other files. Depth 1 breaks the moment the file changes; deeper rows are
 * what a change can reach. Each row opens that file in the Graph tab.
 */
export function ProjectBlastRadiusSection({ projectId, defaultPath = null }: { projectId: string; defaultPath?: string | null }) {
  const [path, setPath] = useState<string | null>(defaultPath);

  const tree = useQuery({
    queryKey: graphKeys.tree(projectId),
    queryFn: () => getFileTree(projectId),
  });
  const paths = useMemo(() => (tree.data?.files ?? []).map((file) => file.path).sort(), [tree.data]);

  const radius = useQuery({
    queryKey: graphKeys.blastRadius(projectId, path ?? ""),
    queryFn: () => getBlastRadius(projectId, path!),
    enabled: path !== null,
  });

  if (tree.isLoading) {
    return <div className="h-40 w-full animate-pulse rounded-md bg-muted" />;
  }

  if (tree.isError) {
    return <QueryError what="file tree" onRetry={() => void tree.refetch()} />;
  }

  if (!tree.data || paths.length === 0) {
    return (
      <Card>
        <CardContent className="py-10 text-center text-sm text-muted-foreground">
          No files indexed yet. The blast radius needs the repository&apos;s dependency graph.
        </CardContent>
      </Card>
    );
  }

  const groups = radius.data ? groupByDepth(radius.data.dependents) : [];

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Radar className="size-4" />
          Blast radius
        </CardTitle>
        <CardDescription>Pick a file to see every file that imports it, nearest first. Those are what a change can break.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <label className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          File
          <select
            aria-label="Blast radius file"
            className="h-8 min-w-0 max-w-full rounded-md border border-input bg-background px-2 text-sm text-foreground"
            value={path ?? ""}
            onChange={(e) => setPath(e.target.value || null)}
          >
            <option value="">Choose a file…</option>
            {paths.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </label>

        {path === null ? null : radius.isLoading ? (
          <div className="h-20 w-full animate-pulse rounded-md bg-muted" />
        ) : radius.isError ? (
          <QueryError what="blast radius" onRetry={() => void radius.refetch()} />
        ) : radius.data ? (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <StatusChip
                status={radius.data.dependents.length === 0 ? "success" : radius.data.dependents.length > 10 ? "warning" : "neutral"}
                label={`${radius.data.dependents.length} dependent${radius.data.dependents.length === 1 ? "" : "s"}`}
              />
              <span className="text-xs text-muted-foreground">
                imports {radius.data.dependencies.length} file{radius.data.dependencies.length === 1 ? "" : "s"} directly
              </span>
              {radius.data.truncated && <span className="text-xs text-muted-foreground">(walk stopped at the depth limit)</span>}
            </div>

            {groups.length === 0 ? (
              <p className="text-sm text-muted-foreground">Nothing imports this file. A change here stays local.</p>
            ) : (
              groups.map(([depth, dependents]) => (
                <div key={depth} className="space-y-1">
                  <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                    {depth === 1 ? "Imports it directly" : `${depth} steps away`}
                  </p>
                  <ul className="space-y-1">
                    {dependents.map((dependent) => (
                      <li key={dependent.path} className="flex items-center justify-between gap-3 rounded-md border border-border px-3 py-1.5">
                        <PathLink projectId={projectId} path={dependent.path} />
                        {depth > 1 && <span className="shrink-0 text-xs text-muted-foreground">via {dependent.via}</span>}
                      </li>
                    ))}
                  </ul>
                </div>
              ))
            )}

            {radius.data.dependencies.length > 0 && (
              <div className="space-y-1">
                <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">It imports</p>
                <ul className="flex flex-wrap gap-2">
                  {radius.data.dependencies.map((dependency) => (
                    <li key={dependency} className="rounded-md border border-border px-2 py-1">
                      <PathLink projectId={projectId} path={dependency} />
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
