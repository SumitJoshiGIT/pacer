"use client";

import { Circle, CircleCheck } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import type { RetrievalCitation } from "@/lib/conversations-api";

function basename(path: string): string {
  return path.split("/").pop() || path;
}

/**
 * One citation, boxed and truncated. Reused in two contexts:
 * - inside a rendered message (onOpenGraph + onTogglePick both set)
 * - the "about to send" referencing row (onTogglePick only, as a remove action)
 * `onOpenGraph` only fires (and the label only looks clickable) when the
 * citation actually has a path — PR/issue/comment/review citations don't,
 * and there's nowhere useful to send those clicks.
 */
export function CitationChip({
  citation,
  picked,
  onTogglePick,
  onOpenGraph,
}: {
  citation: RetrievalCitation;
  picked?: boolean;
  onTogglePick?: () => void;
  onOpenGraph?: () => void;
}) {
  const label = citation.symbolName
    ? `${basename(citation.path ?? "")}#${citation.symbolName}`
    : citation.path
      ? basename(citation.path)
      : citation.sourceType;

  return (
    <Badge variant="outline" className="max-w-[160px] items-center gap-1 pr-1 text-[10px]">
      <button
        type="button"
        disabled={!citation.path}
        onClick={onOpenGraph}
        className="min-w-0 truncate disabled:cursor-default"
        title={citation.path ?? citation.sourceType}
      >
        {label}
      </button>
      {onTogglePick && (
        <button
          type="button"
          onClick={onTogglePick}
          aria-label={picked ? "Remove reference" : "Add as reference for next message"}
          className="shrink-0 text-muted-foreground hover:text-foreground"
        >
          {picked ? <CircleCheck className="size-3" /> : <Circle className="size-3" />}
        </button>
      )}
    </Badge>
  );
}
