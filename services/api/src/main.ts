import { createDeps } from "./deps.js";
import { buildServer } from "./server.js";

const deps = await createDeps();
const app = await buildServer(deps);
await app.listen({ port: Number(process.env.API_PORT ?? 8787), host: "0.0.0.0" });
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => void app.close().then(deps.close).then(() => process.exit(0)));
