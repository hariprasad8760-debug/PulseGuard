import React, { useState, useEffect } from 'react';
import { 
  User, 
  Camera, 
  Mic, 
  Volume2, 
  Shield, 
  Lock, 
  Eye, 
  Sun, 
  Moon, 
  CheckCircle2, 
  AlertCircle, 
  RefreshCw, 
  Sliders,
  Server
} from 'lucide-react';
import { checkBackendHealth, getCurrentUser } from '../services/api';

export default function SettingsPage({ currentUser = null, theme = 'light', onToggleTheme }) {
  const activeUser = currentUser || getCurrentUser();
  // Profile state
  const [profileName, setProfileName] = useState(() => activeUser?.name || localStorage.getItem('pg_user_name') || 'Guest User');
  const [roleTitle, setRoleTitle] = useState(() => activeUser?.role || localStorage.getItem('pg_user_role') || 'Candidate / Participant');
  const [savedSuccess, setSavedSuccess] = useState(false);

  useEffect(() => {
    const resolved = currentUser || getCurrentUser();
    setProfileName(resolved?.name || localStorage.getItem('pg_user_name') || 'Guest User');
    setRoleTitle(resolved?.role || localStorage.getItem('pg_user_role') || 'Candidate / Participant');
  }, [currentUser]);

  // Hardware devices
  const [devices, setDevices] = useState({ video: [], audioIn: [], audioOut: [] });
  const [selectedVideo, setSelectedVideo] = useState('');
  const [selectedAudioIn, setSelectedAudioIn] = useState('');
  const [selectedAudioOut, setSelectedAudioOut] = useState('');
  const [isScanning, setIsScanning] = useState(false);

  // Permissions state
  const [cameraPerm, setCameraPerm] = useState('checking');
  const [micPerm, setMicPerm] = useState('checking');

  // Privacy & Consent
  const [aiConsent, setAiConsent] = useState(true);
  const [rppgConsent, setRppgConsent] = useState(true);

  // Security preferences
  const [strictThreshold, setStrictThreshold] = useState(false);
  const [alertOnSuspicious, setAlertOnSuspicious] = useState(true);

  // Backend connection status
  const [backendState, setBackendState] = useState('checking'); // 'checking' | 'connected' | 'unavailable'

  const verifyBackend = async () => {
    setBackendState('checking');
    const res = await checkBackendHealth();
    if (res.available) {
      setBackendState('connected');
    } else {
      setBackendState('unavailable');
    }
  };

  // Scan hardware devices
  const scanDevices = async () => {
    setIsScanning(true);
    try {
      if (navigator.mediaDevices && navigator.mediaDevices.enumerateDevices) {
        const allDevs = await navigator.mediaDevices.enumerateDevices();
        const video = allDevs.filter(d => d.kind === 'videoinput');
        const audioIn = allDevs.filter(d => d.kind === 'audioinput');
        const audioOut = allDevs.filter(d => d.kind === 'audiooutput');

        setDevices({ video, audioIn, audioOut });

        if (video.length > 0 && !selectedVideo) setSelectedVideo(video[0].deviceId);
        if (audioIn.length > 0 && !selectedAudioIn) setSelectedAudioIn(audioIn[0].deviceId);
        if (audioOut.length > 0 && !selectedAudioOut) setSelectedAudioOut(audioOut[0].deviceId);
      }

      // Check permission query if supported
      if (navigator.permissions && navigator.permissions.query) {
        try {
          const camQuery = await navigator.permissions.query({ name: 'camera' });
          setCameraPerm(camQuery.state);
        } catch (_) {
          setCameraPerm('prompt');
        }
        try {
          const micQuery = await navigator.permissions.query({ name: 'microphone' });
          setMicPerm(micQuery.state);
        } catch (_) {
          setMicPerm('prompt');
        }
      } else {
        setCameraPerm('unknown');
        setMicPerm('unknown');
      }
    } catch (err) {
      console.warn('Device scan error:', err);
    } finally {
      setIsScanning(false);
    }
  };

  useEffect(() => {
    scanDevices();
    verifyBackend();
  }, []);

  const handleSaveProfile = (e) => {
    e.preventDefault();
    const targetStorage = activeUser?.rememberMe === false ? sessionStorage : localStorage;
    targetStorage.setItem('pg_user_name', profileName);
    targetStorage.setItem('pg_user_role', roleTitle);
    setSavedSuccess(true);
    setTimeout(() => setSavedSuccess(false), 2500);
  };

  return (
    <div className="flex-1 flex flex-col bg-white dark:bg-slate-950 transition-colors duration-200">
      {/* Header */}
      <section className="border-b border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-900/50 py-10 sm:py-12">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex items-center space-x-3 mb-2">
            <div className="w-10 h-10 rounded-xl bg-deepsea-900 dark:bg-deepsea-800 text-white flex items-center justify-center shadow-md">
              <Sliders className="w-5 h-5 text-sky-400" />
            </div>
            <div>
              <h1 className="text-2xl sm:text-3xl font-extrabold text-deepsea-900 dark:text-white">Platform Settings</h1>
              <p className="text-xs text-slate-500 dark:text-slate-400 font-medium">Configure devices, privacy, theme, and security parameters.</p>
            </div>
          </div>
        </div>
      </section>

      {/* Main Settings Sections */}
      <div className="max-w-4xl mx-auto w-full px-4 sm:px-6 lg:px-8 py-10 space-y-10">

        {/* 1. Profile Section */}
        <section className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-6 sm:p-8 shadow-card space-y-6">
          <div className="flex items-center space-x-2 border-b border-slate-100 dark:border-slate-800 pb-3">
            <User className="w-5 h-5 text-deepsea-700 dark:text-sky-400" />
            <h2 className="text-base font-bold text-deepsea-900 dark:text-white">Profile Information</h2>
          </div>

          <form onSubmit={handleSaveProfile} className="space-y-4 max-w-xl">
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">Default Display Name</label>
              <input
                type="text"
                value={profileName}
                onChange={e => setProfileName(e.target.value)}
                maxLength={40}
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 dark:bg-slate-800 text-sm focus:outline-none focus:ring-2 focus:ring-deepsea-800/20 focus:border-deepsea-800 dark:focus:border-sky-400 font-medium text-slate-900 dark:text-white"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">Professional Role / Title</label>
              <input
                type="text"
                value={roleTitle}
                onChange={e => setRoleTitle(e.target.value)}
                maxLength={60}
                placeholder="e.g. Candidate, Lead Researcher, Examiner"
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 dark:bg-slate-800 text-sm focus:outline-none focus:ring-2 focus:ring-deepsea-800/20 focus:border-deepsea-800 dark:focus:border-sky-400 font-medium text-slate-900 dark:text-white"
              />
            </div>

            <div className="flex items-center space-x-3 pt-1">
              <button
                type="submit"
                className="px-5 py-2.5 rounded-xl bg-deepsea-800 dark:bg-deepsea-700 hover:bg-deepsea-900 dark:hover:bg-deepsea-600 text-white text-xs font-semibold shadow-md transition-all cursor-pointer"
              >
                Save Profile
              </button>
              {savedSuccess && (
                <span className="text-xs text-emerald-600 dark:text-emerald-400 font-semibold flex items-center space-x-1">
                  <CheckCircle2 className="w-4 h-4" />
                  <span>Profile updated!</span>
                </span>
              )}
            </div>
          </form>
        </section>

        {/* 2. Communication & Hardware Section */}
        <section className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-6 sm:p-8 shadow-card space-y-6">
          <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
            <div className="flex items-center space-x-2">
              <Camera className="w-5 h-5 text-deepsea-700 dark:text-sky-400" />
              <h2 className="text-base font-bold text-deepsea-900 dark:text-white">Communication & Media Devices</h2>
            </div>
            <button
              onClick={scanDevices}
              disabled={isScanning}
              className="text-xs text-deepsea-700 dark:text-sky-400 hover:text-deepsea-900 dark:hover:text-sky-300 flex items-center space-x-1 font-semibold cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isScanning ? 'animate-spin' : ''}`} />
              <span>Refresh Devices</span>
            </button>
          </div>

          <div className="space-y-4 max-w-xl">
            {/* Camera */}
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5 flex items-center space-x-1.5">
                <Camera className="w-3.5 h-3.5 text-deepsea-700 dark:text-sky-400" />
                <span>Camera Device ({devices.video.length} detected)</span>
              </label>
              <select
                value={selectedVideo}
                onChange={e => setSelectedVideo(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 dark:bg-slate-800 text-xs font-medium text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-deepsea-800/20 cursor-pointer"
              >
                {devices.video.length > 0 ? (
                  devices.video.map((d, i) => (
                    <option key={d.deviceId || i} value={d.deviceId}>
                      {d.label || `Camera ${i + 1}`}
                    </option>
                  ))
                ) : (
                  <option value="">Default System Camera</option>
                )}
              </select>
            </div>

            {/* Microphone */}
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5 flex items-center space-x-1.5">
                <Mic className="w-3.5 h-3.5 text-deepsea-700 dark:text-sky-400" />
                <span>Microphone Device ({devices.audioIn.length} detected)</span>
              </label>
              <select
                value={selectedAudioIn}
                onChange={e => setSelectedAudioIn(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 dark:bg-slate-800 text-xs font-medium text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-deepsea-800/20 cursor-pointer"
              >
                {devices.audioIn.length > 0 ? (
                  devices.audioIn.map((d, i) => (
                    <option key={d.deviceId || i} value={d.deviceId}>
                      {d.label || `Microphone ${i + 1}`}
                    </option>
                  ))
                ) : (
                  <option value="">Default System Microphone</option>
                )}
              </select>
            </div>

            {/* Speaker */}
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5 flex items-center space-x-1.5">
                <Volume2 className="w-3.5 h-3.5 text-deepsea-700 dark:text-sky-400" />
                <span>Audio Output / Speaker ({devices.audioOut.length} detected)</span>
              </label>
              <select
                value={selectedAudioOut}
                onChange={e => setSelectedAudioOut(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 dark:bg-slate-800 text-xs font-medium text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-deepsea-800/20 cursor-pointer"
              >
                {devices.audioOut.length > 0 ? (
                  devices.audioOut.map((d, i) => (
                    <option key={d.deviceId || i} value={d.deviceId}>
                      {d.label || `Speaker ${i + 1}`}
                    </option>
                  ))
                ) : (
                  <option value="">Default System Speaker</option>
                )}
              </select>
            </div>
          </div>
        </section>

        {/* 3. Privacy & Permission Status */}
        <section className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-6 sm:p-8 shadow-card space-y-6">
          <div className="flex items-center space-x-2 border-b border-slate-100 dark:border-slate-800 pb-3">
            <Lock className="w-5 h-5 text-deepsea-700 dark:text-sky-400" />
            <h2 className="text-base font-bold text-deepsea-900 dark:text-white">Privacy & Permissions</h2>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/60 flex items-center justify-between">
              <div>
                <p className="text-xs font-bold text-slate-900 dark:text-white">Camera Permission</p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">Required for local video streaming.</p>
              </div>
              <span className={`text-xs font-bold px-2.5 py-1 rounded-full uppercase text-[10px] ${
                cameraPerm === 'granted' ? 'bg-emerald-100 dark:bg-emerald-950 text-emerald-800 dark:text-emerald-400' : 'bg-amber-100 dark:bg-amber-950 text-amber-800 dark:text-amber-400'
              }`}>
                {cameraPerm}
              </span>
            </div>

            <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/60 flex items-center justify-between">
              <div>
                <p className="text-xs font-bold text-slate-900 dark:text-white">Microphone Permission</p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">Required for two-way audio.</p>
              </div>
              <span className={`text-xs font-bold px-2.5 py-1 rounded-full uppercase text-[10px] ${
                micPerm === 'granted' ? 'bg-emerald-100 dark:bg-emerald-950 text-emerald-800 dark:text-emerald-400' : 'bg-amber-100 dark:bg-amber-950 text-amber-800 dark:text-amber-400'
              }`}>
                {micPerm}
              </span>
            </div>
          </div>

          <div className="space-y-3 pt-2">
            <label className="flex items-start space-x-3 cursor-pointer">
              <input
                type="checkbox"
                checked={aiConsent}
                onChange={e => setAiConsent(e.target.checked)}
                className="mt-0.5 rounded border-slate-300 text-deepsea-800 focus:ring-deepsea-800"
              />
              <div>
                <p className="text-xs font-semibold text-slate-800 dark:text-slate-200">Consent for AI Security Analysis (Live Modules)</p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                  Allow active analysis of facial cues, deepfake indicators, lip-audio synchronization, and temporal frames during calls. No raw frames or audio recordings are stored.
                </p>
              </div>
            </label>

            <label className="flex items-start space-x-3 cursor-pointer">
              <input
                type="checkbox"
                checked={rppgConsent}
                onChange={e => setRppgConsent(e.target.checked)}
                className="mt-0.5 rounded border-slate-300 text-deepsea-800 focus:ring-deepsea-800"
              />
              <div>
                <p className="text-xs font-semibold text-slate-800 dark:text-slate-200">Consent for rPPG Biological Pulse Estimation</p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                  Allow biometric optical pulse estimation from subtle skin color variations during verification calls.
                </p>
              </div>
            </label>
          </div>
        </section>

        {/* 4. Security Preferences */}
        <section className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-6 sm:p-8 shadow-card space-y-6">
          <div className="flex items-center space-x-2 border-b border-slate-100 dark:border-slate-800 pb-3">
            <Shield className="w-5 h-5 text-deepsea-700 dark:text-sky-400" />
            <h2 className="text-base font-bold text-deepsea-900 dark:text-white">Security Preferences</h2>
          </div>

          <div className="space-y-4">
            <div className="flex items-center justify-between p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/60">
              <div>
                <p className="text-xs font-semibold text-slate-800 dark:text-slate-200">Strict Detection Sensitivity</p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">Applies higher sensitivity thresholds for high-stakes interviews or online examinations.</p>
              </div>
              <input
                type="checkbox"
                checked={strictThreshold}
                onChange={e => setStrictThreshold(e.target.checked)}
                className="rounded border-slate-300 text-deepsea-800 focus:ring-deepsea-800"
              />
            </div>

            <div className="flex items-center justify-between p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/60">
              <div>
                <p className="text-xs font-semibold text-slate-800 dark:text-slate-200">Real-Time Anomaly Notifications</p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">Show subtle visual warning badge in the call header if face consistency falls below confidence threshold.</p>
              </div>
              <input
                type="checkbox"
                checked={alertOnSuspicious}
                onChange={e => setAlertOnSuspicious(e.target.checked)}
                className="rounded border-slate-300 text-deepsea-800 focus:ring-deepsea-800"
              />
            </div>

            {/* FastAPI AI Service Connection Status */}
            <div className="flex items-center justify-between p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/60">
              <div className="flex items-center space-x-3">
                <div className="w-8 h-8 rounded-lg bg-deepsea-100 dark:bg-slate-800 flex items-center justify-center text-deepsea-800 dark:text-sky-400">
                  <Server className="w-4 h-4" />
                </div>
                <div>
                  <p className="text-xs font-semibold text-slate-800 dark:text-slate-200">AI Backend Service (FastAPI)</p>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">Port 8000 &bull; Microservice for liveness, deepfake & rPPG analysis</p>
                </div>
              </div>
              <div className="flex items-center space-x-2">
                <span className={`text-[11px] font-bold px-2.5 py-1 rounded-full flex items-center space-x-1.5 ${
                  backendState === 'connected' ? 'bg-emerald-100 dark:bg-emerald-950 text-emerald-800 dark:text-emerald-400' :
                  backendState === 'checking' ? 'bg-amber-100 dark:bg-amber-950 text-amber-800 dark:text-amber-400' :
                  'bg-rose-100 dark:bg-rose-950 text-rose-800 dark:text-rose-400'
                }`}>
                  <span className={`w-1.5 h-1.5 rounded-full ${
                    backendState === 'connected' ? 'bg-emerald-500' :
                    backendState === 'checking' ? 'bg-amber-500 animate-pulse' :
                    'bg-rose-500'
                  }`} />
                  <span>
                    {backendState === 'connected' && 'Backend connected.'}
                    {backendState === 'checking' && 'Checking connection...'}
                    {backendState === 'unavailable' && 'Backend unavailable.'}
                  </span>
                </span>
                <button
                  type="button"
                  onClick={verifyBackend}
                  className="p-1 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors"
                  title="Re-check backend connection"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </div>
        </section>

        {/* 5. Appearance Theme Switcher */}
        <section className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-6 sm:p-8 shadow-card space-y-4">
          <div className="flex items-center space-x-2 border-b border-slate-100 dark:border-slate-800 pb-3">
            <Sun className="w-5 h-5 text-deepsea-700 dark:text-sky-400" />
            <h2 className="text-base font-bold text-deepsea-900 dark:text-white">Appearance & Theme</h2>
          </div>

          <div className="grid grid-cols-2 gap-4 max-w-sm">
            <button
              type="button"
              onClick={() => { if (theme === 'dark' && onToggleTheme) onToggleTheme(); }}
              className={`p-3 rounded-xl border-2 transition-all flex items-center justify-center space-x-2 text-xs font-bold cursor-pointer ${
                theme === 'light'
                  ? 'border-deepsea-800 bg-white text-deepsea-900 shadow-md ring-2 ring-deepsea-800/20'
                  : 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-400 hover:border-slate-400'
              }`}
            >
              <Sun className="w-4 h-4 text-amber-500" />
              <span>Light Mode {theme === 'light' ? '(Active)' : ''}</span>
            </button>

            <button
              type="button"
              onClick={() => { if (theme === 'light' && onToggleTheme) onToggleTheme(); }}
              className={`p-3 rounded-xl border-2 transition-all flex items-center justify-center space-x-2 text-xs font-bold cursor-pointer ${
                theme === 'dark'
                  ? 'border-sky-500 bg-slate-950 text-white shadow-md ring-2 ring-sky-500/20'
                  : 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-400 hover:border-slate-400'
              }`}
            >
              <Moon className="w-4 h-4 text-sky-400" />
              <span>Dark Mode {theme === 'dark' ? '(Active)' : ''}</span>
            </button>
          </div>
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            Switch between Light mode and Dark mode. Your preference is saved automatically across sessions.
          </p>
        </section>

      </div>
    </div>
  );
}
