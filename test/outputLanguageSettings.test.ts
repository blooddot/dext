import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// Load the application during collection: its dependency graph is slower than a
// hook's timeout while the whole suite runs in parallel.
import { DextApplication } from "../src/app/application.js";

const store = vi.hoisted(() => ({
  user: new Map<string, unknown>(),
  language: "en"
}));

vi.mock("vscode", () => ({
  env: {
    get language() {
      return store.language;
    }
  },
  Uri: { file: (path: string) => ({ scheme: "file", fsPath: path, toString: () => path }) },
  workspace: {
    workspaceFolders: undefined,
    isTrusted: true,
    getConfiguration: () => ({
      get: (key: string, fallback?: unknown) => (store.user.has(`dext.${key}`) ? store.user.get(`dext.${key}`) : fallback)
    })
  },
  window: { createOutputChannel: () => ({ appendLine() {}, dispose() {} }) },
  commands: { executeCommand: () => Promise.resolve() },
  EventEmitter: class {
    event = () => ({ dispose() {} });
    fire() {}
    dispose() {}
  }
}));

/** No workspace is open, so only the runtime needs a stub. */
function applicationWithStubs() {
  const application = Object.create(DextApplication.prototype) as DextApplication;
  const setOutputLanguage = vi.fn<(language: string | undefined) => void>();
  Object.assign(application as unknown as Record<string, unknown>, {
    runtime: { setOutputLanguage }
  });
  return { application, setOutputLanguage };
}

describe("output language settings", () => {
  beforeEach(() => {
    store.user.clear();
    store.language = "en";
    vi.stubEnv("VSCODE_NLS_CONFIG", JSON.stringify({ osLocale: "zh-cn", userLocale: "en", resolvedLanguage: "en" }));
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("leaves the agent in control by default on a Chinese system", () => {
    const { application, setOutputLanguage } = applicationWithStubs();

    application.applyOutputLanguageSettings();

    expect(setOutputLanguage).toHaveBeenCalledWith(undefined);
  });

  it("honors an explicit language over the system language", () => {
    store.user.set("dext.outputLanguage", "zh-TW");
    const { application, setOutputLanguage } = applicationWithStubs();

    application.applyOutputLanguageSettings();

    expect(setOutputLanguage).toHaveBeenCalledWith("zh-TW");
  });

  it("leaves the agent in control for an invalid setting", () => {
    store.user.set("dext.outputLanguage", "fr");
    store.language = "zh-cn";
    const { application, setOutputLanguage } = applicationWithStubs();

    application.applyOutputLanguageSettings();

    expect(setOutputLanguage).toHaveBeenCalledWith(undefined);
  });

  it.each([
    ["zh-cn", "en", "zh-CN"],
    ["en-US", "zh-cn", "en"],
    ["fr", "zh-cn", undefined]
  ] as const)("uses the system language %s for auto with a %s display", (osLocale, display, expected) => {
    const { application, setOutputLanguage } = applicationWithStubs();
    store.user.set("dext.outputLanguage", "auto");
    store.language = display;
    vi.stubEnv("VSCODE_NLS_CONFIG", JSON.stringify({ osLocale, userLocale: display, resolvedLanguage: display }));

    application.applyOutputLanguageSettings();

    expect(setOutputLanguage).toHaveBeenCalledWith(expected);
  });

  it.each([undefined, "{", "null", '{"osLocale":42}', '{"osLocale":"  ","userLocale":"en"}'])(
    "falls back to the runtime locale for missing or invalid OS data %j",
    raw => {
      const { application, setOutputLanguage } = applicationWithStubs();
      store.user.set("dext.outputLanguage", "auto");
      vi.stubEnv("VSCODE_NLS_CONFIG", raw);
      const format = new Intl.DateTimeFormat("ko-KR");
      const options = format.resolvedOptions();
      vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockReturnValue(options);

      application.applyOutputLanguageSettings();

      expect(setOutputLanguage).toHaveBeenCalledWith("ko");
    }
  );

  it("keeps applying consecutive changes without recreating the runtime", () => {
    const { application, setOutputLanguage } = applicationWithStubs();

    store.user.set("dext.outputLanguage", "zh-CN");
    application.applyOutputLanguageSettings();
    store.user.set("dext.outputLanguage", "en");
    store.language = "zh-cn";
    application.applyOutputLanguageSettings();
    store.user.set("dext.outputLanguage", "auto");
    vi.stubEnv("VSCODE_NLS_CONFIG", JSON.stringify({ osLocale: "ja-jp" }));
    application.applyOutputLanguageSettings();

    store.user.set("dext.outputLanguage", "native");
    application.applyOutputLanguageSettings();

    expect(application.outputLanguage()).toBeUndefined();
    expect(setOutputLanguage.mock.calls.map(([language]) => language)).toEqual(["zh-CN", "en", "ja", undefined]);
  });
});
