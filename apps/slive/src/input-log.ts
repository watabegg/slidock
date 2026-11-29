const maxSamples = 20_000;

export class InputLog {
  private documentToken: string | undefined;
  private samples: NativePointerSample[] = [];
  private drag: NativePointerSample | undefined;
  complete = false;
  dirty = false;
  overflow = false;

  document(token: string, enabled: boolean): void {
    if (token === this.documentToken) return;
    this.clear();
    this.documentToken = token;
    this.complete = enabled;
  }

  clear(): void {
    this.samples = [];
    this.drag = undefined;
    this.complete = this.dirty = this.overflow = false;
  }

  record(sample: NativePointerSample, forwarded: boolean): void {
    if (this.overflow || sample.kind === 'leave' || (sample.kind === 'move' && !this.drag)) return;
    if (this.samples.length === maxSamples) {
      this.samples = [];
      this.drag = undefined;
      this.overflow = true;
      console.warn('Slive input log exceeded 20,000 samples');
      return;
    }
    this.samples.push(sample);
    if (!forwarded) this.dirty = true;
    if (sample.kind === 'down' || sample.kind === 'move') this.drag = sample;
    if (sample.kind === 'up' || sample.kind === 'cancel') this.drag = undefined;
  }

  interrupt(): void {
    if (this.drag) this.record({ ...this.drag, kind: 'cancel', button: -1, buttons: 0 }, true);
  }

  snapshot(): NativePointerSample[] {
    return this.samples.slice();
  }
}
