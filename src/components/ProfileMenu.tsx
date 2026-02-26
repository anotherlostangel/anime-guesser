import { useEffect, useMemo, useRef, useState } from "react";
import {
  updateProfileAvatar,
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
};

type AvatarDraft = {
  selectedAvatarId: string;
  customAvatarDataUrl: string | null;
};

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

export default function ProfileMenu({ user, onUpdated }: ProfileMenuProps) {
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

  useEffect(() => {
    const draft = createDraftFromAvatarId(user.avatarId);
    setSelectedAvatarId(draft.selectedAvatarId);
    setCustomAvatarDataUrl(draft.customAvatarDataUrl);
  }, [user.avatarId]);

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
        <section className="profile-menu__panel">
          <div className="profile-menu__header">
            <strong>{t.title}</strong>
            <button type="button" className="chip" onClick={() => setIsOpen(false)}>
              {common.cancel}
            </button>
          </div>

          <div className="profile-menu__current">
            <span className="menu__label">{t.currentAvatarLabel}</span>
            <AvatarImage className="profile-menu__preview" avatarId={draftAvatarValue} />
          </div>

          <div className="menu__label">{t.editAvatarLabel}</div>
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

          {error && <div className="auth__error">{error}</div>}
          {info && <div className="profile-menu__info">{info}</div>}

          <div className="profile-menu__actions">
            <button
              type="button"
              className="btn btn--ghost"
              onClick={() => setIsOpen(false)}
              disabled={isSaving}
            >
              {common.cancel}
            </button>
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
      )}
    </div>
  );
}
