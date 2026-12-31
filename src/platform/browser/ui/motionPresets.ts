import type { PlaybackOptions } from "../../../shared/ui/contracts/motionSpec.js";

/** Only numeric, validated values reach these frames. The resting style belongs to CSS. */
export function presetFrames(spec: PlaybackOptions, exit = false): Keyframe[] {
  const { effect, distance = 8, scale = .96 } = spec;
  switch (effect) {
    case "keyframes": return spec.frames!.map(({ offset, opacity, x, y, scale, rotate }) => ({
      offset, ...(opacity !== undefined && { opacity }), ...(scale !== undefined && { scale }),
      ...(rotate !== undefined && { rotate: rotate + "deg" }),
      ...(x !== undefined || y !== undefined ? { translate: (x ?? 0) + "px " + (y ?? 0) + "px" } : {})
    }));
    case "pulse": return [{ opacity: 1 }, { opacity: .45 }, { opacity: 1 }];
    case "shake": return [0, -1, 1, -1, 1, 0].map(x => ({ translate: x * (spec.distance ?? 3) + "px 0" }));
    case "press": case "bounce": return [{ scale: 1 }, { scale: spec.scale ?? (effect === "bounce" ? 1.08 : .95) }, { scale: 1 }];
    case "highlight": return [{ backgroundColor: "var(--dext-ui-selection)" }, { backgroundColor: "transparent" }];
    case "ring": return [{ boxShadow: "0 0 0 3px var(--vscode-focusBorder)" }, { boxShadow: "0 0 0 0 transparent" }];
  }
  const start: Keyframe = { opacity: 0 };
  const end: Keyframe = { opacity: 1 };
  if (effect === "reveal") {
    start.clipPath = "inset(0 100% 0 0)";
    end.clipPath = "inset(0)";
  } else if (effect === "scaleIn" || effect === "scaleOut" || effect === "scale") {
    start.scale = spec.scale ?? (effect === "scale" ? 1.03 : scale);
    end.scale = 1;
  } else if (effect === "fadeUp" || effect === "fadeDown" || effect === "lift") {
    start.translate = "0 " + (effect === "fadeUp" ? distance : -(spec.distance ?? (effect === "lift" ? 2 : 8))) + "px";
    end.translate = "none";
  } else if (effect === "slideLeft" || effect === "slideRight") {
    start.translate = ((effect === "slideLeft") === exit ? -distance : distance) + "px 0";
    end.translate = "none";
  }
  if (effect === "lift" || effect === "scale") return [{ ...end }, { ...start, opacity: 1 }, end];
  return exit ? [end, start] : [start, end];
}

export function entryDelays(points: readonly { left: number; top: number }[], order: string, from: string, ms: number, stagger = 45): number[] {
  if (!points.length) return [];
  const center = (points.length - 1) / 2;
  const origin = from === "last" ? points.length - 1 : from === "center" ? center : 0;
  const x = [...new Set(points.map(p => p.left))].sort((a,b) => a - b);
  const y = [...new Set(points.map(p => p.top))].sort((a,b) => a - b);
  const start = (n: number) => from === "last" ? n - 1 : from === "center" ? (n - 1) / 2 : 0;
  const ranks = points.map((p, i) => order === "grid"
    ? Math.hypot(x.indexOf(p.left) - start(x.length), y.indexOf(p.top) - start(y.length))
    : Math.abs(i - origin));
  const first = Math.min(...ranks);
  const spacing = Math.min(order === "parallel" ? 0 : order === "sequence" ? ms : stagger, 360 / Math.max(1, Math.max(...ranks) - first));
  return ranks.map(rank => Math.round((rank - first) * spacing));
}
