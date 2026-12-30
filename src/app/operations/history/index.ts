import { list } from "./list.js";
import { changes } from "./changes.js";
import { exportHistory } from "./export.js";
import { summarize } from "./summarize.js";

export const history = { list, changes, export: exportHistory, summarize };
