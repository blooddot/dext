import { z } from "zod";

// Object schemas probe for dynamic compilation during construction, before
// per-parse options apply. Webview CSP forbids even this feature probe.
z.config({ jitless: true });
