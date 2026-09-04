"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { MessageCircle, Plus, Send, Trash2 } from "lucide-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ApiError } from "@/lib/api-client";
import {
  conversationKeys,
  createConversation,
  deleteConversation,
  getConversation,
  listConversations,
  postMessage,
  type ConversationMessage,
  type RetrievalCitation,
} from "@/lib/conversations-api";
import { getProjectLlmInstances, llmConfigKeys } from "@/lib/llm-config-api";
import { CitationChip } from "./citation-chip";

function toErrorMessage(err: unknown): string {
  return err instanceof ApiError ? err.message : "Something went wrong.";
}

interface StreamingMessage {
  text: string;
  citations: RetrievalCitation[];
  fallback: boolean;
}

/** Self-contained (own queries/mutations), matching every other project route's convention. */
export function ProjectChatSection({ projectId }: { projectId: string }) {
  const queryClient = useQueryClient();
  const router = useRouter();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState<StreamingMessage | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);
  const [isSending, setIsSending] = useState(false);
  // Citations picked (via a chip's circle) from a past message, force-
  // included in the NEXT message's retrieval context — cleared once that
  // message is sent, same lifecycle as `input`.
  const [pickedCitations, setPickedCitations] = useState<RetrievalCitation[]>([]);
  const pickedCitationIds = new Set(pickedCitations.map((c) => c.id));
  const scrollRef = useRef<HTMLDivElement>(null);

  function toggleCitation(citation: RetrievalCitation) {
    setPickedCitations((prev) =>
      prev.some((c) => c.id === citation.id) ? prev.filter((c) => c.id !== citation.id) : [...prev, citation],
    );
  }

  function openInGraph(citation: RetrievalCitation) {
    if (!citation.path) return;
    router.push(`/dashboard/projects/${projectId}/graph?path=${encodeURIComponent(citation.path)}`);
  }

  const conversationsQuery = useQuery({
    queryKey: conversationKeys.list(projectId),
    queryFn: () => listConversations(projectId),
  });

  // Per-message, not per-conversation: whatever's selected here is what
  // the NEXT send uses, and stays selectable/switchable for every
  // following message in the same thread. Empty when the project has no
  // BYOM instances granted to the caller — the picker itself just doesn't
  // render then, same look as before this feature existed.
  const instancesQuery = useQuery({
    queryKey: llmConfigKeys.projectInstances(projectId),
    queryFn: () => getProjectLlmInstances(projectId),
  });
  const instances = instancesQuery.data?.instances ?? [];
  const [selectedInstanceId, setSelectedInstanceId] = useState<string | undefined>(undefined);

  useEffect(() => {
    if (instancesQuery.data && selectedInstanceId === undefined) {
      setSelectedInstanceId(instancesQuery.data.defaultInstanceId ?? undefined);
    }
  }, [instancesQuery.data, selectedInstanceId]);

  const detailQuery = useQuery({
    queryKey: conversationKeys.detail(projectId, selectedId ?? ""),
    queryFn: () => getConversation(projectId, selectedId as string),
    enabled: selectedId !== null,
  });

  const createMutation = useMutation({
    mutationFn: () => createConversation(projectId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: conversationKeys.list(projectId) });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (conversationId: string) => deleteConversation(projectId, conversationId),
    onSuccess: (_data, conversationId) => {
      queryClient.invalidateQueries({ queryKey: conversationKeys.list(projectId) });
      setSelectedId((current) => (current === conversationId ? null : current));
    },
  });

  useEffect(() => {
    const el = scrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [detailQuery.data, streaming]);

  async function handleSend() {
    const content = input.trim();
    if (!content || isSending) {
      return;
    }

    let conversationId = selectedId;
    if (!conversationId) {
      const conversation = await createMutation.mutateAsync();
      conversationId = conversation.id;
      setSelectedId(conversationId);
    }

    const pinnedCitationIds = pickedCitations.map((c) => c.id);
    setInput("");
    setPickedCitations([]);
    setSendError(null);
    setIsSending(true);
    setStreaming({ text: "", citations: [], fallback: false });

    try {
      await postMessage(
        projectId,
        conversationId,
        content,
        {
          onToken: (text) => setStreaming((prev) => (prev ? { ...prev, text: prev.text + text } : prev)),
          onDone: (citations) => setStreaming((prev) => (prev ? { ...prev, citations } : prev)),
          onFallback: (context, citations) => setStreaming({ text: context, citations, fallback: true }),
          onError: (message) => setSendError(message),
        },
        selectedInstanceId,
        pinnedCitationIds.length > 0 ? pinnedCitationIds : undefined,
      );
    } catch (err) {
      setSendError(toErrorMessage(err));
    } finally {
      setIsSending(false);
      // Wait for the persisted messages to actually land before clearing
      // the in-progress bubble — otherwise there's a visible flash where
      // the streamed reply disappears before the refetched list catches up.
      await queryClient.invalidateQueries({ queryKey: conversationKeys.detail(projectId, conversationId) });
      await queryClient.invalidateQueries({ queryKey: conversationKeys.list(projectId) });
      setStreaming(null);
    }
  }

  const conversations = conversationsQuery.data ?? [];
  const messages = detailQuery.data?.messages ?? [];

  return (
    <div className="flex h-full gap-4">
      <Card className="w-64 shrink-0 gap-0 py-3">
        <CardContent className="flex h-full flex-col gap-2 px-3">
          <Button size="sm" variant="outline" onClick={() => setSelectedId(null)}>
            <Plus className="size-4" />
            New conversation
          </Button>
          <div className="min-h-0 flex-1 space-y-1 overflow-auto">
            {conversationsQuery.isLoading ? (
              <div className="h-8 w-full animate-pulse rounded bg-muted" />
            ) : conversations.length === 0 ? (
              <p className="p-2 text-sm text-muted-foreground">No conversations yet.</p>
            ) : (
              conversations.map((conversation) => (
                <div
                  key={conversation.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => setSelectedId(conversation.id)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") setSelectedId(conversation.id);
                  }}
                  className={`group flex cursor-pointer items-center justify-between rounded-md px-2 py-1.5 text-sm hover:bg-muted ${
                    conversation.id === selectedId ? "bg-muted font-medium" : ""
                  }`}
                >
                  <span className="truncate">{conversation.title}</span>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className="opacity-0 group-hover:opacity-100"
                    onClick={(event) => {
                      event.stopPropagation();
                      deleteMutation.mutate(conversation.id);
                    }}
                    aria-label={`Delete ${conversation.title}`}
                  >
                    <Trash2 className="size-3.5" />
                  </Button>
                </div>
              ))
            )}
          </div>
        </CardContent>
      </Card>

      <Card className="flex flex-1 flex-col">
        <CardContent className="flex h-full min-h-0 flex-1 flex-col gap-3">
          <div ref={scrollRef} className="min-h-0 flex-1 space-y-4 overflow-auto">
            {!selectedId && !streaming ? (
              <div className="flex h-full flex-col items-center justify-center text-center text-muted-foreground">
                <MessageCircle className="mb-2 size-8" />
                <p className="text-sm">Ask a question about this project&apos;s code and history.</p>
              </div>
            ) : (
              <>
                {messages.map((message) => (
                  <ChatMessage
                    key={message.id}
                    message={message}
                    pickedIds={pickedCitationIds}
                    onTogglePick={toggleCitation}
                    onOpenGraph={openInGraph}
                  />
                ))}
                {streaming && (
                  <ChatMessage
                    message={{
                      id: "streaming",
                      role: "assistant",
                      content: streaming.text,
                      citations: streaming.citations,
                      synthesized: !streaming.fallback,
                      createdAt: new Date().toISOString(),
                    }}
                    pickedIds={pickedCitationIds}
                    onTogglePick={toggleCitation}
                    onOpenGraph={openInGraph}
                  />
                )}
              </>
            )}
          </div>

          {sendError && <p className="text-sm text-destructive">{sendError}</p>}

          {pickedCitations.length > 0 && (
            <div className="flex flex-wrap items-center gap-1">
              <span className="text-xs text-muted-foreground">Referencing:</span>
              {pickedCitations.map((citation) => (
                <CitationChip key={citation.id} citation={citation} picked onTogglePick={() => toggleCitation(citation)} />
              ))}
            </div>
          )}

          {instances.length > 0 && (
            <Select
              value={selectedInstanceId ?? "__default__"}
              onValueChange={(v) => setSelectedInstanceId(v === "__default__" ? undefined : v)}
            >
              <SelectTrigger size="sm" className="w-56 self-start" aria-label="AI model">
                <SelectValue placeholder="Platform default" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__default__">Platform default</SelectItem>
                {instances.map((instance) => (
                  <SelectItem key={instance.id} value={instance.id}>
                    {instance.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}

          <div className="flex shrink-0 gap-2">
            <Textarea
              value={input}
              onChange={(event) => setInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey) {
                  event.preventDefault();
                  handleSend();
                }
              }}
              placeholder="Ask a question..."
              className="min-h-[44px] resize-none"
              rows={1}
            />
            <Button onClick={handleSend} disabled={!input.trim() || isSending} size="icon" aria-label="Send message">
              <Send className="size-4" />
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

function ChatMessage({
  message,
  pickedIds,
  onTogglePick,
  onOpenGraph,
}: {
  message: ConversationMessage;
  pickedIds?: Set<string>;
  onTogglePick?: (citation: RetrievalCitation) => void;
  onOpenGraph?: (citation: RetrievalCitation) => void;
}) {
  const isUser = message.role === "user";
  return (
    <div className={`flex ${isUser ? "justify-end" : "justify-start"}`}>
      <div className={`max-w-[80%] rounded-lg px-3 py-2 text-sm ${isUser ? "bg-primary text-primary-foreground" : "bg-muted"}`}>
        <p className="whitespace-pre-wrap">{message.content}</p>
        {!message.synthesized && !isUser && (
          <p className="mt-1 text-xs italic text-muted-foreground">
            AI synthesis unavailable — showing raw retrieved context.
          </p>
        )}
        {message.citations.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-1">
            {message.citations.map((citation) => (
              <CitationChip
                key={citation.id}
                citation={citation}
                picked={pickedIds?.has(citation.id)}
                onTogglePick={onTogglePick ? () => onTogglePick(citation) : undefined}
                onOpenGraph={onOpenGraph ? () => onOpenGraph(citation) : undefined}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
