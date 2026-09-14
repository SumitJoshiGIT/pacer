import type { ReactNode } from "react";
import { ProjectShell } from "@/components/projects/project-shell";

export default function ProjectLayout({ children }: { children: ReactNode }) {
  return <ProjectShell>{children}</ProjectShell>;
}
