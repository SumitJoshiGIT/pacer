"use client";

import { QueryError } from "../query-error";
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { StatusChip } from "@/components/status-chip";
import { getOwnership, graphKeys, graphPathHref, type DirectoryOwnershipEntry, type OwnershipEntry, type OwnershipOwner } from "@/lib/graph-api";

const FILE_PAGE = 50;
const MAX_DIRECTORY_DEPTH = 2;

export function formatShare(share: number): string {
  return `${Math.round(share * 100)}%`;
}

export function ownerLabel(owner: OwnershipOwner): string {
  return owner.authorName ?? owner.authorEmail ?? "Unknown author";
}

export function ownerKey(owner: OwnershipOwner): string {
  return owner.authorEmail ?? owner.authorName ?? "unknown";
}

// Five chart tokens, assigned per file in share order — the colour says
// "first owner / second owner" within one row, never "this person" across
// rows, which would turn the list into the per-person view NFR-4.1 forbids.
function ShareBar({ owners }: { owners: OwnershipOwner[] }) {
  return (
    <div className="flex h-2 w-full overflow-hidden rounded-full bg-muted" role="img" aria-label={owners.map((o) => `${ownerLabel(o)} ${formatShare(o.share)}`).join(", ")}>
      {owners.map((owner, i) => (
        <div
          key={ownerKey(owner)}
          title={`${ownerLabel(owner)} ${formatShare(owner.share)}`}
          style={{ width: `${owner.share * 100}%`, background: `var(--chart-${(i % 5) + 1})` }}
        />
      ))}
    </div>
  );
}

function FileRow({ projectId, entry }: { projectId: string; entry: OwnershipEntry }) {
  return (
    <div className="rounded-md border border-border px-3 py-2">
      <div className="flex items-center justify-between gap-3">
        <Link href={graphPathHref(projectId, entry.path)} className="min-w-0 truncate text-sm font-medium hover:underline">
          {entry.path}
        </Link>
        {/* Per-file signal only — never rendered as a ranking across people, per NFR-4.1. */}
        {entry.isKnowledgeIsland && <StatusChip status="warning" label="Single owner" />}
      </div>
      <div className="mt-1.5">
        <ShareBar owners={entry.owners} />
      </div>
      <p className="mt-1 truncate text-xs text-muted-foreground">
        {entry.owners.map((owner) => `${ownerLabel(owner)} (${formatShare(owner.share)})`).join(" · ")}
      </p>
    </div>
  );
}

function busFactorStatus(busFactor: number): { status: "warning" | "neutral" | "success"; label: string } {
  if (busFactor <= 1) return { status: "warning", label: "1" };
  if (busFactor === 2) return { status: "neutral", label: "2" };
  return { status: "success", label: String(busFactor) };
}

function DirectoryTable({ directories }: { directories: DirectoryOwnershipEntry[] }) {
  const shown = directories.filter((dir) => dir.path === "root" || dir.path.split("/").length <= MAX_DIRECTORY_DEPTH);
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Directory</TableHead>
          <TableHead className="text-right">Files</TableHead>
          <TableHead className="text-right">Bus factor</TableHead>
          <TableHead className="text-right">Single-owner files</TableHead>
          <TableHead className="w-48">Owners</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {shown.map((dir) => (
          <TableRow key={dir.path}>
            <TableCell className="font-medium">{dir.path === "root" ? "(root files)" : dir.path}</TableCell>
            <TableCell className="text-right tabular-nums">{dir.fileCount}</TableCell>
            <TableCell className="text-right">
              <StatusChip {...busFactorStatus(dir.busFactor)} />
            </TableCell>
            <TableCell className="text-right tabular-nums">{dir.knowledgeIslandCount}</TableCell>
            <TableCell>
              <ShareBar owners={dir.owners} />
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

interface ProjectOwnershipSectionProps {
  projectId: string;
  /** Owner key (email, else name) to limit the file list to — FR-5.4's "filtered to that author". Controlled when given. */
  authorFilter?: string | null;
  onAuthorFilterChange?: (author: string | null) => void;
}

export function ProjectOwnershipSection({ projectId, authorFilter, onAuthorFilterChange }: ProjectOwnershipSectionProps) {
  const [localFilter, setLocalFilter] = useState<string | null>(null);
  const filter = authorFilter !== undefined ? authorFilter : localFilter;
  const setFilter = onAuthorFilterChange ?? setLocalFilter;
  const [limit, setLimit] = useState(FILE_PAGE);

  const query = useQuery({
    queryKey: graphKeys.ownership(projectId),
    queryFn: () => getOwnership(projectId),
  });

  const authors = useMemo(() => {
    const seen = new Map<string, OwnershipOwner>();
    for (const file of query.data?.files ?? []) {
      for (const owner of file.owners) {
        if (!seen.has(ownerKey(owner))) seen.set(ownerKey(owner), owner);
      }
    }
    return [...seen.values()].sort((a, b) => ownerLabel(a).localeCompare(ownerLabel(b)));
  }, [query.data]);

  const files = useMemo(() => {
    const all = query.data?.files ?? [];
    return filter ? all.filter((file) => file.owners.some((owner) => ownerKey(owner) === filter)) : all;
  }, [query.data, filter]);

  if (query.isLoading) {
    return (
      <div className="space-y-2">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="h-14 w-full animate-pulse rounded-md bg-muted" />
        ))}
      </div>
    );
  }

  if (query.isError) {
    return <QueryError what="ownership" onRetry={() => void query.refetch()} />;
  }

  if (!query.data || query.data.files.length === 0) {
    return (
      <Card>
        <CardContent className="py-10 text-center text-sm text-muted-foreground">
          No commits ingested yet. Push a commit to the connected repository to see knowledge distribution here.
        </CardContent>
      </Card>
    );
  }

  const { directories, knowledgeIslandCount, files: allFiles } = query.data;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Users className="size-4" />
          Knowledge distribution
        </CardTitle>
        <CardDescription>
          Who wrote what, by directory and file — {knowledgeIslandCount} of {allFiles.length} file{allFiles.length === 1 ? "" : "s"}{" "}
          {knowledgeIslandCount === 1 ? "has" : "have"} a single owner (bus-factor risk). Bus factor is how many owners cover half a
          directory. Shown per file, never as a cross-team ranking.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <DirectoryTable directories={directories} />

        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Files</p>
            <label className="flex items-center gap-2 text-xs text-muted-foreground">
              Filter by author
              <select
                aria-label="Filter by author"
                className="h-8 rounded-md border border-input bg-background px-2 text-sm text-foreground"
                value={filter ?? ""}
                onChange={(e) => {
                  setFilter(e.target.value || null);
                  setLimit(FILE_PAGE);
                }}
              >
                <option value="">Everyone</option>
                {authors.map((owner) => (
                  <option key={ownerKey(owner)} value={ownerKey(owner)}>
                    {ownerLabel(owner)}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {files.length === 0 ? (
            <p className="py-4 text-center text-sm text-muted-foreground">No files match this filter.</p>
          ) : (
            files.slice(0, limit).map((entry) => <FileRow key={entry.path} projectId={projectId} entry={entry} />)
          )}
          {files.length > limit && (
            <Button variant="outline" size="sm" onClick={() => setLimit((n) => n + FILE_PAGE)}>
              Show more ({files.length - limit} left)
            </Button>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
