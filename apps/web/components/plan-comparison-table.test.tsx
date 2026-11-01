import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { PlanComparisonTable } from "./plan-comparison-table";

describe("PlanComparisonTable", () => {
  it("renders the three real plans", () => {
    render(<PlanComparisonTable />);
    for (const name of ["Starter", "Growth", "Team"]) expect(screen.getByText(name)).toBeInTheDocument();
  });

  it("quotes the prices the database seeds, so the two can't drift apart", () => {
    const sql = readFileSync(join(__dirname, "../../../infra/postgres/init.sql"), "utf8");
    render(<PlanComparisonTable />);
    for (const [, base, token] of sql.matchAll(/\('\w+', '\w+', (\d+), (\d+), \d+, \d\)/g)) {
      const rupees = (paise: number) => `₹${(paise / 100).toLocaleString("en-IN")}`;
      expect(screen.getByText(rupees(Number(base) + Number(token)))).toBeInTheDocument();
      expect(screen.getByText(rupees(Number(base)))).toBeInTheDocument();
    }
  });
});
