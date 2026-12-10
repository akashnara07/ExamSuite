import React, { useState } from 'react';
import { Eye, EyeOff, Lock, User, AlertCircle, ArrowRight } from 'lucide-react';
import { authenticateCredentials, signInWithGoogleFirebase } from '../services/auth';
import type { AuthUser } from '../types/exam';
import { InstitutionalCrest } from './InstitutionalCrest';

interface LoginPageProps {
  onLoginSuccess: (user: AuthUser) => void;
}

export const LoginPage: React.FC<LoginPageProps> = ({ onLoginSuccess }) => {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [googleSubmitting, setGoogleSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const result = await authenticateCredentials(username, password);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      onLoginSuccess(result.user);
    } finally {
      setSubmitting(false);
    }
  };

  const handleGoogleSignIn = async () => {
    setError(null);
    setGoogleSubmitting(true);
    const result = await signInWithGoogleFirebase();
    setGoogleSubmitting(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    onLoginSuccess(result.user);
  };

  return (
    <div className="relative min-h-screen w-full flex flex-col justify-between px-4 py-6 sm:px-8">
      {/* Frozen ambient translucent gradient backdrop */}
      <div className="ambient-canvas" aria-hidden="true">
        <div className="ambient-orb-cyan" />
        <div className="ambient-orb-lavender" />
        <div className="ambient-orb-peach" />
        <div className="ambient-orb-blue" />
      </div>

      {/* Main Two-Column Glassmorphism Login Layout */}
      <main className="relative z-10 w-full max-w-5xl mx-auto my-auto py-8 grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-10 items-center">
        {/* Left Institutional Branding & Portal Identity Column */}
        <section className="lg:col-span-6 space-y-6 lg:pr-6">
          <div className="flex items-center gap-5">
            <div className="glass-panel rounded-2xl px-4 py-3 flex items-center gap-4">
              <InstitutionalCrest variant="college" height={56} />
              <span aria-hidden="true" className="h-10 w-px bg-[#172554]/12 shrink-0" />
              <InstitutionalCrest variant="srm" height={42} />
            </div>
          </div>

          <div className="space-y-2.5">
            <h1 className="font-display text-4xl sm:text-5xl font-bold tracking-tight text-[#172554] leading-[1.08] text-balance">
              SRMCOP ExamSuite
            </h1>
            <p className="text-lg sm:text-xl text-[#172554]/80 font-medium leading-snug max-w-lg text-balance">
              Question Bank &amp; Internal Examination Management System
            </p>
          </div>
        </section>

        {/* Right Frosted Glass Sign-In Card */}
        <section className="lg:col-span-6 flex justify-center lg:justify-end">
          <div className="glass-panel-strong w-full max-w-md rounded-3xl p-7 sm:p-9">
            <div className="mb-6">
              <h2 className="font-display text-xl font-bold text-[#172554]">
                Sign in to your portal
              </h2>
            </div>

            <form onSubmit={handleSubmit} className="space-y-4" noValidate>
              <div>
                <label
                  htmlFor="login-username"
                  className="block text-xs font-semibold text-[#172554] mb-1.5"
                >
                  Faculty ID / Username
                </label>
                <div className="relative">
                  <User
                    className="w-4 h-4 text-[#64748B] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                    aria-hidden="true"
                  />
                  <input
                    id="login-username"
                    type="text"
                    autoComplete="username"
                    value={username}
                    onChange={(e) => {
                      setUsername(e.target.value);
                      if (error) setError(null);
                    }}
                    placeholder="Enter Faculty ID or username"
                    className="glass-input w-full rounded-xl pl-10 pr-4 py-2.5 text-sm"
                    required
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="login-password"
                  className="block text-xs font-semibold text-[#172554] mb-1.5"
                >
                  Password
                </label>
                <div className="relative">
                  <Lock
                    className="w-4 h-4 text-[#64748B] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                    aria-hidden="true"
                  />
                  <input
                    id="login-password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value);
                      if (error) setError(null);
                    }}
                    placeholder="Enter password"
                    className="glass-input w-full rounded-xl pl-10 pr-11 py-2.5 text-sm"
                    required
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 rounded-lg text-[#64748B] hover:text-[#172554] hover:bg-white/60 transition-colors cursor-pointer"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              {error && (
                <div
                  role="alert"
                  className="flex items-start gap-2.5 rounded-xl bg-red-50/90 border border-red-200/90 px-3.5 py-2.5 text-xs text-red-700"
                >
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
                  <span>{error}</span>
                </div>
              )}

              <button
                type="submit"
                disabled={submitting || googleSubmitting}
                className="glass-btn-primary w-full rounded-xl py-2.5 px-5 text-sm font-semibold flex items-center justify-center gap-2 mt-2 cursor-pointer"
              >
                <span>{submitting ? 'Signing in…' : 'Login'}</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </form>

            {/* Institutional Google Cloud Sign-In */}
            <div className="mt-4">
              <div className="relative flex items-center justify-center my-3">
                <div className="w-full border-t hairline-divider" />
                <span className="px-2.5 text-[11px] font-medium text-[#64748B] bg-transparent shrink-0">
                  or
                </span>
                <div className="w-full border-t hairline-divider" />
              </div>

              <button
                type="button"
                disabled={googleSubmitting || submitting}
                onClick={handleGoogleSignIn}
                className="glass-btn w-full rounded-xl py-2.5 px-4 text-xs font-semibold text-[#172554] flex items-center justify-center gap-2.5 cursor-pointer"
              >
                <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                  <path
                    fill="#4285F4"
                    d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z"
                  />
                  <path
                    fill="#34A853"
                    d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
                  />
                  <path
                    fill="#FBBC05"
                    d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
                  />
                  <path
                    fill="#EA4335"
                    d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
                  />
                </svg>
                <span>{googleSubmitting ? 'Signing in…' : 'Sign in with Google'}</span>
              </button>
            </div>
          </div>
        </section>
      </main>

      <footer className="relative z-10 w-full max-w-5xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-2 text-xs text-[#64748B]">
        <span>SRM College of Pharmacy · SRMIST · Kattankulathur</span>
        <span>SRMCOP ExamSuite</span>
      </footer>
    </div>
  );
};
