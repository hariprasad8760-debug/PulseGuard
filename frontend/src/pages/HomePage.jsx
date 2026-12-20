import React, { useEffect, useState } from 'react';
import {
  Shield, Video, Users, ArrowRight, Lock, Cpu, Globe,
  Brain, Activity, CheckCircle, Zap, Copy, Check,
  KeyRound, User, AlertCircle, X, ShieldCheck, Sparkles, ChevronDown, LogIn,
  Mic, Layers, History
} from 'lucide-react';
import { getSocket } from '../services/socket';
import { INTERVIEW_ANALYSIS_OPTIONS, ALL_ANALYSIS_KEYS } from '../services/api';
import LoginRequiredModal from '../components/LoginRequiredModal';
import InterviewHistoryDashboard from '../components/InterviewHistoryDashboard';

// ─── Create Room Inline Card ──────────────────────────────────────────────────
function CreateRoomCard({ onRoomCreated, authToken = '', defaultUserName = '', onAuthRejected, onRoomActivity }) {
  const [step, setStep] = useState(1);
  const [userName, setUserName] = useState(defaultUserName);

  useEffect(() => {
    if (defaultUserName) {
      setUserName((prev) => prev || defaultUserName);
    }
  }, [defaultUserName]);
  const [maxParticipants, setMaxParticipants] = useState(5);
  const [roomMode, setRoomMode] = useState('interview'); // 'normal' | 'interview'
  const [selectedAnalyses, setSelectedAnalyses] = useState([...ALL_ANALYSIS_KEYS]);
  const [generatedCode, setGeneratedCode] = useState('');
  const [createdConfig, setCreatedConfig] = useState({
    roomMode: 'interview',
    enabledAnalyses: [...ALL_ANALYSIS_KEYS],
    participantId: null
  });
  const [isCopied, setIsCopied] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState('');

  const allSelected = selectedAnalyses.length === ALL_ANALYSIS_KEYS.length;

  const handleToggleSelectAll = () => {
    setError('');
    setSelectedAnalyses(allSelected ? [] : [...ALL_ANALYSIS_KEYS]);
  };

  const handleToggleAnalysis = (key) => {
    setError('');
    setSelectedAnalyses((prev) =>
      prev.includes(key) ? prev.filter((item) => item !== key) : [...prev, key]
    );
  };

  const handleContinue = (e) => {
    e?.preventDefault();
    if (!authToken) {
      onAuthRejected && onAuthRejected('create');
      return;
    }
    const name = userName.trim();
    if (!name) { setError('Please enter your name to continue.'); return; }
    if (roomMode === 'interview' && selectedAnalyses.length === 0) {
      setError('Please select at least one analysis option, or switch to Normal Mode.');
      return;
    }
    setError('');
    setIsLoading(true);
    const analysesToSend = roomMode === 'normal' ? [] : selectedAnalyses;
    const socket = getSocket();
    if (!socket.connected) {
      socket.connect();
    }
    socket.timeout(8000).emit(
      'create-room',
      { userName: name, maxParticipants, roomMode, enabledAnalyses: analysesToSend, token: authToken },
      (err, res) => {
        if (err) {
          setIsLoading(false);
          setError('Connection timed out reaching the room server. Please try again.');
          return;
        }
        setIsLoading(false);
        if (res?.success) {
          setGeneratedCode(res.roomCode);
          setCreatedConfig({
            roomMode: res.roomMode || roomMode,
            enabledAnalyses: Array.isArray(res.enabledAnalyses) ? res.enabledAnalyses : analysesToSend,
            participantId: res.participantId || null
          });
          setStep(2);
          if (onRoomActivity) onRoomActivity();
        } else if (res?.error === 'auth_required' || res?.error === 'session_expired') {
          setError(res?.message || 'Authentication required.');
          onAuthRejected && onAuthRejected('create', res.error === 'session_expired');
        } else {
          setError(res?.message || 'Failed to create room. Please check server connection.');
        }
      }
    );
  };

  const handleCopy = async () => {
    try { await navigator.clipboard.writeText(generatedCode); setIsCopied(true); setTimeout(() => setIsCopied(false), 2000); }
    catch (_) {}
  };

  const reset = () => {
    setStep(1);
    setUserName(defaultUserName);
    setGeneratedCode('');
    setError('');
  };

  return (
    <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-card p-6 sm:p-8 flex flex-col h-full transition-colors duration-200">
      <div className="flex items-center space-x-3 mb-6">
        <div className="w-11 h-11 rounded-xl bg-deepsea-900 dark:bg-deepsea-800 flex items-center justify-center shadow-md">
          <Video className="w-5 h-5 text-sky-400" />
        </div>
        <div>
          <h3 className="text-lg font-bold text-deepsea-900 dark:text-white">Create Secure Room</h3>
          <p className="text-xs text-slate-500 dark:text-slate-400">You will be the Host</p>
        </div>
      </div>

      {step === 1 && (
        <form onSubmit={handleContinue} className="space-y-4 flex-1 flex flex-col">
          <div className="flex-1 space-y-4">
            <p className="text-sm text-slate-600 dark:text-slate-300">Create a private room and set how many participants can join.</p>
            
            {/* Host Name Input */}
            <div>
              <label className="block text-sm font-semibold text-slate-700 dark:text-slate-300 mb-1.5">Your Name</label>
              <div className="relative">
                <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none">
                  <User className="w-4 h-4 text-slate-400" />
                </div>
                <input
                  type="text" value={userName} onChange={e => setUserName(e.target.value)}
                  placeholder="e.g. Dr. Jane Doe" maxLength={40} autoComplete="name"
                  className="w-full pl-10 pr-4 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 dark:bg-slate-800 focus:outline-none focus:ring-2 focus:ring-deepsea-800/20 focus:border-deepsea-800 dark:focus:border-sky-400 text-sm text-slate-900 dark:text-white placeholder:text-slate-400 transition-all"
                />
              </div>
            </div>

            {/* Down Arrow Dropdown for Max Participants: 1 to 5 */}
            <div>
              <label className="block text-sm font-semibold text-slate-700 dark:text-slate-300 mb-1.5 flex items-center justify-between">
                <span>Maximum Participants</span>
                <span className="text-xs text-deepsea-800 dark:text-sky-300 font-bold bg-deepsea-50 dark:bg-slate-800 px-2 py-0.5 rounded-full border border-deepsea-200 dark:border-slate-700">
                  {maxParticipants} People
                </span>
              </label>
              <div className="relative">
                <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none">
                  <Users className="w-4 h-4 text-slate-400" />
                </div>
                <select
                  value={maxParticipants}
                  onChange={(e) => setMaxParticipants(Number(e.target.value))}
                  className="w-full pl-10 pr-10 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 dark:bg-slate-800 focus:outline-none focus:ring-2 focus:ring-deepsea-800/20 focus:border-deepsea-800 dark:focus:border-sky-400 text-sm text-slate-900 dark:text-white bg-white font-medium appearance-none cursor-pointer"
                >
                  <option value={1}>1 Participant (Solo / Device Test)</option>
                  <option value={2}>2 Participants (1-on-1 Call)</option>
                  <option value={3}>3 Participants</option>
                  <option value={4}>4 Participants</option>
                  <option value={5}>5 Participants (Maximum Allowed)</option>
                </select>
                <div className="absolute inset-y-0 right-0 pr-3.5 flex items-center pointer-events-none text-slate-500 dark:text-slate-400">
                  <ChevronDown className="w-4 h-4" />
                </div>
              </div>
              <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                Choose the participant limit for this call (1 to 5).
              </p>
            </div>

            {/* Host Room Mode Selection: Normal Mode vs Interview Mode */}
            <div className="space-y-2.5 pt-1">
              <label className="block text-sm font-semibold text-slate-700 dark:text-slate-300">
                Session Mode
              </label>
              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  data-testid="room-mode-normal"
                  onClick={() => {
                    setRoomMode('normal');
                    setError('');
                  }}
                  className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${
                    roomMode === 'normal'
                      ? 'border-sky-500 bg-sky-50 dark:bg-sky-950/60 ring-2 ring-sky-500/20'
                      : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/70 hover:border-slate-300 dark:hover:border-slate-600'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className={`text-xs font-bold ${roomMode === 'normal' ? 'text-deepsea-900 dark:text-sky-300' : 'text-slate-700 dark:text-slate-200'}`}>
                      Normal Mode
                    </span>
                    <Video className={`w-3.5 h-3.5 ${roomMode === 'normal' ? 'text-sky-600 dark:text-sky-400' : 'text-slate-400'}`} />
                  </div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 leading-snug">
                    Real-time video call only (no AI)
                  </p>
                </button>

                <button
                  type="button"
                  data-testid="room-mode-interview"
                  onClick={() => {
                    setRoomMode('interview');
                    setError('');
                  }}
                  className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${
                    roomMode === 'interview'
                      ? 'border-sky-500 bg-sky-50 dark:bg-sky-950/60 ring-2 ring-sky-500/20'
                      : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/70 hover:border-slate-300 dark:hover:border-slate-600'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className={`text-xs font-bold ${roomMode === 'interview' ? 'text-deepsea-900 dark:text-sky-300' : 'text-slate-700 dark:text-slate-200'}`}>
                      Interview Mode
                    </span>
                    <ShieldCheck className={`w-3.5 h-3.5 ${roomMode === 'interview' ? 'text-sky-600 dark:text-sky-400' : 'text-slate-400'}`} />
                  </div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 leading-snug">
                    Custom AI security &amp; checks
                  </p>
                </button>
              </div>

              {/* Analysis Checkboxes (shown in Interview Mode) */}
              {roomMode === 'interview' && (
                <div
                  className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-2.5"
                  data-testid="interview-analysis-options"
                >
                  <div className="flex items-center justify-between border-b border-slate-200/80 dark:border-slate-700 pb-2">
                    <span className="text-xs font-bold text-deepsea-900 dark:text-white uppercase tracking-wider">
                      Select AI Analyses ({selectedAnalyses.length}/{ALL_ANALYSIS_KEYS.length})
                    </span>
                    <label className="inline-flex items-center space-x-1.5 text-xs font-bold text-deepsea-800 dark:text-sky-300 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={allSelected}
                        onChange={handleToggleSelectAll}
                        className="w-3.5 h-3.5 rounded accent-deepsea-800 dark:accent-sky-400 cursor-pointer"
                        aria-label="Select all AI analyses"
                      />
                      <span>Select All</span>
                    </label>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                    {INTERVIEW_ANALYSIS_OPTIONS.map((opt) => {
                      const isChecked = selectedAnalyses.includes(opt.key);
                      return (
                        <label
                          key={opt.key}
                          className={`flex items-center space-x-2 px-2.5 py-1.5 rounded-lg border text-xs cursor-pointer transition-colors ${
                            isChecked
                              ? 'bg-white dark:bg-slate-900 border-sky-300 dark:border-sky-600 text-slate-800 dark:text-white font-semibold'
                              : 'bg-transparent border-slate-200/70 dark:border-slate-700/70 text-slate-500 dark:text-slate-400'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={isChecked}
                            onChange={() => handleToggleAnalysis(opt.key)}
                            className="w-3.5 h-3.5 rounded accent-deepsea-800 dark:accent-sky-400 shrink-0 cursor-pointer"
                          />
                          <span className="truncate">{opt.shortLabel}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            {error && <p className="mt-1.5 text-xs text-rose-600 dark:text-rose-400 font-medium">{error}</p>}
          </div>

          <button type="submit" disabled={isLoading}
            className="w-full py-3 rounded-xl bg-deepsea-800 dark:bg-deepsea-700 hover:bg-deepsea-900 dark:hover:bg-deepsea-600 text-white font-semibold text-sm flex items-center justify-center space-x-2 shadow-md disabled:opacity-50 transition-all cursor-pointer">
            {isLoading ? <span>Generating Code...</span> : <><span>Create Room</span><ArrowRight className="w-4 h-4" /></>}
          </button>
        </form>
      )}

      {step === 2 && (
        <div className="space-y-5 flex-1 flex flex-col">
          <div className="bg-slate-50 dark:bg-slate-800/60 border-2 border-dashed border-deepsea-200 dark:border-slate-700 rounded-2xl p-5 text-center">
            <div className="w-10 h-10 rounded-xl bg-emerald-50 dark:bg-emerald-950 border border-emerald-100 dark:border-emerald-900 flex items-center justify-center mx-auto mb-3">
              <ShieldCheck className="w-5 h-5 text-emerald-600 dark:text-emerald-400" />
            </div>
            <span className="text-[10px] uppercase tracking-wider font-semibold text-deepsea-700 dark:text-sky-400 block mb-1">Room Code</span>
            <div className="font-mono text-2xl font-extrabold text-deepsea-900 dark:text-white tracking-wider">{generatedCode}</div>
            <button onClick={handleCopy}
              className={`mt-3 inline-flex items-center space-x-1.5 px-4 py-2 rounded-xl text-xs font-semibold transition-all cursor-pointer ${isCopied ? 'bg-emerald-600 text-white' : 'bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-deepsea-800 dark:text-slate-200 hover:bg-deepsea-50 dark:hover:bg-slate-700'}`}>
              {isCopied ? <><Check className="w-3.5 h-3.5" /><span>Copied!</span></> : <><Copy className="w-3.5 h-3.5" /><span>Copy Code</span></>}
            </button>
          </div>
          <div className="bg-sky-50 dark:bg-sky-950/50 border border-sky-100 dark:border-sky-900/60 rounded-xl p-3 text-xs text-sky-800 dark:text-sky-300 flex items-start space-x-2">
            <Sparkles className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400 shrink-0 mt-0.5" />
            <span>
              {createdConfig.roomMode === 'normal'
                ? 'Normal Mode enabled: real-time video communication only (no AI analysis).'
                : `Interview Mode (${createdConfig.enabledAnalyses.length} selected AI analyses active).`}
            </span>
          </div>
          <div className="flex space-x-2 mt-auto">
            <button onClick={reset} className="flex-1 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-sm font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer">Back</button>
            <button 
              onClick={() => {
                if (!authToken) {
                  onAuthRejected && onAuthRejected('create');
                  return;
                }
                onRoomCreated({
                  roomCode: generatedCode,
                  userName: userName.trim(),
                  isHost: true,
                  participantId: createdConfig.participantId || null,
                  maxParticipants,
                  roomMode: createdConfig.roomMode,
                  enabledAnalyses: createdConfig.enabledAnalyses
                });
              }}
              className="flex-1 py-2.5 rounded-xl bg-deepsea-800 dark:bg-deepsea-700 hover:bg-deepsea-900 dark:hover:bg-deepsea-600 text-white text-sm font-semibold flex items-center justify-center space-x-2 shadow-md transition-all cursor-pointer"
            >
              <span>Enter Room</span><ArrowRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Join Room Inline Card ────────────────────────────────────────────────────
function JoinRoomCard({ onRoomJoined, authToken = '', defaultUserName = '', onAuthRejected }) {
  const [userName, setUserName] = useState(defaultUserName);

  useEffect(() => {
    if (defaultUserName) {
      setUserName((prev) => prev || defaultUserName);
    }
  }, [defaultUserName]);
  const [roomCode, setRoomCode] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState('');

  const handleJoin = (e) => {
    e?.preventDefault();
    if (!authToken) {
      onAuthRejected && onAuthRejected('join');
      return;
    }
    const name = userName.trim();
    const code = roomCode.trim().toUpperCase();
    if (!name) { setError('Please enter your name.'); return; }
    if (!code) { setError('Please enter the room code.'); return; }
    setError('');
    setIsLoading(true);
    const clientSessionId =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `cs_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    const socket = getSocket();
    if (!socket.connected) {
      socket.connect();
    }
    socket.timeout(8000).emit(
      'validate-room',
      { roomCode: code, userName: name, token: authToken, forceParticipant: true, clientSessionId },
      (err, res) => {
        if (err) {
          setIsLoading(false);
          setError('Connection timed out reaching the room server. Please try again.');
          return;
        }
        setIsLoading(false);
        if (res?.success) {
          onRoomJoined({ 
            roomCode: code, 
            userName: name, 
            isHost: false, 
            forceParticipant: true,
            clientSessionId,
            maxParticipants: res.maxParticipants || 5,
            roomMode: res.roomMode || 'interview',
            enabledAnalyses: Array.isArray(res.enabledAnalyses) ? res.enabledAnalyses : ALL_ANALYSIS_KEYS
          }); 
        } else if (res?.error === 'auth_required' || res?.error === 'session_expired') {
          setError(res?.message || 'Authentication required.');
          onAuthRejected && onAuthRejected('join', res.error === 'session_expired');
        } else {
          if (res?.error === 'user_blocked' || res?.statusCode === 403) {
            setError(res?.message || 'You have been blocked by the host from joining this room.');
          } else if (res?.error === 'room_full') {
            setError(res?.message || 'This room is already full (maximum 5 participants).');
          } else if (res?.error === 'invalid_code') {
            setError(res?.message || 'Invalid Room Code');
          } else {
            setError(res?.message || 'Invalid Room Code');
          }
        }
      }
    );
  };

  return (
    <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-card p-6 sm:p-8 flex flex-col h-full transition-colors duration-200">
      <div className="flex items-center space-x-3 mb-6">
        <div className="w-11 h-11 rounded-xl bg-sky-50 dark:bg-slate-800 border border-sky-100 dark:border-slate-700 flex items-center justify-center">
          <Users className="w-5 h-5 text-deepsea-800 dark:text-sky-400" />
        </div>
        <div>
          <h3 className="text-lg font-bold text-deepsea-900 dark:text-white">Join Secure Room</h3>
          <p className="text-xs text-slate-500 dark:text-slate-400">Connect as Participant</p>
        </div>
      </div>

      <form onSubmit={handleJoin} className="space-y-4 flex-1 flex flex-col">
        <div className="flex-1 space-y-4">
          <p className="text-sm text-slate-600 dark:text-slate-300">Join an existing room using the room code.</p>
          <div>
            <label className="block text-sm font-semibold text-slate-700 dark:text-slate-300 mb-1.5">Your Name</label>
            <div className="relative">
              <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none">
                <User className="w-4 h-4 text-slate-400" />
              </div>
              <input type="text" value={userName} onChange={e => setUserName(e.target.value)}
                placeholder="e.g. Alex Smith" maxLength={40} autoComplete="name"
                className="w-full pl-10 pr-4 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 dark:bg-slate-800 focus:outline-none focus:ring-2 focus:ring-deepsea-800/20 focus:border-deepsea-800 dark:focus:border-sky-400 text-sm text-slate-900 dark:text-white placeholder:text-slate-400 transition-all" />
            </div>
          </div>
          <div>
            <label className="block text-sm font-semibold text-slate-700 dark:text-slate-300 mb-1.5">Room Code</label>
            <div className="relative">
              <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none">
                <KeyRound className="w-4 h-4 text-slate-400" />
              </div>
              <input type="text" value={roomCode} onChange={e => setRoomCode(e.target.value.toUpperCase())}
                placeholder="e.g. PG-7K4X92" maxLength={10}
                className="w-full pl-10 pr-4 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 dark:bg-slate-800 focus:outline-none focus:ring-2 focus:ring-deepsea-800/20 focus:border-deepsea-800 dark:focus:border-sky-400 text-sm font-mono uppercase tracking-wider text-slate-900 dark:text-white placeholder:text-slate-400 transition-all" />
            </div>
          </div>
          {error && (
            <div className="bg-rose-50 dark:bg-rose-950/60 border border-rose-200 dark:border-rose-900 rounded-xl p-3 flex items-start space-x-2">
              <AlertCircle className="w-4 h-4 text-rose-500 shrink-0 mt-0.5" />
              <span className="text-xs text-rose-700 dark:text-rose-300 font-semibold">{error}</span>
            </div>
          )}
        </div>
        <button type="submit" disabled={isLoading}
          className="w-full py-3 rounded-xl bg-white dark:bg-slate-800 border-2 border-deepsea-800 dark:border-sky-500 text-deepsea-800 dark:text-sky-300 hover:bg-deepsea-50 dark:hover:bg-slate-700 font-semibold text-sm flex items-center justify-center space-x-2 shadow-xs disabled:opacity-50 transition-all cursor-pointer">
          {isLoading ? <span>Validating...</span> : <span>Join Secure Room</span>}
        </button>
      </form>
    </div>
  );
}

// ─── Feature Card ─────────────────────────────────────────────────────────────
function FeatureCard({ icon: Icon, title, description, badge, color = 'deepsea' }) {
  return (
    <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-6 shadow-card hover:shadow-card-hover transition-all duration-300">
      <div className={`w-12 h-12 rounded-xl flex items-center justify-center mb-4 ${
        color === 'emerald' ? 'bg-emerald-50 dark:bg-emerald-950 border border-emerald-100 dark:border-emerald-900' :
        color === 'deepsea' ? 'bg-deepsea-50 dark:bg-slate-800 border border-deepsea-200/60 dark:border-slate-700' :
        'bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700'
      }`}>
        <Icon className={`w-6 h-6 ${color === 'emerald' ? 'text-emerald-600 dark:text-emerald-400' : 'text-deepsea-700 dark:text-sky-400'}`} />
      </div>
      <div className="flex items-start justify-between mb-2">
        <h3 className="text-base font-bold text-deepsea-900 dark:text-white">{title}</h3>
        {badge && (
          <span className={`ml-2 text-[10px] font-semibold uppercase tracking-wider px-2 py-0.5 rounded-full border shrink-0 ${
            badge === 'Active'
              ? 'bg-emerald-50 dark:bg-emerald-950/70 text-emerald-700 dark:text-emerald-400 border-emerald-200 dark:border-emerald-900'
              : 'bg-deepsea-50 dark:bg-slate-800 text-deepsea-700 dark:text-sky-300 border-deepsea-200/80 dark:border-slate-700'
          }`}>
            {badge}
          </span>
        )}
      </div>
      <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">{description}</p>
    </div>
  );
}

// ─── HomePage ─────────────────────────────────────────────────────────────────
export default function HomePage({
  onEnterRoom,
  currentUser = null,
  onRequireLogin,
  onRequireRegister,
  onSessionExpired,
  sessionExpiredNotice = false,
  onDismissSessionNotice,
  roomNotice = null,
  onDismissRoomNotice,
  historyRefreshKey = 0
}) {
  const [loginModalAction, setLoginModalAction] = useState(null); // null | 'create' | 'join'
  const [modalSessionExpired, setModalSessionExpired] = useState(false);
  const [localHistoryVersion, setLocalHistoryVersion] = useState(0);
  const isAuthenticatedUser = Boolean(currentUser && currentUser.token && !currentUser.isGuest);

  const openLoginModal = (actionType, expired = false) => {
    setModalSessionExpired(Boolean(expired || sessionExpiredNotice));
    setLoginModalAction(actionType);
  };

  const handleBackendAuthRejection = (attemptedAction, expired = false) => {
    if (onSessionExpired) onSessionExpired(expired);
    openLoginModal(attemptedAction, expired);
  };

  return (
    <div className="flex-1 flex flex-col bg-white dark:bg-slate-950 transition-colors duration-200 relative">
      {roomNotice?.message && (
        <div
          role="alert"
          data-testid="room-removal-banner"
          className="bg-rose-50 dark:bg-rose-950/70 border-b border-rose-200 dark:border-rose-900 px-4 py-3"
        >
          <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-3 text-xs sm:text-sm text-rose-900 dark:text-rose-200">
            <div className="flex items-center space-x-2">
              <AlertCircle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0" />
              <span className="font-semibold">{roomNotice.message}</span>
            </div>
            {onDismissRoomNotice && (
              <button
                type="button"
                onClick={onDismissRoomNotice}
                className="p-1 rounded-lg text-rose-700 dark:text-rose-300 hover:bg-rose-100 dark:hover:bg-rose-900/50 cursor-pointer"
                aria-label="Dismiss call notice"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>
      )}
      {sessionExpiredNotice && !isAuthenticatedUser && (
        <div className="bg-amber-50 dark:bg-amber-950/60 border-b border-amber-200 dark:border-amber-900 px-4 py-3">
          <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-3 text-xs sm:text-sm text-amber-900 dark:text-amber-200">
            <div className="flex items-center space-x-2">
              <AlertCircle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
              <span className="font-semibold">Your session has expired. Please sign in again to create or join rooms.</span>
            </div>
            <div className="flex items-center space-x-2">
              <button
                type="button"
                onClick={() => onRequireLogin && onRequireLogin()}
                className="px-3 py-1 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-bold text-xs cursor-pointer transition-colors"
              >
                Sign In Again
              </button>
              {onDismissSessionNotice && (
                <button
                  type="button"
                  onClick={onDismissSessionNotice}
                  className="p-1 rounded-lg text-amber-700 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-amber-900/50 cursor-pointer"
                  aria-label="Dismiss session notice"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>
        </div>
      )}
      {/* Hero Section */}
      <section className="bg-white dark:bg-slate-950 border-b border-slate-100 dark:border-slate-800">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-16 sm:py-24 text-center">
          <div className="inline-flex items-center space-x-2 px-4 py-1.5 rounded-full bg-deepsea-50 dark:bg-slate-900 border border-deepsea-200/80 dark:border-slate-800 text-deepsea-800 dark:text-sky-300 text-xs font-semibold mb-6">
            <Shield className="w-3.5 h-3.5 text-deepsea-700 dark:text-sky-400" />
            <span>Academic AI Security Research Platform</span>
          </div>

          <h1 className="text-4xl sm:text-5xl lg:text-6xl font-extrabold text-deepsea-900 dark:text-white tracking-tight max-w-4xl mx-auto leading-tight">
            DeepFake and Liveness{' '}
            <span className="text-transparent bg-clip-text bg-gradient-to-r from-deepsea-700 via-sky-500 to-sky-400">Detection</span>
          </h1>

          <p className="mt-6 text-lg sm:text-xl text-slate-600 dark:text-slate-300 max-w-2xl mx-auto leading-relaxed">
            Connect in real time while PulseGuard AI analyzes liveness, rPPG pulse, deepfake artifacts, and lip-audio synchronization during live calls.
          </p>

          <div className="mt-8 flex flex-col sm:flex-row items-center justify-center gap-4">
            {!isAuthenticatedUser ? (
              <>
                <button
                  type="button"
                  onClick={() => openLoginModal('create')}
                  className="w-full sm:w-auto px-8 py-3.5 rounded-xl bg-deepsea-800 dark:bg-deepsea-700 hover:bg-deepsea-900 dark:hover:bg-deepsea-600 text-white font-bold text-sm shadow-lg shadow-deepsea-800/20 flex items-center justify-center space-x-2 transition-all cursor-pointer"
                >
                  <Video className="w-4 h-4" />
                  <span>Create Room</span>
                  <Lock className="w-3.5 h-3.5 text-sky-300" aria-label="Login required" />
                </button>
                <button
                  type="button"
                  onClick={() => openLoginModal('join')}
                  className="w-full sm:w-auto px-8 py-3.5 rounded-xl bg-white dark:bg-slate-900 border-2 border-deepsea-800 dark:border-sky-500 text-deepsea-800 dark:text-sky-300 hover:bg-deepsea-50 dark:hover:bg-slate-800 font-bold text-sm flex items-center justify-center space-x-2 transition-all cursor-pointer"
                >
                  <Users className="w-4 h-4" />
                  <span>Join Room</span>
                  <Lock className="w-3.5 h-3.5 text-deepsea-600 dark:text-sky-400" aria-label="Login required" />
                </button>
              </>
            ) : (
              <>
                <a href="#secure-room"
                  className="w-full sm:w-auto px-8 py-3.5 rounded-xl bg-deepsea-800 dark:bg-deepsea-700 hover:bg-deepsea-900 dark:hover:bg-deepsea-600 text-white font-bold text-sm shadow-lg shadow-deepsea-800/20 flex items-center justify-center space-x-2 transition-all cursor-pointer">
                  <Video className="w-4 h-4" />
                  <span>Create Room</span>
                </a>
                <a href="#secure-room"
                  className="w-full sm:w-auto px-8 py-3.5 rounded-xl bg-white dark:bg-slate-900 border-2 border-deepsea-800 dark:border-sky-500 text-deepsea-800 dark:text-sky-300 hover:bg-deepsea-50 dark:hover:bg-slate-800 font-bold text-sm flex items-center justify-center space-x-2 transition-all cursor-pointer">
                  <Users className="w-4 h-4" />
                  <span>Join Room</span>
                </a>
                <a href="#interview-dashboard"
                  className="w-full sm:w-auto px-6 py-3.5 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700 font-semibold text-sm flex items-center justify-center space-x-2 transition-all cursor-pointer">
                  <History className="w-4 h-4 text-deepsea-700 dark:text-sky-400" />
                  <span>Interview History</span>
                </a>
              </>
            )}
          </div>

          {/* Trust badges */}
          <div className="mt-10 flex flex-wrap items-center justify-center gap-4 text-xs text-slate-500 dark:text-slate-400">
            {[
              { icon: Lock, text: 'WebRTC P2P Encrypted' },
              { icon: Zap, text: 'Real-Time Communication' },
              { icon: Shield, text: 'AI Security Designed' },
              { icon: Globe, text: 'Up to 5 Participants' },
            ].map(({ icon: Icon, text }) => (
              <div key={text} className="flex items-center space-x-1.5 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 px-3 py-1.5 rounded-xl">
                <Icon className="w-3.5 h-3.5 text-deepsea-700 dark:text-sky-400" />
                <span className="font-medium">{text}</span>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Feature Cards */}
      <section className="bg-slate-50/60 dark:bg-slate-900/40 py-14 border-b border-slate-100 dark:border-slate-800">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="text-center mb-10">
            <h2 className="text-2xl sm:text-3xl font-bold text-deepsea-900 dark:text-white">Security-First Architecture</h2>
            <p className="mt-2 text-slate-600 dark:text-slate-400 text-sm max-w-xl mx-auto">Real-time communication built on a foundation designed for AI-powered security analysis.</p>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
            <FeatureCard icon={Video} color="emerald" title="Real-Time Calling" badge="Active"
              description="Encrypted multi-peer WebRTC video and audio calling for up to 5 participants." />
            <FeatureCard icon={Activity} color="emerald" title="Liveness & rPPG Pulse" badge="Active"
              description="478-point facial landmark tracking paired with PhysNet 3D-CNN physiological pulse estimation." />
            <FeatureCard icon={Brain} color="deepsea" title="Deepfake CNN" badge="Active"
              description="EfficientNet-B4 spatial model evaluating facial manipulation and synthetic blending cues." />
            <FeatureCard icon={Mic} color="deepsea" title="Lip & A/V Sync Analysis" badge="Active"
              description="Tracks mouth articulation open/close kinematics against live microphone speech RMS energy." />
            <FeatureCard icon={Layers} color="deepsea" title="Temporal Analysis" badge="Active"
              description="Detects frame-to-frame facial continuity breaks, lighting flicker, and prediction oscillation." />
            <FeatureCard icon={ShieldCheck} color="emerald" title="Overall Risk Review" badge="Active"
              description="Correlates all 7 AI modules into transparent Low, Medium, High, and Inconclusive review states." />
            <FeatureCard icon={Lock} color="deepsea" title="Privacy Protection" badge="Active"
              description="On-device media capture and passive audio RMS envelopes with zero stored audio or raw video." />
          </div>
        </div>
      </section>

      {/* Secure Room Section */}
      <section id="secure-room" className="bg-white dark:bg-slate-950 py-14 border-b border-slate-100 dark:border-slate-800">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="text-center mb-10">
            <h2 className="text-2xl sm:text-3xl font-bold text-deepsea-900 dark:text-white">Start a Secure Session</h2>
            <p className="mt-2 text-slate-600 dark:text-slate-400 text-sm max-w-xl mx-auto">Create or join a private room for a real-time video call with up to 5 participants.</p>
          </div>
          {!isAuthenticatedUser ? (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              {/* Locked Create Room Card for Guest Participants */}
              <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-card p-6 sm:p-8 flex flex-col justify-between space-y-5">
                <div className="space-y-4">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center space-x-3">
                      <div className="w-11 h-11 rounded-xl bg-deepsea-900 dark:bg-deepsea-800 flex items-center justify-center shadow-md">
                        <Video className="w-5 h-5 text-sky-400" />
                      </div>
                      <div>
                        <h3 className="text-lg font-bold text-deepsea-900 dark:text-white">Create Room</h3>
                        <p className="text-xs text-slate-500 dark:text-slate-400">Host an authenticated session</p>
                      </div>
                    </div>
                    <span className="inline-flex items-center space-x-1 text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700">
                      <Lock className="w-3 h-3" />
                      <span>Locked</span>
                    </span>
                  </div>
                  <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                    Sign in to your PulseGuard AI account to generate a private room code and configure participant capacity.
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => openLoginModal('create')}
                  className="w-full py-3 rounded-xl bg-deepsea-800 dark:bg-deepsea-700 hover:bg-deepsea-900 dark:hover:bg-deepsea-600 text-white font-semibold text-sm flex items-center justify-center space-x-2 shadow-md transition-all cursor-pointer"
                >
                  <Lock className="w-4 h-4 text-sky-300" />
                  <span>Create Room</span>
                </button>
              </div>

              {/* Locked Join Room Card for Guest Participants */}
              <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-card p-6 sm:p-8 flex flex-col justify-between space-y-5">
                <div className="space-y-4">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center space-x-3">
                      <div className="w-11 h-11 rounded-xl bg-sky-50 dark:bg-slate-800 border border-sky-100 dark:border-slate-700 flex items-center justify-center">
                        <Users className="w-5 h-5 text-deepsea-800 dark:text-sky-400" />
                      </div>
                      <div>
                        <h3 className="text-lg font-bold text-deepsea-900 dark:text-white">Join Room</h3>
                        <p className="text-xs text-slate-500 dark:text-slate-400">Connect as authenticated participant</p>
                      </div>
                    </div>
                    <span className="inline-flex items-center space-x-1 text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700">
                      <Lock className="w-3 h-3" />
                      <span>Locked</span>
                    </span>
                  </div>
                  <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                    Authentication is required before entering a room code or connecting to a live video call.
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => openLoginModal('join')}
                  className="w-full py-3 rounded-xl bg-white dark:bg-slate-800 border-2 border-deepsea-800 dark:border-sky-500 text-deepsea-800 dark:text-sky-300 hover:bg-deepsea-50 dark:hover:bg-slate-700 font-semibold text-sm flex items-center justify-center space-x-2 shadow-xs transition-all cursor-pointer"
                >
                  <Lock className="w-4 h-4" />
                  <span>Join Room</span>
                </button>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <CreateRoomCard
                onRoomCreated={onEnterRoom}
                authToken={currentUser?.token}
                defaultUserName={currentUser?.name || ''}
                onAuthRejected={handleBackendAuthRejection}
                onRoomActivity={() => setLocalHistoryVersion((v) => v + 1)}
              />
              <JoinRoomCard
                onRoomJoined={onEnterRoom}
                authToken={currentUser?.token}
                defaultUserName={currentUser?.name || ''}
                onAuthRejected={handleBackendAuthRejection}
              />
            </div>
          )}
        </div>
      </section>

      {/* Authenticated User Interview History Dashboard */}
      {isAuthenticatedUser && (
        <InterviewHistoryDashboard
          currentUser={currentUser}
          refreshTrigger={historyRefreshKey + localHistoryVersion}
          onSessionExpired={(expired) => onSessionExpired && onSessionExpired(expired)}
        />
      )}

      {/* Login Required Popup Modal (Dark Theme) */}
      <LoginRequiredModal
        isOpen={loginModalAction !== null}
        actionType={loginModalAction || 'create'}
        sessionExpired={modalSessionExpired}
        onClose={() => setLoginModalAction(null)}
        onLogin={() => {
          const action = loginModalAction || 'create';
          setLoginModalAction(null);
          if (onRequireLogin) onRequireLogin(action);
        }}
        onRegister={() => {
          const action = loginModalAction || 'create';
          setLoginModalAction(null);
          if (onRequireRegister) onRequireRegister(action);
        }}
      />

      {/* Use Cases */}
      <section className="bg-slate-50/60 dark:bg-slate-900/40 py-14">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="text-center mb-8">
            <h2 className="text-2xl font-bold text-deepsea-900 dark:text-white">Designed For</h2>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4">
            {[
              'Secure Interviews', 'Online Examinations', 'Remote Recruitment',
              'Business Meetings', 'Secure Consultations', 'Identity Verification'
            ].map(use => (
              <div key={use} className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 text-center shadow-xs">
                <div className="w-8 h-8 rounded-lg bg-deepsea-50 dark:bg-slate-800 flex items-center justify-center mx-auto mb-2">
                  <CheckCircle className="w-4 h-4 text-deepsea-700 dark:text-sky-400" />
                </div>
                <p className="text-xs font-semibold text-slate-700 dark:text-slate-300">{use}</p>
              </div>
            ))}
          </div>
        </div>
      </section>
    </div>
  );
}
