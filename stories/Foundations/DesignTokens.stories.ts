import type { Meta, StoryObj } from '@storybook/vue3-vite';
import { defineComponent } from 'vue';
import M3Shape from '../../src/components/M3Shape.vue';
import { M3_SHAPE_LIST } from '../../src/services/m3Shapes.ts';
import StoryCard from '../components/StoryCard.vue';
import StoryGrid from '../components/StoryGrid.vue';

const CORE_PAIRS = [
  { label: 'Primary / On Primary', bg: '--md-primary', fg: '--md-on-primary' },
  { label: 'Primary Container', bg: '--md-primary-container', fg: '--md-on-primary-container' },
  { label: 'Secondary Container', bg: '--md-secondary-container', fg: '--md-on-secondary-container' },
  { label: 'Tertiary Container', bg: '--md-tertiary-container', fg: '--md-on-tertiary-container' },
  { label: 'Warning Container', bg: '--md-warning-container', fg: '--md-on-warning-container' },
  { label: 'Error / On Error', bg: '--md-error', fg: '--md-on-error' },
  { label: 'Error Container', bg: '--md-error-container', fg: '--md-on-error-container' }
] as const;

const SURFACE_STEPS = [
  { label: 'Surface', bg: '--md-surface' },
  { label: 'Surface Low', bg: '--md-surface-low' },
  { label: 'Surface Container', bg: '--md-surface-container' },
  { label: 'Surface High', bg: '--md-surface-high' },
  { label: 'Surface Highest', bg: '--md-surface-highest' }
] as const;

const READER_PAPERS = [
  { label: 'Parchment Paper', bg: '--md-parchment-paper', fg: '--md-parchment-ink' },
  { label: 'Reader Green Paper', bg: '--md-reader-green-paper', fg: '--md-reader-green-ink' },
  { label: 'Reader Blue Paper', bg: '--md-reader-blue-paper', fg: '--md-reader-blue-ink' }
] as const;

const ACCENT_CHIPS = [
  '--md-secondary',
  '--md-tertiary',
  '--md-warning',
  '--md-favorite',
  '--md-reading-progress',
  '--md-outline',
  '--md-outline-variant'
] as const;

const ColorPairsView = defineComponent({
  name: 'DesignTokensColorPairs',
  components: { StoryCard, StoryGrid },
  setup() {
    return { CORE_PAIRS, SURFACE_STEPS, READER_PAPERS, ACCENT_CHIPS };
  },
  template: `
    <div style="display:flex;flex-direction:column;gap:20px;">
      <StoryCard title="Core Container / On-* Pairs" badge="paired">
        <StoryGrid min-width="220px">
          <div
            v-for="pair in CORE_PAIRS"
            :key="pair.bg"
            :style="{
              borderRadius: '18px',
              padding: '16px',
              minHeight: '92px',
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'space-between',
              background: 'var(' + pair.bg + ')',
              color: 'var(' + pair.fg + ')',
              border: '1px solid color-mix(in oklab, var(--md-outline-variant) 55%, transparent)'
            }"
          >
            <strong style="font-size:13px;font-weight:650;">{{ pair.label }}</strong>
            <code style="font-size:11px;opacity:.88;">{{ pair.bg }} / {{ pair.fg }}</code>
          </div>
        </StoryGrid>
      </StoryCard>

      <StoryCard title="Surface Elevation Ladder" badge="surfaces">
        <StoryGrid min-width="210px">
          <div
            v-for="step in SURFACE_STEPS"
            :key="step.bg"
            :style="{
              borderRadius: '18px',
              padding: '16px',
              minHeight: '96px',
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'space-between',
              background: 'var(' + step.bg + ')',
              color: 'var(--md-on-surface)',
              border: '1px solid color-mix(in oklab, var(--md-outline-variant) 60%, transparent)'
            }"
          >
            <strong style="font-size:13px;font-weight:650;">{{ step.label }}</strong>
            <span style="font-size:11px;color:var(--md-on-surface-variant);">次要文字 (--md-on-surface-variant)</span>
            <code style="font-size:11px;color:var(--md-on-surface-variant);">{{ step.bg }}</code>
          </div>
        </StoryGrid>
      </StoryCard>

      <StoryCard title="Reader Paper Swatches" badge="reader">
        <StoryGrid min-width="220px">
          <div
            v-for="paper in READER_PAPERS"
            :key="paper.bg"
            :style="{
              borderRadius: '18px',
              padding: '16px',
              minHeight: '92px',
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'space-between',
              background: 'var(' + paper.bg + ')',
              color: 'var(' + paper.fg + ')',
              border: '1px solid color-mix(in oklab, var(--md-outline-variant) 55%, transparent)'
            }"
          >
            <strong style="font-size:13px;font-weight:650;">{{ paper.label }}</strong>
            <code style="font-size:11px;opacity:.88;">{{ paper.bg }} / {{ paper.fg }}</code>
          </div>
        </StoryGrid>
      </StoryCard>

      <StoryCard title="Accent & Outline Tokens" badge="semantic">
        <div style="display:flex;flex-wrap:wrap;gap:12px;align-items:center;">
          <span
            v-for="token in ACCENT_CHIPS"
            :key="token"
            style="display:inline-flex;align-items:center;gap:8px;padding:8px 14px;border-radius:999px;background:var(--md-surface-container);color:var(--md-on-surface);border:1px solid var(--md-outline-variant);"
          >
            <i :style="{ width: '12px', height: '12px', borderRadius: '50%', background: 'var(' + token + ')' }"></i>
            <code>{{ token }}</code>
          </span>
        </div>
      </StoryCard>
    </div>
  `
});

const ShapesAndSurfacesView = defineComponent({
  name: 'DesignTokensShapes',
  components: { M3Shape, StoryCard, StoryGrid },
  setup() {
    return { shapes: M3_SHAPE_LIST };
  },
  template: `
    <div style="display:flex;flex-direction:column;gap:20px;">
      <StoryCard title="M3 Expressive Shapes" :badge="shapes.length + ' shapes'">
        <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(92px,1fr));gap:12px;">
          <div
            v-for="shape in shapes"
            :key="shape.name"
            style="display:flex;flex-direction:column;align-items:center;gap:8px;padding:10px 6px;border-radius:14px;background:var(--md-surface-container);"
          >
            <M3Shape :name="shape.name" :size="44" tone="primary" />
            <code style="font-size:10px;color:var(--md-on-surface-variant);text-align:center;">{{ shape.name }}</code>
          </div>
        </div>
      </StoryCard>
      <StoryGrid min-width="260px">
        <StoryCard title="Solid Surface" badge="solid">
          <div style="padding:18px;border-radius:16px;background:var(--md-surface-container);color:var(--md-on-surface);border:1px solid color-mix(in oklab, var(--md-outline-variant) 70%, transparent);">
            <strong>实色容器层</strong>
            <p style="margin:6px 0 0;font-size:12px;color:var(--md-on-surface-variant);">用于标准卡片、设置列表与表单底面。</p>
          </div>
        </StoryCard>
        <StoryCard title="Frosted Surface Preview" badge="frosted">
          <div style="padding:18px;border-radius:16px;background:color-mix(in oklab, var(--md-surface-container) 62%, transparent);backdrop-filter:blur(18px) saturate(150%);color:var(--md-on-surface);border:1px solid color-mix(in oklab, var(--md-outline-variant) 55%, transparent);">
            <strong>磨砂透视层</strong>
            <p style="margin:6px 0 0;font-size:12px;color:var(--md-on-surface-variant);">切换顶栏 Material 为「磨砂玻璃」可观察背景流光透出效果。</p>
          </div>
        </StoryCard>
      </StoryGrid>
    </div>
  `
});

const meta: Meta = {
  title: 'Foundations/Design Tokens',
  tags: ['autodocs']
};

export default meta;
type Story = StoryObj;

export const ColorPairs: Story = {
  render: () => ({ components: { ColorPairsView }, template: '<ColorPairsView />' })
};

export const ShapesAndSurfaces: Story = {
  render: () => ({ components: { ShapesAndSurfacesView }, template: '<ShapesAndSurfacesView />' })
};
