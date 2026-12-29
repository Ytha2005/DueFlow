import { PLATFORM_META, type PlatformId } from '@dueflow/core';

/**
 * Quiet inline platform marker: tiny 6px color dot + plain text, zero pastel pill boxes.
 */
export function PlatformDotLabel({ platform }: { platform: PlatformId }) {
  const meta = PLATFORM_META[platform];
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
      <span
        className="w-1.5 h-1.5 rounded-full shrink-0"
        style={{ backgroundColor: meta.color }}
      />
      <span>{meta.shortName}</span>
    </span>
  );
}
