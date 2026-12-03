import type { EnvProbe } from '../src/lib/ipc';

export function makeProbe(overrides: Partial<EnvProbe> = {}): EnvProbe {
  return {
    windows: { version: 'Windows 11', arch: 'x86_64', elevated: true },
    docker: { installed: true, running: true, version: '27.0', compose: '2.29' },
    wsl: { installed: true, version: '2', virtualizationEnabled: true },
    ports: { http: false, https: false, livekitTcp: false, turnUdp: false },
    server: { dir: 'C:\\NexusServer', installed: true, configured: false, running: false },
    ...overrides,
  };
}
