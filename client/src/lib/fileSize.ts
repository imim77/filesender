const units = ['B', 'KB', 'MB', 'GB', 'TB'];

function scaleFor(size: number) {
  const index = Math.min(units.length - 1, Math.floor(Math.log10(Math.max(1, size)) / 3));
  const format = (bytes: number) => Number((bytes / 1000 ** index).toFixed(index ? 1 : 0));
  return { format, unit: units[index] };
}

export function formatSize(size: number) {
  const { format, unit } = scaleFor(size);
  return `${format(size)} ${unit}`;
}

export function formatAmount(size: number, progress: number) {
  const { format, unit } = scaleFor(size);
  return `${format(size * progress)} / ${format(size)} ${unit}`;
}
