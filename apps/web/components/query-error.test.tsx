import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryError } from "./query-error";

describe("QueryError", () => {
  it("names what failed and retries", async () => {
    const onRetry = vi.fn();
    render(<QueryError what="ownership" onRetry={onRetry} />);
    expect(screen.getByText(/Couldn't load ownership/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(onRetry).toHaveBeenCalled();
  });
});
