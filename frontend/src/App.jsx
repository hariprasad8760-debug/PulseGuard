import React, { useState, useEffect, useCallback, useRef } from 'react';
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

const PAGE_TO_PATH = {
  home: '/',
  dashboard: '/dashboard',
  'how-it-works': '/how-it-works',
  about: '/about',
  security: '/security',
  settings: '/settings',
  login: '/login',
  register: '/register'
};

const PATH_TO_PAGE = {
  '/': 'home',
  '/home': 'home',
  '/dashboard': 'dashboard',
  '/how-it-works': 'how-it-works',
  '/about': 'about',
  '/security': 'security',
  '/settings': 'settings',
  '/login': 'login',
  '/signin': 'login',
  '/register': 'register',
  '/signup': 'register'
};

function resolveInitialPage() {
  if (typeof window === 'undefined') return 'home';
  const normalized = window.location.pathname.replace(/\/+$/, '') || '/';
  return PATH_TO_PAGE[normalized] || 'home';
}

function pushPageUrl(pageId, replace = false) {
  if (typeof window === 'undefined') return;
  const targetPath = PAGE_TO_PATH[pageId] || '/';
  if (window.location.pathname === targetPath) return;
  if (replace) {
    window.history.replaceState({ page: pageId }, '', targetPath);
  } else {
    window.history.pushState({ page: pageId }, '', targetPath);
  }
}

export default function App() {
  const [currentUser, setCurrentUser] = useState(() => getCurrentUser());
  const [currentPage, setCurrentPage] = useState(() => {
    const initial = resolveInitialPage();
    const user = getCurrentUser();
    if (user && (initial === 'login' || initial === 'register')) return 'home';
    if (!user && initial === 'dashboard') return 'login';
    return initial;
  });
  const [currentScreen, setCurrentScreen] = useState('page'); // 'page' | 'verification' | 'call'
  const [roomData, setRoomData] = useState(null); // { roomCode, userName, isHost }
  const [preVerifiedStream, setPreVerifiedStream] = useState(null);
  const [sessionExpiredNotice, setSessionExpiredNotice] = useState(false);
  const [roomNotice, setRoomNotice] = useState(null);
  const [historyRefreshKey, setHistoryRefreshKey] = useState(0);
  // Post-login black splash intro overlay (< 4s total transition)
  const [showPostLoginSplash, setShowPostLoginSplash] = useState(false);
  const postLoginTargetRef = useRef(
    typeof window !== 'undefined' && !getCurrentUser() && resolveInitialPage() === 'dashboard'
      ? 'dashboard'
      : null
  );

  // Keep browser URL aligned with initial auth guard & listen to Back/Forward navigation
  useEffect(() => {
    pushPageUrl(currentPage, true);
    const handlePopState = () => {
      if (currentScreen !== 'page') return;
      const next = resolveInitialPage();
      const user = getCurrentUser();
      if (user && (next === 'login' || next === 'register')) {
        setCurrentPage('home');
        pushPageUrl('home', true);
      } else if (!user && next === 'dashboard') {
        postLoginTargetRef.current = 'dashboard';
        setCurrentPage('login');
        pushPageUrl('login', true);
      } else {
        setCurrentPage(next);
      }
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentScreen]);

  // Sync login/logout across browser tabs (localStorage sessions)
  useEffect(() => {
    const handleStorage = (e) => {
      if (e.key && !e.key.startsWith('pg_')) return;
      if (e.key === 'pg_theme') {
        setTheme(e.newValue === 'dark' ? 'dark' : 'light');
        return;
      }
      const nextUser = getCurrentUser();
      setCurrentUser(nextUser);
      refreshSocketAuth();
      if (!nextUser) {
        setRoomData(null);
        setCurrentScreen('page');
        setCurrentPage((prev) => (prev === 'dashboard' ? 'login' : prev));
      } else {
        setCurrentPage((prev) => (prev === 'login' || prev === 'register' ? 'home' : prev));
      }
    };
    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, []);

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
        setCurrentPage((prev) => (prev === 'dashboard' ? 'login' : prev));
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

  const navigateToPage = useCallback((pageId, replace = false) => {
    const user = getCurrentUser();
    let target = pageId;
    if (user && (pageId === 'login' || pageId === 'register')) {
      target = 'home';
    } else if (!user && pageId === 'dashboard') {
      postLoginTargetRef.current = 'dashboard';
      target = 'login';
    }
    setCurrentPage(target);
    pushPageUrl(target, replace);
  }, []);

  const handleEnterRoom = (data) => {
    if (!getCurrentUser()) {
      postLoginTargetRef.current = 'secure-room';
      navigateToPage('login');
      return;
    }
    setRoomNotice(null);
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
      enabledAnalyses.includes('voice');

    if (needsPreVerification) {
      // Candidate enters pre-interview verification strictly for Voice Verification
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
    navigateToPage('home');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleLeaveCall = async (leaveMeta = null) => {
    const activeRoom = roomData;
    setRoomData(null);
    setPreVerifiedStream(null);
    setCurrentScreen('page');
    navigateToPage('home');
    if (leaveMeta?.removalNotice) {
      setRoomNotice({
        type: leaveMeta.action === 'block' ? 'block' : 'kick',
        message: leaveMeta.removalNotice
      });
    }
    if (activeRoom?.roomCode && !leaveMeta?.removedByHost) {
      await leaveRoomRecord({
        roomCode: activeRoom.roomCode,
        endRoom: Boolean(activeRoom.isHost),
        participantId: leaveMeta?.participantId || activeRoom.participantId || null,
        clientSessionId: activeRoom.clientSessionId || null
      });
    }
    setHistoryRefreshKey((prev) => prev + 1);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleNavigate = (pageId) => {
    if (currentScreen === 'call') {
      const confirmLeave = window.confirm('You are in an active video call. Are you sure you want to leave the room?');
      if (confirmLeave) {
        handleLeaveCall();
        navigateToPage(pageId);
      }
    } else {
      navigateToPage(pageId);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const handleRequireAuth = (pageId, intent = null) => {
    if (intent === 'create' || intent === 'join') {
      postLoginTargetRef.current = 'secure-room';
    }
    handleNavigate(pageId);
  };

  const handleSplashComplete = useCallback(() => {
    setShowPostLoginSplash(false);
    const target = postLoginTargetRef.current;
    postLoginTargetRef.current = null;
    if (target === 'secure-room') {
      setTimeout(() => {
        const el = document.getElementById('secure-room');
        if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 60);
    }
  }, []);

  const handleLoginSuccess = (userData) => {
    setSessionExpiredNotice(false);
    setShowPostLoginSplash(true);
    setCurrentUser(userData);
    const targetPage = postLoginTargetRef.current === 'dashboard' ? 'dashboard' : 'home';
    if (targetPage === 'dashboard') {
      postLoginTargetRef.current = null;
    }
    setCurrentPage(targetPage);
    pushPageUrl(targetPage, true);
    refreshSocketAuth();
    window.scrollTo({ top: 0, behavior: 'auto' });
  };

  const handleLogout = () => {
    setShowPostLoginSplash(false);
    setSessionExpiredNotice(false);
    postLoginTargetRef.current = null;
    logoutUser();
    setCurrentUser(null);
    setRoomData(null);
    setCurrentScreen('page');
    setCurrentPage('home');
    pushPageUrl('home', true);
    refreshSocketAuth();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleSessionExpired = (expired = true) => {
    logoutUser();
    setCurrentUser(null);
    setSessionExpiredNotice(Boolean(expired));
    setRoomData(null);
    setCurrentScreen('page');
    setCurrentPage((prev) => (prev === 'dashboard' ? 'login' : prev));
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
        onBackToHome={() => {
          postLoginTargetRef.current = null;
          handleNavigate('home');
        }}
        theme={theme}
        onToggleTheme={handleToggleTheme}
        sessionExpiredNotice={sessionExpiredNotice}
      />
    );
  }

  const effectivePage =
    currentUser && (currentPage === 'login' || currentPage === 'register')
      ? 'home'
      : !currentUser && currentPage === 'dashboard'
      ? 'home'
      : currentPage;

  return (
    <div className={`${
      isInCall ? 'h-screen w-screen overflow-hidden bg-slate-950' : 'min-h-screen bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 transition-colors duration-200'
    } flex flex-col selection:bg-deepsea-100 selection:text-deepsea-900 font-sans`}>

      {/* Post-Login Black Intro Splash Overlay (< 4s reveal into target screen) */}
      {showPostLoginSplash && (
        <PostLoginSplash onComplete={handleSplashComplete} />
      )}

      {/* Global Navigation Header — hidden during video call and pre-interview verification */}
      {!hideChrome && (
        <Header
          currentPage={effectivePage}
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
            candidateName={roomData.userName || currentUser.name}
            onVerificationComplete={handleVerificationComplete}
            onCancel={handleVerificationCancel}
          />
        ) : isInCall && roomData && currentUser ? (
          /* CallScreen takes 100% of the viewport with its own compact internal call bar */
          <CallScreen
            roomData={roomData}
            initialStream={preVerifiedStream}
            candidateId={roomData.participantId || roomData.clientSessionId || roomData.userName || currentUser.name}
            onLeaveCall={handleLeaveCall}
          />
        ) : (
          <>
            {effectivePage === 'home' && (
              <HomePage
                onEnterRoom={handleEnterRoom}
                currentUser={currentUser}
                onRequireLogin={(intent) => handleRequireAuth('login', intent)}
                onRequireRegister={(intent) => handleRequireAuth('register', intent)}
                onSessionExpired={handleSessionExpired}
                sessionExpiredNotice={sessionExpiredNotice}
                onDismissSessionNotice={() => setSessionExpiredNotice(false)}
                roomNotice={roomNotice}
                onDismissRoomNotice={() => setRoomNotice(null)}
                historyRefreshKey={historyRefreshKey}
              />
            )}
            {effectivePage === 'dashboard' && currentUser && (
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
            {effectivePage === 'how-it-works' && (
              <HowItWorksPage onNavigate={handleNavigate} />
            )}
            {(effectivePage === 'about' || effectivePage === 'security') && (
              <AboutPage />
            )}
            {effectivePage === 'settings' && (
              <SettingsPage currentUser={currentUser} theme={theme} onToggleTheme={handleToggleTheme} />
            )}
          </>
        )}
      </main>

      {/* Footer — hidden during call and pre-interview verification */}
      {!hideChrome && <Footer currentUser={currentUser} onNavigate={handleNavigate} />}
    </div>
  );
}
