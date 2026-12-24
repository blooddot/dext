import { createCanvas } from "./media.js";
import { canvasSchema } from "../../../shared/ui/contracts/uiView.js";

/** Allocate bitmaps for visible drawings only, including restored history. */
export function registerUiCanvas(): void {
  if (customElements.get("dext-ui-canvas")) return;
  const visible = new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) {
      if (!(target instanceof HTMLElement)) continue;
      if (!isIntersecting || !target.isConnected) {
        target.querySelector("canvas")?.remove();
        continue;
      }
      if (target.firstElementChild) continue;
      let raw: unknown;
      try { raw = JSON.parse(target.dataset.drawing ?? ""); } catch { continue; }
      const result = canvasSchema.safeParse(raw, { jitless: true });
      if (!result.success) continue;
      const { width, height, shapes } = result.data;
      const canvas = createCanvas(width, height);
      const ctx = canvas.getContext("2d");
      if (!ctx) continue;
      for (const shape of shapes) {
        const { x, y, color } = shape;
        ctx.fillStyle = color;
        switch (shape.type) {
          case "rect": ctx.fillRect(x, y, shape.width, shape.height); break;
          case "circle":
            ctx.beginPath();
            ctx.arc(x, y, shape.radius, 0, Math.PI * 2);
            ctx.fill();
            break;
          case "line":
            ctx.beginPath();
            ctx.moveTo(x, y);
            ctx.lineTo(shape.x2, shape.y2);
            ctx.lineWidth = shape.width ?? 1;
            ctx.strokeStyle = color;
            ctx.stroke();
            break;
          case "text":
            ctx.font = (shape.fontSize ?? 14) + "px sans-serif";
            ctx.fillText(shape.text, x, y);
            break;
        }
      }
      target.replaceChildren(canvas);
    }
  });
  customElements.define("dext-ui-canvas", class extends HTMLElement {
    connectedCallback(): void { visible.observe(this); }
    disconnectedCallback(): void { visible.unobserve(this); this.replaceChildren(); }
  });
}
