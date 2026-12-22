import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { readFileSync } from "node:fs";

export default defineConfig({
  plugins: [
    react(),
    {
      name: "bundled-font-licenses",
      generateBundle() {
        for (const font of [
          "dm-sans",
          "noto-sans-tc",
          "lxgw-wenkai-tc",
          "ibm-plex-mono",
        ]) {
          this.emitFile({
            type: "asset",
            fileName: `licenses/${font}.txt`,
            source: readFileSync(
              new URL(
                `./node_modules/@fontsource/${font}/LICENSE`,
                import.meta.url,
              ),
              "utf8",
            ),
          });
        }
      },
    },
  ],
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    proxy: { "/api": `http://127.0.0.1:${process.env.PORT ?? 4317}` },
  },
});
