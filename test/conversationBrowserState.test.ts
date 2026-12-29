import { afterEach, describe, expect, it, vi } from "vitest";
import type { DextHistorySession } from "../src/features/conversations/contracts/history.js";
import { ComposerDraftStore } from "../src/features/conversations/browser/composerController.js";
import {
  ConversationBrowser,
  ConversationNavigation,
  MAX_CONVERSATION_VIEW_CACHE,
  conversationSignature,
  putConversationView
} from "../src/features/conversations/browser/conversationController.js";
import { OutputScrollController, type ScrollViewport } from "../src/features/conversations/browser/outputScrollController.js";

function session(id: string, updatedAt = 1, turns: number = 1): DextHistorySession {
  return {
    id, createdAt: 1, updatedAt,
    turns: Array.from({ length: turns }, (_, index) => ({ id: `${id}-${index}`, createdAt: index + 1, input: "", process: [], output: "" }))
  };
}

describe("ConversationBrowser", () => {
  it("cycles in displayed order and ignores missing or single tabs", () => {
    const browser = new ConversationBrowser();
    browser.setTabs(["pinned", "c", "a"]);
    expect(browser.adjacentTab(1)).toBeUndefined();
    browser.setActiveId("pinned");
    expect(browser.adjacentTab(-1)).toBe("a");
    browser.beginSelection("a");
    expect(browser.adjacentTab(1)).toBe("pinned");
    browser.setTabs(["a"]);
    expect(browser.adjacentTab(-1)).toBeUndefined();
  });

  it("traverses positions in the same tab, skips closed tabs and drops forward history after a new jump", () => {
    const history = new ConversationNavigation();
    const first = { sessionId: "a", rowId: "row", offset: 12, expandedId: "row" };
    const second = { ...first, offset: 300 };
    const third = { ...first, sessionId: "c" };
    history.record(first);
    history.record({ ...first, offset: 13 });
    history.record(second);
    history.record({ ...first, sessionId: "b" });
    history.retain(["a", "c"]);

    expect(history.navigate(-1, third)).toEqual(second);
    expect(history.navigate(-1, second)).toEqual(first);
    expect(history.navigate(-1, first)).toBeUndefined();
    expect(history.navigate(1, first)).toEqual(second);
    history.record(second);
    expect(history.navigate(1, first)).toBeUndefined();
  });

  it("invalidates stale switch ids and deferred renders", () => {
    const browser = new ConversationBrowser();
    const first = browser.beginSelection("a");
    expect(browser.activeId).toBe("a");
    expect(browser.acceptsHostActiveId("a", false, first)).toBe(true);
    // A host refresh without a switch id cannot undo the newer local press.
    expect(browser.acceptsHostActiveId("b", false, undefined)).toBe(false);
    expect(browser.acceptsHostActiveId("b", true, undefined)).toBe(true);
    const second = browser.beginSelection("b");
    expect(second).toBeGreaterThan(first);
    expect(browser.acceptsHostActiveId("a", false, first)).toBe(false);

    browser.setRendered("b", "sig");
    const render = browser.beginRender();
    expect(browser.isCurrentRender(render, "b")).toBe(true);
    browser.beginSelection("a");
    expect(browser.isCurrentRender(render, "b")).toBe(false);
  });

  it("signs a conversation by its newest turn", () => {
    expect(conversationSignature(session("a", 5, 1))).toBe("5:1:a-0:0");
    expect(conversationSignature(session("a", 6, 2))).toBe("6:2:a-1:0");
  });

  it("keeps only the most recently used cached conversations", () => {
    const cache = new Map<string, { signature: string; nodes: Node[]; turnIds: string[] }>();
    for (let index = 0; index < MAX_CONVERSATION_VIEW_CACHE + 2; index += 1) {
      putConversationView(cache, `session-${index}`, { signature: `${index}`, nodes: [], turnIds: [] });
    }
    expect(cache.size).toBe(MAX_CONVERSATION_VIEW_CACHE);
    expect(cache.has("session-0")).toBe(false);
    expect(cache.has(`session-${MAX_CONVERSATION_VIEW_CACHE + 1}`)).toBe(true);
  });
});

describe("ComposerDraftStore", () => {
  const attachment = (path: string) => ({ relativePath: path, webviewUri: `https://x/${path}`, name: path });

  it("keeps one draft per conversation and only saved attachments", () => {
    const drafts = new ComposerDraftStore();
    drafts.save("a", "look @.dext/attachments/a.png", [attachment(".dext/attachments/a.png"), attachment(".dext/attachments/gone.png")]);
    drafts.save("b", "b prompt", []);
    expect(drafts.draft("a")?.source).toContain("look");
    expect(drafts.draft("a")?.attachments.map((item) => item.relativePath)).toEqual([".dext/attachments/a.png"]);
    expect(drafts.draft("b")?.source).toBe("b prompt");
    expect(drafts.hasUnsent("a")).toBe(true);
  });

  it("keeps local edits and restores untouched conversations when host drafts arrive late", () => {
    const drafts = new ComposerDraftStore();
    drafts.save("edited", "latest", []);
    drafts.save("sent", "", []);
    const stored = { source: "older", attachments: [] };

    drafts.replace({ edited: stored, sent: stored, other: stored });

    expect(drafts.draft("edited")?.source).toBe("latest");
    expect(drafts.draft("sent")?.source).toBe("");
    expect(drafts.draft("other")).toEqual(stored);
  });

  it("clears only the submitted conversation and forgets closed drafts", () => {
    const drafts = new ComposerDraftStore();
    drafts.save("a", "first", []);
    drafts.save("b", "second", []);
    drafts.save("a", "", []);
    expect(drafts.hasUnsent("a")).toBe(false);
    expect(drafts.hasUnsent("b")).toBe(true);
    drafts.delete("b");
    expect(drafts.draft("b")).toBeUndefined();
    expect(drafts.hasUnsent("b")).toBe(false);
  });
});

describe("OutputScrollController", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  interface TurnState {
    current?: HTMLElement;
    previous?: HTMLElement;
    next?: HTMLElement;
    activated: HTMLElement[];
  }

  function harness(state: Partial<TurnState> = {}) {
    const frames = new Map<number, FrameRequestCallback>();
    const cancelled: number[] = [];
    let nextHandle = 1;
    const flush = (): void => {
      const pending = [...frames.entries()];
      frames.clear();
      for (const [, callback] of pending) callback(0);
    };
    const body = {
      scrollTop: 0, scrollHeight: 1000, clientHeight: 400, offsetWidth: 200, clientWidth: 190,
      getBoundingClientRect: () => ({ top: 0, bottom: 400, right: 100 }),
      focus: () => undefined
    };
    const sectionClasses = new Set<string>();
    const section = {
      scrollTop: 0, scrollHeight: 0, clientHeight: 0, offsetWidth: 0, clientWidth: 0,
      getBoundingClientRect: () => ({ bottom: 400, right: 100 }),
      focus: () => undefined,
      style: { setProperty: () => undefined },
      classList: {
        add: (name: string) => sectionClasses.add(name),
        remove: (name: string) => sectionClasses.delete(name)
      }
    };
    const viewport = { body, section } as unknown as ScrollViewport;
    const navigation: TurnState = { activated: [], ...state };
    const controller = new OutputScrollController({
      viewport,
      conversation: { activeId: () => "a", renderedId: () => "a" },
      canFollow: () => true,
      currentTurn: () => navigation.current,
      adjacentTurn: (offset) => (offset < 0 ? navigation.previous : navigation.next),
      activateTurn: (turn) => { navigation.activated.push(turn); },
      requestFrame: (callback) => {
        const handle = nextHandle++;
        frames.set(handle, callback);
        return handle;
      },
      cancelFrame: (handle) => {
        cancelled.push(handle);
        frames.delete(handle);
      }
    });
    // A rendered turn moves up the port exactly as far as the port scrolls, so
    // its document offset stays at the supplied top in this fixture.
    const turnAt = (top: number): HTMLElement =>
      ({
        getBoundingClientRect: () => ({
          top: top - body.scrollTop,
          bottom: top + 200 - body.scrollTop
        })
      } as unknown as HTMLElement);
    return {
      controller, body, cancelled, navigation, turnAt,
      sectionClasses,
      frameCount: () => frames.size,
      flush
    };
  }

  it("returns to the current turn before stepping to the previous one", () => {
    const h = harness();
    h.navigation.current = h.turnAt(250);
    h.navigation.previous = h.turnAt(0);
    h.body.scrollTop = 600;

    // The first press restores the current exchange without leaving it.
    h.controller.jumpToPreviousTurn();
    expect(h.body.scrollTop).toBe(250);
    expect(h.navigation.activated).toEqual([]);
    expect(h.controller.following).toBe(false);

    // The second press steps to the earlier exchange and reveals it.
    h.controller.jumpToPreviousTurn();
    expect(h.navigation.activated).toEqual([h.navigation.previous]);
    expect(h.body.scrollTop).toBe(0);
  });

  it("steps forward and reveals the next exchange", () => {
    const h = harness();
    h.navigation.current = h.turnAt(100);
    h.navigation.next = h.turnAt(400);
    h.body.scrollTop = 100;

    h.controller.jumpToNextTurn();
    expect(h.navigation.activated).toEqual([h.navigation.next]);
    expect(h.body.scrollTop).toBe(400);
    expect(h.controller.following).toBe(false);
  });

  it("returns to the current exchange before stepping forward when it is below the port", () => {
    const h = harness();
    h.navigation.current = h.turnAt(500);
    h.navigation.next = h.turnAt(900);
    // At the very top of the transcript the open exchange is entirely below
    // the port. Pressing next must reveal it instead of activating a turn far
    // below the reader's current position.
    h.body.scrollTop = 0;
    h.controller.jumpToNextTurn();
    expect(h.body.scrollTop).toBe(500);
    expect(h.navigation.activated).toEqual([]);
    expect(h.controller.following).toBe(false);

    // With the exchange now visible, the next press steps forward.
    h.controller.jumpToNextTurn();
    expect(h.navigation.activated).toEqual([h.navigation.next]);
    expect(h.body.scrollTop).toBe(600);
  });

  it("returns to a current exchange that scrolled above the port", () => {
    const h = harness();
    h.navigation.current = h.turnAt(100);
    h.navigation.next = h.turnAt(700);
    h.body.scrollTop = 600;
    h.controller.jumpToNextTurn();
    expect(h.body.scrollTop).toBe(100);
    expect(h.navigation.activated).toEqual([]);
  });

  it("realigns a visible exchange to its title before stepping forward", () => {
    const h = harness();
    h.navigation.current = h.turnAt(300);
    h.navigation.next = h.turnAt(700);
    // The exchange's body fills the port but its title is above the top edge.
    // Next mirrors prev: the first press brings the title back into view.
    h.body.scrollTop = 100;
    h.controller.jumpToNextTurn();
    expect(h.navigation.activated).toEqual([]);
    expect(h.body.scrollTop).toBe(300);

    // Aligned at its title, the next press steps forward.
    h.controller.jumpToNextTurn();
    expect(h.navigation.activated).toEqual([h.navigation.next]);
    expect(h.body.scrollTop).toBe(600);
  });

  it.each(["previous", "next"] as const)("keeps the aligned turn in place when there is no %s turn", (direction) => {
    const h = harness();
    h.navigation.current = h.turnAt(250);
    h.body.scrollTop = 250;

    if (direction === "previous") h.controller.jumpToPreviousTurn();
    else h.controller.jumpToNextTurn();

    expect(h.body.scrollTop).toBe(250);
    expect(h.navigation.activated).toEqual([]);
  });

  it("returns to the last exchange when it is below the viewport", () => {
    const h = harness();
    h.navigation.current = h.turnAt(900);

    h.controller.jumpToNextTurn();

    expect(h.body.scrollTop).toBe(600);
    expect(h.navigation.activated).toEqual([]);
  });

  it("returns to the first exchange when its title scrolled out of view", () => {
    const h = harness();
    h.navigation.current = h.turnAt(0);
    h.body.scrollTop = 600;

    h.controller.jumpToPreviousTurn();

    expect(h.body.scrollTop).toBe(0);
    expect(h.navigation.activated).toEqual([]);
  });

  it("ignores turn navigation when no turn is rendered", () => {
    const h = harness();
    h.body.scrollTop = 120;
    h.controller.jumpToPreviousTurn();
    h.controller.jumpToNextTurn();
    expect(h.body.scrollTop).toBe(120);
  });

  it("clamps a next-turn title that cannot reach the top edge", () => {
    const h = harness();
    h.navigation.current = h.turnAt(0);
    h.navigation.next = h.turnAt(900);
    // The turn ends 400px below its title, shorter than the port, so the
    // furthest reachable position is the port's current end.
    h.body.scrollTop = 0;
    h.controller.jumpToNextTurn();
    expect(h.body.scrollTop).toBe(600);
  });

  it("releases following on the reader's gesture and resumes at the end", () => {
    const h = harness();
    h.body.scrollTop = 600;
    expect(h.controller.following).toBe(true);
    h.controller.onWheel(-1);
    expect(h.controller.following).toBe(false);
    h.controller.measureLayout();
    h.body.scrollTop = 100;
    h.controller.onScroll();
    expect(h.controller.following).toBe(false);
    h.body.scrollTop = 600;
    h.controller.onScroll();
    expect(h.controller.following).toBe(true);
  });

  it("hides the rail while scrolling and reveals it after the idle delay", () => {
    vi.useFakeTimers();
    const h = harness();

    h.controller.onWheel(-1);
    expect(h.sectionClasses.has("is-result-scrolling")).toBe(true);

    vi.advanceTimersByTime(999);
    h.controller.onScroll();
    vi.advanceTimersByTime(999);
    expect(h.sectionClasses.has("is-result-scrolling")).toBe(true);
    vi.advanceTimersByTime(1);
    expect(h.sectionClasses.has("is-result-scrolling")).toBe(false);

    h.controller.dispose();
  });

  it.each(["scrollbar", "touch"] as const)("keeps the rail hidden when a %s gesture starts during the idle delay and for 1 second after release", (input) => {
    vi.useFakeTimers();
    const h = harness();
    h.controller.onWheel(-1);
    vi.advanceTimersByTime(800);
    expect(h.sectionClasses.has("is-result-scrolling")).toBe(true);

    if (input === "scrollbar") h.controller.beginPointerGesture({ clientX: 95 });
    else h.controller.beginTouchGesture();
    vi.advanceTimersByTime(2000);
    expect(h.sectionClasses.has("is-result-scrolling")).toBe(true);

    h.controller.endPointerGesture(input === "scrollbar" ? { clientY: 200 } : undefined);
    vi.advanceTimersByTime(999);
    expect(h.sectionClasses.has("is-result-scrolling")).toBe(true);
    vi.advanceTimersByTime(1);
    expect(h.sectionClasses.has("is-result-scrolling")).toBe(false);
  });

  it("restores navigation when switching conversations during a scrollbar drag", () => {
    vi.useFakeTimers();
    const h = harness();
    h.controller.beginPointerGesture({ clientX: 95 });

    h.controller.beginSwitch();

    expect(h.controller.isGestureActive()).toBe(false);
    expect(h.sectionClasses.has("is-result-scrolling")).toBe(false);
  });

  it("turns a moving press on the overlaid rail into scrollbar movement", () => {
    vi.useFakeTimers();
    const h = harness();

    h.controller.beginJumpRailPointer({ clientY: 200 });
    expect(h.controller.moveJumpRailPointer({ clientY: 203 })).toBe(false);
    expect(h.controller.moveJumpRailPointer({ clientY: 300 })).toBe(true);
    expect(h.body.scrollTop).toBeGreaterThan(0);
    vi.advanceTimersByTime(2000);
    expect(h.sectionClasses.has("is-result-scrolling")).toBe(true);
    expect(h.controller.endJumpRailPointer()).toBe(true);
    vi.advanceTimersByTime(1000);
    expect(h.sectionClasses.has("is-result-scrolling")).toBe(false);

    h.controller.dispose();
  });

  it("does not release following when the browser reports a layout change", () => {
    const h = harness();
    h.body.scrollTop = 600;
    h.controller.measureLayout();
    h.body.scrollTop = 500;
    h.body.scrollHeight = 1100;
    h.controller.onScroll();
    expect(h.controller.following).toBe(true);
  });

  it("holds the reader's place when they unfold a block instead of pinning to the end", () => {
    const h = harness();
    h.body.scrollTop = 300;
    h.controller.pin();
    expect(h.frameCount()).toBe(1);
    h.controller.holdPosition();
    expect(h.controller.following).toBe(false);
    expect(h.frameCount()).toBe(0);
    h.flush();
    expect(h.body.scrollTop).toBe(300);
  });

  it("treats a scrollbar drag against the end as a request for the newest output", () => {
    const h = harness();
    h.body.scrollTop = 100;
    expect(h.controller.beginPointerGesture({ clientX: 95 })).toBe(true);
    expect(h.controller.following).toBe(false);
    h.controller.endPointerGesture({ clientY: 400 });
    expect(h.controller.following).toBe(true);
    expect(h.body.scrollTop).toBe(600);
    // A press away from the strip is not a gesture.
    expect(h.controller.beginPointerGesture({ clientX: 10 })).toBe(false);
  });

  it("drops a queued follow frame when the conversation switches or the view is disposed", () => {
    const h = harness();
    h.controller.pin();
    expect(h.frameCount()).toBe(1);
    h.controller.beginSwitch();
    expect(h.frameCount()).toBe(0);
    h.flush();
    expect(h.body.scrollTop).toBe(0);

    h.controller.pin();
    h.controller.dispose();
    h.flush();
    expect(h.body.scrollTop).toBe(0);
  });

  it("leaves no frame behind after the last deferred scroll settles", () => {
    const h = harness();
    h.controller.followToBottom();
    h.flush();
    expect(h.body.scrollTop).toBe(600);
    expect(h.frameCount()).toBe(0);
  });
});
