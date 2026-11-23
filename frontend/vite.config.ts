import { defineConfig } from "vite";
import tailwindcss from "@tailwindcss/vite";

const host = "127.0.0.1";
const port = 5173;
const authority = `${host}:${port}`;

export default defineConfig({
  plugins: [
    tailwindcss(),
    {
      name: "devlearn-local-host",
      configureServer(server) {
        // Vite rewrites Host when it forwards a request to FastAPI.
        server.middlewares.use((request, response, next) => {
          const hosts = request.headersDistinct.host;
          if (hosts?.length === 1 && hosts[0] === authority) {
            next();
            return;
          }
          response.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
          response.end("Invalid Host");
        });
      },
    },
  ],
  server: {
    host,
    port,
    strictPort: true,
    proxy: { "/api": "http://127.0.0.1:8765" },
  },
});
