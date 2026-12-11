import {
  AlertTriangle,
  CheckCircle2,
  Download,
  ExternalLink,
  FolderCog,
  FolderOpen,
  HardDrive,
  Loader2,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  Trash2,
} from "lucide-react";
import { useMemo, useState } from "react";

import { SearchableModelPicker } from "@/components/ui/model-picker";
import {
  buildAlignerRoleOptions,
  buildEmbeddingRoleOptions,
  buildLlmRoleOptions,
  buildTtsRoleOptions,
  EMBEDDING_PROVIDER_LABELS,
  LLM_PROVIDER_LABELS,
  makeOptionKey,
  TTS_PROVIDER_LABELS,
} from "@/lib/model-catalog";
import type { RoleModelOption } from "@/lib/model-catalog";
import { cn } from "@/lib/utils";

import type {
  DiscoveredLocalModel,
  EmbeddingProviderType,
  LlmProviderType,
} from "../../../shared/types/ai";
import type {
  AppSettings,
  SecretKeyStatus,
} from "../../../shared/types/settings";
import type {
  LocalModelId,
  LocalModelInfo,
  ModelDownloadProgress,
  ModelStorageInfo,
  TtsProviderId,
  VoiceProfile,
} from "../../../shared/types/tts";
import { Badge, Button, ToggleSwitch } from "../ui/primitives";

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

const isProgressActive = (
  progress: ModelDownloadProgress | undefined
): boolean =>
  progress?.status === "downloading" ||
  progress?.status === "verifying" ||
  progress?.status === "converting";

const isLocalModelActive = (
  model: LocalModelInfo,
  settings: AppSettings
): boolean => {
  if (!model.installed) {
    return false;
  }
  switch (model.id) {
    case "kokoro-82m":
    case "mms-300m-aligner": {
      return settings.tts.providerId === "audio-cpp";
    }
    case "bge-small-en-v1.5": {
      return (
        settings.embeddingModel.provider === "local-onnx" &&
        settings.embeddingModel.modelId.includes("bge-small-en-v1.5")
      );
    }
    case "nomic-embed-text-v1.5": {
      return (
        settings.embeddingModel.provider === "local-onnx" &&
        settings.embeddingModel.modelId.includes("nomic-embed-text-v1.5")
      );
    }
    case "docling-layout-heron": {
      return true;
    }
    default: {
      return false;
    }
  }
};

const LocalModelStatusBadge = ({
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
    return <Badge variant="default">Installed · Inactive</Badge>;
  }
  return <Badge variant="default">Not Installed</Badge>;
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
      <div className="space-y-1">
        <div className="flex items-center justify-between text-[11px]">
          <span className="text-amber-300">
            {progress.message ?? progress.status}
          </span>
          <span className="font-mono text-zinc-400">
            {Math.round(progress.percent)}%
            {progress.totalBytes > 0
              ? ` (${formatBytes(progress.bytesDownloaded)} / ${formatBytes(progress.totalBytes)})`
              : ""}
          </span>
        </div>
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-800">
          <div
            className="h-full rounded-full bg-amber-400 transition-all duration-200"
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
      <div className="rounded-md border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-300">
        Download error: {progress.message}
      </div>
    );
  }

  return null;
};

interface LocalModelCardProps {
  isActive: boolean;
  isBusy: boolean;
  model: LocalModelInfo;
  onActivate?: (modelId: LocalModelId) => void;
  onDelete: (modelId: LocalModelId) => void;
  onDownload: (modelId: LocalModelId) => void;
  progress: ModelDownloadProgress | undefined;
}

const LocalModelCard = ({
  isActive,
  isBusy,
  model,
  onActivate,
  onDelete,
  onDownload,
  progress,
}: LocalModelCardProps) => {
  const nonCommercial = isNonCommercialLicense(model.license);
  const disabled = isBusy || isProgressActive(progress);
  const canActivate =
    model.installed &&
    !isActive &&
    model.id !== "docling-layout-heron" &&
    Boolean(onActivate);

  return (
    <div
      className={cn(
        "space-y-2.5 rounded-xl border p-3 transition-colors",
        isActive
          ? "border-emerald-500/35 bg-emerald-500/[0.04]"
          : "border-zinc-800/90 bg-zinc-950/60"
      )}
      data-local-model-id={model.id}
      data-model-active={isActive ? "true" : "false"}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-xs font-semibold text-zinc-100">
              {model.name}
            </span>
            <Badge variant="default">{model.category.toUpperCase()}</Badge>
            <Badge variant="default">
              {model.sizeBytesOnDisk
                ? formatBytes(model.sizeBytesOnDisk)
                : `${model.sizeMb} MB`}
            </Badge>
            <Badge variant={nonCommercial ? "rose" : "sky"}>
              {nonCommercial ? <ShieldAlert className="h-3 w-3" /> : null}
              {model.license}
            </Badge>
            <LocalModelStatusBadge
              installed={model.installed}
              isActive={isActive}
            />
          </div>

          <p className="text-[11px] leading-relaxed text-zinc-400">
            {model.description}
          </p>

          {model.invalidReason ? (
            <div className="flex items-start gap-1.5 rounded-lg border border-amber-500/35 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-200">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-amber-400" />
              <span>{model.invalidReason}</span>
            </div>
          ) : null}

          {model.localPath ? (
            <p
              className="truncate font-mono text-[10px] text-zinc-500"
              title={model.localPath}
            >
              {model.localPath}
            </p>
          ) : null}

          {nonCommercial ? (
            <p className="text-[11px] text-rose-300/90">
              Non-commercial license ({model.license}) — personal &amp; research
              use only.
            </p>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {canActivate ? (
            <Button
              disabled={disabled}
              onClick={() => onActivate?.(model.id)}
              size="sm"
              variant="secondary"
            >
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
              Set Active
            </Button>
          ) : null}

          {model.installed ? (
            <Button
              disabled={disabled}
              onClick={() => onDelete(model.id)}
              size="sm"
              variant="danger"
            >
              {disabled ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Trash2 className="h-3.5 w-3.5" />
              )}
              Delete
            </Button>
          ) : (
            <Button
              disabled={disabled}
              onClick={() => onDownload(model.id)}
              size="sm"
              variant="primary"
            >
              {disabled ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Download className="h-3.5 w-3.5" />
              )}
              {model.invalidReason ? "Repair & Download" : "Download"}
            </Button>
          )}
        </div>
      </div>

      <ModelProgressBanner progress={progress} />
    </div>
  );
};

interface ActiveModelsOverviewProps {
  alignerInstalled: boolean;
  isDiscovering: boolean;
  layoutInstalled: boolean;
  onDiscoverLocal: () => Promise<void>;
  settings: AppSettings;
}

const ActiveModelsOverview = ({
  alignerInstalled,
  isDiscovering,
  layoutInstalled,
  onDiscoverLocal,
  settings,
}: ActiveModelsOverviewProps) => {
  const alignerActive =
    alignerInstalled && settings.tts.providerId === "audio-cpp";
  const cards = [
    {
      model: settings.chatModel.modelId,
      provider: LLM_PROVIDER_LABELS[settings.chatModel.provider],
      role: "Chat / Reasoning",
    },
    {
      model: settings.visionModel.modelId,
      provider: LLM_PROVIDER_LABELS[settings.visionModel.provider],
      role: "Vision",
    },
    {
      model: settings.embeddingModel.modelId,
      provider: `${EMBEDDING_PROVIDER_LABELS[settings.embeddingModel.provider]} · ${settings.embeddingModel.dimensions}d`,
      role: "Embeddings (RAG)",
    },
    {
      model: TTS_PROVIDER_LABELS[settings.tts.providerId],
      provider: settings.tts.voiceId,
      role: "Speech / TTS",
    },
    {
      model: alignerActive
        ? "Meta MMS-300M Forced Aligner"
        : "Sentence-Level Sync",
      provider: alignerActive
        ? "audio.cpp · 20ms word sync"
        : "Built-in fallback",
      role: "Word Aligner",
    },
    {
      model: layoutInstalled
        ? "Docling Layout Heron (ONNX)"
        : "Geometric XY-Cut",
      provider: layoutInstalled
        ? "Background ML refinement"
        : "Fast built-in layout",
      role: "PDF Layout",
    },
  ];

  return (
    <section
      aria-label="Currently active models"
      className="space-y-3 rounded-2xl bg-white/[0.04] p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-foreground/90 flex items-center gap-1.5 text-xs font-semibold tracking-wide uppercase">
            <Sparkles className="text-positive size-3.5" />
            Currently Active Models
          </h3>
          <p className="text-muted-foreground mt-0.5 text-[11px]">
            Live model assignments across every workspace capability
          </p>
        </div>
        <Button
          disabled={isDiscovering}
          onClick={() => {
            void onDiscoverLocal();
          }}
          size="sm"
          variant="outline"
        >
          {isDiscovering ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-400" />
          ) : (
            <RefreshCw className="h-3.5 w-3.5 text-amber-400" />
          )}
          Scan Ollama / LM Studio
        </Button>
      </div>

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {cards.map((card) => (
          <div
            className="rounded-xl border border-emerald-500/20 bg-zinc-950/65 px-3 py-2.5"
            key={card.role}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[10px] font-medium tracking-wide text-zinc-400 uppercase">
                {card.role}
              </span>
              <span className="bg-positive/15 text-positive inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[9px] font-semibold">
                <span className="bg-positive size-1.5 rounded-full" />
                Active
              </span>
            </div>
            <p
              className="mt-1 truncate text-xs font-semibold text-zinc-100"
              title={card.model}
            >
              {card.model}
            </p>
            <p
              className="truncate text-[10px] text-zinc-400"
              title={card.provider}
            >
              {card.provider}
            </p>
          </div>
        ))}
      </div>
    </section>
  );
};

interface ModelStorageSectionProps {
  isChangingStorage: boolean;
  moveExisting: boolean;
  onChangeStorageDir: (moveExisting: boolean) => Promise<void>;
  onOpenStorageDir: (directory?: string) => Promise<void>;
  onResetStorageDir: (moveExisting: boolean) => Promise<void>;
  onToggleMoveExisting: (checked: boolean) => void;
  storageInfo: ModelStorageInfo | null;
}

const ModelStorageSection = ({
  isChangingStorage,
  moveExisting,
  onChangeStorageDir,
  onOpenStorageDir,
  onResetStorageDir,
  onToggleMoveExisting,
  storageInfo,
}: ModelStorageSectionProps) => (
  <section
    aria-label="Model storage locations"
    className="space-y-3 rounded-2xl bg-white/[0.04] p-4"
  >
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h3 className="text-foreground/90 flex items-center gap-1.5 text-xs font-semibold tracking-wide uppercase">
          <HardDrive className="size-3.5 text-zinc-300" />
          Model Storage Locations
        </h3>
        <p className="text-muted-foreground mt-0.5 text-[11px]">
          Inspect where local TTS, embedding, layout, and OCR models are stored
          on disk, or move them to another folder or external drive.
        </p>
      </div>
      {storageInfo ? (
        <div className="flex items-center gap-1.5">
          <Badge variant={storageInfo.isCustom ? "amber" : "default"}>
            {storageInfo.isCustom ? "Custom Location" : "Default Location"}
          </Badge>
          <Badge variant="default">
            {formatBytes(storageInfo.totalSizeBytes)} used
          </Badge>
        </div>
      ) : null}
    </div>

    <div className="space-y-2.5 rounded-xl border border-zinc-800/90 bg-zinc-950/60 p-3">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0 flex-1">
          <span className="block text-[10px] font-medium tracking-wide text-zinc-400 uppercase">
            Active Models Root Folder
          </span>
          <p
            className="mt-0.5 truncate font-mono text-xs text-zinc-100 select-all"
            data-storage-models-dir={storageInfo?.modelsDir ?? ""}
            title={storageInfo?.modelsDir ?? ""}
          >
            {storageInfo?.modelsDir ?? "Loading storage path…"}
          </p>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          <Button
            disabled={isChangingStorage}
            onClick={() => {
              void onChangeStorageDir(moveExisting);
            }}
            size="sm"
            variant="primary"
          >
            {isChangingStorage ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <FolderCog className="h-3.5 w-3.5" />
            )}
            Change Location…
          </Button>
          <Button
            disabled={!storageInfo || isChangingStorage}
            onClick={() => {
              void onOpenStorageDir(storageInfo?.modelsDir);
            }}
            size="sm"
            variant="outline"
          >
            <FolderOpen className="h-3.5 w-3.5" />
            Open Folder
          </Button>
          {storageInfo?.isCustom ? (
            <Button
              disabled={isChangingStorage}
              onClick={() => {
                void onResetStorageDir(moveExisting);
              }}
              size="sm"
              variant="ghost"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Reset
            </Button>
          ) : null}
        </div>
      </div>

      <div className="border-t border-zinc-800/80 pt-2.5">
        <ToggleSwitch
          checked={moveExisting}
          description="Copy downloaded model weights to the newly selected directory and clean up the previous copy"
          id="storage-move-existing"
          label="Move existing downloaded models when changing location"
          onCheckedChange={onToggleMoveExisting}
        />
      </div>

      {storageInfo ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-zinc-800/70 bg-zinc-900/50 px-2.5 py-2 text-[11px]">
          <div className="min-w-0 flex-1">
            <span className="font-medium text-zinc-200">
              audio.cpp Sidecar Runtime
            </span>
            {storageInfo.audioCppBinaryPath ? (
              <p
                className="truncate font-mono text-[10px] text-zinc-400"
                title={storageInfo.audioCppBinaryPath}
              >
                {storageInfo.audioCppBinaryPath}
              </p>
            ) : (
              <p className="text-[10px] text-zinc-500">
                Automatically downloaded alongside Kokoro 82M (Metal/CPU)
              </p>
            )}
          </div>
          <Badge
            variant={
              storageInfo.audioCppRuntimeInstalled ? "emerald" : "default"
            }
          >
            {storageInfo.audioCppRuntimeInstalled
              ? "Runtime Ready"
              : "Auto-Install"}
          </Badge>
        </div>
      ) : null}

      {storageInfo && storageInfo.subdirectories.length > 0 ? (
        <div className="grid grid-cols-1 gap-1.5 pt-1 sm:grid-cols-2">
          {storageInfo.subdirectories.map((sub) => (
            <div
              className="flex items-center justify-between gap-2 rounded-lg bg-white/[0.03] px-2.5 py-2"
              key={sub.key}
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 text-[11px] font-medium text-zinc-200">
                  <span className="truncate">{sub.label}</span>
                </div>
                <p
                  className="truncate font-mono text-[10px] text-zinc-500"
                  title={sub.path}
                >
                  {sub.path}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <span className="font-mono text-[10px] text-zinc-400">
                  {formatBytes(sub.sizeBytes)}
                </span>
                <button
                  aria-label={`Open ${sub.label} folder`}
                  className="cursor-pointer rounded-md p-1 text-zinc-400 transition-colors hover:bg-white/[0.08] hover:text-zinc-100"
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
  </section>
);

interface RoleSelectorsSectionProps {
  alignerOptions: readonly RoleModelOption[];
  chatOptions: readonly RoleModelOption[];
  embeddingOptions: readonly RoleModelOption[];
  onCustomChat: (id: string) => void;
  onCustomEmbedding: (id: string) => void;
  onCustomVision: (id: string) => void;
  onSelectAligner: (opt: RoleModelOption) => void;
  onSelectChat: (opt: RoleModelOption) => void;
  onSelectEmbedding: (opt: RoleModelOption) => void;
  onSelectTts: (opt: RoleModelOption) => void;
  onSelectVision: (opt: RoleModelOption) => void;
  settings: AppSettings;
  ttsOptions: readonly RoleModelOption[];
  visionOptions: readonly RoleModelOption[];
}

const RoleSelectorsSection = ({
  alignerOptions,
  chatOptions,
  embeddingOptions,
  onCustomChat,
  onCustomEmbedding,
  onCustomVision,
  onSelectAligner,
  onSelectChat,
  onSelectEmbedding,
  onSelectTts,
  onSelectVision,
  settings,
  ttsOptions,
  visionOptions,
}: RoleSelectorsSectionProps) => (
  <section
    aria-label="Model selectors by role"
    className="space-y-3 rounded-2xl bg-white/[0.04] p-4"
  >
    <div>
      <h3 className="text-foreground/90 text-xs font-semibold tracking-wide uppercase">
        Select Active Model by Role
      </h3>
      <p className="text-muted-foreground mt-0.5 text-[11px]">
        Search and assign independent models for chat, vision, embeddings,
        speech synthesis, and alignment. Active and inactive models are shown in
        each selector.
      </p>
    </div>

    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <div className="space-y-1.5">
        <span className="block text-[11px] font-medium text-zinc-300">
          Chat / Reasoning Role
        </span>
        <SearchableModelPicker
          allowCustom
          ariaLabel="Select active Chat model"
          onSelect={onSelectChat}
          onSelectCustom={onCustomChat}
          options={chatOptions}
          searchPlaceholder="Search chat models (active/inactive)…"
          value={makeOptionKey(
            settings.chatModel.provider,
            settings.chatModel.modelId
          )}
          variant="field"
        />
      </div>

      <div className="space-y-1.5">
        <span className="block text-[11px] font-medium text-zinc-300">
          Vision Role (Figures &amp; Equations)
        </span>
        <SearchableModelPicker
          allowCustom
          ariaLabel="Select active Vision model"
          onSelect={onSelectVision}
          onSelectCustom={onCustomVision}
          options={visionOptions}
          searchPlaceholder="Search vision models…"
          value={makeOptionKey(
            settings.visionModel.provider,
            settings.visionModel.modelId
          )}
          variant="field"
        />
      </div>

      <div className="space-y-1.5">
        <span className="block text-[11px] font-medium text-zinc-300">
          Embedding Role (Hybrid RAG)
        </span>
        <SearchableModelPicker
          allowCustom
          ariaLabel="Select active Embedding model"
          onSelect={onSelectEmbedding}
          onSelectCustom={onCustomEmbedding}
          options={embeddingOptions}
          searchPlaceholder="Search embedding models…"
          value={makeOptionKey(
            settings.embeddingModel.provider,
            settings.embeddingModel.modelId
          )}
          variant="field"
        />
      </div>

      <div className="space-y-1.5">
        <span className="block text-[11px] font-medium text-zinc-300">
          Speech / TTS Role
        </span>
        <SearchableModelPicker
          ariaLabel="Select active Speech TTS engine"
          onSelect={onSelectTts}
          options={ttsOptions}
          searchPlaceholder="Search TTS engines…"
          value={ttsOptions.find((o) => o.isActive)?.id ?? ttsOptions[0]?.id}
          variant="field"
        />
      </div>

      <div className="space-y-1.5 sm:col-span-2">
        <span className="block text-[11px] font-medium text-zinc-300">
          Forced Aligner Role (Word-Level Highlight Sync)
        </span>
        <SearchableModelPicker
          ariaLabel="Select active Forced Aligner model"
          onSelect={onSelectAligner}
          options={alignerOptions}
          searchPlaceholder="Search aligners…"
          value={
            alignerOptions.find((o) => o.isActive)?.id ?? alignerOptions[0]?.id
          }
          variant="field"
        />
      </div>
    </div>
  </section>
);

export interface ModelRegistryTabProps {
  discoveredLocalModels: DiscoveredLocalModel[];
  downloadProgress: Partial<Record<LocalModelId, ModelDownloadProgress>>;
  isChangingStorage: boolean;
  isDiscovering: boolean;
  isRefreshing: boolean;
  models: LocalModelInfo[];
  onChangeStorageDir: (moveExisting: boolean) => Promise<void>;
  onDelete: (modelId: LocalModelId) => Promise<void>;
  onDiscoverLocal: () => Promise<void>;
  onDownload: (modelId: LocalModelId) => Promise<void>;
  onOpenStorageDir: (directory?: string) => Promise<void>;
  onRefresh: () => Promise<void>;
  onResetStorageDir: (moveExisting: boolean) => Promise<void>;
  onUpdateSettings: (partial: Partial<AppSettings>) => Promise<void>;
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
  onChangeStorageDir,
  onDelete,
  onDiscoverLocal,
  onDownload,
  onOpenStorageDir,
  onRefresh,
  onResetStorageDir,
  onUpdateSettings,
  secretStatuses,
  settings,
  storageInfo,
  voices,
}: ModelRegistryTabProps) => {
  const [busyModels, setBusyModels] = useState<Set<LocalModelId>>(new Set());
  const [moveExistingOnChange, setMoveExistingOnChange] = useState(true);

  const chatOptions = useMemo(
    () =>
      buildLlmRoleOptions({
        activeProfile: settings.chatModel,
        discoveredLocalModels,
        role: "chat",
        secretStatuses,
      }),
    [discoveredLocalModels, secretStatuses, settings.chatModel]
  );

  const visionOptions = useMemo(
    () =>
      buildLlmRoleOptions({
        activeProfile: settings.visionModel,
        discoveredLocalModels,
        role: "vision",
        secretStatuses,
      }),
    [discoveredLocalModels, secretStatuses, settings.visionModel]
  );

  const embeddingOptions = useMemo(
    () =>
      buildEmbeddingRoleOptions({
        activeProfile: settings.embeddingModel,
        discoveredLocalModels,
        localModels: models,
        secretStatuses,
      }),
    [discoveredLocalModels, models, secretStatuses, settings.embeddingModel]
  );

  const ttsOptions = useMemo(
    () =>
      buildTtsRoleOptions({
        localModels: models,
        secretStatuses,
        settings,
        voices,
      }),
    [models, secretStatuses, settings, voices]
  );

  const alignerOptions = useMemo(
    () => buildAlignerRoleOptions(models, settings.tts.providerId),
    [models, settings.tts.providerId]
  );

  const layoutInstalled = Boolean(
    models.find((m) => m.id === "docling-layout-heron")?.installed
  );
  const alignerInstalled = Boolean(
    models.find((m) => m.id === "mms-300m-aligner")?.installed
  );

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

  const activateAudioCpp = (): void => {
    void onUpdateSettings({
      tts: {
        ...settings.tts,
        providerId: "audio-cpp",
        voiceId:
          voices.find((v) => v.providerId === "audio-cpp")?.id ?? "af_heart",
      },
    });
  };

  const handleActivateLocalModel = (modelId: LocalModelId): void => {
    if (modelId === "kokoro-82m" || modelId === "mms-300m-aligner") {
      activateAudioCpp();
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

  return (
    <div className="space-y-4">
      <ActiveModelsOverview
        alignerInstalled={alignerInstalled}
        isDiscovering={isDiscovering}
        layoutInstalled={layoutInstalled}
        onDiscoverLocal={onDiscoverLocal}
        settings={settings}
      />

      <RoleSelectorsSection
        alignerOptions={alignerOptions}
        chatOptions={chatOptions}
        embeddingOptions={embeddingOptions}
        onCustomChat={(customId) => {
          void onUpdateSettings({
            chatModel: { ...settings.chatModel, modelId: customId },
          });
        }}
        onCustomEmbedding={(customId) => {
          void onUpdateSettings({
            embeddingModel: { ...settings.embeddingModel, modelId: customId },
          });
        }}
        onCustomVision={(customId) => {
          void onUpdateSettings({
            visionModel: { ...settings.visionModel, modelId: customId },
          });
        }}
        onSelectAligner={(opt) => {
          if (opt.modelId !== "mms-300m-aligner") {
            return;
          }
          if (!alignerInstalled) {
            void runModelAction("mms-300m-aligner", () =>
              onDownload("mms-300m-aligner")
            );
          }
          if (settings.tts.providerId !== "audio-cpp") {
            activateAudioCpp();
          }
        }}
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
        onSelectTts={(opt) => {
          const providerId = opt.providerKey as TtsProviderId;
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
        }}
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
        settings={settings}
        ttsOptions={ttsOptions}
        visionOptions={visionOptions}
      />

      <ModelStorageSection
        isChangingStorage={isChangingStorage}
        moveExisting={moveExistingOnChange}
        onChangeStorageDir={onChangeStorageDir}
        onOpenStorageDir={onOpenStorageDir}
        onResetStorageDir={onResetStorageDir}
        onToggleMoveExisting={setMoveExistingOnChange}
        storageInfo={storageInfo}
      />

      <section
        aria-label="Downloaded local models"
        className="space-y-3 rounded-2xl bg-white/[0.04] p-4"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-foreground/90 text-xs font-semibold tracking-wide uppercase">
              Local Offline Models
            </h3>
            <p className="text-muted-foreground mt-0.5 text-[11px]">
              Download and manage offline audio.cpp neural TTS voices, forced
              alignment checkpoints, ONNX embeddings, and PDF layout models.
            </p>
          </div>
          <Button
            disabled={isRefreshing}
            onClick={() => {
              void onRefresh();
            }}
            size="sm"
            variant="outline"
          >
            <RefreshCw
              className={cn("h-3.5 w-3.5", isRefreshing && "animate-spin")}
            />
            Refresh
          </Button>
        </div>

        {models.length === 0 ? (
          <div className="py-8 text-center text-xs text-zinc-400">
            No local model definitions loaded. Click Refresh to query the Model
            Registry.
          </div>
        ) : (
          <div className="space-y-2.5">
            {models.map((model) => (
              <LocalModelCard
                isActive={isLocalModelActive(model, settings)}
                isBusy={busyModels.has(model.id)}
                key={model.id}
                model={model}
                onActivate={handleActivateLocalModel}
                onDelete={(id) => {
                  void runModelAction(id, () => onDelete(id));
                }}
                onDownload={(id) => {
                  void runModelAction(id, () => onDownload(id));
                }}
                progress={downloadProgress[model.id]}
              />
            ))}
          </div>
        )}
      </section>
    </div>
  );
};
