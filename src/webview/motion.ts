import { createSpring, createDrawable, createDraggable, createLayout, createTimeline, stagger, waapi } from "animejs";

// One local bundle shared by live UI and the gallery.
window.dextMotion = { createSpring, createDrawable, createDraggable, createLayout, createTimeline, stagger, waapi };
document.documentElement.setAttribute("data-ui-motion-ready", "");
document.dispatchEvent(new Event("dext-motion-ready"));
