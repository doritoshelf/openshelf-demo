import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// `npm run dev` hot-reloads the UI; the API calls go to server.py (python3 server.py) on :8090.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: { "/mock": "http://127.0.0.1:8090", "/device": "http://127.0.0.1:8090", "/demo": "http://127.0.0.1:8090" },
  },
});
