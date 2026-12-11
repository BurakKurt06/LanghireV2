import { useState } from "react";

/** How many rows a long list draws at first, and adds per "Show more". */
export const SHOW_MORE_STEP = 50;

/**
 * The first rows of a long list, and a way to show more. Drawing hundreds of job or question
 * cards at once made typing in a search box and every 2-second refresh during a run slow.
 */
export function useShowMore<T>(items: T[], step: number = SHOW_MORE_STEP) {
  const [count, setCount] = useState(step);
  return {
    visible: items.length > count ? items.slice(0, count) : items,
    hidden: Math.max(0, items.length - count),
    showMore: () => setCount((c) => c + step),
  };
}
