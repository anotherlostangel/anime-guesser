export type AppRoute = "/" | "/game/frame" | "/game/opening" | "/tier-list";

const KNOWN_ROUTES: AppRoute[] = ["/", "/game/frame", "/game/opening", "/tier-list"];

export function normalizeRoute(path: string | null | undefined): AppRoute {
  if (!path || path === "/") return "/";
  const clean = path.length > 1 ? path.replace(/\/+$/, "") : path;
  return (KNOWN_ROUTES.includes(clean as AppRoute) ? clean : "/") as AppRoute;
}

