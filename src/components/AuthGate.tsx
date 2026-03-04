import { useEffect, useMemo, useState } from "react";
import {
  authValidation,
  createGuestSession,
  loginAccount,
  registerAccount,
  suggestAvatarForLogin,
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

  const [registerLogin, setRegisterLogin] = useState("");
  const [registerPassword, setRegisterPassword] = useState("");
  const [registerAvatarId, setRegisterAvatarId] = useState<string>(AVATAR_IDS[1]);
  const [registerAvatarDataUrl, setRegisterAvatarDataUrl] = useState<string | null>(
    null
  );

  const [loginValue, setLoginValue] = useState("");
  const [loginPassword, setLoginPassword] = useState("");

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const registerSuggestedAvatar = useMemo(
    () => suggestAvatarForLogin(registerLogin),
    [registerLogin]
  );

  useEffect(() => {
    if (!isInviteFlow && mode === "guest") {
      setMode("login");
    }
  }, [isInviteFlow, mode]);

  async function run(action: () => Promise<AuthSession>) {
    setIsSubmitting(true);
    setError(null);
    try {
      const session = await action();
      onAuthenticated(session);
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

  async function handleGuestAvatarUpload(file: File | null): Promise<void> {
    await applyCustomAvatar(file, setGuestAvatarDataUrl);
  }

  async function handleRegisterAvatarUpload(file: File | null): Promise<void> {
    await applyCustomAvatar(file, setRegisterAvatarDataUrl);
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
            onClick={() => setMode("guest")}
          >
            {t.tabGuest}
          </button>
        )}
        <button
          type="button"
          className={mode === "login" ? "chip chip--active" : "chip"}
          onClick={() => setMode("login")}
        >
          {t.tabLogin}
        </button>
        <button
          type="button"
          className={mode === "register" ? "chip chip--active" : "chip"}
          onClick={() => setMode("register")}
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
            onUploadCustomAvatar={handleGuestAvatarUpload}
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
                login: loginValue,
                password: loginPassword,
              })
            );
          }}
        >
          <label className="auth__field">
            <span>{t.loginLabel}</span>
            <input
              className="menu__input"
              value={loginValue}
              onChange={(event) => setLoginValue(event.target.value)}
              placeholder="aqoshy"
              autoComplete="username"
              minLength={authValidation.loginMin}
              maxLength={authValidation.loginMax}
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

      {mode === "register" && (
        <form
          className="auth__form"
          onSubmit={(event) => {
            event.preventDefault();
            void run(() =>
              registerAccount({
                login: registerLogin,
                password: registerPassword,
                avatarId: registerAvatarId,
                avatarDataUrl: registerAvatarDataUrl ?? undefined,
              })
            );
          }}
        >
          <label className="auth__field">
            <span>{t.loginLabel}</span>
            <input
              className="menu__input"
              value={registerLogin}
              onChange={(event) => setRegisterLogin(event.target.value)}
              placeholder="new_user"
              autoComplete="username"
              minLength={authValidation.loginMin}
              maxLength={authValidation.loginMax}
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
              disabled={!registerLogin.trim()}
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
            onUploadCustomAvatar={handleRegisterAvatarUpload}
            onClearCustomAvatar={() => setRegisterAvatarDataUrl(null)}
            label={t.avatarLabel}
          />

          <button type="submit" className="btn btn--primary" disabled={isSubmitting}>
            {isSubmitting ? t.creating : t.createAccountButton}
          </button>
        </form>
      )}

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
