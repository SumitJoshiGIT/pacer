import { describe, expect, it, vi } from "vitest";
import { checkQuota, recordUsage } from "../meter-usage.js";

function makePool(responses: Array<{ rows: unknown[] }>) {
  const query = vi.fn();
  for (const response of responses) {
    query.mockResolvedValueOnce(response);
  }
  return { query };
}

function findCall(query: ReturnType<typeof vi.fn>, sqlFragment: string): [string, unknown[]] | undefined {
  return query.mock.calls.find((call: unknown[]) => (call[0] as string).includes(sqlFragment)) as [string, unknown[]] | undefined;
}

const activeState = {
  status: "active",
  trial_ends_at: null,
  byom_discount: false,
  token_allowance_used: "0",
  credit_balance_cents: "0",
  plan_id: "plan-1",
  token_allowance: "2000000",
  token_price_paise: "15000"
};

describe("checkQuota", () => {
  it("allows a project whose org doesn't exist to fall through (nothing to bill against)", async () => {
    const pool = makePool([{ rows: [] }]);
    await expect(checkQuota(pool as never, "proj-1")).resolves.toEqual({ allowed: true });
  });

  it("refuses platform spend for an org with no subscription", async () => {
    const pool = makePool([{ rows: [{ org_id: "org-1" }] }, { rows: [] }]);
    await expect(checkQuota(pool as never, "proj-1")).resolves.toMatchObject({ allowed: false });
  });

  it("refuses an org whose subscription has no plan chosen yet", async () => {
    const pool = makePool([{ rows: [{ org_id: "org-1" }] }, { rows: [{ ...activeState, plan_id: null, credit_balance_cents: "0" }] }]);
    await expect(checkQuota(pool as never, "proj-1")).resolves.toMatchObject({ allowed: false });
  });

  it.each(["past_due", "cancelled", "inactive"])("refuses a %s subscription, however much allowance is left", async (status) => {
    const pool = makePool([{ rows: [{ org_id: "org-1" }] }, { rows: [{ ...activeState, status }] }]);
    await expect(checkQuota(pool as never, "proj-1")).resolves.toMatchObject({ allowed: false, reason: expect.stringContaining("isn't active") });
  });

  it("lets prepaid credit keep working with no live subscription", async () => {
    const pool = makePool([{ rows: [{ org_id: "org-1" }] }, { rows: [{ ...activeState, status: "cancelled", credit_balance_cents: "100" }] }]);
    await expect(checkQuota(pool as never, "proj-1")).resolves.toEqual({ allowed: true });
  });

  it("allows a call on the org's own key without reading billing at all", async () => {
    const pool = makePool([]);
    await expect(checkQuota(pool as never, "proj-1", true)).resolves.toEqual({ allowed: true });
    expect(pool.query).not.toHaveBeenCalled();
  });

  it("allows a project whose default instance is the org's own", async () => {
    const pool = makePool([{ rows: [{ org_id: "org-1", default_llm_instance_id: "inst-1" }] }]);
    await expect(checkQuota(pool as never, "proj-1")).resolves.toEqual({ allowed: true });
  });

  it("is lifted by BILLING_ENFORCEMENT=off", async () => {
    vi.stubEnv("BILLING_ENFORCEMENT", "off");
    await expect(checkQuota(makePool([]) as never, "proj-1")).resolves.toEqual({ allowed: true });
    vi.unstubAllEnvs();
  });

  it("allows usage while allowance remains", async () => {
    const pool = makePool([{ rows: [{ org_id: "org-1" }] }, { rows: [{ ...activeState, token_allowance_used: "500000" }] }]);
    await expect(checkQuota(pool as never, "proj-1")).resolves.toEqual({ allowed: true });
  });

  it("falls through to credit balance once the allowance is exhausted", async () => {
    const pool = makePool([
      { rows: [{ org_id: "org-1" }] },
      { rows: [{ ...activeState, token_allowance_used: "2000000", credit_balance_cents: "500" }] }
    ]);
    await expect(checkQuota(pool as never, "proj-1")).resolves.toEqual({ allowed: true });
  });

  it("blocks once both the allowance and credit balance are exhausted", async () => {
    const pool = makePool([
      { rows: [{ org_id: "org-1" }] },
      { rows: [{ ...activeState, token_allowance_used: "2000000", credit_balance_cents: "0" }] }
    ]);
    const result = await checkQuota(pool as never, "proj-1");
    expect(result.allowed).toBe(false);
    expect(result.reason).toBeTruthy();
  });

  it("treats a byom_discount subscription as having zero allowance — draws straight from credit", async () => {
    const pool = makePool([
      { rows: [{ org_id: "org-1" }] },
      { rows: [{ ...activeState, byom_discount: true, credit_balance_cents: "0" }] }
    ]);
    const result = await checkQuota(pool as never, "proj-1");
    expect(result.allowed).toBe(false);
  });

  it("ends a stale trial as past_due, not active: only a payment activates", async () => {
    const pastTrial = new Date(Date.now() - 1000).toISOString();
    const pool = makePool([
      { rows: [{ org_id: "org-1" }] },
      { rows: [{ ...activeState, status: "trialing", trial_ends_at: pastTrial }] },
      { rows: [] } // the UPDATE ... SET status = 'past_due'
    ]);
    await expect(checkQuota(pool as never, "proj-1")).resolves.toMatchObject({ allowed: false });
    const updateCall = findCall(pool.query, "SET status = 'past_due'");
    expect(updateCall?.[1]).toEqual(["org-1"]);
  });

  it("does not flip a trial that hasn't ended yet", async () => {
    const futureTrial = new Date(Date.now() + 1000 * 60 * 60).toISOString();
    const pool = makePool([{ rows: [{ org_id: "org-1" }] }, { rows: [{ ...activeState, status: "trialing", trial_ends_at: futureTrial }] }]);
    await checkQuota(pool as never, "proj-1");
    expect(pool.query).toHaveBeenCalledTimes(2);
  });
});

describe("recordUsage", () => {
  const input = { projectId: "proj-1", provider: "gemini", inputTokens: 1000, outputTokens: 200 };

  it("does nothing for a project whose org doesn't exist", async () => {
    const pool = makePool([{ rows: [] }]);
    await recordUsage(pool as never, input);
    expect(pool.query).toHaveBeenCalledTimes(1);
  });

  it("does nothing for an org that hasn't chosen a plan", async () => {
    const pool = makePool([{ rows: [{ org_id: "org-1" }] }, { rows: [] }]);
    await recordUsage(pool as never, input);
    expect(pool.query).toHaveBeenCalledTimes(2);
  });

  it("bills against the allowance and inserts a token_usage_events row when allowance remains", async () => {
    const pool = makePool([
      { rows: [{ org_id: "org-1" }] },
      { rows: [activeState] },
      { rows: [] }, // UPDATE token_allowance_used
      { rows: [] } // INSERT token_usage_events
    ]);
    await recordUsage(pool as never, input);

    const allowanceUpdate = findCall(pool.query, "token_allowance_used = token_allowance_used");
    expect(allowanceUpdate?.[1]).toEqual(["org-1", 1200]);

    const insert = findCall(pool.query, "INSERT INTO token_usage_events");
    expect(insert?.[1]).toEqual(["org-1", "proj-1", "gemini", 1000, 200, "allowance", expect.any(Number)]);
  });

  it("bills against credit once the allowance is exhausted", async () => {
    const pool = makePool([
      { rows: [{ org_id: "org-1" }] },
      { rows: [{ ...activeState, token_allowance_used: "2000000" }] },
      { rows: [] }, // UPDATE credit_balance_cents
      { rows: [] } // INSERT token_usage_events
    ]);
    await recordUsage(pool as never, input);

    const creditUpdate = findCall(pool.query, "credit_balance_cents = credit_balance_cents");
    expect(creditUpdate).toBeTruthy();

    const insert = findCall(pool.query, "INSERT INTO token_usage_events");
    expect(insert?.[1]?.[5]).toBe("credit");
  });

  it("computes cost_paise proportional to the plan's own token_price_paise rate", async () => {
    // Starter: 2,000,000 tokens for 15,000 paise -> 1200 tokens costs 9 paise, rounded
    const pool = makePool([
      { rows: [{ org_id: "org-1" }] },
      { rows: [activeState] },
      { rows: [] },
      { rows: [] }
    ]);
    await recordUsage(pool as never, input);

    const insert = findCall(pool.query, "INSERT INTO token_usage_events");
    expect(insert?.[1]?.[6]).toBe(Math.round((1200 / 2000000) * 15000));
  });
});
