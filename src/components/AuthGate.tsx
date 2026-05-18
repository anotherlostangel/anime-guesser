import { useEffect, useMemo, useState } from "react";
import {
  authValidation,
  createGuestSession,
  loginAccount,
  resendRegistrationCode,
  startRegistration,
  suggestAvatarForLogin,
  verifyRegistration,
  type AuthSession,
} from "../lib/auth";
import {
  avatarUploadLimitKb,
  readAvatarFileAsDataUrl,
  validateAvatarUploadFile,
} from "../lib/avatar-upload";
import { AVATAR_IDS } from "../lib/avatars";
import { i18n, interpolate } from "../lib/i18n";
import AvatarImage from "./AvatarImage";

type AuthMode = "guest" | "login" | "register";
type RegisterStep = "form" | "verify";

type AuthGateProps = {
  onAuthenticated: (session: AuthSession) => void;
};

type InviteContext = {
  roomId: string | null;
  inviteCode: string;
};

function parseInviteFromSearch(search: string): InviteContext | null {
  const params = new URLSearchParams(search);
  const roomId = params.get("room")?.trim() ?? "";
  const inviteCode = params.get("invite")?.trim() ?? "";
  if (!inviteCode) return null;
  return { roomId: roomId || null, inviteCode };
}

export default function AuthGate({ onAuthenticated }: AuthGateProps) {
  const t = i18n.auth;
  const inviteContext = useMemo<InviteContext | null>(() => {
    if (typeof window === "undefined") return null;
    return parseInviteFromSearch(window.location.search);
  }, []);

  const isInviteFlow = inviteContext !== null;

  const [mode, setMode] = useState<AuthMode>("login");
  const [guestAvatarId, setGuestAvatarId] = useState<string>(AVATAR_IDS[0]);
  const [guestAvatarDataUrl, setGuestAvatarDataUrl] = useState<string | null>(null);

  const [registerEmail, setRegisterEmail] = useState("");
  const [registerNickname, setRegisterNickname] = useState("");
  const [registerPassword, setRegisterPassword] = useState("");
  const [registerAvatarId, setRegisterAvatarId] = useState<string>(AVATAR_IDS[1]);
  const [registerAvatarDataUrl, setRegisterAvatarDataUrl] = useState<string | null>(
    null
  );
  const [registerStep, setRegisterStep] = useState<RegisterStep>("form");
  const [verifyCode, setVerifyCode] = useState("");
  const [resendCooldown, setResendCooldown] = useState(0);
  const [info, setInfo] = useState<string | null>(null);

  const [identifier, setIdentifier] = useState("");
  const [loginPassword, setLoginPassword] = useState("");

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const registerSuggestedAvatar = useMemo(
    () => suggestAvatarForLogin(registerNickname || registerEmail),
    [registerEmail, registerNickname]
  );

  useEffect(() => {
    if (!isInviteFlow && mode === "guest") {
      setMode("login");
    }
  }, [isInviteFlow, mode]);

  // Кулдаун повторной отправки кода (тикает раз в секунду).
  useEffect(() => {
    if (resendCooldown <= 0) return;
    const id = window.setTimeout(() => setResendCooldown((v) => Math.max(0, v - 1)), 1000);
    return () => window.clearTimeout(id);
  }, [resendCooldown]);

  function clearMessages() {
    setError(null);
    setInfo(null);
  }

  async function run(action: () => Promise<AuthSession>) {
    setIsSubmitting(true);
    clearMessages();
    try {
      const session = await action();
      onAuthenticated(session);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsSubmitting(false);
    }
  }

  async function runVoid(action: () => Promise<void>) {
    setIsSubmitting(true);
    clearMessages();
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsSubmitting(false);
    }
  }

  function applySuggestedAvatar() {
    setRegisterAvatarId(registerSuggestedAvatar);
    setRegisterAvatarDataUrl(null);
  }

  async function applyCustomAvatar(
    file: File | null,
    setAvatarDataUrl: (value: string | null) => void
  ): Promise<void> {
    if (!file) return;
    const validationError = validateAvatarUploadFile(file);
    if (validationError) {
      setError(validationError);
      return;
    }
    try {
      const dataUrl = await readAvatarFileAsDataUrl(file);
      setAvatarDataUrl(dataUrl);
      setError(null);
    } catch {
      setError(i18n.avatar.fileReadError);
    }
  }

  async function handleStartRegistration() {
    await runVoid(async () => {
      const result = await startRegistration({
        email: registerEmail,
        nickname: registerNickname,
        password: registerPassword,
        avatarId: registerAvatarId,
        avatarDataUrl: registerAvatarDataUrl ?? undefined,
      });
      setRegisterStep("verify");
      setRegisterEmail(result.email);
      setResendCooldown(60);
    });
  }

  async function handleResend() {
    await runVoid(async () => {
      await resendRegistrationCode({ email: registerEmail });
      setResendCooldown(60);
      setInfo(t.codeResent);
    });
  }

  function resetRegistration() {
    setRegisterStep("form");
    setVerifyCode("");
    setResendCooldown(0);
    clearMessages();
  }

  return (
    <section className="panel auth">
      <div className="menu__badge">{t.badge}</div>
      <h1 className="title">{t.title}</h1>
      <p className="subtitle">{isInviteFlow ? t.inviteSubtitle : t.defaultSubtitle}</p>

      <div className="auth__tabs">
        {isInviteFlow && (
          <button
            type="button"
            className={mode === "guest" ? "chip chip--active" : "chip"}
            onClick={() => {
              setMode("guest");
              resetRegistration();
            }}
          >
            {t.tabGuest}
          </button>
        )}
        <button
          type="button"
          className={mode === "login" ? "chip chip--active" : "chip"}
          onClick={() => {
            setMode("login");
            resetRegistration();
          }}
        >
          {t.tabLogin}
        </button>
        <button
          type="button"
          className={mode === "register" ? "chip chip--active" : "chip"}
          onClick={() => {
            setMode("register");
            clearMessages();
          }}
        >
          {t.tabRegister}
        </button>
      </div>

      {mode === "guest" && isInviteFlow && (
        <form
          className="auth__form"
          onSubmit={(event) => {
            event.preventDefault();
            void run(() =>
              createGuestSession({
                avatarId: guestAvatarId,
                avatarDataUrl: guestAvatarDataUrl ?? undefined,
                roomId: inviteContext.roomId ?? undefined,
                inviteCode: inviteContext.inviteCode,
              })
            );
          }}
        >
          <AvatarGrid
            selectedAvatarId={guestAvatarId}
            customAvatarDataUrl={guestAvatarDataUrl}
            onSelectPreset={(avatarId) => {
              setGuestAvatarId(avatarId);
              setGuestAvatarDataUrl(null);
            }}
            onUploadCustomAvatar={(file) => applyCustomAvatar(file, setGuestAvatarDataUrl)}
            onClearCustomAvatar={() => setGuestAvatarDataUrl(null)}
            label={t.avatarLabel}
          />

          <button type="submit" className="btn btn--primary" disabled={isSubmitting}>
            {isSubmitting ? t.signingIn : t.continueAsGuest}
          </button>
        </form>
      )}

      {mode === "login" && (
        <form
          className="auth__form"
          onSubmit={(event) => {
            event.preventDefault();
            void run(() =>
              loginAccount({
                identifier,
                password: loginPassword,
              })
            );
          }}
        >
          <label className="auth__field">
            <span>{t.identifierLabel}</span>
            <input
              className="menu__input"
              value={identifier}
              onChange={(event) => setIdentifier(event.target.value)}
              placeholder="you@example.com или nickname"
              autoComplete="username"
              maxLength={authValidation.emailMax}
              required
            />
          </label>

          <label className="auth__field">
            <span>{t.passwordLabel}</span>
            <input
              type="password"
              className="menu__input"
              value={loginPassword}
              onChange={(event) => setLoginPassword(event.target.value)}
              placeholder="••••••••"
              autoComplete="current-password"
              minLength={authValidation.passwordMin}
              maxLength={authValidation.passwordMax}
              required
            />
          </label>

          <button type="submit" className="btn btn--primary" disabled={isSubmitting}>
            {isSubmitting ? t.signingIn : t.loginButton}
          </button>
        </form>
      )}

      {mode === "register" && registerStep === "form" && (
        <form
          className="auth__form"
          onSubmit={(event) => {
            event.preventDefault();
            void handleStartRegistration();
          }}
        >
          <label className="auth__field">
            <span>{t.emailLabel}</span>
            <input
              type="email"
              className="menu__input"
              value={registerEmail}
              onChange={(event) => setRegisterEmail(event.target.value)}
              placeholder="you@example.com"
              autoComplete="email"
              maxLength={authValidation.emailMax}
              required
            />
          </label>

          <label className="auth__field">
            <span>{t.nicknameLabel}</span>
            <input
              className="menu__input"
              value={registerNickname}
              onChange={(event) => setRegisterNickname(event.target.value)}
              placeholder="Например, Кэйта"
              autoComplete="nickname"
              minLength={authValidation.nicknameMin}
              maxLength={authValidation.nicknameMax}
              required
            />
          </label>

          <label className="auth__field">
            <span>{t.passwordLabel}</span>
            <input
              type="password"
              className="menu__input"
              value={registerPassword}
              onChange={(event) => setRegisterPassword(event.target.value)}
              placeholder="Минимум 6 символов"
              autoComplete="new-password"
              minLength={authValidation.passwordMin}
              maxLength={authValidation.passwordMax}
              required
            />
          </label>

          <div className="auth__suggest">
            <span className="menu__hint">{t.suggestAvatarHint}</span>
            <button
              type="button"
              className="chip"
              onClick={applySuggestedAvatar}
              disabled={!registerNickname.trim() && !registerEmail.trim()}
            >
              {t.applyButton}
            </button>
          </div>

          <AvatarGrid
            selectedAvatarId={registerAvatarId}
            customAvatarDataUrl={registerAvatarDataUrl}
            onSelectPreset={(avatarId) => {
              setRegisterAvatarId(avatarId);
              setRegisterAvatarDataUrl(null);
            }}
            onUploadCustomAvatar={(file) => applyCustomAvatar(file, setRegisterAvatarDataUrl)}
            onClearCustomAvatar={() => setRegisterAvatarDataUrl(null)}
            label={t.avatarLabel}
          />

          <button type="submit" className="btn btn--primary" disabled={isSubmitting}>
            {isSubmitting ? t.creating : t.createAccountButton}
          </button>
        </form>
      )}

      {mode === "register" && registerStep === "verify" && (
        <form
          className="auth__form"
          onSubmit={(event) => {
            event.preventDefault();
            void run(() =>
              verifyRegistration({ email: registerEmail, code: verifyCode })
            );
          }}
        >
          <h2 className="title" style={{ fontSize: 20 }}>{t.verifyTitle}</h2>
          <p className="subtitle">
            {interpolate(t.verifySubtitle, { email: registerEmail })}
          </p>

          <label className="auth__field">
            <span>{t.codeLabel}</span>
            <input
              className="menu__input"
              value={verifyCode}
              onChange={(event) =>
                setVerifyCode(event.target.value.replace(/\D/g, "").slice(0, 6))
              }
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="\d{6}"
              maxLength={6}
              placeholder="123456"
              required
            />
          </label>

          <div className="auth__actions" style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button
              type="submit"
              className="btn btn--primary"
              disabled={isSubmitting || verifyCode.length !== 6}
            >
              {isSubmitting ? t.verifying : t.verifyButton}
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => void handleResend()}
              disabled={isSubmitting || resendCooldown > 0}
            >
              {resendCooldown > 0
                ? interpolate(t.resendCooldown, { seconds: resendCooldown })
                : isSubmitting
                  ? t.resending
                  : t.resendButton}
            </button>
            <button
              type="button"
              className="btn btn--ghost"
              onClick={resetRegistration}
              disabled={isSubmitting}
            >
              {t.changeEmailButton}
            </button>
          </div>
        </form>
      )}

      {info && <div className="auth__info">{info}</div>}
      {error && <div className="auth__error">{error}</div>}
    </section>
  );
}

type AvatarGridProps = {
  selectedAvatarId: string;
  customAvatarDataUrl: string | null;
  onSelectPreset: (avatarId: string) => void;
  onUploadCustomAvatar: (file: File | null) => void | Promise<void>;
  onClearCustomAvatar: () => void;
  label: string;
};

function AvatarGrid({
  selectedAvatarId,
  customAvatarDataUrl,
  onSelectPreset,
  onUploadCustomAvatar,
  onClearCustomAvatar,
  label,
}: AvatarGridProps) {
  const t = i18n.auth;
  const avatarText = i18n.avatar;

  return (
    <div className="auth__avatars">
      <div className="menu__label">{label}</div>
      <div className="auth__avatar-grid">
        {AVATAR_IDS.map((avatarId) => (
          <button
            key={avatarId}
            type="button"
            className={
              !customAvatarDataUrl && selectedAvatarId === avatarId
                ? "auth__avatar auth__avatar--active"
                : "auth__avatar"
            }
            onClick={() => onSelectPreset(avatarId)}
            aria-label={interpolate(t.selectAvatarAria, { avatarId })}
          >
            <AvatarImage avatarId={avatarId} />
          </button>
        ))}
      </div>

      <div className="auth__avatar-upload">
        <label className="chip auth__upload-trigger">
          {avatarText.uploadButton}
          <input
            type="file"
            accept="image/*"
            className="auth__avatar-input"
            onChange={(event) => {
              void onUploadCustomAvatar(event.target.files?.[0] ?? null);
              event.currentTarget.value = "";
            }}
          />
        </label>
        <span className="menu__hint">
          {interpolate(avatarText.uploadLimit, { maxKb: avatarUploadLimitKb })}
        </span>
      </div>

      {customAvatarDataUrl && (
        <div className="auth__custom-avatar">
          <AvatarImage avatarId={customAvatarDataUrl} />
          <div className="auth__custom-avatar-meta">
            <span>{avatarText.customInUse}</span>
            <button type="button" className="chip" onClick={onClearCustomAvatar}>
              {avatarText.removeCustom}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
