#!/usr/bin/env node
/**
 * Release-Smoke für das Nexus Server Control Center (native Modus).
 *
 * Startet die Release-EXE mit WebView2-Remote-Debugging, verbindet sich per
 * CDP (ohne Playwright-Abhängigkeit) und prüft:
 *   - Splash -> Dashboard < 2 s, Header "Server läuft"
 *   - IPC `probe` < 2 s
 *   - Stop über die UI <= 5 s, Start-Button danach nutzbar
 *   - Start ohne Firewall (Gate-Checkbox), /readyz 200, 6/6 healthy
 *   - Warnbanner sichtbar, Konsole ohne Fehler
 *
 * Voraussetzungen: nativer Stack läuft bereits (native dataDir), Firewall-
 * Regeln sind inaktiv (Gate-Checkbox erscheint). Aufruf:
 *
 *   node apps/manager/scripts/release-smoke.mjs
 *
 * Umgebung:
 *   NEXUS_SMOKE_EXE        Pfad zur Release-EXE (Default: target/release/nexus-manager.exe)
 *   NEXUS_SMOKE_CDP_PORT   Remote-Debugging-Port (Default: 9222)
 *   NEXUS_SMOKE_READYZ     readyz-URL (Default: http://127.0.0.1:18080/readyz)
 *   NEXUS_SMOKE_KEEP=1     EXE nach dem Lauf nicht beenden
 */

import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../..');
const exe = resolve(
  process.env.NEXUS_SMOKE_EXE ??
    join(root, 'apps/manager/src-tauri/target/release/nexus-manager.exe'),
);
const cdpPort = Number(process.env.NEXUS_SMOKE_CDP_PORT ?? 9222);
const readyzUrl = process.env.NEXUS_SMOKE_READYZ ?? 'http://127.0.0.1:18080/readyz';
const keepExe = process.env.NEXUS_SMOKE_KEEP === '1';

if (!existsSync(exe)) {
  console.error(`Release-EXE fehlt: ${exe}`);
  process.exit(2);
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

async function waitFor(check, timeoutMs, label, intervalMs = 100) {
  const startedAt = Date.now();
  let lastError;
  for (;;) {
    try {
      const value = await check();
      if (value) return { value, elapsedMs: Date.now() - startedAt };
    } catch (error) {
      lastError = error;
    }
    if (Date.now() - startedAt > timeoutMs) {
      throw new Error(
        `Timeout (${timeoutMs} ms): ${label}${lastError ? ` — ${lastError.message}` : ''}`,
      );
    }
    await sleep(intervalMs);
  }
}

async function cdpTargets() {
  const response = await fetch(`http://127.0.0.1:${cdpPort}/json/list`);
  if (!response.ok) throw new Error(`CDP /json/list: HTTP ${response.status}`);
  return response.json();
}

class Cdp {
  constructor(socket) {
    this.socket = socket;
    this.nextId = 1;
    this.pending = new Map();
    this.consoleErrors = [];
    this.exceptions = [];
    this.logErrors = [];
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(String(event.data));
      if (message.id !== undefined) {
        const pending = this.pending.get(message.id);
        if (!pending) return;
        this.pending.delete(message.id);
        if (message.error) pending.reject(new Error(`${pending.method}: ${message.error.message}`));
        else pending.resolve(message.result);
        return;
      }
      if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
        this.consoleErrors.push(
          message.params.args.map((arg) => arg.value ?? arg.description ?? arg.type).join(' '),
        );
      }
      if (message.method === 'Runtime.exceptionThrown') {
        this.exceptions.push(
          message.params.exceptionDetails?.exception?.description ??
            message.params.exceptionDetails?.text ??
            'unbekannte Exception',
        );
      }
      if (message.method === 'Log.entryAdded' && message.params.entry.level === 'error') {
        this.logErrors.push(message.params.entry.text);
      }
    });
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, method });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression, { awaitPromise = true } = {}) {
    const result = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise,
      returnByValue: true,
      userGesture: true,
    });
    if (result.exceptionDetails) {
      throw new Error(
        result.exceptionDetails.exception?.description ??
          result.exceptionDetails.text ??
          'CDP-Evaluate fehlgeschlagen',
      );
    }
    return result.result?.value;
  }
}

function textOf(selector) {
  return `(() => { const el = document.querySelector(${JSON.stringify(selector)}); return el ? el.textContent : null; })()`;
}

async function main() {
  console.log(`Release-Smoke: ${exe}`);
  const startedAt = Date.now();
  const child = spawn(exe, [], {
    env: {
      ...process.env,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${cdpPort}`,
    },
    stdio: 'ignore',
  });
  let exited = null;
  child.on('exit', (code) => {
    exited = code;
  });

  let cdp;
  try {
    const target = await waitFor(
      async () => {
        if (exited !== null) throw new Error(`EXE beendet (Exit ${exited})`);
        const list = await cdpTargets();
        return list.find((entry) => entry.type === 'page' && entry.webSocketDebuggerUrl);
      },
      30_000,
      'WebView2-CDP-Ziel',
      100,
    );
    const attachedAt = Date.now();
    const socket = new WebSocket(target.value.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', () => reject(new Error('CDP-WebSocket-Fehler')), {
        once: true,
      });
    });
    cdp = new Cdp(socket);
    await cdp.send('Runtime.enable');
    await cdp.send('Log.enable');

    await waitFor(
      () => cdp.evaluate(`document.readyState === 'complete'`),
      15_000,
      'Dokument geladen',
      50,
    );

    await waitFor(
      () => cdp.evaluate(`Boolean(document.querySelector('.app-shell'))`),
      15_000,
      'Dashboard sichtbar',
      50,
    );
    const dashboardAt = Date.now();
    const timeOrigin = await cdp.evaluate(`performance.timeOrigin`);
    const splashToDashboardMs = Math.max(0, Math.round(dashboardAt - timeOrigin));
    const processToDashboardMs = dashboardAt - startedAt;

    const panels = await cdp.evaluate(
      `Boolean(document.querySelector('[data-testid="native-panel"]'))`,
    );
    if (!panels) throw new Error('Native-Panel fehlt (Modus nicht native oder Wizard aktiv)');

    const probeMs = await cdp.evaluate(`(async () => {
      const invoke = globalThis.__TAURI_INTERNALS__ && globalThis.__TAURI_INTERNALS__.invoke;
      if (typeof invoke !== 'function') throw new Error('Tauri-IPC fehlt');
      const started = performance.now();
      await invoke('probe', {});
      return Math.round(performance.now() - started);
    })()`);

    await waitFor(
      async () => (await cdp.evaluate(textOf('.sidebar-footer')))?.includes('Server läuft'),
      15_000,
      'Header „Server läuft“',
      100,
    );

    const beforeStop = await cdp.evaluate(`(() => ({
      running: document.querySelector('[data-testid="native-status"]')?.getAttribute('data-running'),
      services: document.querySelectorAll('[data-testid="native-status"] .status-row').length,
      stop: Boolean(document.querySelector('[data-testid="native-stop"]')),
      noFirewall: Boolean(document.querySelector('[data-testid="native-allow-no-firewall"]')),
      errorAlerts: document.querySelectorAll('.alert-error').length
    }))()`);

    const stopStartedAt = Date.now();
    await cdp.evaluate(
      `(() => { const button = document.querySelector('[data-testid="native-stop"]'); if (!button) throw new Error('Stop-Button fehlt'); button.click(); return true; })()`,
    );
    await waitFor(
      async () =>
        (await cdp.evaluate(
          `document.querySelector('[data-testid="native-status"]')?.getAttribute('data-running') === 'false'`,
        )) === true,
      10_000,
      'Status nach Stop (running=false)',
      50,
    );
    await waitFor(
      () => cdp.evaluate(`!document.querySelector('[data-testid="native-stop"]')`),
      10_000,
      'Stop-Button verschwindet',
      50,
    );
    const stopUiMs = Date.now() - stopStartedAt;

    await cdp.evaluate(
      `(() => { const toggle = document.querySelector('[data-testid="native-allow-no-firewall"]'); if (!toggle) throw new Error('Firewall-Gate-Checkbox fehlt'); if (!toggle.checked) toggle.click(); return true; })()`,
    );
    const startEnabled = await waitFor(
      async () =>
        (await cdp.evaluate(
          `(() => { const b = document.querySelector('[data-testid="native-start"]'); return Boolean(b) && !b.disabled; })()`,
        )) === true,
      5_000,
      'Start-Button enabled',
      50,
    );

    const stoppedState = await cdp.evaluate(`(() => ({
      header: document.querySelector('.sidebar-footer')?.textContent ?? '',
      running: document.querySelector('[data-testid="native-status"]')?.getAttribute('data-running'),
      services: document.querySelectorAll('[data-testid="native-status"] .status-row').length,
      statusText: document.querySelector('[data-testid="native-status"]')?.textContent ?? '',
      errorAlerts: [...document.querySelectorAll('.alert')].map((el) => el.textContent ?? '').filter((text) => /fehlgeschlagen|Timeout|Zeitüberschreitung/i.test(text)),
      anyStop: Boolean(document.querySelector('[data-testid="native-stop"]'))
    }))()`);

    const startStartedAt = Date.now();
    await cdp.evaluate(
      `(() => { const button = document.querySelector('[data-testid="native-start"]'); if (!button || button.disabled) throw new Error('Start-Button nicht nutzbar'); button.click(); return true; })()`,
    );
    await waitFor(
      async () =>
        (await cdp.evaluate(
          `document.querySelector('[data-testid="native-status"]')?.getAttribute('data-running') === 'true'`,
        )) === true,
      180_000,
      'Native-Stack läuft (UI)',
      250,
    );
    const startUiMs = Date.now() - startStartedAt;

    const healthy = await waitFor(
      async () =>
        (await cdp.evaluate(
          `(() => {
            const rows = [...document.querySelectorAll('[data-testid="native-status"] .status-row')];
            const ok = rows.filter((row) => row.getAttribute('data-lamp') === 'ok' && /healthy/.test(row.textContent ?? ''));
            return rows.length === 6 && ok.length === 6 ? rows.length : 0;
          })()`,
        )) > 0,
      30_000,
      '6/6 healthy in der UI',
      250,
    );

    await waitFor(
      async () => (await cdp.evaluate(textOf('.sidebar-footer')))?.includes('Server läuft'),
      15_000,
      'Header nach Start',
      100,
    );

    const ready = await waitFor(
      async () => {
        const response = await fetch(readyzUrl);
        return response.ok ? response.status : 0;
      },
      15_000,
      `/readyz 200 (${readyzUrl})`,
      250,
    );

    const afterStart = await cdp.evaluate(`(() => {
      const alerts = [...document.querySelectorAll('.alert')].map((el) => el.textContent ?? '');
      return {
        header: document.querySelector('.sidebar-footer')?.textContent ?? '',
        running: document.querySelector('[data-testid="native-status"]')?.getAttribute('data-running'),
        services: document.querySelectorAll('[data-testid="native-status"] .status-row').length,
        warningBanner: alerts.some((text) => /17881|UAC|Firewall/i.test(text)),
        alerts,
      };
    })()`);

    const consoleErrors = [...cdp.consoleErrors];
    const exceptions = [...cdp.exceptions];
    const logErrors = [...cdp.logErrors];
    const errors = consoleErrors.length + exceptions.length + logErrors.length;

    const report = {
      ok: true,
      exe,
      splashToDashboardMs,
      processToDashboardMs,
      attachedAfterMs: attachedAt - startedAt,
      probeMs,
      stopUiMs,
      startEnabledAfterMs: startEnabled.elapsedMs,
      startUiMs,
      readyStatus: ready.value,
      healthyRows: healthy.value,
      beforeStop,
      stoppedState,
      afterStart,
      consoleErrors,
      exceptions,
      logErrors,
      consoleErrorCount: errors,
    };

    const failures = [];
    if (splashToDashboardMs >= 2000)
      failures.push(`Splash->Dashboard ${splashToDashboardMs} ms >= 2000 ms`);
    if (probeMs >= 2000) failures.push(`probe ${probeMs} ms >= 2000 ms`);
    if (stopUiMs > 5000) failures.push(`Stop-UI ${stopUiMs} ms > 5000 ms`);
    if (!beforeStop.stop) failures.push('Stop-Button fehlte vor dem Stop');
    if (!beforeStop.noFirewall) failures.push('Firewall-Gate-Checkbox fehlte');
    if (stoppedState.running !== 'false') failures.push('Status nach Stop nicht running=false');
    if (stoppedState.anyStop) failures.push('Stop-Button blieb nach Stop sichtbar');
    if (stoppedState.errorAlerts.length > 0) {
      failures.push(`Fehler/Timeout nach Stop: ${stoppedState.errorAlerts.join(' | ')}`);
    }
    if (afterStart.running !== 'true') failures.push('Status nach Start nicht running=true');
    if (afterStart.services !== 6)
      failures.push(`Nach Start ${afterStart.services} statt 6 Dienste`);
    if (!afterStart.warningBanner) failures.push('Warnbanner nach Start ohne Firewall fehlt');
    if (errors !== 0) failures.push(`Konsole: ${errors} Fehler`);

    report.failures = failures;
    report.ok = failures.length === 0;
    console.log(JSON.stringify(report, null, 2));
    if (!report.ok) process.exitCode = 1;
  } finally {
    if (cdp) {
      try {
        await cdp.send('Runtime.disable');
      } catch {
        // Verbindung kann bereits geschlossen sein.
      }
    }
    if (!keepExe) {
      // Nur den GUI-Prozess beenden; die nativen Dienste laufen weiter und
      // werden separat (native-stop) aufgeräumt.
      spawnSync('taskkill', ['/PID', String(child.pid), '/F'], { stdio: 'ignore' });
      await sleep(500);
    }
  }
}

main().catch((error) => {
  console.error(`Release-Smoke fehlgeschlagen: ${error.message}`);
  process.exitCode = 1;
});
