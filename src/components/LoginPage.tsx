import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  Eye,
  EyeOff,
  GraduationCap,
  KeyRound,
  Lock,
  Mail,
  MailCheck,
  RefreshCw,
  ShieldCheck,
  User,
  UserPlus,
} from 'lucide-react';
import {
  forgetRememberedFacultyId,
  getPendingRegistrationHint,
  getRememberedEmailForFacultyId,
  maskEmailAddress,
  normalizeInstitutionalEmail,
  registerFacultyAccount,
  requestPasswordReset,
  resendFacultyVerificationEmail,
  signInAdmin,
  signInFaculty,
  verifyFacultyIdentityForRegistration,
  type LoginPortalType,
} from '../services/auth';
import type { FacultyIdentityConfirmation } from '../services/facultyIdentity';
import { facultyIdKey, normalizeFacultyId } from '../services/allocationLogic';
import type { AuthUser } from '../types/exam';
import { InstitutionalCrest } from './InstitutionalCrest';

interface LoginPageProps {
  onLoginSuccess: (user: AuthUser) => void;
}

type AuthScreenMode = 'login' | 'register' | 'verify-sent' | 'forgot';

export const LoginPage: React.FC<LoginPageProps> = ({ onLoginSuccess }) => {
  const [portalType, setPortalType] = useState<LoginPortalType>('faculty');
  const [mode, setMode] = useState<AuthScreenMode>('login');

  // Shared / Faculty Login state
  const [identifier, setIdentifier] = useState('');
  const [institutionalEmail, setInstitutionalEmail] = useState('');
  const [forceShowEmail, setForceShowEmail] = useState(false);
  const [rememberDevice, setRememberDevice] = useState(true);
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);

  // Post-registration, recovery & unverified resend state
  const [registeredSummary, setRegisteredSummary] = useState<{
    facultyId: string;
    email: string;
    maskedEmail: string;
    verificationEmailSent: boolean;
    verificationEmailError?: string;
    message: string;
  } | null>(null);
  const [registrationRecoveryActive, setRegistrationRecoveryActive] = useState(false);
  const [verifiedIdentity, setVerifiedIdentity] = useState<FacultyIdentityConfirmation | null>(null);
  const [verifyingIdentity, setVerifyingIdentity] = useState(false);
  const [retryVerificationOpen, setRetryVerificationOpen] = useState(false);
  const [retryVerificationPassword, setRetryVerificationPassword] = useState('');
  const [unverifiedEmailForResend, setUnverifiedEmailForResend] = useState<string | null>(null);
  const [resendingVerification, setResendingVerification] = useState(false);

  const [error, setError] = useState<string | null>(null);
  const [infoMessage, setInfoMessage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const isFaculty = portalType === 'faculty';

  // Local device-only Faculty ID convenience hint (never queries Firestore, zero passwords)
  const localRecognizedEmail = useMemo(() => {
    if (!isFaculty || !identifier.trim()) return null;
    const pending = getPendingRegistrationHint();
    if (pending && facultyIdKey(pending.facultyId) === facultyIdKey(identifier)) {
      return pending.email;
    }
    return getRememberedEmailForFacultyId(identifier);
  }, [isFaculty, identifier]);

  const showFacultyEmailField =
    isFaculty && (forceShowEmail || !localRecognizedEmail);

  const passwordRules = useMemo(
    () => ({
      minLength: password.length >= 8,
      lettersAndNumbers: /[A-Za-z]/.test(password) && /\d/.test(password),
      matchesConfirm: password.length > 0 && password === confirmPassword,
    }),
    [password, confirmPassword]
  );

  const clearFeedback = () => {
    setError(null);
    setInfoMessage(null);
    setUnverifiedEmailForResend(null);
    setRegistrationRecoveryActive(false);
  };

  const switchPortal = (next: LoginPortalType) => {
    if (next === portalType) return;
    setPortalType(next);
    setMode('login');
    setIdentifier('');
    setInstitutionalEmail('');
    setForceShowEmail(false);
    setPassword('');
    setConfirmPassword('');
    setShowPassword(false);
    setShowConfirmPassword(false);
    setRegisteredSummary(null);
    setVerifiedIdentity(null);
    setRetryVerificationOpen(false);
    setRetryVerificationPassword('');
    clearFeedback();
  };

  const switchMode = (next: AuthScreenMode, preserveIdentifier = false) => {
    setMode(next);
    if (!preserveIdentifier) {
      setIdentifier('');
      setInstitutionalEmail('');
    }
    setForceShowEmail(false);
    setPassword('');
    setConfirmPassword('');
    setShowPassword(false);
    setShowConfirmPassword(false);
    setVerifiedIdentity(null);
    setRetryVerificationOpen(false);
    setRetryVerificationPassword('');
    clearFeedback();
  };

  const handleContinueToSignInFromRegistration = () => {
    const canonicalId = normalizeFacultyId(verifiedIdentity?.facultyCode || identifier);
    const normalizedEmail = normalizeInstitutionalEmail(
      verifiedIdentity?.normalizedEmail || institutionalEmail
    );
    setIdentifier(canonicalId);
    setInstitutionalEmail(normalizedEmail);
    setPassword('');
    setConfirmPassword('');
    setShowPassword(false);
    setShowConfirmPassword(false);
    setVerifiedIdentity(null);
    setRegistrationRecoveryActive(false);
    setError(null);
    setUnverifiedEmailForResend(null);
    setForceShowEmail(Boolean(normalizedEmail));
    setMode('login');
    setInfoMessage(
      'Enter your existing password to sign in. If email verification is still pending, you can resend the verification link and then complete account linking.'
    );
  };

  const handleForgotPasswordFromRegistration = () => {
    const canonicalId = normalizeFacultyId(verifiedIdentity?.facultyCode || identifier);
    const normalizedEmail = normalizeInstitutionalEmail(
      verifiedIdentity?.normalizedEmail || institutionalEmail
    );
    setIdentifier(canonicalId);
    setInstitutionalEmail(normalizedEmail);
    setPassword('');
    setConfirmPassword('');
    setShowPassword(false);
    setShowConfirmPassword(false);
    setVerifiedIdentity(null);
    setRegistrationRecoveryActive(false);
    setError(null);
    setInfoMessage(null);
    setUnverifiedEmailForResend(null);
    setForceShowEmail(Boolean(normalizedEmail));
    setMode('forgot');
  };

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();
    setSubmitting(true);
    try {
      if (isFaculty) {
        const result = await signInFaculty({
          facultyId: identifier,
          email: showFacultyEmailField ? institutionalEmail : undefined,
          password,
          rememberDevice,
        });
        if (!result.ok) {
          if (result.code === 'email_required') {
            setForceShowEmail(true);
          }
          if (result.code === 'email_not_verified' && result.resolvedEmailForResend) {
            setUnverifiedEmailForResend(result.resolvedEmailForResend);
          }
          setError(result.error);
          return;
        }
        onLoginSuccess(result.user);
      } else {
        const result = await signInAdmin({
          email: identifier,
          password,
        });
        if (!result.ok) {
          if (result.code === 'email_not_verified' && result.resolvedEmailForResend) {
            setUnverifiedEmailForResend(result.resolvedEmailForResend);
          }
          setError(result.error);
          return;
        }
        onLoginSuccess(result.user);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleResendVerification = async () => {
    if (!unverifiedEmailForResend) return;
    setResendingVerification(true);
    setError(null);
    setInfoMessage(null);
    try {
      const res = await resendFacultyVerificationEmail({
        email: unverifiedEmailForResend,
        password,
      });
      if (!res.ok) {
        setError(res.error);
        return;
      }
      setInfoMessage(res.message);
      if (res.alreadyVerified) {
        setUnverifiedEmailForResend(null);
      }
    } finally {
      setResendingVerification(false);
    }
  };

  const handleVerifyRegistrationIdentity = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();
    setVerifyingIdentity(true);
    try {
      const result = await verifyFacultyIdentityForRegistration({
        facultyId: identifier,
        email: institutionalEmail,
      });
      if (!result.ok) {
        setError(result.error);
        if (result.canRecoverExistingAccount || result.code === 'already_registered') {
          setRegistrationRecoveryActive(true);
        }
        return;
      }
      setIdentifier(result.confirmation.facultyCode);
      setInstitutionalEmail(result.confirmation.normalizedEmail);
      setVerifiedIdentity(result.confirmation);
      setPassword('');
      setConfirmPassword('');
    } finally {
      setVerifyingIdentity(false);
    }
  };

  const handleRegisterSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!verifiedIdentity) {
      await handleVerifyRegistrationIdentity(e);
      return;
    }
    clearFeedback();
    setSubmitting(true);
    try {
      const result = await registerFacultyAccount({
        facultyId: verifiedIdentity.facultyCode,
        email: verifiedIdentity.normalizedEmail,
        password,
        confirmPassword,
      });
      if (!result.ok) {
        setError(result.error);
        if (
          result.code === 'account_exists_or_incomplete' ||
          result.code === 'already_registered'
        ) {
          setRegistrationRecoveryActive(true);
        }
        return;
      }
      setRegisteredSummary({
        facultyId: result.facultyId,
        email: result.email,
        maskedEmail: result.maskedEmail,
        verificationEmailSent: result.verificationEmailSent,
        verificationEmailError: result.verificationEmailError,
        message: result.message,
      });
      setVerifiedIdentity(null);
      setRetryVerificationOpen(!result.verificationEmailSent);
      setRetryVerificationPassword('');
      setPassword('');
      setConfirmPassword('');
      setMode('verify-sent');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRetryPostRegistrationVerification = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!registeredSummary) return;
    setResendingVerification(true);
    setError(null);
    setInfoMessage(null);
    try {
      const res = await resendFacultyVerificationEmail({
        email: registeredSummary.email,
        password: retryVerificationPassword,
      });
      setRetryVerificationPassword('');
      if (!res.ok) {
        setError(res.error);
        return;
      }
      setInfoMessage(res.message);
      setRegisteredSummary((prev) =>
        prev
          ? {
              ...prev,
              verificationEmailSent: true,
              verificationEmailError: undefined,
              message: res.message,
            }
          : prev
      );
      setRetryVerificationOpen(false);
    } finally {
      setResendingVerification(false);
    }
  };

  const handleForgotSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();
    setSubmitting(true);
    try {
      const result = await requestPasswordReset({
        identifier: isFaculty ? identifier : undefined,
        email: isFaculty ? (showFacultyEmailField ? institutionalEmail : undefined) : identifier,
        portalType,
      });
      if (!result.ok) {
        if (result.code === 'email_required') {
          setForceShowEmail(true);
        }
        setError(result.error);
        return;
      }
      setInfoMessage(result.message);
    } finally {
      setSubmitting(false);
    }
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

        {/* Right Frosted Glass Auth Card */}
        <section className="lg:col-span-6 flex justify-center lg:justify-end">
          <div className="glass-panel-strong w-full max-w-md rounded-3xl p-7 sm:p-9">
            {/* Separate Faculty / Admin Portal Selector */}
            <div
              role="tablist"
              aria-label="Portal login type"
              className="grid grid-cols-2 gap-1.5 bg-white/55 p-1 rounded-2xl border border-white/80 mb-6"
            >
              <button
                type="button"
                role="tab"
                aria-selected={isFaculty}
                onClick={() => switchPortal('faculty')}
                className={`py-2 px-3 rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 transition cursor-pointer ${
                  isFaculty
                    ? 'bg-gradient-to-r from-[#5274F2] via-[#686AEF] to-[#8662EE] text-white shadow-sm'
                    : 'text-[#64748B] hover:text-[#172554]'
                }`}
              >
                <GraduationCap className="w-3.5 h-3.5 shrink-0" />
                <span>Faculty Login</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={!isFaculty}
                onClick={() => switchPortal('admin')}
                className={`py-2 px-3 rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 transition cursor-pointer ${
                  !isFaculty
                    ? 'bg-gradient-to-r from-[#5274F2] via-[#686AEF] to-[#8662EE] text-white shadow-sm'
                    : 'text-[#64748B] hover:text-[#172554]'
                }`}
              >
                <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                <span>Admin Login</span>
              </button>
            </div>

            {/* MODE 1: SIGN IN */}
            {mode === 'login' && (
              <>
                <div className="mb-5">
                  <h2 className="font-display text-xl font-bold text-[#172554]">
                    {isFaculty ? 'Faculty Portal Sign In' : 'Sessional Committee – Admin'}
                  </h2>
                  <p className="text-xs text-[#64748B] mt-1 leading-relaxed">
                    {isFaculty
                      ? 'Sign in using your institutional Faculty ID and password.'
                      : 'Sign in with your authorized Administrator email and password.'}
                  </p>
                </div>

                <form onSubmit={handleLoginSubmit} className="space-y-4" noValidate>
                  <div>
                    <label
                      htmlFor="login-identifier"
                      className="block text-xs font-semibold text-[#172554] mb-1.5"
                    >
                      {isFaculty ? 'Faculty ID' : 'Administrator Email'}
                    </label>
                    <div className="relative">
                      {isFaculty ? (
                        <User
                          className="w-4 h-4 text-[#64748B] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                          aria-hidden="true"
                        />
                      ) : (
                        <Mail
                          className="w-4 h-4 text-[#64748B] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                          aria-hidden="true"
                        />
                      )}
                      <input
                        id="login-identifier"
                        type={isFaculty ? 'text' : 'email'}
                        autoComplete={isFaculty ? 'username' : 'email'}
                        value={identifier}
                        onChange={(e) => {
                          setIdentifier(e.target.value);
                          setForceShowEmail(false);
                          if (error || infoMessage) clearFeedback();
                        }}
                        placeholder={isFaculty ? 'Enter Faculty ID (e.g., SRMCP001)' : 'Enter Admin Email'}
                        className="glass-input w-full rounded-xl pl-10 pr-4 py-2.5 text-sm"
                        required
                      />
                    </div>
                  </div>

                  {/* Faculty Institutional Email: hidden automatically when Faculty ID is recognized locally on this browser */}
                  {isFaculty && localRecognizedEmail && !forceShowEmail && (
                    <div className="rounded-xl bg-white/60 border border-white/85 px-3 py-2 flex items-center justify-between gap-2 text-[11.5px]">
                      <div className="flex items-center gap-2 text-[#172554] min-w-0">
                        <MailCheck className="w-3.5 h-3.5 text-[#3975E8] shrink-0" />
                        <span className="truncate">
                          Verified browser hint:{' '}
                          <span className="font-medium text-[#475569]">
                            {maskEmailAddress(localRecognizedEmail)}
                          </span>
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          forgetRememberedFacultyId(identifier);
                          setInstitutionalEmail('');
                          setForceShowEmail(true);
                        }}
                        className="text-[11px] font-semibold text-[#3975E8] hover:underline shrink-0 cursor-pointer"
                      >
                        Change
                      </button>
                    </div>
                  )}

                  {showFacultyEmailField && (
                    <div>
                      <label
                        htmlFor="login-faculty-email"
                        className="block text-xs font-semibold text-[#172554] mb-1.5"
                      >
                        Institutional Email
                      </label>
                      <div className="relative">
                        <Mail
                          className="w-4 h-4 text-[#64748B] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                          aria-hidden="true"
                        />
                        <input
                          id="login-faculty-email"
                          type="email"
                          autoComplete="email"
                          value={institutionalEmail}
                          onChange={(e) => {
                            setInstitutionalEmail(e.target.value);
                            if (error || infoMessage) clearFeedback();
                          }}
                          placeholder="name@srmist.edu.in"
                          className="glass-input w-full rounded-xl pl-10 pr-4 py-2.5 text-sm"
                          required
                        />
                      </div>
                      <p className="text-[11px] text-[#64748B] mt-1 leading-snug">
                        Required on first sign-in on this browser to authenticate securely against
                        your Faculty Master record.
                      </p>
                    </div>
                  )}

                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <label
                        htmlFor="login-password"
                        className="block text-xs font-semibold text-[#172554]"
                      >
                        Password
                      </label>
                      <button
                        type="button"
                        onClick={() => switchMode('forgot', true)}
                        className="text-[11.5px] font-semibold text-[#3975E8] hover:underline cursor-pointer"
                      >
                        Forgot password?
                      </button>
                    </div>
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

                  {isFaculty && (
                    <label className="flex items-center gap-2 text-xs text-[#475569] cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={rememberDevice}
                        onChange={(e) => setRememberDevice(e.target.checked)}
                        className="w-3.5 h-3.5 rounded accent-[#3975E8]"
                      />
                      <span>Remember my Faculty ID on this browser</span>
                    </label>
                  )}

                  {error && (
                    <div
                      role="alert"
                      className="rounded-xl bg-red-50/90 border border-red-200/90 px-3.5 py-2.5 text-xs text-red-700 space-y-2"
                    >
                      <div className="flex items-start gap-2.5">
                        <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
                        <span>{error}</span>
                      </div>
                      {unverifiedEmailForResend && (
                        <button
                          type="button"
                          onClick={handleResendVerification}
                          disabled={resendingVerification}
                          className="ml-6 inline-flex items-center gap-1.5 text-[11.5px] font-semibold text-[#3975E8] hover:underline cursor-pointer"
                        >
                          <RefreshCw
                            className={`w-3.5 h-3.5 ${resendingVerification ? 'animate-spin' : ''}`}
                          />
                          <span>
                            {resendingVerification
                              ? 'Sending verification email…'
                              : 'Resend Verification Email'}
                          </span>
                        </button>
                      )}
                    </div>
                  )}

                  {infoMessage && (
                    <div
                      role="status"
                      className="flex items-start gap-2.5 rounded-xl bg-emerald-50/90 border border-emerald-200/90 px-3.5 py-2.5 text-xs text-emerald-800"
                    >
                      <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600" />
                      <span>{infoMessage}</span>
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={submitting}
                    className="glass-btn-primary w-full rounded-xl py-2.5 px-5 text-sm font-semibold flex items-center justify-center gap-2 mt-1 cursor-pointer"
                  >
                    <span>
                      {submitting
                        ? 'Signing in…'
                        : isFaculty
                        ? 'Sign in to Faculty Portal'
                        : 'Sign in to Admin Portal'}
                    </span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                </form>

                {/* Faculty Self-Registration Entry Point (Faculty Portal only) */}
                {isFaculty && (
                  <div className="mt-5 pt-4 border-t border-white/80 space-y-2.5">
                    <p className="text-[11.5px] text-center text-[#64748B]">
                      First time using SRMCOP ExamSuite?
                    </p>
                    <button
                      type="button"
                      onClick={() => switchMode('register', false)}
                      className="glass-btn w-full rounded-xl py-2.5 px-4 text-xs font-semibold text-[#172554] hover:text-[#3975E8] flex items-center justify-center gap-2 cursor-pointer"
                    >
                      <UserPlus className="w-4 h-4 text-[#5274F2]" />
                      <span>Create Account</span>
                    </button>
                  </div>
                )}
              </>
            )}

            {/* MODE 2: TWO-STEP FACULTY SELF-REGISTRATION (AUTHORITATIVE FACULTY MASTER MATCH) */}
            {mode === 'register' && isFaculty && (
              <>
                <div className="mb-5">
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <div className="flex items-center gap-2">
                      <UserPlus className="w-4.5 h-4.5 text-[#5274F2]" />
                      <h2 className="font-display text-xl font-bold text-[#172554]">
                        Create Faculty Account
                      </h2>
                    </div>
                    <span className="text-[11px] font-semibold text-[#3975E8] tabular-nums">
                      Step {verifiedIdentity ? '2' : '1'} of 2
                    </span>
                  </div>
                  <p className="text-xs text-[#64748B] leading-relaxed">
                    {verifiedIdentity
                      ? 'Confirm your existing Faculty Master record below and set a password for your Faculty Portal login.'
                      : 'Enter your Faculty ID and institutional email exactly as maintained in Faculty Master.'}
                  </p>
                </div>

                {!verifiedIdentity ? (
                  /* STEP 1: ENTER ONLY FACULTY ID + INSTITUTIONAL EMAIL */
                  <form
                    onSubmit={handleVerifyRegistrationIdentity}
                    className="space-y-3.5"
                    noValidate
                  >
                    <div>
                      <label
                        htmlFor="reg-faculty-id"
                        className="block text-xs font-semibold text-[#172554] mb-1.5"
                      >
                        Faculty ID
                      </label>
                      <div className="relative">
                        <User
                          className="w-4 h-4 text-[#64748B] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                          aria-hidden="true"
                        />
                        <input
                          id="reg-faculty-id"
                          type="text"
                          autoComplete="username"
                          value={identifier}
                          onChange={(e) => {
                            setIdentifier(e.target.value);
                            if (error || registrationRecoveryActive) clearFeedback();
                          }}
                          placeholder="Enter institutional Faculty ID"
                          className="glass-input w-full rounded-xl pl-10 pr-4 py-2.5 text-sm"
                          required
                        />
                      </div>
                    </div>

                    <div>
                      <label
                        htmlFor="reg-email"
                        className="block text-xs font-semibold text-[#172554] mb-1.5"
                      >
                        Institutional Email
                      </label>
                      <div className="relative">
                        <Mail
                          className="w-4 h-4 text-[#64748B] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                          aria-hidden="true"
                        />
                        <input
                          id="reg-email"
                          type="email"
                          autoComplete="email"
                          value={institutionalEmail}
                          onChange={(e) => {
                            setInstitutionalEmail(e.target.value);
                            if (error || registrationRecoveryActive) clearFeedback();
                          }}
                          placeholder="name@srmist.edu.in"
                          className="glass-input w-full rounded-xl pl-10 pr-4 py-2.5 text-sm"
                          required
                        />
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

                    {registrationRecoveryActive && (
                      <div
                        role="region"
                        aria-label="Account recovery options"
                        className="rounded-2xl bg-blue-50/85 border border-blue-200/90 p-3.5 space-y-2.5"
                      >
                        <div className="space-y-1">
                          <p className="text-xs font-semibold text-[#172554]">
                            Already registered or have an existing account?
                          </p>
                          <p className="text-[11.5px] text-[#475569] leading-relaxed">
                            Sign in with your Faculty ID and existing password, or use Forgot
                            Password if you need to reset your password.
                          </p>
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          <button
                            type="button"
                            onClick={handleContinueToSignInFromRegistration}
                            className="glass-btn-primary rounded-xl py-2 px-3 text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
                          >
                            <span>Continue to Sign In</span>
                            <ArrowRight className="w-3.5 h-3.5 shrink-0" />
                          </button>
                          <button
                            type="button"
                            onClick={handleForgotPasswordFromRegistration}
                            className="glass-btn rounded-xl py-2 px-3 text-xs font-semibold text-[#172554] hover:text-[#3975E8] flex items-center justify-center gap-1.5 cursor-pointer"
                          >
                            <KeyRound className="w-3.5 h-3.5 text-[#3975E8] shrink-0" />
                            <span>Forgot Password</span>
                          </button>
                        </div>
                      </div>
                    )}

                    <button
                      type="submit"
                      disabled={verifyingIdentity}
                      className="glass-btn-primary w-full rounded-xl py-2.5 px-5 text-sm font-semibold flex items-center justify-center gap-2 cursor-pointer"
                    >
                      <span>
                        {verifyingIdentity ? 'Verifying Faculty Record…' : 'Verify Identity & Continue'}
                      </span>
                      <ArrowRight className="w-4 h-4" />
                    </button>

                    <button
                      type="button"
                      onClick={() => switchMode('login', false)}
                      className="glass-btn w-full rounded-xl py-2 px-4 text-xs font-semibold text-[#172554] flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <ArrowLeft className="w-3.5 h-3.5" />
                      <span>Back to Sign In</span>
                    </button>
                  </form>
                ) : (
                  /* STEP 2: READ-ONLY FACULTY MASTER CONFIRMATION + PASSWORD CREATION */
                  <form onSubmit={handleRegisterSubmit} className="space-y-3.5" noValidate>
                    <div
                      role="region"
                      aria-label="Verified Faculty Master details"
                      className="rounded-2xl bg-emerald-50/75 border border-emerald-200/90 p-3.5 space-y-2.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 text-xs font-semibold text-emerald-800">
                          <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
                          <span>Faculty Master Record Matched</span>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setVerifiedIdentity(null);
                            setPassword('');
                            setConfirmPassword('');
                            clearFeedback();
                          }}
                          className="text-[11px] font-semibold text-[#3975E8] hover:underline cursor-pointer"
                        >
                          Change Details
                        </button>
                      </div>

                      <dl className="grid grid-cols-1 gap-1.5 text-xs border-t border-emerald-200/70 pt-2">
                        <div className="flex justify-between gap-3">
                          <dt className="text-[#475569] shrink-0">Faculty Name</dt>
                          <dd className="font-semibold text-[#172554] text-right">
                            {verifiedIdentity.fullName}
                          </dd>
                        </div>
                        <div className="flex justify-between gap-3">
                          <dt className="text-[#475569] shrink-0">Designation</dt>
                          <dd className="font-medium text-[#172554] text-right">
                            {verifiedIdentity.designation || '—'}
                          </dd>
                        </div>
                        <div className="flex justify-between gap-3">
                          <dt className="text-[#475569] shrink-0">Department</dt>
                          <dd className="font-medium text-[#172554] text-right">
                            {verifiedIdentity.department || '—'}
                          </dd>
                        </div>
                        <div className="flex justify-between gap-3">
                          <dt className="text-[#475569] shrink-0">Faculty ID</dt>
                          <dd className="font-semibold text-[#172554] tabular-nums text-right">
                            {verifiedIdentity.facultyCode}
                          </dd>
                        </div>
                        <div className="flex justify-between gap-3">
                          <dt className="text-[#475569] shrink-0">Institutional Email</dt>
                          <dd className="font-medium text-[#172554] text-right break-all">
                            {verifiedIdentity.email}
                          </dd>
                        </div>
                      </dl>
                    </div>

                    <div>
                      <label
                        htmlFor="reg-password"
                        className="block text-xs font-semibold text-[#172554] mb-1.5"
                      >
                        Create Password
                      </label>
                      <div className="relative">
                        <Lock
                          className="w-4 h-4 text-[#64748B] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                          aria-hidden="true"
                        />
                        <input
                          id="reg-password"
                          type={showPassword ? 'text' : 'password'}
                          autoComplete="new-password"
                          value={password}
                          onChange={(e) => {
                            setPassword(e.target.value);
                            if (error) setError(null);
                          }}
                          placeholder="Create a strong password"
                          className="glass-input w-full rounded-xl pl-10 pr-11 py-2.5 text-sm"
                          required
                        />
                        <button
                          type="button"
                          onClick={() => setShowPassword((prev) => !prev)}
                          aria-label={showPassword ? 'Hide password' : 'Show password'}
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 rounded-lg text-[#64748B] hover:text-[#172554] hover:bg-white/60 transition-colors cursor-pointer"
                        >
                          {showPassword ? (
                            <EyeOff className="w-4 h-4" />
                          ) : (
                            <Eye className="w-4 h-4" />
                          )}
                        </button>
                      </div>
                    </div>

                    <div>
                      <label
                        htmlFor="reg-confirm-password"
                        className="block text-xs font-semibold text-[#172554] mb-1.5"
                      >
                        Confirm Password
                      </label>
                      <div className="relative">
                        <Lock
                          className="w-4 h-4 text-[#64748B] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                          aria-hidden="true"
                        />
                        <input
                          id="reg-confirm-password"
                          type={showConfirmPassword ? 'text' : 'password'}
                          autoComplete="new-password"
                          value={confirmPassword}
                          onChange={(e) => {
                            setConfirmPassword(e.target.value);
                            if (error) setError(null);
                          }}
                          placeholder="Re-enter password"
                          className="glass-input w-full rounded-xl pl-10 pr-11 py-2.5 text-sm"
                          required
                        />
                        <button
                          type="button"
                          onClick={() => setShowConfirmPassword((prev) => !prev)}
                          aria-label={
                            showConfirmPassword ? 'Hide confirm password' : 'Show confirm password'
                          }
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 rounded-lg text-[#64748B] hover:text-[#172554] hover:bg-white/60 transition-colors cursor-pointer"
                        >
                          {showConfirmPassword ? (
                            <EyeOff className="w-4 h-4" />
                          ) : (
                            <Eye className="w-4 h-4" />
                          )}
                        </button>
                      </div>
                    </div>

                    {/* Compact live password rules feedback */}
                    <div className="rounded-xl bg-white/55 border border-white/80 px-3 py-2.5 space-y-1 text-[11px]">
                      <div
                        className={`flex items-center gap-1.5 ${
                          passwordRules.minLength
                            ? 'text-emerald-700 font-medium'
                            : 'text-[#64748B]'
                        }`}
                      >
                        <Check className="w-3 h-3 shrink-0" />
                        <span>At least 8 characters</span>
                      </div>
                      <div
                        className={`flex items-center gap-1.5 ${
                          passwordRules.lettersAndNumbers
                            ? 'text-emerald-700 font-medium'
                            : 'text-[#64748B]'
                        }`}
                      >
                        <Check className="w-3 h-3 shrink-0" />
                        <span>Includes both letters and numbers</span>
                      </div>
                      <div
                        className={`flex items-center gap-1.5 ${
                          passwordRules.matchesConfirm
                            ? 'text-emerald-700 font-medium'
                            : 'text-[#64748B]'
                        }`}
                      >
                        <Check className="w-3 h-3 shrink-0" />
                        <span>Password and Confirm Password match</span>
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

                    {registrationRecoveryActive && (
                      <div
                        role="region"
                        aria-label="Account recovery options"
                        className="rounded-2xl bg-blue-50/85 border border-blue-200/90 p-3.5 space-y-2.5"
                      >
                        <div className="space-y-1">
                          <p className="text-xs font-semibold text-[#172554]">
                            Already started registration or have an existing account?
                          </p>
                          <p className="text-[11.5px] text-[#475569] leading-relaxed">
                            Continue to Sign In to finish email verification and link your Faculty
                            Master profile, or reset your password if you do not remember it.
                          </p>
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          <button
                            type="button"
                            onClick={handleContinueToSignInFromRegistration}
                            className="glass-btn-primary rounded-xl py-2 px-3 text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
                          >
                            <span>Continue to Sign In</span>
                            <ArrowRight className="w-3.5 h-3.5 shrink-0" />
                          </button>
                          <button
                            type="button"
                            onClick={handleForgotPasswordFromRegistration}
                            className="glass-btn rounded-xl py-2 px-3 text-xs font-semibold text-[#172554] hover:text-[#3975E8] flex items-center justify-center gap-1.5 cursor-pointer"
                          >
                            <KeyRound className="w-3.5 h-3.5 text-[#3975E8] shrink-0" />
                            <span>Forgot Password</span>
                          </button>
                        </div>
                      </div>
                    )}

                    <button
                      type="submit"
                      disabled={submitting}
                      className="glass-btn-primary w-full rounded-xl py-2.5 px-5 text-sm font-semibold flex items-center justify-center gap-2 cursor-pointer"
                    >
                      <span>
                        {submitting ? 'Creating Account…' : 'Create Account & Verify Email'}
                      </span>
                      <ArrowRight className="w-4 h-4" />
                    </button>

                    <button
                      type="button"
                      onClick={() => switchMode('login', false)}
                      className="glass-btn w-full rounded-xl py-2 px-4 text-xs font-semibold text-[#172554] flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <ArrowLeft className="w-3.5 h-3.5" />
                      <span>Back to Sign In</span>
                    </button>
                  </form>
                )}
              </>
            )}

            {/* MODE 3: EMAIL VERIFICATION CONFIRMATION / DELIVERY RETRY */}
            {mode === 'verify-sent' && registeredSummary && (
              <div className="space-y-4">
                <div className="flex items-start gap-3">
                  <div className="w-10 h-10 rounded-xl icon-glass-blue flex items-center justify-center shrink-0">
                    {registeredSummary.verificationEmailSent ? (
                      <MailCheck className="w-5 h-5 text-[#3975E8]" />
                    ) : (
                      <AlertCircle className="w-5 h-5 text-amber-600" />
                    )}
                  </div>
                  <div>
                    <h2 className="font-display text-lg font-bold text-[#172554]">
                      {registeredSummary.verificationEmailSent
                        ? 'Verify Your Institutional Email'
                        : 'Account Created — Verification Email Not Sent'}
                    </h2>
                    <p className="text-xs text-[#64748B] mt-0.5">
                      Faculty ID: <strong className="text-[#172554]">{registeredSummary.facultyId}</strong>
                      {' · '}
                      <span className="font-medium">{registeredSummary.maskedEmail}</span>
                    </p>
                  </div>
                </div>

                {registeredSummary.verificationEmailSent ? (
                  <div className="rounded-2xl bg-emerald-50/85 border border-emerald-200/90 p-3.5 text-xs text-emerald-900 leading-relaxed flex items-start gap-2.5">
                    <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600" />
                    <span>{registeredSummary.message}</span>
                  </div>
                ) : (
                  <div
                    role="alert"
                    className="rounded-2xl bg-amber-50/90 border border-amber-200/90 p-3.5 text-xs text-amber-900 leading-relaxed flex items-start gap-2.5"
                  >
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" />
                    <span>{registeredSummary.verificationEmailError || registeredSummary.message}</span>
                  </div>
                )}

                {error && (
                  <div
                    role="alert"
                    className="flex items-start gap-2.5 rounded-xl bg-red-50/90 border border-red-200/90 px-3.5 py-2.5 text-xs text-red-700"
                  >
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
                    <span>{error}</span>
                  </div>
                )}

                {infoMessage && (
                  <div
                    role="status"
                    className="flex items-start gap-2.5 rounded-xl bg-emerald-50/90 border border-emerald-200/90 px-3.5 py-2.5 text-xs text-emerald-800"
                  >
                    <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600" />
                    <span>{infoMessage}</span>
                  </div>
                )}

                {retryVerificationOpen ? (
                  <form
                    onSubmit={handleRetryPostRegistrationVerification}
                    className="rounded-2xl bg-white/65 border border-white/85 p-3.5 space-y-2.5"
                    noValidate
                  >
                    <p className="text-xs font-semibold text-[#172554]">
                      Retry Verification Email (existing account preserved)
                    </p>
                    <p className="text-[11px] text-[#64748B] leading-snug">
                      Re-enter the password you just created to resend the verification email without
                      creating another account.
                    </p>
                    <div className="relative">
                      <Lock
                        className="w-4 h-4 text-[#64748B] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                        aria-hidden="true"
                      />
                      <input
                        type="password"
                        autoComplete="current-password"
                        value={retryVerificationPassword}
                        onChange={(e) => {
                          setRetryVerificationPassword(e.target.value);
                          if (error) setError(null);
                        }}
                        placeholder="Enter your password to retry"
                        className="glass-input w-full rounded-xl pl-10 pr-4 py-2 text-xs"
                        required
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={resendingVerification || !retryVerificationPassword}
                      className="glass-btn w-full rounded-xl py-2 px-3 text-xs font-semibold text-[#172554] hover:text-[#3975E8] flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <RefreshCw
                        className={`w-3.5 h-3.5 text-[#3975E8] ${resendingVerification ? 'animate-spin' : ''}`}
                      />
                      <span>
                        {resendingVerification
                          ? 'Sending verification email…'
                          : 'Retry Verification Email'}
                      </span>
                    </button>
                  </form>
                ) : (
                  <ol className="rounded-2xl bg-white/60 border border-white/85 p-4 space-y-2 text-xs text-[#475569] list-decimal pl-7">
                    <li>Open your institutional email inbox and locate the verification message.</li>
                    <li>Click the verification link to confirm ownership of your institutional email.</li>
                    <li>
                      Return to the Sign In screen and log in with your Faculty ID and password to
                      activate your linked Faculty Master profile.
                    </li>
                  </ol>
                )}

                <button
                  type="button"
                  onClick={() => {
                    setIdentifier(registeredSummary.facultyId);
                    setInstitutionalEmail(registeredSummary.email);
                    setPassword('');
                    setConfirmPassword('');
                    setMode('login');
                    setForceShowEmail(true);
                    setRetryVerificationOpen(false);
                    setRetryVerificationPassword('');
                    clearFeedback();
                  }}
                  className="glass-btn-primary w-full rounded-xl py-2.5 px-5 text-sm font-semibold flex items-center justify-center gap-2 cursor-pointer"
                >
                  <span>Continue to Sign In</span>
                  <ArrowRight className="w-4 h-4" />
                </button>

                {!retryVerificationOpen && (
                  <button
                    type="button"
                    onClick={() => {
                      setRetryVerificationOpen(true);
                      setError(null);
                      setInfoMessage(null);
                    }}
                    className="glass-btn w-full rounded-xl py-2 px-4 text-xs font-semibold text-[#172554] flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5 text-[#3975E8]" />
                    <span>Didn&apos;t receive the email? Resend Verification</span>
                  </button>
                )}
              </div>
            )}

            {/* MODE 4: FORGOT PASSWORD (NON-ENUMERATING) */}
            {mode === 'forgot' && (
              <>
                <div className="mb-5">
                  <div className="flex items-center gap-2 mb-1.5">
                    <KeyRound className="w-4.5 h-4.5 text-[#3975E8]" />
                    <h2 className="font-display text-xl font-bold text-[#172554]">
                      Reset Password
                    </h2>
                  </div>
                  <p className="text-xs text-[#64748B] leading-relaxed">
                    {isFaculty
                      ? 'Enter your Faculty ID and institutional email below. If an active account matches, a password reset link will be sent.'
                      : 'Enter your authorized Administrator email address to receive a password reset link.'}
                  </p>
                </div>

                <form onSubmit={handleForgotSubmit} className="space-y-4" noValidate>
                  <div>
                    <label
                      htmlFor="reset-identifier"
                      className="block text-xs font-semibold text-[#172554] mb-1.5"
                    >
                      {isFaculty ? 'Faculty ID' : 'Administrator Email'}
                    </label>
                    <div className="relative">
                      {isFaculty ? (
                        <User
                          className="w-4 h-4 text-[#64748B] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                          aria-hidden="true"
                        />
                      ) : (
                        <Mail
                          className="w-4 h-4 text-[#64748B] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                          aria-hidden="true"
                        />
                      )}
                      <input
                        id="reset-identifier"
                        type={isFaculty ? 'text' : 'email'}
                        autoComplete={isFaculty ? 'username' : 'email'}
                        value={identifier}
                        onChange={(e) => {
                          setIdentifier(e.target.value);
                          setForceShowEmail(false);
                          if (error || infoMessage) clearFeedback();
                        }}
                        placeholder={isFaculty ? 'Enter Faculty ID' : 'Enter Admin Email'}
                        className="glass-input w-full rounded-xl pl-10 pr-4 py-2.5 text-sm"
                        required
                      />
                    </div>
                  </div>

                  {isFaculty && localRecognizedEmail && !forceShowEmail && (
                    <div className="rounded-xl bg-white/60 border border-white/85 px-3 py-2 flex items-center justify-between gap-2 text-[11.5px]">
                      <span className="text-[#475569]">
                        Reset will be requested for this browser&apos;s linked Faculty ID record.
                      </span>
                      <button
                        type="button"
                        onClick={() => setForceShowEmail(true)}
                        className="text-[11px] font-semibold text-[#3975E8] hover:underline shrink-0 cursor-pointer"
                      >
                        Enter email
                      </button>
                    </div>
                  )}

                  {showFacultyEmailField && (
                    <div>
                      <label
                        htmlFor="reset-email"
                        className="block text-xs font-semibold text-[#172554] mb-1.5"
                      >
                        Institutional Email
                      </label>
                      <div className="relative">
                        <Mail
                          className="w-4 h-4 text-[#64748B] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                          aria-hidden="true"
                        />
                        <input
                          id="reset-email"
                          type="email"
                          autoComplete="email"
                          value={institutionalEmail}
                          onChange={(e) => {
                            setInstitutionalEmail(e.target.value);
                            if (error || infoMessage) clearFeedback();
                          }}
                          placeholder="name@srmist.edu.in"
                          className="glass-input w-full rounded-xl pl-10 pr-4 py-2.5 text-sm"
                          required
                        />
                      </div>
                    </div>
                  )}

                  {error && (
                    <div
                      role="alert"
                      className="flex items-start gap-2.5 rounded-xl bg-red-50/90 border border-red-200/90 px-3.5 py-2.5 text-xs text-red-700"
                    >
                      <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
                      <span>{error}</span>
                    </div>
                  )}

                  {infoMessage && (
                    <div
                      role="status"
                      className="flex items-start gap-2.5 rounded-xl bg-emerald-50/90 border border-emerald-200/90 px-3.5 py-2.5 text-xs text-emerald-800"
                    >
                      <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600" />
                      <span>{infoMessage}</span>
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={submitting}
                    className="glass-btn-primary w-full rounded-xl py-2.5 px-5 text-sm font-semibold flex items-center justify-center gap-2 cursor-pointer"
                  >
                    <span>{submitting ? 'Sending Reset Link…' : 'Send Password Reset Link'}</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>

                  <button
                    type="button"
                    onClick={() => switchMode('login', true)}
                    className="glass-btn w-full rounded-xl py-2 px-4 text-xs font-semibold text-[#172554] flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" />
                    <span>Back to Sign In</span>
                  </button>
                </form>
              </>
            )}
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
