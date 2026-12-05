/**
 * Vercel entrypoint (Fastify, zero-config). Vercel runs this as a function that starts on
 * a request and stops when idle; the background work lives behind /cron/* (see
 * services/api/src/routes/cron.ts) and is driven by an external pinger.
 */
import "@desk/api/instrument";
import { buildServer, createDeps } from "@desk/api";

const app = await buildServer(await createDeps());
await app.listen({ port: Number(process.env.PORT ?? 3000), host: "0.0.0.0" });
