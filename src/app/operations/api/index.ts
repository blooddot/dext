import { verify } from "./verify.js";
import { create } from "./create.js";
import { edit } from "./edit.js";
import { refactor } from "./refactor.js";
import { list } from "./list.js";
import { check } from "./check.js";
import { flow } from "./flow.js";
import { references } from "./references.js";
import { format } from "./format.js";
import { deleteResource } from "./delete.js";

export const api = { verify, create, edit, refactor, list, check, flow, references, format, delete: deleteResource };
