import { buildTestConsole } from "./testConsole.js";

async function start() {
  const env = process.env;
  if (env.PGDATABASE !== "miao_test_import" || env.PGHOST !== "127.0.0.1" || env.HOST !== "127.0.0.1")
    throw Error("CONSOLE_ENDPOINT_INVALID");
  const app = await buildTestConsole(env);
  const shutdown = () => { void app.close(); };
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
  await app.listen({ host: "127.0.0.1", port: Number(env.PORT || 3101) });
}
start().catch(() => {
  console.error("Test console startup failed. Check tunnel, database grants and service configuration.");
  process.exit(1);
});
