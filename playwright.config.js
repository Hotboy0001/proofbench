import { defineConfig } from '@playwright/test';

const port = Number(process.env.PROOFBENCH_TEST_PORT || 4274);
const baseURL = 'http://127.0.0.1:' + port;

export default defineConfig({
  testDir: './tests',
  testIgnore: '**/unit/**',
  timeout: 110_000,
  expect: { timeout: 45_000 },
  workers: 1,
  use: {
    baseURL,
    channel: 'chromium',
    launchOptions: { args: ['--use-fake-device-for-media-stream'] },
  },
  webServer: {
    command: 'node scripts/serve.mjs',
    url: baseURL,
    env: {
      PROOFBENCH_PORT: String(port),
      PROOFBENCH_DB: 'memory://',
      PROOFBENCH_JUNIPER_KEY: 'synthetic-test-juniper-key',
      PROOFBENCH_NORTHSTAR_KEY: 'synthetic-test-northstar-key',
    },
    timeout: 60_000,
    reuseExistingServer: false,
  },
});

