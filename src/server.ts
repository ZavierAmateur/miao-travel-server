import { buildConfiguredApp } from "./configuredApp.js";

const { app, port, host } = await buildConfiguredApp(process.env);
const shutdown = async () => {
  await app.close();
  // CloudBase SDK timers can keep the process alive after Fastify drains requests.
  process.exit(0);
};
process.once("SIGINT", () => {
  void shutdown();
});
process.once("SIGTERM", () => {
  void shutdown();
});
try {
  await app.listen({ host, port });
} catch (error) {
  app.log.fatal({ errorName: error instanceof Error ? error.name : "unknown" }, "login server failed");
  await app.close();
  process.exitCode = 1;
}
