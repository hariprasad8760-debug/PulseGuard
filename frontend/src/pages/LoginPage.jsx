import React, { useState, useEffect, useRef } from 'react';
import {
  Shield,
  Lock,
  Mail,
  User,
  ArrowRight,
  CheckCircle2,
  AlertCircle,
  Eye,
  EyeOff,
  KeyRound,
  UserPlus,
  Sun,
  Moon,
  Loader2,
  LockKeyhole
} from 'lucide-react';
import BrandLogo from '../components/BrandLogo';
import {
  loginUser,
  registerUser,
  requestPasswordResetOtp,
  verifyPasswordResetOtp,
  resetPasswordWithToken,
  saveAuthSession
} from '../services/api';
import { refreshSocketAuth } from '../services/socket';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export default function LoginPage({
  onLoginSuccess,
  initialMode = 'signin',
  onBackToHome,
  theme = 'light',
  onToggleTheme,
  onGuestAccess,
  sessionExpiredNotice = false
}) {
  const [mode, setMode] = useState(initialMode === 'signup' ? 'signup' : 'signin'); // 'signin' | 'signup'

  useEffect(() => {
    setMode(initialMode === 'signup' ? 'signup' : 'signin');
    setErrorMessage('');
    setSuccessMessage('');
  }, [initialMode]);

  // Sign In Form State
  const [signInEmail, setSignInEmail] = useState('');
  const [signInPassword, setSignInPassword] = useState('');
  const [rememberMe, setRememberMe] = useState(true);
  const [showSignInPassword, setShowSignInPassword] = useState(false);

  // Sign Up Form State
  const [signUpName, setSignUpName] = useState('');
  const [signUpEmail, setSignUpEmail] = useState('');
  const [signUpPassword, setSignUpPassword] = useState('');
  const [signUpConfirmPassword, setSignUpConfirmPassword] = useState('');
  const [showSignUpPassword, setShowSignUpPassword] = useState(false);
  const [showSignUpConfirmPassword, setShowSignUpConfirmPassword] = useState(false);
  const [agreeTerms, setAgreeTerms] = useState(true);

  // Feedback State
  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [successMessage, setSuccessMessage] = useState('');

  // Forgot password modal state
  const [forgotPasswordOpen, setForgotPasswordOpen] = useState(false);
  const [resetEmail, setResetEmail] = useState('');
  // step: 'email' | 'otp' | 'newpass'
  const [resetStep, setResetStep] = useState('email');
  const [otpValue, setOtpValue] = useState('');
  const [resetToken, setResetToken] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmNewPassword, setShowConfirmNewPassword] = useState(false);
  const [isResetting, setIsResetting] = useState(false);
  const [resetModalError, setResetModalError] = useState('');
  const [resetModalSuccess, setResetModalSuccess] = useState('');
  // 5-minute countdown (300 seconds)
  const [otpTimer, setOtpTimer] = useState(0);
  const timerRef = useRef(null);
  const redirectTimeoutRef = useRef(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
      if (redirectTimeoutRef.current) clearTimeout(redirectTimeoutRef.current);
    };
  }, []);

  useEffect(() => {
    if (!forgotPasswordOpen) return undefined;
    const handleEsc = (e) => {
      if (e.key === 'Escape') {
        setForgotPasswordOpen(false);
        setResetStep('email');
        setResetEmail('');
        setOtpValue('');
        setResetToken('');
        setNewPassword('');
        setConfirmNewPassword('');
        setResetModalError('');
        setResetModalSuccess('');
        if (timerRef.current) clearInterval(timerRef.current);
      }
    };
    window.addEventListener('keydown', handleEsc);
    return () => window.removeEventListener('keydown', handleEsc);
  }, [forgotPasswordOpen]);

  // Password strength calculation
  const calculatePasswordStrength = (pass) => {
    if (!pass) return { score: 0, label: 'None', color: 'bg-slate-200 dark:bg-slate-700' };
    let score = 0;
    if (pass.length >= 8) score += 1;
    if (/[A-Z]/.test(pass)) score += 1;
    if (/[0-9]/.test(pass)) score += 1;
    if (/[^A-Za-z0-9]/.test(pass)) score += 1;

    if (score <= 1) return { score: 1, label: 'Weak', color: 'bg-rose-500' };
    if (score === 2) return { score: 2, label: 'Fair', color: 'bg-amber-500' };
    if (score === 3) return { score: 3, label: 'Good', color: 'bg-sky-500' };
    return { score: 4, label: 'Strong', color: 'bg-emerald-500' };
  };

  const passwordStrength = calculatePasswordStrength(signUpPassword);

  // Sign In handler
  const handleSignIn = async (e) => {
    e.preventDefault();
    setErrorMessage('');
    setSuccessMessage('');

    const email = signInEmail.trim();
    if (!email || !EMAIL_REGEX.test(email)) {
      setErrorMessage('Please enter a valid email address.');
      return;
    }
    if (!signInPassword) {
      setErrorMessage('Please enter your password.');
      return;
    }

    setIsLoading(true);
    let redirecting = false;

    try {
      const result = await loginUser({ email, password: signInPassword, rememberMe });
      const data = result?.data;
      if (!result?.ok || !data?.token || !data?.user?.name) {
        setErrorMessage(result?.error || 'Invalid email or password. Please verify your credentials.');
        return;
      }

      const userData = {
        id: data.user.id || null,
        name: data.user.name,
        email: data.user.email,
        role: data.user.role || 'Participant',
        accountStatus: data.user.account_status || 'active',
        createdAt: data.user.created_at || null,
        token: data.token,
        expiresAt: data.expires_at || null,
        rememberMe
      };

      saveAuthSession({ token: userData.token, user: userData, expiresAt: userData.expiresAt, rememberMe });
      refreshSocketAuth();

      setSuccessMessage(`Sign in verified. Welcome back, ${userData.name}!`);
      redirecting = true;

      if (redirectTimeoutRef.current) clearTimeout(redirectTimeoutRef.current);
      redirectTimeoutRef.current = setTimeout(() => {
        if (onLoginSuccess) {
          onLoginSuccess(userData);
        }
      }, 250);
    } catch {
      setErrorMessage('Unable to reach authentication server. Please verify the backend service is running.');
    } finally {
      if (!redirecting) {
        setIsLoading(false);
      }
    }
  };

  // Sign Up handler
  const handleSignUp = async (e) => {
    e.preventDefault();
    setErrorMessage('');
    setSuccessMessage('');

    const name = signUpName.trim();
    const email = signUpEmail.trim();

    if (name.length < 2) {
      setErrorMessage('Full name must be at least 2 characters long.');
      return;
    }
    if (!email || !EMAIL_REGEX.test(email)) {
      setErrorMessage('Please enter a valid email address.');
      return;
    }
    if (signUpPassword.length < 8) {
      setErrorMessage('Password must be at least 8 characters long.');
      return;
    }
    if (signUpPassword !== signUpConfirmPassword) {
      setErrorMessage('Passwords do not match. Please verify your password confirmation.');
      return;
    }
    if (!agreeTerms) {
      setErrorMessage('Please accept the Terms of Service to create an account.');
      return;
    }

    setIsLoading(true);
    let redirecting = false;

    try {
      const result = await registerUser({
        name,
        email,
        password: signUpPassword,
        role: 'Participant',
        rememberMe: true
      });
      const data = result?.data;
      if (!result?.ok || !data?.token || !data?.user?.name) {
        setErrorMessage(result?.error || 'Unable to register account. Please verify your details.');
        return;
      }

      const userData = {
        id: data.user.id || null,
        name: data.user.name,
        email: data.user.email,
        role: data.user.role || 'Participant',
        accountStatus: data.user.account_status || 'active',
        createdAt: data.user.created_at || null,
        token: data.token,
        expiresAt: data.expires_at || null,
        rememberMe: true
      };

      saveAuthSession({ token: userData.token, user: userData, expiresAt: userData.expiresAt, rememberMe: true });
      refreshSocketAuth();

      setSuccessMessage(`Account created successfully! Welcome, ${userData.name}.`);
      redirecting = true;

      if (redirectTimeoutRef.current) clearTimeout(redirectTimeoutRef.current);
      redirectTimeoutRef.current = setTimeout(() => {
        if (onLoginSuccess) {
          onLoginSuccess(userData);
        }
      }, 250);
    } catch {
      setErrorMessage('Unable to reach registration server. Please verify the backend service is running.');
    } finally {
      if (!redirecting) {
        setIsLoading(false);
      }
    }
  };

  // ── Helper: start 5-min countdown ────────────────────────────────────
  const startOtpTimer = () => {
    setOtpTimer(300);
    if (timerRef.current) clearInterval(timerRef.current);
    timerRef.current = setInterval(() => {
      setOtpTimer((prev) => {
        if (prev <= 1) {
          clearInterval(timerRef.current);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
  };

  const formatTimer = (secs) => {
    const m = Math.floor(secs / 60).toString().padStart(2, '0');
    const s = (secs % 60).toString().padStart(2, '0');
    return `${m}:${s}`;
  };

  const closeResetModal = () => {
    setForgotPasswordOpen(false);
    setResetStep('email');
    setResetEmail('');
    setOtpValue('');
    setResetToken('');
    setNewPassword('');
    setConfirmNewPassword('');
    setShowNewPassword(false);
    setShowConfirmNewPassword(false);
    setResetModalError('');
    setResetModalSuccess('');
    if (timerRef.current) clearInterval(timerRef.current);
  };

  // Step 1: Send (or resend) OTP to email
  const dispatchResetOtp = async (targetEmail, isResend = false) => {
    const email = (targetEmail || '').trim();
    if (!email || !EMAIL_REGEX.test(email)) {
      setResetModalError('Please enter a valid email address.');
      return;
    }
    setIsResetting(true);
    setResetModalError('');
    setResetModalSuccess('');
    try {
      const result = await requestPasswordResetOtp({ email });
      const data = result?.data;
      if (result?.ok && data?.status === 'success' && data?.sent !== false) {
        setResetStep('otp');
        setOtpValue('');
        setResetModalSuccess(
          isResend
            ? `A new 4-digit OTP has been sent to ${email}. Valid for 5 minutes.`
            : data?.message || `A 4-digit OTP has been sent to ${email}. Valid for 5 minutes.`
        );
        startOtpTimer();
      } else {
        setResetModalError(
          data?.message || result?.error || 'Failed to send OTP. Please try again.'
        );
      }
    } catch {
      setResetModalError('Unable to reach the server. Please check your connection.');
    } finally {
      setIsResetting(false);
    }
  };

  const handleSendOtp = async (e) => {
    e.preventDefault();
    await dispatchResetOtp(resetEmail, false);
  };

  // Step 2: Verify OTP
  const handleVerifyOtp = async (e) => {
    e.preventDefault();
    if (otpValue.length !== 4 || !/^\d{4}$/.test(otpValue)) {
      setResetModalError('Please enter the 4-digit OTP sent to your email.');
      return;
    }
    if (otpTimer === 0) {
      setResetModalError('OTP has expired. Please request a new one.');
      return;
    }
    setIsResetting(true);
    setResetModalError('');
    try {
      const result = await verifyPasswordResetOtp({ email: resetEmail.trim(), otp: otpValue });
      const data = result?.data;
      if (result?.ok && data?.status === 'success') {
        setResetToken(data.reset_token || '');
        setResetStep('newpass');
        setResetModalSuccess('OTP verified! Please set your new password.');
        if (timerRef.current) clearInterval(timerRef.current);
      } else {
        setResetModalError(result?.error || 'Invalid OTP. Please try again.');
      }
    } catch {
      setResetModalError('Unable to reach the server. Please check your connection.');
    } finally {
      setIsResetting(false);
    }
  };

  // Step 3: Set new password
  const handleApplyNewPassword = async (e) => {
    e.preventDefault();
    if (newPassword.length < 8) {
      setResetModalError('New password must be at least 8 characters long.');
      return;
    }
    if (newPassword !== confirmNewPassword) {
      setResetModalError('Passwords do not match.');
      return;
    }
    setIsResetting(true);
    setResetModalError('');
    try {
      const result = await resetPasswordWithToken({ token: resetToken, newPassword });
      const data = result?.data;
      if (result?.ok && data?.status === 'success') {
        const updatedEmail = resetEmail.trim();
        closeResetModal();
        if (updatedEmail) setSignInEmail(updatedEmail);
        setSignInPassword('');
        setMode('signin');
        setSuccessMessage('Password reset successfully! You can now sign in with your new password.');
      } else {
        setResetModalError(result?.error || 'Failed to reset password. Please try again.');
      }
    } catch {
      setResetModalError('Unable to reach the server. Please check your connection.');
    } finally {
      setIsResetting(false);
    }
  };

  return (
    <div className="min-h-screen w-full bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex flex-col justify-between transition-colors duration-200 font-sans selection:bg-deepsea-100 selection:text-deepsea-900">
      
      {/* Top Header Bar */}
      <header className="w-full max-w-7xl mx-auto px-6 sm:px-8 lg:px-12 py-5 flex items-center justify-between">
        <button
          type="button"
          onClick={() => (onBackToHome || onGuestAccess) && (onBackToHome ? onBackToHome() : onGuestAccess())}
          className="flex items-center cursor-pointer focus:outline-none"
          aria-label="Back to PulseGuard Home"
        >
          <BrandLogo size="lg" />
        </button>

        {/* Theme Toggle Button */}
        {onToggleTheme && (
          <button
            onClick={onToggleTheme}
            className="p-2.5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer shadow-xs"
            title={theme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
            aria-label="Toggle Theme"
          >
            {theme === 'dark' ? <Sun className="w-5 h-5 text-amber-400" /> : <Moon className="w-5 h-5 text-slate-600" />}
          </button>
        )}
      </header>

      {/* Main Two-Column Container */}
      <main className="flex-1 max-w-7xl mx-auto w-full px-6 sm:px-8 lg:px-12 py-8 sm:py-16 flex items-center">
        <div className="w-full grid grid-cols-1 lg:grid-cols-12 gap-12 lg:gap-20 items-center">
          
          {/* ─── LEFT SIDE ─── */}
          <div className="lg:col-span-6 flex flex-col justify-center space-y-6">

            {/* Glowing logo — above the Welcome heading */}
            <style>{`
              @keyframes glow-breathe {
                0%   { box-shadow: 0 0 8px 2px rgba(56,189,248,0.25), 0 0 24px 6px rgba(56,189,248,0.10); }
                50%  { box-shadow: 0 0 32px 12px rgba(56,189,248,0.65), 0 0 64px 20px rgba(14,116,144,0.40); }
                100% { box-shadow: 0 0 8px 2px rgba(56,189,248,0.25), 0 0 24px 6px rgba(56,189,248,0.10); }
              }
              .logo-glow {
                animation: glow-breathe 2s ease-in-out infinite;
              }
            `}</style>
            <div className="relative self-center">
              <span className="absolute -inset-3 rounded-3xl bg-sky-400/20 blur-2xl animate-pulse" style={{ animationDuration: '2s' }} />
              <div className="logo-glow relative w-28 h-28 rounded-3xl bg-deepsea-900 dark:bg-deepsea-800 flex items-center justify-center border-2 border-sky-500/60">
                <Shield style={{ width: '3.75rem', height: '3.75rem' }} className="text-sky-400" />
              </div>
            </div>

            <h1 className="text-4xl sm:text-5xl lg:text-6xl font-extrabold text-deepsea-900 dark:text-white tracking-tight leading-[1.15]">
              Welcome to{' '}
              <span className="text-transparent bg-clip-text bg-gradient-to-r from-deepsea-700 via-sky-500 to-sky-400">
                PulseGuard AI
              </span>
            </h1>

            <h2 className="text-2xl sm:text-3xl font-bold text-slate-800 dark:text-slate-200 tracking-tight">
              DeepFake and Liveness{' '}
              <span className="text-transparent bg-clip-text bg-gradient-to-r from-deepsea-700 via-sky-500 to-sky-400">
                Detection
              </span>
            </h2>

            <p className="text-base sm:text-lg text-slate-600 dark:text-slate-300 leading-relaxed max-w-xl">
              Connect in real time while PulseGuard AI prepares to verify liveness, detect manipulation, and protect video communication.
            </p>

            {/* Guest Access / Return to Public Landing Link */}
            {(onBackToHome || onGuestAccess) && (
              <div className="pt-2">
                <button
                  type="button"
                  onClick={() => (onBackToHome ? onBackToHome() : onGuestAccess())}
                  className="inline-flex items-center space-x-2 text-xs sm:text-sm font-semibold text-deepsea-800 dark:text-sky-400 hover:underline cursor-pointer"
                >
                  <span>Continue browsing as Guest Participant</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </div>
            )}
          </div>

          {/* ─── RIGHT SIDE: Clean Sign In / Sign Up Form Card ─── */}
          <div className="lg:col-span-6 flex justify-center">
            <div className="w-full max-w-lg bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-card p-8 sm:p-10 transition-colors">
              
              {/* Tab Switcher: Sign In vs Sign Up */}
              <div className="grid grid-cols-2 p-1.5 rounded-2xl bg-slate-100 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 mb-7">
                <button
                  type="button"
                  onClick={() => { setMode('signin'); setErrorMessage(''); setSuccessMessage(''); }}
                  className={`flex items-center justify-center space-x-2 py-3 rounded-xl text-sm font-bold transition-all cursor-pointer ${
                    mode === 'signin'
                      ? 'bg-deepsea-900 text-white shadow-md dark:bg-deepsea-800'
                      : 'text-slate-600 dark:text-slate-400 hover:text-deepsea-900 dark:hover:text-white'
                  }`}
                >
                  <KeyRound className="w-4 h-4 text-sky-400" />
                  <span>Sign In</span>
                </button>
                <button
                  type="button"
                  onClick={() => { setMode('signup'); setErrorMessage(''); setSuccessMessage(''); }}
                  className={`flex items-center justify-center space-x-2 py-3 rounded-xl text-sm font-bold transition-all cursor-pointer ${
                    mode === 'signup'
                      ? 'bg-deepsea-900 text-white shadow-md dark:bg-deepsea-800'
                      : 'text-slate-600 dark:text-slate-400 hover:text-deepsea-900 dark:hover:text-white'
                  }`}
                >
                  <UserPlus className="w-4 h-4 text-sky-400" />
                  <span>Sign Up</span>
                </button>
              </div>

              {/* Alert Feedback Messages */}
              {sessionExpiredNotice && !errorMessage && !successMessage && (
                <div className="mb-5 p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-900 text-amber-800 dark:text-amber-300 text-xs sm:text-sm flex items-start space-x-2.5 animate-fadeIn">
                  <AlertCircle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                  <span className="font-medium leading-relaxed">Your previous session has expired. Please sign in again to continue.</span>
                </div>
              )}

              {errorMessage && (
                <div className="mb-5 p-3.5 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-900 text-rose-800 dark:text-rose-300 text-xs sm:text-sm flex items-start space-x-2.5 animate-fadeIn">
                  <AlertCircle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                  <span className="font-medium leading-relaxed">{errorMessage}</span>
                </div>
              )}

              {successMessage && (
                <div className="mb-5 p-3.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-900 text-emerald-800 dark:text-emerald-300 text-xs sm:text-sm flex items-start space-x-2.5 animate-fadeIn">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                  <span className="font-medium leading-relaxed">{successMessage}</span>
                </div>
              )}

              {/* ─── TAB 1: SIGN IN FORM ─── */}
              {mode === 'signin' && (
                <form onSubmit={handleSignIn} className="space-y-4 sm:space-y-5">
                  {/* Email */}
                  <div>
                    <label className="block text-xs sm:text-sm font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                      Email Address
                    </label>
                    <div className="relative">
                      <div className="absolute inset-y-0 left-0 pl-4 flex items-center pointer-events-none text-slate-400">
                        <Mail className="w-4 h-4 sm:w-5 sm:h-5" />
                      </div>
                      <input
                        type="email"
                        value={signInEmail}
                        onChange={(e) => setSignInEmail(e.target.value)}
                        placeholder="name@organization.com"
                        autoComplete="email"
                        required
                        className="w-full pl-11 pr-4 py-3 rounded-2xl border border-slate-300 dark:border-slate-700 dark:bg-slate-800 focus:outline-none focus:ring-2 focus:ring-deepsea-800/20 focus:border-deepsea-800 dark:focus:border-sky-400 text-sm sm:text-base text-slate-900 dark:text-white placeholder:text-slate-400 transition-all font-medium"
                      />
                    </div>
                  </div>

                  {/* Password */}
                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <label className="block text-xs sm:text-sm font-semibold text-slate-700 dark:text-slate-300">
                        Password
                      </label>
                      <button
                        type="button"
                        onClick={() => {
                          setResetStep('email');
                          setResetModalError('');
                          setResetModalSuccess('');
                          setOtpValue('');
                          setResetToken('');
                          setNewPassword('');
                          setConfirmNewPassword('');
                          setResetEmail(signInEmail.trim());
                          setForgotPasswordOpen(true);
                        }}
                        className="text-xs sm:text-sm font-semibold text-deepsea-700 dark:text-sky-400 hover:underline cursor-pointer"
                      >
                        Forgot password?
                      </button>
                    </div>
                    <div className="relative">
                      <div className="absolute inset-y-0 left-0 pl-4 flex items-center pointer-events-none text-slate-400">
                        <Lock className="w-4 h-4 sm:w-5 sm:h-5" />
                      </div>
                      <input
                        type={showSignInPassword ? 'text' : 'password'}
                        value={signInPassword}
                        onChange={(e) => setSignInPassword(e.target.value)}
                        placeholder="••••••••"
                        autoComplete="current-password"
                        required
                        className="w-full pl-11 pr-11 py-3 rounded-2xl border border-slate-300 dark:border-slate-700 dark:bg-slate-800 focus:outline-none focus:ring-2 focus:ring-deepsea-800/20 focus:border-deepsea-800 dark:focus:border-sky-400 text-sm sm:text-base text-slate-900 dark:text-white placeholder:text-slate-400 transition-all font-medium"
                      />
                      <button
                        type="button"
                        onClick={() => setShowSignInPassword(!showSignInPassword)}
                        className="absolute inset-y-0 right-0 pr-4 flex items-center text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
                        title={showSignInPassword ? 'Hide password' : 'Show password'}
                      >
                        {showSignInPassword ? <EyeOff className="w-4 h-4 sm:w-5 sm:h-5" /> : <Eye className="w-4 h-4 sm:w-5 sm:h-5" />}
                      </button>
                    </div>
                  </div>

                  {/* Remember Me */}
                  <div className="flex items-center justify-between pt-1">
                    <label className="flex items-center space-x-2.5 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={rememberMe}
                        onChange={(e) => setRememberMe(e.target.checked)}
                        className="w-4 h-4 rounded border-slate-300 dark:border-slate-700 text-deepsea-800 focus:ring-deepsea-800 dark:bg-slate-800"
                      />
                      <span className="text-xs sm:text-sm text-slate-600 dark:text-slate-400 font-medium">
                        Remember this device for 30 days
                      </span>
                    </label>
                  </div>

                  {/* Sign In Submit Button */}
                  <button
                    type="submit"
                    disabled={isLoading}
                    className="w-full py-3.5 px-5 rounded-2xl bg-deepsea-800 hover:bg-deepsea-900 dark:bg-sky-600 dark:hover:bg-sky-500 text-white font-bold text-sm sm:text-base shadow-md hover:shadow-lg transition-all flex items-center justify-center space-x-2 cursor-pointer disabled:opacity-70 disabled:cursor-not-allowed mt-2 active:scale-[0.99]"
                  >
                    {isLoading ? (
                      <>
                        <Loader2 className="w-5 h-5 animate-spin" />
                        <span>Verifying Credentials...</span>
                      </>
                    ) : (
                      <>
                        <span>Sign In</span>
                        <ArrowRight className="w-5 h-5" />
                      </>
                    )}
                  </button>
                </form>
              )}

              {/* ─── TAB 2: SIGN UP FORM ─── */}
              {mode === 'signup' && (
                <form onSubmit={handleSignUp} className="space-y-4">
                  {/* Full Name */}
                  <div>
                    <label className="block text-xs sm:text-sm font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                      Full Name
                    </label>
                    <div className="relative">
                      <div className="absolute inset-y-0 left-0 pl-4 flex items-center pointer-events-none text-slate-400">
                        <User className="w-4 h-4 sm:w-5 sm:h-5" />
                      </div>
                      <input
                        type="text"
                        value={signUpName}
                        onChange={(e) => setSignUpName(e.target.value)}
                        placeholder="e.g. Jane Doe"
                        autoComplete="name"
                        required
                        className="w-full pl-11 pr-4 py-3 rounded-2xl border border-slate-300 dark:border-slate-700 dark:bg-slate-800 focus:outline-none focus:ring-2 focus:ring-deepsea-800/20 focus:border-deepsea-800 dark:focus:border-sky-400 text-sm sm:text-base text-slate-900 dark:text-white placeholder:text-slate-400 transition-all font-medium"
                      />
                    </div>
                  </div>

                  {/* Email */}
                  <div>
                    <label className="block text-xs sm:text-sm font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                      Email Address
                    </label>
                    <div className="relative">
                      <div className="absolute inset-y-0 left-0 pl-4 flex items-center pointer-events-none text-slate-400">
                        <Mail className="w-4 h-4 sm:w-5 sm:h-5" />
                      </div>
                      <input
                        type="email"
                        value={signUpEmail}
                        onChange={(e) => setSignUpEmail(e.target.value)}
                        placeholder="name@organization.com"
                        autoComplete="email"
                        required
                        className="w-full pl-11 pr-4 py-3 rounded-2xl border border-slate-300 dark:border-slate-700 dark:bg-slate-800 focus:outline-none focus:ring-2 focus:ring-deepsea-800/20 focus:border-deepsea-800 dark:focus:border-sky-400 text-sm sm:text-base text-slate-900 dark:text-white placeholder:text-slate-400 transition-all font-medium"
                      />
                    </div>
                  </div>

                  {/* Password with Strength Meter */}
                  <div>
                    <label className="block text-xs sm:text-sm font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                      Password (min. 8 characters)
                    </label>
                    <div className="relative">
                      <div className="absolute inset-y-0 left-0 pl-4 flex items-center pointer-events-none text-slate-400">
                        <Lock className="w-4 h-4 sm:w-5 sm:h-5" />
                      </div>
                      <input
                        type={showSignUpPassword ? 'text' : 'password'}
                        value={signUpPassword}
                        onChange={(e) => setSignUpPassword(e.target.value)}
                        placeholder="Create a strong password"
                        autoComplete="new-password"
                        required
                        className="w-full pl-11 pr-11 py-3 rounded-2xl border border-slate-300 dark:border-slate-700 dark:bg-slate-800 focus:outline-none focus:ring-2 focus:ring-deepsea-800/20 focus:border-deepsea-800 dark:focus:border-sky-400 text-sm sm:text-base text-slate-900 dark:text-white placeholder:text-slate-400 transition-all font-medium"
                      />
                      <button
                        type="button"
                        onClick={() => setShowSignUpPassword(!showSignUpPassword)}
                        className="absolute inset-y-0 right-0 pr-4 flex items-center text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
                      >
                        {showSignUpPassword ? <EyeOff className="w-4 h-4 sm:w-5 sm:h-5" /> : <Eye className="w-4 h-4 sm:w-5 sm:h-5" />}
                      </button>
                    </div>

                    {signUpPassword && (
                      <div className="mt-2 flex items-center space-x-2">
                        <div className="flex-1 grid grid-cols-4 gap-1.5 h-1.5">
                          <div className={`rounded-full ${passwordStrength.score >= 1 ? passwordStrength.color : 'bg-slate-200 dark:bg-slate-700'}`} />
                          <div className={`rounded-full ${passwordStrength.score >= 2 ? passwordStrength.color : 'bg-slate-200 dark:bg-slate-700'}`} />
                          <div className={`rounded-full ${passwordStrength.score >= 3 ? passwordStrength.color : 'bg-slate-200 dark:bg-slate-700'}`} />
                          <div className={`rounded-full ${passwordStrength.score >= 4 ? passwordStrength.color : 'bg-slate-200 dark:bg-slate-700'}`} />
                        </div>
                        <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400">
                          {passwordStrength.label}
                        </span>
                      </div>
                    )}
                  </div>

                  {/* Confirm Password */}
                  <div>
                    <label className="block text-xs sm:text-sm font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                      Confirm Password
                    </label>
                    <div className="relative">
                      <div className="absolute inset-y-0 left-0 pl-4 flex items-center pointer-events-none text-slate-400">
                        <Lock className="w-4 h-4 sm:w-5 sm:h-5" />
                      </div>
                      <input
                        type={showSignUpConfirmPassword ? 'text' : 'password'}
                        value={signUpConfirmPassword}
                        onChange={(e) => setSignUpConfirmPassword(e.target.value)}
                        placeholder="Re-enter password"
                        autoComplete="new-password"
                        required
                        className="w-full pl-11 pr-11 py-3 rounded-2xl border border-slate-300 dark:border-slate-700 dark:bg-slate-800 focus:outline-none focus:ring-2 focus:ring-deepsea-800/20 focus:border-deepsea-800 dark:focus:border-sky-400 text-sm sm:text-base text-slate-900 dark:text-white placeholder:text-slate-400 transition-all font-medium"
                      />
                      <button
                        type="button"
                        onClick={() => setShowSignUpConfirmPassword(!showSignUpConfirmPassword)}
                        className="absolute inset-y-0 right-0 pr-4 flex items-center text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
                        title={showSignUpConfirmPassword ? 'Hide password' : 'Show password'}
                      >
                        {showSignUpConfirmPassword ? <EyeOff className="w-4 h-4 sm:w-5 sm:h-5" /> : <Eye className="w-4 h-4 sm:w-5 sm:h-5" />}
                      </button>
                    </div>
                  </div>

                  {/* Clean Terms Checkbox */}
                  <div className="pt-1.5">
                    <label className="flex items-center space-x-2.5 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={agreeTerms}
                        onChange={(e) => setAgreeTerms(e.target.checked)}
                        className="w-4 h-4 rounded border-slate-300 dark:border-slate-700 text-deepsea-800 focus:ring-deepsea-800 dark:bg-slate-800"
                      />
                      <span className="text-xs sm:text-sm text-slate-600 dark:text-slate-400">
                        I agree to the <span className="text-deepsea-700 dark:text-sky-400 font-semibold hover:underline">Terms of Service</span> and <span className="text-deepsea-700 dark:text-sky-400 font-semibold hover:underline">Privacy Policy</span>.
                      </span>
                    </label>
                  </div>

                  {/* Submit Button */}
                  <button
                    type="submit"
                    disabled={isLoading}
                    className="w-full py-3.5 px-5 rounded-2xl bg-deepsea-800 hover:bg-deepsea-900 dark:bg-sky-600 dark:hover:bg-sky-500 text-white font-bold text-sm sm:text-base shadow-md hover:shadow-lg transition-all flex items-center justify-center space-x-2 cursor-pointer disabled:opacity-70 disabled:cursor-not-allowed mt-2 active:scale-[0.99]"
                  >
                    {isLoading ? (
                      <>
                        <Loader2 className="w-5 h-5 animate-spin" />
                        <span>Creating Account...</span>
                      </>
                    ) : (
                      <>
                        <span>Create Account</span>
                        <ArrowRight className="w-4 h-4" />
                      </>
                    )}
                  </button>
                </form>
              )}

              {/* Bottom Switch Link */}
              <div className="mt-6 text-center text-xs sm:text-sm text-slate-500 dark:text-slate-400">
                {mode === 'signin' ? (
                  <span>
                    Don't have an account?{' '}
                    <button
                      type="button"
                      onClick={() => { setMode('signup'); setErrorMessage(''); setSuccessMessage(''); }}
                      className="font-bold text-deepsea-800 dark:text-sky-400 hover:underline cursor-pointer"
                    >
                      Sign Up
                    </button>
                  </span>
                ) : (
                  <span>
                    Already have an account?{' '}
                    <button
                      type="button"
                      onClick={() => { setMode('signin'); setErrorMessage(''); setSuccessMessage(''); }}
                      className="font-bold text-deepsea-800 dark:text-sky-400 hover:underline cursor-pointer"
                    >
                      Sign In
                    </button>
                  </span>
                )}
              </div>

            </div>
          </div>

        </div>
      </main>

      {/* Footer Notice */}
      <footer className="w-full max-w-7xl mx-auto px-6 sm:px-8 lg:px-12 py-6 border-t border-slate-100 dark:border-slate-800/80 flex flex-col sm:flex-row items-center justify-between text-xs sm:text-sm text-slate-500 dark:text-slate-400 space-y-2 sm:space-y-0">
        <div className="flex items-center space-x-2">
          <LockKeyhole className="w-4 h-4 text-sky-500" />
          <span>PulseGuard AI — Real-Time Deepfake and Liveness Detection</span>
        </div>
        <p>© {new Date().getFullYear()} PulseGuard AI. All rights reserved.</p>
      </footer>

      {/* ─── MODAL: FORGOT PASSWORD — 4-digit OTP flow ─── */}
      {forgotPasswordOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4 animate-fadeIn"
          onClick={closeResetModal}
          role="dialog"
          aria-modal="true"
          aria-label="Reset Account Password"
        >
          <div
            className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-8 sm:p-10 max-w-md w-full shadow-2xl space-y-5"
            onClick={(e) => e.stopPropagation()}
          >

            {/* Header */}
            <div className="flex items-center space-x-3">
              <div className="w-12 h-12 rounded-2xl bg-deepsea-100 dark:bg-slate-800 flex items-center justify-center text-deepsea-800 dark:text-sky-400">
                <KeyRound className="w-6 h-6" />
              </div>
              <div>
                <h3 className="text-lg font-bold text-deepsea-900 dark:text-white">Reset Account Password</h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {resetStep === 'email' && 'Enter your email to receive a 4-digit OTP'}
                  {resetStep === 'otp' && 'Enter the 4-digit OTP sent to your email'}
                  {resetStep === 'newpass' && 'Set your new password'}
                </p>
              </div>
            </div>

            {/* Error */}
            {resetModalError && (
              <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-900 text-rose-800 dark:text-rose-300 text-xs flex items-start space-x-2">
                <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                <span>{resetModalError}</span>
              </div>
            )}

            {/* Success info */}
            {resetModalSuccess && !resetModalError && (
              <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 text-emerald-800 dark:text-emerald-300 text-xs flex items-start space-x-2">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                <span>{resetModalSuccess}</span>
              </div>
            )}

            {/* ── STEP 1: Enter email ── */}
            {resetStep === 'email' && (
              <form onSubmit={handleSendOtp} className="space-y-4">
                <div>
                  <label className="block text-xs sm:text-sm font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                    Email Address
                  </label>
                  <input
                    type="email"
                    value={resetEmail}
                    onChange={(e) => setResetEmail(e.target.value)}
                    placeholder="name@gmail.com"
                    required
                    className="w-full px-4 py-3 rounded-2xl border border-slate-300 dark:border-slate-700 dark:bg-slate-800 text-sm sm:text-base focus:outline-none focus:ring-2 focus:ring-deepsea-800/20 focus:border-deepsea-800 dark:focus:border-sky-400 text-slate-900 dark:text-white font-medium"
                  />
                  <p className="mt-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                    A 4-digit OTP valid for 5 minutes will be sent to this address.
                  </p>
                </div>
                <div className="flex items-center justify-end space-x-3 pt-2">
                  <button type="button" onClick={closeResetModal}
                    className="px-5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs sm:text-sm font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer">
                    Cancel
                  </button>
                  <button type="submit" disabled={isResetting}
                    className="px-5 py-2.5 rounded-xl bg-deepsea-800 hover:bg-deepsea-900 text-white text-xs sm:text-sm font-bold transition-all shadow-md cursor-pointer disabled:opacity-50 flex items-center space-x-2">
                    {isResetting ? <><Loader2 className="w-4 h-4 animate-spin" /><span>Sending OTP...</span></> : <span>Send OTP</span>}
                  </button>
                </div>
              </form>
            )}

            {/* ── STEP 2: Enter OTP ── */}
            {resetStep === 'otp' && (
              <form onSubmit={handleVerifyOtp} className="space-y-4">
                <div>
                  <label className="block text-xs sm:text-sm font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                    4-Digit OTP
                  </label>
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={4}
                    value={otpValue}
                    onChange={(e) => setOtpValue(e.target.value.replace(/\D/g, '').slice(0, 4))}
                    placeholder="0000"
                    required
                    className="w-full px-4 py-3 rounded-2xl border border-slate-300 dark:border-slate-700 dark:bg-slate-800 text-2xl text-center tracking-[0.6em] font-mono focus:outline-none focus:ring-2 focus:ring-deepsea-800/20 focus:border-deepsea-800 dark:focus:border-sky-400 text-slate-900 dark:text-white font-bold"
                  />
                  {/* Countdown timer */}
                  <p className={`mt-2 text-xs font-semibold text-center ${otpTimer <= 60 ? 'text-rose-500' : 'text-slate-500 dark:text-slate-400'}`}>
                    {otpTimer > 0 ? `OTP expires in ${formatTimer(otpTimer)}` : 'OTP has expired — please request a new one.'}
                  </p>
                </div>
                <div className="flex items-center justify-between pt-2 gap-2 flex-wrap">
                  <div className="flex items-center space-x-3">
                    <button
                      type="button"
                      disabled={isResetting}
                      onClick={() => dispatchResetOtp(resetEmail, true)}
                      className="text-xs text-deepsea-700 dark:text-sky-400 hover:underline cursor-pointer font-semibold disabled:opacity-50"
                    >
                      Resend OTP
                    </button>
                    <button
                      type="button"
                      disabled={isResetting}
                      onClick={() => { setResetStep('email'); setOtpValue(''); setResetModalError(''); setResetModalSuccess(''); if (timerRef.current) clearInterval(timerRef.current); }}
                      className="text-xs text-slate-500 dark:text-slate-400 hover:underline cursor-pointer font-semibold disabled:opacity-50"
                    >
                      Change Email
                    </button>
                  </div>
                  <div className="flex items-center space-x-3">
                    <button type="button" onClick={closeResetModal}
                      className="px-5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs sm:text-sm font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer">
                      Cancel
                    </button>
                    <button type="submit" disabled={isResetting || otpTimer === 0}
                      className="px-5 py-2.5 rounded-xl bg-deepsea-800 hover:bg-deepsea-900 text-white text-xs sm:text-sm font-bold transition-all shadow-md cursor-pointer disabled:opacity-50 flex items-center space-x-2">
                      {isResetting ? <><Loader2 className="w-4 h-4 animate-spin" /><span>Verifying...</span></> : <span>Verify OTP</span>}
                    </button>
                  </div>
                </div>
              </form>
            )}

            {/* ── STEP 3: New password ── */}
            {resetStep === 'newpass' && (
              <form onSubmit={handleApplyNewPassword} className="space-y-4">
                <div>
                  <label className="block text-xs sm:text-sm font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                    New Password (min. 8 characters)
                  </label>
                  <div className="relative">
                    <input
                      type={showNewPassword ? 'text' : 'password'}
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      placeholder="Enter new password"
                      required
                      minLength={8}
                      className="w-full pl-4 pr-11 py-3 rounded-2xl border border-slate-300 dark:border-slate-700 dark:bg-slate-800 text-sm sm:text-base focus:outline-none focus:ring-2 focus:ring-deepsea-800/20 focus:border-deepsea-800 dark:focus:border-sky-400 text-slate-900 dark:text-white font-medium"
                    />
                    <button
                      type="button"
                      onClick={() => setShowNewPassword(!showNewPassword)}
                      className="absolute inset-y-0 right-0 pr-4 flex items-center text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
                      title={showNewPassword ? 'Hide password' : 'Show password'}
                    >
                      {showNewPassword ? <EyeOff className="w-4 h-4 sm:w-5 sm:h-5" /> : <Eye className="w-4 h-4 sm:w-5 sm:h-5" />}
                    </button>
                  </div>
                </div>
                <div>
                  <label className="block text-xs sm:text-sm font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                    Confirm New Password
                  </label>
                  <div className="relative">
                    <input
                      type={showConfirmNewPassword ? 'text' : 'password'}
                      value={confirmNewPassword}
                      onChange={(e) => setConfirmNewPassword(e.target.value)}
                      placeholder="Re-enter new password"
                      required
                      minLength={8}
                      className="w-full pl-4 pr-11 py-3 rounded-2xl border border-slate-300 dark:border-slate-700 dark:bg-slate-800 text-sm sm:text-base focus:outline-none focus:ring-2 focus:ring-deepsea-800/20 focus:border-deepsea-800 dark:focus:border-sky-400 text-slate-900 dark:text-white font-medium"
                    />
                    <button
                      type="button"
                      onClick={() => setShowConfirmNewPassword(!showConfirmNewPassword)}
                      className="absolute inset-y-0 right-0 pr-4 flex items-center text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
                      title={showConfirmNewPassword ? 'Hide password' : 'Show password'}
                    >
                      {showConfirmNewPassword ? <EyeOff className="w-4 h-4 sm:w-5 sm:h-5" /> : <Eye className="w-4 h-4 sm:w-5 sm:h-5" />}
                    </button>
                  </div>
                </div>
                <div className="flex items-center justify-end space-x-3 pt-2">
                  <button type="button" onClick={closeResetModal}
                    className="px-5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs sm:text-sm font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer">
                    Cancel
                  </button>
                  <button type="submit" disabled={isResetting}
                    className="px-5 py-2.5 rounded-xl bg-deepsea-800 hover:bg-deepsea-900 text-white text-xs sm:text-sm font-bold transition-all shadow-md cursor-pointer disabled:opacity-50 flex items-center space-x-2">
                    {isResetting ? <><Loader2 className="w-4 h-4 animate-spin" /><span>Updating...</span></> : <span>Update Password</span>}
                  </button>
                </div>
              </form>
            )}

          </div>
        </div>
      )}

    </div>
  );
}
