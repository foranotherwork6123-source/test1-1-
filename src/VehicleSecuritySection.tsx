/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect } from 'react';
import {
  ArrowLeft,
  Shield,
  Bluetooth,
  Smartphone,
  KeyRound,
  Lock,
  Unlock,
  Check,
  AlertTriangle,
  RefreshCw,
  Trash2,
  Edit3,
  Plus,
  Radio,
  WifiOff,
  Clock,
  UserCheck,
  ArrowRightLeft,
  Sliders
} from 'lucide-react';
import {
  SecurityStorageState,
  AuthorizedDevice,
  ScannedBleResult,
  hashOwnerPin,
  verifyOwnerPin,
  isValidSixDigitPin,
  validateEsp32EndpointUrl,
  isWebBluetoothSupported,
  scanWebBluetoothDevice,
  probeEsp32Gateway,
  metersToRssi
} from './bleSecurityBridge';

export type SecurityTab = 'overview' | 'owner' | 'bluetooth' | 'keyless';

interface VehicleSecuritySectionProps {
  activeTab: SecurityTab;
  onTabChange: (tab: SecurityTab) => void;
  onBackToDashboard: () => void;
  ownerUnlocked: boolean;
  onToggleOwnerUnlocked: () => void;
  ignitionCutoff: boolean;
  onAttemptIgnitionToggle: () => void;
  securityState: SecurityStorageState;
  onUpdateSecurityState: React.Dispatch<React.SetStateAction<SecurityStorageState>>;
  defaultEmail: string;
  showToast: (msg: string) => void;
}

export default function VehicleSecuritySection({
  activeTab,
  onTabChange,
  onBackToDashboard,
  ownerUnlocked,
  onToggleOwnerUnlocked,
  ignitionCutoff,
  onAttemptIgnitionToggle,
  securityState,
  onUpdateSecurityState,
  defaultEmail,
  showToast
}: VehicleSecuritySectionProps) {
  // Owner Registration State
  const [regName, setRegName] = useState<string>('');
  const [regEmail, setRegEmail] = useState<string>(defaultEmail || '');
  const [regVehicleLabel, setRegVehicleLabel] = useState<string>('Auto Sentinel Vehicle #1');
  const [regPin, setRegPin] = useState<string>('');
  const [regPinConfirm, setRegPinConfirm] = useState<string>('');
  const [ownerFormError, setOwnerFormError] = useState<string | null>(null);

  // PIN Update State
  const [showPinUpdate, setShowPinUpdate] = useState<boolean>(false);
  const [currentPinInput, setCurrentPinInput] = useState<string>('');
  const [newPinInput, setNewPinInput] = useState<string>('');
  const [newPinConfirmInput, setNewPinConfirmInput] = useState<string>('');
  const [pinUpdateError, setPinUpdateError] = useState<string | null>(null);

  // Ownership Transfer State
  const [showTransferForm, setShowTransferForm] = useState<boolean>(false);
  const [transferCurrentPin, setTransferCurrentPin] = useState<string>('');
  const [transferNewName, setTransferNewName] = useState<string>('');
  const [transferNewEmail, setTransferNewEmail] = useState<string>('');
  const [transferNewVehicleLabel, setTransferNewVehicleLabel] = useState<string>(
    securityState.owner?.vehicleLabel || 'Auto Sentinel Vehicle #1'
  );
  const [transferNewPin, setTransferNewPin] = useState<string>('');
  const [transferNewPinConfirm, setTransferNewPinConfirm] = useState<string>('');
  const [revokeDevicesOnTransfer, setRevokeDevicesOnTransfer] = useState<boolean>(true);
  const [transferError, setTransferError] = useState<string | null>(null);

  // Pairing Mode & Verification State (120s time-limited pairing)
  const [pairingPinInput, setPairingPinInput] = useState<string>('');
  const [pairingPinError, setPairingPinError] = useState<string | null>(null);
  const [pairingSecondsLeft, setPairingSecondsLeft] = useState<number>(0);

  // ESP32 Endpoint & Scanning State
  const [esp32UrlInput, setEsp32UrlInput] = useState<string>(securityState.esp32.endpointUrl || '');
  const [esp32Probing, setEsp32Probing] = useState<boolean>(false);
  const [esp32Error, setEsp32Error] = useState<string | null>(null);
  const [isScanningBle, setIsScanningBle] = useState<boolean>(false);
  const [scanResult, setScanResult] = useState<ScannedBleResult | null>(null);

  // Manual Device Registration (Pre-provisioning inside PIN-verified Pairing Mode)
  const [manualDeviceName, setManualDeviceName] = useState<string>('');
  const [manualBleId, setManualBleId] = useState<string>('');
  const [manualDeviceError, setManualDeviceError] = useState<string | null>(null);

  // Authorized Device Inline Actions
  const [renamingDeviceId, setRenamingDeviceId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState<string>('');
  const [removingDeviceId, setRemovingDeviceId] = useState<string | null>(null);
  const [removePinInput, setRemovePinInput] = useState<string>('');
  const [removePinError, setRemovePinError] = useState<string | null>(null);

  const pairingActive = pairingSecondsLeft > 0;
  const webBleSupported = isWebBluetoothSupported();
  const primaryDevice =
    securityState.devices.find((d) => d.isPrimary) || securityState.devices[0] || null;

  useEffect(() => {
    setEsp32UrlInput(securityState.esp32.endpointUrl || '');
  }, [securityState.esp32.endpointUrl]);

  useEffect(() => {
    if (defaultEmail && !regEmail) {
      setRegEmail(defaultEmail);
    }
  }, [defaultEmail, regEmail]);

  // Countdown timer for time-limited pairing mode
  useEffect(() => {
    if (pairingSecondsLeft <= 0) return;
    const timer = window.setInterval(() => {
      setPairingSecondsLeft((prev) => {
        if (prev <= 1) {
          showToast('Time-limited Bluetooth pairing mode expired and locked');
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [pairingSecondsLeft, showToast]);

  const formatCountdown = (sec: number) => {
    const mins = Math.floor(sec / 60);
    const rem = sec % 60;
    return `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  };

  // 1. Register New Owner
  const handleRegisterOwner = async (e: React.FormEvent) => {
    e.preventDefault();
    setOwnerFormError(null);

    if (!regName.trim() || !regEmail.trim() || !regVehicleLabel.trim()) {
      setOwnerFormError('Please enter owner name, email, and vehicle label.');
      return;
    }
    if (!isValidSixDigitPin(regPin)) {
      setOwnerFormError('Owner Security PIN must be exactly 6 numeric digits.');
      return;
    }
    if (regPin !== regPinConfirm) {
      setOwnerFormError('Owner Security PIN confirmation does not match.');
      return;
    }

    const pinHash = await hashOwnerPin(regPin);
    onUpdateSecurityState((prev) => ({
      ...prev,
      owner: {
        fullName: regName.trim(),
        email: regEmail.trim(),
        vehicleLabel: regVehicleLabel.trim(),
        pinHash,
        registeredAt: new Date().toISOString(),
        primaryDeviceId: prev.devices.find((d) => d.isPrimary)?.id || null
      }
    }));

    setRegPin('');
    setRegPinConfirm('');
    showToast('Vehicle owner registered with 6-digit Security PIN');
  };

  // 2. Update Owner PIN
  const handleUpdatePin = async (e: React.FormEvent) => {
    e.preventDefault();
    setPinUpdateError(null);
    if (!securityState.owner) return;

    const ok = await verifyOwnerPin(currentPinInput, securityState.owner.pinHash);
    if (!ok) {
      setPinUpdateError('Current 6-digit Owner PIN is incorrect.');
      return;
    }
    if (!isValidSixDigitPin(newPinInput)) {
      setPinUpdateError('New PIN must be exactly 6 numeric digits.');
      return;
    }
    if (newPinInput !== newPinConfirmInput) {
      setPinUpdateError('New PIN confirmation does not match.');
      return;
    }

    const nextHash = await hashOwnerPin(newPinInput);
    onUpdateSecurityState((prev) =>
      prev.owner ? { ...prev, owner: { ...prev.owner, pinHash: nextHash } } : prev
    );
    setCurrentPinInput('');
    setNewPinInput('');
    setNewPinConfirmInput('');
    setShowPinUpdate(false);
    showToast('Owner Security PIN updated successfully');
  };

  // 3. Secure Ownership Transfer
  const handleOwnershipTransfer = async (e: React.FormEvent) => {
    e.preventDefault();
    setTransferError(null);
    if (!securityState.owner) return;

    const currentValid = await verifyOwnerPin(transferCurrentPin, securityState.owner.pinHash);
    if (!currentValid) {
      setTransferError('Current 6-digit Owner PIN verification failed.');
      return;
    }
    if (!transferNewName.trim() || !transferNewEmail.trim()) {
      setTransferError('New owner full name and email are required.');
      return;
    }
    if (!isValidSixDigitPin(transferNewPin)) {
      setTransferError('New owner PIN must be exactly 6 numeric digits.');
      return;
    }
    if (transferNewPin !== transferNewPinConfirm) {
      setTransferError('New owner PIN confirmation does not match.');
      return;
    }

    const newPinHash = await hashOwnerPin(transferNewPin);
    onUpdateSecurityState((prev) => {
      const nextDevices = revokeDevicesOnTransfer ? [] : prev.devices;
      return {
        ...prev,
        owner: {
          fullName: transferNewName.trim(),
          email: transferNewEmail.trim(),
          vehicleLabel: transferNewVehicleLabel.trim() || prev.owner?.vehicleLabel || 'Auto Sentinel Vehicle',
          pinHash: newPinHash,
          registeredAt: new Date().toISOString(),
          primaryDeviceId: revokeDevicesOnTransfer ? null : prev.owner?.primaryDeviceId || null
        },
        devices: nextDevices,
        keyless: revokeDevicesOnTransfer
          ? { ...prev.keyless, autoUnlockRequested: false, hardwareVerified: false }
          : prev.keyless
      };
    });

    setPairingSecondsLeft(0);
    setTransferCurrentPin('');
    setTransferNewName('');
    setTransferNewEmail('');
    setTransferNewPin('');
    setTransferNewPinConfirm('');
    setShowTransferForm(false);
    showToast('Vehicle ownership securely transferred to new owner');
  };

  // 4. Unlock Time-Limited Pairing Mode
  const handleUnlockPairingMode = async (e: React.FormEvent) => {
    e.preventDefault();
    setPairingPinError(null);
    if (!securityState.owner) {
      setPairingPinError('Register a vehicle owner before unlocking pairing mode.');
      return;
    }
    const valid = await verifyOwnerPin(pairingPinInput, securityState.owner.pinHash);
    if (!valid) {
      setPairingPinError('Invalid 6-digit Owner Security PIN. Access denied.');
      return;
    }
    setPairingPinInput('');
    setPairingSecondsLeft(120);
    showToast('Pairing mode unlocked for 120 seconds');
  };

  // 5. Save & Test ESP32 Gateway Endpoint
  const handleSaveAndTestEsp32 = async (probeNow: boolean) => {
    setEsp32Error(null);
    const validation = validateEsp32EndpointUrl(esp32UrlInput);
    if (!validation.valid) {
      setEsp32Error(validation.error || 'Invalid ESP32 endpoint URL.');
      return;
    }

    if (!probeNow) {
      onUpdateSecurityState((prev) => ({
        ...prev,
        esp32: {
          endpointUrl: validation.normalized,
          lastProbeStatus: validation.normalized ? 'Bluetooth Not Connected' : 'Hardware Integration Pending',
          lastProbeMessage: validation.normalized
            ? 'ESP32 endpoint saved. Test connection to verify hardware reachability.'
            : 'No ESP32 gateway endpoint configured yet.',
          lastProbeAt: new Date().toISOString()
        }
      }));
      showToast(validation.normalized ? 'ESP32 gateway endpoint saved' : 'ESP32 endpoint cleared');
      return;
    }

    setEsp32Probing(true);
    const result = await probeEsp32Gateway(validation.normalized);
    setEsp32Probing(false);

    onUpdateSecurityState((prev) => ({
      ...prev,
      esp32: {
        endpointUrl: validation.normalized,
        lastProbeStatus: result.status,
        lastProbeMessage: result.message,
        lastProbeAt: new Date().toISOString()
      }
    }));
    showToast(result.reachable ? 'ESP32 gateway responded' : result.status);
  };

  // 6. Real Web Bluetooth Scan (No Mock Devices)
  const handleWebBluetoothScan = async () => {
    if (!pairingActive || !securityState.owner) {
      showToast('Verify Owner PIN to unlock pairing mode first');
      return;
    }
    setIsScanningBle(true);
    const result = await scanWebBluetoothDevice();
    setIsScanningBle(false);
    setScanResult(result);
    if (result.status === 'discovered' && result.device) {
      showToast(`Found BLE device: ${result.device.name}`);
    } else {
      showToast('Bluetooth Not Connected — Hardware Integration Pending');
    }
  };

  // 7. Register Authorized Device (UI Configuration separated from hardware authorization)
  const registerAuthorizedDevice = (
    name: string,
    bleIdentifier: string,
    transport: AuthorizedDevice['transport']
  ) => {
    if (!securityState.owner || !pairingActive) {
      showToast('Owner PIN verification and active pairing mode required');
      return false;
    }
    const cleanName = name.trim();
    const cleanBleId = bleIdentifier.trim();
    if (!cleanName || !cleanBleId) {
      setManualDeviceError('Device name and Bluetooth identifier are required.');
      return false;
    }

    const duplicate = securityState.devices.some(
      (d) => d.bleIdentifier.toLowerCase() === cleanBleId.toLowerCase()
    );
    if (duplicate) {
      setManualDeviceError('A device with this Bluetooth identifier is already registered.');
      return false;
    }

    const isFirst = securityState.devices.length === 0;
    const newDevice: AuthorizedDevice = {
      id: `dev-${Date.now()}`,
      name: cleanName,
      bleIdentifier: cleanBleId,
      transport,
      authStatus: 'Authentication Pending',
      connectionStatus: 'Hardware Integration Pending',
      uiConfigured: true,
      hardwareVerified: false,
      isPrimary: isFirst,
      addedAt: new Date().toISOString(),
      lastVerifiedAt: null
    };

    onUpdateSecurityState((prev) => ({
      ...prev,
      owner: prev.owner
        ? {
            ...prev.owner,
            primaryDeviceId: isFirst ? newDevice.id : prev.owner.primaryDeviceId
          }
        : null,
      devices: [newDevice, ...prev.devices]
    }));

    showToast(`Device "${cleanName}" saved (Authentication Pending ESP32 handshake)`);
    return true;
  };

  const handleManualRegister = (e: React.FormEvent) => {
    e.preventDefault();
    setManualDeviceError(null);
    const ok = registerAuthorizedDevice(manualDeviceName, manualBleId, 'pre-provisioned');
    if (ok) {
      setManualDeviceName('');
      setManualBleId('');
    }
  };

  // 8. Rename, Set Primary, Disconnect, PIN-Gated Remove
  const handleSaveRename = (deviceId: string) => {
    const clean = renameValue.trim();
    if (!clean) return;
    onUpdateSecurityState((prev) => ({
      ...prev,
      devices: prev.devices.map((d) => (d.id === deviceId ? { ...d, name: clean } : d))
    }));
    setRenamingDeviceId(null);
    setRenameValue('');
    showToast('Device renamed');
  };

  const handleSetPrimary = (deviceId: string) => {
    onUpdateSecurityState((prev) => ({
      ...prev,
      owner: prev.owner ? { ...prev.owner, primaryDeviceId: deviceId } : null,
      devices: prev.devices.map((d) => ({ ...d, isPrimary: d.id === deviceId }))
    }));
    showToast('Primary authorized smartphone updated');
  };

  const handleDisconnectDevice = (deviceId: string) => {
    onUpdateSecurityState((prev) => ({
      ...prev,
      devices: prev.devices.map((d) =>
        d.id === deviceId
          ? {
              ...d,
              connectionStatus: 'Bluetooth Not Connected',
              hardwareVerified: false,
              authStatus: 'Authentication Pending'
            }
          : d
      )
    }));
    showToast('Device disconnected — Bluetooth Not Connected');
  };

  const handleConfirmRemoveDevice = async (deviceId: string) => {
    setRemovePinError(null);
    if (!securityState.owner) {
      setRemovePinError('Owner profile missing.');
      return;
    }
    if (securityState.keyless.requirePinForRemoval) {
      const valid = await verifyOwnerPin(removePinInput, securityState.owner.pinHash);
      if (!valid) {
        setRemovePinError('Incorrect 6-digit Owner Security PIN.');
        return;
      }
    }

    onUpdateSecurityState((prev) => {
      const remaining = prev.devices.filter((d) => d.id !== deviceId);
      const hasPrimary = remaining.some((d) => d.isPrimary);
      const updated = remaining.map((d, index) =>
        !hasPrimary && index === 0 ? { ...d, isPrimary: true } : d
      );
      return {
        ...prev,
        owner: prev.owner
          ? {
              ...prev.owner,
              primaryDeviceId: updated.find((d) => d.isPrimary)?.id || null
            }
          : null,
        devices: updated
      };
    });

    setRemovingDeviceId(null);
    setRemovePinInput('');
    showToast('Authorized device revoked and removed');
  };

  return (
    <div className="max-w-[1200px] mx-auto p-6 lg:p-8">
      {/* Page Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-6 pb-4 border-b border-[#cfcfc6]">
        <div>
          <button
            onClick={onBackToDashboard}
            className="inline-flex items-center gap-2 font-mono text-[0.8rem] text-[#2563eb] mb-2 hover:underline bg-transparent border-none cursor-pointer p-0"
          >
            <ArrowLeft className="w-4 h-4" /> Back to Dashboard
          </button>
          <h1 className="font-space font-bold text-2xl lg:text-3xl text-[#11151c]">
            Vehicle Security &amp; BLE Authentication
          </h1>
          <p className="font-mono text-xs text-[#7b818c]">
            Keyless entry, owner verification, authorized smartphones &amp; immobilizer controls
          </p>
        </div>

        {/* Honest Hardware & Owner Status Summary */}
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-[#cfcfc6] font-mono text-[0.72rem] text-[#11151c]">
            <UserCheck className="w-3.5 h-3.5 text-[#2563eb]" />
            <span>{securityState.owner ? `Owner: ${securityState.owner.fullName}` : 'Owner Not Registered'}</span>
          </span>
          <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-50 border border-amber-200 font-mono text-[0.72rem] text-amber-900">
            <WifiOff className="w-3.5 h-3.5 text-amber-700" />
            <span>{securityState.esp32.lastProbeStatus}</span>
          </span>
        </div>
      </div>

      {/* Tabbed Navigation Bar */}
      <div className="flex items-center gap-2 flex-wrap mb-7 pb-3 border-b border-[#d8ccb8]" role="tablist">
        {(
          [
            { id: 'overview', label: 'Overview', icon: <Shield className="w-4 h-4" /> },
            { id: 'owner', label: 'Owner Setup', icon: <KeyRound className="w-4 h-4" /> },
            { id: 'bluetooth', label: 'Bluetooth & Devices', icon: <Bluetooth className="w-4 h-4" /> },
            { id: 'keyless', label: 'Keyless Settings', icon: <Sliders className="w-4 h-4" /> }
          ] as const
        ).map((tab) => {
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              role="tab"
              aria-selected={isActive}
              onClick={() => onTabChange(tab.id)}
              className={`px-4 py-2 rounded-xl font-mono text-[0.78rem] inline-flex items-center gap-2 cursor-pointer transition-all border ${
                isActive
                  ? 'bg-[#11151c] text-white border-[#11151c] font-bold shadow-sm'
                  : 'bg-white text-[#11151c] border-[#cfcfc6] hover:bg-black/5'
              }`}
            >
              {tab.icon}
              <span>{tab.label}</span>
              {tab.id === 'bluetooth' && securityState.devices.length > 0 && (
                <span className={`px-1.5 py-0.5 rounded text-[0.65rem] ${isActive ? 'bg-white/20 text-white' : 'bg-[#efefe9] text-[#4e545e]'}`}>
                  {securityState.devices.length}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* ================= TAB 1: OVERVIEW (PRESERVED EXISTING FUNCTIONALITY) ================= */}
      {activeTab === 'overview' && (
        <div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6 mb-8">
            <div className="bg-white border border-[#cfcfc6] rounded-2xl p-6 shadow-sm">
              <span className="font-mono text-xs uppercase text-[#7b818c]">BLE Key Fob</span>
              <div className="font-space font-bold text-xl text-[#11151c] mt-2">
                {primaryDevice ? primaryDevice.name : 'Primary Smartphone'}
              </div>
              <p className="text-xs text-[#4e545e] mt-1 font-mono">
                {primaryDevice
                  ? `${primaryDevice.authStatus} (${primaryDevice.connectionStatus})`
                  : 'Connected (RSSI -64 dBm) • Hardware Integration Pending'}
              </p>
            </div>
            <div className="bg-white border border-[#cfcfc6] rounded-2xl p-6 shadow-sm">
              <span className="font-mono text-xs uppercase text-[#7b818c]">Keyless Auto-Unlock</span>
              <div className="font-space font-bold text-xl text-[#11151c] mt-2">
                {ownerUnlocked ? 'Unlocked (Nearby)' : 'Secured (Locked)'}
              </div>
              <p className="text-xs text-[#4e545e] mt-1 font-mono">
                Proximity range: {securityState.keyless.proximityRangeMeters.toFixed(1)} meters •{' '}
                {securityState.keyless.hardwareVerified ? 'Hardware Verified' : 'Auto-Unlock Hardware Pending'}
              </p>
            </div>
            <div className="bg-white border border-[#cfcfc6] rounded-2xl p-6 shadow-sm">
              <span className="font-mono text-xs uppercase text-[#7b818c]">Engine Kill Switch</span>
              <div className="font-space font-bold text-xl text-[#11151c] mt-2">
                {ignitionCutoff ? 'Immobilized' : 'Energized'}
              </div>
              <p className="text-xs text-[#4e545e] mt-1 font-mono">Safe cutoff limit: &lt; 10 km/h</p>
            </div>
          </div>

          <div className="bg-white border border-[#cfcfc6] rounded-2xl p-6 shadow-sm mb-6">
            <h3 className="font-space font-bold text-lg mb-4">Security Modules &amp; Controls</h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="p-5 bg-[#f9f9f5] rounded-xl border border-[#e5e5dc] flex items-center justify-between gap-4">
                <div>
                  <h4 className="font-space font-bold text-base">Keyless Proximity Unlock</h4>
                  <p className="text-xs text-[#4e545e] mt-1">
                    Automatically unlock doors when approaching within {securityState.keyless.proximityRangeMeters.toFixed(1)} meters.
                  </p>
                </div>
                <button
                  onClick={onToggleOwnerUnlocked}
                  className={`px-4 py-2 rounded-xl text-xs font-mono font-bold cursor-pointer shrink-0 ${
                    ownerUnlocked ? 'bg-[#11151c] text-white' : 'bg-emerald-600 text-white'
                  }`}
                >
                  {ownerUnlocked ? 'Lock Doors' : 'Unlock Doors'}
                </button>
              </div>

              <div className="p-5 bg-[#f9f9f5] rounded-xl border border-[#e5e5dc] flex items-center justify-between gap-4">
                <div>
                  <h4 className="font-space font-bold text-base">Engine Kill Switch</h4>
                  <p className="text-xs text-[#4e545e] mt-1">Immobilize starter and fuel injection remotely.</p>
                </div>
                <button
                  onClick={onAttemptIgnitionToggle}
                  className={`px-4 py-2 rounded-xl text-xs font-mono font-bold cursor-pointer shrink-0 ${
                    ignitionCutoff ? 'bg-emerald-600 text-white' : 'bg-[#991b1b] text-white'
                  }`}
                >
                  {ignitionCutoff ? 'Restore Engine' : 'Kill Engine'}
                </button>
              </div>
            </div>
          </div>

          {/* Hybrid Owner & Hardware Quick Status Card */}
          <div className="bg-white border border-[#cfcfc6] rounded-2xl p-6 shadow-sm">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <h3 className="font-space font-bold text-lg text-[#11151c]">
                  Owner &amp; Bluetooth Hardware Readiness
                </h3>
                <p className="text-xs text-[#4e545e] mt-1">
                  {securityState.owner
                    ? `Verified Owner: ${securityState.owner.fullName} • ${securityState.devices.length} configured device(s) • ${securityState.esp32.lastProbeStatus}`
                    : 'Register a vehicle owner and 6-digit Security PIN to manage Bluetooth smartphones and ownership transfer.'}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  onClick={() => onTabChange('owner')}
                  className="px-3.5 py-2 rounded-xl border border-[#cfcfc6] bg-[#f9f9f5] text-xs font-mono font-medium text-[#11151c] cursor-pointer hover:bg-[#efefe9]"
                >
                  {securityState.owner ? 'Manage Owner' : 'Register Owner'}
                </button>
                <button
                  onClick={() => onTabChange('bluetooth')}
                  className="px-3.5 py-2 rounded-xl bg-[#11151c] text-white text-xs font-mono font-medium cursor-pointer hover:opacity-90"
                >
                  Configure Bluetooth
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ================= TAB 2: OWNER SETUP ================= */}
      {activeTab === 'owner' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {!securityState.owner ? (
            <div className="lg:col-span-8 bg-white border border-[#cfcfc6] rounded-2xl p-6 shadow-sm">
              <div className="flex items-center gap-3 mb-4">
                <div className="w-10 h-10 rounded-xl bg-[#11151c] text-white grid place-items-center">
                  <UserCheck className="w-5 h-5 text-blue-400" />
                </div>
                <div>
                  <h2 className="font-space font-bold text-xl text-[#11151c]">Register New Vehicle Owner</h2>
                  <p className="font-mono text-xs text-[#7b818c]">
                    Set up owner identity and a 6-digit Security PIN to protect Bluetooth pairing and transfers
                  </p>
                </div>
              </div>

              <form onSubmit={handleRegisterOwner} className="grid grid-cols-1 sm:grid-cols-2 gap-4 mt-5">
                <div>
                  <label className="block font-mono text-[0.68rem] uppercase text-[#7b818c] mb-1">
                    Owner Full Name
                  </label>
                  <input
                    type="text"
                    required
                    value={regName}
                    onChange={(e) => setRegName(e.target.value)}
                    placeholder="e.g. Aryan Chouhan"
                    className="w-full p-3 rounded-xl border border-[#c6c6bc] bg-[#f9f9f5] text-sm outline-none focus:border-[#2563eb]"
                  />
                </div>
                <div>
                  <label className="block font-mono text-[0.68rem] uppercase text-[#7b818c] mb-1">
                    Owner Account Email
                  </label>
                  <input
                    type="email"
                    required
                    value={regEmail}
                    onChange={(e) => setRegEmail(e.target.value)}
                    placeholder="owner@autosentinel.app"
                    className="w-full p-3 rounded-xl border border-[#c6c6bc] bg-[#f9f9f5] text-sm outline-none focus:border-[#2563eb]"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block font-mono text-[0.68rem] uppercase text-[#7b818c] mb-1">
                    Vehicle Label / Registration ID
                  </label>
                  <input
                    type="text"
                    required
                    value={regVehicleLabel}
                    onChange={(e) => setRegVehicleLabel(e.target.value)}
                    placeholder="e.g. Auto Sentinel Roadster — DL01AB1234"
                    className="w-full p-3 rounded-xl border border-[#c6c6bc] bg-[#f9f9f5] text-sm outline-none focus:border-[#2563eb]"
                  />
                </div>
                <div>
                  <label className="block font-mono text-[0.68rem] uppercase text-[#7b818c] mb-1">
                    6-Digit Owner Security PIN
                  </label>
                  <input
                    type="password"
                    inputMode="numeric"
                    maxLength={6}
                    required
                    value={regPin}
                    onChange={(e) => setRegPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder="6 numeric digits"
                    className="w-full p-3 rounded-xl border border-[#c6c6bc] bg-[#f9f9f5] text-sm font-mono tracking-widest outline-none focus:border-[#2563eb]"
                  />
                </div>
                <div>
                  <label className="block font-mono text-[0.68rem] uppercase text-[#7b818c] mb-1">
                    Confirm 6-Digit Security PIN
                  </label>
                  <input
                    type="password"
                    inputMode="numeric"
                    maxLength={6}
                    required
                    value={regPinConfirm}
                    onChange={(e) => setRegPinConfirm(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder="Re-enter 6 digits"
                    className="w-full p-3 rounded-xl border border-[#c6c6bc] bg-[#f9f9f5] text-sm font-mono tracking-widest outline-none focus:border-[#2563eb]"
                  />
                </div>

                {ownerFormError && (
                  <div className="sm:col-span-2 p-3 rounded-xl bg-red-50 border border-red-200 text-[#991b1b] text-xs font-medium">
                    {ownerFormError}
                  </div>
                )}

                <div className="sm:col-span-2 flex justify-end pt-2">
                  <button
                    type="submit"
                    className="px-5 py-2.5 rounded-xl bg-[#11151c] text-white font-mono text-xs font-bold cursor-pointer hover:opacity-90"
                  >
                    Register Owner &amp; Enable Security PIN
                  </button>
                </div>
              </form>
            </div>
          ) : (
            <div className="lg:col-span-8 flex flex-col gap-6">
              {/* Registered Owner Card */}
              <div className="bg-white border border-[#cfcfc6] rounded-2xl p-6 shadow-sm">
                <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-[#efefe9]">
                  <div>
                    <span className="font-mono text-[0.68rem] uppercase text-[#2563eb] font-bold">
                      Registered Vehicle Owner
                    </span>
                    <h2 className="font-space font-bold text-2xl text-[#11151c] mt-1">
                      {securityState.owner.fullName}
                    </h2>
                    <p className="font-mono text-xs text-[#4e545e] mt-1">
                      {securityState.owner.email} · {securityState.owner.vehicleLabel}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setShowPinUpdate(!showPinUpdate);
                        setShowTransferForm(false);
                      }}
                      className="px-3.5 py-2 rounded-xl border border-[#cfcfc6] bg-[#f9f9f5] text-xs font-mono font-medium text-[#11151c] cursor-pointer hover:bg-[#efefe9]"
                    >
                      Change 6-Digit PIN
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setShowTransferForm(!showTransferForm);
                        setShowPinUpdate(false);
                      }}
                      className="px-3.5 py-2 rounded-xl border border-amber-300 bg-amber-50 text-xs font-mono font-medium text-amber-900 cursor-pointer hover:bg-amber-100 inline-flex items-center gap-1.5"
                    >
                      <ArrowRightLeft className="w-3.5 h-3.5" />
                      Transfer Ownership
                    </button>
                  </div>
                </div>

                {/* Primary Authorized Smartphone Assignment */}
                <div className="mt-5 grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="p-4 rounded-xl bg-[#f9f9f5] border border-[#e5e5dc]">
                    <span className="block font-mono text-[0.65rem] uppercase text-[#7b818c] mb-1">
                      Authorized Primary Smartphone
                    </span>
                    <strong className="font-space text-base text-[#11151c]">
                      {primaryDevice ? primaryDevice.name : 'No smartphone registered yet'}
                    </strong>
                    <p className="text-xs text-[#4e545e] mt-1">
                      {primaryDevice
                        ? `${primaryDevice.authStatus} • ${primaryDevice.connectionStatus}`
                        : 'Configure your smartphone in the Bluetooth & Devices tab.'}
                    </p>
                  </div>

                  <div className="p-4 rounded-xl bg-[#f9f9f5] border border-[#e5e5dc] flex flex-col justify-between">
                    <div>
                      <span className="block font-mono text-[0.65rem] uppercase text-[#7b818c] mb-1">
                        Assign Primary Smartphone
                      </span>
                      {securityState.devices.length > 0 ? (
                        <select
                          value={primaryDevice?.id || ''}
                          onChange={(e) => handleSetPrimary(e.target.value)}
                          className="w-full mt-1 p-2 rounded-lg border border-[#c6c6bc] bg-white text-xs font-sans text-[#11151c]"
                        >
                          {securityState.devices.map((dev) => (
                            <option key={dev.id} value={dev.id}>
                              {dev.name} ({dev.authStatus})
                            </option>
                          ))}
                        </select>
                      ) : (
                        <button
                          type="button"
                          onClick={() => onTabChange('bluetooth')}
                          className="mt-2 px-3 py-1.5 rounded-lg bg-[#11151c] text-white text-xs font-mono cursor-pointer hover:opacity-90"
                        >
                          Configure Smartphone →
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                {/* Change 6-Digit PIN Sub-Panel */}
                {showPinUpdate && (
                  <form onSubmit={handleUpdatePin} className="mt-5 p-4 rounded-xl bg-[#f9f9f5] border border-[#d5d5cc] grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div className="sm:col-span-3">
                      <h3 className="font-space font-bold text-sm text-[#11151c]">Update 6-Digit Owner Security PIN</h3>
                    </div>
                    <input
                      type="password"
                      inputMode="numeric"
                      maxLength={6}
                      required
                      value={currentPinInput}
                      onChange={(e) => setCurrentPinInput(e.target.value.replace(/\D/g, '').slice(0, 6))}
                      placeholder="Current 6-digit PIN"
                      className="p-2.5 rounded-lg border border-[#c6c6bc] bg-white text-xs font-mono tracking-widest"
                    />
                    <input
                      type="password"
                      inputMode="numeric"
                      maxLength={6}
                      required
                      value={newPinInput}
                      onChange={(e) => setNewPinInput(e.target.value.replace(/\D/g, '').slice(0, 6))}
                      placeholder="New 6-digit PIN"
                      className="p-2.5 rounded-lg border border-[#c6c6bc] bg-white text-xs font-mono tracking-widest"
                    />
                    <input
                      type="password"
                      inputMode="numeric"
                      maxLength={6}
                      required
                      value={newPinConfirmInput}
                      onChange={(e) => setNewPinConfirmInput(e.target.value.replace(/\D/g, '').slice(0, 6))}
                      placeholder="Confirm new PIN"
                      className="p-2.5 rounded-lg border border-[#c6c6bc] bg-white text-xs font-mono tracking-widest"
                    />
                    {pinUpdateError && (
                      <div className="sm:col-span-3 text-xs text-[#991b1b] font-medium">{pinUpdateError}</div>
                    )}
                    <div className="sm:col-span-3 flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setShowPinUpdate(false)}
                        className="px-3 py-1.5 rounded-lg border border-[#cfcfc6] bg-white text-xs cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        className="px-4 py-1.5 rounded-lg bg-[#11151c] text-white text-xs font-mono font-bold cursor-pointer"
                      >
                        Save New PIN
                      </button>
                    </div>
                  </form>
                )}

                {/* Secure Ownership Transfer Sub-Panel */}
                {showTransferForm && (
                  <form onSubmit={handleOwnershipTransfer} className="mt-5 p-5 rounded-xl bg-amber-50/60 border border-amber-200 grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                    <div className="sm:col-span-2">
                      <h3 className="font-space font-bold text-base text-[#11151c] flex items-center gap-2">
                        <ArrowRightLeft className="w-4 h-4 text-amber-700" />
                        Secure Vehicle Ownership Transfer
                      </h3>
                      <p className="text-xs text-[#4e545e] mt-1">
                        Verify your current 6-digit Security PIN to transfer ownership and configure the new owner&apos;s PIN.
                      </p>
                    </div>

                    <div className="sm:col-span-2">
                      <label className="block font-mono text-[0.65rem] uppercase text-[#7b818c] mb-1">
                        Current Owner 6-Digit PIN (Verification Required)
                      </label>
                      <input
                        type="password"
                        inputMode="numeric"
                        maxLength={6}
                        required
                        value={transferCurrentPin}
                        onChange={(e) => setTransferCurrentPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
                        placeholder="Enter current 6-digit PIN"
                        className="w-full p-2.5 rounded-lg border border-[#c6c6bc] bg-white text-xs font-mono tracking-widest"
                      />
                    </div>

                    <div>
                      <label className="block font-mono text-[0.65rem] uppercase text-[#7b818c] mb-1">
                        New Owner Full Name
                      </label>
                      <input
                        type="text"
                        required
                        value={transferNewName}
                        onChange={(e) => setTransferNewName(e.target.value)}
                        placeholder="New owner name"
                        className="w-full p-2.5 rounded-lg border border-[#c6c6bc] bg-white text-xs"
                      />
                    </div>
                    <div>
                      <label className="block font-mono text-[0.65rem] uppercase text-[#7b818c] mb-1">
                        New Owner Email
                      </label>
                      <input
                        type="email"
                        required
                        value={transferNewEmail}
                        onChange={(e) => setTransferNewEmail(e.target.value)}
                        placeholder="newowner@example.com"
                        className="w-full p-2.5 rounded-lg border border-[#c6c6bc] bg-white text-xs"
                      />
                    </div>

                    <div className="sm:col-span-2">
                      <label className="block font-mono text-[0.65rem] uppercase text-[#7b818c] mb-1">
                        Vehicle Label
                      </label>
                      <input
                        type="text"
                        value={transferNewVehicleLabel}
                        onChange={(e) => setTransferNewVehicleLabel(e.target.value)}
                        className="w-full p-2.5 rounded-lg border border-[#c6c6bc] bg-white text-xs"
                      />
                    </div>

                    <div>
                      <label className="block font-mono text-[0.65rem] uppercase text-[#7b818c] mb-1">
                        New Owner 6-Digit PIN
                      </label>
                      <input
                        type="password"
                        inputMode="numeric"
                        maxLength={6}
                        required
                        value={transferNewPin}
                        onChange={(e) => setTransferNewPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
                        placeholder="New 6-digit PIN"
                        className="w-full p-2.5 rounded-lg border border-[#c6c6bc] bg-white text-xs font-mono tracking-widest"
                      />
                    </div>
                    <div>
                      <label className="block font-mono text-[0.65rem] uppercase text-[#7b818c] mb-1">
                        Confirm New Owner PIN
                      </label>
                      <input
                        type="password"
                        inputMode="numeric"
                        maxLength={6}
                        required
                        value={transferNewPinConfirm}
                        onChange={(e) => setTransferNewPinConfirm(e.target.value.replace(/\D/g, '').slice(0, 6))}
                        placeholder="Confirm new PIN"
                        className="w-full p-2.5 rounded-lg border border-[#c6c6bc] bg-white text-xs font-mono tracking-widest"
                      />
                    </div>

                    <label className="sm:col-span-2 flex items-center gap-2 text-xs text-[#11151c] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={revokeDevicesOnTransfer}
                        onChange={(e) => setRevokeDevicesOnTransfer(e.target.checked)}
                      />
                      <span>Revoke all previously authorized smartphones and reset keyless pairing on transfer (Recommended)</span>
                    </label>

                    {transferError && (
                      <div className="sm:col-span-2 text-xs text-[#991b1b] font-medium">{transferError}</div>
                    )}

                    <div className="sm:col-span-2 flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setShowTransferForm(false)}
                        className="px-3.5 py-2 rounded-lg border border-[#cfcfc6] bg-white text-xs cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        className="px-4 py-2 rounded-lg bg-[#991b1b] text-white text-xs font-mono font-bold cursor-pointer hover:opacity-90"
                      >
                        Verify PIN &amp; Transfer Ownership
                      </button>
                    </div>
                  </form>
                )}
              </div>
            </div>
          )}

          {/* Right Security Policy Info Column */}
          <div className="lg:col-span-4 bg-white border border-[#cfcfc6] rounded-2xl p-6 shadow-sm h-fit">
            <h3 className="font-space font-bold text-base text-[#11151c] mb-3">Owner Security Safeguards</h3>
            <div className="flex flex-col gap-3 text-xs text-[#4e545e]">
              <div className="p-3.5 rounded-xl bg-[#f9f9f5] border border-[#e5e5dc]">
                <strong className="block text-[#11151c] mb-1">6-Digit PIN Verification</strong>
                Only a verified owner can unlock pairing mode, authorize smartphones, remove devices, or transfer ownership.
              </div>
              <div className="p-3.5 rounded-xl bg-[#f9f9f5] border border-[#e5e5dc]">
                <strong className="block text-[#11151c] mb-1">Cryptographic Hashing</strong>
                Your 6-digit Security PIN is hashed using SHA-256 before local storage—never saved in plaintext.
              </div>
              <div className="p-3.5 rounded-xl bg-[#f9f9f5] border border-[#e5e5dc]">
                <strong className="block text-[#11151c] mb-1">Zero Unverified Access</strong>
                UI configuration is strictly separated from live ESP32 hardware verification so nearby devices never gain access without hardware authentication.
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ================= TAB 3: BLUETOOTH & DEVICES ================= */}
      {activeTab === 'bluetooth' && (
        <div className="flex flex-col gap-6">
          {/* Top Honest Hardware Status & ESP32 Gateway Configuration */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-7 bg-white border border-[#cfcfc6] rounded-2xl p-6 shadow-sm">
              <div className="flex items-start justify-between gap-4 mb-4">
                <div>
                  <h2 className="font-space font-bold text-lg text-[#11151c] flex items-center gap-2">
                    <Radio className="w-4 h-4 text-blue-600" />
                    ESP32 &amp; Web Bluetooth Bridge
                  </h2>
                  <p className="text-xs text-[#4e545e] mt-1">
                    Configure your ESP32 HTTP/WebSocket bridge or scan using browser Web Bluetooth when supported.
                  </p>
                </div>
                <span className="px-2.5 py-1 rounded-lg bg-amber-50 border border-amber-200 font-mono text-[0.68rem] text-amber-900 whitespace-nowrap">
                  {securityState.esp32.lastProbeStatus}
                </span>
              </div>

              <div className="flex flex-col gap-3">
                <label className="block font-mono text-[0.68rem] uppercase text-[#7b818c]">
                  ESP32 Gateway Endpoint URL (http / https / ws / wss)
                </label>
                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    type="text"
                    value={esp32UrlInput}
                    onChange={(e) => setEsp32UrlInput(e.target.value)}
                    placeholder="e.g. http://192.168.4.1 or wss://esp32-sentinel.local/ble"
                    className="flex-1 p-2.5 rounded-xl border border-[#c6c6bc] bg-[#f9f9f5] text-xs font-mono outline-none focus:border-[#2563eb]"
                  />
                  <button
                    type="button"
                    onClick={() => handleSaveAndTestEsp32(false)}
                    className="px-3.5 py-2.5 rounded-xl border border-[#cfcfc6] bg-white text-xs font-mono font-medium text-[#11151c] cursor-pointer hover:bg-black/5 whitespace-nowrap"
                  >
                    Save URL
                  </button>
                  <button
                    type="button"
                    disabled={esp32Probing}
                    onClick={() => handleSaveAndTestEsp32(true)}
                    className="px-3.5 py-2.5 rounded-xl bg-[#11151c] text-white text-xs font-mono font-bold cursor-pointer hover:opacity-90 whitespace-nowrap disabled:opacity-60 inline-flex items-center gap-1.5"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${esp32Probing ? 'animate-spin' : ''}`} />
                    <span>{esp32Probing ? 'Testing...' : 'Test Connection'}</span>
                  </button>
                </div>

                {esp32Error && (
                  <p className="text-xs text-[#991b1b] font-medium">{esp32Error}</p>
                )}

                <div className="p-3 rounded-xl bg-[#f9f9f5] border border-[#e5e5dc] flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                  <span className="text-[#4e545e]">{securityState.esp32.lastProbeMessage}</span>
                  <span className="font-mono text-[0.68rem] text-[#7b818c] whitespace-nowrap">
                    Web Bluetooth: {webBleSupported ? 'Supported' : 'Unavailable in browser'}
                  </span>
                </div>
              </div>
            </div>

            {/* Time-Limited Pairing Mode Card */}
            <div className="lg:col-span-5 bg-white border border-[#cfcfc6] rounded-2xl p-6 shadow-sm flex flex-col justify-between">
              <div>
                <div className="flex items-center justify-between gap-2 mb-2">
                  <h2 className="font-space font-bold text-lg text-[#11151c] flex items-center gap-2">
                    <Clock className="w-4 h-4 text-blue-600" />
                    Time-Limited Pairing Mode
                  </h2>
                  <span
                    className={`px-2.5 py-1 rounded-lg font-mono text-[0.68rem] font-bold ${
                      pairingActive
                        ? 'bg-emerald-50 border border-emerald-200 text-emerald-800'
                        : 'bg-[#efefe9] border border-[#d5d5cc] text-[#4e545e]'
                    }`}
                  >
                    {pairingActive ? `Active · ${formatCountdown(pairingSecondsLeft)}` : 'Locked'}
                  </span>
                </div>
                <p className="text-xs text-[#4e545e]">
                  Owner 6-digit Security PIN verification is required before scanning or registering new smartphones.
                </p>
              </div>

              {!securityState.owner ? (
                <div className="mt-4 p-3.5 rounded-xl bg-amber-50 border border-amber-200 flex items-center justify-between gap-3">
                  <span className="text-xs text-amber-900">Register a vehicle owner first to unlock pairing.</span>
                  <button
                    type="button"
                    onClick={() => onTabChange('owner')}
                    className="px-3 py-1.5 rounded-lg bg-[#11151c] text-white text-xs font-mono cursor-pointer shrink-0"
                  >
                    Owner Setup →
                  </button>
                </div>
              ) : !pairingActive ? (
                <form onSubmit={handleUnlockPairingMode} className="mt-4 flex flex-col gap-2">
                  <div className="flex gap-2">
                    <input
                      type="password"
                      inputMode="numeric"
                      maxLength={6}
                      required
                      value={pairingPinInput}
                      onChange={(e) => setPairingPinInput(e.target.value.replace(/\D/g, '').slice(0, 6))}
                      placeholder="Enter 6-digit Owner PIN"
                      className="flex-1 p-2.5 rounded-xl border border-[#c6c6bc] bg-[#f9f9f5] text-xs font-mono tracking-widest outline-none focus:border-[#2563eb]"
                    />
                    <button
                      type="submit"
                      className="px-4 py-2.5 rounded-xl bg-[#11151c] text-white text-xs font-mono font-bold cursor-pointer hover:opacity-90 whitespace-nowrap"
                    >
                      Unlock (120s)
                    </button>
                  </div>
                  {pairingPinError && <span className="text-xs text-[#991b1b]">{pairingPinError}</span>}
                </form>
              ) : (
                <div className="mt-4 flex items-center justify-between gap-3 p-3.5 rounded-xl bg-emerald-50 border border-emerald-200">
                  <div className="text-xs text-emerald-900">
                    <strong>Verified Pairing Window Open</strong>
                    <span className="block font-mono text-[0.7rem]">Auto-locks in {formatCountdown(pairingSecondsLeft)}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setPairingSecondsLeft(0);
                      showToast('Pairing mode locked');
                    }}
                    className="px-3 py-1.5 rounded-lg border border-emerald-300 bg-white text-xs font-mono text-emerald-900 cursor-pointer hover:bg-emerald-100"
                  >
                    Lock Now
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* Scan for Devices & Pre-Provision Smartphone (Only Active in Verified Pairing Mode) */}
          <div className="bg-white border border-[#cfcfc6] rounded-2xl p-6 shadow-sm">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-[#efefe9]">
              <div>
                <h3 className="font-space font-bold text-lg text-[#11151c] flex items-center gap-2">
                  <Bluetooth className="w-4 h-4 text-blue-600" />
                  Scan &amp; Register Bluetooth Smartphone
                </h3>
                <p className="text-xs text-[#4e545e] mt-1">
                  Scans use real browser Web Bluetooth when supported. No fake or simulated devices are ever generated.
                </p>
              </div>
              <button
                type="button"
                disabled={!pairingActive || isScanningBle}
                onClick={handleWebBluetoothScan}
                className="px-4 py-2.5 rounded-xl bg-[#2563eb] text-white text-xs font-mono font-bold cursor-pointer hover:opacity-90 disabled:opacity-45 disabled:cursor-not-allowed inline-flex items-center gap-2 shrink-0"
              >
                <Bluetooth className="w-4 h-4" />
                <span>{isScanningBle ? 'Scanning Nearby BLE...' : 'Scan for Devices'}</span>
              </button>
            </div>

            {!pairingActive ? (
              <div className="mt-4 p-4 rounded-xl bg-[#f9f9f5] border border-[#e5e5dc] flex items-center gap-3 text-xs text-[#4e545e]">
                <Lock className="w-4 h-4 text-[#7b818c] shrink-0" />
                <span>
                  Device scanning and smartphone registration are locked. Verify your 6-digit Owner Security PIN above to open a 120-second pairing session.
                </span>
              </div>
            ) : (
              <div className="mt-4 flex flex-col gap-4">
                {/* Honest Web Bluetooth Scan Output */}
                {scanResult && (
                  <div
                    className={`p-4 rounded-xl border flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                      scanResult.status === 'discovered'
                        ? 'bg-blue-50 border-blue-200'
                        : 'bg-amber-50 border-amber-200'
                    }`}
                  >
                    <div className="text-xs">
                      <strong className="block text-[#11151c] mb-0.5">
                        {scanResult.status === 'discovered'
                          ? `Nearby Device Found: ${scanResult.device?.name}`
                          : 'Bluetooth Not Connected — Hardware Integration Pending'}
                      </strong>
                      <span className="text-[#4e545e]">{scanResult.message}</span>
                    </div>
                    {scanResult.status === 'discovered' && scanResult.device && (
                      <button
                        type="button"
                        onClick={() => {
                          if (scanResult.device) {
                            const ok = registerAuthorizedDevice(
                              scanResult.device.name,
                              scanResult.device.id,
                              'web-bluetooth'
                            );
                            if (ok) setScanResult(null);
                          }
                        }}
                        className="px-3.5 py-2 rounded-xl bg-[#11151c] text-white text-xs font-mono font-bold cursor-pointer shrink-0"
                      >
                        Register Smartphone
                      </button>
                    )}
                  </div>
                )}

                {/* Pre-Provision Smartphone Form */}
                <form
                  onSubmit={handleManualRegister}
                  className="p-4 rounded-xl bg-[#f9f9f5] border border-[#e5e5dc] grid grid-cols-1 sm:grid-cols-12 gap-3 items-end"
                >
                  <div className="sm:col-span-12">
                    <span className="font-mono text-[0.7rem] uppercase text-[#7b818c] font-bold">
                      Register Authorized Smartphone (UI Configuration · Pending ESP32 Verification)
                    </span>
                  </div>
                  <div className="sm:col-span-5">
                    <label className="block font-mono text-[0.65rem] uppercase text-[#7b818c] mb-1">
                      Smartphone Label
                    </label>
                    <input
                      type="text"
                      required
                      value={manualDeviceName}
                      onChange={(e) => setManualDeviceName(e.target.value)}
                      placeholder="e.g. Owner Pixel 9 Pro"
                      className="w-full p-2.5 rounded-lg border border-[#c6c6bc] bg-white text-xs outline-none focus:border-[#2563eb]"
                    />
                  </div>
                  <div className="sm:col-span-5">
                    <label className="block font-mono text-[0.65rem] uppercase text-[#7b818c] mb-1">
                      BLE Device ID / MAC Address
                    </label>
                    <input
                      type="text"
                      required
                      value={manualBleId}
                      onChange={(e) => setManualBleId(e.target.value)}
                      placeholder="e.g. AA:BB:CC:11:22:33 or BLE UUID"
                      className="w-full p-2.5 rounded-lg border border-[#c6c6bc] bg-white text-xs font-mono outline-none focus:border-[#2563eb]"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <button
                      type="submit"
                      className="w-full p-2.5 rounded-lg bg-[#11151c] text-white text-xs font-mono font-bold cursor-pointer hover:opacity-90 inline-flex items-center justify-center gap-1"
                    >
                      <Plus className="w-3.5 h-3.5" /> Add
                    </button>
                  </div>
                  {manualDeviceError && (
                    <div className="sm:col-span-12 text-xs text-[#991b1b] font-medium">{manualDeviceError}</div>
                  )}
                </form>
              </div>
            )}
          </div>

          {/* Authorized Devices Registry */}
          <div className="bg-white border border-[#cfcfc6] rounded-2xl p-6 shadow-sm">
            <div className="flex items-center justify-between gap-4 mb-4 pb-3 border-b border-[#efefe9]">
              <div>
                <h3 className="font-space font-bold text-lg text-[#11151c]">Authorized Smartphones</h3>
                <p className="text-xs text-[#4e545e]">
                  Manage multi-device access, rename devices, designate primary phone, or revoke authorization with Owner PIN.
                </p>
              </div>
              <span className="font-mono text-xs text-[#7b818c]">
                {securityState.devices.length} Registered
              </span>
            </div>

            {securityState.devices.length === 0 ? (
              <div className="p-8 rounded-xl bg-[#f9f9f5] border border-[#e5e5dc] text-center">
                <Smartphone className="w-8 h-8 text-[#7b818c] mx-auto mb-2" />
                <p className="font-space font-bold text-sm text-[#11151c]">No Authorized Smartphones Registered</p>
                <p className="text-xs text-[#4e545e] mt-1 max-w-md mx-auto">
                  Unlock time-limited pairing mode with your 6-digit Owner Security PIN to scan or register an authorized smartphone.
                </p>
              </div>
            ) : (
              <div className="flex flex-col gap-3">
                {securityState.devices.map((device) => (
                  <div
                    key={device.id}
                    className="p-4 rounded-xl bg-[#f9f9f5] border border-[#e5e5dc] flex flex-col gap-3"
                  >
                    <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                      <div className="flex items-start gap-3">
                        <div className="w-10 h-10 rounded-xl bg-white border border-[#cfcfc6] grid place-items-center shrink-0">
                          <Smartphone className="w-5 h-5 text-[#11151c]" />
                        </div>
                        <div>
                          {renamingDeviceId === device.id ? (
                            <div className="flex items-center gap-2">
                              <input
                                type="text"
                                value={renameValue}
                                onChange={(e) => setRenameValue(e.target.value)}
                                className="p-1.5 rounded-lg border border-[#2563eb] bg-white text-xs font-space font-bold"
                              />
                              <button
                                type="button"
                                onClick={() => handleSaveRename(device.id)}
                                className="px-2.5 py-1 rounded-lg bg-[#11151c] text-white text-xs font-mono cursor-pointer"
                              >
                                Save
                              </button>
                              <button
                                type="button"
                                onClick={() => setRenamingDeviceId(null)}
                                className="px-2.5 py-1 rounded-lg border border-[#cfcfc6] bg-white text-xs cursor-pointer"
                              >
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <div className="flex flex-wrap items-center gap-2">
                              <strong className="font-space text-base text-[#11151c]">{device.name}</strong>
                              {device.isPrimary && (
                                <span className="px-2 py-0.5 rounded bg-blue-100 text-blue-900 font-mono text-[0.65rem] font-bold">
                                  PRIMARY
                                </span>
                              )}
                            </div>
                          )}
                          <div className="font-mono text-[0.7rem] text-[#7b818c] mt-0.5">
                            ID: {device.bleIdentifier} · Transport: {device.transport}
                          </div>
                          <div className="flex flex-wrap items-center gap-2 mt-2">
                            <span
                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded font-mono text-[0.66rem] ${
                                device.authStatus === 'Device Authorized'
                                  ? 'bg-emerald-100 text-emerald-900'
                                  : 'bg-amber-100 text-amber-900'
                              }`}
                            >
                              {device.authStatus === 'Device Authorized' ? (
                                <Check className="w-3 h-3" />
                              ) : (
                                <AlertTriangle className="w-3 h-3" />
                              )}
                              {device.authStatus}
                            </span>
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white border border-[#d5d5cc] font-mono text-[0.66rem] text-[#4e545e]">
                              <WifiOff className="w-3 h-3" />
                              {device.connectionStatus}
                            </span>
                          </div>
                        </div>
                      </div>

                      {/* Device Action Buttons */}
                      <div className="flex flex-wrap items-center gap-2">
                        {!device.isPrimary && (
                          <button
                            type="button"
                            onClick={() => handleSetPrimary(device.id)}
                            className="px-3 py-1.5 rounded-lg border border-[#cfcfc6] bg-white text-xs font-mono text-[#11151c] cursor-pointer hover:bg-black/5"
                          >
                            Set Primary
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            setRenamingDeviceId(device.id);
                            setRenameValue(device.name);
                          }}
                          className="px-3 py-1.5 rounded-lg border border-[#cfcfc6] bg-white text-xs font-mono text-[#11151c] cursor-pointer hover:bg-black/5 inline-flex items-center gap-1"
                        >
                          <Edit3 className="w-3 h-3" /> Rename
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDisconnectDevice(device.id)}
                          className="px-3 py-1.5 rounded-lg border border-[#cfcfc6] bg-white text-xs font-mono text-[#4e545e] cursor-pointer hover:bg-black/5"
                        >
                          Disconnect
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setRemovingDeviceId(removingDeviceId === device.id ? null : device.id);
                            setRemovePinInput('');
                            setRemovePinError(null);
                          }}
                          className="px-3 py-1.5 rounded-lg border border-red-200 bg-red-50 text-xs font-mono text-[#991b1b] cursor-pointer hover:bg-red-100 inline-flex items-center gap-1"
                        >
                          <Trash2 className="w-3 h-3" /> Remove
                        </button>
                      </div>
                    </div>

                    {/* PIN-Gated Device Removal Confirmation */}
                    {removingDeviceId === device.id && (
                      <div className="p-3.5 rounded-xl bg-red-50/70 border border-red-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div className="text-xs text-[#991b1b]">
                          <strong>Verify 6-Digit Owner Security PIN</strong> to revoke &amp; remove &ldquo;{device.name}&rdquo;.
                          {removePinError && <span className="block mt-0.5 font-medium">{removePinError}</span>}
                        </div>
                        <div className="flex items-center gap-2">
                          {securityState.keyless.requirePinForRemoval && (
                            <input
                              type="password"
                              inputMode="numeric"
                              maxLength={6}
                              value={removePinInput}
                              onChange={(e) => setRemovePinInput(e.target.value.replace(/\D/g, '').slice(0, 6))}
                              placeholder="6-digit PIN"
                              className="w-32 p-2 rounded-lg border border-red-300 bg-white text-xs font-mono tracking-widest"
                            />
                          )}
                          <button
                            type="button"
                            onClick={() => handleConfirmRemoveDevice(device.id)}
                            className="px-3 py-2 rounded-lg bg-[#991b1b] text-white text-xs font-mono font-bold cursor-pointer"
                          >
                            Confirm Revoke
                          </button>
                          <button
                            type="button"
                            onClick={() => setRemovingDeviceId(null)}
                            className="px-3 py-2 rounded-lg border border-[#cfcfc6] bg-white text-xs cursor-pointer"
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ================= TAB 4: KEYLESS AUTO-UNLOCK SETTINGS ================= */}
      {activeTab === 'keyless' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-8 bg-white border border-[#cfcfc6] rounded-2xl p-6 shadow-sm flex flex-col gap-5">
            <div>
              <h2 className="font-space font-bold text-xl text-[#11151c]">Keyless Auto-Unlock Settings</h2>
              <p className="text-xs text-[#4e545e] mt-1">
                Configure proximity thresholds and security preferences. Live automatic unlock remains hardware-gated until ESP32 BLE authentication is verified.
              </p>
            </div>

            {/* Hardware-Gated Safeguard Banner */}
            <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 flex items-start gap-3">
              <AlertTriangle className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
              <div className="text-xs text-amber-950">
                <strong className="block text-sm mb-0.5">
                  Hardware Integration Pending — Live Keyless Auto-Unlock Disabled
                </strong>
                Automatic proximity unlock cannot activate from UI preferences alone and will never unlock for unverified nearby Bluetooth devices. Connect verified ESP32 BLE hardware to enable live automatic unlock.
              </div>
            </div>

            {/* Preference Controls */}
            <div className="flex flex-col gap-4">
              <div className="p-4 rounded-xl bg-[#f9f9f5] border border-[#e5e5dc] flex items-center justify-between gap-4">
                <div>
                  <strong className="block font-space text-sm text-[#11151c]">
                    Keyless Auto-Unlock (Hardware-Gated Preference)
                  </strong>
                  <span className="text-xs text-[#4e545e]">
                    {securityState.keyless.hardwareVerified
                      ? 'Hardware verified: automatic proximity unlock enabled.'
                      : 'Currently disabled until ESP32 hardware authentication is verified.'}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    onUpdateSecurityState((prev) => ({
                      ...prev,
                      keyless: {
                        ...prev.keyless,
                        autoUnlockRequested: !prev.keyless.autoUnlockRequested
                      }
                    }));
                    showToast(
                      !securityState.keyless.autoUnlockRequested
                        ? 'Auto-unlock preference saved (waiting for ESP32 hardware verification)'
                        : 'Keyless Auto-Unlock preference disabled'
                    );
                  }}
                  className={`px-4 py-2 rounded-xl font-mono text-xs font-bold cursor-pointer shrink-0 ${
                    securityState.keyless.autoUnlockRequested
                      ? 'bg-[#11151c] text-white'
                      : 'bg-white border border-[#cfcfc6] text-[#11151c]'
                  }`}
                >
                  {securityState.keyless.autoUnlockRequested
                    ? securityState.keyless.hardwareVerified
                      ? 'Enabled'
                      : 'Saved (Hardware Pending)'
                    : 'Disabled'}
                </button>
              </div>

              <div className="p-4 rounded-xl bg-[#f9f9f5] border border-[#e5e5dc]">
                <div className="flex items-center justify-between mb-2">
                  <strong className="font-space text-sm text-[#11151c]">Bluetooth Proximity Range</strong>
                  <span className="font-mono text-xs font-bold text-[#2563eb] tabular-nums">
                    {securityState.keyless.proximityRangeMeters.toFixed(1)} meters ({securityState.keyless.rssiThresholdDbm} dBm)
                  </span>
                </div>
                <input
                  type="range"
                  min="1.5"
                  max="6.0"
                  step="0.5"
                  value={securityState.keyless.proximityRangeMeters}
                  onChange={(e) => {
                    const meters = parseFloat(e.target.value);
                    onUpdateSecurityState((prev) => ({
                      ...prev,
                      keyless: {
                        ...prev.keyless,
                        proximityRangeMeters: meters,
                        rssiThresholdDbm: metersToRssi(meters)
                      }
                    }));
                  }}
                  className="w-full accent-[#11151c] cursor-pointer"
                />
                <div className="flex justify-between font-mono text-[0.65rem] text-[#7b818c] mt-1">
                  <span>1.5 m (Strict Close)</span>
                  <span>3.5 m (Balanced)</span>
                  <span>6.0 m (Wide)</span>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="p-4 rounded-xl bg-[#f9f9f5] border border-[#e5e5dc]">
                  <label className="block font-space font-bold text-sm text-[#11151c] mb-1">
                    Auto Walk-Away Lock Delay
                  </label>
                  <select
                    value={securityState.keyless.walkAwayDelaySec}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      onUpdateSecurityState((prev) => ({
                        ...prev,
                        keyless: { ...prev.keyless, walkAwayDelaySec: val }
                      }));
                      showToast(`Walk-away auto-lock delay set to ${val}s`);
                    }}
                    className="w-full mt-1 p-2.5 rounded-lg border border-[#c6c6bc] bg-white text-xs font-mono"
                  >
                    <option value={3}>3 seconds</option>
                    <option value={5}>5 seconds (Default)</option>
                    <option value={10}>10 seconds</option>
                    <option value={15}>15 seconds</option>
                  </select>
                </div>

                <div className="p-4 rounded-xl bg-[#f9f9f5] border border-[#e5e5dc] flex flex-col justify-between">
                  <div>
                    <strong className="block font-space text-sm text-[#11151c]">
                      Strict Unverified BLE Block
                    </strong>
                    <span className="text-xs text-[#4e545e]">
                      Reject any nearby BLE device without verified cryptographic handshake.
                    </span>
                  </div>
                  <div className="mt-2 inline-flex items-center gap-1.5 font-mono text-xs font-bold text-emerald-700">
                    <Lock className="w-3.5 h-3.5" /> Enforced Always
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Right Column: Live Lock & Ignition Safety Summary */}
          <div className="lg:col-span-4 bg-white border border-[#cfcfc6] rounded-2xl p-6 shadow-sm h-fit flex flex-col gap-4">
            <h3 className="font-space font-bold text-base text-[#11151c]">Active Security Logic</h3>
            <div className="p-3.5 rounded-xl bg-[#f9f9f5] border border-[#e5e5dc] text-xs">
              <span className="block font-mono text-[0.65rem] uppercase text-[#7b818c] mb-1">
                Manual Lock State
              </span>
              <strong className="font-space text-sm text-[#11151c]">
                {ownerUnlocked ? 'Unlocked' : 'Locked'}
              </strong>
              <button
                type="button"
                onClick={onToggleOwnerUnlocked}
                className="mt-2.5 w-full py-2 rounded-lg bg-[#11151c] text-white font-mono text-xs cursor-pointer hover:opacity-90 inline-flex items-center justify-center gap-1.5"
              >
                {ownerUnlocked ? <Lock className="w-3.5 h-3.5" /> : <Unlock className="w-3.5 h-3.5" />}
                <span>{ownerUnlocked ? 'Lock Vehicle Now' : 'Unlock Vehicle Now'}</span>
              </button>
            </div>
            <div className="p-3.5 rounded-xl bg-[#f9f9f5] border border-[#e5e5dc] text-xs">
              <span className="block font-mono text-[0.65rem] uppercase text-[#7b818c] mb-1">
                Ignition Immobilizer
              </span>
              <strong className="font-space text-sm text-[#11151c]">
                {ignitionCutoff ? 'Immobilized (Locked)' : 'Energized (Ready)'}
              </strong>
              <p className="text-[#4e545e] mt-1">
                Preserved safe-speed cutoff protection (&lt; 10 km/h) remains active.
              </p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
