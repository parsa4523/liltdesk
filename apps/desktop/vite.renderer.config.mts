import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// https://vite.dev/config/
export default defineConfig({
  define: {
    "process.env.IS_PREACT": JSON.stringify("false"),
  },
  optimizeDeps: {
    exclude: ["pdfjs-dist"],
  },
  plugins: [react(), tailwindcss()],
  resolve: {
    preserveSymlinks: false,
  },
});
