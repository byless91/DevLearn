import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { api, ApiError, errorMessage } from "./api";
import { AppHeader } from "./AppHeader";
import { BindingDialog } from "./BindingDialog";
import { Tutor, type TutorControls } from "./Tutor";
import type { SaveNoteTarget, TutorReferenceOption } from "./TutorThread";
import { TutorSettingsDialog } from "./TutorSettingsDialog";
import { ZoneBundleExportDialog } from "./ZoneBundleExportDialog";
import { Graph, type GraphMentorContext, type Knowledge } from "./Graph";
import { LocalContent, type Pack, type ZoneSummary } from "./LocalContent";
import { NodeStudyMain, NodeStudyRail, type NodeStudyData } from "./NodeStudy";
import { Author, type Draft as AuthorDraft } from "./Author";
import { useChapterMarker } from "./AuthorPresentation";
import {
  clearScratch,
  ensureScratchBuffer,
  extractAutoCodeContext,
  formatTestSummary,
  isPlainReadingCourse,
  LessonPane,
  type Binding,
  type BufferDraft as Draft,
  type Change,
  type ChangeError,
  type Course,
  type DiskFile,
  type LessonTab,
  type Progress,
  type ProjectDigest,
  type Step,
} from "./LessonPane";
import type { CheckResult } from "./ExercisePanel";
import type { components } from "./schema";

const builtin = "mini-agent";
const defaultZone = "agent-development";
const zoneStorageKey = "devlearn.activeZone";
const VALID_LESSON_TABS: readonly LessonTab[] = ["指导", "编辑", "Diff", "测试"];
type WorkspaceId = string;
type Preview = components["schemas"]["Preview"];
type FolderSelection = components["schemas"]["FolderSelection"];

type HashRoute =
  | { kind: "course"; zoneId: string; project: string; step: string; tab?: LessonTab }
  | { kind: "graph"; zoneId: string; nodeId?: string }
  | { kind: "node"; zoneId: string; packId: string; nodeId: string }
  | { kind: "content"; zoneId: string }
  | { kind: "author"; draftId: string };

function safeDecodeSegment(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

function parseHashRoute(rawHash: string): HashRoute | null {
  const body = rawHash.startsWith("#") ? rawHash.slice(1) : rawHash;
  if (!body.startsWith("/")) return null;
  const queryIdx = body.indexOf("?");
  const pathPart = queryIdx >= 0 ? body.slice(0, queryIdx) : body;
  const queryPart = queryIdx >= 0 ? body.slice(queryIdx + 1) : "";
  const rawSegments = pathPart.split("/").filter(Boolean);
  const segments: string[] = [];
  for (const seg of rawSegments) {
    const decoded = safeDecodeSegment(seg);
    if (!decoded) return null;
    segments.push(decoded);
  }
  const params = new URLSearchParams(queryPart);
  if (segments[0] === "author" && segments.length === 2) {
    return { kind: "author", draftId: segments[1] };
  }
  if (segments[0] !== "zone" || segments.length < 3) return null;
  const zoneId = segments[1];
  const viewKind = segments[2];
  if (viewKind === "content" && segments.length === 3) {
    return { kind: "content", zoneId };
  }
  if (viewKind === "graph" && segments.length === 3) {
    const nodeId = params.get("node") || undefined;
    return { kind: "graph", zoneId, nodeId };
  }
  if (viewKind === "node" && segments.length === 5) {
    return { kind: "node", zoneId, packId: segments[3], nodeId: segments[4] };
  }
  if (viewKind === "course" && segments.length === 3) {
    return { kind: "course", zoneId, project: "", step: "" };
  }
  if (viewKind === "course" && segments.length === 5) {
    const rawTab = params.get("tab");
    const tab = rawTab && (VALID_LESSON_TABS as readonly string[]).includes(rawTab)
      ? (rawTab as LessonTab)
      : undefined;
    return { kind: "course", zoneId, project: segments[3], step: segments[4], tab };
  }
  return null;
}

function formatHashRoute(route: HashRoute): string {
  const enc = encodeURIComponent;
  if (route.kind === "author") {
    return `#/author/${enc(route.draftId)}`;
  }
  if (route.kind === "content") {
    return `#/zone/${enc(route.zoneId)}/content`;
  }
  if (route.kind === "graph") {
    return `#/zone/${enc(route.zoneId)}/graph` + (route.nodeId ? `?node=${enc(route.nodeId)}` : "");
  }
  if (route.kind === "node") {
    return `#/zone/${enc(route.zoneId)}/node/${enc(route.packId)}/${enc(route.nodeId)}`;
  }
  if (!route.project) {
    return `#/zone/${enc(route.zoneId)}/course`;
  }
  const tabSuffix = route.tab && route.tab !== "指导" ? `?tab=${enc(route.tab)}` : "";
  return `#/zone/${enc(route.zoneId)}/course/${enc(route.project)}/${enc(route.step)}${tabSuffix}`;
}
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

export function Workspace() {
  const initialZone = readStoredZone();
  const [activeZone, setActiveZone] = useState(initialZone);
  const [zones, setZones] = useState<ZoneSummary[]>([]);
  const [zoneDialogOpen, setZoneDialogOpen] = useState(false);
  const [zoneTitleInput, setZoneTitleInput] = useState("");
  const [zoneSummaryInput, setZoneSummaryInput] = useState("");
  const [zoneBusy, setZoneBusy] = useState(false);
  const [zoneDialogError, setZoneDialogError] = useState("");
  const zoneDialogTrigger = useRef<HTMLElement | null>(null);
  const zoneTitleRef = useRef<HTMLInputElement>(null);
  const [exportZoneId, setExportZoneId] = useState<string | null>(null);
  const exportDialogTrigger = useRef<HTMLElement | null>(null);
  const [zoneDraftBusy, setZoneDraftBusy] = useState(false);
  const [zoneDraftError, setZoneDraftError] = useState("");
  const [project, setProject] = useState(initialZone === defaultZone ? builtin : "");
  const [projectDigest, setProjectDigest] = useState<ProjectDigest | null>(null);
  const [fullProjectDigestByScope, setFullProjectDigestByScope] = useState<Record<string, boolean>>({});
  const [linkVersion, setLinkVersion] = useState<string>();
  const [packs, setPacks] = useState<Pack[]>([]);
  const [contentVisible, setContentVisible] = useState(false);
  const [author, setAuthor] = useState<AuthorDraft>();
  const [draftReload, setDraftReload] = useState(0);
  const [contentError, setContentError] = useState("");
  const contentBack = useRef<HTMLButtonElement>(null);
  const contentTrigger = useRef<HTMLButtonElement>(null);
  const [workspace, setWorkspace] = useState<WorkspaceId>("practice-a");
  const [bindings, setBindings] = useState<Binding[]>([]);
  const [bindingForm, showBindingForm] = useState(false);
  const bindingTrigger = useRef<HTMLElement | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsVersion, setSettingsVersion] = useState(0);
  const [sessionsClearedTick, setSessionsClearedTick] = useState(0);
  const settingsTrigger = useRef<HTMLButtonElement>(null);
  const [hashBootstrapped, setHashBootstrapped] = useState(false);
  const packsRef = useRef<Pack[]>([]);
  packsRef.current = packs;
  const zonesRef = useRef<ZoneSummary[]>([]);
  zonesRef.current = zones;
  const authorRef = useRef<AuthorDraft | undefined>(author);
  authorRef.current = author;
  const lastHashRef = useRef<string>("");
  const lastRouteRef = useRef<HashRoute | null>(null);
  const pendingReplaceHashRef = useRef<boolean>(true);
  const applyingHashRef = useRef<boolean>(false);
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
  const [step, setStep] = useState<Step>("messages");
  const [tab, setTab] = useState<LessonTab>("指导");
  const [graphOpened, setGraphOpened] = useState(false);
  const [graphVisible, setGraphVisible] = useState(false);
  const [graphTutorOpen, setGraphTutorOpen] = useState(false);
  const [knowledge, setKnowledge] = useState<Knowledge>();
  const [graphPack, setGraphPack] = useState(initialZone);
  const [graphError, setGraphError] = useState("");
  const [graphRetry, setGraphRetry] = useState(0);
  const [graphTarget, setGraphTarget] = useState<{ id: string; fromTag?: boolean }>();
  const [graphContext, setGraphContext] = useState<GraphMentorContext>();
  const [nodeStudyTarget, setNodeStudyTarget] = useState<{ packId: string; nodeId: string } | null>(null);
  const [nodeStudy, setNodeStudy] = useState<NodeStudyData | null>(null);
  const [nodeStudyLoading, setNodeStudyLoading] = useState(false);
  const [nodeStudyError, setNodeStudyError] = useState("");
  const [nodeStudyRetry, setNodeStudyRetry] = useState(0);
  const graphHeading = useRef<HTMLHeadingElement>(null);
  const graphTrigger = useRef<HTMLElement | null>(null);
  const graphNavButton = useRef<HTMLButtonElement>(null);
  const tutor = useRef<TutorControls>(null);
  const [tutorBusy, setTutorBusy] = useState(false);
  const [tutorUnread, setTutorUnread] = useState(false);
  const [panel, setPanel] = useState("学习");
  const panelRef = useRef(panel);
  panelRef.current = panel;
  const [views, setViews] = useState<Partial<Record<WorkspaceId, Course>>>({});
  const [loadError, setLoadError] = useState("");
  const [retry, setRetry] = useState(0);
  const [completion, setCompletion] = useState<{ key: string; busy: boolean; error: string }>();
  const [selected, setSelected] = useState<{
    key: string;
    selection: string;
    version: number;
    source: "editor" | "reading";
  }>({ key: "", selection: "", version: 1, source: "editor" });
  const [trustedCustomCourses, setTrustedCustomCourses] = useState<string[]>([]);
  const [scratchResetTick, setScratchResetTick] = useState(0);
  const [codeChangeTick, setCodeChangeTick] = useState(0);
  const [latestPageChecks, setLatestPageChecks] = useState<Record<string, CheckResult>>({});
  const buffers = useRef(new Map<string, Draft>());
  const positions = useRef(new Map<string, { step: Step; workspace: WorkspaceId; tab: LessonTab }>());
  const previews = useRef(new Map<string, Draft>());
  const [rail, setRail] = useState(RAIL_DEFAULT);
  const [right, setRight] = useState(RIGHT_DEFAULT);
  const [viewportWidth, setViewportWidth] = useState(() => (typeof window !== "undefined" ? window.innerWidth : 1440));
  const rightMax = viewportWidth > 850 ? rightMaxFor(viewportWidth, rail) : RIGHT_MAX_CEIL;
  const [layoutResetNotice, setLayoutResetNotice] = useState("");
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
  const activeChapter = !graphVisible && !contentVisible && !nodeStudyTarget ? step : "";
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
  const status = completion?.key === lessonKey ? completion : undefined;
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
  const domain = zones.find((item) => item.id === (course?.knowledgePack ?? activeZone))?.title
    ?? packs.find((item) => item.kind === "knowledge" && item.id === (course?.knowledgePack ?? activeZone))?.title
    ?? (knowledge?.packId === (course?.knowledgePack ?? activeZone) ? knowledge?.title : course?.knowledgePack ?? activeZone);

  useEffect(() => { if (appliedHere) appliedStatus.current?.focus(); }, [appliedHere]);
  useEffect(() => { if (pending) diffHeading.current?.focus(); }, [pending]);
  useEffect(() => { if (panel === "导师") setTutorUnread(false); }, [panel]);
  useEffect(() => {
    if (tab === "测试" && !binding?.writable) {
      pendingReplaceHashRef.current = true;
      setTab(course?.builtIn ? "编辑" : "指导");
    }
  }, [tab, binding?.writable, course?.builtIn]);
  useEffect(() => {
    if (plainReading && tab !== "指导") {
      pendingReplaceHashRef.current = true;
      setTab("指导");
    }
  }, [plainReading, tab]);
  useEffect(() => {
    if (rail !== RAIL_DEFAULT || right !== RIGHT_DEFAULT) setLayoutResetNotice("");
  }, [rail, right]);
  useEffect(() => {
    const onResize = () => {
      const nextWidth = window.innerWidth;
      setViewportWidth(nextWidth);
      if (nextWidth <= 850) return;
      setRail((currentRail) => {
        const clampedRail = clampWidth(currentRail, RAIL_MIN, RAIL_MAX);
        setRight((currentRight) => clampWidth(currentRight, RIGHT_MIN, rightMaxFor(nextWidth, clampedRail)));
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

  async function refreshPacks() {
    const [nextPacks, nextZones] = await Promise.all([api("/packs"), api("/zones")]);
    setPacks(nextPacks);
    setZones(nextZones);
    setContentError("");
    setGraphRetry((value) => value + 1);
  }

  function applyHashRoute(
    route: HashRoute | null,
    loadedPacks: Pack[],
    loadedZones: ZoneSummary[],
    options: { isInitial: boolean },
  ) {
    const resolveZone = (candidate?: string) => {
      if (candidate && loadedZones.some((item) => item.id === candidate)) return candidate;
      if (loadedZones.some((item) => item.id === defaultZone)) return defaultZone;
      return loadedZones[0]?.id ?? defaultZone;
    };
    const firstCourseInZone = (zoneId: string) =>
      loadedPacks.find((item) => item.kind === "project" && (item.knowledgePack ?? defaultZone) === zoneId)?.id ?? "";

    const fallbackToDefault = () => {
      const z = resolveZone(activeZone);
      pendingReplaceHashRef.current = true;
      setAuthor(undefined);
      setActiveZone(z);
      setGraphPack(z);
      writeStoredZone(z);
      setProject((currentProject) => {
        const zoneCourses = loadedPacks.filter(
          (item) => item.kind === "project" && (item.knowledgePack ?? defaultZone) === z,
        );
        if (currentProject && zoneCourses.some((item) => item.id === currentProject)) return currentProject;
        return zoneCourses[0]?.id ?? "";
      });
      setGraphVisible(false);
      setContentVisible(false);
      setNodeStudyTarget(null);
      if (options.isInitial) setHashBootstrapped(true);
    };

    if (!route) {
      if (options.isInitial) {
        const z = resolveZone(activeZone);
        pendingReplaceHashRef.current = true;
        if (z !== activeZone) {
          setActiveZone(z);
          setGraphPack(z);
          writeStoredZone(z);
        }
        setProject((currentProject) => {
          const zoneCourses = loadedPacks.filter(
            (item) => item.kind === "project" && (item.knowledgePack ?? defaultZone) === z,
          );
          if (currentProject && zoneCourses.some((item) => item.id === currentProject)) return currentProject;
          return zoneCourses[0]?.id ?? "";
        });
        setHashBootstrapped(true);
        return;
      }
      fallbackToDefault();
      return;
    }

    if (route.kind === "author") {
      if (authorRef.current?.id === route.draftId) {
        if (options.isInitial) setHashBootstrapped(true);
        return;
      }
      void api("/author/drafts/" + encodeURIComponent(route.draftId))
        .then((loadedDraft: AuthorDraft) => {
          setAuthor(loadedDraft);
          if (options.isInitial) setHashBootstrapped(true);
        })
        .catch(() => {
          fallbackToDefault();
        });
      return;
    }

    setAuthor(undefined);
    if (route.kind === "content") {
      const z = resolveZone(route.zoneId);
      if (z !== route.zoneId) pendingReplaceHashRef.current = true;
      setActiveZone(z);
      setGraphPack(z);
      writeStoredZone(z);
      setProject((currentProject) => {
        const zoneCourses = loadedPacks.filter(
          (item) => item.kind === "project" && (item.knowledgePack ?? defaultZone) === z,
        );
        if (currentProject && zoneCourses.some((item) => item.id === currentProject)) return currentProject;
        return zoneCourses[0]?.id ?? "";
      });
      setContentVisible(true);
      setGraphVisible(false);
      setNodeStudyTarget(null);
      setPanel("学习");
      if (options.isInitial) setHashBootstrapped(true);
      return;
    }

    if (route.kind === "graph") {
      const z = resolveZone(route.zoneId);
      if (z !== route.zoneId) pendingReplaceHashRef.current = true;
      setActiveZone(z);
      setGraphPack(z);
      writeStoredZone(z);
      setProject((currentProject) => {
        const zoneCourses = loadedPacks.filter(
          (item) => item.kind === "project" && (item.knowledgePack ?? defaultZone) === z,
        );
        if (currentProject && zoneCourses.some((item) => item.id === currentProject)) return currentProject;
        return zoneCourses[0]?.id ?? "";
      });
      setGraphTarget(route.nodeId ? { id: route.nodeId } : undefined);
      setGraphOpened(true);
      setGraphVisible(true);
      setContentVisible(false);
      setNodeStudyTarget(null);
      setPanel("学习");
      if (options.isInitial) setHashBootstrapped(true);
      return;
    }

    if (route.kind === "node") {
      const validPack =
        loadedZones.some((item) => item.id === route.packId)
        || loadedPacks.some((item) => item.kind === "knowledge" && item.id === route.packId);
      if (!validPack) {
        fallbackToDefault();
        return;
      }
      const z = loadedZones.some((item) => item.id === route.zoneId)
        ? route.zoneId
        : resolveZone(route.packId);
      if (z !== route.zoneId) pendingReplaceHashRef.current = true;
      setActiveZone(z);
      setGraphPack(z);
      writeStoredZone(z);
      setProject((currentProject) => {
        const zoneCourses = loadedPacks.filter(
          (item) => item.kind === "project" && (item.knowledgePack ?? defaultZone) === z,
        );
        if (currentProject && zoneCourses.some((item) => item.id === currentProject)) return currentProject;
        return zoneCourses[0]?.id ?? "";
      });
      setNodeStudyTarget({ packId: route.packId, nodeId: route.nodeId });
      setGraphVisible(false);
      setContentVisible(false);
      setPanel("学习");
      if (options.isInitial) setHashBootstrapped(true);
      return;
    }

    // route.kind === "course"
    const matchedCourse = route.project
      ? loadedPacks.find((item) => item.kind === "project" && item.id === route.project)
      : undefined;
    if (matchedCourse) {
      const z = resolveZone(matchedCourse.knowledgePack ?? route.zoneId);
      if (z !== route.zoneId) pendingReplaceHashRef.current = true;
      setActiveZone(z);
      setGraphPack(z);
      writeStoredZone(z);
      setProject(matchedCourse.id);
      if (route.step) setStep(route.step);
      setTab(route.tab ?? "指导");
      setLinkVersion(undefined);
      setGraphVisible(false);
      setContentVisible(false);
      setNodeStudyTarget(null);
      setPanel("学习");
      if (options.isInitial) setHashBootstrapped(true);
      return;
    }

    const z = resolveZone(route.zoneId);
    const fallbackProject = firstCourseInZone(z);
    if (z !== route.zoneId || route.project !== fallbackProject) {
      pendingReplaceHashRef.current = true;
    }
    setActiveZone(z);
    setGraphPack(z);
    writeStoredZone(z);
    setProject(fallbackProject);
    setStep("messages");
    setTab("指导");
    setGraphVisible(false);
    setContentVisible(false);
    setNodeStudyTarget(null);
    setPanel("学习");
    if (options.isInitial) setHashBootstrapped(true);
  }

  useEffect(() => {
    void Promise.all([api("/packs"), api("/zones")])
      .then(([loadedPacks, loadedZones]: [Pack[], ZoneSummary[]]) => {
        setPacks(loadedPacks);
        setZones(loadedZones);
        const initialHash = window.location.hash;
        lastHashRef.current = initialHash;
        const parsed = parseHashRoute(initialHash);
        applyHashRoute(parsed, loadedPacks, loadedZones, { isInitial: true });
      })
      .catch((error: Error) => {
        setContentError(error.message);
        setHashBootstrapped(true);
      });
  }, []);

  useEffect(() => {
    if (!hashBootstrapped) return;
    const handleHashNavigation = () => {
      const raw = window.location.hash;
      if (raw === lastHashRef.current) return;
      lastHashRef.current = raw;
      applyingHashRef.current = true;
      const parsed = parseHashRoute(raw);
      applyHashRoute(parsed, packsRef.current, zonesRef.current, { isInitial: false });
    };
    window.addEventListener("hashchange", handleHashNavigation);
    window.addEventListener("popstate", handleHashNavigation);
    return () => {
      window.removeEventListener("hashchange", handleHashNavigation);
      window.removeEventListener("popstate", handleHashNavigation);
    };
  }, [hashBootstrapped]);

  useEffect(() => {
    if (!hashBootstrapped) return;
    const currentRoute: HashRoute = author
      ? { kind: "author", draftId: author.id }
      : contentVisible
        ? { kind: "content", zoneId: activeZone }
        : nodeStudyTarget
          ? { kind: "node", zoneId: activeZone, packId: nodeStudyTarget.packId, nodeId: nodeStudyTarget.nodeId }
          : graphVisible
            ? { kind: "graph", zoneId: graphPack || activeZone, nodeId: graphContext?.nodeId ?? graphTarget?.id }
            : { kind: "course", zoneId: activeZone, project, step, tab };
    const desiredHash = formatHashRoute(currentRoute);
    const prevRoute = lastRouteRef.current;
    const isGraphNodeOnlyUpdate = Boolean(
      prevRoute?.kind === "graph"
      && currentRoute.kind === "graph"
      && prevRoute.zoneId === currentRoute.zoneId,
    );
    if (window.location.hash === desiredHash) {
      lastHashRef.current = desiredHash;
      lastRouteRef.current = currentRoute;
      applyingHashRef.current = false;
      pendingReplaceHashRef.current = false;
      return;
    }
    if (pendingReplaceHashRef.current || applyingHashRef.current || isGraphNodeOnlyUpdate) {
      window.history.replaceState(null, "", desiredHash);
    } else {
      window.history.pushState(null, "", desiredHash);
    }
    lastHashRef.current = desiredHash;
    lastRouteRef.current = currentRoute;
    applyingHashRef.current = false;
    pendingReplaceHashRef.current = false;
  }, [
    hashBootstrapped,
    author,
    contentVisible,
    nodeStudyTarget,
    graphVisible,
    graphPack,
    graphContext?.nodeId,
    graphTarget?.id,
    activeZone,
    project,
    step,
    tab,
  ]);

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
  useEffect(() => { if (contentVisible) contentBack.current?.focus(); }, [contentVisible]);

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

  function chooseWorkspace(id: string) {
    setSelected({ key: "", selection: "", version: 1, source: "editor" });
    setDiskError("");
    setChange(undefined);
    setChangeError(undefined);
    if (tab === "测试") setTab("指导");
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
        setTab("编辑");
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
        setTab("Diff");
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
        setTab("编辑");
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

  function resetScratch() {
    if (!course?.builtIn || binding) return;
    clearScratch(bufferKey);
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
        setGraphVisible(false);
        setPanel("学习");
        setBindingPreview(undefined);
        setBindingRoot("");
        showBindingForm(false);
      } else if (operation === "unbind" && binding) {
        await api("/workspaces/" + binding.id + "/unbind", {});
        setBindings((items) => items.filter((item) => item.id !== binding.id));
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
    if (!nodeStudyTarget) {
      setNodeStudy(null);
      setNodeStudyError("");
      setNodeStudyLoading(false);
      return;
    }
    let active = true;
    setNodeStudyLoading(true);
    setNodeStudyError("");
    void api(`/knowledge/nodes/${nodeStudyTarget.packId}/${nodeStudyTarget.nodeId}`)
      .then((loaded: NodeStudyData) => {
        if (active) setNodeStudy(loaded);
      })
      .catch((error: Error) => {
        if (active) {
          setNodeStudy(null);
          setNodeStudyError(error.message);
        }
      })
      .finally(() => {
        if (active) setNodeStudyLoading(false);
      });
    return () => { active = false; };
  }, [nodeStudyTarget, nodeStudyRetry]);

  function openNodeStudy(packId: string, nodeId: string) {
    setNodeStudyTarget({ packId, nodeId });
    setGraphVisible(false);
    setContentVisible(false);
    setPanel("学习");
  }

  function returnToGraphFromNode() {
    const last = nodeStudyTarget;
    setNodeStudyTarget(null);
    showGraph(last?.nodeId, last?.packId ?? activeZone);
  }

  function syncZoneCourse(nextZoneId: string, sourcePacks: Pack[] = packs) {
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
        chooseWorkspace(nextWorkspace);
        setProject(targetCourse.id);
        setStep(validSavedStep ?? cached?.lessons[0]?.id ?? "messages");
        setTab(saved?.tab ?? "指导");
        setLinkVersion(undefined);
      }
    } else if (project) {
      positions.current.set(project, { step, workspace, tab });
      chooseWorkspace("practice-a");
      setProject("");
      setLinkVersion(undefined);
    }
  }

  function showGraph(id?: string, pack?: string, fromTag = false) {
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
    setNodeStudyTarget(null);
    setContentVisible(false);
    if (!fromTag) setGraphTutorOpen(false);
    setGraphOpened(true);
    setGraphVisible(true);
    setPanel("学习");
  }

  useEffect(() => { if (graphVisible) graphHeading.current?.focus(); }, [graphVisible]);

  function returnToCourse() {
    setGraphVisible(false);
    requestAnimationFrame(() => (graphTrigger.current ?? graphNavButton.current)?.focus());
  }

  function openCreateZoneDialog() {
    const focused = document.activeElement;
    zoneDialogTrigger.current = focused instanceof HTMLElement ? focused : null;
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

  function openExportZoneDialog(zoneId: string) {
    const focused = document.activeElement;
    exportDialogTrigger.current = focused instanceof HTMLElement ? focused : null;
    setExportZoneId(zoneId);
  }

  function closeExportZoneDialog() {
    setExportZoneId(null);
    requestAnimationFrame(() => exportDialogTrigger.current?.focus({ preventScroll: true }));
  }

  function selectZone(nextZoneId: string, options?: { openGraph?: boolean; nextPacks?: Pack[] }) {
    setNodeStudyTarget(null);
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
    syncZoneCourse(nextZoneId, options?.nextPacks ?? packs);
    if (options?.openGraph) {
      setContentVisible(false);
      setGraphOpened(true);
      setGraphVisible(true);
      setPanel("学习");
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
    try {
      const created: Knowledge = await api("/zones", { title: cleanTitle, summary: zoneSummaryInput.trim() });
      const [nextPacks, nextZones] = await Promise.all([api("/packs"), api("/zones")]);
      setPacks(nextPacks);
      setZones(nextZones);
      setKnowledge(created);
      setGraphPack(created.packId);
      setZoneDialogOpen(false);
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
      selectZone(fallbackZone, { nextPacks });
    } else if (project && removedCourses.includes(project)) {
      syncZoneCourse(activeZone, nextPacks);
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
    if (zoneDraftBusy) return;
    setZoneDraftBusy(true);
    setZoneDraftError("");
    try {
      const draft: AuthorDraft = await api("/author/drafts", { knowledgePack: activeZone });
      setAuthor(draft);
    } catch (cause) {
      setZoneDraftError(cause instanceof Error ? cause.message : "无法创建本专区课程草稿");
    } finally {
      setZoneDraftBusy(false);
    }
  }

  useEffect(() => {
    if (!project) {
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
  }, [project]);

  useEffect(() => {
    if (!project) {
      setLoadError("");
      return;
    }
    let current = true;
    setLoadError("");
    void api("/projects/" + project + "?workspace=" + workspace + (linkVersion ? "&version=" + linkVersion : ""))
      .then((loaded: Course) => {
        if (!current) return;
        setViews((previous) => {
          const last = previous[viewKey];
          const progress = { ...loaded.progress };
          if (last?.version === loaded.version) {
            for (const { id } of loaded.lessons) {
              if (last.progress[id] === "completed") progress[id] = "completed";
              if (last.progress[id] === "learning" && progress[id] === "new") {
                progress[id] = "learning";
              }
            }
          }
          return { ...previous, [viewKey]: { ...loaded, progress } };
        });
        setStep((active) => {
          if (loaded.lessons.some((lesson) => lesson.id === active)) return active;
          pendingReplaceHashRef.current = true;
          return loaded.lessons[0].id;
        });
      })
      .catch((error: Error) => {
        if (current) setLoadError(error.message);
      });
    return () => { current = false; };
  }, [project, workspace, viewKey, linkVersion, retry]);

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
      setProject(remaining[0]?.id ?? (activeZone === defaultZone ? builtin : ""));
      setWorkspace("practice-a");
      setStep("messages");
      setTab("指导");
      setLinkVersion(undefined);
      setSelected({ key: "", selection: "", version: 1, source: "editor" });
      setChange(undefined);
      setChangeError(undefined);
      setDiskError("");
    }
  }

  function handleRemovedGraph(removedId: string) {
    if (graphPack === removedId || activeZone === removedId) {
      selectZone(defaultZone);
    }
  }

  function openProject(id: string, target?: string, version?: string, knownPacks?: Pack[]) {
    const coursePack = (knownPacks ?? packs).find((item) => item.kind === "project" && item.id === id);
    const targetZone = coursePack?.knowledgePack ?? undefined;
    if (targetZone && targetZone !== activeZone) {
      setActiveZone(targetZone);
      writeStoredZone(targetZone);
      if (targetZone !== graphPack) {
        setGraphPack(targetZone);
        setKnowledge(undefined);
        setGraphTarget(undefined);
        setGraphContext(undefined);
      }
    }
    if (id !== project) {
      if (project) positions.current.set(project, { step, workspace, tab });
      const saved = positions.current.get(id);
      chooseWorkspace(saved?.workspace ?? "practice-a");
      setProject(id);
      setStep(target ?? saved?.step ?? "messages");
      setTab(target ? "指导" : saved?.tab ?? "指导");
    } else if (target) {
      setChange(undefined);
      setChangeError(undefined);
      setStep(target);
      setTab("指导");
    }
    setLinkVersion(version);
    setSelected({ key: "", selection: "", version: 1, source: "editor" });
    setNodeStudyTarget(null);
    setGraphVisible(false);
    setContentVisible(false);
    setPanel("学习");
  }

  function go(id: string) {
    const target = course?.lessons.find((lesson) => lesson.id === id);
    if (!target) return;
    setSelected({ key: "", selection: "", version: 1, source: "editor" });
    setChange(undefined);
    setChangeError(undefined);
    setStep(target.id);
    setTab("指导");
    setGraphVisible(false);
    setPanel("学习");
  }

  function updateProgress(owner: string, target: string, id: string, version: string | null | undefined, next: Progress) {
    const key = owner + "/" + target;
    setViews((previous) => {
      const view = previous[key];
      const lesson = view?.lessons.find((item) => item.id === id);
      if (!view || !lesson || version !== view.version || view.progress[lesson.id] === "completed") {
        return previous;
      }
      return {
        ...previous,
        [key]: { ...view, progress: { ...view.progress, [lesson.id]: next } },
      };
    });
  }

  async function complete() {
    if (!course || completion?.busy) return;
    setCompletion({ key: lessonKey, busy: true, error: "" });
    try {
      await api("/progress", { workspace, step, packVersion: course.version,
        ...(project === builtin ? {} : { project }) });
      updateProgress(project, workspace, step, course.version, "completed");
      setCompletion((last) => last?.key === lessonKey ? undefined : last);
    } catch (error) {
      setCompletion((last) => last?.key === lessonKey
        ? { key: lessonKey, busy: false, error: error instanceof Error ? error.message : String(error) }
        : last);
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

  const completedLessons = useMemo(() => {
    const completed = new Set<string>();
    for (const view of Object.values(views)) {
      if (!view) continue;
      for (const [lessonId, state] of Object.entries(view.progress)) {
        if (state === "completed") completed.add(`${view.id}::${lessonId}`);
      }
    }
    return completed;
  }, [views]);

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
    if (chapter.exercise?.kind === "python_code") {
      const customKey = `custom-py/${course.id}/${course.version}/${chapter.id}`;
      const code = ensureScratchBuffer(buffers.current, customKey, chapter.exercise.starterCode ?? "").text;
      return {
        context: extractAutoCodeContext(code),
        path: "solution.py",
      };
    }
    return { context: "", path: undefined as string | undefined };
  }, [course, chapter, chapterNumber, binding, bufferKey, diskFile?.text, scratchResetTick, codeChangeTick]);
  const currentLessonCheck = latestPageChecks[lessonKey];
  const currentTestSummary = currentLessonCheck ? formatTestSummary(currentLessonCheck) : undefined;
  const currentTestPassed = currentLessonCheck?.passed;

  const nodeStudyActive = Boolean(nodeStudyTarget && !contentVisible && !graphVisible);
  const selectionScopeKey = nodeStudyActive && nodeStudyTarget
    ? `node/${nodeStudyTarget.packId}/${nodeStudyTarget.nodeId}`
    : lessonKey;
  const activeDigestScope = nodeStudyActive && nodeStudy
    ? `node:${nodeStudy.packId}:${nodeStudy.nodeId}`
    : `course:${project}`;
  const activeProjectDigest = nodeStudyActive ? (nodeStudy?.digest ?? null) : projectDigest;
  const includeFullProjectDigest = Boolean(activeProjectDigest && fullProjectDigestByScope[activeDigestScope]);

  function setIncludeFullProjectDigestFor(scopeKey: string, next: boolean) {
    setFullProjectDigestByScope((previous) => ({ ...previous, [scopeKey]: next }));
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

  function quoteToTutor(snippet: string) {
    const trimmed = snippet.trim().slice(0, 1200);
    if (!trimmed) return;
    setSelected({
      key: selectionScopeKey,
      selection: trimmed,
      version: buffers.current.get(scope)?.version ?? 1,
      source: "reading",
    });
    setPanel("导师");
    requestAnimationFrame(() => tutor.current?.focusInput());
  }

  const graphWide = Boolean(graphVisible && !contentVisible && !nodeStudyActive && !graphTutorOpen);
  const shellView = contentVisible ? "content" : graphWide ? "graph-wide" : undefined;
  const headerContext = contentVisible
    ? "课程与内容"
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
        onChange={(event) => selectZone(event.target.value)}
      >
        {zones.map((item) => (
          <option key={item.id} value={item.id}>
            {item.title}{item.zoneKind === "custom" ? " · 自建" : ""}
          </option>
        ))}
      </select>
      <button type="button" className="app-zone-new" onClick={openCreateZoneDialog}>
        + 新建专区
      </button>
    </div>
  ) : null;

  return (<>
    <div className="shell" hidden={Boolean(author)} data-view={shellView}
      data-resizing={resizing ? "true" : undefined}
      style={{ "--left": rail + "px", "--right": right + "px" } as React.CSSProperties}>
      <AppHeader
        zoneSlot={zoneSwitcher}
        contextLabel={headerContext}
        actionLabel={contentVisible ? "返回学习位置" : graphVisible ? "返回课程" : nodeStudyTarget ? "返回知识图谱" : undefined}
        actionRef={contentVisible ? contentBack : undefined}
        onAction={contentVisible ? () => {
          setContentVisible(false);
          requestAnimationFrame(() => contentTrigger.current?.focus());
        } : graphVisible ? returnToCourse : nodeStudyTarget ? returnToGraphFromNode : undefined}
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
          <button
            className="rail-link"
            aria-pressed={!graphVisible && !contentVisible && !nodeStudyTarget}
            onClick={() => { setNodeStudyTarget(null); setContentVisible(false); setGraphVisible(false); setPanel("学习"); }}
          >
            学习
          </button>
          <button className="rail-link" ref={graphNavButton} aria-pressed={graphVisible || nodeStudyActive} onClick={() => showGraph()}>知识关系图谱</button>
          <button className="rail-link" ref={contentTrigger} aria-pressed={contentVisible}
            onClick={() => { setContentVisible(true); setPanel("学习"); }}>课程与内容</button>
        </div>
        {nodeStudyActive ? (
          <NodeStudyRail
            node={nodeStudy}
            loading={nodeStudyLoading}
            onSelectNeighbor={(nextId) => nodeStudyTarget && openNodeStudy(nodeStudyTarget.packId, nextId)}
            onOpenLesson={(id, owner, version) => openProject(owner, id, version)}
          />
        ) : course && (() => {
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
          {(rail !== RAIL_DEFAULT || right !== RIGHT_DEFAULT || layoutResetNotice) && (
            <div className="rail-layout-footer">
              {(rail !== RAIL_DEFAULT || right !== RIGHT_DEFAULT) && (
                <button
                  type="button"
                  className="rail-reset-layout"
                  onClick={() => {
                    setRail(RAIL_DEFAULT);
                    setRight(RIGHT_DEFAULT);
                    setLayoutResetNotice("已恢复默认栏宽。");
                  }}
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
      <main className={"lesson pane " + (panel === "学习" ? "mobile-active" : "")}>
        <div hidden={!contentVisible}>
          {contentError && <p role="alert">{contentError} <button onClick={() =>
            void refreshPacks().catch((error: Error) => setContentError(error.message))}>重新读取内容</button></p>}
          <LocalContent
            packs={packs}
            zones={zones}
            activeZone={activeZone}
            update={refreshPacks}
            openProject={(id) => openProject(id)}
            openGraph={(id) => showGraph(undefined, id)}
            openDraft={setAuthor}
            draftReload={draftReload}
            onRemovedProject={handleRemovedProject}
            onRemovedGraph={handleRemovedGraph}
            onOpenCreateZone={openCreateZoneDialog}
            onCloneZone={cloneZone}
            onRemoveZone={removeZone}
            onExportZone={openExportZoneDialog}
          />
        </div>
        <div hidden={contentVisible}>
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
            completedLessons={completedLessons}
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
            onContextChange={setGraphContext}
            onCloneZone={cloneZone}
            onExportZone={openExportZoneDialog}
            onZoneUpdated={handleZoneUpdated}
            onOpenNode={openNodeStudy}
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
            node={nodeStudy}
            loading={nodeStudyLoading}
            error={nodeStudyError}
            onRetry={() => setNodeStudyRetry((value) => value + 1)}
            onUpdated={(next) => {
              setNodeStudy(next);
              setKnowledge((previous) => {
                if (!previous || previous.packId !== next.packId) return previous;
                const currentIds = previous.notedNodeIds ?? [];
                const exists = currentIds.includes(next.nodeId);
                if (next.hasOverride && !exists) {
                  return { ...previous, notedNodeIds: [...currentIds, next.nodeId].sort() };
                }
                if (!next.hasOverride && exists) {
                  return { ...previous, notedNodeIds: currentIds.filter((id) => id !== next.nodeId) };
                }
                return previous;
              });
            }}
            onDigestChange={(digest) => {
              setNodeStudy((previous) => previous ? { ...previous, digest } : previous);
              if (!digest && nodeStudy) {
                setIncludeFullProjectDigestFor(`node:${nodeStudy.packId}:${nodeStudy.nodeId}`, false);
              }
            }}
            includeFullProjectDigest={Boolean(nodeStudy && fullProjectDigestByScope[`node:${nodeStudy.packId}:${nodeStudy.nodeId}`])}
            onIncludeFullProjectDigestChange={(include) => {
              if (nodeStudy) {
                setIncludeFullProjectDigestFor(`node:${nodeStudy.packId}:${nodeStudy.nodeId}`, include);
              }
            }}
            onQuoteToTutor={quoteToTutor}
          />
        )}
        <div className="workbench-chapter" hidden={graphVisible || nodeStudyActive} data-tab={tab}>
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
                {zoneDraftBusy ? "正在创建…" : "新建本专区课程"}
              </button>
            </div>
            {zoneDraftError && <p role="alert">{zoneDraftError}</p>}
          </section>
        )}
        {course && chapter && (
          <LessonPane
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
            includeFullProjectDigest={Boolean(fullProjectDigestByScope[`course:${project}`])}
            onIncludeFullProjectDigestChange={(include) => setIncludeFullProjectDigestFor(`course:${project}`, include)}
            trustedCustomCourse={trustedCustomCourses.includes(course.id)}
            onTrustCustomCourse={() =>
              setTrustedCustomCourses((previous) => (previous.includes(course.id) ? previous : [...previous, course.id]))
            }
            onProjectDigestChange={(digest) => {
              setProjectDigest(digest);
              if (!digest) setIncludeFullProjectDigestFor(`course:${project}`, false);
            }}
            onResetScratch={resetScratch}
            onSelectTab={(nextTab) => { setChange(undefined); setTab(nextTab); }}
            onShowGraph={(id, pack) => showGraph(id, pack)}
            onOpenNodeStudy={openNodeStudy}
            onAskTutor={(question, selectionOverride) => {
              setPanel("导师");
              tutor.current?.ask(question, selectionOverride);
            }}
            onQuoteToTutor={quoteToTutor}
            onChooseWorkspace={chooseWorkspace}
            onOpenBindingDialog={openBindingDialog}
            onComplete={() => void complete()}
            onGoChapter={go}
            onDiskChange={(operation, proposal) => void diskChange(operation, proposal)}
            onReloadFile={reloadFile}
            onCancelPending={() => { setChange(undefined); setTab("编辑"); }}
            onSelection={(selection, version) => setSelected({ key: lessonKey, selection, version, source: "editor" })}
            onCodeChange={() => setCodeChangeTick((value) => value + 1)}
            onPageCheckChange={(key, result) => {
              setLatestPageChecks((previous) => {
                if (!result) {
                  if (!(key in previous)) return previous;
                  const next = { ...previous };
                  delete next[key];
                  return next;
                }
                return { ...previous, [key]: result };
              });
            }}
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
          onBusy={setTutorBusy}
          workspace={workspace} project={project} offlineOnly={project !== builtin}
          projectDigest={activeProjectDigest}
          includeFullProjectDigest={includeFullProjectDigest}
          referenceOptions={tutorReferenceOptions}
          saveNoteTargets={saveNoteTargets}
          onSaveToNote={handleSaveReplyToNote}
          step={step} lessons={lessonSummaries} file={course?.file} plainReading={plainReading}
          hasLessonContent={Boolean(chapter?.markdown?.trim())}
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
          testSummary={currentTestSummary}
          testPassed={currentTestPassed}
          onClearSelection={() => setSelected((prev) => ({ ...prev, selection: "" }))}
          version={selected.key === lessonKey ? selected.version : (buffers.current.get(scope)?.version ?? 1)}
          onCompleted={(context) => updateProgress(context.project, context.workspace, context.step, context.packVersion, "learning")}
          onReplyArrived={() => { if (panelRef.current !== "导师") setTutorUnread(true); }} />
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
    {author && <Author
      key={author.id}
      initial={author}
      packs={packs}
      settingsVersion={settingsVersion}
      onOpenSettings={() => setSettingsOpen(true)}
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
        void refreshPacks().catch((error: Error) => setContentError(error.message));
        requestAnimationFrame(() => document.getElementById("new-reading-course")?.focus());
      }}
    />}
    <TutorSettingsDialog
      open={settingsOpen}
      onClose={closeSettingsDialog}
      onSaved={() => setSettingsVersion((value) => value + 1)}
      onSessionsCleared={() => setSessionsClearedTick((value) => value + 1)}
    />
    <ZoneBundleExportDialog
      zoneId={exportZoneId}
      onClose={closeExportZoneDialog}
    />
  </>);
}
