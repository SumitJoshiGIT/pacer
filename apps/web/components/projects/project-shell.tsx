"use client";

import type { ReactNode } from "react";

/**
 * The persistent chrome for every route under /dashboard/projects/[projectId]/*
 * — just the scrollable content slot. Name/status/org/description used to
 * repeat here on every tab; that now lives once, on the project dashboard
 * tab only (see project-overview-header.tsx), and the "back to projects"
 * link moved to the root dashboard top bar (project-back-button.tsx) so
 * it's available even when the sidebar is collapsed.
 *
 * Rendered from that route segment's layout.tsx, so it mounts once and
 * survives navigating between tabs (each a real route — see
 * dashboard-sidebar.tsx for the matching contextual nav), instead of
 * re-rendering on every tab switch the way the old client-state Tabs did.
 *
 * Fills the viewport below the root layout's h-11 top bar
 * (`h-[calc(100svh-2.75rem)]`) as a flex column, with `{children}` in a
 * `flex-1 min-h-0` slot — this is what lets a route like Graph size its own
 * content to fill the remaining height exactly, instead of being capped at
 * an arbitrary fixed pixel box.
 */
export function ProjectShell({ children }: { children: ReactNode }) {
  return <div className="flex h-[calc(100svh-2.75rem)] flex-col overflow-auto p-6">{children}</div>;
}
