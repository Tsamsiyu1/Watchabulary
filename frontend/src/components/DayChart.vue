<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { formatDate, formatNumber, t } from "../i18n";

/** Säulen je Tag, gestapelt aus den Reihen. Die Werte stehen im Tooltip und in der Tabelle darunter. */
export interface ChartSeries {
  name: string;
  /** Farbe als CSS-Wert */
  color: string;
}

export interface ChartDay {
  date: string;
  /** Beschriftung statt des Datums, z. B. "Today" */
  name?: string;
  /** Ein Wert je Reihe */
  values: number[];
  /** Weitere Angaben für Tooltip und Tabelle, ein Wert je Spalte in `details` */
  details?: (number | string)[];
}

const props = defineProps<{
  label: string;
  series: ChartSeries[];
  days: ChartDay[];
  /** Spalten, die nur Tooltip und Tabelle zeigen */
  details?: string[];
  /** Achsenbeschriftung vom letzten Tag aus zählen statt vom ersten */
  fromEnd?: boolean;
}>();

const active = ref<number | null>(null);
watch(() => props.days, () => (active.value = null));

const total = (day: ChartDay) => day.values.reduce((sum, value) => sum + value, 0);
const number = (value: number | string) => (typeof value === "number" ? formatNumber(value) : value);

const date = (day: ChartDay, options: Intl.DateTimeFormatOptions) =>
  // Mittags, damit das Datum in jeder Zeitzone dasselbe bleibt
  formatDate(`${day.date}T12:00:00`, options);
const shortDate = (day: ChartDay) => day.name ?? date(day, { month: "short", day: "numeric" });
const longDate = (day: ChartDay) => {
  const text = date(day, { weekday: "short", month: "short", day: "numeric" });
  return day.name ? `${day.name}, ${text}` : text;
};

const highest = computed(() => Math.max(0, ...props.days.map(total)));
/** Runde Schritte: 1, 2, 5, 10, 20, 50 … */
const ticks = computed(() => {
  const raw = Math.max(1, highest.value / 4);
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((factor) => factor * power).find((candidate) => candidate >= raw)!;
  const count = Math.max(1, Math.ceil(highest.value / step));
  return Array.from({ length: count + 1 }, (_, i) => i * step);
});
const top = computed(() => ticks.value.at(-1)!);
const percent = (value: number) => `${(value / top.value) * 100}%`;

const labelEvery = computed(() => Math.ceil(props.days.length / 7));
/** Der wievielte beschriftete Tag, null ohne Beschriftung */
const labelOf = (index: number) => {
  const position = (props.fromEnd ? props.days.length - 1 - index : index) / labelEvery.value;
  return Number.isInteger(position) ? position : null;
};

const tooltipStyle = computed(() => {
  if (active.value === null) return {};
  const position = (active.value + 0.5) / props.days.length;
  return { left: `${position * 100}%`, transform: `translateX(${-position * 100}%)` };
});

function move(event: KeyboardEvent) {
  const last = props.days.length - 1;
  const current = active.value ?? (props.fromEnd ? last : 0);
  const next = { ArrowLeft: current - 1, ArrowRight: current + 1, Home: 0, End: last }[event.key];
  if (next === undefined) return;
  event.preventDefault();
  active.value = Math.min(last, Math.max(0, next));
}
</script>

<template>
  <div class="day-chart">
    <ul v-if="series.length > 1" class="chart-legend" :aria-label="t('Colors')">
      <li v-for="entry in series" :key="entry.name">
        <span class="swatch" :style="{ background: entry.color }" aria-hidden="true" />{{ entry.name }}
      </li>
    </ul>
    <div
      class="chart-plot"
      tabindex="0"
      role="group"
      :aria-label="t('{label}. Use the arrow keys to go through the days.', { label })"
      @keydown="move"
      @focus="active ??= fromEnd ? days.length - 1 : 0"
      @blur="active = null"
      @pointerleave="active = null"
    >
      <div v-for="tick in ticks" :key="tick" class="chart-line" :style="{ bottom: percent(tick) }">
        <span>{{ number(tick) }}</span>
      </div>
      <div class="chart-columns">
        <div
          v-for="(day, index) in days"
          :key="day.date"
          :class="['chart-column', { active: index === active }]"
          @pointerenter="active = index"
          @pointerdown="active = index"
        >
          <div class="chart-stack" :style="{ height: percent(total(day)) }">
            <template v-for="(value, i) in day.values" :key="series[i].name">
              <div v-if="value" class="chart-segment" :style="{ flexGrow: value, background: series[i].color }" />
            </template>
          </div>
          <span v-if="labelOf(index) !== null" :class="['chart-date', { minor: labelOf(index)! % 2 }]">{{ shortDate(day) }}</span>
        </div>
      </div>
      <div v-if="active !== null && days[active]" class="chart-tooltip" :style="tooltipStyle" role="status">
        <span class="muted">{{ longDate(days[active]) }}</span>
        <span v-for="(entry, i) in series" :key="entry.name">
          <i :style="{ background: entry.color }" aria-hidden="true" /><strong>{{ number(days[active].values[i]) }}</strong> {{ entry.name }}
        </span>
        <span v-for="(name, i) in details" :key="name"><strong>{{ number(days[active].details?.[i] ?? "") }}</strong> {{ name }}</span>
      </div>
    </div>
    <details class="chart-table">
      <summary>{{ t("Show as table") }}</summary>
      <div>
        <table>
          <thead>
            <tr>
              <th scope="col">{{ t("Day") }}</th>
              <th v-for="entry in series" :key="entry.name" scope="col">{{ entry.name }}</th>
              <th v-for="name in details" :key="name" scope="col">{{ name }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="day in fromEnd ? [...days].reverse() : days" :key="day.date">
              <th scope="row">{{ longDate(day) }}</th>
              <td v-for="(value, i) in day.values" :key="i">{{ number(value) }}</td>
              <td v-for="(value, i) in day.details" :key="`detail-${i}`">{{ number(value) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </details>
  </div>
</template>
