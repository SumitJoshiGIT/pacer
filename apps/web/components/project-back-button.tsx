"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { PROJECT_ROUTE_PATTERN } from "@/components/dashboard-sidebar";

/**
 * Persistent top-bar back link, shown only while inside a project route
 * (any tab under /dashboard/projects/[projectId]/*). Lives in the root
 * dashboard top bar rather than the collapsible sidebar so it's always
 * visible even when the sidebar is collapsed to its icon rail — see
 * dashboard-sidebar.tsx's own "Back to projects" item for the
 * sidebar-local equivalent.
 */
export function ProjectBackButton() {
  const pathname = usePathname();
  if (!PROJECT_ROUTE_PATTERN.test(pathname)) {
    return null;
  }

  return (
    <Link
      href="/dashboard/projects"
      className="flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
    >
      <ArrowLeft className="size-3.5" />
      Back to projects
    </Link>
  );
}
