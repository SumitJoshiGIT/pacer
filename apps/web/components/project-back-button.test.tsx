import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

const { usePathname } = vi.hoisted(() => ({ usePathname: vi.fn() }));
vi.mock("next/navigation", () => ({ usePathname }));

import { ProjectBackButton } from "./project-back-button";

describe("ProjectBackButton", () => {
  it("renders a link back to projects while inside a project route", () => {
    usePathname.mockReturnValue("/dashboard/projects/p-1/chat");
    render(<ProjectBackButton />);

    expect(screen.getByRole("link", { name: /back to projects/i })).toHaveAttribute("href", "/dashboard/projects");
  });

  it("renders nothing outside a project route", () => {
    usePathname.mockReturnValue("/dashboard/organizations");
    const { container } = render(<ProjectBackButton />);

    expect(container).toBeEmptyDOMElement();
  });
});
