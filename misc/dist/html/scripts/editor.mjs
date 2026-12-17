const PROJECT_DIR = '/home/web_user';

let editor = null;
let game = null;
let lastGameEmbedRect = null;

const $ = (id) => document.getElementById(id);

const statusDialog = $('dialog-status');

function showStatusDialog() {
  statusDialog.showModal();
}

function hideStatusDialog() {
  if (statusDialog.open) {
    statusDialog.close();
  }
}

function showEditorDialog() {
  $('dialog-editor').show();
}

// Positions/sizes `#game-overlay` over the Game View panel using the rect the
// editor reports (in its own canvas's buffer-pixel space) and reveals it.
// Called from `library_godot_game_embed.js` (see `godot_js_game_embed_show/update`).
function applyGameEmbedRect(x, y, w, h) {
  lastGameEmbedRect = { x, y, w, h };
  const overlay = $('game-overlay');
  const editorCanvas = $('editor-canvas');
  const gameCanvas = $('game-canvas');
  const canvasRect = editorCanvas.getBoundingClientRect();
  const scaleX = editorCanvas.width > 0 ? canvasRect.width / editorCanvas.width : 1;
  const scaleY = editorCanvas.height > 0 ? canvasRect.height / editorCanvas.height : 1;

  overlay.style.left = `${canvasRect.left + (x * scaleX)}px`;
  overlay.style.top = `${canvasRect.top + (y * scaleY)}px`;
  overlay.style.width = `${w * scaleX}px`;
  overlay.style.height = `${h * scaleY}px`;

  gameCanvas.width = w;
  gameCanvas.height = h;
  gameCanvas.style.width = `${w * scaleX}px`;
  gameCanvas.style.height = `${h * scaleY}px`;
}

function restoreGameEmbedOverlay() {
  if (lastGameEmbedRect) {
    const { x, y, w, h } = lastGameEmbedRect;
    globalThis.godotGameEmbed.show(x, y, w, h);
  }
}

// Exposed to `library_godot_game_embed.js`. `update` also re-shows the overlay
// so a stale manual "Hide" is cleared out by the next layout-driven rect update.
function showGameEmbed(x, y, w, h) {
  applyGameEmbedRect(x, y, w, h);
  $('game-overlay').classList.add('visible');
}

globalThis.godotGameEmbed = {
  show: showGameEmbed,
  update: showGameEmbed,
  hide() {
    $('game-overlay').classList.remove('visible');
  },
  focus() {
    $('game-canvas').focus();
  },
};

function stopGame() {
  if (game) {
    game.requestQuit();
  }
}

globalThis.godotRequestGameQuit = stopGame;

// Keeps the editor canvas matching the viewport (and device pixel ratio).
// `game-canvas` is sized/positioned by `applyGameEmbedRect`, driven by the
// editor's Game View panel rect rather than the full viewport.
function setupCanvasResize(canvas) {
  function adjust() {
    const scale = window.devicePixelRatio || 1;
    const width = window.innerWidth;
    const height = window.innerHeight;
    canvas.width = width * scale;
    canvas.height = height * scale;
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
  }

  // `resize` also fires on browser zoom; the media query catches a pixel-ratio change
  // that leaves the viewport size alone (e.g. dragging to another monitor).
  function watchPixelRatio() {
    const query = matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
    query.addEventListener('change', () => {
      adjust();
      watchPixelRatio();
    }, { once: true });
  }

  window.addEventListener('resize', adjust);
  watchPixelRatio();
  adjust();
}

// Landing page, loading status dialog and failure notices.
function setupUi() {
  const statusProgress = $('status-progress');
  const statusProgressInner = $('status-progress-inner');
  const statusIndeterminate = $('status-indeterminate');
  const statusNotice = $('status-notice');
  const statusLoading = $('status-loading');
  // The landing page (not the status dialog) is shown while loading in the background.
  const landing = $('landing');
  const landingProgress = $('landing-progress-inner');
  const startBtn = $('start-btn');

  let initializing = true;
  let statusMode = 'hidden';

  const startGate = new Promise((resolve) => {
    startBtn.addEventListener('click', () => {
      startBtn.disabled = true;
      landing.classList.add('hidden');
      showStatusDialog();
      resolve();
    }, { once: true });
  });

  function setMode(mode) {
    if (statusMode === mode || !initializing) {
      return;
    }
    [statusProgress, statusIndeterminate, statusNotice, statusLoading].forEach((elem) => {
      elem.style.display = 'none';
    });
    switch (mode) {
    case 'progress':
      statusLoading.style.display = 'block';
      statusProgress.style.display = 'block';
      break;
    case 'indeterminate':
      statusLoading.style.display = 'block';
      statusIndeterminate.style.display = 'block';
      break;
    case 'notice':
      statusNotice.style.display = 'block';
      break;
    case 'hidden':
      hideStatusDialog();
      break;
    default:
      throw new Error('Invalid status mode');
    }
    statusMode = mode;
  }

  function setNotice(text) {
    statusNotice.replaceChildren();
    text.split('\n').forEach((line) => {
      statusNotice.append(line, document.createElement('br'));
    });
  }

  return {
    startGate,
    setMode,

    setProgress(current, total) {
      if (total > 0) {
        const width = `${(current / total) * 100}%`;
        landingProgress.style.width = width;
        statusProgressInner.style.width = width;
        setMode('progress');
        if (current === total) {
          // wait for progress bar animation
          setTimeout(() => setMode('indeterminate'), 100);
        }
      } else {
        setMode('indeterminate');
      }
    },

    // The engine and project are ready: let the user press Start.
    markReady() {
      landingProgress.style.width = '100%';
      startBtn.textContent = 'Start';
      startBtn.disabled = false;
      startBtn.focus();
    },

    // The editor is running: dismiss the loading UI for good.
    finish() {
      setMode('hidden');
      initializing = false;
    },

    fail(err) {
      console.error(err);
      landing.classList.add('hidden');
      showStatusDialog();
      setNotice(
        err instanceof Error ? err.message
          : typeof err === 'string' ? err
            : 'An unknown error occurred.'
      );
      setMode('notice');
      initializing = false;
    },
  };
}

// Returns a function that runs a game in the embedded overlay, restarting it if one is already running.
function setupGameLauncher() {
  const gameCanvas = $('game-canvas');
  let pendingStart = null;

  const gameConfig = {
    'persistentPaths': [PROJECT_DIR],
    'unloadAfterInit': false,
    'canvas': gameCanvas,
    'canvasResizePolicy': 0,
    'onExit': function () {
      globalThis.__godotGameRtEnv = null;
      if (!pendingStart) {
        globalThis.godotGameEmbed.hide();
      }
      game = null;
      if (pendingStart) {
        const args = pendingStart;
        pendingStart = null;
        launch(args);
      }
    },
  };

  function launch(args) {
    // The web editor runs the game in a DOM overlay on the same page. Use a
    // placeholder window ID to mark the instance as embedded and force windowed
    // mode (see `--wid` handling in `main.cpp`).
    const gameArgs = args.concat(['--wid', '1']);
    // The overlay is shown/positioned by `EmbeddedProcessWeb::embed_process`
    // (via `godotGameEmbed.show`), which runs synchronously right after this.
    game = new Engine(gameConfig);
    game.init().then(() => {
      requestAnimationFrame(() => {
        game.start({ 'args': gameArgs, 'canvas': gameCanvas }).then(() => {
          globalThis.__godotGameRtEnv = game.rtenv;
          restoreGameEmbedOverlay();
          gameCanvas.focus();
        });
      });
    });
  }

  return function runGame(args) {
    if (game) {
      pendingStart = args;
      game.requestQuit();
    } else {
      launch(args);
    }
  };
}

export function startEditor(zip) {
  const editorCanvas = $('editor-canvas');
  const ui = setupUi();
  setupCanvasResize(editorCanvas);
  const runGame = setupGameLauncher();

  let onEditorExit = () => {};
  function onExecute(args) {
    const isEditor = args.includes('--editor') || args.includes('-e');
    const isProjectManager = args.includes('--project-manager');

    if (!isEditor && !isProjectManager) {
      runGame(args);
      return;
    }
    // New editor instances will be run in the same canvas. We want to wait for it to exit.
    onEditorExit = () => {
      setTimeout(() => {
        editor.init().then(() => {
          onEditorExit = () => {};
          editor.start({ 'args': args, 'persistentDrops': isProjectManager, 'canvas': editorCanvas });
        });
      }, 0);
      onEditorExit = null;
    };
  }

  // We need at least 6 free threads from the pool to start the editor.
  // At least 4 more will be reserved for the godot thread pool (3 is the bare minimum with the multithreaded variant of the servers).
  const concurrency = Math.min(Math.max(navigator.hardwareConcurrency ?? 1, 12), 24);
  editor = new Engine({
    'unloadAfterInit': false,
    'onProgress': ui.setProgress,
    'canvas': editorCanvas,
    'canvasResizePolicy': 0,
    'onExit': () => onEditorExit?.(),
    'onExecute': onExecute,
    'persistentPaths': [PROJECT_DIR],
    'emscriptenPoolSize': concurrency,
    'godotPoolSize': Math.floor(concurrency / 3), // Ensures at least 4 threads for the pool (see above).
  });

  if (!Engine.isWebGLAvailable()) {
    ui.fail('WebGL not available');
    return;
  }
  ui.setMode('indeterminate');
  loadProject(zip, ui).catch(ui.fail);
}

async function startEditorNow(ui) {
  showEditorDialog();
  const args = ['--path', PROJECT_DIR, '--editor', '--single-window', '--rendering-driver', 'opengl3'];
  try {
    await editor.start({ 'args': args, 'persistentDrops': true });
    ui.finish();
  } catch (err) {
    ui.fail(err instanceof Error ? err : new Error('Failed to start the editor. The project may be missing or invalid.'));
  }
}

// Initialises the engine, puts the right project in place, then waits for the user to press Start.
async function loadProject(zip, ui) {
  const params = new URLSearchParams(window.location.search);
  const chapter = params.get('chapter');
  const debug = params.get('debug') === '1';
  const chapterKey = `${chapter || 'main'}${debug ? ':debug' : ''}`;
  console.log(`[chapter] project: ${chapter || 'main'}${chapter ? '' : ' (default)'}`);
  console.log(`[chapter] debug mode: ${debug ? 'ON' : 'OFF'}`);

  let loaded = null;
  try { loaded = localStorage.getItem('loadedChapter'); } catch (e) { /* ignore */ }

  // Fetch the project zip once, lazily. It is started early (in parallel with the engine
  // init) whenever it will probably be needed, i.e. no matching project is persisted.
  let zipFetch = null;
  function getZip() {
    if (!zipFetch) {
      zipFetch = zip ? Promise.resolve(zip) : fetchChapterZip(chapter, debug);
      zipFetch.catch(() => { /* handled where awaited; avoids an unhandled rejection if unused */ });
    }
    return zipFetch;
  }
  if (!zip && loaded !== chapterKey) {
    getZip();
  }

  // If a different chapter is requested than the one saved in the browser, confirm and wipe the
  // persisted project (IndexedDB) before the editor mounts it. The Emscripten FS is not exposed
  // to the page, so it can't be cleared after init.
  try {
    if (!zip && loaded !== null && loaded !== chapterKey
      && window.confirm(`Replace your current work with "${chapterKey}"? Unsaved changes will be lost.`)) {
      await clearPersistedProject();
    }
    await editor.init('godot.editor');
  } catch (err) {
    // Engine init failed (e.g. the WASM failed to instantiate). This is usually transient and
    // a reload fixes it, so do that once automatically. The sessionStorage flag prevents loops.
    console.error('Engine initialization failed:', err);
    let retried = true;
    try {
      retried = !!sessionStorage.getItem('engineInitRetry');
      sessionStorage.setItem('engineInitRetry', '1');
    } catch (e) { /* can't guard against loops, so don't retry */ }
    if (retried) {
      ui.fail(err);
    } else {
      location.reload();
    }
    return;
  }
  try { sessionStorage.removeItem('engineInitRetry'); } catch (e) { /* ignore */ }

  // Persisted project present (matching chapter, or the user declined the replace).
  if (!editor.fileExists(`${PROJECT_DIR}/project.godot`)) {
    if (zip) {
      console.log('[chapter] loading user-provided zip');
    }
    editor.copyToFS('/tmp/preload.zip', await getZip());
    try { localStorage.setItem('loadedChapter', chapterKey); } catch (e) { /* ignore */ }
  }

  // Engine is initialised and the project is (or is about to be) in place: only launch the
  // editor once the user clicks Start.
  ui.markReady();
  await ui.startGate;
  await startEditorNow(ui);
}

async function fetchZip(url) {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Failed to fetch ${url}`);
  }
  return response.arrayBuffer();
}

async function fetchChapterZip(chapter, debug) {
  const zipUrl = getChapterZipUrl(chapter, debug);
  console.log(`[chapter] loading ${zipUrl}`);
  try {
    return await fetchZip(zipUrl);
  } catch (err) {
    // Final backup: with no ?chapter given, look for the zip next to this page.
    if (chapter) throw err;
    const fallbackUrl = zipUrl.replace(/^chapters\/[^/]+\//, '');
    console.warn(`${err.message}; trying ${fallbackUrl}`);
    try {
      return await fetchZip(fallbackUrl);
    } catch (fallbackErr) {
      throw new Error(`Failed to fetch ${zipUrl} or ${fallbackUrl}`);
    }
  }
}

function getChapterZipUrl(chapter, debug) {
  chapter = chapter || 'main'; // default chapter
  if (!/^[A-Za-z0-9_-]+$/.test(chapter)) {
    throw new Error(`Invalid chapter: ${chapter}`);
  }
  return `chapters/${chapter}/${debug ? 'debug-project.zip' : 'project.zip'}`;
}

function clearPersistedProject() {
  // Godot mounts IDBFS at /home/web_user; Emscripten names the IndexedDB database after the mount path.
  return new Promise((resolve) => {
    try {
      const req = indexedDB.deleteDatabase(PROJECT_DIR);
      req.onsuccess = req.onerror = () => resolve();
      req.onblocked = () => {
        console.warn('Clearing the saved project is blocked by another open editor tab.');
        resolve();
      };
    } catch (e) {
      console.warn('Failed to clear saved project', e);
      resolve();
    }
  });
}
