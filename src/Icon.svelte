<script lang="ts">
  let { name, size = 18 }: { name: string; size?: number } = $props();
  const paths: Record<string, string> = {
    book: 'M5 3h14v18H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Zm-2 15a2 2 0 0 1 2-2h14M8 7h7m-7 4h5',
    refresh: 'M20 11a8 8 0 0 0-14-5l-2 3m0-5v5h5m-5 4a8 8 0 0 0 14 5l2-3m0 5v-5h-5',
    settings: 'M4 6h16M4 12h16M4 18h16M8 4v4m8 2v4m-6 2v4',
    plus: 'M12 5v14M5 12h14',
    search: 'm16 16 4 4m-2-10a7 7 0 1 1-14 0 7 7 0 0 1 14 0Z',
    tags: 'M3 4h8l10 10-7 7L3 10V4Zm4 4h.01',
    notes: 'M5 5h14M5 12h14M5 19h10',
    document: 'M6 3h8l4 4v14H6V3Zm8 0v5h4M9 12h6m-6 4h6',
    arrow: 'M5 12h14m-6-6 6 6-6 6',
    external: 'M13 5h6v6m0-6-9 9m7-1v6H5V7h6',
    close: 'm6 6 12 12M18 6 6 18',
    copy: 'M8 8h12v12H8zM16 8V4H4v12h4',
    chevron: 'm9 18 6-6-6-6',
    filter: 'M4 6h16M7 12h10m-7 6h4'
  };
</script>

<svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <path d={paths[name]} />
</svg>
