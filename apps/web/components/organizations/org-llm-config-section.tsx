"use client";

import { useEffect, useState } from "react";
import { Plus, Settings2, Sparkles, Trash2 } from "lucide-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ApiError } from "@/lib/api-client";
import { useOrgPermissions } from "@/lib/use-org-permissions";
import { listProjects, type Project } from "@/lib/projects-api";
import { listRoles, type Role } from "@/lib/roles-api";
import {
  createLlmInstance,
  deleteLlmInstance,
  getInstanceGrants,
  getProjectLlmInstances,
  listLlmInstances,
  llmConfigKeys,
  setInstanceGrants,
  setProjectLlmDefault,
  type LlmInstanceSummary,
  type LlmProviderId,
  type SupportedProvider,
} from "@/lib/llm-config-api";

function toErrorMessage(err: unknown): string {
  return err instanceof ApiError ? err.message : "Something went wrong.";
}

/**
 * An org-owned library of BYOM instances — not one config per org anymore.
 * Each instance is independently grantable to specific projects by role
 * ("Manage access"), including instances of the same provider on different
 * keys, and local/self-hosted (Ollama) instances alike: there's nothing
 * provider-specific here, access is the same per-instance-per-project-role
 * grant for every provider.
 */
export function OrgLlmConfigSection({ orgId }: { orgId: string }) {
  const queryClient = useQueryClient();
  const permissions = useOrgPermissions(orgId);
  const canManage = permissions.has("org:ai:manage");

  const instancesQuery = useQuery({ queryKey: llmConfigKeys.list(orgId), queryFn: () => listLlmInstances(orgId) });
  const instances = instancesQuery.data?.instances ?? [];
  const supportedProviders = instancesQuery.data?.supportedProviders ?? [];

  const [createOpen, setCreateOpen] = useState(false);
  const [accessInstance, setAccessInstance] = useState<LlmInstanceSummary | null>(null);
  const [error, setError] = useState<string | null>(null);

  function invalidate() {
    return queryClient.invalidateQueries({ queryKey: llmConfigKeys.list(orgId) });
  }

  const deleteMutation = useMutation({
    mutationFn: (instanceId: string) => deleteLlmInstance(orgId, instanceId),
    onSuccess: async () => {
      await invalidate();
      setError(null);
      toast.success("Instance removed");
    },
    onError: (err) => {
      const message = toErrorMessage(err);
      setError(message);
      toast.error(message);
    },
  });

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between">
        <div>
          <CardTitle>AI models</CardTitle>
          <CardDescription>
            Bring your own model: configure named LLM instances — including several of the same provider on
            different keys, or a local/self-hosted one — then decide which roles can use each in which project.
            Projects with nothing granted use the platform default.
          </CardDescription>
        </div>
        {canManage && (
          <Button size="sm" onClick={() => setCreateOpen(true)}>
            <Plus className="size-4" />
            Add instance
          </Button>
        )}
      </CardHeader>
      <CardContent className="space-y-3">
        {instancesQuery.isLoading || permissions.isLoading ? (
          <div className="h-24 w-full animate-pulse rounded bg-muted" />
        ) : instances.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No AI model instances configured — every project in this organization uses the platform default.
          </p>
        ) : (
          <ul className="space-y-1.5">
            {instances.map((instance) => (
              <li
                key={instance.id}
                className="flex items-center gap-3 rounded-md border border-border px-3 py-2.5 text-sm"
              >
                <Sparkles className="size-4 shrink-0 text-muted-foreground" />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate font-medium">{instance.label}</span>
                    <Badge variant="outline">
                      {supportedProviders.find((p) => p.id === instance.provider)?.label ?? instance.provider}
                    </Badge>
                  </div>
                  {instance.model && <p className="truncate text-xs text-muted-foreground">{instance.model}</p>}
                </div>
                {canManage && (
                  <>
                    <Button variant="outline" size="sm" onClick={() => setAccessInstance(instance)}>
                      <Settings2 className="size-4" />
                      Manage access
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      onClick={() => deleteMutation.mutate(instance.id)}
                      disabled={deleteMutation.isPending}
                      aria-label={`Delete ${instance.label}`}
                    >
                      <Trash2 className="size-4" />
                    </Button>
                  </>
                )}
              </li>
            ))}
          </ul>
        )}

        {error && <p className="text-sm text-destructive">{error}</p>}
      </CardContent>

      <CreateInstanceDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        orgId={orgId}
        supportedProviders={supportedProviders}
        onCreated={invalidate}
      />
      {accessInstance && (
        <ManageAccessDialog
          orgId={orgId}
          instance={accessInstance}
          open={accessInstance !== null}
          onOpenChange={(open) => !open && setAccessInstance(null)}
        />
      )}
    </Card>
  );
}

function CreateInstanceDialog({
  open,
  onOpenChange,
  orgId,
  supportedProviders,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  orgId: string;
  supportedProviders: SupportedProvider[];
  onCreated: () => Promise<unknown>;
}) {
  const [label, setLabel] = useState("");
  const [provider, setProvider] = useState<LlmProviderId | "">("");
  const [apiKey, setApiKey] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [model, setModel] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setLabel("");
      setProvider("");
      setApiKey("");
      setBaseUrl("");
      setModel("");
      setError(null);
    }
  }, [open]);

  const selectedMeta = supportedProviders.find((p) => p.id === provider);

  const createMutation = useMutation({
    mutationFn: () =>
      createLlmInstance(orgId, {
        label: label.trim(),
        provider: provider as LlmProviderId,
        apiKey: apiKey.trim() ? apiKey.trim() : undefined,
        baseUrl: baseUrl.trim() ? baseUrl.trim() : undefined,
        model: model.trim() ? model.trim() : undefined,
      }),
    onSuccess: async () => {
      await onCreated();
      onOpenChange(false);
      toast.success("Instance added");
    },
    onError: (err) => setError(toErrorMessage(err)),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Add AI model instance</DialogTitle>
          <DialogDescription>
            The provider can't be changed after creation — add a new instance instead if you need a different one.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3 py-2">
          <div className="space-y-1.5">
            <Label htmlFor="instance-label">Label</Label>
            <Input
              id="instance-label"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="e.g. Team A Claude key"
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="instance-provider">Provider</Label>
            <Select value={provider} onValueChange={(v) => setProvider(v as LlmProviderId)}>
              <SelectTrigger id="instance-provider" className="w-full">
                <SelectValue placeholder="Select a provider" />
              </SelectTrigger>
              <SelectContent>
                {supportedProviders.map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    {p.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {selectedMeta?.requiresApiKey && (
            <div className="space-y-1.5">
              <Label htmlFor="instance-api-key">API key</Label>
              <Input id="instance-api-key" type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder="sk-..." />
            </div>
          )}

          {selectedMeta?.requiresBaseUrl && (
            <div className="space-y-1.5">
              <Label htmlFor="instance-base-url">Base URL</Label>
              <Input
                id="instance-base-url"
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder="http://localhost:11434"
              />
            </div>
          )}

          {selectedMeta && (
            <div className="space-y-1.5">
              <Label htmlFor="instance-model">Model (optional)</Label>
              <Input
                id="instance-model"
                value={model}
                onChange={(e) => setModel(e.target.value)}
                placeholder="Uses the provider's default when left blank"
              />
            </div>
          )}

          {error && <p className="text-sm text-destructive">{error}</p>}
        </div>

        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button disabled={!label.trim() || !provider || createMutation.isPending} onClick={() => createMutation.mutate()}>
            {createMutation.isPending ? "Adding..." : "Add instance"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ManageAccessDialog({
  orgId,
  instance,
  open,
  onOpenChange,
}: {
  orgId: string;
  instance: LlmInstanceSummary;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [projectId, setProjectId] = useState("");
  const [draft, setDraft] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);

  const projectsQuery = useQuery({
    queryKey: ["orgs", orgId, "projects", "for-llm-access"],
    queryFn: () => listProjects({ orgId, limit: 100 }),
    enabled: open,
  });
  const projects: Project[] = projectsQuery.data?.items ?? [];

  const rolesQuery = useQuery({ queryKey: ["orgs", orgId, "roles"], queryFn: () => listRoles(orgId), enabled: open });
  const roles: Role[] = rolesQuery.data ?? [];

  const grantsQuery = useQuery({
    queryKey: ["orgs", orgId, "llm-config", instance.id, "grants"],
    queryFn: () => getInstanceGrants(orgId, instance.id),
    enabled: open,
  });

  // Best-effort: reflects the current admin's OWN accessible-instances view
  // for the selected project, since there's no separate admin-facing "raw
  // project default" read endpoint — accurate whenever the admin managing
  // access also holds a role granted here, which is the common case (org
  // admins typically have broad access), but can under-report for an edge
  // case where the admin has zero role grants in that specific project.
  const defaultQuery = useQuery({
    queryKey: ["projects", projectId, "llm-instances", "for-default-check"],
    queryFn: () => getProjectLlmInstances(projectId),
    enabled: open && projectId !== "",
  });
  const isCurrentDefault = defaultQuery.data?.defaultInstanceId === instance.id;

  useEffect(() => {
    if (!open) {
      setProjectId("");
      setError(null);
    }
  }, [open]);

  useEffect(() => {
    if (!projectId || !grantsQuery.data) {
      setDraft(new Set());
      return;
    }
    const existing = grantsQuery.data.find((g) => g.projectId === projectId);
    setDraft(new Set(existing?.roleIds ?? []));
  }, [projectId, grantsQuery.data]);

  const saveMutation = useMutation({
    mutationFn: () => setInstanceGrants(orgId, instance.id, projectId, [...draft]),
    onSuccess: () => {
      grantsQuery.refetch();
      toast.success("Access updated");
    },
    onError: (err) => setError(toErrorMessage(err)),
  });

  const defaultMutation = useMutation({
    mutationFn: (makeDefault: boolean) => setProjectLlmDefault(projectId, makeDefault ? instance.id : null),
    onSuccess: (_data, makeDefault) => {
      defaultQuery.refetch();
      toast.success(makeDefault ? "Set as this project's default" : "Cleared this project's default");
    },
    onError: (err) => setError(toErrorMessage(err)),
  });

  function toggleRole(roleId: string) {
    setDraft((prev) => {
      const next = new Set(prev);
      if (next.has(roleId)) next.delete(roleId);
      else next.add(roleId);
      return next;
    });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Manage access — {instance.label}</DialogTitle>
          <DialogDescription>Choose a project, then the roles allowed to use this instance there.</DialogDescription>
        </DialogHeader>

        <div className="space-y-3 py-2">
          <div className="space-y-1.5">
            <Label htmlFor="access-project">Project</Label>
            <Select value={projectId} onValueChange={setProjectId}>
              <SelectTrigger id="access-project" className="w-full">
                <SelectValue placeholder="Select a project" />
              </SelectTrigger>
              <SelectContent>
                {projects.map((project) => (
                  <SelectItem key={project.id} value={project.id}>
                    {project.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {projectId && (
            <>
              {rolesQuery.isLoading || grantsQuery.isLoading ? (
                <div className="h-16 animate-pulse rounded bg-muted" />
              ) : roles.length === 0 ? (
                <p className="text-sm text-muted-foreground">This organization has no roles yet — create one in the Roles tab first.</p>
              ) : (
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {roles.map((role) => (
                    <label key={role.id} className="flex items-center gap-2 text-sm">
                      <Checkbox checked={draft.has(role.id)} onCheckedChange={() => toggleRole(role.id)} />
                      {role.name}
                    </label>
                  ))}
                </div>
              )}

              <Button size="sm" disabled={saveMutation.isPending} onClick={() => saveMutation.mutate()}>
                {saveMutation.isPending ? "Saving..." : "Save access"}
              </Button>

              <label className="flex items-center gap-2 border-t border-border pt-3 text-sm">
                <Checkbox
                  checked={isCurrentDefault}
                  disabled={defaultMutation.isPending || draft.size === 0}
                  onCheckedChange={(checked) => defaultMutation.mutate(checked === true)}
                />
                Set as this project&apos;s default (auto-selected in chat)
              </label>
            </>
          )}

          {error && <p className="text-sm text-destructive">{error}</p>}
        </div>

        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
