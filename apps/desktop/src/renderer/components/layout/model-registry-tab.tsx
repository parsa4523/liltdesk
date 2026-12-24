import {
  AlertTriangle,
  AudioWaveform,
  CheckCircle2,
  ChevronDown,
  Database,
  Download,
  ExternalLink,
  Eye,
  FolderCog,
  FolderOpen,
  HardDrive,
  KeyRound,
  LayoutGrid,
  Loader2,
  MessageSquare,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  Sparkles,
  Trash2,
  Volume2,
  X,
} from "lucide-react";
import type { ReactNode } from "react";
import { useMemo, useState } from "react";

import { useWindowChromeState } from "@/components/layout/window-title-bar";
import { SearchableModelPicker } from "@/components/ui/model-picker";
import { Segmented } from "@/components/ui/segmented-control";
import {
  AUDIO_CPP_ALIGNER_LABELS,
  AUDIO_CPP_TTS_LABELS,
  buildAlignerRoleOptions,
  buildEmbeddingRoleOptions,
  buildLlmRoleOptions,
  buildTtsRoleOptions,
  makeOptionKey,
  TTS_PROVIDER_LABELS,
} from "@/lib/model-catalog";
import type { RoleModelOption } from "@/lib/model-catalog";
import { cn } from "@/lib/utils";

import type {
  DiscoveredLocalModel,
  EmbeddingProviderType,
  LlmProviderType,
  RemoteProviderModel,
} from "../../../shared/types/ai";
import type {
  AppSettings,
  SecretKeyStatus,
} from "../../../shared/types/settings";
import type {
  AudioCppAlignerModelId,
  AudioCppTtsModelId,
  LocalModelCategory,
  LocalModelId,
  LocalModelInfo,
  ModelDownloadProgress,
  ModelStorageInfo,
  TtsProviderId,
  VoiceProfile,
} from "../../../shared/types/tts";
import { Badge, Button, ToggleSwitch } from "../ui/primitives";

type CategoryFilter = "all" | LocalModelCategory;

interface CategoryMeta {
  description: string;
  id: LocalModelCategory;
  label: string;
  shortLabel: string;
}

const LOCAL_MODEL_CATEGORIES: readonly CategoryMeta[] = [
  {
    description:
      "Local neural speech synthesis models powered by audio.cpp (Metal / CPU).",
    id: "tts",
    label: "Speech / TTS",
    shortLabel: "Speech",
  },
  {
    description:
      "Forced audio-text aligners for exact word-level highlight sync during playback.",
    id: "aligner",
    label: "Word Aligners",
    shortLabel: "Aligners",
  },
  {
    description:
      "Local ONNX vector embedding models for offline hybrid semantic RAG search.",
    id: "embedding",
    label: "Embeddings (RAG)",
    shortLabel: "Embeddings",
  },
  {
    description:
      "Document vision models for multi-column PDF reading order and figure detection.",
    id: "layout",
    label: "PDF Layout",
    shortLabel: "Layout",
  },
];

const AUDIO_CPP_TTS_IDS = new Set<LocalModelId>([
  "kokoro-82m",
  "kokoro-82m-bf16",
  "piper-lessac-medium",
  "kitten-tts-mini",
]);

const AUDIO_CPP_ALIGNER_IDS = new Set<LocalModelId>([
  "mms-300m-aligner",
  "qwen3-forced-aligner",
]);

const isNonCommercialLicense = (license: string): boolean =>
  license.toUpperCase().includes("NC");

const formatBytes = (bytes: number): string => {
  if (bytes <= 0) {
    return "0 B";
  }
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  const kb = bytes / 1024;
  if (kb < 1024) {
    return `${kb.toFixed(1)} KB`;
  }
  const mb = kb / 1024;
  if (mb < 1024) {
    return `${mb.toFixed(1)} MB`;
  }
  return `${(mb / 1024).toFixed(2)} GB`;
};

const formatModelSize = (model: LocalModelInfo): string => {
  if (model.sizeBytesOnDisk && model.sizeBytesOnDisk > 0) {
    return formatBytes(model.sizeBytesOnDisk);
  }
  if (model.sizeMb >= 1024) {
    return `${(model.sizeMb / 1024).toFixed(2)} GB`;
  }
  return `${model.sizeMb} MB`;
};

const isProgressActive = (
  progress: ModelDownloadProgress | undefined
): boolean =>
  progress?.status === "downloading" ||
  progress?.status === "verifying" ||
  progress?.status === "converting";

const defaultVoiceForAudioCppModel = (modelId: AudioCppTtsModelId): string => {
  switch (modelId) {
    case "piper-lessac-medium": {
      return "lessac-medium";
    }
    case "kitten-tts-mini": {
      return "Leo";
    }
    default: {
      return "af_heart";
    }
  }
};

const isLocalModelActive = (
  model: LocalModelInfo,
  settings: AppSettings
): boolean => {
  if (!model.installed) {
    return false;
  }
  const activeTtsModel: AudioCppTtsModelId =
    settings.tts.audioCppTtsModelId ?? "kokoro-82m";
  const activeAligner: AudioCppAlignerModelId =
    settings.tts.audioCppAlignerModelId ?? "mms-300m-aligner";

  if (AUDIO_CPP_TTS_IDS.has(model.id)) {
    return (
      settings.tts.providerId === "audio-cpp" && activeTtsModel === model.id
    );
  }
  if (AUDIO_CPP_ALIGNER_IDS.has(model.id)) {
    return (
      settings.tts.providerId === "audio-cpp" && activeAligner === model.id
    );
  }
  if (model.id === "bge-small-en-v1.5") {
    return (
      settings.embeddingModel.provider === "local-onnx" &&
      settings.embeddingModel.modelId.includes("bge-small-en-v1.5")
    );
  }
  if (model.id === "nomic-embed-text-v1.5") {
    return (
      settings.embeddingModel.provider === "local-onnx" &&
      settings.embeddingModel.modelId.includes("nomic-embed-text-v1.5")
    );
  }
  return model.id === "docling-layout-heron";
};

const buildModelMetaString = (model: LocalModelInfo): string => {
  const parts: string[] = [formatModelSize(model)];
  if (model.quantization) {
    parts.push(model.quantization);
  }
  if (model.languages) {
    parts.push(model.languages);
  }
  if (model.runtime) {
    parts.push(model.runtime);
  }
  return parts.join(" · ");
};

const matchesLocalModelFilter = (
  model: LocalModelInfo,
  categoryFilter: CategoryFilter,
  installedOnly: boolean,
  query: string
): boolean => {
  if (categoryFilter !== "all" && model.category !== categoryFilter) {
    return false;
  }
  if (installedOnly && !model.installed) {
    return false;
  }
  if (!query) {
    return true;
  }
  return (
    model.name.toLowerCase().includes(query) ||
    model.id.toLowerCase().includes(query) ||
    model.description.toLowerCase().includes(query) ||
    model.license.toLowerCase().includes(query) ||
    (model.quantization?.toLowerCase().includes(query) ?? false) ||
    (model.languages?.toLowerCase().includes(query) ?? false)
  );
};

const CategoryIcon = ({
  category,
  className = "size-3.5",
}: {
  category: LocalModelCategory;
  className?: string;
}) => {
  switch (category) {
    case "tts": {
      return <Volume2 className={className} />;
    }
    case "aligner": {
      return <AudioWaveform className={className} />;
    }
    case "embedding": {
      return <Database className={className} />;
    }
    case "layout": {
      return <LayoutGrid className={className} />;
    }
    default: {
      return null;
    }
  }
};

const LocalModelStatusPill = ({
  installed,
  isActive,
}: {
  installed: boolean;
  isActive: boolean;
}) => {
  if (isActive) {
    return (
      <Badge variant="emerald">
        <span className="bg-positive size-1.5 rounded-full" />
        Active
      </Badge>
    );
  }
  if (installed) {
    return <Badge variant="default">Installed</Badge>;
  }
  return null;
};

const ModelProgressBanner = ({
  progress,
}: {
  progress: ModelDownloadProgress | undefined;
}) => {
  if (!progress) {
    return null;
  }

  if (isProgressActive(progress)) {
    return (
      <div className="space-y-1.5 pt-1">
        <div className="flex items-center justify-between text-[11px]">
          <span className="text-warm truncate pr-2">
            {progress.message ?? progress.status}
          </span>
          <span className="text-muted-foreground shrink-0 font-mono text-[10px]">
            {Math.round(progress.percent)}%
            {progress.totalBytes > 0
              ? ` · ${formatBytes(progress.bytesDownloaded)} / ${formatBytes(progress.totalBytes)}`
              : ""}
          </span>
        </div>
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.08]">
          <div
            className="bg-warm h-full rounded-full transition-all duration-200"
            style={{
              width: `${Math.max(2, Math.min(100, progress.percent))}%`,
            }}
          />
        </div>
      </div>
    );
  }

  if (progress.status === "error" && progress.message) {
    return (
      <div className="bg-negative/10 text-negative border-negative/25 rounded-lg border px-2.5 py-1.5 text-[11px]">
        Download error: {progress.message}
      </div>
    );
  }

  return null;
};

interface LocalModelActionsProps {
  canActivate: boolean;
  downloading: boolean;
  isBusy: boolean;
  model: LocalModelInfo;
  onActivate?: (modelId: LocalModelId) => void;
  onCancelDownload: (modelId: LocalModelId) => void;
  onDelete: (modelId: LocalModelId) => void;
  onDownload: (modelId: LocalModelId) => void;
}

const LocalModelActions = ({
  canActivate,
  downloading,
  isBusy,
  model,
  onActivate,
  onCancelDownload,
  onDelete,
  onDownload,
}: LocalModelActionsProps) => {
  if (downloading) {
    return (
      <Button
        aria-label={`Cancel downloading ${model.name}`}
        onClick={() => onCancelDownload(model.id)}
        size="xs"
        variant="ghost"
      >
        <X className="size-3.5" />
        Cancel
      </Button>
    );
  }

  if (model.installed) {
    return (
      <div className="flex shrink-0 items-center gap-1.5">
        {canActivate ? (
          <Button
            disabled={isBusy}
            onClick={() => onActivate?.(model.id)}
            size="xs"
            variant="secondary"
          >
            <CheckCircle2 className="text-positive size-3" />
            Use
          </Button>
        ) : null}
        <Button
          aria-label={`Delete ${model.name}`}
          disabled={isBusy}
          onClick={() => onDelete(model.id)}
          size="icon"
          title={`Delete ${model.name} from disk`}
          variant="ghost"
        >
          {isBusy ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : (
            <Trash2 className="text-muted-foreground hover:text-negative size-3.5" />
          )}
        </Button>
      </div>
    );
  }

  return (
    <Button
      disabled={isBusy}
      onClick={() => onDownload(model.id)}
      size="xs"
      variant="primary"
    >
      {isBusy ? (
        <Loader2 className="size-3 animate-spin" />
      ) : (
        <Download className="size-3" />
      )}
      {model.invalidReason ? "Repair" : "Download"}
    </Button>
  );
};

interface LocalModelCardProps {
  isActive: boolean;
  isBusy: boolean;
  model: LocalModelInfo;
  onActivate?: (modelId: LocalModelId) => void;
  onCancelDownload: (modelId: LocalModelId) => void;
  onDelete: (modelId: LocalModelId) => void;
  onDownload: (modelId: LocalModelId) => void;
  onRevealFolder: (localPath: string) => void;
  progress: ModelDownloadProgress | undefined;
}

const LocalModelCard = ({
  isActive,
  isBusy,
  model,
  onActivate,
  onCancelDownload,
  onDelete,
  onDownload,
  onRevealFolder,
  progress,
}: LocalModelCardProps) => {
  const nonCommercial = isNonCommercialLicense(model.license);
  const downloading = isProgressActive(progress);
  const canActivate =
    model.installed &&
    !isActive &&
    model.id !== "docling-layout-heron" &&
    Boolean(onActivate);

  return (
    <div
      className={cn(
        "bg-surface-inset space-y-2 rounded-xl border p-3.5 transition-colors",
        isActive
          ? "border-positive/30 bg-positive/[0.04]"
          : "border-white/[0.06] hover:border-white/[0.1]"
      )}
      data-local-model-id={model.id}
      data-model-active={isActive ? "true" : "false"}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-foreground text-[13px] font-semibold tracking-tight">
              {model.name}
            </span>
            {model.recommended && !isActive ? (
              <Badge variant="sky">Recommended</Badge>
            ) : null}
            <LocalModelStatusPill
              installed={model.installed}
              isActive={isActive}
            />
          </div>

          <p className="text-muted-foreground text-[11.5px] leading-relaxed">
            {model.description}
          </p>
        </div>

        <LocalModelActions
          canActivate={canActivate}
          downloading={downloading}
          isBusy={isBusy}
          model={model}
          onActivate={onActivate}
          onCancelDownload={onCancelDownload}
          onDelete={onDelete}
          onDownload={onDownload}
        />
      </div>

      {model.invalidReason ? (
        <div className="bg-warm/10 border-warm/30 text-warm flex items-start gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px]">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
          <span>{model.invalidReason}</span>
        </div>
      ) : null}

      <ModelProgressBanner progress={progress} />

      <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5 text-[10.5px]">
        <div className="text-muted-foreground/85 flex flex-wrap items-center gap-x-2 gap-y-1">
          <span>{buildModelMetaString(model)}</span>
          <span
            className={cn(
              "inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px]",
              nonCommercial
                ? "bg-negative/12 text-negative"
                : "bg-white/[0.05] text-zinc-400"
            )}
            title={
              nonCommercial
                ? "Non-commercial license — personal & research use only"
                : `License: ${model.license}`
            }
          >
            {nonCommercial ? <ShieldAlert className="size-2.5" /> : null}
            {nonCommercial ? "CC-BY-NC-4.0 (Non-Commercial)" : model.license}
          </span>
        </div>

        {model.localPath ? (
          <button
            className="text-muted-foreground hover:text-foreground inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] transition-colors hover:bg-white/[0.06]"
            onClick={() => {
              if (model.localPath) {
                onRevealFolder(model.localPath);
              }
            }}
            title={model.localPath}
            type="button"
          >
            <FolderOpen className="size-3" />
            <span>Reveal</span>
          </button>
        ) : null}
      </div>
    </div>
  );
};

interface RoleAssignmentCardProps {
  children: ReactNode;
  icon: ReactNode;
  needsApiKey?: boolean;
  onNavigateToKeys?: () => void;
  subtitle?: string;
  title: string;
}

const RoleAssignmentCard = ({
  children,
  icon,
  needsApiKey = false,
  onNavigateToKeys,
  subtitle,
  title,
}: RoleAssignmentCardProps) => (
  <div
    className={cn(
      "bg-surface-inset flex flex-col justify-between gap-2.5 rounded-xl border p-3",
      needsApiKey ? "border-warm/25" : "border-white/[0.06]"
    )}
  >
    <div className="flex items-start justify-between gap-2">
      <div className="flex min-w-0 items-center gap-2">
        <span className="text-foreground/80 inline-flex size-6 shrink-0 items-center justify-center rounded-lg bg-white/[0.06]">
          {icon}
        </span>
        <div className="min-w-0">
          <div className="text-foreground/95 truncate text-xs font-semibold">
            {title}
          </div>
          {subtitle ? (
            <div className="text-muted-foreground truncate text-[10.5px]">
              {subtitle}
            </div>
          ) : null}
        </div>
      </div>

      {needsApiKey && onNavigateToKeys ? (
        <button
          className="text-warm hover:bg-warm/12 inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium transition-colors"
          onClick={onNavigateToKeys}
          type="button"
        >
          <KeyRound className="size-2.5" />
          Add key
        </button>
      ) : null}
    </div>

    {children}
  </div>
);

interface ActiveAssignmentsSectionProps {
  alignerOptions: readonly RoleModelOption[];
  chatOptions: readonly RoleModelOption[];
  connectedCloudCount: number;
  discoveredCount: number;
  embeddingOptions: readonly RoleModelOption[];
  installedCount: number;
  isLayoutBusy: boolean;
  isSyncing: boolean;
  layoutInstalled: boolean;
  onInstallLayout: () => void;
  onNavigateToKeys?: () => void;
  onSelectAligner: (opt: RoleModelOption) => void;
  onSelectChat: (opt: RoleModelOption) => void;
  onSelectCustomChat: (customId: string) => void;
  onSelectCustomEmbedding: (customId: string) => void;
  onSelectCustomVision: (customId: string) => void;
  onSelectEmbedding: (opt: RoleModelOption) => void;
  onSelectTts: (opt: RoleModelOption) => void;
  onSelectVision: (opt: RoleModelOption) => void;
  onSyncModels: () => Promise<void>;
  settings: AppSettings;
  totalLocalCount: number;
  ttsOptions: readonly RoleModelOption[];
  visionOptions: readonly RoleModelOption[];
}

const LayoutRoleCard = ({
  isBusy,
  layoutInstalled,
  onInstallLayout,
}: {
  isBusy: boolean;
  layoutInstalled: boolean;
  onInstallLayout: () => void;
}) => (
  <RoleAssignmentCard
    icon={<LayoutGrid className="size-3.5" />}
    subtitle={
      layoutInstalled
        ? "Background ML column & figure refinement"
        : "Fast built-in geometric XY-Cut layout"
    }
    title="PDF Layout Engine"
  >
    <div className="flex h-9 items-center justify-between gap-2 rounded-xl border border-white/[0.08] bg-white/[0.04] px-2.5 text-xs">
      <div className="flex min-w-0 items-center gap-1.5">
        <span
          className={cn(
            "size-1.5 shrink-0 rounded-full",
            layoutInstalled ? "bg-positive" : "bg-zinc-400"
          )}
        />
        <span className="truncate font-medium">
          {layoutInstalled ? "Docling Layout Heron (ONNX)" : "Geometric XY-Cut"}
        </span>
      </div>
      {layoutInstalled ? (
        <Badge variant="emerald">Active</Badge>
      ) : (
        <Button
          disabled={isBusy}
          onClick={onInstallLayout}
          size="xs"
          variant="secondary"
        >
          <Download className="size-3" />
          Install ML
        </Button>
      )}
    </div>
  </RoleAssignmentCard>
);

const ActiveAssignmentsSection = ({
  alignerOptions,
  chatOptions,
  connectedCloudCount,
  discoveredCount,
  embeddingOptions,
  installedCount,
  isLayoutBusy,
  isSyncing,
  layoutInstalled,
  onInstallLayout,
  onNavigateToKeys,
  onSelectAligner,
  onSelectChat,
  onSelectCustomChat,
  onSelectCustomEmbedding,
  onSelectCustomVision,
  onSelectEmbedding,
  onSelectTts,
  onSelectVision,
  onSyncModels,
  settings,
  totalLocalCount,
  ttsOptions,
  visionOptions,
}: ActiveAssignmentsSectionProps) => {
  const selectedChat = chatOptions.find((o) => o.isActive);
  const selectedVision = visionOptions.find((o) => o.isActive);
  const selectedEmbedding = embeddingOptions.find((o) => o.isActive);
  const selectedTts = ttsOptions.find((o) => o.isActive);
  const activeAudioCppTtsLabel =
    AUDIO_CPP_TTS_LABELS[settings.tts.audioCppTtsModelId ?? "kokoro-82m"];
  const activeAlignerLabel =
    AUDIO_CPP_ALIGNER_LABELS[
      settings.tts.audioCppAlignerModelId ?? "mms-300m-aligner"
    ];

  return (
    <section
      aria-label="Active model assignments"
      className="space-y-3 rounded-2xl bg-white/[0.04] p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div>
          <h3 className="text-foreground/95 flex items-center gap-1.5 text-xs font-semibold tracking-wide uppercase">
            <Sparkles className="text-positive size-3.5" />
            Active Model Assignments
          </h3>
          <p className="text-muted-foreground mt-0.5 text-[11px]">
            Assign models by role. Cloud models without an API key stay inactive
            until configured.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <Badge variant="default">
            {installedCount}/{totalLocalCount} local
          </Badge>
          {discoveredCount > 0 ? (
            <Badge variant="emerald">
              {discoveredCount} Ollama / LM Studio
            </Badge>
          ) : null}
          {connectedCloudCount > 0 ? (
            <Badge variant="sky">
              {connectedCloudCount} cloud{" "}
              {connectedCloudCount === 1 ? "key" : "keys"}
            </Badge>
          ) : null}
          <Button
            disabled={isSyncing}
            onClick={() => {
              void onSyncModels();
            }}
            size="xs"
            variant="outline"
          >
            {isSyncing ? (
              <Loader2 className="text-warm size-3 animate-spin" />
            ) : (
              <RefreshCw className="text-warm size-3" />
            )}
            Sync Models
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        <RoleAssignmentCard
          icon={<MessageSquare className="size-3.5" />}
          needsApiKey={selectedChat?.availability === "needs-key"}
          onNavigateToKeys={onNavigateToKeys}
          subtitle="Q&A, tool execution & canvas"
          title="Chat / Reasoning"
        >
          <SearchableModelPicker
            allowCustom
            ariaLabel="Select active Chat model"
            onSelect={onSelectChat}
            onSelectCustom={onSelectCustomChat}
            options={chatOptions}
            searchPlaceholder="Search chat models…"
            value={makeOptionKey(
              settings.chatModel.provider,
              settings.chatModel.modelId
            )}
            variant="field"
          />
        </RoleAssignmentCard>

        <RoleAssignmentCard
          icon={<Eye className="size-3.5" />}
          needsApiKey={selectedVision?.availability === "needs-key"}
          onNavigateToKeys={onNavigateToKeys}
          subtitle="Figures, equations & canvas snapshots"
          title="Vision"
        >
          <SearchableModelPicker
            allowCustom
            ariaLabel="Select active Vision model"
            onSelect={onSelectVision}
            onSelectCustom={onSelectCustomVision}
            options={visionOptions}
            searchPlaceholder="Search vision models…"
            value={makeOptionKey(
              settings.visionModel.provider,
              settings.visionModel.modelId
            )}
            variant="field"
          />
        </RoleAssignmentCard>

        <RoleAssignmentCard
          icon={<Database className="size-3.5" />}
          needsApiKey={selectedEmbedding?.availability === "needs-key"}
          onNavigateToKeys={onNavigateToKeys}
          subtitle={`Hybrid RAG · ${settings.embeddingModel.dimensions}d vectors`}
          title="Embeddings"
        >
          <SearchableModelPicker
            allowCustom
            ariaLabel="Select active Embedding model"
            onSelect={onSelectEmbedding}
            onSelectCustom={onSelectCustomEmbedding}
            options={embeddingOptions}
            searchPlaceholder="Search embedding models…"
            value={makeOptionKey(
              settings.embeddingModel.provider,
              settings.embeddingModel.modelId
            )}
            variant="field"
          />
        </RoleAssignmentCard>

        <RoleAssignmentCard
          icon={<Volume2 className="size-3.5" />}
          needsApiKey={selectedTts?.availability === "needs-key"}
          onNavigateToKeys={onNavigateToKeys}
          subtitle={
            settings.tts.providerId === "audio-cpp"
              ? `${activeAudioCppTtsLabel} · ${settings.tts.voiceId}`
              : `${TTS_PROVIDER_LABELS[settings.tts.providerId]} · ${settings.tts.voiceId}`
          }
          title="Speech / TTS"
        >
          <SearchableModelPicker
            ariaLabel="Select active Speech TTS engine"
            onSelect={onSelectTts}
            options={ttsOptions}
            searchPlaceholder="Search TTS engines…"
            value={selectedTts?.id ?? ttsOptions[0]?.id}
            variant="field"
          />
        </RoleAssignmentCard>

        <RoleAssignmentCard
          icon={<AudioWaveform className="size-3.5" />}
          subtitle={
            settings.tts.providerId === "audio-cpp"
              ? activeAlignerLabel
              : "Active when using audio.cpp TTS"
          }
          title="Word Aligner"
        >
          <SearchableModelPicker
            ariaLabel="Select active Forced Aligner model"
            onSelect={onSelectAligner}
            options={alignerOptions}
            searchPlaceholder="Search aligners…"
            value={
              alignerOptions.find((o) => o.isActive)?.id ??
              alignerOptions[0]?.id
            }
            variant="field"
          />
        </RoleAssignmentCard>

        <LayoutRoleCard
          isBusy={isLayoutBusy}
          layoutInstalled={layoutInstalled}
          onInstallLayout={onInstallLayout}
        />
      </div>
    </section>
  );
};

interface LocalModelsLibrarySectionProps {
  busyModels: ReadonlySet<LocalModelId>;
  categoryCounts: Record<CategoryFilter, number>;
  categoryFilter: CategoryFilter;
  downloadProgress: Partial<Record<LocalModelId, ModelDownloadProgress>>;
  groupedCategories: readonly {
    meta: CategoryMeta;
    models: LocalModelInfo[];
  }[];
  installedCount: number;
  installedOnly: boolean;
  isRefreshing: boolean;
  localSearch: string;
  onActivateModel: (modelId: LocalModelId) => void;
  onCancelDownload: (modelId: LocalModelId) => void;
  onChangeCategory: (next: CategoryFilter) => void;
  onChangeSearch: (query: string) => void;
  onDeleteModel: (modelId: LocalModelId) => void;
  onDownloadModel: (modelId: LocalModelId) => void;
  onRefresh: () => Promise<void>;
  onRevealFolder: (localPath: string) => void;
  onToggleInstalledOnly: () => void;
  settings: AppSettings;
  totalModelsCount: number;
}

const LocalModelsLibraryBody = ({
  busyModels,
  downloadProgress,
  groupedCategories,
  onActivateModel,
  onCancelDownload,
  onDeleteModel,
  onDownloadModel,
  onRevealFolder,
  settings,
  totalModelsCount,
}: Pick<
  LocalModelsLibrarySectionProps,
  | "busyModels"
  | "downloadProgress"
  | "groupedCategories"
  | "onActivateModel"
  | "onCancelDownload"
  | "onDeleteModel"
  | "onDownloadModel"
  | "onRevealFolder"
  | "settings"
  | "totalModelsCount"
>) => {
  if (totalModelsCount === 0) {
    return (
      <div className="py-8 text-center text-xs text-zinc-400">
        No local model definitions loaded. Click Refresh to query the Model
        Registry.
      </div>
    );
  }

  if (groupedCategories.length === 0) {
    return (
      <div className="bg-surface-inset rounded-xl border border-white/[0.06] py-8 text-center text-xs text-zinc-400">
        No local models match the current filter.
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {groupedCategories.map(({ meta, models: categoryModels }) => {
        const installedInGroup = categoryModels.filter(
          (m) => m.installed
        ).length;
        return (
          <div
            className="space-y-2"
            data-model-category={meta.id}
            key={meta.id}
          >
            <div className="flex items-center gap-2 px-0.5">
              <span className="text-foreground/80">
                <CategoryIcon category={meta.id} className="size-3.5" />
              </span>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h4 className="text-foreground/95 text-xs font-semibold">
                    {meta.label}
                  </h4>
                  <span className="text-muted-foreground font-mono text-[10px]">
                    {installedInGroup}/{categoryModels.length} installed
                  </span>
                </div>
                <p className="text-muted-foreground truncate text-[11px]">
                  {meta.description}
                </p>
              </div>
            </div>

            <div className="space-y-2">
              {categoryModels.map((model) => (
                <LocalModelCard
                  isActive={isLocalModelActive(model, settings)}
                  isBusy={busyModels.has(model.id)}
                  key={model.id}
                  model={model}
                  onActivate={onActivateModel}
                  onCancelDownload={onCancelDownload}
                  onDelete={onDeleteModel}
                  onDownload={onDownloadModel}
                  onRevealFolder={onRevealFolder}
                  progress={downloadProgress[model.id]}
                />
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
};

const LocalModelsLibrarySection = ({
  busyModels,
  categoryCounts,
  categoryFilter,
  downloadProgress,
  groupedCategories,
  installedCount,
  installedOnly,
  isRefreshing,
  localSearch,
  onActivateModel,
  onCancelDownload,
  onChangeCategory,
  onChangeSearch,
  onDeleteModel,
  onDownloadModel,
  onRefresh,
  onRevealFolder,
  onToggleInstalledOnly,
  settings,
  totalModelsCount,
}: LocalModelsLibrarySectionProps) => (
  <section
    aria-label="Local offline models"
    className="space-y-3.5 rounded-2xl bg-white/[0.04] p-4"
  >
    <div className="flex flex-wrap items-start justify-between gap-2.5">
      <div>
        <h3 className="text-foreground/95 text-xs font-semibold tracking-wide uppercase">
          Local Offline Models
        </h3>
        <p className="text-muted-foreground mt-0.5 text-[11px]">
          Download and switch between verified offline weights grouped by
          capability.
        </p>
      </div>
      <Button
        disabled={isRefreshing}
        onClick={() => {
          void onRefresh();
        }}
        size="xs"
        variant="outline"
      >
        <RefreshCw className={cn("size-3", isRefreshing && "animate-spin")} />
        Refresh
      </Button>
    </div>

    <div className="flex flex-col gap-2.5">
      <div className="overflow-x-auto pb-0.5">
        <Segmented
          label="Filter local models by type"
          onValueChange={onChangeCategory}
          options={[
            {
              label: (
                <span className="inline-flex items-center gap-1.5">
                  <span>All</span>
                  <span className="font-mono text-[10px] opacity-65">
                    {categoryCounts.all}
                  </span>
                </span>
              ),
              value: "all" as CategoryFilter,
            },
            ...LOCAL_MODEL_CATEGORIES.map((cat) => ({
              label: (
                <span className="inline-flex items-center gap-1.5">
                  <CategoryIcon category={cat.id} className="size-3" />
                  <span>{cat.shortLabel}</span>
                  <span className="font-mono text-[10px] opacity-65">
                    {categoryCounts[cat.id]}
                  </span>
                </span>
              ),
              value: cat.id as CategoryFilter,
            })),
          ]}
          size="xs"
          value={categoryFilter}
        />
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="bg-surface-inset flex h-8 min-w-[200px] flex-1 items-center gap-2 rounded-xl border border-white/[0.07] px-2.5 focus-within:border-white/[0.18]">
          <Search className="text-muted-foreground size-3.5 shrink-0" />
          <input
            aria-label="Search local models"
            className="placeholder:text-muted-foreground/75 text-foreground h-full min-w-0 flex-1 bg-transparent text-xs outline-none"
            onChange={(event) => onChangeSearch(event.target.value)}
            placeholder="Filter by name, language, format, or license…"
            value={localSearch}
          />
          {localSearch ? (
            <button
              aria-label="Clear search"
              className="text-muted-foreground hover:text-foreground cursor-pointer rounded-full p-0.5"
              onClick={() => onChangeSearch("")}
              type="button"
            >
              <X className="size-3" />
            </button>
          ) : null}
        </div>

        <button
          aria-pressed={installedOnly}
          className={cn(
            "inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-xl border px-3 text-xs font-medium transition-colors",
            installedOnly
              ? "bg-positive/15 border-positive/30 text-positive"
              : "border-white/[0.07] bg-white/[0.04] text-zinc-300 hover:bg-white/[0.08]"
          )}
          onClick={onToggleInstalledOnly}
          type="button"
        >
          <span
            className={cn(
              "size-1.5 rounded-full",
              installedOnly ? "bg-positive" : "bg-zinc-500"
            )}
          />
          Installed only
          <span className="font-mono text-[10px] opacity-75">
            {installedCount}
          </span>
        </button>
      </div>
    </div>

    <LocalModelsLibraryBody
      busyModels={busyModels}
      downloadProgress={downloadProgress}
      groupedCategories={groupedCategories}
      onActivateModel={onActivateModel}
      onCancelDownload={onCancelDownload}
      onDeleteModel={onDeleteModel}
      onDownloadModel={onDownloadModel}
      onRevealFolder={onRevealFolder}
      settings={settings}
      totalModelsCount={totalModelsCount}
    />
  </section>
);

const StorageDetailsPanel = ({
  moveExisting,
  onOpenStorageDir,
  onToggleMoveExisting,
  storageInfo,
}: {
  moveExisting: boolean;
  onOpenStorageDir: (directory?: string) => Promise<void>;
  onToggleMoveExisting: (checked: boolean) => void;
  storageInfo: ModelStorageInfo | null;
}) => (
  <div className="mt-3 space-y-3 border-t border-white/[0.07] pt-3">
    <ToggleSwitch
      checked={moveExisting}
      description="Copy downloaded model weights to the newly selected directory and clean up the previous copy"
      id="storage-move-existing"
      label="Move existing downloaded models when changing location"
      onCheckedChange={onToggleMoveExisting}
    />

    {storageInfo?.audioCppBinaryPath ? (
      <div className="bg-surface-inset flex items-center justify-between gap-2 rounded-xl border border-white/[0.06] px-3 py-2 text-[11px]">
        <div className="min-w-0 flex-1">
          <span className="text-foreground/90 font-medium">
            audio.cpp Sidecar Binary
          </span>
          <p
            className="text-muted-foreground truncate font-mono text-[10px]"
            title={storageInfo.audioCppBinaryPath}
          >
            {storageInfo.audioCppBinaryPath}
          </p>
        </div>
        <Badge variant="emerald">Ready</Badge>
      </div>
    ) : null}

    {storageInfo && storageInfo.subdirectories.length > 0 ? (
      <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
        {storageInfo.subdirectories.map((sub) => (
          <div
            className="bg-surface-inset flex items-center justify-between gap-2 rounded-xl border border-white/[0.05] px-2.5 py-2"
            key={sub.key}
          >
            <div className="min-w-0 flex-1">
              <div className="text-foreground/90 truncate text-[11px] font-medium">
                {sub.label}
              </div>
              <p
                className="text-muted-foreground truncate font-mono text-[10px]"
                title={sub.path}
              >
                {sub.path}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <span className="text-muted-foreground font-mono text-[10px]">
                {formatBytes(sub.sizeBytes)}
              </span>
              <button
                aria-label={`Open ${sub.label} folder`}
                className="text-muted-foreground hover:text-foreground cursor-pointer rounded-md p-1 transition-colors hover:bg-white/[0.08]"
                onClick={() => {
                  void onOpenStorageDir(sub.path);
                }}
                title={`Open ${sub.path}`}
                type="button"
              >
                <ExternalLink className="size-3" />
              </button>
            </div>
          </div>
        ))}
      </div>
    ) : null}
  </div>
);

interface ModelStorageFooterProps {
  isChangingStorage: boolean;
  moveExisting: boolean;
  onChangeStorageDir: (moveExisting: boolean) => Promise<void>;
  onOpenStorageDir: (directory?: string) => Promise<void>;
  onResetStorageDir: (moveExisting: boolean) => Promise<void>;
  onToggleMoveExisting: (checked: boolean) => void;
  storageInfo: ModelStorageInfo | null;
}

const ModelStorageFooter = ({
  isChangingStorage,
  moveExisting,
  onChangeStorageDir,
  onOpenStorageDir,
  onResetStorageDir,
  onToggleMoveExisting,
  storageInfo,
}: ModelStorageFooterProps) => {
  const [expanded, setExpanded] = useState(false);

  return (
    <section
      aria-label="Model storage locations"
      className="rounded-2xl bg-white/[0.04] p-3.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <span className="text-foreground/80 inline-flex size-8 shrink-0 items-center justify-center rounded-xl bg-white/[0.06]">
            <HardDrive className="size-4" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-foreground/95 text-xs font-semibold">
                Storage &amp; Runtime
              </span>
              {storageInfo ? (
                <>
                  <Badge variant={storageInfo.isCustom ? "amber" : "default"}>
                    {formatBytes(storageInfo.totalSizeBytes)}
                  </Badge>
                  <Badge
                    variant={
                      storageInfo.audioCppRuntimeInstalled
                        ? "emerald"
                        : "default"
                    }
                  >
                    {storageInfo.audioCppRuntimeInstalled
                      ? "audio.cpp Ready"
                      : "audio.cpp Auto-Install"}
                  </Badge>
                </>
              ) : null}
            </div>
            <p
              className="text-muted-foreground mt-0.5 truncate font-mono text-[10.5px] select-all"
              data-storage-models-dir={storageInfo?.modelsDir ?? ""}
              title={storageInfo?.modelsDir ?? ""}
            >
              {storageInfo?.modelsDir ?? "Loading storage path…"}
            </p>
          </div>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          <Button
            disabled={isChangingStorage}
            onClick={() => {
              void onChangeStorageDir(moveExisting);
            }}
            size="xs"
            variant="secondary"
          >
            {isChangingStorage ? (
              <Loader2 className="size-3 animate-spin" />
            ) : (
              <FolderCog className="size-3" />
            )}
            Change…
          </Button>
          <Button
            disabled={!storageInfo || isChangingStorage}
            onClick={() => {
              void onOpenStorageDir(storageInfo?.modelsDir);
            }}
            size="xs"
            variant="outline"
          >
            <FolderOpen className="size-3" />
            Open
          </Button>
          {storageInfo?.isCustom ? (
            <Button
              disabled={isChangingStorage}
              onClick={() => {
                void onResetStorageDir(moveExisting);
              }}
              size="xs"
              variant="ghost"
            >
              <RotateCcw className="size-3" />
              Reset
            </Button>
          ) : null}
          <Button
            aria-expanded={expanded}
            onClick={() => setExpanded((prev) => !prev)}
            size="xs"
            variant="ghost"
          >
            <span>Details</span>
            <ChevronDown
              className={cn(
                "size-3 transition-transform duration-150",
                expanded && "rotate-180"
              )}
            />
          </Button>
        </div>
      </div>

      {expanded ? (
        <StorageDetailsPanel
          moveExisting={moveExisting}
          onOpenStorageDir={onOpenStorageDir}
          onToggleMoveExisting={onToggleMoveExisting}
          storageInfo={storageInfo}
        />
      ) : null}
    </section>
  );
};

export interface ModelRegistryTabProps {
  discoveredLocalModels: DiscoveredLocalModel[];
  downloadProgress: Partial<Record<LocalModelId, ModelDownloadProgress>>;
  isChangingStorage: boolean;
  isDiscovering: boolean;
  isRefreshing: boolean;
  models: LocalModelInfo[];
  onCancelDownload: (modelId: LocalModelId) => Promise<void>;
  onChangeStorageDir: (moveExisting: boolean) => Promise<void>;
  onDelete: (modelId: LocalModelId) => Promise<void>;
  onDownload: (modelId: LocalModelId) => Promise<void>;
  onNavigateToKeys?: () => void;
  onOpenStorageDir: (directory?: string) => Promise<void>;
  onRefresh: () => Promise<void>;
  onResetStorageDir: (moveExisting: boolean) => Promise<void>;
  onSyncModels: () => Promise<void>;
  onUpdateSettings: (partial: Partial<AppSettings>) => Promise<void>;
  remoteProviderModels: RemoteProviderModel[];
  secretStatuses: SecretKeyStatus;
  settings: AppSettings;
  storageInfo: ModelStorageInfo | null;
  voices: VoiceProfile[];
}

export const ModelRegistryTab = ({
  discoveredLocalModels,
  downloadProgress,
  isChangingStorage,
  isDiscovering,
  isRefreshing,
  models,
  onCancelDownload,
  onChangeStorageDir,
  onDelete,
  onDownload,
  onNavigateToKeys,
  onOpenStorageDir,
  onRefresh,
  onResetStorageDir,
  onSyncModels,
  onUpdateSettings,
  remoteProviderModels,
  secretStatuses,
  settings,
  storageInfo,
  voices,
}: ModelRegistryTabProps) => {
  const [busyModels, setBusyModels] = useState<Set<LocalModelId>>(new Set());
  const [moveExistingOnChange, setMoveExistingOnChange] = useState(true);
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>("all");
  const [localSearch, setLocalSearch] = useState("");
  const [installedOnly, setInstalledOnly] = useState(false);

  const chatOptions = useMemo(
    () =>
      buildLlmRoleOptions({
        activeProfile: settings.chatModel,
        discoveredLocalModels,
        remoteProviderModels,
        role: "chat",
        secretStatuses,
      }),
    [
      discoveredLocalModels,
      remoteProviderModels,
      secretStatuses,
      settings.chatModel,
    ]
  );

  const visionOptions = useMemo(
    () =>
      buildLlmRoleOptions({
        activeProfile: settings.visionModel,
        discoveredLocalModels,
        remoteProviderModels,
        role: "vision",
        secretStatuses,
      }),
    [
      discoveredLocalModels,
      remoteProviderModels,
      secretStatuses,
      settings.visionModel,
    ]
  );

  const embeddingOptions = useMemo(
    () =>
      buildEmbeddingRoleOptions({
        activeProfile: settings.embeddingModel,
        discoveredLocalModels,
        localModels: models,
        remoteProviderModels,
        secretStatuses,
      }),
    [
      discoveredLocalModels,
      models,
      remoteProviderModels,
      secretStatuses,
      settings.embeddingModel,
    ]
  );

  const { platform } = useWindowChromeState();

  const ttsOptions = useMemo(
    () =>
      buildTtsRoleOptions({
        localModels: models,
        platform,
        secretStatuses,
        settings,
        voices,
      }),
    [models, platform, secretStatuses, settings, voices]
  );

  const alignerOptions = useMemo(
    () =>
      buildAlignerRoleOptions(
        models,
        settings.tts.providerId,
        settings.tts.audioCppAlignerModelId ?? "mms-300m-aligner"
      ),
    [models, settings.tts.audioCppAlignerModelId, settings.tts.providerId]
  );

  const layoutInstalled = Boolean(
    models.find((m) => m.id === "docling-layout-heron")?.installed
  );
  const installedCount = useMemo(
    () => models.filter((m) => m.installed).length,
    [models]
  );

  const connectedCloudCount = useMemo(() => {
    const keys = [
      secretStatuses.anthropic,
      secretStatuses.openai,
      secretStatuses.google,
      secretStatuses.openrouter,
      secretStatuses.elevenlabs,
      secretStatuses.cartesia,
    ];
    return keys.filter(Boolean).length;
  }, [secretStatuses]);

  const categoryCounts = useMemo(() => {
    const counts: Record<CategoryFilter, number> = {
      aligner: 0,
      all: models.length,
      embedding: 0,
      layout: 0,
      tts: 0,
    };
    for (const model of models) {
      counts[model.category] += 1;
    }
    return counts;
  }, [models]);

  const groupedCategories = useMemo(() => {
    const query = localSearch.trim().toLowerCase();
    const filtered = models.filter((model) =>
      matchesLocalModelFilter(model, categoryFilter, installedOnly, query)
    );
    const categoriesToShow =
      categoryFilter === "all"
        ? LOCAL_MODEL_CATEGORIES
        : LOCAL_MODEL_CATEGORIES.filter((c) => c.id === categoryFilter);

    return categoriesToShow
      .map((meta) => ({
        meta,
        models: filtered.filter((m) => m.category === meta.id),
      }))
      .filter((group) => group.models.length > 0);
  }, [categoryFilter, installedOnly, localSearch, models]);

  const runModelAction = async (
    modelId: LocalModelId,
    action: () => Promise<void>
  ) => {
    setBusyModels((prev) => new Set(prev).add(modelId));
    try {
      await action();
    } finally {
      setBusyModels((prev) => {
        const next = new Set(prev);
        next.delete(modelId);
        return next;
      });
    }
  };

  const activateAudioCppTts = (modelId: AudioCppTtsModelId): void => {
    void onUpdateSettings({
      tts: {
        ...settings.tts,
        audioCppTtsModelId: modelId,
        providerId: "audio-cpp",
        voiceId: defaultVoiceForAudioCppModel(modelId),
      },
    });
  };

  const activateAudioCppAligner = (alignerId: AudioCppAlignerModelId): void => {
    if (alignerId === "none") {
      void onUpdateSettings({
        tts: {
          ...settings.tts,
          audioCppAlignerModelId: "none",
        },
      });
      return;
    }

    const activeTtsModel: AudioCppTtsModelId =
      settings.tts.audioCppTtsModelId ?? "kokoro-82m";
    void onUpdateSettings({
      tts: {
        ...settings.tts,
        audioCppAlignerModelId: alignerId,
        providerId: "audio-cpp",
        voiceId:
          settings.tts.providerId === "audio-cpp"
            ? settings.tts.voiceId
            : defaultVoiceForAudioCppModel(activeTtsModel),
      },
    });
  };

  const handleActivateLocalModel = (modelId: LocalModelId): void => {
    if (AUDIO_CPP_TTS_IDS.has(modelId)) {
      activateAudioCppTts(modelId as AudioCppTtsModelId);
      return;
    }
    if (AUDIO_CPP_ALIGNER_IDS.has(modelId)) {
      activateAudioCppAligner(
        modelId as Exclude<AudioCppAlignerModelId, "none">
      );
      return;
    }
    if (modelId === "bge-small-en-v1.5") {
      void onUpdateSettings({
        embeddingModel: {
          dimensions: 384,
          modelId: "Xenova/bge-small-en-v1.5",
          provider: "local-onnx",
        },
      });
      return;
    }
    if (modelId === "nomic-embed-text-v1.5") {
      void onUpdateSettings({
        embeddingModel: {
          dimensions: 768,
          modelId: "nomic-ai/nomic-embed-text-v1.5",
          provider: "local-onnx",
        },
      });
    }
  };

  const handleSelectTts = (opt: RoleModelOption): void => {
    const providerId = opt.providerKey as TtsProviderId;
    if (
      providerId === "audio-cpp" &&
      AUDIO_CPP_TTS_IDS.has(opt.modelId as LocalModelId)
    ) {
      const ttsModelId = opt.modelId as AudioCppTtsModelId;
      const installed = Boolean(
        models.find((m) => m.id === ttsModelId)?.installed
      );
      if (!installed) {
        void runModelAction(ttsModelId, () => onDownload(ttsModelId));
      }
      activateAudioCppTts(ttsModelId);
      return;
    }
    const nextVoiceId =
      opt.voiceId ??
      voices.find((v) => v.providerId === providerId)?.id ??
      settings.tts.voiceId;
    void onUpdateSettings({
      tts: {
        ...settings.tts,
        providerId,
        voiceId: nextVoiceId,
      },
    });
  };

  const handleSelectAligner = (opt: RoleModelOption): void => {
    if (opt.modelId === "none") {
      activateAudioCppAligner("none");
      return;
    }
    if (AUDIO_CPP_ALIGNER_IDS.has(opt.modelId as LocalModelId)) {
      const alignerId = opt.modelId as Exclude<AudioCppAlignerModelId, "none">;
      const installed = Boolean(
        models.find((m) => m.id === alignerId)?.installed
      );
      if (!installed) {
        void runModelAction(alignerId, () => onDownload(alignerId));
      }
      activateAudioCppAligner(alignerId);
    }
  };

  const handleRevealModelFolder = (localPath: string): void => {
    const slashIdx = Math.max(
      localPath.lastIndexOf("/"),
      localPath.lastIndexOf("\\")
    );
    const parentDir = slashIdx > 0 ? localPath.slice(0, slashIdx) : localPath;
    void onOpenStorageDir(parentDir);
  };

  return (
    <div className="space-y-4">
      <ActiveAssignmentsSection
        alignerOptions={alignerOptions}
        chatOptions={chatOptions}
        connectedCloudCount={connectedCloudCount}
        discoveredCount={discoveredLocalModels.length}
        embeddingOptions={embeddingOptions}
        installedCount={installedCount}
        isLayoutBusy={
          busyModels.has("docling-layout-heron") ||
          isProgressActive(downloadProgress["docling-layout-heron"])
        }
        isSyncing={isDiscovering || isRefreshing}
        layoutInstalled={layoutInstalled}
        onInstallLayout={() => {
          void runModelAction("docling-layout-heron", () =>
            onDownload("docling-layout-heron")
          );
        }}
        onNavigateToKeys={onNavigateToKeys}
        onSelectAligner={handleSelectAligner}
        onSelectChat={(opt) => {
          void onUpdateSettings({
            chatModel: {
              ...settings.chatModel,
              baseUrl: opt.baseUrl,
              modelId: opt.modelId,
              provider: opt.providerKey as LlmProviderType,
              supportsVision:
                opt.supportsVision ?? settings.chatModel.supportsVision,
            },
          });
        }}
        onSelectCustomChat={(customId) => {
          void onUpdateSettings({
            chatModel: { ...settings.chatModel, modelId: customId },
          });
        }}
        onSelectCustomEmbedding={(customId) => {
          void onUpdateSettings({
            embeddingModel: { ...settings.embeddingModel, modelId: customId },
          });
        }}
        onSelectCustomVision={(customId) => {
          void onUpdateSettings({
            visionModel: { ...settings.visionModel, modelId: customId },
          });
        }}
        onSelectEmbedding={(opt) => {
          void onUpdateSettings({
            embeddingModel: {
              ...settings.embeddingModel,
              baseUrl: opt.baseUrl,
              dimensions: opt.dimensions ?? settings.embeddingModel.dimensions,
              modelId: opt.modelId,
              provider: opt.providerKey as EmbeddingProviderType,
            },
          });
        }}
        onSelectTts={handleSelectTts}
        onSelectVision={(opt) => {
          void onUpdateSettings({
            visionModel: {
              ...settings.visionModel,
              baseUrl: opt.baseUrl,
              modelId: opt.modelId,
              provider: opt.providerKey as LlmProviderType,
              supportsVision: true,
            },
          });
        }}
        onSyncModels={onSyncModels}
        settings={settings}
        totalLocalCount={models.length}
        ttsOptions={ttsOptions}
        visionOptions={visionOptions}
      />

      <LocalModelsLibrarySection
        busyModels={busyModels}
        categoryCounts={categoryCounts}
        categoryFilter={categoryFilter}
        downloadProgress={downloadProgress}
        groupedCategories={groupedCategories}
        installedCount={installedCount}
        installedOnly={installedOnly}
        isRefreshing={isRefreshing}
        localSearch={localSearch}
        onActivateModel={handleActivateLocalModel}
        onCancelDownload={(id) => {
          void onCancelDownload(id);
        }}
        onChangeCategory={setCategoryFilter}
        onChangeSearch={setLocalSearch}
        onDeleteModel={(id) => {
          void runModelAction(id, () => onDelete(id));
        }}
        onDownloadModel={(id) => {
          void runModelAction(id, () => onDownload(id));
        }}
        onRefresh={onRefresh}
        onRevealFolder={handleRevealModelFolder}
        onToggleInstalledOnly={() => setInstalledOnly((prev) => !prev)}
        settings={settings}
        totalModelsCount={models.length}
      />

      <ModelStorageFooter
        isChangingStorage={isChangingStorage}
        moveExisting={moveExistingOnChange}
        onChangeStorageDir={onChangeStorageDir}
        onOpenStorageDir={onOpenStorageDir}
        onResetStorageDir={onResetStorageDir}
        onToggleMoveExisting={setMoveExistingOnChange}
        storageInfo={storageInfo}
      />
    </div>
  );
};
