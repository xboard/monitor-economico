import { useEffect, useRef } from 'react';
import * as echarts from 'echarts';
import type { EChartsOption } from 'echarts';

interface EChartBoxProps {
  option: EChartsOption;
  height?: number;
  className?: string;
}

export function EChartBox({ option, height = 300, className = '' }: EChartBoxProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<echarts.ECharts | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const chart = echarts.init(el);
    chartRef.current = chart;

    const ro = new ResizeObserver(() => {
      chart.resize();
    });
    ro.observe(el);

    return () => {
      ro.disconnect();
      chart.dispose();
      chartRef.current = null;
    };
  }, []);

  useEffect(() => {
    chartRef.current?.setOption(option, { notMerge: true });
  }, [option]);

  return (
    <div
      ref={containerRef}
      style={{ height }}
      className={`w-full ${className}`}
    />
  );
}

export function getChartPalette(isDark: boolean) {
  return {
    text: isDark ? '#e2e8f0' : '#1e293b',
    muted: isDark ? '#94a3b8' : '#64748b',
    grid: isDark ? '#25324d' : '#e2e8f0',
    primary: isDark ? '#60a5fa' : '#1e3a8a',
    ok: isDark ? '#4ade80' : '#15803d',
    warn: isDark ? '#fbbf24' : '#b45309',
    err: isDark ? '#f87171' : '#b91c1c',
    neutral: isDark ? '#cbd5e1' : '#475569',
  };
}
