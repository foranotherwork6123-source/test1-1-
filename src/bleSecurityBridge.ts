/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export type HardwareConnectionStatus =
  | 'Hardware Integration Pending'
  | 'Bluetooth Not Connected'
  | 'Connected';

export type DeviceAuthStatus =
  | 'Authentication Pending'
  | 'Device Authorized';

export type DeviceTransport =
  | 'web-bluetooth'
  | 'esp32-endpoint'
  | 'pre-provisioned';

export interface OwnerProfile {
  fullName: string;
  email: string;
  vehicleLabel: string;
  pinHash: string;
  registeredAt: string;
  primaryDeviceId: string | null;
}

export interface AuthorizedDevice {
  id: string;
  name: string;
  bleIdentifier: string;
  transport: DeviceTransport;
  authStatus: DeviceAuthStatus;
  connectionStatus: HardwareConnectionStatus;
  uiConfigured: boolean;
  hardwareVerified: boolean;
  isPrimary: boolean;
  addedAt: string;
  lastVerifiedAt: string | null;
}

export interface KeylessSettings {
  autoUnlockRequested: boolean;
  proximityRangeMeters: number;
  rssiThresholdDbm: number;
  walkAwayDelaySec: number;
  requirePinForRemoval: boolean;
  strictBleChallenge: boolean;
  hardwareVerified: boolean;
}

export interface Esp32BridgeConfig {
  endpointUrl: string;
  lastProbeStatus: HardwareConnectionStatus;
  lastProbeMessage: string;
  lastProbeAt: string | null;
}

export interface SecurityStorageState {
  owner: OwnerProfile | null;
  devices: AuthorizedDevice[];
  keyless: KeylessSettings;
  esp32: Esp32BridgeConfig;
}

export interface ScannedBleResult {
  status: 'discovered' | 'cancelled' | 'unsupported' | 'error';
  device?: {
    id: string;
    name: string;
    transport: DeviceTransport;
  };
  message: string;
}

export interface Esp32ProbeResult {
  reachable: boolean;
  status: HardwareConnectionStatus;
  message: string;
}

export const DEFAULT_KEYLESS_SETTINGS: KeylessSettings = {
  autoUnlockRequested: false,
  proximityRangeMeters: 3.0,
  rssiThresholdDbm: -64,
  walkAwayDelaySec: 5,
  requirePinForRemoval: true,
  strictBleChallenge: true,
  hardwareVerified: false
};

export const DEFAULT_ESP32_CONFIG: Esp32BridgeConfig = {
  endpointUrl: '',
  lastProbeStatus: 'Hardware Integration Pending',
  lastProbeMessage: 'No ESP32 gateway endpoint configured yet.',
  lastProbeAt: null
};

export const DEFAULT_SECURITY_STATE: SecurityStorageState = {
  owner: null,
  devices: [],
  keyless: DEFAULT_KEYLESS_SETTINGS,
  esp32: DEFAULT_ESP32_CONFIG
};

export function getSecurityStorageKey(accountScope: string): string {
  const safeScope = (accountScope || 'demo').replace(/[^a-zA-Z0-9_-]/g, '_');
  return `autoSentinel_vehicleSecurity_${safeScope}`;
}

export function loadSecurityState(accountScope: string): SecurityStorageState {
  try {
    const raw = localStorage.getItem(getSecurityStorageKey(accountScope));
    if (!raw) return DEFAULT_SECURITY_STATE;
    const parsed = JSON.parse(raw);
    return {
      owner: parsed?.owner ?? null,
      devices: Array.isArray(parsed?.devices) ? parsed.devices : [],
      keyless: {
        ...DEFAULT_KEYLESS_SETTINGS,
        ...(parsed?.keyless || {}),
        // Live hardware verification cannot be assumed across cold loads without active hardware handshake
        hardwareVerified: false
      },
      esp32: {
        ...DEFAULT_ESP32_CONFIG,
        ...(parsed?.esp32 || {})
      }
    };
  } catch {
    return DEFAULT_SECURITY_STATE;
  }
}

export function saveSecurityState(accountScope: string, state: SecurityStorageState): void {
  try {
    localStorage.setItem(getSecurityStorageKey(accountScope), JSON.stringify(state));
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

export function isValidSixDigitPin(pin: string): boolean {
  return /^\d{6}$/.test(pin);
}

export async function hashOwnerPin(pin: string): Promise<string> {
  if (!isValidSixDigitPin(pin)) {
    throw new Error('Owner PIN must be exactly 6 digits.');
  }
  const encoder = new TextEncoder();
  const data = encoder.encode(`auto-sentinel-pin-v1:${pin}`);
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const digest = await crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  // Deterministic fallback hash only if Web Crypto subtle is unavailable
  let hash = 2166136261;
  for (let i = 0; i < data.length; i++) {
    hash ^= data[i];
    hash = Math.imul(hash, 16777619);
  }
  return `fnv-${(hash >>> 0).toString(16)}`;
}

export async function verifyOwnerPin(pin: string, expectedHash: string): Promise<boolean> {
  if (!isValidSixDigitPin(pin) || !expectedHash) return false;
  const candidate = await hashOwnerPin(pin);
  return candidate === expectedHash;
}

export function validateEsp32EndpointUrl(rawUrl: string): { valid: boolean; normalized: string; error?: string } {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { valid: true, normalized: '' };
  }
  try {
    const parsed = new URL(trimmed);
    const allowedProtocols = ['http:', 'https:', 'ws:', 'wss:'];
    if (!allowedProtocols.includes(parsed.protocol)) {
      return {
        valid: false,
        normalized: trimmed,
        error: 'Endpoint must use http://, https://, ws://, or wss://.'
      };
    }
    return { valid: true, normalized: parsed.toString().replace(/\/+$/, '') };
  } catch {
    return {
      valid: false,
      normalized: trimmed,
      error: 'Enter a valid ESP32 gateway URL (e.g. http://192.168.4.1 or wss://esp32.local/ble).'
    };
  }
}

export function isWebBluetoothSupported(): boolean {
  return typeof navigator !== 'undefined' && typeof (navigator as any).bluetooth?.requestDevice === 'function';
}

export async function scanWebBluetoothDevice(): Promise<ScannedBleResult> {
  if (!isWebBluetoothSupported()) {
    return {
      status: 'unsupported',
      message: 'Web Bluetooth API is unavailable in this browser or preview frame. Bluetooth Not Connected — Hardware Integration Pending.'
    };
  }

  try {
    const bluetooth = (navigator as any).bluetooth;
    const device = await bluetooth.requestDevice({
      acceptAllDevices: true,
      optionalServices: ['generic_access', 'device_information', 'battery_service']
    });

    if (!device) {
      return {
        status: 'cancelled',
        message: 'No Bluetooth device selected. Bluetooth Not Connected.'
      };
    }

    return {
      status: 'discovered',
      device: {
        id: device.id || `ble-${Date.now()}`,
        name: device.name || 'Unnamed BLE Device',
        transport: 'web-bluetooth'
      },
      message: `Discovered "${device.name || 'Unnamed BLE Device'}". Hardware handshake still required before authorization.`
    };
  } catch (err: any) {
    const name = err?.name || '';
    if (name === 'NotFoundError' || name === 'AbortError') {
      return {
        status: 'cancelled',
        message: 'Bluetooth scan cancelled or no compatible nearby device was selected.'
      };
    }
    return {
      status: 'error',
      message: err?.message || 'Bluetooth scan unavailable. Hardware Integration Pending.'
    };
  }
}

export async function probeEsp32Gateway(endpointUrl: string): Promise<Esp32ProbeResult> {
  const validation = validateEsp32EndpointUrl(endpointUrl);
  if (!validation.valid) {
    return {
      reachable: false,
      status: 'Hardware Integration Pending',
      message: validation.error || 'Invalid ESP32 endpoint URL.'
    };
  }

  if (!validation.normalized) {
    return {
      reachable: false,
      status: 'Hardware Integration Pending',
      message: 'No ESP32 gateway endpoint configured. Hardware Integration Pending.'
    };
  }

  if (validation.normalized.startsWith('ws://') || validation.normalized.startsWith('wss://')) {
    return new Promise<Esp32ProbeResult>((resolve) => {
      let settled = false;
      try {
        const ws = new WebSocket(validation.normalized);
        const timer = window.setTimeout(() => {
          if (!settled) {
            settled = true;
            try { ws.close(); } catch {}
            resolve({
              reachable: false,
              status: 'Bluetooth Not Connected',
              message: 'ESP32 WebSocket connection timed out. Hardware Integration Pending.'
            });
          }
        }, 3500);

        ws.onopen = () => {
          if (!settled) {
            settled = true;
            window.clearTimeout(timer);
            try { ws.close(); } catch {}
            resolve({
              reachable: true,
              status: 'Connected',
              message: 'ESP32 WebSocket gateway responded. Ready for BLE handshake.'
            });
          }
        };

        ws.onerror = () => {
          if (!settled) {
            settled = true;
            window.clearTimeout(timer);
            resolve({
              reachable: false,
              status: 'Bluetooth Not Connected',
              message: 'Unable to reach ESP32 WebSocket gateway. Hardware Integration Pending.'
            });
          }
        };
      } catch {
        resolve({
          reachable: false,
          status: 'Hardware Integration Pending',
          message: 'WebSocket connection blocked or unreachable. Hardware Integration Pending.'
        });
      }
    });
  }

  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), 3500);
  try {
    const response = await fetch(`${validation.normalized}/status`, {
      method: 'GET',
      signal: controller.signal
    });
    window.clearTimeout(timeoutId);
    if (!response.ok) {
      return {
        reachable: false,
        status: 'Bluetooth Not Connected',
        message: `ESP32 endpoint returned HTTP ${response.status}. Hardware Integration Pending.`
      };
    }
    return {
      reachable: true,
      status: 'Connected',
      message: 'ESP32 HTTP gateway responded. Ready for BLE authentication handshake.'
    };
  } catch {
    window.clearTimeout(timeoutId);
    return {
      reachable: false,
      status: 'Hardware Integration Pending',
      message: 'ESP32 HTTP gateway did not respond. Hardware Integration Pending.'
    };
  }
}

export function metersToRssi(meters: number): number {
  const clamped = Math.max(1.5, Math.min(6.0, meters));
  // Approximate calibrated BLE RSSI curve (-55 dBm @ 1.5m to -82 dBm @ 6.0m)
  return Math.round(-55 - ((clamped - 1.5) / 4.5) * 27);
}
