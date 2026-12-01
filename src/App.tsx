import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import { DescriptiveLabView } from './components/DescriptiveLabView';
import { DoubtCommunityView } from './components/DoubtCommunityView';
import { ErrorBoundary } from './components/ErrorBoundary';
import { FeedbackView } from './components/FeedbackView';
import { LibraryView } from './components/LibraryView';
import { PopQuizView } from './components/PopQuizView';
import { PreLandingView } from './components/PreLandingView';
import { ProtectedViewerWindow } from './components/ProtectedViewerWindow';
import { TopBar, type AppSection } from './components/TopBar';
import { WindowDock } from './components/WindowDock';
import { auth, signInCommunityWithGoogle, signOutCommunity } from './firebase';
import {
  DRIVE_CONFIG,
  SUBJECT_MAP,
  hasPublicDriveConfiguration,
} from './config/driveConfig';
import { buildDemoArchives } from './data/seedArchive';
import { SEED_QUIZZES } from './data/seedQuizzes';
import { fetchDriveArchives, fetchDriveQuizzes } from './services/driveService';
import { getAccessToken, googleSignIn, initAuth, logoutGoogle } from './services/googleAuth';
import type {
  ChapterGroup,
  McqQuiz,
  RevisionArtifact,
  SubjectArchive,
  SubjectId,
  ViewerWindowInstance,
} from './types/archive';
import { buildDrivePreviewUrl } from './utils/driveNormalizer';
import {
  bringWindowToFront,
  buildStandaloneViewerUrl,
  openOrFocusWindow,
  parseStandaloneViewerParams,
  tileOpenWindows,
  type WindowRect,
} from './utils/windowManager';

const PRELANDING_DISMISSED_KEY = 'ca_final_hub_prelanding_seen';

function getViewportSize() {
  if (typeof window === 'undefined') return { width: 1280, height: 800 };
  return { width: window.innerWidth, height: window.innerHeight };
}

export default function App() {
  const standaloneParams = useMemo(() => {
    if (typeof window === 'undefined') return null;
    return parseStandaloneViewerParams(window.location.search);
  }, []);

  const [showPreLanding, setShowPreLanding] = useState<boolean>(() => {
    if (standaloneParams) return false;
    try {
      const params = new URLSearchParams(window.location.search);
      if (params.get('autostart') === '1') return false;
      return window.sessionStorage.getItem(PRELANDING_DISMISSED_KEY) !== '1';
    } catch {
      return true;
    }
  });

  const [activeSection, setActiveSection] = useState<AppSection>('library');
  const [archives, setArchives] = useState<SubjectArchive[]>(() => buildDemoArchives());
  const [quizzes, setQuizzes] = useState<McqQuiz[]>(SEED_QUIZZES);
  const [selectedSubjectId, setSelectedSubjectId] = useState<SubjectId>(
    standaloneParams?.subjectId || 'fr',
  );
  const [searchQuery, setSearchQuery] = useState('');
  const [openWindows, setOpenWindows] = useState<ViewerWindowInstance[]>([]);
  const [standaloneOverrideId, setStandaloneOverrideId] = useState<string | null>(null);

  const [isSyncingDrive, setIsSyncingDrive] = useState(false);
  const [driveError, setDriveError] = useState<string | null>(null);
  const [connectedUserEmail, setConnectedUserEmail] = useState<string | null>(null);
  const [communityUser, setCommunityUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);

  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const handleDismissPreLanding = (targetSection: AppSection = 'library') => {
    try {
      window.sessionStorage.setItem(PRELANDING_DISMISSED_KEY, '1');
    } catch {
      // Ignore storage errors in restricted browsing modes
    }
    setActiveSection(targetSection);
    setShowPreLanding(false);
    window.scrollTo({ top: 0, behavior: 'auto' });
  };

  const syncFromDrive = useCallback(async (accessToken?: string | null) => {
    setIsSyncingDrive(true);
    setDriveError(null);
    try {
      const liveArchives = await fetchDriveArchives({ accessToken });
      if (!liveArchives) return;
      setArchives(liveArchives);

      // Automatically load any *.json MCQ quiz files found across the 5 subject Drive folders
      const allQuizArtifacts = liveArchives.flatMap((a) => a.quizFiles);
      if (allQuizArtifacts.length > 0) {
        const liveQuizzes = await fetchDriveQuizzes(allQuizArtifacts, { accessToken });
        if (liveQuizzes.length > 0) {
          setQuizzes([...liveQuizzes, ...SEED_QUIZZES]);
        }
      }
    } catch (err) {
      setDriveError(
        err instanceof Error
          ? err.message
          : 'Could not sync Google Drive folders. Showing preview catalog.',
      );
    } finally {
      setIsSyncingDrive(false);
    }
  }, []);

  // Initialize Firebase Auth listener + auto-sync public Drive API folders if configured
  useEffect(() => {
    const unsubscribe = initAuth(
      (user, token) => {
        setConnectedUserEmail(user.email || user.displayName || 'Connected Google Account');
        void syncFromDrive(token);
      },
      () => {
        setConnectedUserEmail(null);
      },
    );

    if (hasPublicDriveConfiguration()) {
      void syncFromDrive(null);
    }

    return () => unsubscribe();
  }, [syncFromDrive]);

  // Track basic Firebase Auth user state for Doubt Community (no Drive scopes required)
  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (user) => {
      setCommunityUser(user);
      setAuthReady(true);
    });
    return () => unsubscribe();
  }, []);

  // Global "/" shortcut to focus the header search bar
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (standaloneParams) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      const hasMaximizedWindow = openWindows.some((w) => w.isMaximized && !w.isMinimized);
      if (e.key === '/' && !hasMaximizedWindow && !showPreLanding) {
        e.preventDefault();
        setActiveSection('library');
        window.setTimeout(() => {
          searchInputRef.current?.focus();
        }, 40);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [openWindows, showPreLanding, standaloneParams]);

  const handleNavigateSection = (section: AppSection) => {
    setActiveSection(section);
    window.scrollTo({ top: 0, behavior: 'auto' });
  };

  const handleSignInGoogle = async () => {
    setDriveError(null);
    setIsSyncingDrive(true);
    try {
      const result = await googleSignIn();
      if (result) {
        setConnectedUserEmail(
          result.user.email || result.user.displayName || 'Connected Google Account',
        );
        await syncFromDrive(result.accessToken);
      }
    } catch (err) {
      setDriveError(
        err instanceof Error
          ? err.message
          : 'Google sign-in was cancelled or blocked by the browser popup settings.',
      );
    } finally {
      setIsSyncingDrive(false);
    }
  };

  const handleSignOutGoogle = async () => {
    await logoutGoogle();
    setConnectedUserEmail(null);
    setDriveError(null);
    if (hasPublicDriveConfiguration()) {
      await syncFromDrive(null);
    } else {
      setArchives(buildDemoArchives());
      setQuizzes(SEED_QUIZZES);
    }
  };

  const handleRefreshDrive = async () => {
    const token = await getAccessToken();
    await syncFromDrive(token);
  };

  // Multi-window handlers
  const handleOpenArtifact = useCallback((artifact: RevisionArtifact, chapter: ChapterGroup) => {
    setOpenWindows((prev) => openOrFocusWindow(prev, artifact, chapter, getViewportSize()));
  }, []);

  const handleFocusWindow = useCallback((windowId: string) => {
    setOpenWindows((prev) => bringWindowToFront(prev, windowId));
  }, []);

  const handleMoveResizeWindow = useCallback((windowId: string, rect: WindowRect) => {
    setOpenWindows((prev) =>
      prev.map((w) => (w.windowId === windowId ? { ...w, ...rect } : w)),
    );
  }, []);

  const handleToggleMaximizeWindow = useCallback((windowId: string) => {
    setOpenWindows((prev) => {
      const maxZ = prev.reduce((acc, item) => Math.max(acc, item.zIndex), 50);
      return prev.map((w) =>
        w.windowId === windowId
          ? { ...w, isMaximized: !w.isMaximized, isMinimized: false, zIndex: maxZ + 1 }
          : w,
      );
    });
  }, []);

  const handleMinimizeWindow = useCallback((windowId: string) => {
    setOpenWindows((prev) =>
      prev.map((w) =>
        w.windowId === windowId ? { ...w, isMinimized: true, isMaximized: false } : w,
      ),
    );
  }, []);

  const handleCloseWindow = useCallback((windowId: string) => {
    setOpenWindows((prev) => prev.filter((w) => w.windowId !== windowId));
  }, []);

  const handleSelectArtifactInWindow = useCallback(
    (windowId: string, nextArtifact: RevisionArtifact) => {
      setOpenWindows((prev) =>
        prev.map((w) => (w.windowId === windowId ? { ...w, artifact: nextArtifact } : w)),
      );
    },
    [],
  );

  const handleSelectChapterInWindow = useCallback(
    (windowId: string, nextChapter: ChapterGroup) => {
      const firstArtifact = nextChapter.allArtifacts[0];
      if (!firstArtifact) return;
      setOpenWindows((prev) =>
        prev.map((w) =>
          w.windowId === windowId
            ? { ...w, chapter: nextChapter, artifact: firstArtifact }
            : w,
        ),
      );
    },
    [],
  );

  const handleTileWindows = useCallback(() => {
    setOpenWindows((prev) => tileOpenWindows(prev, getViewportSize()));
  }, []);

  const handleCloseAllWindows = useCallback(() => {
    setOpenWindows([]);
  }, []);

  const focusedWindowId = useMemo(() => {
    const visible = openWindows.filter((w) => !w.isMinimized);
    if (visible.length === 0) return null;
    return visible.reduce((top, curr) => (curr.zIndex > top.zIndex ? curr : top), visible[0])
      .windowId;
  }, [openWindows]);

  const openArtifactIds = useMemo(
    () => new Set(openWindows.map((w) => w.artifact.id)),
    [openWindows],
  );

  const activeSubject = SUBJECT_MAP[selectedSubjectId] || SUBJECT_MAP.fr;

  const activeTotalFiles = useMemo(
    () => archives.reduce((sum, a) => sum + a.totalArtifacts, 0),
    [archives],
  );

  // Resolve standalone new-tab reader target if ?view=<fileId>&subject=<id> is in URL
  const standaloneResolved = useMemo(() => {
    if (!standaloneParams) return null;
    const targetId = standaloneOverrideId || standaloneParams.fileId;

    for (const archive of archives) {
      for (const ch of archive.chapters) {
        const found = ch.allArtifacts.find((a) => a.id === targetId);
        if (found) {
          return { artifact: found, chapter: ch };
        }
      }
    }

    // Instant live Google Drive fallback while Drive folder metadata syncs in background
    const fallbackCategory = standaloneParams.category || 'module';
    const fallbackTitle = standaloneParams.title || 'CA Final Revision Artifact';
    const isDriveSource = standaloneParams.source !== 'demo';
    const fallbackArtifact: RevisionArtifact = {
      id: targetId,
      subjectId: standaloneParams.subjectId,
      title: fallbackTitle,
      rawFileName: fallbackTitle,
      category: fallbackCategory,
      mimeType:
        fallbackCategory === 'audio'
          ? 'audio/mpeg'
          : fallbackCategory === 'video'
            ? 'video/mp4'
            : 'application/pdf',
      chapterKey: standaloneParams.chapterKey || 'standalone',
      chapterNumber: null,
      chapterTitle: SUBJECT_MAP[standaloneParams.subjectId]?.name || 'Revision Hub',
      standards: [],
      folderBreadcrumb: [SUBJECT_MAP[standaloneParams.subjectId]?.name || 'Drive'],
      sizeBytes: null,
      drivePreviewUrl: isDriveSource ? buildDrivePreviewUrl(targetId) : null,
      source: standaloneParams.source || 'drive_public',
    };

    const fallbackChapter: ChapterGroup = {
      chapterKey: fallbackArtifact.chapterKey,
      chapterNumber: null,
      title: fallbackArtifact.chapterTitle,
      subjectId: standaloneParams.subjectId,
      sectionKind: 'chapter',
      partLabel: null,
      standards: [],
      modules: fallbackCategory === 'module' ? [fallbackArtifact] : [],
      slides: fallbackCategory === 'slides' ? [fallbackArtifact] : [],
      infographics: fallbackCategory === 'infographic' ? [fallbackArtifact] : [],
      audioOverviews: fallbackCategory === 'audio' ? [fallbackArtifact] : [],
      videoOverviews: fallbackCategory === 'video' ? [fallbackArtifact] : [],
      practiceQa: fallbackCategory === 'practice_qa' ? [fallbackArtifact] : [],
      revisionVisuals:
        fallbackCategory === 'slides' || fallbackCategory === 'infographic'
          ? [fallbackArtifact]
          : [],
      otherFiles: [],
      allArtifacts: [fallbackArtifact],
    };

    return { artifact: fallbackArtifact, chapter: fallbackChapter };
  }, [standaloneParams, standaloneOverrideId, archives]);

  // Dedicated Full-Tab View-Only Mode (opened via "New tab" button)
  if (standaloneParams && standaloneResolved) {
    const standaloneWindow: ViewerWindowInstance = {
      windowId: `standalone-${standaloneResolved.artifact.id}`,
      artifact: standaloneResolved.artifact,
      chapter: standaloneResolved.chapter,
      x: 0,
      y: 0,
      width: 1280,
      height: 800,
      zIndex: 50,
      isMaximized: true,
      isMinimized: false,
    };

    const hubReturnUrl =
      typeof window !== 'undefined'
        ? `${window.location.origin}${window.location.pathname}?autostart=1`
        : './?autostart=1';

    const standaloneSubjectChapters =
      archives.find((a) => a.meta.id === standaloneResolved.artifact.subjectId)?.chapters || [
        standaloneResolved.chapter,
      ];

    const syncStandaloneUrl = (nextArtifact: RevisionArtifact, nextChapter: ChapterGroup) => {
      setStandaloneOverrideId(nextArtifact.id);
      try {
        const nextUrl = buildStandaloneViewerUrl(nextArtifact, nextChapter);
        window.history.replaceState(null, '', nextUrl);
      } catch {
        // Ignore history errors
      }
    };

    return (
      <ProtectedViewerWindow
        windowInstance={standaloneWindow}
        subjectChapters={standaloneSubjectChapters}
        isFocused={true}
        standaloneMode={true}
        onFocus={() => {}}
        onMoveResize={() => {}}
        onToggleMaximize={() => {}}
        onClose={() => {}}
        onSelectArtifactInWindow={(next) => syncStandaloneUrl(next, standaloneResolved.chapter)}
        onSelectChapterInWindow={(nextChapter) => {
          const first = nextChapter.allArtifacts[0];
          if (first) syncStandaloneUrl(first, nextChapter);
        }}
        hubReturnUrl={hubReturnUrl}
      />
    );
  }

  if (showPreLanding) {
    return (
      <PreLandingView
        onContinue={() => handleDismissPreLanding('library')}
        onGoToFeedback={() => handleDismissPreLanding('feedback')}
      />
    );
  }

  return (
    <div className="min-h-screen flex flex-col bg-[#F8FAFC] text-[#0F172A]">
      <TopBar
        activeSection={activeSection}
        activeSubjectName={activeSubject.name}
        onNavigate={handleNavigateSection}
        searchQuery={searchQuery}
        onSearchQueryChange={setSearchQuery}
        searchInputRef={searchInputRef}
      />

      <main className="flex-1">
        <ErrorBoundary>
          {activeSection === 'library' && (
            <LibraryView
              archives={archives}
              selectedSubjectId={selectedSubjectId}
              onSelectSubject={setSelectedSubjectId}
              searchQuery={searchQuery}
              onSearchQueryChange={setSearchQuery}
              onOpenArtifact={handleOpenArtifact}
              openArtifactIds={openArtifactIds}
              isSyncingDrive={isSyncingDrive}
              driveError={driveError}
              connectedUserEmail={connectedUserEmail}
              onSignInGoogle={handleSignInGoogle}
              onSignOutGoogle={handleSignOutGoogle}
              onRefreshDrive={handleRefreshDrive}
            />
          )}

          {activeSection === 'doubts' && (
            <DoubtCommunityView
              archives={archives}
              defaultSubjectId={selectedSubjectId}
              communityUser={communityUser}
              authReady={authReady}
              onSignInCommunity={async () => {
                await signInCommunityWithGoogle();
              }}
              onSignOutCommunity={async () => {
                await signOutCommunity();
              }}
            />
          )}

          {activeSection === 'quiz' && <PopQuizView quizzes={quizzes} />}

          {activeSection === 'descriptive' && <DescriptiveLabView />}

          {activeSection === 'feedback' && <FeedbackView />}
        </ErrorBoundary>
      </main>

      <footer className="border-t border-slate-200 bg-white mt-12">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-6 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 text-xs text-slate-500">
          <div className="space-y-1">
            <p className="text-sm font-bold text-slate-900">CA Final Revision Hub</p>
            <p>
              GitHub Pages (<span className="font-mono">{DRIVE_CONFIG.githubRepoName}</span>) ·{' '}
              <span className="font-mono tabular-nums">{activeTotalFiles}</span> view-only materials
              indexed
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
            <button
              type="button"
              onClick={() => handleNavigateSection('library')}
              className="hover:text-slate-900 transition-colors"
            >
              Library
            </button>
            <button
              type="button"
              onClick={() => handleNavigateSection('doubts')}
              className="hover:text-slate-900 transition-colors"
            >
              Doubts
            </button>
            <button
              type="button"
              onClick={() => handleNavigateSection('quiz')}
              className="hover:text-slate-900 transition-colors"
            >
              Pop Quiz
            </button>
            <button
              type="button"
              onClick={() => handleNavigateSection('descriptive')}
              className="hover:text-slate-900 transition-colors"
            >
              Descriptive Lab
            </button>
            <button
              type="button"
              onClick={() => handleNavigateSection('feedback')}
              className="hover:text-slate-900 transition-colors"
            >
              Feedback
            </button>
            <button
              type="button"
              onClick={() => {
                setShowPreLanding(true);
                window.scrollTo({ top: 0, behavior: 'auto' });
              }}
              className="hover:text-slate-900 transition-colors"
            >
              About &amp; Disclaimer
            </button>
          </div>
        </div>
      </footer>

      {/* Floating Draggable & Resizable Multi-Window Document Viewers */}
      {openWindows
        .filter((win) => !win.isMinimized)
        .map((win) => {
          const windowSubjectChapters =
            archives.find((a) => a.meta.id === win.artifact.subjectId)?.chapters || [win.chapter];
          return (
            <ProtectedViewerWindow
              key={win.windowId}
              windowInstance={win}
              subjectChapters={windowSubjectChapters}
              isFocused={win.windowId === focusedWindowId}
              onFocus={() => handleFocusWindow(win.windowId)}
              onMoveResize={(rect) => handleMoveResizeWindow(win.windowId, rect)}
              onToggleMaximize={() => handleToggleMaximizeWindow(win.windowId)}
              onMinimize={() => handleMinimizeWindow(win.windowId)}
              onClose={() => handleCloseWindow(win.windowId)}
              onSelectArtifactInWindow={(next) => handleSelectArtifactInWindow(win.windowId, next)}
              onSelectChapterInWindow={(nextChapter) =>
                handleSelectChapterInWindow(win.windowId, nextChapter)
              }
              onOpenArtifactInNewWindow={(next) => handleOpenArtifact(next, win.chapter)}
            />
          );
        })}

      {/* Bottom Taskbar Dock for Switching, Restoring, and Tiling Open Windows */}
      <WindowDock
        windows={openWindows}
        focusedWindowId={focusedWindowId}
        onFocusOrRestore={handleFocusWindow}
        onCloseWindow={handleCloseWindow}
        onTileWindows={handleTileWindows}
        onCloseAll={handleCloseAllWindows}
      />
    </div>
  );
}
