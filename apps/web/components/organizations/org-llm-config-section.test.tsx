import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createQueryWrapper } from "@/test-utils/react-query";
import type { LlmInstancesResponse } from "@/lib/llm-config-api";

const {
  listLlmInstances,
  createLlmInstance,
  deleteLlmInstance,
  getInstanceGrants,
  setInstanceGrants,
  setProjectLlmDefault,
  getProjectLlmInstances,
} = vi.hoisted(() => ({
  listLlmInstances: vi.fn(),
  createLlmInstance: vi.fn(),
  deleteLlmInstance: vi.fn(),
  getInstanceGrants: vi.fn(),
  setInstanceGrants: vi.fn(),
  setProjectLlmDefault: vi.fn(),
  getProjectLlmInstances: vi.fn(),
}));
vi.mock("@/lib/llm-config-api", async () => {
  const actual = await vi.importActual<typeof import("@/lib/llm-config-api")>("@/lib/llm-config-api");
  return {
    ...actual,
    listLlmInstances,
    createLlmInstance,
    deleteLlmInstance,
    getInstanceGrants,
    setInstanceGrants,
    setProjectLlmDefault,
    getProjectLlmInstances,
  };
});

const { getMyOrgPermissions } = vi.hoisted(() => ({ getMyOrgPermissions: vi.fn() }));
vi.mock("@/lib/orgs-api", async () => {
  const actual = await vi.importActual<typeof import("@/lib/orgs-api")>("@/lib/orgs-api");
  return { ...actual, getMyOrgPermissions };
});

const { listProjects } = vi.hoisted(() => ({ listProjects: vi.fn() }));
vi.mock("@/lib/projects-api", async () => {
  const actual = await vi.importActual<typeof import("@/lib/projects-api")>("@/lib/projects-api");
  return { ...actual, listProjects };
});

const { listRoles } = vi.hoisted(() => ({ listRoles: vi.fn() }));
vi.mock("@/lib/roles-api", async () => {
  const actual = await vi.importActual<typeof import("@/lib/roles-api")>("@/lib/roles-api");
  return { ...actual, listRoles };
});

import { OrgLlmConfigSection } from "./org-llm-config-section";

const SUPPORTED_PROVIDERS = [
  { id: "claude" as const, label: "Claude (Anthropic)", requiresApiKey: true, requiresBaseUrl: false },
  { id: "ollama" as const, label: "Ollama (self-hosted)", requiresApiKey: false, requiresBaseUrl: true },
];

const empty: LlmInstancesResponse = { instances: [], supportedProviders: SUPPORTED_PROVIDERS };
const withOne: LlmInstancesResponse = {
  instances: [{ id: "inst-1", label: "Team key", provider: "claude", model: "claude-opus-5", baseUrl: null, hasApiKey: true }],
  supportedProviders: SUPPORTED_PROVIDERS,
};

function renderSection() {
  return render(<OrgLlmConfigSection orgId="org-1" />, { wrapper: createQueryWrapper() });
}

describe("OrgLlmConfigSection", () => {
  beforeEach(() => {
    listLlmInstances.mockReset();
    createLlmInstance.mockReset();
    deleteLlmInstance.mockReset();
    getInstanceGrants.mockReset();
    setInstanceGrants.mockReset();
    setProjectLlmDefault.mockReset();
    getProjectLlmInstances.mockReset();
    getMyOrgPermissions.mockReset();
    listProjects.mockReset();
    listRoles.mockReset();

    listProjects.mockResolvedValue({ items: [{ id: "proj-1", orgId: "org-1", name: "Project One", status: "active" }], page: 1, limit: 100, total: 1 });
    listRoles.mockResolvedValue([{ id: "role-1", orgId: "org-1", scope: "org", name: "Developer", isSystem: true }]);
    getInstanceGrants.mockResolvedValue([]);
    getProjectLlmInstances.mockResolvedValue({ instances: [], defaultInstanceId: null });
  });

  it("shows the empty-state note and no add button when the caller lacks org:ai:manage", async () => {
    getMyOrgPermissions.mockResolvedValue([]);
    listLlmInstances.mockResolvedValue(empty);
    renderSection();

    expect(await screen.findByText(/no ai model instances configured/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /add instance/i })).not.toBeInTheDocument();
  });

  it("lists each configured instance with its provider badge and model", async () => {
    getMyOrgPermissions.mockResolvedValue(["org:ai:manage"]);
    listLlmInstances.mockResolvedValue(withOne);
    renderSection();

    expect(await screen.findByText("Team key")).toBeInTheDocument();
    expect(screen.getByText("Claude (Anthropic)")).toBeInTheDocument();
    expect(screen.getByText("claude-opus-5")).toBeInTheDocument();
  });

  it("creates a new instance, swapping to a base URL field for ollama", async () => {
    getMyOrgPermissions.mockResolvedValue(["org:ai:manage"]);
    listLlmInstances.mockResolvedValue(empty);
    createLlmInstance.mockResolvedValue({ id: "inst-2", label: "Local", provider: "ollama", model: null, baseUrl: "http://localhost:11434", hasApiKey: false });
    const user = userEvent.setup();
    renderSection();

    await user.click(await screen.findByRole("button", { name: /add instance/i }));
    await user.type(await screen.findByLabelText(/label/i), "Local");
    await user.click(screen.getByLabelText(/provider/i));
    await user.click(await screen.findByText("Ollama (self-hosted)"));
    expect(await screen.findByLabelText(/base url/i)).toBeInTheDocument();
    expect(screen.queryByLabelText(/api key/i)).not.toBeInTheDocument();
    await user.type(screen.getByLabelText(/base url/i), "http://localhost:11434");
    await user.click(screen.getByRole("button", { name: /^add instance$/i }));

    await waitFor(() =>
      expect(createLlmInstance).toHaveBeenCalledWith("org-1", {
        label: "Local",
        provider: "ollama",
        apiKey: undefined,
        baseUrl: "http://localhost:11434",
        model: undefined,
      }),
    );
  });

  it("deletes an instance", async () => {
    getMyOrgPermissions.mockResolvedValue(["org:ai:manage"]);
    listLlmInstances.mockResolvedValue(withOne);
    deleteLlmInstance.mockResolvedValue(undefined);
    const user = userEvent.setup();
    renderSection();

    await user.click(await screen.findByRole("button", { name: /delete team key/i }));

    await waitFor(() => expect(deleteLlmInstance).toHaveBeenCalledWith("org-1", "inst-1"));
  });

  it("opens Manage access, picks a project, and saves a role grant", async () => {
    getMyOrgPermissions.mockResolvedValue(["org:ai:manage"]);
    listLlmInstances.mockResolvedValue(withOne);
    setInstanceGrants.mockResolvedValue(undefined);
    const user = userEvent.setup();
    renderSection();

    await user.click(await screen.findByRole("button", { name: /manage access/i }));
    await user.click(await screen.findByLabelText(/project/i));
    await user.click(await screen.findByText("Project One"));
    await user.click(await screen.findByLabelText("Developer"));
    await user.click(screen.getByRole("button", { name: /save access/i }));

    await waitFor(() => expect(setInstanceGrants).toHaveBeenCalledWith("org-1", "inst-1", "proj-1", ["role-1"]));
  });

  it("sets an instance as a project's default once a role is granted", async () => {
    getMyOrgPermissions.mockResolvedValue(["org:ai:manage"]);
    listLlmInstances.mockResolvedValue(withOne);
    getInstanceGrants.mockResolvedValue([{ projectId: "proj-1", roleIds: ["role-1"] }]);
    setProjectLlmDefault.mockResolvedValue(undefined);
    const user = userEvent.setup();
    renderSection();

    await user.click(await screen.findByRole("button", { name: /manage access/i }));
    await user.click(await screen.findByLabelText(/project/i));
    await user.click(await screen.findByText("Project One"));
    await user.click(await screen.findByText(/set as this project's default/i));

    await waitFor(() => expect(setProjectLlmDefault).toHaveBeenCalledWith("proj-1", "inst-1"));
  });
});
