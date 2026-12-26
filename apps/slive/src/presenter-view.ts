import type { NoteState, PresenterViewModel } from './contract';
import { installIcons, setIcon } from './icons';
import {
  actualText,
  alertMessage,
  displayLabel,
  draftMessage,
  forwardMessages,
  frameMessages,
  leaveMessages,
  noteErrorMessage,
  noteMessages,
  requestText,
  resyncMessages,
  slideshowChipText,
  slideshowErrorText,
  slideshowMessages,
  switchMessages,
} from './messages';

const byId = <T extends HTMLElement = HTMLElement>(id: string): T =>
  document.getElementById(id) as T;
const action = <T extends HTMLElement = HTMLButtonElement>(name: string): T =>
  document.querySelector(`[data-action="${name}"]`) as T;

const editingKinds: NoteState['kind'][] = ['editing', 'saving', 'save-error', 'conflict'];

let previousNote: { key: string; kind: NoteState['kind'] } | null = null;
let displaysSignature = '';
let leaveReturnFocus: HTMLElement | null = null;
let lastStageWidth: number | null = null;
let layoutStage: () => void = () => {};

function setText(element: HTMLElement, text: string): void {
  if (element.textContent !== text) element.textContent = text;
}
function setAttr(element: Element, name: string, value: string): void {
  if (element.getAttribute(name) !== value) element.setAttribute(name, value);
}
function setHidden(element: HTMLElement, hidden: boolean): void {
  if (element.hidden !== hidden) element.hidden = hidden;
}
function setDisabled(element: HTMLButtonElement | HTMLTextAreaElement, disabled: boolean): void {
  if (element.disabled !== disabled) element.disabled = disabled;
}
function setLabel(element: HTMLElement, label: string, title = label): void {
  setAttr(element, 'aria-label', label);
  setAttr(element, 'title', title);
}

/* ---------- Display-only interactions ---------- */

function closePopover(returnFocus: boolean): void {
  const popover = byId('slideshow-popover');
  if (popover.hidden) return;
  popover.hidden = true;
  const chip = byId('slideshow-chip');
  chip.setAttribute('aria-expanded', 'false');
  if (returnFocus) chip.focus();
}

/** Keeps the open popover above the notes: its bottom stays within the slide frame (presenter)
 * or the window (library); the rest scrolls inside it. */
function fitPopover(): void {
  const popover = byId('slideshow-popover');
  if (popover.hidden) return;
  const library = document.body.classList.contains('library-open');
  const limit = library ? window.innerHeight - 8 : byId('viewer').getBoundingClientRect().bottom;
  const top = popover.getBoundingClientRect().top;
  popover.style.maxHeight = `${Math.max(120, Math.floor(limit - top))}px`;
}

function mountPopover(): void {
  const chip = byId<HTMLButtonElement>('slideshow-chip');
  const popover = byId('slideshow-popover');
  const open = (): void => {
    popover.hidden = false;
    chip.setAttribute('aria-expanded', 'true');
    fitPopover();
    popover.querySelector<HTMLElement>('select,button:not(:disabled),input')?.focus();
  };
  window.addEventListener('resize', fitPopover);
  chip.addEventListener('click', () => (popover.hidden ? open() : closePopover(true)));
  popover.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    closePopover(true);
  });
  chip.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !popover.hidden) {
      event.preventDefault();
      closePopover(true);
    }
  });
  document.addEventListener(
    'pointerdown',
    (event) => {
      const target = event.target as Node;
      if (popover.hidden || popover.contains(target) || chip.contains(target)) return;
      closePopover(false);
      // Back to the chip unless the click itself moved focus somewhere (a button, the notes…).
      setTimeout(() => {
        const active = document.activeElement;
        if (!active || active === document.body) chip.focus({ preventScroll: true });
      });
    },
    true,
  );
  popover.addEventListener('focusout', (event) => {
    const next = event.relatedTarget as Node | null;
    if (next && !popover.contains(next) && next !== chip) closePopover(false);
  });
}

function mountSplitter(): void {
  const column = document.querySelector<HTMLElement>('.stage-column')!;
  const viewer = byId('viewer');
  const splitter = byId('stage-splitter');
  const minNotes = 96;
  const minWidth = 160;
  const bounds = (): { max: number; min: number } => {
    const width = column.clientWidth;
    const height = column.clientHeight - splitter.offsetHeight - minNotes;
    const max = Math.max(0, Math.min(width, (height * 16) / 9));
    return { max, min: Math.min(minWidth, max) };
  };
  const apply = (width: number | null): void => {
    const { max, min } = bounds();
    const value = Math.round(Math.min(max, Math.max(min, width ?? max)));
    viewer.style.setProperty('--stage-width', `${value}px`);
    splitter.setAttribute('aria-valuemin', String(Math.round((min / Math.max(max, 1)) * 100)));
    splitter.setAttribute('aria-valuemax', '100');
    splitter.setAttribute('aria-valuenow', String(Math.round((value / Math.max(max, 1)) * 100)));
    splitter.setAttribute('aria-valuetext', `スライドの幅 ${value}px`);
  };
  layoutStage = () => {
    apply(lastStageWidth);
    fitPopover();
  };
  new ResizeObserver(layoutStage).observe(column);
  layoutStage();

  let start: { y: number; width: number } | null = null;
  splitter.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    splitter.setPointerCapture(event.pointerId);
    splitter.dataset.dragging = 'true';
    start = { y: event.clientY, width: viewer.getBoundingClientRect().width };
  });
  splitter.addEventListener('pointermove', (event) => {
    if (!start) return;
    lastStageWidth = start.width + ((event.clientY - start.y) * 16) / 9;
    apply(lastStageWidth);
  });
  const stop = (event: PointerEvent): void => {
    if (!start) return;
    start = null;
    delete splitter.dataset.dragging;
    if (splitter.hasPointerCapture(event.pointerId))
      splitter.releasePointerCapture(event.pointerId);
  };
  splitter.addEventListener('pointerup', stop);
  splitter.addEventListener('pointercancel', stop);
  splitter.addEventListener('keydown', (event) => {
    const { max, min } = bounds();
    const current = viewer.getBoundingClientRect().width;
    const step = event.shiftKey || event.key.startsWith('Page') ? 96 : 24;
    const next =
      event.key === 'ArrowUp' || event.key === 'PageUp'
        ? current - step
        : event.key === 'ArrowDown' || event.key === 'PageDown'
          ? current + step
          : event.key === 'Home'
            ? min
            : event.key === 'End'
              ? max
              : null;
    if (next === null) return;
    event.preventDefault();
    event.stopPropagation();
    lastStageWidth = next >= max ? null : next;
    apply(next);
  });
}

function mountNoteSize(): void {
  const size = byId<HTMLInputElement>('note-size');
  const panel = byId('notes-panel');
  const update = (): void => panel.style.setProperty('--note-size', `${size.value}px`);
  size.addEventListener('input', update);
  update();
}

function mountLeaveDialog(): void {
  const dialog = byId<HTMLDialogElement>('leave-dialog');
  // Esc behaves like the cancel button; the logic lane handles the delegated click.
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    byId<HTMLButtonElement>('leave-cancel').click();
  });
}

let mounted = false;
/** Registers display-only interactions. Call once, in the presenter window only. */
export function mountPresenterView(): void {
  if (mounted) return;
  mounted = true;
  installIcons();
  renderScreen('library');
  mountPopover();
  mountSplitter();
  mountNoteSize();
  mountLeaveDialog();
}

/* ---------- Rendering ---------- */

function renderWindow(vm: PresenterViewModel): void {
  const root = document.documentElement;
  setAttr(root, 'data-os', vm.window.platform);
  setAttr(root, 'data-maximized', String(vm.window.maximized));
  setAttr(root, 'data-fullscreen', String(vm.window.fullscreen));
  setAttr(root, 'data-edge-resize', String(vm.window.edgeResize));
  const maximize = byId<HTMLButtonElement>('window-maximize');
  const restore = vm.window.maximized;
  setLabel(maximize, restore ? '元に戻す' : '最大化');
  setIcon(maximize, restore ? 'window-restore' : 'window-maximize');
}

function renderScreen(screen: PresenterViewModel['screen']): void {
  const library = screen === 'library';
  if (document.body.classList.contains('library-open') !== library) closePopover(false);
  document.body.classList.toggle('library-open', library);
  setHidden(byId('library'), !library);
  // The presentation stays rendered behind the library (see style.css), so keep it out of focus order.
  byId('presentation').inert = library;
  byId('controls').inert = library;
}

function renderTitle(vm: PresenterViewModel): void {
  setText(byId('deck-title'), vm.deck?.title ?? '');
  const pending = byId('switch-pending');
  if (vm.switching.kind === 'pending') {
    setText(byId('switch-pending-text'), switchMessages.pending(vm.switching.targetTitle));
    setHidden(pending, false);
  } else {
    setHidden(pending, true);
  }
}

function renderSlideshow(vm: PresenterViewModel): void {
  const { slideshow } = vm;
  const library = vm.screen === 'library';
  const chip = byId<HTMLButtonElement>('slideshow-chip');
  const pageText = library && vm.deck ? `${vm.page} / ${vm.pages}` : null;
  const text = slideshowChipText(slideshow, vm.blackout, pageText);
  setAttr(chip, 'data-phase', slideshow.phase);
  setAttr(chip, 'data-blackout', String(vm.blackout && slideshow.phase !== 'hidden'));
  setLabel(chip, text.aria);
  setText(byId('slideshow-chip-name'), text.name);
  setText(byId('slideshow-chip-suffix'), text.suffix);
  const indicator = chip.querySelector<HTMLElement>('.chip-indicator')!;
  if (slideshow.phase === 'unconfirmed' && !vm.blackout) setIcon(indicator, 'warn');
  else if (indicator.hasAttribute('data-icon-current')) {
    indicator.removeAttribute('data-icon-current');
    indicator.replaceChildren();
  }
  // In the library the chip appears only while the slideshow is shown.
  const control = document.querySelector<HTMLElement>('.slideshow-control')!;
  const hideControl = library && slideshow.phase === 'hidden';
  setHidden(control, hideControl);
  if (hideControl) closePopover(false);

  // Display choices: keep the user's selection when the list changes.
  const select = byId<HTMLSelectElement>('displays');
  const signature = JSON.stringify(vm.displays.map((d) => [d.index, d.name, d.width, d.height]));
  if (signature !== displaysSignature) {
    const previous = displaysSignature ? select.value : '';
    displaysSignature = signature;
    select.replaceChildren(
      ...vm.displays.map((display) =>
        Object.assign(document.createElement('option'), {
          value: String(display.index),
          textContent: `${displayLabel(display.name, display.index)} (${display.width}×${display.height})`,
        }),
      ),
    );
    const preferred =
      previous ||
      (slideshow.request?.displayIndex == null ? '' : String(slideshow.request.displayIndex));
    if (preferred && vm.displays.some((display) => String(display.index) === preferred))
      select.value = preferred;
  }

  const hidden = slideshow.phase === 'hidden';
  const busy = slideshow.busy !== null;
  const apply = byId<HTMLButtonElement>('apply-display');
  setText(apply, hidden ? slideshowMessages.start : slideshowMessages.apply);
  apply.classList.toggle('primary', hidden);
  setDisabled(apply, busy || !vm.can.startSlideshow);
  setDisabled(byId<HTMLButtonElement>('swap'), busy || !vm.can.swapSlideshow);
  setHidden(byId('slideshow-end-row'), hidden);
  setDisabled(byId<HTMLButtonElement>('slideshow-end'), !vm.can.endSlideshow);

  const actual = byId('slideshow-actual');
  const rows: [string, string, string, 'ok' | 'warn' | 'spin' | ''][] = [];
  if (slideshow.phase === 'checking')
    rows.push(
      ['指定', requestText(slideshow), '', ''],
      ['実際', slideshowMessages.checking, 'pending', 'spin'],
    );
  else if (slideshow.phase === 'confirmed') rows.push(['表示先', actualText(slideshow), '', 'ok']);
  else if (slideshow.phase === 'unconfirmed')
    rows.push(
      ['指定', requestText(slideshow), '', ''],
      ['実際', slideshowMessages.unknown, 'warn', 'warn'],
    );
  const rowsSignature = JSON.stringify(rows);
  if (actual.dataset.rows !== rowsSignature) {
    actual.dataset.rows = rowsSignature;
    actual.replaceChildren(
      ...rows.flatMap(([term, value, tone, mark]) => {
        const dt = document.createElement('dt');
        dt.textContent = term;
        const dd = document.createElement('dd');
        dd.textContent = value;
        if (tone) dd.className = tone;
        const status = document.createElement('span');
        status.className = `mark ${mark === 'spin' ? '' : mark}`.trim();
        if (mark === 'spin') {
          const spinner = document.createElement('span');
          spinner.className = 'spinner';
          status.append(spinner);
        } else if (mark) setIcon(status, mark === 'ok' ? 'check' : 'warn');
        return [dt, dd, status];
      }),
    );
  }
  setHidden(actual, rows.length === 0);

  const note = byId('slideshow-note');
  if (slideshow.phase === 'unconfirmed') {
    setText(
      note,
      slideshowMessages.noteBefore +
        (slideshow.actual.visible === true ? slideshowMessages.noteVisible : '') +
        slideshowMessages.noteAfter,
    );
    setHidden(note, false);
  } else setHidden(note, true);

  const status = byId('display-status');
  const error = slideshowErrorText(slideshow);
  status.classList.toggle('error', !!error);
  setText(
    status,
    error || (vm.displays.length === 1 && hidden ? slideshowMessages.singleDisplay : ''),
  );
}

function renderAlert(vm: PresenterViewModel): void {
  const strip = byId('app-alert');
  const message = byId('status');
  const detail = byId('app-alert-detail');
  const retry = byId<HTMLButtonElement>('switch-retry');
  if (vm.switching.kind === 'failed') {
    setText(message, switchMessages.failed(vm.switching.targetTitle));
    setText(detail, vm.deck ? switchMessages.kept : '');
    setAttr(message, 'data-error-code', vm.switching.error.code);
    setHidden(retry, false);
    setHidden(strip, false);
  } else if (vm.alert) {
    setText(message, alertMessage(vm.alert));
    setText(detail, '');
    setAttr(message, 'data-error-code', vm.alert.code);
    setHidden(retry, true);
    setHidden(strip, false);
  } else {
    setText(message, '');
    setText(detail, '');
    message.removeAttribute('data-error-code');
    setHidden(strip, true);
  }
}

function renderFrameAlerts(vm: PresenterViewModel): void {
  for (const role of ['presenter', 'audience'] as const) {
    const row = byId(`frame-alert-${role}`);
    setText(row.querySelector('p')!, frameMessages[role]);
    setHidden(row, vm.frame[role] !== 'failed');
  }
}

function renderResyncAlert(vm: PresenterViewModel): void {
  const row = byId('resync-alert');
  const { state } = vm.resync;
  const shown = state === 'failed' || state === 'overflow' || state === 'unsupported';
  setText(byId('resync-alert-text'), shown ? resyncMessages[state] : '');
  setAttr(row, 'data-tone', state === 'unsupported' ? 'notice' : 'error');
  setHidden(byId('resync-retry'), state !== 'failed');
  setHidden(byId('resync-reopen'), state !== 'overflow');
  setHidden(row, !shown);
}

function renderStage(vm: PresenterViewModel): void {
  setAttr(byId('viewer'), 'data-blackout', String(vm.blackout));
  setHidden(byId('blackout-badge'), !vm.blackout);
  const blackout = action('toggleBlackout');
  setAttr(blackout, 'aria-pressed', String(vm.blackout));
  setAttr(blackout, 'title', vm.blackout ? '暗転を解除（B）' : 'スライドショーを暗転（B）');
  setText(byId('blackout-label'), vm.blackout ? '暗転中' : '暗転');
  setDisabled(blackout, !vm.can.blackout);
  const forward = byId<HTMLButtonElement>('forward-toggle');
  const { on, supported } = vm.forwarding;
  setAttr(forward, 'aria-pressed', String(supported && on));
  setAttr(
    forward,
    'title',
    !supported ? forwardMessages.unsupported : on ? forwardMessages.stop : forwardMessages.start,
  );
  setDisabled(forward, !vm.can.forwarding || vm.frame.presenter !== 'ok');
  setDisabled(action('previous'), !vm.can.previous);
  setDisabled(action('next'), !vm.can.next);
}

function renderRail(vm: PresenterViewModel): void {
  const heading = byId('next-heading');
  const count = byId('next-count');
  const container = byId('preview-container');
  const message = byId('next-message');
  const { next } = vm;
  if (next.kind === 'end') {
    setText(heading, '次のページ');
    setText(count, '');
    setAttr(container, 'data-state', 'end');
    setText(message, '最後のページです');
    setHidden(message, false);
  } else {
    setText(heading, next.kind === 'click' ? '次のクリック' : '次のページ');
    setText(
      count,
      next.kind === 'click'
        ? `${next.clickIndex} / ${next.clickTotal}`
        : `${next.page} / ${vm.pages}`,
    );
    setAttr(container, 'data-state', next.status);
    setText(message, next.status === 'failed' ? 'プレビューを表示できません' : '');
    setHidden(message, next.status !== 'failed');
  }

  const page = byId('page');
  const pageText = `${vm.page} / ${vm.pages}`;
  if (page.textContent !== pageText) {
    const total = document.createElement('small');
    total.textContent = ` / ${vm.pages}`;
    page.replaceChildren(String(vm.page), total);
  }

  const progress = byId('click-progress');
  const progressKey = `${vm.clickIndex}/${vm.clickTotal}`;
  if (progress.dataset.key !== progressKey) {
    progress.dataset.key = progressKey;
    if (vm.clickTotal > 0) {
      const label = document.createElement('span');
      label.textContent = 'クリック';
      const dots =
        vm.clickTotal <= 10
          ? Array.from({ length: vm.clickTotal }, (_, index) => {
              const dot = document.createElement('i');
              if (index < vm.clickIndex) dot.className = 'on';
              return dot;
            })
          : [];
      const value = document.createElement('span');
      value.textContent = `${vm.clickIndex} / ${vm.clickTotal}`;
      progress.replaceChildren(label, ...dots, value);
    } else progress.replaceChildren();
  }
  setHidden(progress, vm.clickTotal <= 0);

  const timer = action('toggleTimer');
  setIcon(timer, vm.timerRunning ? 'pause' : 'play');
  setLabel(timer, vm.timerRunning ? 'タイマーを一時停止' : 'タイマーを開始');
  setDisabled(timer, !vm.can.timer);
  setDisabled(action('resetTimer'), !vm.can.timer);
}

function renderNotes(vm: PresenterViewModel): void {
  const { note } = vm;
  const panel = byId('notes-panel');
  const read = byId('notes-read');
  const textarea = byId<HTMLTextAreaElement>('notes');
  const foot = byId('notes-foot');
  const edit = byId<HTMLButtonElement>('note-edit');
  const message = byId('note-message');
  const retry = byId<HTMLButtonElement>('note-retry');
  const save = byId<HTMLButtonElement>('save');
  const editing = editingKinds.includes(note.kind);

  setAttr(panel, 'data-kind', note.kind);
  setHidden(byId('note-badge'), !note.dirty);
  setHidden(edit, note.kind !== 'read');
  setDisabled(edit, !vm.can.editNote);

  // Reading view.
  setHidden(read, editing || note.kind === 'load-error');
  const readKey = `${note.kind}\u0000${note.text}`;
  if (read.dataset.key !== readKey) {
    read.dataset.key = readKey;
    read.classList.toggle('empty', note.kind === 'none' || note.kind === 'unavailable');
    if (note.kind === 'read')
      read.replaceChildren(
        ...note.text
          .split(/\n+/)
          .filter((line) => line.trim())
          .map((line) => Object.assign(document.createElement('p'), { textContent: line })),
      );
    else if (note.kind === 'none') read.textContent = noteMessages.none;
    else if (note.kind === 'unavailable') read.textContent = noteMessages.unavailable;
    else read.replaceChildren();
  }

  // Editing view. Only write the value for a new page or when editing starts.
  const key = `${note.deckId}\u0000${note.page}`;
  const startedEditing =
    note.kind === 'editing' && (!previousNote || !editingKinds.includes(previousNote.kind));
  const pageChanged = !previousNote || previousNote.key !== key;
  if (pageChanged || startedEditing) {
    if (textarea.value !== note.text) textarea.value = note.text;
  }
  const wasEditing = !!previousNote && editingKinds.includes(previousNote.kind);
  setHidden(textarea, !editing);
  setHidden(foot, !editing);
  textarea.readOnly = note.kind === 'saving';
  if (editing && !wasEditing) textarea.focus();
  if (!editing && wasEditing && document.activeElement === document.body && note.kind === 'read')
    edit.focus();
  previousNote = { key, kind: note.kind };

  setDisabled(save, note.kind === 'saving' || !note.dirty);
  setAttr(save, 'title', noteMessages.saveTitle(vm.notesMode));
  setText(
    byId('note-status'),
    note.kind === 'saving'
      ? noteMessages.saving
      : note.kind === 'read' && note.sourceChanged
        ? noteMessages.sourceChanged
        : '',
  );

  if (note.kind === 'load-error') {
    setText(byId('note-message-text'), noteMessages.loadError);
    setHidden(retry, false);
    setHidden(message, false);
  } else if (note.kind === 'save-error' || note.kind === 'conflict') {
    setText(byId('note-message-text'), noteErrorMessage(note));
    setHidden(retry, true);
    setHidden(message, false);
  } else setHidden(message, true);
}

function renderDrafts(vm: PresenterViewModel): void {
  const notice = byId('draft-notice');
  if (!vm.drafts.length) {
    setHidden(notice, true);
    return;
  }
  const text = draftMessage(vm.drafts);
  setText(byId('draft-notice-text'), text.text);
  const button = byId<HTMLButtonElement>('draft-save');
  setText(button, text.button);
  setDisabled(
    button,
    vm.drafts.some((draft) => draft.status === 'saving'),
  );
  setHidden(notice, false);
}

function renderLeave(vm: PresenterViewModel): void {
  const dialog = byId<HTMLDialogElement>('leave-dialog');
  const leave = vm.leave;
  if (!leave) {
    if (dialog.open) {
      dialog.close();
      if (leaveReturnFocus?.isConnected) leaveReturnFocus.focus();
      leaveReturnFocus = null;
    }
    return;
  }
  const texts = leaveMessages(leave);
  setText(byId('leave-title'), texts.title);
  setText(byId('leave-body'), texts.body);
  const error = byId('leave-error');
  setText(error, texts.error);
  setHidden(error, !texts.error);
  const confirm = byId<HTMLButtonElement>('leave-confirm');
  setText(confirm, texts.confirm);
  setDisabled(confirm, leave.saving);
  setAttr(dialog, 'aria-busy', String(leave.saving));
  const skip = byId<HTMLButtonElement>('leave-skip');
  setText(skip, texts.skip ?? '');
  setHidden(skip, leave.failedPage === null || texts.skip === null);
  setDisabled(skip, leave.saving);
  if (!dialog.open) {
    leaveReturnFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialog.showModal();
    byId<HTMLButtonElement>('leave-cancel').focus();
  }
}

/** Reflects the view model into the DOM. Idempotent; never invokes the host. */
export function renderPresenter(vm: PresenterViewModel): void {
  renderWindow(vm);
  renderScreen(vm.screen);
  renderTitle(vm);
  renderSlideshow(vm);
  renderAlert(vm);
  renderFrameAlerts(vm);
  renderResyncAlert(vm);
  renderStage(vm);
  renderRail(vm);
  renderNotes(vm);
  renderDrafts(vm);
  renderLeave(vm);
  if (vm.screen === 'presenter') layoutStage();
}

/** Updates the elapsed time and wall clock. Called every 200 ms. */
export function renderTime(elapsedText: string, clockText: string): void {
  setText(byId('timer'), elapsedText);
  setText(byId('wall-clock'), clockText);
}
