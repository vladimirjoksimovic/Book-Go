/// <reference types="vite/client" />

declare module 'virtual:bookandgo-firebase-config' {
  export interface PublicClientFirebaseConfig {
    projectId: string;
    apiKey: string;
    authDomain: string;
    appId: string;
    storageBucket: string;
    messagingSenderId: string;
    recaptchaSiteKey: string;
  }

  const clientFirebaseConfig: Readonly<PublicClientFirebaseConfig>;
  export default clientFirebaseConfig;
}
