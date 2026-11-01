"use client";

import { QueryError } from "../query-error";
import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Flame } from "lucide-react";
import { CartesianGrid, ResponsiveContainer, Scatter, ScatterChart, Tooltip, XAxis, YAxis } from "recharts";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { getDebtHeatmap, graphKeys, graphPathHref, type DebtHeatmapEntry } from "@/lib/graph-api";

const TOP_FILES = 10;

function formatDate(iso: string | null): string {
  return iso ? new Date(iso).toLocaleDateString() : "—";
}

/**
 * FR-3.2 — churn (how much a file keeps changing) against support volume
 * (how much people have to talk about it). The top-right corner is the debt:
 * files that are both rewritten often and argued over. Files, not people,
 * so there is no ranking concern here.
 */
export function ProjectDebtHeatmapSection({ projectId }: { projectId: string }) {
  const router = useRouter();
  const query = useQuery({
    queryKey: graphKeys.debtHeatmap(projectId),
    queryFn: () => getDebtHeatmap(projectId),
  });

  const top = useMemo(
    () => [...(query.data?.files ?? [])].sort((a, b) => b.churn + b.discussionCount * 10 - (a.churn + a.discussionCount * 10)).slice(0, TOP_FILES),
    [query.data],
  );

  if (query.isLoading) {
    return <div className="h-72 w-full animate-pulse rounded-md bg-muted" />;
  }

  if (query.isError) {
    return <QueryError what="debt heatmap" onRetry={() => void query.refetch()} />;
  }

  if (!query.data || query.data.files.length === 0) {
    return (
      <Card>
        <CardContent className="py-10 text-center text-sm text-muted-foreground">
          No commits ingested yet. Push a commit to the connected repository to see churn here.
        </CardContent>
      </Card>
    );
  }

  const noDiscussions = query.data.files.every((file) => file.discussionCount === 0);

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Flame className="size-4" />
          Debt heatmap
        </CardTitle>
        <CardDescription>
          Churn (lines added and removed over the file&apos;s history) against support volume (review threads anchored to it). Files
          in the top right are rewritten often and discussed often — that&apos;s where debt lives.
          {noDiscussions && " No review threads have been anchored yet, so everything sits on the churn axis for now."}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="h-64 w-full" data-testid="debt-heatmap-chart">
          <ResponsiveContainer width="100%" height="100%">
            <ScatterChart margin={{ top: 8, right: 16, bottom: 8, left: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
              <XAxis type="number" dataKey="churn" name="Churn" tick={{ fontSize: 11 }} stroke="var(--muted-foreground)" />
              <YAxis type="number" dataKey="discussionCount" name="Discussions" allowDecimals={false} tick={{ fontSize: 11 }} stroke="var(--muted-foreground)" />
              <Tooltip
                cursor={{ strokeDasharray: "3 3" }}
                content={({ payload }) => {
                  const file = payload?.[0]?.payload as DebtHeatmapEntry | undefined;
                  if (!file) return null;
                  return (
                    <div className="rounded-md border border-border bg-popover px-2 py-1 text-xs text-popover-foreground">
                      <p className="font-medium">{file.path}</p>
                      <p>
                        churn {file.churn} · {file.changes} change{file.changes === 1 ? "" : "s"} · {file.discussionCount} thread
                        {file.discussionCount === 1 ? "" : "s"}
                      </p>
                    </div>
                  );
                }}
              />
              <Scatter
                data={query.data.files}
                fill="var(--chart-3)"
                className="cursor-pointer"
                onClick={(point) => {
                  const file = (point as { payload?: DebtHeatmapEntry }).payload;
                  if (file) router.push(graphPathHref(projectId, file.path));
                }}
              />
            </ScatterChart>
          </ResponsiveContainer>
        </div>

        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Hottest files</TableHead>
              <TableHead className="text-right">Churn</TableHead>
              <TableHead className="text-right">Changes</TableHead>
              <TableHead className="text-right">Authors</TableHead>
              <TableHead className="text-right">Threads</TableHead>
              <TableHead className="text-right">Last change</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {top.map((file) => (
              <TableRow key={file.path}>
                <TableCell className="max-w-xs truncate font-medium">
                  <Link href={graphPathHref(projectId, file.path)} className="hover:underline">
                    {file.path}
                  </Link>
                </TableCell>
                <TableCell className="text-right tabular-nums">{file.churn}</TableCell>
                <TableCell className="text-right tabular-nums">{file.changes}</TableCell>
                <TableCell className="text-right tabular-nums">{file.authorCount}</TableCell>
                <TableCell className="text-right tabular-nums">{file.discussionCount}</TableCell>
                <TableCell className="text-right text-muted-foreground">{formatDate(file.lastChangedAt)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}
