import { expect, test } from '@playwright/test';
import { closeUsers, registerUser } from './helpers';

/** Chunks, die auf der Login-Seite nicht geladen werden dürfen. */
const CHAT_OR_LIVEKIT_CHUNK =
  /\/(src\/(pages\/Chat|call\/|chat\/|e2ee\/E2EEProvider)|node_modules\/\.vite\/deps\/(livekit-client|react-markdown))/i;

test.describe('Lazy-Loading / Code-Splitting', () => {
  test('Login lädt ohne Chat-/LiveKit-Chunk', async ({ page }) => {
    const requests: string[] = [];
    page.on('request', (request) => requests.push(request.url()));

    await page.goto('/login');
    await expect(page.getByRole('heading', { name: 'Willkommen zurück' })).toBeVisible();

    const forbidden = requests.filter((url) => CHAT_OR_LIVEKIT_CHUNK.test(url));
    expect(forbidden, `Unerwartete Chunks auf /login:\n${forbidden.join('\n')}`).toEqual([]);

    // Die Login-Route selbst ist lazy und muss als Chunk ankommen.
    expect(requests.some((url) => /\/src\/pages\/Login(\.tsx)?/.test(url))).toBe(true);
  });

  test('Chat lädt erst auf der Chat-Route und zeigt den Suspense-Fallback', async ({ browser }) => {
    const alice = await registerUser(browser, 'alice');

    try {
      const page = await alice.context.newPage();
      const requests: string[] = [];
      page.on('request', (request) => requests.push(request.url()));

      let chatChunkSeen = false;
      await page.route('**/src/pages/Chat.tsx*', async (route) => {
        chatChunkSeen = true;
        // Deterministisch verzögern, damit der Suspense-Fallback sichtbar wird.
        await new Promise((resolve) => setTimeout(resolve, 1_500));
        await route.continue();
      });

      const navigation = page.goto('/');
      await expect.poll(() => chatChunkSeen, { timeout: 20_000 }).toBe(true);
      // RouteFallback rendert den Spinner ohne eigenen Testid.
      await expect(page.locator('.animate-spin').first()).toBeVisible({ timeout: 10_000 });
      await navigation.catch(() => undefined);

      await expect(
        page.getByTestId('e2ee-passphrase').or(page.getByTestId('conversation-create')),
      ).toBeVisible({ timeout: 120_000 });
      expect(requests.some((url) => /\/src\/pages\/Chat(\.tsx)?/.test(url))).toBe(true);
    } finally {
      await closeUsers(alice);
    }
  });
});
