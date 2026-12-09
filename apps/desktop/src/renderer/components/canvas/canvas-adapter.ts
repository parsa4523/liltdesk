import {
  convertToExcalidrawElements,
  exportToBlob,
  exportToSvg,
} from "@excalidraw/excalidraw";
import type { ExcalidrawElementSkeleton } from "@excalidraw/excalidraw/data/transform";
import type {
  ExcalidrawElement,
  NonDeletedExcalidrawElement,
} from "@excalidraw/excalidraw/element/types";
import { parseMermaidToExcalidraw } from "@excalidraw/mermaid-to-excalidraw";
import RBush from "rbush";

import type {
  CanvasBoard,
  CanvasElementCustomData,
  CanvasElementData,
  CanvasElementUpsertInput,
  CanvasMermaidInput,
  CanvasSceneEdgeSummary,
  CanvasSceneNodeSummary,
  CanvasSceneSummary,
  CanvasUpsertNodeSpec,
  PdfAnchor,
} from "../../../shared/types/canvas";

interface SpatialBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  elementId: string;
}

interface Bounds2D {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

interface Point2D {
  x: number;
  y: number;
}

interface BoundElementRef {
  id: string;
  type: string;
}

interface PlannedNodePlacement {
  spec: CanvasUpsertNodeSpec;
  resolvedId: string;
  isUpdate: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
}

interface ResolvedTargetGeometry {
  id: string;
  centerX: number;
  centerY: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface CanvasAdapter {
  findNonOverlappingOrigin: (
    existingElements: CanvasElementData[],
    newWidth: number,
    newHeight: number
  ) => Point2D;
  buildElementsFromUpsertSpecs: (
    existingElements: CanvasElementData[],
    input: CanvasElementUpsertInput
  ) => { elements: CanvasElementData[]; addedIds: string[] };
  buildElementsFromMermaid: (
    existingElements: CanvasElementData[],
    input: CanvasMermaidInput
  ) => Promise<{ elements: CanvasElementData[]; addedIds: string[] }>;
  extractSceneSummary: (
    board: CanvasBoard,
    selectedIds: string[],
    snapshotPngBase64?: string
  ) => CanvasSceneSummary;
  exportImage: (
    elements: CanvasElementData[],
    format: "png" | "svg",
    selectedIds?: string[]
  ) => Promise<string | null>;
}

const DEFAULT_ORIGIN_X = 80;
const DEFAULT_ORIGIN_Y = 80;
const COLLISION_PADDING = 44;
const PLACEMENT_GAP = 72;
const SPIRAL_STEP = 120;
const SPIRAL_MAX_RING = 16;

const DEFAULT_NODE_WIDTH = 210;
const DEFAULT_NODE_HEIGHT = 86;
const DEFAULT_STICKY_WIDTH = 220;
const DEFAULT_STICKY_HEIGHT = 130;
const DEFAULT_TEXT_WIDTH = 200;
const DEFAULT_TEXT_HEIGHT = 36;
const NODE_HORIZONTAL_GAP = 56;
const NODE_VERTICAL_GAP = 48;
const TITLE_BLOCK_HEIGHT = 44;

const createId = (prefix: string): string =>
  `${prefix}_${crypto.randomUUID().slice(0, 10)}`;

const getContainerId = (el: CanvasElementData): string | undefined =>
  typeof el.containerId === "string" ? el.containerId : undefined;

const computeElementBounds = (el: CanvasElementData): Bounds2D => {
  if (
    (el.type === "arrow" || el.type === "line" || el.type === "freedraw") &&
    Array.isArray(el.points) &&
    el.points.length > 0
  ) {
    let minX = Number.POSITIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;

    for (const [offsetX, offsetY] of el.points) {
      const px = el.x + offsetX;
      const py = el.y + offsetY;
      minX = Math.min(minX, px);
      minY = Math.min(minY, py);
      maxX = Math.max(maxX, px);
      maxY = Math.max(maxY, py);
    }

    return { maxX, maxY, minX, minY };
  }

  const width = Number.isFinite(el.width) ? el.width : 0;
  const height = Number.isFinite(el.height) ? el.height : 0;
  const x1 = el.x;
  const y1 = el.y;
  const x2 = el.x + width;
  const y2 = el.y + height;

  return {
    maxX: Math.max(x1, x2),
    maxY: Math.max(y1, y2),
    minX: Math.min(x1, x2),
    minY: Math.min(y1, y2),
  };
};

const computeElementsUnionBounds = (
  elements: readonly CanvasElementData[]
): Bounds2D | null => {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let found = false;

  for (const el of elements) {
    if (el.isDeleted) {
      continue;
    }
    const {
      minX: boxMinX,
      minY: boxMinY,
      maxX: boxMaxX,
      maxY: boxMaxY,
    } = computeElementBounds(el);
    found = true;
    minX = Math.min(minX, boxMinX);
    minY = Math.min(minY, boxMinY);
    maxX = Math.max(maxX, boxMaxX);
    maxY = Math.max(maxY, boxMaxY);
  }

  if (!found) {
    return null;
  }

  return { maxX, maxY, minX, minY };
};

/**
 * Uses a 2D R-tree (`rbush`) over existing elements' bounding boxes to find a
 * clean non-overlapping origin `(x, y)` for inserting new AI diagrams/cards.
 */
export const findNonOverlappingOrigin = (
  existingElements: CanvasElementData[],
  newWidth: number,
  newHeight: number
): Point2D => {
  const activeElements = existingElements.filter((el) => !el.isDeleted);
  if (activeElements.length === 0) {
    return { x: DEFAULT_ORIGIN_X, y: DEFAULT_ORIGIN_Y };
  }

  const safeWidth = Math.max(newWidth, 120);
  const safeHeight = Math.max(newHeight, 80);
  const tree = new RBush<SpatialBox>();
  const spatialBoxes: SpatialBox[] = [];

  for (const el of activeElements) {
    const box = computeElementBounds(el);
    spatialBoxes.push({
      elementId: el.id,
      maxX: box.maxX + COLLISION_PADDING,
      maxY: box.maxY + COLLISION_PADDING,
      minX: box.minX - COLLISION_PADDING,
      minY: box.minY - COLLISION_PADDING,
    });
  }
  tree.load(spatialBoxes);

  const union = computeElementsUnionBounds(activeElements);
  if (!union) {
    return { x: DEFAULT_ORIGIN_X, y: DEFAULT_ORIGIN_Y };
  }

  const isFree = (x: number, y: number): boolean =>
    !tree.collides({
      maxX: x + safeWidth,
      maxY: y + safeHeight,
      minX: x,
      minY: y,
    });

  const primaryCandidates: Point2D[] = [
    { x: Math.round(union.maxX + PLACEMENT_GAP), y: Math.round(union.minY) },
    { x: Math.round(union.minX), y: Math.round(union.maxY + PLACEMENT_GAP) },
    {
      x: Math.round(union.maxX + PLACEMENT_GAP),
      y: Math.round(union.maxY + PLACEMENT_GAP),
    },
  ];

  for (const candidate of primaryCandidates) {
    if (isFree(candidate.x, candidate.y)) {
      return candidate;
    }
  }

  const anchorX = Math.round(union.minX);
  const anchorY = Math.round(union.minY);
  for (let ring = 1; ring <= SPIRAL_MAX_RING; ring += 1) {
    const offsets = [
      { dx: ring, dy: 0 },
      { dx: 0, dy: ring },
      { dx: ring, dy: ring },
      { dx: ring, dy: -ring },
      { dx: -ring, dy: ring },
      { dx: -ring, dy: 0 },
      { dx: 0, dy: -ring },
    ];
    for (const offset of offsets) {
      const cx = anchorX + offset.dx * SPIRAL_STEP;
      const cy = anchorY + offset.dy * SPIRAL_STEP;
      if (isFree(cx, cy)) {
        return { x: cx, y: cy };
      }
    }
  }

  return {
    x: Math.round(union.maxX + PLACEMENT_GAP + COLLISION_PADDING),
    y: Math.round(union.minY),
  };
};

const getDefaultDimensionsForKind = (
  kind: CanvasUpsertNodeSpec["kind"]
): { width: number; height: number } => {
  switch (kind) {
    case "sticky": {
      return { height: DEFAULT_STICKY_HEIGHT, width: DEFAULT_STICKY_WIDTH };
    }
    case "text": {
      return { height: DEFAULT_TEXT_HEIGHT, width: DEFAULT_TEXT_WIDTH };
    }
    case "diamond": {
      return { height: 110, width: 170 };
    }
    case "ellipse": {
      return { height: 92, width: 190 };
    }
    default: {
      return { height: DEFAULT_NODE_HEIGHT, width: DEFAULT_NODE_WIDTH };
    }
  }
};

const resolveShapeType = (
  kind: CanvasUpsertNodeSpec["kind"]
): "rectangle" | "ellipse" | "diamond" => {
  if (kind === "ellipse" || kind === "diamond") {
    return kind;
  }
  return "rectangle";
};

const findExistingElementBySpecId = (
  existingElements: readonly CanvasElementData[],
  specId: string | undefined
): CanvasElementData | undefined => {
  if (!specId) {
    return undefined;
  }
  return existingElements.find(
    (el) =>
      !el.isDeleted &&
      (el.id === specId || el.customData?.semanticId === specId)
  );
};

const computeRelativeNodeLayout = (
  specs: readonly CanvasUpsertNodeSpec[],
  layoutHint: CanvasElementUpsertInput["layoutHint"],
  hasTitle: boolean
): Map<number, { x: number; y: number; width: number; height: number }> => {
  const positions = new Map<
    number,
    { x: number; y: number; width: number; height: number }
  >();
  if (specs.length === 0) {
    return positions;
  }

  const topOffset = hasTitle ? TITLE_BLOCK_HEIGHT : 0;
  const effectiveLayout = layoutHint ?? "auto";
  let columns = Math.ceil(Math.sqrt(specs.length));
  if (effectiveLayout === "horizontal") {
    columns = specs.length;
  } else if (effectiveLayout === "vertical") {
    columns = 1;
  }

  const colWidth = DEFAULT_STICKY_WIDTH + NODE_HORIZONTAL_GAP;
  const rowHeight = DEFAULT_STICKY_HEIGHT + NODE_VERTICAL_GAP;

  for (const [index, spec] of specs.entries()) {
    const defaults = getDefaultDimensionsForKind(spec.kind);
    const width = spec.width ?? defaults.width;
    const height = spec.height ?? defaults.height;
    const col = index % columns;
    const row = Math.floor(index / columns);
    positions.set(index, {
      height,
      width,
      x: col * colWidth,
      y: topOffset + row * rowHeight,
    });
  }

  return positions;
};

const buildNodeSkeleton = (
  placement: PlannedNodePlacement,
  aiGroupId: string
): ExcalidrawElementSkeleton => {
  const { spec, resolvedId, x, y, width, height } = placement;
  const customData: CanvasElementCustomData = {
    aiGenerated: true,
    aiGroupId,
    pdfAnchor: spec.pdfAnchor,
    semanticId: spec.id ?? resolvedId,
  };

  if (spec.kind === "text") {
    return {
      customData,
      fontSize: 18,
      id: resolvedId,
      strokeColor: spec.strokeColor ?? "#1e1e1e",
      text: spec.label ?? "",
      type: "text",
      x,
      y,
    };
  }

  const isSticky = spec.kind === "sticky";
  const shapeType = resolveShapeType(spec.kind);
  const backgroundColor = isSticky
    ? (spec.backgroundColor ?? "#fef08a")
    : (spec.backgroundColor ?? "#e0f2fe");
  const strokeColor = isSticky
    ? (spec.strokeColor ?? "#ca8a04")
    : (spec.strokeColor ?? "#0369a1");

  return {
    backgroundColor,
    customData,
    fillStyle: "solid",
    groupIds: spec.groupId ? [spec.groupId] : [],
    height,
    id: resolvedId,
    label: spec.label
      ? {
          fontSize: 16,
          text: spec.label,
          textAlign: "center",
          verticalAlign: "middle",
        }
      : undefined,
    roundness: shapeType === "rectangle" ? { type: 3 } : undefined,
    strokeColor,
    strokeWidth: 2,
    type: shapeType,
    width,
    x,
    y,
  };
};

const getTargetGeometry = (el: CanvasElementData): ResolvedTargetGeometry => {
  const box = computeElementBounds(el);
  return {
    centerX: (box.minX + box.maxX) / 2,
    centerY: (box.minY + box.maxY) / 2,
    id: el.id,
    maxX: box.maxX,
    maxY: box.maxY,
    minX: box.minX,
    minY: box.minY,
  };
};

const computeArrowEndpoints = (
  from: ResolvedTargetGeometry | undefined,
  to: ResolvedTargetGeometry | undefined,
  spec: CanvasUpsertNodeSpec,
  fallbackOrigin: Point2D
): { x: number; y: number; dx: number; dy: number } => {
  if (from && to) {
    const vectorX = to.centerX - from.centerX;
    const vectorY = to.centerY - from.centerY;
    const horizontalDominant = Math.abs(vectorX) >= Math.abs(vectorY);

    let startX = from.centerX;
    let startY = from.centerY;
    let endX = to.centerX;
    let endY = to.centerY;

    if (horizontalDominant) {
      startX = vectorX >= 0 ? from.maxX + 4 : from.minX - 4;
      endX = vectorX >= 0 ? to.minX - 4 : to.maxX + 4;
    } else {
      startY = vectorY >= 0 ? from.maxY + 4 : from.minY - 4;
      endY = vectorY >= 0 ? to.minY - 4 : to.maxY + 4;
    }

    return { dx: endX - startX, dy: endY - startY, x: startX, y: startY };
  }

  return {
    dx: spec.width ?? 160,
    dy: spec.height ?? 0,
    x: spec.x ?? fallbackOrigin.x,
    y: spec.y ?? fallbackOrigin.y,
  };
};

const attachBindingsToArrow = (
  arrowEl: CanvasElementData,
  fromTarget: ResolvedTargetGeometry | undefined,
  toTarget: ResolvedTargetGeometry | undefined,
  customData: CanvasElementCustomData
): CanvasElementData => ({
  ...arrowEl,
  customData,
  endBinding: toTarget
    ? { elementId: toTarget.id, focus: 0, gap: 6 }
    : (arrowEl.endBinding ?? null),
  startBinding: fromTarget
    ? { elementId: fromTarget.id, focus: 0, gap: 6 }
    : (arrowEl.startBinding ?? null),
});

const registerBoundArrowOnTarget = (
  elementsById: Map<string, CanvasElementData>,
  targetId: string | undefined,
  arrowId: string
): void => {
  if (!targetId) {
    return;
  }
  const target = elementsById.get(targetId);
  if (!target) {
    return;
  }
  const existingBound = Array.isArray(target.boundElements)
    ? (target.boundElements as BoundElementRef[])
    : [];
  if (existingBound.some((entry) => entry.id === arrowId)) {
    return;
  }
  elementsById.set(targetId, {
    ...target,
    boundElements: [...existingBound, { id: arrowId, type: "arrow" }],
  });
};

const planNodePlacements = (
  existingElements: CanvasElementData[],
  nodeSpecs: readonly CanvasUpsertNodeSpec[],
  layoutHint: CanvasElementUpsertInput["layoutHint"],
  hasTitle: boolean
): {
  clusterOrigin: Point2D;
  placements: PlannedNodePlacement[];
  semanticIdToResolvedId: Map<string, string>;
} => {
  const newUnpositionedSpecs = nodeSpecs.filter(
    (spec) =>
      !findExistingElementBySpecId(existingElements, spec.id) &&
      (spec.x === undefined || spec.y === undefined)
  );

  const relativeLayout = computeRelativeNodeLayout(
    newUnpositionedSpecs,
    layoutHint,
    hasTitle
  );

  let clusterMaxX = 0;
  let clusterMaxY = hasTitle ? TITLE_BLOCK_HEIGHT : 0;
  for (const pos of relativeLayout.values()) {
    clusterMaxX = Math.max(clusterMaxX, pos.x + pos.width);
    clusterMaxY = Math.max(clusterMaxY, pos.y + pos.height);
  }

  const clusterOrigin = findNonOverlappingOrigin(
    existingElements,
    Math.max(clusterMaxX, DEFAULT_NODE_WIDTH),
    Math.max(clusterMaxY, DEFAULT_NODE_HEIGHT)
  );

  const placements: PlannedNodePlacement[] = [];
  const semanticIdToResolvedId = new Map<string, string>();
  let unpositionedIndex = 0;

  for (const spec of nodeSpecs) {
    const existing = findExistingElementBySpecId(existingElements, spec.id);
    const defaults = getDefaultDimensionsForKind(spec.kind);
    const resolvedId = existing ? existing.id : (spec.id ?? createId("node"));

    if (spec.id) {
      semanticIdToResolvedId.set(spec.id, resolvedId);
    }

    if (existing) {
      placements.push({
        height: spec.height ?? existing.height ?? defaults.height,
        isUpdate: true,
        resolvedId,
        spec,
        width: spec.width ?? existing.width ?? defaults.width,
        x: spec.x ?? existing.x,
        y: spec.y ?? existing.y,
      });
      continue;
    }

    if (spec.x !== undefined && spec.y !== undefined) {
      placements.push({
        height: spec.height ?? defaults.height,
        isUpdate: false,
        resolvedId,
        spec,
        width: spec.width ?? defaults.width,
        x: spec.x,
        y: spec.y,
      });
      continue;
    }

    const rel = relativeLayout.get(unpositionedIndex) ?? {
      height: defaults.height,
      width: defaults.width,
      x: 0,
      y: 0,
    };
    unpositionedIndex += 1;

    placements.push({
      height: rel.height,
      isUpdate: false,
      resolvedId,
      spec,
      width: rel.width,
      x: clusterOrigin.x + rel.x,
      y: clusterOrigin.y + rel.y,
    });
  }

  return { clusterOrigin, placements, semanticIdToResolvedId };
};

const mergeNodesWithExisting = (
  existingElements: readonly CanvasElementData[],
  convertedNodes: readonly CanvasElementData[],
  placements: readonly PlannedNodePlacement[]
): {
  mergedById: Map<string, CanvasElementData>;
  orderedIds: string[];
  addedIds: string[];
} => {
  const updatedContainerIds = new Set<string>();
  for (const placement of placements) {
    if (placement.isUpdate) {
      updatedContainerIds.add(placement.resolvedId);
    }
  }

  const mergedById = new Map<string, CanvasElementData>();
  const orderedIds: string[] = [];

  for (const existing of existingElements) {
    const containerId = getContainerId(existing);
    if (containerId && updatedContainerIds.has(containerId)) {
      continue;
    }
    mergedById.set(existing.id, existing);
    orderedIds.push(existing.id);
  }

  const addedIds: string[] = [];
  for (const nodeEl of convertedNodes) {
    if (!mergedById.has(nodeEl.id)) {
      orderedIds.push(nodeEl.id);
      addedIds.push(nodeEl.id);
    }
    mergedById.set(nodeEl.id, nodeEl);
  }

  return { addedIds, mergedById, orderedIds };
};

const appendArrowElements = (params: {
  arrowSpecs: readonly CanvasUpsertNodeSpec[];
  mergedById: Map<string, CanvasElementData>;
  orderedIds: string[];
  addedIds: string[];
  semanticIdToResolvedId: Map<string, string>;
  clusterOrigin: Point2D;
  aiGroupId: string;
}): void => {
  const {
    arrowSpecs,
    mergedById,
    orderedIds,
    addedIds,
    semanticIdToResolvedId,
    clusterOrigin,
    aiGroupId,
  } = params;

  const geometryLookup = new Map<string, ResolvedTargetGeometry>();
  for (const el of mergedById.values()) {
    if (el.isDeleted) {
      continue;
    }
    const geom = getTargetGeometry(el);
    geometryLookup.set(el.id, geom);
    if (el.customData?.semanticId) {
      geometryLookup.set(el.customData.semanticId, geom);
    }
  }

  const resolveTarget = (
    refId: string | undefined
  ): ResolvedTargetGeometry | undefined => {
    if (!refId) {
      return undefined;
    }
    const direct = geometryLookup.get(refId);
    if (direct) {
      return direct;
    }
    const mapped = semanticIdToResolvedId.get(refId);
    return mapped ? geometryLookup.get(mapped) : undefined;
  };

  for (const spec of arrowSpecs) {
    const arrowId = spec.id ?? createId("arrow");
    const fromTarget = resolveTarget(spec.fromId);
    const toTarget = resolveTarget(spec.toId);
    const coords = computeArrowEndpoints(
      fromTarget,
      toTarget,
      spec,
      clusterOrigin
    );
    const arrowCustomData: CanvasElementCustomData = {
      aiGenerated: true,
      aiGroupId,
      pdfAnchor: spec.pdfAnchor,
      semanticId: spec.id ?? arrowId,
    };

    const arrowSkeleton: ExcalidrawElementSkeleton = {
      customData: arrowCustomData,
      endArrowhead: "arrow",
      height: coords.dy,
      id: arrowId,
      label: spec.label ? { fontSize: 14, text: spec.label } : undefined,
      points: [
        [0, 0],
        [coords.dx, coords.dy],
      ],
      strokeColor: spec.strokeColor ?? "#475569",
      strokeWidth: 2,
      type: "arrow",
      width: coords.dx,
      x: coords.x,
      y: coords.y,
    };

    const convertedArrowParts = convertToExcalidrawElements([arrowSkeleton], {
      regenerateIds: false,
    }) as unknown as CanvasElementData[];

    for (const part of convertedArrowParts) {
      const finalized =
        part.id === arrowId
          ? attachBindingsToArrow(part, fromTarget, toTarget, arrowCustomData)
          : part;

      if (!mergedById.has(finalized.id)) {
        orderedIds.push(finalized.id);
        addedIds.push(finalized.id);
      }
      mergedById.set(finalized.id, finalized);
    }

    registerBoundArrowOnTarget(mergedById, fromTarget?.id, arrowId);
    registerBoundArrowOnTarget(mergedById, toTarget?.id, arrowId);
  }
};

/**
 * Converts `CanvasUpsertNodeSpec[]` into full Excalidraw elements with
 * collision-free placement, arrow bindings (including to existing user shapes),
 * and preserved `customData.pdfAnchor` without wiping existing user drawings.
 */
export const buildElementsFromUpsertSpecs = (
  existingElements: CanvasElementData[],
  input: CanvasElementUpsertInput
): { elements: CanvasElementData[]; addedIds: string[] } => {
  const aiGroupId = createId("aigrp");
  const nodeSpecs = input.elements.filter((spec) => spec.kind !== "arrow");
  const arrowSpecs = input.elements.filter((spec) => spec.kind === "arrow");

  const { clusterOrigin, placements, semanticIdToResolvedId } =
    planNodePlacements(
      existingElements,
      nodeSpecs,
      input.layoutHint,
      Boolean(input.title)
    );

  const nodeSkeletons: ExcalidrawElementSkeleton[] = [];
  if (input.title) {
    nodeSkeletons.push({
      customData: { aiGenerated: true, aiGroupId },
      fontSize: 22,
      id: createId("title"),
      strokeColor: "#0f172a",
      text: input.title,
      type: "text",
      x: clusterOrigin.x,
      y: clusterOrigin.y,
    });
  }

  for (const placement of placements) {
    nodeSkeletons.push(buildNodeSkeleton(placement, aiGroupId));
  }

  const convertedNodes =
    nodeSkeletons.length > 0
      ? (convertToExcalidrawElements(nodeSkeletons, {
          regenerateIds: false,
        }) as unknown as CanvasElementData[])
      : [];

  const { mergedById, orderedIds, addedIds } = mergeNodesWithExisting(
    existingElements,
    convertedNodes,
    placements
  );

  appendArrowElements({
    addedIds,
    aiGroupId,
    arrowSpecs,
    clusterOrigin,
    mergedById,
    orderedIds,
    semanticIdToResolvedId,
  });

  const finalElements: CanvasElementData[] = [];
  for (const id of orderedIds) {
    const el = mergedById.get(id);
    if (el) {
      finalElements.push(el);
    }
  }

  return { addedIds, elements: finalElements };
};

const createMermaidTitleElements = (
  title: string,
  origin: Point2D,
  aiGroupId: string,
  pdfAnchor: PdfAnchor | undefined
): CanvasElementData[] =>
  convertToExcalidrawElements(
    [
      {
        customData: {
          aiGenerated: true,
          aiGroupId,
          pdfAnchor,
        },
        fontSize: 22,
        id: createId("mermaid_title"),
        strokeColor: "#0f172a",
        text: title,
        type: "text",
        x: origin.x,
        y: origin.y,
      },
    ],
    { regenerateIds: false }
  ) as unknown as CanvasElementData[];

const isAnchorEligibleShape = (el: CanvasElementData): boolean =>
  el.type !== "arrow" && el.type !== "line" && !getContainerId(el);

const translateMermaidElements = (params: {
  converted: readonly CanvasElementData[];
  dx: number;
  dy: number;
  aiGroupId: string;
  pdfAnchor: PdfAnchor | undefined;
  initialAnchorAssigned: boolean;
}): { elements: CanvasElementData[]; addedIds: string[] } => {
  const { converted, dx, dy, aiGroupId, pdfAnchor, initialAnchorAssigned } =
    params;
  const translatedList: CanvasElementData[] = [];
  const addedIds: string[] = [];
  let anchorAssigned = initialAnchorAssigned;

  for (const el of converted) {
    const shouldAttachAnchor =
      !anchorAssigned && Boolean(pdfAnchor) && isAnchorEligibleShape(el);
    if (shouldAttachAnchor) {
      anchorAssigned = true;
    }

    const translated: CanvasElementData = {
      ...el,
      customData: {
        ...el.customData,
        aiGenerated: true,
        aiGroupId,
        pdfAnchor: shouldAttachAnchor ? pdfAnchor : el.customData?.pdfAnchor,
      },
      x: el.x + dx,
      y: el.y + dy,
    };
    translatedList.push(translated);
    addedIds.push(translated.id);
  }

  const [firstTranslated] = translatedList;
  if (!anchorAssigned && pdfAnchor && firstTranslated) {
    translatedList[0] = {
      ...firstTranslated,
      customData: {
        ...firstTranslated.customData,
        aiGenerated: true,
        aiGroupId,
        pdfAnchor,
      },
    };
  }

  return { addedIds, elements: translatedList };
};

/**
 * Parses Mermaid syntax into native editable Excalidraw elements, shifts them
 * into collision-free open space using `rbush`, adds an optional title, and
 * attaches `pdfAnchor` metadata if `anchorPage` is provided.
 */
export const buildElementsFromMermaid = async (
  existingElements: CanvasElementData[],
  input: CanvasMermaidInput
): Promise<{ elements: CanvasElementData[]; addedIds: string[] }> => {
  const aiGroupId = createId("mermaid");
  const parsed = await parseMermaidToExcalidraw(input.mermaidCode, {
    themeVariables: { fontSize: "18px" },
  });

  const converted = convertToExcalidrawElements(parsed.elements, {
    regenerateIds: true,
  }) as unknown as CanvasElementData[];

  if (converted.length === 0) {
    return { addedIds: [], elements: existingElements };
  }

  const diagramBounds = computeElementsUnionBounds(converted);
  const rawMinX = diagramBounds?.minX ?? 0;
  const rawMinY = diagramBounds?.minY ?? 0;
  const rawWidth = diagramBounds
    ? diagramBounds.maxX - diagramBounds.minX
    : 360;
  const rawHeight = diagramBounds
    ? diagramBounds.maxY - diagramBounds.minY
    : 240;

  const titleOffset = input.title ? TITLE_BLOCK_HEIGHT : 0;
  const origin = findNonOverlappingOrigin(
    existingElements,
    rawWidth,
    rawHeight + titleOffset
  );

  const pdfAnchor: PdfAnchor | undefined =
    input.anchorPage === undefined
      ? undefined
      : {
          excerpt: input.title,
          pageNumber: input.anchorPage,
          sectionTitle: input.anchorSectionTitle,
        };

  const titleElements = input.title
    ? createMermaidTitleElements(input.title, origin, aiGroupId, pdfAnchor)
    : [];

  const translated = translateMermaidElements({
    aiGroupId,
    converted,
    dx: origin.x - rawMinX,
    dy: origin.y + titleOffset - rawMinY,
    initialAnchorAssigned: Boolean(input.title && pdfAnchor),
    pdfAnchor,
  });

  const addedIds = [
    ...titleElements.map((el) => el.id),
    ...translated.addedIds,
  ];

  return {
    addedIds,
    elements: [...existingElements, ...titleElements, ...translated.elements],
  };
};

const collectContainerTextMap = (
  activeElements: readonly CanvasElementData[]
): Map<string, string> => {
  const map = new Map<string, string>();
  for (const el of activeElements) {
    const containerId = getContainerId(el);
    if (el.type === "text" && containerId && typeof el.text === "string") {
      map.set(containerId, el.text.trim());
    }
  }
  return map;
};

const resolveNodeLabel = (
  el: CanvasElementData,
  textByContainerId: Map<string, string>
): string => {
  const boundText = textByContainerId.get(el.id);
  if (boundText) {
    return boundText;
  }
  if (typeof el.text === "string" && el.text.trim().length > 0) {
    return el.text.trim();
  }
  const excerpt = el.customData?.pdfAnchor?.excerpt?.trim();
  return excerpt || el.type;
};

/**
 * Extracts a structured summary of shapes, labels, arrow `from -> to`
 * connections, spatial groupings, and `pdfAnchor` links for AI reasoning.
 */
export const extractCanvasSceneSummary = (
  board: CanvasBoard,
  selectedIds: string[],
  snapshotPngBase64?: string
): CanvasSceneSummary => {
  const activeElements = board.elements.filter((el) => !el.isDeleted);
  const textByContainerId = collectContainerTextMap(activeElements);
  const nodes: CanvasSceneNodeSummary[] = [];
  const edges: CanvasSceneEdgeSummary[] = [];

  for (const el of activeElements) {
    if (el.type === "arrow" || el.type === "line") {
      edges.push({
        fromId: el.startBinding?.elementId,
        id: el.id,
        label: textByContainerId.get(el.id) ?? el.text?.trim() ?? undefined,
        toId: el.endBinding?.elementId,
      });
      continue;
    }

    if (el.type === "text" && getContainerId(el)) {
      continue;
    }

    nodes.push({
      groupIds:
        Array.isArray(el.groupIds) && el.groupIds.length > 0
          ? el.groupIds
          : undefined,
      height: Math.round(el.height),
      id: el.id,
      label: resolveNodeLabel(el, textByContainerId),
      pdfAnchor: el.customData?.pdfAnchor,
      type: el.type,
      width: Math.round(el.width),
      x: Math.round(el.x),
      y: Math.round(el.y),
    });
  }

  return {
    boardId: board.id,
    boardName: board.name,
    edges,
    nodes,
    selectedElementIds: selectedIds,
    snapshotPngBase64,
    totalElements: activeElements.length,
  };
};

const bytesToBase64 = (bytes: Uint8Array): string => {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCodePoint(byte);
  }
  return btoa(binary);
};

const blobToBase64 = async (blob: Blob): Promise<string> => {
  const buffer = await blob.arrayBuffer();
  return bytesToBase64(new Uint8Array(buffer));
};

const utf8ToBase64 = (text: string): string =>
  bytesToBase64(new TextEncoder().encode(text));

/**
 * Exports all (or selected) non-deleted elements to a base64 PNG or SVG string
 * for multimodal vision inspection or the Export dialog.
 */
export const exportBoardToBase64 = async (
  elements: CanvasElementData[],
  format: "png" | "svg",
  selectedIds?: string[]
): Promise<string | null> => {
  const nonDeleted = elements.filter((el) => !el.isDeleted);
  if (nonDeleted.length === 0) {
    return null;
  }

  let targetElements = nonDeleted;
  if (selectedIds && selectedIds.length > 0) {
    const selectedSet = new Set(selectedIds);
    const filtered = nonDeleted.filter((el) => {
      if (selectedSet.has(el.id)) {
        return true;
      }
      const containerId = getContainerId(el);
      return Boolean(containerId && selectedSet.has(containerId));
    });
    if (filtered.length > 0) {
      targetElements = filtered;
    }
  }

  const excalidrawElements =
    targetElements as unknown as readonly NonDeletedExcalidrawElement[];

  if (format === "png") {
    const blob = await exportToBlob({
      appState: {
        exportBackground: true,
        exportWithDarkMode: false,
        viewBackgroundColor: "#ffffff",
      },
      elements: excalidrawElements,
      exportPadding: 24,
      files: null,
      mimeType: "image/png",
    });
    return await blobToBase64(blob);
  }

  const svg = await exportToSvg({
    appState: {
      exportBackground: true,
      exportWithDarkMode: false,
      viewBackgroundColor: "#ffffff",
    },
    elements: excalidrawElements,
    exportPadding: 24,
    files: null,
  });
  const serializer = new XMLSerializer();
  const svgString = serializer.serializeToString(svg);
  return utf8ToBase64(svgString);
};

export const extractSelectedElementLabels = (
  elements: readonly CanvasElementData[],
  selectedIds: readonly string[]
): string[] => {
  if (selectedIds.length === 0) {
    return [];
  }
  const activeElements = elements.filter((el) => !el.isDeleted);
  const selectedSet = new Set(selectedIds);
  const textByContainerId = collectContainerTextMap(activeElements);

  const labels: string[] = [];
  for (const el of activeElements) {
    if (!selectedSet.has(el.id)) {
      continue;
    }
    const label =
      textByContainerId.get(el.id) ??
      (typeof el.text === "string" ? el.text.trim() : "") ??
      "";
    if (label) {
      labels.push(label);
    }
  }
  return labels;
};

export const castToExcalidrawElements = (
  elements: readonly CanvasElementData[]
): readonly ExcalidrawElement[] =>
  elements as unknown as readonly ExcalidrawElement[];

export const ExcalidrawCanvasAdapter: CanvasAdapter = {
  buildElementsFromMermaid,
  buildElementsFromUpsertSpecs,
  exportImage: exportBoardToBase64,
  extractSceneSummary: extractCanvasSceneSummary,
  findNonOverlappingOrigin,
};

export const excalidrawCanvasAdapter: CanvasAdapter = ExcalidrawCanvasAdapter;
