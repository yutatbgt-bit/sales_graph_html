/**
 * export.js
 * 売上推移ダッシュボード A4印刷対応 2枚PNGエクスポーター（白背景・ライト高コントラスト固定）
 *
 * - 1枚目（A4横向き 2970×2100px / 254DPI / 余白10mm）:
 *   ヘッダー ＋ KPIグラフィックカード4枚（前年比・実績・差分バッジ・昨年値） ＋ 3軸推移グラフ
 * - 2枚目（A4縦向き 2100×2970px / 254DPI / 余白10mm）:
 *   ヘッダー ＋ 日別データ一覧（または曜日別分析）テーブル（横スクロール隠れ列を含む全12列・最大31日＋合計行を1枚に完全収録）
 *
 * セキュリティ・品質方針:
 * - DOM挿入・innerHTML・SVG foreignObject 等を一切使用せず純粋な Canvas 2D API のみで合成（XSS / Canvas Taint 耐性）
 * - すべての描画文字列から制御文字・Bidi制御文字を除去し最大長を制限
 * - リソース上限（最大行数・最大テキスト長）と非同期競合防止を徹底
 */
(function (global) {
  'use strict';

  const SalesChart = global.SalesChart;

  // A4 @ 10px/mm (254 DPI)
  const A4_LANDSCAPE_W = 2970;
  const A4_LANDSCAPE_H = 2100;
  const A4_PORTRAIT_W = 2100;
  const A4_PORTRAIT_H = 2970;
  const MARGIN_PX = 100; // 10mm 印刷セーフティマージン

  const MAX_DRAW_TEXT_LENGTH = 220;
  const MAX_EXPORT_ROWS = 45;
  const SECOND_DOWNLOAD_DELAY_MS = 260;
  const URL_REVOKE_DELAY_MS = 4000;

  const FONT_BASE = "'Inter', 'Hiragino Kaku Gothic ProN', 'Meiryo', sans-serif";
  const FONT_NUM = "'Outfit', 'Inter', 'Meiryo', sans-serif";

  const PALETTE = Object.freeze({
    pageBg: '#ffffff',
    cardBg: '#f8fafc',
    cardWhite: '#ffffff',
    border: '#cbd5e1',
    borderStrong: '#94a3b8',
    borderSubtle: '#e2e8f0',
    textMain: '#0f172a',
    textSub: '#334155',
    textMuted: '#64748b',
    textInactive: '#94a3b8',
    tableHeaderBg: '#f1f5f9',
    tableGroupDayBg: '#e2e8f0',
    tableGroupSalesBg: '#e0f2fe',
    tableGroupCountBg: '#d1fae5',
    tableGroupPriceBg: '#fef3c7',
    tableZebraBg: '#f8fafc',
    tableTotalBg: '#e2e8f0',
    sales: '#0284c7',
    customers: '#059669',
    price: '#b45309',
    days: '#7c3aed',
    upText: '#047857',
    upBg: '#ecfdf5',
    upBorder: '#6ee7b7',
    downText: '#be123c',
    downBg: '#fff1f2',
    downBorder: '#fda4af',
    neutralText: '#475569',
    neutralBg: '#f1f5f9',
    neutralBorder: '#cbd5e1',
    satText: '#0369a1',
    satBg: '#e0f2fe',
    satBorder: '#7dd3fc',
    sunText: '#be123c',
    sunBg: '#ffe4e6',
    sunBorder: '#fda4af'
  });

  /** 制御文字およびBidi制御文字を除去して最大長でスライス */
  function cleanText(value, maxLen) {
    const limit = Number.isInteger(maxLen) && maxLen > 0 ? maxLen : MAX_DRAW_TEXT_LENGTH;
    return String(value === null || value === undefined ? '' : value)
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u001F\u007F\u202A-\u202E\u2066-\u2069]/g, '')
      .slice(0, limit);
  }

  function withAlpha(hex, alpha) {
    const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''));
    if (!m) return 'rgba(2, 132, 199, ' + alpha + ')';
    const n = parseInt(m[1], 16);
    return 'rgba(' + ((n >> 16) & 255) + ', ' + ((n >> 8) & 255) + ', ' + (n & 255) + ', ' + alpha + ')';
  }

  function roundRectPath(ctx, x, y, w, h, r) {
    const radius = Math.max(0, Math.min(r, w / 2, h / 2));
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.arcTo(x + w, y, x + w, y + h, radius);
    ctx.arcTo(x + w, y + h, x, y + h, radius);
    ctx.arcTo(x, y + h, x, y, radius);
    ctx.arcTo(x, y, x + w, y, radius);
    ctx.closePath();
  }

  function fillRoundRect(ctx, x, y, w, h, r, fillStyle, strokeStyle, lineWidth) {
    roundRectPath(ctx, x, y, w, h, r);
    if (fillStyle) {
      ctx.fillStyle = fillStyle;
      ctx.fill();
    }
    if (strokeStyle) {
      ctx.strokeStyle = strokeStyle;
      ctx.lineWidth = lineWidth || 1.5;
      ctx.stroke();
    }
  }

  function drawFittedText(ctx, rawText, x, y, maxWidth, options) {
    const text = cleanText(rawText, options && options.maxChars);
    if (!text || maxWidth <= 4) return 0;
    const opts = options || {};
    const weight = opts.weight || '600';
    const family = opts.family || FONT_BASE;
    const minSize = opts.minSize || 11;
    let size = opts.size || 22;

    ctx.save();
    ctx.fillStyle = opts.color || PALETTE.textMain;
    ctx.textAlign = opts.align || 'left';
    ctx.textBaseline = opts.baseline || 'middle';

    ctx.font = weight + ' ' + size + 'px ' + family;
    let measured = ctx.measureText(text).width;
    while (measured > maxWidth && size > minSize) {
      size -= 1;
      ctx.font = weight + ' ' + size + 'px ' + family;
      measured = ctx.measureText(text).width;
    }

    ctx.fillText(text, x, y, maxWidth);
    ctx.restore();
    return Math.min(measured, maxWidth);
  }

  function drawBadge(ctx, rawText, x, y, maxW, style) {
    const text = cleanText(rawText, 60);
    if (!text) return 0;
    const st = style || {};
    const fontSize = st.fontSize || 18;
    const padX = st.padX || 12;
    const h = st.height || 30;

    ctx.save();
    ctx.font = (st.weight || '700') + ' ' + fontSize + 'px ' + (st.family || FONT_NUM);
    const textW = Math.min(ctx.measureText(text).width, Math.max(16, (maxW || 360) - padX * 2));
    const badgeW = textW + padX * 2;

    fillRoundRect(
      ctx,
      x,
      y - h / 2,
      badgeW,
      h,
      st.radius || 8,
      st.bg || PALETTE.neutralBg,
      st.border || PALETTE.neutralBorder,
      1.4
    );

    ctx.fillStyle = st.color || PALETTE.neutralText;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x + badgeW / 2, y + 0.5, textW + 2);
    ctx.restore();
    return badgeW;
  }

  function formatRatioText(ratioValue) {
    if (typeof ratioValue !== 'number' || !Number.isFinite(ratioValue)) return '-';
    let rounded = Number(ratioValue.toFixed(1));
    if (ratioValue < 100 && rounded >= 100) rounded = 99.9;
    else if (ratioValue > 100 && rounded <= 100) rounded = 100.1;
    return rounded.toFixed(1) + '%';
  }

  function summarizeData(dataList) {
    if (!Array.isArray(dataList) || dataList.length === 0) return null;
    let totalSales = 0;
    let totalCustomers = 0;
    let validDays = 0;
    dataList.forEach(function (item) {
      if (!item) return;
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

  function drawPageHeader(ctx, x, y, w, titleText, badges, subtitleText) {
    ctx.save();
    fillRoundRect(ctx, x, y + 2, 10, 86, 5, PALETTE.price, null, 0);

    let cursorX = x + 26;
    const titleY = y + 28;
    const titleW = drawFittedText(ctx, titleText, cursorX, titleY, w * 0.58, {
      size: 38,
      weight: '700',
      color: PALETTE.textMain
    });
    cursorX += titleW + 18;

    if (Array.isArray(badges)) {
      badges.forEach(function (b) {
        if (!b || !b.text) return;
        const bw = drawBadge(ctx, b.text, cursorX, titleY, 340, {
          fontSize: 19,
          height: 36,
          padX: 14,
          radius: 18,
          bg: b.bg || PALETTE.neutralBg,
          border: b.border || PALETTE.neutralBorder,
          color: b.color || PALETTE.textSub,
          family: FONT_BASE
        });
        cursorX += bw + 10;
      });
    }

    drawFittedText(ctx, subtitleText, x + 26, y + 73, w - 30, {
      size: 21,
      weight: '500',
      color: PALETTE.textSub
    });

    ctx.strokeStyle = PALETTE.border;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x, y + 100);
    ctx.lineTo(x + w, y + 100);
    ctx.stroke();
    ctx.restore();
  }

  // ===========================================================================
  // 1枚目: A4横向き (2970 × 2100 px) — KPIグラフィックカード4枚 ＋ 3軸推移グラフ
  // ===========================================================================

  function buildPage1Canvas(payload) {
    const canvas = document.createElement('canvas');
    canvas.width = A4_LANDSCAPE_W;
    canvas.height = A4_LANDSCAPE_H;
    const ctx = canvas.getContext('2d');

    ctx.fillStyle = PALETTE.pageBg;
    ctx.fillRect(0, 0, A4_LANDSCAPE_W, A4_LANDSCAPE_H);

    const compareData = payload.compareDataSet || null;
    const baseData = payload.baseDataSet || null;
    const hasCompare = Boolean(Array.isArray(compareData) && compareData.length > 0);
    const hasBase = Boolean(Array.isArray(baseData) && baseData.length > 0);
    if (!hasCompare && !hasBase) {
      throw new Error('出力対象のデータがありません。');
    }

    const mode = payload.comparisonMode === 'weekday' ? 'weekday' : 'date';
    const primaryData = hasCompare ? compareData : baseData;
    const secondaryData = hasCompare ? baseData : null;
    const pairs = Array.isArray(payload.pairs) && payload.pairs.length > 0
      ? payload.pairs
      : SalesChart.buildComparisonPairs(primaryData, secondaryData, mode);

    const contentX = MARGIN_PX;
    const contentY = MARGIN_PX;
    const contentW = A4_LANDSCAPE_W - MARGIN_PX * 2; // 2770

    // 1. ヘッダー
    const badges = [
      { text: '店舗: ' + (payload.currentProfile || '全店'), bg: '#eff6ff', border: '#93c5fd', color: '#1d4ed8' }
    ];
    if (hasCompare && hasBase) {
      badges.push({
        text: mode === 'weekday' ? '同曜日対比' : '同日対比',
        bg: '#fef3c7',
        border: '#fcd34d',
        color: '#92400e'
      });
    }

    let subText = '';
    if (hasCompare && hasBase) {
      subText = '今期(比較): ' + (payload.curPeriodText || '今期') + '   ／   基準(昨年): ' + (payload.basePeriodText || '昨年');
    } else if (hasCompare) {
      subText = '対象期間(今期): ' + (payload.curPeriodText || '今期');
    } else {
      subText = '対象期間(基準): ' + (payload.basePeriodText || '基準');
    }

    drawPageHeader(ctx, contentX, contentY - 6, contentW, '売上推移レポート', badges, subText);

    // 2. KPI 4枚カードグリッド (4列 × 1段) (Y: 214..470)
    const kpiY = contentY + 116;
    const colGap = 26;
    const cardW = Math.floor((contentW - colGap * 3) / 4); // 673
    const cardH = 250;

    const curSummary = summarizeData(hasCompare ? compareData : null);
    const baseSummary = summarizeData(hasBase ? baseData : null);
    const mainSum = curSummary || baseSummary;

    function drawCardShell(colIdx, accentColor, title) {
      const cx = contentX + colIdx * (cardW + colGap);
      fillRoundRect(ctx, cx, kpiY, cardW, cardH, 16, PALETTE.cardBg, PALETTE.border, 1.8);
      ctx.save();
      roundRectPath(ctx, cx, kpiY, cardW, cardH, 16);
      ctx.clip();
      ctx.fillStyle = accentColor;
      ctx.fillRect(cx, kpiY, 9, cardH);
      ctx.restore();

      drawFittedText(ctx, title, cx + 26, kpiY + 32, cardW - 44, {
        size: 20, weight: '700', color: PALETTE.textMuted
      });
      return cx;
    }

    if (curSummary && baseSummary) {
      let pairCurSales = 0;
      let pairBaseSales = 0;
      let pairCurCount = 0;
      let pairBaseCount = 0;

      pairs.forEach(function (p) {
        const c = p.curItem;
        const b = p.baseItem;
        const cSales = c ? (c['売上'] || 0) : 0;
        const cCount = c ? (c['客数'] || 0) : 0;
        if (cSales > 0 || cCount > 0) {
          pairCurSales += cSales;
          pairCurCount += cCount;
          if (b) {
            pairBaseSales += (b['売上'] || 0);
            pairBaseCount += (b['客数'] || 0);
          }
        }
      });

      const useSalesCur = pairCurSales > 0 ? pairCurSales : curSummary.totalSales;
      const useSalesBase = pairBaseSales;
      const useCountCur = pairCurCount > 0 ? pairCurCount : curSummary.totalCustomers;
      const useCountBase = pairBaseCount;
      const usePriceCur = useCountCur > 0 ? Math.round(useSalesCur / useCountCur) : curSummary.avgPrice;
      const usePriceBase = useCountBase > 0 ? Math.round(useSalesBase / useCountBase) : 0;
      const modeNote = (mode === 'weekday' ? '同曜日・同日数' : '同日・同日数') + ' (' + curSummary.validDays + '日分)';

      function drawComparisonKpi(colIdx, accentColor, title, displayCurVal, curVal, baseVal, unit, isCurrency) {
        const cx = drawCardShell(colIdx, accentColor, title);
        const innerW = cardW - 48;
        const actualFormatted = (isCurrency ? '¥' : '') + Math.round(displayCurVal || 0).toLocaleString() + (isCurrency ? '' : ' ' + unit);

        if (!baseVal || baseVal <= 0) {
          const pw = drawFittedText(ctx, '前年比', cx + 26, kpiY + 86, 90, { size: 22, weight: '700', color: PALETTE.textMuted });
          drawFittedText(ctx, '-', cx + 26 + pw + 12, kpiY + 84, innerW - pw - 20, { size: 46, weight: '700', family: FONT_NUM, color: PALETTE.textMain });
          drawFittedText(ctx, actualFormatted, cx + 26, kpiY + 148, innerW, { size: 28, weight: '700', family: FONT_NUM, color: PALETTE.textMain });
          drawFittedText(ctx, '前年実績なし', cx + 26, kpiY + 202, innerW, { size: 19, weight: '500', color: PALETTE.textMuted });
          return;
        }

        const diff = curVal - baseVal;
        const ratioNum = (curVal / baseVal) * 100;
        const ratioText = formatRatioText(ratioNum);
        const isUp = diff > 0;
        const isDown = diff < 0;
        const mainColor = isUp ? PALETTE.upText : (isDown ? PALETTE.downText : PALETTE.textMain);

        const pw = drawFittedText(ctx, '前年比', cx + 26, kpiY + 86, 90, {
          size: 21, weight: '700', color: PALETTE.textMuted
        });
        drawFittedText(ctx, ratioText, cx + 26 + pw + 12, kpiY + 83, innerW - pw - 16, {
          size: 48, weight: '700', family: FONT_NUM, color: mainColor
        });

        // 中段: 今期実績 ＋ 差分バッジ
        const actW = drawFittedText(ctx, actualFormatted, cx + 26, kpiY + 150, innerW * 0.62, {
          size: 27, weight: '700', family: FONT_NUM, color: PALETTE.textMain
        });
        const diffFormatted = (isCurrency ? '¥' : '') + Math.abs(Math.round(diff)).toLocaleString() + (isCurrency ? '' : ' ' + unit);
        const sign = diff >= 0 ? '+' : '▲';
        drawBadge(ctx, sign + diffFormatted, cx + 26 + actW + 12, kpiY + 150, innerW - actW - 14, {
          fontSize: 18,
          height: 30,
          padX: 11,
          radius: 7,
          bg: isUp ? PALETTE.upBg : (isDown ? PALETTE.downBg : PALETTE.neutralBg),
          border: isUp ? PALETTE.upBorder : (isDown ? PALETTE.downBorder : PALETTE.neutralBorder),
          color: isUp ? PALETTE.upText : (isDown ? PALETTE.downText : PALETTE.neutralText)
        });

        // 下段: 昨年実績 ＋ 同日数注記
        const baseFormatted = (isCurrency ? '¥' : '') + Math.round(baseVal).toLocaleString() + (isCurrency ? '' : ' ' + unit);
        drawFittedText(ctx, '昨年: ' + baseFormatted + ' [' + modeNote + ']', cx + 26, kpiY + 206, innerW, {
          size: 18, weight: '500', family: FONT_NUM, color: PALETTE.textSub
        });
      }

      drawComparisonKpi(0, PALETTE.sales, '合計売上高', mainSum.totalSales, useSalesCur, useSalesBase, '¥', true);
      drawComparisonKpi(1, PALETTE.customers, '総来客数', mainSum.totalCustomers, useCountCur, useCountBase, '人', false);
      drawComparisonKpi(2, PALETTE.price, '平均客単価', mainSum.avgPrice, usePriceCur, usePriceBase, '¥', true);

      // 4枚目: 営業日数 / 日平均売上
      const cx4 = drawCardShell(3, PALETTE.days, '営業日数 ／ 日平均売上');
      drawFittedText(ctx, '¥' + mainSum.avgDailySales.toLocaleString(), cx4 + 26, kpiY + 96, cardW - 48, {
        size: 46, weight: '700', family: FONT_NUM, color: PALETTE.textMain
      });
      const baseDailyAvg = (curSummary.validDays > 0 && useSalesBase > 0)
        ? Math.round(useSalesBase / curSummary.validDays)
        : 0;
      const daysSub = baseDailyAvg > 0
        ? (curSummary.validDays + ' 日分 (昨年日平均: ¥' + baseDailyAvg.toLocaleString() + ' / ' + formatRatioText((mainSum.avgDailySales / baseDailyAvg) * 100) + ')')
        : (mainSum.validDays + ' 日 / ' + mainSum.totalDays + ' 日');
      drawFittedText(ctx, daysSub, cx4 + 26, kpiY + 184, cardW - 48, {
        size: 19, weight: '600', family: FONT_NUM, color: PALETTE.textSub
      });
    } else if (mainSum) {
      const singleCards = [
        { color: PALETTE.sales, title: '合計売上高', val: '¥' + mainSum.totalSales.toLocaleString(), sub: '期間内の総売上実績' },
        { color: PALETTE.customers, title: '総来客数', val: mainSum.totalCustomers.toLocaleString() + ' 人', sub: '期間内の合計客数' },
        { color: PALETTE.price, title: '平均客単価', val: '¥' + mainSum.avgPrice.toLocaleString(), sub: '総売上 ÷ 総来客数' },
        { color: PALETTE.days, title: '営業日数 ／ 日平均売上', val: '¥' + mainSum.avgDailySales.toLocaleString(), sub: mainSum.validDays + ' 日 / ' + mainSum.totalDays + ' 日' }
      ];
      singleCards.forEach(function (sc, idx) {
        const cx = drawCardShell(idx, sc.color, sc.title);
        drawFittedText(ctx, sc.val, cx + 26, kpiY + 104, cardW - 48, {
          size: 46, weight: '700', family: FONT_NUM, color: PALETTE.textMain
        });
        drawFittedText(ctx, sc.sub, cx + 26, kpiY + 184, cardW - 48, {
          size: 20, weight: '500', color: PALETTE.textSub
        });
      });
    }

    // 3. メイン3軸推移グラフカード (Y: 492..2000, H: 1508)
    const chartCardY = kpiY + cardH + 26;
    const chartCardH = A4_LANDSCAPE_H - MARGIN_PX - chartCardY;
    fillRoundRect(ctx, contentX, chartCardY, contentW, chartCardH, 18, PALETTE.cardWhite, PALETTE.border, 2);

    const cardPadX = 28;
    const headerBaseY = chartCardY + 44;
    fillRoundRect(ctx, contentX + cardPadX, headerBaseY - 18, 6, 36, 3, PALETTE.price, null, 0);
    drawFittedText(
      ctx,
      payload.chartTitle || '日別 売上実績・客数・客単価推移',
      contentX + cardPadX + 18,
      headerBaseY,
      1320,
      { size: 26, weight: '700', color: PALETTE.textMain }
    );

    // 表示中データセットの凡例チップ描画
    const vis = SalesChart.getVisibilityMap ? SalesChart.getVisibilityMap() : {};
    const legendDefs = [];
    if (hasCompare && vis['cur-sales'] !== false) legendDefs.push({ label: hasBase ? '今期売上' : '売上', color: PALETTE.sales, style: 'bar' });
    if (hasBase && vis['base-sales'] !== false) legendDefs.push({ label: hasCompare ? '昨年売上' : '売上', color: '#475569', style: 'barBase' });
    if (hasCompare && vis['cur-customers'] !== false) legendDefs.push({ label: hasBase ? '今期客数' : '客数', color: PALETTE.customers, style: 'line' });
    if (hasBase && vis['base-customers'] !== false) legendDefs.push({ label: hasCompare ? '昨年客数' : '客数', color: PALETTE.customers, style: 'lineDash' });
    if (hasCompare && vis['cur-price'] !== false) legendDefs.push({ label: hasBase ? '今期単価' : '客単価', color: PALETTE.price, style: 'line' });
    if (hasBase && vis['base-price'] !== false) legendDefs.push({ label: hasCompare ? '昨年単価' : '客単価', color: PALETTE.price, style: 'lineDash' });

    let legRightX = contentX + contentW - cardPadX;
    for (let i = legendDefs.length - 1; i >= 0; i--) {
      const ld = legendDefs[i];
      ctx.font = '700 16px ' + FONT_BASE;
      const tw = ctx.measureText(ld.label).width;
      const pillW = tw + 44;
      const px = legRightX - pillW;
      fillRoundRect(ctx, px, headerBaseY - 17, pillW, 34, 17, withAlpha(ld.color, 0.08), withAlpha(ld.color, 0.36), 1.4);

      ctx.save();
      if (ld.style === 'bar' || ld.style === 'barBase') {
        fillRoundRect(
          ctx,
          px + 13,
          headerBaseY - 7,
          15,
          14,
          3,
          ld.style === 'barBase' ? 'rgba(100, 116, 139, 0.32)' : withAlpha(ld.color, 0.78),
          ld.color,
          1.5
        );
      } else {
        ctx.strokeStyle = ld.style === 'lineDash' ? withAlpha(ld.color, 0.72) : ld.color;
        ctx.lineWidth = ld.style === 'lineDash' ? 2.4 : 3.2;
        ctx.setLineDash(ld.style === 'lineDash' ? [4, 3] : []);
        ctx.beginPath();
        ctx.moveTo(px + 10, headerBaseY);
        ctx.lineTo(px + 30, headerBaseY);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      ctx.restore();

      drawFittedText(ctx, ld.label, px + 34, headerBaseY, tw + 6, {
        size: 16, weight: '700', color: ld.color
      });
      legRightX = px - 8;
    }

    const chartPlotX = contentX + cardPadX;
    const chartPlotY = chartCardY + 84;
    const chartPlotW = contentW - cardPadX * 2;
    const chartPlotH = chartCardH - 104;

    const chartSnapshot = SalesChart.renderMainForExport(chartPlotW, chartPlotH, primaryData, secondaryData, mode);
    ctx.drawImage(chartSnapshot, chartPlotX, chartPlotY, chartPlotW, chartPlotH);

    return canvas;
  }

  // ===========================================================================
  // 2枚目: A4縦向き (2100 × 2970 px) — 全12列・全行 日別推移 / 曜日別分析テーブル
  // ===========================================================================

  /** 日別データ一覧の行データ構築 (app.js の renderDataTable と完全同一基準) */
  function buildDailyTableModel(pairs) {
    let sumCurSales = 0;
    let sumBaseSales = 0;
    let sumCurCount = 0;
    let sumBaseCount = 0;

    pairs.forEach(function (pair) {
      const curItem = pair.curItem;
      const baseItem = pair.baseItem;
      const curSales = curItem ? (curItem['売上'] || 0) : 0;
      const baseSales = baseItem ? (baseItem['売上'] || 0) : 0;
      const curCount = curItem ? (curItem['客数'] || 0) : 0;
      const baseCount = baseItem ? (baseItem['客数'] || 0) : 0;

      if (curSales > 0 || curCount > 0) {
        sumCurSales += curSales;
        sumBaseSales += baseSales;
        sumCurCount += curCount;
        sumBaseCount += baseCount;
      }
    });

    const sumCurPrice = sumCurCount > 0 ? Math.round(sumCurSales / sumCurCount) : 0;
    const sumBasePrice = sumBaseCount > 0 ? Math.round(sumBaseSales / sumBaseCount) : 0;

    function makeRatioCell(cur, base) {
      if (cur > 0 && base > 0) {
        return { text: formatRatioText((cur / base) * 100), tone: cur >= base ? 'up' : 'down' };
      }
      return { text: '-', tone: 'neutral' };
    }

    function makeCountDiffCell(cur, base) {
      if (cur > 0 && base > 0) {
        const diff = cur - base;
        return { text: (diff > 0 ? '+' : '') + diff.toLocaleString() + ' 人', tone: diff >= 0 ? 'up' : 'down' };
      }
      return { text: '-', tone: 'neutral' };
    }

    function makePriceDiffCell(cur, base) {
      if (cur > 0 && base > 0) {
        const diff = cur - base;
        return { text: (diff > 0 ? '+¥' : (diff < 0 ? '-¥' : '¥')) + Math.abs(diff).toLocaleString(), tone: diff >= 0 ? 'up' : 'down' };
      }
      return { text: '-', tone: 'neutral' };
    }

    const totalRow = {
      firstText: '合計',
      badgeText: '',
      dow: null,
      inactive: false,
      cells: [
        { text: sumCurSales > 0 ? '¥' + sumCurSales.toLocaleString() : '-', tone: 'sales' },
        { text: sumBaseSales > 0 ? '¥' + sumBaseSales.toLocaleString() : '-', tone: 'muted' },
        makeRatioCell(sumCurSales, sumBaseSales),
        { text: sumCurCount > 0 ? sumCurCount.toLocaleString() + ' 人' : '-', tone: 'count' },
        { text: sumBaseCount > 0 ? sumBaseCount.toLocaleString() + ' 人' : '-', tone: 'muted' },
        makeCountDiffCell(sumCurCount, sumBaseCount),
        makeRatioCell(sumCurCount, sumBaseCount),
        { text: sumCurPrice > 0 ? '¥' + sumCurPrice.toLocaleString() : '-', tone: 'price' },
        { text: sumBasePrice > 0 ? '¥' + sumBasePrice.toLocaleString() : '-', tone: 'muted' },
        makePriceDiffCell(sumCurPrice, sumBasePrice),
        makeRatioCell(sumCurPrice, sumBasePrice)
      ]
    };

    const rows = pairs.slice(0, MAX_EXPORT_ROWS).map(function (pair) {
      const curItem = pair.curItem;
      const baseItem = pair.baseItem;
      const curSales = curItem ? (curItem['売上'] || 0) : 0;
      const baseSales = baseItem ? (baseItem['売上'] || 0) : 0;
      const curCount = curItem ? (curItem['客数'] || 0) : 0;
      const baseCount = baseItem ? (baseItem['客数'] || 0) : 0;
      const curPrice = curItem ? (curItem['客単価'] || 0) : 0;
      const basePrice = baseItem ? (baseItem['客単価'] || 0) : 0;

      const isInactive = curSales === 0 && baseSales === 0;
      let dow = curItem && typeof curItem.dayOfWeek === 'number' ? curItem.dayOfWeek : null;
      let wd = curItem && curItem.weekday ? curItem.weekday : '';
      if (!wd && pair.curLabel) {
        const m = String(pair.curLabel).match(/\(([日月火水木金土])\)/);
        if (m) {
          wd = m[1];
          const map = { '日': 0, '月': 1, '火': 2, '水': 3, '木': 4, '金': 5, '土': 6 };
          if (dow === null && map[wd] !== undefined) dow = map[wd];
        }
      }

      return {
        firstText: pair.day + '日',
        badgeText: wd,
        dow: dow,
        inactive: isInactive,
        cells: [
          { text: curItem && curSales > 0 ? '¥' + curSales.toLocaleString() : '-', tone: 'sales' },
          { text: baseItem && baseSales > 0 ? '¥' + baseSales.toLocaleString() : '-', tone: 'muted' },
          makeRatioCell(curSales, baseSales),
          { text: curCount > 0 ? curCount.toLocaleString() + ' 人' : '-', tone: 'count' },
          { text: baseCount > 0 ? baseCount.toLocaleString() + ' 人' : '-', tone: 'muted' },
          makeCountDiffCell(curCount, baseCount),
          makeRatioCell(curCount, baseCount),
          { text: curPrice > 0 ? '¥' + curPrice.toLocaleString() : '-', tone: 'price' },
          { text: basePrice > 0 ? '¥' + basePrice.toLocaleString() : '-', tone: 'muted' },
          makePriceDiffCell(curPrice, basePrice),
          makeRatioCell(curPrice, basePrice)
        ]
      };
    });

    return { firstHeader: '日付', totalRow: totalRow, rows: rows };
  }

  /** 曜日別分析の行データ構築 (app.js の renderWeekdayTable と完全同一基準) */
  function buildWeekdayTableModel(pairs) {
    const WEEKDAY_NAMES = ['日', '月', '火', '水', '木', '金', '土'];
    const DOW_MAP = { '日': 0, '月': 1, '火': 2, '水': 3, '木': 4, '金': 5, '土': 6 };

    function resolvePairDow(pair) {
      if (pair.curItem && typeof pair.curItem.dayOfWeek === 'number' && pair.curItem.dayOfWeek >= 0 && pair.curItem.dayOfWeek <= 6) {
        return pair.curItem.dayOfWeek;
      }
      if (pair.curLabel && typeof pair.curLabel === 'string') {
        const m = pair.curLabel.match(/\(([日月火水木金土])\)/);
        if (m && DOW_MAP[m[1]] !== undefined) return DOW_MAP[m[1]];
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

    const avgTotalCurPrice = totalCurPriceDays > 0
      ? Math.round(totalCurPrice / totalCurPriceDays)
      : (totalCurCount > 0 ? Math.round(totalCurSales / totalCurCount) : 0);
    const avgTotalBasePrice = totalBasePriceDays > 0
      ? Math.round(totalBasePrice / totalBasePriceDays)
      : (totalBaseCount > 0 ? Math.round(totalBaseSales / totalBaseCount) : 0);

    const totalRow = {
      firstText: totalActiveDays > 0 ? '合計 (' + totalActiveDays + '日)' : '合計',
      badgeText: '',
      dow: null,
      inactive: false,
      cells: [
        { text: totalCurSales > 0 ? '¥' + totalCurSales.toLocaleString() : '-', tone: 'sales' },
        { text: totalBaseSales > 0 ? '¥' + totalBaseSales.toLocaleString() : '-', tone: 'muted' },
        totalSalesRatioCount > 0
          ? { text: formatRatioText(totalSalesRatioSum / totalSalesRatioCount), tone: (totalSalesRatioSum / totalSalesRatioCount) >= 100 ? 'up' : 'down' }
          : { text: '-', tone: 'neutral' },
        { text: totalCurCount > 0 ? totalCurCount.toLocaleString() + ' 人' : '-', tone: 'count' },
        { text: totalBaseCount > 0 ? totalBaseCount.toLocaleString() + ' 人' : '-', tone: 'muted' },
        totalHasCountDiff
          ? { text: (totalCountDiff > 0 ? '+' : '') + totalCountDiff.toLocaleString() + ' 人', tone: totalCountDiff >= 0 ? 'up' : 'down' }
          : { text: '-', tone: 'neutral' },
        totalCountRatioCount > 0
          ? { text: formatRatioText(totalCountRatioSum / totalCountRatioCount), tone: (totalCountRatioSum / totalCountRatioCount) >= 100 ? 'up' : 'down' }
          : { text: '-', tone: 'neutral' },
        { text: avgTotalCurPrice > 0 ? '¥' + avgTotalCurPrice.toLocaleString() : '-', tone: 'price' },
        { text: avgTotalBasePrice > 0 ? '¥' + avgTotalBasePrice.toLocaleString() : '-', tone: 'muted' },
        totalHasPriceDiff
          ? { text: (totalPriceDiff > 0 ? '+¥' : (totalPriceDiff < 0 ? '-¥' : '¥')) + Math.abs(totalPriceDiff).toLocaleString(), tone: totalPriceDiff >= 0 ? 'up' : 'down' }
          : { text: '-', tone: 'neutral' },
        totalPriceRatioCount > 0
          ? { text: formatRatioText(totalPriceRatioSum / totalPriceRatioCount), tone: (totalPriceRatioSum / totalPriceRatioCount) >= 100 ? 'up' : 'down' }
          : { text: '-', tone: 'neutral' }
      ]
    };

    const rows = buckets.map(function (b) {
      const avgCurP = b.curPriceDays > 0
        ? Math.round(b.sumCurPrice / b.curPriceDays)
        : (b.sumCurCount > 0 ? Math.round(b.sumCurSales / b.sumCurCount) : 0);
      const avgBaseP = b.basePriceDays > 0
        ? Math.round(b.sumBasePrice / b.basePriceDays)
        : (b.sumBaseCount > 0 ? Math.round(b.sumBaseSales / b.sumBaseCount) : 0);

      return {
        firstText: b.activeDays > 0 ? '(' + b.activeDays + '日)' : '',
        badgeText: b.weekdayName + '曜日',
        isWeekdayPrimaryBadge: true,
        dow: b.dow,
        inactive: b.activeDays === 0,
        cells: [
          { text: b.sumCurSales > 0 ? '¥' + b.sumCurSales.toLocaleString() : '-', tone: 'sales' },
          { text: b.sumBaseSales > 0 ? '¥' + b.sumBaseSales.toLocaleString() : '-', tone: 'muted' },
          b.salesRatioCount > 0
            ? { text: formatRatioText(b.salesRatioSum / b.salesRatioCount), tone: (b.salesRatioSum / b.salesRatioCount) >= 100 ? 'up' : 'down' }
            : { text: '-', tone: 'neutral' },
          { text: b.sumCurCount > 0 ? b.sumCurCount.toLocaleString() + ' 人' : '-', tone: 'count' },
          { text: b.sumBaseCount > 0 ? b.sumBaseCount.toLocaleString() + ' 人' : '-', tone: 'muted' },
          b.hasCountDiff
            ? { text: (b.sumCountDiff > 0 ? '+' : '') + b.sumCountDiff.toLocaleString() + ' 人', tone: b.sumCountDiff >= 0 ? 'up' : 'down' }
            : { text: '-', tone: 'neutral' },
          b.countRatioCount > 0
            ? { text: formatRatioText(b.countRatioSum / b.countRatioCount), tone: (b.countRatioSum / b.countRatioCount) >= 100 ? 'up' : 'down' }
            : { text: '-', tone: 'neutral' },
          { text: avgCurP > 0 ? '¥' + avgCurP.toLocaleString() : '-', tone: 'price' },
          { text: avgBaseP > 0 ? '¥' + avgBaseP.toLocaleString() : '-', tone: 'muted' },
          b.hasPriceDiff
            ? { text: (b.sumPriceDiff > 0 ? '+¥' : (b.sumPriceDiff < 0 ? '-¥' : '¥')) + Math.abs(b.sumPriceDiff).toLocaleString(), tone: b.sumPriceDiff >= 0 ? 'up' : 'down' }
            : { text: '-', tone: 'neutral' },
          b.priceRatioCount > 0
            ? { text: formatRatioText(b.priceRatioSum / b.priceRatioCount), tone: (b.priceRatioSum / b.priceRatioCount) >= 100 ? 'up' : 'down' }
            : { text: '-', tone: 'neutral' }
        ]
      };
    });

    return { firstHeader: '曜日', totalRow: totalRow, rows: rows };
  }

  function buildPage2Canvas(payload) {
    const canvas = document.createElement('canvas');
    canvas.width = A4_PORTRAIT_W;
    canvas.height = A4_PORTRAIT_H;
    const ctx = canvas.getContext('2d');

    ctx.fillStyle = PALETTE.pageBg;
    ctx.fillRect(0, 0, A4_PORTRAIT_W, A4_PORTRAIT_H);

    const compareData = payload.compareDataSet || null;
    const baseData = payload.baseDataSet || null;
    const hasCompare = Boolean(Array.isArray(compareData) && compareData.length > 0);
    const hasBase = Boolean(Array.isArray(baseData) && baseData.length > 0);
    if (!hasCompare && !hasBase) {
      throw new Error('テーブル出力対象のデータがありません。');
    }

    const mode = payload.comparisonMode === 'weekday' ? 'weekday' : 'date';
    const isWeekdayTab = payload.tableTab === 'weekday';
    const primaryData = hasCompare ? compareData : baseData;
    const secondaryData = hasCompare ? baseData : null;
    const pairs = Array.isArray(payload.pairs) && payload.pairs.length > 0
      ? payload.pairs
      : SalesChart.buildComparisonPairs(primaryData, secondaryData, mode);

    const contentX = MARGIN_PX;
    const contentY = MARGIN_PX;
    const contentW = A4_PORTRAIT_W - MARGIN_PX * 2; // 1900
    const contentH = A4_PORTRAIT_H - MARGIN_PX * 2; // 2770

    // 1. ヘッダー
    const baseTableTitle = isWeekdayTab ? '曜日別分析データ一覧' : '日別売上推移データ一覧';
    const badges = [
      { text: '店舗: ' + (payload.currentProfile || '全店'), bg: '#eff6ff', border: '#93c5fd', color: '#1d4ed8' }
    ];
    if (hasCompare && hasBase) {
      badges.push({
        text: mode === 'weekday' ? '同曜日対比' : '同日対比',
        bg: '#fef3c7',
        border: '#fcd34d',
        color: '#92400e'
      });
    }

    let subText = '';
    if (hasCompare && hasBase) {
      subText = '今期(比較): ' + (payload.curPeriodText || '今期') + '   ／   基準(昨年): ' + (payload.basePeriodText || '昨年');
    } else if (hasCompare) {
      subText = '対象期間(今期): ' + (payload.curPeriodText || '今期');
    } else {
      subText = '対象期間(基準): ' + (payload.basePeriodText || '基準');
    }

    drawPageHeader(ctx, contentX, contentY - 6, contentW, baseTableTitle, badges, subText);

    // 2. 全12列の列幅配分（合計 1900px で横スクロール隠れ列ゼロ）
    const model = isWeekdayTab ? buildWeekdayTableModel(pairs) : buildDailyTableModel(pairs);
    const colDefs = [
      { label: model.firstHeader, w: 146, group: 'day', align: 'center' },
      { label: '今期売上 (円)', w: 182, group: 'sales', align: 'right' },
      { label: '昨年売上 (円)', w: 182, group: 'sales', align: 'right' },
      { label: '売上前年比', w: 138, group: 'sales', align: 'right' },
      { label: '今期客数 (人)', w: 154, group: 'count', align: 'right' },
      { label: '昨年客数 (人)', w: 154, group: 'count', align: 'right' },
      { label: '客数差分 (人)', w: 152, group: 'count', align: 'right' },
      { label: '客数前年比', w: 138, group: 'count', align: 'right' },
      { label: '今期単価 (円)', w: 164, group: 'price', align: 'right' },
      { label: '昨年単価 (円)', w: 164, group: 'price', align: 'right' },
      { label: '単価差分 (円)', w: 164, group: 'price', align: 'right' },
      { label: '客単価前年比', w: 162, group: 'price', align: 'right' }
    ];

    const colXs = [];
    let accX = contentX;
    colDefs.forEach(function (c) {
      colXs.push(accX);
      accX += c.w;
    });

    // 3. 行高計算（最大31日＋合計行がA4縦1枚に余裕で収まる動的フィット）
    const tableTopY = contentY + 114;
    const footerNoteH = 42;
    const maxTableH = contentH - 114 - footerNoteH; // 2614
    const groupBarH = 44;
    const headerRowH = 62;
    const rowCount = Math.max(1, model.rows.length);

    const availRowsH = maxTableH - groupBarH - headerRowH;
    const idealRowH = Math.floor(availRowsH / (rowCount + 1.18));
    const rowH = Math.max(44, Math.min(104, idealRowH));
    const totalRowH = Math.min(114, Math.round(rowH * 1.15));
    const actualTableH = groupBarH + headerRowH + totalRowH + rowH * rowCount;

    const cellFontSize = Math.min(23, Math.max(17, Math.round(rowH * 0.30)));
    const headerFontSize = 19;
    const cellPadX = 12;

    fillRoundRect(ctx, contentX, tableTopY, contentW, actualTableH, 12, PALETTE.cardWhite, PALETTE.borderStrong, 2);

    ctx.save();
    roundRectPath(ctx, contentX, tableTopY, contentW, actualTableH, 12);
    ctx.clip();

    // 4. グループ見出し帯
    const groups = [
      { key: 'day', label: model.firstHeader, x: colXs[0], w: colDefs[0].w, bg: PALETTE.tableGroupDayBg, color: PALETTE.textMain },
      { key: 'sales', label: '売上実績・前年比', x: colXs[1], w: colDefs[1].w + colDefs[2].w + colDefs[3].w, bg: PALETTE.tableGroupSalesBg, color: '#0369a1' },
      { key: 'count', label: '来客数実績・前年比', x: colXs[4], w: colDefs[4].w + colDefs[5].w + colDefs[6].w + colDefs[7].w, bg: PALETTE.tableGroupCountBg, color: '#047857' },
      { key: 'price', label: '客単価実績・前年比', x: colXs[8], w: colDefs[8].w + colDefs[9].w + colDefs[10].w + colDefs[11].w, bg: PALETTE.tableGroupPriceBg, color: '#92400e' }
    ];

    groups.forEach(function (g) {
      ctx.fillStyle = g.bg;
      ctx.fillRect(g.x, tableTopY, g.w, groupBarH);
      drawFittedText(ctx, g.label, g.x + g.w / 2, tableTopY + groupBarH / 2 + 1, g.w - 14, {
        size: 19, weight: '700', color: g.color, align: 'center'
      });
    });

    // 5. 列見出し行
    const headerY = tableTopY + groupBarH;
    ctx.fillStyle = PALETTE.tableHeaderBg;
    ctx.fillRect(contentX, headerY, contentW, headerRowH);

    colDefs.forEach(function (col, idx) {
      const cx = colXs[idx];
      drawFittedText(
        ctx,
        col.label,
        col.align === 'center' ? (cx + col.w / 2) : (cx + col.w - cellPadX),
        headerY + headerRowH / 2,
        col.w - cellPadX * 1.6,
        { size: headerFontSize, weight: '700', color: PALETTE.textSub, align: col.align }
      );
    });

    ctx.strokeStyle = PALETTE.borderStrong;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(contentX, headerY);
    ctx.lineTo(contentX + contentW, headerY);
    ctx.moveTo(contentX, headerY + headerRowH);
    ctx.lineTo(contentX + contentW, headerY + headerRowH);
    ctx.stroke();

    function resolveCellColorAndWeight(tone, isTotal, isInactive) {
      if (isInactive) return { color: PALETTE.textInactive, weight: '500' };
      switch (tone) {
        case 'sales':
          return { color: PALETTE.sales, weight: '700' };
        case 'count':
          return { color: PALETTE.customers, weight: isTotal ? '700' : '600' };
        case 'price':
          return { color: PALETTE.price, weight: isTotal ? '700' : '600' };
        case 'up':
          return { color: PALETTE.upText, weight: '700' };
        case 'down':
          return { color: PALETTE.downText, weight: '700' };
        case 'muted':
          return { color: PALETTE.textSub, weight: isTotal ? '700' : '500' };
        default:
          return { color: PALETTE.textMuted, weight: isTotal ? '700' : '500' };
      }
    }

    function drawTableRow(rowObj, ry, rh, isTotal, isOddRow) {
      if (isTotal) {
        ctx.fillStyle = PALETTE.tableTotalBg;
        ctx.fillRect(contentX, ry, contentW, rh);
      } else if (isOddRow) {
        ctx.fillStyle = PALETTE.tableZebraBg;
        ctx.fillRect(contentX, ry, contentW, rh);
      }

      const midY = ry + rh / 2;
      const c0x = colXs[0];
      const c0w = colDefs[0].w;
      const fSize = isTotal ? cellFontSize + 1 : cellFontSize;

      // 第1列: 日付+曜日バッジ または 曜日バッジ+日数
      if (rowObj.badgeText) {
        const isSat = rowObj.dow === 6;
        const isSun = rowObj.dow === 0;
        const bBg = isSat ? PALETTE.satBg : (isSun ? PALETTE.sunBg : PALETTE.neutralBg);
        const bBorder = isSat ? PALETTE.satBorder : (isSun ? PALETTE.sunBorder : PALETTE.neutralBorder);
        const bColor = isSat ? PALETTE.satText : (isSun ? PALETTE.sunText : PALETTE.textSub);

        if (rowObj.isWeekdayPrimaryBadge) {
          const bw = drawBadge(ctx, rowObj.badgeText, c0x + 12, midY, c0w - 58, {
            fontSize: Math.max(15, fSize - 3),
            height: Math.min(32, rh * 0.56),
            padX: 9,
            radius: 7,
            bg: bBg,
            border: bBorder,
            color: bColor,
            family: FONT_BASE
          });
          if (rowObj.firstText) {
            drawFittedText(ctx, rowObj.firstText, c0x + 12 + bw + 6, midY, c0w - bw - 22, {
              size: Math.max(14, fSize - 4),
              weight: '600',
              family: FONT_NUM,
              color: rowObj.inactive ? PALETTE.textInactive : PALETTE.textMuted
            });
          }
        } else {
          drawFittedText(ctx, rowObj.firstText, c0x + c0w * 0.36, midY, c0w * 0.56, {
            size: fSize,
            weight: '700',
            family: FONT_NUM,
            color: rowObj.inactive ? PALETTE.textInactive : PALETTE.textMain,
            align: 'center'
          });
          drawBadge(ctx, rowObj.badgeText, c0x + c0w * 0.64, midY, 44, {
            fontSize: Math.max(14, fSize - 5),
            height: Math.min(28, rh * 0.56),
            padX: 7,
            radius: 6,
            bg: bBg,
            border: bBorder,
            color: bColor,
            family: FONT_BASE
          });
        }
      } else {
        drawFittedText(ctx, rowObj.firstText, c0x + c0w / 2, midY, c0w - 14, {
          size: fSize,
          weight: isTotal ? '700' : '600',
          color: rowObj.inactive ? PALETTE.textInactive : PALETTE.textMain,
          align: 'center'
        });
      }

      // 第2〜12列
      rowObj.cells.forEach(function (cell, idx) {
        const colIdx = idx + 1;
        const cx = colXs[colIdx];
        const cw = colDefs[colIdx].w;
        const style = resolveCellColorAndWeight(cell.tone, isTotal, rowObj.inactive);

        drawFittedText(ctx, cell.text, cx + cw - cellPadX, midY, cw - cellPadX * 1.7, {
          size: fSize,
          weight: style.weight,
          family: FONT_NUM,
          color: style.color,
          align: 'right'
        });
      });

      // 行下罫線
      ctx.strokeStyle = isTotal ? PALETTE.borderStrong : PALETTE.borderSubtle;
      ctx.lineWidth = isTotal ? 2.4 : 1.1;
      ctx.beginPath();
      ctx.moveTo(contentX, ry + rh);
      ctx.lineTo(contentX + contentW, ry + rh);
      ctx.stroke();
    }

    // 6. 上段合計行描画
    const totalRowY = headerY + headerRowH;
    drawTableRow(model.totalRow, totalRowY, totalRowH, true, false);

    // 7. 各データ行描画
    const bodyStartY = totalRowY + totalRowH;
    model.rows.forEach(function (r, idx) {
      drawTableRow(r, bodyStartY + idx * rowH, rowH, false, idx % 2 === 1);
    });

    // 8. 縦罫線（列境界およびグループ境界の太罫線）
    for (let i = 1; i < colDefs.length; i++) {
      const isGroupBoundary = colDefs[i - 1].group !== colDefs[i].group;
      ctx.strokeStyle = isGroupBoundary ? PALETTE.borderStrong : PALETTE.borderSubtle;
      ctx.lineWidth = isGroupBoundary ? 2.2 : 1.1;
      ctx.beginPath();
      ctx.moveTo(colXs[i], isGroupBoundary ? tableTopY : headerY);
      ctx.lineTo(colXs[i], tableTopY + actualTableH);
      ctx.stroke();
    }

    ctx.restore();

    // 下部注記
    const noteY = tableTopY + actualTableH + 25;
    const noteStr = isWeekdayTab
      ? '※曜日別分析は今期実績がある営業日を対象とし、売上・客数は各曜日の累計、単価および前年比％は日別平均値を表示しています。'
      : '※合計行は今期に売上または客数実績がある営業日（過日）のみを集計対象とし、同日数の昨年実績と対比しています。';
    drawFittedText(ctx, noteStr, contentX + 4, noteY, contentW - 8, {
      size: 17, weight: '500', color: PALETTE.textMuted
    });

    return canvas;
  }

  // ===========================================================================
  // Blob 変換・安全な2ファイル連続ダウンロード
  // ===========================================================================

  function canvasToBlob(canvas) {
    return new Promise(function (resolve, reject) {
      try {
        canvas.toBlob(function (blob) {
          if (!blob) {
            reject(new Error('PNG画像データの生成に失敗しました。'));
            return;
          }
          resolve(blob);
        }, 'image/png', 1.0);
      } catch (err) {
        reject(err);
      }
    });
  }

  function triggerBlobDownload(blob, safeFileName) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = safeFileName;
    link.rel = 'noopener noreferrer';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(function () {
      try { URL.revokeObjectURL(url); } catch (e) {}
    }, URL_REVOKE_DELAY_MS);
  }

  function delay(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  /**
   * 1枚目（A4横：KPIカード＋3軸グラフ）と2枚目（A4縦：全12列推移表）を生成し連続保存する
   * @param {object} payload
   * @returns {Promise<{ chartFileName: string, tableFileName: string }>}
   */
  async function exportA4ReportPages(payload) {
    if (!payload || (!payload.compareDataSet && !payload.baseDataSet)) {
      throw new Error('エクスポートするデータがありません。');
    }

    const page1Canvas = buildPage1Canvas(payload);
    const page2Canvas = buildPage2Canvas(payload);

    const blobs = await Promise.all([
      canvasToBlob(page1Canvas),
      canvasToBlob(page2Canvas)
    ]);

    const baseName = cleanText(payload.baseFileName || '売上推移', 80)
      .replace(/\.png$/i, '');
    const tableSuffix = payload.tableTab === 'weekday' ? '_2_曜日別分析表.png' : '_2_日別推移表.png';
    const chartFileName = baseName + '_1_グラフ.png';
    const tableFileName = baseName + tableSuffix;

    triggerBlobDownload(blobs[0], chartFileName);
    await delay(SECOND_DOWNLOAD_DELAY_MS);
    triggerBlobDownload(blobs[1], tableFileName);

    return { chartFileName: chartFileName, tableFileName: tableFileName };
  }

  global.SalesExporter = Object.freeze({
    A4_LANDSCAPE_W: A4_LANDSCAPE_W,
    A4_LANDSCAPE_H: A4_LANDSCAPE_H,
    A4_PORTRAIT_W: A4_PORTRAIT_W,
    A4_PORTRAIT_H: A4_PORTRAIT_H,
    buildPage1Canvas: buildPage1Canvas,
    buildPage2Canvas: buildPage2Canvas,
    exportA4ReportPages: exportA4ReportPages
  });
})(window);
