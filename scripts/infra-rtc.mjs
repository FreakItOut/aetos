#!/usr/bin/env node
// Startet den RTC-Stack (LiveKit) mit einer robust ermittelten Node-IP.
//
// Hintergrund: Auf Docker Desktop (Windows/macOS) sieht der SFU-Container nur
// Container-/Bridge-Adressen. Advertiert er diese, bekommt der Browser keinen
// erreichbaren ICE-Kandidaten (Hairpin-NAT) und der Call scheitert trotz
// erfolgreichem Signaling. Deshalb muss LiveKit die Host-LAN-IP als `NODE_IP`
// bewerben.
//
// Nutzung:
//   corepack pnpm infra:rtc                  # IP automatisch ermitteln
//   $env:LIVEKIT_NODE_IP="192.168.1.10"; corepack pnpm infra:rtc   # explizit
//   corepack pnpm infra:rtc -- --force-recreate
//
// Ändert sich die LAN-IP (DHCP/Wi-Fi), einfach erneut `pnpm infra:rtc` ausführen.

import { spawnSync } from 'node:child_process';
import { networkInterfaces } from 'node:os';
import { pathToFileURL } from 'node:url';

const PRIVATE_172 = /^172\.(1[7-9]|2\d|3[01])\./; // Docker/WSL/Hyper-V-Bridges
const SKIP_IFACE =
  /vEthernet|WSL|Hyper-?V|VirtualBox|VMware|Docker|Loopback|Bluetooth|Tailscale|ZeroTier/i;

/** Wählt die plausibelste Host-LAN-IPv4 (192.168.* > 10.* > sonstige private). */
export function pickLanIp(interfaces = networkInterfaces()) {
  const candidates = [];

  for (const [name, addresses] of Object.entries(interfaces)) {
    for (const address of addresses ?? []) {
      if (address.family !== 'IPv4' || address.internal) continue;

      const ip = address.address;
      if (/^(127\.|169\.254\.|0\.)/.test(ip)) continue;
      if (PRIVATE_172.test(ip)) continue;
      if (SKIP_IFACE.test(name)) continue;

      let score = 1;
      if (/^192\.168\./.test(ip)) score = 100;
      else if (/^10\./.test(ip)) score = 90;
      else if (/^172\.16\./.test(ip)) score = 50;

      candidates.push({ ip, name, score });
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  return candidates[0]?.ip ?? null;
}

function main() {
  const explicit = process.env.LIVEKIT_NODE_IP?.trim();
  const ip = explicit || pickLanIp();

  if (!ip) {
    console.error(
      '\n[infra:rtc] Keine Host-LAN-IPv4 gefunden. Bitte explizit setzen:\n' +
        '    $env:LIVEKIT_NODE_IP="192.168.x.y"; corepack pnpm infra:rtc\n',
    );
    process.exit(1);
  }

  process.env.LIVEKIT_NODE_IP = ip;
  console.log(
    `LiveKit advertised node IP: ${ip}` +
      (explicit ? ' (aus LIVEKIT_NODE_IP)' : ' (automatisch erkannt)'),
  );

  const args = [
    'compose',
    '-f',
    'infra/docker-compose.yml',
    '--profile',
    'rtc',
    'up',
    '-d',
    ...process.argv.slice(2),
  ];

  const result = spawnSync('docker', args, { stdio: 'inherit', env: process.env });
  if (result.error) {
    console.error(
      `\n[infra:rtc] docker compose konnte nicht gestartet werden: ${result.error.message}\n`,
    );
    process.exit(1);
  }
  process.exit(result.status ?? 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
