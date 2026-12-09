import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { App } from "./app";
import { DetachedCanvasApp } from "./components/canvas/detached-canvas-app";

import "./index.css";

const rootEl = document.querySelector("#root");
if (!rootEl) {
  throw new Error("Root element #root not found in index.html");
}

const params = new URLSearchParams(window.location.search);
const isDetachedCanvas = params.get("window") === "canvas";
const detachedDocHash = params.get("doc") ?? undefined;

createRoot(rootEl).render(
  <StrictMode>
    {isDetachedCanvas ? (
      <DetachedCanvasApp documentHash={detachedDocHash} />
    ) : (
      <App />
    )}
  </StrictMode>
);
