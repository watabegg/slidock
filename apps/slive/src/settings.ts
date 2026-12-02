import type { ResyncState } from './contract';

export async function mountAppearance(): Promise<{ apply: (theme: NativeTheme) => void }> {
  const systemTheme = matchMedia('(prefers-color-scheme: dark)');
  let theme: NativeTheme = 'light';
  let changed = false;
  const apply = (value: NativeTheme): void => {
    theme = value;
    document.documentElement.dataset.theme =
      value === 'system' ? (systemTheme.matches ? 'dark' : 'light') : value;
    for (const button of document.querySelectorAll<HTMLButtonElement>('[data-theme-choice]')) {
      button.setAttribute('aria-pressed', String(button.dataset.themeChoice === value));
    }
  };
  systemTheme.addEventListener('change', () => apply(theme));
  await window.__TAURI__.event.listen('appearance', ({ payload }) => {
    changed = true;
    apply(payload);
  });
  void window.__TAURI__.core
    .invoke('settings_get')
    .then((settings) => {
      if (!changed) apply(settings.theme);
    })
    .catch(() => {});
  return { apply };
}

export function mountSettings(options: {
  leave: (connect: () => Promise<void>) => void;
  applyTheme: (theme: NativeTheme) => void;
  /** 失敗時は reject。UI はチェックを戻して文言を出す */
  setResync: (enabled: boolean) => Promise<void>;
}): { open: () => boolean; setResyncState: (state: ResyncState) => void } {
  const invoke = window.__TAURI__.core.invoke;
  const dialog = document.getElementById('settings-dialog') as HTMLDialogElement;
  const status = document.getElementById('settings-status')!;
  const form = document.getElementById('connection-form') as HTMLFormElement;
  const url = document.getElementById('connection-url') as HTMLInputElement;
  const apply = document.getElementById('connection-apply') as HTMLButtonElement;
  const resync = document.getElementById('resync-on-resume') as HTMLInputElement;
  const themes = [...document.querySelectorAll<HTMLButtonElement>('[data-theme-choice]')];
  const radios = [...form.querySelectorAll<HTMLInputElement>('[name=connection]')];
  let busy = false;
  const connection = (): 'local' | 'web' =>
    radios.find((radio) => radio.checked)?.value === 'local' ? 'local' : 'web';
  const drawConnection = (): void => {
    const web = connection() === 'web';
    url.disabled = !web;
    url.required = web;
    for (const id of ['connection-url-label', 'connection-url', 'connection-hint'])
      document.getElementById(id)!.hidden = !web;
  };
  const populate = (settings: NativePreferences): void => {
    options.applyTheme(settings.theme);
    if (!resync.disabled) resync.checked = settings.resyncOnResume;
    url.value = settings.url;
    radios.forEach((radio) => {
      radio.checked = radio.value === settings.connection;
      radio.disabled = radio.value === 'local' && !settings.localAvailable;
    });
    document.getElementById('local-unavailable')!.hidden = settings.localAvailable;
    drawConnection();
  };
  const load = async (): Promise<void> => {
    try {
      populate(await invoke('settings_get'));
    } catch {
      status.textContent = '設定を読み込めませんでした';
    }
  };
  void load();
  document.querySelectorAll<HTMLButtonElement>('[data-open-settings]').forEach((button) => {
    button.onclick = async () => {
      status.textContent = '';
      await load();
      dialog.showModal();
    };
  });
  document.getElementById('settings-close')!.onclick = () => {
    if (!busy) dialog.close();
  };
  dialog.addEventListener('cancel', (event) => {
    if (busy) event.preventDefault();
  });
  radios.forEach((radio) => {
    radio.onchange = drawConnection;
  });
  themes.forEach((button) => {
    button.onclick = async () => {
      const choice = button.dataset.themeChoice as NativeTheme;
      themes.forEach((item) => {
        item.disabled = true;
      });
      status.textContent = '';
      try {
        await invoke('settings_theme', { theme: choice });
        options.applyTheme(choice);
      } catch {
        status.textContent = '外観を保存できませんでした';
      } finally {
        themes.forEach((item) => {
          item.disabled = false;
        });
      }
    };
  });
  resync.onchange = async () => {
    const enabled = resync.checked;
    resync.disabled = true;
    status.textContent = '';
    try {
      await options.setResync(enabled);
    } catch (error) {
      console.error('settings resync', error);
      resync.checked = !enabled;
      status.textContent = '設定を保存できませんでした';
    } finally {
      resync.disabled = false;
    }
  };
  form.onsubmit = (event) => {
    event.preventDefault();
    if (busy) return;
    const requested = { connection: connection(), url: url.value.trim() };
    options.leave(async () => {
      busy = true;
      apply.disabled = true;
      radios.forEach((radio) => {
        radio.disabled = true;
      });
      url.readOnly = true;
      status.textContent = '接続先を確認中…';
      try {
        await invoke('settings_connect', requested);
        status.textContent = '再起動しています…';
        await invoke('settings_restart');
      } catch (error) {
        console.error('settings connection', error);
        status.textContent = typeof error === 'string' ? error : '接続先を変更できませんでした';
      } finally {
        busy = false;
        apply.disabled = false;
        url.readOnly = false;
        // Keep the entered URL after a failed request.
        try {
          const current = await invoke('settings_get');
          radios.forEach((radio) => {
            radio.disabled = radio.value === 'local' && !current.localAvailable;
          });
        } catch {
          /* The error above remains visible. */
        }
      }
    });
  };
  return { open: () => dialog.open, setResyncState: () => {} };
}
