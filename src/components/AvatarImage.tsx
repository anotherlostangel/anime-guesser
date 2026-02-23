import { useEffect, useMemo, useState } from "react";
import { getAvatarCandidatePaths, rememberAvatarPath } from "../lib/avatars";

type AvatarImageProps = {
  avatarId: string;
  alt?: string;
  className?: string;
  loading?: "eager" | "lazy";
};

export default function AvatarImage({
  avatarId,
  alt = "",
  className,
  loading = "lazy",
}: AvatarImageProps) {
  const candidatePaths = useMemo(
    () => getAvatarCandidatePaths(avatarId),
    [avatarId]
  );
  const [candidateIndex, setCandidateIndex] = useState(0);

  useEffect(() => {
    setCandidateIndex(0);
  }, [avatarId]);

  const src =
    candidatePaths[Math.min(candidateIndex, candidatePaths.length - 1)] ??
    candidatePaths[0];

  return (
    <img
      className={className}
      src={src}
      alt={alt}
      loading={loading}
      onLoad={(event) => {
        const resolvedPath =
          event.currentTarget.currentSrc || event.currentTarget.src;
        rememberAvatarPath(avatarId, resolvedPath);
      }}
      onError={
        candidateIndex < candidatePaths.length - 1
          ? () => setCandidateIndex((index) => index + 1)
          : undefined
      }
    />
  );
}
