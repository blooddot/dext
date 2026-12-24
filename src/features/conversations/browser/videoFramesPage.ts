import { captureFrame, CodecError, createVideo, loadLocalVideo } from "../../../platform/browser/ui/media.js";
import { MAX_FRAME_LONG_EDGE, type VideoFrameCapture } from "../contracts/videoFrames.js";

declare function acquireVsCodeApi(): { postMessage(message: unknown): void };

const vscode = acquireVsCodeApi();
const meta = (name: string): string => document.querySelector(`meta[name="${name}"]`)?.getAttribute("content") ?? "";
const QUALITY = 0.8;

/** Resolves with the moment actually reached: a seek to the end lands one frame
 * short of it, and the still would otherwise be labelled with a time it is not. */
function seek(video: HTMLVideoElement, ms: number, signal: AbortSignal): Promise<number> {
  signal.throwIfAborted();
  const end = Number.isFinite(video.duration) ? video.duration * 1000 : 0;
  const target = Math.min(Math.max(0, ms), Math.max(0, end - 1));
  if (Math.abs(video.currentTime * 1000 - target) < 1) return Promise.resolve(target);
  return new Promise((resolve, reject) => {
    const abort = (): void => {
      video.removeEventListener("seeked", done);
      reject(new DOMException("This operation was aborted", "AbortError"));
    };
    const done = (): void => {
      signal.removeEventListener("abort", abort);
      resolve(target);
    };
    signal.addEventListener("abort", abort, { once: true });
    video.addEventListener("seeked", done, { once: true });
    video.currentTime = target / 1000;
  });
}

/** Stills for the moments the host listed, then one message back and no more: the
 * host owns this page's whole lifetime and closes it on the answer. */
async function capture(): Promise<void> {
  const controller = new AbortController();
  const { signal } = controller;
  const video = createVideo();
  const close = (): void => controller.abort();
  window.addEventListener("pagehide", close, { once: true });
  try {
    const source = meta("dext-frames-src");
    if (!source) throw new Error("This video file is missing.");
    const times = JSON.parse(meta("dext-frames-times")) as number[];
    video.muted = true;
    await loadLocalVideo(video, source, signal);
    signal.throwIfAborted();
    const captured: VideoFrameCapture = {
      durationMs: Number.isFinite(video.duration) ? Math.max(0, Math.round(video.duration * 1000)) : 0,
      width: video.videoWidth,
      height: video.videoHeight,
      frames: []
    };
    for (const ms of times) {
      const timeMs = await seek(video, ms, signal);
      captured.frames.push({ timeMs, data: captureFrame(video, MAX_FRAME_LONG_EDGE, QUALITY) });
    }
    vscode.postMessage({ type: "frames", capture: captured });
  } catch (failure) {
    const message = failure instanceof Error ? failure.message : String(failure);
    const error = failure instanceof CodecError ? message + " Convert it to MP4/H.264 and try again." : message;
    if (!signal.aborted) vscode.postMessage({ type: "frames", error });
  } finally {
    close();
    window.removeEventListener("pagehide", close);
  }
}

void capture();
