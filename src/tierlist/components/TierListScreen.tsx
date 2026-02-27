import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  closestCenter,
  closestCorners,
  DndContext,
  DragOverlay,
  MeasuringStrategy,
  PointerSensor,
  type CollisionDetection,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
  getFirstCollision,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import type { Candidate, TierState } from "../types";
import { saveAutosave } from "../lib/autosave";
import { createDefaultTiers, getUniqueTierColor } from "../lib/defaultTiers";
import { exportToJson } from "../lib/exportToJson";
import { exportToPng } from "../lib/exportToPng";
import { createId } from "../lib/id";
import { copy } from "../lib/i18n";
import { SizeToggle } from "./SizeToggle";
import { ThumbnailCard } from "./ThumbnailCard";
import { TierOverlay } from "./TierOverlay";
import { TierRow } from "./TierRow";
import { UnrankedSection } from "./UnrankedSection";

type TierListScreenProps = {
  candidates: Candidate[];
  onReset: () => void;
  initialState?: TierState | null;
  sessionId?: string | null;
};

const UNRANKED_CONTAINER = "container-unranked";
const UNRANKED_VISIBLE_STEP = 180;

function getTierContainerId(tierId: string) {
  return `container-${tierId}`;
}

export function TierListScreen({
  candidates,
  onReset,
  initialState,
  sessionId,
}: TierListScreenProps) {
  const [tierState, setTierState] = useState<TierState>(() => {
    const baseState: TierState = initialState ?? {
      tiers: createDefaultTiers(),
      unrankedIds: candidates.map((candidate) => candidate.id),
    };
    const candidateIds = new Set(candidates.map((candidate) => candidate.id));
    const sanitizedTiers = baseState.tiers.map((tier) => ({
      ...tier,
      itemIds: tier.itemIds.filter((id) => candidateIds.has(id)),
    }));
    const assigned = new Set<string>();
    for (const tier of sanitizedTiers) {
      for (const id of tier.itemIds) {
        assigned.add(id);
      }
    }
    const sanitizedUnranked = baseState.unrankedIds.filter(
      (id) => candidateIds.has(id) && !assigned.has(id)
    );
    const missingIds = candidates
      .map((candidate) => candidate.id)
      .filter((id) => !assigned.has(id) && !sanitizedUnranked.includes(id));

    return {
      tiers: sanitizedTiers,
      unrankedIds: [...sanitizedUnranked, ...missingIds],
    };
  });
  const [candidateList, setCandidateList] = useState<Candidate[]>(() => candidates);
  const [sizeMode, setSizeMode] = useState<"comfortable" | "compact">("comfortable");
  const [exportMode, setExportMode] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [activeItemId, setActiveItemId] = useState<string | null>(null);
  const [activeTierId, setActiveTierId] = useState<string | null>(null);
  const [visibleUnrankedCount, setVisibleUnrankedCount] = useState<number>(
    UNRANKED_VISIBLE_STEP
  );

  const exportRef = useRef<HTMLDivElement | null>(null);
  const autosaveTimeoutRef = useRef<number | null>(null);
  const dragSnapshotRef = useRef<TierState | null>(null);
  const lastOverIdRef = useRef<string | null>(null);
  const recentlyMovedToNewContainerRef = useRef(false);

  const canAutoScroll = useCallback((element: Element) => {
    if (element.getAttribute("data-dnd-scroll") === "cards") {
      return false;
    }
    const scrollingElement = document.scrollingElement;
    if (scrollingElement && element === scrollingElement) {
      return true;
    }
    return element === document.documentElement || element === document.body;
  }, []);

  const autoScrollOptions = useMemo(
    () => ({
      enabled: true,
      canScroll: canAutoScroll,
    }),
    [canAutoScroll]
  );

  const candidatesById = useMemo(() => {
    return Object.fromEntries(candidateList.map((candidate) => [candidate.id, candidate]));
  }, [candidateList]);

  useEffect(() => {
    if (autosaveTimeoutRef.current) {
      window.clearTimeout(autosaveTimeoutRef.current);
      autosaveTimeoutRef.current = null;
    }
    if (activeItemId || activeTierId) {
      return;
    }
    autosaveTimeoutRef.current = window.setTimeout(() => {
      saveAutosave(
        {
          version: 1,
          savedAt: new Date().toISOString(),
          candidates: candidateList,
          tierState,
        },
        sessionId
      );
      autosaveTimeoutRef.current = null;
    }, 300);

    return () => {
      if (autosaveTimeoutRef.current) {
        window.clearTimeout(autosaveTimeoutRef.current);
        autosaveTimeoutRef.current = null;
      }
    };
  }, [activeItemId, activeTierId, candidateList, sessionId, tierState]);

  useEffect(() => {
    if (!recentlyMovedToNewContainerRef.current) {
      return;
    }
    const frame = window.requestAnimationFrame(() => {
      recentlyMovedToNewContainerRef.current = false;
    });
    return () => window.cancelAnimationFrame(frame);
  }, [tierState]);

  useEffect(() => {
    setVisibleUnrankedCount((prev) => {
      if (tierState.unrankedIds.length <= 0) return 0;
      const target = Math.max(prev, UNRANKED_VISIBLE_STEP);
      return Math.min(target, tierState.unrankedIds.length);
    });
  }, [tierState.unrankedIds.length]);

  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { distance: 2 },
    })
  );

  const findContainerId = useCallback((id: string, state: TierState) => {
    if (id === UNRANKED_CONTAINER) {
      return UNRANKED_CONTAINER;
    }
    if (id.startsWith("container-")) {
      return id;
    }
    const tierMatch = state.tiers.find((entry) => entry.id === id);
    if (tierMatch) {
      return getTierContainerId(tierMatch.id);
    }
    if (state.unrankedIds.includes(id)) {
      return UNRANKED_CONTAINER;
    }
    const tier = state.tiers.find((entry) => entry.itemIds.includes(id));
    return tier ? getTierContainerId(tier.id) : null;
  }, []);

  const getItemsForContainer = useCallback((state: TierState, containerId: string) => {
    if (containerId === UNRANKED_CONTAINER) {
      return state.unrankedIds;
    }
    const tier = state.tiers.find((entry) => getTierContainerId(entry.id) === containerId);
    return tier?.itemIds ?? [];
  }, []);

  const setItemsForContainer = useCallback(
    (state: TierState, containerId: string, items: string[]) => {
      if (containerId === UNRANKED_CONTAINER) {
        return { ...state, unrankedIds: items };
      }
      return {
        ...state,
        tiers: state.tiers.map((tier) =>
          getTierContainerId(tier.id) === containerId ? { ...tier, itemIds: items } : tier
        ),
      };
    },
    []
  );

  const collisionDetection: CollisionDetection = useCallback(
    (args) => {
      const activeType = args.active?.data?.current?.type;
      if (activeType !== "item") {
        return closestCorners(args);
      }

      const activeId = String(args.active.id);
      const containerDroppables = args.droppableContainers.filter((container) => {
        const id = String(container.id);
        return id.startsWith("container-");
      });

      const containerCollisions = closestCenter({
        ...args,
        droppableContainers: containerDroppables,
      });
      const overContainerId = getFirstCollision(containerCollisions)?.id
        ? String(getFirstCollision(containerCollisions)?.id)
        : null;

      if (!overContainerId) {
        if (recentlyMovedToNewContainerRef.current) {
          lastOverIdRef.current = activeId;
        }
        return lastOverIdRef.current ? [{ id: lastOverIdRef.current }] : [];
      }

      const overItems = new Set(getItemsForContainer(tierState, overContainerId));
      if (overContainerId === UNRANKED_CONTAINER && overItems.size > 180) {
        lastOverIdRef.current = overContainerId;
        return [{ id: overContainerId }];
      }

      const itemDroppables = args.droppableContainers.filter((container) =>
        overItems.has(String(container.id))
      );
      const itemCollisions = closestCenter({
        ...args,
        droppableContainers: itemDroppables,
      });
      const overItemId = getFirstCollision(itemCollisions)?.id
        ? String(getFirstCollision(itemCollisions)?.id)
        : null;

      const resolvedId = overItemId ?? overContainerId;
      lastOverIdRef.current = resolvedId;
      return [{ id: resolvedId }];
    },
    [getItemsForContainer, tierState]
  );

  const handleDragStart = (event: DragStartEvent) => {
    const type = event.active.data.current?.type;
    if (type === "item") {
      dragSnapshotRef.current = tierState;
      lastOverIdRef.current = null;
      recentlyMovedToNewContainerRef.current = false;
      setActiveItemId(String(event.active.id));
      return;
    }
    if (type === "tier") {
      lastOverIdRef.current = null;
      recentlyMovedToNewContainerRef.current = false;
      setActiveTierId(String(event.active.id));
    }
  };

  const handleDragOver = (event: DragOverEvent) => {
    const type = event.active.data.current?.type;
    if (type !== "item" || !event.over) {
      return;
    }
    lastOverIdRef.current = String(event.over.id);
  };

  const handleDragEnd = (event: DragEndEvent) => {
    const type = event.active.data.current?.type;
    if (!event.over) {
      if (type === "item" && dragSnapshotRef.current) {
        setTierState(dragSnapshotRef.current);
      }
      dragSnapshotRef.current = null;
      lastOverIdRef.current = null;
      recentlyMovedToNewContainerRef.current = false;
      setActiveItemId(null);
      setActiveTierId(null);
      return;
    }

    if (type === "tier") {
      const activeId = String(event.active.id);
      const overId = String(event.over.id);
      if (activeId === overId) {
        setActiveTierId(null);
        return;
      }
      setTierState((prev) => {
        const oldIndex = prev.tiers.findIndex((tier) => tier.id === activeId);
        const newIndex = prev.tiers.findIndex((tier) => tier.id === overId);
        if (oldIndex === -1 || newIndex === -1) {
          return prev;
        }
        return { ...prev, tiers: arrayMove(prev.tiers, oldIndex, newIndex) };
      });
      setActiveTierId(null);
      lastOverIdRef.current = null;
      recentlyMovedToNewContainerRef.current = false;
      dragSnapshotRef.current = null;
      return;
    }

    if (type === "item") {
      const activeId = String(event.active.id);
      const overId = String(event.over.id);
      setTierState((prev) => {
        const activeContainer = findContainerId(activeId, prev);
        const overContainer = findContainerId(overId, prev);
        if (!activeContainer || !overContainer) {
          return prev;
        }
        if (activeContainer !== overContainer) {
          const activeItems = getItemsForContainer(prev, activeContainer);
          const overItems = getItemsForContainer(prev, overContainer);
          const activeIndex = activeItems.indexOf(activeId);
          if (activeIndex === -1) {
            return prev;
          }
          const overIndex = overItems.indexOf(overId);
          const insertIndex =
            overId === overContainer || overIndex === -1 ? overItems.length : overIndex;
          const nextActiveItems = activeItems.filter((id) => id !== activeId);
          const nextOverItems = [...overItems];
          nextOverItems.splice(insertIndex, 0, activeId);
          let nextState = setItemsForContainer(prev, activeContainer, nextActiveItems);
          nextState = setItemsForContainer(nextState, overContainer, nextOverItems);
          return nextState;
        }
        const activeItems = getItemsForContainer(prev, activeContainer);
        const overItems = getItemsForContainer(prev, overContainer);

        const oldIndex = activeItems.indexOf(activeId);
        const overIsContainer = overId === overContainer;
        const newIndex = overIsContainer ? overItems.length - 1 : overItems.indexOf(overId);
        if (oldIndex === -1 || newIndex === -1 || oldIndex === newIndex) {
          return prev;
        }
        const sorted = arrayMove(activeItems, oldIndex, newIndex);
        return setItemsForContainer(prev, activeContainer, sorted);
      });
      setActiveItemId(null);
      lastOverIdRef.current = null;
      recentlyMovedToNewContainerRef.current = false;
      dragSnapshotRef.current = null;
    }
  };

  const handleDragCancel = () => {
    if (dragSnapshotRef.current) {
      setTierState(dragSnapshotRef.current);
    }
    dragSnapshotRef.current = null;
    lastOverIdRef.current = null;
    recentlyMovedToNewContainerRef.current = false;
    setActiveItemId(null);
    setActiveTierId(null);
  };

  const handleAddTier = () => {
    setTierState((prev) => ({
      ...prev,
      tiers: [
        ...prev.tiers,
        {
          id: createId("t"),
          name: "New",
          color: getUniqueTierColor(prev.tiers.map((tier) => tier.color)),
          itemIds: [],
        },
      ],
    }));
  };

  const handleRenameTier = (tierId: string, name: string) => {
    setTierState((prev) => ({
      ...prev,
      tiers: prev.tiers.map((tier) => (tier.id === tierId ? { ...tier, name } : tier)),
    }));
  };

  const handleDeleteTier = (tierId: string) => {
    setTierState((prev) => {
      const tierToRemove = prev.tiers.find((tier) => tier.id === tierId);
      if (!tierToRemove) {
        return prev;
      }
      return {
        tiers: prev.tiers.filter((tier) => tier.id !== tierId),
        unrankedIds: [...prev.unrankedIds, ...tierToRemove.itemIds],
      };
    });
  };

  const handleColorChange = (tierId: string, color: string) => {
    setTierState((prev) => ({
      ...prev,
      tiers: prev.tiers.map((tier) => (tier.id === tierId ? { ...tier, color } : tier)),
    }));
  };

  const handleRemoveCandidate = useCallback((candidateId: string) => {
    if (activeItemId === candidateId) {
      setActiveItemId(null);
    }
    setCandidateList((prev) => prev.filter((candidate) => candidate.id !== candidateId));
    setTierState((prev) => ({
      tiers: prev.tiers.map((tier) => ({
        ...tier,
        itemIds: tier.itemIds.filter((id) => id !== candidateId),
      })),
      unrankedIds: prev.unrankedIds.filter((id) => id !== candidateId),
    }));
  }, [activeItemId]);

  const handleMoveCandidateToTier = useCallback(
    (candidateId: string, tierId: string) => {
      setTierState((prev) => {
        const targetTier = prev.tiers.find((tier) => tier.id === tierId);
        if (!targetTier) {
          return prev;
        }
        const currentTier = prev.tiers.find((tier) => tier.itemIds.includes(candidateId));
        if (currentTier?.id === tierId) {
          return prev;
        }

        const nextTiers = prev.tiers.map((tier) => {
          const nextItemIds = tier.itemIds.filter((id) => id !== candidateId);
          if (tier.id !== tierId) {
            return { ...tier, itemIds: nextItemIds };
          }
          return { ...tier, itemIds: [...nextItemIds, candidateId] };
        });

        return {
          tiers: nextTiers,
          unrankedIds: prev.unrankedIds.filter((id) => id !== candidateId),
        };
      });
    },
    []
  );

  const handleExportJson = () => {
    exportToJson("tierlist.json", {
      tiers: tierState.tiers,
      unrankedIds: tierState.unrankedIds,
      candidatesById,
    });
  };

  const handleExportPng = async () => {
    setExportError(null);
    setExportMode(true);
    await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
    await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
    try {
      await exportToPng({
        tiers: tierState.tiers,
        candidatesById,
        filename: "tierlist.png",
        sizeMode,
        pixelRatio: 1.5,
        backgroundColor: "#141414",
      });
    } catch (error) {
      // eslint-disable-next-line no-console
      console.error(error);
      setExportError(copy.exportPngError);
    } finally {
      setExportMode(false);
    }
  };

  const unrankedCandidates = tierState.unrankedIds
    .map((id) => candidatesById[id])
    .filter(Boolean);
  const visibleUnrankedCandidates = exportMode
    ? unrankedCandidates
    : unrankedCandidates.slice(0, visibleUnrankedCount);
  const hiddenUnrankedCount = Math.max(
    0,
    unrankedCandidates.length - visibleUnrankedCandidates.length
  );

  const activeCandidate = activeItemId ? candidatesById[activeItemId] : null;
  const activeTier = activeTierId
    ? tierState.tiers.find((tier) => tier.id === activeTierId)
    : null;

  return (
    <div className="tierlist-page">
      <div className="tierlist-shell">
        {!exportMode ? (
          <section className="panel tierlist-toolbar">
            <div className="tierlist-toolbar__head">
              <p className="tierlist-toolbar__kicker">{copy.appKicker}</p>
              <h1 className="title tierlist-toolbar__title">{copy.appTitle}</h1>
            </div>
            <div className="tierlist-toolbar__actions">
              <button type="button" onClick={handleAddTier} className="btn">
                {copy.addTier}
              </button>
              <button type="button" onClick={handleExportPng} className="btn btn--ghost">
                {copy.exportPng}
              </button>
              <button type="button" onClick={handleExportJson} className="btn btn--ghost">
                {copy.exportJson}
              </button>
              <button type="button" onClick={onReset} className="btn btn--ghost">
                {copy.reset}
              </button>
              <div className="tierlist-toolbar__size">
                <SizeToggle
                  value={sizeMode}
                  onChange={setSizeMode}
                  labels={{ comfortable: copy.sizeComfortable, compact: copy.sizeCompact }}
                />
              </div>
            </div>
            {exportError ? <p className="tierlist-toolbar__error">{exportError}</p> : null}
          </section>
        ) : null}

        <DndContext
          sensors={sensors}
          collisionDetection={collisionDetection}
          autoScroll={autoScrollOptions}
          measuring={{
            droppable: {
              strategy: MeasuringStrategy.BeforeDragging,
            },
          }}
          onDragStart={handleDragStart}
          onDragOver={handleDragOver}
          onDragEnd={handleDragEnd}
          onDragCancel={handleDragCancel}
        >
          <div
            ref={exportRef}
            className={`tierlist-board ${exportMode ? "export-mode export-theme-dark" : ""}`}
            style={{
              backgroundColor: exportMode ? "#141414" : "transparent",
            }}
          >
            {!exportMode ? (
              <>
                <UnrankedSection
                  items={visibleUnrankedCandidates}
                  totalCount={unrankedCandidates.length}
                  size={sizeMode}
                  exportMode={exportMode}
                  disabled={exportMode}
                  disableScroll={Boolean(activeItemId)}
                  containerId={UNRANKED_CONTAINER}
                  label={copy.unranked}
                  onRemoveCandidate={handleRemoveCandidate}
                  tiers={tierState.tiers}
                  onMoveToTier={handleMoveCandidateToTier}
                />
                {hiddenUnrankedCount > 0 ? (
                  <div className="tierlist-more">
                    <button
                      type="button"
                      className="btn btn--ghost"
                      onClick={() =>
                        setVisibleUnrankedCount((prev) =>
                          Math.min(unrankedCandidates.length, prev + UNRANKED_VISIBLE_STEP)
                        )
                      }
                    >
                      {`${copy.showMore} (+${Math.min(
                        hiddenUnrankedCount,
                        UNRANKED_VISIBLE_STEP
                      )})`}
                    </button>
                  </div>
                ) : null}
              </>
            ) : null}

            <SortableContext
              items={tierState.tiers.map((tier) => tier.id)}
              strategy={verticalListSortingStrategy}
            >
              <div className="tierlist-rows">
                {tierState.tiers.map((tier) => (
                  <TierRow
                    key={tier.id}
                    tier={tier}
                    items={tier.itemIds.map((id) => candidatesById[id]).filter(Boolean)}
                    tiers={tierState.tiers}
                    size={sizeMode}
                    exportMode={exportMode}
                    disabled={exportMode}
                    containerId={getTierContainerId(tier.id)}
                    onNameChange={handleRenameTier}
                    onColorChange={handleColorChange}
                    onRemoveCandidate={handleRemoveCandidate}
                    onMoveToTier={handleMoveCandidateToTier}
                    onDelete={handleDeleteTier}
                    labels={{
                      deleteTier: copy.deleteTier,
                      tierNamePlaceholder: copy.tierNamePlaceholder,
                      dragTier: copy.dragTier,
                    }}
                  />
                ))}
              </div>
            </SortableContext>
          </div>

          <DragOverlay dropAnimation={null}>
            {activeCandidate ? (
              <div className="tierlist-overlay-card">
                <ThumbnailCard candidate={activeCandidate} enableOpen={false} />
              </div>
            ) : activeTier ? (
              <TierOverlay tier={activeTier} size={sizeMode} />
            ) : null}
          </DragOverlay>
        </DndContext>
      </div>
    </div>
  );
}
