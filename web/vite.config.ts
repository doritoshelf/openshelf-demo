import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// `npm run dev` hot-reloads the UI; the API calls go to server.py (python3 server.py) on :8090.
// `npm run build:static` makes the public web version: the simulator runs in the browser (src/sim.ts), no server,
// relative paths so it works from any folder (GitHub Pages, an iframe on the website).
export default defineConfig(({ mode }) => {
  const isStatic = mode === "static";
  return {
    plugins: [react()],
    base: isStatic ? "./" : "/",
    define: isStatic ? { "import.meta.env.VITE_STATIC": JSON.stringify("1") } : {},
    build: isStatic ? { outDir: "dist-static", emptyOutDir: true } : {},
    server: {
      port: 5173,
      proxy: { "/mock": "http://127.0.0.1:8090", "/device": "http://127.0.0.1:8090", "/demo": "http://127.0.0.1:8090" },
    },
  };
});
