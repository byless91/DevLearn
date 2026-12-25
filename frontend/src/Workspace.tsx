import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { api, ApiError, errorMessage } from "./api";
import { AppHeader } from "./AppHeader";
import { BindingDialog } from "./BindingDialog";
import { Tutor, type ProjectFileAttachResult, type TutorControls } from "./Tutor";
import type { SaveNoteTarget, TutorReferenceOption } from "./TutorThread";
import { TutorSettingsDialog } from "./TutorSettingsDialog";
import { ZoneBundleExportDialog } from "./ZoneBundleExportDialog";
import { MarkdownImportDialog } from "./MarkdownImportDialog";
import type { BundleInstalled } from "./ZoneBundleImportPanel";
import { Graph, type GraphMentorContext, type Knowledge } from "./Graph";
import { LocalContent, type Pack, type ZoneSummary } from "./LocalContent";
import { MemoryVault } from "./MemoryVault";
import { NodeStudyMain, NodeStudyRail, type FocusNotesRequest, type NodeStudyData } from "./NodeStudy";
import { Author, type Draft as AuthorDraft } from "./Author";
import { useChapterMarker } from "./AuthorPresentation";
import { parseHashRoute, sameHashRoute, useHashRoute, type HashRoute } from "./useHashRoute";
import {
  clearScratch,
  ensureScratchBuffer,
  extractAutoCodeContext,
  isPlainReadingCourse,
  LessonPane,
  type Binding,
  type BufferDraft as Draft,
  type Change,
  type ChangeError,
  type Course,
  type DiskFile,
  type PageCheck,
  ranExerciseCases,
  type LessonTab,
  type Progress,
  type ProjectDigest,
  type Step,
} from "./LessonPane";
import type { components } from "./schema";

const builtin = "mini-agent";
const defaultZone = "agent-development";
const zoneStorageKey = "devlearn.activeZone";
const layoutStorageKey = "devlearn.layout";
const onboardingStorageKey = "devlearn.onboardingDismissed";
const lastPositionKey = "devlearn.lastPosition";
type LastPosition = Pick<Extract<HashRoute, { kind: "course" }>, "zoneId" | "project" | "step">;

function readLastPosition(): LastPosition | undefined {
  if (window.location.pathname !== "/" || window.location.hash) return;
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(lastPositionKey) ?? "null");
    if (!parsed || typeof parsed !== "object") return;
    const { zoneId, project, step } = parsed as Partial<LastPosition>;
    const isId = (value: unknown): value is string =>
      typeof value === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(value);
    if (isId(zoneId) && isId(project) && isId(step)) return { zoneId, project, step };
  } catch {
    // A missing, malformed or unavailable preference uses the normal course fallback.
  }
}
type WorkspaceId = string;
type Preview = components["schemas"]["Preview"];
type FolderSelection = components["schemas"]["FolderSelection"];
const progressLabels: Record<Progress, string> = {
  new: "未开始",
  learning: "学习中",
  completed: "已完成",
};
const RAIL_DEFAULT = 216;
const RAIL_MIN = 180;
const RAIL_MAX = 280;
const RIGHT_DEFAULT = 300;
const RIGHT_MIN = 265;
const RIGHT_MAX_CEIL = 760;
const CENTER_MIN = 380;
const clampWidth = (value: number, min: number, max: number) => Math.max(min, Math.min(max, Math.round(value)));
const rightMaxFor = (viewportWidth: number, railWidth: number) =>
  Math.max(RIGHT_MIN, Math.min(RIGHT_MAX_CEIL, Math.floor(viewportWidth * 0.52), viewportWidth - railWidth - CENTER_MIN));

interface StoredLayout {
  rail: number;
  right: number;
  railCollapsed: boolean;
  rightCollapsed: boolean;
}

const DEFAULT_LAYOUT: StoredLayout = {
  rail: RAIL_DEFAULT,
  right: RIGHT_DEFAULT,
  railCollapsed: false,
  rightCollapsed: false,
};

function readStoredLayout(viewportWidth: number): StoredLayout {
  try {
    const raw = localStorage.getItem(layoutStorageKey);
    if (!raw) return DEFAULT_LAYOUT;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return DEFAULT_LAYOUT;
    const data = parsed as Record<string, unknown>;
    const railCollapsed = data.railCollapsed === true;
    const rightCollapsed = data.rightCollapsed === true;
    const rail = typeof data.rail === "number" && Number.isFinite(data.rail)
      ? clampWidth(data.rail, RAIL_MIN, RAIL_MAX)
      : RAIL_DEFAULT;
    const maxRight = viewportWidth > 850 ? rightMaxFor(viewportWidth, railCollapsed ? 0 : rail) : RIGHT_MAX_CEIL;
    const right = typeof data.right === "number" && Number.isFinite(data.right)
      ? clampWidth(data.right, RIGHT_MIN, maxRight)
      : RIGHT_DEFAULT;
    return { rail, right, railCollapsed, rightCollapsed };
  } catch {
    return DEFAULT_LAYOUT;
  }
}

function writeStoredLayout(layout: StoredLayout) {
  try {
    localStorage.setItem(layoutStorageKey, JSON.stringify(layout));
  } catch {
    // Storage may be unavailable in restricted contexts.
  }
}

function readStoredZone(): string {
  try {
    return localStorage.getItem(zoneStorageKey) || defaultZone;
  } catch {
    return defaultZone;
  }
}

function writeStoredZone(id: string) {
  try {
    localStorage.setItem(zoneStorageKey, id);
  } catch {
    // Storage may be unavailable in restricted contexts.
  }
}

function readOnboardingDismissed(): boolean {
  try {
    return localStorage.getItem(onboardingStorageKey) === "1";
  } catch {
    return false;
  }
}

function writeOnboardingDismissed() {
  try {
    localStorage.setItem(onboardingStorageKey, "1");
  } catch {
    // Storage may be unavailable in restricted contexts.
  }
}

export function Workspace() {
  const [initialZone] = useState(() => readStoredZone());
  const [initialPosition] = useState(readLastPosition);
  const initialFallback = useMemo<HashRoute>(
    () => ({
      kind: "course",
      zoneId: initialZone,
      project: initialZone === defaultZone ? builtin : "",
      step: "messages",
      ...initialPosition,
      tab: "指导",
    }),
    [initialZone, initialPosition],
  );
  const { route, navigate, guard, requestLeave, confirming, saving, failure, decide } = useHashRoute(initialFallback);
  const routeRef = useRef<HashRoute>(route);
  routeRef.current = route;
  const contentVisible = route.kind === "content";
  const memoryVisible = route.kind === "memory";
  const widePageVisible = contentVisible || memoryVisible;
  const graphVisible = route.kind === "graph";
  const nodeStudyPackId = route.kind === "node" ? route.packId : "";
  const nodeStudyNodeId = route.kind === "node" ? route.nodeId : "";
  const nodeStudyTarget = useMemo(
    () => (nodeStudyPackId && nodeStudyNodeId ? { packId: nodeStudyPackId, nodeId: nodeStudyNodeId } : null),
    [nodeStudyPackId, nodeStudyNodeId],
  );
  const [activeZone, setActiveZone] = useState(() => (route.kind === "author" ? initialZone : route.zoneId));
  const [zones, setZones] = useState<ZoneSummary[]>([]);
  const [zoneDialogOpen, setZoneDialogOpen] = useState(false);
  const [zoneTitleInput, setZoneTitleInput] = useState("");
  const [zoneSummaryInput, setZoneSummaryInput] = useState("");
  const [zoneBusy, setZoneBusy] = useState(false);
  const [zoneDialogError, setZoneDialogError] = useState("");
  const zoneDialogTrigger = useRef<HTMLElement | null>(null);
  const zoneTitleRef = useRef<HTMLInputElement>(null);
  const [zoneExport, setZoneExport] = useState<{ zoneId: string; courseId?: string }>();
  const exportDialogTrigger = useRef<HTMLElement | null>(null);
  const [zoneDraftBusy, setZoneDraftBusy] = useState(false);
  const [zoneDraftError, setZoneDraftError] = useState("");
  const draftCreating = useRef(false);
  const [newZoneGuide, setNewZoneGuide] = useState<string>();
  const [markdownEntry, setMarkdownEntry] = useState<{ zoneId: string; origin: HashRoute; trigger: HTMLElement; onCreated?: () => void }>();
  const markdownCurrent = useRef(markdownEntry);
  markdownCurrent.current = markdownEntry;
  const markdownTarget = markdownEntry && sameHashRoute(route, markdownEntry.origin)
    && activeZone === markdownEntry.zoneId ? zones.find(zone => zone.id === markdownEntry.zoneId) : undefined;
  useEffect(() => {
    if (newZoneGuide && (route.kind !== "graph" || route.zoneId !== newZoneGuide)) setNewZoneGuide(undefined);
  }, [newZoneGuide, route]);
  useEffect(() => {
    if (markdownEntry && !markdownTarget) setMarkdownEntry(undefined);
  }, [markdownEntry, markdownTarget]);
  const [project, setProject] = useState(
    () => (route.kind === "course" ? route.project : (initialZone === defaultZone ? builtin : "")),
  );
  const projectRef = useRef(project);
  projectRef.current = project;
  const [projectDigest, setProjectDigest] = useState<ProjectDigest | null>(null);
  const [fullProjectDigestByScope, setFullProjectDigestByScope] = useState<Record<string, string>>({});
  const [linkVersion, setLinkVersion] = useState<string>();
  const [packs, setPacks] = useState<Pack[]>([]);
  const [packsLoaded, setPacksLoaded] = useState(false);
  const [author, setAuthor] = useState<AuthorDraft>();
  const [draftReload, setDraftReload] = useState(0);
  const [contentError, setContentError] = useState("");
  const contentBack = useRef<HTMLButtonElement>(null);
  const contentTrigger = useRef<HTMLButtonElement>(null);
  const collapsedContentTrigger = useRef<HTMLButtonElement>(null);
  const returnFromContentRef = useRef<{ route: HashRoute; title?: string; detail?: string; scroll: number; notes: boolean } | null>(null);
  const nodeNotesTab = useRef(false);
  const returnNotesNode = useRef<string | null>(null);
  const [workspace, setWorkspace] = useState<WorkspaceId>("practice-a");
  const [bindings, setBindings] = useState<Binding[]>([]);
  const [bindingForm, showBindingForm] = useState(false);
  const bindingTrigger = useRef<HTMLElement | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsVersion, setSettingsVersion] = useState(0);
  const [sessionsClearedTick, setSessionsClearedTick] = useState(0);
  const settingsTrigger = useRef<HTMLButtonElement>(null);
  const authorRef = useRef<AuthorDraft | undefined>(author);
  authorRef.current = author;
  const activeZoneRef = useRef(activeZone);
  activeZoneRef.current = activeZone;
  const [bindingRoot, setBindingRoot] = useState("");
  const [bindingAction, setBindingAction] = useState("read");
  const [bindingPreview, setBindingPreview] = useState<Preview>();
  const [bindingError, setBindingError] = useState("");
  const [bindingOperation, setBindingOperation] = useState<"choose" | "preview" | "confirm" | "unbind">();
  const [disk, setDisk] = useState<Partial<Record<string, DiskFile>>>({});
  const [diskError, setDiskError] = useState("");
  const [diskRetry, setDiskRetry] = useState(0);
  const [change, setChange] = useState<{ lesson: string; view: Change; version: number }>();
  const [changeBusy, setChangeBusy] = useState(false);
  const [changeError, setChangeError] = useState<ChangeError>();
  const [applied, setApplied] = useState<{ id: string; lesson: string; file: string; revision: string }>();
  const appliedStatus = useRef<HTMLDivElement>(null);
  const diffHeading = useRef<HTMLParagraphElement>(null);
  const [step, setStep] = useState<Step>(() => (route.kind === "course" && route.step ? route.step : "messages"));
  const stepRef = useRef(step);
  stepRef.current = route.kind === "course" && route.step ? route.step : step;
  const [tab, setTab] = useState<LessonTab>(() => (route.kind === "course" && route.tab ? route.tab : "指导"));
  const [graphOpened, setGraphOpened] = useState(() => route.kind === "graph");
  const [graphTutorOpen, setGraphTutorOpen] = useState(false);
  const [knowledge, setKnowledge] = useState<Knowledge>();
  const knowledgeRef = useRef<Knowledge | undefined>(knowledge);
  knowledgeRef.current = knowledge;
  const knowledgePackRef = useRef(knowledge?.packId ?? "");
  knowledgePackRef.current = knowledge?.packId ?? "";
  const [graphPack, setGraphPack] = useState(() => (route.kind === "author" ? initialZone : route.zoneId));
  const [graphError, setGraphError] = useState("");
  const [graphRetry, setGraphRetry] = useState(0);
  const [graphTarget, setGraphTarget] = useState<{ id: string; fromTag?: boolean } | undefined>(
    () => (route.kind === "graph" && route.nodeId ? { id: route.nodeId } : undefined),
  );
  const graphSelfSyncedRef = useRef<{ zoneId: string; nodeId?: string } | null>(null);
  const [graphContext, setGraphContext] = useState<GraphMentorContext>();
  const [nodeStudy, setNodeStudy] = useState<NodeStudyData | null>(null);
  const [nodeStudyLoading, setNodeStudyLoading] = useState(false);
  const [nodeStudyError, setNodeStudyError] = useState("");
  const [nodeStudyRetry, setNodeStudyRetry] = useState(0);
  const nodeStudyCurrent = useRef(nodeStudy);
  nodeStudyCurrent.current = nodeStudy;
  const previousNodeStudyRetry = useRef(nodeStudyRetry);
  const nodeStudyLoadSeqRef = useRef(0);
  const [focusNotesRequest, setFocusNotesRequest] = useState<FocusNotesRequest | null>(null);
  const focusNotesTickRef = useRef(0);
  const [editMaterialRequest, setEditMaterialRequest] = useState<FocusNotesRequest | null>(null);
  const editMaterialTickRef = useRef(0);
  const graphHeading = useRef<HTMLHeadingElement>(null);
  const graphTrigger = useRef<HTMLElement | null>(null);
  const graphNavButton = useRef<HTMLButtonElement>(null);
  const unknownRouteRefreshedRef = useRef<{ key: string; state: "loading" | "done" } | null>(null);
  const [unknownRouteCheckTick, setUnknownRouteCheckTick] = useState(0);
  const tutor = useRef<TutorControls>(null);
  const [tutorBusy, setTutorBusy] = useState(false);
  const [tutorUnread, setTutorUnread] = useState(false);
  const [tutorCollapsedUnread, setTutorCollapsedUnread] = useState(false);
  const [panel, setPanel] = useState("学习");
  const panelRef = useRef(panel);
  panelRef.current = panel;
  const [views, setViews] = useState<Partial<Record<WorkspaceId, Course>>>({});
  const [loadError, setLoadError] = useState("");
  const [retry, setRetry] = useState(0);
  const courseLoadSeqRef = useRef(0);
  const [completion, setCompletion] = useState<Record<string, { busy: boolean; error: string }>>({});
  const pendingCompletion = useRef(new Set<string>());
  const progressClock = useRef(0);
  const progressWrites = useRef(new Map<string, number>());
  const [selected, setSelected] = useState<{
    key: string;
    selection: string;
    version: number;
    source: "editor" | "reading";
  }>({ key: "", selection: "", version: 1, source: "editor" });
  const [scratchResetTick, setScratchResetTick] = useState(0);
  const [codeChangeTick, setCodeChangeTick] = useState(0);
  const [pageChecks, setPageChecks] = useState<Record<string, PageCheck>>({});
  const buffers = useRef(new Map<string, Draft>());
  const positions = useRef(new Map<string, { step: Step; workspace: WorkspaceId; tab: LessonTab }>());
  const previews = useRef(new Map<string, Draft>());
  const [viewportWidth, setViewportWidth] = useState(() => (typeof window !== "undefined" ? window.innerWidth : 1440));
  const [initialLayout] = useState(() => readStoredLayout(viewportWidth));
  const [rail, setRail] = useState(initialLayout.rail);
  const [right, setRight] = useState(initialLayout.right);
  const [railCollapsed, setRailCollapsed] = useState(initialLayout.railCollapsed);
  const [rightCollapsed, setRightCollapsed] = useState(initialLayout.rightCollapsed);
  const tutorRailApplicable = !widePageVisible && !graphVisible;
  const railCollapsedRef = useRef(railCollapsed);
  railCollapsedRef.current = railCollapsed;
  const rightCollapsedRef = useRef(rightCollapsed);
  rightCollapsedRef.current = rightCollapsed;
  const viewportWidthRef = useRef(viewportWidth);
  viewportWidthRef.current = viewportWidth;
  const tutorRailApplicableRef = useRef(tutorRailApplicable);
  tutorRailApplicableRef.current = tutorRailApplicable;
  const rightMax = viewportWidth > 850 ? rightMaxFor(viewportWidth, railCollapsed ? 0 : rail) : RIGHT_MAX_CEIL;
  const hasCustomLayout = rail !== RAIL_DEFAULT || right !== RIGHT_DEFAULT || railCollapsed || rightCollapsed;
  const [layoutResetNotice, setLayoutResetNotice] = useState("");
  const [onboardingDismissed, setOnboardingDismissed] = useState(() => readOnboardingDismissed());
  const lessonMainRef = useRef<HTMLElement>(null);
  const readingRails = useRef({ left: railCollapsed, right: rightCollapsed });
  useLayoutEffect(() => {
    const changed = readingRails.current.left !== railCollapsed || readingRails.current.right !== rightCollapsed;
    readingRails.current = { left: railCollapsed, right: rightCollapsed };
    if (!changed || viewportWidth <= 850 || (route.kind !== "node" && (route.kind !== "course" || tab !== "指导"))) return;
    const preference = matchMedia("(prefers-reduced-motion: reduce)");
    if (preference.matches) return;
    const reading = lessonMainRef.current?.querySelector<HTMLElement>(
      route.kind === "node" ? ".node-study" : ".workbench-chapter",
    );
    // Fade the settled column without animating width or disturbing the scroll anchor.
    const motion = reading?.animate([{ opacity: 0.9 }, { opacity: 1 }], { duration: 120, easing: "ease-out" });
    const reduceMotion = () => { if (preference.matches) motion?.cancel(); };
    preference.addEventListener("change", reduceMotion);
    return () => {
      preference.removeEventListener("change", reduceMotion);
      motion?.cancel();
    };
  }, [railCollapsed, rightCollapsed, route.kind, tab, viewportWidth]);
  const [resizing, setResizing] = useState<"left" | "right" | null>(null);
  const resizeOrigin = useRef<{ side: "left" | "right"; startX: number; startWidth: number } | null>(null);
  const viewKey = project + "/" + workspace;
  const course = views[viewKey];
  const binding = project === builtin ? bindings.find((item) => item.id === workspace) : undefined;
  const bindingBusy = bindingOperation !== undefined;
  const pickingFolder = bindingOperation === "choose";
  const diskFile = disk[workspace];
  const chapter = course?.lessons.find((lesson) => lesson.id === step);
  const chapterNumber = course?.lessons.findIndex((lesson) => lesson.id === step);
  const chapterTrack = useRef<HTMLDivElement>(null);
  const activeChapter = !graphVisible && !widePageVisible && !nodeStudyTarget ? step : "";
  useChapterMarker(chapterTrack, activeChapter, course?.lessons.map((lesson) => lesson.id).join("/") ?? "");
  const scope = course ? project + "/" + course.version + "/" + workspace : viewKey;
  const bufferKey = binding ? "disk/" + workspace : scope;
  const draft = course?.builtIn && !binding
    ? ensureScratchBuffer(buffers.current, bufferKey, course.starter)
    : buffers.current.get(bufferKey);
  const dirty = Boolean(binding && draft && draft.text !== draft.baseText);
  const hasDraft = Boolean(course?.builtIn && draft && (binding ? dirty : draft.text !== course.starter));
  const stale = Boolean(dirty && diskFile && draft?.baseRevision !== diskFile.revision);
  const lessonKey = scope + "/" + step;
  const lessonRef = useRef(lessonKey);
  lessonRef.current = lessonKey;
  const pending = change?.lesson === lessonKey && tab === "Diff" ? change : undefined;
  const review = pending?.view.reviewStatus;
  const appliedHere = !dirty && applied?.lesson === lessonKey && applied.revision === diskFile?.revision ? applied : undefined;
  const progress = course?.progress[step] ?? "new";
  const status = completion[lessonKey];
  const plainReading = Boolean(course && isPlainReadingCourse(course));
  const lessonTabs: LessonTab[] = !course?.builtIn
    ? (plainReading ? ["指导"] : ["指导", "编辑"])
    : binding?.writable
      ? ["指导", "编辑", "Diff", "测试"]
      : ["指导", "编辑", "Diff"];
  const allProjectPacks = packs.filter((item) => item.kind === "project");
  const availableCourses = allProjectPacks.filter(
    (item) => (item.knowledgePack ?? defaultZone) === activeZone,
  );
  const activeZoneInfo = zones.find((item) => item.id === activeZone);
  const restoringPosition = Boolean(initialPosition && route === initialFallback);
  const storedCourseAvailable = Boolean(
    restoringPosition && activeZoneInfo && availableCourses.some((item) => item.id === initialPosition?.project),
  );
  const waitForStoredCourse = restoringPosition && !storedCourseAvailable;

  useEffect(() => {
    if (route.kind !== "course" || route.zoneId !== activeZone || route.project !== course?.id
      || route.step !== chapter?.id || !activeZoneInfo || !availableCourses.some((item) => item.id === route.project)) return;
    try {
      const position: LastPosition = { zoneId: route.zoneId, project: route.project, step: route.step };
      localStorage.setItem(lastPositionKey, JSON.stringify(position));
    } catch {
      // The chapter remains usable with browser storage disabled.
    }
  }, [route, course?.id, chapter?.id, activeZone, activeZoneInfo, packs]);
  const domain = zones.find((item) => item.id === (course?.knowledgePack ?? activeZone))?.title
    ?? packs.find((item) => item.kind === "knowledge" && item.id === (course?.knowledgePack ?? activeZone))?.title
    ?? (knowledge?.packId === (course?.knowledgePack ?? activeZone) ? knowledge?.title : course?.knowledgePack ?? activeZone);

  useEffect(() => { if (appliedHere) appliedStatus.current?.focus(); }, [appliedHere]);
  useEffect(() => { if (pending) diffHeading.current?.focus(); }, [pending]);
  useEffect(() => { if (panel === "导师") setTutorUnread(false); }, [panel]);
  useEffect(() => {
    if (tab === "测试" && !binding?.writable) {
      const nextTab: LessonTab = course?.builtIn ? "编辑" : "指导";
      setTab(nextTab);
      if (routeRef.current.kind === "course") {
        navigate({ ...routeRef.current, tab: nextTab }, { replace: true });
      }
    }
  }, [tab, binding?.writable, course?.builtIn, navigate]);
  useEffect(() => {
    if (plainReading && tab !== "指导") {
      setTab("指导");
      if (routeRef.current.kind === "course") {
        navigate({ ...routeRef.current, tab: "指导" }, { replace: true });
      }
    }
  }, [plainReading, tab, navigate]);
  useEffect(() => {
    if (!rightCollapsed || !tutorRailApplicable || viewportWidth <= 850) {
      setTutorCollapsedUnread(false);
    }
  }, [rightCollapsed, tutorRailApplicable, viewportWidth]);
  useEffect(() => {
    writeStoredLayout({ rail, right, railCollapsed, rightCollapsed });
  }, [rail, right, railCollapsed, rightCollapsed]);
  useEffect(() => {
    if (hasCustomLayout) setLayoutResetNotice("");
  }, [hasCustomLayout]);
  useEffect(() => {
    const onResize = () => {
      const nextWidth = window.innerWidth;
      setViewportWidth(nextWidth);
      if (nextWidth <= 850) return;
      setRail((currentRail) => {
        const clampedRail = clampWidth(currentRail, RAIL_MIN, RAIL_MAX);
        const effectiveRail = railCollapsedRef.current ? 0 : clampedRail;
        setRight((currentRight) => clampWidth(currentRight, RIGHT_MIN, rightMaxFor(nextWidth, effectiveRail)));
        return clampedRail;
      });
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  useEffect(() => {
    if (viewportWidth <= 850) return;
    setRight((current) => clampWidth(current, RIGHT_MIN, rightMax));
  }, [rightMax, viewportWidth]);
  useEffect(() => {
    if (!layoutResetNotice) return;
    const timer = window.setTimeout(() => setLayoutResetNotice(""), 3500);
    return () => window.clearTimeout(timer);
  }, [layoutResetNotice]);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (author || route.kind === "author") return;
      if (viewportWidthRef.current <= 850) return;
      if (event.isComposing || event.keyCode === 229) return;
      if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (settingsOpen || bindingForm || zoneDialogOpen || zoneExport || markdownTarget || confirming) return;
      if (event.code === "BracketLeft") {
        event.preventDefault();
        setRailCollapsed((value) => !value);
      } else if (event.code === "BracketRight" && tutorRailApplicableRef.current) {
        event.preventDefault();
        setRightCollapsed((value) => !value);
      } else if (event.code === "Slash") {
        if (tutorRailApplicableRef.current) {
          event.preventDefault();
          setRightCollapsed(false);
          setPanel("导师");
          requestAnimationFrame(() => tutor.current?.focusInput());
        } else if (graphVisible && graphTutorOpen) {
          event.preventDefault();
          setPanel("导师");
          requestAnimationFrame(() => tutor.current?.focusInput());
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [author, route.kind, settingsOpen, bindingForm, zoneDialogOpen, zoneExport, markdownTarget, confirming, graphVisible, graphTutorOpen]);

  async function refreshPacks() {
    const [nextPacks, nextZones] = await Promise.all([api("/packs"), api("/zones")]);
    setPacks(nextPacks);
    setZones(nextZones);
    setContentError("");
    setGraphRetry((value) => value + 1);
  }

  async function refreshAfterInstall(target: { zoneId?: string; courseIds?: readonly string[] }) {
    const affectedCourses = target.courseIds
      ? Array.from(new Set(target.courseIds.filter(Boolean)))
      : [];
    const affectedSet = new Set(affectedCourses);
    const zoneId = target.zoneId;

    if (affectedSet.size > 0) {
      setViews((previous) => {
        let changed = false;
        const next = { ...previous };
        for (const key of Object.keys(next)) {
          const slash = key.indexOf("/");
          const owner = slash >= 0 ? key.slice(0, slash) : key;
          if (affectedSet.has(owner)) {
            delete next[key];
            changed = true;
          }
        }
        return changed ? next : previous;
      });
      if (projectRef.current && affectedSet.has(projectRef.current)) {
        courseLoadSeqRef.current += 1;
        setLinkVersion(undefined);
      }
    }
    if (zoneId && nodeStudyCurrent.current?.packId === zoneId) {
      nodeStudyLoadSeqRef.current += 1;
    }

    const triggerReloads = () => {
      if (affectedSet.size > 0 && projectRef.current && affectedSet.has(projectRef.current)) {
        setRetry((value) => value + 1);
      }
      const liveNodePackId = routeRef.current.kind === "node" ? routeRef.current.packId : "";
      if (zoneId && (liveNodePackId === zoneId || nodeStudyCurrent.current?.packId === zoneId)) {
        setNodeStudyRetry((value) => value + 1);
      }
    };

    try {
      const [nextPacks, nextZones] = await Promise.all([api("/packs"), api("/zones")]);
      setPacks(nextPacks);
      setZones(nextZones);
      setContentError("");
      setGraphRetry((value) => value + 1);
      triggerReloads();
    } catch (error) {
      triggerReloads();
      throw error;
    }
  }

  async function handleBundleInstalled(installed: BundleInstalled) {
    await refreshAfterInstall({
      zoneId: installed.zoneId,
      courseIds: installed.courseIds,
    });
  }

  async function handlePackInstalled(pack: Pack) {
    await refreshAfterInstall({
      zoneId: pack.kind === "knowledge" ? pack.id : undefined,
      courseIds: pack.kind === "project" ? [pack.id] : undefined,
    });
  }

  useEffect(() => {
    void Promise.all([api("/packs"), api("/zones")])
      .then(([loadedPacks, loadedZones]: [Pack[], ZoneSummary[]]) => {
        setPacks(loadedPacks);
        setZones(loadedZones);
        setPacksLoaded(true);
      })
      .catch((error: Error) => {
        setContentError(error.message);
        setPacksLoaded(true);
      });
  }, []);

  useEffect(() => {
    if (route.kind !== "author" && authorRef.current) {
      setAuthor(undefined);
      setDraftReload((value) => value + 1);
    }
    if (route.kind !== "graph") {
      graphSelfSyncedRef.current = null;
    }
    if (route.kind === "course") {
      if (route.zoneId) setActiveZone(route.zoneId);
      if (route.project) setProject(route.project);
      if (route.step) setStep(route.step);
      setTab(route.tab ?? "指导");
      return;
    }
    if (route.kind === "graph") {
      setGraphOpened(true);
      if (route.zoneId) {
        setGraphPack((prev) => {
          if (prev !== route.zoneId) {
            setKnowledge(undefined);
            setGraphContext(undefined);
          }
          return route.zoneId;
        });
      }
      const selfSynced = graphSelfSyncedRef.current;
      const isSelfSynced = Boolean(
        selfSynced
        && selfSynced.zoneId === route.zoneId
        && (selfSynced.nodeId ?? "") === (route.nodeId ?? ""),
      );
      if (!isSelfSynced) {
        graphSelfSyncedRef.current = null;
        setGraphTarget((prev) => {
          if (!route.nodeId) return undefined;
          if (prev?.id === route.nodeId) return prev;
          return { id: route.nodeId };
        });
      }
      return;
    }
    if (route.kind === "node" || route.kind === "content") {
      if (route.zoneId) setActiveZone(route.zoneId);
    }
  }, [route]);

  useEffect(() => {
    if (!packsLoaded || zones.length === 0) return;
    const liveHashRoute = parseHashRoute(window.location.hash);
    if (liveHashRoute && !sameHashRoute(liveHashRoute, route)) {
      return;
    }

    let unknownRouteKey: string | null = null;
    if (route.kind === "node") {
      const validPack =
        zones.some((item) => item.id === route.packId)
        || packs.some((item) => item.kind === "knowledge" && item.id === route.packId);
      const validZone = !route.zoneId || zones.some((item) => item.id === route.zoneId);
      if (!validPack || !validZone) {
        unknownRouteKey = `node:${route.zoneId ?? ""}:${route.packId}`;
      }
    } else if (route.kind === "graph" && route.zoneId) {
      const known =
        zones.some((item) => item.id === route.zoneId)
        || packs.some((item) => item.kind === "knowledge" && item.id === route.zoneId);
      if (!known) {
        unknownRouteKey = `graph:${route.zoneId}`;
      }
    } else if (route.kind === "content" && route.zoneId) {
      if (!zones.some((item) => item.id === route.zoneId)) {
        unknownRouteKey = `content:${route.zoneId}`;
      }
    }

    if (unknownRouteKey) {
      const tracked = unknownRouteRefreshedRef.current;
      if (!tracked || tracked.key !== unknownRouteKey) {
        const keyToCheck = unknownRouteKey;
        unknownRouteRefreshedRef.current = { key: keyToCheck, state: "loading" };
        void refreshPacks()
          .catch(() => undefined)
          .finally(() => {
            if (unknownRouteRefreshedRef.current?.key === keyToCheck) {
              unknownRouteRefreshedRef.current = { key: keyToCheck, state: "done" };
              setUnknownRouteCheckTick((tick) => tick + 1);
            }
          });
        return;
      }
      if (tracked.state === "loading") {
        return;
      }
    } else if (unknownRouteRefreshedRef.current) {
      unknownRouteRefreshedRef.current = null;
    }

    const resolveZone = (candidate?: string) => {
      if (candidate && zones.some((item) => item.id === candidate)) return candidate;
      if (zones.some((item) => item.id === defaultZone)) return defaultZone;
      return zones[0]?.id ?? defaultZone;
    };
    const firstCourseInZone = (zoneId: string) =>
      packs.find((item) => item.kind === "project" && (item.knowledgePack ?? defaultZone) === zoneId)?.id ?? "";
    const ensureCourseForZone = (zoneId: string) => {
      const zoneCourses = packs.filter(
        (item) => item.kind === "project" && (item.knowledgePack ?? defaultZone) === zoneId,
      );
      setProject((currentProject) => {
        if (currentProject && zoneCourses.some((item) => item.id === currentProject)) return currentProject;
        return zoneCourses[0]?.id ?? "";
      });
    };
    const fallbackToDefaultCourse = () => {
      const z = resolveZone(activeZoneRef.current);
      const fallbackProject = firstCourseInZone(z);
      setAuthor(undefined);
      setActiveZone(z);
      setGraphPack(z);
      writeStoredZone(z);
      setProject(fallbackProject);
      setStep("messages");
      setTab("指导");
      setPanel("学习");
      navigate(
        {
          kind: "course",
          zoneId: z,
          project: fallbackProject,
          step: fallbackProject ? "messages" : "",
          tab: "指导",
        },
        { replace: true },
      );
    };

    if (route.kind === "author") {
      if (authorRef.current?.id === route.draftId) {
        if (!liveHashRoute) {
          navigate(route, { replace: true });
        }
        return;
      }
      let active = true;
      void api("/author/drafts/" + encodeURIComponent(route.draftId))
        .then((loadedDraft: AuthorDraft) => {
          if (active) setAuthor(loadedDraft);
        })
        .catch(() => {
          if (active) fallbackToDefaultCourse();
        });
      return () => { active = false; };
    }

    if (authorRef.current) setAuthor(undefined);

    if (route.kind === "content" || route.kind === "memory") {
      const z = resolveZone(route.zoneId);
      setActiveZone(z);
      if (!returnFromContentRef.current) {
        setGraphPack(z);
        ensureCourseForZone(z);
      }
      const normalized: HashRoute = { kind: route.kind, zoneId: z };
      if (!sameHashRoute(route, normalized) || !liveHashRoute) {
        navigate(normalized, { replace: true });
      }
      return;
    }

    if (route.kind === "graph") {
      const isZone = zones.some((item) => item.id === route.zoneId);
      const isKnowledgePack = packs.some((item) => item.kind === "knowledge" && item.id === route.zoneId);
      const z = isZone || isKnowledgePack ? route.zoneId : resolveZone(route.zoneId);
      if (isZone) {
        setActiveZone(z);
        writeStoredZone(z);
        ensureCourseForZone(z);
      }
      setGraphPack((prev) => {
        if (prev !== z) {
          setKnowledge(undefined);
          setGraphContext(undefined);
        }
        return z;
      });
      setGraphOpened(true);
      const selfSynced = graphSelfSyncedRef.current;
      const isSelfSynced = Boolean(
        selfSynced
        && selfSynced.zoneId === z
        && (selfSynced.nodeId ?? "") === (route.nodeId ?? ""),
      );
      if (!isSelfSynced) {
        setGraphTarget((prev) => {
          if (!route.nodeId) return undefined;
          if (prev?.id === route.nodeId) return prev;
          return { id: route.nodeId };
        });
      }
      const normalized: HashRoute = { kind: "graph", zoneId: z, nodeId: route.nodeId };
      if (!sameHashRoute(route, normalized) || !liveHashRoute) {
        navigate(normalized, { replace: true });
      }
      return;
    }

    if (route.kind === "node") {
      const validPack =
        zones.some((item) => item.id === route.packId)
        || packs.some((item) => item.kind === "knowledge" && item.id === route.packId);
      if (!validPack) {
        fallbackToDefaultCourse();
        return;
      }
      const z = zones.some((item) => item.id === route.zoneId)
        ? route.zoneId
        : resolveZone(route.packId);
      setActiveZone(z);
      setGraphPack(z);
      writeStoredZone(z);
      ensureCourseForZone(z);
      const normalized: HashRoute = { kind: "node", zoneId: z, packId: route.packId, nodeId: route.nodeId };
      if (!sameHashRoute(route, normalized) || !liveHashRoute) {
        navigate(normalized, { replace: true });
      }
      return;
    }

    // route.kind === "course"
    const matchedCourse = route.project && (!restoringPosition || storedCourseAvailable)
      ? packs.find((item) => item.kind === "project" && item.id === route.project)
      : undefined;
    if (matchedCourse) {
      const z = resolveZone(matchedCourse.knowledgePack ?? route.zoneId);
      const nextStep = route.step || "messages";
      const nextTab = route.tab ?? "指导";
      setActiveZone(z);
      setGraphPack(z);
      writeStoredZone(z);
      setProject(matchedCourse.id);
      setStep(nextStep);
      setTab(nextTab);
      const normalized: HashRoute = {
        kind: "course",
        zoneId: z,
        project: matchedCourse.id,
        step: nextStep,
        tab: nextTab,
      };
      if (!sameHashRoute(route, normalized) || !liveHashRoute) {
        navigate(normalized, { replace: true });
      }
      return;
    }

    const z = resolveZone(restoringPosition && !zones.some((item) => item.id === route.zoneId) ? initialZone : route.zoneId);
    const fallbackProject = firstCourseInZone(z);
    const nextStep = fallbackProject ? (restoringPosition ? "messages" : route.step || "messages") : "";
    setActiveZone(z);
    setGraphPack(z);
    writeStoredZone(z);
    setProject(fallbackProject);
    setStep(nextStep || "messages");
    setTab("指导");
    const normalized: HashRoute = {
      kind: "course",
      zoneId: z,
      project: fallbackProject,
      step: nextStep,
      tab: "指导",
    };
    if (!sameHashRoute(route, normalized) || !liveHashRoute) {
      navigate(normalized, { replace: true });
    }
  }, [route, packsLoaded, packs, zones, navigate, restoringPosition, storedCourseAvailable, initialZone, unknownRouteCheckTick]);

  const handleGraphContextChange = useCallback((ctx?: GraphMentorContext) => {
    setGraphContext(ctx);
    const current = routeRef.current;
    const liveRoute = typeof window !== "undefined" ? parseHashRoute(window.location.hash) : null;
    if (
      current.kind === "graph"
      && liveRoute?.kind === "graph"
      && liveRoute.zoneId === current.zoneId
      && knowledgePackRef.current === current.zoneId
    ) {
      const nextNodeId = ctx?.nodeId;
      const defaultNodeId = knowledgeRef.current?.nodes.find((item) => item.id === "agent")?.id
        ?? knowledgeRef.current?.nodes[0]?.id;
      if (!liveRoute.nodeId && nextNodeId && nextNodeId === defaultNodeId) {
        return;
      }
      if ((current.nodeId ?? "") !== (nextNodeId ?? "")) {
        graphSelfSyncedRef.current = { zoneId: current.zoneId, nodeId: nextNodeId };
        navigate({ kind: "graph", zoneId: current.zoneId, nodeId: nextNodeId }, { replace: true });
      }
    }
  }, [navigate]);

  useEffect(() => {
    if (!zoneDialogOpen) return;
    requestAnimationFrame(() => zoneTitleRef.current?.focus());
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape" && !zoneBusy) {
        event.preventDefault();
        closeCreateZoneDialog();
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [zoneDialogOpen, zoneBusy]);
  useEffect(() => {
    if (!widePageVisible) return;
    if (lessonMainRef.current) lessonMainRef.current.scrollTop = 0;
    contentBack.current?.focus();
  }, [widePageVisible]);

  useEffect(() => {
    void api("/workspaces").then(setBindings).catch((error: Error) => setBindingError(error.message));
  }, []);

  useEffect(() => {
    if (!binding) return;
    let current = true;
    setDiskError("");
    void api("/workspaces/" + binding.id + "/file")
      .then((value: DiskFile) => {
        if (!current) return;
        installFile(binding.id, value);
        setChangeError((previous) => previous?.reload ? undefined : previous);
      })
      .catch((error: Error) => { if (current) setDiskError(error.message); });
    return () => { current = false; };
  }, [binding, diskRetry]);

  function selectTab(nextTab: LessonTab, replace = false) {
    setTab(nextTab);
    if (routeRef.current.kind === "course") {
      navigate({ ...routeRef.current, tab: nextTab }, { replace });
    }
  }

  function chooseWorkspace(id: string) {
    setSelected({ key: "", selection: "", version: 1, source: "editor" });
    setDiskError("");
    setChange(undefined);
    setChangeError(undefined);
    if (tab === "测试") selectTab("指导", true);
    setWorkspace(id);
  }

  function installFile(id: string, value: DiskFile, replaceDraft = false) {
    const key = "disk/" + id;
    const existing = buffers.current.get(key);
    // Monaco keeps this buffer while the disk revision stays the same.
    if (replaceDraft || !existing || (existing.baseRevision !== value.revision && existing.text === existing.baseText)) {
      buffers.current.set(key, { text: value.text, baseText: value.text, baseRevision: value.revision,
        version: (existing?.version ?? 0) + 1 });
    }
    setDisk((old) => ({ ...old, [id]: value }));
  }

  async function diskChange(operation: "save" | "undo" | "proposal" | "commit" | "recovery", proposal?: string) {
    if (!binding?.writable || !diskFile || changeBusy) return;
    if (operation === "commit" && (!pending || review || draft?.version !== pending.version)) {
      setChangeError({ text: "草稿已改变，请重新预览。" });
      return;
    }
    if (dirty && operation === "undo") {
      setChangeError({ text: "请先保存或处理编辑草稿。" });
      return;
    }
    if (operation === "commit" || (operation === "proposal" && applied?.id !== proposal)) setApplied(undefined);
    if (operation === "proposal") setPanel("学习");
    setChangeBusy(true);
    setChangeError(undefined);
    const base = "/workspaces/" + workspace;
    try {
      if (operation === "commit" && pending) {
        const { id, revision, file, kind } = pending.view;
        const updated: DiskFile = await api(base + "/commit", { id, revision });
        installFile(workspace, updated, true);
        if (kind === "assist") setApplied({ id, lesson: lessonKey, file, revision: updated.revision });
        if (lessonRef.current !== lessonKey) return;
        setChange(undefined);
        selectTab("编辑");
      } else {
        const view: Change = operation === "proposal"
          ? await api(base + "/changes/" + proposal)
          : operation === "recovery" ? await api(base + "/recovery")
          : await api(base + "/" + operation + "/preview", {
            revision: diskFile.revision,
            ...(operation === "save" ? { text: draft?.text ?? diskFile.text } : {}),
          });
        if (lessonRef.current !== lessonKey) return;
        if (dirty && operation === "proposal" && !view.reviewStatus) {
          setChangeError({ text: "请先保存或处理编辑草稿。" });
          return;
        }
        if (view.reviewStatus && view.reviewStatus !== "applied") setApplied(undefined);
        previews.current.clear();
        setChange({ lesson: lessonKey, view, version: draft?.version ?? 1 });
        selectTab("Diff");
        setPanel("学习");
      }
    } catch (error) {
      if (lessonRef.current !== lessonKey) return;
      const interrupted =
        error instanceof TypeError || (error instanceof ApiError && (error.status === 0 || error.status === 408));
      const detail = interrupted ? "连接暂时中断。" : errorMessage(error);
      if (operation === "proposal") {
        setChange(undefined);
        setChangeError({ text: "修改提案暂时无法读取。" + detail, retryProposal: interrupted ? proposal : undefined });
      } else if (operation === "commit") {
        setChange(undefined);
        selectTab("编辑");
        setChangeError({ text: "未能确认写入结果。请重新读取文件，核对磁盘内容。" + detail, reload: true });
      } else {
        setChangeError({ text: "无法预览变更。" + detail, reload: true });
      }
    } finally {
      setChangeBusy(false);
    }
  }

  function reloadFile() {
    setChange(undefined);
    setDiskRetry((value) => value + 1);
  }

  function updatePageCheck(check: PageCheck) {
    const { snapshot, result } = check;
    const current = course?.builtIn && !binding
      && snapshot && !snapshot.left
      && snapshot.buffer === buffers.current.get(bufferKey) && snapshot.buffer.version === snapshot.version;
    setPageChecks(previous => {
      let practice = previous[lessonKey]?.practice;
      if (current && result && !practice) {
        practice = { attempts: 0, helpCount: 0, failedIndex: -1, streak: 0 };
      }
      if (current && result && practice && ranExerciseCases(result)) {
        const failedIndex = result.cases.findIndex(item => !item.passed);
        practice = {
          attempts: practice.attempts + 1,
          helpCount: practice.helpCount,
          failedIndex,
          streak: failedIndex < 0 ? 0 : practice.failedIndex === failedIndex ? practice.streak + 1 : 1,
        };
      }
      return { ...previous, [lessonKey]: { ...check, practice } };
    });
  }

  function resetScratch() {
    if (!course?.builtIn || binding) return;
    clearScratch(bufferKey);
    // All Mini Agent chapters share the same practice file.
    setPageChecks(previous => Object.fromEntries(Object.entries(previous).map(([key, check]) =>
      [key, key.startsWith(scope + "/") ? { ...check, practice: undefined } : check])));
    buffers.current.delete(bufferKey);
    setSelected({ key: "", selection: "", version: 1, source: "editor" });
    setScratchResetTick((value) => value + 1);
  }

  function openBindingDialog() {
    const focused = document.activeElement;
    bindingTrigger.current = focused instanceof HTMLElement ? focused : null;
    setBindingError("");
    showBindingForm(true);
  }

  function closeBindingDialog() {
    showBindingForm(false);
    setBindingPreview(undefined);
    setBindingError("");
    requestAnimationFrame(() => bindingTrigger.current?.focus({ preventScroll: true }));
  }

  function closeSettingsDialog() {
    setSettingsOpen(false);
    requestAnimationFrame(() => settingsTrigger.current?.focus({ preventScroll: true }));
  }

  async function changeBinding(operation: NonNullable<typeof bindingOperation>) {
    if (bindingBusy) return;
    setBindingOperation(operation);
    setBindingError("");
    try {
      if (operation === "choose") {
        const selection: FolderSelection = await api("/workspaces/folder-picker", {});
        if (selection.path !== null) {
          setBindingRoot(selection.path);
          setBindingPreview(undefined);
        }
      } else if (operation === "preview") {
        setBindingPreview(await api("/workspaces/preview", { root: bindingRoot, action: bindingAction }));
      } else if (operation === "confirm" && bindingPreview) {
        const added: Binding = await api("/workspaces/confirm", { token: bindingPreview.token });
        setBindings((items) => [...items, added]);
        chooseWorkspace(added.id);
        setTab("编辑");
        setPanel("学习");
        navigate({
          kind: "course",
          zoneId: activeZone,
          project,
          step: project ? step : "",
          tab: "编辑",
        });
        setBindingPreview(undefined);
        setBindingRoot("");
        showBindingForm(false);
      } else if (operation === "unbind" && binding) {
        await api("/workspaces/" + binding.id + "/unbind", {});
        setBindings((items) => items.filter((item) => item.id !== binding.id));
        setGraphRetry(value => value + 1);
        buffers.current.delete(bufferKey);
        chooseWorkspace("practice-a");
        showBindingForm(false);
      }
    } catch (error) {
      setBindingError(errorMessage(error));
      if (operation !== "choose") setBindingPreview(undefined);
    } finally {
      setBindingOperation(undefined);
    }
  }

  useEffect(() => {
    let current = true;
    setGraphError("");
    void api("/knowledge/graph" + (graphPack === "agent-development" ? "" : "?pack=" + graphPack))
      .then((value: Knowledge) => { if (current) setKnowledge(value); })
      .catch((error: Error) => { if (current) setGraphError(error.message); });
    return () => { current = false; };
  }, [graphPack, graphRetry]);

  useEffect(() => {
    const retryUnchanged = previousNodeStudyRetry.current === nodeStudyRetry;
    previousNodeStudyRetry.current = nodeStudyRetry;
    if (!nodeStudyPackId || !nodeStudyNodeId) {
      nodeStudyLoadSeqRef.current += 1;
      setNodeStudy(null);
      setNodeStudyError("");
      setNodeStudyLoading(false);
      return;
    }
    const requestSeq = ++nodeStudyLoadSeqRef.current;
    let active = true;
    const current = nodeStudyCurrent.current;
    const refreshEvidence = retryUnchanged && current?.packId === nodeStudyPackId && current.nodeId === nodeStudyNodeId;
    if (!refreshEvidence) {
      setNodeStudyLoading(true);
      setNodeStudyError("");
    }
    void api(`/knowledge/nodes/${nodeStudyPackId}/${nodeStudyNodeId}`)
      .then((loaded: NodeStudyData) => {
        if (!active || nodeStudyLoadSeqRef.current !== requestSeq) return;
        // A delayed chapter write only refreshes evidence on an already open node.
        setNodeStudy(previous => refreshEvidence && previous?.packId === loaded.packId && previous.nodeId === loaded.nodeId
          ? { ...previous, lessons: loaded.lessons }
          : loaded);
      })
      .catch((error: Error) => {
        if (active && nodeStudyLoadSeqRef.current === requestSeq && !refreshEvidence) {
          setNodeStudy(null);
          setNodeStudyError(error.message);
        }
      })
      .finally(() => {
        if (active && nodeStudyLoadSeqRef.current === requestSeq) setNodeStudyLoading(false);
      });
    return () => { active = false; };
  }, [nodeStudyPackId, nodeStudyNodeId, nodeStudyRetry, graphRetry]);

  function openNodeStudy(packId: string, nodeId: string) {
    returnNotesNode.current = null;
    setFocusNotesRequest(null);
    setPanel("学习");
    navigate({ kind: "node", zoneId: activeZone, packId, nodeId });
  }

  function returnToGraphFromNode() {
    const last = nodeStudyTarget;
    showGraph(last?.nodeId, last?.packId ?? activeZone);
  }

  function openWidePage(kind: "content" | "memory") {
    if (routeRef.current.kind !== "content" && routeRef.current.kind !== "memory") {
      const prior = routeRef.current;
      returnFromContentRef.current = {
        route: prior,
        title: prior.kind === "node" ? nodeStudy?.title ?? "知识点学习"
          : prior.kind === "graph" ? knowledge?.title ?? "知识关系图谱" : course?.title,
        detail: prior.kind === "course" ? chapter?.title : undefined,
        scroll: lessonMainRef.current?.scrollTop ?? 0,
        notes: prior.kind === "node" && nodeNotesTab.current,
      };
    }
    setPanel("学习");
    navigate({ kind, zoneId: activeZone });
  }
  const openContent = () => openWidePage("content");

  function returnFromContent() {
    const origin = returnFromContentRef.current;
    const prev = origin?.route;
    returnFromContentRef.current = null;
    const originalZone = prev && prev.kind !== "author" && zones.some(zone => zone.id === prev.zoneId);
    const restore = originalZone && prev &&
      (prev.kind === "node" || prev.kind === "graph" || (prev.kind === "course" && (!prev.project ||
        packs.some(pack => pack.kind === "project" && pack.id === prev.project))));
    if (restore) {
      returnNotesNode.current = prev.kind === "node" && origin?.notes ? prev.packId + "/" + prev.nodeId : null;
      navigate(prev);
    } else {
      const next = availableCourses.some(item => item.id === project)
        ? { project, step, tab }
        : syncZoneCourse(activeZone);
      navigate({
        kind: "course",
        zoneId: activeZone,
        project: next.project,
        step: next.project ? next.step : "",
        tab: next.tab,
      });
    }
    requestAnimationFrame(() => {
      if (restore && origin && lessonMainRef.current) lessonMainRef.current.scrollTop = origin.scroll;
      const trigger = contentTrigger.current;
      if (trigger?.getClientRects().length) trigger.focus({ preventScroll: true });
      else if (collapsedContentTrigger.current?.getClientRects().length)
        collapsedContentTrigger.current.focus({ preventScroll: true });
      else lessonMainRef.current?.focus({ preventScroll: true });
    });
  }

  function openAuthor(nextDraft: AuthorDraft) {
    setAuthor(nextDraft);
    navigate({ kind: "author", draftId: nextDraft.id });
  }

  function syncZoneCourse(nextZoneId: string, sourcePacks: Pack[] = packs): { project: string; step: Step; tab: LessonTab } {
    const zoneCourses = sourcePacks.filter(
      (item) => item.kind === "project" && (item.knowledgePack ?? defaultZone) === nextZoneId,
    );
    if (zoneCourses.length > 0) {
      const targetCourse = zoneCourses.find((item) => item.id === project) ?? zoneCourses[0];
      if (targetCourse.id !== project) {
        if (project) positions.current.set(project, { step, workspace, tab });
        const saved = positions.current.get(targetCourse.id);
        const nextWorkspace = saved?.workspace ?? "practice-a";
        const cached = views[targetCourse.id + "/" + nextWorkspace];
        const validSavedStep =
          saved?.step && (!cached || cached.lessons.some((lesson) => lesson.id === saved.step))
            ? saved.step
            : undefined;
        const nextStep = validSavedStep ?? cached?.lessons[0]?.id ?? "messages";
        const nextTab = saved?.tab ?? "指导";
        chooseWorkspace(nextWorkspace);
        setProject(targetCourse.id);
        setStep(nextStep);
        setTab(nextTab);
        setLinkVersion(undefined);
        return { project: targetCourse.id, step: nextStep, tab: nextTab };
      }
      return { project, step, tab };
    }
    if (project) {
      positions.current.set(project, { step, workspace, tab });
      chooseWorkspace("practice-a");
      setProject("");
      setLinkVersion(undefined);
    }
    return { project: "", step: "messages", tab: "指导" };
  }

  function showGraph(id?: string, pack?: string, fromTag = false) {
    graphSelfSyncedRef.current = null;
    if (!fromTag) {
      const focused = document.activeElement;
      graphTrigger.current = focused instanceof HTMLElement ? focused : null;
    }
    if (id) setGraphTarget({ id, fromTag });
    const targetPack = pack ?? activeZone;
    const targetIsZone = Boolean(targetPack && zones.some((zone) => zone.id === targetPack));
    if (targetIsZone && targetPack !== activeZone) {
      setActiveZone(targetPack);
      writeStoredZone(targetPack);
      setZoneDraftError("");
      syncZoneCourse(targetPack);
    }
    if (targetPack && targetPack !== graphPack) {
      setGraphPack(targetPack);
      setKnowledge(undefined);
      setGraphContext(undefined);
      if (!id) setGraphTarget(undefined);
    }
    if (!fromTag) setGraphTutorOpen(false);
    setGraphOpened(true);
    setPanel("学习");
    const targetNodeId = id ?? (targetPack === graphPack ? graphContext?.nodeId ?? graphTarget?.id : undefined);
    navigate({ kind: "graph", zoneId: targetPack, nodeId: targetNodeId });
  }

  useEffect(() => { if (graphVisible) graphHeading.current?.focus(); }, [graphVisible]);

  function returnToCourse() {
    navigate({
      kind: "course",
      zoneId: activeZone,
      project,
      step: project ? step : "",
      tab,
    });
    requestAnimationFrame(() => (graphTrigger.current ?? graphNavButton.current)?.focus());
  }

  function openCreateZoneDialog() {
    const focused = document.activeElement;
    zoneDialogTrigger.current = focused instanceof HTMLElement
      ? focused.closest(".action-menu")?.querySelector("summary") ?? focused : null;
    setZoneTitleInput("");
    setZoneSummaryInput("");
    setZoneDialogError("");
    setZoneDialogOpen(true);
  }

  function closeCreateZoneDialog() {
    setZoneDialogOpen(false);
    setZoneDialogError("");
    requestAnimationFrame(() => zoneDialogTrigger.current?.focus({ preventScroll: true }));
  }

  function openExportZoneDialog(zoneId: string, trigger: HTMLElement | null, courseId?: string) {
    exportDialogTrigger.current = trigger;
    setZoneExport({ zoneId, courseId });
  }

  function closeExportZoneDialog() {
    setZoneExport(undefined);
    requestAnimationFrame(() => exportDialogTrigger.current?.focus({ preventScroll: true }));
  }

  function selectZone(nextZoneId: string, options?: { openGraph?: boolean; nextPacks?: Pack[]; replace?: boolean }) {
    if ((routeRef.current.kind === "content" || routeRef.current.kind === "memory") && !options?.openGraph) {
      setActiveZone(nextZoneId);
      setZoneDraftError("");
      navigate({ kind: routeRef.current.kind, zoneId: nextZoneId }, { replace: options?.replace });
      return;
    }
    graphSelfSyncedRef.current = null;
    setGraphTutorOpen(false);
    setActiveZone(nextZoneId);
    writeStoredZone(nextZoneId);
    setZoneDraftError("");
    if (nextZoneId !== graphPack) {
      setGraphPack(nextZoneId);
      setKnowledge(undefined);
      setGraphTarget(undefined);
      setGraphContext(undefined);
    }
    const nextCourse = syncZoneCourse(nextZoneId, options?.nextPacks ?? packs);
    if (options?.openGraph) {
      setGraphOpened(true);
      setPanel("学习");
      navigate({ kind: "graph", zoneId: nextZoneId }, { replace: options.replace });
    } else if (routeRef.current.kind === "graph") {
      setGraphOpened(true);
      setPanel("学习");
      navigate({ kind: "graph", zoneId: nextZoneId }, { replace: options?.replace });
    } else {
      setPanel("学习");
      navigate(
        {
          kind: "course",
          zoneId: nextZoneId,
          project: nextCourse.project,
          step: nextCourse.project ? nextCourse.step : "",
          tab: nextCourse.tab,
        },
        { replace: options?.replace },
      );
    }
  }

  async function submitCreateZone(event: FormEvent) {
    event.preventDefault();
    if (zoneBusy) return;
    const cleanTitle = zoneTitleInput.trim();
    if (!cleanTitle) {
      setZoneDialogError("请填写专区名称。");
      return;
    }
    setZoneBusy(true);
    setZoneDialogError("");
    const origin = routeRef.current;
    try {
      const created: Knowledge = await api("/zones", { title: cleanTitle, summary: zoneSummaryInput.trim() });
      const [nextPacks, nextZones] = await Promise.all([api("/packs"), api("/zones")]);
      setPacks(nextPacks);
      setZones(nextZones);
      if (!sameHashRoute(origin, routeRef.current)) {
        setZoneDialogOpen(false);
        return;
      }
      setKnowledge(created);
      setGraphPack(created.packId);
      setZoneDialogOpen(false);
      setNewZoneGuide(created.packId);
      selectZone(created.packId, { openGraph: true, nextPacks });
    } catch (cause) {
      setZoneDialogError(cause instanceof Error ? cause.message : "创建专区失败，请重试");
    } finally {
      setZoneBusy(false);
    }
  }

  async function cloneZone(sourceId: string) {
    const created: Knowledge = await api("/zones", { cloneFrom: sourceId });
    const [nextPacks, nextZones] = await Promise.all([api("/packs"), api("/zones")]);
    setPacks(nextPacks);
    setZones(nextZones);
    setKnowledge(created);
    setGraphPack(created.packId);
    selectZone(created.packId, { openGraph: true, nextPacks });
  }

  async function removeZone(zone: ZoneSummary, cascade = false) {
    if (!zone.revision) return;
    const result: components["schemas"]["ZoneRemoved"] = await api(`/zones/${zone.id}/remove`, {
      revision: zone.revision,
      cascade,
    });
    const removedCourses = result.removedCourseIds ?? [];
    const removedDrafts = result.removedDraftIds ?? [];
    if (removedCourses.length > 0) {
      for (const cid of removedCourses) positions.current.delete(cid);
      setViews((previous) => {
        const next = { ...previous };
        for (const key of Object.keys(next)) {
          if (removedCourses.some((cid) => key.startsWith(cid + "/"))) delete next[key];
        }
        return next;
      });
    }
    if (removedCourses.length > 0 || removedDrafts.length > 0) {
      setDraftReload((value) => value + 1);
    }
    const [nextPacks, nextZones] = await Promise.all([api("/packs"), api("/zones")]);
    setPacks(nextPacks);
    setZones(nextZones);
    const fallbackZone = nextZones.some((item: ZoneSummary) => item.id === defaultZone)
      ? defaultZone
      : (nextZones[0]?.id ?? defaultZone);
    if (activeZone === zone.id || graphPack === zone.id) {
      selectZone(fallbackZone, { nextPacks, replace: true });
    } else if (project && removedCourses.includes(project)) {
      const nextCourse = syncZoneCourse(activeZone, nextPacks);
      if (routeRef.current.kind === "course") {
        navigate(
          {
            kind: "course",
            zoneId: activeZone,
            project: nextCourse.project,
            step: nextCourse.project ? nextCourse.step : "",
            tab: nextCourse.tab,
          },
          { replace: true },
        );
      }
    }
  }

  function handleZoneUpdated(updated: Knowledge) {
    setKnowledge(updated);
    void Promise.all([api("/packs"), api("/zones")])
      .then(([nextPacks, nextZones]) => {
        setPacks(nextPacks);
        setZones(nextZones);
      })
      .catch(() => { /* keep updated graph visible */ });
  }

  async function createZoneDraft() {
    if (draftCreating.current) return false;
    const origin = routeRef.current;
    const zoneId = activeZone;
    if (!zones.some(zone => zone.id === zoneId)) {
      setZoneDraftError("此专区已不可用，请重新选择专区。");
      return false;
    }
    draftCreating.current = true;
    setZoneDraftBusy(true);
    setZoneDraftError("");
    try {
      const draft: AuthorDraft = await api("/author/drafts", { knowledgePack: zoneId });
      setDraftReload(value => value + 1);
      if (activeZoneRef.current === zoneId && sameHashRoute(origin, routeRef.current)) {
        openAuthor(draft);
        return true;
      }
    } catch (cause) {
      if (sameHashRoute(origin, routeRef.current)) setZoneDraftError(errorMessage(cause, "无法创建本专区课程草稿"));
    } finally {
      draftCreating.current = false;
      setZoneDraftBusy(false);
    }
    return false;
  }

  function openMarkdownImport(trigger: HTMLElement, onCreated?: () => void) {
    if (!zones.some(zone => zone.id === activeZone)) {
      setZoneDraftError("此专区已不可用，请重新选择专区。");
      return;
    }
    setZoneDraftError("");
    setMarkdownEntry({ zoneId: activeZone, origin: routeRef.current, trigger, onCreated });
  }

  function closeMarkdownImport() {
    const entry = markdownEntry;
    setMarkdownEntry(undefined);
    if (entry) requestAnimationFrame(() => {
      if (sameHashRoute(entry.origin, routeRef.current) && entry.trigger.getClientRects().length) {
        entry.trigger.focus({ preventScroll: true });
      }
    });
  }

  useEffect(() => {
    if (!project || waitForStoredCourse) {
      setProjectDigest(null);
      return;
    }
    let active = true;
    setProjectDigest(null);
    void api(`/projects/${project}/digest`)
      .then((loaded: ProjectDigest | null) => {
        if (active) setProjectDigest(loaded ?? null);
      })
      .catch(() => {
        if (active) setProjectDigest(null);
      });
    return () => { active = false; };
  }, [project, waitForStoredCourse]);

  useEffect(() => {
    if (!project || waitForStoredCourse) {
      courseLoadSeqRef.current += 1;
      setLoadError("");
      return;
    }
    const requestSeq = ++courseLoadSeqRef.current;
    let current = true;
    setLoadError("");
    const readStarted = progressClock.current;
    void api("/projects/" + project + "?workspace=" + workspace + (linkVersion ? "&version=" + linkVersion : ""))
      .then((loaded: Course) => {
        if (!current || courseLoadSeqRef.current !== requestSeq) return;
        setViews((previous) => {
          const last = previous[viewKey];
          const progress = { ...loaded.progress };
          if (last && last.version === loaded.version) {
            for (const { id } of loaded.lessons) {
              const key = [project, loaded.version, workspace, id].join("/");
              if ((progressWrites.current.get(key) ?? 0) > readStarted) {
                progress[id] = last.progress[id];
              }
            }
          }
          return { ...previous, [viewKey]: { ...loaded, progress } };
        });
        const activeStep =
          routeRef.current.kind === "course" && routeRef.current.step
            ? routeRef.current.step
            : stepRef.current;
        if (loaded.lessons.length > 0 && !loaded.lessons.some((lesson) => lesson.id === activeStep)) {
          const firstStep = loaded.lessons[0].id;
          setStep(firstStep);
          if (routeRef.current.kind === "course" && routeRef.current.project === loaded.id) {
            navigate({ ...routeRef.current, step: firstStep }, { replace: true });
          }
        }
      })
      .catch((error: Error) => {
        if (current && courseLoadSeqRef.current === requestSeq) setLoadError(error.message);
      });
    return () => { current = false; };
  }, [project, workspace, viewKey, linkVersion, retry, navigate, waitForStoredCourse]);

  useEffect(() => {
    if (!course || course.lessons.length === 0) return;
    if (course.lessons.some((lesson) => lesson.id === step)) return;
    const firstStep = course.lessons[0].id;
    setStep(firstStep);
    if (routeRef.current.kind === "course" && routeRef.current.project === course.id) {
      navigate({ ...routeRef.current, step: firstStep }, { replace: true });
    }
  }, [course, step, navigate]);

  function handleRemovedProject(removedId: string) {
    positions.current.delete(removedId);
    setViews((previous) => {
      const next = { ...previous };
      for (const key of Object.keys(next)) {
        if (key.startsWith(removedId + "/")) delete next[key];
      }
      return next;
    });
    if (project === removedId) {
      const remaining = packs.filter(
        (item) => item.kind === "project" && item.id !== removedId && (item.knowledgePack ?? defaultZone) === activeZone,
      );
      const nextProject = remaining[0]?.id ?? (activeZone === defaultZone ? builtin : "");
      setProject(nextProject);
      setWorkspace("practice-a");
      setStep("messages");
      setTab("指导");
      setLinkVersion(undefined);
      setSelected({ key: "", selection: "", version: 1, source: "editor" });
      setChange(undefined);
      setChangeError(undefined);
      setDiskError("");
      if (routeRef.current.kind === "course") {
        navigate(
          {
            kind: "course",
            zoneId: activeZone,
            project: nextProject,
            step: nextProject ? "messages" : "",
            tab: "指导",
          },
          { replace: true },
        );
      }
    }
  }

  function handleRemovedGraph(removedId: string) {
    if (graphPack === removedId || activeZone === removedId) {
      selectZone(defaultZone, { replace: true });
    }
  }

  function openProject(id: string, target?: string, version?: string, knownPacks?: Pack[]) {
    const coursePack = (knownPacks ?? packs).find((item) => item.kind === "project" && item.id === id);
    const targetZone = coursePack?.knowledgePack ?? activeZone;
    if (targetZone !== activeZone) {
      setActiveZone(targetZone);
      writeStoredZone(targetZone);
      if (targetZone !== graphPack) {
        setGraphPack(targetZone);
        setKnowledge(undefined);
        setGraphTarget(undefined);
        setGraphContext(undefined);
      }
    }
    let nextStep: Step = step;
    let nextTab: LessonTab = tab;
    if (id !== project) {
      if (project) positions.current.set(project, { step, workspace, tab });
      const saved = positions.current.get(id);
      const nextWorkspace = saved?.workspace ?? "practice-a";
      const cached = views[id + "/" + nextWorkspace];
      chooseWorkspace(nextWorkspace);
      setProject(id);
      nextStep = target ?? saved?.step ?? cached?.lessons[0]?.id ?? "messages";
      nextTab = target ? "指导" : saved?.tab ?? "指导";
      setStep(nextStep);
      setTab(nextTab);
    } else if (target) {
      setChange(undefined);
      setChangeError(undefined);
      nextStep = target;
      nextTab = "指导";
      setStep(nextStep);
      setTab(nextTab);
    }
    setLinkVersion(version);
    setSelected({ key: "", selection: "", version: 1, source: "editor" });
    setPanel("学习");
    navigate({ kind: "course", zoneId: targetZone, project: id, step: nextStep, tab: nextTab });
  }

  function go(id: string) {
    const target = course?.lessons.find((lesson) => lesson.id === id);
    if (!target) return;
    setSelected({ key: "", selection: "", version: 1, source: "editor" });
    setChange(undefined);
    setChangeError(undefined);
    setStep(target.id);
    setTab("指导");
    setPanel("学习");
    navigate({ kind: "course", zoneId: activeZone, project, step: target.id, tab: "指导" });
  }

  function courseProgress(pack: Pack) {
    const target = pack.id === project ? workspace : positions.current.get(pack.id)?.workspace ?? "practice-a";
    if (target !== "practice-a" && target !== "practice-b" && !bindings.some(item => item.id === target)) return;
    const view = views[pack.id + "/" + target];
    if (!view || view.version !== pack.version || !view.lessons.length) return;
    const states = view.lessons.map(lesson => view.progress[lesson.id]);
    if (states.some(state => state === undefined)) return;
    return {
      completed: states.filter(state => state === "completed").length,
      total: states.length,
      started: states.some(state => state === "learning" || state === "completed"),
    };
  }

  function updateProgress(owner: string, target: string, id: string, version: string | null | undefined,
    next: Progress, explicit = false) {
    const key = owner + "/" + target;
    const progressKey = [owner, version, target, id].join("/");
    const previousWrite = progressWrites.current.get(progressKey) ?? 0;
    // An automatic "learning" update must not hide a concurrent manual change.
    if (explicit || !previousWrite) progressWrites.current.set(progressKey, ++progressClock.current);
    setViews((previous) => {
      const view = previous[key];
      const lesson = view?.lessons.find((item) => item.id === id);
      if (!view || !lesson || version !== view.version || (!explicit && view.progress[lesson.id] !== "new")) {
        return previous;
      }
      return {
        ...previous,
        [key]: { ...view, progress: { ...view.progress, [lesson.id]: next } },
      };
    });
  }

  async function saveCompletion(completed: boolean) {
    if (!course || pendingCompletion.current.has(lessonKey)) return;
    pendingCompletion.current.add(lessonKey);
    setCompletion(last => ({ ...last, [lessonKey]: { busy: true, error: "" } }));
    try {
      const result: components["schemas"]["ProgressResult"] = await api("/progress", {
        workspace, step, packVersion: course.version, completed,
        ...(project === builtin ? {} : { project }) });
      updateProgress(project, workspace, step, course.version, result.status, true);
      setGraphRetry(value => value + 1);
      setCompletion(({ [lessonKey]: _saved, ...rest }) => rest);
    } catch (error) {
      setCompletion(last => ({ ...last, [lessonKey]: {
        busy: false, error: error instanceof Error ? error.message : String(error),
      } }));
    } finally {
      pendingCompletion.current.delete(lessonKey);
    }
  }

  function startResize(side: "left" | "right", event: React.PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    event.preventDefault();
    resizeOrigin.current = { side, startX: event.clientX, startWidth: side === "left" ? rail : right };
    setResizing(side);
    try { event.currentTarget.setPointerCapture(event.pointerId); }
    catch { /* synthetic pointer events without active pointer id */ }
  }

  function moveResize(event: React.PointerEvent<HTMLDivElement>) {
    const origin = resizeOrigin.current;
    if (!origin) return;
    const delta = event.clientX - origin.startX;
    if (origin.side === "left") {
      const nextRail = clampWidth(origin.startWidth + delta, RAIL_MIN, RAIL_MAX);
      setRail(nextRail);
      setRight((current) => clampWidth(current, RIGHT_MIN, rightMaxFor(viewportWidth, nextRail)));
    } else {
      setRight(clampWidth(origin.startWidth - delta, RIGHT_MIN, rightMax));
    }
  }

  function endResize(event: React.PointerEvent<HTMLDivElement>) {
    if (!resizeOrigin.current) return;
    resizeOrigin.current = null;
    setResizing(null);
    try {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    } catch { /* ignore */ }
  }

  function keyResize(side: "left" | "right", event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const stepPx = event.key === "ArrowRight" ? 12 : -12;
    if (side === "left") {
      setRail((value) => clampWidth(value + stepPx, RAIL_MIN, RAIL_MAX));
    } else {
      setRight((value) => clampWidth(value - stepPx, RIGHT_MIN, rightMax));
    }
  }

  const lessonSummaries = useMemo(
    () => course?.lessons.map((item) => ({ id: item.id, title: item.title })),
    [course],
  );
  const autoCodeInfo = useMemo(() => {
    if (!course || !chapter) return { context: "", path: undefined as string | undefined };
    if (course.builtIn) {
      const code = binding
        ? (buffers.current.get(bufferKey)?.text ?? diskFile?.text ?? "")
        : ensureScratchBuffer(buffers.current, bufferKey, course.starter).text;
      const focusPattern = chapterNumber !== undefined && chapterNumber >= 0
        ? `TODO ${String(chapterNumber + 1).padStart(2, "0")}`
        : undefined;
      return {
        context: extractAutoCodeContext(code, focusPattern),
        path: course.file,
      };
    }
    return { context: "", path: undefined as string | undefined };
  }, [course, chapter, chapterNumber, binding, bufferKey, diskFile?.text, scratchResetTick, codeChangeTick]);
  // lessonKey includes project, pack version, workspace and question. Reset replaces the buffer.
  const pageCheck = pageChecks[lessonKey];
  const checked = pageCheck?.snapshot;
  const activeBuffer = draft;
  const staleCheck = checked && (checked.buffer !== activeBuffer || checked.version !== activeBuffer?.version)
    ? "代码已修改，需重新测试"
    : checked?.left ? "已切换章节，需重新测试" : "";
  const currentLessonCheck = staleCheck ? undefined : pageCheck?.result;
  const currentPracticeState = !binding && !staleCheck && currentLessonCheck && pageCheck?.practice
    ? {
        attempts: pageCheck.practice.attempts,
        helpCount: pageCheck.practice.helpCount,
        streak: pageCheck.practice.streak,
        failedLabel:
          pageCheck.practice.failedIndex >= 0
            ? currentLessonCheck.cases[pageCheck.practice.failedIndex]?.name
            : undefined,
      }
    : undefined;

  const nodeStudyActive = Boolean(nodeStudyTarget && !widePageVisible && !graphVisible);
  const selectionScopeKey = nodeStudyActive && nodeStudyTarget
    ? `node/${nodeStudyTarget.packId}/${nodeStudyTarget.nodeId}`
    : lessonKey;
  const activeDigestScope = nodeStudyActive && nodeStudy
    ? `node:${nodeStudy.packId}:${nodeStudy.nodeId}`
    : `course:${project}`;
  const activeProjectDigest = nodeStudyActive ? (nodeStudy?.digest ?? null) : projectDigest;
  const includeFullProjectDigest = Boolean(activeProjectDigest && fullProjectDigestByScope[activeDigestScope] === activeProjectDigest.fetchedAt);

  function setIncludeFullProjectDigestFor(scopeKey: string, next: boolean) {
    setFullProjectDigestByScope((previous) => ({ ...previous, [scopeKey]: next ? activeProjectDigest?.fetchedAt ?? '' : '' }));
  }

  function updateNodeDigest(digest: ProjectDigest | null) {
    if (!nodeStudy) return;
    setNodeStudy(previous => previous && previous.packId === nodeStudy.packId && previous.nodeId === nodeStudy.nodeId
      ? { ...previous, digest } : previous);
    setIncludeFullProjectDigestFor(`node:${nodeStudy.packId}:${nodeStudy.nodeId}`, false);
  }

  function updateCourseDigest(digest: ProjectDigest | null) {
    if (lessonRef.current.split("/")[0] !== project) return;
    setProjectDigest(digest);
    setIncludeFullProjectDigestFor(`course:${project}`, false);
  }

  const tutorReferenceOptions = useMemo<TutorReferenceOption[]>(() => {
    const items: TutorReferenceOption[] = [];
    if (!graphVisible && !nodeStudyActive && course) {
      course.lessons.forEach((lesson, idx) => {
        if (lesson.id === step) return;
        items.push({
          kind: "chapter",
          id: lesson.id,
          label: lesson.title,
          sublabel: `第 ${idx + 1} 章`,
        });
      });
    }
    if (graphVisible) {
      if (knowledge) {
        for (const node of knowledge.nodes) {
          items.push({
            kind: "node",
            id: node.id,
            packId: knowledge.packId,
            label: node.title,
            sublabel: knowledge.title,
          });
        }
      }
    } else if (nodeStudyActive && nodeStudy) {
      if (knowledge && knowledge.packId === nodeStudy.packId) {
        for (const node of knowledge.nodes) {
          if (node.id === nodeStudy.nodeId) continue;
          items.push({
            kind: "node",
            id: node.id,
            packId: knowledge.packId,
            label: node.title,
            sublabel: knowledge.title,
          });
        }
      } else {
        const seenNodes = new Set<string>();
        for (const neighbor of nodeStudy.neighbors) {
          if (seenNodes.has(neighbor.id)) continue;
          seenNodes.add(neighbor.id);
          items.push({
            kind: "node",
            id: neighbor.id,
            packId: nodeStudy.packId,
            label: neighbor.title,
            sublabel: nodeStudy.packTitle,
          });
        }
      }
    } else if (course && knowledge && knowledge.packId === course.knowledgePack) {
      for (const node of knowledge.nodes) {
        items.push({
          kind: "node",
          id: node.id,
          packId: knowledge.packId,
          label: node.title,
          sublabel: knowledge.title,
        });
      }
    }
    if (!graphVisible && activeProjectDigest) {
      for (const fileItem of activeProjectDigest.files) {
        items.push({
          kind: "project_file",
          digestVersion: activeProjectDigest.fetchedAt,
          id: fileItem.path,
          label: fileItem.path,
          sublabel: fileItem.reason,
        });
      }
    }
    return items;
  }, [graphVisible, nodeStudyActive, nodeStudy, course, step, knowledge, activeProjectDigest]);

  const saveNoteTargets = useMemo<SaveNoteTarget[]>(() => {
    if (nodeStudyActive && nodeStudy) {
      return [{ packId: nodeStudy.packId, nodeId: nodeStudy.nodeId, title: nodeStudy.title }];
    }
    if (graphVisible) {
      if (graphContext?.nodeId) {
        return [{
          packId: knowledge?.packId ?? graphPack,
          nodeId: graphContext.nodeId,
          title: graphContext.nodeTitle,
        }];
      }
      if (knowledge) {
        return knowledge.nodes.map((node) => ({
          packId: knowledge.packId,
          nodeId: node.id,
          title: node.title,
        }));
      }
      return [];
    }
    if (course && chapter) {
      const packId = course.knowledgePack;
      if (chapter.knowledgeIds.length > 0) {
        return chapter.knowledgeIds.map((id) => {
          const matched = knowledge?.packId === packId
            ? knowledge.nodes.find((node) => node.id === id)
            : undefined;
          return { packId, nodeId: id, title: matched?.title ?? id };
        });
      }
      if (knowledge && knowledge.packId === packId) {
        return knowledge.nodes.map((node) => ({
          packId: knowledge.packId,
          nodeId: node.id,
          title: node.title,
        }));
      }
    }
    return [];
  }, [nodeStudyActive, nodeStudy, graphVisible, graphContext, knowledge, graphPack, course, chapter]);

  async function handleSaveReplyToNote(target: SaveNoteTarget, markdown: string) {
    const updated: NodeStudyData = await api(
      `/knowledge/nodes/${target.packId}/${target.nodeId}/append`,
      { markdown },
    );
    setNodeStudy((previous) => (
      previous && previous.packId === updated.packId && previous.nodeId === updated.nodeId
        ? updated
        : previous
    ));
    setKnowledge((previous) => {
      if (!previous || previous.packId !== updated.packId) return previous;
      const currentIds = previous.notedNodeIds ?? [];
      if (currentIds.includes(updated.nodeId)) return previous;
      return { ...previous, notedNodeIds: [...currentIds, updated.nodeId].sort() };
    });
  }

  function handleOpenNoteTarget(target: SaveNoteTarget) {
    const sameNode = Boolean(
      nodeStudyActive
      && nodeStudyTarget?.packId === target.packId
      && nodeStudyTarget?.nodeId === target.nodeId,
    );
    const openTargetNotes = () => {
      const nextTick = focusNotesTickRef.current + 1;
      focusNotesTickRef.current = nextTick;
      setFocusNotesRequest({ packId: target.packId, nodeId: target.nodeId, tick: nextTick });
      setPanel("学习");
      if (!sameNode) {
        const targetZone = zones.some((item) => item.id === target.packId) ? target.packId : activeZone;
        navigate({ kind: "node", zoneId: targetZone, packId: target.packId, nodeId: target.nodeId });
      }
    };
    if (sameNode) {
      openTargetNotes();
    } else {
      requestLeave(openTargetNotes);
    }
  }

  function resetLayout() {
    setRail(RAIL_DEFAULT);
    setRight(RIGHT_DEFAULT);
    setRailCollapsed(false);
    setRightCollapsed(false);
    writeStoredLayout(DEFAULT_LAYOUT);
    setLayoutResetNotice("已恢复默认布局。");
  }

  function dismissOnboarding() {
    setOnboardingDismissed(true);
    writeOnboardingDismissed();
  }

  function quoteToTutor(snippet: string) {
    const trimmed = snippet.trim().slice(0, 1200);
    if (!trimmed) return;
    if (tutor.current?.isSelfCheckActive()) {
      if (tutorRailApplicable) setRightCollapsed(false);
      setPanel("导师");
      tutor.current.notifySelfCheckNotice("当前处于知识点自检，请先退出自检后再引用正文提问。");
      return;
    }
    setSelected({
      key: selectionScopeKey,
      selection: trimmed,
      version: buffers.current.get(scope)?.version ?? 1,
      source: "reading",
    });
    if (tutorRailApplicable) setRightCollapsed(false);
    setPanel("导师");
    requestAnimationFrame(() => tutor.current?.focusInput());
  }

  function focusTutorInput() {
    if (tutorRailApplicable) setRightCollapsed(false);
    setPanel("导师");
    tutor.current?.focusInput();
    requestAnimationFrame(() => tutor.current?.focusInput());
  }

  function referenceProjectFile(filePath: string): ProjectFileAttachResult {
    const result = tutor.current?.attachProjectFile(filePath) ?? "unavailable";
    if (result !== "unavailable" && result !== "self_check") {
      if (tutorRailApplicable) setRightCollapsed(false);
      setPanel("导师");
    }
    return result;
  }

  const graphWide = Boolean(graphVisible && !widePageVisible && !nodeStudyActive && !graphTutorOpen);
  const shellView = widePageVisible ? "content" : graphWide ? "graph-wide" : undefined;
  const hasCompletedLesson = Boolean(
    course && Object.values(course.progress).some((state) => state === "completed"),
  );
  const showOnboarding = Boolean(
    !onboardingDismissed && !graphVisible && !widePageVisible && !nodeStudyTarget && !author
    && route.kind !== "author" && course && packsLoaded && !hasCompletedLesson
    && !allProjectPacks.some((item) => !item.builtIn) && !zones.some((item) => item.zoneKind === "custom"),
  );
  const headerContext = contentVisible
    ? "课程与内容"
    : memoryVisible
      ? "我的知识库"
      : graphVisible
        ? (knowledge ? `知识关系图谱 · ${knowledge.title}` : "知识关系图谱")
        : nodeStudyTarget
          ? `${nodeStudy?.packTitle ?? activeZoneInfo?.title ?? activeZone}　/　知识点 · ${nodeStudy?.title ?? nodeStudyTarget.nodeId}`
          : course
            ? `${domain}　/　${course.title}`
            : activeZoneInfo
              ? `${activeZoneInfo.title}　/　暂无课程`
              : "工程学习空间";

  const zoneSwitcher = zones.length > 0 ? (
    <div className="app-header-zone">
      <select
        className="app-zone-select"
        aria-label="切换学习专区"
        value={activeZone}
        onChange={(event) => { const id = event.target.value; requestLeave(() => selectZone(id)); }}
      >
        {zones.map((item) => (
          <option key={item.id} value={item.id}>
            {item.title}{item.zoneKind === "custom" ? " · 自建" : ""}
          </option>
        ))}
      </select>
    </div>
  ) : null;

  const layoutControls = (
    <div className="header-layout-controls" role="group" aria-label="工作台栏位控制">
      <button
        type="button"
        className="header-layout-btn"
        aria-label={railCollapsed ? "展开目录栏" : "收起目录栏"}
        title={railCollapsed ? "展开目录栏 (Alt+[)" : "收起目录栏 (Alt+[)"}
        aria-pressed={!railCollapsed}
        onClick={() => setRailCollapsed((value) => !value)}
      >
        <svg aria-hidden="true" width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
          <rect x="2.5" y="3.5" width="15" height="13" rx="2" />
          {!railCollapsed && <rect x="3.2" y="4.2" width="4.3" height="11.6" rx="1.2" fill="currentColor" fillOpacity="0.18" stroke="none" />}
          <path d="M7.5 3.5v13" />
        </svg>
      </button>
      {tutorRailApplicable && (
        <button
          type="button"
          className="header-layout-btn"
          aria-label={rightCollapsed ? "展开导师栏" : "收起导师栏"}
          title={rightCollapsed ? "展开导师栏 (Alt+])" : "收起导师栏 (Alt+])"}
          aria-pressed={!rightCollapsed}
          onClick={() => setRightCollapsed((value) => !value)}
        >
          <svg aria-hidden="true" width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
            <rect x="2.5" y="3.5" width="15" height="13" rx="2" />
            {!rightCollapsed && <rect x="12.5" y="4.2" width="4.3" height="11.6" rx="1.2" fill="currentColor" fillOpacity="0.18" stroke="none" />}
            <path d="M12.5 3.5v13" />
          </svg>
          {rightCollapsed && tutorCollapsedUnread && <span className="header-layout-unread" aria-hidden="true" />}
        </button>
      )}
      {railCollapsed && (
        <button
          type="button"
          className="header-layout-btn header-layout-reset"
          aria-label="重置布局"
          title="重置布局"
          onClick={resetLayout}
        >
          <svg aria-hidden="true" width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
            <path d="M4.5 10a5.5 5.5 0 1 0 1.4-3.7L4 8" />
            <path d="M4 4.2V8h3.8" />
          </svg>
        </button>
      )}
      {railCollapsed && !widePageVisible && (
        <button type="button" className="app-header-back" ref={collapsedContentTrigger}
          onClick={() => requestLeave(openContent)}>课程与内容</button>
      )}
    </div>
  );

  return (<>
    <div className="shell" hidden={Boolean(author) || route.kind === "author"} data-view={shellView}
      data-rail-collapsed={railCollapsed ? "true" : undefined}
      data-right-collapsed={tutorRailApplicable && rightCollapsed ? "true" : undefined}
      data-resizing={resizing ? "true" : undefined}
      style={{ "--left": rail + "px", "--right": right + "px" } as React.CSSProperties}>
      <AppHeader
        zoneSlot={zoneSwitcher}
        contextLabel={headerContext}
        rightSlot={layoutControls}
        actionLabel={widePageVisible ? "返回学习位置" : graphVisible ? "返回课程" : nodeStudyTarget ? "返回知识图谱" : undefined}
        actionRef={widePageVisible ? contentBack : undefined}
        onAction={widePageVisible ? returnFromContent : graphVisible ? returnToCourse : nodeStudyTarget ? () => requestLeave(returnToGraphFromNode) : undefined}
      />
      <div className="mobilebar" role="group" aria-label="学习工作台面板">
        <div className="mobilebar-tabs">
          {["章节", "学习", "导师"].map((p) => (
            <button key={p} aria-pressed={panel === p} onClick={() => setPanel(p)}>
              {p}
              {p === "导师" && tutorUnread && <span className="mobilebar-unread" aria-hidden="true" />}
            </button>
          ))}
        </div>
        {(nodeStudyActive && nodeStudy)
          ? <span className="mobilebar-course" title={nodeStudy.title}>{nodeStudy.title}</span>
          : course && <span className="mobilebar-course" title={course.title}>{course.title}</span>}
      </div>
      <div className="shell-body">
      <nav className={"rail pane " + (panel === "章节" ? "mobile-active" : "")}>
        <div className="rail-nav" role="navigation" aria-label="主导航">
          <button className="rail-link" aria-pressed={!graphVisible && !widePageVisible && !nodeStudyTarget}
            onClick={() => requestLeave(() => {
              if (widePageVisible) { returnFromContent(); return; }
              setPanel("学习");
              navigate({ kind: "course", zoneId: activeZone, project, step: project ? step : "", tab });
            })}>
            <svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round"><path d="M2 5q5-2 10 0 5-2 10 0v14q-5-2-10 0-5-2-10 0zM12 5v14"/></svg>学习
          </button>
          <button className="rail-link" ref={graphNavButton} aria-pressed={graphVisible || nodeStudyActive} onClick={() => requestLeave(() => showGraph())}><svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round"><path d="M11 7 5 17m8-10 6 10M7 19h10M15 5a3 3 0 1 1-6 0 3 3 0 1 1 6 0M7 19a3 3 0 1 1-6 0 3 3 0 1 1 6 0M23 19a3 3 0 1 1-6 0 3 3 0 1 1 6 0"/></svg>知识关系图谱</button>
          <button className="rail-link" aria-pressed={memoryVisible}
            onClick={() => requestLeave(() => openWidePage("memory"))}><svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round"><rect x="4" y="4" width="16" height="16" rx="2"/><path d="M8 9h8M8 13h8M8 17h5"/></svg>我的知识库</button>
          <button className="rail-link" ref={contentTrigger} aria-pressed={contentVisible}
            onClick={() => requestLeave(openContent)}><svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round"><path d="M2 7 12 2l10 5-10 5zM2 12l10 5 10-5M2 17l10 5 10-5"/></svg>课程与内容</button>
        </div>
        {widePageVisible ? (
          <section className="rail-recent" aria-label="最近学习">
            <small>最近学习</small>
            <strong>{returnFromContentRef.current?.title ?? course?.title ?? "暂无课程"}</strong>
            {(returnFromContentRef.current?.detail ?? (!returnFromContentRef.current ? chapter?.title : undefined))
              && <span>{returnFromContentRef.current?.detail ?? chapter?.title}</span>}
            <button type="button" onClick={returnFromContent}>返回学习</button>
          </section>
        ) : nodeStudyActive ? (
          <NodeStudyRail
            node={nodeStudy}
            loading={nodeStudyLoading}
            onSelectNeighbor={(nextId) => nodeStudyTarget && requestLeave(() => openNodeStudy(nodeStudyTarget.packId, nextId))}
            onOpenLesson={(id, owner, version) => requestLeave(() => openProject(owner, id, version))}
          />
        ) : !graphVisible && course && (() => {
          const completedCount = course.lessons.filter((item) => course.progress[item.id] === "completed").length;
          const totalCount = course.lessons.length;
          const pct = totalCount ? Math.round((completedCount / totalCount) * 100) : 0;
          return <section className="chapter-list" aria-label="课程章节">
            <h2>{course.title}</h2>
            <div className="course-progress" aria-label="课程进度">
              <div className="course-progress-meta">
                <span>学习进度</span>
                <small>{completedCount} / {totalCount}</small>
              </div>
              <div className="course-progress-bar" role="progressbar" aria-label="课程完成进度"
                aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
                <span style={{ width: `${pct}%` }} />
              </div>
            </div>
            {availableCourses.length > 1 && <label>
              当前项目<select value={project} aria-describedby={hasDraft ? "course-draft" : undefined}
                onChange={(e) => openProject(e.target.value)}>
                {availableCourses.map((item) =>
                  <option key={item.id} value={item.id}>{item.title} · {item.interactive ? "代码练习" : "阅读课"}</option>)}
              </select>
              {hasDraft && <small id="course-draft">本页草稿已自动暂存在当前浏览器。</small>}
            </label>}
            <div ref={chapterTrack} className="chapter-track">{course.lessons.map((lesson, index) => {
              const state = course.progress[lesson.id] ?? "new";
              const number = String(index + 1).padStart(2, "0");
              return <button className="chapter-link" key={lesson.id}
                aria-label={number + "　" + lesson.title} aria-description={progressLabels[state]}
                aria-pressed={activeChapter === lesson.id} data-chapter-active={activeChapter === lesson.id} onClick={() => go(lesson.id)}>
                <span className="chapter-number">{number}</span>
                <span className="chapter-title">{lesson.title}</span>
                <span className="chapter-state-dot" aria-hidden="true" data-progress={state}>
                  {state === "completed" ? "✓" : ""}
                </span>
              </button>;
            })}</div>
          </section>;
        })()}
        <div className="rail-footer">
          <button
            type="button"
            className="rail-footer-btn"
            ref={settingsTrigger}
            aria-haspopup="dialog"
            aria-expanded={settingsOpen}
            onClick={() => setSettingsOpen(true)}
          >
            <svg
              className="rail-footer-icon"
              width="14"
              height="14"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.4"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <circle cx="8" cy="8" r="2.3" />
              <path d="M8 1.75v1.5M8 12.75v1.5M1.75 8h1.5M12.75 8h1.5M3.58 3.58l1.06 1.06M11.36 11.36l1.06 1.06M12.42 3.58l-1.06 1.06M4.64 11.36l-1.06 1.06" />
            </svg>
            <span>导师设置</span>
          </button>
          {((!railCollapsed && hasCustomLayout) || layoutResetNotice) && (
            <div className="rail-layout-footer">
              {!railCollapsed && hasCustomLayout && (
                <button
                  type="button"
                  className="rail-reset-layout"
                  onClick={resetLayout}
                >
                  重置布局
                </button>
              )}
              {layoutResetNotice && <small className="rail-reset-status" role="status">{layoutResetNotice}</small>}
            </div>
          )}
        </div>
      </nav>
      <div className="pane-splitter pane-splitter-left" role="separator" tabIndex={0}
        aria-orientation="vertical" aria-label="调整导航栏宽度"
        aria-valuemin={RAIL_MIN} aria-valuemax={RAIL_MAX} aria-valuenow={rail}
        data-dragging={resizing === "left" || undefined}
        onPointerDown={(event) => startResize("left", event)}
        onPointerMove={moveResize}
        onPointerUp={endResize}
        onPointerCancel={endResize}
        onDoubleClick={() => setRail(RAIL_DEFAULT)}
        onKeyDown={(event) => keyResize("left", event)} />
      <main ref={lessonMainRef} tabIndex={-1} data-guidance={(route.kind === "course" && tab === "指导") || undefined}
        className={"lesson pane " + (panel === "学习" ? "mobile-active" : "")}>
        <div hidden={!contentVisible}>
          {contentError && <p role="alert">{contentError} <button onClick={() =>
            void refreshPacks().catch((error: Error) => setContentError(error.message))}>重新读取内容</button></p>}
          <LocalContent
            packs={packs}
            zones={zones}
            activeZone={activeZone}
            update={refreshPacks}
            onBundleInstalled={handleBundleInstalled}
            onPackInstalled={handlePackInstalled}
            courseProgress={courseProgress}
            openProject={(id) => openProject(id)}
            openGraph={(id) => showGraph(undefined, id)}
            openDraft={openAuthor}
            draftReload={draftReload}
            onRemovedProject={handleRemovedProject}
            onRemovedGraph={handleRemovedGraph}
            onOpenCreateZone={openCreateZoneDialog}
            onOpenMarkdown={openMarkdownImport}
            onCreateCourse={createZoneDraft}
            createBusy={zoneDraftBusy || !zones.some(zone => zone.id === activeZone)}
            createError={zoneDraftError}
            onCloneZone={cloneZone}
            onRemoveZone={removeZone}
            onExportZone={openExportZoneDialog}
          />
        </div>
        {memoryVisible && (
          <MemoryVault
            activeZone={activeZone}
            activeZoneTitle={activeZoneInfo?.title ?? activeZone}
            onOpenNodeNotes={(packId, nodeId) => handleOpenNoteTarget({ packId, nodeId, title: nodeId })}
          />
        )}
        <div hidden={widePageVisible}>
        {loadError && <div role="alert"><p>{loadError}</p><button onClick={() => setRetry((n) => n + 1)}>重新加载课程</button></div>}
        {project && !course && !loadError && <p role="status">正在加载课程…</p>}
        <div hidden={!graphVisible}>
          <header className="graph-heading">
            <div><small>{knowledge?.title ?? "知识包"}{knowledge && " · " + knowledge.version}</small>
              <h1 tabIndex={-1} ref={graphHeading}>知识关系图谱</h1>
            </div>
          </header>
          {graphError && <div role="alert">
            <p>{graphError}</p><button onClick={() => setGraphRetry((value) => value + 1)}>重新加载图谱</button>
          </div>}
          {!knowledge && !graphError && <p role="status">正在加载知识图谱…</p>}
          {graphOpened && knowledge && <Graph key={knowledge.packId} data={knowledge}
            tutorOpen={graphTutorOpen}
            onToggleTutor={() => {
              setGraphTutorOpen((open) => {
                const next = !open;
                if (next) setPanel("导师");
                else if (panelRef.current === "导师") setPanel("学习");
                return next;
              });
            }}
            open={(id, owner, version) => openProject(owner, id, version)} target={graphTarget}
            openTaggedGraph={(pack, id) => showGraph(id, pack, true)}
            onContextChange={handleGraphContextChange}
            onCloneZone={cloneZone}
            onExportZone={openExportZoneDialog}
            onZoneUpdated={handleZoneUpdated}
            creatorGuide={graphVisible && newZoneGuide === knowledge.packId ? {
              onDismiss: () => setNewZoneGuide(undefined),
              onMarkdown: openMarkdownImport,
              onBlank: () => void createZoneDraft(),
              busy: zoneDraftBusy,
              error: zoneDraftError,
            } : undefined}
            onOpenNode={openNodeStudy}
            settingsVersion={settingsVersion}
            onOpenSettings={() => setSettingsOpen(true)}
            zoneCourses={allProjectPacks
              .filter((item) => (item.knowledgePack ?? defaultZone) === knowledge.packId)
              .map((item) => ({ id: item.id, title: item.title }))}
            explaining={tutorBusy} explain={(relation) => {
              setGraphTutorOpen(true);
              setPanel("导师");
              tutor.current?.explain(relation);
            }} />}
        </div>
        {nodeStudyActive && (
          <NodeStudyMain
            guard={guard}
            node={nodeStudy}
            restoreNotes={returnNotesNode.current === nodeStudyPackId + "/" + nodeStudyNodeId}
            onNotesTabChange={(isNotes) => { nodeNotesTab.current = isNotes; }}
            loading={nodeStudyLoading}
            error={nodeStudyError}
            onRetry={() => setNodeStudyRetry((value) => value + 1)}
            onUpdated={(next) => {
              setNodeStudy(previous => previous?.packId === next.packId && previous.nodeId === next.nodeId
                ? { ...next, lessons: previous.lessons }
                : previous);
              setKnowledge((previous) => {
                if (!previous || previous.packId !== next.packId) return previous;
                let changed = false;
                let nextNoted = previous.notedNodeIds ?? [];
                const notedExists = nextNoted.includes(next.nodeId);
                const hasNote = Boolean(next.personal.markdown || next.personal.resources.length);
                if (hasNote && !notedExists) {
                  nextNoted = [...nextNoted, next.nodeId].sort();
                  changed = true;
                } else if (!hasNote && notedExists) {
                  nextNoted = nextNoted.filter((id) => id !== next.nodeId);
                  changed = true;
                }
                let nextMastered = previous.masteredNodeIds ?? [];
                const masteredExists = nextMastered.includes(next.nodeId);
                if (next.mastered && !masteredExists) {
                  nextMastered = [...nextMastered, next.nodeId].sort();
                  changed = true;
                } else if (!next.mastered && masteredExists) {
                  nextMastered = nextMastered.filter((id) => id !== next.nodeId);
                  changed = true;
                }
                return changed
                  ? { ...previous, notedNodeIds: nextNoted, masteredNodeIds: nextMastered }
                  : previous;
              });
            }}
            onDigestChange={updateNodeDigest}
            includeFullProjectDigest={includeFullProjectDigest}
            onIncludeFullProjectDigestChange={(include) => {
              if (nodeStudy) {
                setIncludeFullProjectDigestFor(`node:${nodeStudy.packId}:${nodeStudy.nodeId}`, include);
              }
            }}
            onFocusTutor={focusTutorInput}
            onReferenceProjectFile={referenceProjectFile}
            onQuoteToTutor={quoteToTutor}
            focusNotesRequest={focusNotesRequest}
            onConsumeFocusNotes={(tick) => {
              setFocusNotesRequest((previous) => (previous && previous.tick === tick ? null : previous));
            }}
            editMaterialRequest={editMaterialRequest}
            onConsumeEditMaterial={(tick) => {
              setEditMaterialRequest((previous) => (previous && previous.tick === tick ? null : previous));
            }}
            onStartSelfCheck={() => {
              setRightCollapsed(false);
              setPanel("导师");
              tutor.current?.startNodeSelfCheck();
            }}
            settingsVersion={settingsVersion}
            onOpenSettings={() => setSettingsOpen(true)}
          />
        )}
        <div className="workbench-chapter" hidden={graphVisible || nodeStudyActive} data-tab={tab}>
        {showOnboarding && (
          <aside className="onboarding-banner" aria-label="快速上手引导">
            <p className="onboarding-banner-copy">
              <strong>欢迎使用 DevLearn</strong> · 默认离线演示体验，约 1 分钟可接入已运行的 Ollama 或自己的 API Key。
            </p>
            <div className="onboarding-banner-actions">
              <button
                type="button"
                className="onboarding-banner-start"
                onClick={() => {
                  dismissOnboarding();
                  const firstStep = course?.lessons[0]?.id;
                  if (firstStep && step !== firstStep) {
                    go(firstStep);
                  } else if (tab !== "指导") {
                    selectTab("指导");
                  }
                  requestAnimationFrame(() => {
                    const target = lessonMainRef.current?.querySelector<HTMLElement>(
                      ".workbench-chapter h1, .lesson-guide",
                    );
                    if (target) {
                      if (!target.hasAttribute("tabindex")) target.tabIndex = -1;
                      target.focus({ preventScroll: false });
                    }
                  });
                }}
              >
                从第 1 章开始
              </button>
              <button
                type="button"
                onClick={() => {
                  dismissOnboarding();
                  requestLeave(() => showGraph());
                }}
              >
                浏览知识图谱
              </button>
              <button
                type="button"
                onClick={() => setSettingsOpen(true)}
              >
                配置 AI 模型
              </button>
              <button
                type="button"
                className="btn-ghost onboarding-banner-dismiss"
                aria-label="关闭新手引导"
                title="不再提示"
                onClick={dismissOnboarding}
              >
                不再提示
              </button>
            </div>
          </aside>
        )}
        {!project && (
          <section className="zone-empty-card" aria-label="当前专区暂无课程">
            <small>{activeZoneInfo?.title ?? activeZone}</small>
            <h1>当前专区暂无课程</h1>
            <p>{activeZoneInfo?.summary || "可以先在专区图谱中梳理核心知识点与关系，再为本专区新建一门阅读课。"}</p>
            <div className="actions">
              <button type="button" className="primary" onClick={() => showGraph(undefined, activeZone)}>
                查看专区图谱
              </button>
              <button type="button" disabled={zoneDraftBusy} onClick={() => void createZoneDraft()}>
                {zoneDraftBusy ? "正在创建…" : "新建阅读课"}
              </button>
            </div>
            {zoneDraftError && <p role="alert">{zoneDraftError}</p>}
          </section>
        )}
        {course && chapter && (
          <LessonPane
            activeChapter={activeChapter}
            course={course}
            chapter={chapter}
            chapterNumber={chapterNumber ?? 0}
            lessonKey={lessonKey}
            workspace={workspace}
            step={step}
            tab={tab}
            lessonTabs={lessonTabs}
            progress={progress}
            completionBusy={Boolean(status?.busy)}
            completionError={status?.error}
            knowledge={knowledge}
            bindings={bindings}
            binding={binding}
            diskFile={diskFile}
            diskError={diskError}
            dirty={dirty}
            hasDraft={hasDraft}
            stale={stale}
            tutorBusy={tutorBusy}
            bufferKey={bufferKey}
            buffers={buffers.current}
            previews={previews.current}
            scratchResetTick={scratchResetTick}
            pending={pending}
            appliedHere={appliedHere}
            appliedStatusRef={appliedStatus}
            diffHeadingRef={diffHeading}
            changeBusy={changeBusy}
            changeError={changeError}
            projectDigest={projectDigest}
            includeFullProjectDigest={includeFullProjectDigest}
            onIncludeFullProjectDigestChange={(include) => setIncludeFullProjectDigestFor(`course:${project}`, include)}
            onProjectDigestChange={updateCourseDigest}
            onResetScratch={resetScratch}
            onSelectTab={(nextTab) => { setChange(undefined); selectTab(nextTab); }}
            onShowGraph={(id, pack) => showGraph(id, pack)}
            onOpenNodeStudy={openNodeStudy}
            onTransfer={() => {
              setRightCollapsed(false);
              setPanel("导师");
              tutor.current?.transfer();
            }}
            onReviewSelfTest={(attempt) => {
              setRightCollapsed(false);
              setPanel("导师");
              tutor.current?.reviewSelfTest(attempt);
            }}
            onAskTutor={(result, item) => {
              setRightCollapsed(false);
              setPanel("导师");
              tutor.current?.ask(result, item);
            }}
            onFocusTutor={focusTutorInput}
            onReferenceProjectFile={referenceProjectFile}
            onQuoteToTutor={quoteToTutor}
            onChooseWorkspace={chooseWorkspace}
            onOpenBindingDialog={openBindingDialog}
            onComplete={() => void saveCompletion(true)}
            onUndoCompletion={() => void saveCompletion(false)}
            onGoChapter={go}
            onDiskChange={(operation, proposal) => void diskChange(operation, proposal)}
            onReloadFile={reloadFile}
            onCancelPending={() => { setChange(undefined); selectTab("编辑"); }}
            onSelection={(selection, version) => setSelected({ key: lessonKey, selection, version, source: "editor" })}
            onCodeChange={() => setCodeChangeTick((value) => value + 1)}
            currentPageCheck={pageCheck}
            staleCheck={staleCheck}
            onPageCheckChange={updatePageCheck}
          />
        )}
        </div>
        </div>
      </main>
      <div className="pane-splitter pane-splitter-right" role="separator" tabIndex={0}
        aria-orientation="vertical" aria-label="调整导师栏宽度"
        aria-valuemin={RIGHT_MIN} aria-valuemax={rightMax} aria-valuenow={right}
        data-dragging={resizing === "right" || undefined}
        onPointerDown={(event) => startResize("right", event)}
        onPointerMove={moveResize}
        onPointerUp={endResize}
        onPointerCancel={endResize}
        onDoubleClick={() => setRight(RIGHT_DEFAULT)}
        onKeyDown={(event) => keyResize("right", event)} />
      <div className={"mentor pane " + (panel === "导师" ? "mobile-active" : "")}>
        <Tutor ref={tutor} showingGraph={graphVisible}
          graphPackId={knowledge?.packId ?? graphPack}
          graphContext={graphVisible ? graphContext : undefined}
          onCloseGraphTutor={graphVisible && graphTutorOpen ? () => {
            setGraphTutorOpen(false);
            if (panelRef.current === "导师") setPanel("学习");
          } : undefined}
          nodeContext={nodeStudyActive && nodeStudy ? {
            packId: nodeStudy.packId,
            packTitle: nodeStudy.packTitle,
            nodeId: nodeStudy.nodeId,
            title: nodeStudy.title,
            type: nodeStudy.type,
          } : undefined}
          nodeMaterialDigest={nodeStudyActive && nodeStudy ? nodeStudy.materialDigest : undefined}
          nodeSelfCheckReady={nodeStudyActive && nodeStudy ? nodeStudy.selfCheckReady : undefined}
          onEditNodeMaterial={nodeStudyActive && nodeStudy ? () => {
            editMaterialTickRef.current += 1;
            setEditMaterialRequest({
              packId: nodeStudy.packId,
              nodeId: nodeStudy.nodeId,
              tick: editMaterialTickRef.current,
            });
          } : undefined}
          onBusy={setTutorBusy}
          workspace={workspace} project={project} offlineOnly={project !== builtin}
          projectDigest={activeProjectDigest}
          onDigestRefresh={nodeStudyActive ? updateNodeDigest : updateCourseDigest}
          includeFullProjectDigest={includeFullProjectDigest}
          onUseProjectIndex={() => setIncludeFullProjectDigestFor(activeDigestScope, false)}
          referenceOptions={tutorReferenceOptions}
          saveNoteTargets={saveNoteTargets}
          onSaveToNote={handleSaveReplyToNote}
          onOpenNoteTarget={handleOpenNoteTarget}
          step={step} lessons={lessonSummaries} file={course?.file} plainReading={plainReading}
          hasLessonContent={Boolean(chapter?.markdown?.trim())}
          hasPagePractice={Boolean(course?.builtIn)}
          chapterNumber={chapterNumber} chapterObjective={chapter?.objective}
          title={chapter?.title}
          packVersion={chapter ? course?.version : undefined} courseQuestion={course?.question}
          disk={binding ? { writable: binding.writable, dirty, revision: diskError ? undefined : diskFile?.revision } : undefined}
          settingsVersion={settingsVersion}
          sessionsClearedTick={sessionsClearedTick}
          onOpenSettings={() => setSettingsOpen(true)}
          onProposal={(id) => void diskChange("proposal", id)}
          selection={selected.key === selectionScopeKey ? selected.selection : ""}
          selectionSource={selected.key === selectionScopeKey ? selected.source : undefined}
          autoCodeContext={autoCodeInfo.context}
          autoCodePath={autoCodeInfo.path}
          check={currentLessonCheck}
          practiceState={currentPracticeState}
          onClearSelection={() => setSelected((prev) => ({ ...prev, selection: "" }))}
          version={selected.key === lessonKey ? selected.version : (buffers.current.get(scope)?.version ?? 1)}
          onPracticeHelp={(result) => {
            if (lessonRef.current !== lessonKey) return;
            setPageChecks(previous => {
              const check = previous[lessonKey];
              const { practice, snapshot } = check ?? {};
              if (!practice || check.result !== result || !snapshot || snapshot.buffer.version !== snapshot.version) return previous;
              return { ...previous, [lessonKey]: { ...check, practice: { ...practice, helpCount: practice.helpCount + 1 } } };
            });
          }}
          onCompleted={(context) => updateProgress(context.project, context.workspace, context.step, context.packVersion, "learning")}
          onReplyArrived={() => {
            if (panelRef.current !== "导师") setTutorUnread(true);
            if (viewportWidthRef.current > 850 && tutorRailApplicableRef.current && rightCollapsedRef.current) {
              setTutorCollapsedUnread(true);
            }
          }} />
      </div>
      </div>
      <BindingDialog
        open={bindingForm && project === builtin}
        binding={binding}
        root={bindingRoot}
        action={bindingAction}
        preview={bindingPreview}
        error={bindingError}
        busy={bindingBusy}
        pickingFolder={pickingFolder}
        onRootChange={(value) => { setBindingRoot(value); setBindingPreview(undefined); }}
        onActionChange={(value) => { setBindingAction(value); setBindingPreview(undefined); }}
        onChooseFolder={() => void changeBinding("choose")}
        onPreview={() => void changeBinding("preview")}
        onConfirm={() => void changeBinding("confirm")}
        onUnbind={() => void changeBinding("unbind")}
        onClose={closeBindingDialog}
      />
      {zoneDialogOpen && (
        <div
          className="app-dialog-backdrop"
          role="presentation"
          onClick={(event) => {
            if (event.target === event.currentTarget && !zoneBusy) closeCreateZoneDialog();
          }}
        >
          <div className="app-dialog" role="dialog" aria-modal="true" aria-label="新建学习专区">
            <header className="app-dialog-header">
              <h2>新建学习专区</h2>
              <button type="button" disabled={zoneBusy} onClick={closeCreateZoneDialog}>关闭</button>
            </header>
            <form className="settings-dialog-form" onSubmit={(event) => void submitCreateZone(event)}>
              <label>
                专区名称
                <input
                  ref={zoneTitleRef}
                  required
                  maxLength={64}
                  disabled={zoneBusy}
                  placeholder="例如：系统设计 / 前端工程"
                  value={zoneTitleInput}
                  onChange={(event) => setZoneTitleInput(event.target.value)}
                />
              </label>
              <label>
                专区简介（可选）
                <textarea
                  rows={3}
                  maxLength={240}
                  disabled={zoneBusy}
                  placeholder="简要说明这个专区想沉淀的知识主线或学习目标"
                  value={zoneSummaryInput}
                  onChange={(event) => setZoneSummaryInput(event.target.value)}
                />
              </label>
              {zoneDialogError && <p role="alert">{zoneDialogError}</p>}
              <div className="actions">
                <button type="submit" className="primary" disabled={zoneBusy}>
                  {zoneBusy ? "正在创建…" : "创建并进入图谱"}
                </button>
                <button type="button" disabled={zoneBusy} onClick={closeCreateZoneDialog}>
                  取消
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
    {confirming && <dialog className="app-dialog" aria-label="处理未保存编辑"
      ref={(dialog) => { if (dialog && !dialog.open) dialog.showModal(); }}
      onCancel={(event) => { event.preventDefault(); void decide("stay"); }}>
      <p>离开前怎样处理未保存的编辑？</p>
      {failure && <p role="alert">{failure}</p>}
      <div className="actions">
        <button disabled={saving} onClick={() => void decide("stay")}>继续编辑</button>
        <button disabled={saving} onClick={() => void decide("discard")}>放弃修改</button>
        <button disabled={saving} className="primary" onClick={() => void decide("save")}>保存并离开</button>
      </div>
    </dialog>}
    {author && <Author
      guard={guard}
      requestLeave={requestLeave}
      key={author.id}
      initial={author}
      packs={packs}
      settingsVersion={settingsVersion}
      onOpenSettings={() => setSettingsOpen(true)}
      onExportPublished={(zoneId, courseId, trigger) => openExportZoneDialog(zoneId, trigger, courseId)}
      learn={async (id) => {
        const [nextPacks, nextZones] = await Promise.all([api("/packs"), api("/zones")]);
        setPacks(nextPacks);
        setZones(nextZones);
        setGraphRetry((value) => value + 1);
        setRetry((value) => value + 1);
        setAuthor(undefined);
        setDraftReload((value) => value + 1);
        openProject(id, undefined, undefined, nextPacks);
      }}
      close={() => {
        setAuthor(undefined);
        setDraftReload((value) => value + 1);
        setRetry((value) => value + 1);
        navigate({ kind: "content", zoneId: activeZone });
        void refreshPacks().catch((error: Error) => setContentError(error.message));
        requestAnimationFrame(() => document.querySelector<HTMLElement>(".content-task-tabs [aria-selected=true]")?.focus());
      }}
    />}
    <TutorSettingsDialog
      open={settingsOpen}
      onClose={closeSettingsDialog}
      onSaved={() => setSettingsVersion((value) => value + 1)}
      onSessionsCleared={() => setSessionsClearedTick((value) => value + 1)}
    />
    {markdownEntry && markdownTarget && <MarkdownImportDialog
      zoneId={markdownEntry.zoneId}
      zoneTitle={markdownTarget.title}
      onClose={closeMarkdownImport}
      onCreated={(draft) => {
        setDraftReload(value => value + 1);
        if (markdownCurrent.current !== markdownEntry || activeZoneRef.current !== markdownEntry.zoneId
          || !sameHashRoute(markdownEntry.origin, routeRef.current)) return;
        setMarkdownEntry(undefined);
        markdownEntry.onCreated?.();
        openAuthor(draft);
      }}
    />}
    <ZoneBundleExportDialog
      zoneId={zoneExport?.zoneId ?? null}
      courseId={zoneExport?.courseId}
      onClose={closeExportZoneDialog}
    />
  </>);
}
