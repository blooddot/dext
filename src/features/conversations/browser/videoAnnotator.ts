import { captureFrame, CodecError, createVideo, loadLocalVideo } from "../../../platform/browser/ui/media.js";
import { annotationMarks, annotationRow, place } from "./annotationComponents.js";
import {
  boxFromPoints, displayToImage, imageBoxToDisplay,
  type DisplayRect, type ImageMark, type ImagePoint
} from "./imageAnnotation.js";
import {
  MAX_PLANNED_FRAMES, composeVideoAnnotationText, formatTimecode, planContextFrames, snapFrameKey,
  type AnnotationFrame, type FrameMarks
} from "./videoAnnotation.js";
import { domUiAdapter } from "../../../platform/browser/ui/domUiAdapter.js";
import { AnnotationHistory } from "./annotationHistory.js";
import { Alert, renderFeedback } from "../../../shared/ui/components/feedback/feedbackComponents.js";
import { ui } from "../../../shared/ui/api/uiComponents.js";
import { renderUiButton, renderSlider } from "../../../shared/ui/components/pageControls.js";
import { Toolbar } from "../../../shared/ui/components/layout/layoutComponents.js";

export interface VideoAnnotatorOptions {
  /** Attachment reference the composed block points at. */
  path: string;
  /** The attachment's Webview URL; the page fetches it to get a same-origin blob. */
  source: string;
  frames?: readonly FrameMarks[];
  /** Frame changes and batched note edits for the host to persist. */
  onFrames?(frames: readonly FrameMarks[]): void;
  onInsert(text: string): void;
  /** Stores one exported still and resolves its attachment reference. */
  storeFrame(data: string, mimeType: string): Promise<string>;
  /** Converts a video this editor cannot decode and answers with a URL it can. */
  transcode?(): Promise<string>;
}

/** Below this pointer travel a press is a click, not a hand-drawn box. */
const DRAG_THRESHOLD = 4;
/** Long edges and quality: a marked frame is read closely, the frames around it
 * only have to show what changed. */
const MARK_EDGE = 768;
const MARK_QUALITY = 0.75;
const CONTEXT_EDGE = 512;
const CONTEXT_QUALITY = 0.6;
/** Until a painted frame has been measured, a frame is assumed to be 1/30 s. */
const DEFAULT_FRAME_MS = 1000 / 30;
/** Same red as the overlay's marks, so a still reads like the paused page did. */
const MARK_COLOR = "#ff3b30";

/** Annotation page for one video attachment: the player is the editor, and each
 * paused moment keeps its own marks. */
export class VideoAnnotator {
  readonly element: HTMLElement;
  private readonly adapter = domUiAdapter(document);
  private readonly lifecycle = new AbortController();
  private readonly history = new AnnotationHistory(() => this.save());
  private readonly resize = new ResizeObserver(() => this.renderMarks());
  private readonly video = createVideo();
  private readonly stage = this.adapter.element("div", { class: "video-annotator-stage" }, []);
  private readonly layers = this.adapter.element("div", { class: "image-annotator-layers" }, []);
  private readonly preview = this.adapter.element("div", { class: "image-annotator-box" }, []);
  private readonly list = this.adapter.element("div", { class: "image-annotator-list" }, []);
  private readonly error = Alert(this.adapter, "", { class: "image-annotator-error", hidden: true }, "div");
  private readonly play = renderUiButton(this.adapter, ui.Button({ action: "play", label: "Play" }), { class: "video-annotator-play" }) as HTMLButtonElement;
  private readonly timeline = renderSlider(this.adapter, ui.Slider({ name: "position", label: "Playback position",
    min: 0, step: 1, defaultValue: 0 }), { class: "video-annotator-timeline" }) as HTMLInputElement;
  private readonly timecode = this.adapter.element("span", { class: "video-annotator-timecode" }, []);
  private readonly done = renderUiButton(this.adapter, ui.Button({ action: "insert", label: "Insert annotations", disabled: true })) as HTMLButtonElement;
  private readonly progress = this.adapter.element("span", { class: "video-annotator-progress", role: "status" }, []);
  /** Marks per frame, keyed by the millisecond the player reported. */
  private readonly frames = new Map<number, ImageMark[]>();
  /** The frame whose marks are being edited. */
  private key: number | undefined;
  private marks: ImageMark[] = [];
  private natural = { width: 0, height: 0 };
  private drag: { from: ImagePoint; client: ImagePoint; pointerId: number } | undefined;
  /** Measured gap between two painted frames; what a step back moves by. */
  private frameMs = DEFAULT_FRAME_MS;
  private lastPaintedMs: number | undefined;
  private busy = false;
  /** One conversion per tab: a second failure is the converted copy's own. */
  private converted = false;

  constructor(private readonly options: VideoAnnotatorOptions) {
    this.element = this.adapter.element("div", { class: "video-annotator" }, []);

    this.video.className = "video-annotator-video";
    this.preview.hidden = true;
    this.layers.append(this.preview);
    this.stage.append(this.video, this.layers);


    for (const frame of options.frames ?? []) this.frames.set(frame.timeMs, [...frame.marks]);

    this.stage.addEventListener("pointerdown", (event) => this.pointerDown(event));
    this.stage.addEventListener("pointermove", (event) => this.pointerMove(event));
    this.stage.addEventListener("pointerup", (event) => this.pointerUp(event));
    this.video.addEventListener("seeked", () => this.syncFrame());
    this.video.addEventListener("timeupdate", () => this.syncFrame());
    this.video.addEventListener("play", () => this.renderTransport());
    this.video.addEventListener("pause", () => this.renderTransport());
    this.resize.observe(this.stage);
    this.history.bindPage(this.element, this.lifecycle.signal, () => this.updateAnnotations(), () => !this.drag && !this.busy);
    document.addEventListener("keydown", (event) => this.keydown(event), { signal: this.lifecycle.signal });

    this.element.append(this.stage, this.transport(), this.error, this.list, this.actions());
  }

  /** One video per editor tab: the page plays it and annotates it at once. */
  open(): void {
    if (!this.element.isConnected) document.body.append(this.element);
    void this.load();
  }

  dispose(): void {
    this.lifecycle.abort();
    this.resize.disconnect();
    this.element.remove();
  }

  private async load(source = this.options.source): Promise<void> {
    const { signal } = this.lifecycle;
    try {
      signal.throwIfAborted();
      if (!source) throw new Error("This attachment file is missing.");
      await loadLocalVideo(this.video, source, signal);
      signal.throwIfAborted();
      this.natural = { width: this.video.videoWidth, height: this.video.videoHeight };
      this.timeline.max = String(Math.max(1, Math.round(this.durationMs())));
      this.done.disabled = false;
      this.play.disabled = false;
      this.timeline.disabled = false;
      this.error.hidden = true;
      this.syncFrame(true);
      this.renderTransport();
    } catch (failure) {
      if (signal.aborted) return;
      if (!(failure instanceof CodecError) || !this.options.transcode || this.converted) {
        this.showError(failure);
        return;
      }
      // A codec Chromium lacks is worth one conversion; a file it cannot read is not.
      this.converted = true;
      this.error.textContent = `${failure.message} Converting it for playback\u2026`;
      this.error.hidden = false;
      this.play.disabled = true;
      this.timeline.disabled = true;
      try {
        await this.load(await this.options.transcode());
      } catch (conversion) {
        if (!signal.aborted) this.showError(conversion);
      }
    }
  }

  private durationMs(): number {
    return Number.isFinite(this.video.duration) ? this.video.duration * 1000 : 0;
  }

  /** Play/pause, a scrubbable timeline and the timecode: the three things a
   * video needs before anyone can point at a moment in it. */
  private transport(): HTMLElement {
    this.play.addEventListener("click", () => { void this.togglePlay(); });
    this.timeline.addEventListener("input", () => { void this.seekMs(Number(this.timeline.value)); });
    return Toolbar(this.adapter, "Video playback", { class: "video-annotator-transport" }, [this.play, this.timeline, this.timecode]);
  }

  private actions(): HTMLElement {
    const hint = this.adapter.element("span", { class: "video-annotator-hint" }, ["\u2190 \u2192 1 second\nShift+\u2190 \u2192 1 frame"]);
    this.done.addEventListener("click", () => { void this.insert(); });
    return Toolbar(this.adapter, "Annotation actions", { class: "ui-dialog-actions" }, [hint, this.progress, this.done]);
  }

  private async togglePlay(): Promise<void> {
    if (this.video.paused) await this.video.play();
    else this.video.pause();
  }

  private keydown(event: KeyboardEvent): void {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    // A note field owns its own caret movement.
    if (event.target instanceof HTMLTextAreaElement) return;
    if (event.target instanceof HTMLInputElement && event.target.type === "text") return;
    event.preventDefault();
    const direction = event.key === "ArrowRight" ? 1 : -1;
    void (event.shiftKey
      ? this.stepFrame(direction)
      : this.seekMs(this.video.currentTime * 1000 + direction * 1000));
  }

  /** One frame forward is what the decoder reports as painted; one frame back has
   * no such signal, so it moves by the last measured frame duration. */
  private async stepFrame(direction: 1 | -1): Promise<void> {
    // The last frame has nothing to paint, and waiting for one would hang the key.
    const beforeEnd = this.video.currentTime * 1000 < this.durationMs() - 1;
    if (direction > 0 && beforeEnd && typeof this.video.requestVideoFrameCallback === "function") {
      await this.seekMs(await this.nextPaintedMs());
      return;
    }
    // shortcut: a step back assumes the previous frame lasted as long as the last
    // one measured (1/30 s before one has been). Upgrade if the platform exposes fps.
    await this.seekMs(this.video.currentTime * 1000 + direction * this.frameMs);
  }

  private nextPaintedMs(): Promise<number> {
    const video = this.video;
    return new Promise((resolve) => {
      video.requestVideoFrameCallback((_now, metadata) => {
        const painted = metadata.mediaTime * 1000;
        if (this.lastPaintedMs !== undefined && painted > this.lastPaintedMs) {
          this.frameMs = Math.min(200, Math.max(1, Math.round(painted - this.lastPaintedMs)));
        }
        this.lastPaintedMs = painted;
        video.pause();
        resolve(painted);
      });
      void video.play();
    });
  }

  private seekMs(ms: number): Promise<void> {
    const { signal } = this.lifecycle;
    if (signal.aborted) return Promise.resolve();
    const end = this.durationMs();
    const target = Math.min(Math.max(0, ms), Math.max(0, end - 1));
    if (Math.abs(this.video.currentTime * 1000 - target) < 1) {
      this.syncFrame(true);
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      const done = (): void => {
        this.video.removeEventListener("seeked", done);
        signal.removeEventListener("abort", done);
        if (!signal.aborted) this.syncFrame(true);
        resolve();
      };
      this.video.addEventListener("seeked", done);
      signal.addEventListener("abort", done, { once: true });
      this.video.currentTime = target / 1000;
    });
  }

  /** Moving the player is also moving to another frame's notes: the frame being
   * left is written back before the next one's are shown. */
  private syncFrame(force = false): void {
    const key = snapFrameKey(this.video.currentTime * 1000);
    if (!force && key === this.key) {
      this.renderTransport();
      return;
    }
    this.commit();
    this.key = key;
    this.marks = this.frames.get(key) ?? [];
    this.renderMarks();
    this.renderRows();
    this.renderTransport();
  }

  private commit(): void {
    if (this.key === undefined) return;
    if (this.marks.length) this.frames.set(this.key, this.marks);
    else this.frames.delete(this.key);
  }

  private save(): void {
    this.commit();
    this.options.onFrames?.(this.savedFrames());
  }

  private savedFrames(): FrameMarks[] {
    return [...this.frames.entries()]
      .filter(([, marks]) => marks.length)
      .map(([timeMs, marks]) => ({ timeMs, marks }))
      .sort((left, right) => left.timeMs - right.timeMs);
  }

  private renderTransport(): void {
    this.play.textContent = this.video.paused ? "\u25b6" : "\u275a\u275a";
    this.play.setAttribute("aria-label", this.video.paused ? "Play" : "Pause");
    this.timeline.value = String(Math.round(this.video.currentTime * 1000));
    this.timecode.textContent = `${formatTimecode(this.video.currentTime * 1000)} / ${formatTimecode(this.durationMs())}`;
  }

  /** The player's own pixel space: the video is fitted, so the overlay and the
   * hand-drawn marks share one rectangle. */
  private displayRect(): DisplayRect {
    const video = this.video.getBoundingClientRect();
    const stage = this.stage.getBoundingClientRect();
    return {
      left: video.left - stage.left,
      top: video.top - stage.top,
      width: video.width,
      height: video.height
    };
  }

  private imagePoint(client: ImagePoint): ImagePoint {
    return displayToImage(this.video.getBoundingClientRect(), this.natural, client);
  }

  private pointerDown(event: PointerEvent): void {
    if (event.button !== 0 || !this.natural.width || this.busy) return;
    event.preventDefault();
    // A moving picture cannot be annotated: the frame would move under the box.
    this.video.pause();
    this.stage.setPointerCapture(event.pointerId);
    this.drag = { from: this.imagePoint(event), client: { x: event.clientX, y: event.clientY }, pointerId: event.pointerId };
  }

  private pointerMove(event: PointerEvent): void {
    if (!this.drag || !this.natural.width) return;
    const rect = imageBoxToDisplay(this.displayRect(), this.natural, boxFromPoints(this.drag.from, this.imagePoint(event)));
    place(this.preview, rect.left, rect.top, rect.width, rect.height);
    this.preview.hidden = false;
  }

  private pointerUp(event: PointerEvent): void {
    if (!this.drag || !this.natural.width) return;
    const drag = this.drag;
    this.drag = undefined;
    this.preview.hidden = true;
    if (this.stage.hasPointerCapture(drag.pointerId)) this.stage.releasePointerCapture(drag.pointerId);
    if (this.key === undefined) return;
    const end = this.imagePoint(event);
    let mark: ImageMark;
    if (Math.hypot(event.clientX - drag.client.x, event.clientY - drag.client.y) < DRAG_THRESHOLD) {
      mark = { kind: "point", point: end, note: "" };
    } else {
      const box = boxFromPoints(drag.from, end);
      if (!box.width || !box.height) return;
      mark = { kind: "region", box, note: "" };
    }
    this.editMark(this.key, this.marks.length, mark);
    // The row just added is the last one of the frame being edited.
    [...this.list.querySelectorAll<HTMLTextAreaElement>(".video-annotator-frame.is-active ~ .image-annotator-row textarea")].pop()?.focus();
  }

  private editMark(timeMs: number, index: number, added?: ImageMark): void {
    const marksAt = () => timeMs === this.key ? this.marks : this.frames.get(timeMs) ?? [];
    const previous = marksAt()[index];
    const splice = (removed: ImageMark | undefined, inserted: ImageMark | undefined): void => {
      const marks = marksAt();
      marks.splice(index, removed ? 1 : 0, ...(inserted ? [inserted] : []));
      if (marks.length) this.frames.set(timeMs, marks);
      else this.frames.delete(timeMs);
    };
    this.history.apply({ undo: () => splice(added, previous), redo: () => splice(previous, added) });
    this.updateAnnotations();
  }

  private updateAnnotations(): void {
    this.renderMarks();
    this.history.saveNow();
    this.renderRows();
  }

  private highlight(index: number, active: boolean): void {
    this.layers.querySelectorAll(".image-annotator-mark")[index]
      ?.classList.toggle("image-annotator-active", active);
  }

  private renderMarks(): void {
    const display = this.natural.width ? this.displayRect() : undefined;
    const nodes = annotationMarks(this.adapter, this.marks, display, this.natural);
    this.layers.replaceChildren(this.preview, ...nodes);
  }

  /** The whole video's notes as one tree. Showing only the current frame's rows
   * is what made a marked moment feel lost after a frame step. */
  private renderRows(): void {
    const groups = this.savedFrames();
    const total = groups.reduce((sum, group) => sum + group.marks.length, 0);
    const head = this.adapter.element("div", { class: "image-annotator-list-head" }, [`Annotations (${total})`]);
    const hint = renderFeedback(this.adapter, ui.Empty({ text: "Pause the video, then drag on the picture to add a note. Each moment keeps its own notes." }),
      { class: "image-annotator-list-hint" }, "div");
    const nodes = groups.map((group) => this.frameGroup(group));
    this.list.replaceChildren(head, ...(nodes.length ? nodes : [hint]));
  }

  /** One moment's header plus its rows; the header is the way back to it. */
  private frameGroup(group: FrameMarks): HTMLElement {
    const box = this.adapter.element("div", { class: "video-annotator-frame-group" }, []);
    const header = renderUiButton(this.adapter, ui.Button({
      action: "seek", label: `${formatTimecode(group.timeMs)} (${group.marks.length})`, description: "Go to this frame"
    }), { class: "video-annotator-frame" });
    header.classList.toggle("is-active", group.timeMs === this.key);
    header.addEventListener("click", () => { void this.seekMs(group.timeMs); });
    box.append(header, ...group.marks.map((mark, index) => this.row(group, mark, index)));
    return box;
  }

  private row(group: FrameMarks, mark: ImageMark, index: number): HTMLElement {
    const { row, note, remove } = annotationRow(this.adapter, mark, index, formatTimecode(group.timeMs));
    this.history.bindNote(note, mark);
    // Only the current frame's marks are on the picture, so only they can light up.
    if (group.timeMs === this.key) {
      note.addEventListener("focus", () => this.highlight(index, true));
      note.addEventListener("blur", () => this.highlight(index, false));
      row.addEventListener("pointerenter", () => this.highlight(index, true));
      row.addEventListener("pointerleave", () => this.highlight(index, false));
    }
    remove.addEventListener("click", () => {
      this.editMark(group.timeMs, index);
      const inputs = this.list.querySelectorAll<HTMLTextAreaElement>(".image-annotator-row textarea");
      inputs[Math.min(index, inputs.length - 1)]?.focus();
    });
    return row;
  }

  /** Every still one Insert needs: the marked frames and the context that makes
   * them explicable, exported in time order. */
  private async insert(): Promise<void> {
    this.history.flushNote();
    const marked = this.savedFrames();
    if (!marked.length) return;
    const marksByTime = new Map(marked.map((frame) => [frame.timeMs, frame.marks]));
    const plan = planContextFrames({ markTimesMs: marked.map((frame) => frame.timeMs), durationMs: this.durationMs() });
    const restore = this.video.currentTime * 1000;
    const wasPlaying = !this.video.paused;
    this.video.pause();
    this.setBusy(true);
    try {
      const frames: AnnotationFrame[] = [];
      for (const [index, frame] of plan.entries()) {
        this.progress.textContent = `Exporting frame ${index + 1}/${plan.length}`;
        await this.seekMs(frame.timeMs);
        if (this.lifecycle.signal.aborted) return;
        const main = frame.role === "mark";
        const marks = main ? marksByTime.get(frame.timeMs) ?? [] : [];
        const imagePath = await this.options.storeFrame(
          this.snapshot(main ? MARK_EDGE : CONTEXT_EDGE, main ? MARK_QUALITY : CONTEXT_QUALITY, marks),
          "image/jpeg"
        );
        if (this.lifecycle.signal.aborted) return;
        frames.push({ timeMs: frame.timeMs, role: frame.role, imagePath, ...(main ? { marks } : {}) });
      }
      this.options.onInsert(composeVideoAnnotationText(this.options.path, frames));
      // The cap is silent in the text block otherwise, and a trimmed context is
      // what an agent will miss first.
      this.progress.textContent = `${frames.length} frame images added.${plan.length >= MAX_PLANNED_FRAMES ? ` ${MAX_PLANNED_FRAMES} is the limit, so some context frames were left out.` : ""}`;
    } catch (failure) {
      if (!this.lifecycle.signal.aborted) this.showError(failure);
    } finally {
      if (!this.lifecycle.signal.aborted) {
        await this.seekMs(restore);
        if (wasPlaying && !this.lifecycle.signal.aborted) void this.video.play();
        this.setBusy(false);
      }
    }
  }

  private snapshot(longEdge: number, quality: number, marks: readonly ImageMark[] = []): string {
    return captureFrame(this.video, longEdge, quality, (context, scale) => this.paintMarks(context, scale, marks));
  }

  /** The notes' boxes burned into the still: coordinates alone leave the reader
   * guessing which part of the picture a frame annotation is about. */
  private paintMarks(context: CanvasRenderingContext2D, scale: number, marks: readonly ImageMark[]): void {
    if (!marks.length) return;
    const unit = Math.max(2, Math.round(this.natural.width * scale / 240));
    context.save();
    context.strokeStyle = MARK_COLOR;
    context.fillStyle = MARK_COLOR;
    context.lineWidth = unit;
    context.font = `600 ${unit * 6}px sans-serif`;
    for (const [index, mark] of marks.entries()) {
      const label = String(index + 1);
      if (mark.kind === "region") {
        const left = mark.box.x * scale;
        const top = mark.box.y * scale;
        context.strokeRect(left, top, mark.box.width * scale, mark.box.height * scale);
        // Above the box, or inside it when the box touches the top edge.
        context.textBaseline = "bottom";
        context.fillText(label, left, top > unit * 7 ? top - unit : top + unit * 7);
      } else {
        const x = mark.point.x * scale;
        const y = mark.point.y * scale;
        context.beginPath();
        context.arc(x, y, unit * 3, 0, Math.PI * 2);
        context.fill();
        // The number sits in the dot, the way it does on the paused page.
        context.fillStyle = "#1e1e1e";
        context.textAlign = "center";
        context.textBaseline = "middle";
        context.fillText(label, x, y);
        context.fillStyle = MARK_COLOR;
        context.textAlign = "start";
      }
    }
    context.restore();
  }

  private setBusy(busy: boolean): void {
    this.busy = busy;
    this.done.disabled = busy;
    this.play.disabled = busy;
    this.timeline.disabled = busy;
    if (busy) this.progress.textContent = "Exporting frames\u2026";
  }

  private showError(failure: unknown): void {
    this.error.textContent = failure instanceof Error ? failure.message : String(failure);
    this.error.hidden = false;
    // Nothing plays or exports without a decodable picture, and a play press on
    // an errored element rejects unhandled.
    this.play.disabled = true;
    this.timeline.disabled = true;
  }
}
