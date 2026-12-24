declare global {
  interface Window {
    dextMountUiGallery?: (root: HTMLElement, post: (message: unknown) => void) => () => void;
  }
}

let loading: Promise<void> | undefined;
export function loadUiKit(): Promise<void> {
  if (window.dextMountUiGallery) return Promise.resolve();
  return loading ??= new Promise<void>((resolve, reject) => {
    const src = document.querySelector<HTMLMetaElement>('meta[name="dext-ui-gallery"]')?.content;
    if (!src) { reject(new Error("Missing UI Kit bundle")); return; }
    const script = document.createElement("script");
    script.src = src;
    script.nonce = document.querySelector<HTMLMetaElement>('meta[name="dext-script-nonce"]')?.content ?? "";
    script.onload = () => window.dextMountUiGallery ? resolve() : reject(new Error("Could not initialize UI Kit"));
    script.onerror = () => reject(new Error("Could not load UI Kit"));
    const styles = document.createElement("link");
    styles.rel = "stylesheet";
    styles.href = new URL("uiGallery.css", src).href;
    styles.onload = () => document.head.append(script);
    styles.onerror = () => reject(new Error("Could not load UI Kit styles"));
    document.head.append(styles);
  }).finally(() => { loading = undefined; });
}
