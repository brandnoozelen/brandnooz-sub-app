/**
 * Beim Start: Worker nur im worker-Container (RUN_WORKER=1). App und Worker kommen aus demselben
 * Image (Konzept §3); so bleiben Webhooks schnell, auch wenn lange Jobs laufen.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.RUN_WORKER !== "1") return;
  const { startWorker } = await import("./worker/worker");
  startWorker();
}
