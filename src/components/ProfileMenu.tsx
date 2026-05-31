import { useEffect, useMemo, useRef, useState } from "react";
import {
  authValidation,
  startPasswordChange,
  updateProfileAvatar,
  updateProfileNickname,
  verifyPasswordChange,
  type AuthUser,
} from "../lib/auth";
import {
  avatarUploadLimitKb,
  readAvatarFileAsDataUrl,
  validateAvatarUploadFile,
} from "../lib/avatar-upload";
import { AVATAR_IDS, isAvatarId, isCustomAvatarDataUrl } from "../lib/avatars";
import { i18n, interpolate } from "../lib/i18n";
import AvatarImage from "./AvatarImage";

type ProfileMenuProps = {
  user: AuthUser;
  onUpdated: (user: AuthUser) => void;
  onOpenAdmin?: () => void;
};

type AvatarDraft = {
  selectedAvatarId: string;
  customAvatarDataUrl: string | null;
};

// "alex@example.com" → "a***x@example.com"; короткий локал — "a***@".
function maskEmail(email: string | null | undefined): string {
  if (!email) return "";
  const at = email.indexOf("@");
  if (at < 0) return email;
  const local = email.slice(0, at);
  const domain = email.slice(at);
  if (local.length <= 2) return `${local[0] ?? "*"}***${domain}`;
  return `${local[0]}***${local[local.length - 1]}${domain}`;
}

function createDraftFromAvatarId(avatarId: string): AvatarDraft {
  if (isCustomAvatarDataUrl(avatarId)) {
    return {
      selectedAvatarId: AVATAR_IDS[0],
      customAvatarDataUrl: avatarId,
    };
  }

  return {
    selectedAvatarId: isAvatarId(avatarId) ? avatarId : AVATAR_IDS[0],
    customAvatarDataUrl: null,
  };
}

export default function ProfileMenu({ user, onUpdated, onOpenAdmin }: ProfileMenuProps) {
  const t = i18n.profile;
  const common = i18n.common;
  const avatarText = i18n.avatar;
  const authText = i18n.auth;

  const [isOpen, setIsOpen] = useState(false);
  const [selectedAvatarId, setSelectedAvatarId] = useState<string>(AVATAR_IDS[0]);
  const [customAvatarDataUrl, setCustomAvatarDataUrl] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  const rootRef = useRef<HTMLDivElement | null>(null);

  const [nicknameDraft, setNicknameDraft] = useState(user.nickname);
  const [nicknameSaving, setNicknameSaving] = useState(false);

  type PasswordStep = "idle" | "code-sent";
  const [passwordStep, setPasswordStep] = useState<PasswordStep>("idle");
  const [passwordStarting, setPasswordStarting] = useState(false);
  const [passwordVerifying, setPasswordVerifying] = useState(false);
  const [passwordCode, setPasswordCode] = useState("");
  const [passwordNew, setPasswordNew] = useState("");
  const [passwordCodeEmail, setPasswordCodeEmail] = useState<string | null>(null);

  useEffect(() => {
    const draft = createDraftFromAvatarId(user.avatarId);
    setSelectedAvatarId(draft.selectedAvatarId);
    setCustomAvatarDataUrl(draft.customAvatarDataUrl);
    setNicknameDraft(user.nickname);
  }, [user.avatarId, user.nickname]);

  useEffect(() => {
    if (!isOpen) return;

    const handlePointerDown = (event: MouseEvent) => {
      if (!rootRef.current) return;
      if (rootRef.current.contains(event.target as Node)) return;
      setIsOpen(false);
    };

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setIsOpen(false);
    };

    window.addEventListener("mousedown", handlePointerDown);
    window.addEventListener("keydown", handleEscape);
    return () => {
      window.removeEventListener("mousedown", handlePointerDown);
      window.removeEventListener("keydown", handleEscape);
    };
  }, [isOpen]);

  const currentAvatarValue = useMemo(() => {
    if (isCustomAvatarDataUrl(user.avatarId)) return user.avatarId;
    if (isAvatarId(user.avatarId)) return user.avatarId;
    return AVATAR_IDS[0];
  }, [user.avatarId]);

  const draftAvatarValue = customAvatarDataUrl ?? selectedAvatarId;
  const hasChanges = draftAvatarValue !== currentAvatarValue;

  function toggleOpen() {
    if (isOpen) {
      setIsOpen(false);
      return;
    }

    const draft = createDraftFromAvatarId(user.avatarId);
    setSelectedAvatarId(draft.selectedAvatarId);
    setCustomAvatarDataUrl(draft.customAvatarDataUrl);
    setError(null);
    setInfo(null);
    setIsOpen(true);
  }

  async function handleUploadCustomAvatar(file: File | null): Promise<void> {
    if (!file) return;
    const validationError = validateAvatarUploadFile(file);
    if (validationError) {
      setError(validationError);
      return;
    }

    try {
      const dataUrl = await readAvatarFileAsDataUrl(file);
      setCustomAvatarDataUrl(dataUrl);
      setError(null);
      setInfo(null);
    } catch {
      setError(avatarText.fileReadError);
    }
  }

  async function handleSave(): Promise<void> {
    if (!hasChanges) {
      setInfo(t.noChanges);
      setError(null);
      return;
    }

    setIsSaving(true);
    setError(null);
    setInfo(null);
    try {
      const updatedUser = await updateProfileAvatar({
        avatarId: selectedAvatarId,
        avatarDataUrl: customAvatarDataUrl ?? undefined,
      });
      onUpdated(updatedUser);
      setInfo(t.updated);
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : String(saveError));
    } finally {
      setIsSaving(false);
    }
  }

  const isVerifiedAccount = !user.isGuest;

  async function handleNicknameSave(): Promise<void> {
    const trimmed = nicknameDraft.trim();
    if (trimmed === user.nickname) {
      setInfo(t.noChanges);
      setError(null);
      return;
    }
    setNicknameSaving(true);
    setError(null);
    setInfo(null);
    try {
      const updatedUser = await updateProfileNickname({ nickname: trimmed });
      onUpdated(updatedUser);
      setInfo(t.nicknameUpdated);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setNicknameSaving(false);
    }
  }

  async function handlePasswordStart(): Promise<void> {
    setPasswordStarting(true);
    setError(null);
    setInfo(null);
    try {
      const result = await startPasswordChange();
      setPasswordCodeEmail(result.email);
      setPasswordStep("code-sent");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setPasswordStarting(false);
    }
  }

  async function handlePasswordVerify(): Promise<void> {
    setPasswordVerifying(true);
    setError(null);
    setInfo(null);
    try {
      await verifyPasswordChange({ code: passwordCode, newPassword: passwordNew });
      setPasswordStep("idle");
      setPasswordCode("");
      setPasswordNew("");
      setPasswordCodeEmail(null);
      setInfo(t.passwordUpdated);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setPasswordVerifying(false);
    }
  }

  function cancelPasswordChange() {
    setPasswordStep("idle");
    setPasswordCode("");
    setPasswordNew("");
    setPasswordCodeEmail(null);
    setError(null);
  }

  return (
    <div className="profile-menu" ref={rootRef}>
      <button
        type="button"
        className="btn btn--ghost"
        aria-expanded={isOpen}
        onClick={toggleOpen}
      >
        {t.openMenu}
      </button>

      {isOpen && (
        <div
          className="profile-modal__overlay"
          onClick={(event) => {
            if (event.target === event.currentTarget) setIsOpen(false);
          }}
          role="presentation"
        >
          <section
            className="profile-modal"
            role="dialog"
            aria-modal="true"
            aria-label={t.title}
          >
            <header className="profile-modal__header">
              <strong className="profile-modal__title">{t.title}</strong>
              <button
                type="button"
                className="profile-modal__close"
                onClick={() => setIsOpen(false)}
                aria-label={common.cancel}
              >
                ×
              </button>
            </header>

            <div className="profile-modal__body">
              <aside className="profile-modal__sidebar">
                <AvatarImage
                  className="profile-modal__avatar-preview"
                  avatarId={draftAvatarValue}
                />
                <div className="profile-modal__identity">
                  <div className="profile-modal__nickname">{user.nickname}</div>
                  {user.email && (
                    <div className="profile-modal__email">{maskEmail(user.email)}</div>
                  )}
                  {user.isGuest && (
                    <div className="profile-modal__guest-badge">Гостевой аккаунт</div>
                  )}
                </div>

                {user.isAdmin && onOpenAdmin && (
                  <button
                    type="button"
                    className="btn profile-modal__admin-btn"
                    onClick={() => {
                      setIsOpen(false);
                      onOpenAdmin();
                    }}
                  >
                    Админ-панель
                  </button>
                )}
              </aside>

              <div className="profile-modal__content">
                <section className="profile-modal__section">
                  <h3 className="profile-modal__section-title">{t.editAvatarLabel}</h3>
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
                        onClick={() => {
                          setSelectedAvatarId(avatarId);
                          setCustomAvatarDataUrl(null);
                          setInfo(null);
                        }}
                        aria-label={interpolate(authText.selectAvatarAria, { avatarId })}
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
                          void handleUploadCustomAvatar(event.target.files?.[0] ?? null);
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
                        <button
                          type="button"
                          className="chip"
                          onClick={() => {
                            setCustomAvatarDataUrl(null);
                            setInfo(null);
                          }}
                        >
                          {avatarText.removeCustom}
                        </button>
                      </div>
                    </div>
                  )}

                  <div className="profile-modal__section-actions">
                    <button
                      type="button"
                      className="btn btn--primary"
                      onClick={() => void handleSave()}
                      disabled={isSaving || !hasChanges}
                    >
                      {isSaving ? t.saving : t.saveButton}
                    </button>
                  </div>
                </section>

                {isVerifiedAccount && (
                  <>
                    <section className="profile-modal__section">
                      <h3 className="profile-modal__section-title">
                        {t.nicknameSectionTitle}
                      </h3>
                      <label className="auth__field">
                        <span>{t.nicknameLabel}</span>
                        <input
                          className="menu__input"
                          value={nicknameDraft}
                          onChange={(event) => setNicknameDraft(event.target.value)}
                          minLength={authValidation.nicknameMin}
                          maxLength={authValidation.nicknameMax}
                        />
                      </label>
                      <div className="profile-modal__section-actions">
                        <button
                          type="button"
                          className="btn"
                          onClick={() => void handleNicknameSave()}
                          disabled={
                            nicknameSaving || nicknameDraft.trim() === user.nickname
                          }
                        >
                          {nicknameSaving ? t.saving : t.nicknameSaveButton}
                        </button>
                      </div>
                    </section>

                    <section className="profile-modal__section">
                      <h3 className="profile-modal__section-title">
                        {t.passwordSectionTitle}
                      </h3>
                      {passwordStep === "idle" && (
                        <>
                          <p className="menu__hint">
                            {interpolate(t.passwordSectionHint, {
                              email: maskEmail(user.email),
                            })}
                          </p>
                          <div className="profile-modal__section-actions">
                            <button
                              type="button"
                              className="btn"
                              onClick={() => void handlePasswordStart()}
                              disabled={passwordStarting}
                            >
                              {passwordStarting
                                ? t.passwordStarting
                                : t.passwordStartButton}
                            </button>
                          </div>
                        </>
                      )}
                      {passwordStep === "code-sent" && (
                        <>
                          <p className="menu__hint">
                            {interpolate(t.passwordSectionHint, {
                              email: maskEmail(passwordCodeEmail ?? user.email),
                            })}
                          </p>
                          <label className="auth__field">
                            <span>{t.passwordCodeLabel}</span>
                            <input
                              className="menu__input"
                              value={passwordCode}
                              onChange={(event) =>
                                setPasswordCode(
                                  event.target.value.replace(/\D/g, "").slice(0, 6)
                                )
                              }
                              inputMode="numeric"
                              autoComplete="one-time-code"
                              pattern="\d{6}"
                              maxLength={6}
                              placeholder="123456"
                            />
                          </label>
                          <label className="auth__field">
                            <span>{t.passwordNewLabel}</span>
                            <input
                              type="password"
                              className="menu__input"
                              value={passwordNew}
                              onChange={(event) => setPasswordNew(event.target.value)}
                              minLength={authValidation.passwordMin}
                              maxLength={authValidation.passwordMax}
                              autoComplete="new-password"
                            />
                          </label>
                          <div className="profile-modal__section-actions">
                            <button
                              type="button"
                              className="btn btn--primary"
                              onClick={() => void handlePasswordVerify()}
                              disabled={
                                passwordVerifying ||
                                passwordCode.length !== 6 ||
                                passwordNew.length < authValidation.passwordMin
                              }
                            >
                              {passwordVerifying
                                ? t.passwordVerifying
                                : t.passwordVerifyButton}
                            </button>
                            <button
                              type="button"
                              className="btn btn--ghost"
                              onClick={cancelPasswordChange}
                              disabled={passwordVerifying}
                            >
                              {t.passwordCancelButton}
                            </button>
                          </div>
                        </>
                      )}
                    </section>
                  </>
                )}

                {error && <div className="auth__error">{error}</div>}
                {info && <div className="profile-menu__info">{info}</div>}
              </div>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
