import { apiFetch, throwIfNotOk } from "./api-client";

export type LlmProviderId = "claude" | "gemini" | "openai" | "deepseek" | "ollama";

export interface SupportedProvider {
  id: LlmProviderId;
  label: string;
  requiresApiKey: boolean;
  requiresBaseUrl: boolean;
}

export interface LlmInstanceSummary {
  id: string;
  label: string;
  provider: LlmProviderId;
  model: string | null;
  baseUrl: string | null;
  hasApiKey: boolean;
}

export interface LlmInstancesResponse {
  instances: LlmInstanceSummary[];
  supportedProviders: SupportedProvider[];
}

export interface CreateLlmInstanceInput {
  label: string;
  provider: LlmProviderId;
  apiKey?: string;
  baseUrl?: string;
  model?: string;
}

export interface UpdateLlmInstanceInput {
  label?: string;
  // Omit to keep the currently-stored key.
  apiKey?: string;
  baseUrl?: string;
  model?: string;
}

export interface InstanceGrant {
  projectId: string;
  roleIds: string[];
}

export interface AccessibleInstances {
  instances: LlmInstanceSummary[];
  defaultInstanceId: string | null;
}

export const llmConfigKeys = {
  list: (orgId: string) => ["orgs", orgId, "llm-config"] as const,
  grants: (orgId: string, instanceId: string) => ["orgs", orgId, "llm-config", instanceId, "grants"] as const,
  projectInstances: (projectId: string) => ["projects", projectId, "llm-instances"] as const,
};

export async function listLlmInstances(orgId: string): Promise<LlmInstancesResponse> {
  const res = await apiFetch(`/api/v1/orgs/${orgId}/llm-config`);
  await throwIfNotOk(res);
  const body = (await res.json()) as { data: LlmInstancesResponse };
  return body.data;
}

export async function createLlmInstance(orgId: string, input: CreateLlmInstanceInput): Promise<LlmInstanceSummary> {
  const res = await apiFetch(`/api/v1/orgs/${orgId}/llm-config`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  await throwIfNotOk(res);
  const body = (await res.json()) as { data: LlmInstanceSummary };
  return body.data;
}

export async function updateLlmInstance(orgId: string, instanceId: string, input: UpdateLlmInstanceInput): Promise<LlmInstanceSummary> {
  const res = await apiFetch(`/api/v1/orgs/${orgId}/llm-config/${instanceId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  await throwIfNotOk(res);
  const body = (await res.json()) as { data: LlmInstanceSummary };
  return body.data;
}

export async function deleteLlmInstance(orgId: string, instanceId: string): Promise<void> {
  const res = await apiFetch(`/api/v1/orgs/${orgId}/llm-config/${instanceId}`, { method: "DELETE" });
  await throwIfNotOk(res);
}

export async function getInstanceGrants(orgId: string, instanceId: string): Promise<InstanceGrant[]> {
  const res = await apiFetch(`/api/v1/orgs/${orgId}/llm-config/${instanceId}/grants`);
  await throwIfNotOk(res);
  const body = (await res.json()) as { data: InstanceGrant[] };
  return body.data;
}

export async function setInstanceGrants(orgId: string, instanceId: string, projectId: string, roleIds: string[]): Promise<void> {
  const res = await apiFetch(`/api/v1/orgs/${orgId}/llm-config/${instanceId}/grants/${projectId}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ roleIds }),
  });
  await throwIfNotOk(res);
}

export async function setProjectLlmDefault(projectId: string, instanceId: string | null): Promise<void> {
  const res = await apiFetch(`/api/v1/projects/${projectId}/llm-default`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ instanceId }),
  });
  await throwIfNotOk(res);
}

// Self-serve: what the CURRENT user can pick from in this project's chat,
// plus which (if any) is the project's default. Powers project-chat-section.tsx's picker.
export async function getProjectLlmInstances(projectId: string): Promise<AccessibleInstances> {
  const res = await apiFetch(`/api/v1/projects/${projectId}/llm-instances`);
  await throwIfNotOk(res);
  const body = (await res.json()) as { data: AccessibleInstances };
  return body.data;
}
