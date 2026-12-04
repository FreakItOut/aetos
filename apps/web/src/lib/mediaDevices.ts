/** Audio-Geräte für Einstellungen und Call-Start (nur Browser-APIs). */

export interface AudioDevice {
  deviceId: string;
  label: string;
}

export interface AudioDevices {
  inputs: AudioDevice[];
  outputs: AudioDevice[];
  /** Ausgabegeräte lassen sich per LiveKit/SinkId nicht immer umschalten. */
  outputsSupported: boolean;
}

const EMPTY: AudioDevices = { inputs: [], outputs: [], outputsSupported: true };

export function supportsOutputSelection(): boolean {
  return (
    typeof HTMLMediaElement !== 'undefined' &&
    typeof (HTMLMediaElement.prototype as { setSinkId?: unknown }).setSinkId === 'function'
  );
}

/**
 * Liest Mikrofone und Ausgänge. Labels sind erst nach einer
 * Mikrofon-Berechtigung gefüllt — wir fallen dann auf neutrale Namen zurück,
 * statt beim bloßen Öffnen der Einstellungen einen Permission-Prompt zu zeigen.
 */
export async function listAudioDevices(): Promise<AudioDevices> {
  if (typeof navigator === 'undefined' || navigator.mediaDevices?.enumerateDevices === undefined) {
    return EMPTY;
  }
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const inputs: AudioDevice[] = [];
    const outputs: AudioDevice[] = [];
    let inputIndex = 0;
    let outputIndex = 0;
    for (const device of devices) {
      if (device.kind === 'audioinput') {
        inputIndex += 1;
        inputs.push({
          deviceId: device.deviceId,
          label: device.label !== '' ? device.label : `Mikrofon ${inputIndex}`,
        });
      } else if (device.kind === 'audiooutput') {
        outputIndex += 1;
        outputs.push({
          deviceId: device.deviceId,
          label: device.label !== '' ? device.label : `Ausgabe ${outputIndex}`,
        });
      }
    }
    return { inputs, outputs, outputsSupported: supportsOutputSelection() };
  } catch {
    return EMPTY;
  }
}

export function findDeviceLabel(devices: AudioDevice[], deviceId: string | null): string | null {
  if (deviceId === null) return null;
  return devices.find((device) => device.deviceId === deviceId)?.label ?? null;
}
