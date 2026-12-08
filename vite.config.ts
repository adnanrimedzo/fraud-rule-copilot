import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// The UI lives in web/ and builds to web/dist, which src/server.ts serves. In `npm run dev:web`,
// /api is proxied to the server on port 3000.
export default defineConfig({
  root: "web",
  plugins: [react()],
  build: { outDir: "dist", emptyOutDir: true },
  server: { proxy: { "/api": "http://localhost:3000" } },
});
