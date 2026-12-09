import '../content-scripts/minimap-core.js';

describe('minimap-core', () => {
  const core = window.TextHighlighterMinimapCore;
  const group = (top, bottom = top + 20, color = 'yellow') => ({ top, bottom, color });

  describe('clusterGroups', () => {
    it('places each group on the rail in proportion to the page', () => {
      const clusters = core.clusterGroups([group(0), group(500), group(900)], 1000, 100);

      expect(clusters.map(c => c.first)).toEqual([0, 1, 2]);
      expect(clusters[0].y).toBe(0);
      expect(clusters[1].y).toBe(50);
      expect(clusters[2].y).toBe(90);
    });

    it('keeps short highlights visible and long ones from covering the rail', () => {
      const [short, long] = core.clusterGroups([group(0, 1), group(50000, 50500)], 100000, 100);

      expect(short.height).toBe(core.MIN_TICK_PX);
      expect(long.height).toBe(core.MIN_TICK_PX);

      const [tall] = core.clusterGroups([group(0, 900)], 1000, 100);
      expect(tall.height).toBe(core.MAX_TICK_PX);
    });

    it('merges groups a pointer could not tell apart and keeps their colours', () => {
      const clusters = core.clusterGroups(
        [group(100, 110, 'red'), group(102, 112, 'blue'), group(104, 114, 'red'), group(800)],
        1000,
        100
      );

      expect(clusters).toHaveLength(2);
      expect(clusters[0]).toMatchObject({ first: 0, last: 2, docTop: 100, docBottom: 114 });
      expect(clusters[0].colors).toEqual(['red', 'blue']);
      expect(clusters[1]).toMatchObject({ first: 3, last: 3 });
    });

    it('bounds the number of ticks by the rail, not by the page', () => {
      const many = Array.from({ length: 5000 }, (_, i) => group(i * 40));
      const clusters = core.clusterGroups(many, 5000 * 40, 600);

      expect(clusters.length).toBeLessThanOrEqual(600 / (core.MIN_TICK_PX + core.CLUSTER_GAP_PX) + 1);
      expect(clusters[clusters.length - 1].last).toBe(4999);
    });

    it('does not chain a densely highlighted page into one tick', () => {
      const dense = Array.from({ length: 5000 }, (_, i) => group(i * 40));
      const clusters = core.clusterGroups(dense, 5000 * 40, 600);

      expect(clusters.length).toBeGreaterThan(600 / (core.MAX_CLUSTER_SPAN_PX + core.MAX_TICK_PX));
      clusters.slice(1).forEach((cluster, i) => {
        expect(cluster.y).toBeGreaterThan(clusters[i].y + clusters[i].height);
        expect(cluster.y - clusters[i].y).toBeGreaterThanOrEqual(core.MAX_CLUSTER_SPAN_PX);
      });
    });

    it('keeps the last tick on the rail', () => {
      const [last] = core.clusterGroups([group(1000, 1000)], 1000, 100);
      expect(last.y + last.height).toBeLessThanOrEqual(100);
    });

    it('returns nothing when there is nothing to lay out', () => {
      expect(core.clusterGroups([], 1000, 100)).toEqual([]);
      expect(core.clusterGroups([group(0)], 0, 100)).toEqual([]);
    });
  });

  describe('findNearestCluster', () => {
    const clusters = [
      { y: 10, height: 4 },
      { y: 50, height: 4 },
      { y: 90, height: 4 },
    ];

    it('picks the tick under the pointer', () => {
      expect(core.findNearestCluster(clusters, 52, 10)).toBe(1);
    });

    it('picks the closer neighbour between ticks', () => {
      expect(core.findNearestCluster(clusters, 30, 100)).toBe(0);
      expect(core.findNearestCluster(clusters, 40, 100)).toBe(1);
    });

    it('finds nothing out of reach', () => {
      expect(core.findNearestCluster(clusters, 30, 5)).toBe(-1);
      expect(core.findNearestCluster([], 30, 100)).toBe(-1);
    });

    it('reaches the ends of the rail', () => {
      expect(core.findNearestCluster(clusters, 0, Infinity)).toBe(0);
      expect(core.findNearestCluster(clusters, 200, Infinity)).toBe(2);
    });
  });

  describe('viewportBand', () => {
    it('maps the viewport onto the rail', () => {
      expect(core.viewportBand(500, 250, 1000, 100)).toEqual({ y: 50, height: 25 });
    });

    it('stays findable on a very long page and inside the rail', () => {
      const band = core.viewportBand(99000, 800, 100000, 100);
      expect(band.height).toBe(core.MIN_BAND_PX);
      expect(band.y + band.height).toBeLessThanOrEqual(100);
    });
  });

  it('isClusterInView counts a partly visible cluster', () => {
    const cluster = { docTop: 100, docBottom: 300 };
    expect(core.isClusterInView(cluster, 250, 900)).toBe(true);
    expect(core.isClusterInView(cluster, 0, 120)).toBe(true);
    expect(core.isClusterInView(cluster, 301, 900)).toBe(false);
  });

  it('snippet collapses whitespace and cuts long text', () => {
    expect(core.snippet(['  one\n two ', '', 'three'], 100)).toBe('one two three');
    expect(core.snippet(['abcdefghij'], 5)).toBe('abcd…');
  });

  it('tickBackground draws one colour plainly and several as hard bands', () => {
    expect(core.tickBackground(['red'])).toBe('red');
    expect(core.tickBackground(['red', 'blue'])).toBe(
      'linear-gradient(to bottom, red 0.00% 50.00%, blue 50.00% 100.00%)'
    );
  });
});
