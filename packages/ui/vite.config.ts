import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The built UI is embedded in the mcpos binary (M5/M6) and served by the local
// service on 127.0.0.1:7337. In development, API calls go to that service.
export default defineConfig({
  plugins: [react()],
  build: {
    outDir: "dist",
    emptyOutDir: true,
  },
  server: {
    host: "127.0.0.1",
    proxy: {
      "/api": "http://127.0.0.1:7337",
    },
  },
});
