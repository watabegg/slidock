export type NativeTheme = 'light' | 'dark' | 'system';
export interface NativePreferences {
  theme: NativeTheme;
  /** 操作の反映をオンに戻したときにスライドショーを合わせる */
  resyncOnResume: boolean;
  connection: 'local' | 'web';
  url: string;
  localAvailable: boolean;
}
