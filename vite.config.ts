import { defineConfig } from "vite";

export default defineConfig({
  server: {
    cors: true,
    fs: { deny: [".env", ".env.*", "*.{crt,pem}", "**/.git/**", "**/.wrangler/**", "**/.dev.vars*"] },
  },
  optimizeDeps: {
    exclude: ["@owlbear-rodeo/sdk"],
    include: ["events"],
  },
  build: {
    rollupOptions: {
      input: { panel: "index.html", background: "background.html" },
    },
  },
});

