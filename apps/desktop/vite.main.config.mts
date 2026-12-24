import { defineConfig } from "vite";

// https://vite.dev/config/
export default defineConfig({
  build: {
    rollupOptions: {
      external: [
        "better-sqlite3",
        "docling.rs",
        "onnxruntime-node",
        "sharp",
        "electron-log",
        /^@huggingface\/transformers(?:\/.*)?$/u,
        /^pdfjs-dist(?:\/.*)?$/u,
      ],
    },
  },
  define: {
    "import.meta.dirname": "__dirname",
    "import.meta.url":
      'encodeURI("file://" + (__filename.startsWith("/") ? "" : "/") + __filename.replace(/\\\\/g, "/"))',
  },
});
