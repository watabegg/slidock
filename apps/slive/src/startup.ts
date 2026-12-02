const form = document.getElementById('connect-form') as HTMLFormElement;
const input = document.getElementById('site-url') as HTMLInputElement;
const button = document.getElementById('connect') as HTMLButtonElement;
const status = document.getElementById('message')!;
let busy = false;

form.onsubmit = async (event) => {
  event.preventDefault();
  if (busy) return;
  busy = true;
  button.disabled = true;
  input.readOnly = true;
  status.textContent = '接続先を確認中…';
  try {
    await window.__TAURI__.core.invoke('setup_connect', { url: input.value });
    status.textContent = 'Slive を開いています…';
  } catch (error) {
    status.textContent = typeof error === 'string' ? error : '接続を完了できませんでした';
    busy = false;
    button.disabled = false;
    input.readOnly = false;
    input.focus();
  }
};
