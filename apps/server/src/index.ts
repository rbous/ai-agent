import { bootstrap } from "./bootstrap";
import { setAppConfig } from "./config";
import { connectionRoutes } from "./routes/connections";
import { chatRoutes } from "./routes/chat";
import { jobRoutes } from "./routes/jobs";
import { stateViewRoutes } from "./routes/state-views";
import { catalogRoutes } from "./routes/catalog";
import { uploadRoutes } from "./routes/uploads";

setAppConfig(bootstrap());

// Free-tier LLM turns can take 30-60s; bulk reads run for minutes.
// Bun's default 10s idleTimeout is too tight.
const IDLE_TIMEOUT_S = 255;
const PORT = parseInt(process.env.PORT ?? "3000", 10);

const routes = {
  ...connectionRoutes,
  ...chatRoutes,
  ...jobRoutes,
  ...stateViewRoutes,
  ...catalogRoutes,
  ...uploadRoutes,
};

Bun.serve({
  port: PORT,
  idleTimeout: IDLE_TIMEOUT_S,
  routes,
  development: {
    hmr: true,
    console: true,
  },
});

console.log(`[server] listening on http://localhost:${PORT}`);
