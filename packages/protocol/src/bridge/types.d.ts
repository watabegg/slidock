import type { SlidockStaticEntry } from '../contracts/site.js';

export type NativeSlidevQueryValue = string | number | null | undefined | (string | null)[];

export interface NativeSlidevRuntime {
  router: {
    currentRoute: {
      value: { path: string; query: Record<string, NativeSlidevQueryValue>; hash: string };
    };
    isReady(): Promise<void>;
    replace(location: {
      path: string;
      query: Record<string, NativeSlidevQueryValue>;
      hash?: string;
    }): Promise<unknown>;
  };
  slides: Array<{ load?: () => Promise<{ default?: unknown }> } | undefined>;
}

declare global {
  interface Window {
    __slidockStaticEntry?: SlidockStaticEntry;
    __nativeSlidevBridge?: boolean;
    __slidevLabNative?: NativeSlidevRuntime;
    __slidevLab?: { runtimeVersion?: string; theme?: string };
  }
}

export {};
