import type { ResourceKind } from "../../features/resources/contracts/resourceSession.js";
import zhWorkflows from "./zh/workflows.md?raw";
import enWorkflows from "./en/workflows.md?raw";
import zhResources from "./zh/resources.md?raw";
import enResources from "./en/resources.md?raw";
import zhGuide from "./zh/ui-guide.md?raw";
import enGuide from "./en/ui-guide.md?raw";
import zhComponents from "./zh/ui-components.md?raw";
import enComponents from "./en/ui-components.md?raw";
import zhVisual from "./zh/ui-visual.md?raw";
import enVisual from "./en/ui-visual.md?raw";
import zhMotion from "./zh/ui-motion.md?raw";
import enMotion from "./en/ui-motion.md?raw";
import zhExamples from "./zh/ui-examples.md?raw";
import enExamples from "./en/ui-examples.md?raw";

export const uiTemplates = {
  zh: { guide: [zhGuide, zhComponents, zhVisual, zhMotion], examples: zhExamples },
  en: { guide: [enGuide, enComponents, enVisual, enMotion], examples: enExamples }
};

interface ChapterTemplate {
  id: string;
  zh: string;
  en: string;
  resources: ResourceKind[];
}

export const chapterTemplates: ChapterTemplate[] = [
  { id: "workflows", zh: zhWorkflows, en: enWorkflows, resources: ["api"] },
  { id: "resources", zh: zhResources, en: enResources, resources: ["skill", "rule", "mcp"] }
];
