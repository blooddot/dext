import * as esbuild from "esbuild";
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { buildMarkdownStyles } from "./scripts/buildMarkdownStyles.mjs";
import { buildDeclaration, writeShippedDeclaration } from "./scripts/generateDextTypes.mjs";
import { buildApiReferenceText, writeApiReference } from "./scripts/generateApiReference.mjs";
import { buildStructureIndexAssets } from "./scripts/buildStructureIndexAssets.mjs";

const watch = process.argv.includes("--watch");

async function buildApiAssets() {
  const declaration = await buildDeclaration();
  await writeShippedDeclaration(declaration);
  await writeApiReference(await buildApiReferenceText(declaration));
}

function buildAssets() {
  return Promise.all([buildMarkdownStyles(), buildCodicons(), buildStructureIndexAssets(), buildApiAssets()]);
}

// Both the standalone icon font and Monaco's bundled copy set display and animation.
async function iconStyles(path) {
  return `@layer dext-base {\n${await readFile(path, "utf8")}\n}\n`;
}

async function buildCodicons() {
  await mkdir("dist/codicons", { recursive: true });
  await writeFile("dist/codicons/codicon.css", await iconStyles("node_modules/@vscode/codicons/dist/codicon.css"));
  await copyFile("node_modules/@vscode/codicons/dist/codicon.ttf", "dist/codicons/codicon.ttf");
}

// `dist` is untracked build output, and rebuilds only add or overwrite. A renamed or
// removed entry would keep its old file here to be packaged with nothing using it.
await rm("dist", { recursive: true, force: true });
if (watch) await buildAssets();
const contexts = await Promise.all([
  esbuild.context({
    entryPoints: {
      extension: "src/extension.ts",
      apiRefactorCheck: "src/features/resources/host/apiRefactorCheck.ts",
      extensionHostTest: "test/extensionHost.ts",
      // The video-frame tool a provider launches: it has no Webview of its own and
      // asks the extension over a private pipe, so it is its own Node process.
      framesMcp: "src/features/agents/host/components/framesMcp.ts"
    },
    bundle: true,
    outdir: "dist",
    platform: "node",
    format: "cjs",
    loader: { ".md": "text" },
    target: "node20",
    external: ["vscode"],
    sourcemap: true,
    metafile: true,
    logLevel: "info"
  }),

  esbuild.context({
    entryPoints: {
      main: "src/webview/main.ts",
      history: "src/webview/history.ts",
      // The image-annotator editor tab is its own document; it shares the built
      // `main.css` but none of the composer bundle.
      imageAnnotator: "src/features/conversations/browser/imageAnnotatorPage.ts",
      // A video attachment opens its own page in the same kind of tab: a player
      // and a per-frame annotation overlay.
      videoAnnotator: "src/features/conversations/browser/videoAnnotatorPage.ts",
      // The hidden capture page: it decodes a video the host points it at, posts
      // the stills back and is closed, with no UI of its own.
      videoFrames: "src/features/conversations/browser/videoFramesPage.ts",
      // The API detail pages and the conversation page both display Mermaid, and
      // they are separate Webview documents. This single shared entry keeps one
      // copy of Mermaid in the VSIX; both pages lazy-load it only when a diagram
      // is present, instead of each bundle inlining its own ~3 MB copy.
      mermaid: "src/webview/mermaid.ts",
      motion: "src/webview/motion.ts",
      // The Auto/Paper/Dim control is shared by the sidebar, History and every
      // editor tab. Keeping one bundle means one menu implementation and one
      // acquireVsCodeApi owner across all four webview documents.
      appearance: "src/webview/appearance.ts",
      // API detail pages render Mermaid only when an Execution flow exists; this
      // separate entry keeps that renderer out of every other editor-tab page.
      uiGallery: "src/webview/uiGallery.ts",
      apiFlow: "src/features/resources/browser/apiFlow.ts",
      "editor.worker": "node_modules/monaco-editor/esm/vs/editor/editor.worker.js",
      // The composer is a TypeScript editor, so Monaco's TypeScript worker is
      // bundled next to the editor worker and loaded from a blob URL by
      // `src/webview/monacoTypescript.ts`.
      "ts.worker": "src/webview/referenceWorker.ts"
    },
    bundle: true,
    outdir: "dist/webview",
    platform: "browser",
    plugins: [{
      name: "monaco-icon-layer",
      setup(build) {
        build.onLoad({ filter: /[\\/]monaco-editor[\\/].*[\\/]codicon(-modifiers)?\.css$/ }, async ({ path }) =>
          ({ contents: await iconStyles(path), loader: "css" }));
      }
    }],
    format: "iife",
    target: "es2022",
    loader: { ".ttf": "file" },
    assetNames: "assets/[name]-[hash]",
    // Webviews use UTF-8. Keep localized text compact and ship notices alongside the bundles.
    charset: "utf8",
    legalComments: "linked",
    minify: true,
    metafile: true,
    logLevel: "info"
  }),
  // The kernel, its loader and the `dext` runtime module are ESM files that the
  // kernel is started with (`--import ./dist/dextLoader.mjs`), so they are built
  // as separate ESM entries instead of being bundled into the CJS extension.
  // esbuild stays a development dependency: the loader imports it lazily and only
  // when the runtime cannot strip TypeScript itself.
  esbuild.context({
    // Names must match the sources: the loader resolves `dext` and the kernel
    // registers the loader by the sibling file name, in `src/runner` and `dist`
    // alike.
    entryPoints: {
      dextLoader: "src/runner/dextLoader.mjs",
      dextKernel: "src/runner/dextKernel.mjs",
      dextRuntime: "src/runner/dextRuntime.mjs",
      dextSerialization: "src/runner/dextSerialization.mjs"
    },
    // `dext` is not a package: the kernel resolves it through its own loader, which
    // maps it to the runtime file user code imports. Bundling that module into the
    // kernel instead gives the kernel a second instance with its own in-flight
    // registry, so a run that called an API without `await` is reported finished
    // while the call — and the agent behind it — is still running.
    external: ["dext"],
    bundle: true,
    outdir: "dist",
    platform: "node",
    format: "esm",
    // The package is CommonJS, so the kernel files must keep the .mjs extension
    // they are loaded with.
    outExtension: { ".js": ".mjs" },
    target: "node20",
    sourcemap: true,
    metafile: true,
    logLevel: "info"
  }),
]);

if (watch) {
  await Promise.all(contexts.map((context) => context.watch()));
} else {
  let results;
  try {
    [results] = await Promise.all([
      Promise.all(contexts.map((context) => context.rebuild())),
      buildAssets()
    ]);
  } finally {
    await Promise.all(contexts.map((context) => context.dispose()));
  }
  // Build dependency manifest: lets the asset check prove which inputs actually reach the runtime
  // entry instead of trusting that node_modules is hidden from the package.
  const manifest = {
    schemaVersion: 1,
    entryInputs: {
      extension: Object.keys(results[0].metafile.inputs).sort(),
      webview: Object.keys(results[1].metafile.inputs).sort(),
      kernel: Object.keys(results[2].metafile.inputs).sort()
    },
    metafiles: { extension: results[0].metafile, webview: results[1].metafile, kernel: results[2].metafile }
  };
  await writeFile("dist/build-meta.json", `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
}
