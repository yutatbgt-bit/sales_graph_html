/**
 * 売上分析ダッシュボード メインコントローラー (Dark Luxury Theme)
 * セキュリティ方針:
 * - innerHTML / outerHTML は一切禁止
 * - DOM生成は createElement / textContent / appendChild のみで行う
 * - XSS耐性、ファイル型およびサイズ制限、厳格なファイル名サニタイズ
 * - 基準データ（昨年）と比較日データ（今期）の期間自動判定・安全なスワップ
 */
(function (global) {
  'use strict';

  // Clickjacking 対策: 外部サイトの iframe 内での埋め込み実行を遮断
  if (global.top !== global.self) {
    if (document.body) {
      document.body.replaceChildren();
    }
    return;
  }

  const MAX_FILE_SIZE_BYTES = 20 * 1024 * 1024;
  const THEME_STORAGE_KEY = 'sales_graph_theme';
  const ALLOWED_RESET_TARGETS = Object.freeze(['compare', 'base', 'both']);
  const RESET_CONFIRM_LABELS = Object.freeze({
    compare: '比較日データを一括削除',
    base: '基準データを一括削除',
    both: '両方のデータを一括削除'
  });
  const RESET_COMPLETE_MESSAGES = Object.freeze({
    compare: '全店舗の「比較日データ（今期）」を一括削除しました。',
    base: '全店舗の「基準データ（昨年）」を一括削除しました。',
    both: '全店舗の「比較日データ」と「基準データ」を一括削除しました。'
  });

  // ==========================================================================
  // ハイブリッド・ストレージマネージャー (IndexedDB + localStorage フォールバック)
  // 店舗プロファイルごとのデータ完全分離対応
  // ==========================================================================
  const AppStorage = (function () {
    const DB_NAME = 'SalesGraphAppDB';
    const DB_VERSION = 1;
    const STORE_NAME = 'graph_store';
    const DEFAULT_PROFILE_NAME = '全店';
    const PROFILES_KEY = 'profiles';
    const PROFILE_PREFIX = 'app_state::';

    function openDB() {
      return new Promise(function (resolve, reject) {
        if (!window.indexedDB) {
          return reject(new Error('IndexedDB not supported'));
        }
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = function (e) {
          const db = e.target.result;
          if (!db.objectStoreNames.contains(STORE_NAME)) {
            db.createObjectStore(STORE_NAME);
          }
        };
        req.onsuccess = function (e) { resolve(e.target.result); };
        req.onerror = function (e) { reject(e.target.error); };
      });
    }

    function get(key) {
      return openDB().then(function (db) {
        return new Promise(function (resolve, reject) {
          const tx = db.transaction(STORE_NAME, 'readonly');
          const store = tx.objectStore(STORE_NAME);
          const req = store.get(key);
          req.onsuccess = function () { resolve(req.result); };
          req.onerror = function () { reject(req.error); };
        });
      }).catch(function () {
        try {
          const raw = localStorage.getItem('sg_' + key);
          return raw ? JSON.parse(raw) : null;
        } catch (e) {
          return null;
        }
      });
    }

    function set(key, val) {
      return openDB().then(function (db) {
        return new Promise(function (resolve, reject) {
          const tx = db.transaction(STORE_NAME, 'readwrite');
          const store = tx.objectStore(STORE_NAME);
          const req = store.put(val, key);
          req.onsuccess = function () { resolve(); };
          req.onerror = function () { reject(req.error); };
        });
      }).catch(function () {
        try {
          localStorage.setItem('sg_' + key, JSON.stringify(val));
        } catch (e) {
          console.warn('[AppStorage] localStorage set failed:', e);
        }
      });
    }

    function remove(key) {
      return openDB().then(function (db) {
        return new Promise(function (resolve, reject) {
          const tx = db.transaction(STORE_NAME, 'readwrite');
          const store = tx.objectStore(STORE_NAME);
          const req = store.delete(key);
          req.onsuccess = function () { resolve(); };
          req.onerror = function () { reject(req.error); };
        });
      }).catch(function () {
        try {
          localStorage.removeItem('sg_' + key);
        } catch (e) { }
      });
    }

    function getProfiles() {
      return get(PROFILES_KEY).then(function (list) {
        if (Array.isArray(list) && list.length > 0) {
          const cleaned = list.filter(function (p) {
            if (!p || typeof p !== 'string') return false;
            const t = p.trim();
            if (t.length === 0) return false;
            // Sheet1, 空店舗 等の無効なプロファイル名を完全排除
            if (/^(?:sheet\s*\d*|シート\s*\d*|page\s*\d*|table\s*\d*|ワークシート\d*|空店舗)$/i.test(t)) {
              return false;
            }
            return true;
          });
          if (cleaned.length > 0) return cleaned;
        }
        return [DEFAULT_PROFILE_NAME];
      });
    }

    function saveProfiles(profiles) {
      const sanitized = Array.isArray(profiles) ? profiles.filter(function (p) {
        if (!p || typeof p !== 'string') return false;
        const t = p.trim();
        if (t.length === 0) return false;
        if (/^(?:sheet\s*\d*|シート\s*\d*|page\s*\d*|table\s*\d*|ワークシート\d*|空店舗)$/i.test(t)) {
          return false;
        }
        return true;
      }) : [DEFAULT_PROFILE_NAME];
      return set(PROFILES_KEY, sanitized.length > 0 ? sanitized : [DEFAULT_PROFILE_NAME]);
    }

    function loadProfileState(profileName) {
      const name = profileName || DEFAULT_PROFILE_NAME;
      const key = PROFILE_PREFIX + name;
      return get(key).then(function (data) {
        if (data) return data;
        // 旧仕様 (app_state) からの移行互換
        if (name === DEFAULT_PROFILE_NAME) {
          return get('app_state').then(function (legacyData) {
            if (legacyData) {
              set(key, legacyData);
              return legacyData;
            }
            return null;
          });
        }
        return null;
      });
    }

    function saveProfileState(profileName, stateData) {
      const name = profileName || DEFAULT_PROFILE_NAME;
      return set(PROFILE_PREFIX + name, stateData);
    }

    function deleteProfile(profileName) {
      const name = profileName || DEFAULT_PROFILE_NAME;
      return remove(PROFILE_PREFIX + name);
    }

    function clearProfileState(profileName) {
      const name = profileName || DEFAULT_PROFILE_NAME;
      return remove(PROFILE_PREFIX + name);
    }

    function loadAllProfilesState() {
      return getProfiles().then(function (profiles) {
        // ハードコードされた店舗は強制読み込みせず、登録されているプロファイルを基準に取得
        const set = new Set();
        (profiles || []).forEach(function (p) {
          if (p && typeof p === 'string' && p.trim()) set.add(p.trim());
        });
        const targetList = Array.from(set);

        const promises = targetList.map(function (pName) {
          return loadProfileState(pName).then(function (state) {
            return { profileName: pName, state: state };
          });
        });
        return Promise.all(promises);
      });
    }

    const ALLOWED_PROFILE_STATE_KEYS = Object.freeze([
      'cacheVersion',
      'baseDataSet',
      'baseFileName',
      'basePeriodInfo',
      'baseStoreName',
      'compareDataSet',
      'compareFileName',
      'comparePeriodInfo',
      'compareStoreName',
      'comparisonMode',
      'savedAt'
    ]);

    function buildSlotClearedProfileState(rawRecord, target) {
      if (!rawRecord || typeof rawRecord !== 'object' || Array.isArray(rawRecord)) {
        return null;
      }
      const clean = {};
      ALLOWED_PROFILE_STATE_KEYS.forEach(function (key) {
        if (Object.hasOwn(rawRecord, key)) {
          clean[key] = rawRecord[key];
        }
      });

      if (target === 'compare') {
        clean.compareDataSet = null;
        clean.compareFileName = '';
        clean.comparePeriodInfo = null;
        clean.compareStoreName = '';
      } else if (target === 'base') {
        clean.baseDataSet = null;
        clean.baseFileName = '';
        clean.basePeriodInfo = null;
        clean.baseStoreName = '';
      }

      const hasBase = Array.isArray(clean.baseDataSet) && clean.baseDataSet.length > 0;
      const hasCompare = Array.isArray(clean.compareDataSet) && clean.compareDataSet.length > 0;
      if (!hasBase && !hasCompare) {
        return null;
      }

      clean.savedAt = Date.now();
      return clean;
    }

    function clearStoresDataByTarget(target) {
      if (!ALLOWED_RESET_TARGETS.includes(target)) {
        return Promise.reject(new Error('不正な削除対象が指定されました。'));
      }

      // 1. IndexedDB内の全キーを走査し、PROFILES_KEY以外の対象スロットデータを消去
      const dbPromise = openDB().then(function (db) {
        return new Promise(function (resolve, reject) {
          try {
            const tx = db.transaction(STORE_NAME, 'readwrite');
            const store = tx.objectStore(STORE_NAME);

            if (target === 'both') {
              if (typeof store.getAllKeys === 'function') {
                const req = store.getAllKeys();
                req.onsuccess = function () {
                  const keys = req.result || [];
                  keys.forEach(function (k) {
                    if (k !== PROFILES_KEY) {
                      store.delete(k);
                    }
                  });
                };
              } else if (typeof store.openCursor === 'function') {
                const cursorReq = store.openCursor();
                cursorReq.onsuccess = function (e) {
                  const cursor = e.target.result;
                  if (cursor) {
                    if (cursor.key !== PROFILES_KEY) {
                      cursor.delete();
                    }
                    cursor.continue();
                  }
                };
              }
            } else if (typeof store.openCursor === 'function') {
              const cursorReq = store.openCursor();
              cursorReq.onsuccess = function (e) {
                const cursor = e.target.result;
                if (!cursor) return;
                if (cursor.key !== PROFILES_KEY) {
                  const updated = buildSlotClearedProfileState(cursor.value, target);
                  if (updated) {
                    cursor.update(updated);
                  } else {
                    cursor.delete();
                  }
                }
                cursor.continue();
              };
            }

            tx.oncomplete = function () { resolve(); };
            tx.onerror = function (e) {
              console.warn('[AppStorage] IndexedDB clear tx error:', e);
              reject(e.target.error || new Error('IndexedDB clear transaction failed'));
            };
            tx.onabort = function () {
              reject(new Error('IndexedDB clear transaction aborted'));
            };
          } catch (ex) {
            reject(ex);
          }
        });
      }).catch(function (err) {
        console.warn('[AppStorage] clearStoresDataByTarget IndexedDB operation failed:', err);
      });

      // 2. localStorage 内のフォールバック・キャッシュも走査して同期更新・消去
      try {
        if (typeof window !== 'undefined' && window.localStorage) {
          const keysToProcess = [];
          for (let i = 0; i < localStorage.length; i++) {
            const k = localStorage.key(i);
            if (k && k !== 'sg_' + PROFILES_KEY && k !== THEME_STORAGE_KEY) {
              if (k.indexOf('sg_app_state') === 0 || k === 'sg_app_state' || k.indexOf('sg_') === 0) {
                keysToProcess.push(k);
              }
            }
          }
          keysToProcess.forEach(function (k) {
            if (target === 'both') {
              localStorage.removeItem(k);
              return;
            }
            try {
              const raw = localStorage.getItem(k);
              const parsed = raw ? JSON.parse(raw) : null;
              const updated = buildSlotClearedProfileState(parsed, target);
              if (updated) {
                localStorage.setItem(k, JSON.stringify(updated));
              } else {
                localStorage.removeItem(k);
              }
            } catch (_parseErr) {
              localStorage.removeItem(k);
            }
          });
        }
      } catch (e) {
        console.warn('[AppStorage] clear localStorage failed:', e);
      }

      return dbPromise;
    }

    function clearAllStoresData() {
      return clearStoresDataByTarget('both');
    }

    return {
      DEFAULT_PROFILE_NAME: DEFAULT_PROFILE_NAME,
      get: get,
      set: set,
      remove: remove,
      getProfiles: getProfiles,
      saveProfiles: saveProfiles,
      loadProfileState: loadProfileState,
      loadAllProfilesState: loadAllProfilesState,
      saveProfileState: saveProfileState,
      deleteProfile: deleteProfile,
      clearProfileState: clearProfileState,
      clearStoresDataByTarget: clearStoresDataByTarget,
      clearAllStoresData: clearAllStoresData
    };
  })();

  // アプリケーション状態
  let currentTheme = 'dark';
  let comparisonMode = 'date';  // 'date' (同日対比) | 'weekday' (同曜日対比)
  let currentViewMode = 'single'; // 'single' (個別店舗) | 'kanban' (全店同時比較)
  let currentTableTab = 'daily'; // 'daily' (日別データ一覧) | 'weekday' (曜日別分析)
  let baseDataSet = null;       // 基準データ (昨年売上)
  let compareDataSet = null;    // 比較日データ (今期売上)
  let baseAllStores = null;     // 全店舗基準データ解析結果
  let compareAllStores = null;  // 全店舗比較日データ解析結果
  let baseFileName = '';
  let compareFileName = '';

  // 店舗プロファイル管理状態
  let currentProfile = AppStorage.DEFAULT_PROFILE_NAME;
  let storeProfiles = [AppStorage.DEFAULT_PROFILE_NAME];
  let profileDialogMode = 'add'; // 'add' | 'rename'
  let pendingBulkSavePromise = null;
  let isSwitchingStore = false;
  let isResettingData = false;
  const loadSequence = { base: 0, compare: 0 };

  function isAllStoreLabel(name) {
    if (!name || typeof name !== 'string') return false;
    return /^(?:全店|全体|合計|全店舗|all|allstore|全社|全)$/i.test(name.trim().replace(/[\s　_\-]/g, ''));
  }

  /**
   * 複数シート解析キャッシュから対象店舗のデータを厳格に取得（全店と個別店舗の混同を完全遮断）
   */
  function getStoreDataFromMultiSheetCache(cacheObj, targetStoreName) {
    if (!cacheObj || !cacheObj.stores || !targetStoreName) return null;
    if (cacheObj.stores[targetStoreName]) {
      return cacheObj.stores[targetStoreName];
    }
    if (global.SalesParser && typeof global.SalesParser.matchStoreName === 'function') {
      const targetIsAll = isAllStoreLabel(targetStoreName);
      for (const k in cacheObj.stores) {
        if (!Object.prototype.hasOwnProperty.call(cacheObj.stores, k)) continue;
        if (isAllStoreLabel(k) !== targetIsAll) continue;
        if (global.SalesParser.matchStoreName(k, [targetStoreName]) === targetStoreName) {
          return cacheObj.stores[k];
        }
      }
    }
    return null;
  }

  function renameStoreInMemoryCache(cacheObj, oldName, newName) {
    if (!cacheObj || !oldName || !newName || oldName === newName) return;
    if (cacheObj.stores && Object.prototype.hasOwnProperty.call(cacheObj.stores, oldName)) {
      cacheObj.stores[newName] = cacheObj.stores[oldName];
      delete cacheObj.stores[oldName];
    }
    if (Array.isArray(cacheObj.storeNames)) {
      cacheObj.storeNames = cacheObj.storeNames.map(function (n) {
        return n === oldName ? newName : n;
      });
    }
  }

  function deleteStoreFromMemoryCache(cacheObj, targetName) {
    if (!cacheObj || !targetName) return;
    if (cacheObj.stores) {
      delete cacheObj.stores[targetName];
      if (global.SalesParser && typeof global.SalesParser.matchStoreName === 'function') {
        const targetIsAll = isAllStoreLabel(targetName);
        Object.keys(cacheObj.stores).forEach(function (k) {
          if (isAllStoreLabel(k) === targetIsAll && global.SalesParser.matchStoreName(k, [targetName]) === targetName) {
            delete cacheObj.stores[k];
          }
        });
      }
    }
    if (Array.isArray(cacheObj.storeNames)) {
      cacheObj.storeNames = cacheObj.storeNames.filter(function (n) {
        if (n === targetName) return false;
        if (global.SalesParser && typeof global.SalesParser.matchStoreName === 'function') {
          if (isAllStoreLabel(n) === isAllStoreLabel(targetName) && global.SalesParser.matchStoreName(n, [targetName]) === targetName) {
            return false;
          }
        }
        return true;
      });
    }
  }

  document.addEventListener('DOMContentLoaded', function () {
    initApp();
  });

  const CURRENT_CACHE_VERSION = '20261103_v2';

  /**
   * 現在の店舗プロファイルに対応するデータをストレージへ永続化
   */
  function saveCurrentProfileState() {
    return AppStorage.saveProfileState(currentProfile, {
      cacheVersion: CURRENT_CACHE_VERSION,
      baseDataSet: baseDataSet,
      baseFileName: baseFileName,
      basePeriodInfo: (baseDataSet && baseDataSet.periodInfo) ? baseDataSet.periodInfo : null,
      baseStoreName: (baseDataSet && baseDataSet.storeName) ? baseDataSet.storeName : currentProfile,
      compareDataSet: compareDataSet,
      compareFileName: compareFileName,
      comparePeriodInfo: (compareDataSet && compareDataSet.periodInfo) ? compareDataSet.periodInfo : null,
      compareStoreName: (compareDataSet && compareDataSet.storeName) ? compareDataSet.storeName : currentProfile,
      comparisonMode: comparisonMode,
      savedAt: Date.now()
    });
  }

  /**
   * キャッシュデータの健全性検証（古いパーサーによる1日欠損データの自動検出）
   * @param {Array} dataSet
   * @returns {boolean} true: 有効, false: 不正/破損キャッシュ
   */
  function isDataSetHealthy(dataSet) {
    if (!Array.isArray(dataSet) || dataSet.length === 0) return true;
    // 最初の営業日がDay 2以降で、かつ月次30日データ等の場合に1日欠損と判定
    const minDay = dataSet.reduce(function (min, item) { return Math.min(min, item.Day || 99); }, 99);
    if (minDay === 2 && dataSet.length >= 20) {
      return false; // 1日がスキップされていた旧キャッシュ
    }
    return true;
  }

  /**
   * 起動時および店舗切り替え時に保存済みデータを復元
   */
  function restorePersistedData() {
    return AppStorage.loadProfileState(currentProfile).then(function (state) {
      if (!state) {
        clearDashboardUI();
        return;
      }

      // バージョン不一致、または1日欠損キャッシュの検知時は古いキャッシュをパージ
      const isBaseHealthy = isDataSetHealthy(state.baseDataSet);
      const isCompHealthy = isDataSetHealthy(state.compareDataSet);
      const isVersionMatch = state.cacheVersion === CURRENT_CACHE_VERSION;

      if (!isVersionMatch || !isBaseHealthy || !isCompHealthy) {
        AppStorage.clearProfileState(currentProfile);
        clearDashboardUI();
        showStatusMessage('パーサーの精度改善（1日欠損の解消）に伴いキャッシュを再初期化しました。最新のExcelファイルをドロップしてください。', 'info');
        return;
      }

      let restored = false;
      if (state.baseDataSet) {
        baseDataSet = state.baseDataSet;
        baseFileName = state.baseFileName || '';
        if (!baseDataSet.periodInfo) {
          baseDataSet.periodInfo = state.basePeriodInfo ||
            (global.SalesParser && typeof global.SalesParser.extractPeriodInfo === 'function'
              ? global.SalesParser.extractPeriodInfo([], baseFileName)
              : { year: null, month: null, dateKey: 0, label: '期間未特定' });
        }
        if (!baseDataSet.storeName) {
          baseDataSet.storeName = state.baseStoreName || currentProfile || '全店舗';
        }
        restored = true;
      } else {
        baseDataSet = null;
        baseFileName = '';
      }
      if (state.compareDataSet) {
        compareDataSet = state.compareDataSet;
        compareFileName = state.compareFileName || '';
        if (!compareDataSet.periodInfo) {
          compareDataSet.periodInfo = state.comparePeriodInfo ||
            (global.SalesParser && typeof global.SalesParser.extractPeriodInfo === 'function'
              ? global.SalesParser.extractPeriodInfo([], compareFileName)
              : { year: null, month: null, dateKey: 0, label: '期間未特定' });
        }
        if (!compareDataSet.storeName) {
          compareDataSet.storeName = state.compareStoreName || currentProfile || '全店舗';
        }
        restored = true;
      } else {
        compareDataSet = null;
        compareFileName = '';
      }
      if (state.comparisonMode === 'weekday' || state.comparisonMode === 'date') {
        comparisonMode = state.comparisonMode;
        updateComparisonModeButtons();
      }

      if (restored) {
        if (currentViewMode === 'kanban') {
          ensureWeekdayData(baseDataSet, baseFileName);
          ensureWeekdayData(compareDataSet, compareFileName);
          updateFilePill('file-name-base', baseDataSet, baseFileName, '基準(昨年)');
          updateFilePill('file-name-compare', compareDataSet, compareFileName, '比較(今期)');
          const hasCompare = !!(compareDataSet && compareDataSet.length > 0);
          const primaryData = hasCompare ? compareDataSet : baseDataSet;
          const secondaryData = hasCompare ? baseDataSet : null;
          if (primaryData && global.SalesChart && typeof global.SalesChart.buildComparisonPairs === 'function') {
            const pairs = global.SalesChart.buildComparisonPairs(primaryData, secondaryData, comparisonMode);
            updateKpiCards(pairs, primaryData, secondaryData, comparisonMode);
          }
        } else {
          updateDashboardView();
        }
        showStatusMessage('【' + currentProfile + '】の前回保存データを復元しました。', 'info');
      } else {
        clearDashboardUI();
      }
    }).catch(function (err) {
      console.warn('[restorePersistedData] error:', err);
    });
  }

  function initApp() {
    // テーマ初期化
    initTheme();

    // 全画面表示の初期化
    initFullscreen();

    // テーマ切り替えボタン
    const btnThemeToggle = document.getElementById('btn-theme-toggle');
    if (btnThemeToggle) {
      btnThemeToggle.addEventListener('click', function () {
        toggleTheme();
      });
    }

    // 対比方式切り替えボタン (同日対比 / 同曜日対比)
    const btnModeDate = document.getElementById('btn-mode-date');
    const btnModeWeekday = document.getElementById('btn-mode-weekday');
    if (btnModeDate) {
      btnModeDate.addEventListener('click', function () {
        setComparisonMode('date');
      });
    }
    if (btnModeWeekday) {
      btnModeWeekday.addEventListener('click', function () {
        setComparisonMode('weekday');
      });
    }

    // 表示ビュー切り替えボタン (個別店舗 / 全店同時比較カンバン)
    const btnViewSingle = document.getElementById('btn-view-single');
    const btnViewKanban = document.getElementById('btn-view-kanban');
    if (btnViewSingle) {
      btnViewSingle.addEventListener('click', function () {
        switchViewMode('single');
      });
    }
    if (btnViewKanban) {
      btnViewKanban.addEventListener('click', function () {
        switchViewMode('kanban');
      });
    }

    // 基準データ用コントロール
    setupDropZone('drop-zone-base', 'file-input-base', function (file) {
      handleFileSelected(file, 'base');
    });

    // 比較日データ用コントロール
    setupDropZone('drop-zone-compare', 'file-input-compare', function (file) {
      handleFileSelected(file, 'compare');
    });

    // PNG保存ボタン（A4印刷用 白背景2枚連続出力: 1枚目=カード＋グラフ[A4横], 2枚目=全列推移表[A4縦]）
    let isExportingPng = false;
    const btnExportPng = document.getElementById('btn-export-png');
    if (btnExportPng) {
      btnExportPng.addEventListener('click', async function () {
        if (isExportingPng) return;
        if (!compareDataSet && !baseDataSet) {
          showStatusMessage('エクスポートするデータがありません。ExcelまたはCSVファイルをアップロードしてください。', 'error');
          return;
        }
        if (!global.SalesExporter || typeof global.SalesExporter.exportA4ReportPages !== 'function') {
          showStatusMessage('PNG出力モジュールが読み込まれていません。', 'error');
          return;
        }

        ensureWeekdayData(baseDataSet, baseFileName);
        ensureWeekdayData(compareDataSet, compareFileName);

        const hasCompare = !!(compareDataSet && compareDataSet.length > 0);
        const hasBase = !!(baseDataSet && baseDataSet.length > 0);
        const primaryData = hasCompare ? compareDataSet : baseDataSet;
        const secondaryData = hasCompare ? baseDataSet : null;
        const pairs = global.SalesChart.buildComparisonPairs(primaryData, secondaryData, comparisonMode);
        const periods = getAccuratePeriodLabels(pairs, hasCompare ? compareDataSet : null, hasBase ? baseDataSet : null, comparisonMode);

        let prefix = '売上推移';
        if (compareFileName) {
          prefix = sanitizeFileBase(compareFileName);
        } else if (baseFileName) {
          prefix = sanitizeFileBase(baseFileName);
        }
        const safeStore = sanitizeFileBase(currentProfile || '全店');
        const exportBaseName = (prefix + '_' + safeStore).slice(0, 80);

        const titleEl = document.getElementById('chart-main-title');
        const chartTitleText = (titleEl && titleEl.textContent) ? titleEl.textContent : '日別 売上実績・客数・客単価推移';

        isExportingPng = true;
        btnExportPng.disabled = true;
        try {
          const result = await global.SalesExporter.exportA4ReportPages({
            baseFileName: exportBaseName,
            currentProfile: currentProfile,
            compareDataSet: compareDataSet,
            baseDataSet: baseDataSet,
            comparisonMode: comparisonMode,
            tableTab: currentTableTab,
            pairs: pairs,
            curPeriodText: periods.curText,
            basePeriodText: periods.baseText,
            chartTitle: chartTitleText
          });
          showStatusMessage(
            'A4印刷用PNG 2枚を保存しました: ' + result.chartFileName + ' ／ ' + result.tableFileName,
            'success'
          );
        } catch (err) {
          showStatusMessage('画像の保存に失敗しました: ' + (err && err.message ? err.message : '不明なエラー'), 'error');
        } finally {
          isExportingPng = false;
          btnExportPng.disabled = false;
        }
      });
    }

    // データ詳細テーブルの表示切り替え
    const btnToggleTable = document.getElementById('btn-toggle-table');
    if (btnToggleTable) {
      btnToggleTable.addEventListener('click', function () {
        if (!compareDataSet && !baseDataSet) {
          showStatusMessage('表示するデータがありません。先にExcelファイルをアップロードしてください。', 'info');
          return;
        }
        const tableContainer = document.getElementById('table-container');
        if (!tableContainer) return;
        const isHidden = tableContainer.classList.contains('hidden');
        if (isHidden) {
          tableContainer.classList.remove('hidden');
          btnToggleTable.textContent = 'データ一覧を隠す ▲';
        } else {
          tableContainer.classList.add('hidden');
          btnToggleTable.textContent = 'データ一覧を表示 ▼';
        }
      });
    }

    // テーブル内のタブ切り替え (日別データ一覧 / 曜日別分析)
    const btnTableTabDaily = document.getElementById('btn-table-tab-daily');
    const btnTableTabWeekday = document.getElementById('btn-table-tab-weekday');
    if (btnTableTabDaily) {
      btnTableTabDaily.addEventListener('click', function () {
        setTableTab('daily');
      });
    }
    if (btnTableTabWeekday) {
      btnTableTabWeekday.addEventListener('click', function () {
        setTableTab('weekday');
      });
    }

    // 全店舗データ一括削除ボタン（モーダル確認ダイアログを開く）
    const btnResetData = document.getElementById('btn-reset-data');
    if (btnResetData) {
      btnResetData.addEventListener('click', function () {
        openResetConfirmDialog();
      });
    }

    // 起動時に保存済みデータを復元

    // ファイル名ピルをクリックで個別即削除 (確認不要)
    const pillBase = document.getElementById('file-name-base');
    if (pillBase) {
      pillBase.addEventListener('click', function () {
        removeBaseFile();
      });
    }
    const pillCompare = document.getElementById('file-name-compare');
    if (pillCompare) {
      pillCompare.addEventListener('click', function () {
        removeCompareFile();
      });
    }



    // 店舗プロファイル切り替え・管理イベント初期化
    setupProfileEvents();

    // 店舗プロファイル読み込みと初期データ復元
    initProfiles();
  }

  // ---------------------------------------------------------------------------
  // 店舗プロファイル管理 (複数店舗同時並行分析 & ストレージ分離)
  // ---------------------------------------------------------------------------

  function getHashProfile() {
    const hash = window.location.hash || '';
    const match = hash.match(/(?:^|[#&])store=([^&]+)/);
    if (match && match[1]) {
      try {
        const decoded = decodeURIComponent(match[1]).trim();
        if (decoded && decoded.length <= 30 && !/[\u0000-\u001F\u007F<>"'&]/.test(decoded)) {
          return decoded;
        }
      } catch (e) {
        // デコード失敗時は安全に無視
      }
    }
    return null;
  }

  function setHashProfile(profileName) {
    if (!profileName) return;
    const newHash = '#store=' + encodeURIComponent(profileName);
    if (window.location.hash !== newHash) {
      window.history.replaceState(null, '', newHash);
    }
  }

  async function initProfiles() {
    try {
      const profiles = await AppStorage.getProfiles();
      storeProfiles = Array.isArray(profiles) && profiles.length > 0 ? profiles : [AppStorage.DEFAULT_PROFILE_NAME];

      const hashStore = getHashProfile();
      // ハッシュが存在し登録店舗に含まれている場合のみ選択、不正値・テスト残存値ならデフォルト（全店）
      if (hashStore && storeProfiles.includes(hashStore) && hashStore !== '空店舗') {
        currentProfile = hashStore;
      } else {
        currentProfile = storeProfiles[0] || AppStorage.DEFAULT_PROFILE_NAME;
        setHashProfile(currentProfile);
      }

      renderProfileSelect();
      await restorePersistedData();
    } catch (e) {
      console.warn('[initProfiles] failed:', e);
      await restorePersistedData();
    }
  }

  function renderProfileSelect() {
    const select = document.getElementById('select-store-profile');
    if (!select) return;

    while (select.firstChild) {
      select.removeChild(select.firstChild);
    }

    storeProfiles.forEach(function (p) {
      const opt = document.createElement('option');
      opt.value = p;
      opt.textContent = p;
      if (p === currentProfile) {
        opt.selected = true;
      }
      select.appendChild(opt);
    });
  }

  async function switchProfile(targetProfile) {
    if (!targetProfile || targetProfile === currentProfile) return;

    if (pendingBulkSavePromise) {
      try { await pendingBulkSavePromise; } catch (e) { }
    }

    // 現在の店舗データを保存
    if (baseDataSet || compareDataSet) {
      await saveCurrentProfileState();
    }

    currentProfile = targetProfile;
    setHashProfile(targetProfile);
    renderProfileSelect();

    // 画面状態をリセットして新店舗のデータを復元
    baseDataSet = null;
    compareDataSet = null;
    baseFileName = '';
    compareFileName = '';
    clearDashboardUI();

    await restorePersistedData();

    // 全店同時比較カンバンビュー表示中は各店舗固有グラフ・連携バッジを再描画して同期維持
    if (currentViewMode === 'kanban') {
      await renderKanbanView();
    }
  }

  function setupProfileEvents() {
    const select = document.getElementById('select-store-profile');
    if (select) {
      select.addEventListener('change', function (e) {
        switchProfile(e.target.value);
      });
    }

    const btnAdd = document.getElementById('btn-add-store-profile');
    if (btnAdd) {
      btnAdd.addEventListener('click', function () {
        openProfileDialog('add');
      });
    }

    const btnRename = document.getElementById('btn-rename-store-profile');
    if (btnRename) {
      btnRename.addEventListener('click', function () {
        openProfileDialog('rename');
      });
    }

    const btnDelete = document.getElementById('btn-delete-store-profile');
    if (btnDelete) {
      btnDelete.addEventListener('click', function () {
        openDeleteProfileDialog();
      });
    }

    // 追加・名称変更モーダルイベント
    const btnClose = document.getElementById('btn-close-profile-dialog');
    const btnCancel = document.getElementById('btn-cancel-profile-dialog');
    const btnSave = document.getElementById('btn-save-profile-dialog');
    const inputName = document.getElementById('input-profile-name');

    if (btnClose) btnClose.addEventListener('click', closeProfileDialog);
    if (btnCancel) btnCancel.addEventListener('click', closeProfileDialog);
    if (btnSave) btnSave.addEventListener('click', saveProfileFromDialog);

    if (inputName) {
      inputName.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') {
          e.preventDefault();
          saveProfileFromDialog();
        } else if (e.key === 'Escape') {
          closeProfileDialog();
        }
      });
    }

    // 削除確認モーダルイベント
    const btnCloseDelete = document.getElementById('btn-close-delete-dialog');
    const btnCancelDelete = document.getElementById('btn-cancel-delete-dialog');
    const btnConfirmDelete = document.getElementById('btn-confirm-delete-dialog');

    if (btnCloseDelete) btnCloseDelete.addEventListener('click', closeDeleteProfileDialog);
    if (btnCancelDelete) btnCancelDelete.addEventListener('click', closeDeleteProfileDialog);
    if (btnConfirmDelete) btnConfirmDelete.addEventListener('click', executeDeleteProfile);

    // 全店舗データ一括削除確認モーダルイベント
    setupResetDialogEvents();

    // URLハッシュの手動変更・別タブ同期
    window.addEventListener('hashchange', function () {
      const hashStore = getHashProfile();
      if (hashStore && hashStore !== currentProfile) {
        if (!storeProfiles.includes(hashStore)) {
          storeProfiles.push(hashStore);
          AppStorage.saveProfiles(storeProfiles);
        }
        switchProfile(hashStore);
      }
    });
  }

  function openProfileDialog(mode) {
    profileDialogMode = mode;
    const dialog = document.getElementById('profile-dialog');
    const title = document.getElementById('profile-dialog-title');
    const input = document.getElementById('input-profile-name');
    const error = document.getElementById('profile-error-message');

    if (!dialog || !input) return;

    if (error) {
      error.textContent = '';
      error.classList.add('hidden');
    }

    if (mode === 'add') {
      if (title) title.textContent = '新規店舗プロファイルを追加';
      input.value = '';
      input.placeholder = '例: 渋谷店、新宿店、本店';
    } else {
      if (title) title.textContent = '店舗プロファイル名を変更';
      input.value = currentProfile;
      input.placeholder = '新しい店舗名を入力';
    }

    if (typeof dialog.showModal === 'function') {
      dialog.showModal();
    } else {
      dialog.setAttribute('open', '');
    }
    input.focus();
    input.select();
  }

  function closeProfileDialog() {
    const dialog = document.getElementById('profile-dialog');
    if (!dialog) return;
    if (typeof dialog.close === 'function') {
      dialog.close();
    } else {
      dialog.removeAttribute('open');
    }
  }

  function showProfileError(msg) {
    const error = document.getElementById('profile-error-message');
    if (!error) return;
    error.textContent = msg;
    error.classList.remove('hidden');
  }

  async function saveProfileFromDialog() {
    const input = document.getElementById('input-profile-name');
    if (!input) return;

    const rawName = input.value.trim();

    if (!rawName) {
      showProfileError('店舗名を入力してください。');
      return;
    }
    if (rawName.length > 30) {
      showProfileError('店舗名は30文字以内で入力してください。');
      return;
    }
    if (/[\u0000-\u001F\u007F<>"'&]/.test(rawName)) {
      showProfileError('使用できない記号（< > " \' & 等）が含まれています。');
      return;
    }

    if (profileDialogMode === 'add') {
      if (storeProfiles.includes(rawName)) {
        showProfileError('同名の店舗プロファイルが既に存在します。');
        return;
      }

      // 現在の店舗データを保存
      if (baseDataSet || compareDataSet) {
        await saveCurrentProfileState();
      }

      storeProfiles.push(rawName);
      await AppStorage.saveProfiles(storeProfiles);

      currentProfile = rawName;
      setHashProfile(rawName);
      renderProfileSelect();
      closeProfileDialog();

      // 新規店舗は空の初期状態で開始
      baseDataSet = null;
      compareDataSet = null;
      baseFileName = '';
      compareFileName = '';
      clearDashboardUI();

      // カンバンビュー表示中であれば即座に再描画して連携
      if (currentViewMode === 'kanban') {
        renderKanbanView();
      }

      showStatusMessage('新規店舗「' + rawName + '」を追加しました。', 'success');
    } else {
      // rename モード
      if (rawName === currentProfile) {
        closeProfileDialog();
        return;
      }
      if (storeProfiles.includes(rawName)) {
        showProfileError('同名の店舗プロファイルが既に存在します。');
        return;
      }

      const oldName = currentProfile;
      const currentState = await AppStorage.loadProfileState(oldName);
      if (currentState) {
        await AppStorage.saveProfileState(rawName, currentState);
        await AppStorage.deleteProfile(oldName);
      }
      renameStoreInMemoryCache(baseAllStores, oldName, rawName);
      renameStoreInMemoryCache(compareAllStores, oldName, rawName);

      const idx = storeProfiles.indexOf(oldName);
      if (idx !== -1) {
        storeProfiles[idx] = rawName;
      } else {
        storeProfiles.push(rawName);
      }
      await AppStorage.saveProfiles(storeProfiles);

      currentProfile = rawName;
      setHashProfile(rawName);
      renderProfileSelect();
      closeProfileDialog();

      // カンバンビュー表示中であれば即座に名称同期再描画
      if (currentViewMode === 'kanban') {
        renderKanbanView();
      }

      showStatusMessage('店舗名を「' + rawName + '」に変更しました。', 'success');
    }
  }

  function openDeleteProfileDialog() {
    if (storeProfiles.length <= 1) {
      showStatusMessage('これ以上店舗プロファイルを削除できません（最低1店舗必要です）。', 'warning');
      return;
    }

    const dialog = document.getElementById('delete-confirm-dialog');
    const nameEl = document.getElementById('delete-target-store-name');
    if (!dialog) return;

    if (nameEl) {
      nameEl.textContent = currentProfile;
    }

    if (typeof dialog.showModal === 'function') {
      dialog.showModal();
    } else {
      dialog.setAttribute('open', '');
    }
  }

  function closeDeleteProfileDialog() {
    const dialog = document.getElementById('delete-confirm-dialog');
    if (!dialog) return;

    if (typeof dialog.close === 'function') {
      dialog.close();
    } else {
      dialog.removeAttribute('open');
    }
  }

  async function executeDeleteProfile() {
    if (storeProfiles.length <= 1) {
      closeDeleteProfileDialog();
      showStatusMessage('これ以上店舗プロファイルを削除できません（最低1店舗必要です）。', 'warning');
      return;
    }

    const targetName = currentProfile;

    // ストレージおよびメモリキャッシュから対象店舗データを削除
    await AppStorage.deleteProfile(targetName);
    deleteStoreFromMemoryCache(baseAllStores, targetName);
    deleteStoreFromMemoryCache(compareAllStores, targetName);

    // 店舗プロファイルリストから除外
    storeProfiles = storeProfiles.filter(function (p) { return p !== targetName; });
    await AppStorage.saveProfiles(storeProfiles);

    // 次の店舗プロファイルに切り替え
    currentProfile = storeProfiles[0] || AppStorage.DEFAULT_PROFILE_NAME;
    setHashProfile(currentProfile);
    renderProfileSelect();

    closeDeleteProfileDialog();

    // 画面状態をリセットして新店舗のデータを復元
    baseDataSet = null;
    compareDataSet = null;
    baseFileName = '';
    compareFileName = '';
    clearDashboardUI();

    await restorePersistedData();

    // 全店同時比較カンバンビュー表示中であれば即座に再描画
    if (currentViewMode === 'kanban') {
      renderKanbanView();
    }

    showStatusMessage('店舗プロファイル「' + targetName + '」を削除しました。', 'info');
  }

  function getSelectedResetTarget() {
    const dialog = document.getElementById('reset-confirm-dialog');
    if (!dialog) return null;
    const checked = dialog.querySelector('input[name="reset-target-option"]:checked');
    if (!checked || typeof checked.value !== 'string') return null;
    return ALLOWED_RESET_TARGETS.includes(checked.value) ? checked.value : null;
  }

  function syncResetDialogSelectionUI() {
    const dialog = document.getElementById('reset-confirm-dialog');
    if (!dialog) return;
    const target = getSelectedResetTarget();
    dialog.querySelectorAll('.reset-option-card').forEach(function (card) {
      const radio = card.querySelector('input[name="reset-target-option"]');
      card.classList.toggle('is-selected', Boolean(radio && radio.checked));
    });
    const confirmBtn = document.getElementById('btn-confirm-reset-dialog');
    if (confirmBtn && target && Object.hasOwn(RESET_CONFIRM_LABELS, target)) {
      confirmBtn.textContent = RESET_CONFIRM_LABELS[target];
    }
  }

  function setupResetDialogEvents() {
    const btnCloseReset = document.getElementById('btn-close-reset-dialog');
    const btnCancelReset = document.getElementById('btn-cancel-reset-dialog');
    const btnConfirmReset = document.getElementById('btn-confirm-reset-dialog');
    const dialog = document.getElementById('reset-confirm-dialog');

    if (btnCloseReset) {
      btnCloseReset.addEventListener('click', function () {
        if (!isResettingData) closeResetConfirmDialog();
      });
    }
    if (btnCancelReset) {
      btnCancelReset.addEventListener('click', function () {
        if (!isResettingData) closeResetConfirmDialog();
      });
    }
    if (btnConfirmReset) {
      btnConfirmReset.addEventListener('click', executeResetStoresData);
    }
    if (dialog) {
      dialog.querySelectorAll('input[name="reset-target-option"]').forEach(function (radio) {
        radio.addEventListener('change', syncResetDialogSelectionUI);
      });
      dialog.addEventListener('click', function (e) {
        if (e.target === dialog && !isResettingData) {
          closeResetConfirmDialog();
        }
      });
      dialog.addEventListener('cancel', function (e) {
        if (isResettingData) {
          e.preventDefault();
        }
      });
    }
  }

  /**
   * 全店舗データ一括削除確認ダイアログを開く
   */
  function openResetConfirmDialog() {
    if (isResettingData) return;
    const dialog = document.getElementById('reset-confirm-dialog');
    const cancelBtn = document.getElementById('btn-cancel-reset-dialog');
    if (!dialog) return;

    // 基準データ単体表示中のみ「基準データ」を初期選択、それ以外は「比較日データ」を初期選択
    const hasCompare = Boolean(compareDataSet && compareDataSet.length > 0);
    const hasBase = Boolean(baseDataSet && baseDataSet.length > 0);
    const defaultTarget = (!hasCompare && hasBase) ? 'base' : 'compare';
    const defaultRadio = document.getElementById('radio-reset-' + defaultTarget);
    if (defaultRadio) {
      defaultRadio.checked = true;
    }
    syncResetDialogSelectionUI();

    if (typeof dialog.showModal === 'function') {
      dialog.showModal();
    } else {
      dialog.setAttribute('open', '');
    }
    if (cancelBtn) cancelBtn.focus();
  }

  /**
   * 全店舗データ一括削除確認ダイアログを閉じる
   */
  function closeResetConfirmDialog() {
    const dialog = document.getElementById('reset-confirm-dialog');
    if (!dialog) return;

    if (typeof dialog.close === 'function') {
      dialog.close();
    } else {
      dialog.removeAttribute('open');
    }
  }

  /**
   * 選択された対象（比較日データ / 基準データ / 両方）に応じて全店舗のスロットデータを一括削除
   * - 登録済み店舗名プロファイル（全店＋ユーザー登録店舗）は保持
   * - 全店舗の保存データ（IndexedDB/localStorage）から対象スロットを一括消去
   * - メモリ上のデータセット・マルチシートキャッシュ・読込世代IDを更新し、即座にUIへ反映
   */
  async function executeResetStoresData() {
    if (isResettingData) return;
    const target = getSelectedResetTarget();
    if (!target) {
      showStatusMessage('削除対象が正しく選択されていません。', 'error');
      return;
    }

    isResettingData = true;
    const confirmBtn = document.getElementById('btn-confirm-reset-dialog');
    const cancelBtn = document.getElementById('btn-cancel-reset-dialog');
    const closeBtn = document.getElementById('btn-close-reset-dialog');
    if (confirmBtn) confirmBtn.disabled = true;
    if (cancelBtn) cancelBtn.disabled = true;
    if (closeBtn) closeBtn.disabled = true;

    try {
      if (pendingBulkSavePromise) {
        try {
          await pendingBulkSavePromise;
        } catch (_e) { }
        pendingBulkSavePromise = null;
      }

      // 1. 全店舗の保存データから対象スロットを一括消去 (店舗一覧 profiles は保持)
      await AppStorage.clearStoresDataByTarget(target);

      const clearCompare = target === 'compare' || target === 'both';
      const clearBase = target === 'base' || target === 'both';

      // 2. メモリ上のデータセット・ファイル名・全店マルチシートキャッシュ・世代IDを更新
      if (clearCompare) {
        loadSequence.compare++;
        compareDataSet = null;
        compareFileName = '';
        compareAllStores = null;
        const inputCompare = document.getElementById('file-input-compare');
        if (inputCompare) inputCompare.value = '';
        updateFilePill('file-name-compare', null, '', '');
      }

      if (clearBase) {
        loadSequence.base++;
        baseDataSet = null;
        baseFileName = '';
        baseAllStores = null;
        const inputBase = document.getElementById('file-input-base');
        if (inputBase) inputBase.value = '';
        updateFilePill('file-name-base', null, '', '');
      }

      // 3. カンバン用チャートの破棄
      if (global.SalesChart && typeof global.SalesChart.destroyKanbanCharts === 'function') {
        global.SalesChart.destroyKanbanCharts();
      }

      const hasRemainingCurrent = Boolean(
        (compareDataSet && compareDataSet.length > 0) ||
        (baseDataSet && baseDataSet.length > 0)
      );

      // 4. ダッシュボードUIの同期更新
      if (!hasRemainingCurrent) {
        if (global.SalesChart && typeof global.SalesChart.destroy === 'function') {
          global.SalesChart.destroy();
        }
        clearDashboardUI();
      } else if (currentViewMode === 'kanban') {
        if (global.SalesChart && typeof global.SalesChart.destroy === 'function') {
          global.SalesChart.destroy();
        }
        ensureWeekdayData(baseDataSet, baseFileName);
        ensureWeekdayData(compareDataSet, compareFileName);
        updateFilePill('file-name-base', baseDataSet, baseFileName, '基準(昨年)');
        updateFilePill('file-name-compare', compareDataSet, compareFileName, '比較(今期)');
        const primaryData = (compareDataSet && compareDataSet.length > 0) ? compareDataSet : baseDataSet;
        if (primaryData && global.SalesChart && typeof global.SalesChart.buildComparisonPairs === 'function') {
          const pairs = global.SalesChart.buildComparisonPairs(primaryData, null, comparisonMode);
          updateKpiCards(pairs, primaryData, null, comparisonMode);
        }
      } else {
        updateDashboardView();
      }

      // 5. カンバンビューの同期再描画（シングル表示中はグリッド・バッジを初期化）
      if (currentViewMode === 'kanban') {
        await renderKanbanView();
      } else {
        const kanbanGrid = document.getElementById('kanban-grid');
        if (kanbanGrid) {
          while (kanbanGrid.firstChild) {
            kanbanGrid.removeChild(kanbanGrid.firstChild);
          }
        }
        const kanbanBadge = document.getElementById('kanban-store-count-badge');
        if (kanbanBadge) {
          kanbanBadge.textContent = 'データ連携: 0店舗';
          kanbanBadge.classList.add('hidden');
        }
      }

      // 6. ダイアログを閉じる
      closeResetConfirmDialog();

      // 7. ユーザーへの通知
      showStatusMessage(RESET_COMPLETE_MESSAGES[target], 'info');
    } catch (err) {
      console.error('[executeResetStoresData] 一括削除エラー:', err);
      closeResetConfirmDialog();
      showStatusMessage('データの一括削除中にエラーが発生しました。', 'error');
    } finally {
      isResettingData = false;
      if (confirmBtn) confirmBtn.disabled = false;
      if (cancelBtn) cancelBtn.disabled = false;
      if (closeBtn) closeBtn.disabled = false;
      syncResetDialogSelectionUI();
    }
  }

  /**
   * 対比方式ボタンのUIアクティブ状態を同期
   */
  function updateComparisonModeButtons() {
    const btnModeDate = document.getElementById('btn-mode-date');
    const btnModeWeekday = document.getElementById('btn-mode-weekday');
    if (btnModeDate && btnModeWeekday) {
      if (comparisonMode === 'weekday') {
        btnModeDate.classList.remove('active');
        btnModeWeekday.classList.add('active');
      } else {
        btnModeWeekday.classList.remove('active');
        btnModeDate.classList.add('active');
      }
    }
  }

  /**
   * ダッシュボード画面上の表示要素を初期クリア状態にする
   */
  function clearDashboardUI() {
    const inputBase = document.getElementById('file-input-base');
    const inputCompare = document.getElementById('file-input-compare');
    if (inputBase) inputBase.value = '';
    if (inputCompare) inputCompare.value = '';

    updateFilePill('file-name-base', null, '', '');
    updateFilePill('file-name-compare', null, '', '');

    if (global.SalesChart && typeof global.SalesChart.destroy === 'function') {
      global.SalesChart.destroy();
    }
    const placeholder = document.getElementById('chart-placeholder');
    const canvas = document.getElementById('sales-chart-canvas');
    if (placeholder) placeholder.classList.remove('hidden');
    const chipGroup = document.querySelector('.metric-chip-group');
    if (chipGroup) while (chipGroup.firstChild) chipGroup.removeChild(chipGroup.firstChild);
    if (canvas) canvas.classList.add('hidden');

    const compareLegend = document.getElementById('compare-legend');
    if (compareLegend) compareLegend.classList.add('hidden');

    const titleEl = document.getElementById('chart-main-title');
    if (titleEl) {
      titleEl.textContent = '日別 売上実績・客数・客単価推移 (全店)';
    }

    const tableTitleEl = document.getElementById('table-main-title');
    if (tableTitleEl) {
      tableTitleEl.textContent = currentTableTab === 'weekday' ? '曜日別分析' : '日別データ一覧';
    }
    const thFirst = document.getElementById('th-col-first');
    if (thFirst) {
      thFirst.textContent = currentTableTab === 'weekday' ? '曜日' : '日付';
    }

    const tableContainer = document.getElementById('table-container');
    if (tableContainer) tableContainer.classList.add('hidden');
    const btnToggleTable = document.getElementById('btn-toggle-table');
    if (btnToggleTable) btnToggleTable.textContent = 'データ一覧を表示 ▼';

    const tbody = document.getElementById('table-body');
    if (tbody) {
      while (tbody.firstChild) {
        tbody.removeChild(tbody.firstChild);
      }
    }

    const salesVal = document.getElementById('kpi-total-sales');
    if (salesVal) {
      salesVal.className = 'kpi-value';
      salesVal.textContent = '-';
    }
    setTextSafely('kpi-total-sales-sub', '期間内の総売上実績');
    const salesSub = document.getElementById('kpi-total-sales-sub');
    if (salesSub) salesSub.className = 'kpi-subtext';

    const custVal = document.getElementById('kpi-total-customers');
    if (custVal) {
      custVal.className = 'kpi-value';
      custVal.textContent = '-';
    }
    setTextSafely('kpi-total-customers-sub', '期間内の合計客数');
    const custSub = document.getElementById('kpi-total-customers-sub');
    if (custSub) custSub.className = 'kpi-subtext';

    const priceVal = document.getElementById('kpi-avg-price');
    if (priceVal) {
      priceVal.className = 'kpi-value';
      priceVal.textContent = '-';
    }
    setTextSafely('kpi-avg-price-sub', '総売上 ÷ 総来客数');
    const priceSub = document.getElementById('kpi-avg-price-sub');
    if (priceSub) priceSub.className = 'kpi-subtext';

    setTextSafely('kpi-avg-daily-sales', '-');
    setTextSafely('kpi-active-days', '未解析');
    const daysSub = document.getElementById('kpi-active-days');
    if (daysSub) daysSub.className = 'kpi-subtext';

    // カンバンビューのデータ連携バッジも安全に初期化
    const kanbanBadge = document.getElementById('kanban-store-count-badge');
    if (kanbanBadge) {
      kanbanBadge.textContent = 'データ連携: 0店舗';
      kanbanBadge.classList.add('hidden');
    }
  }

  /**
   * ドロップゾーンとファイル選択の汎用バインド
   * @param {string} dropZoneId
   * @param {string} fileInputId
   * @param {function(File): void} onSelectCallback
   */
  function setupDropZone(dropZoneId, fileInputId, onSelectCallback) {
    const dropZone = document.getElementById(dropZoneId);
    const fileInput = document.getElementById(fileInputId);

    if (fileInput) {
      fileInput.addEventListener('change', function (e) {
        const file = e.target.files && e.target.files[0];
        if (file) {
          onSelectCallback(file);
          fileInput.value = ''; // 同一ファイル再選択を許可
        }
      });
    }

    if (dropZone) {
      ['dragenter', 'dragover'].forEach(function (eventName) {
        dropZone.addEventListener(eventName, function (e) {
          e.preventDefault();
          e.stopPropagation();
          dropZone.classList.add('drag-over');
        });
      });

      ['dragleave', 'drop'].forEach(function (eventName) {
        dropZone.addEventListener(eventName, function (e) {
          e.preventDefault();
          e.stopPropagation();
          dropZone.classList.remove('drag-over');
        });
      });

      dropZone.addEventListener('drop', function (e) {
        const dt = e.dataTransfer;
        const file = dt && dt.files && dt.files[0];
        if (file) {
          onSelectCallback(file);
        }
      });

      dropZone.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          if (fileInput) fileInput.click();
        }
      });
    }
  }

  /**
   * 選択されたExcelファイルの検証とパース
   * @param {File} file
   * @param {'base'|'compare'} targetSlot
   */
  function handleFileSelected(file, targetSlot) {
    if (!file) return;

    if (file.size === 0) {
      showStatusMessage('空のファイルです。有効なExcelファイルを選択してください。', 'error');
      return;
    }

    if (file.size > MAX_FILE_SIZE_BYTES) {
      const sizeMB = (file.size / (1024 * 1024)).toFixed(1);
      showStatusMessage('ファイルサイズが上限 (20MB) を超えています (選択ファイル: ' + sizeMB + 'MB)。', 'error');
      return;
    }

    const fileName = file.name || '';
    if (!/\.(xlsx|xls|xlsm|xlsb|csv)$/i.test(fileName)) {
      showStatusMessage('ExcelまたはCSVファイル (.xlsx, .xls, .csv) を選択してください。', 'error');
      return;
    }

    const slotKey = targetSlot === 'base' ? 'base' : 'compare';
    const currentSeq = ++loadSequence[slotKey];
    const slotLabel = targetSlot === 'base' ? '基準データ' : '比較日データ';
    showStatusMessage(slotLabel + 'を解析中: ' + fileName + ' ...', 'info');

    const reader = new FileReader();
    reader.onerror = function () {
      if (currentSeq !== loadSequence[slotKey]) return;
      showStatusMessage('ファイルの読み込み中にI/Oエラーが発生しました。破損またはアクセス権限を確認してください。', 'error');
    };
    reader.onload = function (e) {
      if (currentSeq !== loadSequence[slotKey]) return;
      try {
        const buffer = e.target.result;
        const allStoresParsed = global.SalesParser.parseAllStoreSheets(buffer, fileName, storeProfiles, currentProfile);
        const singleParsed = getStoreDataFromMultiSheetCache(allStoresParsed, currentProfile) ||
          getStoreDataFromMultiSheetCache(allStoresParsed, '全店') ||
          global.SalesParser.parseSalesExcel(buffer, fileName, currentProfile);

        if (!singleParsed || singleParsed.length === 0) {
          showStatusMessage('有効な売上データが見つかりませんでした。フォーマットを確認してください。', 'error');
          return;
        }

        // 該当スロットへ格納
        if (targetSlot === 'base') {
          baseDataSet = singleParsed;
          baseFileName = fileName;
          baseAllStores = allStoresParsed;
        } else {
          compareDataSet = singleParsed;
          compareFileName = fileName;
          compareAllStores = allStoresParsed;
        }

        // 2つのファイルが存在する場合、期間チェック（古い方を基準、新しい方を比較に自動調整）
        let swapped = false;
        if (baseDataSet && compareDataSet) {
          const baseKey = (baseDataSet.periodInfo && baseDataSet.periodInfo.dateKey) || 0;
          const compKey = (compareDataSet.periodInfo && compareDataSet.periodInfo.dateKey) || 0;

          if (baseKey > 0 && compKey > 0 && baseKey > compKey) {
            const tempSet = baseDataSet;
            const tempName = baseFileName;
            const tempAll = baseAllStores;
            baseDataSet = compareDataSet;
            baseFileName = compareFileName;
            baseAllStores = compareAllStores;
            compareDataSet = tempSet;
            compareFileName = tempName;
            compareAllStores = tempAll;
            swapped = true;
          }
        }

        // 店舗プロファイルリストの自動拡張（既存登録店舗との表記ゆれ名寄せを行い、重複プロファイル増殖を防止）
        if (allStoresParsed.storeNames && allStoresParsed.storeNames.length > 0) {
          let profilesChanged = false;
          allStoresParsed.storeNames.forEach(function (sName) {
            if (!sName || typeof sName !== 'string') return;
            const trimmed = sName.trim();
            if (!trimmed) return;
            if (global.SalesParser && typeof global.SalesParser.isGenericOrSystemSheet === 'function' && global.SalesParser.isGenericOrSystemSheet(trimmed)) {
              return;
            }
            const matched = (global.SalesParser && typeof global.SalesParser.matchStoreName === 'function')
              ? global.SalesParser.matchStoreName(trimmed, storeProfiles)
              : null;
            const canonicalName = (matched && storeProfiles.includes(matched)) ? matched : trimmed;
            if (!storeProfiles.includes(canonicalName)) {
              storeProfiles.push(canonicalName);
              profilesChanged = true;
            }
          });
          if (profilesChanged) {
            renderProfileSelect();
            AppStorage.saveProfiles(storeProfiles);
          }
        }

        // 現在選択中の店舗データを全店舗データから確実に同期（単一店舗ビュー用）
        const syncedBase = getStoreDataFromMultiSheetCache(baseAllStores, currentProfile);
        if (syncedBase && syncedBase.length > 0) {
          baseDataSet = syncedBase;
        }
        const syncedComp = getStoreDataFromMultiSheetCache(compareAllStores, currentProfile);
        if (syncedComp && syncedComp.length > 0) {
          compareDataSet = syncedComp;
        }
        ensureWeekdayData(baseDataSet, baseFileName);
        ensureWeekdayData(compareDataSet, compareFileName);

        // ファイル内の全店舗データを各店舗プロファイルストレージへ自動保存・同期（cacheVersion・期間スワップ完全整合）
        const storesToSync = new Set();
        if (swapped) {
          if (baseAllStores && Array.isArray(baseAllStores.storeNames)) {
            baseAllStores.storeNames.forEach(function (n) { storesToSync.add(n); });
          }
          if (compareAllStores && Array.isArray(compareAllStores.storeNames)) {
            compareAllStores.storeNames.forEach(function (n) { storesToSync.add(n); });
          }
        } else if (allStoresParsed.storeNames) {
          allStoresParsed.storeNames.forEach(function (n) { storesToSync.add(n); });
        }

        const saveTasks = [];
        storesToSync.forEach(function (rawStoreName) {
          const matched = (global.SalesParser && typeof global.SalesParser.matchStoreName === 'function')
            ? global.SalesParser.matchStoreName(rawStoreName, storeProfiles)
            : null;
          const canonicalName = (matched && storeProfiles.includes(matched)) ? matched : rawStoreName;

          const bData = swapped
            ? getStoreDataFromMultiSheetCache(baseAllStores, canonicalName)
            : (targetSlot === 'base' ? getStoreDataFromMultiSheetCache(allStoresParsed, canonicalName) : null);
          const cData = swapped
            ? getStoreDataFromMultiSheetCache(compareAllStores, canonicalName)
            : (targetSlot === 'compare' ? getStoreDataFromMultiSheetCache(allStoresParsed, canonicalName) : null);

          if ((bData && bData.length > 0) || (cData && cData.length > 0)) {
            const task = AppStorage.loadProfileState(canonicalName).then(function (prevState) {
              const updated = (prevState && prevState.cacheVersion === CURRENT_CACHE_VERSION) ? prevState : {};
              updated.cacheVersion = CURRENT_CACHE_VERSION;
              if (bData && bData.length > 0) {
                ensureWeekdayData(bData, baseFileName);
                updated.baseDataSet = bData;
                updated.baseFileName = baseFileName;
                updated.basePeriodInfo = bData.periodInfo || null;
                updated.baseStoreName = bData.storeName || canonicalName;
              }
              if (cData && cData.length > 0) {
                ensureWeekdayData(cData, compareFileName);
                updated.compareDataSet = cData;
                updated.compareFileName = compareFileName;
                updated.comparePeriodInfo = cData.periodInfo || null;
                updated.compareStoreName = cData.storeName || canonicalName;
              }
              updated.comparisonMode = comparisonMode;
              updated.savedAt = Date.now();
              return AppStorage.saveProfileState(canonicalName, updated);
            });
            saveTasks.push(task);
          }
        });
        saveTasks.push(saveCurrentProfileState());
        pendingBulkSavePromise = Promise.all(saveTasks).catch(function (err) {
          console.warn('[handleFileSelected] bulk save error:', err);
        });

        // 表示ビューに応じたレンダリング
        if (currentViewMode === 'kanban') {
          pendingBulkSavePromise.then(function () {
            if (currentViewMode === 'kanban') {
              renderKanbanView();
            }
          });
        } else {
          updateDashboardView();
        }

        const periodText = singleParsed.periodInfo && singleParsed.periodInfo.label ? ' (' + singleParsed.periodInfo.label + ')' : '';
        const storeCountText = allStoresParsed.storeNames && allStoresParsed.storeNames.length > 1
          ? ' [' + allStoresParsed.storeNames.length + '店舗を検出]'
          : '';

        if (swapped) {
          showStatusMessage('期間の古いデータを「基準データ(昨年)」、新しいデータを「今期データ」として自動整列しました。' + storeCountText, 'success');
        } else {
          showStatusMessage('「' + fileName + '」' + periodText + storeCountText + ' の読み込みが完了しました。', 'success');
        }
      } catch (err) {
        showStatusMessage('解析エラー: ' + err.message, 'error');
      }
    };

    reader.readAsArrayBuffer(file);
  }

  /**
   * アップロードデータおよび画面表示を完全リセットして初期状態へ戻す
   * （現在選択中の店舗データのみを消去し、他店舗データは保護する）
   */
  function resetAllData() {
    baseDataSet = null;
    compareDataSet = null;
    baseFileName = '';
    compareFileName = '';
    deleteStoreFromMemoryCache(baseAllStores, currentProfile);
    deleteStoreFromMemoryCache(compareAllStores, currentProfile);

    if (global.SalesChart && typeof global.SalesChart.destroyKanbanCharts === 'function') {
      global.SalesChart.destroyKanbanCharts();
    }

    // 現在選択中の店舗プロファイルの永続化データを消去
    AppStorage.clearProfileState(currentProfile);

    // 画面表示を完全初期化
    clearDashboardUI();

    if (currentViewMode === 'kanban') {
      renderKanbanView();
    }

    showStatusMessage('【' + currentProfile + '】のデータをリセットしました。新しいファイルをアップロードしてください。', 'info');
  }

  /**
   * 対比方式の変更 (同日対比 / 同曜日対比)
   * @param {'date'|'weekday'} mode
   */
  function setComparisonMode(mode) {
    if (comparisonMode === mode) return;
    comparisonMode = mode === 'weekday' ? 'weekday' : 'date';

    updateComparisonModeButtons();

    if (currentViewMode === 'kanban') {
      renderKanbanView();
    } else if (baseDataSet || compareDataSet) {
      updateDashboardView();
      saveCurrentProfileState();
    }
  }

  /**
   * 表示ビューモード切り替え (個別店舗 / 全店同時比較カンバン)
   * @param {'single'|'kanban'} mode
   */
  function switchViewMode(mode) {
    currentViewMode = mode === 'kanban' ? 'kanban' : 'single';

    const btnSingle = document.getElementById('btn-view-single');
    const btnKanban = document.getElementById('btn-view-kanban');
    const kanbanContainer = document.getElementById('kanban-view-container');
    const chartCard = document.querySelector('.chart-card');
    const tableContainer = document.getElementById('table-container');
    const btnToggleTable = document.getElementById('btn-toggle-table');

    if (currentViewMode === 'kanban') {
      if (btnSingle) {
        btnSingle.classList.remove('active');
        btnSingle.setAttribute('aria-selected', 'false');
      }
      if (btnKanban) {
        btnKanban.classList.add('active');
        btnKanban.setAttribute('aria-selected', 'true');
      }

      if (chartCard) chartCard.classList.add('hidden');
      if (tableContainer) tableContainer.classList.add('hidden');
      if (btnToggleTable) btnToggleTable.style.display = 'none';
      if (kanbanContainer) kanbanContainer.classList.remove('hidden');

      renderKanbanView();
    } else {
      if (btnSingle) {
        btnSingle.classList.add('active');
        btnSingle.setAttribute('aria-selected', 'true');
      }
      if (btnKanban) {
        btnKanban.classList.remove('active');
        btnKanban.setAttribute('aria-selected', 'false');
      }

      if (kanbanContainer) kanbanContainer.classList.add('hidden');
      if (chartCard) chartCard.classList.remove('hidden');
      if (btnToggleTable) btnToggleTable.style.display = '';

      if (compareDataSet || baseDataSet) {
        updateDashboardView();
      }
    }
  }

  /**
   * 指定した店舗プロファイルの個別店舗ビューへ切り替え（動的リンク・ハードコード完全排除）
   * @param {string} targetStoreName - 移動先店舗名
   */
  async function selectStoreAndSwitchToSingleView(targetStoreName) {
    if (isSwitchingStore) return;
    if (!targetStoreName || typeof targetStoreName !== 'string') return;
    const cleanName = targetStoreName.trim();
    if (!cleanName) return;

    isSwitchingStore = true;
    try {
      if (pendingBulkSavePromise) {
        try { await pendingBulkSavePromise; } catch (e) { }
      }

      // 既存店舗プロファイルへの動的照合（追加・名称変更・削除に完全連動）
      const matchedName = (global.SalesParser && typeof global.SalesParser.matchStoreName === 'function')
        ? global.SalesParser.matchStoreName(cleanName, storeProfiles)
        : null;
      const resolvedName = (matchedName && storeProfiles.includes(matchedName)) ? matchedName : cleanName;

      if (!storeProfiles.includes(resolvedName)) {
        storeProfiles.push(resolvedName);
        await AppStorage.saveProfiles(storeProfiles);
      }

      // 現在の店舗データを保存してから移動
      if (baseDataSet || compareDataSet) {
        await saveCurrentProfileState();
      }

      currentProfile = resolvedName;
      setHashProfile(currentProfile);
      renderProfileSelect();

      baseDataSet = null;
      compareDataSet = null;
      baseFileName = '';
      compareFileName = '';
      clearDashboardUI();

      // Canvas領域を可視状態にしてからデータを復元・描画（0px描画防止）
      switchViewMode('single');

      await restorePersistedData();

      // ストレージ未保存で複数シートメモリキャッシュ上に存在する場合のフォールバック補完
      let fallbackApplied = false;
      if (!compareDataSet && compareAllStores) {
        const memComp = getStoreDataFromMultiSheetCache(compareAllStores, currentProfile);
        if (memComp && memComp.length > 0) {
          compareDataSet = memComp;
          compareFileName = compareAllStores.fileName || '';
          fallbackApplied = true;
        }
      }
      if (!baseDataSet && baseAllStores) {
        const memBase = getStoreDataFromMultiSheetCache(baseAllStores, currentProfile);
        if (memBase && memBase.length > 0) {
          baseDataSet = memBase;
          baseFileName = baseAllStores.fileName || '';
          fallbackApplied = true;
        }
      }
      if (fallbackApplied) {
        updateDashboardView();
      }

      showStatusMessage('店舗「' + currentProfile + '」の個別店舗ビューを表示しました。', 'info');
    } finally {
      isSwitchingStore = false;
    }
  }

  /**
   * 登録店舗の2列カンバンビューを描画
   * ユーザー要件:
   * - データが入っている店舗のみを2列カンバンビューで表示
   * - グラフの項目選択機能は不要
   * - 各グラフィックカードのヘッダーは各店舗名のみ表示
   * - 時間帯の表の表示は不要
   * - 単純にグラフのみを2列カンバンビューで表示
   * - 1つのExcelブック内の複数シートデータ（表記ゆれ自動吸収）
   * - 店舗プロファイルごとに個別に保存されたストレージデータ
   * の両方を完全自動集約・統合してデータが存在する店舗のみを描画する
   */
  async function renderKanbanView() {
    const kanbanGrid = document.getElementById('kanban-grid');
    if (!kanbanGrid) return;

    // 既存のChartインスタンスを全破棄
    if (global.SalesChart && typeof global.SalesChart.destroyKanbanCharts === 'function') {
      global.SalesChart.destroyKanbanCharts();
    }

    // DOM要素をクリア
    while (kanbanGrid.firstChild) {
      kanbanGrid.removeChild(kanbanGrid.firstChild);
    }

    // バッジを即座にリセット（データ連携完了時のみ再表示）
    const badgeEl = document.getElementById('kanban-store-count-badge');
    if (badgeEl) {
      badgeEl.textContent = 'データ連携: 0店舗';
      badgeEl.classList.add('hidden');
    }

    // 1. 各店舗プロファイル（IndexedDB/localStorage）に保存されているデータを全件一括ロード
    let persistedMap = {};
    let hasPersistedData = false;
    try {
      const allPersisted = await AppStorage.loadAllProfilesState();
      if (Array.isArray(allPersisted)) {
        allPersisted.forEach(function (item) {
          if (item && item.state) {
            const isHealthy = isDataSetHealthy(item.state.baseDataSet) && isDataSetHealthy(item.state.compareDataSet);
            const hasData = isHealthy && (
              (item.state.compareDataSet && item.state.compareDataSet.length > 0) ||
              (item.state.baseDataSet && item.state.baseDataSet.length > 0)
            );
            if (hasData) {
              hasPersistedData = true;
              persistedMap[item.profileName] = item.state;
            }
          }
        });
      }
    } catch (e) {
      console.warn('[renderKanbanView] loadAllProfilesState failed:', e);
    }

    // データが存在するか判定（ファイル直読み込み or ストレージ保存データ）
    const hasAnyData = hasPersistedData || !!(
      (compareAllStores && compareAllStores.storeNames && compareAllStores.storeNames.length > 0) ||
      (baseAllStores && baseAllStores.storeNames && baseAllStores.storeNames.length > 0) ||
      (compareDataSet && compareDataSet.length > 0) ||
      (baseDataSet && baseDataSet.length > 0)
    );

    if (!hasAnyData) {
      const ph = document.createElement('div');
      ph.className = 'kanban-placeholder';
      const icon = document.createElement('div');
      icon.className = 'kanban-placeholder-icon';
      icon.textContent = '📊';
      const p1 = document.createElement('p');
      p1.className = 'placeholder-text';
      p1.textContent = 'ExcelまたはCSVファイルをアップロードすると、比較グラフが2列カンバンビューで表示されます';
      const p2 = document.createElement('p');
      p2.className = 'placeholder-subtext';
      p2.textContent = '画面右上の「基準データアップロード」「比較日データアップロード」からファイルを選択、または店舗ごとにアップロードしてください';
      ph.appendChild(icon);
      ph.appendChild(p1);
      ph.appendChild(p2);
      kanbanGrid.appendChild(ph);
      return;
    }

    // 表示店舗リストの決定（ハードコード廃止: ユーザーが追加した店舗プロファイルを「追加順」でそのまま表示）
    const storeNames = [];
    const seenStores = new Set();

    function addStore(name) {
      if (!name || typeof name !== 'string') return;
      const trimmed = name.trim();
      if (!trimmed || trimmed === 'デフォルト' || trimmed === '空店舗') return;
      if (global.SalesParser && typeof global.SalesParser.isGenericOrSystemSheet === 'function' && global.SalesParser.isGenericOrSystemSheet(trimmed)) {
        return;
      }
      if (seenStores.has(trimmed)) return;
      if (storeNames.length > 0 && global.SalesParser && typeof global.SalesParser.matchStoreName === 'function') {
        const targetIsAll = isAllStoreLabel(trimmed);
        const sameCategoryCandidates = storeNames.filter(function (s) {
          return isAllStoreLabel(s) === targetIsAll;
        });
        if (sameCategoryCandidates.length > 0) {
          const existingMatch = global.SalesParser.matchStoreName(trimmed, sameCategoryCandidates);
          if (existingMatch && seenStores.has(existingMatch)) {
            return;
          }
        }
      }
      seenStores.add(trimmed);
      storeNames.push(trimmed);
    }

    // 1. ユーザーが追加した店舗プロファイルを「追加された順番」で最優先に登録
    if (Array.isArray(storeProfiles)) {
      storeProfiles.forEach(function (p) {
        addStore(p);
      });
    }

    // 2. アップロードされたファイルから検出された店舗があれば出現順に追加
    if (compareAllStores && Array.isArray(compareAllStores.storeNames)) {
      compareAllStores.storeNames.forEach(function (s) { addStore(s); });
    }
    if (baseAllStores && Array.isArray(baseAllStores.storeNames)) {
      baseAllStores.storeNames.forEach(function (s) { addStore(s); });
    }

    // 3. ストレージ内に保存されている店舗で未追加のものがあれば追加
    Object.keys(persistedMap).forEach(function (k) {
      addStore(k);
    });

    // 店舗が全くない場合は「全店」をフォールバック
    if (storeNames.length === 0) {
      addStore('全店');
    }

    // 各店舗のデータ集約カウント用
    let storesWithDataCount = 0;

    // 各店舗カードを2列カンバングリッドに生成
    storeNames.forEach(function (storeName) {
      let curData = null;
      let baseData = null;
      let curFileName = compareFileName;
      let baseFileNameToUse = baseFileName;

      // 1. 店舗プロファイル（ストレージ保存データ）を最優先で厳密照合
      let savedState = persistedMap[storeName];
      if (!savedState && global.SalesParser && typeof global.SalesParser.matchStoreName === 'function') {
        const targetIsAll = isAllStoreLabel(storeName);
        for (const k in persistedMap) {
          if (!Object.prototype.hasOwnProperty.call(persistedMap, k)) continue;
          if (isAllStoreLabel(k) !== targetIsAll) continue;
          if (global.SalesParser.matchStoreName(k, [storeName]) === storeName) {
            savedState = persistedMap[k];
            break;
          }
        }
      }

      if (savedState) {
        if (savedState.compareDataSet && savedState.compareDataSet.length > 0) {
          curData = savedState.compareDataSet;
          if (savedState.compareFileName) curFileName = savedState.compareFileName;
        }
        if (savedState.baseDataSet && savedState.baseDataSet.length > 0) {
          baseData = savedState.baseDataSet;
          if (savedState.baseFileName) baseFileNameToUse = savedState.baseFileName;
        }
      }

      // 2. 直近アップロードされた複数シートファイルからの補完（全店・他店混同防止済み）
      if (!curData && compareAllStores) {
        const sheetCur = getStoreDataFromMultiSheetCache(compareAllStores, storeName);
        if (sheetCur && sheetCur.length > 0) {
          curData = sheetCur;
          if (compareAllStores.fileName) curFileName = compareAllStores.fileName;
        }
      }
      if (!baseData && baseAllStores) {
        const sheetBase = getStoreDataFromMultiSheetCache(baseAllStores, storeName);
        if (sheetBase && sheetBase.length > 0) {
          baseData = sheetBase;
          if (baseAllStores.fileName) baseFileNameToUse = baseAllStores.fileName;
        }
      }

      // 3. 現在アクティブな店舗プロファイルのメモリ上データ（storeName が現在選択店舗と一致する場合のみ限定適用）
      const isCurrentStore = (storeName === currentProfile) ||
        (isAllStoreLabel(storeName) === isAllStoreLabel(currentProfile) &&
          global.SalesParser && typeof global.SalesParser.matchStoreName === 'function' &&
          global.SalesParser.matchStoreName(storeName, [currentProfile]) === currentProfile);

      if (isCurrentStore) {
        if (!curData && compareDataSet && compareDataSet.length > 0) {
          curData = compareDataSet;
        }
        if (!baseData && baseDataSet && baseDataSet.length > 0) {
          baseData = baseDataSet;
        }
      }

      const hasStoreData = !!((curData && curData.length > 0) || (baseData && baseData.length > 0));
      // ユーザー要件: データが入っていない店舗はカンバンに表示しない（データが存在する店舗のみ描画）
      if (!hasStoreData) {
        return;
      }
      storesWithDataCount++;

      // 曜日データの保証
      ensureWeekdayData(curData, curFileName);
      ensureWeekdayData(baseData, baseFileNameToUse);

      const card = document.createElement('div');
      card.className = 'kanban-card has-data clickable-card';
      card.setAttribute('role', 'button');
      card.setAttribute('tabindex', '0');
      card.setAttribute('aria-label', storeName + ' の個別店舗ビューを表示');
      card.setAttribute('title', 'クリックして「' + storeName + '」の個別店舗ビューを表示');

      // カードクリックで個別店舗ビューへ動的リンク遷移（ハードコード完全排除）
      card.addEventListener('click', function () {
        selectStoreAndSwitchToSingleView(storeName);
      });

      // キーボードアクセシビリティ対応 (Enter / Space)
      card.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          selectStoreAndSwitchToSingleView(storeName);
        }
      });

      const header = document.createElement('div');
      header.className = 'kanban-card-header';

      // 店舗名 + 移動アイコン + 累計対比バッジ（売上対比・客数対比）のラッパー
      const titleWrap = document.createElement('div');
      titleWrap.className = 'kanban-title-wrap';

      const title = document.createElement('h4');
      title.className = 'kanban-store-title';
      title.textContent = storeName;

      // リンク移動アイコン（SVG）を安全な createElementNS で構築
      const linkIcon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      linkIcon.setAttribute('class', 'kanban-store-link-icon');
      linkIcon.setAttribute('width', '13');
      linkIcon.setAttribute('height', '13');
      linkIcon.setAttribute('viewBox', '0 0 24 24');
      linkIcon.setAttribute('fill', 'none');
      linkIcon.setAttribute('stroke', 'currentColor');
      linkIcon.setAttribute('stroke-width', '2');
      linkIcon.setAttribute('stroke-linecap', 'round');
      linkIcon.setAttribute('stroke-linejoin', 'round');
      linkIcon.setAttribute('aria-hidden', 'true');
      const p1 = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      p1.setAttribute('d', 'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6');
      const p2 = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
      p2.setAttribute('points', '15 3 21 3 21 9');
      const p3 = document.createElementNS('http://www.w3.org/2000/svg', 'line');
      p3.setAttribute('x1', '10');
      p3.setAttribute('y1', '14');
      p3.setAttribute('x2', '21');
      p3.setAttribute('y2', '3');
      linkIcon.appendChild(p1);
      linkIcon.appendChild(p2);
      linkIcon.appendChild(p3);
      title.appendChild(linkIcon);

      titleWrap.appendChild(title);

      // 今期有効営業日までの累計売上対比・客数対比を算出（KPIカード・詳細表の合計対比と完全同一基準）
      let useSalesCur = null;
      let useSalesBase = null;
      let useCountCur = null;
      let useCountBase = null;
      let activeDaysCount = 0;

      if (curData && curData.length > 0 && baseData && baseData.length > 0 &&
        global.SalesChart && typeof global.SalesChart.buildComparisonPairs === 'function') {
        const storePairs = global.SalesChart.buildComparisonPairs(curData, baseData, comparisonMode);
        let pairCurSales = 0;
        let pairBaseSales = 0;
        let pairCurCount = 0;
        let pairBaseCount = 0;

        storePairs.forEach(function (p) {
          const c = p.curItem;
          const b = p.baseItem;
          const cSales = c ? (c['売上'] || 0) : 0;
          const cCount = c ? (c['客数'] || 0) : 0;

          if (cSales > 0 || cCount > 0) {
            activeDaysCount += 1;
            pairCurSales += cSales;
            pairCurCount += cCount;
            if (b) {
              pairBaseSales += (b['売上'] || 0);
              pairBaseCount += (b['客数'] || 0);
            }
          }
        });

        const curSummary = summarizeData(curData);
        useSalesCur = pairCurSales > 0 ? pairCurSales : (curSummary ? curSummary.totalSales : 0);
        useSalesBase = pairBaseSales;
        useCountCur = pairCurCount > 0 ? pairCurCount : (curSummary ? curSummary.totalCustomers : 0);
        useCountBase = pairBaseCount;
      }

      function createStatBadge(label, curVal, baseVal, isYen) {
        const badge = document.createElement('span');
        badge.className = 'kanban-stat-badge badge-neutral';

        if (typeof curVal === 'number' && Number.isFinite(curVal) &&
          typeof baseVal === 'number' && Number.isFinite(baseVal) && baseVal > 0) {
          const ratioVal = (curVal / baseVal) * 100;
          if (Number.isFinite(ratioVal)) {
            const diff = curVal - baseVal;
            const tone = diff > 0 ? 'badge-up' : (diff < 0 ? 'badge-down' : 'badge-neutral');
            badge.className = 'kanban-stat-badge ' + tone;
            badge.textContent = label + ' ' + formatRatioText(ratioVal);

            const curStr = isYen
              ? ('¥' + Math.round(curVal).toLocaleString())
              : (Math.round(curVal).toLocaleString() + '人');
            const baseStr = isYen
              ? ('¥' + Math.round(baseVal).toLocaleString())
              : (Math.round(baseVal).toLocaleString() + '人');
            const modeLabel = (comparisonMode === 'weekday' ? '同曜日・同日数' : '同日・同日数') +
              (activeDaysCount > 0 ? ' (' + activeDaysCount + '日分)' : '');
            badge.setAttribute('title', label + ' [' + modeLabel + ']\n今期: ' + curStr + ' ／ 昨年: ' + baseStr);
            return badge;
          }
        }

        badge.textContent = label + ' -';
        return badge;
      }

      const badgesWrap = document.createElement('div');
      badgesWrap.className = 'kanban-stats-badges';
      badgesWrap.appendChild(createStatBadge('売上対比', useSalesCur, useSalesBase, true));
      badgesWrap.appendChild(createStatBadge('客数対比', useCountCur, useCountBase, false));
      titleWrap.appendChild(badgesWrap);

      header.appendChild(titleWrap);

      if (storeName === '全店') {
        const tag = document.createElement('span');
        tag.className = 'kanban-store-tag';
        tag.textContent = '全体合計';
        header.appendChild(tag);
      } else {
        const tag = document.createElement('span');
        tag.className = 'kanban-store-tag tag-ready';
        tag.textContent = '連携済';
        header.appendChild(tag);
      }

      card.appendChild(header);

      // グラフ描画領域 (Canvas)
      const chartWrapper = document.createElement('div');
      chartWrapper.className = 'kanban-chart-wrapper';

      const canvas = document.createElement('canvas');
      canvas.className = 'kanban-chart-canvas';
      canvas.setAttribute('role', 'img');
      canvas.setAttribute('aria-label', storeName + ' 売上・客数・客単価 対比グラフ');
      chartWrapper.appendChild(canvas);

      card.appendChild(chartWrapper);
      kanbanGrid.appendChild(card);

      // グラフ領域（ラッパー・Canvas・Chart.js onClick）クリックによる個別店舗ビューへの動的リンク遷移
      const handleStoreSelect = function (e) {
        if (e) e.stopPropagation();
        selectStoreAndSwitchToSingleView(storeName);
      };
      chartWrapper.addEventListener('click', handleStoreSelect);
      canvas.addEventListener('click', handleStoreSelect);

      // チャート描画
      global.SalesChart.renderKanbanChart(canvas, curData, baseData, comparisonMode, function () {
        selectStoreAndSwitchToSingleView(storeName);
      });
    });

    // データが存在する店舗が1つもない場合のフォールバック表示
    if (storesWithDataCount === 0) {
      const ph = document.createElement('div');
      ph.className = 'kanban-placeholder';
      const icon = document.createElement('div');
      icon.className = 'kanban-placeholder-icon';
      icon.textContent = '📊';
      const p1 = document.createElement('p');
      p1.className = 'placeholder-text';
      p1.textContent = '現在、売上データが読み込まれている店舗がありません';
      const p2 = document.createElement('p');
      p2.className = 'placeholder-subtext';
      p2.textContent = '画面右上の「基準データアップロード」「比較日データアップロード」からファイルを選択、または店舗ごとにアップロードしてください';
      ph.appendChild(icon);
      ph.appendChild(p1);
      ph.appendChild(p2);
      kanbanGrid.appendChild(ph);
    }

    // バッジの店舗数更新 (データが存在する店舗数のみを表示し、0店舗時は非表示)
    if (badgeEl) {
      if (storesWithDataCount > 0) {
        badgeEl.textContent = 'データ連携: ' + storesWithDataCount + '店舗';
        badgeEl.classList.remove('hidden');
      } else {
        badgeEl.textContent = 'データ連携: 0店舗';
        badgeEl.classList.add('hidden');
      }
    }
  }

  /**
   * データセット内に曜日情報が欠落している場合、ファイル名・期間情報・列番号から自動補完
   * @param {Array} dataSet
   * @param {string} fileName
   */
  function ensureWeekdayData(dataSet, fileName) {
    if (!Array.isArray(dataSet) || dataSet.length === 0) return;
    const hasDow = dataSet.some(function (d) { return d.dayOfWeek !== null && d.dayOfWeek !== undefined; });
    if (hasDow) return;

    let y = dataSet.periodInfo && dataSet.periodInfo.year;
    let m = dataSet.periodInfo && dataSet.periodInfo.month;
    if ((!y || !m) && fileName) {
      const extracted = global.SalesParser.extractPeriodInfo([], fileName);
      y = extracted.year;
      m = extracted.month;
    }

    const WEEKDAY_NAMES = ['日', '月', '火', '水', '木', '金', '土'];
    dataSet.forEach(function (item) {
      if (y && m) {
        const dt = new Date(y, m - 1, item.Day);
        if (!isNaN(dt.getTime())) {
          item.dayOfWeek = dt.getDay();
          item.weekday = WEEKDAY_NAMES[item.dayOfWeek];
          return;
        }
      }
      if (typeof item.colIndex === 'number') {
        item.dayOfWeek = item.colIndex % 7;
        item.weekday = WEEKDAY_NAMES[item.dayOfWeek];
      } else {
        item.dayOfWeek = (item.Day + 1) % 7; // フォールバック
        item.weekday = WEEKDAY_NAMES[item.dayOfWeek];
      }
    });
  }

  /**
   * 対比ペアの実績存在日に基づいて正確な期間文字列（例: 2026年9月1日〜14日 - 2025年9月1日〜14日）を生成
   * @param {Array} pairs
   * @param {Array} curData
   * @param {Array} baseData
   * @param {'date'|'weekday'} mode
   * @returns {{ curText: string, baseText: string }}
   */
  function getAccuratePeriodLabels(pairs, curData, baseData, mode) {
    const curYear = (curData && curData.periodInfo && curData.periodInfo.year) || '';
    const curMonth = (curData && curData.periodInfo && curData.periodInfo.month) || '';
    const baseYear = (baseData && baseData.periodInfo && baseData.periodInfo.year) || '';
    const baseMonth = (baseData && baseData.periodInfo && baseData.periodInfo.month) || '';

    let curMinDay = null, curMaxDay = null;
    let baseMinDay = null, baseMaxDay = null;

    if (Array.isArray(pairs)) {
      pairs.forEach(function (p) {
        const c = p.curItem;
        const b = p.baseItem;
        if (c && ((c['売上'] || 0) > 0 || (c['客数'] || 0) > 0)) {
          if (curMinDay === null || c.Day < curMinDay) curMinDay = c.Day;
          if (curMaxDay === null || c.Day > curMaxDay) curMaxDay = c.Day;

          if (b) {
            if (baseMinDay === null || b.Day < baseMinDay) baseMinDay = b.Day;
            if (baseMaxDay === null || b.Day > baseMaxDay) baseMaxDay = b.Day;
          }
        }
      });
    }

    // フォールバック
    if (curMinDay === null && curData && curData.length > 0) {
      curMinDay = curData[0].Day;
      curMaxDay = curData[curData.length - 1].Day;
    }
    if (baseMinDay === null && baseData && baseData.length > 0) {
      baseMinDay = baseData[0].Day;
      baseMaxDay = baseData[baseData.length - 1].Day;
    }

    let curText = '';
    if (curYear && curMonth) {
      if (curMinDay !== null && curMaxDay !== null) {
        curText = curMinDay === curMaxDay
          ? curYear + '年' + curMonth + '月' + curMinDay + '日'
          : curYear + '年' + curMonth + '月' + curMinDay + '日〜' + curMaxDay + '日';
      } else {
        curText = curYear + '年' + curMonth + '月';
      }
    } else {
      curText = (curData && curData.periodInfo && curData.periodInfo.label) || '今期';
    }

    let baseText = '';
    if (baseYear && baseMonth) {
      if (baseMinDay !== null && baseMaxDay !== null) {
        baseText = baseMinDay === baseMaxDay
          ? baseYear + '年' + baseMonth + '月' + baseMinDay + '日'
          : baseYear + '年' + baseMonth + '月' + baseMinDay + '日〜' + baseMaxDay + '日';
      } else {
        baseText = baseYear + '年' + baseMonth + '月';
      }
    } else {
      baseText = (baseData && baseData.periodInfo && baseData.periodInfo.label) || '昨年';
    }

    return {
      curText: curText,
      baseText: baseText
    };
  }

  /**
   * メインタイトルの更新 (正確な期間範囲を表示)
   */
  function updateMainChartTitle(pairs, primaryData, secondaryData, hasCompare, hasBase, effectiveMode) {
    const titleEl = document.getElementById('chart-main-title');
    if (!titleEl) return;

    if (hasCompare && hasBase) {
      const periods = getAccuratePeriodLabels(pairs, compareDataSet, baseDataSet, effectiveMode);
      const modeSuffix = effectiveMode === 'weekday' ? ' [同曜日対比]' : ' [同日対比]';
      titleEl.textContent = '日別 売上実績・客数・客単価 対比グラフ (' + periods.curText + '-' + periods.baseText + ')' + modeSuffix;
    } else if (hasCompare) {
      const periods = getAccuratePeriodLabels(pairs, compareDataSet, null, effectiveMode);
      titleEl.textContent = '日別 売上実績・客数・客単価推移 (' + periods.curText + ')';
    } else {
      const periods = getAccuratePeriodLabels(pairs, null, baseDataSet, effectiveMode);
      titleEl.textContent = '日別 売上実績・客数・客単価推移 (' + periods.baseText + ')';
    }
  }

  /**
   * 現在のデータセット状態（単体または対比）に応じて画面全体を更新
   */

  /**
   * 基準データを個別で即時削除
   */
  function removeBaseFile() {
    if (!baseDataSet && !baseFileName) return;
    baseDataSet = null;
    baseFileName = '';
    deleteStoreFromMemoryCache(baseAllStores, currentProfile);
    const fileInputBase = document.getElementById('file-input-base');
    if (fileInputBase) fileInputBase.value = '';
    updateFilePill('file-name-base', null, '', '');

    if (!compareDataSet && !compareFileName) {
      resetAllData();
      showStatusMessage('基準データを削除しました。データがすべてクリアされました。', 'info');
      return;
    }
    updateDashboardView();
    saveCurrentProfileState().then(function () {
      if (currentViewMode === 'kanban') renderKanbanView();
    });
    showStatusMessage('基準データを削除しました。', 'info');
  }

  /**
   * 比較日データを個別で即時削除
   */
  function removeCompareFile() {
    if (!compareDataSet && !compareFileName) return;
    compareDataSet = null;
    compareFileName = '';
    deleteStoreFromMemoryCache(compareAllStores, currentProfile);
    const fileInputCompare = document.getElementById('file-input-compare');
    if (fileInputCompare) fileInputCompare.value = '';
    updateFilePill('file-name-compare', null, '', '');

    if (!baseDataSet && !baseFileName) {
      resetAllData();
      showStatusMessage('比較日データを削除しました。データがすべてクリアされました。', 'info');
      return;
    }
    updateDashboardView();
    saveCurrentProfileState().then(function () {
      if (currentViewMode === 'kanban') renderKanbanView();
    });
    showStatusMessage('比較日データを削除しました。', 'info');
  }


  /**
   * グラフの全データセット項目（修正前の全項目）に対応した指標切替チップを動的生成・同期
   */
  function updateMetricChips() {
    const container = document.querySelector('.metric-chip-group');
    if (!container || !global.SalesChart || !global.SalesChart.getDatasetsInfo) return;

    const datasetsInfo = global.SalesChart.getDatasetsInfo();
    while (container.firstChild) {
      container.removeChild(container.firstChild);
    }

    if (!datasetsInfo || datasetsInfo.length === 0) return;

    datasetsInfo.forEach(function (info) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'metric-chip chip-' + info.metricType + (info.isBase ? ' chip-base' : ' chip-cur');
      chip.setAttribute('data-key', info.key);
      chip.setAttribute('aria-pressed', info.hidden ? 'false' : 'true');
      chip.textContent = info.label;

      chip.addEventListener('click', function () {
        const isActive = global.SalesChart.toggleDataset(info.key);
        chip.setAttribute('aria-pressed', isActive ? 'true' : 'false');
      });

      container.appendChild(chip);
    });
  }

  function updateDashboardView() {
    // 既存データセットへの曜日データの保証（再アップロードなしでも即時反映）
    ensureWeekdayData(baseDataSet, baseFileName);
    ensureWeekdayData(compareDataSet, compareFileName);

    // ファイル名ピルの更新
    updateFilePill('file-name-base', baseDataSet, baseFileName, '基準(昨年)');
    updateFilePill('file-name-compare', compareDataSet, compareFileName, '比較(今期)');

    const hasCompare = !!(compareDataSet && compareDataSet.length > 0);
    const hasBase = !!(baseDataSet && baseDataSet.length > 0);

    if (!hasCompare && !hasBase) return;

    // compareDataSetを主（今期）、baseDataSetを従（昨年）として描画
    const primaryData = hasCompare ? compareDataSet : baseDataSet;
    const secondaryData = hasCompare ? baseDataSet : null;

    // 曜日対比の実行 (双方に曜日が保証されているため comparisonMode をそのまま適用)
    const effectiveMode = comparisonMode;

    // 対比ペアの生成 (単一の情報源)
    const pairs = global.SalesChart.buildComparisonPairs(primaryData, secondaryData, effectiveMode);

    // プレースホルダーを隠し、キャンバスを表示
    const placeholder = document.getElementById('chart-placeholder');
    const canvas = document.getElementById('sales-chart-canvas');
    if (placeholder) placeholder.classList.add('hidden');
    if (canvas) {
      canvas.classList.remove('hidden');
      global.SalesChart.render(canvas, primaryData, secondaryData, effectiveMode);
    }

    // メインタイトルの更新 (正確な期間範囲を表示)
    updateMainChartTitle(pairs, primaryData, secondaryData, hasCompare, hasBase, effectiveMode);

    // テーブルタイトル・第1列見出しの更新
    updateTableTitleAndHeader(hasCompare, hasBase, effectiveMode);

    // 比較凡例の更新
    const compareLegendEl = document.getElementById('compare-legend');
    if (compareLegendEl) {
      const showCompareLegend = hasCompare && hasBase;
      compareLegendEl.classList.toggle('hidden', !showCompareLegend);
      if (showCompareLegend) {
        const curLabel = document.getElementById('legend-cur-label');
        const baseLabel = document.getElementById('legend-base-label');
        if (curLabel) curLabel.textContent = '今期(比較)';
        if (baseLabel) baseLabel.textContent = effectiveMode === 'weekday' ? '昨年同曜日(基準)' : '昨年(基準)';
      }
    }
    // KPIサマリーカードの更新（前年比バッジ付き: 同日数・同曜日の正確な集計）
    updateKpiCards(pairs, primaryData, secondaryData, effectiveMode);

    // グラフ領域の項目選択チップ（修正前と同じ全項目）の生成・更新
    updateMetricChips();

    // テーブルの更新 (選択中のタブに応じて日別一覧または曜日別分析を描画)
    if (currentTableTab === 'weekday') {
      renderWeekdayTable(pairs, effectiveMode);
    } else {
      renderDataTable(pairs, effectiveMode);
    }
  }

  /**
   * テーブルのタブ切り替え (日別データ一覧 / 曜日別分析)
   * @param {'daily'|'weekday'} tab
   */
  function setTableTab(tab) {
    const nextTab = tab === 'weekday' ? 'weekday' : 'daily';
    if (currentTableTab === nextTab) return;
    currentTableTab = nextTab;

    const btnDaily = document.getElementById('btn-table-tab-daily');
    const btnWeekday = document.getElementById('btn-table-tab-weekday');
    if (btnDaily) {
      const isDaily = currentTableTab === 'daily';
      btnDaily.classList.toggle('active', isDaily);
      btnDaily.setAttribute('aria-selected', isDaily ? 'true' : 'false');
    }
    if (btnWeekday) {
      const isWeekday = currentTableTab === 'weekday';
      btnWeekday.classList.toggle('active', isWeekday);
      btnWeekday.setAttribute('aria-selected', isWeekday ? 'true' : 'false');
    }

    const hasCompare = !!(compareDataSet && compareDataSet.length > 0);
    const hasBase = !!(baseDataSet && baseDataSet.length > 0);
    updateTableTitleAndHeader(hasCompare, hasBase, comparisonMode);

    if (!hasCompare && !hasBase) return;

    ensureWeekdayData(baseDataSet, baseFileName);
    ensureWeekdayData(compareDataSet, compareFileName);

    const primaryData = hasCompare ? compareDataSet : baseDataSet;
    const secondaryData = hasCompare ? baseDataSet : null;
    const pairs = global.SalesChart.buildComparisonPairs(primaryData, secondaryData, comparisonMode);

    if (currentTableTab === 'weekday') {
      renderWeekdayTable(pairs, comparisonMode);
    } else {
      renderDataTable(pairs, comparisonMode);
    }
  }

  /**
   * テーブルタイトルと第1カラム見出しの同期更新
   */
  function updateTableTitleAndHeader(hasCompare, hasBase, effectiveMode) {
    const tableTitleEl = document.getElementById('table-main-title');
    if (tableTitleEl) {
      const tSuffix = (hasCompare && hasBase) ? (effectiveMode === 'weekday' ? ' (同曜日対比)' : ' (同日対比)') : '';
      const baseTitle = currentTableTab === 'weekday' ? '曜日別分析' : '日別データ一覧';
      tableTitleEl.textContent = baseTitle + tSuffix;
    }
    const thFirst = document.getElementById('th-col-first');
    if (thFirst) {
      thFirst.textContent = currentTableTab === 'weekday' ? '曜日' : '日付';
    }
  }

  /**
   * データセットから表示用の対象期間ラベルと店舗名ラベルを安全に構築
   * @param {Array} dataSet
   * @param {string} fileName
   * @returns {{ periodLabel: string, storeLabel: string }}
   */
  function resolveFilePillLabels(dataSet, fileName) {
    let pInfo = dataSet && dataSet.periodInfo;
    if ((!pInfo || (!pInfo.year && !pInfo.label)) && global.SalesParser && typeof global.SalesParser.extractPeriodInfo === 'function') {
      pInfo = global.SalesParser.extractPeriodInfo([], fileName || '');
    }

    let minDay = null;
    let maxDay = null;
    if (Array.isArray(dataSet) && dataSet.length > 0) {
      dataSet.forEach(function (item) {
        if (!item || typeof item.Day !== 'number') return;
        if ((item['売上'] || 0) > 0 || (item['客数'] || 0) > 0) {
          if (minDay === null || item.Day < minDay) minDay = item.Day;
          if (maxDay === null || item.Day > maxDay) maxDay = item.Day;
        }
      });
      if (minDay === null) {
        minDay = dataSet[0].Day;
        maxDay = dataSet[dataSet.length - 1].Day;
      }
    }

    let periodLabel = '';
    if (pInfo && pInfo.year && pInfo.month) {
      if (minDay !== null && maxDay !== null) {
        periodLabel = (minDay === maxDay)
          ? (pInfo.year + '年' + pInfo.month + '月' + minDay + '日')
          : (pInfo.year + '年' + pInfo.month + '月' + minDay + '日〜' + maxDay + '日');
      } else {
        periodLabel = pInfo.year + '年' + pInfo.month + '月';
      }
    } else if (pInfo && pInfo.label) {
      periodLabel = pInfo.label;
    } else {
      periodLabel = '期間未特定';
    }

    const rawStore = (dataSet && dataSet.storeName && String(dataSet.storeName).replace(/[\u0000-\u001F\u007F]/g, '').trim()) || currentProfile || '全店舗';
    const storeLabel = (isAllStoreLabel(rawStore) ? '全店舗' : rawStore).slice(0, 30);

    return {
      periodLabel: String(periodLabel || '期間未特定').replace(/[\u0000-\u001F\u007F]/g, '').slice(0, 50),
      storeLabel: storeLabel
    };
  }

  /**
   * ファイルピル要素の表示・内容更新（対象期間と店舗名を表示）
   */
  function updateFilePill(pillId, dataSet, fileName, prefix) {
    const el = document.getElementById(pillId);
    if (!el) return;

    if (dataSet && (fileName || dataSet.length > 0)) {
      const labels = resolveFilePillLabels(dataSet, fileName);
      el.textContent = prefix + ': ' + labels.periodLabel + ' ' + labels.storeLabel;
      el.setAttribute('title', 'クリックして ' + prefix + ' を即時削除\n' + (fileName || ''));
      el.classList.remove('hidden');
    } else {
      el.removeAttribute('title');
      el.classList.add('hidden');
    }
  }

  /**
   * KPIカードの値を計算して安全にテキスト・バッジ設定
   * 【同日数・同曜日対比ルール】
   * 昨年の月末までと対比するのではなく、今期データに実績がある日数（有効日）と同じ日数分の昨年データ（同日または同曜日）と対比する。
   * @param {Array} pairs - 対比ペア配列
   * @param {Array|null} curData - 今期
   * @param {Array|null} baseData - 昨年
   * @param {'date'|'weekday'} [mode='date'] - 対比方式
   */
  function updateKpiCards(pairs, curData, baseData, mode) {
    const curSummary = summarizeData(curData);
    const baseSummary = summarizeData(baseData);

    // 主に表示するサマリー (今期優先、なければ基準)
    const mainSum = curSummary || baseSummary;
    if (!mainSum) return;

    setTextSafely('kpi-avg-daily-sales', '¥' + mainSum.avgDailySales.toLocaleString());
    setTextSafely('kpi-active-days', mainSum.validDays + ' 日 / ' + mainSum.totalDays + ' 日');

    // 対比情報（前年比を大きく上部表示し、金額・客数・客単価を下部表示）
    if (curSummary && baseSummary) {
      let pairCurSales = 0;
      let pairBaseSales = 0;
      let pairCurCount = 0;
      let pairBaseCount = 0;
      let matchedDays = 0;

      if (Array.isArray(pairs)) {
        pairs.forEach(function (p) {
          const c = p.curItem;
          const b = p.baseItem;

          const cSales = c ? (c['売上'] || 0) : 0;
          const cCount = c ? (c['客数'] || 0) : 0;

          // 今期に実績が存在する日（有効営業日）のみを対比対象とする
          if (cSales > 0 || cCount > 0) {
            pairCurSales += cSales;
            pairCurCount += cCount;

            // 今期実績日に対応する昨年の同日または同曜日データを加算
            if (b) {
              const bSales = b['売上'] || 0;
              const bCount = b['客数'] || 0;
              pairBaseSales += bSales;
              pairBaseCount += bCount;
              if (bSales > 0 || bCount > 0) {
                matchedDays++;
              }
            }
          }
        });
      }

      // 今期有効日数と同じ日数（同日数）での前年比を算出
      const useSalesCur = pairCurSales > 0 ? pairCurSales : curSummary.totalSales;
      const useSalesBase = pairBaseSales;
      const useCountCur = pairCurCount > 0 ? pairCurCount : curSummary.totalCustomers;
      const useCountBase = pairBaseCount;

      const usePriceCur = useCountCur > 0 ? Math.round(useSalesCur / useCountCur) : curSummary.avgPrice;
      const usePriceBase = useCountBase > 0 ? Math.round(useSalesBase / useCountBase) : 0;

      const modeText = (mode === 'weekday' ? '同曜日・同日数' : '同日・同日数') + ' (' + curSummary.validDays + '日分)';

      renderKpiComparisonCard('kpi-total-sales', 'kpi-total-sales-sub', mainSum.totalSales, useSalesCur, useSalesBase, '¥', true, modeText);
      renderKpiComparisonCard('kpi-total-customers', 'kpi-total-customers-sub', mainSum.totalCustomers, useCountCur, useCountBase, '人', false, modeText);
      renderKpiComparisonCard('kpi-avg-price', 'kpi-avg-price-sub', mainSum.avgPrice, usePriceCur, usePriceBase, '¥', true, modeText);

      // 4つ目のカード (営業日数 / 日平均売上) にも昨年対比を反映
      const baseDailyAvg = (curSummary.validDays > 0 && useSalesBase > 0) ? Math.round(useSalesBase / curSummary.validDays) : 0;
      if (baseDailyAvg > 0) {
        const dailyRatioText = formatRatioText((mainSum.avgDailySales / baseDailyAvg) * 100);
        setTextSafely('kpi-active-days', curSummary.validDays + ' 日分 (昨年日平均: ¥' + baseDailyAvg.toLocaleString() + ' / ' + dailyRatioText + ')');
      } else {
        setTextSafely('kpi-active-days', mainSum.validDays + ' 日 / ' + mainSum.totalDays + ' 日');
      }
    } else {
      resetKpiValueElement('kpi-total-sales', '¥' + mainSum.totalSales.toLocaleString());
      resetKpiValueElement('kpi-total-customers', mainSum.totalCustomers.toLocaleString() + ' 人');
      resetKpiValueElement('kpi-avg-price', '¥' + mainSum.avgPrice.toLocaleString());
      setTextSafely('kpi-total-sales-sub', '期間内の総売上実績');
      setTextSafely('kpi-total-customers-sub', '期間内の合計客数');
      setTextSafely('kpi-avg-price-sub', '総売上 ÷ 総来客数');
      setTextSafely('kpi-active-days', mainSum.validDays + ' 日 / ' + mainSum.totalDays + ' 日');
    }
  }

  /**
   * 単体データ表示用にKPIメイン値要素をデフォルトスタイルへ戻して値を設定
   */
  function resetKpiValueElement(elementId, text) {
    const el = document.getElementById(elementId);
    if (!el) return;
    el.className = 'kpi-value';
    el.textContent = text;
  }

  /**
   * 配列データの集計ヘルパー
   */
  function summarizeData(dataList) {
    if (!Array.isArray(dataList) || dataList.length === 0) return null;

    let totalSales = 0;
    let totalCustomers = 0;
    let validDays = 0;

    dataList.forEach(function (item) {
      const sales = item['売上'] || 0;
      const count = item['客数'] || 0;
      if (sales > 0 || count > 0) {
        totalSales += sales;
        totalCustomers += count;
        validDays += 1;
      }
    });

    const avgPrice = totalCustomers > 0 ? Math.round(totalSales / totalCustomers) : 0;
    const avgDailySales = validDays > 0 ? Math.round(totalSales / validDays) : 0;

    return {
      totalSales: totalSales,
      totalCustomers: totalCustomers,
      avgPrice: avgPrice,
      avgDailySales: avgDailySales,
      validDays: validDays,
      totalDays: dataList.length
    };
  }

  function formatRatioText(ratioValue) {
    if (typeof ratioValue !== 'number' || !Number.isFinite(ratioValue)) return '-';
    let rounded = Number(ratioValue.toFixed(1));
    // 100%未満（前年割れ）が四捨五入で 100.0% と表示される不整合を防ぐ
    if (ratioValue < 100 && rounded >= 100) {
      rounded = 99.9;
    } else if (ratioValue > 100 && rounded <= 100) {
      rounded = 100.1;
    }
    return rounded.toFixed(1) + '%';
  }

  /**
   * KPIカードの対比表示描画 (安全なDOM APIのみを使用)
   * 上部（大）に前年比、下部（小）に今期実績値（金額・客数・客単価）と差分・昨年実績を表示する
   */
  function renderKpiComparisonCard(valueElementId, subElementId, displayCurVal, curVal, baseVal, unit, isCurrency, contextNote) {
    const valueEl = document.getElementById(valueElementId);
    const subEl = document.getElementById(subElementId);
    if (!valueEl || !subEl) return;

    while (valueEl.firstChild) {
      valueEl.removeChild(valueEl.firstChild);
    }
    while (subEl.firstChild) {
      subEl.removeChild(subEl.firstChild);
    }

    const safeDisplayCur = (typeof displayCurVal === 'number' && Number.isFinite(displayCurVal)) ? displayCurVal : 0;
    const actualFormatted = (isCurrency ? '¥' : '') + Math.round(safeDisplayCur).toLocaleString() + (isCurrency ? '' : ' ' + unit);

    if (typeof baseVal !== 'number' || !Number.isFinite(baseVal) || baseVal <= 0 ||
      typeof curVal !== 'number' || !Number.isFinite(curVal)) {
      valueEl.className = 'kpi-value kpi-ratio-neutral';
      const prefix = document.createElement('span');
      prefix.className = 'kpi-ratio-prefix';
      prefix.textContent = '前年比';
      const noBaseText = document.createElement('span');
      noBaseText.textContent = '-';
      valueEl.appendChild(prefix);
      valueEl.appendChild(noBaseText);

      const actualRow = document.createElement('div');
      actualRow.className = 'kpi-actual-row';
      const actualMain = document.createElement('span');
      actualMain.className = 'kpi-actual-main';
      actualMain.textContent = actualFormatted;
      actualRow.appendChild(actualMain);
      subEl.appendChild(actualRow);

      const metaRow = document.createElement('div');
      metaRow.className = 'kpi-actual-meta';
      metaRow.textContent = '前年実績なし';
      subEl.appendChild(metaRow);
      return;
    }

    const diff = curVal - baseVal;
    const ratioNum = (curVal / baseVal) * 100;
    const ratioText = formatRatioText(ratioNum);

    let ratioToneClass = 'kpi-ratio-neutral';
    let badgeToneClass = 'badge-neutral';
    if (diff > 0) {
      ratioToneClass = 'kpi-ratio-up';
      badgeToneClass = 'badge-up';
    } else if (diff < 0) {
      ratioToneClass = 'kpi-ratio-down';
      badgeToneClass = 'badge-down';
    }

    // 上部（大）: 前年比
    valueEl.className = 'kpi-value ' + ratioToneClass;
    const prefixSpan = document.createElement('span');
    prefixSpan.className = 'kpi-ratio-prefix';
    prefixSpan.textContent = '前年比';
    const ratioSpan = document.createElement('span');
    ratioSpan.textContent = ratioText;
    valueEl.appendChild(prefixSpan);
    valueEl.appendChild(ratioSpan);

    // 下部（小）: 金額・客数・客単価 + 差分バッジ + 昨年実績
    const diffFormatted = (isCurrency ? '¥' : '') + Math.abs(Math.round(diff)).toLocaleString() + (isCurrency ? '' : ' ' + unit);
    const baseFormatted = (isCurrency ? '¥' : '') + Math.round(baseVal).toLocaleString() + (isCurrency ? '' : ' ' + unit);
    const sign = diff >= 0 ? '+' : '▲';
    const noteText = contextNote ? ' [' + contextNote + ']' : '';

    const actualRow = document.createElement('div');
    actualRow.className = 'kpi-actual-row';

    const actualMain = document.createElement('span');
    actualMain.className = 'kpi-actual-main';
    actualMain.textContent = actualFormatted;
    actualRow.appendChild(actualMain);

    const diffBadge = document.createElement('span');
    diffBadge.className = 'kpi-badge kpi-diff-badge ' + badgeToneClass;
    diffBadge.textContent = sign + diffFormatted;
    actualRow.appendChild(diffBadge);

    subEl.appendChild(actualRow);

    const metaRow = document.createElement('div');
    metaRow.className = 'kpi-actual-meta';
    metaRow.textContent = '昨年: ' + baseFormatted + noteText;
    subEl.appendChild(metaRow);
  }

  /**
   * 日別データ一覧テーブルの描画 (安全なDOM APIのみを使用)
   * @param {Array<{ day: number, curItem: object|null, baseItem: object|null, curLabel: string, baseLabel: string }>} pairs
   * @param {'date'|'weekday'} mode
   */
  function renderDataTable(pairs, mode) {
    const tbody = document.getElementById('table-body');
    if (!tbody) return;

    while (tbody.firstChild) {
      tbody.removeChild(tbody.firstChild);
    }

    if (!Array.isArray(pairs) || pairs.length === 0) return;

    let sumCurSales = 0, sumBaseSales = 0;
    let sumCurCount = 0, sumBaseCount = 0;

    pairs.forEach(function (pair) {
      const curItem = pair.curItem;
      const baseItem = pair.baseItem;
      const curSales = curItem ? (curItem['売上'] || 0) : 0;
      const baseSales = baseItem ? (baseItem['売上'] || 0) : 0;
      const curCount = curItem ? (curItem['客数'] || 0) : 0;
      const baseCount = baseItem ? (baseItem['客数'] || 0) : 0;

      // 今期実績が存在する日（過日）のみを合計対象とする
      if (curSales > 0 || curCount > 0) {
        sumCurSales += curSales;
        sumBaseSales += baseSales;
        sumCurCount += curCount;
        sumBaseCount += baseCount;
      }
    });

    const sumCurPrice = sumCurCount > 0 ? Math.round(sumCurSales / sumCurCount) : 0;
    const sumBasePrice = sumBaseCount > 0 ? Math.round(sumBaseSales / sumBaseCount) : 0;

    const trTotal = document.createElement('tr');
    trTotal.style.backgroundColor = 'var(--table-hover)';
    trTotal.style.borderBottom = '2px solid var(--card-border)';

    const tdTotalLabel = document.createElement('td');
    tdTotalLabel.className = 'text-center font-bold';
    tdTotalLabel.style.fontWeight = 'bold';
    tdTotalLabel.textContent = '合計';
    trTotal.appendChild(tdTotalLabel);

    const tdTotalCurSales = document.createElement('td');
    tdTotalCurSales.className = 'text-right font-bold color-sales';
    tdTotalCurSales.style.fontWeight = 'bold';
    tdTotalCurSales.textContent = sumCurSales > 0 ? '¥' + sumCurSales.toLocaleString() : '-';
    trTotal.appendChild(tdTotalCurSales);

    const tdTotalBaseSales = document.createElement('td');
    tdTotalBaseSales.className = 'text-right font-bold text-muted-val';
    tdTotalBaseSales.style.fontWeight = 'bold';
    tdTotalBaseSales.textContent = sumBaseSales > 0 ? '¥' + sumBaseSales.toLocaleString() : '-';
    trTotal.appendChild(tdTotalBaseSales);

    const tdTotalSalesRatio = document.createElement('td');
    if (sumCurSales > 0 && sumBaseSales > 0) {
      tdTotalSalesRatio.textContent = formatRatioText((sumCurSales / sumBaseSales) * 100);
      tdTotalSalesRatio.className = 'text-right font-bold ' + (sumCurSales >= sumBaseSales ? 'text-diff-up' : 'text-diff-down');
    } else {
      tdTotalSalesRatio.textContent = '-';
      tdTotalSalesRatio.className = 'text-right font-bold text-diff-neutral';
    }
    tdTotalSalesRatio.style.fontWeight = 'bold';
    trTotal.appendChild(tdTotalSalesRatio);

    const tdTotalCurCount = document.createElement('td');
    tdTotalCurCount.className = 'text-right font-bold color-count';
    tdTotalCurCount.style.fontWeight = 'bold';
    tdTotalCurCount.textContent = sumCurCount > 0 ? sumCurCount.toLocaleString() + ' 人' : '-';
    trTotal.appendChild(tdTotalCurCount);

    const tdTotalBaseCount = document.createElement('td');
    tdTotalBaseCount.className = 'text-right font-bold text-muted-val';
    tdTotalBaseCount.style.fontWeight = 'bold';
    tdTotalBaseCount.textContent = sumBaseCount > 0 ? sumBaseCount.toLocaleString() + ' 人' : '-';
    trTotal.appendChild(tdTotalBaseCount);

    const tdTotalCountDiff = document.createElement('td');
    if (sumCurCount > 0 && sumBaseCount > 0) {
      const diff = sumCurCount - sumBaseCount;
      tdTotalCountDiff.textContent = (diff > 0 ? '+' : '') + diff.toLocaleString() + ' 人';
      tdTotalCountDiff.className = 'text-right font-bold ' + (diff >= 0 ? 'text-diff-up' : 'text-diff-down');
    } else {
      tdTotalCountDiff.textContent = '-';
      tdTotalCountDiff.className = 'text-right font-bold text-diff-neutral';
    }
    tdTotalCountDiff.style.fontWeight = 'bold';
    trTotal.appendChild(tdTotalCountDiff);

    const tdTotalCountRatio = document.createElement('td');
    if (sumCurCount > 0 && sumBaseCount > 0) {
      tdTotalCountRatio.textContent = formatRatioText((sumCurCount / sumBaseCount) * 100);
      tdTotalCountRatio.className = 'text-right font-bold ' + (sumCurCount >= sumBaseCount ? 'text-diff-up' : 'text-diff-down');
    } else {
      tdTotalCountRatio.textContent = '-';
      tdTotalCountRatio.className = 'text-right font-bold text-diff-neutral';
    }
    tdTotalCountRatio.style.fontWeight = 'bold';
    trTotal.appendChild(tdTotalCountRatio);

    const tdTotalCurPrice = document.createElement('td');
    tdTotalCurPrice.className = 'text-right font-bold color-price';
    tdTotalCurPrice.style.fontWeight = 'bold';
    tdTotalCurPrice.textContent = sumCurPrice > 0 ? '¥' + sumCurPrice.toLocaleString() : '-';
    trTotal.appendChild(tdTotalCurPrice);

    const tdTotalBasePrice = document.createElement('td');
    tdTotalBasePrice.className = 'text-right font-bold text-muted-val';
    tdTotalBasePrice.style.fontWeight = 'bold';
    tdTotalBasePrice.textContent = sumBasePrice > 0 ? '¥' + sumBasePrice.toLocaleString() : '-';
    trTotal.appendChild(tdTotalBasePrice);

    const tdTotalPriceDiff = document.createElement('td');
    if (sumCurPrice > 0 && sumBasePrice > 0) {
      const diff = sumCurPrice - sumBasePrice;
      tdTotalPriceDiff.textContent = (diff > 0 ? '+¥' : '-¥') + Math.abs(diff).toLocaleString();
      tdTotalPriceDiff.className = 'text-right font-bold ' + (diff >= 0 ? 'text-diff-up' : 'text-diff-down');
    } else {
      tdTotalPriceDiff.textContent = '-';
      tdTotalPriceDiff.className = 'text-right font-bold text-diff-neutral';
    }
    tdTotalPriceDiff.style.fontWeight = 'bold';
    trTotal.appendChild(tdTotalPriceDiff);

    const tdTotalPriceRatio = document.createElement('td');
    if (sumCurPrice > 0 && sumBasePrice > 0) {
      tdTotalPriceRatio.textContent = formatRatioText((sumCurPrice / sumBasePrice) * 100);
      tdTotalPriceRatio.className = 'text-right font-bold ' + (sumCurPrice >= sumBasePrice ? 'text-diff-up' : 'text-diff-down');
    } else {
      tdTotalPriceRatio.textContent = '-';
      tdTotalPriceRatio.className = 'text-right font-bold text-diff-neutral';
    }
    tdTotalPriceRatio.style.fontWeight = 'bold';
    trTotal.appendChild(tdTotalPriceRatio);

    tbody.appendChild(trTotal);

    // ヘッダー行の高さを明示的に固定し、透過ボーダーによる文字透けを完全に防ぐ
    const theadRow = document.getElementById('table-header-row');
    if (theadRow) {
      Array.from(theadRow.children).forEach(th => {
        th.style.height = '46px';
        th.style.boxSizing = 'border-box';
        // 透過ボーダーを無くし、内側への影(inset)でボーダーを描画することで裏透けを物理的に遮断
        th.style.borderBottom = 'none';
        th.style.boxShadow = 'inset 0 -2px 0 0 var(--card-border)';
      });
    }

    // 合計行をスクロール時にカラム行の直下に完全に固定する設定
    Array.from(trTotal.children).forEach(function (td) {
      td.style.position = 'sticky';
      td.style.top = '46px'; // ヘッダーの固定高さと完全に一致させる（ジャンプ防止）
      td.style.zIndex = '9'; // ヘッダー(10)の下、通常セルより上
      td.style.backgroundColor = 'var(--table-th-bg)'; // 透けないようにヘッダーと同色
      td.style.boxShadow = '0 2px 6px rgba(0,0,0,0.15)'; // 境界を分かりやすくする下方向の影
      td.style.backgroundClip = 'padding-box';
    });

    pairs.forEach(function (pair) {
      const curItem = pair.curItem;
      const baseItem = pair.baseItem;

      const curSales = curItem ? (curItem['売上'] || 0) : 0;
      const baseSales = baseItem ? (baseItem['売上'] || 0) : 0;
      const isBothZero = curSales === 0 && baseSales === 0;

      const tr = document.createElement('tr');
      if (isBothZero) {
        tr.classList.add('row-inactive');
      }

      // 日付 (日付 + 曜日バッジ)
      const tdDay = document.createElement('td');
      tdDay.className = 'text-center font-medium';

      const daySpan = document.createElement('span');
      daySpan.textContent = pair.day + '日';
      tdDay.appendChild(daySpan);

      if (curItem && curItem.weekday) {
        const dowBadge = document.createElement('span');
        dowBadge.textContent = curItem.weekday;
        dowBadge.className = 'weekday-badge';
        if (curItem.dayOfWeek === 6) {
          dowBadge.classList.add('weekday-sat');
        } else if (curItem.dayOfWeek === 0) {
          dowBadge.classList.add('weekday-sun');
        }
        tdDay.appendChild(dowBadge);
      }
      tr.appendChild(tdDay);

      // 今期売上
      const tdCurSales = document.createElement('td');
      tdCurSales.textContent = curItem && curSales > 0 ? '¥' + curSales.toLocaleString() : '-';
      tdCurSales.className = 'text-right font-semibold color-sales';
      tr.appendChild(tdCurSales);

      // 昨年売上
      const tdBaseSales = document.createElement('td');
      tdBaseSales.textContent = baseItem && baseSales > 0 ? '¥' + baseSales.toLocaleString() : '-';
      tdBaseSales.className = 'text-right text-muted-val';
      if (mode === 'weekday' && baseItem) {
        tdBaseSales.title = '対比対象(昨年): ' + pair.baseLabel;
      }
      tr.appendChild(tdBaseSales);

      // 売上前年比
      const tdRatio = document.createElement('td');
      if (curSales > 0 && baseSales > 0) {
        tdRatio.textContent = formatRatioText((curSales / baseSales) * 100);
        tdRatio.className = 'text-right ' + (curSales >= baseSales ? 'text-diff-up' : 'text-diff-down');
      } else {
        tdRatio.textContent = '-';
        tdRatio.className = 'text-right text-diff-neutral';
      }
      tr.appendChild(tdRatio);

      // 今期客数
      const curCount = curItem ? (curItem['客数'] || 0) : 0;
      const tdCurCount = document.createElement('td');
      tdCurCount.textContent = curCount > 0 ? curCount.toLocaleString() + ' 人' : '-';
      tdCurCount.className = 'text-right color-count';
      tr.appendChild(tdCurCount);

      // 昨年客数
      const baseCount = baseItem ? (baseItem['客数'] || 0) : 0;
      const tdBaseCount = document.createElement('td');
      tdBaseCount.textContent = baseCount > 0 ? baseCount.toLocaleString() + ' 人' : '-';
      tdBaseCount.className = 'text-right text-muted-val';
      if (mode === 'weekday' && baseItem) {
        tdBaseCount.title = '対比対象(昨年): ' + pair.baseLabel;
      }
      tr.appendChild(tdBaseCount);

      // 客数差分
      const tdCountDiff = document.createElement('td');
      if (curCount > 0 && baseCount > 0) {
        const countDiffVal = curCount - baseCount;
        tdCountDiff.textContent = (countDiffVal > 0 ? '+' : '') + countDiffVal.toLocaleString() + ' 人';
        tdCountDiff.className = 'text-right ' + (countDiffVal >= 0 ? 'text-diff-up' : 'text-diff-down');
      } else {
        tdCountDiff.textContent = '-';
        tdCountDiff.className = 'text-right text-diff-neutral';
      }
      tr.appendChild(tdCountDiff);

      // 客数前年比
      const tdCountRatio = document.createElement('td');
      if (curCount > 0 && baseCount > 0) {
        tdCountRatio.textContent = formatRatioText((curCount / baseCount) * 100);
        tdCountRatio.className = 'text-right ' + (curCount >= baseCount ? 'text-diff-up' : 'text-diff-down');
      } else {
        tdCountRatio.textContent = '-';
        tdCountRatio.className = 'text-right text-diff-neutral';
      }
      tr.appendChild(tdCountRatio);

      // 今期単価
      const curPrice = curItem ? (curItem['客単価'] || 0) : 0;
      const tdCurPrice = document.createElement('td');
      tdCurPrice.textContent = curPrice > 0 ? '¥' + curPrice.toLocaleString() : '-';
      tdCurPrice.className = 'text-right color-price';
      tr.appendChild(tdCurPrice);

      // 昨年単価
      const basePrice = baseItem ? (baseItem['客単価'] || 0) : 0;
      const tdBasePrice = document.createElement('td');
      tdBasePrice.textContent = basePrice > 0 ? '¥' + basePrice.toLocaleString() : '-';
      tdBasePrice.className = 'text-right text-muted-val';
      if (mode === 'weekday' && baseItem) {
        tdBasePrice.title = '対比対象(昨年): ' + pair.baseLabel;
      }
      tr.appendChild(tdBasePrice);

      // 単価差分
      const tdPriceDiff = document.createElement('td');
      if (curPrice > 0 && basePrice > 0) {
        const priceDiffVal = curPrice - basePrice;
        tdPriceDiff.textContent = (priceDiffVal > 0 ? '+¥' : '-¥') + Math.abs(priceDiffVal).toLocaleString();
        tdPriceDiff.className = 'text-right ' + (priceDiffVal >= 0 ? 'text-diff-up' : 'text-diff-down');
      } else {
        tdPriceDiff.textContent = '-';
        tdPriceDiff.className = 'text-right text-diff-neutral';
      }
      tr.appendChild(tdPriceDiff);

      // 客単価前年比
      const tdPriceRatio = document.createElement('td');
      if (curPrice > 0 && basePrice > 0) {
        tdPriceRatio.textContent = formatRatioText((curPrice / basePrice) * 100);
        tdPriceRatio.className = 'text-right ' + (curPrice >= basePrice ? 'text-diff-up' : 'text-diff-down');
      } else {
        tdPriceRatio.textContent = '-';
        tdPriceRatio.className = 'text-right text-diff-neutral';
      }
      tr.appendChild(tdPriceRatio);

      tbody.appendChild(tr);
    });
  }

  /**
   * 曜日別分析テーブルの描画 (各曜日ごとの累計、比較日比％は平均)
   * 安全なDOM API (createElement / textContent) のみを使用
   * @param {Array<{ day: number, curItem: object|null, baseItem: object|null, curLabel: string, baseLabel: string }>} pairs
   * @param {'date'|'weekday'} mode
   */
  function renderWeekdayTable(pairs, mode) {
    const tbody = document.getElementById('table-body');
    if (!tbody) return;

    while (tbody.firstChild) {
      tbody.removeChild(tbody.firstChild);
    }

    if (!Array.isArray(pairs) || pairs.length === 0) return;

    const WEEKDAY_NAMES = ['日', '月', '火', '水', '木', '金', '土'];
    const DOW_MAP = { '日': 0, '月': 1, '火': 2, '水': 3, '木': 4, '金': 5, '土': 6 };

    function resolvePairDow(pair) {
      if (pair.curItem && typeof pair.curItem.dayOfWeek === 'number' && pair.curItem.dayOfWeek >= 0 && pair.curItem.dayOfWeek <= 6) {
        return pair.curItem.dayOfWeek;
      }
      if (pair.curLabel && typeof pair.curLabel === 'string') {
        const m = pair.curLabel.match(/\(([日月火水木金土])\)/);
        if (m && DOW_MAP[m[1]] !== undefined) {
          return DOW_MAP[m[1]];
        }
      }
      if (pair.baseItem && typeof pair.baseItem.dayOfWeek === 'number' && pair.baseItem.dayOfWeek >= 0 && pair.baseItem.dayOfWeek <= 6) {
        return pair.baseItem.dayOfWeek;
      }
      return null;
    }

    const buckets = [];
    for (let w = 0; w < 7; w++) {
      buckets.push({
        dow: w,
        weekdayName: WEEKDAY_NAMES[w],
        activeDays: 0,
        sumCurSales: 0,
        sumBaseSales: 0,
        salesRatioSum: 0,
        salesRatioCount: 0,
        sumCurCount: 0,
        sumBaseCount: 0,
        sumCountDiff: 0,
        hasCountDiff: false,
        countRatioSum: 0,
        countRatioCount: 0,
        sumCurPrice: 0,
        curPriceDays: 0,
        sumBasePrice: 0,
        basePriceDays: 0,
        sumPriceDiff: 0,
        hasPriceDiff: false,
        priceRatioSum: 0,
        priceRatioCount: 0
      });
    }

    let totalActiveDays = 0;
    let totalCurSales = 0, totalBaseSales = 0;
    let totalSalesRatioSum = 0, totalSalesRatioCount = 0;
    let totalCurCount = 0, totalBaseCount = 0;
    let totalCountDiff = 0, totalHasCountDiff = false;
    let totalCountRatioSum = 0, totalCountRatioCount = 0;
    let totalCurPrice = 0, totalCurPriceDays = 0;
    let totalBasePrice = 0, totalBasePriceDays = 0;
    let totalPriceDiff = 0, totalHasPriceDiff = false;
    let totalPriceRatioSum = 0, totalPriceRatioCount = 0;

    pairs.forEach(function (pair) {
      const dow = resolvePairDow(pair);
      if (dow === null || dow < 0 || dow > 6) return;
      const b = buckets[dow];

      const curItem = pair.curItem;
      const baseItem = pair.baseItem;
      const curSales = curItem ? (curItem['売上'] || 0) : 0;
      const baseSales = baseItem ? (baseItem['売上'] || 0) : 0;
      const curCount = curItem ? (curItem['客数'] || 0) : 0;
      const baseCount = baseItem ? (baseItem['客数'] || 0) : 0;
      const curPrice = curItem ? (curItem['客単価'] || 0) : 0;
      const basePrice = baseItem ? (baseItem['客単価'] || 0) : 0;

      // 今期実績が存在する日（過日）のみを累計・平均対象とする
      if (curSales > 0 || curCount > 0) {
        b.activeDays += 1;
        totalActiveDays += 1;

        b.sumCurSales += curSales;
        b.sumBaseSales += baseSales;
        totalCurSales += curSales;
        totalBaseSales += baseSales;

        if (curSales > 0 && baseSales > 0) {
          const sRatio = (curSales / baseSales) * 100;
          b.salesRatioSum += sRatio;
          b.salesRatioCount += 1;
          totalSalesRatioSum += sRatio;
          totalSalesRatioCount += 1;
        }

        b.sumCurCount += curCount;
        b.sumBaseCount += baseCount;
        totalCurCount += curCount;
        totalBaseCount += baseCount;

        if (curCount > 0 && baseCount > 0) {
          const cDiff = curCount - baseCount;
          const cRatio = (curCount / baseCount) * 100;
          b.sumCountDiff += cDiff;
          b.hasCountDiff = true;
          b.countRatioSum += cRatio;
          b.countRatioCount += 1;

          totalCountDiff += cDiff;
          totalHasCountDiff = true;
          totalCountRatioSum += cRatio;
          totalCountRatioCount += 1;
        }

        if (curPrice > 0) {
          b.sumCurPrice += curPrice;
          b.curPriceDays += 1;
          totalCurPrice += curPrice;
          totalCurPriceDays += 1;
        }
        if (basePrice > 0) {
          b.sumBasePrice += basePrice;
          b.basePriceDays += 1;
          totalBasePrice += basePrice;
          totalBasePriceDays += 1;
        }

        if (curPrice > 0 && basePrice > 0) {
          const pDiff = curPrice - basePrice;
          const pRatio = (curPrice / basePrice) * 100;
          b.sumPriceDiff += pDiff;
          b.hasPriceDiff = true;
          b.priceRatioSum += pRatio;
          b.priceRatioCount += 1;

          totalPriceDiff += pDiff;
          totalHasPriceDiff = true;
          totalPriceRatioSum += pRatio;
          totalPriceRatioCount += 1;
        }
      }
    });

    // 1. 全体合計行 (sticky固定)
    const trTotal = document.createElement('tr');
    trTotal.style.backgroundColor = 'var(--table-hover)';
    trTotal.style.borderBottom = '2px solid var(--card-border)';

    const tdTotalLabel = document.createElement('td');
    tdTotalLabel.className = 'text-center font-bold';
    tdTotalLabel.style.fontWeight = 'bold';
    tdTotalLabel.textContent = '合計';
    if (totalActiveDays > 0) {
      const daysSpan = document.createElement('span');
      daysSpan.className = 'weekday-days-count';
      daysSpan.textContent = '(' + totalActiveDays + '日)';
      tdTotalLabel.appendChild(daysSpan);
    }
    trTotal.appendChild(tdTotalLabel);

    const tdTotalCurSales = document.createElement('td');
    tdTotalCurSales.className = 'text-right font-bold color-sales';
    tdTotalCurSales.style.fontWeight = 'bold';
    tdTotalCurSales.textContent = totalCurSales > 0 ? '¥' + totalCurSales.toLocaleString() : '-';
    trTotal.appendChild(tdTotalCurSales);

    const tdTotalBaseSales = document.createElement('td');
    tdTotalBaseSales.className = 'text-right font-bold text-muted-val';
    tdTotalBaseSales.style.fontWeight = 'bold';
    tdTotalBaseSales.textContent = totalBaseSales > 0 ? '¥' + totalBaseSales.toLocaleString() : '-';
    trTotal.appendChild(tdTotalBaseSales);

    const tdTotalSalesRatio = document.createElement('td');
    if (totalSalesRatioCount > 0) {
      const avgSalesRatio = totalSalesRatioSum / totalSalesRatioCount;
      const avgSalesRatioText = formatRatioText(avgSalesRatio);
      tdTotalSalesRatio.textContent = avgSalesRatioText;
      tdTotalSalesRatio.className = 'text-right font-bold ' + (avgSalesRatio >= 100 ? 'text-diff-up' : 'text-diff-down');
      if (totalCurSales > 0 && totalBaseSales > 0) {
        const cumRatioText = formatRatioText((totalCurSales / totalBaseSales) * 100);
        tdTotalSalesRatio.title = '比較日比％平均: ' + avgSalesRatioText + ' / 累計比: ' + cumRatioText + ' (' + totalSalesRatioCount + '日平均)';
      }
    } else {
      tdTotalSalesRatio.textContent = '-';
      tdTotalSalesRatio.className = 'text-right font-bold text-diff-neutral';
    }
    tdTotalSalesRatio.style.fontWeight = 'bold';
    trTotal.appendChild(tdTotalSalesRatio);

    const tdTotalCurCount = document.createElement('td');
    tdTotalCurCount.className = 'text-right font-bold color-count';
    tdTotalCurCount.style.fontWeight = 'bold';
    tdTotalCurCount.textContent = totalCurCount > 0 ? totalCurCount.toLocaleString() + ' 人' : '-';
    trTotal.appendChild(tdTotalCurCount);

    const tdTotalBaseCount = document.createElement('td');
    tdTotalBaseCount.className = 'text-right font-bold text-muted-val';
    tdTotalBaseCount.style.fontWeight = 'bold';
    tdTotalBaseCount.textContent = totalBaseCount > 0 ? totalBaseCount.toLocaleString() + ' 人' : '-';
    trTotal.appendChild(tdTotalBaseCount);

    const tdTotalCountDiff = document.createElement('td');
    if (totalHasCountDiff) {
      tdTotalCountDiff.textContent = (totalCountDiff > 0 ? '+' : '') + totalCountDiff.toLocaleString() + ' 人';
      tdTotalCountDiff.className = 'text-right font-bold ' + (totalCountDiff >= 0 ? 'text-diff-up' : 'text-diff-down');
    } else {
      tdTotalCountDiff.textContent = '-';
      tdTotalCountDiff.className = 'text-right font-bold text-diff-neutral';
    }
    tdTotalCountDiff.style.fontWeight = 'bold';
    trTotal.appendChild(tdTotalCountDiff);

    const tdTotalCountRatio = document.createElement('td');
    if (totalCountRatioCount > 0) {
      const avgCountRatio = totalCountRatioSum / totalCountRatioCount;
      const avgCountRatioText = formatRatioText(avgCountRatio);
      tdTotalCountRatio.textContent = avgCountRatioText;
      tdTotalCountRatio.className = 'text-right font-bold ' + (avgCountRatio >= 100 ? 'text-diff-up' : 'text-diff-down');
      if (totalCurCount > 0 && totalBaseCount > 0) {
        const cumRatioText = formatRatioText((totalCurCount / totalBaseCount) * 100);
        tdTotalCountRatio.title = '比較日比％平均: ' + avgCountRatioText + ' / 累計比: ' + cumRatioText + ' (' + totalCountRatioCount + '日平均)';
      }
    } else {
      tdTotalCountRatio.textContent = '-';
      tdTotalCountRatio.className = 'text-right font-bold text-diff-neutral';
    }
    tdTotalCountRatio.style.fontWeight = 'bold';
    trTotal.appendChild(tdTotalCountRatio);

    const avgTotalCurPrice = totalCurPriceDays > 0
      ? Math.round(totalCurPrice / totalCurPriceDays)
      : (totalCurCount > 0 ? Math.round(totalCurSales / totalCurCount) : 0);
    const tdTotalCurPrice = document.createElement('td');
    tdTotalCurPrice.className = 'text-right font-bold color-price';
    tdTotalCurPrice.style.fontWeight = 'bold';
    tdTotalCurPrice.textContent = avgTotalCurPrice > 0 ? '¥' + avgTotalCurPrice.toLocaleString() : '-';
    if (avgTotalCurPrice > 0) {
      tdTotalCurPrice.title = '平均単価: ¥' + avgTotalCurPrice.toLocaleString() + ' (' + totalCurPriceDays + '日平均)';
    }
    trTotal.appendChild(tdTotalCurPrice);

    const avgTotalBasePrice = totalBasePriceDays > 0
      ? Math.round(totalBasePrice / totalBasePriceDays)
      : (totalBaseCount > 0 ? Math.round(totalBaseSales / totalBaseCount) : 0);
    const tdTotalBasePrice = document.createElement('td');
    tdTotalBasePrice.className = 'text-right font-bold text-muted-val';
    tdTotalBasePrice.style.fontWeight = 'bold';
    tdTotalBasePrice.textContent = avgTotalBasePrice > 0 ? '¥' + avgTotalBasePrice.toLocaleString() : '-';
    if (avgTotalBasePrice > 0) {
      tdTotalBasePrice.title = '平均単価: ¥' + avgTotalBasePrice.toLocaleString() + ' (' + totalBasePriceDays + '日平均)';
    }
    trTotal.appendChild(tdTotalBasePrice);

    const tdTotalPriceDiff = document.createElement('td');
    if (totalHasPriceDiff) {
      const sign = totalPriceDiff > 0 ? '+¥' : (totalPriceDiff < 0 ? '-¥' : '¥');
      tdTotalPriceDiff.textContent = sign + Math.abs(totalPriceDiff).toLocaleString();
      tdTotalPriceDiff.className = 'text-right font-bold ' + (totalPriceDiff >= 0 ? 'text-diff-up' : 'text-diff-down');
    } else {
      tdTotalPriceDiff.textContent = '-';
      tdTotalPriceDiff.className = 'text-right font-bold text-diff-neutral';
    }
    tdTotalPriceDiff.style.fontWeight = 'bold';
    trTotal.appendChild(tdTotalPriceDiff);

    const tdTotalPriceRatio = document.createElement('td');
    if (totalPriceRatioCount > 0) {
      const avgPriceRatio = totalPriceRatioSum / totalPriceRatioCount;
      const avgPriceRatioText = formatRatioText(avgPriceRatio);
      tdTotalPriceRatio.textContent = avgPriceRatioText;
      tdTotalPriceRatio.className = 'text-right font-bold ' + (avgPriceRatio >= 100 ? 'text-diff-up' : 'text-diff-down');
      if (totalCurPrice > 0 && totalBasePrice > 0) {
        const cumRatioText = formatRatioText((totalCurPrice / totalBasePrice) * 100);
        tdTotalPriceRatio.title = '比較日比％平均: ' + avgPriceRatioText + ' / 累計比: ' + cumRatioText + ' (' + totalPriceRatioCount + '日平均)';
      }
    } else {
      tdTotalPriceRatio.textContent = '-';
      tdTotalPriceRatio.className = 'text-right font-bold text-diff-neutral';
    }
    tdTotalPriceRatio.style.fontWeight = 'bold';
    trTotal.appendChild(tdTotalPriceRatio);

    tbody.appendChild(trTotal);

    // ヘッダー行の高さを明示的に固定し、透過ボーダーによる文字透けを完全に防ぐ
    const theadRow = document.getElementById('table-header-row');
    if (theadRow) {
      Array.from(theadRow.children).forEach(function (th) {
        th.style.height = '46px';
        th.style.boxSizing = 'border-box';
        th.style.borderBottom = 'none';
        th.style.boxShadow = 'inset 0 -2px 0 0 var(--card-border)';
      });
    }

    // 合計行をスクロール時にカラム行の直下に完全に固定する設定
    Array.from(trTotal.children).forEach(function (td) {
      td.style.position = 'sticky';
      td.style.top = '46px';
      td.style.zIndex = '9';
      td.style.backgroundColor = 'var(--table-th-bg)';
      td.style.boxShadow = '0 2px 6px rgba(0,0,0,0.15)';
      td.style.backgroundClip = 'padding-box';
    });

    // 2. 各曜日の行を描画 (日〜土)
    buckets.forEach(function (b) {
      const isInactive = b.activeDays === 0;
      const tr = document.createElement('tr');
      if (isInactive) {
        tr.classList.add('row-inactive');
      }

      // 曜日 (曜日バッジ + 集計日数)
      const tdDow = document.createElement('td');
      tdDow.className = 'text-center font-medium';

      const dowBadge = document.createElement('span');
      dowBadge.textContent = b.weekdayName + '曜日';
      dowBadge.className = 'weekday-badge';
      if (b.dow === 6) {
        dowBadge.classList.add('weekday-sat');
      } else if (b.dow === 0) {
        dowBadge.classList.add('weekday-sun');
      }
      tdDow.appendChild(dowBadge);

      if (b.activeDays > 0) {
        const daysSpan = document.createElement('span');
        daysSpan.className = 'weekday-days-count';
        daysSpan.textContent = '(' + b.activeDays + '日)';
        tdDow.appendChild(daysSpan);
      }
      tr.appendChild(tdDow);

      // 今期売上 (累計)
      const tdCurSales = document.createElement('td');
      tdCurSales.textContent = b.sumCurSales > 0 ? '¥' + b.sumCurSales.toLocaleString() : '-';
      tdCurSales.className = 'text-right font-semibold color-sales';
      if (b.sumCurSales > 0 && b.activeDays > 0) {
        tdCurSales.title = b.weekdayName + '曜日 今期売上累計 (' + b.activeDays + '日分 / 1日平均: ¥' + Math.round(b.sumCurSales / b.activeDays).toLocaleString() + ')';
      }
      tr.appendChild(tdCurSales);

      // 昨年売上 (累計)
      const tdBaseSales = document.createElement('td');
      tdBaseSales.textContent = b.sumBaseSales > 0 ? '¥' + b.sumBaseSales.toLocaleString() : '-';
      tdBaseSales.className = 'text-right text-muted-val';
      if (b.sumBaseSales > 0 && b.activeDays > 0) {
        tdBaseSales.title = b.weekdayName + '曜日 昨年売上累計 (' + b.activeDays + '日分 / 1日平均: ¥' + Math.round(b.sumBaseSales / b.activeDays).toLocaleString() + ')';
      }
      tr.appendChild(tdBaseSales);

      // 売上前年比 (比較日比％は平均)
      const tdSalesRatio = document.createElement('td');
      if (b.salesRatioCount > 0) {
        const avgRatio = b.salesRatioSum / b.salesRatioCount;
        const avgRatioText = formatRatioText(avgRatio);
        tdSalesRatio.textContent = avgRatioText;
        tdSalesRatio.className = 'text-right ' + (avgRatio >= 100 ? 'text-diff-up' : 'text-diff-down');
        if (b.sumCurSales > 0 && b.sumBaseSales > 0) {
          const cumRatioText = formatRatioText((b.sumCurSales / b.sumBaseSales) * 100);
          tdSalesRatio.title = '比較日比％平均: ' + avgRatioText + ' / 累計比: ' + cumRatioText + ' (' + b.salesRatioCount + '日分)';
        }
      } else {
        tdSalesRatio.textContent = '-';
        tdSalesRatio.className = 'text-right text-diff-neutral';
      }
      tr.appendChild(tdSalesRatio);

      // 今期客数 (累計)
      const tdCurCount = document.createElement('td');
      tdCurCount.textContent = b.sumCurCount > 0 ? b.sumCurCount.toLocaleString() + ' 人' : '-';
      tdCurCount.className = 'text-right color-count';
      if (b.sumCurCount > 0 && b.activeDays > 0) {
        tdCurCount.title = b.weekdayName + '曜日 今期客数累計 (' + b.activeDays + '日分 / 1日平均: ' + Math.round(b.sumCurCount / b.activeDays).toLocaleString() + ' 人)';
      }
      tr.appendChild(tdCurCount);

      // 昨年客数 (累計)
      const tdBaseCount = document.createElement('td');
      tdBaseCount.textContent = b.sumBaseCount > 0 ? b.sumBaseCount.toLocaleString() + ' 人' : '-';
      tdBaseCount.className = 'text-right text-muted-val';
      if (b.sumBaseCount > 0 && b.activeDays > 0) {
        tdBaseCount.title = b.weekdayName + '曜日 昨年客数累計 (' + b.activeDays + '日分 / 1日平均: ' + Math.round(b.sumBaseCount / b.activeDays).toLocaleString() + ' 人)';
      }
      tr.appendChild(tdBaseCount);

      // 客数差分 (累計)
      const tdCountDiff = document.createElement('td');
      if (b.hasCountDiff) {
        tdCountDiff.textContent = (b.sumCountDiff > 0 ? '+' : '') + b.sumCountDiff.toLocaleString() + ' 人';
        tdCountDiff.className = 'text-right ' + (b.sumCountDiff >= 0 ? 'text-diff-up' : 'text-diff-down');
      } else {
        tdCountDiff.textContent = '-';
        tdCountDiff.className = 'text-right text-diff-neutral';
      }
      tr.appendChild(tdCountDiff);

      // 客数前年比 (比較日比％は平均)
      const tdCountRatio = document.createElement('td');
      if (b.countRatioCount > 0) {
        const avgCountRatio = b.countRatioSum / b.countRatioCount;
        const avgCountRatioText = formatRatioText(avgCountRatio);
        tdCountRatio.textContent = avgCountRatioText;
        tdCountRatio.className = 'text-right ' + (avgCountRatio >= 100 ? 'text-diff-up' : 'text-diff-down');
        if (b.sumCurCount > 0 && b.sumBaseCount > 0) {
          const cumRatioText = formatRatioText((b.sumCurCount / b.sumBaseCount) * 100);
          tdCountRatio.title = '比較日比％平均: ' + avgCountRatioText + ' / 累計比: ' + cumRatioText + ' (' + b.countRatioCount + '日分)';
        }
      } else {
        tdCountRatio.textContent = '-';
        tdCountRatio.className = 'text-right text-diff-neutral';
      }
      tr.appendChild(tdCountRatio);

      // 今期単価 (平均値)
      const avgCurPrice = b.curPriceDays > 0
        ? Math.round(b.sumCurPrice / b.curPriceDays)
        : (b.sumCurCount > 0 ? Math.round(b.sumCurSales / b.sumCurCount) : 0);
      const tdCurPrice = document.createElement('td');
      tdCurPrice.textContent = avgCurPrice > 0 ? '¥' + avgCurPrice.toLocaleString() : '-';
      tdCurPrice.className = 'text-right color-price';
      if (avgCurPrice > 0) {
        tdCurPrice.title = b.weekdayName + '曜日 今期平均単価: ¥' + avgCurPrice.toLocaleString() + ' (' + b.curPriceDays + '日平均)';
      }
      tr.appendChild(tdCurPrice);

      // 昨年単価 (平均値)
      const avgBasePrice = b.basePriceDays > 0
        ? Math.round(b.sumBasePrice / b.basePriceDays)
        : (b.sumBaseCount > 0 ? Math.round(b.sumBaseSales / b.sumBaseCount) : 0);
      const tdBasePrice = document.createElement('td');
      tdBasePrice.textContent = avgBasePrice > 0 ? '¥' + avgBasePrice.toLocaleString() : '-';
      tdBasePrice.className = 'text-right text-muted-val';
      if (avgBasePrice > 0) {
        tdBasePrice.title = b.weekdayName + '曜日 昨年平均単価: ¥' + avgBasePrice.toLocaleString() + ' (' + b.basePriceDays + '日平均)';
      }
      tr.appendChild(tdBasePrice);

      // 単価差分 (累計)
      const tdPriceDiff = document.createElement('td');
      if (b.hasPriceDiff) {
        const sign = b.sumPriceDiff > 0 ? '+¥' : (b.sumPriceDiff < 0 ? '-¥' : '¥');
        tdPriceDiff.textContent = sign + Math.abs(b.sumPriceDiff).toLocaleString();
        tdPriceDiff.className = 'text-right ' + (b.sumPriceDiff >= 0 ? 'text-diff-up' : 'text-diff-down');
      } else {
        tdPriceDiff.textContent = '-';
        tdPriceDiff.className = 'text-right text-diff-neutral';
      }
      tr.appendChild(tdPriceDiff);

      // 客単価前年比 (比較日比％は平均)
      const tdPriceRatio = document.createElement('td');
      if (b.priceRatioCount > 0) {
        const avgPriceRatio = b.priceRatioSum / b.priceRatioCount;
        const avgPriceRatioText = formatRatioText(avgPriceRatio);
        tdPriceRatio.textContent = avgPriceRatioText;
        tdPriceRatio.className = 'text-right ' + (avgPriceRatio >= 100 ? 'text-diff-up' : 'text-diff-down');
        if (b.sumCurPrice > 0 && b.sumBasePrice > 0) {
          const cumRatioText = formatRatioText((b.sumCurPrice / b.sumBasePrice) * 100);
          tdPriceRatio.title = '比較日比％平均: ' + avgPriceRatioText + ' / 累計比: ' + cumRatioText + ' (' + b.priceRatioCount + '日分)';
        }
      } else {
        tdPriceRatio.textContent = '-';
        tdPriceRatio.className = 'text-right text-diff-neutral';
      }
      tr.appendChild(tdPriceRatio);

      tbody.appendChild(tr);
    });
  }

  function sanitizeFileBase(fileName) {
    if (!fileName) return 'sales';
    const stripped = fileName.replace(/\.[^/.]+$/, '');
    const sanitized = stripped.replace(/[^a-zA-Z0-9_\-\u3040-\u30FF\u4E00-\u9FFF]/g, '_').substring(0, 50);
    return sanitized || 'sales';
  }

  function setTextSafely(elementId, text) {
    const el = document.getElementById(elementId);
    if (el) {
      el.textContent = text;
    }
  }

  function showStatusMessage(message, type) {
    const statusEl = document.getElementById('status-message');
    if (!statusEl) return;

    statusEl.textContent = message;
    statusEl.className = 'status-banner status-' + (type || 'info');
    statusEl.classList.remove('hidden');

    if (type === 'success' || type === 'info') {
      setTimeout(function () {
        if (statusEl.textContent === message) {
          statusEl.classList.add('hidden');
        }
      }, 6000);
    }
  }

  /**
   * 全画面表示切り替え機能の初期化
   */
  function initFullscreen() {
    const fullscreenBtn = document.getElementById('btn-fullscreen');
    if (!fullscreenBtn) return;

    fullscreenBtn.addEventListener('click', function () {
      const isFullscreen = !!(document.fullscreenElement || document.webkitFullscreenElement);
      if (!isFullscreen) {
        const docEl = document.documentElement;
        if (docEl.requestFullscreen) {
          docEl.requestFullscreen().catch(function (err) {
            showStatusMessage('全画面表示への切り替えに失敗しました: ' + err.message, 'error');
          });
        } else if (docEl.webkitRequestFullscreen) {
          docEl.webkitRequestFullscreen();
        }
      } else {
        if (document.exitFullscreen) {
          document.exitFullscreen().catch(function (err) {
            showStatusMessage('全画面表示の解除に失敗しました: ' + err.message, 'error');
          });
        } else if (document.webkitExitFullscreen) {
          document.webkitExitFullscreen();
        }
      }
    });

    function handleFullscreenChange() {
      const isFs = !!(document.fullscreenElement || document.webkitFullscreenElement);
      if (isFs) {
        fullscreenBtn.setAttribute('title', '全画面表示を解除します');
        fullscreenBtn.setAttribute('aria-label', '全画面表示を解除');
        fullscreenBtn.setAttribute('aria-pressed', 'true');
      } else {
        fullscreenBtn.setAttribute('title', '全画面表示に切り替えます');
        fullscreenBtn.setAttribute('aria-label', '全画面表示に切り替え');
        fullscreenBtn.setAttribute('aria-pressed', 'false');
      }
    }

    document.addEventListener('fullscreenchange', handleFullscreenChange);
    document.addEventListener('webkitfullscreenchange', handleFullscreenChange);
  }

  /**
   * テーマ初期化 (localStorageのホワイトリスト読み込み)
   */
  function initTheme() {
    let savedTheme = 'dark';
    try {
      const stored = localStorage.getItem(THEME_STORAGE_KEY);
      // ホワイトリスト厳格検証
      if (stored === 'light' || stored === 'dark') {
        savedTheme = stored;
      }
    } catch (e) {
      // プライベートブラウズ等の例外時はデフォルト維持
      savedTheme = 'dark';
    }
    applyTheme(savedTheme, false);
  }

  /**
   * テーマ切り替え (トグル)
   */
  function toggleTheme() {
    const nextTheme = currentTheme === 'dark' ? 'light' : 'dark';
    applyTheme(nextTheme, true);
    try {
      localStorage.setItem(THEME_STORAGE_KEY, nextTheme);
    } catch (e) {
      // 保存不可環境でも画面動作は継続
    }
  }

  /**
   * テーマ適用とUI・グラフ同期
   * @param {'dark'|'light'} theme
   * @param {boolean} shouldRerenderChart
   */
  function applyTheme(theme, shouldRerenderChart) {
    currentTheme = theme === 'light' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', currentTheme);

    const themeBtn = document.getElementById('btn-theme-toggle');
    if (themeBtn) {
      if (currentTheme === 'light') {
        themeBtn.setAttribute('title', 'ダークモードに切り替えます');
        themeBtn.setAttribute('aria-label', 'ダークモードに切り替え');
        themeBtn.setAttribute('aria-pressed', 'true');
      } else {
        themeBtn.setAttribute('title', 'ライトモードに切り替えます');
        themeBtn.setAttribute('aria-label', 'ライトモードに切り替え');
        themeBtn.setAttribute('aria-pressed', 'false');
      }
    }

    const themeText = document.getElementById('theme-text');
    if (themeText) {
      themeText.textContent = currentTheme === 'dark' ? 'dark mode' : 'light mode';
    }

    // チャートが存在していればテーマ連動再描画
    if (shouldRerenderChart) {
      if (currentViewMode === 'kanban') {
        renderKanbanView();
      } else if (baseDataSet || compareDataSet) {
        updateDashboardView();
      }
    }
  }

})(window);
