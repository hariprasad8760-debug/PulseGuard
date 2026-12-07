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
import { getCurrentUser, logoutUser, verifyAuthSession } from './services/api';
import { refreshSocketAuth } from './services/socket';

export default function App() {
  const [currentPage, setCurrentPage] = useState('home'); // 'home' | 'security' | 'how-it-works' | 'about' | 'settings' | 'login' | 'register'
  const [currentScreen, setCurrentScreen] = useState('page'); // 'page' | 'call'
  const [roomData, setRoomData] = useState(null); // { roomCode, userName, isHost }
  
  // Authenticated user state (null = Guest Participant mode)
  const [currentUser, setCurrentUser] = useState(() => getCurrentUser());
  const [sessionExpiredNotice, setSessionExpiredNotice] = useState(false);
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
    setRoomData(data);
    setCurrentScreen('call');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleLeaveCall = () => {
    setRoomData(null);
    setCurrentScreen('page');
    setCurrentPage('home');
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

      {/* Global Navigation Header — hidden during video call for true full-screen immersion */}
      {!isInCall && (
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
        {isInCall && roomData && currentUser ? (
          /* CallScreen takes 100% of the viewport with its own compact internal call bar */
          <CallScreen
            roomData={roomData}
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
              />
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

      {/* Footer — hidden during call */}
      {!isInCall && <Footer onNavigate={handleNavigate} />}
    </div>
  );
}
