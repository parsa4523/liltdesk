import {
  Check,
  Clock,
  FileText,
  History,
  MessageSquare,
  MessageSquarePlus,
  Pencil,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { useMemo, useState } from "react";

import { cn } from "@/lib/utils";

import type { ChatThreadRecord } from "../../../shared/types/ai";

export interface ChatHistoryViewProps {
  activeDocumentHash?: string;
  activeThreadId: string | null;
  documentThreads: readonly ChatThreadRecord[];
  recentThreads: readonly ChatThreadRecord[];
  onClose: () => void;
  onCreateNewChat: () => void;
  onDeleteThread: (thread: ChatThreadRecord) => void;
  onOpenOtherDocThread?: (thread: ChatThreadRecord) => void;
  onRenameThread: (thread: ChatThreadRecord, nextTitle: string) => void;
  onSelectThread: (threadId: string) => void;
}

const formatRelativeTime = (timestamp: number): string => {
  const diffMs = Math.max(0, Date.now() - timestamp);
  const minutes = Math.floor(diffMs / 60_000);
  if (minutes < 1) {
    return "Just now";
  }
  if (minutes < 60) {
    return `${minutes}m ago`;
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return `${hours}h ago`;
  }
  const days = Math.floor(hours / 24);
  if (days < 30) {
    return `${days}d ago`;
  }
  return new Date(timestamp).toLocaleDateString();
};

const matchesQuery = (thread: ChatThreadRecord, query: string): boolean => {
  if (!query) {
    return true;
  }
  const q = query.toLowerCase();
  return (
    thread.title.toLowerCase().includes(q) ||
    (thread.lastMessagePreview?.toLowerCase().includes(q) ?? false) ||
    (thread.documentTitle?.toLowerCase().includes(q) ?? false)
  );
};

interface ThreadRowProps {
  isActive: boolean;
  isEditing: boolean;
  editDraft: string;
  showDocumentBadge?: boolean;
  thread: ChatThreadRecord;
  onCancelEdit: () => void;
  onChangeEditDraft: (value: string) => void;
  onCommitEdit: () => void;
  onDelete: () => void;
  onSelect: () => void;
  onStartEdit: () => void;
}

const ThreadRow = ({
  isActive,
  isEditing,
  editDraft,
  showDocumentBadge = false,
  thread,
  onCancelEdit,
  onChangeEditDraft,
  onCommitEdit,
  onDelete,
  onSelect,
  onStartEdit,
}: ThreadRowProps) => {
  const messageCount = thread.messageCount ?? 0;

  if (isEditing) {
    return (
      <div className="rounded-xl bg-white/[0.08] p-2.5 ring-1 ring-white/[0.16]">
        <form
          className="flex items-center gap-1.5"
          onSubmit={(event) => {
            event.preventDefault();
            onCommitEdit();
          }}
        >
          <input
            aria-label="Rename chat session"
            autoFocus
            className="text-foreground min-w-0 flex-1 rounded-md bg-black/30 px-2 py-1 text-xs outline-none focus:ring-1 focus:ring-white/30"
            onChange={(event) => onChangeEditDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.stopPropagation();
                onCancelEdit();
              }
            }}
            type="text"
            value={editDraft}
          />
          <button
            aria-label="Save title"
            className="text-positive hover:bg-positive/15 inline-flex size-6 cursor-pointer items-center justify-center rounded-md"
            type="submit"
          >
            <Check className="size-3.5" />
          </button>
          <button
            aria-label="Cancel rename"
            className="text-muted-foreground hover:text-foreground inline-flex size-6 cursor-pointer items-center justify-center rounded-md hover:bg-white/[0.08]"
            onClick={onCancelEdit}
            type="button"
          >
            <X className="size-3.5" />
          </button>
        </form>
      </div>
    );
  }

  return (
    <div
      className={cn(
        "group relative rounded-xl transition-colors",
        isActive
          ? "bg-white/[0.1] ring-1 ring-white/[0.14]"
          : "bg-white/[0.03] hover:bg-white/[0.07]"
      )}
    >
      <button
        className="block w-full cursor-pointer rounded-xl p-2.5 pr-14 text-left"
        onClick={onSelect}
        type="button"
      >
        <div className="flex items-center gap-1.5">
          {isActive ? (
            <span
              aria-hidden="true"
              className="bg-positive size-1.5 shrink-0 rounded-full"
            />
          ) : (
            <MessageSquare className="text-muted-foreground/70 size-3 shrink-0" />
          )}
          <span
            className={cn(
              "truncate text-xs",
              isActive
                ? "text-foreground font-semibold"
                : "text-foreground/90 font-medium"
            )}
            title={thread.title}
          >
            {thread.title}
          </span>
        </div>

        {showDocumentBadge && thread.documentTitle ? (
          <div className="text-muted-foreground mt-1 flex items-center gap-1 text-[10px]">
            <FileText className="size-2.5 shrink-0 opacity-75" />
            <span className="truncate">{thread.documentTitle}</span>
          </div>
        ) : null}

        {thread.lastMessagePreview ? (
          <p className="text-muted-foreground/85 mt-1 line-clamp-2 text-[11px] leading-snug">
            {thread.lastMessagePreview}
          </p>
        ) : (
          <p className="text-muted-foreground/55 mt-1 text-[11px] italic">
            No messages yet
          </p>
        )}

        <div className="text-muted-foreground/70 mt-1.5 flex items-center gap-2 text-[10px]">
          <span className="inline-flex items-center gap-1">
            <Clock className="size-2.5" />
            {formatRelativeTime(thread.updatedAt)}
          </span>
          {messageCount > 0 ? (
            <span className="font-mono">
              · {messageCount} {messageCount === 1 ? "msg" : "msgs"}
            </span>
          ) : null}
        </div>
      </button>

      <div className="absolute top-2 right-2 flex items-center gap-0.5 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
        {showDocumentBadge ? null : (
          <button
            aria-label={`Rename "${thread.title}"`}
            className="text-muted-foreground hover:text-foreground inline-flex size-6 cursor-pointer items-center justify-center rounded-md hover:bg-white/[0.1]"
            onClick={(event) => {
              event.stopPropagation();
              onStartEdit();
            }}
            title="Rename chat"
            type="button"
          >
            <Pencil className="size-3" />
          </button>
        )}
        <button
          aria-label={`Delete "${thread.title}"`}
          className="text-muted-foreground hover:bg-negative/15 hover:text-negative inline-flex size-6 cursor-pointer items-center justify-center rounded-md"
          onClick={(event) => {
            event.stopPropagation();
            onDelete();
          }}
          title="Delete chat"
          type="button"
        >
          <Trash2 className="size-3" />
        </button>
      </div>
    </div>
  );
};

export const ChatHistoryView = ({
  activeDocumentHash,
  activeThreadId,
  documentThreads,
  recentThreads,
  onClose,
  onCreateNewChat,
  onDeleteThread,
  onOpenOtherDocThread,
  onRenameThread,
  onSelectThread,
}: ChatHistoryViewProps) => {
  const [query, setQuery] = useState("");
  const [editingThreadId, setEditingThreadId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState("");

  const trimmedQuery = query.trim();

  const filteredDocThreads = useMemo(
    () => documentThreads.filter((t) => matchesQuery(t, trimmedQuery)),
    [documentThreads, trimmedQuery]
  );

  const otherDocThreads = useMemo(
    () =>
      recentThreads.filter(
        (t) =>
          t.documentHash !== activeDocumentHash && matchesQuery(t, trimmedQuery)
      ),
    [activeDocumentHash, recentThreads, trimmedQuery]
  );

  const handleCommitEdit = (thread: ChatThreadRecord): void => {
    const nextTitle = editDraft.trim();
    setEditingThreadId(null);
    if (nextTitle && nextTitle !== thread.title) {
      onRenameThread(thread, nextTitle);
    }
  };

  const hasAnyResults =
    filteredDocThreads.length > 0 || otherDocThreads.length > 0;

  return (
    <div
      aria-label="Previous chat sessions"
      className="flex min-h-0 flex-1 flex-col overflow-hidden"
    >
      {/* Top search & actions */}
      <div className="shrink-0 space-y-2 border-b border-white/[0.06] px-3.5 py-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold">
            <History className="text-muted-foreground size-3.5" />
            <span>Previous Chats</span>
          </div>
          <div className="flex items-center gap-1">
            {activeDocumentHash ? (
              <button
                className="text-foreground/90 inline-flex cursor-pointer items-center gap-1 rounded-full bg-white/[0.08] px-2.5 py-1 text-[11px] font-medium transition-colors hover:bg-white/[0.14]"
                onClick={onCreateNewChat}
                type="button"
              >
                <MessageSquarePlus className="size-3" />
                <span>New</span>
              </button>
            ) : null}
            <button
              aria-label="Back to active chat"
              className="text-muted-foreground hover:text-foreground inline-flex size-6 cursor-pointer items-center justify-center rounded-lg hover:bg-white/[0.08]"
              onClick={onClose}
              title="Back to chat"
              type="button"
            >
              <X className="size-3.5" />
            </button>
          </div>
        </div>

        <div className="flex items-center gap-2 rounded-xl bg-black/25 px-2.5 py-1.5 ring-1 ring-white/[0.07] focus-within:ring-white/[0.18]">
          <Search className="text-muted-foreground size-3.5 shrink-0" />
          <input
            aria-label="Search previous chats"
            className="text-foreground placeholder:text-muted-foreground/70 min-w-0 flex-1 bg-transparent text-xs outline-none"
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                onClose();
              }
            }}
            placeholder="Search conversations…"
            type="text"
            value={query}
          />
          {query ? (
            <button
              aria-label="Clear search"
              className="text-muted-foreground hover:text-foreground cursor-pointer rounded p-0.5"
              onClick={() => setQuery("")}
              type="button"
            >
              <X className="size-3" />
            </button>
          ) : null}
        </div>
      </div>

      {/* Thread list */}
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-3.5 py-3">
        {activeDocumentHash ? (
          <section className="space-y-1.5">
            <h3 className="text-muted-foreground px-1 text-[10px] font-semibold tracking-wider uppercase">
              This Document ({filteredDocThreads.length})
            </h3>
            {filteredDocThreads.length > 0 ? (
              <div className="space-y-1.5">
                {filteredDocThreads.map((thread) => (
                  <ThreadRow
                    editDraft={editDraft}
                    isActive={thread.id === activeThreadId}
                    isEditing={editingThreadId === thread.id}
                    key={thread.id}
                    onCancelEdit={() => setEditingThreadId(null)}
                    onChangeEditDraft={setEditDraft}
                    onCommitEdit={() => handleCommitEdit(thread)}
                    onDelete={() => onDeleteThread(thread)}
                    onSelect={() => {
                      onSelectThread(thread.id);
                      onClose();
                    }}
                    onStartEdit={() => {
                      setEditingThreadId(thread.id);
                      setEditDraft(thread.title);
                    }}
                    thread={thread}
                  />
                ))}
              </div>
            ) : (
              <p className="text-muted-foreground/70 px-1 py-2 text-xs">
                {trimmedQuery
                  ? "No matching chats in this document."
                  : "No previous chats for this document yet."}
              </p>
            )}
          </section>
        ) : null}

        {otherDocThreads.length > 0 ? (
          <section className="space-y-1.5">
            <h3 className="text-muted-foreground px-1 text-[10px] font-semibold tracking-wider uppercase">
              {activeDocumentHash ? "Other Documents" : "Recent Chats"} (
              {otherDocThreads.length})
            </h3>
            <div className="space-y-1.5">
              {otherDocThreads.map((thread) => (
                <ThreadRow
                  editDraft=""
                  isActive={false}
                  isEditing={false}
                  key={`${thread.documentHash}:${thread.id}`}
                  onCancelEdit={() => {
                    // Rename only enabled on active document threads
                  }}
                  onChangeEditDraft={() => {
                    // Rename only enabled on active document threads
                  }}
                  onCommitEdit={() => {
                    // Rename only enabled on active document threads
                  }}
                  onDelete={() => onDeleteThread(thread)}
                  onSelect={() => {
                    onOpenOtherDocThread?.(thread);
                    onClose();
                  }}
                  onStartEdit={() => {
                    // Rename only enabled on active document threads
                  }}
                  showDocumentBadge
                  thread={thread}
                />
              ))}
            </div>
          </section>
        ) : null}

        {hasAnyResults ? null : (
          <div className="text-muted-foreground flex flex-col items-center justify-center gap-2 py-10 text-center">
            <div className="flex size-9 items-center justify-center rounded-2xl bg-white/[0.05]">
              <History className="text-muted-foreground/70 size-4" />
            </div>
            <p className="text-foreground/80 text-xs font-medium">
              {trimmedQuery ? "No matching chats" : "No chat history yet"}
            </p>
            <p className="text-muted-foreground max-w-[200px] text-[11px] leading-relaxed">
              {trimmedQuery
                ? `No conversations matched "${trimmedQuery}".`
                : "Conversations are saved automatically per PDF so you can resume them anytime."}
            </p>
          </div>
        )}
      </div>
    </div>
  );
};
