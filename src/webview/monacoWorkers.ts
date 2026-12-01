/** VS Code webviews load workers from a blob containing the bundled worker.
 * No eval, CDN, dynamic import or workspace URL is required. */
export function initializeMonacoWorkers(uri: string): { dispose(): void } {
  const workers = new Set<Worker>();
  const abort = new AbortController();
  let disposed = false;
  let blobUrl: string | undefined;
  const workerUrl = fetch(uri, { signal: abort.signal }).then(async response => {
    if (!response.ok) throw new Error(`Editor worker: HTTP ${response.status}`);
    const code = await response.text();
    if (disposed) throw new Error("Editor disposed");
    blobUrl = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
    return blobUrl;
  });
  // Keep a rejected fetch handled until Monaco requests its worker.
  void workerUrl.catch(() => undefined);
  Object.assign(globalThis, { MonacoEnvironment: { getWorker: async () => {
    const url = await workerUrl;
    if (disposed) throw new Error("Editor disposed");
    const worker = new Worker(url); workers.add(worker); return worker;
  } } });
  return { dispose() { disposed = true; abort.abort(); for (const worker of workers) worker.terminate();
    if (blobUrl) URL.revokeObjectURL(blobUrl); } };
}
