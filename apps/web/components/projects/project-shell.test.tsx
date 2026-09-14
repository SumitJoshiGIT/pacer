import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { ProjectShell } from "./project-shell";

describe("ProjectShell", () => {
  it("renders the routed tab content", () => {
    render(
      <ProjectShell>
        <div>tab content</div>
      </ProjectShell>,
    );

    expect(screen.getByText("tab content")).toBeInTheDocument();
  });
});
