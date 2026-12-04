/**
 * Best-effort-Diagnose aus vorhandenen LiveKit/WebRTC-Stats.
 * Keine zusätzliche Verbindungslogik — nur lesen, was der Browser bereits
 * über den ausgewählten Kandidaten-Pfad meldet. Fehlt die Info → null.
 */

import { messagesFor, type Language } from '../i18n/I18nProvider';

export type ConnectionRoute = 'direct' | 'relay' | 'unknown';

export interface CallDiagnostics {
  route: ConnectionRoute;
  /** Gerundete RTT in Millisekunden; null, wenn nicht gemeldet. */
  rttMs: number | null;
}

interface StatLike {
  type?: string | undefined;
  id?: string | undefined;
  candidateType?: string | undefined;
  localCandidateId?: string | undefined;
  remoteCandidateId?: string | undefined;
  state?: string | undefined;
  nominated?: boolean | undefined;
  selected?: boolean | undefined;
  currentRoundTripTime?: number | undefined;
}

function toStat(value: unknown): StatLike | null {
  return typeof value === 'object' && value !== null ? (value as StatLike) : null;
}

/** Aus einem oder mehreren `RTCStatsReport`s den genutzten Pfad ableiten. */
export function parseCallDiagnostics(
  reports: ReadonlyArray<RTCStatsReport | null | undefined>,
): CallDiagnostics | null {
  for (const report of reports) {
    if (!report || typeof report.forEach !== 'function') continue;

    let selectedPair: StatLike | null = null;
    const candidates = new Map<string, StatLike>();

    report.forEach((value: unknown) => {
      const stat = toStat(value);
      if (stat === null) return;
      if (stat.type === 'candidate-pair') {
        if (stat.selected === true || (stat.state === 'succeeded' && stat.nominated === true)) {
          selectedPair = stat;
        }
      } else if (stat.type === 'local-candidate' || stat.type === 'remote-candidate') {
        if (stat.id !== undefined) candidates.set(stat.id, stat);
      }
    });

    const pair = selectedPair as StatLike | null;
    if (pair === null) continue;

    const local =
      pair.localCandidateId !== undefined ? candidates.get(pair.localCandidateId) : undefined;
    const remote =
      pair.remoteCandidateId !== undefined ? candidates.get(pair.remoteCandidateId) : undefined;
    const hasCandidateType =
      local?.candidateType !== undefined || remote?.candidateType !== undefined;
    const isRelay = local?.candidateType === 'relay' || remote?.candidateType === 'relay';

    const route: ConnectionRoute = isRelay ? 'relay' : hasCandidateType ? 'direct' : 'unknown';
    const rttMs =
      typeof pair.currentRoundTripTime === 'number' && Number.isFinite(pair.currentRoundTripTime)
        ? Math.max(0, Math.round(pair.currentRoundTripTime * 1000))
        : null;

    if (route !== 'unknown' || rttMs !== null) return { route, rttMs };
  }
  return null;
}

export function routeLabel(
  route: ConnectionRoute,
  language: Language = 'de',
): string {
  const messages = messagesFor(language);
  switch (route) {
    case 'direct':
      return messages['call.route.direct'];
    case 'relay':
      return messages['call.route.relay'];
    case 'unknown':
      return messages['call.route.unknown'];
  }
}
