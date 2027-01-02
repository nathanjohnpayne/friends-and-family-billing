import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

// Firestore security-rules suite. These tests talk to the Firestore emulator
// over the network, so they run in Node (not jsdom) and are kept out of the
// default `npm test` run. Run them with `npm run test:rules`, which wraps this
// config in `firebase emulators:exec` (see scripts/test-rules.sh).
// share-page.test.jsx renders the member's page against the same emulator, in jsdom.
export default defineConfig({
    plugins: [react()],
    resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
    test: {
        globals: true,
        environment: 'node',
        include: ['tests/rules/**/*.test.{js,jsx}'],
        testTimeout: 20000,
        hookTimeout: 30000,
        // One shared emulator; clearFirestore() in one file must not race another.
        fileParallelism: false,
    },
});
