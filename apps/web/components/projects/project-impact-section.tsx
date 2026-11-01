"use client";

import { QueryError } from "../query-error";
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Activity } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { getImpact, graphKeys, IMPACT_WINDOWS, type ImpactEntry, type ImpactWindow } from "@/lib/graph-api";

const WINDOW_LABEL: Record<ImpactWindow, string> = { "30d": "Last 30 days", "90d": "Last 90 days", "365d": "Last year", all: "All time" };

function ownerLabel(entry: ImpactEntry): string {
  return entry.authorName ?? entry.authorEmail ?? "Unknown author";
}

function ownerKey(entry: ImpactEntry): string {
  return entry.authorEmail ?? entry.authorName ?? "unknown";
}

function groupByPathPrefix(entries: ImpactEntry[]): [string, ImpactEntry[]][] {
  const groups = new Map<string, ImpactEntry[]>();
  for (const entry of entries) {
    const list = groups.get(entry.pathPrefix) ?? [];
    list.push(entry);
    groups.set(entry.pathPrefix, list);
  }
  return [...groups.entries()];
}

// Every component renders alongside the score, always — this is the
// explainability contract (NFR-4.1): a score is never shown on its own.
function ImpactRow({ entry, onShowFiles }: { entry: ImpactEntry; onShowFiles?: (author: string) => void }) {
  const { components } = entry;
  return (
    <div className="rounded-md border border-border px-3 py-2">
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm font-medium">{ownerLabel(entry)}</p>
        <div className="flex items-center gap-3">
          <p className="text-sm tabular-nums text-muted-foreground">score {entry.score}</p>
          {onShowFiles && (
            <Button variant="ghost" size="sm" onClick={() => onShowFiles(ownerKey(entry))}>
              Show files
            </Button>
          )}
        </div>
      </div>
      <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <span>Diff size: {components.churnAdjustedDiffSize}</span>
        <span>Hotspot proximity: {components.hotspotProximity}</span>
        <span>Review engagement: {components.reviewEngagement === null ? "not yet available" : components.reviewEngagement}</span>
      </div>
    </div>
  );
}

interface ProjectImpactSectionProps {
  projectId: string;
  /** FR-5.4: an entry opens the ownership list filtered to that author, on the same screen. */
  onShowFiles?: (author: string) => void;
}

export function ProjectImpactSection({ projectId, onShowFiles }: ProjectImpactSectionProps) {
  const [window, setWindow] = useState<ImpactWindow>("all");
  const query = useQuery({
    queryKey: graphKeys.impact(projectId, window),
    queryFn: () => getImpact(projectId, window),
  });

  const groups = useMemo(() => (query.data ? groupByPathPrefix(query.data.entries) : []), [query.data]);

  const windowSelect = (
    <label className="flex items-center gap-2 text-xs text-muted-foreground">
      Window
      <select
        aria-label="Impact window"
        className="h-8 rounded-md border border-input bg-background px-2 text-sm text-foreground"
        value={window}
        onChange={(e) => setWindow(e.target.value as ImpactWindow)}
      >
        {IMPACT_WINDOWS.map((w) => (
          <option key={w} value={w}>
            {WINDOW_LABEL[w]}
          </option>
        ))}
      </select>
    </label>
  );

  if (query.isLoading) {
    return (
      <div className="space-y-2">
        {Array.from({ length: 3 }).map((_, i) => (
          <div key={i} className="h-16 w-full animate-pulse rounded-md bg-muted" />
        ))}
      </div>
    );
  }

  if (query.isError) {
    return <QueryError what="impact" onRetry={() => void query.refetch()} />;
  }

  if (!query.data) {
    return (
      <Card>
        <CardContent className="py-10 text-center text-sm text-muted-foreground">
          No commits ingested yet. Push a commit to the connected repository to see impact by section here.
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-2">
          <CardTitle className="flex items-center gap-2">
            <Activity className="size-4" />
            Impact by section
          </CardTitle>
          {windowSelect}
        </div>
        <CardDescription>
          Every score breaks down into its inputs below it — never shown as a single number, never ranked across
          people.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {groups.length === 0 ? (
          <p className="py-4 text-center text-sm text-muted-foreground">No diffs in this window. Try a longer one.</p>
        ) : (
          groups.map(([pathPrefix, entries]) => (
            <div key={pathPrefix} className="space-y-2">
              <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{pathPrefix}</p>
              <div className="space-y-2">
                {entries.map((entry) => (
                  <ImpactRow key={`${pathPrefix}-${ownerKey(entry)}`} entry={entry} onShowFiles={onShowFiles} />
                ))}
              </div>
            </div>
          ))
        )}
      </CardContent>
    </Card>
  );
}
