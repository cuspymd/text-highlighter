(() => {
  // Ticks shorter than this would vanish on a long page; a one-line highlight on
  // a 40-screen article maps to well under a pixel.
  const MIN_TICK_PX = 4;
  // A long passage still reads as a mark, not a bar that hides its neighbours.
  const MAX_TICK_PX = 12;
  // Ticks closer than this become one cluster. Below it two ticks either touch
  // or are too close for a pointer to tell apart.
  const CLUSTER_GAP_PX = 2;
  // How far down the rail a cluster may reach from its first tick. Without a
  // cap a densely highlighted page chains every tick into one cluster, and the
  // rail stops saying where anything is.
  const MAX_CLUSTER_SPAN_PX = 9;
  // The viewport band never shrinks below this, so it stays findable on very
  // long pages.
  const MIN_BAND_PX = 14;

  /**
   * @typedef {Object} MinimapGroup
   * @property {number} top     Absolute page offset of the group's first span.
   * @property {number} bottom  Absolute page offset of the group's last span's bottom.
   * @property {string} color
   */

  /**
   * @typedef {Object} MinimapCluster
   * @property {number} y        Rail offset of the cluster's first tick.
   * @property {number} height   Rail height the cluster covers.
   * @property {number} first    Index of the first member in the ordered groups.
   * @property {number} last     Index of the last member (inclusive).
   * @property {number} docTop   Page offset the cluster starts at.
   * @property {number} docBottom Page offset the cluster ends at.
   * @property {string[]} colors Distinct member colours, in order, at most four.
   */

  /**
   * Lay the groups out on a rail and merge the ones a pointer could not tell
   * apart. The number of clusters is bounded by the rail's height, not by the
   * number of highlights, so a page with thousands of them still draws at most
   * a hundred-odd ticks.
   *
   * @param {MinimapGroup[]} groups  In reading order.
   * @param {number} documentHeight
   * @param {number} railHeight
   * @returns {MinimapCluster[]}
   */
  function clusterGroups(groups, documentHeight, railHeight) {
    if (!groups.length || documentHeight <= 0 || railHeight <= 0) return [];
    const scale = railHeight / documentHeight;
    const clusters = [];
    let current = null;

    groups.forEach((group, index) => {
      const span = Math.max(0, group.bottom - group.top) * scale;
      const height = Math.min(MAX_TICK_PX, Math.max(MIN_TICK_PX, span));
      const y = Math.min(Math.max(0, group.top * scale), railHeight - height);

      if (current
        && y <= current.y + current.height + CLUSTER_GAP_PX
        && y - current.y < MAX_CLUSTER_SPAN_PX) {
        current.height = Math.max(current.height, y + height - current.y);
        current.last = index;
        current.docBottom = Math.max(current.docBottom, group.bottom);
        if (current.colors.length < 4 && !current.colors.includes(group.color)) {
          current.colors.push(group.color);
        }
        return;
      }

      // A capped cluster can end below where the next one starts; trim it so
      // the two read as separate ticks.
      if (current && current.y + current.height + 1 > y) {
        current.height = Math.max(1, y - current.y - 1);
      }

      current = {
        y,
        height,
        first: index,
        last: index,
        docTop: group.top,
        docBottom: group.bottom,
        colors: [group.color],
      };
      clusters.push(current);
    });

    return clusters;
  }

  /**
   * The cluster whose tick is closest to a rail offset, or -1 when none is
   * within reach. Clusters are ordered and disjoint, so a binary search finds
   * the candidates.
   *
   * @param {MinimapCluster[]} clusters
   * @param {number} y
   * @param {number} reach
   * @returns {number}
   */
  function findNearestCluster(clusters, y, reach) {
    let low = 0;
    let high = clusters.length - 1;
    while (low <= high) {
      const mid = (low + high) >> 1;
      if (clusters[mid].y + clusters[mid].height < y) low = mid + 1;
      else high = mid - 1;
    }

    let best = -1;
    let bestDistance = reach;
    [low - 1, low].forEach(index => {
      const cluster = clusters[index];
      if (!cluster) return;
      const distance = y < cluster.y
        ? cluster.y - y
        : Math.max(0, y - (cluster.y + cluster.height));
      if (distance <= bestDistance) {
        best = index;
        bestDistance = distance;
      }
    });
    return best;
  }

  /**
   * Where the viewport sits on the rail.
   *
   * @returns {{ y: number, height: number }}
   */
  function viewportBand(scrollTop, viewportHeight, documentHeight, railHeight) {
    if (documentHeight <= 0 || railHeight <= 0) return { y: 0, height: 0 };
    const scale = railHeight / documentHeight;
    const height = Math.min(railHeight, Math.max(MIN_BAND_PX, viewportHeight * scale));
    const y = Math.min(Math.max(0, scrollTop * scale), railHeight - height);
    return { y, height };
  }

  /**
   * Whether any part of the cluster is on screen.
   */
  function isClusterInView(cluster, viewTop, viewBottom) {
    return cluster.docBottom >= viewTop && cluster.docTop <= viewBottom;
  }

  /**
   * One line of the highlight's text, collapsed and cut to a length a preview
   * can show.
   *
   * @param {string[]} parts
   * @param {number} limit
   * @returns {string}
   */
  function snippet(parts, limit) {
    const text = parts
      .map(part => (part || '').trim())
      .filter(Boolean)
      .join(' ')
      .replace(/\s+/g, ' ');
    return text.length > limit ? `${text.slice(0, limit - 1).trimEnd()}…` : text;
  }

  /**
   * The CSS background for a cluster's tick: one colour, or hard-edged bands
   * of each when several highlights share the tick.
   *
   * @param {string[]} colors
   * @returns {string}
   */
  function tickBackground(colors) {
    if (colors.length <= 1) return colors[0] || '';
    const step = 100 / colors.length;
    const stops = colors.map((color, i) => `${color} ${(i * step).toFixed(2)}% ${((i + 1) * step).toFixed(2)}%`);
    return `linear-gradient(to bottom, ${stops.join(', ')})`;
  }

  window.TextHighlighterMinimapCore = {
    MIN_TICK_PX,
    MAX_TICK_PX,
    CLUSTER_GAP_PX,
    MAX_CLUSTER_SPAN_PX,
    MIN_BAND_PX,
    clusterGroups,
    findNearestCluster,
    viewportBand,
    isClusterInView,
    snippet,
    tickBackground,
  };
})();
