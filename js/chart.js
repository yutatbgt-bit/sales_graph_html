/**
 * 3軸売上グラフ描画・対比エクスポートモジュール (Dark / Light Theme 完全連動)
 * セキュリティ方針:
 * - DOM直接挿入ではなくChart.jsのCanvasレンダリングAPIを利用
 * - XSS耐性、危険関数の不使用
 * - テーマ（ダーク/ライト）に応じた視認性・コントラストの自動最適化
 */
(function (global) {
  'use strict';

  let currentChartInstance = null;
  const datasetVisibility = {
    'base-sales': true,
    'cur-sales': true,
    'base-customers': true,
    'cur-customers': true,
    'base-price': true,
    'cur-price': true
  };

  /**
   * カスタム Interaction モード 'bottomIndex' の登録
   * 棒グラフの下側、縦軸の1メモリより下でのみホバー・ツールチップを表示し、
   * 1メモリより上ではホバーを出さないようにする。
   */
  function registerBottomIndexMode() {
    if (!global.Chart || !global.Chart.Interaction || !global.Chart.Interaction.modes) {
      return;
    }

    global.Chart.Interaction.modes.bottomIndex = function (chart, e, options, useFinalPosition) {
      if (!chart || !chart.scales) {
        return [];
      }

      // イベント座標をCanvas相対座標系で取得 (y=0が上端、下に行くほど数値が大きい)
      let cursorY = null;
      if (e && typeof e.y === 'number' && !isNaN(e.y)) {
        cursorY = e.y;
      } else if (e) {
        const nativeEvent = e.native || e;
        const canvas = chart.canvas;
        const rect = canvas ? canvas.getBoundingClientRect() : null;
        if (rect && nativeEvent && typeof nativeEvent.clientY === 'number') {
          cursorY = nativeEvent.clientY - rect.top;
        }
      }

      if (cursorY === null || isNaN(cursorY)) {
        return [];
      }

      // 表示中の主要Y軸（ySalesを最優先、非表示ならyCountまたはyPrice）を取得
      const scaleCandidates = [chart.scales.ySales, chart.scales.yCount, chart.scales.yPrice];
      let yScale = null;
      for (let sIdx = 0; sIdx < scaleCandidates.length; sIdx++) {
        const sc = scaleCandidates[sIdx];
        if (!sc) continue;
        const isVisible = typeof sc.isVisible === 'function'
          ? sc.isVisible()
          : (typeof sc._isVisible === 'function'
            ? sc._isVisible()
            : (sc.options ? sc.options.display !== false : true));
        if (isVisible) {
          yScale = sc;
          break;
        }
      }

      if (!yScale) {
        yScale = chart.scales.ySales || chart.scales.yCount || chart.scales.yPrice || null;
      }

      if (!yScale) {
        return [];
      }

      // 描画領域の上下端ピクセルを取得
      const chartBottom = (chart.chartArea && typeof chart.chartArea.bottom === 'number')
        ? chart.chartArea.bottom
        : (typeof yScale.bottom === 'number' ? yScale.bottom : 0);
      const chartTop = (chart.chartArea && typeof chart.chartArea.top === 'number')
        ? chart.chartArea.top
        : (typeof yScale.top === 'number' ? yScale.top : 0);

      // 縦軸の「1メモリ（第1目盛）」のピクセル位置を特定
      let oneTickY = null;
      if (Array.isArray(yScale.ticks) && yScale.ticks.length > 1) {
        let minPositiveTickIndex = -1;
        let minPositiveValue = Infinity;
        for (let k = 0; k < yScale.ticks.length; k++) {
          const val = Number(yScale.ticks[k].value);
          if (!isNaN(val) && val > 0 && val < minPositiveValue) {
            minPositiveValue = val;
            minPositiveTickIndex = k;
          }
        }

        if (minPositiveTickIndex !== -1 && typeof yScale.getPixelForTick === 'function') {
          oneTickY = yScale.getPixelForTick(minPositiveTickIndex);
        } else if (typeof yScale.getPixelForTick === 'function') {
          oneTickY = yScale.getPixelForTick(1);
        }
      }

      // フォールバック: ticksから取得できない場合は描画エリア下部15%を1メモリ領域とみなす
      if (oneTickY === null || isNaN(oneTickY)) {
        const height = chartBottom - chartTop;
        oneTickY = height > 0 ? (chartBottom - height * 0.15) : (chartBottom - 40);
      }

      // Canvas座標系では上方が0、下方が大きい数値。
      // oneTickY: 縦軸の1メモリ目盛線のYピクセル
      // 1メモリより上 (cursorY < oneTickY): ホバーを出さない
      // 描画エリア下端より大幅に下 (cursorY > chartBottom + 25): ホバーを出さない
      if (cursorY < oneTickY || cursorY > (chartBottom + 25)) {
        return [];
      }

      // 1メモリより下の場合は標準の index モード（X軸方向の全データセット）を適用
      if (typeof global.Chart.Interaction.modes.index === 'function') {
        return global.Chart.Interaction.modes.index(chart, e, options, useFinalPosition);
      }
      return [];
    };
  }

  registerBottomIndexMode();

  /**
   * 単体または対比の売上データをChart.jsで描画する
   * @param {HTMLCanvasElement} canvasElement
   * @param {Array<{Day: number, 客単価: number, 客数: number, 売上: number}>} currentData - 今期（比較データ）
   * @param {Array<{Day: number, 客単価: number, 客数: number, 売上: number}>} [baseData] - 昨年（基準データ、任意）
   */
  /**
   * 今期と昨年のデータを日付または同曜日ベースで対応付けたペア配列を生成
   * 【重要方針】
   * - 今期データ（curItem）は1日〜最大日数までスキップせず完全に固定表示
   * - 昨年データ（baseItem）のみが「同日」または「同曜日」の対比方式に応じて連動切り替え
   * @param {Array<{Day: number, 客単価: number, 客数: number, 売上: number, dayOfWeek?: number, weekday?: string}>} currentData - 今期
   * @param {Array<{Day: number, 客単価: number, 客数: number, 売上: number, dayOfWeek?: number, weekday?: string}>} [baseData] - 昨年
   * @param {'date'|'weekday'} mode - 対比モード
   * @returns {Array<{ day: number, curItem: object|null, baseItem: object|null, curLabel: string, baseLabel: string }>}
   */
  function buildComparisonPairs(currentData, baseData, mode) {
    const hasCurrent = Array.isArray(currentData) && currentData.length > 0;
    const hasBase = Array.isArray(baseData) && baseData.length > 0;

    let maxDay = 31;
    const daySet = new Set();
    if (hasCurrent) currentData.forEach(function (d) { daySet.add(d.Day); });
    if (hasBase) baseData.forEach(function (d) { daySet.add(d.Day); });
    if (daySet.size > 0) {
      maxDay = Math.max.apply(null, Array.from(daySet));
    }
    maxDay = Math.max(maxDay, 28);

    const currentMap = {};
    if (hasCurrent) {
      currentData.forEach(function (item) { currentMap[item.Day] = item; });
    }

    const baseMap = {};
    if (hasBase) {
      baseData.forEach(function (item) { baseMap[item.Day] = item; });
    }

    // 今期データの実績（売上>0 または 客数>0）が存在する最大営業日を特定
    let maxCurActiveDay = 0;
    if (hasCurrent) {
      currentData.forEach(function (item) {
        if ((item['売上'] || 0) > 0 || (item['客数'] || 0) > 0) {
          if (item.Day > maxCurActiveDay) {
            maxCurActiveDay = item.Day;
          }
        }
      });
    }

    // 表示日数は基準データまたは今期最大日数（月末まで）を原則とする
    let targetDisplayDays = maxDay;
    if (!hasBase && hasCurrent && maxCurActiveDay > 0) {
      // 基準データが無く今期のみの場合は、今期実績のある日までを描画
      targetDisplayDays = maxCurActiveDay;
    }

    // 今期の初日（Day 1）の曜日を確実に判定
    let curStartDow = null;
    if (currentMap[1] && currentMap[1].dayOfWeek !== null && currentMap[1].dayOfWeek !== undefined) {
      curStartDow = currentMap[1].dayOfWeek;
    } else if (hasCurrent && currentData.periodInfo && currentData.periodInfo.year && currentData.periodInfo.month) {
      const dt = new Date(currentData.periodInfo.year, currentData.periodInfo.month - 1, 1);
      if (!isNaN(dt.getTime())) {
        curStartDow = dt.getDay();
      }
    } else if (hasCurrent && currentData[0] && currentData[0].dayOfWeek !== null && currentData[0].dayOfWeek !== undefined) {
      const firstItem = currentData[0];
      const diffDays = firstItem.Day - 1;
      curStartDow = (firstItem.dayOfWeek - (diffDays % 7) + 7) % 7;
    }

    // 曜日対比の可否チェック (双方がdayOfWeekを持つか、または算出可能か)
    const canWeekday = mode === 'weekday' && hasCurrent && hasBase &&
      (curStartDow !== null || currentData.some(function (d) { return d.dayOfWeek !== null && d.dayOfWeek !== undefined; })) &&
      baseData.some(function (d) { return d.dayOfWeek !== null && d.dayOfWeek !== undefined; });

    const weekdayBaseMap = {};
    if (canWeekday) {
      // 【ユーザー指定の同曜日対比】
      // 「今月2026.09.01(火) に対比させる場合は 2025.09.02(火) に対比させ、一日ずれていくように同曜日で対比」
      // 開始日（Day 1）の曜日と一致する昨年の第1週の同曜日を探し、そのオフセットを維持して1日ずつスライド
      let baseStartDay = null;
      if (curStartDow !== null) {
        for (let bd = 1; bd <= 7; bd++) {
          const bItem = baseMap[bd];
          if (bItem && bItem.dayOfWeek === curStartDow) {
            baseStartDay = bd;
            break;
          }
        }
      }

      let baseMaxDay = 0;
      baseData.forEach(function (d) {
        if (d.Day > baseMaxDay) baseMaxDay = d.Day;
      });

      if (baseStartDay !== null) {
        const offset = baseStartDay - 1; // 1日同士のオフセット（例: 2026年9月1日(火) ⇔ 2025年9月2日(火) -> offset = +1）
        for (let d = 1; d <= maxDay; d++) {
          let targetBaseDay = d + offset;
          // 月末で昨年データがはみ出る場合 (例: offset = +1 で d = 30 のとき targetBaseDay = 31 > 30)
          // 昨年の初日 (Day 1) から順に割り当てることで、一ヶ月分の合計に昨年初日を含め、昨年最終日の空欄を解消
          if (baseMaxDay > 0 && targetBaseDay > baseMaxDay) {
            targetBaseDay = targetBaseDay - baseMaxDay;
          }
          weekdayBaseMap[d] = baseMap[targetBaseDay] || null;
        }
      } else {
        // フォールバック: 第N同曜日マッチング
        const baseByDow = { 0: [], 1: [], 2: [], 3: [], 4: [], 5: [], 6: [] };
        baseData.forEach(function (item) {
          if (item.dayOfWeek !== null && item.dayOfWeek !== undefined) {
            baseByDow[item.dayOfWeek].push(item);
          }
        });
        for (let w = 0; w <= 6; w++) {
          baseByDow[w].sort(function (a, b) { return a.Day - b.Day; });
        }
        const curDowCount = { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0 };
        for (let d = 1; d <= maxDay; d++) {
          const cItem = currentMap[d];
          const dow = (cItem && cItem.dayOfWeek !== null && cItem.dayOfWeek !== undefined)
            ? cItem.dayOfWeek
            : (curStartDow !== null ? (curStartDow + (d - 1)) % 7 : null);
          if (dow !== null) {
            const idx = curDowCount[dow] || 0;
            curDowCount[dow] = idx + 1;
            weekdayBaseMap[d] = (baseByDow[dow] && baseByDow[dow][idx]) || null;
          } else {
            weekdayBaseMap[d] = baseMap[d] || null;
          }
        }
      }

      // 安全ガード: 昨年の初日 (baseMap[1]) が未割り当てで、最終日の昨年データが空欄の場合に確実に割り当てる
      if (baseMap[1]) {
        let isFirstDayAssigned = false;
        for (let d = 1; d <= maxDay; d++) {
          if (weekdayBaseMap[d] && weekdayBaseMap[d].Day === 1) {
            isFirstDayAssigned = true;
            break;
          }
        }
        if (!isFirstDayAssigned) {
          for (let d = maxDay; d >= 1; d--) {
            if (!weekdayBaseMap[d]) {
              weekdayBaseMap[d] = baseMap[1];
              break;
            }
          }
        }
      }
    }

    const WEEKDAY_NAMES = ['日', '月', '火', '水', '木', '金', '土'];
    const pairs = [];
    for (let d = 1; d <= targetDisplayDays; d++) {
      // 今期データは常に d日 目をそのまま固定割り当て
      const curItem = currentMap[d] || null;
      // 昨年データのみが対比方式（同日 vs 同曜日）に応じて切り替わる
      const baseItem = canWeekday ? (weekdayBaseMap[d] || null) : (baseMap[d] || null);

      // 曜日文字列の安全な解決 (curItem が無くても日付から自動補完)
      let curWeekdayStr = '';
      if (curItem && curItem.weekday) {
        curWeekdayStr = '(' + curItem.weekday + ')';
      } else if (hasCurrent && currentData.periodInfo && currentData.periodInfo.year && currentData.periodInfo.month) {
        const dt = new Date(currentData.periodInfo.year, currentData.periodInfo.month - 1, d);
        if (!isNaN(dt.getTime())) {
          curWeekdayStr = '(' + WEEKDAY_NAMES[dt.getDay()] + ')';
        }
      } else if (curStartDow !== null) {
        const dow = (curStartDow + (d - 1)) % 7;
        curWeekdayStr = '(' + WEEKDAY_NAMES[dow] + ')';
      }

      const baseWeekdayStr = baseItem && baseItem.weekday ? '(' + baseItem.weekday + ')' : '';

      pairs.push({
        day: d,
        curItem: curItem,
        baseItem: baseItem,
        curLabel: d + '日' + curWeekdayStr,
        baseLabel: baseItem ? baseItem.Day + '日' + baseWeekdayStr : '-'
      });
    }

    return pairs;
  }

  /**
   * 単体または対比の売上データをChart.jsで描画する
   * @param {HTMLCanvasElement} canvasElement
   * @param {Array<{Day: number, 客単価: number, 客数: number, 売上: number}>} currentData - 今期（比較データ）
   * @param {Array<{Day: number, 客単価: number, 客数: number, 売上: number}>} [baseData] - 昨年（基準データ、任意）
   * @param {'date'|'weekday'} [comparisonMode='date'] - 対比方式
   */
  function renderSalesChart(canvasElement, currentData, baseData, comparisonMode) {
    if (!canvasElement || !(canvasElement instanceof HTMLCanvasElement)) {
      throw new Error('有効なCanvas要素が指定されていません。');
    }

    const hasCurrent = Array.isArray(currentData) && currentData.length > 0;
    const hasBase = Array.isArray(baseData) && baseData.length > 0;

    if (!hasCurrent && !hasBase) {
      throw new TypeError('描画対象のデータが存在しません。');
    }

    const mode = comparisonMode === 'weekday' ? 'weekday' : 'date';

    // カスタム Interaction モードが未登録の場合は確実に登録
    registerBottomIndexMode();

    // 既存インスタンスがあれば破棄
    if (currentChartInstance) {
      currentChartInstance.destroy();
      currentChartInstance = null;
    }

    // テーマ判定 (ライトモード / ダークモード)
    const isLight = document.documentElement.getAttribute('data-theme') === 'light';

    // 対比ペアの生成
    const pairs = buildComparisonPairs(currentData, baseData, mode);
    const labels = pairs.map(function (p) {
      if (mode === 'weekday' && p.baseItem) {
        return [p.curLabel, '[昨:' + p.baseLabel + ']'];
      }
      return p.curLabel;
    });

    // カラーパレット定義 (テーマ連動)
    // 今期 (強調・ビビッド)
    const colorSalesCur = isLight ? '#0284c7' : '#38bdf8';
    const colorSalesCurBg = isLight ? 'rgba(2, 132, 199, 0.65)' : 'rgba(56, 189, 248, 0.65)';
    const colorSalesCurHover = isLight ? 'rgba(2, 132, 199, 0.85)' : 'rgba(56, 189, 248, 0.85)';
    const colorCountCur = isLight ? '#059669' : '#34d399';
    const colorPriceCur = isLight ? '#b45309' : '#d4af37';

    // 昨年 (薄色・透過・点線)
    const colorSalesBase = isLight ? 'rgba(100, 116, 139, 0.65)' : 'rgba(148, 163, 184, 0.65)';
    const colorSalesBaseBg = isLight ? 'rgba(100, 116, 139, 0.2)' : 'rgba(148, 163, 184, 0.25)';
    const colorSalesBaseHover = isLight ? 'rgba(100, 116, 139, 0.4)' : 'rgba(148, 163, 184, 0.45)';
    const colorCountBase = isLight ? 'rgba(5, 150, 105, 0.45)' : 'rgba(52, 211, 153, 0.45)';
    const colorPriceBase = isLight ? 'rgba(180, 83, 9, 0.45)' : 'rgba(212, 175, 55, 0.45)';

    // 共通スタイル定義
    const pointBorderColor = isLight ? '#ffffff' : '#070d19';
    const gridColor = isLight ? 'rgba(0, 0, 0, 0.07)' : 'rgba(255, 255, 255, 0.06)';
    const tickTextColor = isLight ? '#64748b' : '#94a3b8';
    const legendTextColor = isLight ? '#0f172a' : '#f1f5f9';

    const datasets = [];

    // 1. 売上バー (棒グラフ)
    // 昨年売上
    if (hasBase) {
      const baseSales = pairs.map(function (p) {
        return p.baseItem ? Math.round(p.baseItem['売上'] / 1000) : (hasCurrent ? 0 : null);
      });
      const baseLabelName = mode === 'weekday' ? '昨年同曜日 売上 (千円)' : '昨年 売上 (千円)';
      datasets.push({
        type: 'bar',
        label: hasCurrent ? baseLabelName : '売上 (千円)',
        data: baseSales,
        backgroundColor: colorSalesBaseBg,
        borderColor: colorSalesBase,
        hoverBackgroundColor: colorSalesBaseHover,
        borderWidth: 1,
        borderRadius: 3,
        yAxisID: 'ySales',
        datasetKey: 'base-sales',
        metricType: 'sales',
        hidden: !datasetVisibility['base-sales'],
        order: 4,
        barPercentage: hasCurrent ? 0.85 : 0.65,
        categoryPercentage: 0.8
      });
    }

    // 今期売上
    if (hasCurrent) {
      const curSales = pairs.map(function (p) {
        return p.curItem ? Math.round(p.curItem['売上'] / 1000) : 0;
      });
      datasets.push({
        type: 'bar',
        label: hasBase ? '今期 売上 (千円)' : '売上 (千円)',
        data: curSales,
        backgroundColor: colorSalesCurBg,
        borderColor: colorSalesCur,
        hoverBackgroundColor: colorSalesCurHover,
        borderWidth: 1.5,
        borderRadius: 4,
        yAxisID: 'ySales',
        datasetKey: 'cur-sales',
        metricType: 'sales',
        hidden: !datasetVisibility['cur-sales'],
        order: 3,
        barPercentage: hasBase ? 0.85 : 0.65,
        categoryPercentage: 0.8
      });
    }

    // 2. 客数ライン (折れ線グラフ)
    // 昨年客数 (点線)
    if (hasBase) {
      const baseCounts = pairs.map(function (p) {
        return p.baseItem ? p.baseItem['客数'] : null;
      });
      const baseLabelName = mode === 'weekday' ? '昨年同曜日 客数 (人)' : '昨年 客数 (人)';
      datasets.push({
        type: 'line',
        label: hasCurrent ? baseLabelName : '客数 (人)',
        data: baseCounts,
        borderColor: colorCountBase,
        backgroundColor: colorCountBase,
        borderWidth: 1.5,
        borderDash: [5, 4],
        pointRadius: 2.5,
        pointHoverRadius: 5,
        pointBackgroundColor: colorCountBase,
        pointBorderColor: pointBorderColor,
        pointBorderWidth: 1.5,
        yAxisID: 'yCount',
        datasetKey: 'base-customers',
        metricType: 'customers',
        hidden: !datasetVisibility['base-customers'],
        order: 5,
        tension: 0.15,
        spanGaps: true
      });
    }

    // 今期客数 (実線)
    if (hasCurrent) {
      const curCounts = pairs.map(function (p) {
        return p.curItem ? p.curItem['客数'] : null;
      });
      datasets.push({
        type: 'line',
        label: hasBase ? '今期 客数 (人)' : '客数 (人)',
        data: curCounts,
        borderColor: colorCountCur,
        backgroundColor: colorCountCur,
        borderWidth: 2.8,
        pointRadius: 4.5,
        pointHoverRadius: 7.5,
        pointBackgroundColor: colorCountCur,
        pointBorderColor: pointBorderColor,
        pointBorderWidth: 2,
        yAxisID: 'yCount',
        datasetKey: 'cur-customers',
        metricType: 'customers',
        hidden: !datasetVisibility['cur-customers'],
        order: 2,
        tension: 0.15,
        spanGaps: true
      });
    }

    // 3. 客単価ライン (折れ線グラフ)
    // 昨年客単価 (点線)
    if (hasBase) {
      const basePrices = pairs.map(function (p) {
        return p.baseItem ? p.baseItem['客単価'] : null;
      });
      const baseLabelName = mode === 'weekday' ? '昨年同曜日 客単価 (円)' : '昨年 客単価 (円)';
      datasets.push({
        type: 'line',
        label: hasCurrent ? baseLabelName : '客単価 (円)',
        data: basePrices,
        borderColor: colorPriceBase,
        backgroundColor: colorPriceBase,
        borderWidth: 1.5,
        borderDash: [4, 4],
        pointStyle: 'rectRot',
        pointRadius: 3,
        pointHoverRadius: 5,
        pointBackgroundColor: colorPriceBase,
        pointBorderColor: pointBorderColor,
        pointBorderWidth: 1.5,
        yAxisID: 'yPrice',
        datasetKey: 'base-price',
        metricType: 'price',
        hidden: !datasetVisibility['base-price'],
        order: 6,
        tension: 0.15,
        spanGaps: true
      });
    }

    // 今期客単価 (実線)
    if (hasCurrent) {
      const curPrices = pairs.map(function (p) {
        return p.curItem ? p.curItem['客単価'] : null;
      });
      datasets.push({
        type: 'line',
        label: hasBase ? '今期 客単価 (円)' : '客単価 (円)',
        data: curPrices,
        borderColor: colorPriceCur,
        backgroundColor: colorPriceCur,
        borderWidth: 2.8,
        pointStyle: 'rectRot',
        pointRadius: 5.5,
        pointHoverRadius: 8.5,
        pointBackgroundColor: colorPriceCur,
        pointBorderColor: pointBorderColor,
        pointBorderWidth: 2,
        yAxisID: 'yPrice',
        datasetKey: 'cur-price',
        metricType: 'price',
        hidden: !datasetVisibility['cur-price'],
        order: 1,
        tension: 0.15,
        spanGaps: true
      });
    }

    const chartConfig = {
      type: 'bar',
      data: {
        labels: labels,
        datasets: datasets
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: {
          mode: 'bottomIndex',
          intersect: false
        },
        plugins: {
          title: {
            display: false
          },
          legend: {
            display: false // 指標チップが凡例を兼ねる (明滅アクティブ/非アクティブトグル)
          },
          tooltip: {
            backgroundColor: isLight ? 'rgba(255, 255, 255, 0.96)' : 'rgba(16, 28, 54, 0.95)',
            titleColor: isLight ? '#0f172a' : '#ffffff',
            bodyColor: isLight ? '#334155' : '#f1f5f9',
            borderColor: isLight ? '#cbd5e1' : 'rgba(255, 255, 255, 0.12)',
            borderWidth: 1,
            padding: 12,
            boxPadding: 6,
            usePointStyle: true,
            titleFont: { size: 13, weight: 'bold', family: "'Outfit', 'Inter', sans-serif" },
            bodyFont: { size: 12, family: "'Outfit', 'Inter', sans-serif" },
            callbacks: {
              label: function (context) {
                const label = context.dataset.label || '';
                const value = context.parsed.y;
                if (value === null || value === undefined || isNaN(value)) {
                  return null;
                }

                if (label.indexOf('売上') !== -1) {
                  return label + ': ' + Number(value).toLocaleString() + ' 千円';
                } else if (label.indexOf('客数') !== -1) {
                  return label + ': ' + Number(value).toLocaleString() + ' 人';
                } else if (label.indexOf('客単価') !== -1) {
                  return label + ': ' + Number(value).toLocaleString() + ' 円';
                }
                return label + ': ' + value;
              },
              afterBody: function (tooltipItems) {
                if (!hasCurrent || !hasBase || tooltipItems.length === 0) return [];
                const idx = tooltipItems[0].dataIndex;
                const pair = pairs[idx];
                if (!pair || !pair.curItem || !pair.baseItem) return [];

                const curSales = pair.curItem['売上'] || 0;
                const baseSales = pair.baseItem['売上'] || 0;
                const diffSales = curSales - baseSales;
                let ratioSalesText = '-';
                if (baseSales > 0) {
                  const ratioVal = (curSales / baseSales) * 100;
                  let rounded = Number(ratioVal.toFixed(1));
                  if (ratioVal < 100 && rounded >= 100) rounded = 99.9;
                  else if (ratioVal > 100 && rounded <= 100) rounded = 100.1;
                  ratioSalesText = rounded.toFixed(1) + '%';
                }

                const lines = ['----------------------------'];
                const sign = diffSales >= 0 ? '+' : '';
                if (mode === 'weekday') {
                  lines.push('対比: 今期 ' + pair.curLabel + ' ⇔ 昨年 ' + pair.baseLabel);
                }
                lines.push('前年比: ' + ratioSalesText + ' (差: ' + sign + Math.round(diffSales / 1000).toLocaleString() + ' 千円)');
                return lines;
              }
            }
          }
        },
        scales: {
          x: {
            grid: {
              display: false
            },
            ticks: {
              font: { size: 11, family: "'Outfit', 'Inter', sans-serif" },
              color: tickTextColor
            },
            title: {
              display: true,
              text: '日付 (日)',
              font: { size: 12, weight: '600' },
              color: tickTextColor
            }
          },
          // 左側Y軸: 売上 (千円)
          ySales: {
            type: 'linear',
            position: 'left',
            display: (datasetVisibility['base-sales'] || datasetVisibility['cur-sales']) ? 'auto' : false,
            beginAtZero: true,
            title: {
              display: true,
              text: '売上 (千円)',
              color: colorSalesCur,
              font: { size: 12, weight: '600' }
            },
            ticks: {
              color: colorSalesCur,
              font: { family: "'Outfit', sans-serif" },
              callback: function (val) {
                return Number(val).toLocaleString();
              }
            },
            grid: {
              color: gridColor,
              borderDash: [3, 3]
            }
          },
          // 右側第1Y軸: 客数 (人)
          yCount: {
            type: 'linear',
            position: 'right',
            display: (datasetVisibility['base-customers'] || datasetVisibility['cur-customers']) ? 'auto' : false,
            beginAtZero: true,
            title: {
              display: true,
              text: '客数 (人)',
              color: colorCountCur,
              font: { size: 12, weight: '600' }
            },
            ticks: {
              color: colorCountCur,
              font: { family: "'Outfit', sans-serif" },
              callback: function (val) {
                return Number(val).toLocaleString();
              }
            },
            grid: {
              drawOnChartArea: false
            }
          },
          // 右側第2Y軸: 客単価 (円)
          yPrice: {
            type: 'linear',
            position: 'right',
            display: (datasetVisibility['base-price'] || datasetVisibility['cur-price']) ? 'auto' : false,
            beginAtZero: true,
            title: {
              display: true,
              text: '客単価 (円)',
              color: colorPriceCur,
              font: { size: 12, weight: '600' }
            },
            ticks: {
              color: colorPriceCur,
              font: { family: "'Outfit', sans-serif" },
              callback: function (val) {
                return Number(val).toLocaleString();
              }
            },
            grid: {
              drawOnChartArea: false
            }
          }
        }
      }
    };

    currentChartInstance = new global.Chart(canvasElement, chartConfig);
    return currentChartInstance;
  }

  /**
   * A4印刷用PNG合成向けに、指定サイズのオフスクリーンCanvasへ白背景・ライト高コントラスト配色で
   * 3軸グラフを同期描画し、スナップショットCanvasを返す（画面上のチャート状態は変更しない）。
   * @param {number} width
   * @param {number} height
   * @param {Array|null} currentData 今期データ
   * @param {Array|null} baseData 昨年データ
   * @param {'date'|'weekday'} comparisonMode 対比方式
   * @returns {HTMLCanvasElement}
   */
  function renderMainForExport(width, height, currentData, baseData, comparisonMode) {
    const safeW = Math.max(300, Math.min(4096, Math.round(Number(width) || 2680)));
    const safeH = Math.max(200, Math.min(4096, Math.round(Number(height) || 1350)));

    const hasCurrent = Array.isArray(currentData) && currentData.length > 0;
    const hasBase = Array.isArray(baseData) && baseData.length > 0;
    if (!hasCurrent && !hasBase) {
      throw new Error('描画対象のデータが存在しません。');
    }

    const mode = comparisonMode === 'weekday' ? 'weekday' : 'date';
    const pairs = buildComparisonPairs(currentData, baseData, mode);
    const hasTwoLineX = mode === 'weekday' && pairs.some(function (p) { return Boolean(p.baseItem); });
    const labels = pairs.map(function (p) {
      if (mode === 'weekday' && p.baseItem) {
        const compactBase = String(p.baseLabel || '').replace(/日\(/, '(');
        return [p.curLabel, '昨:' + compactBase];
      }
      return p.curLabel;
    });

    const scaleFactor = Math.max(1.2, Math.min(2.4, safeW / 1360));

    // 印刷向け高コントラストライトパレット
    const colorSalesCur = '#0284c7';
    const colorSalesCurBg = 'rgba(2, 132, 199, 0.72)';
    const colorCountCur = '#059669';
    const colorPriceCur = '#b45309';

    const colorSalesBase = 'rgba(71, 85, 105, 0.80)';
    const colorSalesBaseBg = 'rgba(100, 116, 139, 0.28)';
    const colorCountBase = 'rgba(5, 150, 105, 0.62)';
    const colorPriceBase = 'rgba(180, 83, 9, 0.62)';

    const pointBorderColor = '#ffffff';
    const gridColor = 'rgba(15, 23, 42, 0.09)';
    const tickTextColor = '#334155';

    const datasets = [];

    if (hasBase) {
      const baseSales = pairs.map(function (p) {
        return p.baseItem ? Math.round(p.baseItem['売上'] / 1000) : (hasCurrent ? 0 : null);
      });
      const baseLabelName = mode === 'weekday' ? '昨年同曜日 売上 (千円)' : '昨年 売上 (千円)';
      datasets.push({
        type: 'bar',
        label: hasCurrent ? baseLabelName : '売上 (千円)',
        data: baseSales,
        backgroundColor: colorSalesBaseBg,
        borderColor: colorSalesBase,
        borderWidth: Math.max(1.5, Math.round(1.6 * (scaleFactor / 1.6))),
        borderRadius: Math.round(3 * scaleFactor),
        yAxisID: 'ySales',
        datasetKey: 'base-sales',
        metricType: 'sales',
        hidden: !datasetVisibility['base-sales'],
        order: 4,
        barPercentage: hasCurrent ? 0.86 : 0.66,
        categoryPercentage: 0.80
      });
    }

    if (hasCurrent) {
      const curSales = pairs.map(function (p) {
        return p.curItem ? Math.round(p.curItem['売上'] / 1000) : 0;
      });
      datasets.push({
        type: 'bar',
        label: hasBase ? '今期 売上 (千円)' : '売上 (千円)',
        data: curSales,
        backgroundColor: colorSalesCurBg,
        borderColor: colorSalesCur,
        borderWidth: Math.max(2, Math.round(2.2 * (scaleFactor / 1.6))),
        borderRadius: Math.round(4 * scaleFactor),
        yAxisID: 'ySales',
        datasetKey: 'cur-sales',
        metricType: 'sales',
        hidden: !datasetVisibility['cur-sales'],
        order: 3,
        barPercentage: hasBase ? 0.86 : 0.66,
        categoryPercentage: 0.80
      });
    }

    if (hasBase) {
      const baseCounts = pairs.map(function (p) {
        return p.baseItem ? p.baseItem['客数'] : null;
      });
      const baseLabelName = mode === 'weekday' ? '昨年同曜日 客数 (人)' : '昨年 客数 (人)';
      datasets.push({
        type: 'line',
        label: hasCurrent ? baseLabelName : '客数 (人)',
        data: baseCounts,
        borderColor: colorCountBase,
        backgroundColor: colorCountBase,
        borderWidth: 2.8,
        borderDash: [9, 7],
        pointRadius: 4.5,
        pointBackgroundColor: colorCountBase,
        pointBorderColor: pointBorderColor,
        pointBorderWidth: 2,
        yAxisID: 'yCount',
        datasetKey: 'base-customers',
        metricType: 'customers',
        hidden: !datasetVisibility['base-customers'],
        order: 5,
        tension: 0.15,
        spanGaps: true
      });
    }

    if (hasCurrent) {
      const curCounts = pairs.map(function (p) {
        return p.curItem ? p.curItem['客数'] : null;
      });
      datasets.push({
        type: 'line',
        label: hasBase ? '今期 客数 (人)' : '客数 (人)',
        data: curCounts,
        borderColor: colorCountCur,
        backgroundColor: colorCountCur,
        borderWidth: 4.8,
        pointRadius: 7.5,
        pointBackgroundColor: colorCountCur,
        pointBorderColor: pointBorderColor,
        pointBorderWidth: 3,
        yAxisID: 'yCount',
        datasetKey: 'cur-customers',
        metricType: 'customers',
        hidden: !datasetVisibility['cur-customers'],
        order: 2,
        tension: 0.15,
        spanGaps: true
      });
    }

    if (hasBase) {
      const basePrices = pairs.map(function (p) {
        return p.baseItem ? p.baseItem['客単価'] : null;
      });
      const baseLabelName = mode === 'weekday' ? '昨年同曜日 客単価 (円)' : '昨年 客単価 (円)';
      datasets.push({
        type: 'line',
        label: hasCurrent ? baseLabelName : '客単価 (円)',
        data: basePrices,
        borderColor: colorPriceBase,
        backgroundColor: colorPriceBase,
        borderWidth: 2.8,
        borderDash: [7, 7],
        pointStyle: 'rectRot',
        pointRadius: 5.2,
        pointBackgroundColor: colorPriceBase,
        pointBorderColor: pointBorderColor,
        pointBorderWidth: 2,
        yAxisID: 'yPrice',
        datasetKey: 'base-price',
        metricType: 'price',
        hidden: !datasetVisibility['base-price'],
        order: 6,
        tension: 0.15,
        spanGaps: true
      });
    }

    if (hasCurrent) {
      const curPrices = pairs.map(function (p) {
        return p.curItem ? p.curItem['客単価'] : null;
      });
      datasets.push({
        type: 'line',
        label: hasBase ? '今期 客単価 (円)' : '客単価 (円)',
        data: curPrices,
        borderColor: colorPriceCur,
        backgroundColor: colorPriceCur,
        borderWidth: 4.8,
        pointStyle: 'rectRot',
        pointRadius: 8.5,
        pointBackgroundColor: colorPriceCur,
        pointBorderColor: pointBorderColor,
        pointBorderWidth: 3,
        yAxisID: 'yPrice',
        datasetKey: 'cur-price',
        metricType: 'price',
        hidden: !datasetVisibility['cur-price'],
        order: 1,
        tension: 0.15,
        spanGaps: true
      });
    }

    const hasVisibleSales = datasets.some(function (d) { return d.metricType === 'sales' && !d.hidden; });
    const hasVisibleCustomers = datasets.some(function (d) { return d.metricType === 'customers' && !d.hidden; });
    const hasVisiblePrice = datasets.some(function (d) { return d.metricType === 'price' && !d.hidden; });

    const yTickSize = Math.round(11 * scaleFactor);
    const xTickSize = hasTwoLineX ? Math.round(6.6 * scaleFactor) : Math.round(7.8 * scaleFactor);
    const axisTitleSize = Math.round(12 * scaleFactor);

    const offCanvas = document.createElement('canvas');
    offCanvas.width = safeW;
    offCanvas.height = safeH;

    const snapshotCanvas = document.createElement('canvas');
    snapshotCanvas.width = safeW;
    snapshotCanvas.height = safeH;

    let tempChart = null;
    try {
      tempChart = new global.Chart(offCanvas, {
        type: 'bar',
        data: {
          labels: labels,
          datasets: datasets
        },
        options: {
          responsive: false,
          maintainAspectRatio: false,
          devicePixelRatio: 1,
          animation: false,
          events: [],
          layout: { padding: { top: 16, bottom: 4, left: 6, right: 6 } },
          plugins: {
            title: { display: false },
            legend: { display: false },
            tooltip: { enabled: false }
          },
          scales: {
            x: {
              grid: { display: false },
              ticks: {
                autoSkip: false,
                maxRotation: hasTwoLineX ? 0 : 0,
                minRotation: 0,
                font: { size: xTickSize, weight: '600', family: "'Outfit', 'Inter', sans-serif" },
                color: tickTextColor
              },
              title: {
                display: true,
                text: '日付 (日)',
                font: { size: axisTitleSize, weight: '700' },
                color: '#475569'
              }
            },
            ySales: {
              type: 'linear',
              position: 'left',
              display: hasVisibleSales ? 'auto' : false,
              beginAtZero: true,
              title: {
                display: true,
                text: '売上 (千円)',
                color: colorSalesCur,
                font: { size: axisTitleSize, weight: '700' }
              },
              ticks: {
                color: colorSalesCur,
                font: { size: yTickSize, weight: '600', family: "'Outfit', sans-serif" },
                callback: function (val) { return Number(val).toLocaleString(); }
              },
              grid: {
                color: gridColor,
                lineWidth: 1.4,
                borderDash: [4, 4]
              }
            },
            yCount: {
              type: 'linear',
              position: 'right',
              display: hasVisibleCustomers ? 'auto' : false,
              beginAtZero: true,
              title: {
                display: true,
                text: '客数 (人)',
                color: colorCountCur,
                font: { size: axisTitleSize, weight: '700' }
              },
              ticks: {
                color: colorCountCur,
                font: { size: yTickSize, weight: '600', family: "'Outfit', sans-serif" },
                callback: function (val) { return Number(val).toLocaleString(); }
              },
              grid: { drawOnChartArea: false }
            },
            yPrice: {
              type: 'linear',
              position: 'right',
              display: hasVisiblePrice ? 'auto' : false,
              beginAtZero: true,
              title: {
                display: true,
                text: '客単価 (円)',
                color: colorPriceCur,
                font: { size: axisTitleSize, weight: '700' }
              },
              ticks: {
                color: colorPriceCur,
                font: { size: yTickSize, weight: '600', family: "'Outfit', sans-serif" },
                callback: function (val) { return Number(val).toLocaleString(); }
              },
              grid: { drawOnChartArea: false }
            }
          }
        }
      });
      tempChart.draw();
      const snapCtx = snapshotCanvas.getContext('2d');
      snapCtx.fillStyle = '#ffffff';
      snapCtx.fillRect(0, 0, safeW, safeH);
      snapCtx.drawImage(offCanvas, 0, 0);
    } finally {
      if (tempChart) {
        try { tempChart.destroy(); } catch (e) {}
      }
    }

    return snapshotCanvas;
  }

  function getVisibilityMap() {
    return Object.assign({}, datasetVisibility);
  }

  /**
   * 現在のグラフをテーマに合わせた高解像度PNG画像としてダウンロードする
   * @param {string} fileName
   */
  function exportChartImage(fileName) {
    if (!currentChartInstance) {
      throw new Error('エクスポート対象のグラフが存在しません。');
    }

    const defaultName = fileName || 'sales_chart_' + new Date().toISOString().slice(0, 10) + '.png';
    const originalCanvas = currentChartInstance.canvas;
    const isLight = document.documentElement.getAttribute('data-theme') === 'light';

    // 背景を適用して高画質出力用の一時Canvasを作成
    const exportCanvas = document.createElement('canvas');
    exportCanvas.width = originalCanvas.width;
    exportCanvas.height = originalCanvas.height;
    const ctx = exportCanvas.getContext('2d');

    // テーマに沿った背景色で塗りつぶし (ダーク: #070d19, ライト: #ffffff)
    ctx.fillStyle = isLight ? '#ffffff' : '#070d19';
    ctx.fillRect(0, 0, exportCanvas.width, exportCanvas.height);
    ctx.drawImage(originalCanvas, 0, 0);

    exportCanvas.toBlob(function (blob) {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const downloadLink = document.createElement('a');
      downloadLink.href = url;
      downloadLink.download = defaultName;
      document.body.appendChild(downloadLink);
      downloadLink.click();
      document.body.removeChild(downloadLink);
      URL.revokeObjectURL(url);
    }, 'image/png', 1.0);
  }

  /**
   * 現在のグラフインスタンスを破棄する
   */

  /**
   * 個別データセット（修正前の全項目）の可視状態を切り替え、グラフを更新する
   * @param {string} datasetKey ('cur-sales', 'base-sales', etc.)
   * @returns {boolean} 新しい可視状態
   */
  function toggleDataset(datasetKey) {
    if (!Object.prototype.hasOwnProperty.call(datasetVisibility, datasetKey)) {
      return false;
    }
    datasetVisibility[datasetKey] = !datasetVisibility[datasetKey];
    if (currentChartInstance) {
      currentChartInstance.data.datasets.forEach(function (ds) {
        if (ds.datasetKey === datasetKey) {
          ds.hidden = !datasetVisibility[datasetKey];
        }
      });

      // 各Y軸の可視性連動（対応するデータセットがすべて非表示なら軸も非表示）
      const hasVisibleSales = currentChartInstance.data.datasets.some(function (d) {
        return d.metricType === 'sales' && !d.hidden;
      });
      const hasVisibleCustomers = currentChartInstance.data.datasets.some(function (d) {
        return d.metricType === 'customers' && !d.hidden;
      });
      const hasVisiblePrice = currentChartInstance.data.datasets.some(function (d) {
        return d.metricType === 'price' && !d.hidden;
      });

      if (currentChartInstance.options.scales.ySales) {
        currentChartInstance.options.scales.ySales.display = hasVisibleSales ? 'auto' : false;
      }
      if (currentChartInstance.options.scales.yCount) {
        currentChartInstance.options.scales.yCount.display = hasVisibleCustomers ? 'auto' : false;
      }
      if (currentChartInstance.options.scales.yPrice) {
        currentChartInstance.options.scales.yPrice.display = hasVisiblePrice ? 'auto' : false;
      }
      currentChartInstance.update();
    }
    return datasetVisibility[datasetKey];
  }

  function isDatasetActive(datasetKey) {
    return datasetVisibility[datasetKey] !== false;
  }

  /**
   * 現在のグラフの全データセット情報（修正前の全項目）を取得
   * @returns {Array<{ key: string, label: string, metricType: string, isBase: boolean, hidden: boolean }>}
   */
  function getDatasetsInfo() {
    if (!currentChartInstance || !currentChartInstance.data.datasets) return [];
    return currentChartInstance.data.datasets.map(function (ds) {
      return {
        key: ds.datasetKey,
        label: ds.label,
        metricType: ds.metricType,
        isBase: String(ds.datasetKey).indexOf('base-') === 0,
        hidden: Boolean(ds.hidden)
      };
    });
  }

  const kanbanChartInstances = [];

  function destroyKanbanCharts() {
    while (kanbanChartInstances.length > 0) {
      const chart = kanbanChartInstances.pop();
      if (chart && typeof chart.destroy === 'function') {
        chart.destroy();
      }
    }
  }

  /**
   * カンバンカード専用の3軸グラフ描画 (軽量・高速・スッキリした比較表示)
   * @param {HTMLCanvasElement} canvasElement
   * @param {Array} currentData - 今期データ
   * @param {Array} [baseData] - 昨年データ
   * @param {'date'|'weekday'} [comparisonMode='date']
   * @param {Function} [onClickCallback] - グラフ領域クリック時のコールバック
   * @returns {object|null} Chartインスタンス
   */
  function renderKanbanChart(canvasElement, currentData, baseData, comparisonMode, onClickCallback) {
    if (!canvasElement || !(canvasElement instanceof HTMLCanvasElement)) {
      return null;
    }

    const hasCurrent = Array.isArray(currentData) && currentData.length > 0;
    const hasBase = Array.isArray(baseData) && baseData.length > 0;
    if (!hasCurrent && !hasBase) {
      return null;
    }

    const mode = comparisonMode === 'weekday' ? 'weekday' : 'date';
    const isLight = document.documentElement.getAttribute('data-theme') === 'light';

    const pairs = buildComparisonPairs(currentData, baseData, mode);
    const labels = pairs.map(function (p) {
      return p.day + '日';
    });

    // カラーパレット定義 (テーマ連動)
    const colorSalesCur = isLight ? '#0284c7' : '#38bdf8';
    const colorSalesCurBg = isLight ? 'rgba(2, 132, 199, 0.65)' : 'rgba(56, 189, 248, 0.65)';
    const colorCountCur = isLight ? '#059669' : '#34d399';
    const colorPriceCur = isLight ? '#b45309' : '#d4af37';

    const colorSalesBase = isLight ? 'rgba(100, 116, 139, 0.6)' : 'rgba(148, 163, 184, 0.6)';
    const colorSalesBaseBg = isLight ? 'rgba(100, 116, 139, 0.2)' : 'rgba(148, 163, 184, 0.2)';
    const colorCountBase = isLight ? 'rgba(5, 150, 105, 0.45)' : 'rgba(52, 211, 153, 0.45)';
    const colorPriceBase = isLight ? 'rgba(180, 83, 9, 0.45)' : 'rgba(212, 175, 55, 0.45)';

    const pointBorderColor = isLight ? '#ffffff' : '#070d19';
    const gridColor = isLight ? 'rgba(0, 0, 0, 0.05)' : 'rgba(255, 255, 255, 0.04)';
    const tickTextColor = isLight ? '#64748b' : '#94a3b8';

    const datasets = [];

    // 1. 売上バー (千円)
    if (hasBase) {
      const baseSales = pairs.map(function (p) {
        return p.baseItem ? Math.round(p.baseItem['売上'] / 1000) : (hasCurrent ? 0 : null);
      });
      datasets.push({
        type: 'bar',
        label: '昨年 売上 (千円)',
        data: baseSales,
        backgroundColor: colorSalesBaseBg,
        borderColor: colorSalesBase,
        borderWidth: 1,
        borderRadius: 2,
        yAxisID: 'ySales',
        order: 4,
        barPercentage: hasCurrent ? 0.85 : 0.65,
        categoryPercentage: 0.8
      });
    }

    if (hasCurrent) {
      const curSales = pairs.map(function (p) {
        return p.curItem ? Math.round(p.curItem['売上'] / 1000) : 0;
      });
      datasets.push({
        type: 'bar',
        label: '今期 売上 (千円)',
        data: curSales,
        backgroundColor: colorSalesCurBg,
        borderColor: colorSalesCur,
        borderWidth: 1.2,
        borderRadius: 3,
        yAxisID: 'ySales',
        order: 3,
        barPercentage: hasBase ? 0.85 : 0.65,
        categoryPercentage: 0.8
      });
    }

    // 2. 客数 (人)
    if (hasBase) {
      const baseCounts = pairs.map(function (p) {
        return p.baseItem ? p.baseItem['客数'] : null;
      });
      datasets.push({
        type: 'line',
        label: '昨年 客数 (人)',
        data: baseCounts,
        borderColor: colorCountBase,
        backgroundColor: colorCountBase,
        borderWidth: 1.2,
        borderDash: [4, 3],
        pointRadius: 2,
        pointHoverRadius: 4,
        pointBackgroundColor: colorCountBase,
        pointBorderColor: pointBorderColor,
        pointBorderWidth: 1,
        yAxisID: 'yCount',
        order: 5,
        tension: 0.15,
        spanGaps: true
      });
    }

    if (hasCurrent) {
      const curCounts = pairs.map(function (p) {
        return p.curItem ? p.curItem['客数'] : null;
      });
      datasets.push({
        type: 'line',
        label: '今期 客数 (人)',
        data: curCounts,
        borderColor: colorCountCur,
        backgroundColor: colorCountCur,
        borderWidth: 2,
        pointRadius: 3,
        pointHoverRadius: 6,
        pointBackgroundColor: colorCountCur,
        pointBorderColor: pointBorderColor,
        pointBorderWidth: 1.5,
        yAxisID: 'yCount',
        order: 2,
        tension: 0.15,
        spanGaps: true
      });
    }

    // 3. 客単価 (円)
    if (hasBase) {
      const basePrices = pairs.map(function (p) {
        return p.baseItem ? p.baseItem['客単価'] : null;
      });
      datasets.push({
        type: 'line',
        label: '昨年 客単価 (円)',
        data: basePrices,
        borderColor: colorPriceBase,
        backgroundColor: colorPriceBase,
        borderWidth: 1.2,
        borderDash: [3, 3],
        pointStyle: 'rectRot',
        pointRadius: 2.5,
        pointHoverRadius: 4,
        pointBackgroundColor: colorPriceBase,
        pointBorderColor: pointBorderColor,
        pointBorderWidth: 1,
        yAxisID: 'yPrice',
        order: 6,
        tension: 0.15,
        spanGaps: true
      });
    }

    if (hasCurrent) {
      const curPrices = pairs.map(function (p) {
        return p.curItem ? p.curItem['客単価'] : null;
      });
      datasets.push({
        type: 'line',
        label: '今期 客単価 (円)',
        data: curPrices,
        borderColor: colorPriceCur,
        backgroundColor: colorPriceCur,
        borderWidth: 2,
        pointStyle: 'rectRot',
        pointRadius: 3.5,
        pointHoverRadius: 6,
        pointBackgroundColor: colorPriceCur,
        pointBorderColor: pointBorderColor,
        pointBorderWidth: 1.5,
        yAxisID: 'yPrice',
        order: 1,
        tension: 0.15,
        spanGaps: true
      });
    }

    const chartConfig = {
      type: 'bar',
      data: {
        labels: labels,
        datasets: datasets
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
        interaction: {
          mode: 'index',
          intersect: false
        },
        onClick: function () {
          if (typeof onClickCallback === 'function') {
            onClickCallback();
          }
        },
        plugins: {
          legend: {
            display: false
          },
          tooltip: {
            backgroundColor: isLight ? 'rgba(255, 255, 255, 0.96)' : 'rgba(10, 18, 36, 0.95)',
            titleColor: isLight ? '#0f172a' : '#f8fafc',
            bodyColor: isLight ? '#334155' : '#cbd5e1',
            borderColor: isLight ? 'rgba(0, 0, 0, 0.1)' : 'rgba(255, 255, 255, 0.12)',
            borderWidth: 1,
            padding: 8,
            boxPadding: 4,
            usePointStyle: true,
            callbacks: {
              title: function (items) {
                if (!items || items.length === 0) return '';
                const idx = items[0].dataIndex;
                const p = pairs[idx];
                if (!p) return '';
                if (mode === 'weekday' && p.baseItem) {
                  return p.curLabel + ' [昨: ' + p.baseLabel + ']';
                }
                return p.curLabel;
              },
              label: function (context) {
                const label = context.dataset.label || '';
                const val = context.parsed.y;
                if (val === null || val === undefined) return null;
                const formatted = Number(val).toLocaleString();
                return label + ': ' + formatted;
              }
            }
          }
        },
        scales: {
          x: {
            grid: { color: gridColor },
            ticks: {
              color: tickTextColor,
              font: { size: 10 },
              maxRotation: 0,
              autoSkip: true,
              maxTicksLimit: 16
            }
          },
          ySales: {
            type: 'linear',
            position: 'left',
            beginAtZero: true,
            grid: { color: gridColor },
            ticks: {
              color: colorSalesCur,
              font: { size: 9 },
              callback: function (v) { return Number(v).toLocaleString(); }
            },
            title: {
              display: true,
              text: '千円',
              color: colorSalesCur,
              font: { size: 9 }
            }
          },
          yCount: {
            type: 'linear',
            position: 'right',
            beginAtZero: true,
            grid: { drawOnChartArea: false },
            ticks: {
              color: colorCountCur,
              font: { size: 9 },
              callback: function (v) { return Number(v).toLocaleString(); }
            },
            title: {
              display: true,
              text: '人',
              color: colorCountCur,
              font: { size: 9 }
            }
          },
          yPrice: {
            type: 'linear',
            position: 'right',
            beginAtZero: true,
            grid: { drawOnChartArea: false },
            ticks: {
              color: colorPriceCur,
              font: { size: 9 },
              callback: function (v) { return Number(v).toLocaleString(); }
            },
            title: {
              display: true,
              text: '円',
              color: colorPriceCur,
              font: { size: 9 }
            }
          }
        }
      }
    };

    const ctx = canvasElement.getContext('2d');
    const newChart = new global.Chart(ctx, chartConfig);
    kanbanChartInstances.push(newChart);
    return newChart;
  }

  function destroyChart() {
    if (currentChartInstance) {
      currentChartInstance.destroy();
      currentChartInstance = null;
    }
  }

  global.SalesChart = {
    render: renderSalesChart,
    renderKanbanChart: renderKanbanChart,
    destroyKanbanCharts: destroyKanbanCharts,
    exportImage: exportChartImage,
    renderMainForExport: renderMainForExport,
    getVisibilityMap: getVisibilityMap,
    destroy: destroyChart,
    buildComparisonPairs: buildComparisonPairs,
    toggleDataset: toggleDataset,
    isDatasetActive: isDatasetActive,
    getDatasetsInfo: getDatasetsInfo
  };
})(window);
