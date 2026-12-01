export const worktreeManagementScript = String.raw`(() => {
  const vscode = acquireVsCodeApi();
  const page = document.getElementById('worktree-page');
  const target = document.getElementById('worktree-target');
  const message = document.getElementById('worktree-commit-message');
  const commit = page.querySelector('[data-worktree-action="commit"]');
  const status = document.getElementById('worktree-action-status');
  const previewProgress = document.getElementById('worktree-preview-progress');
  const error = document.getElementById('worktree-error');
  const review = document.getElementById('worktree-review');
  const diff = document.getElementById('worktree-diff-editor');
  const diffNote = document.getElementById('worktree-diff-note');
  let diffEditor, diffBundle;
  const diffProgress = document.getElementById('worktree-diff-progress');
  const changeSidebar = page.querySelector('.worktree-change-sidebar');
  const openFileDiff = page.querySelector('[data-worktree-action="openFileDiff"]');
  const entries = [...page.querySelectorAll('[data-change-id]')];
  const directories = [...page.querySelectorAll('[data-change-directory]')];
  const tabs = [...page.querySelectorAll('[role="tab"]')];
  const panels = [...page.querySelectorAll('[role="tabpanel"]')];
  const state = vscode.getState() || {};
  const drafts = state.drafts || {};
  const scope = page.dataset.scope;
  const draft = scope ? drafts[scope] : undefined;
  const groupNames = { working: 'Unstaged', staged: 'Staged', untracked: 'Untracked' };
  let view, disabled = [], busy = false, stale = false;
  let layout = state.layout === 'list' ? 'list' : 'tree';
  let selected = draft?.file;
  let requestedFile, nextDiffRequestId = 0;

  function updateCommit() {
    if (!commit) return;
    const form = commit.closest('[data-staged-count]');
    commit.disabled = busy || form.dataset.stagedCount === '0' || form.dataset.commitBlocked === 'true' || !message.value.trim();
  }

  function scrollPosition() {
    return review.scrollHeight > review.clientHeight ? review.scrollTop : window.scrollY;
  }

  function showView(next) {
    if (!review || !tabs.some(tab => tab.dataset.view === next)) return;
    view = next;
    review.dataset.view = next;
    for (const tab of tabs) {
      const active = tab.dataset.view === next;
      tab.setAttribute('aria-selected', String(active));
      tab.tabIndex = active ? 0 : -1;
    }
    for (const panel of panels) panel.hidden = panel.dataset.view !== next;
    const position = drafts[scope]?.scrolls?.[next] || 0;
    if (review.scrollHeight > review.clientHeight) review.scrollTop = position;
    else window.scrollTo(0, position);
    if (view === 'changes') {
      if (changeSidebar) changeSidebar.scrollTop = drafts[scope]?.changeScroll || 0;
      restoreFile();
    }
  }

  function saveDraft(focus) {
    if (scope) drafts[scope] = {
      message: message?.value || '',
      file: selected,
      closed: directories.filter(directory => !directory.open).map(directory => directory.dataset.changeDirectory),
      scrolls: { ...drafts[scope]?.scrolls, [view]: scrollPosition() },
      changeScroll: view === 'changes' ? changeSidebar?.scrollTop : drafts[scope]?.changeScroll,
      ...(stale ? { target: target.value } : {})
    };
    vscode.setState({ drafts, focus, layout });
  }

  function showLayout() {
    for (const control of page.querySelectorAll('[data-layout-mode]')) {
      control.setAttribute('aria-pressed', String(control.dataset.layoutMode === layout));
    }
    for (const list of page.querySelectorAll('[data-change-layout]')) list.hidden = list.dataset.changeLayout !== layout;
  }

  function restoreFocus(focus) {
    if (!focus) return;
    const button = [...page.querySelectorAll('button[data-worktree-action]')].find(control =>
      control.dataset.worktreeAction === focus.action && control.dataset.worktreeId === focus.id
      && control.dataset.sessionId === focus.sessionId && !control.disabled && !control.closest('[hidden]'));
    if (!button) {
      if (focus.action === 'compare') tabs.find(tab => tab.dataset.view === view)?.focus({ preventScroll: true });
      return;
    }
    const menu = button.closest('details');
    if (menu) menu.open = true;
    button.focus({ preventScroll: true });
  }

  function setBusy(action) {
    busy = Boolean(action);
    if (busy) {
      disabled = [...page.querySelectorAll('button, input, select')].filter(control => !control.disabled);
      for (const control of disabled) control.disabled = true;
    } else {
      for (const control of disabled) control.disabled = false;
      disabled = [];
      updatePreviewButton();
      updateCommit();
      if (openFileDiff) openFileDiff.disabled = !requestedFile;
    }
    const label = ({
      preview: 'Calculating merge preview…', compare: 'Comparing branches…',
      refresh: 'Refreshing worktrees…', review: 'Loading worktree…', changes: 'Loading worktree…',
      openFileDiff: 'Opening diff…', staged: 'Opening staged diff…',
      commitDiff: 'Loading commit diff…', mergeDiff: 'Loading merge changes…', targetChanges: 'Loading target changes…',
      stageFiles: 'Staging changes…', unstageFiles: 'Unstaging changes…', commit: 'Preparing commit…',
      merge: 'Preparing merge…', repair: 'Preparing conflict resolution…', resolve: 'Preparing AI conflict resolution…'
    })[action] || (busy ? 'Working…' : '');
    const active = action === 'preview' && previewProgress ? previewProgress : status;
    for (const progress of [status, previewProgress]) {
      if (!progress) continue;
      const visible = busy && progress === active;
      progress.querySelector('[data-progress-label]').textContent = visible ? label : '';
      progress.hidden = !visible;
    }
  }

  function request(action, fields = {}, focus) {
    if (busy) return;
    saveDraft(focus);
    error.hidden = true;
    setBusy(action);
    vscode.postMessage({ type: 'worktreeAction', action, revision: page.dataset.revision, view, ...fields });
  }

  function updatePreviewButton() {
    const button = page.querySelector('[data-worktree-action="preview"]');
    if (button && !button.dataset.unavailable) button.disabled = busy || !target.value;
  }

  function invalidateTarget() {
    stale = true;
    target.title = target.selectedOptions[0]?.dataset.path || '';
    const compareHint = document.getElementById('worktree-compare-no-target');
    if (compareHint) compareHint.hidden = Boolean(target.value);
    for (const result of page.querySelectorAll('[data-target-result]')) result.hidden = true;
    for (const hint of page.querySelectorAll('[data-target-stale]')) hint.hidden = !target.value;
    const preview = page.querySelector('[data-worktree-action="preview"]');
    if (preview) preview.textContent = 'Preview Merge';
    updatePreviewButton();
  }

  function groupOf(element) {
    return element.closest('[data-change-group]')?.dataset.changeGroup;
  }

  function selectFile(entry, force = false) {
    const id = entry.dataset.changeId;
    const group = groupOf(entry);
    selected = { path: entry.dataset.changePath, group };
    for (const file of entries) file.setAttribute('aria-pressed', String(file.dataset.changeId === id && groupOf(file) === group));
    if (!force && requestedFile?.id === id && requestedFile.group === group) return;
    const requestId = ++nextDiffRequestId;
    requestedFile = { id, group, requestId };
    openFileDiff.disabled = busy;
    document.getElementById('worktree-diff-path').textContent = entry.dataset.changeLabel;
    document.getElementById('worktree-diff-group').textContent = groupNames[group];
    diffEditor?.clear();
    diff.hidden = true;
    diffNote.hidden = true;
    diffProgress.hidden = false;
    vscode.postMessage({ type: 'worktreeAction', action: 'fileDiff', id, group, requestId, revision: page.dataset.revision });
  }

  function restoreFile() {
    const visible = entries.filter(entry => entry.closest('[data-change-layout]').dataset.changeLayout === layout);
    const file = visible.find(entry => entry.dataset.changePath === selected?.path && groupOf(entry) === selected?.group)
      || visible.find(entry => entry.dataset.changePath === selected?.path);
    if (file) selectFile(file);
    else if (openFileDiff) openFileDiff.disabled = true;
  }

  function moveChanges(element) {
    if (busy || element.closest('[data-index-blocked]')?.dataset.indexBlocked === 'true') return;
    const group = groupOf(element);
    if (!group) return;
    const directory = element.matches('summary') ? element.parentElement : undefined;
    const selectedEntries = directory ? [...directory.querySelectorAll('[data-change-id]')] : [element];
    const files = [...new Set(selectedEntries.filter(file => file.dataset.indexEligible === 'true').map(file => file.dataset.changeId))];
    if (!files.length) return;
    request(group === 'staged' ? 'unstageFiles' : 'stageFiles', { group, files });
  }

  async function showFileDiff(reply) {
    const request = requestedFile;
    try {
      if (typeof reply.before !== 'string' || typeof reply.after !== 'string') {
        diffNote.textContent = reply.note || 'No diff is available.';
        diffNote.hidden = false;
        return;
      }
      diffBundle ??= new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = document.querySelector('meta[name="dext-worktree-diff"]').content;
        script.nonce = document.querySelector('meta[name="dext-script-nonce"]').content;
        script.onload = resolve;
        script.onerror = () => {
          diffBundle = undefined;
          script.remove();
          reject(new Error('Unable to load the diff editor.'));
        };
        document.head.append(script);
      });
      await diffBundle;
      if (request !== requestedFile) return;
      diff.hidden = false;
      const workerUri = document.querySelector('meta[name="dext-editor-worker"]').content;
      diffEditor ??= window.dextCreateWorktreeDiff(diff, workerUri);
      diffEditor.show(selected.path, reply.before, reply.after);
    } catch (error) {
      if (request !== requestedFile) return;
      diff.hidden = true;
      diffNote.textContent = error instanceof Error ? error.message : 'Unable to load the diff editor.';
      diffNote.hidden = false;
    } finally {
      if (request === requestedFile) diffProgress.hidden = true;
    }
  }

  window.addEventListener('pagehide', () => diffEditor?.dispose(), { once: true });

  if (message && draft && page.dataset.committed !== 'true') message.value = draft.message;
  const collapsed = new Set(draft?.closed);
  for (const directory of directories) directory.open = !collapsed.has(directory.dataset.changeDirectory);
  if (target && !target.disabled && draft?.target !== undefined && !['preview', 'compare'].includes(state.focus?.action)
    && target.value !== draft.target && [...target.options].some(option => option.value === draft.target)) {
    target.value = draft.target;
    invalidateTarget();
  }
  showLayout();
  showView(page.dataset.view);
  if (openFileDiff) openFileDiff.disabled = !requestedFile;
  updateCommit();
  restoreFocus(state.focus);
  saveDraft();

  target?.addEventListener('change', () => {
    invalidateTarget();
    error.hidden = true;
    saveDraft();
  });
  message?.addEventListener('input', () => {
    updateCommit();
    saveDraft();
  });

  page.addEventListener('click', event => {
    for (const menu of page.querySelectorAll('.worktree-row-actions[open]')) {
      if (!menu.contains(event.target)) menu.open = false;
    }
    if (busy) return;
    const tab = event.target.closest('[role="tab"]');
    if (tab) {
      saveDraft();
      showView(tab.dataset.view);
      return;
    }
    const layoutControl = event.target.closest('[data-layout-mode]');
    if (layoutControl) {
      layout = layoutControl.dataset.layoutMode;
      showLayout();
      saveDraft();
      return;
    }
    const file = event.target.closest('[data-change-id]');
    if (file) {
      selectFile(file);
      saveDraft();
      return;
    }
    const arrow = event.target.closest('[data-index-action]');
    if (arrow && !arrow.disabled) {
      request(arrow.dataset.indexAction, { group: groupOf(arrow) });
      return;
    }
    const button = event.target.closest('button[data-worktree-action]');
    if (!button || button.disabled) return;
    const action = button.dataset.worktreeAction;
    const focus = { action, id: button.dataset.worktreeId, sessionId: button.dataset.sessionId };
    const opensFile = action === 'openFileDiff';
    request(action, {
      id: opensFile ? requestedFile?.id : focus.id,
      sessionId: action === 'resolve' ? document.getElementById('worktree-repair-session').value || undefined : focus.sessionId,
      ...(['compare', 'preview', 'merge', 'mergeDiff', 'targetChanges', 'repair', 'resolve'].includes(action) ? { target: target.value } : {}),
      ...(action === 'continue' ? { files: [...page.querySelectorAll('[data-resolution-path]:checked')].map(file => file.dataset.resolutionPath) } : {}),
      ...(action === 'commit' ? { message: message.value } : {}),
      ...(opensFile ? { group: requestedFile?.group } : {})
    }, action === 'review' && event.detail > 0 ? undefined : focus);
  });

  const changeEntry = '[data-change-id], [data-change-directory] > summary';
  page.addEventListener('dblclick', event => {
    const entry = event.target.closest(changeEntry);
    if (entry) moveChanges(entry);
  });
  page.addEventListener('keydown', event => {
    const entry = event.target.closest(changeEntry);
    if (entry && event.key === 'Enter' && event.shiftKey) {
      event.preventDefault();
      moveChanges(entry);
      return;
    }
    if (event.key === 'Escape') {
      const menu = event.target.closest('.worktree-row-actions[open]');
      if (menu) {
        menu.open = false;
        menu.querySelector('summary').focus();
      }
    }
    const index = tabs.indexOf(event.target);
    if (index === -1 || busy) return;
    const next = { ArrowLeft: (index - 1 + tabs.length) % tabs.length, ArrowRight: (index + 1) % tabs.length, Home: 0, End: tabs.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    saveDraft();
    showView(tabs[next].dataset.view);
    tabs[next].focus();
  });

  window.addEventListener('message', event => {
    const reply = event.data;
    if (reply?.revision !== page.dataset.revision) return;
    if (reply.type === 'worktreeFileDiff' && requestedFile && requestedFile.requestId === reply.requestId) {
      void showFileDiff(reply);
    }
    if (reply.type === 'worktreeError') {
      error.textContent = reply.message;
      error.hidden = false;
    }
    if (reply.type === 'worktreeError' || reply.type === 'worktreeActionComplete') {
      setBusy();
      restoreFocus(vscode.getState()?.focus);
      saveDraft();
    }
  });
})();`;
