import { defineConfig } from "vite";
import { resolve } from "node:path";

export default defineConfig({
  base: "./",
  build: {
    outDir: "dist",
    emptyOutDir: true,
    rollupOptions: {
      input: {
        index: resolve(__dirname, "index.html"),
        pet: resolve(__dirname, "pet.html"),
        mascot: resolve(__dirname, "mascot.html"),
        hoverCard: resolve(__dirname, "hover-card.html"),
        dispatch: resolve(__dirname, "dispatch.html"),
        request: resolve(__dirname, "request.html"),
        reminder: resolve(__dirname, "reminder.html"),
      },
    },
  },
});
