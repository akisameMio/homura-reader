// 树状数组维护页高前缀和，更新单页尺寸时无需重算后续页的偏移。
export class WebtoonPageHeights {
  private readonly heights: Float64Array;
  private readonly sums: Float64Array;
  private readonly searchBit: number;

  constructor(count: number, estimate: (index: number) => number) {
    this.heights = new Float64Array(count);
    this.sums = new Float64Array(count + 1);
    let bit = 1;
    while (bit * 2 <= count) bit *= 2;
    this.searchBit = bit;
    for (let index = 1; index <= count; index++) {
      const height = estimate(index - 1);
      this.heights[index - 1] = height;
      this.sums[index] += height;
      const parent = index + (index & -index);
      if (parent <= count) this.sums[parent] += this.sums[index];
    }
  }

  get count() { return this.heights.length; }
  get total() { return this.offset(this.count); }

  height(index: number) { return this.heights[index]; }

  offset(index: number) {
    let total = 0;
    for (let node = index; node > 0; node -= node & -node) total += this.sums[node];
    return total;
  }

  set(index: number, height: number) {
    const delta = height - this.heights[index];
    if (!delta) return;
    this.heights[index] = height;
    for (let node = index + 1; node <= this.count; node += node & -node) this.sums[node] += delta;
  }

  indexAt(offset: number) {
    let index = 0;
    for (let bit = this.searchBit; bit >= 1; bit >>= 1) {
      const next = index + bit;
      if (next <= this.count && this.sums[next] <= offset) {
        index = next;
        offset -= this.sums[next];
      }
    }
    return Math.max(0, Math.min(index, this.count - 1));
  }
}
