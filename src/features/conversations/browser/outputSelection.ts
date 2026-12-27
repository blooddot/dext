export const OUTPUT_SELECTION_TYPE = "application/x-dext-output-selection";

/** Only selections entirely inside one answer qualify. Process, Input and
 * editable controls embedded in a response keep their own copy behavior. */
function selectedOutput(document: Document) {
  const selection = document.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return;
  const node = selection.getRangeAt(0).commonAncestorContainer;
  const element = node instanceof Element ? node : node.parentElement;
  const body = element?.closest<HTMLElement>(".turn-output-body");
  if (!body || element?.closest("input, textarea, [contenteditable=true], .monaco-editor")) return;
  const text = selection.toString();
  if (text.trim()) return { body, text };
}

/** Delegate to include streaming and lazily restored turns in either Webview. */
export function bindOutputSelection(document: Document): void {
  document.addEventListener("copy", event => {
    if (event.defaultPrevented || !event.clipboardData) return;
    const output = selectedOutput(document);
    if (!output) return;
    event.clipboardData.setData("text/plain", output.text);
    event.clipboardData.setData(OUTPUT_SELECTION_TYPE, "1");
    event.preventDefault();
  });
  document.addEventListener("contextmenu", event => {
    const body = event.target instanceof Element && event.target.closest<HTMLElement>(".turn-output-body");
    if (!body) return;
    const output = selectedOutput(document);
    // VS Code reads the element context as the event bubbles to window.
    // Capture the text before opening the native menu moves focus.
    if (output?.body === body) {
      body.dataset.vscodeContext = JSON.stringify({
        dextOutputSelection: output.text, preventDefaultContextMenuItems: false
      });
    } else delete body.dataset.vscodeContext;
  });
}
