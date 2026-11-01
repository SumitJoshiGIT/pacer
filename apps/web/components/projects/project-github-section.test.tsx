import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createQueryWrapper } from "@/test-utils/react-query";
import type { GithubRepoCandidate, IngestionEventSummary, Repository } from "@/lib/github-api";

const { getRepository, getCandidates, getEvents, getInstallUrl, addRepository, removeRepository, requestRepositorySync } = vi.hoisted(() => ({
  getRepository: vi.fn(),
  getCandidates: vi.fn(),
  getEvents: vi.fn(),
  getInstallUrl: vi.fn(),
  addRepository: vi.fn(),
  removeRepository: vi.fn(),
  requestRepositorySync: vi.fn(),
}));
vi.mock("@/lib/github-api", async () => {
  const actual = await vi.importActual<typeof import("@/lib/github-api")>("@/lib/github-api");
  return { ...actual, getRepository, getCandidates, getEvents, getInstallUrl, addRepository, removeRepository, requestRepositorySync };
});

import { ProjectGithubSection } from "./project-github-section";

const projectId = "p-1";

const repo: Repository = {
  id: "repo-1",
  projectId: "p-1",
  githubRepoId: "1",
  fullName: "acme/api",
  installationId: "10",
  state: "connected",
};

function renderSection() {
  return render(<ProjectGithubSection projectId={projectId} />, { wrapper: createQueryWrapper() });
}

describe("ProjectGithubSection", () => {
  beforeEach(() => {
    getRepository.mockReset();
    getCandidates.mockReset();
    getEvents.mockReset();
    getInstallUrl.mockReset();
    addRepository.mockReset();
    removeRepository.mockReset();
  });

  it("offers to connect GitHub and lists attachable candidates when no repo is connected", async () => {
    getRepository.mockResolvedValue(null);
    const candidates: GithubRepoCandidate[] = [{ githubRepoId: "2", fullName: "acme/worker", installationId: "10" }];
    getCandidates.mockResolvedValue(candidates);
    renderSection();

    expect(await screen.findByRole("button", { name: /connect github/i })).toBeInTheDocument();
    expect(await screen.findByText("acme/worker")).toBeInTheDocument();
  });

  it("shows the connected repo, its state, and recent events", async () => {
    getRepository.mockResolvedValue(repo);
    const events: IngestionEventSummary[] = [
      { id: "e-1", eventType: "push", deliveryId: "d-1", receivedAt: "2026-01-15T10:00:00.000Z" },
    ];
    getEvents.mockResolvedValue(events);
    renderSection();

    expect(await screen.findByText("acme/api")).toBeInTheDocument();
    expect(screen.getByText("Connected")).toBeInTheDocument();
    expect(await screen.findByText("push")).toBeInTheDocument();
  });

  it("shows a placeholder message when the connected repo has no events yet", async () => {
    getRepository.mockResolvedValue(repo);
    getEvents.mockResolvedValue([]);
    renderSection();

    expect(await screen.findByText(/no events yet/i)).toBeInTheDocument();
  });

  it("attaches a candidate repository", async () => {
    getRepository.mockResolvedValue(null);
    const candidates: GithubRepoCandidate[] = [{ githubRepoId: "2", fullName: "acme/worker", installationId: "10" }];
    getCandidates.mockResolvedValue(candidates);
    addRepository.mockResolvedValue({ ...repo, fullName: "acme/worker" });
    const user = userEvent.setup();
    renderSection();

    await screen.findByText("acme/worker");
    await user.click(screen.getByRole("button", { name: "Attach" }));

    await waitFor(() => expect(addRepository).toHaveBeenCalledWith("p-1", candidates[0]));
  });

  it("disconnects the connected repository", async () => {
    getRepository.mockResolvedValue(repo);
    getEvents.mockResolvedValue([]);
    removeRepository.mockResolvedValue(undefined);
    const user = userEvent.setup();
    renderSection();

    await screen.findByText("acme/api");
    await user.click(screen.getByRole("button", { name: /disconnect/i }));

    await waitFor(() => expect(removeRepository).toHaveBeenCalledWith("p-1"));
  });

  it("shows an error message when requesting the install URL fails", async () => {
    getRepository.mockResolvedValue(null);
    getCandidates.mockResolvedValue([]);
    getInstallUrl.mockRejectedValue(new Error("GitHub App not configured"));
    const user = userEvent.setup();
    renderSection();

    await user.click(await screen.findByRole("button", { name: /connect github/i }));
    expect(await screen.findByText("Something went wrong.")).toBeInTheDocument();
  });

  describe("repository sync", () => {
    const renderSection = () => render(<ProjectGithubSection projectId={projectId} />, { wrapper: createQueryWrapper() });

    it("requests a resync", async () => {
      getRepository.mockResolvedValue({ ...repo, state: "live_webhook" });
      getEvents.mockResolvedValue([]);
      requestRepositorySync.mockResolvedValue(undefined);
      renderSection();
      await userEvent.click(await screen.findByRole("button", { name: /resync/i }));
      await waitFor(() => expect(requestRepositorySync).toHaveBeenCalledWith(projectId));
    });

    it("disables resync while a sync is running", async () => {
      getRepository.mockResolvedValue({ ...repo, state: "indexing" });
      getEvents.mockResolvedValue([]);
      renderSection();
      expect(await screen.findByRole("button", { name: /resync/i })).toBeDisabled();
    });

    it("shows why the last sync failed", async () => {
      getRepository.mockResolvedValue({ ...repo, state: "error", syncError: "GitHub API request failed: 404" });
      getEvents.mockResolvedValue([]);
      renderSection();
      expect(await screen.findByText(/Last sync failed: GitHub API request failed: 404/)).toBeInTheDocument();
    });

    it("says when ownership history is still loading", async () => {
      getRepository.mockResolvedValue({ ...repo, state: "indexed", lastSyncedAt: "2026-06-01T00:00:00Z" });
      getEvents.mockResolvedValue([]);
      renderSection();
      expect(await screen.findByText(/ownership history still loading/)).toBeInTheDocument();
    });
  
    it.each([
      ["denied", /linked to another organization/],
      ["unverified", /Couldn't confirm this installation is yours/]
    ])("explains a %s setup outcome from the redirect", async (outcome, message) => {
      window.history.pushState({}, "", `?github_setup=${outcome}`);
      getRepository.mockResolvedValue(null);
      getCandidates.mockResolvedValue([]);
      renderSection();
      expect(await screen.findByText(message)).toBeInTheDocument();
      window.history.pushState({}, "", "/");
    });
  });
});
