export function createImage(alt: string, owner = document, source?: string): HTMLImageElement {
  const image = owner.createElement("img");
  image.alt = alt;
  if (source) image.src = source;
  return image;
}

export function loadImage(image: HTMLImageElement, source: string, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    signal.addEventListener("abort", () => {
      image.onload = image.onerror = null;
      image.removeAttribute("src");
      reject(new DOMException("This operation was aborted", "AbortError"));
    }, { once: true });
    image.onload = () => {
      image.onload = image.onerror = null;
      resolve();
    };
    image.onerror = () => {
      image.onload = image.onerror = null;
      reject(new Error("The attachment image could not be decoded."));
    };
    image.src = source;
  });
}

export function createVideo(controls = false): HTMLVideoElement {
  const video = document.createElement("video");
  video.controls = controls;
  video.preload = controls ? "metadata" : "auto";
  video.playsInline = true;
  return video;
}

export class CodecError extends Error {}

/** Webview resource URLs may not support range requests. Keep the same-origin
 * blob alive through playback, releasing it on failure or owner disposal. */
export async function loadLocalVideo(video: HTMLVideoElement, source: string, signal: AbortSignal): Promise<void> {
  const response = await fetch(source, { signal });
  if (!response.ok) throw new Error("The video could not be read (" + response.status + ").");
  const bytes = await response.blob();
  signal.throwIfAborted();
  const url = URL.createObjectURL(bytes);
  const release = (): void => {
    video.onloadedmetadata = video.onerror = null;
    video.pause();
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(url);
  };
  try {
    await new Promise<void>((resolve, reject) => {
      const abort = (): void => reject(new DOMException("This operation was aborted", "AbortError"));
      signal.addEventListener("abort", abort, { once: true });
      video.onloadedmetadata = () => {
        signal.removeEventListener("abort", abort);
        resolve();
      };
      video.onerror = () => {
        signal.removeEventListener("abort", abort);
        const detail = video.error?.message;
        reject(new CodecError(`This video's codec cannot be decoded in the editor${detail ? ` (${detail})` : ""}.`));
      };
      video.src = url;
    });
    signal.throwIfAborted();
    video.onloadedmetadata = video.onerror = null;
    signal.addEventListener("abort", release, { once: true });
  } catch (error) {
    release();
    throw error;
  }
}

export function createCanvas(width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

export function scaledCanvas(width: number, height: number, longEdge: number): { canvas: HTMLCanvasElement; scale: number } {
  const scale = Math.min(1, longEdge / Math.max(width, height));
  const canvas = createCanvas(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
  return { canvas, scale };
}

/** Both frame consumers send raw JPEG base64 to the host. */
export function captureFrame(video: HTMLVideoElement, longEdge: number, quality: number,
  overlay?: (context: CanvasRenderingContext2D, scale: number) => void): string {
  const { canvas, scale } = scaledCanvas(video.videoWidth, video.videoHeight, longEdge);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("The video frame could not be captured in this editor.");
  try {
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    overlay?.(context, scale);
    const url = canvas.toDataURL("image/jpeg", quality);
    return url.slice(url.indexOf(",") + 1);
  } finally {
    canvas.width = 0;
  }
}
