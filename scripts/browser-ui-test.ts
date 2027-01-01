// File: scripts/browser-ui-test.ts
import { chromium, type Browser, type Locator, type Page } from 'playwright';
import { AxeBuilder } from '@axe-core/playwright';
import { fork, ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createConnectApp } from '../src/connect/proxy.js';
import type { AppearanceMode } from '../src/web/theme.js';
import { COLOR_PROFILES, THEME_STYLES } from '../src/web/theme-options.js';

const LOOPBACK_HOST = '127.0.0.1';
const SERVER_START_TIMEOUT_MS = 15_000;
const SERVER_STOP_TIMEOUT_MS = 3_000;
const SERVER_KILL_TIMEOUT_MS = 2_000;

export interface BrowserUiRunOptions {
  forceFailureAfterReady?: boolean;
  lifecycleOnly?: boolean;
}

export interface BrowserUiRunSummary {
  port: number;
  dbPath: string;
  serverPid: number | undefined;
  serverExitCode: number | null;
  serverSignal: NodeJS.Signals | null;
}

export class BrowserUiTestRunError extends Error {
  constructor(
    message: string,
    readonly summary: BrowserUiRunSummary,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'BrowserUiTestRunError';
  }
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function browserDbFiles(dbPath: string): string[] {
  return [dbPath, `${dbPath}-wal`, `${dbPath}-shm`];
}

/** Where the server under test keeps uploaded images: a folder named after its own database. */
export function browserAttachmentsDir(dbPath: string): string {
  return path.join(path.dirname(dbPath), `attachments-${path.basename(dbPath, '.db')}`);
}

function removeDbFiles(dbPath: string) {
  const errors: unknown[] = [];
  try {
    fs.rmSync(browserAttachmentsDir(dbPath), { recursive: true, force: true });
  } catch (error) {
    errors.push(error);
  }
  for (const f of browserDbFiles(dbPath)) {
    if (fs.existsSync(f)) {
      try {
        fs.unlinkSync(f);
      } catch (error) {
        errors.push(error);
      }
    }
  }
  if (errors.length > 0) {
    throw new AggregateError(errors, `Failed to remove isolated browser database files for ${dbPath}`);
  }
}

/** Images in a comment: pick, paste, hold the submit, show, open, load through `muster connect`, delete. */
async function testImages(page: Page, browser: Browser, appUrl: string): Promise<void> {
  const editor = page.getByRole('textbox', { name: 'Comment', exact: true });
  const form = page.locator('form').filter({ has: editor });
  const screenshot = await page.screenshot();
  const submit = form.getByRole('button', { name: 'Comment', exact: true });

  // A slow upload: typing goes on, and the comment waits for its image.
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  await page.route('**/api/v1/projects/*/attachments*', async (route) => { await gate; await route.continue(); });
  await editor.click();
  await page.keyboard.type('Before ');
  await form.locator('input[type="file"]').setInputFiles({ name: 'Board [1].png', mimeType: 'image/png', buffer: screenshot });
  await form.getByText('Uploading Board [1].png').waitFor();
  await editor.press('Home');
  await page.keyboard.type('Typed meanwhile. ');
  await submit.click();
  await form.getByText('Wait until the upload is finished').waitFor();
  release();
  await form.getByText('Uploading Board [1].png').waitFor({ state: 'detached' });
  await page.unroute('**/api/v1/projects/*/attachments*');
  const text = await editor.innerText();
  if (!/^Typed meanwhile\. Before !\[Board \\\[1\\\]\]\(\/api\/v1\/attachments\/\w{26}\/Board-1\.png\)$/.test(text.trim())) {
    throw new Error(`The image link did not land where the upload started: ${text}`);
  }

  // Pasting works like picking a file; a file that is no image is refused with a reason.
  const paste = (name: string, bytes: number[]) => editor.evaluate((element, file) => {
    const data = new DataTransfer();
    data.items.add(new File([new Uint8Array(file.bytes)], file.name));
    element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, { name, bytes });
  await paste('notes.svg', [...Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')]);
  await form.getByRole('alert').filter({ hasText: 'Only PNG, JPEG, GIF, WebP and AVIF images' }).waitFor();
  await form.getByRole('button', { name: /Dismiss message about notes.svg/ }).click();
  await paste('image.png', [...screenshot]);
  await form.getByText('/image.png)').waitFor();

  await submit.click();
  const images = page.locator('.markdown-render img.muster-attachment');
  await images.nth(1).waitFor();
  const loaded = () => page.waitForFunction(() => {
    const found = [...document.querySelectorAll<HTMLImageElement>('.markdown-render img.muster-attachment')];
    return found.length === 2 && found.every((img) => { img.scrollIntoView(); return img.complete && img.naturalWidth > 0; });
  });
  await loaded();
  console.log('  ✓ Images picked and pasted into a comment, and shown.');
  if (process.env.MUSTER_BROWSER_E2E_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.MUSTER_BROWSER_E2E_SCREENSHOTS, 'comment-images.png') });

  // The same page through the local proxy, where an <img> cannot send the token.
  const proxy = createConnectApp({ upstreamUrl: appUrl, upstreamToken: 'unused-in-open-mode', localToken: randomUUID() })
    .listen(0, LOOPBACK_HOST);
  try {
    await new Promise((resolve) => proxy.once('listening', resolve));
    const { port } = proxy.address() as net.AddressInfo;
    const src = await images.first().getAttribute('src');
    const context = await browser.newContext();
    const local = await context.newPage();
    await local.goto(`http://${LOOPBACK_HOST}:${port}/`);
    const width = await local.evaluate((url) => new Promise<number>((resolve) => {
      const img = new Image();
      img.onload = () => resolve(img.naturalWidth);
      img.onerror = () => resolve(0);
      img.src = url;
    }), src!);
    await context.close();
    if (width === 0) throw new Error('An image did not load through muster connect');
    console.log('  ✓ Image loads through muster connect.');
  } finally {
    proxy.closeAllConnections();
    await new Promise((resolve) => proxy.close(resolve));
  }

  // Open with the keyboard, close with Escape: focus returns and the card stays open.
  const boardImage = page.getByRole('button', { name: 'View image: Board [1]' });
  await boardImage.focus();
  await page.keyboard.press('Enter');
  const viewer = page.getByRole('dialog', { name: 'Board [1]' });
  await viewer.waitFor();
  const axe = await new AxeBuilder({ page }).include('[role="dialog"][aria-labelledby="attachment-viewer-title"]').analyze();
  if (axe.violations.length > 0) throw new Error(`Image viewer accessibility: ${axe.violations.map((v) => v.id).join(', ')}`);
  if (process.env.MUSTER_BROWSER_E2E_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.MUSTER_BROWSER_E2E_SCREENSHOTS, 'viewer.png') });
  await page.keyboard.press('Escape');
  await viewer.waitFor({ state: 'detached' });
  if (!await boardImage.evaluate((img) => img === document.activeElement)) throw new Error('Focus did not return to the image');
  await boardImage.click();
  await viewer.getByRole('button', { name: 'Delete' }).click();
  await viewer.getByRole('button', { name: 'Delete file' }).click();
  await viewer.waitFor({ state: 'detached' });
  await page.locator('.markdown-render').getByText('File removed').waitFor();
  if (await images.count() !== 1) throw new Error('Deleting one image also removed the other');
  console.log('  ✓ Image opened by keyboard, deleted, and replaced with a note.');

  await page.getByRole('button', { name: 'Delete comment' }).click();
  await images.first().waitFor({ state: 'detached' });
}

async function reserveAvailablePort(): Promise<number> {
  const reservation = net.createServer();
  await new Promise<void>((resolve, reject) => {
    reservation.once('error', reject);
    reservation.listen(0, LOOPBACK_HOST, () => resolve());
  });
  const address = reservation.address();
  if (!address || typeof address === 'string') {
    reservation.close();
    throw new Error('Failed to allocate an isolated browser E2E port');
  }
  await new Promise<void>((resolve, reject) =>
    reservation.close((error) => (error ? reject(error) : resolve())),
  );
  return address.port;
}

function childHasExited(child: ChildProcess): boolean {
  return child.exitCode !== null || child.signalCode !== null;
}

async function waitForOwnedServer(
  child: ChildProcess,
  url: string,
  ownershipMarker: string,
  getChildOutput: () => string,
  timeoutMs = SERVER_START_TIMEOUT_MS,
) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs && !getChildOutput().includes(ownershipMarker)) {
    if (childHasExited(child)) {
      throw new Error(
        `Isolated browser server exited before claiming its port (code=${child.exitCode}, signal=${child.signalCode}).\n${getChildOutput()}`,
      );
    }
    await sleep(25);
  }
  if (!getChildOutput().includes(ownershipMarker)) {
    throw new Error(`Isolated browser server did not emit its ownership marker within ${timeoutMs}ms.\n${getChildOutput()}`);
  }

  while (Date.now() - start < timeoutMs) {
    if (childHasExited(child)) {
      throw new Error(
        `Isolated browser server exited before health readiness (code=${child.exitCode}, signal=${child.signalCode}).\n${getChildOutput()}`,
      );
    }
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(1500) });
      if (res.ok) {
        await res.text();
        return;
      }
    } catch {}
    await sleep(300);
  }
  throw new Error(`Server failed to start at ${url} within ${timeoutMs}ms`);
}

async function waitForChildExit(child: ChildProcess, timeoutMs: number): Promise<boolean> {
  if (childHasExited(child)) return true;
  return new Promise((resolve) => {
    const onExit = () => {
      clearTimeout(timer);
      resolve(true);
    };
    child.once('exit', onExit);
    const timer = setTimeout(() => {
      child.off('exit', onExit);
      resolve(false);
    }, timeoutMs);
    // Close the small gap between the caller's first status check and listener
    // installation so a very fast child exit cannot consume the whole timeout.
    if (childHasExited(child)) {
      child.off('exit', onExit);
      clearTimeout(timer);
      resolve(true);
    }
  });
}

async function terminateChild(child: ChildProcess): Promise<void> {
  if (childHasExited(child)) return;
  child.kill('SIGTERM');
  if (await waitForChildExit(child, SERVER_STOP_TIMEOUT_MS)) return;

  child.kill('SIGKILL');
  if (await waitForChildExit(child, SERVER_KILL_TIMEOUT_MS)) return;
  throw new Error(`Isolated browser server PID ${child.pid ?? 'unknown'} did not exit after SIGTERM/SIGKILL`);
}

async function assertAccessibleDialog(page: Page, accessibleName: string | RegExp) {
  const dialog = page.getByRole('dialog', { name: accessibleName });
  try {
    await dialog.waitFor({ timeout: 5000 });
  } catch (error) {
    const rawDialogs = await page.locator('[role="dialog"]').evaluateAll((dialogs: HTMLElement[]) => dialogs.map((element) => ({
      labelledBy: element.getAttribute('aria-labelledby'),
      labelText: document.getElementById(element.getAttribute('aria-labelledby') || '')?.textContent,
      inert: Boolean(element.closest<HTMLElement>('.muster-scrim')?.inert),
      hidden: element.closest<HTMLElement>('.muster-scrim')?.getAttribute('aria-hidden'),
      focusInside: element.contains(document.activeElement),
    })));
    throw new Error(`Unable to locate accessible dialog "${accessibleName}"; raw state: ${JSON.stringify(rawDialogs)}; ${error}`);
  }
  const state = await dialog.evaluate((element: HTMLElement) => {
    const root = document.getElementById('root');
    return {
      ariaModal: element.getAttribute('aria-modal'),
      labelledBy: element.getAttribute('aria-labelledby'),
      focusInside: element.contains(document.activeElement),
      rootInert: Boolean(root?.inert),
      rootHidden: root?.getAttribute('aria-hidden'),
      bodyOverflow: document.body.style.overflow,
    };
  });
  if (state.ariaModal !== 'true' || !state.labelledBy) {
    throw new Error(`Dialog "${accessibleName}" is missing its modal name contract`);
  }
  if (!state.focusInside || !state.rootInert || state.rootHidden !== 'true' || state.bodyOverflow !== 'hidden') {
    throw new Error(`Dialog "${accessibleName}" did not isolate its background and initial focus`);
  }
  return dialog;
}

async function assertNestedDialogIsolation(page: Page, topDialog: Locator) {
  const state = await topDialog.evaluate((element: HTMLElement) => {
    const scrims = Array.from(document.querySelectorAll<HTMLElement>('.muster-scrim'));
    const topScrim = element.closest<HTMLElement>('.muster-scrim');
    const lowerLayers = scrims.filter((scrim) => scrim !== topScrim);
    return {
      dialogCount: document.querySelectorAll('[role="dialog"][aria-modal="true"]').length,
      lowerLayersIsolated: lowerLayers.every((scrim) => scrim.inert && scrim.getAttribute('aria-hidden') === 'true'),
      topLayerInteractive: topScrim ? !topScrim.inert && topScrim.getAttribute('aria-hidden') !== 'true' : false,
      focusInsideTop: element.contains(document.activeElement),
    };
  });
  if (state.dialogCount < 2 || !state.lowerLayersIsolated || !state.topLayerInteractive || !state.focusInsideTop) {
    throw new Error(`Nested dialog stack did not isolate only the top layer: ${JSON.stringify(state)}`);
  }
}

async function assertNoSeriousAxeViolations(page: Page, state: string) {
  const results = await new AxeBuilder({ page }).analyze();
  const blockers = results.violations.filter(({ impact }) => impact === 'serious' || impact === 'critical');
  if (blockers.length > 0) {
    const summary = blockers.map((violation) => ({
      id: violation.id,
      impact: violation.impact,
      help: violation.help,
      targets: violation.nodes.slice(0, 5).map((node) => node.target),
    }));
    throw new Error(`axe serious/critical violations in ${state}: ${JSON.stringify(summary)}`);
  }
  console.log(`  ✓ axe: ${state} has no serious/critical violations.`);
}

type ContrastKind = 'text' | 'non-text' | 'focus';

async function measureRenderedContrast(locator: Locator, label: string, kind: ContrastKind) {
  return locator.evaluate((element: HTMLElement, { label, kind }: { label: string; kind: ContrastKind }) => {
    type Rgba = { r: number; g: number; b: number; a: number };
    const parse = (value: string): Rgba => {
      const channels = value.match(/[\d.]+/g)?.map(Number) || [];
      return { r: channels[0] || 0, g: channels[1] || 0, b: channels[2] || 0, a: channels[3] ?? 1 };
    };
    const composite = (foreground: Rgba, background: Rgba): Rgba => {
      const alpha = foreground.a + background.a * (1 - foreground.a);
      if (alpha === 0) return { r: 0, g: 0, b: 0, a: 0 };
      return {
        r: (foreground.r * foreground.a + background.r * background.a * (1 - foreground.a)) / alpha,
        g: (foreground.g * foreground.a + background.g * background.a * (1 - foreground.a)) / alpha,
        b: (foreground.b * foreground.a + background.b * background.a * (1 - foreground.a)) / alpha,
        a: alpha,
      };
    };
    const effectiveBackground = (start: HTMLElement | null): Rgba => {
      const layers: Rgba[] = [];
      for (let current = start; current; current = current.parentElement) {
        layers.push(parse(getComputedStyle(current).backgroundColor));
      }
      let result: Rgba = { r: 255, g: 255, b: 255, a: 1 };
      for (const layer of layers.reverse()) result = composite(layer, result);
      return result;
    };
    const linear = (channel: number) => {
      const normalized = channel / 255;
      return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
    };
    const luminance = (color: Rgba) => 0.2126 * linear(color.r) + 0.7152 * linear(color.g) + 0.0722 * linear(color.b);
    const ratio = (first: Rgba, second: Rgba) => {
      const firstLuminance = luminance(first);
      const secondLuminance = luminance(second);
      return (Math.max(firstLuminance, secondLuminance) + 0.05) / (Math.min(firstLuminance, secondLuminance) + 0.05);
    };
    const style = getComputedStyle(element);
    const background = effectiveBackground(kind === 'focus' ? element.parentElement : element);
    const foreground = composite(parse(kind === 'focus' ? style.outlineColor : style.color), background);
    const fontSize = Number.parseFloat(style.fontSize);
    const fontWeight = Number.parseInt(style.fontWeight, 10) || 400;
    const largeText = fontSize >= 24 || (fontSize >= 18.66 && fontWeight >= 700);
    const threshold = kind === 'text' ? (largeText ? 3 : 4.5) : 3;
    return { label, kind, ratio: ratio(foreground, background), threshold, foreground: style.color, background: style.backgroundColor };
  }, { label, kind });
}

/** From 640px up, lanes share the row equally between 288px and 448px, and the row scrolls below that. */
async function assertLanesScaleWithViewport(page: Page): Promise<void> {
  const original = page.viewportSize();
  for (const width of [390, 1280, 1920, 2560, 3840]) {
    await page.setViewportSize({ width, height: 900 });
    const { row, gap, lanes } = await page.evaluate(() => {
      const sections = Array.from(document.querySelectorAll<HTMLElement>('section[id^="kanban-column-"]'));
      const boxes = sections.map((lane) => lane.getBoundingClientRect());
      return {
        row: sections[0].parentElement!.clientWidth,
        gap: boxes.length > 1 ? boxes[1].left - boxes[0].right : 0,
        lanes: boxes.map((box) => box.width),
      };
    });
    const share = (row - gap * (lanes.length - 1)) / lanes.length;
    const expected = width < 640 ? 288 : Math.min(448, Math.max(288, share));
    if (lanes.some((lane) => Math.abs(lane - expected) > 1)) {
      throw new Error(`Lanes at ${width}px should be ${expected}px wide, got ${JSON.stringify(lanes)}`);
    }
  }
  if (original) await page.setViewportSize(original);
  console.log('  ✓ Lanes scale with the viewport within their width limits.');
}

async function assertRenderedAppearanceContrast(page: Page, accountDialog: Locator) {
  await page.evaluate('globalThis.__name = function (target) { return target; };');
  const modes: AppearanceMode[] = ['dark', 'light'];
  const matrix: Array<{ style: string; profile: string; mode: AppearanceMode; samples: Awaited<ReturnType<typeof measureRenderedContrast>>[] }> = [];
  const appearanceTab = accountDialog.getByRole('tab', { name: 'Appearance' });
  const tokensTab = accountDialog.getByRole('tab', { name: 'API Tokens' });
  for (const style of THEME_STYLES) {
  for (const profile of COLOR_PROFILES) {
    for (const mode of modes) {
      await appearanceTab.click();
      await accountDialog.getByRole('radiogroup', { name: 'Appearance mode' }).getByRole('radio', { name: mode === 'dark' ? 'Dark' : 'Light', exact: true }).click();
      await accountDialog.getByRole('radiogroup', { name: 'Theme' }).getByRole('radio', { name: new RegExp(`^${style.name}`) }).click();
      const profileControl = accountDialog.getByRole('radiogroup', { name: 'Color profile' }).getByRole('radio', { name: profile.name, exact: true });
      await profileControl.click();
      await page.waitForFunction(({ style, profile, mode }) => {
        const root = document.documentElement;
        return root.dataset.theme === style && root.dataset.profile === profile && root.classList.contains(mode);
      }, { style: style.id, profile: profile.id, mode });
      const primary = accountDialog.locator('.muster-text-primary:visible').first();
      const muted = accountDialog.locator('.muster-text-muted:visible').first();
      await tokensTab.focus();
      await page.keyboard.press('ArrowLeft');
      if (!await appearanceTab.evaluate((element: HTMLElement) => element.matches(':focus-visible'))) {
        throw new Error(`Appearance tab did not expose a keyboard focus-visible ring for ${style.id}/${profile.id}/${mode}`);
      }
      const samples = await Promise.all([
        measureRenderedContrast(primary, 'primary text', 'text'),
        measureRenderedContrast(muted, 'muted text', 'text'),
        measureRenderedContrast(appearanceTab, 'account-tab focus ring', 'focus'),
      ]);
      await tokensTab.click();
      const tokenRow = accountDialog.locator('tbody tr').filter({ hasText: 'Browser nested token' });
      await tokenRow.waitFor();
      const dangerControl = tokenRow.getByTitle('Revoke token');
      await dangerControl.hover();
      await page.waitForTimeout(200);
      samples.push(
        await measureRenderedContrast(accountDialog.getByRole('button', { name: 'New Token' }).first(), 'primary control', 'text'),
        await measureRenderedContrast(tokenRow.locator('.muster-badge-success'), 'success status', 'text'),
        await measureRenderedContrast(dangerControl, 'danger control', 'non-text'),
      );
      const failures = samples.filter((sample) => sample.ratio + 0.001 < sample.threshold);
      if (failures.length > 0) {
        throw new Error(`Rendered WCAG AA contrast failed for ${style.id}/${profile.id}/${mode}: ${JSON.stringify(failures)}`);
      }
      matrix.push({ style: style.id, profile: profile.id, mode, samples });
    }
  }
  }
  if (matrix.length !== THEME_STYLES.length * COLOR_PROFILES.length * modes.length) {
    throw new Error(`Rendered appearance matrix is incomplete: ${matrix.length} combinations`);
  }
  console.log(`  ✓ Rendered contrast: ${matrix.length} theme/profile/mode combinations × 6 real UI surfaces meet WCAG AA.`);
}

export async function runBrowserUiTest(options: BrowserUiRunOptions = {}): Promise<BrowserUiRunSummary> {
  const testPort = await reserveAvailablePort();
  const testDbPath = path.join(
    process.cwd(),
    'data',
    `e2e-browser-${Date.now()}-${process.pid}-${randomUUID()}.db`,
  );
  const appUrl = `http://${LOOPBACK_HOST}:${testPort}`;

  console.log('===========================================================');
  console.log('   STARTING ISOLATED BROWSER E2E TEST (Temp DB File Mode)');
  console.log('   Target URL: ' + appUrl);
  console.log('   Test DB File: ' + testDbPath);
  console.log('===========================================================\n');

  removeDbFiles(testDbPath);

  console.log(`[Server Setup] Starting isolated Muster server process on port ${testPort}...`);
  const serverProcess: ChildProcess = fork(path.join(process.cwd(), 'dist', 'index.js'), [], {
    env: {
      ...process.env,
      MUSTER_PORT: String(testPort),
      MUSTER_HOST: LOOPBACK_HOST,
      MUSTER_DB_PATH: testDbPath,
    },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });

  let childOutput = '';
  const captureOutput = (data: Buffer) => {
    childOutput = `${childOutput}${data.toString()}`.slice(-32_768);
  };
  serverProcess.stdout?.on('data', captureOutput);
  serverProcess.stderr?.on('data', captureOutput);

  let browser: Browser | null = null;
  let page: Page | null = null;
  let runFailure: unknown;
  let cleanupFailure: unknown;
  try {
    // Require the child process itself to claim the dynamically allocated port
    // before accepting health. A stale or unrelated listener can never satisfy
    // this ownership marker, and an early child exit rejects immediately.
    console.log('[Server Setup] Waiting for health endpoint readiness...');
    await waitForOwnedServer(
      serverProcess,
      `${appUrl}/api/v1/health`,
      `REST API: http://${LOOPBACK_HOST}:${testPort}/api/v1`,
      () => childOutput,
    );
    console.log('  ✓ Test server online and healthy!\n');

    if (options.forceFailureAfterReady) {
      throw new Error('Intentional browser E2E failure after owned-server readiness');
    }

    if (options.lifecycleOnly) {
      console.log('  ✓ Isolated browser server lifecycle completed without launching Playwright.');
    } else {
      browser = await chromium.launch({ headless: true });
    const context = await browser.newContext();
    page = await context.newPage();

    page.on('dialog', async (dialog) => {
      console.log(`  [Dialog] ${dialog.type()}: ${dialog.message()}`);
      await dialog.accept();
    });
    // Step 1: Load Web UI
    console.log('[1/8] Loading Web UI...');
    await page.goto(appUrl, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('header', { timeout: 10000 });
    const pageTitle = await page.title();
    console.log(`  ✓ Web UI Loaded! Title: "${pageTitle}"`);

    // Verify main brand heading
    const headerTitle = await page.locator('header.muster-chrome').textContent();
    if (!headerTitle?.includes('Muster')) {
      throw new Error('Header title not found');
    }
    console.log('  ✓ Header rendered correctly.');

    // Establish an open-mode browser identity so the comment controls can be
    // exercised as the comment author rather than skipped on an empty DB.
    const setName = page.getByRole('button', { name: /Set Name|Who are you/i });
    if (await setName.isVisible()) {
      await setName.click();
      const nameInput = page.locator('input[placeholder="Your display name"], input[placeholder="Your name"]');
      await nameInput.waitFor();
      if (await nameInput.isVisible()) {
        await nameInput.fill('Browser UI Tester');
        const [identityResponse] = await Promise.all([
          page.waitForResponse((response) => response.url().endsWith('/api/v1/auth/local')),
          page.getByRole('button', { name: 'Use this name', exact: true }).click(),
        ]);
        if (!identityResponse.ok()) {
          throw new Error(`Local identity request failed (${identityResponse.status()}): ${await identityResponse.text()}`);
        }
        await page.waitForSelector('text=Browser UI Tester');
        console.log('  ✓ Open-mode browser identity established.');
      }
    }

    // Step 2: Create New Project via Modal
    console.log('\n[2/8] Testing Project Creation Modal (+ Project)...');
    await page.click('button:has-text("+ Project")');
    await assertAccessibleDialog(page, 'Create New Project');

    await page.fill('input[placeholder*="Collaborative Platform"]', 'E2E Isolated Test Project');
    await page.fill('textarea[placeholder*="Project goals"]', 'Automated test project created via Playwright');
    await page.click('button[type="submit"]:has-text("Create Project")');
    await page.waitForSelector('text=Create New Project', { state: 'detached' });
    console.log('  ✓ Project created and modal closed cleanly.');

    // Verify dropdown updated
    await page.waitForTimeout(500);
    const selectedProject = await page.locator('select').first().inputValue();
    console.log(`  ✓ Active Selected Project ID: ${selectedProject}`);

    // Create a second board and verify that selecting it survives the
    // three-second polling refresh. The default board uses five lanes while
    // this one uses three, so the missing Backlog lane proves its data loaded.
    const boardSelector = page.getByLabel('Select board');
    await boardSelector.selectOption('__NEW_BOARD__');
    const createBoardDialog = await assertAccessibleDialog(page, 'Create New Board');
    await page.fill('input[placeholder*="Sprint 2"]', 'Release Board');
    await page.click('button[type="submit"]:has-text("Create Board")');
    await createBoardDialog.waitFor({ state: 'detached' });

    await boardSelector.selectOption({ label: 'Release Board' });
    await page.waitForSelector('h3:has-text("BACKLOG")', { state: 'detached' });
    await page.waitForSelector('h3:has-text("TO DO")');
    const boardUrl = new URL(page.url());
    if (!boardUrl.pathname.endsWith('/board/release-board')) {
      throw new Error(`Selected board is not reflected in URL: ${boardUrl.pathname}`);
    }
    await page.waitForTimeout(3500);
    const selectedBoardName = await boardSelector.locator('option:checked').textContent();
    if (selectedBoardName !== 'Release Board') {
      throw new Error(`Board selection reset after polling refresh: ${selectedBoardName}`);
    }
    if (!new URL(page.url()).pathname.endsWith('/board/release-board')) {
      throw new Error(`Board URL changed during polling: ${new URL(page.url()).pathname}`);
    }
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('h3:has-text("TO DO")');
    await boardSelector.waitFor();
    const reloadedBoardName = await boardSelector.locator('option:checked').textContent();
    if (reloadedBoardName !== 'Release Board') {
      throw new Error(`Board selection was not restored from URL after reload: ${reloadedBoardName}`);
    }
    if (!new URL(page.url()).pathname.endsWith('/board/release-board')) {
      throw new Error(`Board URL changed after reload: ${new URL(page.url()).pathname}`);
    }
    console.log('  ✓ Additional board selected and preserved across background refresh.');

    // View switch: navigate by keyboard, focus the new view's region, and
    // return through browser history without resetting the selected
    // project/board state held above the views.
    const knowledgeTab = page.getByRole('button', { name: /^Knowledge$/ }).first();
    await knowledgeTab.focus();
    await knowledgeTab.press('Enter');
    const knowledgeRegion = page.locator('[data-lazy-view="knowledge-base"]');
    await knowledgeRegion.waitFor();
    const focusedLazyView = await page.evaluate(() => document.activeElement?.getAttribute('data-lazy-view'));
    if (focusedLazyView !== 'knowledge-base') {
      throw new Error(`Knowledge Base view did not receive focus: ${focusedLazyView}`);
    }
    await page.goBack({ waitUntil: 'domcontentloaded' });
    await page.locator('[data-lazy-view="kanban-board"]').waitFor();
    const restoredBoardName = await boardSelector.locator('option:checked').textContent();
    if (restoredBoardName !== 'Release Board') {
      throw new Error(`Back navigation lost selected board state: ${restoredBoardName}`);
    }
    console.log('  ✓ View switch focus and back-navigation state verified.');


    // Step 3: Test Board View & Column Creation
    console.log('\n[3/8] Testing Kanban Board & Column Creation (+ Add Column)...');
    await page.getByRole('button', { name: 'Board settings' }).click();
    await assertAccessibleDialog(page, 'Board Settings');
    await page.getByRole('button', { name: 'Add New Column', exact: true }).click();
    const addColumnDialog = await assertAccessibleDialog(page, 'Add Column');

    await page.fill('input[placeholder*="In Testing"]', 'Quality Assurance');
    await page.fill('input[placeholder*="leave empty"]', '3');
    await addColumnDialog.getByLabel('Workflow role').selectOption('review');
    await page.click('button[type="submit"]:has-text("Add Column")');
    await page.waitForSelector('h3:has-text("QUALITY ASSURANCE")');
    await page.getByRole('button', { name: 'Board settings' }).click();
    const updatedBoardSettings = await assertAccessibleDialog(page, 'Board Settings');
    const qualityAssuranceLane = updatedBoardSettings
      .getByRole('listitem')
      .filter({ hasText: 'Quality Assurance' });
    await qualityAssuranceLane.getByText('review', { exact: true }).waitFor();
    // Lanes are reordered from Board Settings (the board has no lane drag handles).
    const boardPage = page;
    const laneOrder = () => boardPage.locator('[id^="kanban-column-heading-"]').allInnerTexts();
    const orderBefore = await laneOrder();
    if (await page.locator('[aria-label^="Drag to reorder"]').count() !== 0) {
      throw new Error('Board lanes still render drag handles.');
    }
    await qualityAssuranceLane.getByRole('button', { name: 'Move Quality Assurance earlier' }).click();
    await page.waitForFunction((before) => {
      const now = Array.from(document.querySelectorAll('[id^="kanban-column-heading-"]')).map((h) => (h as HTMLElement).innerText);
      return now.indexOf('QUALITY ASSURANCE') === before.indexOf('QUALITY ASSURANCE') - 1;
    }, orderBefore);
    await qualityAssuranceLane.getByRole('button', { name: 'Move Quality Assurance later' }).click();
    await page.waitForFunction((before) => {
      const now = Array.from(document.querySelectorAll('[id^="kanban-column-heading-"]')).map((h) => (h as HTMLElement).innerText);
      return now.join('|') === before.join('|');
    }, orderBefore);
    console.log(`  ✓ Lane reordered from Board Settings and restored (${(await laneOrder()).length} lanes).`);
    await qualityAssuranceLane.getByRole('button', { name: 'Edit role' }).click();
    const editColumnDialog = await assertAccessibleDialog(page, 'Edit Column Settings');
    if (await editColumnDialog.getByLabel('Workflow role').inputValue() !== 'review') {
      throw new Error('Workflow role did not persist through the board settings editor.');
    }
    await page.keyboard.press('Escape');
    await editColumnDialog.waitFor({ state: 'detached' });
    console.log('  ✓ Custom column rendered with its persisted review workflow role.');
    await assertLanesScaleWithViewport(page);

    // Step 4: Create Card
    console.log('\n[4/8] Testing Card Creation (+ Add Card / + Card)...');
    await page.getByTitle('Add card to column').first().click();
    await assertAccessibleDialog(page, 'Create card');

    const cardForm = page.locator('form').filter({ hasText: 'Task Title' });
    await cardForm.locator('input[type="text"]').fill('Implement Playwright E2E UI Tests');
    await cardForm.locator('select').nth(1).selectOption('high');
    // The markdown editor (CodeMirror, or its textarea stand-in while loading) is found by name.
    await cardForm.getByRole('textbox', { name: 'Description', exact: true }).fill('Verify DOM interaction and full feature parity.');
    await cardForm.locator('button[type="submit"]').click();
    await page.waitForSelector('h4:has-text("Implement Playwright E2E UI Tests")');
    console.log('  ✓ Card rendered on board with HIGH priority badge.');

    // Card creation opens the new card's details modal; close it before reopening
    // the card from the board for the detail-flow assertions below.
    await page.click('button[title="Close Task"]', { force: true });
    await page.waitForSelector('button[title="Close Task"]', { state: 'detached' });

    // Step 5: Card Modal, Assignment & Comments
    console.log('\n[5/8] Testing Card Details Modal, Assignment & Comments...');
    await page.click('h4:has-text("Implement Playwright E2E UI Tests")');
    await assertAccessibleDialog(page, /Implement Playwright E2E UI Tests/);
    await page.waitForSelector('text=Comments');
    await assertNoSeriousAxeViolations(page, 'card details dialog');

    // Assign and remove an agent from the card.
    const assigneeSelect = page.locator('select:has-text("Select Agent...")');
    const assigneeOptions = await assigneeSelect.locator('option').allInnerTexts();
    if (assigneeOptions.length > 1) {
      await assigneeSelect.selectOption({ index: 1 });
      await page.click('button:has-text("Assign")');
      const removeAssigneeButton = page.getByRole('button', {
        name: `Remove ${assigneeOptions[1]} from card`,
      });
      await removeAssigneeButton.waitFor();
      await removeAssigneeButton.click();
      await page.waitForSelector('text=Unassigned');
      console.log('  ✓ Agent assigned and removed from the card.');

      // Leave the card assigned so the board-tile summary can be verified.
      await assigneeSelect.selectOption({ index: 1 });
      await page.click('button:has-text("Assign")');
      await removeAssigneeButton.waitFor();
    }

    // Add comment
    const commentEditor = page.getByRole('textbox', { name: 'Comment', exact: true });
    const authorSelect = page.locator('form').filter({ has: commentEditor }).locator('select');
    if (await authorSelect.isVisible()) {
      const firstValidOption = authorSelect.locator('option:not([value=""])').first();
      if (await firstValidOption.count() > 0) {
        const val = await firstValidOption.getAttribute('value');
        if (val) await authorSelect.selectOption(val);
      }
    }
    await commentEditor.fill('Verified browser UI functionality.');
    await page.click('button[type="submit"]:has-text("Comment")');
    await page.waitForSelector('text=Verified browser UI functionality.');
    console.log('  ✓ Comment posted and rendered in modal.');

    await page.getByRole('button', { name: 'Edit comment' }).click();
    await page.getByRole('textbox', { name: 'Edit your comment', exact: true }).fill('Edited browser UI functionality.');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.waitForSelector('text=Edited browser UI functionality.');
    await page.waitForSelector('text=Verified browser UI functionality.', { state: 'detached' });
    console.log('  ✓ Comment edited and refreshed in modal.');

    await page.getByRole('button', { name: 'Delete comment' }).click();
    await page.waitForSelector('text=Edited browser UI functionality.', { state: 'detached' });
    console.log('  ✓ Comment deleted and refreshed in modal.');
    await testImages(page, browser, appUrl);

    // Close card modal
    // Assignment/comment actions refresh board data asynchronously. Let the
    // final refresh settle so the close click cannot land on a transient node.
    await page.waitForTimeout(500);
    await page.click('button[title="Close Task"]', { force: true });
    await page.waitForSelector('.muster-scrim', { state: 'detached' });
    console.log('  ✓ Card details modal closed.');

    if (assigneeOptions.length > 1) {
      const boardCard = page.locator('[data-rfd-draggable-id]').filter({
        hasText: 'Implement Playwright E2E UI Tests',
      });
      await boardCard.getByText(assigneeOptions[1], { exact: true }).waitFor();
      await boardCard.locator('[data-agent-status="active"]').waitFor();
      console.log('  ✓ Assigned agent and active-status indicator rendered on the board card.');
    }

    // Step 6: Agent Management View & Agent Removal
    console.log('\n[6/8] Testing Agents View, Registration & Removal (+ Agent)...');
    await page.click('button:has-text("Agents")');
    await page.locator('main h2').filter({ hasText: /^Agents$/ }).waitFor();

    await page.click('button:has-text("+ User"), button:has-text("Register Agent")');
    await assertAccessibleDialog(page, 'Register Agent');

    await page.fill('input[placeholder*="my-agent"]', 'Browser-Testing-Bot');
    await page.fill('input[placeholder*="code, testing"]', 'testing');
    await page.click('button[type="submit"]:has-text("Register agent")');
    await page.getByRole('gridcell').filter({ hasText: 'Browser-Testing-Bot' }).first().waitFor();
    console.log('  ✓ New agent "Browser-Testing-Bot" registered and displayed in grid.');

    // Heartbeat test
    const heartbeatBtn = page.locator('button:has-text("Ping")').first();
    if (await heartbeatBtn.isVisible()) {
      await heartbeatBtn.click();
      console.log('  ✓ Agent heartbeat triggered successfully.');
    }

    await page.waitForTimeout(500);

    // Step 7: Design Document Vault
    console.log('\n[7/8] Testing Design Documents View (+ Doc & Approval Workflow)...');
    await page.getByRole('button', { name: /^Documents( \(\d+\))?$/ }).first().click();
    await page.locator('main h2').filter({ hasText: /^Documents$/ }).waitFor();

    await page.getByRole('button', { name: 'New document', exact: true }).click();
    await assertAccessibleDialog(page, 'Create Design Document');
    await assertNoSeriousAxeViolations(page, 'create document dialog');

    await page.fill('input[placeholder*="Architecture Overview"]', 'Frontend UI Architecture & E2E Verification');
    await page.getByRole('dialog').getByRole('textbox', { name: 'Content', exact: true }).fill('# Frontend Specification\n\n- React 19 SPA\n- Lucide Icons\n- Tailwind CSS');
    await page.click('button[type="submit"]:has-text("Create Document")');
    await page.waitForSelector('h2:has-text("Frontend UI Architecture & E2E Verification")');
    const documentDeepLink = page.url();
    console.log('  ✓ Document created and rendered with Markdown preview.');

    // Workflow status progression
    await page.click('button:has-text("Submit for Review")');
    await page.waitForSelector('text=In Review');
    console.log('  ✓ Status transitioned: Draft → In Review');

    await page.click('button:has-text("Approve")');
    await page.waitForSelector('text=Approved');
    console.log('  ✓ Status transitioned: In Review → Approved');

    // Direct navigation must resolve the same document surface and
    // selected document, rather than falling back to the board or losing the
    // deep-link identifier during project hydration.
    await page.goto(documentDeepLink, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('h2:has-text("Frontend UI Architecture & E2E Verification")');
    if (!new URL(page.url()).pathname.includes('/docs/')) {
      throw new Error(`Document deep link was not preserved: ${new URL(page.url()).pathname}`);
    }
    console.log('  ✓ Direct document deep navigation restored the selected document view.');

    // Step 8: Real-Time Activity Log
    console.log('\n[8/8] Testing Activity Log View (Real-Time Feed)...');
    await page.getByRole('button', { name: /^Activity$/ }).first().click();
    await page.waitForSelector('text=events');
    console.log('  ✓ Activity Log rendered cleanly.');

    console.log('\n[A11y] Testing dialog focus, semantics, touch targets and motion preferences...');
    const overlayInventory = [
      ['src/web/components/TokensView.tsx', 2],
      // Five form dialogs plus the answer/subject sheet on phones and tablets.
      ['src/web/components/KnowledgeBase.tsx', 6],
      ['src/web/components/admin/RolesPanel.tsx', 1],
      ['src/web/components/admin/InvitationsPanel.tsx', 1],
      ['src/web/components/agents/EditAgentDialog.tsx', 1],
    ] as const;
    for (const [relativePath, expectedDialogs] of overlayInventory) {
      const source = fs.readFileSync(path.join(process.cwd(), relativePath), 'utf8');
      const accessibleDialogs = source.match(/<AccessibleDialog\b/g)?.length || 0;
      const rawScrims = source.match(/className="muster-scrim"/g)?.length || 0;
      if (accessibleDialogs !== expectedDialogs || rawScrims !== 0) {
        throw new Error(`Overlay migration inventory failed for ${relativePath}: ${JSON.stringify({ accessibleDialogs, expectedDialogs, rawScrims })}`);
      }
    }

    await page.getByRole('button', { name: /Agents/ }).click();
    await assertNoSeriousAxeViolations(page, 'agents view');
    await page.getByTitle('Edit Agent Attributes').first().click();
    const editAgentDialog = await assertAccessibleDialog(page, 'Edit Agent Attributes');
    await assertNoSeriousAxeViolations(page, 'agent edit dialog');
    await editAgentDialog.getByText('roles are saved but not enforced').waitFor();
    // Saving used to fail silently in open mode: the dialog sent the operator too.
    await editAgentDialog.getByLabel('Agent Name').fill('Renamed-Browser-Bot');
    await editAgentDialog.getByRole('button', { name: 'Save Agent Attributes' }).click();
    await editAgentDialog.waitFor({ state: 'detached' });
    await page.getByRole('gridcell').filter({ hasText: 'Renamed-Browser-Bot' }).first().waitFor();

    await page.locator('header button[title*="Account"]').click();
    const accountDialog = await assertAccessibleDialog(page, /Operator|Browser UI Tester/);
    await assertNoSeriousAxeViolations(page, 'account appearance dialog');
    const accountTabs = accountDialog.getByRole('tab');
    const initialTabStops = await accountTabs.evaluateAll((tabs: HTMLElement[]) => tabs.map((tab) => ({
      text: tab.textContent?.trim(),
      tabIndex: tab.tabIndex,
      selected: tab.getAttribute('aria-selected'),
    })));
    if (initialTabStops.filter(({ tabIndex }: { tabIndex: number }) => tabIndex === 0).length !== 1) {
      throw new Error(`Account tablist does not have exactly one tab stop: ${JSON.stringify(initialTabStops)}`);
    }
    const appearanceTab = accountDialog.getByRole('tab', { name: 'Appearance' });
    await appearanceTab.focus();
    await page.keyboard.press('ArrowRight');
    const arrowState = await accountDialog.getByRole('tab', { name: 'API Tokens' }).evaluate((tab: HTMLElement) => ({
      focused: document.activeElement === tab,
      selected: tab.getAttribute('aria-selected'),
      tabIndex: tab.tabIndex,
    }));
    if (!arrowState.focused || arrowState.selected !== 'true' || arrowState.tabIndex !== 0) {
      throw new Error(`Account ArrowRight activation failed: ${JSON.stringify(arrowState)}`);
    }
    await page.keyboard.press('End');
    await page.waitForTimeout(50);
    if (!await accountTabs.last().evaluate((tab: HTMLElement) => document.activeElement === tab && tab.tabIndex === 0)) {
      throw new Error('Account End key did not activate and focus the last tab');
    }
    await page.keyboard.press('Home');
    await page.waitForTimeout(50);
    if (!await accountTabs.first().evaluate((tab: HTMLElement) => document.activeElement === tab && tab.tabIndex === 0)) {
      throw new Error('Account Home key did not activate and focus the first tab');
    }

    await accountDialog.getByRole('tab', { name: 'API Tokens' }).click();
    const newTokenTrigger = accountDialog.getByRole('button', { name: 'New Token' }).first();
    await newTokenTrigger.click();
    let newTokenDialog = await assertAccessibleDialog(page, 'New Token');
    await assertNestedDialogIsolation(page, newTokenDialog);
    await assertNoSeriousAxeViolations(page, 'nested token dialog');
    await page.keyboard.press('Escape');
    await newTokenDialog.waitFor({ state: 'detached' });
    if (!await accountDialog.isVisible() || !await newTokenTrigger.evaluate((button: HTMLElement) => document.activeElement === button)) {
      throw new Error('Nested token Escape closed the wrong layer or failed to restore trigger focus');
    }
    await newTokenTrigger.click();
    newTokenDialog = await assertAccessibleDialog(page, 'New Token');
    await newTokenDialog.getByLabel('Name').fill('Browser nested token');
    await newTokenDialog.getByRole('button', { name: 'Create Token' }).click();
    const tokenCreatedDialog = await assertAccessibleDialog(page, 'Token Created');
    await assertNestedDialogIsolation(page, tokenCreatedDialog);
    await tokenCreatedDialog.getByRole('button', { name: /Done/ }).click();
    await tokenCreatedDialog.waitFor({ state: 'detached' });
    await assertRenderedAppearanceContrast(page, accountDialog);

    // Workspace administration is a page of its own, reached from the account dialog's footer.
    await accountDialog.getByRole('button', { name: 'Workspace settings' }).click();
    await accountDialog.waitFor({ state: 'detached' });
    const adminView = page.locator('[data-lazy-view="workspace-admin"]');
    await adminView.waitFor();
    await adminView.getByRole('button', { name: /^Roles \(/ }).click();
    await adminView.getByRole('button', { name: 'New Role' }).click();
    const roleDialog = await assertAccessibleDialog(page, 'New Role');
    await assertNoSeriousAxeViolations(page, 'role dialog');
    await page.keyboard.press('Escape');
    await roleDialog.waitFor({ state: 'detached' });

    await adminView.getByRole('button', { name: /^Invitations \(/ }).click();
    const invitationForm = adminView.locator('input[type="email"]').locator('xpath=ancestor::form');
    await invitationForm.locator('input[type="email"]').fill('browser-invite@example.com');
    await invitationForm.locator('select').selectOption({ index: 1 });
    await invitationForm.getByRole('button', { name: 'Invite' }).click();
    const invitationDialog = await assertAccessibleDialog(page, 'Invitation Created');
    await assertNoSeriousAxeViolations(page, 'invitation dialog');
    await page.keyboard.press('Escape');
    await invitationDialog.waitFor({ state: 'detached' });
    if (!await adminView.isVisible()) throw new Error('Invitation Escape left the workspace settings page');
    await page.getByRole('button', { name: /^Board( \(\d+\))?$/ }).first().click();
    await page.locator('[data-lazy-view="kanban-board"]').waitFor();

    await page.getByRole('button', { name: /^Knowledge$/ }).first().click();
    await page.getByRole('button', { name: /^Filters/ }).click();
    await page.getByRole('button', { name: 'Manage knowledge bases' }).click();
    const createKbDialog = await assertAccessibleDialog(page, 'Create New Knowledge Base');
    await assertNoSeriousAxeViolations(page, 'knowledge-base dialog');
    await createKbDialog.getByLabel('KB Name').fill('Browser Accessibility KB');
    await createKbDialog.getByRole('button', { name: 'Create KB' }).click();
    await createKbDialog.waitFor({ state: 'detached' });
    await page.getByRole('button', { name: 'Add knowledge' }).first().click();
    const addKnowledgeDialog = await assertAccessibleDialog(page, 'Add Gained Knowledge');
    await addKnowledgeDialog.getByLabel('Title').fill('Accessible overlay inventory');
    await addKnowledgeDialog.getByLabel('Content / Learning').fill('Every knowledge overlay uses the shared dialog boundary.');
    await addKnowledgeDialog.getByLabel('Entity Name (Optional)').fill('browser-node');
    await addKnowledgeDialog.getByLabel('Entity Identifier / IP / Email (Optional)').fill('browser-node.local');
    await addKnowledgeDialog.getByRole('button', { name: 'Save Knowledge' }).click();
    await addKnowledgeDialog.waitFor({ state: 'detached' });
    await page.getByRole('button', { name: 'Add knowledge' }).first().click();
    const addTargetDialog = await assertAccessibleDialog(page, 'Add Gained Knowledge');
    await addTargetDialog.getByLabel('Title').fill('Accessible relation target');
    await addTargetDialog.getByLabel('Content / Learning').fill('A second subject makes relation creation available.');
    await addTargetDialog.getByLabel('Entity Name (Optional)').fill('browser-target');
    await addTargetDialog.getByRole('button', { name: 'Save Knowledge' }).click();
    await addTargetDialog.waitFor({ state: 'detached' });
    await page.getByText('Accessible overlay inventory', { exact: true }).waitFor();
    // An answer expands inside its row; a second click collapses it.
    await page.getByText('Accessible overlay inventory', { exact: true }).click();
    const expandedAnswer = page.locator('.muster-fact-detail');
    await expandedAnswer.getByText('Every knowledge overlay uses the shared dialog boundary.').waitFor();
    await expandedAnswer.getByRole('button', { name: 'Edit', exact: true }).click();
    const editFactDialog = await assertAccessibleDialog(page, 'Edit Gained Knowledge Fact');
    await page.keyboard.press('Escape');
    await editFactDialog.waitFor({ state: 'detached' });
    await page.getByText('Accessible overlay inventory', { exact: true }).click();
    await expandedAnswer.waitFor({ state: 'detached' });
    // Subjects live in their own table; a row opens that subject's connections.
    await page.getByRole('group', { name: 'Knowledge table' }).getByRole('button', { name: /^Subjects/ }).click();
    await page.getByRole('gridcell', { name: 'browser-node', exact: true }).click();
    await page.getByRole('heading', { name: 'Connections for browser-node' }).waitFor();
    const graphCanvas = page.locator('.vis-network canvas').first();
    await graphCanvas.waitFor();
    await page.getByRole('heading', { name: 'Context entities and relations' }).waitFor();
    await assertNoSeriousAxeViolations(page, 'knowledge connections');

    await page.getByRole('button', { name: /^Board( \(\d+\))?$/ }).click();
    // The direct document deep-link check above deliberately performs a full
    // reload on a route with no board slug, so the app reopens its default
    // board. Restore the board that owns the first card before exercising the
    // two-card keyboard reorder contract.
    await boardSelector.selectOption({ label: 'Release Board' });
    await page.getByRole('heading', { name: 'Implement Playwright E2E UI Tests' }).waitFor();
    await assertNoSeriousAxeViolations(page, 'kanban board');
    await page.locator('button[title="Add card to column"]').first().click();
    const secondCardDialog = await assertAccessibleDialog(page, 'Create card');
    const secondCardForm = secondCardDialog.locator('form');
    await secondCardForm.locator('input[type="text"]').fill('Keyboard reorder companion');
    await secondCardForm.getByRole('button', { name: /Create/ }).click();
    await page.getByRole('dialog', { name: /Keyboard reorder companion/ }).waitFor();
    await page.getByTitle('Close Task').click();
    await page.getByRole('dialog', { name: /Keyboard reorder companion/ }).waitFor({ state: 'detached' });
    const cardOpeners = page.locator('[data-card-open]');
    const rovingStops = await cardOpeners.evaluateAll((openers: HTMLElement[]) => openers.map((opener) => opener.tabIndex));
    if (rovingStops.filter((tabIndex: number) => tabIndex === 0).length !== 1 || rovingStops.some((tabIndex: number) => tabIndex < -1)) {
      throw new Error(`Card openers did not initialize one roving tab stop: ${JSON.stringify(rovingStops)}`);
    }

    await page.getByTitle(/Sort cards:/).click();
    const dragHandles = page.getByRole('button', { name: /^Drag .*Press Space to lift/ });
    const beforeOrder = await page.locator('[data-rfd-draggable-id]').evaluateAll((cards: HTMLElement[]) => cards
      .filter((card) => card.id.startsWith('kanban-card-'))
      .map((card) => card.getAttribute('data-rfd-draggable-id')));
    await dragHandles.first().focus();
    await page.keyboard.press('Space');
    await page.waitForFunction(() => Array.from(document.querySelectorAll('[aria-live]')).some((region) => region.textContent?.trim()), null, { timeout: 2000 });
    const liftAnnouncements = await page.locator('[aria-live]').evaluateAll((regions: HTMLElement[]) => regions.map((region) => region.textContent?.trim()).filter(Boolean));
    if (!liftAnnouncements.length) throw new Error('Keyboard drag lift produced no screen-reader announcement');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Space');
    await page.waitForTimeout(700);
    const afterOrder = await page.locator('[data-rfd-draggable-id]').evaluateAll((cards: HTMLElement[]) => cards
      .filter((card) => card.id.startsWith('kanban-card-'))
      .map((card) => card.getAttribute('data-rfd-draggable-id')));
    if (beforeOrder.length < 2 || beforeOrder.join(',') === afterOrder.join(',')) {
      throw new Error(`Keyboard drag did not reorder cards: ${JSON.stringify({ beforeOrder, afterOrder })}`);
    }
    await dragHandles.first().focus();
    await page.keyboard.press('Space');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Escape');
    const cancelOrder = await page.locator('[data-rfd-draggable-id]').evaluateAll((cards: HTMLElement[]) => cards
      .filter((card) => card.id.startsWith('kanban-card-'))
      .map((card) => card.getAttribute('data-rfd-draggable-id')));
    if (cancelOrder.join(',') !== afterOrder.join(',')) throw new Error('Keyboard drag cancel mutated card order');

    const shortcutTrigger = page.getByRole('button', { name: 'Keyboard shortcuts' });
    await shortcutTrigger.focus();
    await shortcutTrigger.click();
    const shortcutDialog = await assertAccessibleDialog(page, 'Keyboard Shortcuts');
    await assertNoSeriousAxeViolations(page, 'keyboard shortcuts dialog');
    for (let index = 0; index < 12; index += 1) await page.keyboard.press('Tab');
    if (!await shortcutDialog.evaluate((element: HTMLElement) => element.contains(document.activeElement))) {
      throw new Error('Keyboard focus escaped the shortcuts dialog');
    }
    await page.keyboard.press('Escape');
    await shortcutDialog.waitFor({ state: 'detached' });
    const restored = await shortcutTrigger.evaluate((element: HTMLElement) => document.activeElement === element);
    const unlocked = await page.evaluate(() => {
      const root = document.getElementById('root');
      return !root?.inert && root?.getAttribute('aria-hidden') !== 'true' && document.body.style.overflow !== 'hidden';
    });
    if (!restored || !unlocked) {
      throw new Error(`Dialog close did not restore focus and background state: ${JSON.stringify({ restored, unlocked })}`);
    }

    // Closing unmounts the dialog, so a second activation must capture this
    // activation's opener rather than reusing the first handoff.
    await shortcutTrigger.focus();
    await shortcutTrigger.click();
    const reopenedShortcutDialog = await assertAccessibleDialog(page, 'Keyboard Shortcuts');
    await page.keyboard.press('Escape');
    await reopenedShortcutDialog.waitFor({ state: 'detached' });
    if (!await shortcutTrigger.evaluate((element: HTMLElement) => document.activeElement === element)) {
      throw new Error('Repeated shortcuts close did not restore its current opener');
    }

    // A top non-Shortcuts layer must consume the global shortcuts chord without
    // letting App toggle the hidden lower Shortcuts boundary. Once Account
    // closes, the revealed Shortcuts layer owns the next chord and closes.
    await shortcutTrigger.focus();
    await shortcutTrigger.click();
    const lowerShortcutDialog = await assertAccessibleDialog(page, 'Keyboard Shortcuts');
    const accountTriggerUnderShortcuts = page.locator('header button[title*="Account"]');
    await accountTriggerUnderShortcuts.evaluate((trigger: HTMLButtonElement) => trigger.click());
    const topAccountDialog = await assertAccessibleDialog(page, /Operator|Browser UI Tester/);
    const assertAccountAboveShortcuts = async (phase: string) => {
      const state = await page!.evaluate(() => {
        const shortcuts = document.getElementById('shortcuts-dialog-title')?.closest<HTMLElement>('[role="dialog"]');
        const account = document.getElementById('account-dialog-title')?.closest<HTMLElement>('[role="dialog"]');
        const shortcutsScrim = shortcuts?.closest<HTMLElement>('.muster-scrim');
        const accountScrim = account?.closest<HTMLElement>('.muster-scrim');
        return {
          shortcutsMounted: Boolean(shortcuts),
          shortcutsInert: Boolean(shortcutsScrim?.inert),
          shortcutsHidden: shortcutsScrim?.getAttribute('aria-hidden'),
          accountMounted: Boolean(account),
          accountInert: Boolean(accountScrim?.inert),
          accountHidden: accountScrim?.getAttribute('aria-hidden'),
          focusInsideAccount: Boolean(account?.contains(document.activeElement)),
        };
      });
      if (
        !state.shortcutsMounted
        || !state.shortcutsInert
        || state.shortcutsHidden !== 'true'
        || !state.accountMounted
        || state.accountInert
        || state.accountHidden === 'true'
        || !state.focusInsideAccount
      ) {
        throw new Error(`${phase}: top Account did not retain ownership above Shortcuts: ${JSON.stringify(state)}`);
      }
    };
    await assertAccountAboveShortcuts('before Shift+?');
    await page.keyboard.press('Shift+/');
    await page.waitForTimeout(50);
    await assertAccountAboveShortcuts('after Shift+?');
    await page.keyboard.press('Escape');
    await topAccountDialog.waitFor({ state: 'detached' });
    if (!await lowerShortcutDialog.isVisible() || !await lowerShortcutDialog.evaluate((dialog: HTMLElement) => dialog.contains(document.activeElement))) {
      throw new Error('Closing Account did not reveal and focus the still-mounted Shortcuts dialog');
    }
    await page.keyboard.press('Shift+/');
    await lowerShortcutDialog.waitFor({ state: 'detached' });
    const shortcutOwnershipCleanup = await shortcutTrigger.evaluate((trigger: HTMLElement) => {
      const root = document.getElementById('root');
      return {
        exactFocus: document.activeElement === trigger,
        rootInert: Boolean(root?.inert),
        rootHidden: root?.getAttribute('aria-hidden'),
        bodyOverflow: document.body.style.overflow,
      };
    });
    if (
      !shortcutOwnershipCleanup.exactFocus
      || shortcutOwnershipCleanup.rootInert
      || shortcutOwnershipCleanup.rootHidden === 'true'
      || shortcutOwnershipCleanup.bodyOverflow === 'hidden'
    ) {
      throw new Error(`Shortcut ownership cleanup failed: ${JSON.stringify(shortcutOwnershipCleanup)}`);
    }

    const semanticRegressions = await page.evaluate(() => ({
      nestedInteractive: document.querySelectorAll('button button, button input, button select, button textarea, a button, a input, a select').length,
      unnamedButtons: Array.from(document.querySelectorAll<HTMLButtonElement>('button'))
        .filter((button) => button.offsetParent !== null)
        .filter((button) => !button.getAttribute('aria-label') && !button.title && !button.textContent?.trim()).length,
      focusableCardContainers: document.querySelectorAll('[id^="kanban-card-"][tabindex]').length,
    }));
    if (semanticRegressions.nestedInteractive || semanticRegressions.unnamedButtons || semanticRegressions.focusableCardContainers) {
      throw new Error(`Interactive semantics regression: ${JSON.stringify(semanticRegressions)}`);
    }

    await cardOpeners.first().click();
    const mobileCardDialog = await assertAccessibleDialog(page, /Implement Playwright E2E UI Tests|Keyboard reorder companion/);
    for (const viewport of [{ width: 390, height: 844 }, { width: 412, height: 915 }]) {
      await page.setViewportSize(viewport);
      const drawerTargets = page.locator('.muster-card-detail-target:visible');
      if (await drawerTargets.count() < 5) throw new Error(`Card drawer target inventory is incomplete at ${viewport.width}px`);
      const undersizedTargets = await page.locator([
        'header button:visible', 'header select:visible', 'nav[aria-label="Mobile navigation bar"] button:visible',
        '.muster-card-action:visible', '.muster-card-move:visible', '.muster-touch-target:visible',
        '.muster-account-tab:visible', '.muster-card-detail-target:visible',
        '.muster-md-tool:visible', '.muster-md-mode:visible',
      ].join(',')).evaluateAll((elements: HTMLElement[]) => elements
        .map((element) => ({
          label: element.getAttribute('aria-label') || element.title || element.textContent?.trim(),
          width: element.getBoundingClientRect().width,
          height: element.getBoundingClientRect().height,
        }))
        .filter(({ width, height }) => width < 43.5 || height < 43.5));
      if (undersizedTargets.length) throw new Error(`Undersized ${viewport.width}px mobile targets: ${JSON.stringify(undersizedTargets)}`);
    }
    await mobileCardDialog.getByTitle('Close Task').click();
    await mobileCardDialog.waitFor({ state: 'detached' });
    await assertNoSeriousAxeViolations(page, 'mobile navigation and board');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const transitionSeconds = await page.locator('.muster-btn').first().evaluate((element: HTMLElement) => {
      const duration = getComputedStyle(element).transitionDuration.split(',')[0];
      return duration.endsWith('ms') ? Number.parseFloat(duration) / 1000 : Number.parseFloat(duration);
    });
    if (transitionSeconds > 0.001) throw new Error(`Reduced-motion transition remains ${transitionSeconds}s`);
    console.log('  ✓ Dialog lifecycle, keyboard containment, semantic controls, two-width 44px targets, axe scans, rendered appearance contrast and reduced motion verified.');

    console.log('\n===========================================================');
    console.log('   🎉 ALL BROWSER E2E USER TESTS PASSED 100%!');
    console.log('===========================================================\n');
    }
  } catch (err) {
    runFailure = err;
    if (page) {
      await page.screenshot({ path: 'scratch/ui-error-screenshot.png' }).catch(() => {});
    }
  } finally {
    const cleanupErrors: unknown[] = [];
    if (browser) {
      try {
        await browser.close();
      } catch (error) {
        cleanupErrors.push(error);
      }
    }

    // The database must not be unlinked while its child still owns WAL/SHM
    // handles. Await graceful shutdown, escalate with a bounded SIGKILL, then
    // remove only the unique paths allocated for this run.
    try {
      await terminateChild(serverProcess);
    } catch (error) {
      cleanupErrors.push(error);
    }
    if (childHasExited(serverProcess)) {
      try {
        removeDbFiles(testDbPath);
      } catch (error) {
        cleanupErrors.push(error);
      }
    } else {
      cleanupErrors.push(
        new Error(
          `Retained ${testDbPath} because server PID ${serverProcess.pid ?? 'unknown'} is still alive`,
        ),
      );
    }
    if (cleanupErrors.length > 0) {
      cleanupFailure = new AggregateError(cleanupErrors, 'Browser E2E cleanup failed');
    }
    if (childHasExited(serverProcess)) {
      console.log(`  🧹 Deleted temporary test database files (${path.basename(testDbPath)}*).`);
    } else {
      console.error(`  ⚠ Retained temporary database files for live server PID ${serverProcess.pid}.`);
    }
  }

  const summary: BrowserUiRunSummary = {
    port: testPort,
    dbPath: testDbPath,
    serverPid: serverProcess.pid,
    serverExitCode: serverProcess.exitCode,
    serverSignal: serverProcess.signalCode,
  };
  if (runFailure || cleanupFailure) {
    const cause =
      runFailure && cleanupFailure
        ? new AggregateError([runFailure, cleanupFailure])
        : runFailure ?? cleanupFailure;
    throw new BrowserUiTestRunError('Browser UI E2E run failed', summary, { cause });
  }
  return summary;
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  runBrowserUiTest({
    forceFailureAfterReady: process.env.MUSTER_BROWSER_E2E_FORCE_FAILURE === 'after-server-ready',
    lifecycleOnly: process.env.MUSTER_BROWSER_E2E_LIFECYCLE_ONLY === '1',
  }).catch((error) => {
    console.error('\n❌ Browser UI Test Error:', error.cause ?? error);
    process.exitCode = 1;
  });
}
