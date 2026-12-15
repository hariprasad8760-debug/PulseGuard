import React, { useState, useEffect } from 'react';
import Header from './components/Header';
import Footer from './components/Footer';
import HomePage from './pages/HomePage';
import HowItWorksPage from './pages/HowItWorksPage';
import AboutPage from './pages/AboutPage';
import SettingsPage from './pages/SettingsPage';
import LoginPage from './pages/LoginPage';
import CallScreen from './components/CallScreen';
import PostLoginSplash from './components/PostLoginSplash';
import PreInterviewVerification from './components/PreInterviewVerification';
import InterviewHistoryDashboard from './components/InterviewHistoryDashboard';
import { getCurrentUser, logoutUser, verifyAuthSession, leaveRoomRecord, ALL_ANALYSIS_KEYS } from './services/api';
import { refreshSocketAuth } from './services/socket';

export default function App() {
  const [currentPage, setCurrentPage] = useState('home'); // 'home' | 'security' | 'how-it-works' | 'about' | 'settings' | 'login' | 'register'
  const [currentScreen, setCurrentScreen] = useState('page'); // 'page' | 'verification' | 'call'
  const [roomData, setRoomData] = useState(null); // { roomCode, userName, isHost }
  const [preVerifiedStream, setPreVerifiedStream] = useState(null);
  
  // Authenticated user state (null = Guest Participant mode)
  const [currentUser, setCurrentUser] = useState(() => getCurrentUser());
  const [sessionExpiredNotice, setSessionExpiredNotice] = useState(false);
  const [historyRefreshKey, setHistoryRefreshKey] = useState(0);
  // Post-login black splash intro overlay (< 4s total transition)
  const [showPostLoginSplash, setShowPostLoginSplash] = useState(false);

  // Validate active session against backend /api/auth/verify on startup and periodically
  useEffect(() => {
    let active = true;
    const syncSession = async () => {
      if (!getCurrentUser()) return;
      const res = await verifyAuthSession();
      if (!active) return;
      if (!res.authenticated) {
        setCurrentUser(null);
        setSessionExpiredNotice(Boolean(res.expired));
        setRoomData(null);
        setCurrentScreen('page');
        refreshSocketAuth();
      }
    };

    syncSession();
    const interval = setInterval(syncSession, 60000);
    return () => {
      active = false;
      clearInterval(interval);
    };
  }, []);

  // Theme state ('light' | 'dark')
  const [theme, setTheme] = useState(() => localStorage.getItem('pg_theme') || 'light');

  useEffect(() => {
    if (theme === 'dark') {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
    }
    localStorage.setItem('pg_theme', theme);
  }, [theme]);

  const handleToggleTheme = () => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  };

  const handleEnterRoom = (data) => {
    if (!getCurrentUser()) {
      setCurrentPage('login');
      return;
    }
    setPreVerifiedStream(null);
    const roomMode = data?.roomMode === 'normal' ? 'normal' : 'interview';
    const enabledAnalyses =
      roomMode === 'normal'
        ? []
        : Array.isArray(data?.enabledAnalyses)
        ? data.enabledAnalyses
        : ALL_ANALYSIS_KEYS;

    const normalizedRoom = {
      ...data,
      roomMode,
      enabledAnalyses
    };
    setRoomData(normalizedRoom);

    const needsPreVerification =
      !normalizedRoom.isHost &&
      roomMode === 'interview' &&
      (enabledAnalyses.includes('eye') || enabledAnalyses.includes('voice'));

    if (needsPreVerification) {
      // Candidate enters pre-interview verification strictly for selected Eye and/or Voice options
      setCurrentScreen('verification');
    } else {
      setCurrentScreen('call');
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleVerificationComplete = (verifiedStream) => {
    setPreVerifiedStream(verifiedStream || null);
    setCurrentScreen('call');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleVerificationCancel = () => {
    setPreVerifiedStream(null);
    setRoomData(null);
    setCurrentScreen('page');
    setCurrentPage('home');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleLeaveCall = async () => {
    const activeRoom = roomData;
    setRoomData(null);
    setPreVerifiedStream(null);
    setCurrentScreen('page');
    setCurrentPage('home');
    if (activeRoom?.roomCode) {
      await leaveRoomRecord({ roomCode: activeRoom.roomCode, endRoom: activeRoom.isHost });
    }
    setHistoryRefreshKey((prev) => prev + 1);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleNavigate = (pageId) => {
    if (currentScreen === 'call') {
      const confirmLeave = window.confirm('You are in an active video call. Are you sure you want to leave the room?');
      if (confirmLeave) {
        handleLeaveCall();
        setCurrentPage(pageId);
      }
    } else {
      setCurrentPage(pageId);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const handleLoginSuccess = (userData) => {
    setSessionExpiredNotice(false);
    setShowPostLoginSplash(true);
    setCurrentUser(userData);
    setCurrentPage('home');
    refreshSocketAuth();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleLogout = () => {
    setShowPostLoginSplash(false);
    setSessionExpiredNotice(false);
    logoutUser();
    setCurrentUser(null);
    setRoomData(null);
    setCurrentScreen('page');
    setCurrentPage('home');
    refreshSocketAuth();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleSessionExpired = (expired = true) => {
    logoutUser();
    setCurrentUser(null);
    setSessionExpiredNotice(Boolean(expired));
    setRoomData(null);
    setCurrentScreen('page');
    refreshSocketAuth();
  };

  const isInCall = currentScreen === 'call';
  const isPreVerifying = currentScreen === 'verification';
  const hideChrome = isInCall || isPreVerifying;
  const isAuthPage = !currentUser && (currentPage === 'login' || currentPage === 'register');

  // Dedicated Login / Register View when Guest selects Login or Register
  if (isAuthPage) {
    return (
      <LoginPage
        initialMode={currentPage === 'register' ? 'signup' : 'signin'}
        onLoginSuccess={handleLoginSuccess}
        onBackToHome={() => handleNavigate('home')}
        theme={theme}
        onToggleTheme={handleToggleTheme}
      />
    );
  }

  return (
    <div className={`${
      isInCall ? 'h-screen w-screen overflow-hidden bg-slate-950' : 'min-h-screen bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 transition-colors duration-200'
    } flex flex-col selection:bg-deepsea-100 selection:text-deepsea-900 font-sans`}>

      {/* Post-Login Black Intro Splash Overlay (< 4s reveal into Home screen) */}
      {showPostLoginSplash && (
        <PostLoginSplash onComplete={() => setShowPostLoginSplash(false)} />
      )}

      {/* Global Navigation Header — hidden during video call and pre-interview verification */}
      {!hideChrome && (
        <Header
          currentPage={currentPage}
          onNavigate={handleNavigate}
          theme={theme}
          onToggleTheme={handleToggleTheme}
          currentUser={currentUser}
          onLogout={handleLogout}
        />
      )}

      {/* Main Content Area */}
      <main className={`flex-1 flex flex-col ${isInCall ? 'overflow-hidden' : ''}`}>
        {isPreVerifying && roomData && currentUser ? (
          <PreInterviewVerification
            roomData={roomData}
            candidateName={currentUser.name || roomData.userName}
            onVerificationComplete={handleVerificationComplete}
            onCancel={handleVerificationCancel}
          />
        ) : isInCall && roomData && currentUser ? (
          /* CallScreen takes 100% of the viewport with its own compact internal call bar */
          <CallScreen
            roomData={roomData}
            initialStream={preVerifiedStream}
            candidateId={currentUser.name || roomData.userName}
            onLeaveCall={handleLeaveCall}
          />
        ) : (
          <>
            {currentPage === 'home' && (
              <HomePage
                onEnterRoom={handleEnterRoom}
                currentUser={currentUser}
                onRequireLogin={() => handleNavigate('login')}
                onRequireRegister={() => handleNavigate('register')}
                onSessionExpired={handleSessionExpired}
                sessionExpiredNotice={sessionExpiredNotice}
                historyRefreshKey={historyRefreshKey}
              />
            )}
            {currentPage === 'dashboard' && currentUser && (
              <div className="flex-1 flex flex-col bg-white dark:bg-slate-950">
                <section className="border-b border-slate-100 dark:border-slate-800 bg-white dark:bg-slate-950 py-10">
                  <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                    <div>
                      <h1 className="text-2xl sm:text-3xl font-extrabold text-deepsea-900 dark:text-white">
                        Security Dashboard
                      </h1>
                      <p className="text-sm text-slate-600 dark:text-slate-300 mt-1">
                        Welcome back, {currentUser.name}. Review your MySQL-persisted interview sessions below.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleNavigate('home')}
                      className="px-5 py-2.5 rounded-xl bg-deepsea-800 hover:bg-deepsea-900 text-white text-xs sm:text-sm font-bold shadow-md transition-all cursor-pointer"
                    >
                      Create or Join Room
                    </button>
                  </div>
                </section>
                <InterviewHistoryDashboard
                  currentUser={currentUser}
                  refreshTrigger={historyRefreshKey}
                  onSessionExpired={handleSessionExpired}
                />
              </div>
            )}
            {currentPage === 'how-it-works' && (
              <HowItWorksPage onNavigate={handleNavigate} />
            )}
            {(currentPage === 'about' || currentPage === 'security') && (
              <AboutPage />
            )}
            {currentPage === 'settings' && (
              <SettingsPage theme={theme} onToggleTheme={handleToggleTheme} />
            )}
          </>
        )}
      </main>

      {/* Footer — hidden during call and pre-interview verification */}
      {!hideChrome && <Footer onNavigate={handleNavigate} />}
    </div>
  );
}
