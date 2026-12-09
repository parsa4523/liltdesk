import crypto from "node:crypto";
import fs from "node:fs";

import log from "electron-log";

import type {
  CanvasBoard,
  CanvasDocumentState,
} from "../../shared/types/canvas";
import type { AppPaths } from "./paths";

const DEFAULT_BOARD_ID = "board_main";
const DEFAULT_BOARD_NAME = "Main Concept Map";

const createDefaultBoard = (now: number): CanvasBoard => ({
  appState: {},
  createdAt: now,
  elements: [],
  id: DEFAULT_BOARD_ID,
  name: DEFAULT_BOARD_NAME,
  updatedAt: now,
});

const createDefaultState = (documentHash: string): CanvasDocumentState => {
  const now = Date.now();
  const mainBoard = createDefaultBoard(now);
  return {
    activeBoardId: mainBoard.id,
    boards: [mainBoard],
    documentHash,
    updatedAt: now,
  };
};

const writeFileAtomic = (filePath: string, content: string): void => {
  const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`;
  fs.writeFileSync(tmpPath, content, "utf-8");
  fs.renameSync(tmpPath, filePath);
};

export class CanvasStorage {
  private readonly paths: AppPaths;

  constructor(paths: AppPaths) {
    this.paths = paths;
  }

  load(documentHash: string): CanvasDocumentState {
    const filePath = this.paths.getDocumentCanvasesFile(documentHash);
    if (!fs.existsSync(filePath)) {
      const initial = createDefaultState(documentHash);
      this.save(initial);
      return initial;
    }

    try {
      const raw = fs.readFileSync(filePath, "utf-8");
      const parsed = JSON.parse(raw) as Partial<CanvasDocumentState>;
      const boards = Array.isArray(parsed.boards) ? parsed.boards : [];
      if (boards.length === 0) {
        const initial = createDefaultState(documentHash);
        this.save(initial);
        return initial;
      }

      const firstBoardId = boards[0]?.id ?? DEFAULT_BOARD_ID;
      const activeBoardExists = boards.some(
        (board) => board.id === parsed.activeBoardId
      );
      const activeBoardId = activeBoardExists
        ? (parsed.activeBoardId as string)
        : firstBoardId;

      return {
        activeBoardId,
        boards,
        documentHash,
        updatedAt:
          typeof parsed.updatedAt === "number" ? parsed.updatedAt : Date.now(),
      };
    } catch (error) {
      log.warn(
        `[canvas] Failed to parse canvases.json for ${documentHash}; reinitializing:`,
        error
      );
      const initial = createDefaultState(documentHash);
      this.save(initial);
      return initial;
    }
  }

  save(state: CanvasDocumentState): CanvasDocumentState {
    this.paths.ensureDocumentDirs(state.documentHash);
    const now = Date.now();
    const boards =
      state.boards.length > 0 ? state.boards : [createDefaultBoard(now)];
    const firstBoardId = boards[0]?.id ?? DEFAULT_BOARD_ID;
    const activeExists = boards.some(
      (board) => board.id === state.activeBoardId
    );
    const normalized: CanvasDocumentState = {
      activeBoardId: activeExists ? state.activeBoardId : firstBoardId,
      boards,
      documentHash: state.documentHash,
      updatedAt: now,
    };

    const filePath = this.paths.getDocumentCanvasesFile(state.documentHash);
    writeFileAtomic(filePath, JSON.stringify(normalized, null, 2));
    return normalized;
  }

  createBoard(
    documentHash: string,
    name: string
  ): { board: CanvasBoard; state: CanvasDocumentState } {
    const current = this.load(documentHash);
    const now = Date.now();
    const board: CanvasBoard = {
      appState: {},
      createdAt: now,
      elements: [],
      id: `board_${crypto.randomUUID()}`,
      name: name.trim() || `Board ${current.boards.length + 1}`,
      updatedAt: now,
    };

    const nextState = this.save({
      ...current,
      activeBoardId: board.id,
      boards: [...current.boards, board],
      updatedAt: now,
    });

    return { board, state: nextState };
  }

  deleteBoard(documentHash: string, boardId: string): CanvasDocumentState {
    const current = this.load(documentHash);
    const remaining = current.boards.filter((board) => board.id !== boardId);
    const now = Date.now();
    const boards = remaining.length > 0 ? remaining : [createDefaultBoard(now)];
    const firstBoardId = boards[0]?.id ?? DEFAULT_BOARD_ID;
    const activeBoardId =
      current.activeBoardId === boardId ||
      !boards.some((board) => board.id === current.activeBoardId)
        ? firstBoardId
        : current.activeBoardId;

    return this.save({
      ...current,
      activeBoardId,
      boards,
      updatedAt: now,
    });
  }
}
