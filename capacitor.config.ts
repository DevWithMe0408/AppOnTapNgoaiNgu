import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.apphocngoaingu.app',
  appName: 'AppHocNgoaiNgu',
  webDir: 'dist/client',
  server: {
    androidScheme: 'https',
  },
  android: {
    backgroundColor: '#f8fafc',
    allowMixedContent: false,
  },
};

export default config;
