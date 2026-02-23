import { useEffect, useMemo, useState } from "react";
import {
  authValidation,
  createGuestSession,
  loginAccount,
  registerAccount,
  suggestAvatarForLogin,
  type AuthSession,
} from "../lib/auth";
import { AVATAR_IDS } from "../lib/avatars";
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
  const inviteContext = useMemo<InviteContext | null>(() => {
    if (typeof window === "undefined") return null;
    return parseInviteFromSearch(window.location.search);
  }, []);

  const isInviteFlow = inviteContext !== null;

  const [mode, setMode] = useState<AuthMode>("login");
  const [guestAvatarId, setGuestAvatarId] = useState<string>(AVATAR_IDS[0]);

  const [registerLogin, setRegisterLogin] = useState("");
  const [registerPassword, setRegisterPassword] = useState("");
  const [registerAvatarId, setRegisterAvatarId] = useState<string>(AVATAR_IDS[1]);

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
  }

  return (
    <section className="panel auth">
      <div className="menu__badge">Account</div>
      <h1 className="title">Sign in</h1>
      <p className="subtitle">
        {isInviteFlow
          ? "You opened an invite link. Sign in with account or continue as guest."
          : "Sign in or create an account with login and password."}
      </p>

      <div className="auth__tabs">
        {isInviteFlow && (
          <button
            type="button"
            className={mode === "guest" ? "chip chip--active" : "chip"}
            onClick={() => setMode("guest")}
          >
            Guest
          </button>
        )}
        <button
          type="button"
          className={mode === "login" ? "chip chip--active" : "chip"}
          onClick={() => setMode("login")}
        >
          Login
        </button>
        <button
          type="button"
          className={mode === "register" ? "chip chip--active" : "chip"}
          onClick={() => setMode("register")}
        >
          Register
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
                roomId: inviteContext.roomId ?? undefined,
                inviteCode: inviteContext.inviteCode,
              })
            );
          }}
        >
          <AvatarGrid
            selectedAvatarId={guestAvatarId}
            onSelect={setGuestAvatarId}
            label="Choose avatar"
          />

          <button type="submit" className="btn btn--primary" disabled={isSubmitting}>
            {isSubmitting ? "Signing in..." : "Continue as guest"}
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
            <span>Login</span>
            <input
              className="menu__input"
              value={loginValue}
              onChange={(event) => setLoginValue(event.target.value)}
              minLength={authValidation.loginMin}
              maxLength={authValidation.loginMax}
              required
            />
          </label>

          <label className="auth__field">
            <span>Password</span>
            <input
              type="password"
              className="menu__input"
              value={loginPassword}
              onChange={(event) => setLoginPassword(event.target.value)}
              minLength={authValidation.passwordMin}
              maxLength={authValidation.passwordMax}
              required
            />
          </label>

          <button type="submit" className="btn btn--primary" disabled={isSubmitting}>
            {isSubmitting ? "Signing in..." : "Login"}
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
              })
            );
          }}
        >
          <label className="auth__field">
            <span>Login</span>
            <input
              className="menu__input"
              value={registerLogin}
              onChange={(event) => setRegisterLogin(event.target.value)}
              minLength={authValidation.loginMin}
              maxLength={authValidation.loginMax}
              required
            />
          </label>

          <label className="auth__field">
            <span>Password</span>
            <input
              type="password"
              className="menu__input"
              value={registerPassword}
              onChange={(event) => setRegisterPassword(event.target.value)}
              minLength={authValidation.passwordMin}
              maxLength={authValidation.passwordMax}
              required
            />
          </label>

          <div className="auth__suggest">
            <span className="menu__hint">Pick avatar from login</span>
            <button
              type="button"
              className="chip"
              onClick={applySuggestedAvatar}
              disabled={!registerLogin.trim()}
            >
              Apply
            </button>
          </div>

          <AvatarGrid
            selectedAvatarId={registerAvatarId}
            onSelect={setRegisterAvatarId}
            label="Choose avatar"
          />

          <button type="submit" className="btn btn--primary" disabled={isSubmitting}>
            {isSubmitting ? "Creating..." : "Create account"}
          </button>
        </form>
      )}

      {error && <div className="auth__error">{error}</div>}
    </section>
  );
}

type AvatarGridProps = {
  selectedAvatarId: string;
  onSelect: (avatarId: string) => void;
  label: string;
};

function AvatarGrid({ selectedAvatarId, onSelect, label }: AvatarGridProps) {
  return (
    <div className="auth__avatars">
      <div className="menu__label">{label}</div>
      <div className="auth__avatar-grid">
        {AVATAR_IDS.map((avatarId) => (
          <button
            key={avatarId}
            type="button"
            className={
              selectedAvatarId === avatarId
                ? "auth__avatar auth__avatar--active"
                : "auth__avatar"
            }
            onClick={() => onSelect(avatarId)}
            aria-label={`Select avatar ${avatarId}`}
          >
            <AvatarImage avatarId={avatarId} />
          </button>
        ))}
      </div>
    </div>
  );
}
