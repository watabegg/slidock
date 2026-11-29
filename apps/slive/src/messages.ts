import type { LeaveState, NoteState, SlideshowState, UiError, UiErrorCode } from './contract';

/** 操作・描画の失敗を警告帯に出す文言。生のエラー文字列は使わない。 */
const alertMessages: Record<UiErrorCode, string> = {
  forbidden: 'この操作はできません',
  invalid_request: '操作できませんでした。もう一度お試しください',
  busy: 'ほかの操作を処理中です。少し待ってからお試しください',
  unavailable: '操作できませんでした。もう一度お試しください',
  note_missing: 'このページにノートはありません',
  note_read_failed: 'ノートを読み込めませんでした',
  note_invalid: 'ノートを保存できませんでした',
  note_save_failed: 'ノートを保存できませんでした',
  note_conflict: 'ノートを保存できませんでした',
  note_metadata_failed: 'ノートは保存しましたが、記録の更新に失敗しました',
  deck_load_failed: 'スライドを表示できませんでした',
  deck_timeout: 'スライドの表示が時間内に終わりませんでした',
  display_failed: 'スライドショーの表示を変更できませんでした',
  window_failed: 'ウィンドウを操作できませんでした',
};

export function alertMessage(error: UiError): string {
  return alertMessages[error.code] ?? alertMessages.unavailable;
}

export const switchMessages = {
  pending: (title: string) => `「${title}」を読み込み中`,
  failed: (title: string) => `「${title}」を開けませんでした`,
  kept: 'この画面とスライドショーは前の資料のままです。',
  retry: '再試行',
};

export const forwardMessages = {
  label: '操作を反映',
  stop: 'スライドショーへの操作の反映を止める',
  start: 'スライドの操作をスライドショーに反映',
  unsupported: 'この資料では使えません',
};

export const frameMessages = {
  presenter: 'スライドを表示できませんでした',
  audience: 'スライドショーを表示できませんでした',
};

export const resyncMessages = {
  failed: 'スライドショーを合わせられませんでした',
  overflow: '操作履歴が上限に達しました',
  unsupported: 'この資料は再同期に対応していません',
};

export const noteMessages = {
  unavailable: 'この資料ではノートを使えません',
  none: 'このページにノートはありません',
  loadError: 'ノートを読み込めませんでした',
  sourceChanged: '資料が更新されました。ノートを確認してください',
  saving: '保存中',
  saveTitle: (mode: 'markdown' | 'sidecar') =>
    mode === 'sidecar' ? 'ノートをこの端末に保存（公開されません）' : 'ノートを資料ファイルに保存',
};

/** 入力欄の上に出す保存失敗の文言。 */
export function noteErrorMessage(note: NoteState): string {
  const kept = '編集内容はこの画面に残っています。';
  if (note.kind === 'conflict' || note.error?.code === 'note_conflict')
    return `別の場所で更新されたため保存できませんでした。${kept}`;
  if (note.error?.code === 'note_invalid') return `ノートに「<!--」と「-->」は使えません。${kept}`;
  if (note.error?.code === 'note_metadata_failed')
    return 'ノートは保存しましたが、記録の更新に失敗しました。もう一度保存してください。';
  return `保存できませんでした。${kept}`;
}

export function draftMessage(drafts: { page: number; status: string }[]): {
  text: string;
  button: string;
} {
  const failed = drafts.find(
    (draft) => draft.status === 'save-error' || draft.status === 'conflict',
  );
  if (failed) return { text: `${failed.page}ページのノートを保存できませんでした`, button: '保存' };
  if (drafts.length === 1)
    return { text: `${drafts[0]!.page}ページのノートが未保存`, button: '保存' };
  return { text: `${drafts.length}件のノートが未保存`, button: 'すべて保存' };
}

/** 保存せずに進めるのは一覧に戻るときと終了するときだけ（skip がない契機はボタンを出さない）。 */
const leaveTexts: Record<string, { body: string; confirm: string; skip: string | null }> = {
  library: {
    body: '保存してから一覧に戻ります。',
    confirm: '保存して戻る',
    skip: '保存せずに戻る',
  },
  'switch-deck': {
    body: '保存してから資料を切り替えます。',
    confirm: '保存して切り替える',
    skip: null,
  },
  connect: {
    body: '保存してから接続先を変更します。',
    confirm: '保存して変更',
    skip: null,
  },
  close: { body: '保存してから終了します。', confirm: '保存して終了', skip: '保存せずに終了' },
};

export function leaveMessages(leave: LeaveState): {
  title: string;
  body: string;
  confirm: string;
  skip: string | null;
  error: string;
} {
  const texts = leaveTexts[leave.intent] ?? leaveTexts.library!;
  return {
    title:
      leave.pages.length === 1
        ? `${leave.pages[0]}ページのノートが未保存です`
        : `${leave.pages.length}件のノートが未保存です`,
    body: texts.body + (leave.slideshowContinues ? 'スライドショーはそのまま続きます。' : ''),
    confirm: texts.confirm,
    skip: texts.skip,
    error:
      leave.failedPage === null ? '' : `${leave.failedPage}ページのノートを保存できませんでした`,
  };
}

/** 表示先の名前。実測できなければ null。 */
export function displayLabel(name: string | null, index: number | null): string | null {
  if (name) return name;
  return index === null ? null : `画面 ${index + 1}`;
}

/** name は幅が足りなければ省略する部分（表示先名など）、suffix は常に見せる部分。 */
export type ChipText = { name: string; suffix: string; state: string; aria: string };

/** チップの状態文言（「スライドショー 」の語を除いた部分）。 */
export function slideshowChipText(
  slideshow: SlideshowState,
  blackout: boolean,
  pageText: string | null,
): ChipText {
  const actual = slideshow.actual;
  let name: string;
  let suffix = '';
  switch (slideshow.phase) {
    case 'hidden':
      name = '非表示';
      break;
    case 'checking':
      name = '確認中';
      break;
    case 'confirmed': {
      name = displayLabel(actual.displayName, actual.displayIndex) ?? '表示中';
      if (actual.fullscreen === false) suffix += '・ウィンドウ表示';
      break;
    }
    case 'unconfirmed':
      name = '表示先未確認';
      break;
  }
  if (blackout && slideshow.phase !== 'hidden') suffix += '・暗転中';
  if (pageText && slideshow.phase !== 'hidden') suffix += `・${pageText}`;
  const state = name + suffix;
  return { name, suffix, state, aria: `スライドショー: ${state}` };
}

export function requestText(slideshow: SlideshowState): string {
  const request = slideshow.request;
  if (!request) return '';
  const target = displayLabel(request.displayName, request.displayIndex) ?? '既定のディスプレイ';
  return `${target}・${request.fullscreen ? '全画面' : 'ウィンドウ表示'}`;
}

export function actualText(slideshow: SlideshowState): string {
  const actual = slideshow.actual;
  const target = displayLabel(actual.displayName, actual.displayIndex) ?? '';
  const mode = actual.fullscreen === null ? '' : actual.fullscreen ? '全画面' : 'ウィンドウ表示';
  return [target, mode].filter(Boolean).join('・');
}

export const slideshowMessages = {
  start: 'スライドショーを開始',
  apply: '適用',
  end: 'スライドショーを終了',
  swap: '発表者画面と入れ替える',
  checking: '確認中',
  unknown: '確認できません',
  noteBefore: 'OS の制限で、指定したディスプレイに表示できたか確認できません。',
  noteVisible: 'スライドショーは表示されています。',
  noteAfter: '表示先を直接確認してください。',
  singleDisplay: '外部ディスプレイは接続されていません',
  showFailed: 'スライドショーを表示できませんでした',
  endFailed: 'スライドショーを終了できませんでした',
  busy: 'ほかの操作を処理中です。少し待ってからお試しください',
};

export function slideshowErrorText(slideshow: SlideshowState): string {
  const error = slideshow.error;
  if (!error) return '';
  if (error.code === 'busy') return slideshowMessages.busy;
  if (error.code === 'display_failed') {
    if (slideshow.failedOperation === 'end') return slideshowMessages.endFailed;
    if (slideshow.phase === 'hidden') return slideshowMessages.showFailed;
  }
  return alertMessage(error);
}

export const libraryMessages = {
  loading: '資料を読み込み中',
  error: '資料の情報を取得できませんでした',
  empty: '一致する資料がありません',
  pages: (pages: number) => `${pages}ページ`,
};
