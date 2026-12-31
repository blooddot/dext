import { resolveMotion, type ButtonFeedback, type MotionValue } from "../contracts/motionSpec.js";
import type { ComponentAttributes } from "./renderAdapter.js";

/** Render the same tokens for legacy presets and their structured equivalents. */
export function motionAttributes(type: string, value?: MotionValue, tone?: string, button?: ButtonFeedback): ComponentAttributes {
  const { config, feedback } = resolveMotion(type, value, button);
  const fold = feedback === "height";
  const attributes: ComponentAttributes = type === "Button" ? { "data-feedback": feedback } : {};
  if (typeof value !== "object" && (type === "Button" || !Object.keys(config).length || (value && value !== "auto"))) {
    const preset = type === "Button" && value !== "none" ? config.press?.effect : value;
    return { ...attributes, "data-motion": preset ?? (fold ? "auto" : false) };
  }
  const token = config.drag ? "drag" : config.layout?.effect === "shared" ? "shared" :
    config.press?.effect === "ripple" ? "ripple" : type === "Alert" ?
      (tone === "success" ? config.success : tone === "error" ? config.error : undefined)?.effect :
      config.active?.effect ?? (fold || value === "auto" ? "auto" : undefined);
  return { ...attributes, "data-motion": token ?? false, "data-motion-config": JSON.stringify(config), "data-motion-owner": type,
    ...(config.shared && { "data-shared": config.shared }),
    ...(config.enter && { "data-enter": config.enter.effect }),
    ...(config.update && { "data-update": config.update.effect }) };
}
