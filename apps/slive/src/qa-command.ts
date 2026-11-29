export function postQaCommand(
  frame: HTMLIFrameElement,
  documentToken: string,
  targetOrigin: string,
  command: Record<string, unknown>,
): void {
  const target = frame.contentWindow;
  if (!target) throw new Error('QA target window is missing');
  const token = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
  target.postMessage({ nativeQaArm: { documentToken, token } }, targetOrigin);
  target.postMessage({ ...command, nativeQaToken: token }, targetOrigin);
}
