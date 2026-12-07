export interface AppInfo {
  name: string;
  version: string;
  electron: string;
  platform: string;
  arch: string;
}

declare global {
  interface Window {
    desktop: {
      getAppInfo: () => Promise<AppInfo>;
    };
  }
}
