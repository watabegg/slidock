const maxSamples = 20_000;

export type InputLogRecordResult = 'recorded' | 'overflowed' | 'ignored';

export class InputLog {
  private documentToken: string | undefined;
  private samples: NativePointerSample[] = [];
  private drag: NativePointerSample | undefined;
  private version = 0;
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
    this.version++;
    this.samples = [];
    this.drag = undefined;
    this.complete = this.dirty = this.overflow = false;
  }

  record(sample: NativePointerSample, forwarded: boolean): InputLogRecordResult {
    if (this.overflow || sample.kind === 'leave' || (sample.kind === 'move' && !this.drag))
      return 'ignored';
    this.version++;
    if (this.samples.length === maxSamples) {
      this.samples = [];
      this.drag = undefined;
      this.overflow = true;
      console.warn('Slive input log exceeded 20,000 samples');
      return 'overflowed';
    }
    this.samples.push(sample);
    if (!forwarded) this.dirty = true;
    if (sample.kind === 'down' || sample.kind === 'move') this.drag = sample;
    if (sample.kind === 'up' || sample.kind === 'cancel') this.drag = undefined;
    return 'recorded';
  }

  interrupt(forwarded = true): InputLogRecordResult {
    if (!this.drag) return 'ignored';
    return this.record({ ...this.drag, kind: 'cancel', button: -1, buttons: 0 }, forwarded);
  }

  snapshot(): NativePointerSample[] {
    return this.samples.slice();
  }

  snapshotVersion(): number {
    return this.version;
  }

  confirm(version: number): void {
    if (version === this.version && !this.overflow) this.dirty = false;
  }
}
