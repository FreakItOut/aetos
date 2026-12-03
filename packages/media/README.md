# @nexus/media

Wiederverwendbare Audio-/Video-Pipeline für Calls (Phase 4b). Die Call-UI
(4c) verdrahtet nur noch die hier exportierten Bausteine. Kein UI-Code hier.

## Bausteine

- **`opus.ts`** — `AudioProfileName` (`speech` | `music` | `screen-audio`),
  `opusProfile()`, `livekitAudioOptions()` (Mapping auf livekit-Publish-Optionen)
  und `screenShareVideoOptions()` (Degradation-Preference für Text/Motion).
- **`noise.ts`** — `vadShouldOpen()` (pure), `createNoiseSuppressedMicrophone()`
  (RNNoise-WASM-Worklet; Fallback auf native `noiseSuppression`),
  `resolveRnnoiseAssets()` + `RNNOISE_ASSET_FILES`.
- **`screen.ts`** — `getScreenShareStream()` (getDisplayMedia 1080p60,
  Systemaudio `include`, `contentHint`), `pickScreenShareBitrate()` und
  `applySenderBitrate()` (`RTCRtpSender.setParameters`).
- **`call-session.ts`** — `CallSession` (LiveKit-Wrapper): `connect`,
  `participants`, `on('connected'|'disconnected'|'participant'|'track'|'quality')`,
  `setMicEnabled`, `setScreenShare`, `disconnect`.

## RNNoise: Library & Assets

Gewählt: **`@sapphi-red/web-noise-suppressor`** (MIT, WASM/AudioWorklet,
`RnnoiseWorkletNode`, `loadRnnoise`). Wir nutzen `RnnoiseWorkletNode` und
laden das WASM über `loadRnnoise({ url, simdUrl })`. Die Library wird
**dynamisch** importiert (ihre Klassen erben von `AudioWorkletNode`, das in
Node/Headless fehlt).

Die Assets sind **nicht** automatisch im Bundle. 4c (Vite) hat zwei Wege:

### A) Vite `?url`-Imports (kein Copy-Schritt, empfohlen)

```ts
import workletUrl from '@sapphi-red/web-noise-suppressor/rnnoiseWorklet.js?url';
import wasmUrl from '@sapphi-red/web-noise-suppressor/rnnoise.wasm?url';
import simdUrl from '@sapphi-red/web-noise-suppressor/rnnoise_simd.wasm?url';

await CallSession.connect({
  url, token,
  useNoiseSuppression: true,
  rnnoiseAssets: { workletUrl, wasmUrl, simdUrl },
});
```

Alternativ an `createNoiseSuppressedMicrophone({ assets: { ... } })` geben.

### B) In `public/` kopieren (statische URLs)

`RNNOISE_ASSET_FILES` liefert die Dateinamen. Quelle ist
`node_modules/@sapphi-red/web-noise-suppressor/dist/`:

| Ziel (z. B. `public/rnnoise/`) | Quelle (`dist/`) |
|---|---|
| `rnnoiseWorklet.js` | `rnnoise/workletProcessor.js` |
| `rnnoise.wasm` | `rnnoise.wasm` |
| `rnnoise_simd.wasm` | `rnnoise_simd.wasm` |

Dann `CallSession.connect({ …, rnnoiseAssetsUrl: '/rnnoise' })` bzw.
`createNoiseSuppressedMicrophone({ assetsUrl: '/rnnoise' })`.

### Fallback

Fehlen `AudioContext`/AudioWorklet, Assets oder scheitert der Aufbau, nutzt die
Pipeline `getUserMedia({ audio: { noiseSuppression: true } })` (sofern
`fallbackToNative !== false`). In Headless/Node gibt es keinen echten
Audio-Pfad; die Unit-Tests decken genau diesen Fallback ab.

## Hinweise / offene Punkte

- `livekit-client` exponiert `ptime`/`fec` nicht direkt; `fec` wird als Opus-RED
  (`red`) abgebildet, `ptime` bleibt Profil-Metadatum für spätere SDP-Anpassung.
- Der optionale VAD-Gate (`vadThreshold`) analysiert RMS über einen
  `AnalyserNode` und schaltet per `vadShouldOpen()` einen Gain (Hold 250 ms).
  Ohne `vadThreshold` ist der Gate aus (kein Eingriff ins Audiosignal).
- `setMicEnabled(false)` setzt nur `track.enabled = false` (Track bleibt
  publiziert); erneutes Aktivieren genügt.
- Das Mikrofon wird beim ersten `setMicEnabled(true)` veröffentlicht
  (Opus-Profil `speech`); Screen-Share-Video/-Audio als eigene Tracks.
- `disconnect()` stoppt Screen-Stream, entfernt Publikationen, disposed die
  Mikrofon-Pipeline (AudioContext/Worklet), terminiert den E2EE-Worker und
  trennt den Raum.

## SFrame-E2EE

`CallSession.connect({ …, e2ee: { key, workerUrl } })` aktiviert LiveKit
SFrame-E2EE:

- `key`: base64url-String (32 B) — die **Key-Aushandlung liegt im Web**
  (über den Chat/SDK-Vertrag), `@nexus/media` kennt nur den fertigen Key.
- `workerUrl`: von Vite emittierte Worker-URL (`livekit-client/e2ee-worker`,
  z. B. via `?url`-Import). Der **Worker wird in `CallSession` erzeugt**
  (`new Worker(workerUrl, { type: 'module' })`) und in `disconnect()`/`dispose()`
  sowie bei einem Connect-Fehler **terminiert**.
- Ohne `e2ee` verbindet `CallSession` wie bisher ohne E2EE. Es gibt **keinen
  stillen Fallback**: Scheitert der E2EE-Aufbau, wird der Fehler propagiert.

### Rekey & Status

- `await session.setE2EEKey(key)`: rotiert den SFrame-Key im **laufenden** Call
  (`keyProvider.setKey`), ohne die Verbindung zu trennen. Gleicher Key ist ein
  No-op (keine Doppel-Rotation). Ohne aktives SFrame oder nach `disconnect()`
  wirft die Methode; Fehler von `setKey` werden propagiert.
- `session.e2eeEnabled`: `true` **nur**, wenn SFrame tatsächlich aktiv ist —
  bevorzugt über `room.localParticipant.isE2EEEnabled` (livekit-client 2.25),
  sonst KeyProvider-Präsenz + erfolgreicher Connect. Ohne `e2ee`-Input immer
  `false`; nach `disconnect()`/`dispose()` ebenfalls `false`.
