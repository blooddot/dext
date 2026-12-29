(async () => {
  const api = window.__dextApi;
  const report = { below: [], full: [], belowLarge: [], fullLarge: [], switches: [], firstOutput: [] };
  async function until(label, read) {
    const deadline = performance.now() + 12000;
    while (performance.now() < deadline) {
      const value = read();
      if (value) return value;
      await new Promise(resolve => requestAnimationFrame(resolve));
    }
    throw new Error("Timed out waiting for " + label);
  }
  const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
  // Include clipping by the attachment bar and conversation scroll region.
  function inViewport(elements, label) {
    return new Promise((resolve, reject) => {
      const observer = new IntersectionObserver(entries => {
        if (!entries.some(entry => entry.intersectionRect.width && entry.intersectionRect.height)) return;
        clearTimeout(timer);
        observer.disconnect();
        resolve();
      });
      const timer = setTimeout(() => { observer.disconnect(); reject(new Error("Not visible: " + label)); }, 12000);
      elements.forEach(el => observer.observe(el));
    });
  }
  try {
    await until("initial session", () => document.querySelector('[data-turn-id="session-0-turn-399"]'));
    for (let i = 0; i < 20; i++) {
      const id = "session-" + (1 - i % 2);
      const tab = document.querySelector('.conversation-tab[data-session-id="' + id + '"] [role=tab]');
      const start = performance.now();
      tab.click();
      await until(id, () => document.querySelector('[data-turn-id="' + id + '-turn-399"]'));
      await inViewport(document.querySelectorAll('[data-turn-id^="' + id + '-turn-"]'), id);
      await frame();
      report.switches.push(performance.now() - start);
    }
    const send = document.getElementById("run");
    for (let i = 1; i <= 5; i++) {
      // Prepare the draft through the sidebar protocol even when the test window lacks focus.
      window.dispatchEvent(new MessageEvent("message", { data: { type: "setInput", source: "Measure response " + i } }));
      await until("enabled composer for reply " + i, () => !send.disabled && !send.querySelector(".codicon-debug-stop"));
      const start = performance.now();
      send.click();
      const text = "Perf reply " + i;
      const replies = await until(text, () => {
        const matches = [...document.querySelectorAll("#result-body p, #result-body .agent-stream-text")]
          .filter(el => el.textContent.includes(text) && el.getBoundingClientRect().height > 0);
        return matches.length && matches;
      });
      await inViewport(replies, text);
      report.firstOutput.push(performance.now() - start);
      await until("completed turn", () => !send.querySelector(".codicon-debug-stop"));
    }
    async function makePng(size) {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = size;
      const ctx = canvas.getContext("2d");
      const pixels = ctx.createImageData(size, size);
      let seed = 12345;
      for (let i = 0; i < pixels.data.length; i += 4) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        pixels.data[i] = (seed >>> 8) & 255;
        pixels.data[i + 1] = (seed >>> 16) & 255;
        pixels.data[i + 2] = seed >>> 24;
        pixels.data[i + 3] = 255;
      }
      ctx.putImageData(pixels, 0, 0);
      return new File([await new Promise(resolve => canvas.toBlob(resolve, "image/png"))], "paste.png", { type: "image/png" });
    }
    const small = await makePng(160), large = await makePng(1024);
    const editor = document.querySelector("#code-editor textarea");
    let removed;
    for (const group of ["below", "full"]) {
      for (let i = 0; i < 10; i++) {
        const prepared = new Promise(resolve => {
          function receive(event) {
            if (event.data?.type !== "attachmentsPrepared") return;
            window.removeEventListener("message", receive);
            resolve();
          }
          window.addEventListener("message", receive);
        });
        api.postMessage({ type: "prepareAttachments", full: group === "full", removed });
        await prepared;
        const file = i % 2 ? large : small;
        editor.focus();
        const transfer = new DataTransfer();
        transfer.items.add(file);
        const selector = "#attachment-bar img";
        const count = document.querySelectorAll(selector).length;
        const start = performance.now();
        editor.dispatchEvent(new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }));
        const image = await until("new attachment", () => document.querySelectorAll(selector)[count]);
        await image.decode();
        if (!image.naturalWidth) throw new Error("Undecoded preview");
        await inViewport([image], "attachment preview");
        report[file === large ? group + "Large" : group].push(performance.now() - start);
        if (group === "below" || i < 9) {
          removed = image.alt;
          image.closest(".image-attachment").querySelector(".image-attachment-remove").click();
        }
      }
    }
    api.postMessage({ type: "performanceResult", report });
  } catch (error) {
    api.postMessage({ type: "performanceResult", error: String(error) });
  }
})();
