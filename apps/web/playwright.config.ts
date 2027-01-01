// End-to-end tests (task 2.5): `pnpm test:e2e`. Local Supabase must be running. Email sign-in
// exists only in dev builds, so the app under test is `vite dev`.
import { localProject, type LocalProject } from '@coauthor/server/local-stack';
import { defineConfig, devices } from '@playwright/test';
import { E2E_COLLAB_PORT, E2E_WEB_PORT } from './e2e/ports';

function readProject(): LocalProject {
  try {
    return localProject();
  } catch (cause) {
    throw new Error('Local Supabase is not running. Run: pnpm supabase start', { cause });
  }
}

const project = readProject();
// Test workers inherit these, so they don't ask `supabase status` again.
process.env['SUPABASE_URL'] = project.supabaseUrl;
process.env['SUPABASE_ANON_KEY'] = project.anonKey;
process.env['SUPABASE_PUBLISHABLE_KEY'] = project.publishableKey;
process.env['SUPABASE_SERVICE_ROLE_KEY'] = project.serviceRoleKey;

const webUrl = `http://127.0.0.1:${E2E_WEB_PORT}`;
const inCi = process.env['CI'] !== undefined;

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.e2e.ts',
  globalSetup: './e2e/global-setup.ts',
  // Tests of one file may run at the same time. Without it, a CI job for one slow file would run
  // them one after another (faster CI design).
  fullyParallel: true,
  forbidOnly: inCi,
  retries: inCi ? 1 : 0,
  reporter: inCi ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: { baseURL: webUrl, trace: 'on-first-retry' },
  projects: [
    {
      name: 'chromium',
      use: { browserName: 'chromium' },
      testMatch: [
        'skeleton.e2e.ts',
        'account-menu.e2e.ts',
        'formatting.e2e.ts',
        'undo.e2e.ts',
        'access-changes.e2e.ts',
        'manage-collaborators.e2e.ts',
        'invites.e2e.ts',
        'share-links.e2e.ts',
        'lists.e2e.ts',
        'trash.e2e.ts',
        'rejected-changes.e2e.ts',
        'read-only-focus.e2e.ts',
        'comments.e2e.ts',
        'comments-typing.e2e.ts',
        'paste-typing.e2e.ts',
        'copies.e2e.ts',
        'import-export.e2e.ts',
        'sync-tabs.e2e.ts',
        'old-tabs.e2e.ts',
        'background-upload.e2e.ts',
        'offline.e2e.ts',
        'sync-status.e2e.ts',
        'refused-edits.e2e.ts',
        'save-again.e2e.ts',
        'sign-out.e2e.ts',
      ],
    },
    {
      name: 'firefox',
      use: { browserName: 'firefox' },
      testMatch: [
        'share-space-key.e2e.ts',
        'account-menu.e2e.ts',
        'manage-collaborators.e2e.ts',
        'read-only-focus.e2e.ts',
        'comments.e2e.ts',
        'sync-tabs.e2e.ts',
        'old-tabs.e2e.ts',
        'background-upload.e2e.ts',
        'offline.e2e.ts',
        'sync-status.e2e.ts',
        'sign-out.e2e.ts',
      ],
    },
    // Compatibility with Safari's engine (maintainer, 2026-12-17). Playwright's WebKit is not
    // Safari, and no Mac or iOS device checks it yet.
    {
      name: 'webkit',
      use: { browserName: 'webkit' },
      testMatch: [
        'comments.e2e.ts',
        'read-only-focus.e2e.ts',
        'sync-tabs.e2e.ts',
        'old-tabs.e2e.ts',
        'background-upload.e2e.ts',
        'offline.e2e.ts',
        'sync-status.e2e.ts',
        'sign-out.e2e.ts',
      ],
    },
    {
      name: 'webkit-phone',
      use: { ...devices['iPhone 15'] },
      testMatch: ['comments.e2e.ts'],
    },
  ],
  webServer: {
    command: `pnpm exec vite --host 127.0.0.1 --port ${E2E_WEB_PORT} --strictPort`,
    url: webUrl,
    reuseExistingServer: false,
    env: {
      VITE_SUPABASE_URL: project.supabaseUrl,
      VITE_SUPABASE_PUBLISHABLE_KEY: project.publishableKey,
      VITE_COLLAB_URL: `ws://127.0.0.1:${E2E_COLLAB_PORT}`,
    },
  },
});
