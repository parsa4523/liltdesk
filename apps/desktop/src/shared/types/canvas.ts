export interface PdfAnchor {
  pageNumber: number;
  sentenceIds?: string[];
  sectionTitle?: string;
  excerpt?: string;
}

export type CanvasDisplayMode = "floating" | "docked" | "detached";

export interface CanvasElementCustomData {
  pdfAnchor?: PdfAnchor;
  aiGenerated?: boolean;
  aiGroupId?: string;
  semanticId?: string;
}

/**
 * Serializable Excalidraw-compatible element shape.
 * Kept loose enough to preserve all Excalidraw fields without importing DOM types into Main.
 */
export interface CanvasElementData {
  id: string;
  type: string;
  x: number;
  y: number;
  width: number;
  height: number;
  angle?: number;
  strokeColor?: string;
  backgroundColor?: string;
  fillStyle?: string;
  strokeWidth?: number;
  roughness?: number;
  opacity?: number;
  text?: string;
  fontSize?: number;
  fontFamily?: number;
  groupIds?: string[];
  frameId?: string | null;
  points?: [number, number][];
  startBinding?: { elementId: string; focus?: number; gap?: number } | null;
  endBinding?: { elementId: string; focus?: number; gap?: number } | null;
  isDeleted?: boolean;
  version?: number;
  versionNonce?: number;
  customData?: CanvasElementCustomData;
  [key: string]: unknown;
}

export interface CanvasBoard {
  id: string;
  name: string;
  elements: CanvasElementData[];
  appState?: Record<string, unknown>;
  createdAt: number;
  updatedAt: number;
}

export interface CanvasDocumentState {
  documentHash: string;
  activeBoardId: string;
  boards: CanvasBoard[];
  updatedAt: number;
}

export interface CanvasSceneNodeSummary {
  id: string;
  type: string;
  label: string;
  x: number;
  y: number;
  width: number;
  height: number;
  pdfAnchor?: PdfAnchor;
  groupIds?: string[];
}

export interface CanvasSceneEdgeSummary {
  id: string;
  fromId?: string;
  toId?: string;
  label?: string;
}

export interface CanvasSceneSummary {
  boardId: string;
  boardName: string;
  totalElements: number;
  nodes: CanvasSceneNodeSummary[];
  edges: CanvasSceneEdgeSummary[];
  selectedElementIds: string[];
  snapshotPngBase64?: string;
}

export interface CanvasUpsertNodeSpec {
  id?: string;
  kind: "rectangle" | "ellipse" | "diamond" | "sticky" | "text" | "arrow";
  label?: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  backgroundColor?: string;
  strokeColor?: string;
  fromId?: string;
  toId?: string;
  pdfAnchor?: PdfAnchor;
  groupId?: string;
}

export interface CanvasElementUpsertInput {
  elements: CanvasUpsertNodeSpec[];
  layoutHint?: "auto" | "horizontal" | "vertical" | "grid";
  title?: string;
  reveal?: boolean;
}

export interface CanvasMermaidInput {
  mermaidCode: string;
  title?: string;
  anchorPage?: number;
  anchorSectionTitle?: string;
  reveal?: boolean;
}

export interface CanvasSyncEvent {
  documentHash: string;
  sourceWindow: "main" | "detached" | "agent";
  state: CanvasDocumentState;
  updatedByAi?: boolean;
  revealRequested?: boolean;
}
