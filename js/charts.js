// Draws the charts on the signed-in pages by hand as SVG, such as the rating
// line. No chart library is used.

(function () {
  'use strict';

  // 23 Dec 2026: words in the page's language (js/words.js), English if missing.
  const W = window.CSWords || function (key, english, vars) {
    return vars ? english.replace(/\{(\w+)\}/g, function (all, n) { return n in vars ? String(vars[n]) : all; }) : english;
  };

  const SHORT_MONTHS = W('common.js.charts.months', 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec').split(' ');
  // Locale-independent "Mon D" label - was previously the first word of the
  // full locale-formatted date string, which assumed month-first order
  // ("Aug 2, 2026"). On a day-first locale (e.g. en-GB: "2 Aug 2026") that
  // took the bare day number instead, showing a confusing row of plain
  // numbers on the axis instead of dates.
  function shortAxisLabel(epochSeconds) {
    if (!epochSeconds) return '';
    const d = new Date(epochSeconds * 1000);
    return SHORT_MONTHS[d.getMonth()] + ' ' + d.getDate();
  }

  // Evenly-spaced indices (always including the first and last point) to
  // thin a dense axis down to a handful of ticks, rather than one label
  // per data point - which crams together and duplicates when several
  // points share a date (e.g. multiple matches played the same day).
  function pickAxisIndices(n, max) {
    if (n <= max) return Array.from({ length: n }, function (_, i) { return i; });
    const picked = [];
    for (let i = 0; i < max; i++) {
      picked.push(Math.round((i * (n - 1)) / (max - 1)));
    }
    return picked.filter(function (v, i) { return picked.indexOf(v) === i; });
  }

  // Makes a smooth line through the points.
  function buildSmoothPath(points) {
    if (!points.length) return '';
    if (points.length === 1) return `M ${points[0].x} ${points[0].y}`;
    if (points.length === 2) {
      return `M ${points[0].x} ${points[0].y} L ${points[1].x} ${points[1].y}`;
    }
    let d = `M ${points[0].x} ${points[0].y}`;
    for (let i = 0; i < points.length - 1; i++) {
      const p0 = points[i - 1] || points[i];
      const p1 = points[i];
      const p2 = points[i + 1];
      const p3 = points[i + 2] || p2;
      const c1x = p1.x + (p2.x - p0.x) / 6;
      const c1y = p1.y + (p2.y - p0.y) / 6;
      const c2x = p2.x - (p3.x - p1.x) / 6;
      const c2y = p2.y - (p3.y - p1.y) / 6;
      d += ` C ${c1x} ${c1y} ${c2x} ${c2y} ${p2.x} ${p2.y}`;
    }
    return d;
  }

  // Shared by renderEloChart/renderRadar below for the "nothing to plot
  // yet" case - a zero-match player's chart would otherwise render either
  // fully blank (elo chart, no points at all) or as a degenerate dot
  // collapsed to the center (radar, every axis value literally 0). Same
  // markup/classes as the site's other .empty-state uses, just sized to
  // sit inside a chart container instead of a full card.
  function renderChartEmptyState(container, body, title) {
    if (!container) return;
    container.innerHTML =
      '<div class="empty-state chart-empty-state">' +
      `<span class="empty-state-title">${title || W('common.js.charts.noMatches', 'No matches yet')}</span>` +
      `<span class="empty-state-body">${body}</span>` +
      '</div>';
  }

  // Draws the rating chart.
  function renderEloChart(container, points) {
    try {
      if (!container) return;
      if (!points || !points.length) {
        renderChartEmptyState(container, W('common.js.charts.eloEmpty', 'Play a match to start tracking your ELO progression.'));
        return;
      }

      const width = 600;
      const height = 260;
      const paddingX = 24;
      const paddingTop = 16;
      const paddingBottom = 16;

      const elos = points.map(function (p) { return p.elo; });
      const minElo = Math.min.apply(null, elos);
      const maxElo = Math.max.apply(null, elos);
      const range = Math.max(maxElo - minElo, 1);

      const plotted = points.map(function (p, i) {
        // A single point (e.g. one placement match played so far) is the
        // start of an ongoing timeline, not the whole story - pin it to the
        // left edge like any other first point, so the empty space to the
        // right reads as "more to come" instead of the dot looking like it's
        // randomly floating in the middle of the chart.
        const x = points.length > 1
          ? paddingX + (i / (points.length - 1)) * (width - paddingX * 2)
          : paddingX;
        const y = height - paddingBottom - ((p.elo - minElo) / range) * (height - paddingTop - paddingBottom);
        return { x: x, y: y, date: p.date, elo: p.elo };
      });

      const pathD = buildSmoothPath(plotted);
      const uid = Math.random().toString(36).slice(2, 9);
      const gradientId = 'eloGradient-' + uid;
      const clipId = 'eloReveal-' + uid;
      const first = plotted[0];
      const last = plotted[plotted.length - 1];
      const fillD = pathD + ` L ${last.x} ${height} L ${first.x} ${height} Z`;

      const gridLines = [0.2, 0.4, 0.6, 0.8]
        .map(function (t) {
          const y = paddingTop + t * (height - paddingTop - paddingBottom);
          return `<line class="elo-chart-grid-line" x1="${paddingX}" y1="${y}" x2="${width - paddingX}" y2="${y}" />`;
        })
        .join('');

      const dots = plotted
        .map(function (p, i) {
          const isLatest = i === plotted.length - 1;
          return `<circle class="elo-chart-dot${isLatest ? ' elo-chart-dot--latest' : ''}" cx="${p.x}" cy="${p.y}" r="${isLatest ? 6 : 5}" tabindex="0" data-index="${i}" role="img" aria-label="${p.date}: ${p.elo} ELO" />`;
        })
        .join('');

      const liveRing = `<circle class="elo-chart-live-ring" cx="${last.x}" cy="${last.y}" r="6" />`;

      const glowId = 'eloGlow-' + uid;
      container.innerHTML =
        `<svg viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" role="img" aria-label="ELO progression chart">` +
        `<defs>` +
        `<linearGradient id="${gradientId}" x1="0" y1="0" x2="0" y2="1">` +
        `<stop offset="0%" stop-color="var(--color-accent)" stop-opacity="0.45" />` +
        `<stop offset="55%" stop-color="var(--color-accent)" stop-opacity="0.12" />` +
        `<stop offset="100%" stop-color="var(--color-accent)" stop-opacity="0" /></linearGradient>` +
        `<clipPath id="${clipId}"><rect class="elo-chart-reveal" x="0" y="0" width="${width}" height="${height}" /></clipPath>` +
        `<filter id="${glowId}" x="-20%" y="-20%" width="140%" height="140%">` +
        `<feGaussianBlur stdDeviation="3" result="blur" />` +
        `<feMerge><feMergeNode in="blur" /><feMergeNode in="SourceGraphic" /></feMerge>` +
        `</filter>` +
        `</defs>` +
        `<g>${gridLines}</g>` +
        `<g clip-path="url(#${clipId})">` +
        `<path class="elo-chart-fill" fill="url(#${gradientId})" d="${fillD}" />` +
        `<path class="elo-chart-path" d="${pathD}" filter="url(#${glowId})" />` +
        `${liveRing}` +
        `<g>${dots}</g>` +
        `</g>` +
        `<line class="elo-chart-crosshair" x1="0" y1="${paddingTop}" x2="0" y2="${height - paddingBottom}" />` +
        `<circle class="elo-chart-crosshair-dot" r="5" />` +
        `<rect class="elo-chart-hit-area" x="0" y="0" width="${width}" height="${height}" fill="transparent" />` +
        `</svg><div class="tooltip elo-chart-tooltip" role="status"></div>`;

      const tooltip = container.querySelector('.elo-chart-tooltip');
      const svg = container.querySelector('svg');
      const dotEls = Array.from(container.querySelectorAll('.elo-chart-dot'));
      const crosshairLine = container.querySelector('.elo-chart-crosshair');
      const crosshairDot = container.querySelector('.elo-chart-crosshair-dot');
      const hitArea = container.querySelector('.elo-chart-hit-area');

      const axisEl = container.nextElementSibling;
      let axisSpanEls = [];
      if (axisEl && axisEl.classList.contains('graph-axis')) {
        axisEl.innerHTML = points
          .map(function (p) { return `<span>${shortAxisLabel(p.timestamp)}</span>`; })
          .join('');
        axisSpanEls = Array.from(axisEl.children);
        // space-between already collapses a single child to the left edge,
        // matching the single-point chart above also being pinned left.
        axisEl.style.justifyContent = '';

        // Thin a dense axis down to a handful of ticks so labels don't
        // overlap/crowd together, and collapse consecutive duplicates
        // (same-day matches) that survive the sampling. The full date is
        // still available in the tooltip on hover, so hidden ticks lose
        // nothing.
        const visible = new Set(pickAxisIndices(points.length, 6));
        let lastLabel = null;
        axisSpanEls.forEach(function (span, i) {
          const label = span.textContent;
          const show = visible.has(i) && label !== lastLabel;
          span.classList.toggle('is-hidden', !show);
          if (show) lastLabel = label;
        });
      }

      // getBoundingClientRect() forces a layout read - cheap once, but this
      // chart used to call it 2-4 times on every single mousemove while
      // hovering (once in nearestIndex, twice more in activateIndex),
      // which adds up fast at 60+ events/sec. The chart's on-page position
      // only actually changes on resize/scroll, so cache it and only
      // refresh when that happens.
      let cachedSvgRect = null;
      let cachedContainerRect = null;
      function refreshRects() {
        if (!svg) return;
        cachedSvgRect = svg.getBoundingClientRect();
        cachedContainerRect = container.getBoundingClientRect();
      }

      function fixCircleAspect() {
        if (!svg) return;
        const rect = svg.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        const scaleX = rect.width / width;
        const scaleY = rect.height / height;
        const target = Math.min(scaleX, scaleY);
        container.style.setProperty('--dot-cx', target / scaleX);
        container.style.setProperty('--dot-cy', target / scaleY);
        refreshRects();
      }
      fixCircleAspect();
      if (window.ResizeObserver) {
        new ResizeObserver(fixCircleAspect).observe(container);
      }
      window.addEventListener('scroll', refreshRects, { passive: true });

      function activateIndex(i) {
        const point = plotted[i];
        if (!point || !crosshairLine || !crosshairDot) return;
        crosshairLine.setAttribute('x1', point.x);
        crosshairLine.setAttribute('x2', point.x);
        crosshairLine.classList.add('is-visible');
        crosshairDot.setAttribute('cx', point.x);
        crosshairDot.setAttribute('cy', point.y);
        crosshairDot.classList.add('is-visible');
        dotEls.forEach(function (d, di) { d.classList.toggle('is-active', di === i); });
        axisSpanEls.forEach(function (s, si) { s.classList.toggle('is-active', si === i); });

        if (!tooltip || !svg) return;
        tooltip.innerHTML = `<strong>${point.elo.toLocaleString()} ELO</strong><br>${point.date}`;
        const svgRect = cachedSvgRect || svg.getBoundingClientRect();
        const containerRect = cachedContainerRect || container.getBoundingClientRect();
        const scaleX = svgRect.width / width;
        const scaleY = svgRect.height / height;
        tooltip.style.left = svgRect.left - containerRect.left + point.x * scaleX + 'px';
        tooltip.style.top = svgRect.top - containerRect.top + point.y * scaleY + 'px';
        tooltip.classList.add('is-visible');
      }
      function deactivate() {
        if (crosshairLine) crosshairLine.classList.remove('is-visible');
        if (crosshairDot) crosshairDot.classList.remove('is-visible');
        dotEls.forEach(function (d) { d.classList.remove('is-active'); });
        axisSpanEls.forEach(function (s) { s.classList.remove('is-active'); });
        if (tooltip) tooltip.classList.remove('is-visible');
      }
      // Points are laid out evenly along x (see the `plotted` map above), so
      // the nearest index can be computed directly instead of scanning every
      // point on every mousemove - matters once match history gets long and
      // this is firing 60+ times/sec while dragging across the chart.
      function nearestIndex(clientX) {
        const svgRect = cachedSvgRect || svg.getBoundingClientRect();
        const relX = ((clientX - svgRect.left) / svgRect.width) * width;
        if (plotted.length <= 1) return 0;
        const frac = (relX - paddingX) / (width - paddingX * 2);
        const idx = Math.round(frac * (plotted.length - 1));
        return Math.max(0, Math.min(plotted.length - 1, idx));
      }

      // Coalesce rapid mousemove events into one update per frame instead of
      // running the whole activate/tooltip-position pipeline on every single
      // one - the callback always reads the latest position, so nothing
      // feels delayed, it just avoids redundant work between frames.
      let hoverRaf = null;
      let lastClientX = 0;
      if (hitArea) {
        hitArea.addEventListener('mousemove', function (e) {
          lastClientX = e.clientX;
          if (hoverRaf) return;
          hoverRaf = requestAnimationFrame(function () {
            hoverRaf = null;
            activateIndex(nearestIndex(lastClientX));
          });
        });
        hitArea.addEventListener('mouseleave', function () {
          if (hoverRaf) { cancelAnimationFrame(hoverRaf); hoverRaf = null; }
          deactivate();
        });
      }

      dotEls.forEach(function (dot) {
        const i = Number(dot.dataset.index);
        dot.addEventListener('focus', function () { activateIndex(i); });
        dot.addEventListener('blur', deactivate);
      });
    } catch (e) {
      console.error('Error rendering ELO chart:', e);
    }
  }

  function renderRadar(container, axisLabels, series, title) {
    try {
      if (!container || !axisLabels || !axisLabels.length || !series || !series.length) return;

      // profile.js's buildRadarStats returns every axis as 0 for a
      // zero-match player - plotting that collapses every vertex onto the
      // center, a degenerate dot rather than a meaningful shape. Treat "no
      // series has a single value above 0" as the empty case.
      const hasData = series.some(function (s) { return s.values.some(function (v) { return v > 0; }); });
      if (!hasData) {
        renderChartEmptyState(container, W('common.js.charts.radarEmpty', 'Play a match to see your playstyle breakdown.'));
        return;
      }

      const size = 260;
      const center = size / 2;
      const maxRadius = 56;
      const labelRadius = maxRadius + 34;
      const levels = 4;
      const n = axisLabels.length;

      function angleOf(i) {
        return -Math.PI / 2 + (i * 2 * Math.PI) / n;
      }

      function pointAt(i, fraction) {
        const angle = angleOf(i);
        return {
          x: center + Math.cos(angle) * maxRadius * fraction,
          y: center + Math.sin(angle) * maxRadius * fraction
        };
      }

      function polygonPath(fraction) {
        const pts = axisLabels.map(function (_, i) { return pointAt(i, fraction); });
        return pts.map(function (p, i) { return (i === 0 ? 'M' : 'L') + p.x + ' ' + p.y; }).join(' ') + ' Z';
      }

      function wedgePath(i) {
        const angle = angleOf(i);
        const halfWidth = Math.PI / n;
        const hitRadius = labelRadius + 16;
        const a1 = angle - halfWidth;
        const a2 = angle + halfWidth;
        const x1 = center + Math.cos(a1) * hitRadius;
        const y1 = center + Math.sin(a1) * hitRadius;
        const x2 = center + Math.cos(a2) * hitRadius;
        const y2 = center + Math.sin(a2) * hitRadius;
        return `M ${center} ${center} L ${x1} ${y1} A ${hitRadius} ${hitRadius} 0 0 1 ${x2} ${y2} Z`;
      }

      const allValues = series.reduce(function (acc, s) { return acc.concat(s.values); }, []);
      const maxValue = Math.max.apply(null, allValues) || 1;

      const gridRings = [];
      for (let level = 1; level <= levels; level++) {
        const delay = level * 40;
        gridRings.push(
          `<path class="radar-chart-grid-ring" d="${polygonPath(level / levels)}" data-delay="${delay}" />`
        );
      }

      const spokes = axisLabels
        .map(function (_, i) {
          const p = pointAt(i, 1);
          return `<line class="radar-chart-spoke" x1="${center}" y1="${center}" x2="${p.x}" y2="${p.y}" />`;
        })
        .join('');

      const seriesPts = series.map(function (s) {
        return s.values.map(function (v, i) { return pointAt(i, v / maxValue); });
      });

      const areasHtml = series
        .map(function (s, si) {
          const pts = seriesPts[si];
          const d = pts.map(function (p, i) { return (i === 0 ? 'M' : 'L') + p.x + ' ' + p.y; }).join(' ') + ' Z';
          const kind = s.emphasis ? 'emphasis' : 'muted';
          const delay = s.emphasis ? 220 : 180;
          return (
            `<path class="radar-chart-area radar-chart-area--${kind}" d="${d}" ` +
            `stroke="${s.color}" fill="${s.color}" data-color="${s.color}" data-delay="${delay}" ` +
            `data-series="${si}" />`
          );
        })
        .join('');

      const axisGroups = axisLabels
        .map(function (label, i) {
          const angle = angleOf(i);
          const lx = center + Math.cos(angle) * labelRadius;
          const ly = center + Math.sin(angle) * labelRadius;
          const cos = Math.cos(angle);
          let anchor = 'middle';
          if (cos > 0.3) anchor = 'start';
          else if (cos < -0.3) anchor = 'end';

          const vertices = series
            .map(function (s, si) {
              const p = seriesPts[si][i];
              const r = s.emphasis ? 4.5 : 3.5;
              return (
                `<circle class="radar-chart-vertex" data-series="${si}" cx="${p.x}" cy="${p.y}" r="${r}" ` +
                `fill="${s.color}" data-delay="${280 + i * 50}" />`
              );
            })
            .join('');

          return (
            `<g class="radar-chart-axis" tabindex="0" role="img" data-index="${i}" ` +
            `data-lx="${lx}" data-ly="${ly}" aria-label="${label}: ${series.map(function (s) { return s.label + ' ' + s.values[i] + '%'; }).join(', ')}">` +
            `<path class="radar-chart-hit" d="${wedgePath(i)}" />` +
            vertices +
            `<text class="radar-chart-label" x="${lx}" y="${ly}" text-anchor="${anchor}" dominant-baseline="middle">${label}</text>` +
            `</g>`
          );
        })
        .join('');

      const seriesCount = series.length;
      container.innerHTML =
        `<svg viewBox="0 0 ${size} ${size}" role="img" aria-label="${title || W('common.js.charts.radar', 'Radar chart')}${seriesCount > 1 ? W('common.js.charts.compared', ', compared across {n} series', { n: seriesCount }) : ''}">` +
        `<g>${gridRings.join('')}${spokes}</g>` +
        areasHtml +
        `${axisGroups}` +
        `</svg><div class="tooltip radar-chart-tooltip" role="status"></div>`;

      // Applied via the CSSOM (element.style.*) rather than a template-string
      // style="" attribute, same reasoning as everywhere else in this pass -
      // see server/index.js's CSP comment. data-color/data-delay above carry
      // the values through from the template string to here.
      container.querySelectorAll('[data-delay]').forEach(function (node) {
        node.style.animationDelay = node.dataset.delay + 'ms';
      });
      container.querySelectorAll('.radar-chart-area[data-color]').forEach(function (node) {
        node.style.setProperty('--radar-series-color', node.dataset.color);
      });

      const tooltip = container.querySelector('.radar-chart-tooltip');
      const svgEl = container.querySelector('svg');
      const areaEls = Array.from(container.querySelectorAll('.radar-chart-area'));

      function activate(group) {
        areaEls.forEach(function (el) { el.classList.add('is-active'); });
        group.classList.add('is-hovered');
        if (!tooltip || !svgEl) return;
        const i = Number(group.dataset.index);
        const label = axisLabels[i];
        const rows = series
          .map(function (s) {
            return `<span class="radar-chart-tooltip-row"><span class="radar-chart-tooltip-dot" data-color="${s.color}"></span>${s.label} <strong>${s.values[i]}%</strong></span>`;
          })
          .join('');
        tooltip.innerHTML = `<strong class="radar-chart-tooltip-title">${label}</strong>${rows}`;
        tooltip.querySelectorAll('.radar-chart-tooltip-dot[data-color]').forEach(function (node) {
          node.style.background = node.dataset.color;
        });
        const x = parseFloat(group.dataset.lx);
        const y = parseFloat(group.dataset.ly);
        const svgRect = svgEl.getBoundingClientRect();
        const containerRect = container.getBoundingClientRect();
        const scaleX = svgRect.width / size;
        const scaleY = svgRect.height / size;
        tooltip.style.left = svgRect.left - containerRect.left + x * scaleX + 'px';
        tooltip.style.top = svgRect.top - containerRect.top + y * scaleY + 'px';
        tooltip.classList.add('is-visible');
      }
      function deactivate(group) {
        areaEls.forEach(function (el) { el.classList.remove('is-active'); });
        group.classList.remove('is-hovered');
        if (tooltip) tooltip.classList.remove('is-visible');
      }

      container.querySelectorAll('.radar-chart-axis').forEach(function (group) {
        group.addEventListener('mouseenter', function () { activate(group); });
        group.addEventListener('mouseleave', function () { deactivate(group); });
        group.addEventListener('focus', function () { activate(group); });
        group.addEventListener('blur', function () { deactivate(group); });
      });
    } catch (e) {
      console.error('Error rendering radar chart:', e);
    }
  }

  // js/profile.js's main try/catch now handles its own error surfacing
  // directly (toast + settling every stuck placeholder, including calling
  // into window.CSMatchHistory.renderError for the match table) and its
  // setText() helper drops each element's "skeleton" class itself once real
  // content lands - an earlier version of this fix worked around profile.js
  // being out of scope for that pass via a MutationObserver watching for
  // profile.js's side effects from the outside; that's no longer needed now
  // that profile.js does it directly, so it's been removed rather than left
  // as redundant (and toast-doubling) dead code.

  window.CSCharts = { renderEloChart: renderEloChart, renderRadar: renderRadar, renderChartEmptyState: renderChartEmptyState };
})();
