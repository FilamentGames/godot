/**************************************************************************/
/*  library_godot_os.js                                                   */
/**************************************************************************/
/*                         This file is part of:                          */
/*                             GODOT ENGINE                               */
/*                        https://godotengine.org                         */
/**************************************************************************/
/* Copyright (c) 2014-present Godot Engine contributors (see AUTHORS.md). */
/* Copyright (c) 2007-2014 Juan Linietsky, Ariel Manzur.                  */
/*                                                                        */
/* Permission is hereby granted, free of charge, to any person obtaining  */
/* a copy of this software and associated documentation files (the        */
/* "Software"), to deal in the Software without restriction, including    */
/* without limitation the rights to use, copy, modify, merge, publish,    */
/* distribute, sublicense, and/or sell copies of the Software, and to     */
/* permit persons to whom the Software is furnished to do so, subject to  */
/* the following conditions:                                              */
/*                                                                        */
/* The above copyright notice and this permission notice shall be         */
/* included in all copies or substantial portions of the Software.        */
/*                                                                        */
/* THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,        */
/* EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF     */
/* MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. */
/* IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY   */
/* CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT,   */
/* TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE      */
/* SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.                 */
/**************************************************************************/

const IDHandler = {
	$IDHandler: {
		_last_id: 0,
		_references: {},

		get: function (p_id) {
			return IDHandler._references[p_id];
		},

		add: function (p_data) {
			const id = ++IDHandler._last_id;
			IDHandler._references[id] = p_data;
			return id;
		},

		remove: function (p_id) {
			delete IDHandler._references[p_id];
		},
	},
};

autoAddDeps(IDHandler, '$IDHandler');
mergeInto(LibraryManager.library, IDHandler);

const GodotConfig = {
	$GodotConfig__postset: 'Module["initConfig"] = GodotConfig.init_config;',
	$GodotConfig__deps: ['$GodotRuntime'],
	$GodotConfig: {
		canvas: null,
		locale: 'en',
		canvas_resize_policy: 2, // Adaptive
		virtual_keyboard: false,
		persistent_drops: false,
		godot_pool_size: 4,
		on_execute: null,
		on_exit: null,

		init_config: function (p_opts) {
			GodotConfig.canvas_resize_policy = p_opts['canvasResizePolicy'];
			GodotConfig.canvas = p_opts['canvas'];
			GodotConfig.locale = p_opts['locale'] || GodotConfig.locale;
			GodotConfig.virtual_keyboard = p_opts['virtualKeyboard'];
			GodotConfig.persistent_drops = !!p_opts['persistentDrops'];
			GodotConfig.godot_pool_size = p_opts['godotPoolSize'];
			GodotConfig.on_execute = p_opts['onExecute'];
			GodotConfig.on_exit = p_opts['onExit'];
			if (p_opts['focusCanvas']) {
				GodotConfig.canvas.focus();
			}
		},

		locate_file: function (file) {
			return Module['locateFile'](file);
		},
		clear: function () {
			GodotConfig.canvas = null;
			GodotConfig.locale = 'en';
			GodotConfig.canvas_resize_policy = 2;
			GodotConfig.virtual_keyboard = false;
			GodotConfig.persistent_drops = false;
			GodotConfig.on_execute = null;
			GodotConfig.on_exit = null;
		},
	},

	godot_js_config_canvas_id_get__proxy: 'sync',
	godot_js_config_canvas_id_get__sig: 'vii',
	godot_js_config_canvas_id_get: function (p_ptr, p_ptr_max) {
		GodotRuntime.stringToHeap(`#${GodotConfig.canvas.id}`, p_ptr, p_ptr_max);
	},

	godot_js_config_locale_get__proxy: 'sync',
	godot_js_config_locale_get__sig: 'vii',
	godot_js_config_locale_get: function (p_ptr, p_ptr_max) {
		GodotRuntime.stringToHeap(GodotConfig.locale, p_ptr, p_ptr_max);
	},
};

autoAddDeps(GodotConfig, '$GodotConfig');
mergeInto(LibraryManager.library, GodotConfig);

const GodotFS = {
	$GodotFS__deps: ['$FS', '$IDBFS', '$PATH_FS', '$GodotRuntime'],
	$GodotFS__postset: [
		'Module["initFS"] = GodotFS.init;',
		'Module["copyToFS"] = GodotFS.copy_to_fs;',
		'Module["fileExists"] = GodotFS.exists;',
		'Module["fsSyncPending"] = GodotFS.is_sync_pending;',
	].join(''),
	$GodotFS: {
		// ERRNO_CODES works every odd version of emscripten, but this will break too eventually.
		ENOENT: 44,
		ENOTDIR: 54,
		// Delay between the first unsynced change and the automatic sync that persists it.
		AUTO_SYNC_DELAY_MS: 250,
		// Longest wait between retries after a failed sync.
		MAX_RETRY_DELAY_MS: 30000,
		_idbfs: false,
		_syncing: false,
		_mount_points: [],
		// Paths under a persistent mount point changed since the last sync (a Set, created in init).
		// Syncing writes or deletes only these IndexedDB entries instead of comparing the whole
		// file system with the whole database, which takes several seconds on large projects.
		_dirty: null,
		// Keys known to be stored in IndexedDB, per mount point (Sets).
		_remote_keys: {},
		_fs_wrapped: false,
		_sync_promise: null,
		_queued_sync_promise: null,
		_auto_sync_timer: null,
		_retry_delay_ms: 0,

		is_persistent: function () {
			return GodotFS._idbfs ? 1 : 0;
		},

		// Whether changes to persistent paths have not been written to IndexedDB yet.
		is_sync_pending: function () {
			return GodotFS._syncing
				|| GodotFS._auto_sync_timer !== null
				|| (GodotFS._dirty !== null && GodotFS._dirty.size > 0);
		},

		_mount_for: function (path) {
			for (let i = 0; i < GodotFS._mount_points.length; i++) {
				const mount_point = GodotFS._mount_points[i];
				if (path.startsWith(`${mount_point}/`)) {
					return mount_point;
				}
			}
			return null;
		},

		// Records that a path changed. Pass is_absolute when the path is already absolute and
		// normalized, as FS.getPath returns it.
		_mark: function (path, is_absolute) {
			if (!GodotFS._idbfs || typeof path !== 'string') {
				return;
			}
			const abs_path = is_absolute ? path : PATH_FS.resolve(path);
			if (GodotFS._mount_for(abs_path) === null) {
				return;
			}
			GodotFS._dirty.add(abs_path);
			GodotFS._schedule_auto_sync(GodotFS.AUTO_SYNC_DELAY_MS);
		},

		_mark_node: function (node) {
			if (GodotFS._idbfs && node) {
				GodotFS._mark(FS.getPath(node), true);
			}
		},

		_mark_path_or_node: function (path_or_node) {
			if (typeof path_or_node === 'string') {
				GodotFS._mark(path_or_node, false);
			} else {
				GodotFS._mark_node(path_or_node);
			}
		},

		// Records a path and, if it is a directory, everything inside it.
		_mark_tree: function (abs_path) {
			GodotFS._mark(abs_path, true);
			let stat;
			try {
				stat = FS.stat(abs_path);
			} catch (e) {
				return;
			}
			if (!FS.isDir(stat.mode)) {
				return;
			}
			FS.readdir(abs_path).forEach(function (name) {
				if (name !== '.' && name !== '..') {
					GodotFS._mark_tree(`${abs_path}/${name}`);
				}
			});
		},

		// Wraps the FS calls that change files, so that sync knows which entries to write.
		// This runs at the FS level because Godot's own close notification reports the
		// temporary file of a safe save, and renames and new directories are not reported.
		_wrap_fs: function () {
			if (GodotFS._fs_wrapped) {
				return;
			}
			GodotFS._fs_wrapped = true;
			function after(name, mark) {
				const original = FS[name];
				if (typeof original !== 'function') {
					return;
				}
				FS[name] = function (...args) {
					const ret = original.apply(FS, args);
					try {
						mark(...args);
					} catch (e) {
						// Never let change tracking break a file operation that succeeded.
						GodotRuntime.error('Failed to track file system change', e);
					}
					return ret;
				};
			}
			const mark_path = function (path) {
				GodotFS._mark(path, false);
			};
			const mark_stream = function (stream) {
				GodotFS._mark_node(stream.node);
			};
			const mark_fd = function (fd) {
				GodotFS._mark_node(FS.getStreamChecked(fd).node);
			};
			after('write', mark_stream);
			after('msync', mark_stream);
			after('mknod', mark_path);
			after('mkdir', mark_path);
			after('symlink', function (old_path, new_path) {
				GodotFS._mark(new_path, false);
			});
			after('unlink', mark_path);
			after('rmdir', mark_path);
			after('utime', mark_path);
			after('chmod', GodotFS._mark_path_or_node);
			after('truncate', GodotFS._mark_path_or_node);
			after('fchmod', mark_fd);
			after('ftruncate', mark_fd);
			after('rename', function (old_path, new_path) {
				const old_abs = PATH_FS.resolve(old_path);
				GodotFS._mark(old_abs, true);
				GodotFS._mark_tree(PATH_FS.resolve(new_path));
				// A renamed directory takes its stored children with it: delete those entries.
				const mount_point = GodotFS._mount_for(old_abs);
				const keys = mount_point === null ? null : GodotFS._remote_keys[mount_point];
				if (keys) {
					const prefix = `${old_abs}/`;
					keys.forEach(function (key) {
						if (key.startsWith(prefix)) {
							GodotFS._mark(key, true);
						}
					});
				}
			});
			// Remember which keys IndexedDB holds when the file system is populated from it.
			const get_remote_set = IDBFS.getRemoteSet;
			IDBFS.getRemoteSet = function (mount, callback) {
				get_remote_set(mount, function (err, remote) {
					if (!err && remote) {
						GodotFS._remote_keys[mount.mountpoint] = new Set(Object.keys(remote.entries));
					}
					callback(err, remote);
				});
			};
		},

		_schedule_auto_sync: function (delay_ms) {
			if (GodotFS._auto_sync_timer !== null) {
				return;
			}
			GodotFS._auto_sync_timer = setTimeout(function () {
				GodotFS._auto_sync_timer = null;
				GodotFS.sync();
			}, delay_ms);
		},

		// Initialize godot file system, setting up persistent paths.
		// Returns a promise that resolves when the FS is ready.
		// We keep track of mount_points, so that we can properly close the IDBFS
		// since emscripten is not doing it by itself. (emscripten GH#12516).
		init: function (persistentPaths) {
			GodotFS._idbfs = false;
			if (!Array.isArray(persistentPaths)) {
				return Promise.reject(new Error('Persistent paths must be an array'));
			}
			if (!persistentPaths.length) {
				return Promise.resolve();
			}
			GodotFS._mount_points = persistentPaths.map(function (path) {
				return PATH_FS.resolve(path);
			});
			GodotFS._dirty = new Set();
			GodotFS._remote_keys = {};
			GodotFS._wrap_fs();

			function createRecursive(dir) {
				try {
					FS.stat(dir);
				} catch (e) {
					if (e.errno !== GodotFS.ENOENT) {
						// Let mkdirTree throw in case, we cannot trust the above check.
						GodotRuntime.error(e);
					}
					FS.mkdirTree(dir);
				}
			}

			GodotFS._mount_points.forEach(function (path) {
				createRecursive(path);
				FS.mount(IDBFS, {}, path);
			});
			return new Promise(function (resolve, reject) {
				FS.syncfs(true, function (err) {
					if (err) {
						GodotFS._mount_points = [];
						GodotFS._idbfs = false;
						GodotRuntime.print(`IndexedDB not available: ${err.message}`);
					} else {
						GodotFS._idbfs = true;
					}
					resolve(err);
				});
			});
		},

		// Deinit godot file system, making sure to unmount file systems, and close IDBFS(s).
		deinit: function () {
			GodotFS._mount_points.forEach(function (path) {
				try {
					FS.unmount(path);
				} catch (e) {
					GodotRuntime.print('Already unmounted', e);
				}
				if (GodotFS._idbfs && IDBFS.dbs[path]) {
					IDBFS.dbs[path].close();
					delete IDBFS.dbs[path];
				}
			});
			if (GodotFS._auto_sync_timer !== null) {
				clearTimeout(GodotFS._auto_sync_timer);
				GodotFS._auto_sync_timer = null;
			}
			GodotFS._mount_points = [];
			GodotFS._idbfs = false;
			GodotFS._syncing = false;
			GodotFS._dirty = null;
			GodotFS._remote_keys = {};
			GodotFS._sync_promise = null;
			GodotFS._queued_sync_promise = null;
			GodotFS._retry_delay_ms = 0;
		},

		// Writes the changed paths to IndexedDB. Returns a promise that resolves with an error,
		// or null, once every change made before the call is stored. A call made while a sync
		// is running is queued to run after it, and queued calls share one sync.
		sync: function () {
			if (!GodotFS._idbfs) {
				return Promise.resolve(null);
			}
			if (GodotFS._syncing) {
				if (GodotFS._queued_sync_promise === null) {
					GodotFS._queued_sync_promise = GodotFS._sync_promise.then(function () {
						GodotFS._queued_sync_promise = null;
						return GodotFS.sync();
					});
				}
				return GodotFS._queued_sync_promise;
			}
			if (GodotFS._auto_sync_timer !== null) {
				clearTimeout(GodotFS._auto_sync_timer);
				GodotFS._auto_sync_timer = null;
			}
			GodotFS._syncing = true;
			GodotFS._sync_promise = GodotFS._flush_dirty().then(function (error) {
				GodotFS._syncing = false;
				if (error) {
					GodotRuntime.error(`Failed to save IDB file system: ${error.message}`);
					// The failed changes are dirty again: retry later, waiting longer each time.
					GodotFS._retry_delay_ms = Math.min(Math.max(GodotFS._retry_delay_ms * 2, 1000), GodotFS.MAX_RETRY_DELAY_MS);
					if (GodotFS._idbfs) {
						GodotFS._schedule_auto_sync(GodotFS._retry_delay_ms);
					}
				} else {
					GodotFS._retry_delay_ms = 0;
				}
				return error;
			});
			return GodotFS._sync_promise;
		},

		_flush_dirty: function () {
			const paths = Array.from(GodotFS._dirty);
			GodotFS._dirty.clear();
			const by_mount = {};
			paths.forEach(function (path) {
				const mount_point = GodotFS._mount_for(path);
				if (mount_point === null) {
					return;
				}
				if (!by_mount[mount_point]) {
					by_mount[mount_point] = new Set();
				}
				const batch = by_mount[mount_point];
				batch.add(path);
				// IndexedDB needs an entry for every parent directory too. A stored directory's
				// own parents are stored already, so stop at the first one that is.
				const keys = GodotFS._remote_keys[mount_point];
				let parent = path.slice(0, path.lastIndexOf('/'));
				while (parent.length > mount_point.length && !(keys && keys.has(parent)) && !batch.has(parent)) {
					batch.add(parent);
					parent = parent.slice(0, parent.lastIndexOf('/'));
				}
			});
			const mount_points = Object.keys(by_mount);
			if (!mount_points.length) {
				return Promise.resolve(null);
			}
			return Promise.all(mount_points.map(function (mount_point) {
				return GodotFS._flush_mount(mount_point, Array.from(by_mount[mount_point]));
			})).then(function (errors) {
				return errors.find(function (error) {
					return error;
				}) || null;
			});
		},

		// Writes or deletes the IndexedDB entries of the given paths in one transaction.
		_flush_mount: function (mount_point, paths) {
			return new Promise(function (resolve) {
				const requeue = function () {
					if (GodotFS._dirty !== null) {
						paths.forEach(function (path) {
							GodotFS._dirty.add(path);
						});
					}
				};
				IDBFS.getDB(mount_point, function (db_error, db) {
					if (db_error) {
						requeue();
						resolve(db_error);
						return;
					}
					const stored = [];
					const removed = [];
					let finished = false;
					let transaction;
					const finish = function (error) {
						if (finished) {
							return;
						}
						finished = true;
						const keys = GodotFS._remote_keys[mount_point];
						if (error) {
							requeue();
						} else if (keys) {
							stored.forEach(function (path) {
								keys.add(path);
							});
							removed.forEach(function (path) {
								keys.delete(path);
							});
						}
						resolve(error);
					};
					try {
						transaction = db.transaction([IDBFS.DB_STORE_NAME], 'readwrite');
					} catch (e) {
						finish(e);
						return;
					}
					transaction.oncomplete = function () {
						finish(null);
					};
					transaction.onerror = function (event) {
						finish(transaction.error || event.target.error || new Error('IndexedDB transaction failed'));
					};
					transaction.onabort = function () {
						finish(transaction.error || new Error('IndexedDB transaction aborted'));
					};
					try {
						const store = transaction.objectStore(IDBFS.DB_STORE_NAME);
						paths.forEach(function (path) {
							// loadLocalEntry calls back synchronously. put() copies the contents
							// right away, so later writes to the file cannot change this entry.
							let entry = null;
							let load_error = null;
							IDBFS.loadLocalEntry(path, function (err, local_entry) {
								load_error = err;
								entry = local_entry;
							});
							if (entry) {
								store.put(entry, path);
								stored.push(path);
							} else if (load_error && (load_error.errno === GodotFS.ENOENT || load_error.errno === GodotFS.ENOTDIR)) {
								store.delete(path);
								removed.push(path);
							} else if (load_error) {
								GodotRuntime.print(`Not saving ${path} to IndexedDB: ${load_error.message}`);
							}
						});
					} catch (e) {
						try {
							transaction.abort();
						} catch (abort_error) {
							// Already finished.
						}
						finish(e);
					}
				});
			});
		},

		// Copies a buffer to the internal file system. Creating directories recursively.
		copy_to_fs: function (path, buffer) {
			const idx = path.lastIndexOf('/');
			let dir = '/';
			if (idx > 0) {
				dir = path.slice(0, idx);
			}
			try {
				FS.stat(dir);
			} catch (e) {
				if (e.errno !== GodotFS.ENOENT) {
					// Let mkdirTree throw in case, we cannot trust the above check.
					GodotRuntime.error(e);
				}
				FS.mkdirTree(dir);
			}
			FS.writeFile(path, new Uint8Array(buffer));
		},

		exists: function (path) {
			try {
				FS.stat(path);
				return true;
			} catch (e) {
				return false;
			}
		},
	},
};
mergeInto(LibraryManager.library, GodotFS);

const GodotOS = {
	$GodotOS__deps: ['$GodotRuntime', '$GodotConfig', '$GodotFS'],
	$GodotOS__postset: [
		'Module["request_quit"] = function() { GodotOS.request_quit() };',
		'Module["onExit"] = GodotOS.cleanup;',
		'GodotOS._fs_sync_promise = Promise.resolve();',
	].join(''),
	$GodotOS: {
		request_quit: function () {},
		_async_cbs: [],
		_fs_sync_promise: null,

		atexit: function (p_promise_cb) {
			GodotOS._async_cbs.push(p_promise_cb);
		},

		cleanup: function (exit_code) {
			const cb = GodotConfig.on_exit;
			GodotFS.deinit();
			GodotConfig.clear();
			if (cb) {
				cb(exit_code);
			}
		},

		finish_async: function (callback) {
			GodotOS._fs_sync_promise.then(function (err) {
				const promises = [];
				GodotOS._async_cbs.forEach(function (cb) {
					promises.push(new Promise(cb));
				});
				return Promise.all(promises);
			}).then(function () {
				return GodotFS.sync(); // Final FS sync.
			}).then(function (err) {
				// Always deferred.
				setTimeout(function () {
					callback();
				}, 0);
			});
		},
	},

	godot_js_os_finish_async__proxy: 'sync',
	godot_js_os_finish_async__sig: 'vi',
	godot_js_os_finish_async: function (p_callback) {
		const func = GodotRuntime.get_func(p_callback);
		GodotOS.finish_async(func);
	},

	godot_js_os_request_quit_cb__proxy: 'sync',
	godot_js_os_request_quit_cb__sig: 'vi',
	godot_js_os_request_quit_cb: function (p_callback) {
		GodotOS.request_quit = GodotRuntime.get_func(p_callback);
	},

	godot_js_os_fs_is_persistent__proxy: 'sync',
	godot_js_os_fs_is_persistent__sig: 'i',
	godot_js_os_fs_is_persistent: function () {
		return GodotFS.is_persistent();
	},

	godot_js_os_fs_sync__proxy: 'sync',
	godot_js_os_fs_sync__sig: 'vi',
	godot_js_os_fs_sync: function (callback) {
		const func = GodotRuntime.get_func(callback);
		GodotOS._fs_sync_promise = GodotFS.sync();
		GodotOS._fs_sync_promise.then(function (err) {
			func();
		});
	},

	godot_js_os_has_feature__proxy: 'sync',
	godot_js_os_has_feature__sig: 'ii',
	godot_js_os_has_feature: function (p_ftr) {
		const ftr = GodotRuntime.parseString(p_ftr);
		const ua = navigator.userAgent;
		if (ftr === 'web_macos') {
			return (ua.indexOf('Mac') !== -1) ? 1 : 0;
		}
		if (ftr === 'web_windows') {
			return (ua.indexOf('Windows') !== -1) ? 1 : 0;
		}
		if (ftr === 'web_android') {
			return (ua.indexOf('Android') !== -1) ? 1 : 0;
		}
		if (ftr === 'web_ios') {
			return ((ua.indexOf('iPhone') !== -1) || (ua.indexOf('iPad') !== -1) || (ua.indexOf('iPod') !== -1)) ? 1 : 0;
		}
		if (ftr === 'web_linuxbsd') {
			return ((ua.indexOf('CrOS') !== -1) || (ua.indexOf('BSD') !== -1) || (ua.indexOf('Linux') !== -1) || (ua.indexOf('X11') !== -1)) ? 1 : 0;
		}
		return 0;
	},

	godot_js_os_execute__proxy: 'sync',
	godot_js_os_execute__sig: 'ii',
	godot_js_os_execute: function (p_json) {
		const json_args = GodotRuntime.parseString(p_json);
		const args = JSON.parse(json_args);
		if (GodotConfig.on_execute) {
			GodotConfig.on_execute(args);
			return 0;
		}
		return 1;
	},

	godot_js_os_request_game_quit__proxy: 'sync',
	godot_js_os_request_game_quit__sig: 'i',
	godot_js_os_request_game_quit: function () {
		if (typeof globalThis['godotRequestGameQuit'] === 'function') {
			globalThis['godotRequestGameQuit']();
			return 0;
		}
		return 1;
	},

	godot_js_os_shell_open__proxy: 'sync',
	godot_js_os_shell_open__sig: 'vi',
	godot_js_os_shell_open: function (p_uri) {
		window.open(GodotRuntime.parseString(p_uri), '_blank');
	},

	godot_js_os_hw_concurrency_get__proxy: 'sync',
	godot_js_os_hw_concurrency_get__sig: 'i',
	godot_js_os_hw_concurrency_get: function () {
		// TODO Godot core needs fixing to avoid spawning too many threads (> 24).
		const concurrency = navigator.hardwareConcurrency || 1;
		return concurrency < 2 ? concurrency : 2;
	},

	godot_js_os_thread_pool_size_get__proxy: 'sync',
	godot_js_os_thread_pool_size_get__sig: 'i',
	godot_js_os_thread_pool_size_get: function () {
		if (typeof PThread === 'undefined') {
			// Threads aren't supported, so default to `1`.
			return 1;
		}

		return GodotConfig.godot_pool_size;
	},

	godot_js_os_download_buffer__proxy: 'sync',
	godot_js_os_download_buffer__sig: 'viiii',
	godot_js_os_download_buffer: function (p_ptr, p_size, p_name, p_mime) {
		const buf = GodotRuntime.heapSlice(HEAP8, p_ptr, p_size);
		const name = GodotRuntime.parseString(p_name);
		const mime = GodotRuntime.parseString(p_mime);
		const blob = new Blob([buf], { type: mime });
		const url = window.URL.createObjectURL(blob);
		const a = document.createElement('a');
		a.href = url;
		a.download = name;
		a.style.display = 'none';
		document.body.appendChild(a);
		a.click();
		a.remove();
		window.URL.revokeObjectURL(url);
	},
};

autoAddDeps(GodotOS, '$GodotOS');
mergeInto(LibraryManager.library, GodotOS);

/*
 * Godot event listeners.
 * Keeps track of registered event listeners so it can remove them on shutdown.
 */
const GodotEventListeners = {
	$GodotEventListeners__deps: ['$GodotOS'],
	$GodotEventListeners__postset: 'GodotOS.atexit(function(resolve, reject) { GodotEventListeners.clear(); resolve(); });',
	$GodotEventListeners: {
		handlers: [],

		has: function (target, event, method, capture) {
			return GodotEventListeners.handlers.findIndex(function (e) {
				return e.target === target && e.event === event && e.method === method && e.capture === capture;
			}) !== -1;
		},

		add: function (target, event, method, capture) {
			if (GodotEventListeners.has(target, event, method, capture)) {
				return;
			}
			function Handler(p_target, p_event, p_method, p_capture) {
				this.target = p_target;
				this.event = p_event;
				this.method = p_method;
				this.capture = p_capture;
			}
			GodotEventListeners.handlers.push(new Handler(target, event, method, capture));
			target.addEventListener(event, method, capture);
		},

		clear: function () {
			GodotEventListeners.handlers.forEach(function (h) {
				h.target.removeEventListener(h.event, h.method, h.capture);
			});
			GodotEventListeners.handlers.length = 0;
		},
	},
};
mergeInto(LibraryManager.library, GodotEventListeners);

const GodotPWA = {

	$GodotPWA__deps: ['$GodotRuntime', '$GodotEventListeners'],
	$GodotPWA: {
		hasUpdate: false,

		updateState: function (cb, reg) {
			if (!reg) {
				return;
			}
			if (!reg.active) {
				return;
			}
			if (reg.waiting) {
				GodotPWA.hasUpdate = true;
				cb();
			}
			GodotEventListeners.add(reg, 'updatefound', function () {
				const installing = reg.installing;
				GodotEventListeners.add(installing, 'statechange', function () {
					if (installing.state === 'installed') {
						GodotPWA.hasUpdate = true;
						cb();
					}
				});
			});
		},
	},

	godot_js_pwa_cb__proxy: 'sync',
	godot_js_pwa_cb__sig: 'vi',
	godot_js_pwa_cb: function (p_update_cb) {
		if ('serviceWorker' in navigator) {
			try {
				const cb = GodotRuntime.get_func(p_update_cb);
				navigator.serviceWorker.getRegistration().then(GodotPWA.updateState.bind(null, cb));
			} catch (e) {
				GodotRuntime.error('Failed to assign PWA callback', e);
			}
		}
	},

	godot_js_pwa_update__proxy: 'sync',
	godot_js_pwa_update__sig: 'i',
	godot_js_pwa_update: function () {
		if ('serviceWorker' in navigator && GodotPWA.hasUpdate) {
			try {
				navigator.serviceWorker.getRegistration().then(function (reg) {
					if (!reg || !reg.waiting) {
						return;
					}
					reg.waiting.postMessage('update');
				});
			} catch (e) {
				GodotRuntime.error(e);
				return 1;
			}
			return 0;
		}
		return 1;
	},
};

autoAddDeps(GodotPWA, '$GodotPWA');
mergeInto(LibraryManager.library, GodotPWA);
